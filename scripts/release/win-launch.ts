// The Windows logon task's window-less launcher (native/win-launch, moss-win-launch.exe), built by scripts/release/build.ts with the
// C runtime linked in (`linkBuildEnv`) and staged beside the engine in both apps' resources/daemon.
export const WIN_LAUNCH_BUILD = ["cargo", "build", "--release", "--locked", "--manifest-path", "native/win-launch/Cargo.toml"] as const;
export const WIN_LAUNCH_OUTPUT = "native/win-launch/target/release/moss-win-launch.exe";
export const WIN_LAUNCH_FILE = "moss-win-launch.exe";
