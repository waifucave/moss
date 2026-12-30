// What a window of MOSS Code had open when it was closed or the app quit, and the words written and not sent, for when it opens again (the owner's
// word, 2026-12-25): its tabs, its side panel, and by session what stood in the box. On this computer only: one JSON file in the app's data
// folder (`windows.json`), never the engine's, never synced. Written late, not at each key, and in one move; a file that is missing, damaged or of
// another version reads as nothing kept, so a window always opens. Pure but for that file and the files it names.
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { isSessionId } from "./session-windows";

/** The main window's name here; a session window's is its session's id. */
export const MAIN = "main";
/** The box of the page a session is begun on; every other box is its session's. */
export const NEW_BOX = "new";

const VERSION = 1;
const WRITE_LATE_MS = 1_500;
/** What one window's state may take (its tabs and panels are names and numbers), and one box's words. */
const WINDOW_MAX = 200_000;
const WORDS_MAX = 200_000;
const FILES_MAX = 24;
const BOXES_MAX = 100;
const WINDOWS_MAX = 24;
/** Words nobody came back to. */
const KEPT_FOR_MS = 30 * 24 * 60 * 60 * 1_000;
/** The largest file read back into a box: what the box takes at most. */
const FILE_BYTES_MAX = 25 * 1024 * 1024;

interface Box { words: string; files: string[]; at: number; folder?: string | null }
interface Kept { version: number; windows: Record<string, { state: unknown; at: number }>; boxes: Record<string, Box> }

/** What a window's document is told as it starts: its own state, and every box's words with how many files stood by them. */
export interface KeptHere { window?: unknown; boxes: Record<string, { words: string; files: number; fileIds?: readonly string[]; start?: { computer: string; token: string } | null }> }
export interface KeptFile { name: string; data: Uint8Array }

const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const isName = (v: string): boolean => v === MAIN || v === NEW_BOX || isSessionId(v);
const newest = <T extends { at: number }>(all: Record<string, T>, most: number): Record<string, T> => Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, most));

/** Only the new box has a place. A missing choice stays empty instead of defaulting to an unrelated recent folder. */
function startRoot(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 4096 || /[\u0000-\u001f\\]/.test(value)) return null;
  const parts = value.split("/");
  return parts[0] === "home" && parts.length > 2 && parts.every(p => p !== "" && p !== "." && p !== "..") ? value : null;
}

/** The file's words, field by field; anything that isn't as it is written here is left out. */
export function readKeptWindows(text: string, now: number): Kept {
  const kept: Kept = { version: VERSION, windows: {}, boxes: {} };
  let raw: Record<string, unknown>;
  try { raw = rec(JSON.parse(text)); } catch { return kept; }
  if (raw.version !== VERSION) return kept;
  for (const [name, v] of Object.entries(rec(raw.windows))) {
    const w = rec(v);
    if (isName(name) && typeof w.at === "number" && w.state !== undefined) kept.windows[name] = { state: w.state, at: w.at };
  }
  for (const [name, v] of Object.entries(rec(raw.boxes))) {
    const b = rec(v);
    if (!isName(name) || typeof b.at !== "number" || now - b.at > KEPT_FOR_MS || typeof b.words !== "string") continue;
    const files = Array.isArray(b.files) ? b.files.filter((f): f is string => typeof f === "string" && isAbsolute(f)).slice(0, FILES_MAX) : [];
    const folder = name === NEW_BOX && b.folder !== undefined ? startRoot(b.folder) : undefined;
    if (b.words !== "" || files.length > 0 || folder) kept.boxes[name] = { words: b.words.slice(0, WORDS_MAX), files, at: b.at, ...(folder === undefined ? {} : { folder }) };
  }
  kept.windows = newest(kept.windows, WINDOWS_MAX);
  kept.boxes = newest(kept.boxes, BOXES_MAX);
  return kept;
}

export class KeptWindows {
  #kept: Kept;
  #late: ReturnType<typeof setTimeout> | undefined;
  /** Where the files attached in this run lie, by the word the page has for each: a page never learns or names a place. */
  readonly #places = new Map<string, string>();

  constructor(private readonly o: { file: string; now(): number; log(line: string): void; id?(): string }) {
    let text = "";
    try { text = readFileSync(o.file, "utf8"); } catch { /* none yet */ }
    this.#kept = readKeptWindows(text, o.now());
  }

