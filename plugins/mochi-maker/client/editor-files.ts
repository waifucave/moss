// The editor's file layer on MOSS's files API. The Mochi Maker editor reads `window.mochiDesktop` when it boots (its
// `DesktopApi`: the File menu's dialogs, project folders, recent projects, autosaves, exports); here that object is made of
// the plugin API's `files` (the person's picks through MOSS's own picker, which hands the page grant tokens, never paths)
// and the host half's data folder (recent projects, auto-saved copies). The editor itself is unchanged.
//
// A "dir" the editor holds is a label (the folder's name); this keeps the grant token behind it.
import type { FileStat, FilesApi, FilePickResult } from "@waifucave/moss-plugin-sdk";
import type { Ask, PressFor } from "./ask";
import type { PanelChannel } from "./channel";
import { ProjectIssue, finished, hashOf, isOwnFile, JOURNAL, journalOf, MANIFEST } from "./save-journal";
import { kitText, saidWords } from "@waifucave/moss-plugin-sdk/ui";
import { fromBase64, PIECE, type Files } from "../shared/blobs";
import { CAPS, isProjectFile, isRelativeInside, KEEP, isSaveFile, memberName, objectFolders, type Observation, type FolderCaps } from "../shared/project-files";

/** The members of the plugin API's `files` this layer uses. */
export type FilesLike = Pick<FilesApi, "list" | "stat" | "readBytes" | "readText" | "write" | "remove"> & {
  pickFolder(opts?: { forWriting?: boolean }): Promise<FilePickResult>;
  pickOpen(opts?: { multiple?: boolean; filters?: { name: string; extensions: string[] }[] }): Promise<FilePickResult>;
  watch(path: string, listener: (event: { type: "changed"; paths: string[] } | { type: "resync" }) => void): Promise<() => void>;
};

/** The editor's `DesktopApi` (packages/editor/src/desktop.ts), as that build declares it. */
export interface DesktopApi {
  info(): Promise<{ version: string; platform: string; autosaveFolder: string; keep: number }>;
  openProject(): Promise<{ dir: string; name: string; files: Files } | null>;
  openRecent(dir: string): Promise<{ dir: string; name: string; files: Files }>;
  saveProject(dir: string | null, name: string, files: Files, key: string): Promise<{ dir: string; name: string } | null>;
  pickArt(): Promise<{ path: string; name: string; bytes: Uint8Array; mtime: number } | null>;
  readArt(path: string): Promise<{ bytes: Uint8Array; mtime: number; size: number }>;
  watchArt(path: string): Promise<boolean>;
  unwatchArt(): Promise<boolean>;
  onArtChanged(fn: (path: string) => void): void;
  pickPhysics(): Promise<{ path: string; name: string; text: string } | null>;
  pickModel(): Promise<{ dir: string; name: string; files: Files } | null>;
  exportToFolder(files: Files, dir?: string): Promise<{ dir: string } | null>;
  /** Asked before the work whose result goes there: MOSS opens its picker only right after the person's own press. */
  pickFolder(use: "project" | "export"): Promise<string | null>;
  recent(): Promise<string[]>;
  autosave(key: string, name: string, dir: string | null, files: Files): Promise<unknown>;
  recovery(): Promise<{ key: string; name: string; dir: string | null; time: number }[]>;
  readAutosave(key: string, time: number): Promise<Files>;
  clearAutosave(key: string): Promise<void>;
  bridge(): Promise<{ url: string; port: number; pairingCode: string } | { error: string }>;
  setDirty(dirty: boolean, name: string, key: string): Promise<void>;
  onSaveAndClose(fn: () => void): void;
  closeWindow(): Promise<void>;
}

/** A file read whole in one call at most, and a part's length when it is larger (a call hands the page 3 MiB at most). */
export const WHOLE_READ = 2_000_000;
export const READ_PART = 1_500_000;
/** A file written in one call at most (a call carries 1.5 MB serialized, as base64). Larger goes through the channel. */
export const WRITE_ONE = 1_000_000;

/** How long one large file may take to be written, on another environment too. */
const WRITE_MS = 600_000;

const ART = [{ name: "Art", extensions: ["psd", "psb", "ora", "png"] }];
const PHYSICS = [{ name: "Physics", extensions: ["json"] }];

const WHERE = { project: "moss.kit.mochi.saveWhere", export: "moss.kit.mochi.exportWhere" } as const;
/** A file in a project's folder that isn't the project's (an export, a movie) is read up to this size, and left where it is above it. */
const OTHER_FILE_MAX = 1024 * 1024;

const baseName = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
const join = (a: string, b: string): string => (a === "" ? b : `${a}/${b}`);
const MiB = 2 ** 20;
const mib = (n: number): string => `${Math.round((n / MiB) * 10) / 10} MiB`;

