fn main() {
    // What the person copied on another computer, for this one's clipboard (`moss-screen --copy text|png`).
    if let [first, kind, ..] = std::env::args().skip(1).collect::<Vec<_>>().as_slice() {
        if first == "--copy" {
            std::process::exit(moss_screen::clipboard::copy_input(kind));
        }
    }
    // Only the desktop session's variables reach this process (the engine sets them); nothing is printed from them.
    let session = moss_screen::session::detect(|k| std::env::var(k).ok());
    moss_screen::helper::run(session);
}
