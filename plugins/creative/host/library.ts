// The Photo library's host half: the library's own backup kept in the plugin's data folder (written in pieces, read back in pieces, the
// old file kept until a new one is whole), the once-only sentence's mark, and the tools a bot uses on the library. The library itself
// lives in the editor in the panel frame; every tool is relayed to that frame over its channel and answered plainly.
import { fitted, fittedLines } from "../../office/shared/fit";
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile, open } from "node:fs/promises";
import { join } from "node:path";
import type { DownloadStatus } from "@waifucave/moss-plugin-sdk";
import { baseName, extOf } from "../shared/apps";
import { BACKUP_FILE, BACKUP_META, exportExists, HELD_FILE, exportFormat, isAddable, LIBRARY, looksLikeExport, magicOf, NOTICE_FILE, RAW_NOTE, WAITING_FILE, type BackupInfo } from "../shared/library";
import type { PanelState, ToPanel } from "../shared/wire";
import { readWhole, writeDocument, type FileCalls } from "./files";
import type { Frame, Frames } from "./frames";

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The library's backup in a folder: one file, replaced only by a whole new one. */
export class BackupStore {
  #active?: { total: number; photos?: number; written: number; tmp: string; since: number };

  constructor(readonly dir: string | undefined, readonly now: () => number = Date.now) {}

