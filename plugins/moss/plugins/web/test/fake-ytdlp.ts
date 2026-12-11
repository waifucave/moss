// A fake yt-dlp for the rows: a launcher that runs a small Bun script, which logs its argv and answers `-J` with the
// canned JSON of a config file and a download with a small file. No network, no real yt-dlp.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeConfig {
  /** `-J` prints this. */
  info?: unknown;
  /** `-J` exits with this and says `infoStderr`. */
  infoExit?: number;
  infoStderr?: string;
  /** `-J` prints nothing, exits 0 and says this (a video the filter left out). */
  infoSilentStderr?: string;
  /** The download exits with this and says `dlStderr`. */
  dlExit?: number;
  dlStderr?: string;
  fileBytes?: number;
  ext?: string;
  /** Every run waits this long first (a hang to cancel). */
  hangMs?: number;
}

const SCRIPT = `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [cfgPath, logPath, ...args] = process.argv.slice(2);
const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
appendFileSync(logPath, JSON.stringify({ args, deno: process.env.DENO_DIR ?? null, xdg: process.env.XDG_CACHE_HOME ?? null }) + "\\n");
if (cfg.hangMs) await new Promise((r) => setTimeout(r, cfg.hangMs));
if (args.includes("-J")) {
  if (cfg.infoExit) { process.stderr.write(cfg.infoStderr ?? "ERROR: failed\\n"); process.exit(cfg.infoExit); }
  if (cfg.infoSilentStderr) { process.stderr.write(cfg.infoSilentStderr); process.exit(0); }
  process.stdout.write(JSON.stringify(cfg.info) + "\\n");
  process.exit(0);
}
if (cfg.dlExit) { process.stderr.write(cfg.dlStderr ?? "ERROR: failed\\n"); process.exit(cfg.dlExit); }
const dir = args[args.indexOf("-P") + 1];
const tpl = args[args.indexOf("-o") + 1];
const name = tpl.replace("%(title).60B", "Some_title").replace("%(id).24B", "abc123").replace("%(ext)s", cfg.ext ?? "mp4");
writeFileSync(join(dir, name), Buffer.alloc(cfg.fileBytes ?? 2000, 7));
process.stdout.write(join(dir, name) + "\\n");
`;

export interface Fake {
  /** The executable `programs().ytDlp` names. */
  exe: string;
  set(cfg: FakeConfig): void;
  /** Every run's argv, in order, and what the helper cache variables were. */
  runs(): { args: string[]; deno: string | null; xdg: string | null }[];
}

export function makeFake(dir: string, cfg: FakeConfig): Fake {
  mkdirSync(dir, { recursive: true });
  const script = join(dir, "fake-ytdlp.js");
  const cfgPath = join(dir, "fake-ytdlp.json");
  const logPath = join(dir, "fake-ytdlp.log");
  writeFileSync(script, SCRIPT);
  writeFileSync(cfgPath, JSON.stringify(cfg));
  writeFileSync(logPath, "");
  const win = process.platform === "win32";
  const exe = join(dir, win ? "fake-ytdlp.cmd" : "fake-ytdlp");
  if (win) writeFileSync(exe, `@"${process.execPath}" "${script}" "${cfgPath}" "${logPath}" %*\r\n`);
  else {
    writeFileSync(exe, `#!/bin/sh\nexec "${process.execPath}" "${script}" "${cfgPath}" "${logPath}" "$@"\n`);
    chmodSync(exe, 0o755);
  }
  return {
    exe,
    set: (c) => writeFileSync(cfgPath, JSON.stringify(c)),
    runs: () => readFileSync(logPath, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l)),
  };
}