const tooLarge = (name: string, size: string, limit: string) => new ProjectIssue(kitText("moss.kit.mochi.tooLarge", { name, size, limit }));
const changed = (name: string) => new ProjectIssue(kitText("moss.kit.mochi.changedMember", { name }));
const linked = (name: string) => new ProjectIssue(kitText("moss.kit.mochi.linkedMember", { name }));
const cannotWrite = (name: string) => new ProjectIssue(kitText("moss.kit.mochi.cannotWrite", { name }));

type Members = Map<string, Uint8Array>;
async function memberHashes(files: Iterable<readonly [string, Uint8Array]>): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  for (const [p, b] of files) if (isOwnFile(p) || p === JOURNAL) hashes.set(p, await hashOf(b));
  return hashes;
}

// Opening a folder is not proof that every JSON file there belongs to the
// model. Each object names itself. Pictures and sound are named by the
// layer and sound collections. Keep unrelated neighbours out of the journal.
function projectMembers(files: Iterable<readonly [string, Uint8Array]>): Set<string> {
  const members = new Set<string>();
  const types: Record<string, string[]> = { meshes: ["artMesh"], deformers: ["warp", "rotation"], expressions: ["expression"], motions: ["motion"] };
  const collections: Record<string, string> = { "parameters.json": "parameters", "parts.json": "parts", "layers.json": "layers", "glues.json": "glues",
    "physics.json": "settings", "motionsync.json": "settings", "sounds.json": "sounds" };
  for (const [path, bytes] of files) {
    if (!isProjectFile(path) || path.startsWith("assets/") || path === MANIFEST) continue;
    let value;
    try { value = JSON.parse(new TextDecoder().decode(bytes)); } catch { continue; }
    const dir = path.split("/")[0]!;
    if (types[dir]?.includes(value?.kind) && typeof value.uid === "string" && path === dir + "/" + value.uid + ".json") members.add(path);
    const collection = collections[path];
    if (!collection || !Array.isArray(value?.[collection])) continue;
    members.add(path);
    if (collection !== "layers" && collection !== "sounds") continue;
    for (const item of value[collection]) {
      if (typeof item?.asset === "string" && /^[a-f0-9]{64}$/.test(item.asset))
        members.add("assets/sha256-" + item.asset + (collection === "sounds" ? ".wav" : ".png"));
    }
  }
  return members;
}

function revision(hashes: Map<string, string>): Promise<string> {
  const entries = [...hashes].sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1);
  return hashOf(new TextEncoder().encode(JSON.stringify(entries)));
}

export interface MossDesktopOptions {
  files: FilesLike;
  channel: PanelChannel;
  /** Gets the person's press the picker needs (ask.tsx): the panel's own question. Without it the picker is asked for at once. */
  press?: PressFor;
  /** Something about the folder that the person is told, beside the editor. */
  onNote?(text: string): void;
  /** Hears the editor's unsaved-work flag (the panel may show it). */
  onDirty?(state: { dirty: boolean; name: string; key: string }): void;
}

export class MossDesktop implements DesktopApi {
  private readonly observed = new Map<string, Observation>();
  private readonly openingHashes = new Map<string, Map<string, string>>();
  private readonly opened = new Map<string, string>();
  private readonly tokens = new Map<string, string>();
  private readonly labels = new Map<string, string>();
  /** Per folder: the files its last open read, and the files the last save here wrote. */
  private readonly seen = new Map<string, Set<string>>();
  private readonly wrote = new Map<string, Set<string>>();
  /** Per folder: the interrupted save it held when it was opened or picked here, by its hash, and whether it could be finished. */
  private readonly cut = new Map<string, { id: string; why?: string }>();
  private artListener: ((path: string) => void) | undefined;
  private stopWatch: (() => void) | undefined;
  private saveAndClose: (() => void) | undefined;
  /** The folder of the project the editor has open (its label), when it has one: where an agent's exports go. */
  project: string | undefined;

  constructor(private readonly o: MossDesktopOptions) {}

  // ---- labels and grants -------------------------------------------------------------------------------------------

  private labelFor(name: string, token: string): string {
    const known = this.labels.get(token);
    if (known !== undefined) return known;
    let label = name === "" ? "folder" : name;
    if (this.tokens.has(label) && this.tokens.get(label) !== token) label = `${label} (${token.replace(/^grant:/, "").slice(0, 4)})`;
    this.tokens.set(label, token);
    this.labels.set(token, label);
    return label;
  }

  private tokenOf(dir: string): string {
    const token = this.tokens.get(dir);
    if (token === undefined) throw new ProjectIssue(kitText("moss.kit.mochi.notShared", { name: dir }));
    return token;
  }

  /** One of MOSS's pickers, opened by the person's press on the panel's question. */
  private async picked(ask: Ask, go: () => Promise<FilePickResult>): Promise<FilePickResult> {
    return (this.o.press === undefined ? await go() : await this.o.press(ask, go)) ?? { cancelled: true };
  }

