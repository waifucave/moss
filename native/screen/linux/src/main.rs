fn main() {
    // Only the desktop session's variables reach this process (the engine sets them); nothing is printed from them.
    let session = moss_screen::session::detect(|k| std::env::var(k).ok());
    moss_screen::helper::run(session);
}
