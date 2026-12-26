fn main() {
    // What the person copied on another computer, for this one's clipboard (`moss-screen --copy text|png`).
    if let [first, kind, ..] = std::env::args().skip(1).collect::<Vec<_>>().as_slice() {
        if first == "--copy" {
            std::process::exit(moss_screen::clipboard::copy_input(kind));
        }
    }
    // The display on while a bot or an agent works on the screen here, until the engine lets go (`moss-screen --awake`).
    if std::env::args().nth(1).as_deref() == Some("--awake") {
        let session = moss_screen::session::detect(|k| std::env::var(k).ok());
        return moss_screen_core::awake::run(moss_screen::awake::Desktop::new(session), std::io::BufReader::new(std::io::stdin()), std::io::stdout());
    }
    // Only the desktop session's variables reach this process (the engine sets them); nothing is printed from them.
    let session = moss_screen::session::detect(|k| std::env::var(k).ok());
    moss_screen::helper::run(session);
}