  private async askFolder(text: string, forWriting = false): Promise<{ token: string; label: string; name: string } | null> {
    const r = await this.picked({ text, button: kitText("moss.kit.mochi.chooseFolder") }, () => this.o.files.pickFolder(forWriting ? { forWriting: true } : undefined));
    if ("cancelled" in r) return null;
    const grant = r.grants[0];
    if (grant === undefined || grant.kind !== "folder") return null;
    return { token: grant.token, label: this.labelFor(grant.name, grant.token), name: grant.name };
  }

  /** The folder a project is saved in, as the person picks it. One that holds a project already is written over only when they say so. */
  private async askProjectFolder(): Promise<{ token: string; label: string } | null> {
    const picked = await this.askFolder(kitText(WHERE.project), true);
    if (picked === null || this.opened.has(picked.token)) return picked;
    const { token } = picked;
    const before = await this.observation(token, picked.label);
    if (this.observed.get(token)?.linked) throw linked(this.observed.get(token)!.linked!);
    const cut = await this.journalAt(token).catch(e => { throw e instanceof ProjectIssue ? e : cannotWrite(JOURNAL); });
    const there = await this.current(token).catch(() => { throw cannotWrite(picked.label); });
    if (cut) there.set(JOURNAL, cut);
    if (before !== await this.observation(token, picked.label)) throw new ProjectIssue(kitText("moss.kit.mochi.reopen"));
    if (cut || there.has(MANIFEST)) {
      const text = kitText("moss.kit.mochi.taken", { name: picked.name });
      if (this.o.press === undefined) throw new Error(text);
      if ((await this.o.press({ text, button: kitText("moss.kit.mochi.replace"), careful: true }, async () => true)) !== true) return null;
      if (cut) {
        const whole = await finished([...there], cut);
        if (!("files" in whole)) throw new ProjectIssue(kitText("moss.kit.mochi.otherSave"));
        this.cut.set(token, { id: await hashOf(cut) });
      }
      this.wrote.set(token, projectMembers(there));
    }
    const hashes = await memberHashes(there);
    this.openingHashes.set(token, hashes);
    this.opened.set(token, await revision(hashes));
    return picked;
  }

  // ---- reading -----------------------------------------------------------------------------------------------------

  private async readOne(path: string, size: number): Promise<Uint8Array> {
    if (size <= WHOLE_READ) {
      const bytes = await this.o.files.readBytes(path);
      if (bytes.length !== size) throw new ProjectIssue(kitText("moss.kit.mochi.changed", { name: baseName(path) }));
      return bytes;
    }
    const out = new Uint8Array(size);
    for (let at = 0; at < size; at += READ_PART) {
      const part = await this.o.files.readBytes(path, { offset: at, length: Math.min(READ_PART, size - at) });
      if (part.length !== Math.min(READ_PART, size - at)) throw new ProjectIssue(kitText("moss.kit.mochi.changed", { name: baseName(path) }));
      out.set(part, at);
    }
    return out;
  }

  /** The record of an interrupted save in a project's folder. */
  private async journalAt(token: string): Promise<Uint8Array | undefined> {
    const st = await this.o.files.stat(`${token}/${JOURNAL}`);
    if (st === null) return undefined;
    // A streamed record describes many individually capped project members.
    if (st.size > CAPS.project.maxTotalBytes) throw tooLarge(JOURNAL, mib(st.size), mib(CAPS.project.maxTotalBytes));
    return this.readOne(`${token}/${JOURNAL}`, st.size);
  }

