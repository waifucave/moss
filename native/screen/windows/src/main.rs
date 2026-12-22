// A program of the engine's: no console window, no window of any kind. Its wire is stdin and stdout.
#![windows_subsystem = "windows"]

use moss_screen::helper::{run, Options};

fn main() {
    // The engine starts the helper with no arguments. These two switches are for the CI harness (native/screen/windows/README.md).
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
