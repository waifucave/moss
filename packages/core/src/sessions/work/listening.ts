// The web servers that run in a folder on this computer (`session.servers`): every program that listens on a port and works in that folder, asked once whether it
// speaks HTTP, so a database or a debugger's port isn't offered as a page. Read only when the person asks: nothing watches.
//
// Where a program works is its current folder (Linux: /proc; macOS: lsof). Windows doesn't tell another program's, so there it is one whose command line names the folder.
import { readdir, readFile, readlink, realpath } from "node:fs/promises";
import { connect as tcp } from "node:net";
import { basename, sep } from "node:path";
import { programAnswerLater } from "../../platform/program-answer";
import { connect as tls } from "node:tls";

export interface Listening {
  port: number;
  pid: number;
  /** The program's name, as the system has it. */
  program: string;
}
export interface FolderServer extends Listening {
  scheme: "http" | "https";
}

type Run = (cmd: string, args: readonly string[], limitMs?: number) => Promise<string>;
export interface ListeningDeps {
  platform?: NodeJS.Platform;
  run?: Run;
  /** What speaks on a port of this computer; undefined: nothing that serves pages. */
  speaks?(port: number): Promise<"http" | "https" | undefined>;
  /** Never offered: this engine itself. */
  own?: number;
}

const LOOK_MS = 10_000;
/** Windows is asked which programs these are through PowerShell, whose first start takes 4 to 5 s on an idle machine and over `LOOK_MS` on a busy one: the
 *  folder's server then showed as none. */
const WINDOWS_PROGRAMS_MS = 30_000;
/** A server answers its first bytes within this; one still building its page does too (the answer's head comes with the page, so it is asked for the head alone). */
const ANSWER_MS = 1_500;
/** Ports asked at a time, and at most: a folder has a handful. */
const ASKED_MAX = 40;

/** What a command printed, also when it ended with an error (lsof does when one of the programs asked for is gone). */
const run: Run = async (cmd, args, limitMs = LOOK_MS) => {
  // lsof writes a letter outside ASCII as "\xd1\x8f" unless its locale is UTF-8 (an engine started at login has none): a folder so named matched nothing.
  const env = cmd.endsWith("lsof") ? { ...process.env, LC_ALL: "en_US.UTF-8" } : undefined;
  const { code, stdout } = await programAnswerLater(cmd, args, { limitMs, ...(env === undefined ? {} : { env }) });
  if (code !== 0 && stdout === "") throw new Error(`${cmd} gave no answer`);
  return stdout;
};

/** `lsof -F pcn` over listeners: `p<pid>`, `c<program>`, then `n<address>:<port>` for each. */
export function listenersOfLsof(text: string): Listening[] {
  const out: Listening[] = [];
  let pid = 0, program = "";
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) { pid = Number(line.slice(1)); program = ""; }
    else if (line.startsWith("c")) program = line.slice(1);
    else if (line.startsWith("n")) { const port = Number(line.slice(line.lastIndexOf(":") + 1)); if (port > 0) out.push({ port, pid, program }); }
  }
  return out;
}
/** `lsof -d cwd -F pn`: each program's current folder. */
export function foldersOfLsof(text: string): Map<number, string> {
  const out = new Map<number, string>();
  let pid = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n")) out.set(pid, line.slice(1));
  }
  return out;
}
/** The listening sockets of /proc/net/tcp (and tcp6), by inode. */
export function listenersOfProc(text: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const line of text.split("\n").slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 10 || f[3] !== "0A") continue;
    out.set(Number(f[9]), parseInt(f[1]!.slice(f[1]!.lastIndexOf(":") + 1), 16));
  }
  return out;
}
/** `netstat -ano -p TCP`: what listens, by its program's number. The word for "listening" is the system's language's, so it goes by the far end (`0.0.0.0:0`). */
export function listenersOfNetstat(text: string): { port: number; pid: number }[] {
  return text.split("\n").flatMap((line) => {
    const f = line.trim().split(/\s+/);
    if (f.length < 5 || f[0]!.toUpperCase() !== "TCP" || !/^(0\.0\.0\.0|\[::\]):0$/.test(f[2]!)) return [];
    return [{ port: Number(f[1]!.slice(f[1]!.lastIndexOf(":") + 1)), pid: Number(f.at(-1)) }];
  });
}

const within = (folder: string, path: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

async function onMac(folder: string, ask: Run): Promise<Listening[]> {
  const all = listenersOfLsof(await ask("/usr/sbin/lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"]).catch(() => ""));
  if (all.length === 0) return [];
  const folders = foldersOfLsof(await ask("/usr/sbin/lsof", ["-a", "-p", [...new Set(all.map((l) => l.pid))].join(","), "-d", "cwd", "-F", "pn"]).catch(() => ""));
  return all.filter((l) => within(folder, folders.get(l.pid) ?? ""));
}