  #need(): string {
    if (this.dir === undefined) throw new Error("this plugin has no data folder to keep the backup in");
    return this.dir;
  }

  /** Whether a failed restore holds the kept backup (it survives a close of the panel and a restart of the app). */
  async held(): Promise<boolean> {
    if (this.dir === undefined) return false;
    if ((await stat(join(this.dir, HELD_FILE)).catch(() => null)) === null) return false;
    // A hold keeps a backup: with none behind it there is nothing to hold, and the stale mark is let go.
    if ((await stat(join(this.dir, BACKUP_FILE)).catch(() => null)) === null) {
      await rm(join(this.dir, HELD_FILE), { force: true }).catch(() => undefined);
      return false;
    }
    return true;
  }

  async hold(on: boolean): Promise<void> {
    const dir = this.#need();
    if (on) {
      if ((await stat(join(dir, BACKUP_FILE)).catch(() => null)) === null) return;
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, HELD_FILE), JSON.stringify({ since: this.now() }));
    } else await rm(join(dir, HELD_FILE), { force: true });
  }

  async begin(total: number, photos?: number): Promise<void> {
    const dir = this.#need();
    if (await this.held()) throw new Error("the kept backup is held until the library is restored again: nothing is written over it");
    if (!Number.isSafeInteger(total) || total < 1) throw new Error("the backup is empty");
    // One backup is written at a time: a second panel is told so (it tries again), unless the first has gone quiet for a minute.
    if (this.#active !== undefined && this.now() - this.#active.since < 60_000) throw new Error("a backup is already being written");
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, `${BACKUP_FILE}.part`);
    await writeFile(tmp, new Uint8Array());
    this.#active = { total, ...(photos !== undefined ? { photos } : {}), written: 0, tmp, since: this.now() };
  }

  /** A piece lands at its offset, which is exactly what has been written so far (whole and in order), and the first one starts a zip. */
  async piece(offset: number, bytes: Uint8Array): Promise<void> {
    const a = this.#active;
    if (a === undefined) throw new Error("no backup is being written");
    try {
      if (offset !== a.written) throw new Error(`a piece came at ${offset} when ${a.written} bytes were written`);
      if (offset === 0 && magicOf(bytes) !== "zip") throw new Error("the backup isn't a zip file");
      if (a.written + bytes.length > a.total) throw new Error("the pieces are more than the backup's size");
      await appendFile(a.tmp, bytes);
      a.written += bytes.length;
      a.since = this.now();
    } catch (e) {
      await this.abort();
      throw e;
    }
  }

  async end(): Promise<BackupInfo> {
    const a = this.#active;
    if (a === undefined) throw new Error("no backup is being written");
    const dir = this.#need();
    try {
      if (a.written !== a.total) throw new Error(`the backup ended after ${a.written} of ${a.total} bytes`);
      await rename(a.tmp, join(dir, BACKUP_FILE));
      const info: BackupInfo = { bytes: a.total, at: this.now(), ...(a.photos !== undefined ? { photos: a.photos } : {}) };
      await writeFile(join(dir, `${BACKUP_META}.part`), JSON.stringify(info));
      await rename(join(dir, `${BACKUP_META}.part`), join(dir, BACKUP_META));
      this.#active = undefined;
      return info;
    } catch (e) {
      await this.abort();
      throw e;
    }
  }

  /** A write that goes wrong leaves the kept file as it was: only the partial one is removed. */
  async abort(): Promise<void> {
    const a = this.#active;
    this.#active = undefined;
    if (a !== undefined) await rm(a.tmp, { force: true }).catch(() => undefined);
  }

  /** The kept backup: its size is the file's own, its time and photo count the record's. */
  async info(): Promise<(BackupInfo & { exists: true; held: boolean }) | { exists: false; held: boolean }> {
    if (this.dir === undefined) return { exists: false, held: false };
    const held = await this.held();
    const st = await stat(join(this.dir, BACKUP_FILE)).catch(() => null);
    if (st === null || !st.isFile() || st.size === 0) return { exists: false, held };
    const meta = JSON.parse(await readFile(join(this.dir, BACKUP_META), "utf8").catch(() => "{}")) as Partial<BackupInfo>;
    return { exists: true, held, bytes: st.size, at: typeof meta.at === "number" ? meta.at : Math.round(st.mtimeMs), ...(typeof meta.photos === "number" ? { photos: meta.photos } : {}) };
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    const dir = this.#need();
    const h = await open(join(dir, BACKUP_FILE), "r");
    try {
      const buf = new Uint8Array(length);
      const { bytesRead } = await h.read(buf, 0, length, offset);
      return buf.subarray(0, bytesRead);
    } finally {
      await h.close();
    }
  }

  /** The exported files that wait for a place, by panel, as the file holds them; and the panels that are here, each with the channel it speaks on. */
  #waiting?: Promise<Map<string, string[]>>;
  #kept: Promise<unknown> = Promise.resolve();
  readonly #here = new Map<string, unknown>();

  /** The panel `id` speaks on `channel`: what waits in it isn't lost while that is open. Whether that is new. */
  here(id: string, channel: unknown): boolean {
    if (this.#here.get(id) === channel) return false;
    this.#here.set(id, channel);
    return true;
  }
  left(id: string, channel: unknown): void { if (this.#here.get(id) === channel) this.#here.delete(id); }

  async waiting(id: string, names: readonly string[]): Promise<void> {
    const all = await this.#allWaiting();
    if (names.length === 0 && !all.has(id)) return;
    if (names.length === 0) all.delete(id); else all.set(id, [...names]);
    await this.#keepWaiting(all);
  }

  /** The names that waited in panels that are gone (`told`: read by the person, so forgotten here). */
  async lost(told = false): Promise<string[]> {
    const all = await this.#allWaiting(), gone = [...all].filter(([id]) => !this.#here.has(id));
    if (told && gone.length > 0) {
      for (const [id] of gone) all.delete(id);
      await this.#keepWaiting(all);
    }
    return gone.flatMap(([, names]) => names);
  }

  #allWaiting(): Promise<Map<string, string[]>> {
    return (this.#waiting ??= (async () => {
      const raw = this.dir === undefined ? "{}" : await readFile(join(this.dir, WAITING_FILE), "utf8").catch(() => "{}");
      let kept: unknown;
      try { kept = JSON.parse(raw); } catch { kept = {}; }
      return new Map(Object.entries(kept ?? {}).filter((e): e is [string, string[]] => Array.isArray(e[1]) && e[1].every((n) => typeof n === "string")));
    })());
  }

  #keepWaiting(all: Map<string, string[]>): Promise<void> {
    const dir = this.#need(), file = join(dir, WAITING_FILE);
    const run = this.#kept.catch(() => undefined).then(async () => {
      if (all.size === 0) return rm(file, { force: true });
      await mkdir(dir, { recursive: true });
      await writeFile(`${file}.part`, JSON.stringify(Object.fromEntries(all)));
      await rename(`${file}.part`, file);
    });
    this.#kept = run;
    return run;
  }

  async noticeSeen(): Promise<boolean> {
    if (this.dir === undefined) return false;
    return (await stat(join(this.dir, NOTICE_FILE)).catch(() => null)) !== null;
  }

  async markNotice(): Promise<void> {
    const dir = this.#need();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, NOTICE_FILE), JSON.stringify({ shownAt: this.now() }));
  }
}