  /** Every file of a folder by its path inside it, within `caps`: counted and summed from the listing before any is read. */
  async readFolder(token: string, caps: FolderCaps): Promise<Files> {
    const found: { rel: string; size: number }[] = [];
    const dirs: string[] = [""];
    const left: string[] = [];
    while (dirs.length > 0) {
      const dir = dirs.pop()!;
      const entries: FileStat[] = await this.o.files.list(dir === "" ? token : `${token}/${dir}`);
      for (let e of entries) {
        const rel = memberName(join(dir, baseName(e.path)), caps === CAPS.project && !!this.observed.get(token)?.fold);
        if (caps === CAPS.project && e.type === "symlink" && (objectFolders.includes(rel) || isOwnFile(rel))) {
          // A link may only be read through the grant. An unreachable link
          // prevents opening a partial model. Never traverse nested link trees.
          const resolved = await this.o.files.stat(e.path).catch(() => null);
          if (!resolved || (objectFolders.includes(rel) ? resolved.type !== "dir" : resolved.type !== "file")) throw linked(rel);
          e = resolved;
        }
        if (e.type === "dir") dirs.push(rel);
        // An interrupted save's record is read by itself, whatever its size (`load`).
        else if (e.type !== "file" || (caps === CAPS.project && isSaveFile(rel))) continue;
        else if (caps !== CAPS.project || isProjectFile(rel) || e.size <= OTHER_FILE_MAX) found.push({ rel, size: e.size });
        else left.push(rel);
        if (found.length > caps.maxEntries) throw tooLarge(kitText("moss.kit.mochi.folderTotal"), kitText("moss.kit.mochi.fileCount", { count: found.length }), kitText("moss.kit.mochi.fileCount", { count: caps.maxEntries }));
      }
    }
    let total = 0;
    for (const f of found) {
      if (f.size > caps.maxEntryBytes) throw tooLarge(f.rel, mib(f.size), mib(caps.maxEntryBytes));
      total += f.size;
    }
    if (total > caps.maxTotalBytes) throw tooLarge(kitText("moss.kit.mochi.folderTotal"), mib(total), mib(caps.maxTotalBytes));
    const out: Files = [];
    for (const f of found) out.push([f.rel, await this.readOne(`${token}/${f.rel}`, f.size)]);

    if (left.length > 0) this.o.onNote?.(kitText(left.length > 5 ? "moss.kit.mochi.leftMany" : "moss.kit.mochi.left", { names: left.slice(0, 5).join(", "), n: left.length - 5, size: mib(OTHER_FILE_MAX) }));
    return out;
  }

  private async observation(token: string, label: string, writing = false): Promise<string> {
    const view = await this.o.channel.request<Observation | null>("projectStamp", { token, writing }, { timeoutMs: WRITE_MS })
      .catch(() => { throw new ProjectIssue(kitText("moss.kit.mochi.cannotRead", { name: label })); });
    if (view === null) throw new ProjectIssue(kitText("moss.kit.mochi.locked", { name: label }));
    this.observed.set(token, view);
    if (view.linked) {
      if (writing) throw linked(view.linked);
      this.o.onNote?.(linked(view.linked).message);
    }
    if ((writing || view.stamp === "") && view.unsupported) throw new ProjectIssue(kitText("moss.kit.mochi.unsupportedSave"));
    return view.stamp;
  }

  private async load(token: string, label: string, name: string, caps: FolderCaps): Promise<{ dir: string; name: string; files: Files }> {
    if (caps !== CAPS.project) return { dir: label, name, files: await this.readFolder(token, caps) };
    for (let attempt = 0; attempt < 2; attempt++) {
      const before = await this.observation(token, label);
      try {
        const files = await this.readFolder(token, caps), cut = await this.journalAt(token);
        if (before !== await this.observation(token, label)) continue;
        const hashes = await memberHashes(files);
        if (cut) hashes.set(JOURNAL, await hashOf(cut));
        this.openingHashes.set(token, hashes);
        this.opened.set(token, await revision(hashes));
        this.seen.set(token, projectMembers(files));
        this.wrote.delete(token);
        return this.recover(token, label, name, files, cut);
      } catch (e) {
        if (before === await this.observation(token, label)) throw e;
      }
    }
    throw new ProjectIssue(kitText("moss.kit.mochi.reopen"));
  }

  private async recover(token: string, label: string, name: string, files: Files, cut?: Uint8Array) {
    this.cut.delete(token);
    if (cut === undefined) return { dir: label, name, files };
    // A save here was cut short: it is finished in what the editor gets, and in the folder by the next save.
    const whole = await finished(files, cut);
    if ("files" in whole) {
      this.cut.set(token, { id: await hashOf(cut) });
      // What that save took out of the project goes with the next one here, a file at the folder's top too.
      this.wrote.set(token, new Set([...(this.wrote.get(token) ?? []), ...whole.removed]));
      this.o.onNote?.(kitText("moss.kit.mochi.finished"));
      if (whole.kept.length) this.o.onNote?.(kitText("moss.kit.mochi.keptChanges", { names: whole.kept.join(", ") }));
      return { dir: label, name, files: whole.files };
    }
    if ("missing" in whole) {
      const error = new ProjectIssue(kitText("moss.kit.mochi.missingAsset", { name: whole.missing }));
      if (!whole.previous || !this.o.press || this.observed.get(token)?.linked) throw error;
      const before = this.opened.get(token), journalHash = await hashOf(cut);
      const accepted = await this.o.press({
        text: kitText("moss.kit.mochi.lastSavedQuestion", { name: whole.missing }),
        button: kitText("moss.kit.mochi.openLastSaved"), careful: true,
      }, async () => true);
      if (accepted !== true) throw error;
      await this.locked(token, label, async () => {
        const disk = await this.current(token), marker = await this.journalAt(token);
        if (!marker || await hashOf(marker) !== journalHash) throw changed(JOURNAL);
        disk.set(JOURNAL, marker);
        if (await revision(await memberHashes(disk)) !== before) throw changed(label);
        await this.sendMember("preserveJournal", join(token, JOURNAL), { journalHash });
      });
      return this.load(token, label, name, CAPS.project);
    }
    const why = "changed" in whole ? kitText("moss.kit.mochi.cutChanged", { name: whole.changed }) : kitText("moss.kit.mochi.cutDamaged");
    this.cut.set(token, { id: await hashOf(cut), why });
    this.o.onNote?.(why);
    return { dir: label, name, files };
  }

