// The live `LoginOsDeps`: real launchctl / systemctl --user / schtasks, through an injectable runner
// so a test can check the commands without running them. Every process is spawned with Bun.spawn:
// on Linux `node:child_process` stalled in spike S7, and it stays out of lane C's paths until that is
// isolated.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHelper } from "../../fence/win-profile";
import { answerOf } from "../program-answer";
import { hostTaskName, hostUnitName } from "../../host/world";
import { systemDirectory } from "../../secrets/private-file";
import type { LoginOsDeps, TaskDef } from "./manager";
import { appTaskName, appUnitName, loginLabel, loginUnitPath, schtasksTaskName, systemdUnitName, type LoginSpec } from "./render";

/** `schtasks` by its System32 path on Windows (as `icacls` and `whoami` are, `system32` in secrets/private-file.ts): a program a user's PATH names
 *  first is not to be trusted with the logon tasks. Elsewhere (a test on a Mac) the bare name, which no OS runs. */
export function schtasksExe(): string {
  return process.platform === "win32" ? `${systemDirectory()}\\schtasks.exe` : "schtasks";
}

export interface RunResult { readonly ok: boolean; readonly out: string }
/** Runs one command and reports whether it exited 0, with its stdout and stderr. */
export type Runner = (argv: readonly string[]) => Promise<RunResult>;

export const bunRunner: Runner = async (argv) => {
  try {
    const proc = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
    const { code, stdout, stderr } = await answerOf(proc, "the login service command");
    return { ok: code === 0, out: stdout + stderr };
  } catch (e) {
    return { ok: false, out: (e as Error).message };
  }
};

/** The engine's, for the system's short tools (`whoami`, `icacls`): on Windows off its main thread, which a program's start holds for as long as
 *  the disk takes to read the program. */
export const engineRunner: Runner = async (argv) => {
  if (process.platform !== "win32") return bunRunner(argv);
  const r = await runHelper(argv, { timeoutMs: 120_000 });
  return { ok: r.code === 0 && r.timedOut !== true, out: r.stdout + r.stderr };
};

/** How long the probe for a Linux user service manager may take before the manager is taken as there (a slow one is not a missing one). */
export const USER_MANAGER_PROBE_MS = 5_000;

/** Linux: whether `systemctl --user` can reach a user manager. No systemctl at all (a container, Alpine), "System has not been booted with
 *  systemd" (WSL without systemd) and "Failed to connect to bus" (a login with no user bus) all fail this command at once; a manager that
 *  does not answer within `timeoutMs` is taken as there, so a slow start never sends the engine down the direct path. */
export async function hasUserManager(run: Runner, timeoutMs: number = USER_MANAGER_PROBE_MS): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), timeoutMs); });
  try { return await Promise.race([run(["systemctl", "--user", "show-environment"]).then((r) => r.ok), slow]); }
  finally { clearTimeout(timer); }
}

/** The launchd domain for user agents: the GUI session's (`gui/<uid>`) when there is one, else
 *  `user/<uid>` (an SSH login with no GUI session). */
export async function launchdDomain(run: Runner, uid: number = process.getuid?.() ?? 0): Promise<string> {
  return (await run(["launchctl", "print", `gui/${uid}`])).ok ? `gui/${uid}` : `user/${uid}`;
}

/** The current Windows user's SID, from `whoami /user`: the form of `<UserId>` Task Scheduler resolves
 *  on any machine. (`USERDOMAIN\USERNAME` doesn't: over SSH on a workgroup machine USERDOMAIN reads
 *  WORKGROUP, which no account belongs to, and the task is refused.) */
export async function windowsUserSid(run: Runner): Promise<string | undefined> {
  const r = await run(["whoami", "/user", "/fo", "csv", "/nh"]);
  const m = /"(S-1-[\d-]+)"/.exec(r.out);
  return r.ok && m ? m[1] : undefined;
}

/** The profile folder Windows gives the account `sid` at logon (the registry's ProfileList `ProfileImagePath`, its
 *  `%VAR%`s expanded from `env`): what `%USERPROFILE%` is when its logon task runs, whatever this process's own
 *  USERPROFILE says. Undefined when it can't be read. */
export async function windowsProfilePath(sid: string, run: Runner, env: Record<string, string | undefined> = process.env): Promise<string | undefined> {
  if (!/^S-1-[\d-]+$/.test(sid)) return undefined;
  const r = await run(["reg", "query", `HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\${sid}`, "/v", "ProfileImagePath"]);
  return r.ok ? parseProfileImagePath(r.out, env) : undefined;
}

/** `reg query … /v ProfileImagePath`'s value, with its `%VAR%`s expanded (one that isn't set: undefined). */
export function parseProfileImagePath(out: string, env: Record<string, string | undefined>): string | undefined {
  const m = /^\s*ProfileImagePath\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(out);
  if (m === null) return undefined;
  let missing = false;
  const value = m[1]!.replace(/%([^%]+)%/g, (_, name: string) => {
    const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
    const v = key === undefined ? undefined : env[key];
    if (v === undefined) missing = true;
    return v ?? "";
  });
  return missing ? undefined : value;
}

/** Writes a task's XML as UTF-16LE with a BOM (what `schtasks /XML` reads) to a temp file. */
export type TaskXmlWriter = (xml: string) => { path: string; cleanup(): void };

export const tempTaskXml: TaskXmlWriter = (xml) => {
  const dir = mkdtempSync(join(tmpdir(), "moss-task-"));
  const path = join(dir, "task.xml");
  writeFileSync(path, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, "utf16le")]));
  return { path, cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* raced */ } } };
};

