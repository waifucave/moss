// The live folder rows (lanes MNL and MNM): the `computers` unit's two engines, Alpha and Beta, run from source and paired
// over the real link sidecar; a bot on Alpha works in Beta's files through `home/Beta` in its own scratch folder, the
// other computer's folder mounted in the bot's environment. The engines run at the PRODUCTION switch value: nothing here
// turns the mount on or injects a launcher. What puts the launcher (Linux) or the helper (macOS) where a person's install
// has it is the job's setup, the only OS-specific part; the job then sets MOSS_ACCEPTANCE_LIVE_FOLDERS=1. Without it the
// rows are recorded as not set up here (the verdict lists them apart, never as a pass).
// The checks name no OS: the bot's own commands, the files on Beta's disk, and this computer's mount table.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

export const MOUNT_NONE_STEP = "live folders: before any other computer is paired, a bot's command runs as before: its output, its write in its own folder, no home/<Computer> made, nothing mounted on this computer";
export const MOUNT_FILES_STEP = "live folders: a bot's commands on Alpha list, read, write, rename and delete in a folder of Beta's through home/Beta (the live folder, the command run on Alpha), each change on Beta's disk";
export const MOUNT_CD_STEP = "live folders: `cd home/Beta/…` and a command: it runs on Beta through the tree (Beta's real folder in its output, the result says it is now on Beta), not in the live folder";
export const MOUNT_TOOLS_STEP = "live folders: Read, Write, Edit, Glob and Grep on home/Beta/… and on the live folder's own path go to Beta through the tree";
export const MOUNT_LIFE_STEP = "live folders: there at the bot's command, never mounted on Alpha's own system; Beta offline: the bot told in one plain sentence; Beta back: it works again";
export const MOUNT_RESTART_STEP = "live folders: after Alpha's engine restarted on its home (not a fresh one): the bot reads and writes through home/Beta again";
export const MOUNT_PORTS_STEP = "live folders: with the session's local ports (the default), a server one command started on 127.0.0.1 is reached by a later command that also reads through home/Beta";

export const MOUNT_END_STEP = "live folders: a Mac's live folder is in its mount table at the bot's own home/Beta while the session has it, and gone from it when the session ends (the bot archived)";

export const MOUNT_STEPS = [MOUNT_NONE_STEP, MOUNT_FILES_STEP, MOUNT_CD_STEP, MOUNT_TOOLS_STEP, MOUNT_PORTS_STEP, MOUNT_RESTART_STEP, MOUNT_LIFE_STEP, MOUNT_END_STEP] as const;

/** The mark a live-folder row's detail starts with when the job did not put the launcher or helper in place. */
export const LIVE_FOLDERS_NOT_SET_UP = "LIVE FOLDERS NOT SET UP HERE";

/** Whether this job put the launcher or helper where a person's install has it. */
export function liveFoldersExpected(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MOSS_ACCEPTANCE_LIVE_FOLDERS === "1";
}

/** How many live-folder mounts this computer's own mount table shows (their source is `host-mount:<id>` on Linux, the
 *  Mac helper's NFS export `localhost:/moss-<id>` on a Mac): Linux's `/proc/self/mountinfo`, elsewhere `mount`'s list.
 *  A live folder is never one the whole system sees on Linux; on a Mac it is, while its session has it. */
export function hostLiveMounts(): number {
  return hostLiveMountLines().length;
}

/** The mount table's lines for live folders (see `hostLiveMounts`). */
export function hostLiveMountLines(): string[] {
  let text = "";
  if (process.platform === "linux") {
    try { text = readFileSync("/proc/self/mountinfo", "utf8"); } catch { text = ""; }
  } else if (process.platform === "darwin") {
    text = spawnSync("/sbin/mount", [], { encoding: "utf8" }).stdout ?? "";
  }
  return text.split("\n").filter((l) => l.includes("host-mount:") || l.startsWith("localhost:/moss-"));
}

/** The line the bot is given once when the other computer went offline while its live folder was had. */
export const OFFLINE_LINE_PART = "is offline";
