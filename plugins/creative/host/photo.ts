// The Photo tools: PhotoCraft's own command-line program does the work on a copy of an image, one process per call, never
// the app's window and never its MCP server. There is no Photo panel (yet), so every call goes to the program.
//
// The program works on a COPY of the file in this plugin's own temp folder (the plugin sees nothing else of the person's files):
// PhotoOpen copies the image in through the files API, each PhotoExecute runs the program on the copy and keeps its result as
// the copy, and PhotoSave writes the copy back through the files API. A flat image (.png, .jpg, .webp, .tif, .bmp, .gif) is
// saved only over itself in its own format; a layered document (.psd, .pcraft) only over itself too; any other format is a copy
// made by the program's `convert` at a path of its own.
//
// The program is asked for on first use: a sealed card (`api.confirm`) names it and its size, and only a yes starts the
// engine's download (`api.downloads.fetch`). A no refuses plainly and downloads nothing. A read-only call never asks.
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DownloadStatus } from "@waifucave/moss-plugin-sdk";
import { baseName, extOf, PHOTO, PHOTO_SIZES, samePath } from "../shared/apps";
import { readWhole, writeDocument, type FileCalls } from "./files";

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

export interface PhotoDeps {
  files: FileCalls;
  downloads: PhotoDownloads;
  /** `api.confirm`: a sealed card from this plugin; the person's answer. */
  confirm(text: string): Promise<boolean>;
  /** The files a panel holds (any editor): a file one holds is never worked on here. */
  held?: () => readonly string[];
  run?: Runner;
  /** How the copy's bytes are written (a test's seam: a write that throws). */
  writeFile?: (path: string, bytes: Uint8Array) => void;
  /** Where the copies live (the plugin's own temp folder). */
  tmpRoot?: string;
  platform?: NodeJS.Platform;
  /** One program run's limit. */
  timeoutMs?: number;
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

/** A picture the program works on: its copy, and the file it was read from. */
interface Copy { dir: string; file: string; target: string; dirty: boolean }

export class Photo {
  #copy: Copy | undefined;
  #ready: string | undefined;
  #asking: Promise<boolean> | undefined;
  #seq = 0;

  constructor(private readonly d: PhotoDeps) {}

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

  /** Never two editors on one file: a file a panel holds is refused (no Photo panel exists yet; a panel of another editor that held the file would). */
  async #notHeld(path: string): Promise<void> {
    for (const t of this.d.held?.() ?? []) {
      if (samePath(t, path) || (await sameFile(this.d.files, t, path))) refuse(`${baseName(path)} is open in a panel, so the command-line program won't touch it (two editors on one file). Close the file there first.`);
    }
  }

