// The command-line logic, portable (UTF-16 code units, as Windows keeps them) so its tests run anywhere.

fn is_space(c: u16) -> bool { c == 0x20 || c == 0x09 }

/// Skips blanks from `at`.
fn skip(s: &[u16], mut at: usize) -> usize {
    while at < s.len() && is_space(s[at]) { at += 1; }
    at
}

/// The launcher's own name (argv[0] rules: a quoted name runs to the next quote, no escapes; else to the first blank). Returns where the rest starts.
fn after_own_name(s: &[u16]) -> usize {
    let at = skip(s, 0);
    let mut i = at;
    if i < s.len() && s[i] == 0x22 {
        i += 1;
        while i < s.len() && s[i] != 0x22 { i += 1; }
        if i < s.len() { i += 1; }
    } else {
        while i < s.len() && !is_space(s[i]) { i += 1; }
    }
    skip(s, i)
}

/// One argument by CommandLineToArgvW's rules (2n backslashes + quote = n backslashes and a quote toggle; 2n+1 = n backslashes and a
/// literal quote; backslashes elsewhere literal). Returns it and where the text after it (blanks skipped) starts.
fn next_arg(s: &[u16], mut i: usize) -> (Vec<u16>, usize) {
    let mut out = Vec::new();
    let mut quoted = false;
    while i < s.len() {
        let c = s[i];
        if c == 0x5c {
            let mut n = 0;
            while i < s.len() && s[i] == 0x5c { n += 1; i += 1; }
            if i < s.len() && s[i] == 0x22 {
                out.extend(std::iter::repeat(0x5c).take(n / 2));
                if n % 2 == 1 { out.push(0x22); i += 1; }
            } else {
                out.extend(std::iter::repeat(0x5c).take(n));
            }
        } else if c == 0x22 {
            quoted = !quoted;
            i += 1;
        } else if is_space(c) && !quoted {
            break;
        } else {
            out.push(c);
            i += 1;
        }
    }
    (out, skip(s, i))
}

/// `arg` as one argument of a command line, by the same rules (so `next_arg` reads it back).
pub fn quote(arg: &[u16]) -> Vec<u16> {
    let plain = !arg.is_empty() && !arg.iter().any(|&c| is_space(c) || c == 0x22 || c == 0x0a || c == 0x0b);
    if plain { return arg.to_vec(); }
    let mut out = vec![0x22];
    let mut i = 0;
    while i < arg.len() {
        let mut n = 0;
        while i < arg.len() && arg[i] == 0x5c { n += 1; i += 1; }
        if i == arg.len() {
            out.extend(std::iter::repeat(0x5c).take(n * 2)); // trailing backslashes double before the closing quote
        } else if arg[i] == 0x22 {
            out.extend(std::iter::repeat(0x5c).take(n * 2 + 1));
            out.push(0x22);
            i += 1;
        } else {
            out.extend(std::iter::repeat(0x5c).take(n));
            out.push(arg[i]);
            i += 1;
        }
    }
    out.push(0x22);
    out
}

