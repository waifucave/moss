// The Office tools without a panel: when the editor's panel isn't showing, a bot's OfficeOpen, OfficeExecute, OfficeInspect,
// OfficeCommands and OfficeSave are done by the app's own command-line program (WordCraft, GridCraft, DeckCraft: the
// manifest's `<app>-cli-*` downloads), one process per call, never the app's window and never its MCP server.
//
// A copy belongs to one session and one file: what one session edits, another never sees, saves or loses. A session's path names
// the file it means; without one it means the copy it used last.
//
// The program works on a COPY of the document in this plugin's own temp folder (the plugin sees nothing else of the person's
// files): OfficeOpen copies the file in through the files API, each OfficeExecute runs the program on the copy and keeps its
// result as the copy, and OfficeSave writes the copy back through `writeInPlace`, the same guarded write a panel's save uses
// (a result that lacks content the original had is refused and the file is left as it was).
//
// A program MOSS builds itself and ships inside the plugin (Sheets' gridcraft-cli, `editors/gridcraft-cli`) is used as it is:
// no card, no download. Another program is asked for on first use: a sealed card (`api.confirm`) names it and its size, and only a yes starts the
// engine's download (`api.downloads.fetch`). A no refuses plainly and downloads nothing.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DownloadStatus } from "@waifucave/moss-plugin-sdk";
import { APPS, appForFile, baseName, CLI_SIZES, extOf, type AppId, type OfficeApp } from "../shared/apps";
import { copyFormat, looksLike } from "../shared/save";
import { isRefusalText, refusalText } from "../shared/save-guard";
import { fittedCells, fittedLines, fittedText } from "../shared/fit";
import { Desks, type CopyBase } from "../shared/desks";
import { changedText, hashOf } from "../shared/last-saved";
import { changedSince, readWhole, sameFile, writeDocument, writeInPlace, type FileCalls, type SaveGuards } from "./files";

/** On Windows one write of a large file's whole contents waits for the disk, for seconds when it is busy; pieces of 8 MB don't. */
const WRITE_PIECE = 8 * 1024 * 1024;
async function writeInPieces(path: string, bytes: Uint8Array): Promise<void> {
  const file = await open(path, "w");
  try {
    for (let at = 0; at < bytes.byteLength;) {
      const { bytesWritten } = await file.write(bytes, at, Math.min(WRITE_PIECE, bytes.byteLength - at), at);
      if (bytesWritten === 0) throw new Error(`${path}: nothing more was written after ${at} of ${bytes.byteLength} bytes`);
      at += bytesWritten;
    }
  } finally {
    await file.close();
  }
}

/** What one run of the program came to. */
export interface RunResult { code: number; stdout: string; stderr: string; /** Killed at the time limit. */ timedOut?: boolean; /** Killed for printing more than the cap (`OUTPUT_CAP`). */ overCap?: boolean }
/** The most a program may print, each of stdout and stderr (bytes): past it the run is stopped. */
export const OUTPUT_CAP = 4 * 1024 * 1024;
/** After the polite stop at a time limit, how long before the process is killed outright. */
export const KILL_GRACE_MS = 2_000;
/** Starts a program (a test's seam): its path, its arguments, the folder it runs in. */
export type Runner = (program: string, args: string[], cwd: string, timeoutMs: number) => Promise<RunResult>;

export interface HeadlessDownloads {
  list(): Promise<string[]>;
  status(name: string): Promise<DownloadStatus>;
  fetch(name: string): Promise<{ base: string }>;
  program(name: string, path: string): Promise<{ path: string; dir: string }>;
}

export interface HeadlessDeps {
  files: FileCalls;
  guards: SaveGuards;
  downloads: HeadlessDownloads;
  /** `api.confirm`: a sealed card from this plugin; the person's answer. */
  confirm(text: string): Promise<boolean>;
  run?: Runner;
  /** Where the copies live (the plugin's own temp folder). */
  tmpRoot?: string;
  platform?: NodeJS.Platform;
  /** One program run's limit. */
  timeoutMs?: number;
  now?: () => number;
  /** The app's program as this plugin ships it (MOSS's own build), when it is there: used with no card and no download. */
  bundled?: (app: OfficeApp) => string | undefined;
}

