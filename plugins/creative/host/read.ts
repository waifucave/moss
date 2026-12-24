// The system's own text recognition, for "Recognize text" in the PDF panel: the picture of one page comes from the panel over its channel, the
// words and their places go back. On a Mac it is macOS's (Vision), through a small program of this plugin's (`mac/read-page.swift`, built into
// `bin/moss-read` by the release); on Windows it is Windows's (Windows.Media.Ocr), through a script Windows's own PowerShell runs
// (`windows/read-page.ps1`); on Linux it is Tesseract, where the person has installed it. It runs on this device and offline; the picture is held in memory only and nothing of it is logged.
import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";

export const PROGRAM = join(import.meta.dir, "..", "bin", "moss-read");
const SCRIPT = join(import.meta.dir, "..", "windows", "read-page.ps1");
/** What reads a page here, asked `languages` or `page [--language <code>]`: its command, its environment, and how what it says becomes the
 *  answer the panel's half reads. Undefined where the computer has no text recognition. */
export interface Reader {
  command(args: readonly string[]): string[];
  env(args: readonly string[]): Record<string, string>;
  answer?(args: readonly string[], said: string): string;
}
export function readerHere(platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env, which: (name: string) => string | null = Bun.which): Reader | undefined {
  if (platform === "darwin") return existsSync(PROGRAM) ? { command: (args) => [PROGRAM, ...args], env: () => ({}) } : undefined;
  if (platform === "linux") {
    const tesseract = which("tesseract");
    return tesseract === null ? undefined : tesseractReader(tesseract, env.LC_ALL || env.LC_MESSAGES || env.LANG || "");
  }
  if (platform !== "win32") return undefined;
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows";
  return {
    command: () => [win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT],
    env: (args) => ({ SystemRoot: root, PSModulePath: win32.join(root, "System32", "WindowsPowerShell", "v1.0", "Modules"), MOSS_READ: args.filter((a) => a !== "--language").join(" ") }),
  };
}

/** Tesseract names its languages by three letters; the two Chinese scripts have names of their own. */
const CHINESE: Record<string, string> = { chi_sim: "zh-Hans", chi_tra: "zh-Hant" };
const codeOf = (theirs: string): string => CHINESE[theirs] ?? theirs;
const theirsOf = (code: string): string => Object.keys(CHINESE).find((k) => CHINESE[k] === code) ?? code;
const twoLetters = (code: string): string => {
  try { return new Intl.Locale(code).language; } catch { return ""; }
};

/** Tesseract as the person has installed it. It finds no language by itself: without a choice it reads in all of the languages it has, the person's own first. */
export function tesseractReader(program: string, locale: string): Reader {
  const own = locale.slice(0, 2).toLowerCase();
  const installed = (): string[] => {
    const r = Bun.spawnSync([program, "--list-langs"], { stdin: "ignore", stderr: "ignore", timeout: 10_000 });
    return languagesOf(r.stdout.toString(), own);
  };
  return {
    command: (args) => args[0] === "languages" ? [program, "--list-langs"]
      : [program, "stdin", "stdout", "-l", args[1] === "--language" ? theirsOf(args[2]!) : installed().slice(0, 3).join("+") || "eng", "--psm", "3", "tsv"],
    // One page, one core: the person's computer stays his.
    env: () => ({ OMP_THREAD_LIMIT: "1" }),
    answer(args, said) {
      if (args[0] !== "languages") return JSON.stringify({ lines: linesOfTsv(said) });
      const codes = languagesOf(said, own).map(codeOf);
      return JSON.stringify({ languages: codes, preferred: codes[0] ?? "" });
    },
  };
}

/** What `--list-langs` names, without its heading and the two that read no language, the person's own first and English next. */
function languagesOf(said: string, own: string): string[] {
  const rank = (l: string) => { const two = twoLetters(codeOf(l)); return two === own ? 0 : two === "en" ? 1 : 2; };
  return said.split("\n").map((l) => l.trim()).filter((l) => /^[a-z]{3}(_(sim|tra))?$/.test(l) && l !== "osd" && l !== "equ").sort((a, b) => rank(a) - rank(b));
}

/** The words of Tesseract's table, line by line: `[text, left, top, right, bottom, how sure]`. */
export function linesOfTsv(said: string): [string, number, number, number, number, number][][] {
  const lines = new Map<string, [string, number, number, number, number, number][]>();
  for (const row of said.split("\n")) {
    const c = row.split("\t");
    const text = c.slice(11).join(" ").trim();
    if (c[0] !== "5" || text === "") continue;
    const [left, top, width, height, sure] = c.slice(6, 11).map(Number) as [number, number, number, number, number];
    if (![left, top, width, height, sure].every(Number.isFinite)) continue;
    const at = c.slice(1, 5).join(".");
    if (!lines.has(at)) lines.set(at, []);
    lines.get(at)!.push([text, left, top, left + width, top + height, Math.max(0, sure)]);
  }
  return [...lines.values()];
}
/** A page's picture as the panel sends it (an A4 page at 600 dpi is about 4 MB), and what a page of words may be. */
export const PICTURE_MAX = 64 * 1024 * 1024;
const WORDS_MAX = 16 * 1024 * 1024;
/** macOS prepares its reader at a program's first use, for up to a minute; a page after that takes under a second. */
export const READ_MS = 180_000;
/** What it says of itself comes in under a second, unless the computer is busy starting up. */
const ABOUT_MS = 45_000;

