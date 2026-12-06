// The packaged apps run nothing but their own sealed code: Electron's fuses RunAsNode, EnableNodeOptionsEnvironmentVariable and
// EnableNodeCliInspectArguments are OFF in the shipped binary (electron-builder.yml `electronFuses`), and an app (or the host, which is the same
// executable started with --moss-program=host) no longer runs code it is handed through the environment or the command line. Two proofs per
// executable:
//   1. the fuse wire in the file (read here: the sentinel, which must appear exactly once, a version byte, a length byte, one state byte per
//      fuse, '0' off, '1' on, 'r' removed; anything else, a short wire or a missing file is a "no");
//   2. the behaviour (Linux and Windows): `ELECTRON_RUN_AS_NODE=1 <exe> -e <code>`, `NODE_OPTIONS=--require <file> <exe>` and `<exe> --inspect=0` run
//      no code and print no debugger address. A check can pass for the wrong reason (an app that exits at once writes no marker either), so:
//      the same marker scripts are first run under plain Bun (they DO write), each app child must still be ALIVE three seconds after it was
//      launched (one that was not is "not checked", which is a "no"), the checks run one after another, each with its own home, user data and
//      temp folders, and the hosts are started the way they really are (`--moss-program=host --moss-headless`). Every process the check
//      started, helpers included, is ended (a tree kill; the count is printed). On macOS the app is not started: its wire is read from the
//      Electron Framework inside it (a helper bundle's own), and a dmg's copy is not launched from here.
// Prints one line per executable and exits 1 on any "no".
//   bun scripts/release/fuse-check.ts <label> <executable-or-.app>...
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { killTree } from "../acceptance/win";

const SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";
const NAMES = ["RunAsNode", "EnableCookieEncryption", "EnableNodeOptionsEnvironmentVariable", "EnableNodeCliInspectArguments", "EnableEmbeddedAsarIntegrityValidation", "OnlyLoadAppFromAsar", "LoadBrowserProcessSpecificV8Snapshot", "GrantFileProtocolExtraPrivileges"] as const;
/** Off in every build, whatever the builder files say (the floor: a builder file edited to allow one still fails here). */
const MUST_BE_OFF = ["RunAsNode", "EnableNodeOptionsEnvironmentVariable", "EnableNodeCliInspectArguments"] as const;
/** The builder files whose `electronFuses` the shipped binaries are built from: what they set is what the check requires. */
const BUILDER_FILES = [join(import.meta.dir, "..", "..", "apps", "desktop", "electron-builder.yml"), join(import.meta.dir, "..", "..", "apps", "moss", "electron-builder.yml")];
/** Electron has no asar integrity check on Linux: the one fuse a platform leaves out of the required set. */
const NOT_ON_LINUX = ["EnableEmbeddedAsarIntegrityValidation"];

/** The states the builder files ask for, by wire name ("on" | "off"), from their `electronFuses` blocks; `{ error }` when a block is missing, names
 *  a fuse the wire does not have, or two files disagree. */