  async openProject(): Promise<{ dir: string; name: string; files: Files } | null> {
    const picked = await this.askFolder(kitText("moss.kit.mochi.openWhich"), true);
    if (picked === null) return null;
    const r = await this.load(picked.token, picked.label, picked.name, CAPS.project).catch((e) => {
      if (e instanceof ProjectIssue) throw e;
      throw new ProjectIssue(kitText("moss.kit.mochi.cannotRead", { name: picked.name }));
    });
    this.project = picked.label;
    await this.remember(picked.label, picked.token);
    return r;
  }

  async openRecent(dir: string): Promise<{ dir: string; name: string; files: Files }> {
    if (!this.tokens.has(dir)) await this.recent();
    const token = this.tokenOf(dir);
    try {
      const r = await this.load(token, dir, dir, CAPS.project);
      this.project = dir;
      return r;
    } catch (err) {
      if (err instanceof ProjectIssue) throw err;
      throw new ProjectIssue(kitText("moss.kit.mochi.notShared", { name: dir }));
    }
  }

  async pickModel(): Promise<{ dir: string; name: string; files: Files } | null> {
    const picked = await this.askFolder(kitText("moss.kit.mochi.importWhich"));
    return picked === null ? null : this.load(picked.token, picked.label, picked.name, CAPS.model);
  }

  // ---- saving ------------------------------------------------------------------------------------------------------

  /** Writes one file inside a grant; a large one goes to the host half through the channel. So does a `whole` one: there a file is the old
   *  one or the whole new one, while the files API's own `write` empties a file before it fills it. */
  private async sendMember(method: string, path: string, args: Record<string, unknown>, bytes?: Uint8Array) {
    const name = path.slice(path.indexOf("/") + 1);
    const result = await this.o.channel.request<{ ok: boolean; code?: string; words?: string }>(method, { ...args, path },
      { ...(bytes ? { bytes } : {}), timeoutMs: WRITE_MS }).catch(() => { throw cannotWrite(name); });
    if (result?.words) throw new ProjectIssue(saidWords(result.words));
    if (result?.code === "conflict") throw changed(name);
    if (!result?.ok) throw cannotWrite(name);
  }

  private async writeFile(path: string, given: Uint8Array, whole = false, expectedHash: string | null = null): Promise<void> {
    // The editor runs in a frame of its own, whose arrays are not this page's kind: the files API and the channel take only those.
    const bytes = given instanceof Uint8Array ? given : new Uint8Array(given as ArrayLike<number>);
    if (!whole && bytes.length <= WRITE_ONE) return this.o.files.write(path, bytes, { createDirs: true });
    if (whole && bytes.length > 64 * MiB) {
      for (let offset = 0; offset < bytes.length; offset += PIECE) {
        await this.sendMember("projectPart", path, { offset, expectedHash, last: offset + PIECE >= bytes.length }, bytes.subarray(offset, offset + PIECE));
      }
      return;
    }
    if (whole) return this.sendMember("writeFile", path, { project: true, expectedHash }, bytes);
    await this.o.channel.request("writeFile", { path, project: whole }, { bytes, timeoutMs: WRITE_MS });
  }

  /** Read every managed member under the writer lock. A listing failure
   * must not be interpreted as a folder whose members have disappeared. */
  private async current(token: string): Promise<Members> {
    const out: Members = new Map();
    const dirs = [""];
    let total = 0;
    while (dirs.length) {
      const dir = dirs.pop()!;
      for (const e of await this.o.files.list(dir ? join(token, dir) : token)) {
        const rel = memberName(join(dir, baseName(e.path)), !!this.observed.get(token)?.fold);
        if (e.type === "dir" && ["assets", "meshes", "deformers", "expressions", "motions"].includes(rel)) dirs.push(rel);
        if (e.type !== "file" || !isOwnFile(rel)) continue;
        total += e.size;
        if (e.size > CAPS.project.maxEntryBytes || total > CAPS.project.maxTotalBytes || out.size >= CAPS.project.maxEntries)
          throw new ProjectIssue(kitText("moss.kit.mochi.reopen"));
        out.set(rel, await this.readOne(join(token, rel), e.size));
      }
    }
    return out;
  }

