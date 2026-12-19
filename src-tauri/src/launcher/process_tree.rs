//! Track a single launch independently of the launcher's own lifetime.
use std::io;
use std::path::Path;
use std::process::{Child, Command, ExitStatus};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::collections::{HashMap, HashSet};
#[cfg(windows)]
use std::path::PathBuf;

#[cfg(windows)]
use super::steam::{self, SteamAppState};

#[cfg(windows)]
const SHELL_HANDOFF_GRACE: Duration = Duration::from_secs(2);
#[cfg(windows)]
const STEAM_HANDOFF_GRACE: Duration = Duration::from_secs(15);
#[cfg(windows)]
const STEAM_COLD_START_GRACE: Duration = Duration::from_secs(30);
#[cfg(windows)]
const STEAM_UPDATING_GRACE_CAP: Duration = Duration::from_secs(120);
#[cfg(windows)]
const STEAM_BOOTSTRAP_MAX_LIFETIME: Duration = Duration::from_secs(20);
#[cfg(windows)]
const STEAM_CHAIN_HANDOFF_GRACE: Duration = Duration::from_secs(2);
#[cfg(windows)]
const STEAM_REGISTRY_CONFIRM_DELAY: Duration = Duration::from_secs(3);

/// Launch metadata used to follow games that hand off outside the initial Job Object
/// (for example via Explorer shell relaunch or `steam.exe` DRM/Steamworks relaunch).
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct LaunchTargetHint<'a> {
    /// Configured executable when not a `.bat`/`.cmd` script.
    pub game_exe: Option<&'a Path>,
    /// Original entry path (including `.bat`/`.cmd` scripts), used for Steam detection.
    pub entry_path: Option<&'a Path>,
    /// Optional game installation directory (`games.install_path`).
    pub install_path: Option<&'a Path>,
}

impl<'a> LaunchTargetHint<'a> {
    #[cfg(test)]
    pub(super) fn none() -> Self {
        Self::default()
    }

    #[cfg(test)]
    pub(super) fn exe(path: &'a Path) -> Self {
        Self {
            game_exe: Some(path),
            entry_path: Some(path),
            install_path: path.parent(),
        }
    }
}

#[cfg(windows)]
type SteamStateProbe = Box<dyn Fn(u32, bool) -> SteamAppState + Send + Sync>;

#[cfg(windows)]
struct HandoffConfig {
    game_exe: Option<PathBuf>,
    game_dir: Option<PathBuf>,
    shell_pid: Option<u32>,
    extra_launcher_pids: Vec<u32>,
    is_steam: bool,
    steam_app_id: Option<u32>,
    steam_was_running_at_launch: bool,
    steam_app_was_running_at_launch: bool,
    preexisting_pids: HashSet<u32>,
    steam_handoff_grace: Duration,
    steam_cold_start_grace: Duration,
    steam_chain_grace: Duration,
    steam_registry_confirm_delay: Duration,
    steam_state_probe: SteamStateProbe,
}

#[cfg(windows)]
impl HandoffConfig {
    fn query_steam_state(&self, steam_running: bool) -> SteamAppState {
        let Some(app_id) = self.steam_app_id else {
            return SteamAppState {
                steam_running,
                app_running: false,
                app_updating: false,
            };
        };
        (self.steam_state_probe)(app_id, steam_running)
    }

    fn steam_grace_for(&self, root_lifetime: Duration) -> Duration {
        if root_lifetime > STEAM_BOOTSTRAP_MAX_LIFETIME {
            return SHELL_HANDOFF_GRACE;
        }
        if self.steam_was_running_at_launch {
            self.steam_handoff_grace
        } else {
            self.steam_cold_start_grace
        }
    }
}

pub(super) struct TrackedChild {
    child: Child,
    #[cfg(windows)]
    job: windows::ProcessJob,
    #[cfg(windows)]
    launched_at: Instant,
    #[cfg(windows)]
    root_exited_at: Option<Instant>,
    #[cfg(windows)]
    reported_handoff: bool,
    #[cfg(windows)]
    handoff: Option<HandoffConfig>,
    #[cfg(windows)]
    tracked_external: Vec<windows::GameProcess>,
    #[cfg(windows)]
    tracked_external_pids: HashMap<u32, u64>,
    #[cfg(windows)]
    tracked_external_started_at: Option<Instant>,
    #[cfg(windows)]
    tracked_external_matched_exe: bool,
    #[cfg(windows)]
    steam_registry_fallback_active: bool,
    #[cfg(windows)]
    steam_registry_wait_since: Option<Instant>,
    #[cfg(windows)]
    last_exit_status: Option<ExitStatus>,
    #[cfg(windows)]
    pending_exit_since: Option<Instant>,
}