/** What this computer reads: the language codes, and the person's own among them. */
export interface Reads { languages: string[]; preferred: string }
/** Runs the reader and gives what it said, at most `cap` bytes. */
export type ReadRun = (args: readonly string[], input: Uint8Array | undefined, signal: AbortSignal, cap: number) => Promise<string>;

/** The program, with `folder` as the home macOS keeps its prepared reader in (`Library/Caches/moss-read`, nothing of a page). In the person's own
 *  home the plugin's fence lets nothing be written, and Vision then reads no page at all on a Mac with a neural engine (measured). */
export const programIn = (folder: string | undefined, reader = readerHere()): ReadRun => async (args, input, signal, cap) => {
  if (reader === undefined) throw new Error("this computer has no text recognition of its own");
  const home = join(folder ?? tmpdir(), "reader");
  mkdirSync(home, { recursive: true });
  const p = Bun.spawn(reader.command(args), { stdin: input ?? "ignore", stdout: "pipe", stderr: "ignore", signal, env: { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: process.env.TMPDIR ?? "/tmp", LANG: "en_US.UTF-8", TEMP: process.env.TEMP ?? tmpdir(), TMP: process.env.TMP ?? tmpdir(), ...reader.env(args) }, windowsHide: true });
  const parts: Uint8Array[] = [];
  let size = 0;
  const out = p.stdout.getReader();
  for (let part = (await out.read()).value; part !== undefined; part = (await out.read()).value) {
    size += part.byteLength;
    if (size > cap) {
      p.kill();
      throw new Error("the page holds more words than can be read at once");
    }
    parts.push(part);
  }
  await p.exited;
  const all = Buffer.concat(parts).toString("utf8");
  return reader.answer !== undefined && p.exitCode === 0 ? reader.answer(args, all) : all;
};

const isCode = (l: unknown): l is string => typeof l === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(l);

/** One panel's reader: what it may ask, and what is being read for it, so its Cancel and its closing end the program. */
export class PageReader {
  readonly #reading = new Map<number, AbortController>();
  constructor(private readonly run: ReadRun = programIn(undefined), private readonly there: () => boolean = () => readerHere() !== undefined) {}

  /** What this computer reads, or undefined when it has no text recognition of its own (the panel then offers none). Throws when it has one that
   *  didn't answer: a computer that is busy starting up is asked again. */
  async about(): Promise<Reads | undefined> {
    if (!this.there()) return undefined;
    let a: Partial<Reads>;
    try {
      a = JSON.parse(await this.run(["languages"], undefined, AbortSignal.timeout(ABOUT_MS), WORDS_MAX)) as Partial<Reads>;
    } catch {
      throw new Error("the computer's text recognition didn't answer");
    }
    const languages = Array.isArray(a.languages) ? a.languages.filter(isCode) : [];
    return languages.length === 0 ? undefined : { languages, preferred: isCode(a.preferred) ? a.preferred : languages[0]! };
  }

  /** The lines of words on a page's picture, as the reader wrote them: `[[text, left, top, right, bottom, how sure], …]` for each line, as JSON. */
  async page(id: number, picture: Uint8Array | undefined, language: unknown): Promise<string> {
    if (picture === undefined || picture.byteLength === 0) throw new Error("no page came to read");
    if (picture.byteLength > PICTURE_MAX) throw new Error("the page is too large to read");
    if (!this.there()) throw new Error("this computer has no text recognition of its own");
    this.stop(id);
    const mine = new AbortController();
    this.#reading.set(id, mine);
    try {
      const said = await this.run(["page", ...(isCode(language) ? ["--language", language] : [])], picture, AbortSignal.any([mine.signal, AbortSignal.timeout(READ_MS)]), WORDS_MAX);
      if (mine.signal.aborted) throw new Error("cancelled");
      let a: { lines?: unknown; error?: unknown };
      try {
        a = JSON.parse(said) as typeof a;
      } catch {
        throw new Error("the page took too long to read");
      }
      if (!Array.isArray(a.lines)) throw new Error(typeof a.error === "string" ? a.error : "the page could not be read");
      return JSON.stringify(a.lines);
    } finally {
      if (this.#reading.get(id) === mine) this.#reading.delete(id);
    }
  }

  stop(id: number): void {
    this.#reading.get(id)?.abort();
    this.#reading.delete(id);
  }

  close(): void {
    for (const c of this.#reading.values()) c.abort();
    this.#reading.clear();
  }
}