export function wantedFuses(texts: readonly string[]): { want: Record<string, "on" | "off"> } | { error: string } {
  const want: Record<string, "on" | "off"> = {};
  for (const text of texts) {
    const block = /^electronFuses:\s*\n((?:[ \t]+.*\n?)*)/m.exec(text);
    if (block === null) return { error: "a builder file has no electronFuses block" };
    for (const line of block[1]!.split("\n")) {
      const m = /^\s+([A-Za-z]+):\s*(true|false)\s*(?:#.*)?$/.exec(line);
      if (m === null) continue;
      const name = NAMES.find((n) => n.toLowerCase() === m[1]!.toLowerCase());
      if (name === undefined) return { error: `a builder file sets ${m[1]}, which is no fuse the wire reads` };
      const state = m[2] === "true" ? "on" : "off";
      if (want[name] !== undefined && want[name] !== state) return { error: `the builder files disagree on ${name}` };
      want[name] = state;
    }
  }
  return { want };
}

/** What a fuse state breaks, as names: every fuse the builder files set must read as set (the integrity one not on Linux), and the three
 *  that run foreign code are off whatever the files say. Empty when nothing is wrong. */
export function requiredFuses(want: Record<string, "on" | "off">, platform: NodeJS.Platform): Record<string, "on" | "off"> {
  const required: Record<string, "on" | "off"> = { ...want };
  for (const n of MUST_BE_OFF) required[n] = "off";
  if (platform === "linux") for (const n of NOT_ON_LINUX) delete required[n];
  return required;
}

export function fuseProblems(fuses: Record<string, string>, want: Record<string, "on" | "off">, platform: NodeJS.Platform): string[] {
  return Object.entries(requiredFuses(want, platform)).filter(([n, state]) => fuses[n] !== state).map(([n, state]) => `${n} not ${state}`);
}

/** The result line's fuses: every fuse the decision requires, in the wire's order, with the state read (from the same set `fuseProblems` uses),
 *  and the ones a platform leaves out said so. */
export function fuseWire(fuses: Record<string, string>, want: Record<string, "on" | "off">, platform: NodeJS.Platform): string {
  const required = requiredFuses(want, platform);
  const parts = NAMES.filter((n) => required[n] !== undefined).map((n) => `${n} ${fuses[n] ?? "unread"}`);
  const left = NAMES.filter((n) => want[n] !== undefined && required[n] === undefined).map((n) => `${n} not required on ${platform === "linux" ? "Linux" : platform} (reads ${fuses[n] ?? "unread"})`);
  return [...parts, ...left].join(", ");
}
const ALIVE_AFTER_MS = 3_000;
const WATCH_MS = 8_000;

/** The fuse states of a binary: name → "on" | "off" | "removed"; `{ error }` when there is no usable wire in it (none, more than one, a wrong version, no length). */
export function readFuses(file: Buffer): { fuses: Record<string, string> } | { error: string } {
  const at = file.indexOf(SENTINEL);
  if (at < 0) return { error: "no fuse wire in the binary" };
  if (file.lastIndexOf(SENTINEL) !== at) return { error: "the fuse sentinel appears more than once" };
  const version = file[at + SENTINEL.length], length = file[at + SENTINEL.length + 1];
  if (version !== 1) return { error: `the fuse wire's version is ${version}, not 1` };
  if (length === undefined || length < 1) return { error: "the fuse wire has no length" };
  const fuses: Record<string, string> = {};
  for (let i = 0; i < length && i < NAMES.length; i++) {
    const b = file[at + SENTINEL.length + 2 + i];
    fuses[NAMES[i]!] = b === 0x30 ? "off" : b === 0x31 ? "on" : b === 0x72 ? "removed" : `unknown(${b})`;
  }
  return { fuses };
}

/** The file that holds the wire: the executable itself, or on macOS the Electron Framework inside the .app (the helper bundle has its own). */
function wireFile(target: string): string {
  if (target.endsWith(".app")) return join(target, "Contents", "Frameworks", "Electron Framework.framework", "Versions", "A", "Electron Framework");
  return target;
}

const isHost = (target: string): boolean => /^moss-host(\.exe)?$/.test(basename(target)) || basename(target) === "MOSS Host.app";

/** The process ids under `pid` (macOS and Linux). */
function descendants(pid: number): number[] {
  const out = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).stdout ?? "";
  const kids = new Map<number, number[]>();
  for (const l of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(l);
    if (m) kids.set(Number(m[2]), [...(kids.get(Number(m[2])) ?? []), Number(m[1])]);
  }
  const all: number[] = [];
  const walk = (p: number): void => { for (const k of kids.get(p) ?? []) { all.push(k); walk(k); } };
  walk(pid);
  return all;
}

type Child = ReturnType<typeof Bun.spawn>;

/** Ends the child and everything under it; says how many were still there. Windows: `taskkill /T /F`. Elsewhere a signal, five seconds, then a hard one. */
async function endTree(child: Child): Promise<number> {
  let left = 0;
  if (process.platform === "win32") { killTree(child.pid); await Promise.race([child.exited, Bun.sleep(5_000)]); return -1; }
  const under = descendants(child.pid);
  try { child.kill(); } catch { /* gone */ }
  await Promise.race([child.exited, Bun.sleep(5_000)]);
  for (const p of [child.pid, ...under]) {
    try { process.kill(p, 0); left++; process.kill(p, "SIGKILL"); } catch { /* gone */ }
  }
  return left;
}

interface Launch { home: string; env: Record<string, string>; args: string[]; marker?: string; watchText?: RegExp }
interface Outcome { alive: boolean; hit: boolean; left: number; exit: number | null; out: string }

