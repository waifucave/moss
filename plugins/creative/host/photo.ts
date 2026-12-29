// The Photo tools: PhotoCraft's own command-line program does the work on a copy of an image, one process per call, never
// the app's window and never its MCP server: for a session that has no Photo panel, or work nobody has to see.
//
// A copy belongs to one session and one picture (office/shared/desks.ts): what one session edits, another never sees, saves or loses.
//
// The program works on a COPY of the file in this plugin's own temp folder (the plugin sees nothing else of the person's files):
// PhotoOpen copies the image in through the files API, each PhotoExecute runs the program on the copy and keeps its result as
// the copy, and PhotoSave writes the copy back through the files API. The rule is the Photo panel's: a layered document (.psd, .pcraft)
// is saved over itself; a picture (.png, .jpg, .webp, .tif, .bmp, .gif) stays as it is, its first save writes a .psd beside it, where
// none of that name is, and that .psd is the document from then on. Any other format is a copy made by the program's `convert`.
// From a picture's first command on, its copy is the program's own layered document (.pcraft), which that command writes: so commands
// build on one another's layers, and a .jpg is not compressed again at each step. It becomes one flat picture only in an export.
//
// The program is asked for on first use: a sealed card (`api.confirm`) names it and its size, and only a yes starts the
// engine's download (`api.downloads.fetch`). A no refuses plainly and downloads nothing. A read-only call never asks.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DownloadStatus } from "@waifucave/moss-plugin-sdk";
import { Desks, type CopyBase } from "../../office/shared/desks";
import { fittedLines, fittedText } from "../../office/shared/fit";
import { changedText, hashOf } from "../../office/shared/last-saved";
import { isPicked, type Picked } from "../../office/shared/picked";
import { baseName, extOf, PHOTO, PHOTO_SIZES, samePath, withExt } from "../shared/apps";
import { changedSince, readWhole, writeDocument, type FileCalls } from "./files";

/** What one run of the program came to. */
export interface RunResult { code: number; stdout: string; stderr: string; /** Killed at the time limit. */ timedOut?: boolean; /** Killed for printing more than the cap. */ overCap?: boolean }
/** Starts a program (a test's seam): its path, its arguments, the folder it runs in, its time limit. */
export type Runner = (program: string, args: string[], cwd: string, timeoutMs: number) => Promise<RunResult>;

/** The most a program may print, each of stdout and stderr (bytes): past it the run is stopped. */
export const OUTPUT_CAP = 4 * 1024 * 1024;
/** After the polite stop at a time limit, how long before the process is killed outright. */
export const KILL_GRACE_MS = 2_000;

export interface PhotoDownloads {
  list(): Promise<string[]>;
  status(name: string): Promise<DownloadStatus>;
  fetch(name: string): Promise<{ base: string }>;
  program(name: string, path: string): Promise<{ path: string; dir: string }>;
}

/** A file a panel has: open (or about to be), or `kept`, the picture its document was opened from. */
export interface Held { path: string; where: string; kept?: true; /** Known by its permission only (office/shared/picked.ts). */ picked?: Picked }

export interface PhotoDeps {
  files: FileCalls;
  downloads: PhotoDownloads;
  /** `api.confirm`: a sealed card from this plugin; the person's answer. */
  confirm(text: string): Promise<boolean>;
  /** The files the panels have (any editor): one that is open there is never worked on here, and none is ever written over. */
  held?: () => readonly Held[];
  run?: Runner;
  /** How the copy's bytes are written (a test's seam: a write that throws). */
  writeFile?: (path: string, bytes: Uint8Array) => void;
  /** Where the copies live (the plugin's own temp folder). */
  tmpRoot?: string;
  platform?: NodeJS.Platform;
  /** One program run's limit. */
  timeoutMs?: number;
  now?: () => number;
}

/** The program's file in its download, by platform. */
export function programPath(platform: NodeJS.Platform): string {
  return platform === "win32" ? "photocraft-cli.exe" : platform === "darwin" ? "photocraft-cli" : "bin/photocraft-cli";
}

export const sizeText = (bytes: number): string => `${Math.round(bytes / 1_000_000)} MB`;