/** A panel's own requests over its channel that concern the library's backup and its sentence. Answers `undefined` for anything else. */
export async function serveLibrary(store: BackupStore, m: { op?: unknown } & Record<string, unknown>, bytes: Uint8Array | undefined): Promise<{ msg: unknown; bytes?: Uint8Array } | undefined> {
  switch (m.op) {
    case "backup-begin":
      await store.begin(Number(m.total), typeof m.photos === "number" ? m.photos : undefined);
      return { msg: { ok: true } };
    case "backup-piece":
      if (bytes === undefined) throw new Error("no bytes came with the piece");
      await store.piece(Number(m.offset), bytes);
      return { msg: { ok: true } };
    case "backup-end":
      return { msg: { ok: true, ...(await store.end()) } };
    case "backup-read":
      return { msg: { ok: true }, bytes: await store.read(Number(m.offset), Math.min(Number(m.length), 16 * 1024 * 1024)) };
    case "backup-info":
      return { msg: await store.info() };
    case "backup-hold":
      await store.hold(m.on === true);
      return { msg: { ok: true } };
    case "notice":
      if (m.mark === true) {
        await store.markNotice();
        return { msg: { ok: true } };
      }
      return { msg: { seen: await store.noticeSeen() } };
    case "made-waiting":
      await store.waiting(String(m.id), Array.isArray(m.names) ? m.names.map(String) : []);
      return { msg: { ok: true } };
    case "made-lost":
      return { msg: { names: await store.lost(m.told === true) } };
    default:
      return undefined;
  }
}

// ---- the bot's tools ----

export interface LibraryDeps {
  frames: Frames;
  files: FileCalls;
  downloads: { status(name: string): Promise<DownloadStatus> };
  store: BackupStore;
  /** The ordinary card that asks the person (a restore). */
  confirm?: (text: string) => Promise<boolean>;
  timeoutMs?: number;
}

export class Refusal extends Error {}
function refuse(m: string): never {
  throw new Refusal(m);
}

const button = `its "${LIBRARY.title}" button in the session's bar`;
export const RELAY_MS = 60_000;

/** The frame a call goes to, ready to answer: or why there isn't one. */
export async function readyLibrary(d: Pick<LibraryDeps, "frames">): Promise<Frame> {
  const frame = await d.frames.choose(LIBRARY.id);
  if (frame === undefined) return refuse(`the ${LIBRARY.title} panel isn't open. Ask the person to open it (${button}).`);
  const s = frame.state;
  if (s === undefined || s.fetched !== "ready") {
    return refuse(s?.fetched === "failed" ? `This build of MOSS is missing the ${LIBRARY.title} editor.` : `${LIBRARY.title}'s editor is still starting; try again in a moment.`);
  }
  if (!s.ready) return refuse(s.library?.restore === "running" ? `${LIBRARY.title} is bringing the library back from its backup; try again in a moment.` : `${LIBRARY.title}'s editor is still starting; try again in a moment.`);
  if (s.hidden) return refuse(`the ${LIBRARY.title} panel is open but not showing, and its editor answers only while it shows. Ask the person to bring it into view (${button}).`);
  return frame;
}

