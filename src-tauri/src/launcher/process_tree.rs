//! Track a single launch independently of the launcher's own lifetime.
use std::io;
use std::path::Path;
use std::process::{Child, Command, ExitStatus};
use std::time::{Duration, Instant};

#[cfg(windows)]
const SHELL_HANDOFF_GRACE: Duration = Duration::from_secs(2);

pub(super) struct TrackedChild {
    child: Child,
    #[cfg(windows)]
    job: windows::ProcessJob,
    #[cfg(windows)]
    reported_handoff: bool,
    #[cfg(windows)]
    shell_handoff: Option<(std::path::PathBuf, u32)>,
    #[cfg(windows)]
    replacement: Option<windows::GameProcess>,
    #[cfg(windows)]
    pending_exit_since: Option<Instant>,
}

impl TrackedChild {
    pub fn spawn(command: &mut Command, _game_exe: Option<&Path>) -> io::Result<Self> {
        #[cfg(windows)]
        {
            use std::os::windows::{io::AsRawHandle, process::CommandExt};
            use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED};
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
            return Ok(Self {
                child,
                job,
                reported_handoff: false,
                shell_handoff: _game_exe
                    .zip(windows::shell_pid())
                    .map(|(path, pid)| (path.to_path_buf(), pid)),
                replacement: None,
                pending_exit_since: None,
            });
        }
        #[cfg(not(windows))]
        Ok(Self {
            child: command.spawn()?,
        })
    }
    pub fn id(&self) -> u32 {
        self.child.id()
    }

    pub fn elapsed_since(&self, start: Instant) -> Duration {
        #[cfg(windows)]
        if let Some(exit) = self.pending_exit_since {
            return exit.saturating_duration_since(start);
        }
        start.elapsed()
    }

    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        let status = self.child.try_wait()?;
        #[cfg(windows)]
        {
            let active = self.job.active_processes()?;
            if active > 0 {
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
            if let Some(status) = status {
                if self.follow_shell_handoff(status, true) {
                    return Ok(None);
                }
            }
            if let Some(replacement) = &self.replacement {
                return replacement.try_wait();
            }
        }
        Ok(status)
    }

    #[cfg(windows)]
    fn follow_shell_handoff(&mut self, status: ExitStatus, allow_retry: bool) -> bool {
        use std::os::windows::io::AsRawHandle;
        let Some((path, shell_pid)) = &self.shell_handoff else {
            return false;
        };
        if !status.success() {
            self.shell_handoff = None;
            return false;
        }

        match windows::find_shell_replacement(self.child.as_raw_handle(), path, *shell_pid) {
            windows::ShellReplacement::Unique(replacement) => {
                crate::logging::record(
                    "INFO",
                    "launcher",
                    &format!(
                        "继续追踪 Windows 桌面启动的游戏进程 root_pid={} pid={}",
                        self.id(),
                        replacement.id()
                    ),
                );
                self.replacement = Some(replacement);
                self.pending_exit_since = None;
            }
            windows::ShellReplacement::Missing if allow_retry => {
                // Keep the launch registered while Explorer starts the game.
                // Use the first empty-job observation for timing if no game arrives.
                let exit = self.pending_exit_since.get_or_insert_with(Instant::now);
                if exit.elapsed() < SHELL_HANDOFF_GRACE {
                    return true;
                }
            }
            _ => {}
        }
        self.shell_handoff = None;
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
            self.job.terminate()?;
            // The launcher may have exited cleanly just before the stop. Check
            // for its replacement before returning to the caller's wait loop.
            let status = self.child.wait()?;
            self.follow_shell_handoff(status, false);
            if let Some(replacement) = &self.replacement {
                replacement.kill()?;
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
        io,
        mem::size_of,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
        os::windows::{ffi::OsStringExt, process::ExitStatusExt},
        path::{Path, PathBuf},
        process::ExitStatus,
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::{
        Foundation::{FILETIME, INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
                TH32CS_SNAPPROCESS, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
            },
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
                JobObjectBasicAccountingInformation, QueryInformationJobObject, TerminateJobObject,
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

    pub(super) fn shell_pid() -> Option<u32> {
        let desktop = unsafe { GetShellWindow() };
        let mut pid = 0;
        if !desktop.is_null() {
            unsafe { GetWindowThreadProcessId(desktop, &mut pid) };
        }
        (pid != 0).then_some(pid)
    }

    pub(super) struct GameProcess(OwnedHandle);

    impl GameProcess {
        pub fn id(&self) -> u32 {
            unsafe { GetProcessId(self.0.as_raw_handle()) }
        }

        pub fn try_wait(&self) -> io::Result<Option<ExitStatus>> {
            let handle = self.0.as_raw_handle();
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
        let mut buffer = [0u16; 32768];
        let mut len = buffer.len() as u32;
        if unsafe { QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut len) } == 0 {
            return None;
        }
        let path = std::ffi::OsString::from_wide(&buffer[..len as usize]);
        std::fs::canonicalize(path).ok()
    }

    pub(super) enum ShellReplacement {
        Missing,
        Unique(GameProcess),
        Ambiguous,
    }

    pub(super) fn find_shell_replacement(
        root: RawHandle,
        game_exe: &Path,
        shell_pid: u32,
    ) -> ShellReplacement {
        // Explorer can create the replacement on either side of the launcher
        // exit. Require a unique live process with the configured game image.
        const TICKS_PER_MILLISECOND: u64 = 10_000;
        let Some((started, exited)) = process_times(root) else {
            return ShellReplacement::Missing;
        };
        let earliest = started.max(exited.saturating_sub(1000 * TICKS_PER_MILLISECOND));
        let latest = exited
            .saturating_add(super::SHELL_HANDOFF_GRACE.as_millis() as u64 * TICKS_PER_MILLISECOND);
        let Ok(game_exe) = std::fs::canonicalize(game_exe) else {
            return ShellReplacement::Missing;
        };
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot == INVALID_HANDLE_VALUE {
            return ShellReplacement::Missing;
        }
        let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut present = unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut entry) };
        let mut replacement = None;
        while present != 0 {
            if entry.th32ParentProcessID == shell_pid {
                if let Ok(handle) = open_process(
                    entry.th32ProcessID,
                    PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                ) {
                    let raw = handle.as_raw_handle();
                    if unsafe { WaitForSingleObject(raw, 0) } == WAIT_TIMEOUT
                        && process_times(raw)
                            .is_some_and(|(created, _)| (earliest..=latest).contains(&created))
                        && process_path(raw).as_deref() == Some(game_exe.as_path())
                    {
                        if replacement.is_some() {
                            return ShellReplacement::Ambiguous;
                        }
                        replacement = Some(GameProcess(handle));
                    }
                }
            }
            present = unsafe { Process32NextW(snapshot.as_raw_handle(), &mut entry) };
        }
        replacement.map_or(ShellReplacement::Missing, ShellReplacement::Unique)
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
        pub fn terminate(&self) -> io::Result<()> {
            if unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) } == 0 {
                return Err(io::Error::last_os_error());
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
    use std::sync::OnceLock;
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
            std::fs::create_dir(&dir).unwrap();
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
        fn shell_exe(&self) -> PathBuf {
            let exe = self.dir.join("game.exe");
            std::fs::copy(fixture_exe(), &exe).unwrap();
            exe
        }
        fn shell_launcher(&self, exe: &Path) -> TrackedChild {
            let mut launcher = Command::new(exe);
            launcher.arg("shell-launcher").arg(&self.dir);
            let mut tracked = TrackedChild::spawn(&mut launcher, Some(exe)).unwrap();
            // The test process plays the role of Explorer. Its game is outside
            // the job that owns the initial launcher.
            tracked.shell_handoff = Some((exe.to_path_buf(), std::process::id()));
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
        let mut tracked = TrackedChild::spawn(&mut fixture.command(), None).unwrap();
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
        let mut tracked = TrackedChild::spawn(&mut fixture.command(), None).unwrap();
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
        let mut tracked = TrackedChild::spawn(&mut fixture.command(), None).unwrap();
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
        assert_eq!(tracked.replacement.as_ref().unwrap().id(), game.id());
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
        assert_eq!(tracked.replacement.as_ref().unwrap().id(), game.id());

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
}