/** The first lines of what a launch printed, on one line, cut short: what a "not checked" says about why the app ended. */
const firstLines = (text: string): string => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 6).join(" | ").slice(0, 600) || "(nothing printed)";

/** Starts `exe`, requires it alive `ALIVE_AFTER_MS` after the launch, then watches up to `WATCH_MS` for the marker (or the text), and ends the tree.
 *  Its output (Chromium's own log goes to stderr) and its exit code are kept: a launch that ends early says how and why. */
async function launch(exe: string, o: Launch): Promise<Outcome> {
  mkdirSync(join(o.home, "temp"), { recursive: true });
  const own = { MOSS_HOME: join(o.home, "moss"), TMPDIR: join(o.home, "temp"), TEMP: join(o.home, "temp"), TMP: join(o.home, "temp"),
    ...(process.platform === "win32" ? { APPDATA: join(o.home, "appdata"), LOCALAPPDATA: join(o.home, "localappdata"), USERPROFILE: o.home } : { HOME: o.home, XDG_CONFIG_HOME: join(o.home, "config") }) };
  // `--moss-headless` and an explicit `--user-data-dir` on EVERY launch: Windows reads the user data folder from the system, not from APPDATA,
  // so without them each launch shared the person's own folder and single-instance lock, and a second instance (or an earlier launch's
  // surviving helper) handed over to the first and exited 0 at once (MOSS Code.exe on the Windows runner: "exit 0; nothing printed").
  const headless = o.args.includes("--moss-headless") ? [] : ["--moss-headless"];
  const child = Bun.spawn([exe, ...o.args, ...headless, `--user-data-dir=${join(o.home, "user-data")}`, "--no-sandbox", "--use-mock-keychain", "--enable-logging=stderr"], {
    env: { ...process.env, ...own, ...o.env }, stdout: "pipe", stderr: "pipe", stdin: "ignore",
  });
  let text = "";
  const drain = async (s: ReadableStream<Uint8Array> | undefined): Promise<void> => { if (!s) return; try { for await (const c of s) text += new TextDecoder().decode(c); } catch { /* closed */ } };
  void drain(child.stdout as ReadableStream<Uint8Array>); void drain(child.stderr as ReadableStream<Uint8Array>);
  const hit = (): boolean => (o.marker !== undefined && existsSync(o.marker)) || (o.watchText !== undefined && o.watchText.test(text));
  await Bun.sleep(ALIVE_AFTER_MS);
  const alive = child.exitCode === null;
  const exit = child.exitCode;
  for (let i = 0; i < (WATCH_MS - ALIVE_AFTER_MS) / 100 && !hit() && child.exitCode === null; i++) await Bun.sleep(100);
  const result = { alive, hit: hit(), exit, out: firstLines(text) };
  return { ...result, left: await endTree(child) };
}

/** The positive control: the marker scripts, run under plain Bun, do write their markers (so an absent marker under the app means something). */
function controlWrites(home: string): string | null {
  const m = join(home, "control.txt");
  const script = join(home, "control.js");
  writeFileSync(script, `require("fs").writeFileSync(${JSON.stringify(m)}, "ran");\n`);
  const r = spawnSync(process.execPath, [script], { stdio: "ignore", env: { ...process.env, BUN_BE_BUN: "1" } });
  if (r.status !== 0 || !existsSync(m)) return "the control (the same marker script under plain Bun) did not write its marker";
  rmSync(m, { force: true });
  const e = spawnSync(process.execPath, ["-e", `require("fs").writeFileSync(${JSON.stringify(m)}, "ran")`], { stdio: "ignore" });
  if (e.status !== 0 || !existsSync(m)) return "the control (`-e` under plain Bun) did not write its marker";
  return null;
}