/// The program to start and the command line to give it, from the launcher's own command line: the program quoted as its first
/// token and everything after it exactly as written. None when no program was named. `expand` is applied to the PROGRAM token
/// only (the caller passes ExpandEnvironmentStringsW, so `%SystemRoot%\System32\cmd.exe` names a file: CreateProcessW expands
/// nothing); the arguments after it are never expanded here (the program, `cmd.exe /c`, reads its own).
pub fn child_command(own: &[u16], expand: &dyn Fn(&[u16]) -> Vec<u16>) -> Option<(Vec<u16>, Vec<u16>)> {
    let start = after_own_name(own);
    if start >= own.len() { return None; }
    let (program, rest) = next_arg(own, start);
    if program.is_empty() { return None; }
    let program = expand(&program);
    if program.is_empty() { return None; }
    let mut line = quote(&program);
    if rest < own.len() {
        line.push(0x20);
        line.extend_from_slice(&own[rest..]);
    }
    Some((program, line))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn w(s: &str) -> Vec<u16> { s.encode_utf16().collect() }
    fn s(v: &[u16]) -> String { String::from_utf16(v).unwrap() }
    fn none(v: &[u16]) -> Vec<u16> { v.to_vec() }
    /// A stand-in for ExpandEnvironmentStringsW: `%SystemRoot%` becomes `C:\Windows`.
    fn fake(v: &[u16]) -> Vec<u16> { w(&s(v).replace("%SystemRoot%", r"C:\Windows")) }

    #[test]
    fn plain_arguments_stay_plain() {
        assert_eq!(s(&quote(&w("supervise"))), "supervise");
        assert_eq!(s(&quote(&w(r"C:\moss\moss-core.exe"))), r"C:\moss\moss-core.exe");
    }
    #[test]
    fn spaces_quotes_and_trailing_backslashes_are_quoted() {
        assert_eq!(s(&quote(&w(r"C:\Program Files\MOSS\moss-core.exe"))), r#""C:\Program Files\MOSS\moss-core.exe""#);
        assert_eq!(s(&quote(&w(""))), r#""""#);
        assert_eq!(s(&quote(&w(r#"say "hi""#))), r#""say \"hi\"""#);
        assert_eq!(s(&quote(&w(r"C:\a b\"))), r#""C:\a b\\""#);
        assert_eq!(s(&quote(&w(r#"a\"b c"#))), r#""a\\\"b c""#);
    }
    #[test]
    fn quote_and_read_back_agree() {
        for a in [r"C:\a b\", r#"x"y"#, r"\\server\share\f g", r#"\\"#, r#"a \" b"#, "tab\there"] {
            let q = quote(&w(a));
            let (back, end) = next_arg(&q, 0);
            assert_eq!(s(&back), a);
            assert_eq!(end, q.len());
        }
    }
    #[test]
    fn the_child_gets_the_rest_as_written() {
        let own = w(r#""C:\Program Files\MOSS\moss-win-launch.exe" "C:\Users\a b\moss-core.exe" supervise"#);
        let (program, line) = child_command(&own, &none).unwrap();
        assert_eq!(s(&program), r"C:\Users\a b\moss-core.exe");
        assert_eq!(s(&line), r#""C:\Users\a b\moss-core.exe" supervise"#);
    }
    #[test]
    fn a_cmd_fallback_keeps_its_own_quotes() {
        let own = w(r#"C:\x\moss-win-launch.exe %SystemRoot%\System32\cmd.exe /d /v:off /s /c "if exist .\moss-core.exe (.\moss-core.exe supervise)""#);
        let (program, line) = child_command(&own, &none).unwrap();
        assert_eq!(s(&program), r"%SystemRoot%\System32\cmd.exe");
        assert_eq!(s(&line), r#"%SystemRoot%\System32\cmd.exe /d /v:off /s /c "if exist .\moss-core.exe (.\moss-core.exe supervise)""#);
    }
    #[test]
    fn only_the_program_token_is_expanded() {
        let own = w(r#"l.exe %SystemRoot%\System32\cmd.exe /c "echo %SystemRoot%""#);
        let (program, line) = child_command(&own, &fake).unwrap();
        assert_eq!(s(&program), r"C:\Windows\System32\cmd.exe");
        assert_eq!(s(&line), r#"C:\Windows\System32\cmd.exe /c "echo %SystemRoot%""#);
    }
    #[test]
    fn an_expanded_program_with_a_space_is_quoted() {
        let (_, line) = child_command(&w(r"l.exe %SystemRoot%\x.exe go"), &|v: &[u16]| w(&s(v).replace("%SystemRoot%", r"C:\Win dir"))).unwrap();
        assert_eq!(s(&line), r#""C:\Win dir\x.exe" go"#);
    }
    #[test]
    fn a_program_alone_has_no_trailing_blank() {
        let (_, line) = child_command(&w("launch.exe prog.exe"), &none).unwrap();
        assert_eq!(s(&line), "prog.exe");
    }
    #[test]
    fn no_program_is_refused() {
        assert!(child_command(&w("launch.exe"), &none).is_none());
        assert!(child_command(&w(r#""C:\a b\launch.exe"   "#), &none).is_none());
        assert!(child_command(&w(r#"launch.exe """#), &none).is_none());
    }
}
