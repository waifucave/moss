// The Office tools without a panel: when the editor's panel isn't showing, a bot's OfficeOpen, OfficeExecute, OfficeInspect,
// OfficeCommands and OfficeSave are done by the app's own command-line program (WordCraft, GridCraft, DeckCraft: the unmodified
// program of each upstream release, staged inside MOSS at `bin/<app>-cli/`, named in the manifest's `host.outside.programs`), one
// process per call, never the app's window and never its MCP server.
//
// The program works on a COPY of the document in this plugin's own temp folder (the plugin sees nothing else of the person's
// files): OfficeOpen copies the file in through the files API, each OfficeExecute runs the program on the copy and keeps its
// result as the copy, and OfficeSave writes the copy back through `writeInPlace`, the same guarded write a panel's save uses
// (a result that lacks content the original had is refused and the file is left as it was).
//
// The program comes with MOSS: there is nothing to download and no card. It runs through `outside.run` (the engine runs a staged program
// only from MOSS's verified copy, as the person, outside the sandbox), on the copy's folder alone.
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APPS, appForFile, baseName, extOf, samePath, type AppId, type OfficeApp } from "../shared/apps";
import { copyFormat, looksLike } from "../shared/save";
import { isRefusalText, refusalText } from "../shared/save-guard";
import { readWhole, sameFile, writeDocument, writeInPlace, type FileCalls, type SaveGuards } from "./files";

/** What one run of the program came to. */
export interface RunResult { code: number; stdout: string; stderr: string; /** Killed at the time limit. */ timedOut?: boolean; /** Killed for printing more than the cap (`OUTPUT_CAP`). */ overCap?: boolean }
/** The most a program may print, each of stdout and stderr (bytes): past it the run is stopped. */
export const OUTPUT_CAP = 4 * 1024 * 1024;
/** After the polite stop at a time limit, how long before the process is killed outright. */
export const KILL_GRACE_MS = 2_000;
/** Starts a program (a test's seam): its path, its arguments, the folder it runs in. */
export type Runner = (program: string, args: string[], cwd: string, timeoutMs: number) => Promise<RunResult>;

export interface HeadlessDeps {
  files: FileCalls;
  guards: SaveGuards;
  /** Starts a program (the engine's `outside.run`: a staged program, from MOSS's verified copy); tests give `run` instead. */
  run: Runner;
  /** Where the copies live (the plugin's own temp folder). */
  tmpRoot?: string;
  platform?: NodeJS.Platform;
  /** One program run's limit. */
  timeoutMs?: number;
}

/** The program's file in the folder MOSS stages for it (`bin/<app>-cli/`, the upstream release's own layout), by platform. */
export function programPath(app: AppId, platform: NodeJS.Platform): string {
  return platform === "win32" ? `${app}-cli.exe` : platform === "darwin" ? `${app}-cli` : `bin/${app}-cli`;
}

/** What the manifest's `host.outside.programs` names for the program: `staged:` and its path from the plugin's top folder. */
export function stagedProgram(app: AppId, platform: NodeJS.Platform): string {
  return `staged:bin/${app}-cli/${programPath(app, platform)}`;
}

/** The systems the programs are staged for (the release's targets). */
export const PROGRAM_PLATFORMS: readonly NodeJS.Platform[] = ["darwin", "linux", "win32"];

/** How each program takes a file in and out. */
const CLI: Record<AppId, { prog: string; in: string; out: string; inspect: string[] }> = {
  wordcraft: { prog: "wordcraft-cli", in: "--file", out: "--save", inspect: ["inspect"] },
  gridcraft: { prog: "gridcraft-cli", in: "--in", out: "--out", inspect: ["info", "--json"] },
  deckcraft: { prog: "deckcraft-cli", in: "--in", out: "--save", inspect: ["info"] },
};

class Refusal extends Error {}
const refuse = (m: string): never => {
  throw new Refusal(m);
};
export const isRefusal = (e: unknown): e is Refusal => e instanceof Refusal;