impl TrackedChild {
    pub fn spawn(command: &mut Command, hint: LaunchTargetHint<'_>) -> io::Result<Self> {
        #[cfg(windows)]
        {
            use std::os::windows::{io::AsRawHandle, process::CommandExt};
            use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED};

            let steam_context = hint
                .entry_path
                .or(hint.game_exe)
                .and_then(|entry| steam::detect_steam_context(entry, hint.install_path));
            let canonical_exe = hint.game_exe.and_then(|p| std::fs::canonicalize(p).ok());
            let canonical_dir = steam_context
                .as_ref()
                .map(|ctx| std::fs::canonicalize(&ctx.game_dir).unwrap_or_else(|_| ctx.game_dir.clone()));

            // Snapshot running game processes and Steam state *before* the new
            // process runs its first instruction so pre-existing instances can
            // never be falsely adopted.
            let pre_snapshot = windows::snapshot_processes();
            let preexisting_pids = windows::matching_live_pids(
                &pre_snapshot,
                canonical_exe.as_deref(),
                canonical_dir.as_deref(),
            );
            let steam_was_running_at_launch = windows::has_running_steam_launcher(&pre_snapshot);
            let steam_app_id = steam_context.as_ref().and_then(|ctx| ctx.app_id);
            let steam_app_was_running_at_launch = steam_app_id
                .is_some_and(|id| steam::query_app_state(id, steam_was_running_at_launch).app_running);
            let is_steam = steam_context.is_some();

            let job = windows::ProcessJob::new()?;
            // Assign before the first instruction: a fast launcher cannot spawn
            // its game and exit before the operating system starts tracking it.
            command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
            let mut child = command.spawn()?;
            let setup = job
                .assign(child.as_raw_handle())
                .and_then(|_| windows::resume_initial_thread(child.id()));
            if let Err(error) = setup {
                let _ = job.terminate();
                let _ = child.kill();
                let _ = child.wait();
                return Err(io::Error::new(
                    error.kind(),
                    format!("无法建立游戏进程监视：{error}"),
                ));
            }

            let shell_pid = windows::shell_pid();
            let handoff = (canonical_exe.is_some() || is_steam).then(|| HandoffConfig {
                game_exe: canonical_exe,
                game_dir: canonical_dir,
                shell_pid,
                extra_launcher_pids: Vec::new(),
                is_steam,
                steam_app_id,
                steam_was_running_at_launch,
                steam_app_was_running_at_launch,
                preexisting_pids,
                steam_handoff_grace: STEAM_HANDOFF_GRACE,
                steam_cold_start_grace: STEAM_COLD_START_GRACE,
                steam_chain_grace: STEAM_CHAIN_HANDOFF_GRACE,
                steam_registry_confirm_delay: STEAM_REGISTRY_CONFIRM_DELAY,
                steam_state_probe: Box::new(steam::query_app_state),
            });

            if is_steam {
                crate::logging::record(
                    "INFO",
                    "launcher",
                    &format!(
                        "检测到 Steam 游戏启动 root_pid={} app_id={:?} steam_running={}",
                        child.id(),
                        steam_app_id,
                        steam_was_running_at_launch
                    ),
                );
            }

            return Ok(Self {
                child,
                job,
                launched_at: Instant::now(),
                root_exited_at: None,
                reported_handoff: false,
                handoff,
                tracked_external: Vec::new(),
                tracked_external_pids: HashMap::new(),
                tracked_external_started_at: None,
                tracked_external_matched_exe: false,
                steam_registry_fallback_active: false,
                steam_registry_wait_since: None,
                last_exit_status: None,
                pending_exit_since: None,
            });
        }
        #[cfg(not(windows))]
        {
            let _ = hint;
            Ok(Self {
                child: command.spawn()?,
            })
        }
    }

    pub fn id(&self) -> u32 {
        self.child.id()
    }

    #[allow(dead_code)]
    pub fn elapsed_since(&self, start: Instant) -> Duration {
        #[cfg(windows)]
        if let Some(exit) = self.pending_exit_since {
            return exit.saturating_duration_since(start);
        }
        start.elapsed()
    }

    pub fn is_pending_exit(&self) -> bool {
        #[cfg(windows)]
        {
            self.pending_exit_since.is_some()
        }
        #[cfg(not(windows))]
        {
            false
        }
    }

    pub fn active_pids(&self) -> Vec<u32> {
        let mut pids = vec![self.child.id()];
        #[cfg(windows)]
        {
            if let Ok(job_pids) = self.job.active_pids() {
                pids.extend(job_pids);
            }
            for proc_item in &self.tracked_external {
                pids.push(proc_item.id());
            }
        }
        pids.sort_unstable();
        pids.dedup();
        pids
    }

    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        let status = self.child.try_wait()?;
        #[cfg(windows)]
        {
            if status.is_some() && self.root_exited_at.is_none() {
                self.root_exited_at = Some(Instant::now());
            }

            let is_steam = self.handoff.as_ref().is_some_and(|cfg| cfg.is_steam);
            let active = self.job.active_processes()?;
            let job_has_game = if active == 0 {
                false
            } else if status.is_none() || !is_steam {
                true
            } else {
                // If a Steam game started `steam.exe` directly inside our job,
                // ignore Steam client processes so closing the game finishes
                // the session rather than waiting for Steam itself to exit.
                self.job.has_non_steam_processes()?
            };

            if job_has_game {
                if status.is_some() && !self.reported_handoff {
                    crate::logging::record(
                        "INFO",
                        "launcher",
                        &format!(
                            "启动器已退出，继续监视游戏进程 root_pid={} active_processes={active}",
                            self.id()
                        ),
                    );
                    self.reported_handoff = true;
                }
                return Ok(None);
            }

            if !self.tracked_external.is_empty() {
                return self.poll_tracked_external(status);
            }

            if let Some(status) = status {
                if self.follow_handoff(status, true) {
                    return Ok(None);
                }
            }

            if !self.tracked_external.is_empty() {
                return self.poll_tracked_external(status);
            }

            if let Some(exit) = self.last_exit_status {
                return Ok(Some(exit));
            }
        }
        Ok(status)
    }

    #[cfg(windows)]
    fn adopt_external(&mut self, processes: Vec<windows::GameProcess>, matched_exe: bool, label: &str) {
        if processes.is_empty() {
            return;
        }
        let pids: Vec<u32> = processes.iter().map(windows::GameProcess::id).collect();
        for process in processes {
            let pid = process.id();
            let created = process.created_time().unwrap_or(0);
            if !self.tracked_external_pids.contains_key(&pid) {
                self.tracked_external_pids.insert(pid, created);
                self.tracked_external.push(process);
            }
        }
        if self.tracked_external_started_at.is_none() {
            self.tracked_external_started_at = Some(Instant::now());
        }
        self.tracked_external_matched_exe |= matched_exe;
        self.pending_exit_since = None;
        self.steam_registry_fallback_active = false;
        self.steam_registry_wait_since = None;
        crate::logging::record(
            "INFO",
            "launcher",
            &format!(
                "继续追踪{label}启动的游戏进程 root_pid={} pids={pids:?}",
                self.id()
            ),
        );
    }

    #[cfg(windows)]
    fn absorb_external_descendants(&mut self, snapshot: &[windows::ProcessSnapshotEntry]) {
        if self.tracked_external_pids.is_empty() {
            return;
        }
        let children = windows::find_descendant_processes(snapshot, &self.tracked_external_pids);
        for child in children {
            let pid = child.id();
            let created = child.created_time().unwrap_or(0);
            self.tracked_external_pids.insert(pid, created);
            self.tracked_external.push(child);
        }
    }

    #[cfg(windows)]
    fn poll_tracked_external(
        &mut self,
        root_status: Option<ExitStatus>,
    ) -> io::Result<Option<ExitStatus>> {
        let snapshot = windows::snapshot_processes();
        self.absorb_external_descendants(&snapshot);

        let mut alive = Vec::with_capacity(self.tracked_external.len());
        let mut any_exited = false;
        for process in std::mem::take(&mut self.tracked_external) {
            match process.try_wait() {
                Ok(None) => alive.push(process),
                Ok(Some(status)) => {
                    self.last_exit_status = Some(status);
                    any_exited = true;
                }
                Err(_) => {
                    any_exited = true;
                }
            }
        }
        self.tracked_external = alive;

        // A launcher may have spawned its game process just before exiting
        // between polls. Re-check descendants right after an exit.
        if any_exited {
            let fresh_snapshot = windows::snapshot_processes();
            self.absorb_external_descendants(&fresh_snapshot);
        }

        if !self.tracked_external.is_empty() {
            self.pending_exit_since = None;
            self.steam_registry_wait_since = None;
            return Ok(None);
        }

        // All currently tracked external processes exited. For Steam games, a
        // Steam-launched launcher (e.g. `Launcher.exe`) may hand off to another
        // exe inside the same game directory before exiting.
        let is_steam = self.handoff.as_ref().is_some_and(|cfg| cfg.is_steam);
        if is_steam {
            if let Some(found) = self.find_steam_successor(&snapshot) {
                self.adopt_external(found.processes, found.matched_exe, "Steam 后继");
                return Ok(None);
            }

            let steam_running = windows::has_running_steam_launcher(&snapshot);
            let (steam_state, app_was_running, chain_grace, confirm_delay) = {
                let cfg = self.handoff.as_ref().unwrap();
                (
                    cfg.query_steam_state(steam_running),
                    cfg.steam_app_was_running_at_launch,
                    cfg.steam_chain_grace,
                    cfg.steam_registry_confirm_delay,
                )
            };

            if steam_state.steam_running
                && ((steam_state.app_running && !app_was_running) || steam_state.app_updating)
            {
                let wait_since = self.steam_registry_wait_since.get_or_insert_with(Instant::now);
                if steam_state.app_running && !app_was_running && wait_since.elapsed() >= confirm_delay {
                    // Steam still reports this AppID running well after our
                    // tracked process exited — continue via registry fallback.
                    self.steam_registry_fallback_active = true;
                    self.pending_exit_since = None;
                } else {
                    self.pending_exit_since.get_or_insert_with(Instant::now);
                }
                return Ok(None);
            }

            let ran_briefly = self
                .tracked_external_started_at
                .is_some_and(|started| started.elapsed() < STEAM_BOOTSTRAP_MAX_LIFETIME);
            if !self.tracked_external_matched_exe || ran_briefly {
                let exit = self.pending_exit_since.get_or_insert_with(Instant::now);
                if exit.elapsed() < chain_grace {
                    return Ok(None);
                }
            }
        }

        self.handoff = None;
        self.steam_registry_fallback_active = false;
        Ok(self.last_exit_status.or(root_status))
    }

    #[cfg(windows)]
    fn find_steam_successor(
        &self,
        snapshot: &[windows::ProcessSnapshotEntry],
    ) -> Option<windows::FoundReplacements> {
        use std::os::windows::io::AsRawHandle;
        let cfg = self.handoff.as_ref()?;
        let found = windows::find_replacement_processes(
            snapshot,
            self.child.as_raw_handle(),
            self.id(),
            cfg,
            &self.tracked_external_pids,
        );
        (!found.processes.is_empty()).then_some(found)
    }

    #[cfg(windows)]
    fn follow_handoff(&mut self, status: ExitStatus, allow_retry: bool) -> bool {
        use std::os::windows::io::AsRawHandle;
        use std::os::windows::process::ExitStatusExt;
        let Some(cfg) = &self.handoff else {
            return false;
        };

        // Non-Steam Explorer shell handoff only applies on clean launcher exit.
        // Steam games commonly exit with non-zero (e.g. `return 1` after
        // `SteamAPI_RestartAppIfNecessary`) before `steam.exe` relaunches them.
        if !cfg.is_steam && !status.success() {
            self.handoff = None;
            return false;
        }

        let snapshot = windows::snapshot_processes();
        let found = windows::find_replacement_processes(
            &snapshot,
            self.child.as_raw_handle(),
            self.id(),
            cfg,
            &self.tracked_external_pids,
        );
        if !found.processes.is_empty() {
            let label = if found.via_steam {
                "Steam"
            } else {
                "Windows 桌面"
            };
            let matched_exe = found.matched_exe;
            let keep_handoff = cfg.is_steam;
            self.adopt_external(found.processes, matched_exe, label);
            if !keep_handoff {
                self.handoff = None;
            }
            return true;
        }

        if !allow_retry {
            self.handoff = None;
            self.steam_registry_fallback_active = false;
            return false;
        }

        if cfg.is_steam {
            let steam_running = windows::has_running_steam_launcher(&snapshot);
            let steam_state = cfg.query_steam_state(steam_running);

            if steam_state.steam_running && steam_state.app_running && !cfg.steam_app_was_running_at_launch {
                if self.tracked_external_started_at.is_some() {
                    let wait_since = self.steam_registry_wait_since.get_or_insert_with(Instant::now);
                    if wait_since.elapsed() < cfg.steam_registry_confirm_delay {
                        self.pending_exit_since.get_or_insert_with(Instant::now);
                        return true;
                    }
                }
                if !self.steam_registry_fallback_active {
                    crate::logging::record(
                        "INFO",
                        "launcher",
                        &format!(
                            "Steam 报告游戏正在运行，继续计时 root_pid={} app_id={:?}",
                            self.id(),
                            cfg.steam_app_id
                        ),
                    );
                }
                self.steam_registry_fallback_active = true;
                self.pending_exit_since = None;
                return true;
            }

            if self.steam_registry_fallback_active {
                // Steam previously reported this AppID as running and now
                // reports it stopped (or Steam exited).
                self.steam_registry_fallback_active = false;
                self.handoff = None;
                self.last_exit_status = Some(ExitStatus::from_raw(0));
                return false;
            }

            if steam_state.steam_running && steam_state.app_updating {
                let exit = self.pending_exit_since.get_or_insert_with(Instant::now);
                if exit.elapsed() < STEAM_UPDATING_GRACE_CAP {
                    return true;
                }
                self.handoff = None;
                return false;
            }

            let grace = if self.tracked_external_started_at.is_some() {
                // An external Steam process already ran and exited. Only wait
                // briefly in case a launcher handed off asynchronously.
                cfg.steam_chain_grace
            } else {
                let root_lifetime = self
                    .root_exited_at
                    .unwrap_or_else(Instant::now)
                    .saturating_duration_since(self.launched_at);
                cfg.steam_grace_for(root_lifetime)
            };
            let exit = self.pending_exit_since.get_or_insert_with(Instant::now);
            if exit.elapsed() < grace {
                return true;
            }
            self.handoff = None;
            return false;
        }

        // Non-Steam Explorer shell handoff grace window.
        let exit = self.pending_exit_since.get_or_insert_with(Instant::now);
        if exit.elapsed() < SHELL_HANDOFF_GRACE {
            return true;
        }
        self.handoff = None;
        false
    }

    pub fn wait(&mut self) -> io::Result<ExitStatus> {
        loop {
            if let Some(status) = self.try_wait()? {
                return Ok(status);
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    pub fn kill(&mut self) -> io::Result<()> {
        #[cfg(windows)]
        {
            let is_steam = self.handoff.as_ref().is_some_and(|cfg| cfg.is_steam);
            if is_steam {
                self.job.terminate_non_steam()?;
            } else {
                self.job.terminate()?;
            }
            // The launcher may have exited cleanly just before the stop. Check
            // once for its replacement before returning to the caller's wait loop.
            let status = self.child.wait()?;
            self.follow_handoff(status, false);
            let snapshot = windows::snapshot_processes();
            self.absorb_external_descendants(&snapshot);
            self.handoff = None;
            self.steam_registry_fallback_active = false;
            let mut last_error = None;
            for process in &self.tracked_external {
                if let Err(error) = process.kill() {
                    if !matches!(process.try_wait(), Ok(Some(_))) {
                        last_error = Some(error);
                    }
                }
            }
            if let Some(error) = last_error {
                return Err(error);
            }
            Ok(())
        }
        #[cfg(not(windows))]
        self.child.kill()
    }
}

#[cfg(windows)]
mod windows {
    use std::{
        collections::{HashMap, HashSet},
        io,
        mem::size_of,
        os::windows::{
            ffi::OsStringExt,
            io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
            process::ExitStatusExt,
        },
        path::{Path, PathBuf},
        process::ExitStatus,
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::{
        Foundation::{
            ERROR_MORE_DATA, FILETIME, INVALID_HANDLE_VALUE, STILL_ACTIVE, WAIT_OBJECT_0,
            WAIT_TIMEOUT,
        },
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
                TH32CS_SNAPPROCESS, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
            },
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
                JOBOBJECT_BASIC_PROCESS_ID_LIST, JobObjectBasicAccountingInformation,
                JobObjectBasicProcessIdList, QueryInformationJobObject, TerminateJobObject,
            },
            Threading::{
                GetExitCodeProcess, GetProcessId, GetProcessTimes, OpenProcess, OpenThread,
                PROCESS_ACCESS_RIGHTS, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
                PROCESS_TERMINATE, QueryFullProcessImageNameW, ResumeThread, THREAD_SUSPEND_RESUME,
                TerminateProcess, WaitForSingleObject,
            },
        },
        UI::WindowsAndMessaging::{GetShellWindow, GetWindowThreadProcessId},
    };

    use super::HandoffConfig;
    use crate::launcher::steam;

    pub(super) struct ProcessSnapshotEntry {
        pub pid: u32,
        pub ppid: u32,
        pub exe_name: String,
    }

    pub(super) fn snapshot_processes() -> Vec<ProcessSnapshotEntry> {
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot == INVALID_HANDLE_VALUE {
            return Vec::new();
        }
        let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut entries = Vec::new();
        let mut present = unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut entry) };
        while present != 0 {
            let len = entry
                .szExeFile
                .iter()
                .position(|&ch| ch == 0)
                .unwrap_or(entry.szExeFile.len());
            let exe_name = String::from_utf16_lossy(&entry.szExeFile[..len]);
            entries.push(ProcessSnapshotEntry {
                pid: entry.th32ProcessID,
                ppid: entry.th32ParentProcessID,
                exe_name,
            });
            present = unsafe { Process32NextW(snapshot.as_raw_handle(), &mut entry) };
        }
        entries
    }

    pub(super) fn has_running_steam_launcher(snapshot: &[ProcessSnapshotEntry]) -> bool {
        snapshot
            .iter()
            .any(|entry| steam::is_steam_launcher_parent_name(&entry.exe_name))
    }

    pub(super) fn matching_live_pids(
        snapshot: &[ProcessSnapshotEntry],
        game_exe: Option<&Path>,
        game_dir: Option<&Path>,
    ) -> HashSet<u32> {
        let mut matched = HashSet::new();
        if game_exe.is_none() && game_dir.is_none() {
            return matched;
        }
        let target_exe_name = game_exe
            .and_then(Path::file_name)
            .and_then(|n| n.to_str());
        for entry in snapshot {
            if steam::is_steam_client_process_name(&entry.exe_name) {
                continue;
            }
            if game_dir.is_none()
                && let Some(expected_name) = target_exe_name
                && !entry.exe_name.eq_ignore_ascii_case(expected_name)
            {
                continue;
            }
            let Ok(handle) = open_process(entry.pid, PROCESS_QUERY_LIMITED_INFORMATION) else {
                continue;
            };
            let Some(path) = process_path(handle.as_raw_handle()) else {
                continue;
            };
            let is_match = game_exe.is_some_and(|exe| path_eq_windows(&path, exe))
                || game_dir.is_some_and(|dir| path_starts_with_windows(&path, dir));
            let is_match = if is_match {
                true
            } else if let Ok(canon) = std::fs::canonicalize(&path) {
                game_exe.is_some_and(|exe| path_eq_windows(&canon, exe))
                    || game_dir.is_some_and(|dir| path_starts_with_windows(&canon, dir))
            } else {
                false
            };
            if is_match {
                matched.insert(entry.pid);
            }
        }
        matched
    }

    pub(super) fn shell_pid() -> Option<u32> {
        let desktop = unsafe { GetShellWindow() };
        let mut pid = 0;
        if !desktop.is_null() {
            unsafe { GetWindowThreadProcessId(desktop, &mut pid) };
        }
        (pid != 0).then_some(pid)
    }

    pub(super) struct GameProcess {
        handle: OwnedHandle,
        can_synchronize: bool,
    }

    impl GameProcess {
        fn open(pid: u32) -> io::Result<Self> {
            match open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE) {
                Ok(handle) => Ok(Self {
                    handle,
                    can_synchronize: true,
                }),
                Err(_) => {
                    // Elevated Steam/game processes can deny SYNCHRONIZE from a
                    // medium-integrity manager while still allowing limited query.
                    let handle = open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
                    Ok(Self {
                        handle,
                        can_synchronize: false,
                    })
                }
            }
        }

        pub fn id(&self) -> u32 {
            unsafe { GetProcessId(self.handle.as_raw_handle()) }
        }

        pub fn created_time(&self) -> Option<u64> {
            process_times(self.handle.as_raw_handle()).map(|(created, _)| created)
        }

        pub fn is_alive(&self) -> bool {
            let raw = self.handle.as_raw_handle();
            if self.can_synchronize {
                unsafe { WaitForSingleObject(raw, 0) == WAIT_TIMEOUT }
            } else {
                let mut code = 0u32;
                unsafe { GetExitCodeProcess(raw, &mut code) != 0 && code == STILL_ACTIVE as u32 }
            }
        }

        pub fn try_wait(&self) -> io::Result<Option<ExitStatus>> {
            let handle = self.handle.as_raw_handle();
            if self.can_synchronize {
                match unsafe { WaitForSingleObject(handle, 0) } {
                    WAIT_TIMEOUT => Ok(None),
                    WAIT_OBJECT_0 => {
                        let mut code = 0;
                        if unsafe { GetExitCodeProcess(handle, &mut code) } == 0 {
                            return Err(io::Error::last_os_error());
                        }
                        Ok(Some(ExitStatus::from_raw(code)))
                    }
                    _ => Err(io::Error::last_os_error()),
                }
            } else {
                let mut code = 0u32;
                if unsafe { GetExitCodeProcess(handle, &mut code) } == 0 {
                    return Err(io::Error::last_os_error());
                }
                if code == STILL_ACTIVE as u32 {
                    Ok(None)
                } else {
                    Ok(Some(ExitStatus::from_raw(code)))
                }
            }
        }

        pub fn kill(&self) -> io::Result<()> {
            // Retaining the original process handle prevents reuse of its PID
            // while requesting the separate termination permission.
            let handle = open_process(self.id(), PROCESS_TERMINATE)?;
            if unsafe { TerminateProcess(handle.as_raw_handle(), 1) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
    }

    fn open_process(pid: u32, access: PROCESS_ACCESS_RIGHTS) -> io::Result<OwnedHandle> {
        let handle = unsafe { OpenProcess(access, 0, pid) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
    }

    fn process_times(handle: RawHandle) -> Option<(u64, u64)> {
        let (mut created, mut exited, mut kernel, mut user) = Default::default();
        if unsafe { GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) }
            == 0
        {
            return None;
        }
        let ticks =
            |time: FILETIME| (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
        Some((ticks(created), ticks(exited)))
    }

    fn process_path(handle: RawHandle) -> Option<PathBuf> {
        let mut stack_buf = [0u16; 1024];
        let mut len = stack_buf.len() as u32;
        if unsafe { QueryFullProcessImageNameW(handle, 0, stack_buf.as_mut_ptr(), &mut len) } != 0 {
            return Some(PathBuf::from(std::ffi::OsString::from_wide(
                &stack_buf[..len as usize],
            )));
        }
        let mut heap_buf = vec![0u16; 32768];
        let mut heap_len = heap_buf.len() as u32;
        if unsafe { QueryFullProcessImageNameW(handle, 0, heap_buf.as_mut_ptr(), &mut heap_len) }
            == 0
        {
            return None;
        }
        Some(PathBuf::from(std::ffi::OsString::from_wide(
            &heap_buf[..heap_len as usize],
        )))
    }

    fn strip_verbatim(path: &Path) -> std::borrow::Cow<'_, str> {
        let s = path.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
            std::borrow::Cow::Owned(format!(r"\\{rest}"))
        } else if let Some(rest) = s.strip_prefix(r"\\?\") {
            std::borrow::Cow::Owned(rest.to_string())
        } else {
            s
        }
    }

    fn path_eq_windows(a: &Path, b: &Path) -> bool {
        strip_verbatim(a).eq_ignore_ascii_case(&strip_verbatim(b))
    }

    fn path_starts_with_windows(path: &Path, dir: &Path) -> bool {
        let p = strip_verbatim(path);
        let d = strip_verbatim(dir);
        let mut path_components = Path::new(p.as_ref()).components();
        for dir_comp in Path::new(d.as_ref()).components() {
            let Some(path_comp) = path_components.next() else {
                return false;
            };
            if !path_comp
                .as_os_str()
                .to_string_lossy()
                .eq_ignore_ascii_case(&dir_comp.as_os_str().to_string_lossy())
            {
                return false;
            }
        }
        true
    }

    pub(super) struct FoundReplacements {
        pub processes: Vec<GameProcess>,
        pub matched_exe: bool,
        pub via_steam: bool,
    }

    #[derive(Clone, Copy, PartialEq, Eq, Debug)]
    pub(super) enum PathMatch {
        Exact,
        Directory,
        None,
    }

    /// Decide whether a live process image belongs to the launch described by
    /// `cfg`. The configured target paths are canonical, but
    /// `QueryFullProcessImageNameW` may report the image path in another
    /// spelling (8.3 short names, an unresolved junction, a non-normalized
    /// relative component), so retry with the canonical spelling of the
    /// observed path before giving up — the same fallback `matching_live_pids`
    /// already applies before launch.
    pub(super) fn classify_game_path(path: &Path, cfg: &HandoffConfig) -> PathMatch {
        let classify = |candidate: &Path| {
            if cfg
                .game_exe
                .as_deref()
                .is_some_and(|exe| path_eq_windows(candidate, exe))
            {
                return PathMatch::Exact;
            }
            if cfg.is_steam
                && cfg
                    .game_dir
                    .as_deref()
                    .is_some_and(|dir| path_starts_with_windows(candidate, dir))
                && !steam::is_ignored_game_helper_exe(candidate)
            {
                return PathMatch::Directory;
            }
            PathMatch::None
        };
        let direct = classify(path);
        if direct != PathMatch::None {
            return direct;
        }
        std::fs::canonicalize(path)
            .ok()
            .map(|canonical| classify(&canonical))
            .unwrap_or(PathMatch::None)
    }

    /// Walk up the parent chain in a process snapshot to see whether `pid` was
    /// spawned by a trusted launcher (`steam.exe`, `steamservice.exe`, Explorer,
    /// the original root process, or an injected test launcher).
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum AncestorKind {
        Steam,
        Shell,
        Orphan,
        Other,
    }

    fn classify_ancestor(
        pid: u32,
        index: &HashMap<u32, (u32, &str)>,
        shell_pid: Option<u32>,
        root_pid: u32,
        extra_launcher_pids: &[u32],
    ) -> AncestorKind {
        let mut current = match index.get(&pid) {
            Some(&(ppid, _)) => ppid,
            None => return AncestorKind::Other,
        };
        if current == 0 {
            return AncestorKind::Orphan;
        }
        let mut visited = HashSet::new();
        for _ in 0..8 {
            if !visited.insert(current) {
                return AncestorKind::Other;
            }
            if extra_launcher_pids.contains(&current) {
                return AncestorKind::Steam;
            }
            if Some(current) == shell_pid || current == root_pid {
                return AncestorKind::Shell;
            }
            let Some(&(next_ppid, name)) = index.get(&current) else {
                return AncestorKind::Orphan;
            };
            if steam::is_steam_launcher_parent_name(name) {
                return AncestorKind::Steam;
            }
            if next_ppid == 0 || next_ppid == current {
                return AncestorKind::Other;
            }
            current = next_ppid;
        }
        AncestorKind::Other
    }

    pub(super) fn find_replacement_processes(
        snapshot: &[ProcessSnapshotEntry],
        root: RawHandle,
        root_pid: u32,
        cfg: &HandoffConfig,
        already_tracked: &HashMap<u32, u64>,
    ) -> FoundReplacements {
        let Some((started, _exited)) = process_times(root) else {
            return FoundReplacements {
                processes: Vec::new(),
                matched_exe: false,
                via_steam: false,
            };
        };

        let index: HashMap<u32, (u32, &str)> = snapshot
            .iter()
            .map(|e| (e.pid, (e.ppid, e.exe_name.as_str())))
            .collect();

        let mut exact_matches: Vec<(GameProcess, bool)> = Vec::new();
        let mut dir_matches: Vec<(GameProcess, bool)> = Vec::new();

        for entry in snapshot {
            if entry.pid == root_pid
                || cfg.preexisting_pids.contains(&entry.pid)
                || already_tracked.contains_key(&entry.pid)
                || steam::is_steam_client_process_name(&entry.exe_name)
            {
                continue;
            }

            let ancestor = classify_ancestor(
                entry.pid,
                &index,
                cfg.shell_pid,
                root_pid,
                &cfg.extra_launcher_pids,
            );
            let allowed_parent = match ancestor {
                AncestorKind::Steam | AncestorKind::Shell => true,
                // For Steam games, an intermediate bootstrapper spawned by
                // `steam.exe` (or DCOM/service) can exit before our poll,
                // leaving the real game process with an orphaned PPID.
                AncestorKind::Orphan => cfg.is_steam,
                AncestorKind::Other => false,
            };
            if !allowed_parent {
                continue;
            }

            let Ok(process) = GameProcess::open(entry.pid) else {
                continue;
            };
            if !process.is_alive() {
                continue;
            }
            let Some(created) = process.created_time() else {
                continue;
            };
            if created < started {
                continue;
            }
            let Some(path) = process_path(process.handle.as_raw_handle()) else {
                continue;
            };

            let via_steam = ancestor == AncestorKind::Steam || cfg.is_steam;
            match classify_game_path(&path, cfg) {
                PathMatch::Exact => exact_matches.push((process, via_steam)),
                PathMatch::Directory => dir_matches.push((process, via_steam)),
                PathMatch::None => {}
            }
        }

        if !exact_matches.is_empty() {
            let via_steam = exact_matches.iter().any(|(_, steam)| *steam);
            return FoundReplacements {
                processes: exact_matches.into_iter().map(|(p, _)| p).collect(),
                matched_exe: true,
                via_steam,
            };
        }

        if !dir_matches.is_empty() {
            let via_steam = dir_matches.iter().any(|(_, steam)| *steam);
            return FoundReplacements {
                processes: dir_matches.into_iter().map(|(p, _)| p).collect(),
                matched_exe: false,
                via_steam,
            };
        }

        FoundReplacements {
            processes: Vec::new(),
            matched_exe: false,
            via_steam: false,
        }
    }

    /// Find live child processes spawned by any previously tracked external PID.
    pub(super) fn find_descendant_processes(
        snapshot: &[ProcessSnapshotEntry],
        tracked_pids: &HashMap<u32, u64>,
    ) -> Vec<GameProcess> {
        let mut discovered = Vec::new();
        let mut known = tracked_pids.clone();
        // Repeat a few times in case a tracked process spawned grandchild -> great-grandchild
        // within one poll interval.
        for _ in 0..4 {
            let mut added_any = false;
            for entry in snapshot {
                if known.contains_key(&entry.pid)
                    || steam::is_steam_client_process_name(&entry.exe_name)
                    || steam::is_ignored_system_child_name(&entry.exe_name)
                {
                    continue;
                }
                let Some(&parent_created) = known.get(&entry.ppid) else {
                    continue;
                };
                let Ok(process) = GameProcess::open(entry.pid) else {
                    continue;
                };
                if !process.is_alive() {
                    continue;
                }
                let Some(created) = process.created_time() else {
                    continue;
                };
                // Guard against PID reuse after an earlier parent exited.
                if created < parent_created {
                    continue;
                }
                if let Some(path) = process_path(process.handle.as_raw_handle())
                    && steam::is_ignored_game_helper_exe(&path)
                {
                    continue;
                }
                known.insert(entry.pid, created);
                discovered.push(process);
                added_any = true;
            }
            if !added_any {
                break;
            }
        }
        discovered
    }

    pub(super) struct ProcessJob(OwnedHandle);
    impl ProcessJob {
        pub fn new() -> io::Result<Self> {
            // No KILL_ON_JOB_CLOSE: quitting the manager must leave the user's
            // game running. Handles are not inheritable and the job is unnamed.
            let handle = unsafe { CreateJobObjectW(null(), null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(unsafe { OwnedHandle::from_raw_handle(handle) }))
        }
        pub fn assign(&self, process: RawHandle) -> io::Result<()> {
            if unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), process) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
        pub fn active_processes(&self) -> io::Result<u32> {
            let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            if unsafe {
                QueryInformationJobObject(
                    self.0.as_raw_handle(),
                    JobObjectBasicAccountingInformation,
                    (&mut info as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                    size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                    null_mut(),
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(info.ActiveProcesses)
        }
        pub fn active_pids(&self) -> io::Result<Vec<u32>> {
            let mut capacity = 64usize;
            for _ in 0..4 {
                let header_bytes = size_of::<JOBOBJECT_BASIC_PROCESS_ID_LIST>();
                let total_bytes = header_bytes + capacity * size_of::<usize>();
                let word_len = total_bytes.div_ceil(size_of::<usize>());
                let mut buffer = vec![0usize; word_len];
                let ok = unsafe {
                    QueryInformationJobObject(
                        self.0.as_raw_handle(),
                        JobObjectBasicProcessIdList,
                        buffer.as_mut_ptr().cast(),
                        (word_len * size_of::<usize>()) as u32,
                        null_mut(),
                    )
                };
                if ok != 0 {
                    let list = unsafe { &*(buffer.as_ptr().cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>()) };
                    let count = list.NumberOfProcessIdsInList as usize;
                    let pids_ptr = list.ProcessIdList.as_ptr();
                    let pids = unsafe { std::slice::from_raw_parts(pids_ptr, count) };
                    return Ok(pids.iter().map(|&pid| pid as u32).collect());
                }
                let error = io::Error::last_os_error();
                if error.raw_os_error() == Some(ERROR_MORE_DATA as i32) {
                    let list = unsafe { &*(buffer.as_ptr().cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>()) };
                    capacity = (list.NumberOfAssignedProcesses as usize).max(capacity * 2) + 8;
                    continue;
                }
                return Err(error);
            }
            Err(io::Error::other("无法枚举作业中的活动进程"))
        }
        pub fn has_non_steam_processes(&self) -> io::Result<bool> {
            let pids = self.active_pids()?;
            if pids.is_empty() {
                return Ok(false);
            }
            let snapshot = snapshot_processes();
            let names: HashMap<u32, &str> = snapshot
                .iter()
                .map(|entry| (entry.pid, entry.exe_name.as_str()))
                .collect();
            Ok(pids.into_iter().any(|pid| {
                names
                    .get(&pid)
                    .is_none_or(|name| !steam::is_steam_client_process_name(name))
            }))
        }
        pub fn terminate(&self) -> io::Result<()> {
            if unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
        pub fn terminate_non_steam(&self) -> io::Result<()> {
            let pids = self.active_pids()?;
            if pids.is_empty() {
                return Ok(());
            }
            let snapshot = snapshot_processes();
            let names: HashMap<u32, &str> = snapshot
                .iter()
                .map(|entry| (entry.pid, entry.exe_name.as_str()))
                .collect();
            let contains_steam = pids.iter().any(|pid| {
                names
                    .get(pid)
                    .is_some_and(|name| steam::is_steam_client_process_name(name))
            });
            if !contains_steam {
                return self.terminate();
            }
            for pid in pids {
                if names
                    .get(&pid)
                    .is_some_and(|name| steam::is_steam_client_process_name(name))
                {
                    continue;
                }
                if let Ok(handle) = open_process(pid, PROCESS_TERMINATE) {
                    unsafe { TerminateProcess(handle.as_raw_handle(), 1) };
                }
            }
            Ok(())
        }
    }

    /// std's Child owns the process handle. Find the initial thread while the
    /// new process is still suspended, then resume it after job assignment.
    pub(super) fn resume_initial_thread(pid: u32) -> io::Result<()> {
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
        if snapshot == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
        let mut entry = THREADENTRY32 {
            dwSize: size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        let mut found = unsafe { Thread32First(snapshot.as_raw_handle(), &mut entry) };
        while found != 0 {
            if entry.th32OwnerProcessID == pid {
                let thread = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID) };
                if thread.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let thread = unsafe { OwnedHandle::from_raw_handle(thread) };
                if unsafe { ResumeThread(thread.as_raw_handle()) } == u32::MAX {
                    return Err(io::Error::last_os_error());
                }
                return Ok(());
            }
            entry.dwSize = size_of::<THREADENTRY32>() as u32;
            found = unsafe { Thread32Next(snapshot.as_raw_handle(), &mut entry) };
        }
        Err(io::Error::new(
            io::ErrorKind::NotFound,
            "找不到游戏启动线程",
        ))
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, Ordering},
    };
    use std::time::{Duration, Instant};

    fn fixture_exe() -> &'static PathBuf {
        static EXE: OnceLock<PathBuf> = OnceLock::new();
        EXE.get_or_init(|| {
            let dir =
                std::env::temp_dir().join(format!("koipage-chain-fixture-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let exe = dir.join("汉化 launcher fixture.exe");
            let output = Command::new("rustc")
                .arg(
                    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                        .join("src/launcher/test-fixtures/process-chain.rs"),
                )
                .args(["--edition=2024", "-o"])
                .arg(&exe)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            exe
        })
    }

    struct Fixture {
        dir: PathBuf,
    }
    impl Fixture {
        fn new(name: &str) -> Self {
            let dir = fixture_exe().parent().unwrap().join(name);
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self { dir }
        }
        fn new_steam(name: &str, app_id: u32) -> Self {
            let steamapps = fixture_exe()
                .parent()
                .unwrap()
                .join(format!("steam-lib-{name}"))
                .join("steamapps");
            let dir = steamapps.join("common").join(name);
            let _ = std::fs::remove_dir_all(steamapps.parent().unwrap());
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(
                steamapps.join(format!("appmanifest_{app_id}.acf")),
                format!(
                    "\"AppState\"\n{{\n\t\"appid\"\t\t\"{app_id}\"\n\t\"installdir\"\t\t\"{name}\"\n}}\n"
                ),
            )
            .unwrap();
            Self { dir }
        }
        fn command(&self) -> Command {
            let mut command = Command::new(fixture_exe());
            command
                .arg("launcher")
                .arg(&self.dir)
                .creation_flags(0x0800_0000);
            command
        }
        fn copy_exe(&self, name: &str) -> PathBuf {
            let exe = self.dir.join(name);
            if let Some(parent) = exe.parent() {
                std::fs::create_dir_all(parent).unwrap();
            }
            std::fs::copy(fixture_exe(), &exe).unwrap();
            exe
        }
        fn shell_exe(&self) -> PathBuf {
            self.copy_exe("game.exe")
        }
        fn shell_launcher(&self, exe: &Path) -> TrackedChild {
            let mut launcher = Command::new(exe);
            launcher.arg("shell-launcher").arg(&self.dir);
            let mut tracked = TrackedChild::spawn(&mut launcher, LaunchTargetHint::exe(exe)).unwrap();
            // The test process plays the role of Explorer. Its game is outside
            // the job that owns the initial launcher.
            if let Some(cfg) = tracked.handoff.as_mut() {
                cfg.shell_pid = Some(std::process::id());
            }
            tracked
        }
        fn steam_launcher(&self, exe: &Path, exit_code: i32) -> TrackedChild {
            let mut launcher = Command::new(exe);
            launcher
                .arg("steam-restart")
                .arg(&self.dir)
                .arg(exit_code.to_string());
            let mut tracked = TrackedChild::spawn(
                &mut launcher,
                LaunchTargetHint {
                    game_exe: Some(exe),
                    entry_path: Some(exe),
                    install_path: Some(&self.dir),
                },
            )
            .unwrap();
            // The test process plays the role of `steam.exe` spawning the
            // relaunched game outside the manager's Job Object.
            let cfg = tracked.handoff.as_mut().expect("Steam game must create handoff config");
            assert!(cfg.is_steam);
            cfg.extra_launcher_pids.push(std::process::id());
            cfg.steam_was_running_at_launch = true;
            cfg.steam_state_probe = Box::new(|_, _| SteamAppState::default());
            tracked
        }
        fn wait_until(&self, mut condition: impl FnMut() -> bool) {
            let deadline = Instant::now() + Duration::from_secs(6);
            while !condition() {
                assert!(
                    Instant::now() < deadline,
                    "fixture condition timed out: {}",
                    self.dir.display()
                );
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::write(self.dir.join("finish"), "done");
        }
    }

    #[test]
    fn self_exiting_launcher_keeps_tracking_its_game_grandchild() {
        let fixture = Fixture::new("natural-exit");
        let mut tracked = TrackedChild::spawn(&mut fixture.command(), LaunchTargetHint::none()).unwrap();
        fixture.wait_until(|| {
            tracked.child.try_wait().unwrap().is_some() && fixture.dir.join("game-ready").is_file()
        });
        let alive_after_launcher_exit = tracked.try_wait().unwrap().is_none();
        std::fs::write(fixture.dir.join("finish"), "done").unwrap();
        fixture.wait_until(|| tracked.try_wait().unwrap().is_some());
        assert!(
            alive_after_launcher_exit,
            "the game is still alive after both bootstrap executables exit"
        );
    }

    #[test]
    fn stopping_after_launcher_exit_terminates_the_game_without_stopping_another_launch() {
        let fixture = Fixture::new("manual-stop");
        let other = Fixture::new("unrelated-game");
        let mut unrelated = Command::new(fixture_exe())
            .arg("game")
            .arg(&other.dir)
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        let mut tracked = TrackedChild::spawn(&mut fixture.command(), LaunchTargetHint::none()).unwrap();
        fixture.wait_until(|| {
            tracked.child.try_wait().unwrap().is_some() && fixture.dir.join("game-ready").is_file()
        });
        other.wait_until(|| other.dir.join("game-ready").is_file());
        let pid: u32 = std::fs::read_to_string(fixture.dir.join("game-ready"))
            .unwrap()
            .parse()
            .unwrap();
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject,
        };
        let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        assert!(!handle.is_null());
        let game = unsafe { OwnedHandle::from_raw_handle(handle) };
        tracked.kill().unwrap();
        tracked.wait().unwrap();
        let game_exited =
            unsafe { WaitForSingleObject(game.as_raw_handle(), 1000) } == WAIT_OBJECT_0;
        let other_still_running = unrelated.try_wait().unwrap().is_none();
        std::fs::write(other.dir.join("finish"), "done").unwrap();
        unrelated.wait().unwrap();
        assert!(
            game_exited,
            "the game must be stopped even though its original launcher is gone"
        );
        assert!(
            other_still_running,
            "another game session must not be terminated"
        );
    }

    #[test]
    fn closing_the_tracker_does_not_kill_the_game() {
        let fixture = Fixture::new("manager-close");
        let mut tracked = TrackedChild::spawn(&mut fixture.command(), LaunchTargetHint::none()).unwrap();
        fixture.wait_until(|| {
            tracked.child.try_wait().unwrap().is_some() && fixture.dir.join("game-ready").is_file()
        });
        drop(tracked);
        // The game acknowledges this signal only after the manager's tracker
        // and job handle have been closed.
        std::fs::write(fixture.dir.join("finish"), "done").unwrap();
        fixture.wait_until(|| fixture.dir.join("game-ended").is_file());
    }

    #[test]
    fn shell_relaunch_tracks_the_exact_new_game_and_stops_only_that_process() {
        let fixture = Fixture::new("shell-relaunch");
        let other = Fixture::new("older-instance");
        let exe = fixture.shell_exe();
        let mut older = Command::new(&exe)
            .arg("game")
            .arg(&other.dir)
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        other.wait_until(|| other.dir.join("game-ready").is_file());

        let mut tracked = fixture.shell_launcher(&exe);
        let mut game = Command::new(&exe)
            .arg("game")
            .arg(&fixture.dir)
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        std::fs::write(fixture.dir.join("replaced"), "done").unwrap();
        fixture.wait_until(|| tracked.child.try_wait().unwrap().is_some());
        // Stop before the watcher polls the job, including when job accounting
        // has not yet caught up with the launcher exit.
        tracked.kill().unwrap();
        assert_eq!(tracked.tracked_external.len(), 1);
        assert_eq!(tracked.tracked_external[0].id(), game.id());
        assert!(!tracked.wait().unwrap().success());
        assert!(!game.wait().unwrap().success());
        assert!(older.try_wait().unwrap().is_none());
        std::fs::write(other.dir.join("finish"), "done").unwrap();
        older.wait().unwrap();
    }

    #[test]
    fn shell_relaunch_can_start_after_the_launcher_exits_and_the_watcher_polls() {
        let fixture = Fixture::new("delayed-shell-relaunch");
        let exe = fixture.shell_exe();
        let mut tracked = fixture.shell_launcher(&exe);
        std::fs::write(fixture.dir.join("replaced"), "done").unwrap();
        fixture.wait_until(|| {
            tracked.child.try_wait().unwrap().is_some()
                && tracked.job.active_processes().unwrap() == 0
        });
        assert!(
            tracked.try_wait().unwrap().is_none(),
            "keep the session open for a shell handoff"
        );

        let mut game = Command::new(&exe)
            .arg("game")
            .arg(&fixture.dir)
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        fixture.wait_until(|| fixture.dir.join("game-ready").is_file());
        assert!(tracked.try_wait().unwrap().is_none());
        assert_eq!(tracked.tracked_external.len(), 1);
        assert_eq!(tracked.tracked_external[0].id(), game.id());

        std::fs::write(fixture.dir.join("finish"), "done").unwrap();
        assert!(game.wait().unwrap().success());
        assert!(tracked.wait().unwrap().success());
    }

    #[test]
    fn waiting_for_a_missing_shell_replacement_does_not_add_play_time() {
        let fixture = Fixture::new("no-shell-relaunch");
        let exe = fixture.shell_exe();
        let start = Instant::now();
        let mut tracked = fixture.shell_launcher(&exe);
        std::fs::write(fixture.dir.join("replaced"), "done").unwrap();
        fixture.wait_until(|| {
            tracked.child.try_wait().unwrap().is_some()
                && tracked.job.active_processes().unwrap() == 0
        });
        assert!(tracked.try_wait().unwrap().is_none());
        let elapsed_at_exit = tracked.elapsed_since(start);
        fixture.wait_until(|| tracked.try_wait().unwrap().is_some());
        assert_eq!(tracked.elapsed_since(start), elapsed_at_exit);
    }

    #[test]
    fn handoff_matching_accepts_non_canonical_image_path_spelling() {
        let fixture = Fixture::new("handoff-path-spelling");
        let exe = fixture.shell_exe();
        let sub = fixture.dir.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        // Same file as `exe`, but spelled the way QueryFullProcessImageNameW
        // may report it on runners where the raw path is not canonical.
        let alternate = sub.join("..").join("game.exe");
        let canonical_exe = std::fs::canonicalize(&exe).unwrap();
        let canonical_dir = std::fs::canonicalize(&fixture.dir).unwrap();
        assert_ne!(alternate, canonical_exe);

        let mut cfg = HandoffConfig {
            game_exe: Some(canonical_exe),
            game_dir: None,
            shell_pid: None,
            extra_launcher_pids: Vec::new(),
            is_steam: false,
            steam_app_id: None,
            steam_was_running_at_launch: false,
            steam_app_was_running_at_launch: false,
            preexisting_pids: HashSet::new(),
            steam_handoff_grace: Duration::from_secs(1),
            steam_cold_start_grace: Duration::from_secs(1),
            steam_chain_grace: Duration::from_secs(1),
            steam_registry_confirm_delay: Duration::from_secs(1),
            steam_state_probe: Box::new(|_, _| SteamAppState::default()),
        };
        assert_eq!(
            windows::classify_game_path(&alternate, &cfg),
            windows::PathMatch::Exact
        );

        // A different executable in the game directory only matches for Steam.
        cfg.game_exe = Some(fixture.dir.join("other.exe"));
        assert_eq!(
            windows::classify_game_path(&alternate, &cfg),
            windows::PathMatch::None
        );
        cfg.is_steam = true;
        cfg.game_dir = Some(canonical_dir);
        assert_eq!(
            windows::classify_game_path(&alternate, &cfg),
            windows::PathMatch::Directory
        );
    }

    #[test]
    fn steam_relaunch_with_nonzero_restart_exit_tracks_restarted_game() {
        let fixture = Fixture::new_steam("SteamRestartExit1", 1230140);
        let exe = fixture.shell_exe();
        let mut tracked = fixture.steam_launcher(&exe, 1);
        assert_eq!(
            tracked.handoff.as_ref().and_then(|c| c.steam_app_id),
            Some(1230140)
        );
        std::fs::write(fixture.dir.join("replaced"), "done").unwrap();
        fixture.wait_until(|| {
            tracked.child.try_wait().unwrap().is_some()
                && tracked.job.active_processes().unwrap() == 0
        });
        // Even though the direct launch exited with code 1 (standard
        // `SteamAPI_RestartAppIfNecessary` behavior), the tracker keeps waiting.
        assert!(tracked.try_wait().unwrap().is_none());

        let mut relaunched = Command::new(&exe)
            .arg("game")
            .arg(&fixture.dir)
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        fixture.wait_until(|| fixture.dir.join("game-ready").is_file());
        assert!(tracked.try_wait().unwrap().is_none());
        assert_eq!(tracked.tracked_external.len(), 1);
        assert_eq!(tracked.tracked_external[0].id(), relaunched.id());

        std::fs::write(fixture.dir.join("finish"), "done").unwrap();
        assert!(relaunched.wait().unwrap().success());
        assert!(tracked.wait().unwrap().success());
    }

    #[test]
    fn steam_relaunch_follows_different_exe_in_game_dir_and_its_child_chain() {
        let fixture = Fixture::new_steam("SteamLauncherChain", 222222);
        let configured_exe = fixture.copy_exe("game.exe");
        let steam_launcher_exe = fixture.copy_exe("Launcher.exe");
        let real_game_exe = fixture.copy_exe(r"bin\RealGame.exe");
        let mut tracked = fixture.steam_launcher(&configured_exe, 0);
        std::fs::write(fixture.dir.join("replaced"), "done").unwrap();
        fixture.wait_until(|| {
            tracked.child.try_wait().unwrap().is_some()
                && tracked.job.active_processes().unwrap() == 0
        });
        assert!(tracked.try_wait().unwrap().is_none());

        // Steam starts `Launcher.exe` (different from configured `game.exe`),
        // which spawns `bin\RealGame.exe` and exits immediately.
        let mut launcher = Command::new(&steam_launcher_exe)
            .arg("spawn-target")
            .arg(&fixture.dir)
            .arg(&real_game_exe)
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        fixture.wait_until(|| fixture.dir.join("game-ready").is_file());
        assert!(launcher.wait().unwrap().success());
        assert!(
            tracked.try_wait().unwrap().is_none(),
            "tracker must adopt RealGame.exe even after Steam's Launcher.exe exited"
        );
        let real_pid: u32 = std::fs::read_to_string(fixture.dir.join("game-ready"))
            .unwrap()
            .parse()
            .unwrap();
        assert!(
            tracked.tracked_external.iter().any(|p| p.id() == real_pid),
            "tracked external processes must include RealGame.exe"
        );

        std::fs::write(fixture.dir.join("finish"), "done").unwrap();
        fixture.wait_until(|| tracked.try_wait().unwrap().is_some());
    }

    #[test]
    fn steam_adopted_launcher_keeps_tracking_its_spawned_game_after_launcher_exits() {
        let fixture = Fixture::new_steam("SteamAdoptedLauncherChain", 222223);
        let configured_exe = fixture.copy_exe("game.exe");
        let steam_launcher_exe = fixture.copy_exe("Launcher.exe");
        let real_game_exe = fixture.copy_exe(r"bin\RealGame.exe");
        let mut tracked = fixture.steam_launcher(&configured_exe, 0);
        std::fs::write(fixture.dir.join("replaced"), "done").unwrap();
        fixture.wait_until(|| {
            tracked.child.try_wait().unwrap().is_some()
                && tracked.job.active_processes().unwrap() == 0
        });

        let mut launcher = Command::new(&steam_launcher_exe)
            .arg("wait-then-spawn-target")
            .arg(&fixture.dir)
            .arg(&real_game_exe)
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        fixture.wait_until(|| fixture.dir.join("launcher-ready").is_file());
        // First adopt `Launcher.exe` while it is running.
        assert!(tracked.try_wait().unwrap().is_none());
        assert!(tracked.tracked_external.iter().any(|p| p.id() == launcher.id()));

        // Now `Launcher.exe` spawns `bin\RealGame.exe` and exits.
        std::fs::write(fixture.dir.join("handoff"), "done").unwrap();
        fixture.wait_until(|| fixture.dir.join("game-ready").is_file());
        assert!(launcher.wait().unwrap().success());
        assert!(
            tracked.try_wait().unwrap().is_none(),
            "tracker must follow RealGame.exe after adopted Launcher.exe exits"
        );
        let real_pid: u32 = std::fs::read_to_string(fixture.dir.join("game-ready"))
            .unwrap()
            .parse()
            .unwrap();
        assert!(tracked.tracked_external.iter().any(|p| p.id() == real_pid));

        std::fs::write(fixture.dir.join("finish"), "done").unwrap();
        fixture.wait_until(|| tracked.try_wait().unwrap().is_some());
    }

    #[test]
    fn steam_relaunch_tracks_multiprocess_game_and_stops_all_instances() {
        let fixture = Fixture::new_steam("SteamMultiProc", 333333);
        let exe = fixture.copy_exe("nw.exe");
        let mut tracked = fixture.steam_launcher(&exe, 0);
        std::fs::write(fixture.dir.join("replaced"), "done").unwrap();
        fixture.wait_until(|| {
            tracked.child.try_wait().unwrap().is_some()
                && tracked.job.active_processes().unwrap() == 0
        });

        let dir_a = fixture.dir.join("proc-a");
        let dir_b = fixture.dir.join("proc-b");
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();
        let mut proc_a = Command::new(&exe)
            .arg("game")
            .arg(&dir_a)
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        let mut proc_b = Command::new(&exe)
            .arg("game")
            .arg(&dir_b)
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        fixture.wait_until(|| dir_a.join("game-ready").is_file() && dir_b.join("game-ready").is_file());

        assert!(tracked.try_wait().unwrap().is_none());
        assert_eq!(tracked.tracked_external.len(), 2);

        tracked.kill().unwrap();
        tracked.wait().unwrap();
        assert!(!proc_a.wait().unwrap().success());
        assert!(!proc_b.wait().unwrap().success());
    }

    #[test]
    fn steam_registry_fallback_tracks_game_when_process_not_matched_and_freezes_missing_grace() {
        let fixture = Fixture::new_steam("SteamRegistryFallback", 444444);
        let exe = fixture.shell_exe();
        let running_flag = Arc::new(AtomicBool::new(false));
        let updating_flag = Arc::new(AtomicBool::new(true));

        let mut tracked = fixture.steam_launcher(&exe, 1);
        {
            let cfg = tracked.handoff.as_mut().unwrap();
            cfg.steam_handoff_grace = Duration::from_millis(200);
            let r = Arc::clone(&running_flag);
            let u = Arc::clone(&updating_flag);
            cfg.steam_state_probe = Box::new(move |_, _| SteamAppState {
                steam_running: true,
                app_running: r.load(Ordering::SeqCst),
                app_updating: u.load(Ordering::SeqCst),
            });
        }
        std::fs::write(fixture.dir.join("replaced"), "done").unwrap();
        fixture.wait_until(|| {
            tracked.child.try_wait().unwrap().is_some()
                && tracked.job.active_processes().unwrap() == 0
        });

        // While Steam reports `Updating = 1` (e.g. Steam Cloud sync), session
        // stays alive past `steam_handoff_grace` (200ms).
        assert!(tracked.try_wait().unwrap().is_none());
        std::thread::sleep(Duration::from_millis(260));
        assert!(tracked.try_wait().unwrap().is_none());

        // Steam flips to `Running = 1` (e.g. external/elevated runtime).
        updating_flag.store(false, Ordering::SeqCst);
        running_flag.store(true, Ordering::SeqCst);
        assert!(tracked.try_wait().unwrap().is_none());
        assert!(tracked.steam_registry_fallback_active);
        assert!(tracked.pending_exit_since.is_none());

        // Steam flips back to `Running = 0`: session settles cleanly with exit code 0.
        running_flag.store(false, Ordering::SeqCst);
        let status = tracked.try_wait().unwrap().expect("session should exit when Steam stops");
        assert!(status.success());
    }

    #[test]
    fn missing_steam_replacement_does_not_add_phantom_play_time() {
        let fixture = Fixture::new_steam("SteamNoReplacement", 555555);
        let exe = fixture.shell_exe();
        let start = Instant::now();
        let mut tracked = fixture.steam_launcher(&exe, 1);
        tracked.handoff.as_mut().unwrap().steam_handoff_grace = Duration::from_millis(250);
        std::fs::write(fixture.dir.join("replaced"), "done").unwrap();
        fixture.wait_until(|| {
            tracked.child.try_wait().unwrap().is_some()
                && tracked.job.active_processes().unwrap() == 0
        });
        assert!(tracked.try_wait().unwrap().is_none());
        let elapsed_at_exit = tracked.elapsed_since(start);
        fixture.wait_until(|| tracked.try_wait().unwrap().is_some());
        assert_eq!(tracked.elapsed_since(start), elapsed_at_exit);
    }
}