async function onLinux(folder: string): Promise<Listening[]> {
  const sockets = new Map((await Promise.all(["/proc/net/tcp", "/proc/net/tcp6"].map((f) => readFile(f, "utf8").catch(() => "")))).flatMap((t) => [...listenersOfProc(t)]));
  if (sockets.size === 0) return [];
  const out: Listening[] = [];
  for (const pid of (await readdir("/proc").catch(() => [])).filter((n) => /^\d+$/.test(n))) {
    // Another person's programs, and those the system keeps closed, don't say: left out.
    const at = await readlink(`/proc/${pid}/cwd`).catch(() => undefined);
    if (at === undefined || !within(folder, at)) continue;
    const held = await Promise.all((await readdir(`/proc/${pid}/fd`).catch(() => [])).map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")));
    const program = (await readFile(`/proc/${pid}/comm`, "utf8").catch(() => "")).trim();
    for (const link of held) {
      const port = sockets.get(Number(/^socket:\[(\d+)\]$/.exec(link)?.[1] ?? NaN));
      if (port !== undefined) out.push({ port, pid: Number(pid), program });
    }
  }
  return out;
}

// (PowerShell writes a pipe in the console's code page unless told UTF-8: a folder named outside that page read back as "?" and matched nothing.)
async function onWindows(folders: readonly string[], ask: Run): Promise<Listening[]> {
  const all = listenersOfNetstat(await ask("netstat", ["-ano", "-p", "TCP"]).catch(() => ""));
  if (all.length === 0) return [];
  const pids = [...new Set(all.map((l) => l.pid))].filter((p) => Number.isInteger(p) && p > 4);
  const said = await ask("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; Get-CimInstance Win32_Process -Filter "${pids.map((p) => `ProcessId=${p}`).join(" OR ")}" | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress`], WINDOWS_PROGRAMS_MS).catch(() => "");
  let rows: { ProcessId?: number; Name?: string; CommandLine?: string | null }[] = [];
  try { rows = [JSON.parse(said)].flat() as typeof rows; } catch { /* nothing to go by */ }
  const plain = (s: string) => s.replace(/\//g, "\\").toLowerCase();
  // A command line names the folder as the program was started: a short 8.3 name or a junction stays as typed, where the real path spells it out.
  const wanted = folders.map((f) => plain(f).replace(/\\+$/, ""));
  const names = (line: string) => wanted.some((w) => { const i = line.indexOf(w); return i >= 0 && /^(?:[\\"' ]|$)/.test(line.slice(i + w.length)); });
  const of = new Map(rows.filter((r) => names(plain(r.CommandLine ?? ""))).map((r) => [r.ProcessId, r.Name ?? ""]));
  return all.flatMap((l) => (of.has(l.pid) ? [{ ...l, program: of.get(l.pid)! }] : []));
}

/** Asks a port of this computer for the head of its front page: HTTP answers in HTTP; a secure server ends that and takes a secure start. */
export async function speaks(port: number): Promise<"http" | "https" | undefined> {
  // A name like `localhost` has two addresses, and a server may listen on one.
  for (const host of ["127.0.0.1", "::1"]) {
    const plain = await new Promise<boolean | undefined>((done) => {
      let open = false;
      const s = tcp({ port, host }, () => { open = true; s.write(`HEAD / HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`); });
      const end = (v: boolean | undefined) => { s.destroy(); done(v); };
      s.setTimeout(ANSWER_MS, () => end(open ? false : undefined));
      s.once("data", (d) => end(String(d).startsWith("HTTP/")));
      s.once("error", () => end(open ? false : undefined));
      s.once("close", () => done(open ? false : undefined));
    });
    if (plain === true) return "http";
    if (plain === undefined) continue;
    const secure = await new Promise<boolean>((done) => {
      // Its certificate is one it made itself: this only asks whether it speaks TLS, and sends nothing.
      const s = tls({ port, host, rejectUnauthorized: false, servername: "localhost" }, () => end(true));
      const end = (v: boolean) => { s.destroy(); done(v); };
      s.setTimeout(ANSWER_MS, () => end(false));
      s.once("error", () => end(false));
    });
    return secure ? "https" : undefined;
  }
  return undefined;
}

/** The web servers whose programs work in `folder`, by port. */
export async function serversIn(folder: string, deps: ListeningDeps = {}): Promise<FolderServer[]> {
  const platform = deps.platform ?? process.platform, ask = deps.run ?? run;
  const real = await realpath(folder).catch(() => folder);
  const all = await (platform === "darwin" ? onMac(real, ask) : platform === "win32" ? onWindows([real, folder], ask) : onLinux(real));
  const byPort = new Map<number, Listening>();
  for (const l of all) if (l.pid !== (deps.own ?? process.pid) && !byPort.has(l.port)) byPort.set(l.port, l);
  const asked = await Promise.all([...byPort.values()].slice(0, ASKED_MAX).map(async (l) => ({ l, scheme: await (deps.speaks ?? speaks)(l.port) })));
  return asked.flatMap(({ l, scheme }) => (scheme === undefined ? [] : [{ ...l, program: basename(l.program).replace(/\.exe$/i, ""), scheme }])).sort((a, b) => a.port - b.port);
}