  /** A save names every removal and its previous hash in the journal. Only
   * objects and media identified on open, recorded removals and members
   * previously written here may go. A fresh pick alone owns no files. */
  async saveProject(dir: string | null, _name: string, files: Files, key: string): Promise<{ dir: string; name: string } | null> {
    for (const [p] of files) if (!isProjectFile(p)) throw new ProjectIssue(kitText("moss.kit.mochi.invalidMember", { name: p }));
    let token: string;
    let label: string;
    // A folder this panel doesn't hold (a recovered copy of a project whose folder isn't known any more) is asked for.
    if (dir === null || !this.tokens.has(dir)) {
      const picked = await this.askProjectFolder();
      if (picked === null) return null;
      ({ token, label } = picked);
    } else {
      token = this.tokenOf(dir);
      label = dir;
    }
    if (!files.some(([p]) => p === MANIFEST) || new Set(files.map(([p]) => p)).size !== files.length) throw new ProjectIssue(kitText("moss.kit.mochi.invalidSave"));
    const caps = CAPS.project;
    if (files.length > caps.maxEntries || files.some(([, b]) => b.length > caps.maxEntryBytes) ||
        files.reduce((total, [, b]) => total + b.length, 0) > caps.maxTotalBytes)
      throw new ProjectIssue(kitText("moss.kit.mochi.largeRecord"));
    await this.locked(token, label, () => this.publish(token, files));
    this.project = label;
    await this.remember(label, token);
    await this.clearAutosave(key).catch(() => {});
    return { dir: label, name: label };
  }

  private async locked(token: string, label: string, action: () => Promise<void>): Promise<void> {
    const previous = this.observed.get(token);
    if (previous?.linked) throw linked(previous.linked);
    if (previous?.unsupported) throw new ProjectIssue(kitText("moss.kit.mochi.unsupportedSave"));
    const busy = kitText("moss.kit.mochi.locked", { name: label });
    const held = await this.o.channel.request<boolean | "readOnly" | "unsupported">("beginSave", { token }, { timeoutMs: WRITE_MS }).catch(() => { throw cannotWrite(label); });
    if (held === "unsupported") throw new ProjectIssue(kitText("moss.kit.mochi.unsupportedSave"));
    if (held === "readOnly") throw new ProjectIssue(kitText("moss.kit.mochi.readOnly", { name: label }));
    if (held !== true) throw new ProjectIssue(busy);
    try {
      await this.observation(token, label, true);
      await action();
    } catch (e) {
      if (e instanceof ProjectIssue) throw e;
      throw cannotWrite(label);
    } finally {
      await this.o.channel.request("endSave", { token }, { timeoutMs: WRITE_MS }).catch(() => { throw new ProjectIssue(kitText("moss.kit.mochi.notReleased", { name: label })); });
    }
  }