export async function fuseLine(label: string, target: string): Promise<{ ok: boolean; line: string }> {
  const file = wireFile(target);
  if (!existsSync(file)) return { ok: false, line: `${label}: ${target}: no (no file to read: ${file})` };
  const read = readFuses(readFileSync(file));
  if ("error" in read) return { ok: false, line: `${label}: ${target}: no (${read.error})` };
  const fuses = read.fuses;
  const asked = wantedFuses(BUILDER_FILES.map((f) => { try { return readFileSync(f, "utf8"); } catch { return ""; } }));
  if ("error" in asked) return { ok: false, line: `${label}: ${target}: no (${asked.error})` };
  const on = fuseProblems(fuses, asked.want, process.platform);
  const wire = fuseWire(fuses, asked.want, process.platform);
  if (on.length > 0) return { ok: false, line: `${label}: ${target}: no (${on.join(", ")}; ${wire})` };
  if (process.platform !== "linux" && process.platform !== "win32") return { ok: true, line: `${label}: ${target}: yes (${wire}; not started on this system)` };
  const root = mkdtempSync(join(tmpdir(), "moss-fuse-check-"));
  try {
    const bad = controlWrites(root);
    if (bad !== null) return { ok: false, line: `${label}: ${target}: no (not checked: ${bad})` };
    const base = isHost(target) ? ["--moss-program=host", "--moss-headless"] : [];
    const m1 = join(root, "ran-as-node.txt"), m2 = join(root, "ran-node-options.txt"), pre = join(root, "pre.js");
    writeFileSync(pre, `require("fs").writeFileSync(${JSON.stringify(m2)}, "ran");\n`);
    // One after another, each with its own folders: a single-instance lock or a shared user data folder must not make the second quit at once.
    const a = await launch(target, { home: join(root, "a"), env: { ELECTRON_RUN_AS_NODE: "1" }, args: ["-e", `require("fs").writeFileSync(${JSON.stringify(m1)}, "ran")`, ...base], marker: m1 });
    const b = await launch(target, { home: join(root, "b"), env: { NODE_OPTIONS: `--require ${pre.replace(/\\/g, "/")}` }, args: base, marker: m2 });
    const c = await launch(target, { home: join(root, "c"), env: {}, args: ["--inspect=0", ...base], watchText: /Debugger listening|ws:\/\/127\.0\.0\.1/ });
    // The two launches that hand the app code to run must have stayed up: an app that ended by itself writes no marker either. The inspector
    // launch may END with the app's refusal of the flag (the fuse is off: the flag is not served), which is the proof for it when the
    // output says so; an end for any other reason, or no message, is "not checked".
    const refusedAtStart = !c.alive && c.exit !== null && c.exit !== 0 && /inspect|debug/i.test(c.out) && !/Debugger listening/.test(c.out);
    const facts = (name: string, o: Outcome): string => `${name} launch ended by itself (exit ${o.exit}; first output: ${o.out})`;
    const notStayed = [a.alive ? "" : facts("ELECTRON_RUN_AS_NODE=1", a), b.alive ? "" : facts("NODE_OPTIONS", b), c.alive || refusedAtStart ? "" : facts("--inspect=0", c)].filter(Boolean);
    if (notStayed.length > 0) return { ok: false, line: `${label}: ${target}: no (not checked: the app was not alive ${ALIVE_AFTER_MS / 1000} s after its launch, so an absent marker proves nothing; ${notStayed.join("; ")})` };
    const ran = [a.hit ? "ELECTRON_RUN_AS_NODE=1 -e ran code" : "", b.hit ? "NODE_OPTIONS=--require ran code" : "", c.hit ? "--inspect=0 printed a debugger address" : ""].filter(Boolean);
    if (ran.length > 0) return { ok: false, line: `${label}: ${target}: no (${ran.join("; ")})` };
    const left = a.left + b.left + c.left;
    return { ok: true, line: `${label}: ${target}: yes (${wire}; the control script writes; the app stayed up ${ALIVE_AFTER_MS / 1000} s on the two code launches and ELECTRON_RUN_AS_NODE=1 -e and NODE_OPTIONS=--require ran no code; --inspect=0 ${refusedAtStart ? `was refused at start (exit ${c.exit}: ${c.out})` : "printed no debugger address"}; ${left < 0 ? "process trees ended" : `${left} process(es) were still up and ended`})` };
  } finally {
    await Bun.sleep(500);
    try { rmSync(root, { recursive: true, force: true }); } catch { /* a locked image on Windows: left */ }
  }
}

if (import.meta.main) {
  const [label, ...targets] = process.argv.slice(2);
  if (targets.length === 0) { console.error("fuse-check: no executable given"); process.exit(2); }
  let bad = false;
  for (const t of targets) { const r = await fuseLine(label ?? "fuses", t); console.log(r.line); if (!r.ok) bad = true; }
  process.exitCode = bad ? 1 : 0;
}
