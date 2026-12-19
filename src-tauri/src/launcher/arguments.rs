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

const UNSAFE_CMD_METACHARS: &[char] = &['&', '|', '^', '%', '!', '<', '>', '\r', '\n'];

fn reject_cmd_metachars(value: &str, label: &str) -> CmdResult<()> {
    if value.chars().any(|ch| UNSAFE_CMD_METACHARS.contains(&ch)) {
        return Err(CmdError(format!(
            "{label}包含不安全的命令行特殊字符（& | ^ % ! < >），出于安全考虑已拒绝启动"
        )));
    }
    Ok(())
}

/// Build the `cmd.exe` invocation for a batch launcher.
///
/// `/D` skips AutoRun commands, `/C` runs the script and exits. Rejects
/// `cmd.exe` metacharacters (`&`, `|`, `^`, `%`, `!`, `<`, `>`, newlines) in
/// both the script path and arguments to prevent shell command injection.
pub(super) fn script_command(script: &Path, args: &[String]) -> CmdResult<(PathBuf, Vec<String>)> {
    let script_text = script.to_string_lossy();
    reject_cmd_metachars(&script_text, "启动脚本路径")?;
    for arg in args {
        reject_cmd_metachars(arg, "启动参数")?;
    }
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
        script_text.into_owned(),
    ];
    command.extend(args.iter().cloned());
    Ok((command_interpreter, command))
}

#[cfg(test)]
mod script_security_tests {
    use super::*;

    #[test]
    fn rejects_cmd_metacharacters_in_script_path_and_args() {
        for bad in ["&", "|", "^", "%PATH%", "!VAR!", "<in", ">out", "a\nb", "a\rb"] {
            let script = PathBuf::from(format!(r"E:\games\launch{bad}.bat"));
            assert!(
                script_command(&script, &[]).is_err(),
                "script path with {bad:?} must be rejected"
            );
            let ok_script = PathBuf::from(r"E:\games\launch.bat");
            assert!(
                script_command(&ok_script, &[format!("arg{bad}")]).is_err(),
                "arg with {bad:?} must be rejected"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn allows_safe_script_path_and_args() {
        let script = PathBuf::from(r"E:\games\My Game\start.bat");
        let (cmd, args) = script_command(&script, &["--fullscreen".into(), "foo=bar".into()])
            .expect("safe script command should succeed");
        assert!(cmd.is_file());
        assert_eq!(args[0], "/D");
        assert_eq!(args[1], "/C");
        assert_eq!(args[2], "call");
        assert_eq!(args[3], r"E:\games\My Game\start.bat");
        assert_eq!(args[4], "--fullscreen");
        assert_eq!(args[5], "foo=bar");
    }
}
