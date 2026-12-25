// The live folder rows (lanes MNL and MNM): the `computers` unit's two engines, Alpha and Beta, run from source and paired
// over the real link sidecar; a bot on Alpha works in Beta's files through `home/Beta` in its own scratch folder, the
// other computer's folder mounted in the bot's environment. The engines run at the PRODUCTION switch value: nothing here
// turns the mount on or injects a launcher. What puts the launcher (Linux) or the helper (macOS) where a person's install
// has it is the job's setup, the only OS-specific part; the job then sets MOSS_ACCEPTANCE_LIVE_FOLDERS=1. Without it the
// rows are recorded as not set up here (the verdict lists them apart, never as a pass).
// The checks name no OS: the bot's own commands, the files on Beta's disk, and this computer's mount table.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMPUTERS_PAIR_STEP } from "./computers-step";
import { ENGINE_NO_LIVE_OPEN_STEP } from "./sync-open-trace";

export const MOUNT_NONE_STEP = "live folders: before any other computer is paired, a bot's command runs as before: its output, its write in its own folder, no home/<Computer> made, nothing mounted on this computer";
export const MOUNT_FILES_STEP = "live folders: a bot's commands on Alpha list, read, write, rename and delete in a folder of Beta's through home/Beta (the live folder, the command run on Alpha), each change on Beta's disk";
export const MOUNT_CD_STEP = "live folders: `cd home/Beta/…` and a command: it runs on Beta through the tree (Beta's real folder in its output, the result says it is now on Beta), not in the live folder";
export const MOUNT_TOOLS_STEP = "live folders: Read, Write, Edit, Glob and Grep on home/Beta/… and on the live folder's own path go to Beta through the tree";
export const MOUNT_LIFE_STEP = "live folders: there at the bot's command, never mounted on Alpha's own system; Beta offline: the bot told in one plain sentence; Beta back: it works again";
export const MOUNT_RESTART_STEP = "live folders: after Alpha's engine restarted on its home (not a fresh one): the bot reads and writes through home/Beta again";
export const MOUNT_PORTS_STEP = "live folders: with the session's local ports (the default), a server one command started on 127.0.0.1 is reached by a later command that also reads through home/Beta";

export const MOUNT_END_STEP = "live folders: a Mac's live folder is in its mount table at the bot's own home/Beta while the session has it, and gone from it when the session ends (the bot archived)";

export const MOUNT_SLOW_STEP = "live folders: the engine answers while the other computer answers a file request slowly (Beta waits 2 s, then 5 s, before each answer, above the old 1.5 s bound, on each system; Write, Edit, Read and a command on home/Beta give the right results, and Alpha's engine answers computer.setLevel within 2 s throughout)";

export const MOUNT_BIG_STEP = "live folders: a large file is read and written through the live folder while the other computer answers slowly (a bot's command reads a file of Beta's whole and writes one back: 10 MiB at 100 ms and at 2 s a call, 10 and 100 MiB at no delay; on Windows, where the mount moves a file in small pieces, 10 and 30 MiB at no delay, 10 MiB at 100 ms and 1 MiB at 2 s a call; the bytes compared on both sides)";

export const MOUNT_DROP_STEP = "live folders: after the link between the engines drops and comes back (the link's own process ended by its pid, the engine starts it again; Beta's engine keeps running), Read, Glob and Write on the live folder's own path work with no command in between";
export const MOUNT_OFF_STEP = "live folders: with Beta's engine stopped, Read, Glob and Write on the live folder's own path fail at once with \"computer offline\", nothing waited for";

// Lane MR1: what a live folder on a Mac lets a bot write, at fully automatic, by each way a write is made (the unit's own
// order runs them before the drop row, with Beta online; steps.ts numbers them just before the idle row, so no earlier row moves).
export const MOUNT_WRITE_FG_STEP = "live folders: a bot's foreground command writes a new file under home/Beta/project (the shell's redirection); asserted: at fully automatic on both environments the write lands with no card (on Windows, where the level has a sandbox, it does not and the bot is told by a MOSS sentence), and with the grant given (the one card answered yes) the bytes are on Beta's disk";
export const MOUNT_WRITE_BG_STEP = "live folders: a job a bot's command leaves behind with & writes a file under home/Beta/project seconds after the command returned; asserted: at fully automatic on both environments the write lands with no card (on Windows, where the level has a sandbox, it does not and the bot is told by a MOSS sentence); with the grant given (the one card answered yes) on a Mac the result names the background task and the bytes land on Beta's disk, on Windows the job ends with its command (nothing written, no task named), on Linux the folder ends with the command (nothing written, and the bot is told why)";
export const MOUNT_WRITE_PROG_STEP = "live folders: a separate program a bot's command starts (perl, opening and writing the file itself) writes a file under home/Beta/project; asserted: at fully automatic on both environments the write lands with no card (on Windows, where the level has a sandbox, it does not and the bot is told by a MOSS sentence), and with the grant given (the one card answered yes) the bytes are on Beta's disk";
export const MOUNT_WRITE_TOOLS_STEP = "live folders: Write and Edit on the live folder's own path (<scratch>/home/Beta/project/…) write a file and change it, and the bytes are on Beta's disk";
export const MOUNT_WRITE_TRACKED_STEP = "live folders: a command the Bash tool starts with run_in_background writes a file under home/Beta/project seconds after the call returned; asserted: with the grant given (the one card answered yes) the result names the background task and the bytes land on Beta's disk";
// Lane X-MOUNT-GIT: the routed way for git: `cd home/Beta/…` runs the whole of git (init, add, commit, status, log, clone) on Beta,
// both by folder in one command and, with the shell now on Beta, command by command with no `cd`. (On Windows git can't walk the
// live folder's junction; the result of such a command says to run it this way.)
export const MOUNT_GIT_ROUTED_STEP = "live folders: git init, add, commit, status, log and clone run on Beta through `cd home/Beta/…` (in one command by folder, and with the shell now on Beta command by command), the repository and its clone on Beta's disk";
export const MOUNT_WRITES_STEPS = [MOUNT_WRITE_FG_STEP, MOUNT_WRITE_BG_STEP, MOUNT_WRITE_PROG_STEP, MOUNT_WRITE_TOOLS_STEP, MOUNT_WRITE_TRACKED_STEP, MOUNT_GIT_ROUTED_STEP] as const;