async function ask(d: LibraryDeps, frame: Frame, msg: ToPanel, bytes?: Uint8Array, timeoutMs = d.timeoutMs ?? RELAY_MS): Promise<{ msg: any; bytes?: Uint8Array }> {
  try {
    const r = await frame.channel.request(msg, bytes, { timeoutMs });
    const e = (r.msg as { error?: unknown } | null)?.error;
    if (typeof e === "string") refuse(e);
    return r as { msg: any; bytes?: Uint8Array };
  } catch (e) {
    if (e instanceof Refusal) throw e;
    if ((e as { code?: unknown }).code === "timeout") refuse(`the editor didn't answer in ${Math.round(timeoutMs / 1000)} s (it answers while the panel shows); inspect before trying again.`);
    return refuse(message(e));
  }
}

const when = (at: number): string => new Date(at).toISOString().replace(/\.\d+Z$/, "Z");

/** The library's state in a few short lines. */
export async function libraryStatus(d: LibraryDeps): Promise<string> {
  const disk = await d.store.info().catch(() => ({ exists: false as const, held: false }));
  const lines = [`${LIBRARY.title}: ${LIBRARY.editor} ${LIBRARY.version}, editor bundled with MOSS`];
  const frames = d.frames.list(LIBRARY.id);
  if (frames.length === 0) lines.push("panel: not open");
  for (const f of frames) {
    const s: PanelState | undefined = f.state;
    const lib = s?.library;
    lines.push(`panel${f.session !== undefined ? ` (session ${f.session})` : ""}: ${s === undefined ? "not reported yet" : s.ready ? "ready" : s.fetched === "ready" ? "starting" : s.fetched}, ${s === undefined ? "?" : s.hidden ? "not showing" : "showing"}${lib?.photos !== undefined ? `, ${lib.photos} photos` : ""}`);
    if (lib?.backup === "failed") lines.push(`backup: NOT written: ${lib.backupError ?? "no reason given"}`);
    if (lib?.restore === "failed") lines.push(`restore: FAILED: ${lib.restoreError ?? "no reason given"}`);
    if (lib?.backup === "held") lines.push("backup: kept as it was; no new one is written until the library is restored again");
    if (lib?.backup === "writing") lines.push("backup: being written");
  }
  lines.push(disk.exists ? `backed up: yes, ${disk.bytes} bytes${disk.photos !== undefined ? `, ${disk.photos} photos` : ""}, at ${when(disk.at)}` : "backed up: not yet");
  lines.push("the library is kept inside MOSS and comes back after a restart from that backup");
  return lines.join("\n");
}

export async function libraryAdd(d: LibraryDeps, args: Record<string, unknown>): Promise<string> {
  const path = typeof args.path === "string" && args.path !== "" ? args.path : refuse("LibraryAdd needs a path");
  const kind = isAddable(path);
  if (!kind.ok) refuse(`${baseName(path)}: Photo library takes .jpg, .png, .webp, .tif and RAW photos, not .${extOf(path) || "(no extension)"} files`);
  const frame = await readyLibrary(d);
  const bytes = await readWhole(d.files, path);
  const r = await ask(d, frame, { op: "lib-add", name: baseName(path) }, bytes);
  const p = r.msg?.photo as { id?: number; fileName?: string } | undefined;
  return `Added ${baseName(path)} to the library as photo ${p?.id ?? "?"}; the library holds ${r.msg?.total ?? "?"} photos. The file on disk is unchanged.${kind.ok && kind.raw ? ` ${RAW_NOTE}` : ""}`;
}

const dims = (p: { width?: number; height?: number }): string => (p.width !== undefined && p.height !== undefined ? `${p.width}x${p.height}` : "");

