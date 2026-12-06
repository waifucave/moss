// The helper's arguments, and the command line it builds for the shell. Everything it starts comes from its argv:
// no environment variable, file or registry value is read to decide what runs or where.
//
//   moss-conpty --cols <n> --rows <n> --cwd <absolute folder> -- <absolute program> [arguments…]
//   moss-conpty --utf8-console     (internal: the helper starts itself this way on the new console, to set its code
//                                   pages to UTF-8 before the shell runs; it touches nothing else)

use crate::frame::MAX_DIMENSION;

#[derive(Debug, PartialEq, Eq)]
pub struct Run {
    pub cols: u16,
    pub rows: u16,
    pub cwd: String,
    pub program: String,
    pub args: Vec<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Mode {
    Utf8Console,
    Run(Run),
}

/// A Windows path that names a drive or a share from its root: `C:\…`, `C:/…` or `\\…`. A bare name or a relative
/// path is refused, so nothing is looked up on the PATH or against the current folder.
pub fn is_absolute_windows(p: &str) -> bool {
    let b = p.as_bytes();
    (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')) || p.starts_with("\\\\")
}

fn size(v: Option<&String>, name: &str) -> Result<u16, String> {
    let v = v.ok_or_else(|| format!("{name} needs a value"))?;
    match v.parse::<u16>() {
        Ok(n) if n >= 1 && n <= MAX_DIMENSION => Ok(n),
        _ => Err(format!("{name} must be a number from 1 to {MAX_DIMENSION}")),
    }
}

pub fn parse(argv: &[String]) -> Result<Mode, String> {
    if argv.len() == 1 && argv[0] == "--utf8-console" {
        return Ok(Mode::Utf8Console);
    }
    let (mut cols, mut rows, mut cwd) = (None, None, None);
    let mut i = 0;
    while i < argv.len() {
        let flag = argv[i].as_str();
        let value = argv.get(i + 1);
        match flag {
            "--" => break,
            "--cols" if cols.is_none() => cols = Some(size(value, "--cols")?),
            "--rows" if rows.is_none() => rows = Some(size(value, "--rows")?),
            "--cwd" if cwd.is_none() => cwd = Some(value.ok_or("--cwd needs a value")?.clone()),
            "--cols" | "--rows" | "--cwd" => return Err(format!("{flag} is given twice")),
            other => return Err(format!("unknown argument {other:?}")),
        }
        i += 2;
    }
    if i >= argv.len() {
        return Err("no `--` before the program".into());
    }
    let program = argv.get(i + 1).ok_or("no program after `--`")?.clone();
    let cwd = cwd.ok_or("no --cwd")?;
    if !is_absolute_windows(&program) {
        return Err("the program must be an absolute path".into());
    }
    if !is_absolute_windows(&cwd) {
        return Err("--cwd must be an absolute path".into());
    }
    Ok(Mode::Run(Run { cols: cols.ok_or("no --cols")?, rows: rows.ok_or("no --rows")?, cwd, program, args: argv[i + 2..].to_vec() }))
}

/// One argument as the C runtime's argv parser (and CommandLineToArgvW) reads it back: quoted when it is empty or
/// holds a space, tab, newline or quote; backslashes doubled only before a quote or the closing quote.
pub fn quote(arg: &str) -> String {
    if !arg.is_empty() && !arg.contains([' ', '\t', '\n', '\u{b}', '"']) {
        return arg.to_string();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut slashes = 0usize;
    for c in arg.chars() {
        match c {
            '\\' => slashes += 1,
            '"' => {
                out.extend(std::iter::repeat('\\').take(slashes * 2 + 1));
                out.push('"');
                slashes = 0;
            }
            _ => {
                out.extend(std::iter::repeat('\\').take(slashes));
                out.push(c);
                slashes = 0;
            }
        }
    }
    out.extend(std::iter::repeat('\\').take(slashes * 2));
    out.push('"');
    out
}

/// The program and its arguments as one command line.
pub fn command_line(program: &str, args: &[String]) -> String {
    let mut parts = vec![quote(program)];
    parts.extend(args.iter().map(|a| quote(a)));
    parts.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn a_full_run() {
        assert_eq!(
            parse(&s(&["--cols", "100", "--rows", "30", "--cwd", "C:\\work dir", "--", "C:\\Program Files\\PowerShell\\7\\pwsh.exe", "-NoLogo"])),
            Ok(Mode::Run(Run { cols: 100, rows: 30, cwd: "C:\\work dir".into(), program: "C:\\Program Files\\PowerShell\\7\\pwsh.exe".into(), args: s(&["-NoLogo"]) }))
        );
        // Flags in any order; arguments after the program are the program's, even ones that look like flags.
        assert_eq!(
            parse(&s(&["--cwd", "D:/x", "--rows", "1", "--cols", "2", "--", "\\\\srv\\share\\cmd.exe", "--cols", "--"])),
            Ok(Mode::Run(Run { cols: 2, rows: 1, cwd: "D:/x".into(), program: "\\\\srv\\share\\cmd.exe".into(), args: s(&["--cols", "--"]) }))
        );
        assert_eq!(parse(&s(&["--utf8-console"])), Ok(Mode::Utf8Console));
    }

    #[test]
    fn refusals() {
        let ok = ["--cols", "80", "--rows", "24", "--cwd", "C:\\", "--", "C:\\Windows\\System32\\cmd.exe"];
        assert!(parse(&s(&ok)).is_ok());
        for bad in [
            vec!["--cols", "80", "--rows", "24", "--cwd", "C:\\", "--", "cmd.exe"],
            vec!["--cols", "80", "--rows", "24", "--cwd", "C:\\", "--", "..\\cmd.exe"],
            vec!["--cols", "80", "--rows", "24", "--cwd", "work", "--", "C:\\Windows\\System32\\cmd.exe"],
            vec!["--cols", "0", "--rows", "24", "--cwd", "C:\\", "--", "C:\\a.exe"],
            vec!["--cols", "40000", "--rows", "24", "--cwd", "C:\\", "--", "C:\\a.exe"],
            vec!["--cols", "x", "--rows", "24", "--cwd", "C:\\", "--", "C:\\a.exe"],
            vec!["--cols", "80", "--cols", "80", "--rows", "24", "--cwd", "C:\\", "--", "C:\\a.exe"],
            vec!["--rows", "24", "--cwd", "C:\\", "--", "C:\\a.exe"],
            vec!["--cols", "80", "--rows", "24", "--cwd", "C:\\", "C:\\a.exe"],
            vec!["--cols", "80", "--rows", "24", "--cwd", "C:\\", "--"],
            vec!["--cols", "80", "--rows", "24", "--cwd", "C:\\", "--env", "X", "--", "C:\\a.exe"],
            vec!["--utf8-console", "--", "C:\\a.exe"],
            vec![],
        ] {
            assert!(parse(&s(&bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn quoting_round_trips_the_c_runtime_rules() {
        assert_eq!(quote("plain"), "plain");
        assert_eq!(quote(""), "\"\"");
        assert_eq!(quote("a b"), "\"a b\"");
        assert_eq!(quote("C:\\Program Files\\x\\"), "\"C:\\Program Files\\x\\\\\"");
        assert_eq!(quote("say \"hi\""), "\"say \\\"hi\\\"\"");
        assert_eq!(quote("a\\\\\"b"), "\"a\\\\\\\\\\\"b\"");
        assert_eq!(quote("C:\\no\\space"), "C:\\no\\space");
        assert_eq!(quote("tab\there"), "\"tab\there\"");
        assert_eq!(quote("日本 é"), "\"日本 é\"");
        assert_eq!(command_line("C:\\Program Files\\PowerShell\\7\\pwsh.exe", &s(&["-NoLogo"])), "\"C:\\Program Files\\PowerShell\\7\\pwsh.exe\" -NoLogo");
    }
}