export const MOUNT_BASE_STEPS = [MOUNT_NONE_STEP, MOUNT_FILES_STEP, MOUNT_CD_STEP, MOUNT_TOOLS_STEP, MOUNT_PORTS_STEP, MOUNT_RESTART_STEP, MOUNT_LIFE_STEP, MOUNT_END_STEP, MOUNT_SLOW_STEP, MOUNT_BIG_STEP, ENGINE_NO_LIVE_OPEN_STEP, MOUNT_DROP_STEP, MOUNT_OFF_STEP] as const;
export const MOUNT_STEPS = [...MOUNT_BASE_STEPS, ...MOUNT_WRITES_STEPS] as const;

/** The packaged form of the unit (lane MNM): both engines are the built, test-marked engine as a person's install lays it
 *  out (`MOSS_ACCEPTANCE_PACKAGED_DAEMON`: the folder holding moss-core and moss-link; the mount helper (macOS) or
 *  launcher (Linux) is where that install has it, named by `MOSS_ACCEPTANCE_PACKAGED_HELPER`). It runs the rows a bot's
 *  whole turn through the live folder needs, in the unit's order: a command before pairing, the pairing, list, read and
 *  write through home/Beta, `cd home/Beta/…` running on Beta, Beta offline told in one sentence and back again, and (a Mac)
 *  the mount gone at the session's end. */
export const PACKAGED_COMPUTERS_STEPS = [MOUNT_NONE_STEP, COMPUTERS_PAIR_STEP, MOUNT_FILES_STEP, MOUNT_CD_STEP, MOUNT_LIFE_STEP, MOUNT_END_STEP] as const;

/** The packaged form's engine folder and helper, or undefined for the unit's source form. Both or neither: the job sets
 *  them together, and one alone is a setup mistake (`problem`). */
export function packagedComputers(env: NodeJS.ProcessEnv = process.env): { dir: string; helper: string } | { problem: string } | undefined {
  const dir = env.MOSS_ACCEPTANCE_PACKAGED_DAEMON ?? "";
  const helper = env.MOSS_ACCEPTANCE_PACKAGED_HELPER ?? "";
  if (dir === "" && helper === "") return undefined;
  if (dir === "" || helper === "") return { problem: "MOSS_ACCEPTANCE_PACKAGED_DAEMON and MOSS_ACCEPTANCE_PACKAGED_HELPER go together" };
  return { dir, helper };
}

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

/** The disk watch's beat and the stall it says: it writes and flushes its own small file every `DISK_WATCH_EVERY_MS`, and
 *  says each write over `DISK_WATCH_SLOW_MS`, and each beat whose timer came that much late (the process kept from a CPU). */
export const DISK_WATCH_EVERY_MS = 250;
export const DISK_WATCH_SLOW_MS = 500;

/** A separate small process beside the engines, writing and flushing its own file in its own temporary folder, so a stall
 *  of the engines can be set beside one of the machine's. `stop` ends it and gives its writes and its stall lines (each
 *  with its time, as the engines' block lines carry theirs). */
export function startDiskWatch(parent = tmpdir()): { stop: () => Promise<{ writes: number; stalls: string[] }> } {
  const dir = mkdtempSync(join(parent, "moss-disk-watch-"));
  const script = `const fs = require("fs"); const p = process.argv[process.argv.length - 1]; let last = Date.now(); let n = 0;
setInterval(() => {
  const t0 = Date.now();
  const fd = fs.openSync(p, "w"); fs.writeSync(fd, String(t0)); fs.fsyncSync(fd); fs.closeSync(fd);
  const ms = Date.now() - t0; const late = t0 - last - ${DISK_WATCH_EVERY_MS}; last = t0; n++;
  if (ms > ${DISK_WATCH_SLOW_MS} || late > ${DISK_WATCH_SLOW_MS}) console.log(new Date(t0).toISOString() + " write+flush " + ms + " ms" + (late > ${DISK_WATCH_SLOW_MS} ? ", its timer " + late + " ms late" : ""));
  else if (n % 40 === 0) console.log("writes " + n);
}, ${DISK_WATCH_EVERY_MS});
process.on("SIGTERM", () => { console.log("writes " + n); process.exit(0); });`;
  const child = spawn(process.execPath, ["-e", script, join(dir, "beat")], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  let out = "";
  child.stdout!.on("data", (b: Buffer) => { out += b.toString("utf8"); });
  const ended = new Promise<void>((resolve) => child.on("exit", () => resolve()));
  return {
    async stop() {
      child.kill("SIGTERM");
      await Promise.race([ended, new Promise((r) => setTimeout(r, 3_000))]);
      if (child.exitCode === null) child.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
      const lines = out.split(/\r?\n/).filter((l) => l !== "");
      const counts = lines.filter((l) => l.startsWith("writes ")).map((l) => Number(l.slice(7)));
      return { writes: Math.max(0, ...counts), stalls: lines.filter((l) => !l.startsWith("writes ")) };
    },
  };
}