  async #copyFor(path: unknown, ask = true): Promise<Copy> {
    if (typeof path === "string" && path !== "") {
      const have = this.#copy;
      if (have === undefined || !(samePath(have.target, path) || (await sameFile(this.d.files, have.target, path)))) await this.open(path, false, ask);
    }
    return this.#copy ?? refuse("no picture is open: pass the file's path (or PhotoOpen it first).");
  }

  /** Lets go of the copy. */
  forget(): void {
    const c = this.#copy;
    if (c === undefined) return;
    this.#copy = undefined;
    rmSync(c.dir, { recursive: true, force: true });
  }

  async open(path: string, discard: boolean, ask = true): Promise<string> {
    const e = extOf(path);
    if (!(PHOTO.opens as readonly string[]).includes(e)) refuse(`PhotoCraft's command-line program doesn't open .${e || "(no extension)"} files (it opens ${PHOTO.opens.map((x) => `.${x}`).join(", ")})`);
    await this.#notHeld(path);
    const old = this.#copy;
    if (old?.dirty === true && discard !== true && !samePath(old.target, path)) refuse(`${baseName(old.target)} has changes that aren't saved. Save it first, or pass discard: true to replace it.`);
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
    if (old !== undefined) this.forget();
    this.#copy = { dir, file, target: path, dirty: false };
    return `Opened ${baseName(path)} with PhotoCraft's command-line program (${programPath(this.#platform())}; no panel; the file is changed only by PhotoSave).`;
  }

  async execute(command: string, params: unknown, path: unknown): Promise<string> {
    const c = await this.#copyFor(path);
    const prog = await this.program();
    const out = `next.${extOf(c.file)}`;
    const p = params !== null && typeof params === "object" && Object.keys(params as object).length > 0 ? JSON.stringify(params) : undefined;
    let said: string;
    try {
      said = await this.#exec(prog, ["run", c.file, "--cmd", command, ...(p !== undefined ? ["--params", p] : []), "--out", out], c.dir);
      renameSync(join(c.dir, out), join(c.dir, c.file));
    } catch (e) {
      // A run that failed, timed out or printed too much leaves the copy as it was.
      rmSync(join(c.dir, out), { force: true });
      throw e;
    }
    c.dirty = true;
    return `${said === "" ? "Done." : said}\n(applied to the picture's copy; PhotoSave writes it to ${baseName(c.target)} or to a path you give)`;
  }

  async inspect(path: unknown): Promise<string> {
    const c = await this.#copyFor(path, false);
    const prog = await this.program(false);
    return this.#exec(prog, ["info", c.file], c.dir);
  }

  async commands(search: string, path: unknown): Promise<string> {
    const have = typeof path === "string" && path !== "" ? await this.#copyFor(path, false) : this.#copy;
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
    const shown = found.slice(0, 200);
    return `${found.length} of ${lines.length} lines${q !== "" ? ` matching "${q}"` : ""}${found.length > shown.length ? " (the first 200)" : ""}:\n${shown.join("\n")}`;
  }

  async save(to: unknown): Promise<string> {
    const c = this.#copy ?? refuse("no picture is open: PhotoOpen a file first.");
    const own = typeof to !== "string" || to === "" || samePath(c.target, to) || (await sameFile(this.d.files, c.target, to));
    if (own) {
      await this.#notHeld(c.target);
      const data = new Uint8Array(readFileSync(join(c.dir, c.file)));
      if (!looksLike(extOf(c.file), data)) refuse(`the program's file isn't a .${extOf(c.file)} file, so nothing was written`);
      try {
        await writeDocument(this.d.files, c.target, data);
      } catch (e) {
        return refuse(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
      }
      c.dirty = false;
      return `Saved ${baseName(c.target)} (${data.length} bytes) at ${c.target}.`;
    }
    const path = to as string;
    const f = extOf(path);
    if (!(PHOTO.copies as readonly string[]).includes(f)) refuse(`PhotoCraft's program can make copies as ${PHOTO.copies.map((x) => `.${x}`).join(", ")}; ${baseName(path)} isn't one of them`);
    await this.#notHeld(path);
    const prog = await this.program();
    const outName = `copy-${++this.#seq}.${f}`;
    await this.#exec(prog, ["convert", c.file, outName], c.dir);
    const data = new Uint8Array(readFileSync(join(c.dir, outName)));
    rmSync(join(c.dir, outName), { force: true });
    if (!looksLike(f, data)) refuse(`the program's file isn't a .${f} file, so nothing was written`);
    try {
      await writeDocument(this.d.files, path, data);
    } catch (e) {
      return refuse(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
    }
    return `Saved ${baseName(path)} (${data.length} bytes) at ${path}. The open picture keeps its own file.`;
  }

  /** For PhotoStatus: where the program stands and the copy that is open. */
  async status(): Promise<Record<string, unknown>> {
    let program = "unknown";
    try {
      program = (await this.d.downloads.status(await this.#nameOf())).state;
    } catch {
      program = "not offered for this computer";
    }
    const c = this.#copy;
    return { editor: `PhotoCraft ${PHOTO.version}`, program, ...(c !== undefined ? { file: c.target, unsaved: c.dirty } : {}) };
  }
}
