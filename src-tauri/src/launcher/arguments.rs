use super::*;

/// Split a command-line string into arguments, honouring double quotes.
///
/// `launch_args` is a single free-text field, so it is parsed with the same
/// conventions `CommandLineToArgvW` uses for simple cases: whitespace separates
/// arguments, `"..."` groups them, and `\"` is a literal quote.
pub fn split_args(input: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut has_content = false;

    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\\' if chars.peek() == Some(&'"') => {
                current.push('"');
                has_content = true;
                chars.next();
            }
            '"' => {
                // Toggle quoting; remember that an empty `""` is still an arg.
                in_quotes = !in_quotes;
                has_content = true;
            }
            c if c.is_whitespace() && !in_quotes => {
                if has_content {
                    args.push(std::mem::take(&mut current));
                    has_content = false;
                }
            }
            c => {
                current.push(c);
                has_content = true;
            }
        }
    }
    if has_content {
        args.push(current);
    }
    args
}

/// The directory a process should start in: the explicit `workdir`, else the
/// executable's parent directory, else the current directory.
pub(super) fn resolve_workdir(exe: &Path, workdir: Option<&str>) -> PathBuf {
    if let Some(dir) = workdir.map(str::trim).filter(|d| !d.is_empty()) {
        return PathBuf::from(dir);
    }
    exe.parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Is this a Windows batch launcher (`.bat` / `.cmd`)?
///
/// Patches occasionally ship as a batch file that sets up the environment and
/// starts the real executable. `CreateProcess` cannot run those directly, so
/// [`launch_game`] wraps them in `cmd.exe`.
pub fn is_script(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            extension.eq_ignore_ascii_case("bat") || extension.eq_ignore_ascii_case("cmd")
        })
}

/// Build the `cmd.exe` invocation for a batch launcher.
///
/// `/D` skips AutoRun commands, `/C` runs the script and exits. The arguments
/// stay separate so the standard Windows quoting handles spaces and quotes.
pub(super) fn script_command(script: &Path, args: &[String]) -> CmdResult<(PathBuf, Vec<String>)> {
    let command_interpreter = std::env::var_os("COMSPEC")
        .map(PathBuf::from)
        .filter(|path| path.is_file())
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows\System32\cmd.exe"));
    if !command_interpreter.is_file() {
        return Err(CmdError("找不到 cmd.exe，无法启动 .bat/.cmd 脚本".into()));
    }
    let mut command = vec![
        "/D".to_string(),
        "/C".to_string(),
        "call".to_string(),
        script.to_string_lossy().into_owned(),
    ];
    command.extend(args.iter().cloned());
    Ok((command_interpreter, command))
}