export async function libraryList(d: LibraryDeps, args: Record<string, unknown>): Promise<string> {
  const frame = await readyLibrary(d);
  const limit = Math.max(1, Math.min(50, typeof args.limit === "number" ? Math.floor(args.limit) : 20));
  const q = typeof args.search === "string" ? args.search.trim().toLowerCase() : "";
  const r = await ask(d, frame, { op: "lib-list", limit: 20_000 });
  const all = (r.msg?.photos ?? []) as { id: number; fileName: string; width?: number; height?: number; edited?: boolean }[];
  const found = q === "" ? all : all.filter((p) => p.fileName.toLowerCase().includes(q));
  let from = 0;
  if (typeof args.after === "number") {
    from = found.findIndex((p) => p.id === args.after) + 1;
    if (from === 0) refuse(`photo ${args.after} isn't in this list${q !== "" ? ` (it has only the photos matching "${q}")` : ""}: pass the id of the last photo you have from it`);
  }
  const page = found.slice(from, from + limit), left = found.length - from - page.length;
  const lines = page.map((p) => `${p.id} ${p.fileName} ${dims(p)}${p.edited === true ? " edited" : ""}`.trim());
  return `${found.length} of ${r.msg?.total ?? all.length} photos${q !== "" ? ` matching "${q}"` : ""}${from > 0 || left > 0 ? ` (${page.length === 0 ? "none" : `${from + 1} to ${from + page.length}`})` : ""}:\n${lines.join("\n")}${left > 0 ? `\n${left} more: pass after: ${page.at(-1)!.id}` : ""}`;
}

/** The first number under `name`, wherever it sits in an answer. */
export function numberNamed(x: unknown, name: string, depth = 0): number | undefined {
  if (depth > 5 || x === null || typeof x !== "object") return undefined;
  for (const k of Object.keys(x)) if (k === name && typeof (x as Record<string, unknown>)[k] === "number") return (x as Record<string, number>)[k];
  for (const k of Object.keys(x)) {
    const got = numberNamed((x as Record<string, unknown>)[k], name, depth + 1);
    if (got !== undefined) return got;
  }
  return undefined;
}

export async function libraryInspect(d: LibraryDeps, args: Record<string, unknown>): Promise<string> {
  const id = typeof args.id === "number" ? args.id : refuse("LibraryInspect needs a photo id (see LibraryList)");
  const frame = await readyLibrary(d);
  const r = await ask(d, frame, { op: "lib-call", command: "photo.inspect", params: { id } });
  const p = r.msg?.result as Record<string, any> | null;
  if (p === null || typeof p !== "object") return refuse(`no photo ${id}`);
  const history = Array.isArray(p.history) ? (p.history as unknown[]).slice(-5).map(String) : [];
  const exposure = numberNamed(p.develop, "exposure");
  return [`photo ${id}: ${String(p.fileName ?? p.file_name ?? "?")} ${dims(p)}`.trim(), `exposure ${exposure ?? "?"}`, `edits: ${history.length === 0 ? "none" : history.join(", ")}`, `deleted: ${p.deleted === true}`].join("\n");
}

const NOT_HERE: Record<string, string> = {
  "file.backupLibrary": "use LibraryBackup (it writes through MOSS's files)",
  "file.restoreLibrary": "use LibraryRestore (it asks the person first)",
};

interface ListedCommand { id?: unknown; label?: unknown; params?: unknown; enabled?: unknown; disabled_reason?: unknown }

/** The editor's commands, a line each: id, title, params, and why one can't run now. Those with a tool of their own are left out. */
export async function libraryCommands(d: LibraryDeps, args: Record<string, unknown>): Promise<string> {
  const frame = await readyLibrary(d);
  let list: ListedCommand[];
  try {
    const got = (await ask(d, frame, { op: "lib-call", command: "engine.commands", params: {} })).msg?.result;
    list = Array.isArray(got) ? got : [];
  } catch (e) {
    if (!/unknown command/i.test(message(e))) throw e;
    return refuse("this build of the editor can't list its commands; develop.controls with LibraryExecute names every setting");
  }
  const lines = list.filter((c) => typeof c.id === "string" && NOT_HERE[c.id] === undefined).map((c) => {
    const off = c.enabled === false ? `(not now${typeof c.disabled_reason === "string" && c.disabled_reason !== "" ? `: ${c.disabled_reason}` : ""})` : "";
    return [c.id, c.label, c.params, off].filter((x) => typeof x === "string" && x !== "").join("  ");
  });
  const q = typeof args.search === "string" ? args.search.trim().toLowerCase() : "";
  const found = q === "" ? lines : lines.filter((l) => l.toLowerCase().includes(q));
  return `${found.length} of ${lines.length} commands${q !== "" ? ` matching "${q}"` : ""}:\n${fittedLines(found.join("\n"), "Find one with search.")}`;
}