/** Where this plugin ships an app's own program (MOSS's build, `moss.build.json`), relative to the plugin's folder. */
export function bundledProgramPath(app: AppId, platform: NodeJS.Platform): string | undefined {
  return app === "gridcraft" ? `editors/gridcraft-cli/${platform === "win32" ? "gridcraft-cli.exe" : "gridcraft-cli"}` : undefined;
}

/** The program's download is named `<app id>-cli-<platform>`; its file in the download, by platform. */
export function programPath(app: AppId, platform: NodeJS.Platform): string {
  return platform === "win32" ? `${app}-cli.exe` : platform === "darwin" ? `${app}-cli` : `bin/${app}-cli`;
}

/** How each program takes a file in and out. */
const CLI: Record<AppId, { prog: string; in: string; out: string; inspect: string[] }> = {
  wordcraft: { prog: "wordcraft-cli", in: "--file", out: "--save", inspect: ["inspect"] },
  gridcraft: { prog: "gridcraft-cli", in: "--in", out: "--out", inspect: ["info", "--json"] },
  deckcraft: { prog: "deckcraft-cli", in: "--in", out: "--save", inspect: ["info"] },
};

/** The size a program's download is, as its card says it (decimal megabytes). */
export const sizeText = (bytes: number): string => `${Math.round(bytes / 1_000_000)} MB`;

/** The card's words. */
export function cardText(app: OfficeApp, bytes: number): string {
  return `${app.editor}'s command-line program, ${sizeText(bytes)} from github.com. Office would download it so a bot can work on ${app.kind === "a word processor" ? ".docx" : app.id === "gridcraft" ? ".xlsx" : ".pptx"} files while the ${app.title} panel isn't showing, and run it on this environment (no window opens). Download it now?`;
}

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

/** A document the program works on: one session's copy of one file. */
export interface Copy extends CopyBase {
  /** The file's name in `dir` (the format the program keeps it in). */
  file: string;
  /** Where it saves to: `from`, or nothing for a file the program can't write back (saved with a path). */
  target?: string;
  /** What the file held when it was read or last saved here (`hashOf`). */
  was: string;
}

const ext = (name: string) => extOf(name);
/** The first line of an answer about a copy: which document it is. */
const lineOf = (c: Copy): string => `In ${baseName(c.from)} (without the panel):`;

export class Headless extends Desks<Copy> {
  readonly #ready = new Map<AppId, string>();
  readonly #asking = new Map<AppId, Promise<boolean>>();
  #seq = 0;

  constructor(private readonly d: HeadlessDeps) {
    super((a, b) => sameFile(d.files, a, b), () => d.now?.() ?? Date.now());
  }

  #run = (program: string, args: string[], cwd: string) => (this.d.run ?? spawnProgram)(program, args, cwd, this.d.timeoutMs ?? 120_000);
  #platform = () => this.d.platform ?? process.platform;