  here(window: string, offer?: (root: string) => string): KeptHere {
    const state = this.#kept.windows[window]?.state;
    return {
      ...(state === undefined ? {} : { window: state }),
      boxes: Object.fromEntries(Object.entries(this.#kept.boxes).map(([name, b]) => {
        const start = b.folder === undefined || !offer ? undefined : b.folder === null ? null : { computer: b.folder.split("/")[1]!, token: offer(b.folder) };
        return [name, { words: b.words, files: b.files.length, ...(b.files.length ? { fileIds: b.files.map((path) => this.placed(path)!) } : {}), ...(start === undefined ? {} : { start }) }];
      })),
    };
  }

  keepWindow(window: string, state: unknown): void {
    if (!isName(window)) return;
    let size: number;
    try { size = JSON.stringify(state)?.length ?? 0; } catch { return; }
    if (size === 0 || size > WINDOW_MAX) return;
    this.#kept.windows[window] = { state, at: this.o.now() };
    this.#kept.windows = newest(this.#kept.windows, WINDOWS_MAX);
    this.#writeLate();
  }

  /** What stands in a box now; nothing in it, and nothing is kept of it. */
  keepBox(box: string, words: string, files: readonly string[], root?: string | null): void {
    if (!isName(box)) return;
    const places = files.flatMap((f) => this.#places.get(f) ?? []).slice(0, FILES_MAX);
    // Files and words can arrive before the restored folder is checked. An omitted choice leaves it alone.
    const folder = box !== NEW_BOX ? undefined : root === undefined ? this.#kept.boxes[box]?.folder : startRoot(root);
    if (words === "" && places.length === 0 && !folder) {
      if (this.#kept.boxes[box] === undefined) return;
      delete this.#kept.boxes[box];
      // Gone from the file at once: words that were made private, or sent, don't wait there.
      this.#writeLate();
      return this.flush();
    } else {
      this.#kept.boxes[box] = { words: words.slice(0, WORDS_MAX), files: places, at: this.o.now(), ...(folder === undefined ? {} : { folder }) };
      this.#kept.boxes = newest(this.#kept.boxes, BOXES_MAX);
    }
    this.#writeLate();
  }

  /** Only the acknowledged draft leaves the store. A later edit may already be here from another window. */
  sentBox(session: string, words: string, files: readonly string[]): void {
    const saved = this.#kept.boxes[session];
    if (saved && saved.words === words.slice(0, WORDS_MAX) && saved.files.length === files.length &&
        saved.files.every((path, i) => this.#places.get(files[i]!) === path)) this.keepBox(session, "", []);
  }

  /** A file the person attached, by its place: the word for it the page may keep. */
  placed(path: string): string | undefined {
    if (!isAbsolute(path)) return undefined;
    for (const [id, p] of this.#places) if (p === path) return id;
    const id = this.o.id?.() ?? crypto.randomUUID();
    this.#places.set(id, path);
    return id;
  }

  /** The files that stood in a box, read where they lie; one that is gone, or can't be read, is left out. */
  files(box: string): { id: string; file: KeptFile }[] {
    return (this.#kept.boxes[box]?.files ?? []).flatMap((path) => {
      try {
        const st = statSync(path);
        if (!st.isFile() || st.size === 0 || st.size > FILE_BYTES_MAX) return [];
        return [{ id: this.placed(path)!, file: { name: basename(path), data: new Uint8Array(readFileSync(path)) } }];
      } catch { return []; }
    });
  }

  /** A session that was deleted: nothing of it stays. */
  forget(session: string): void {
    // An unfinished side question has no session of its own yet. Its words and quote belong to its parent.
    const side = Object.keys(this.#kept.boxes).filter((name) => /^side-chat(?::\d+)?:(?:words|quote):(.+)$/.exec(name)?.[1] === session);
    if (this.#kept.windows[session] === undefined && this.#kept.boxes[session] === undefined && side.length === 0) return;
    for (const name of side) delete this.#kept.boxes[name];
    delete this.#kept.windows[session];
    delete this.#kept.boxes[session];
    this.#writeLate();
  }

  /** Written now, if something waits to be (the app quits). */
  flush(): void {
    if (this.#late === undefined) return;
    clearTimeout(this.#late);
    this.#late = undefined;
    try {
      const tmp = `${this.o.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.#kept), { mode: 0o600 });
      renameSync(tmp, this.o.file);
    } catch (err) {
      this.o.log(`windows: what they had open was not kept (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  #writeLate(): void {
    if (this.#late !== undefined) return;
    this.#late = setTimeout(() => this.flush(), WRITE_LATE_MS);
    this.#late.unref?.();
  }
}
