//! moss-mount: another computer's folder as a real folder in ONE command's environment (lane FS,
//! docs/research/cross-computer-mount-facts.md; the contract is packages/protocol/src/mount.ts).
//!
//! Linux (this build's only target so far): the launcher makes a user + mount namespace of its own, mounts FUSE on the
//! mount point there, serves it from this process, and starts the command, which must be bubblewrap (the bot's fence),
//! inside it. Nothing outside the command's namespace sees the mount, and it goes when the command ends.
//!
//! The helper holds NO policy: every kernel request becomes one request to the engine over the mount's socket, and the
//! engine (the holder, on the computer that has the files) judges it. What the helper does decide is time: the kernel
//! gets an answer within the contract's deadline, EIO when the engine hasn't answered.
mod json;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
fn main() {
    std::process::exit(linux::main());
}

#[cfg(windows)]
fn main() {
    std::process::exit(windows::main());
}

#[cfg(not(any(target_os = "linux", windows)))]
fn main() {
    eprintln!("moss-mount: this build serves Linux and Windows only");
    std::process::exit(2);
}