  /** The program's name among this computer's downloads. */
  async #nameOf(app: OfficeApp): Promise<string> {
    const name = (await this.d.downloads.list()).find((n) => n.startsWith(`${app.id}-cli`));
    return name ?? refuse(`${app.editor}'s command-line program isn't offered for this environment, so ${app.title} needs its panel showing.`);
  }

  /** The program's file, asking the person (once, with a sealed card) before it is downloaded. */
  async program(app: OfficeApp, mayAsk = true): Promise<string> {
    const cached = this.#ready.get(app.id);
    if (cached !== undefined) return cached;
    const own = this.d.bundled?.(app);
    if (own !== undefined) {
      this.#ready.set(app.id, own);
      return own;
    }
    const name = await this.#nameOf(app);
    const st = await this.d.downloads.status(name);
    if (st.state !== "ready") {
      // A read-only call never raises the card: the program is asked for at the first call that reads or edits a document.
      if (!mayAsk) refuse(`${app.editor}'s command-line program isn't downloaded yet; it is asked for at the first OfficeOpen or OfficeExecute without the ${app.title} panel.`);
      let ask = this.#asking.get(app.id);
      if (ask === undefined) {
        ask = this.d.confirm(cardText(app, CLI_SIZES[name] ?? 0)).finally(() => this.#asking.delete(app.id));
        this.#asking.set(app.id, ask);
      }
      if (!(await ask)) {
        return refuse(`Not downloaded: you said no to ${app.editor}'s command-line program. Nothing was downloaded. Don't ask again unless the person wants it: ${app.title} works with its panel showing (its "${app.title}" button in the session's bar).`);
      }
      try {
        await this.d.downloads.fetch(name);
      } catch (e) {
        return refuse(`${app.editor}'s command-line program couldn't be downloaded: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const placed = await this.d.downloads.program(name, programPath(app.id, this.#platform()));
    this.#ready.set(app.id, placed.path);
    return placed.path;
  }

  /** One run of the program in `dir`; refuses with the program's own words when it fails. */
  async #exec(prog: string, args: string[], dir: string, makes?: string): Promise<string> {
    let r: RunResult;
    try {
      r = await this.#run(prog, args, dir);
    } catch (e) {
      return refuse(`the command-line program didn't start: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (r.timedOut === true) return refuse(`the command-line program timed out after ${Math.round((this.d.timeoutMs ?? 120_000) / 1000)} s and was stopped; nothing was changed.`);
    if (r.overCap === true) return refuse(`the command-line program printed more than ${Math.round(OUTPUT_CAP / 1024 / 1024)} MB and was stopped; nothing was changed.`);
    if (r.code !== 0) return refuse(`the command-line program failed (exit ${r.code}): ${(r.stderr.trim() || r.stdout.trim() || "no message").slice(0, 1500)}`);
    // A run can end well and leave no file (a full disk, a file it can't write).
    if (makes !== undefined && !existsSync(join(dir, makes))) return refuse(`the command-line program ended without leaving a file, so nothing was changed${r.stderr.trim() === "" ? "" : `: ${r.stderr.trim().slice(0, 1500)}`}. The disk may be full.`);
    return r.stdout.trim();
  }

  #now = () => this.d.now?.() ?? Date.now();

  // What the tools call: each waits for its session's one before it.
  open(app: OfficeApp, path: string, discard: boolean, ask = true, by = ""): Promise<string> { return this.inTurn(app.id, by, () => this.#open(app, path, discard, ask, by)); }
  execute(app: OfficeApp, command: string, params: unknown, path: unknown, by = "", author?: string): Promise<string> { return this.inTurn(app.id, by, () => this.#execute(app, command, params, path, by, author)); }
  inspect(app: OfficeApp, path: unknown, by = "", cells?: Record<string, unknown>): Promise<string> { return this.inTurn(app.id, by, () => this.#inspect(app, path, by, cells)); }
  commands(app: OfficeApp, search: string, path: unknown, by = ""): Promise<string> { return this.inTurn(app.id, by, () => this.#commands(app, search, path, by)); }
  save(app: OfficeApp, to: unknown, by = "", replace = false): Promise<string> { return this.inTurn(app.id, by, () => this.#save(app, to, by, replace)); }

  /** The copy a call of session `by` means: the one of `path` (opened now if it isn't yet), or the one it used last. */
  async #copyFor(app: OfficeApp, path: unknown, ask: boolean, by: string): Promise<Copy> {
    const at = typeof path === "string" && path !== "" ? path : undefined;
    if (at !== undefined && (await this.copyAt(app.id, by, at)) === undefined) await this.#open(app, at, false, ask, by);
    return (await this.taken(app.id, by, at)) ?? refuse(`no ${app.title} document is open without the panel: pass the file's path (or OfficeOpen it first).`);
  }

  /** What an open says of the edits that aren't in what it opened. */
  notesFor(app: AppId, by: string, path: string): Promise<string> {
    return this.notes(app, by, path, "OfficeSave");
  }

  async #open(app: OfficeApp, path: string, discard: boolean, ask = true, by = ""): Promise<string> {
    const e = ext(path);
    if (![...app.writes, ...app.importOnly].includes(e)) refuse(`${app.title} doesn't open .${e || "(no extension)"} files`);
    const old = await this.copyAt(app.id, by, path);
    if (old?.dirty === true && discard !== true) refuse(`${baseName(path)} is open already, with changes of this session that aren't saved. OfficeSave writes them; discard: true drops them and reads the file again.`);
    // The file is read before the program is asked for: a path that isn't a file is refused without a card.
    const data = await readWhole(this.d.files, path);
    const prep = await this.d.guards.prepare(path, data);
    const prog = await this.program(app, ask);
    const root = this.d.tmpRoot ?? tmpdir();
    mkdirSync(root, { recursive: true });
    const dir = mkdtempSync(join(root, `office-${app.id}-`));
    const importOnly = app.importOnly.includes(e);
    const file = `doc.${importOnly ? app.native : e}`;
    try {
      if (importOnly) {
        await writeInPieces(join(dir, `in.${e}`), data);
        await this.#exec(prog, ["convert", `in.${e}`, file], dir, file);
        rmSync(join(dir, `in.${e}`), { force: true });
      } else {
        await writeInPieces(join(dir, file), data);
      }
    } catch (err) {
      rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    prep.accept();
    this.put(app.id, by, { dir, file, from: path, ...(importOnly ? {} : { target: path }), dirty: false, was: hashOf(data), used: this.#now() }, old);
    const notes = prep.opened.notes;
    return `Opened ${baseName(path)} with ${app.editor}'s command-line program (${programPath(app.id, this.#platform())}; no panel; the file is changed only by OfficeSave).${importOnly ? ` ${app.title} can't write .${e}: saving it needs OfficeSave with a path ending .${app.native}.` : ""}${notes.length > 0 ? ` ${notes.join(" ")}` : ""}${await this.notesFor(app.id, by, path)}`;
  }

  async #execute(app: OfficeApp, command: string, params: unknown, path: unknown, by = "", author?: string): Promise<string> {
    const c = await this.#copyFor(app, path, true, by);
    const prog = await this.program(app);
    const cli = CLI[app.id];
    const out = `next.${ext(c.file)}`;
    const p = params !== null && typeof params === "object" && Object.keys(params as object).length > 0 ? JSON.stringify(params) : undefined;
    const cmd = p === undefined ? command : `${command}=${p}`;
    let said: string;
    try {
      said = await this.#exec(prog, ["run", cli.in, c.file, ...(app.id === "wordcraft" && author ? ["--author", author] : []), "--cmd", cmd, cli.out, out], c.dir, out);
      renameSync(join(c.dir, out), join(c.dir, c.file));
    } catch (e) {
      // A run that failed, timed out or printed too much leaves the copy as it was.
      rmSync(join(c.dir, out), { force: true });
      throw e;
    }
    c.dirty = true;
    return `${lineOf(c)}\n${said === "" ? "Done." : fittedText(said)}\n(applied to the document's copy; OfficeSave writes it to ${c.target !== undefined ? baseName(c.target) : "a path you give"})`;
  }

  /** The document's structure, or with `cells` what `sheet.read` answers for them (a query: the copy stays as it is). */
  async #inspect(app: OfficeApp, path: unknown, by = "", cells?: Record<string, unknown>): Promise<string> {
    const c = await this.#copyFor(app, path, false, by);
    const prog = await this.program(app, false);
    if (cells !== undefined) {
      const said = await this.#exec(prog, ["run", CLI[app.id].in, c.file, "--cmd", `sheet.read=${JSON.stringify(cells)}`], c.dir);
      let read: unknown;
      try {
        read = JSON.parse(said);
      } catch {
        return `${lineOf(c)}\n${fittedLines(said, "Read a smaller range.")}`;
      }
      return `${lineOf(c)}\n${fittedCells((read as { result?: unknown } | null)?.result ?? read)}`;
    }
    return `${lineOf(c)}\n${fittedText(await this.#exec(prog, [...CLI[app.id].inspect, c.file], c.dir))}`;
  }

  async #commands(app: OfficeApp, search: string, path: unknown, by = ""): Promise<string> {
    const have = typeof path === "string" && path !== "" ? await this.#copyFor(app, path, false, by) : this.copyOf(app.id, by);
    const prog = await this.program(app, false);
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
    return `${found.length} of ${lines.length} lines${q !== "" ? ` matching "${q}"` : ""}:\n${fittedLines(found.join("\n"), "Find one with search.")}`;
  }

  /** Saves the copy session `by` used last, or the copy of the file `to` names, in place; any other `to` is a copy made there. */
  async #save(app: OfficeApp, to: unknown, by = "", replace = false): Promise<string> {
    const at = typeof to === "string" && to !== "" ? await this.copyAt(app.id, by, to) : undefined;
    const c = at ?? this.copyOf(app.id, by) ?? refuse(`no ${app.title} document is open without the panel: OfficeOpen a file first.`);
    const source = at !== undefined || typeof to !== "string" || to === "";
    const changed = source && !replace ? await changedSince(this.d.files, c.from, c.was) : undefined;
    if (changed !== undefined) refuse(changedText({ name: baseName(c.from), changed, me: by, plugin: "Office", open: "OfficeOpen" }));
    if (source && (c.target !== undefined || at === undefined)) {
      if (c.target === undefined) refuse(`Not saved: this document came from a format ${app.title} can't write: OfficeSave with a path ending .${app.native}.`);
      const data = new Uint8Array(readFileSync(join(c.dir, c.file)));
      const w = await writeInPlace(this.d.files, this.d.guards, c.target!, data, c.target!, by, replace ? undefined : c.was);
      if (!w.written) {
        const why = refusalText(w.refused);
        return refuse(`Not saved: ${why}${isRefusalText(why) ? ". The original file is unchanged. OfficeSave with a path of its own writes a copy, or tell the person to use Save as." : ""}`);
      }
      c.dirty = false;
      c.was = hashOf(data);
      return `Saved ${baseName(c.target!)} (${data.length} bytes) at ${c.target}.`;
    }
    const path = to as string;
    const f = copyFormat(app, path);
    if ("refused" in f) refuse(f.refused);
    const prog = await this.program(app);
    const outName = `copy-${++this.#seq}.${(f as { format: string }).format}`;
    await this.#exec(prog, ["convert", c.file, outName], c.dir, outName);
    const data = new Uint8Array(readFileSync(join(c.dir, outName)));
    rmSync(join(c.dir, outName), { force: true });
    if (!looksLike((f as { format: string }).format, data)) refuse(`the program's file isn't a .${(f as { format: string }).format} file, so nothing was written`);
    // Asked again right before the write: two calls may have found the same name free.
    if (at === undefined && !replace && (await this.d.files.stat(path)) !== null) refuse(`Not saved: ${baseName(path)} is already there and isn't the open document. Pass replace: true to write over it, or give another path.`);
    try {
      await writeDocument(this.d.files, path, data, by);
      this.d.guards.forget(path);
    } catch (e) {
      return refuse(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
    }
    // A file it was read from but can't be written in place (a .csv): this is its save.
    if (at !== undefined) {
      c.dirty = false;
      c.was = hashOf(data);
    }
    return `Saved ${baseName(path)} (${data.length} bytes) at ${path}.${at === undefined ? ` ${baseName(c.from)} stays the open document.` : ""}`;
  }

  /** For OfficeStatus: where each app's headless side stands. */
  async status(by = ""): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    for (const app of APPS) {
      let program = "unknown";
      if (this.d.bundled?.(app) !== undefined) program = "comes with MOSS";
      else try {
        program = (await this.d.downloads.status(await this.#nameOf(app))).state;
      } catch {
        program = "not offered for this computer";
      }
      const c = this.copyOf(app.id, by);
      out[app.panel] = { program, ...(c !== undefined ? { file: c.from, unsaved: c.dirty } : {}), ...this.unsaved(app.id, by) };
    }
    return out;
  }

  /** The app a path belongs to by its extension. */
  appOf(path: string): OfficeApp | undefined {
    return appForFile(path);
  }
}
