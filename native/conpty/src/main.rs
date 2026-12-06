// moss-conpty: moss-core's terminal helper on Windows. One shell on a pseudo-console (ConPTY), its input and output
// relayed over this process's stdin and stdout in frames (frame.rs), its whole process tree in a kill-on-close job.
// What it can do, and nothing more, is in README.md.
#![cfg_attr(not(windows), allow(dead_code))]

mod args;
mod frame;
#[cfg(windows)]
mod win;

fn main() {
    #[cfg(windows)]
    std::process::exit(win::run());
    #[cfg(not(windows))]
    {
        eprintln!("moss-conpty runs on Windows only");
        std::process::exit(2);
    }
}
