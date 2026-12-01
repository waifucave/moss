// The packaged apps run nothing but their own sealed code: Electron's fuses RunAsNode, EnableNodeOptionsEnvironmentVariable and
// EnableNodeCliInspectArguments are OFF in the shipped binary (electron-builder.yml `electronFuses`), and an app (or the host, which is the same
// executable started with --moss-program=host) no longer runs code it is handed through the environment or the command line. Two proofs per
// executable:
//   1. the fuse wire in the file (read here: the sentinel, a version byte, a length byte, one state byte per fuse, '0' off, '1' on, 'r' removed);
//   2. the behaviour (Linux and Windows): `ELECTRON_RUN_AS_NODE=1 <exe> -e <code>` and `NODE_OPTIONS=--require <file> <exe>` run no code (a marker
//      the code would write is absent after the app has run ten seconds, then killed). On macOS the app is not started: its wire is read from
//      the Electron Framework inside it, and a dmg's copy is not launched from here.
// Prints one line per executable and exits 1 on any "no".
//   bun scripts/release/fuse-check.ts <label> <executable-or-.app>...
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";
const NAMES = ["RunAsNode", "EnableCookieEncryption", "EnableNodeOptionsEnvironmentVariable", "EnableNodeCliInspectArguments", "EnableEmbeddedAsarIntegrityValidation", "OnlyLoadAppFromAsar", "LoadBrowserProcessSpecificV8Snapshot", "GrantFileProtocolExtraPrivileges"] as const;
const MUST_BE_OFF = ["RunAsNode", "EnableNodeOptionsEnvironmentVariable", "EnableNodeCliInspectArguments"] as const;

/** The fuse states of a binary: name → "on" | "off" | "removed"; null when there is no wire in it. */
export function readFuses(file: Buffer): Record<string, string> | null {
  const at = file.indexOf(SENTINEL);
  if (at < 0) return null;
  const version = file[at + SENTINEL.length], length = file[at + SENTINEL.length + 1];
  if (version !== 1 || length === undefined) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < length && i < NAMES.length; i++) {
    const b = file[at + SENTINEL.length + 2 + i];
    out[NAMES[i]!] = b === 0x30 ? "off" : b === 0x31 ? "on" : b === 0x72 ? "removed" : `unknown(${b})`;
  }
  return out;
}

/** The file that holds the wire: the executable itself, or on macOS the Electron Framework inside the .app. */
function wireFile(target: string): string {
  if (target.endsWith(".app")) return join(target, "Contents", "Frameworks", "Electron Framework.framework", "Versions", "A", "Electron Framework");
  return target;
}

async function ranCode(exe: string, env: Record<string, string>, args: string[], marker: string, home: string): Promise<boolean> {
  const child = Bun.spawn([exe, ...args, "--no-sandbox", "--use-mock-keychain"], {
    env: { ...process.env, ...env, MOSS_HOME: join(home, "moss"), ...(process.platform === "linux" ? { HOME: home } : {}) }, stdout: "ignore", stderr: "ignore", stdin: "ignore",
  });
  for (let i = 0; i < 100 && !existsSync(marker) && child.exitCode === null; i++) await Bun.sleep(100);
  const ran = existsSync(marker);
  try { child.kill(); } catch { /* gone */ }
  await Promise.race([child.exited, Bun.sleep(5_000)]);
  return ran;
}

/** `<exe> --inspect=0`: with the inspect fuse off the flag is ignored, and no debugger address is printed (stderr, for ten seconds). */
async function printedDebugger(exe: string, home: string): Promise<boolean> {
  const child = Bun.spawn([exe, "--inspect=0", "--no-sandbox", "--use-mock-keychain"], {
    env: { ...process.env, MOSS_HOME: join(home, "moss"), ...(process.platform === "linux" ? { HOME: home } : {}) }, stdout: "pipe", stderr: "pipe", stdin: "ignore",
  });
  let text = "";
  const read = async (s: ReadableStream<Uint8Array>): Promise<void> => { try { for await (const c of s) text += new TextDecoder().decode(c); } catch { /* closed */ } };
  void read(child.stderr); void read(child.stdout);
  for (let i = 0; i < 100 && !/Debugger listening|ws:\/\/127\.0\.0\.1/.test(text) && child.exitCode === null; i++) await Bun.sleep(100);
  const printed = /Debugger listening|ws:\/\/127\.0\.0\.1/.test(text);
  try { child.kill(); } catch { /* gone */ }
  await Promise.race([child.exited, Bun.sleep(5_000)]);
  return printed;
}

export async function fuseLine(label: string, target: string): Promise<{ ok: boolean; line: string }> {
  const file = wireFile(target);
  if (!existsSync(file)) return { ok: false, line: `${label}: ${target}: no file to read (${file})` };
  const fuses = readFuses(readFileSync(file));
  if (fuses === null) return { ok: false, line: `${label}: ${target}: no fuse wire in the binary` };
  const on = MUST_BE_OFF.filter((n) => fuses[n] !== "off");
  const wire = `RunAsNode ${fuses.RunAsNode}, NodeOptions ${fuses.EnableNodeOptionsEnvironmentVariable}, CliInspect ${fuses.EnableNodeCliInspectArguments}, OnlyLoadAppFromAsar ${fuses.OnlyLoadAppFromAsar}`;
  if (on.length > 0) return { ok: false, line: `${label}: ${target}: no (${on.join(", ")} not off; ${wire})` };
  if (process.platform !== "linux" && process.platform !== "win32") return { ok: true, line: `${label}: ${target}: yes (${wire}; not started on this system)` };
  const home = mkdtempSync(join(tmpdir(), "moss-fuse-check-"));
  try {
    const m1 = join(home, "ran-as-node.txt"), m2 = join(home, "ran-node-options.txt"), pre = join(home, "pre.js");
    writeFileSync(pre, `require("fs").writeFileSync(${JSON.stringify(m2)}, "ran");\n`);
    const [a, b, c] = await Promise.all([
      ranCode(target, { ELECTRON_RUN_AS_NODE: "1" }, ["-e", `require("fs").writeFileSync(${JSON.stringify(m1)}, "ran")`], m1, join(home, "a")),
      ranCode(target, { NODE_OPTIONS: `--require ${pre.replace(/\\/g, "/")}` }, [], m2, join(home, "b")),
      printedDebugger(target, join(home, "c")),
    ]);
    const bad = [a ? "ELECTRON_RUN_AS_NODE=1 -e ran code" : "", b ? "NODE_OPTIONS=--require ran code" : "", c ? "--inspect=0 printed a debugger address" : ""].filter(Boolean);
    return bad.length > 0 ? { ok: false, line: `${label}: ${target}: no (${bad.join("; ")})` } : { ok: true, line: `${label}: ${target}: yes (${wire}; ELECTRON_RUN_AS_NODE=1 -e and NODE_OPTIONS=--require ran no code, --inspect=0 printed no debugger address)` };
  } finally {
    await Bun.sleep(300);
    try { rmSync(home, { recursive: true, force: true }); } catch { /* a locked image on Windows: left */ }
  }
}

if (import.meta.main) {
  const [label, ...targets] = process.argv.slice(2);
  if (targets.length === 0) { console.error("fuse-check: no executable given"); process.exit(2); }
  let bad = false;
  for (const t of targets) { const r = await fuseLine(label ?? "fuses", t); console.log(r.line); if (!r.ok) bad = true; }
  process.exitCode = bad ? 1 : 0;
}