  private async publish(token: string, files: Files): Promise<void> {
    const pending = await this.journalAt(token), known = this.cut.get(token);
    if (known?.why) throw new ProjectIssue(known.why);
    if (pending !== undefined && known?.id !== await hashOf(pending)) throw new ProjectIssue(kitText("moss.kit.mochi.otherSave"));
    const disk = await this.current(token);
    if (pending) disk.set(JOURNAL, pending);
    const hashes = await memberHashes(disk);
    if (await revision(hashes) !== this.opened.get(token)) {
      const was = this.openingHashes.get(token);
      if (was) for (const name of new Set([...hashes.keys(), ...was.keys()])) if (hashes.get(name) !== was.get(name)) throw changed(name);
      throw new ProjectIssue(kitText("moss.kit.mochi.reopen"));
    }
    const keep = new Set(files.map(([p]) => p));
    const seen = this.seen.get(token) ?? new Set<string>();
    const wrote = this.wrote.get(token) ?? new Set<string>();
    const gone = [...disk.keys()].filter((p) => isOwnFile(p) && (wrote.has(p) || (p.includes("/") && seen.has(p))) && !keep.has(p));
    const texts = files.filter(([p]) => !p.startsWith("assets/")).map(([p, b]) => [p, b instanceof Uint8Array ? b : new Uint8Array(b as ArrayLike<number>)] as const);
    const assets: [string, Uint8Array, string][] = [];
    const planned = new Map(hashes);
    for (const [path, data] of files) {
      if (!path.startsWith("assets/")) continue;
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayLike<number>);
      const hash = await hashOf(bytes);
      if (hashes.has(path)) {
        if (hashes.get(path) !== hash) throw changed(path);
        continue;
      }
      assets.push([path, bytes, hash]);
      planned.set(path, hash);
    }
    const journal = await journalOf(texts, gone, planned);
    // A hand edit need not take the editors' lock. Check the actual target
    // again just before replacing or removing it, including the record.
    const check = async (path: string) => {
      const ref = join(token, path), st = await this.o.files.stat(ref);
      const expected = hashes.get(path);
      if (st === null && expected === undefined) return;
      if (st?.type === "file" && expected !== undefined &&
          st.size <= (path === JOURNAL ? CAPS.project.maxTotalBytes : CAPS.project.maxEntryBytes) &&
          await hashOf(await this.readOne(ref, st.size)) === expected) return;
      throw changed(path);
    };
    const remove = async (path: string) => {
      await this.sendMember("removeProjectFile", join(token, path), { journalHash: hashes.get(JOURNAL) });
      hashes.delete(path);
    };
    // Update the expected revision after each successful step. A retry in this
    // panel may finish its own partial publication, never a later writer's.
    try {
      for (const [path, bytes, hash] of assets) {
        await check(path);
        await this.writeFile(join(token, path), bytes, true);
        hashes.set(path, hash);
      }
      if (journal.changes.length) {
        const id = await hashOf(journal.bytes);
        await check(JOURNAL);
        await this.writeFile(join(token, JOURNAL), journal.bytes, true, hashes.get(JOURNAL) ?? null);
        this.cut.set(token, { id });
        hashes.set(JOURNAL, id);
      }
      if (pending || journal.changes.length) {
        try {
          for (const c of journal.changes) {
            await check(c.path);
            if (c.text === null) await remove(c.path);
            else {
              await this.writeFile(join(token, c.path), new TextEncoder().encode(c.text), true, c.oldHash);
              hashes.set(c.path, c.newHash!);
            }
          }
          await check(JOURNAL);
          await remove(JOURNAL);
        } catch (err) {
          throw new ProjectIssue(kitText("moss.kit.mochi.unfinished", { why: err instanceof ProjectIssue ? err.message : cannotWrite(JOURNAL).message }));
        }
      }
      this.cut.delete(token);
      this.wrote.set(token, keep);
      this.seen.set(token, keep);
    } finally {
      this.openingHashes.set(token, hashes);
      this.opened.set(token, await revision(hashes));
    }
  }

  // ---- art, physics, exports ---------------------------------------------------------------------------------------

  async pickArt(): Promise<{ path: string; name: string; bytes: Uint8Array; mtime: number } | null> {
    const r = await this.picked({ text: kitText("moss.kit.mochi.artWhich"), button: kitText("moss.kit.mochi.chooseFile") }, () => this.o.files.pickOpen({ filters: ART }));
    if ("cancelled" in r) return null;
    const grant = r.grants[0];
    if (grant === undefined) return null;
    const read = await this.readArt(grant.token);
    return { path: grant.token, name: grant.name, bytes: read.bytes, mtime: read.mtime };
  }

  async readArt(path: string): Promise<{ bytes: Uint8Array; mtime: number; size: number }> {
    const st = await this.o.files.stat(path);
    if (st === null) throw new Error("That art file is no longer there.");
    if (st.size > CAPS.fileBytes) throw tooLarge(baseName(path), mib(st.size), mib(CAPS.fileBytes));
    return { bytes: await this.readOne(path, st.size), mtime: st.modifiedAt, size: st.size };
  }

  async watchArt(path: string): Promise<boolean> {
    await this.unwatchArt();
    try {
      this.stopWatch = await this.o.files.watch(path, (event) => {
        if (event.type === "changed" || event.type === "resync") this.artListener?.(path);
      });
      return true;
    } catch {
      return false;
    }
  }

  async unwatchArt(): Promise<boolean> {
    const stop = this.stopWatch;
    this.stopWatch = undefined;
    stop?.();
    return stop !== undefined;
  }

  onArtChanged(fn: (path: string) => void): void {
    this.artListener = fn;
  }

  async pickPhysics(): Promise<{ path: string; name: string; text: string } | null> {
    const r = await this.picked({ text: kitText("moss.kit.mochi.physicsWhich"), button: kitText("moss.kit.mochi.chooseFile") }, () => this.o.files.pickOpen({ filters: PHYSICS }));
    if ("cancelled" in r) return null;
    const grant = r.grants[0];
    if (grant === undefined) return null;
    const st = await this.o.files.stat(grant.token);
    // A physics file is a file from others: Mochi Maker's cap for one is its model files' (64 MiB).
    if (st !== null && st.size > CAPS.model.maxEntryBytes) throw tooLarge(grant.name, mib(st.size), mib(CAPS.model.maxEntryBytes));
    return { path: grant.token, name: grant.name, text: await this.o.files.readText(grant.token) };
  }

  /** Where the next export goes without asking: a folder inside the open project's folder (an agent's export), or nothing. */
  exportInto: string | undefined;
  /** What the last export wrote, for the tool that asked for it. */
  lastExport: { dir: string; files: string[] } | undefined;

  async pickFolder(use: "project" | "export"): Promise<string | null> {
    // A tool's export has its place already (`exportInto`): nobody is asked.
    if (use === "export" && this.exportInto !== undefined) return this.exportInto;
    return (use === "project" ? await this.askProjectFolder() : await this.askFolder(kitText(WHERE.export), true))?.label ?? null;
  }

  async exportToFolder(files: Files, picked?: string): Promise<{ dir: string } | null> {
    for (const [p] of files) if (!isRelativeInside(p)) throw new Error(`${p} is not a relative path inside the folder.`);
    let token: string;
    let prefix = "";
    let dir: string;
    if (this.exportInto !== undefined) {
      if (this.project === undefined) throw new Error("Save the project to a folder first (File › Save): an export goes into a folder inside it.");
      if (!isRelativeInside(this.exportInto)) throw new Error(`${this.exportInto} is not a relative folder inside the project.`);
      token = this.tokenOf(this.project);
      prefix = `${this.exportInto}/`;
      dir = `${this.project}/${this.exportInto}`;
    } else {
      const label = picked ?? (await this.pickFolder("export"));
      if (label === null) return null;
      token = this.tokenOf(label);
      dir = label;
    }
    for (const [p, bytes] of files) await this.writeFile(`${token}/${prefix}${p}`, bytes);
    this.lastExport = { dir, files: files.map(([p]) => p) };
    return { dir };
  }

  // ---- recent projects and auto-saved copies, in the plugin's data folder -------------------------------------------

  private async remember(label: string, token: string): Promise<void> {
    await this.o.channel.request("recentAdd", { label, token }).catch(() => {});
  }

  async recent(): Promise<string[]> {
    const list = await this.o.channel.request<{ label: string; token: string }[]>("recentList");
    // A name this panel already uses for another folder stays that folder's: the open project is saved by its name.
    return list.map((e) => this.labelFor(e.label, e.token));
  }

  async autosave(key: string, name: string, dir: string | null, files: Files): Promise<unknown> {
    const token = dir === null ? undefined : this.tokens.get(dir);
    const { channel } = this.o, time = await channel.request<number>("autosaveBegin", { key });
    try {
      for (const [path, bytes] of files) {
        for (let at = 0; at === 0 || at < bytes.length; at += PIECE) await channel.request("autosavePart", { key, time, path, at }, { bytes: bytes.subarray(at, at + PIECE) });
      }
      return await channel.request("autosaveEnd", { key, name, dir, ...(token && this.opened.has(token) ? { baseline: this.opened.get(token) } : {}), ...(token !== undefined ? { token } : {}), time, files: files.map(([path, bytes]) => [path, bytes.length]) });
    } catch (err) {
      await channel.request("autosaveDrop", { key, time }).catch(() => {});
      throw err;
    }
  }

  async recovery(): Promise<{ key: string; name: string; dir: string | null; time: number }[]> {
    const kept = await this.o.channel.request<{ key: string; name: string; dir: string | null; token?: string; baseline?: string; time: number }[]>("autosaveLatest");
    // A copy goes back to its own folder; where that isn't known, a Save asks for one.
    return kept.map(({ token, baseline, ...m }) => {
      if (m.dir === null || !token || !baseline) return { ...m, dir: null };
      if (!this.opened.has(token)) this.opened.set(token, baseline);
      return { ...m, dir: this.opened.get(token) === baseline ? this.labelFor(m.dir, token) : null };
    });
  }

  async readAutosave(key: string, time: number): Promise<Files> {
    const { channel } = this.o, out: Files = [];
    for (const [path, size] of await channel.request<[string, number][]>("autosaveFiles", { key, time })) {
      const bytes = new Uint8Array(size);
      for (let at = 0; at < size; ) {
        const part = fromBase64(await channel.request<string>("autosaveRead", { key, time, path, at, length: Math.min(PIECE, size - at) }));
        if (part.length === 0) throw new ProjectIssue(kitText("moss.kit.mochi.changed", { name: baseName(path) }));
        bytes.set(part, at);
        at += part.length;
      }
      out.push([path, bytes]);
    }
    return out;
  }

  async clearAutosave(key: string): Promise<void> {
    await this.o.channel.request("autosaveClear", { key });
  }

  // ---- the rest ----------------------------------------------------------------------------------------------------

  async info(): Promise<{ version: string; platform: string; autosaveFolder: string; keep: number }> {
    return { version: "moss", platform: "moss", autosaveFolder: "", keep: KEEP };
  }

  /** MOSS drives the editor through `window.mochi` in its own page: no bridge, port, pairing or token. */
  async bridge(): Promise<{ error: string }> {
    return { error: "MOSS works with this editor directly; no outside connection is made." };
  }

  async setDirty(dirty: boolean, name: string, key: string): Promise<void> {
    this.o.onDirty?.({ dirty, name, key });
  }

  onSaveAndClose(fn: () => void): void {
    this.saveAndClose = fn;
  }

  /** The panel asks the editor to save when its tab is closed with unsaved work (the editor's own Save, then it closes). */
  requestSaveAndClose(): boolean {
    this.saveAndClose?.();
    return this.saveAndClose !== undefined;
  }

  async closeWindow(): Promise<void> {}
}
