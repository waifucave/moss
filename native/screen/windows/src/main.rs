// A program of the engine's: no console window, no window of any kind. Its wire is stdin and stdout.
#![windows_subsystem = "windows"]

use moss_screen::helper::{run, Options};

fn main() {
    // What the person copied on another computer, for this one's clipboard (`moss-screen --copy text|png`).
    if let [first, kind, ..] = std::env::args().skip(1).collect::<Vec<_>>().as_slice() {
        if first == "--copy" {
            std::process::exit(moss_screen::clipboard::copy_input(kind));
        }
    }
    // The display on while a bot or an agent works on the screen here, until the engine lets go (`moss-screen --awake`).
    if std::env::args().nth(1).as_deref() == Some("--awake") {
        return moss_screen_core::awake::run(moss_screen::awake::Session::new(), std::io::BufReader::new(std::io::stdin()), std::io::stdout());
    }
    // Otherwise the engine starts the helper with no arguments. These two switches are for the CI harness (native/screen/windows/README.md).
    let mut opts = Options::default();
    for arg in std::env::args().skip(1) {
        match arg.as_str() {
            "--capture=gdi" => opts.force_gdi = true,
            "--no-h264" => opts.no_h264 = true,
            _ => {}
        }
    }
    std::process::exit(run(opts));
}