/** The daemon's task's logon trigger, from `schtasks /Query /XML` output (which may be UTF-16). */
export function logonTriggerState(queryXml: string): "on" | "off" | "absent" {
  const text = queryXml.replace(/\0/g, "");
  const m = /<LogonTrigger>[\s\S]*?<Enabled>(true|false)<\/Enabled>/i.exec(text);
  if (m) return m[1]!.toLowerCase() === "true" ? "on" : "off";
  // A logon trigger with no <Enabled> element is enabled (the schema's default).
  return /<LogonTrigger\b/i.test(text) ? "on" : "off";
}

export function liveLoginOsDeps(run: Runner = bunRunner, taskXml: TaskXmlWriter = tempTaskXml): LoginOsDeps {
  async function createTask(t: TaskDef): Promise<boolean> {
    const file = taskXml(t.xml);
    try { return (await run([schtasksExe(), "/Create", "/F", "/TN", t.name, "/XML", file.path])).ok; }
    finally { file.cleanup(); }
  }
  return {
    async register(spec, { loginOn, tasks, drop }) {
      if (spec.os === "darwin") {
        // Login start off: the plist is parked and a running job is left alone.
        if (!loginOn) return true;
        const domain = await launchdDomain(run);
        const target = `${domain}/${loginLabel(spec.profile)}`;
        await run(["launchctl", "enable", target]); // clears a `launchctl disable` override, if any
        if ((await run(["launchctl", "print", target])).ok) return true; // loaded already: leave it running
        return (await run(["launchctl", "bootstrap", domain, loginUnitPath(spec)!])).ok;
      }
      if (spec.os === "linux") {
        await run(["systemctl", "--user", "daemon-reload"]);
        const unit = systemdUnitName(spec.profile);
        // `disable` without `--now`: the running pair keeps running and stays startable.
        return (await run(loginOn ? ["systemctl", "--user", "enable", "--now", unit] : ["systemctl", "--user", "disable", unit])).ok;
      }
      let ok = true;
      for (const name of drop ?? []) await run([schtasksExe(), "/Delete", "/F", "/TN", name]);
      for (const t of tasks) ok = (await createTask(t)) && ok;
      return ok;
    },
    async unregister(spec) {
      if (spec.os === "darwin") {
        const domain = await launchdDomain(run);
        await run(["launchctl", "bootout", `${domain}/${loginLabel(spec.profile)}`]);
        return;
      }
      if (spec.os === "linux") {
        await run(["systemctl", "--user", "disable", "--now", systemdUnitName(spec.profile)]);
        await run(["systemctl", "--user", "stop", appUnitName(spec.profile)]);
        await run(["systemctl", "--user", "stop", hostUnitName(spec.profile)]);
        await run(["systemctl", "--user", "daemon-reload"]);
        return;
      }
      for (const name of [schtasksTaskName(spec.profile), appTaskName(spec.profile), hostTaskName(spec.profile)]) {
        await run([schtasksExe(), "/End", "/TN", name]);
        await run([schtasksExe(), "/Delete", "/F", "/TN", name]);
      }
    },
    async query(spec) {
      if (spec.os === "darwin") {
        const domain = await launchdDomain(run);
        return (await run(["launchctl", "print", `${domain}/${loginLabel(spec.profile)}`])).ok ? "on" : "absent";
      }
      if (spec.os === "linux") {
        const r = await run(["systemctl", "--user", "is-enabled", systemdUnitName(spec.profile)]);
        const word = r.out.trim().split(/\s+/)[0] ?? "";
        return word === "enabled" ? "on" : word === "disabled" ? "off" : "absent";
      }
      const r = await run([schtasksExe(), "/Query", "/TN", schtasksTaskName(spec.profile), "/XML"]);
      return r.ok ? logonTriggerState(r.out) : "absent";
    },
    async reload(spec) {
      if (spec.os === "linux") await run(["systemctl", "--user", "daemon-reload"]);
    },
    async unitState(spec) {
      if (spec.os !== "linux") return undefined;
      const r = await run(["systemctl", "--user", "is-active", systemdUnitName(spec.profile)]);
      return r.out.trim().split(/\s+/)[0] || undefined;
    },
    async hasUserManager(spec) {
      return spec.os !== "linux" || hasUserManager(run);
    },
    async hostDefined(spec) {
      return spec.os === "win32" && (await run([schtasksExe(), "/Query", "/TN", hostTaskName(spec.profile)])).ok;
    },
  };
}

/** The OS's own stop, when the clean one didn't finish: SIGTERM through launchd or systemd (which
 *  `supervise` forwards, so the daemon still stops in order), or `schtasks /End` on Windows, which
 *  ends the task's processes outright. */
export async function stopThroughOs(spec: LoginSpec, run: Runner): Promise<boolean> {
  if (spec.os === "darwin") {
    const domain = await launchdDomain(run);
    return (await run(["launchctl", "kill", "SIGTERM", `${domain}/${loginLabel(spec.profile)}`])).ok;
  }
  if (spec.os === "linux") return (await run(["systemctl", "--user", "stop", systemdUnitName(spec.profile)])).ok;
  return (await run([schtasksExe(), "/End", "/TN", schtasksTaskName(spec.profile)])).ok;
}

/** Windows: end the host's task (`schtasks /End`), so a host the engine started through it leaves with the engine (`autostart stop`, before
 *  an uninstall or an upgrade replaces the files it runs from). Elsewhere nothing: true. */
export async function endHostTask(spec: LoginSpec, run: Runner): Promise<boolean> {
  if (spec.os !== "win32") return true;
  return (await run([schtasksExe(), "/End", "/TN", hostTaskName(spec.profile)])).ok;
}