export async function libraryExecute(d: LibraryDeps, args: Record<string, unknown>): Promise<string> {
  const command = typeof args.command === "string" && args.command !== "" ? args.command : refuse("LibraryExecute needs a command");
  if (NOT_HERE[command] !== undefined) refuse(`${command} isn't run here: ${NOT_HERE[command]}`);
  const frame = await readyLibrary(d);
  const r = await ask(d, frame, { op: "lib-call", command, params: args.params ?? {} }, undefined, 120_000);
  return fitted(r.msg?.result ?? null);
}

export async function libraryExport(d: LibraryDeps, args: Record<string, unknown>): Promise<string> {
  const id = typeof args.id === "number" ? args.id : refuse("LibraryExport needs a photo id (see LibraryList)");
  const path = typeof args.path === "string" && args.path !== "" ? args.path : refuse("LibraryExport needs a path for the new file");
  const f = exportFormat(path);
  if ("refused" in f) refuse(f.refused);
  // Export writes a NEW file: a name that is already a file (the photo the library took in included) is refused before anything is made.
  if ((await d.files.stat(path).catch(() => null)) !== null) refuse(exportExists(baseName(path)));
  const frame = await readyLibrary(d);
  const r = await ask(d, frame, { op: "lib-export", id, ext: f.ext }, undefined, 150_000);
  if (r.bytes === undefined || !looksLikeExport(f.ext, r.bytes)) refuse(`the editor's file isn't a .${f.ext} file, so nothing was written`);
  // The export takes a while: a file made there meanwhile is not written over either.
  if ((await d.files.stat(path)) !== null) refuse(exportExists(baseName(path)));
  await writeDocument(d.files, path, r.bytes!);
  return `Exported photo ${id} to ${path} (${r.bytes!.length} bytes, .${f.ext}). The library's photo and the file it came from are unchanged.`;
}

export async function libraryBackup(d: LibraryDeps, args: Record<string, unknown>): Promise<string> {
  const path = typeof args.path === "string" && args.path !== "" ? args.path : refuse("LibraryBackup needs a path for the new .zip file");
  if (extOf(path) !== "zip") refuse("a backup is a .zip file: give a path ending .zip");
  if ((await d.files.stat(path).catch(() => null)) !== null) refuse(`${baseName(path)} already exists: a backup is written to a new file. Choose another name.`);
  const frame = await readyLibrary(d);
  const r = await ask(d, frame, { op: "lib-backup" }, undefined, 150_000);
  if (r.bytes === undefined || magicOf(r.bytes) !== "zip") refuse("the editor's backup isn't a zip file, so nothing was written");
  if ((await d.files.stat(path)) !== null) refuse(`${baseName(path)} already exists: a backup is written to a new file. Choose another name.`);
  await writeDocument(d.files, path, r.bytes!);
  return `Backed up the library to ${path} (${r.bytes!.length} bytes).`;
}

export async function libraryRestore(d: LibraryDeps, args: Record<string, unknown>): Promise<string> {
  const path = typeof args.path === "string" && args.path !== "" ? args.path : refuse("LibraryRestore needs the backup's path");
  const frame = await readyLibrary(d);
  const bytes = await readWhole(d.files, path);
  if (magicOf(bytes) !== "zip") refuse(`${baseName(path)} isn't a backup zip`);
  if (d.confirm === undefined) refuse("this version of MOSS can't ask the person, so nothing was restored");
  const yes = await d.confirm!(`Restore Photo library from ${baseName(path)}? The panel then shows the backup's library; the photos it holds now stay in MOSS's storage.`);
  if (!yes) refuse(`Not restored: the person said no.`);
  await ask(d, frame, { op: "lib-restore", answer: true }, bytes, 150_000);
  return `Restoring the library from ${baseName(path)}: the editor reloads in its panel and shows the backup's photos in a moment.`;
}
