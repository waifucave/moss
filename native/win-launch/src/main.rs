// moss-win-launch: starts the program it is given with no console window, in a job that ends with this process, waits and
// exits with its code. A GUI-subsystem executable: no console of its own, nothing printed. See README.md.
#![windows_subsystem = "windows"]

#[allow(dead_code)]
mod cmdline;
#[cfg(windows)]
mod win;

#[cfg(windows)]
fn main() {
    std::process::exit(win::run());
}

#[cfg(not(windows))]
fn main() {
    // Windows only; the command-line logic is built on every system for its tests.
    std::process::exit(1);
}