/** The card's words. */
export function cardText(bytes: number): string {
  return `PhotoCraft's command-line program, ${sizeText(bytes)} from github.com. Creative would download it so a bot can edit pictures (.png, .jpg, .psd and more) without a Photo panel, and run it on this environment (no window opens). Download it now?`;
}

/** Whether two paths name the same file: the same spelling (as `samePath` folds it), or (a link, a hard link) the files API's own id for the file. */
async function sameFile(files: FileCalls, a: string, b: string): Promise<boolean> {
  if (samePath(a, b)) return true;
  try {
    const [x, y] = await Promise.all([files.stat(a), files.stat(b)]);
    return x?.id !== undefined && x.id === y?.id;
  } catch {
    return false;
  }
}

class Refusal extends Error {}
const refuse = (m: string): never => {
  throw new Refusal(m);
};

/** Reads a stream up to `cap` bytes; `onOver` is called when more came (the rest is dropped). */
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

/** The first bytes a file of a format begins with (hex), or undefined for a format not told by them. */
const MAGIC: Record<string, string> = { png: "89504e470d0a1a0a", jpg: "ffd8ff", jpeg: "ffd8ff", gif: "47494638", bmp: "424d", psd: "38425053" };
/** Whether `bytes` look like a file of the format named by `ext`. */
export function looksLike(ext: string, bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  const hex = Array.from(bytes.subarray(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
  if (ext === "webp") return hex.startsWith("52494646") && hex.slice(16, 24) === "57454250";
  if (ext === "tif" || ext === "tiff") return hex.startsWith("49492a00") || hex.startsWith("4d4d002a");
  const m = MAGIC[ext];
  return m === undefined ? true : hex.startsWith(m);
}

/** A picture the program works on: one session's copy of one file. */
export interface Copy extends CopyBase {
  /** The file's name in `dir`. */
  file: string;
  /** Where it saves to: `from`, or nothing for a picture that is kept as it is and has no document beside it yet. */
  target?: string;
  /** What the file held when it was read or last saved here (`hashOf`). */
  was: string;
  /** The picture the document was made from. */
  kept?: string;
}

/** The desks' one app. */
const PHOTOS = "photo";
const lineOf = (c: Copy): string => `In ${baseName(c.from)} (without the panel):`;
const folderOf = (path: string): string => path.slice(0, path.length - baseName(path).length);

export class Photo extends Desks<Copy> {
  #ready: string | undefined;
  #asking: Promise<boolean> | undefined;
  #seq = 0;

  constructor(private readonly d: PhotoDeps) {
    super((a, b) => sameFile(d.files, a, b), () => d.now?.() ?? Date.now());
  }

  #run = (program: string, args: string[], cwd: string) => (this.d.run ?? spawnProgram)(program, args, cwd, this.d.timeoutMs ?? 120_000);
  #platform = () => this.d.platform ?? process.platform;

  /** The program's name among this computer's downloads. */
  async #nameOf(): Promise<string> {
    const name = (await this.d.downloads.list()).find((n) => n.startsWith("photocraft-cli"));
    return name ?? refuse("PhotoCraft's command-line program isn't offered for this environment, so pictures can't be edited here yet.");
  }

  /** The program's file, asking the person (once, with a sealed card) before it is downloaded. */
  async program(mayAsk = true): Promise<string> {
    if (this.#ready !== undefined) return this.#ready;
    const name = await this.#nameOf();
    const st = await this.d.downloads.status(name);
    if (st.state !== "ready") {
      // A read-only call never raises the card: the program is asked for at the first call that reads or edits a picture.
      if (!mayAsk) refuse("PhotoCraft's command-line program isn't downloaded yet; it is asked for at the first PhotoOpen or PhotoExecute.");
      let ask = this.#asking;
      if (ask === undefined) {
        ask = this.d.confirm(cardText(PHOTO_SIZES[name] ?? 0)).finally(() => { this.#asking = undefined; });
        this.#asking = ask;
      }
      if (!(await ask)) return refuse("Not downloaded: you said no to PhotoCraft's command-line program. Nothing was downloaded. Don't ask again unless the person wants it: pictures can't be edited without it.");
      try {
        await this.d.downloads.fetch(name);
      } catch (e) {
        return refuse(`PhotoCraft's command-line program couldn't be downloaded: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const placed = await this.d.downloads.program(name, programPath(this.#platform()));
    this.#ready = placed.path;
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

  // What the tools call: each waits for its session's one before it.
  open(path: string, discard: boolean, ask = true, by = ""): Promise<string> { return this.inTurn(PHOTOS, by, () => this.#open(path, discard, ask, by)); }
  execute(command: string, params: unknown, path: unknown, by = "", layer?: string | number): Promise<string> { return this.inTurn(PHOTOS, by, () => this.#execute(command, params, path, by, layer)); }
  inspect(path: unknown, by = ""): Promise<string> { return this.inTurn(PHOTOS, by, () => this.#inspect(path, by)); }
  commands(search: string, path: unknown, by = ""): Promise<string> { return this.inTurn(PHOTOS, by, () => this.#commands(search, path, by)); }
  save(to: unknown, by = "", replace = false): Promise<string> { return this.inTurn(PHOTOS, by, () => this.#save(to, by, replace)); }

  /** Never two editors on one file: a file a panel has open isn't worked on here; and a picture a panel keeps is never written (`write`). */
  async #notHeld(path: string, write = false): Promise<void> {
    for (const h of this.d.held?.() ?? []) {
      if (h.kept === true && !write) continue;
      if (!(samePath(h.path, path) || (await sameFile(this.d.files, h.path, path)) || (await isPicked(this.d.files, h.picked, path)))) continue;
      if (h.kept === true) refuse(`Not saved: ${baseName(path)} is the picture that was opened in ${h.where}, and it stays as it is. Give another path.`);
      refuse(`${baseName(path)} is open in ${h.where}, so the command-line program won't touch it (two editors on one file). Work on it there with the Creative tools, or ask the person to close it.`);
    }
  }

  /** The copy a call of session `by` means: the one of `path` (opened now if it isn't yet), or the one it used last. */
  async #copyFor(path: unknown, by: string, ask = true): Promise<Copy> {
    const at = typeof path === "string" && path !== "" ? path : undefined;
    if (at !== undefined && (await this.copyAt(PHOTOS, by, at)) === undefined) await this.#open(at, false, ask, by);
    return (await this.taken(PHOTOS, by, at)) ?? refuse("no picture is open: pass the file's path (or PhotoOpen it first).");
  }

  async #open(path: string, discard: boolean, ask = true, by = ""): Promise<string> {
    const e = extOf(path);
    if (!(PHOTO.opens as readonly string[]).includes(e)) refuse(`PhotoCraft's command-line program doesn't open .${e || "(no extension)"} files (it opens ${PHOTO.opens.map((x) => `.${x}`).join(", ")})`);
    await this.#notHeld(path);
    const old = await this.copyAt(PHOTOS, by, path);
    if (old?.dirty === true && discard !== true) refuse(`${baseName(path)} is open already, with changes of this session that aren't saved. PhotoSave writes them; discard: true drops them and reads the file again.`);
    // The file is read before the program is asked for: a path that isn't a file is refused without a card.
    const data = await readWhole(this.d.files, path);
    // The picture is read and the program is there (asked for on this first read or edit) before anything is kept.
    await this.program(ask);
    const root = this.d.tmpRoot ?? tmpdir();
    mkdirSync(root, { recursive: true });
    const dir = mkdtempSync(join(root, "photo-"));
    const file = `doc.${e}`;
    try {
      (this.d.writeFile ?? writeFileSync)(join(dir, file), data);
    } catch (err) {
      rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    const layered = (PHOTO.layered as readonly string[]).includes(e);
    this.put(PHOTOS, by, { dir, file, from: path, ...(layered ? { target: path } : {}), dirty: false, was: hashOf(data), used: this.d.now?.() ?? Date.now() }, old);
    return `Opened ${baseName(path)} with PhotoCraft's command-line program (${programPath(this.#platform())}; no panel; ${layered ? "the file is changed only by PhotoSave" : `${baseName(path)} stays as it is: PhotoSave with no path writes a .psd beside it`}).${await this.notes(PHOTOS, by, path, "PhotoSave")}`;
  }

  /** The copy's layers, top first, as a refusal names them: a group's own follow it. */
  async #layersOf(prog: string, c: Copy): Promise<string> {
    type Listed = { id?: unknown; name?: unknown; children?: Listed[] };
    const all: string[] = [];
    const walk = (list: Listed[]): void => { for (const l of list) { all.push(`${String(l.id)} ${JSON.stringify(l.name)}`); walk(l.children ?? []); } };
    walk((JSON.parse(await this.#exec(prog, ["info", c.file], c.dir)) as { layers?: Listed[] }).layers ?? []);
    return all.length > 50 ? `${all.slice(0, 50).join(", ")} and ${all.length - 50} more (PhotoInspect lists them)` : all.join(", ");
  }

  /** One command on the copy. `layer` is selected before it in the same run of the program, which keeps no selection from one run to the next. */
  async #execute(command: string, params: unknown, path: unknown, by = "", layer?: string | number): Promise<string> {
    const c = await this.#copyFor(path, by);
    const prog = await this.program();
    const kind = extOf(c.file), as = (PHOTO.layered as readonly string[]).includes(kind) ? kind : PHOTO.own;
    const out = `next.${as}`, file = `doc.${as}`;
    const p = params !== null && typeof params === "object" && Object.keys(params as object).length > 0 ? JSON.stringify(params) : undefined;
    let said: string;
    try {
      const first = layer === undefined ? [] : ["--cmd", "layer.select", "--params", JSON.stringify({ layer })];
      said = await this.#exec(prog, ["run", c.file, ...first, "--cmd", command, ...(p !== undefined ? ["--params", p] : []), "--out", out], c.dir, out);
      // A line for each command: the selection's own is not what was asked for.
      if (layer !== undefined) said = said.split("\n").slice(1).join("\n").trim();
      renameSync(join(c.dir, out), join(c.dir, file));
    } catch (e) {
      // A run that failed, timed out or printed too much leaves the copy as it was.
      rmSync(join(c.dir, out), { force: true });
      if (layer !== undefined && command !== "layer.select" && e instanceof Error && e.message.includes("`layer.select`:")) refuse(`${baseName(c.from)} has no layer ${JSON.stringify(layer)}, so nothing was changed. Its layers, top first: ${await this.#layersOf(prog, c)}.`);
      throw e;
    }
    if (c.file !== file) rmSync(join(c.dir, c.file), { force: true });
    c.file = file;
    c.dirty = true;
    return `${lineOf(c)}\n${said === "" ? "Done." : fittedText(said)}\n(applied to the picture's copy; PhotoSave writes ${c.target !== undefined ? `it to ${baseName(c.target)}` : `a .psd beside ${baseName(c.from)}`}, or a copy to a path you give)`;
  }

  async #inspect(path: unknown, by = ""): Promise<string> {
    const c = await this.#copyFor(path, by, false);
    const prog = await this.program(false);
    return `${lineOf(c)}\n${fittedText(await this.#exec(prog, ["info", c.file], c.dir))}`;
  }

  async #commands(search: string, path: unknown, by = ""): Promise<string> {
    const have = typeof path === "string" && path !== "" ? await this.#copyFor(path, by, false) : this.copyOf(PHOTOS, by);
    const prog = await this.program(false);
    const root = this.d.tmpRoot ?? tmpdir();
    mkdirSync(root, { recursive: true });
    const own = have === undefined ? mkdtempSync(join(root, "photo-cmds-")) : undefined;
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

  /** The copy in another format, by the program's `convert`: its file in the copy's folder, and its bytes. */
  async #converted(c: Copy, format: string): Promise<{ file: string; data: Uint8Array }> {
    const prog = await this.program();
    const file = `copy-${++this.#seq}.${format}`;
    await this.#exec(prog, ["convert", c.file, file], c.dir, file);
    const data = new Uint8Array(readFileSync(join(c.dir, file)));
    if (looksLike(format, data)) return { file, data };
    rmSync(join(c.dir, file), { force: true });
    return refuse(`the program's file isn't a .${format} file, so nothing was written`);
  }

  async #write(path: string, data: Uint8Array, by: string, was?: string): Promise<void> {
    try {
      await writeDocument(this.d.files, path, data, by, was);
    } catch (e) {
      refuse(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Saves the copy session `by` used last, or the copy of the file `to` names; any other `to` is a copy made there. */
  async #save(to: unknown, by = "", replace = false): Promise<string> {
    const given = typeof to === "string" && to !== "" ? to : undefined;
    const at = given !== undefined ? await this.copyAt(PHOTOS, by, given) : undefined;
    const c = at ?? this.copyOf(PHOTOS, by) ?? refuse("no picture is open: PhotoOpen a file first.");
    const keeps = (c.target === undefined ? c.from : c.kept) ?? "";
    if (given !== undefined && keeps !== "" && (samePath(keeps, given) || (await sameFile(this.d.files, keeps, given)))) {
      refuse(`${baseName(given)} is the picture that was opened, and it stays as it is: save with no path (${c.target !== undefined ? baseName(c.target) : "a .psd beside it"}), or give the copy another name`);
    }
    if (c.target !== undefined && (given === undefined || at !== undefined)) {
      await this.#notHeld(c.target, true);
      const changed = replace ? undefined : await changedSince(this.d.files, c.target, c.was);
      if (changed !== undefined) refuse(changedText({ name: baseName(c.target), changed, me: by, plugin: "Creative", open: "PhotoOpen" }));
      const data = new Uint8Array(readFileSync(join(c.dir, c.file)));
      if (!looksLike(extOf(c.file), data)) refuse(`the program's file isn't a .${extOf(c.file)} file, so nothing was written`);
      await this.#write(c.target, data, by, replace ? undefined : c.was);
      c.dirty = false;
      c.was = hashOf(data);
      return `Saved ${baseName(c.target)} (${data.length} bytes) at ${c.target}.`;
    }
    const path = given ?? `${folderOf(c.from)}${withExt(c.from, "psd")}`;
    const f = extOf(path);
    if (!(PHOTO.copies as readonly string[]).includes(f)) refuse(`PhotoCraft's program can make copies as ${PHOTO.copies.map((x) => `.${x}`).join(", ")}; ${baseName(path)} isn't one of them`);
    await this.#notHeld(path, true);
    const free = async (): Promise<void> => {
      if ((given !== undefined && replace) || (await this.d.files.stat(path)) === null) return;
      refuse(given === undefined ? `Not saved: ${baseName(path)} is already there: save with a path of another name ending .psd` : `Not saved: ${baseName(path)} is already there and isn't the open picture. Pass replace: true to write over it, or give another path.`);
    };
    await free();
    const { file, data } = await this.#converted(c, f);
    try {
      // Asked again right before the write: two calls may have found the same name free.
      await free();
      await this.#write(path, data, by);
    } catch (e) {
      rmSync(join(c.dir, file), { force: true });
      throw e;
    }
    const said = `Saved ${baseName(path)} (${data.length} bytes) at ${path}.`;
    if (f !== "psd" || c.target !== undefined) {
      rmSync(join(c.dir, file), { force: true });
      return `${said} ${baseName(c.from)} stays the open picture.`;
    }
    // The picture's document from now on: the .psd just written, and what the program works on.
    rmSync(join(c.dir, c.file), { force: true });
    const from = c.from;
    Object.assign(c, { file, from: path, target: path, kept: from, was: hashOf(data), dirty: false } satisfies Partial<Copy>);
    return `${said} ${baseName(from)} stays as it is; the document is ${baseName(path)} from now on.`;
  }

  /** For PhotoStatus: where the program stands and the copy session `by` used last. */
  async status(by = ""): Promise<Record<string, unknown>> {
    let program = "unknown";
    try {
      program = (await this.d.downloads.status(await this.#nameOf())).state;
    } catch {
      program = "not offered for this computer";
    }
    const c = this.copyOf(PHOTOS, by);
    return { editor: `PhotoCraft ${PHOTO.version}`, program, ...(c !== undefined ? { file: c.from, unsaved: c.dirty } : {}), ...this.unsaved(PHOTOS, by) };
  }
}