/** Reads a stream up to `cap` bytes; `over` is set when more came (the rest is dropped). */
async function readCapped(stream: ReadableStream<Uint8Array>, cap: number, onOver: () => void): Promise<string> {
  const chunks: Uint8Array[] = [];
  let n = 0;
  let over = false;
  for await (const c of stream as unknown as AsyncIterable<Uint8Array>) {
    if (over) continue;
    n += c.length;
    if (n > cap) { over = true; chunks.push(c.subarray(0, Math.max(0, c.length - (n - cap)))); onOver(); continue; }
    chunks.push(c);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** The program as a process: no display, no window, a folder of its own to work in. Output is read up to `cap` bytes each (past
 *  it the run is stopped, `overCap`), and at the time limit it is asked to stop (SIGTERM) and killed after `grace` (`timedOut`). */
export function spawnWith(o: { cap?: number; grace?: number } = {}): Runner {
  return async (program, args, cwd, timeoutMs) => {
    const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, TMPDIR: cwd, TMP: cwd, TEMP: cwd, LANG: "C.UTF-8" };
    if (process.platform === "win32") for (const k of ["SystemRoot", "SYSTEMROOT", "windir", "ComSpec", "PATHEXT"]) if (process.env[k] !== undefined) env[k] = process.env[k]!;
    const p = Bun.spawn([program, ...args], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    let timedOut = false;
    let overCap = false;
    let hard: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      p.kill("SIGTERM");
      hard = setTimeout(() => p.kill("SIGKILL"), o.grace ?? KILL_GRACE_MS);
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    const cap = o.cap ?? OUTPUT_CAP;
    const over = () => { if (!overCap) { overCap = true; stop(); } };
    try {
      const out = readCapped(p.stdout, cap, over);
      const err = readCapped(p.stderr, cap, over);
      const code = await p.exited;
      // What a grandchild still holds open past the program's own end isn't waited for.
      const settle = (r: Promise<string>): Promise<string> => Promise.race([r, new Promise<string>((done) => setTimeout(() => done(""), 1_500))]);
      const [stdout, stderr] = await Promise.all([settle(out), settle(err)]);
      return { code, stdout, stderr, ...(timedOut ? { timedOut } : {}), ...(overCap ? { overCap } : {}) };
    } finally {
      clearTimeout(timer);
      if (hard !== undefined) clearTimeout(hard);
    }
  };
}
export const spawnProgram: Runner = spawnWith();

/** A document the program works on: its copy, and the file it was read from. */
interface Copy {
  dir: string;
  /** The file's name in `dir` (the format the program keeps it in). */
  file: string;
  /** The tree path it was read from, and saves to (absent: a file the program can't write back, saved with a path). */
  target?: string;
  dirty: boolean;
}

const ext = (name: string) => extOf(name);

export class Headless {
  readonly #copies = new Map<AppId, Copy>();
  #seq = 0;

  constructor(private readonly d: HeadlessDeps) {}

  #run = (program: string, args: string[], cwd: string) => this.d.run(program, args, cwd, this.d.timeoutMs ?? 120_000);
  #platform = () => this.d.platform ?? process.platform;

  /** The program, as the engine names it to run it. MOSS stages it for the systems it ships for; elsewhere a panel is the way in. */
  async program(app: OfficeApp): Promise<string> {
    const platform = this.#platform();
    if (!PROGRAM_PLATFORMS.includes(platform)) refuse(`${app.editor}'s command-line program isn't offered for this computer, so ${app.title} needs its panel showing.`);
    return stagedProgram(app.id, platform);
  }

  /** One run of the program in `dir`; refuses with the program's own words when it fails. */
  async #exec(prog: string, args: string[], dir: string): Promise<string> {
    let r: RunResult;
    try {
      r = await this.#run(prog, args, dir);
    } catch (e) {
      return refuse(`the command-line program didn't start: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (r.timedOut === true) return refuse(`the command-line program timed out after ${Math.round((this.d.timeoutMs ?? 120_000) / 1000)} s and was stopped; nothing was changed.`);
    if (r.overCap === true) return refuse(`the command-line program printed more than ${Math.round(OUTPUT_CAP / 1024 / 1024)} MB and was stopped; nothing was changed.`);
    if (r.code !== 0) return refuse(`the command-line program failed (exit ${r.code}): ${(r.stderr.trim() || r.stdout.trim() || "no message").slice(0, 1500)}`);
    return r.stdout.trim();
  }

  /** The copy of the document the program works on: the one open, or `path` opened now. */
  async #copyFor(app: OfficeApp, path: unknown): Promise<Copy> {
    if (typeof path === "string" && path !== "") {
      const have = this.#copies.get(app.id);
      if (have?.target === undefined || !(samePath(have.target, path) || (await sameFile(this.d.files, have.target, path)))) await this.open(app, path, false);
    }
    return this.#copies.get(app.id) ?? refuse(`no ${app.title} document is open without the panel: pass the file's path (or OfficeOpen it first).`);
  }

  dirtyCopy(app: AppId): { target?: string } | undefined {
    const c = this.#copies.get(app);
    return c?.dirty === true ? { ...(c.target !== undefined ? { target: c.target } : {}) } : undefined;
  }

  /** The file an app's copy was made from and whether it holds edits that aren't saved; undefined with no copy of a file. */
  copyOf(app: AppId): { target: string; dirty: boolean } | undefined {
    const c = this.#copies.get(app);
    return c?.target === undefined ? undefined : { target: c.target, dirty: c.dirty };
  }

  /** Lets go of an app's copy (the person showed the panel, or discarded it). */
  forget(app: AppId): void {
    const c = this.#copies.get(app);
    if (c === undefined) return;
    this.#copies.delete(app);
    rmSync(c.dir, { recursive: true, force: true });
  }

  /** Lets go of every app's copy (the plugin's host stops): no copy folder is left on disk. */
  forgetAll(): void {
    for (const app of [...this.#copies.keys()]) this.forget(app);
  }

  async open(app: OfficeApp, path: string, discard: boolean): Promise<string> {
    const e = ext(path);
    if (![...app.writes, ...app.importOnly].includes(e)) refuse(`${app.title} doesn't open .${e || "(no extension)"} files`);
    const old = this.#copies.get(app.id);
    if (old?.dirty === true && discard !== true && !(old.target !== undefined && samePath(old.target, path))) refuse(`${baseName(old.target ?? "the document")} has changes that aren't saved. Save it first, or pass discard: true to replace it.`);
    // The file is read first: a path that isn't a file is refused before anything runs.
    const data = await readWhole(this.d.files, path);
    const prep = await this.d.guards.prepare(path, data);
    const prog = await this.program(app);
    const root = this.d.tmpRoot ?? tmpdir();
    mkdirSync(root, { recursive: true });
    const dir = mkdtempSync(join(root, `office-${app.id}-`));
    const importOnly = app.importOnly.includes(e);
    const file = `doc.${importOnly ? app.native : e}`;
    try {
      if (importOnly) {
        writeFileSync(join(dir, `in.${e}`), data);
        await this.#exec(prog, ["convert", `in.${e}`, file], dir);
        rmSync(join(dir, `in.${e}`), { force: true });
      } else {
        writeFileSync(join(dir, file), data);
      }
    } catch (err) {
      rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    if (old !== undefined) this.forget(app.id);
    prep.accept();
    this.#copies.set(app.id, { dir, file, ...(importOnly ? {} : { target: path }), dirty: false });
    const notes = prep.opened.notes;
    return `Opened ${baseName(path)} with ${app.editor}'s command-line program (${programPath(app.id, this.#platform())}; no panel; the file is changed only by OfficeSave).${importOnly ? ` ${app.title} can't write .${e}: saving it needs OfficeSave with a path ending .${app.native}.` : ""}${notes.length > 0 ? ` ${notes.join(" ")}` : ""}`;
  }

  async execute(app: OfficeApp, command: string, params: unknown, path: unknown): Promise<string> {
    const c = await this.#copyFor(app, path);
    const prog = await this.program(app);
    const cli = CLI[app.id];
    const out = `next.${ext(c.file)}`;
    const p = params !== null && typeof params === "object" && Object.keys(params as object).length > 0 ? JSON.stringify(params) : undefined;
    const cmd = p === undefined ? command : `${command}=${p}`;
    let said: string;
    try {
      said = await this.#exec(prog, ["run", cli.in, c.file, "--cmd", cmd, cli.out, out], c.dir);
      renameSync(join(c.dir, out), join(c.dir, c.file));
    } catch (e) {
      // A run that failed, timed out or printed too much leaves the copy as it was.
      rmSync(join(c.dir, out), { force: true });
      throw e;
    }
    c.dirty = true;
    return `${said === "" ? "Done." : said}\n(applied to the document's copy; OfficeSave writes it to ${c.target !== undefined ? baseName(c.target) : "a path you give"})`;
  }

  async inspect(app: OfficeApp, path: unknown): Promise<string> {
    const c = await this.#copyFor(app, path);
    const prog = await this.program(app);
    return this.#exec(prog, [...CLI[app.id].inspect, c.file], c.dir);
  }

  async commands(app: OfficeApp, search: string, path: unknown): Promise<string> {
    const have = typeof path === "string" && path !== "" ? await this.#copyFor(app, path) : this.#copies.get(app.id);
    const prog = await this.program(app);
    const root = this.d.tmpRoot ?? tmpdir();
    mkdirSync(root, { recursive: true });
    const own = have === undefined ? mkdtempSync(join(root, `office-${app.id}-cmds-`)) : undefined;
    let all: string;
    try {
      all = await this.#exec(prog, ["commands"], have?.dir ?? own!);
    } finally {
      if (own !== undefined) rmSync(own, { recursive: true, force: true });
    }
    const lines = all.split("\n");
    const q = search.trim().toLowerCase();
    const found = q === "" ? lines : lines.filter((l) => l.toLowerCase().includes(q));
    return `${found.length} of ${lines.length} lines${q !== "" ? ` matching "${q}"` : ""}:\n${found.join("\n")}`;
  }

  async save(app: OfficeApp, to: unknown): Promise<string> {
    const c = this.#copies.get(app.id) ?? refuse(`no ${app.title} document is open without the panel: OfficeOpen a file first.`);
    const own = typeof to !== "string" || to === "" || (c.target !== undefined && (samePath(c.target, to) || (await sameFile(this.d.files, c.target, to))));
    if (own) {
      if (c.target === undefined) refuse(`Not saved: this document came from a format ${app.title} can't write: OfficeSave with a path ending .${app.native}.`);
      const data = new Uint8Array(readFileSync(join(c.dir, c.file)));
      const w = await writeInPlace(this.d.files, this.d.guards, c.target!, data);
      if (!w.written) {
        const why = refusalText(w.refused);
        return refuse(`Not saved: ${why}${isRefusalText(why) ? ". The original file is unchanged. OfficeSave with a path of its own writes a copy, or tell the person to use Save as." : ""}`);
      }
      c.dirty = false;
      return `Saved ${baseName(c.target!)} (${data.length} bytes) at ${c.target}.`;
    }
    const path = to as string;
    const f = copyFormat(app, path);
    if ("refused" in f) refuse(f.refused);
    const prog = await this.program(app);
    const outName = `copy-${++this.#seq}.${(f as { format: string }).format}`;
    await this.#exec(prog, ["convert", c.file, outName], c.dir);
    const data = new Uint8Array(readFileSync(join(c.dir, outName)));
    rmSync(join(c.dir, outName), { force: true });
    if (!looksLike((f as { format: string }).format, data)) refuse(`the program's file isn't a .${(f as { format: string }).format} file, so nothing was written`);
    try {
      await writeDocument(this.d.files, path, data);
      this.d.guards.forget(path);
    } catch (e) {
      return refuse(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
    }
    return `Saved ${baseName(path)} (${data.length} bytes) at ${path}. The open document keeps its own file.`;
  }

  /** For OfficeStatus: where each app's headless side stands. */
  async status(): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    for (const app of APPS) {
      // The program comes with MOSS: it is there on the systems MOSS ships for.
      const program = PROGRAM_PLATFORMS.includes(this.#platform()) ? "bundled" : "not offered for this computer";
      const c = this.#copies.get(app.id);
      out[app.panel] = { program, ...(c !== undefined ? { file: c.target ?? c.file, unsaved: c.dirty } : {}) };
    }
    return out;
  }

  /** The app a path belongs to by its extension. */
  appOf(path: string): OfficeApp | undefined {
    return appForFile(path);
  }
}
