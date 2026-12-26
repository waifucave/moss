// The Photo library panel's state and actions, apart from how it is drawn: the editor's download (fetched only on the person's press
// of "Get the editor"), its start, the photos added and exported, and the library's own backup. The library lives in the editor's
// browser storage, which MOSS's panel frames do not keep between runs of the app; so the plugin keeps a backup in its own data folder
// (through the host half) and brings the library back from it.
//
// Two places carry that, and nothing else touches the backup:
//   `changed()`     the one place that knows "the library changed" (the editor's `dirty` going from true to false): one write after a quiet time.
//   `restoreAtOpen` the one place that runs at open, before the first photo is shown: a library that was just made, and a backup that is
//                   kept, bring the backup back. No backup is written before it has finished well; after a failure none is written at all.
import type { Bundled } from "../../../vendor/craft/bundle";
import { pickRefused } from "../../../vendor/craft/save-key";
import { openChannel } from "@waifucave/moss-plugin-sdk/ui";
import type { Channel, FileGrant, PluginApi } from "@waifucave/moss-plugin-sdk";
import { baseName, extOf } from "../shared/apps";
import { BACKUP_DEBOUNCE_MS, BACKUP_PIECE, backupFailed, exportExists, exportFormat, HELD_NOTE, isAddable, LIBRARY, LIBRARY_EXPORTS, LIBRARY_OPENS, LIBRARY_RAW, looksLikeExport, lostText, madeText, magicOf, restoredSince, restoreFailed, type BackupInfo, type LibraryState } from "../shared/library";
import { CHANNEL, WHO_EVENT, type PanelState, type ToPanel } from "../shared/wire";
import { glueLoaderOf } from "./editor";
import { RestoreNotStarted, type LightLike } from "./light";

export interface LibraryView {
  /** "checking": the download's status has not answered yet (what the panel shows is the same as for a start, never the button). */
  fetched: PanelState["fetched"] | "checking" | "unbundled";
  got?: number;
  size: number;
  fetchError?: string;
  editor: LightLike["status"];
  editorError?: string;
  /** The editor is up and the library is the person's (a restore at open has finished): the first photo may be shown. */
  shown: boolean;
  library: LibraryState;
  /** The once-only sentence is on show now. */
  notice: boolean;
  note?: { text: string; error?: boolean };
  busy?: string;
  /** Files the editor's own window made that wait for a place: the panel asks ("12 photos are ready."), and they are kept until they are saved or
   *  the person says no. */
  made?: { text: string; many: boolean };
  /** MOSS ended while such files waited and nobody could be asked: said until the person has read it. */
  lost?: string;
}

type Api = Pick<PluginApi, "downloads" | "host" | "streams"> & { readonly files?: PluginApi["files"] };

export interface LibraryOptions {
  api: Api;
  editor: LightLike;
  bundle?: () => Promise<Bundled | undefined>;
  session?: string;
  doc?: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;
  pollMs?: number;
  reconnectMs?: number;
  /** The quiet time after the last change before the backup is written (tests shorten it). */
  debounceMs?: number;
  /** What survives the editor's reload inside this window (the once-only guard of a restore at open). */
  guard?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** How long a restore at open waits for the editor's reload before it says it didn't come (tests shorten it). */
  reloadWaitMs?: number;
  /** The pause before the editor's active library is read a second time after a failed read (tests shorten it). */
  readAgainMs?: number;
  now?: () => number;
  /** How long files the editor hands out by itself are gathered before the person is asked where they go. */
  gatherMs?: number;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 300);
export const GUARD_KEY = "photo-library:restore-at-open";
/** The restore at open was started but the editor's reload did not come in time: if it comes later the document after it is the restored one. */
class LateReload extends Error {}

/** The flag a restore leaves in the window's session storage: what kind of restore, and when it began (the editor's own clock). */
export const flagOf = (kind: "1" | "late" | "manual", at: number): string => `${kind}:${at}`;
const parseFlag = (raw: string | null): { kind: "1" | "late" | "manual"; at: number } | undefined => {
  const m = /^(1|late|manual):(\d+)$/.exec(raw ?? "");
  return m === null ? undefined : { kind: m[1] as "1" | "late" | "manual", at: Number(m[2]) };
};
const IMAGE_FILTER = { name: "Photos", extensions: [...LIBRARY_OPENS, ...LIBRARY_RAW] };

export class LibraryController {
  view: LibraryView;
  readonly #o: LibraryOptions;
  readonly #listeners = new Set<() => void>();
  #channel?: Channel;
  #session?: string;
  #disposed = false;
  #activeAt: number;
  #queue: Promise<unknown> = Promise.resolve();
  readonly #undo: (() => void)[] = [];
  #timer?: ReturnType<typeof setTimeout>;
  #wasDirty = false;
  #writing = false;
  #again = false;
  /** Writes of the backup are allowed once the restore at open has finished well (or had nothing to do). */
  #mayWrite = false;
  #restored?: Promise<void>;

  constructor(o: LibraryOptions) {
    this.#o = o;
    this.#session = o.session;
    this.#activeAt = (o.now ?? Date.now)();
    this.view = { fetched: "checking", size: LIBRARY.size, editor: o.editor.status, shown: false, library: { backup: "none" }, notice: false };
    this.#undo.push(o.editor.onChange(() => this.#fromEditor()));
    this.#undo.push(o.editor.onDirty((d) => this.#onDirty(d)));
    const files = o.editor.onFile?.((f) => this.#handedOut(f));
    if (files !== undefined) this.#undo.push(files);
    const doc = o.doc ?? (typeof document === "undefined" ? undefined : document);
    if (doc !== undefined) {
      const vis = () => {
        this.#push();
        if (!doc.hidden && this.#again) this.changed();
      };
      doc.addEventListener("visibilitychange", vis);
      this.#undo.push(() => doc.removeEventListener("visibilitychange", vis));
    }
    this.#undo.push(o.api.host.on(WHO_EVENT, (data, call) => {
      const d = data as { nonce?: unknown; app?: unknown } | null;
      if (this.#session === undefined || call?.session !== this.#session || d?.app !== LIBRARY.id || typeof d.nonce !== "string") return;
      void this.#channel?.send({ op: "mine", nonce: d.nonce }).catch(() => undefined);
    }));
  }

  subscribe(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  #serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(job, job);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  #update(patch: Partial<LibraryView>): void {
    this.view = { ...this.view, ...patch };
    for (const fn of [...this.#listeners]) fn();
    this.#push();
  }

  #lib(patch: Partial<LibraryState>): void {
    this.#update({ library: { ...this.view.library, ...patch } });
  }

  #fromEditor(): void {
    const e = this.#o.editor;
    this.#update({ editor: e.status, ...(e.error !== undefined ? { editorError: e.error } : {}) });
  }

  state(): PanelState {
    const v = this.view;
    const hidden = (this.#o.doc ?? (typeof document === "undefined" ? undefined : document))?.hidden ?? false;
    return {
      app: LIBRARY.id, ...(this.#session !== undefined ? { session: this.#session } : {}),
      fetched: v.fetched === "checking" ? "absent" : v.fetched === "unbundled" ? "failed" : v.fetched, ready: v.editor === "ready" && v.shown, hidden, dirty: false,
      activeAt: this.#activeAt, library: v.library,
    };
  }

  #push(): void {
    void this.#channel?.send({ op: "state", state: this.state() }).catch(() => undefined);
  }

  touched(): void {
    this.#activeAt = (this.#o.now ?? Date.now)();
    this.#push();
  }

  async init(): Promise<void> {
    void this.#connect();
    if (this.#o.bundle) {
      const build = await this.#o.bundle().catch(() => undefined);
      if (this.#disposed) return;
      if (!build) return this.#update({ fetched: "unbundled" });
      this.#update({ fetched: "ready" });
      void this.#start(build.base, build.load, build.files);
      return;
    }
    try {
      const s = await this.#o.api.downloads.status(LIBRARY.id);
      this.#update({ fetched: s.state, size: s.size || LIBRARY.size, ...(s.got !== undefined ? { got: s.got } : {}), ...(s.error !== undefined ? { fetchError: s.error } : {}) });
      if (s.state === "ready" && s.base !== undefined) void this.#start(s.base);
      else if (s.state === "fetching") void this.#follow();
    } catch (e) {
      this.#update({ fetched: "failed", fetchError: message(e) });
    }
  }

  getEditor(): Promise<void> {
    this.#update({ fetched: "fetching", got: 0, fetchError: undefined });
    const fetching = this.#o.api.downloads.fetch(LIBRARY.id);
    void this.#follow();
    return fetching.then(
      (r) => {
        this.#update({ fetched: "ready", got: this.view.size });
        void this.#start(r.base);
      },
      (e) => this.#update({ fetched: "failed", fetchError: message(e) }),
    );
  }

  async #follow(): Promise<void> {
    while (!this.#disposed && this.view.fetched === "fetching") {
      await new Promise((r) => setTimeout(r, this.#o.pollMs ?? 500));
      const s = await this.#o.api.downloads.status(LIBRARY.id).catch(() => undefined);
      if (s === undefined || this.view.fetched !== "fetching") continue;
      if (s.state === "fetching") this.#update({ got: s.got ?? 0 });
      else if (s.state === "failed") this.#update({ fetched: "failed", fetchError: s.error ?? "the download failed" });
      else if (s.state === "ready" && s.base !== undefined) {
        this.#update({ fetched: "ready", got: this.view.size });
        void this.#start(s.base);
      }
    }
  }

  async #start(base: string, bundledLoad?: Bundled["load"], files?: Bundled["files"]): Promise<void> {
    const load = bundledLoad ?? glueLoaderOf(this.#o.api, { id: LIBRARY.id } as never);
    await (load === undefined ? this.#o.editor.start(base) : this.#o.editor.start(base, load, files));
    if (this.#o.editor.status !== "ready") return;
    await this.restoreAtOpen();
    await this.#askLost();
  }

  async #connect(): Promise<void> {
    while (!this.#disposed && this.#channel === undefined) {
      try {
        await this.#o.api.host.call("hello", {});
        const ch = await openChannel(this.#o.api, CHANNEL, { app: LIBRARY.id, ...(this.#session !== undefined ? { session: this.#session } : {}) });
        if (this.#disposed) {
          void ch.close("the panel closed");
          return;
        }
        this.#channel = ch;
        ch.on((msg, bytes, reply) => this.#serve(msg as ToPanel, bytes, reply));
        ch.onClose(() => {
          if (this.#channel === ch) this.#channel = undefined;
          if (!this.#disposed) setTimeout(() => void this.#connect(), this.#o.reconnectMs ?? 2000);
        });
        this.#push();
        // (A new connection of the same panel: what waits in it isn't lost.)
        if (this.#made.length > 0) this.#tellWaiting();
        void this.#showNotice();
        return;
      } catch {
        await new Promise((r) => setTimeout(r, this.#o.reconnectMs ?? 2000));
      }
    }
  }

  /** The once-only sentence: shown the first time this panel is up on this computer, and marked as shown at that moment. */
  async #showNotice(): Promise<void> {
    const ch = this.#channel;
    if (ch === undefined) return;
    try {
      const seen = ((await ch.request({ op: "notice" })).msg as { seen?: unknown } | null)?.seen === true;
      if (seen || this.#disposed) return;
      this.#update({ notice: true });
      await ch.request({ op: "notice", mark: true });
    } catch {
      // Not marked: it is shown again next time, never lost.
    }
  }

  dismissNotice(): void {
    this.#update({ notice: false });
  }

  // ---- the backup: read at open, written after a change ----

  async #info(): Promise<{ held: boolean; backup?: BackupInfo }> {
    const ch = this.#channel;
    if (ch === undefined) return { held: false };
    const r = (await ch.request({ op: "backup-info" })).msg as { exists?: unknown; held?: unknown; bytes?: unknown; at?: unknown; photos?: unknown } | null;
    const held = r?.held === true;
    return r?.exists === true && typeof r.bytes === "number" ? { held, backup: { bytes: r.bytes, at: typeof r.at === "number" ? r.at : 0, ...(typeof r.photos === "number" ? { photos: r.photos } : {}) } } : { held };
  }

  /** The hold on the kept backup (kept by the host half, so it outlasts this panel and this run of the app). */
  async #hold(on: boolean): Promise<void> {
    await this.#channel?.request({ op: "backup-hold", on }).catch(() => undefined);
  }

  /** The editor answers only while its document shows: a frame opened hidden waits for it. */
  async #visible(): Promise<void> {
    const doc = this.#o.doc ?? (typeof document === "undefined" ? undefined : document);
    while (doc?.hidden === true && !this.#disposed) await new Promise((r) => setTimeout(r, 250));
  }

  async #waitChannel(ms = 20_000): Promise<Channel> {
    const until = Date.now() + ms;
    while (this.#channel === undefined && Date.now() < until && !this.#disposed) await new Promise((r) => setTimeout(r, 50));
    if (this.#channel === undefined) throw new Error("the panel isn't connected to the Creative plugin");
    return this.#channel;
  }

  async #readBackup(total: number): Promise<Uint8Array> {
    const ch = await this.#waitChannel();
    const out = new Uint8Array(total);
    let at = 0;
    while (at < total) {
      const got = (await ch.request({ op: "backup-read", offset: at, length: Math.min(BACKUP_PIECE, total - at) }, undefined, { timeoutMs: 60_000 })).bytes;
      if (got === undefined || got.length === 0) throw new Error(`the kept backup ended after ${at} of ${total} bytes`);
      out.set(got.subarray(0, Math.min(got.length, total - at)), at);
      at += got.length;
    }
    return out;
  }

  /** At open, before the first photo is shown: a library the editor just made, with a backup kept, is brought back from it. The editor's
   *  confirm() is answered here (nobody is asked: this only brings back the person's own library after a restart) and its file input is
   *  given the backup. Once only: the frame reloads after it, and a flag kept across the reload stops a second try. */
  restoreAtOpen(): Promise<void> {
    return (this.#restored ??= this.#restoreAtOpen());
  }

  async #restoreAtOpen(): Promise<void> {
    const guard = this.#o.guard ?? (typeof sessionStorage === "undefined" ? undefined : sessionStorage);
    let kept = false;
    try {
      await this.#waitChannel();
      await this.#visible();
      const info = await this.#info();
      const backup = info.backup;
      kept = backup !== undefined;
      // A hold with no backup behind it holds nothing.
      let held = info.held;
      if (held && backup === undefined) {
        await this.#hold(false);
        held = false;
      }
      if (backup !== undefined) this.#lib({ backup: held ? "held" : "saved", backupBytes: backup.bytes, backupAt: backup.at });
      const fresh = backup !== undefined && (await this.#o.editor.isNew());
      const flag = parseFlag(guard?.getItem(GUARD_KEY) ?? null);
      guard?.removeItem(GUARD_KEY);
      // "The restore took" is proved, never assumed from a library that isn't new: the editor's active library must be a restored one
      // (`library-restored-<ms>`) made at or after the moment the restore began.
      let proved = false;
      if (flag !== undefined) {
        // One failed read must not decide it: the active library is read once more after a short pause.
        let active = await this.#o.editor.activeLibrary().catch(() => undefined);
        if (active === undefined) {
          await new Promise((r) => setTimeout(r, this.#o.readAgainMs ?? 1_000));
          active = await this.#o.editor.activeLibrary().catch(() => undefined);
        }
        proved = restoredSince(active, flag.at);
      }
      if (flag !== undefined && flag.kind !== "manual" && !proved) {
        throw new Error(fresh ? "the editor still made a new library after the restore" : "the restore did not take: the editor's library is not the restored one");
      } else if (!proved && fresh && backup !== undefined) {
        // A library the editor just made, with a backup kept: it is brought back, whether or not an earlier try failed (a held backup is retried).
        this.#lib({ restore: "running" });
        this.#update({ busy: "Bringing your library back…" });
        const bytes = await this.#readBackup(backup.bytes);
        if (magicOf(bytes) !== "zip") throw new Error("the kept backup isn't a zip file");
        const began = (this.#o.now ?? Date.now)();
        guard?.setItem(GUARD_KEY, flagOf("1", began));
        await this.#o.editor.restore(bytes, { answerConfirm: true });
        // The editor reloads this frame; nothing goes on from here but the wait (longer for a bigger library).
        await new Promise((r) => setTimeout(r, this.#o.reloadWaitMs ?? 60_000 + Math.ceil(backup.bytes / 20_000_000) * 1_000));
        // A reload that comes after this finds the flag and is proved against it: the flag stays, and the hold with it until then.
        guard?.setItem(GUARD_KEY, flagOf("late", began));
        throw new LateReload("the editor did not reload after the restore in time");
      } else if (held && !proved) {
        // An earlier restore failed and this library is not the backed-up one: the hold stays until a restore is proved.
        throw new Error("an earlier restore did not work, and this library is not the one that was backed up");
      }
      // The library is the person's (or there is nothing to bring back): the hold, if any, ends here, and changes are backed up again.
      if (held) await this.#hold(false);
      this.#mayWrite = true;
      this.#lib({ restore: "none", ...(held ? { backup: "saved" as const } : {}) });
    } catch (e) {
      if (!(e instanceof LateReload)) guard?.removeItem(GUARD_KEY);
      const why = restoreFailed(message(e));
      // The backup is held only when there is one to keep (nothing is held over a file that isn't there).
      if (kept) await this.#hold(true);
      this.#lib({ restore: "failed", restoreError: why, backup: this.view.library.backup === "none" ? "none" : "held" });
      this.#update({ note: { text: `${why} ${HELD_NOTE}`, error: true } });
    } finally {
      this.#update({ busy: undefined, shown: true });
      await this.#photoCount();
    }
  }

  async #photoCount(): Promise<void> {
    try {
      this.#lib({ photos: (await this.#o.editor.photos(1)).total });
    } catch {
      // Unknown for now.
    }
  }

  #onDirty(dirty: boolean): void {
    // The edge that says the editor has written what it holds to its storage: the library changed, and is settled.
    if (this.#wasDirty && !dirty) this.changed();
    this.#wasDirty = dirty;
  }

  /** The library changed: one backup is written after a quiet time, however many changes came. */
  changed(): void {
    if (this.#disposed) return;
    void this.#photoCount();
    if (!this.#mayWrite) return;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.writeBackup();
    }, this.#o.debounceMs ?? BACKUP_DEBOUNCE_MS);
  }

  /** Makes the backup now and keeps it in the plugin's data folder, in pieces. A failure is said, never silent; the file there stays as it was. */
  async writeBackup(): Promise<void> {
    if (!this.#mayWrite || this.#disposed) return;
    const doc = this.#o.doc ?? (typeof document === "undefined" ? undefined : document);
    if (doc?.hidden === true) {
      this.#again = true;
      return;
    }
    if (this.#writing) {
      this.#again = true;
      return;
    }
    this.#writing = true;
    this.#again = false;
    const was = this.view.library;
    try {
      this.#lib({ backup: "writing", backupError: undefined });
      const bytes = await this.#serial(() => this.#o.editor.backup());
      const ch = await this.#waitChannel();
      await ch.request({ op: "backup-begin", total: bytes.length, ...(was.photos !== undefined ? { photos: was.photos } : {}) });
      for (let at = 0; at < bytes.length; at += BACKUP_PIECE) await ch.request({ op: "backup-piece", offset: at }, bytes.subarray(at, Math.min(at + BACKUP_PIECE, bytes.length)), { timeoutMs: 60_000 });
      await ch.request({ op: "backup-end" });
      this.#lib({ backup: "saved", backupBytes: bytes.length, backupAt: (this.#o.now ?? Date.now)() });
    } catch (e) {
      if (/already being written/.test(message(e))) {
        // Another panel is writing the backup: this one tries again after its quiet time, and says nothing failed.
        this.#lib({ backup: was.backup === "writing" ? "saved" : was.backup });
        this.#again = true;
      } else {
        const text = backupFailed(message(e));
        this.#lib({ backup: "failed", backupError: text });
        this.#update({ note: { text, error: true } });
      }
    } finally {
      this.#writing = false;
      if (this.#again) this.changed();
    }
  }

  // ---- what the host half asks (a bot's tools) ----

  async #serve(m: ToPanel, bytes: Uint8Array | undefined, reply: ((msg: unknown, bytes?: Uint8Array) => Promise<void>) & { fail?(t: string): Promise<void> } | undefined): Promise<void> {
    if (reply === undefined) return;
    const e = this.#o.editor;
    // An error thrown here is the channel's to answer: the tool is told it in plain words, not left to time out.
    {
      switch (m.op) {
        case "lib-add": {
          if (bytes === undefined) throw new Error("no photo came with the add");
          const row = await this.#serial(() => e.add(m.name, bytes));
          const total = (await e.photos(1)).total;
          this.#lib({ photos: total });
          return void (await reply({ photo: row, total }));
        }
        case "lib-call":
          return void (await reply({ result: await this.#serial(() => e.command(m.command, m.params ?? {})) }));
        case "lib-list":
          return void (await reply(await this.#serial(() => e.photos(m.limit))));
        case "lib-export": {
          const got = await this.#serial(() => e.exportPhoto(m.id, m.ext));
          return void (await reply({ name: `export.${m.ext}` }, got));
        }
        case "lib-backup": {
          const got = await this.#serial(() => e.backup());
          return void (await reply({ name: "library-backup.zip" }, got));
        }
        case "lib-restore": {
          if (bytes === undefined) throw new Error("no backup came with the restore");
          if (magicOf(bytes) !== "zip") throw new Error("that isn't a backup zip");
          const first = this.#waitingFirst();
          if (first !== undefined) throw new Error(first);
          await this.#restoreFrom(bytes, m.answer);
          return void (await reply({ started: true }));
        }
        default:
          return;
      }
    }
  }

  /** A restore the person asked for or a bot's (after its card): the same editor restore; the frame reloads after it. The editor's
   *  question answered no is no failure: nothing started, and the state is as it was. */
  async #restoreFrom(bytes: Uint8Array, answerConfirm: boolean): Promise<void> {
    const before = this.view.library.restore;
    this.#lib({ restore: "running" });
    const guard = this.#o.guard ?? (typeof sessionStorage === "undefined" ? undefined : sessionStorage);
    try {
      // Whether the restore really happened is for the document after the reload to say: this flag only tells it a restore was tried.
      guard?.setItem(GUARD_KEY, flagOf("manual", (this.#o.now ?? Date.now)()));
      await this.#o.editor.restore(bytes, { answerConfirm });
    } catch (e) {
      guard?.removeItem(GUARD_KEY);
      if (e instanceof RestoreNotStarted) this.#lib({ restore: before ?? "none" });
      else this.#lib({ restore: "failed", restoreError: restoreFailed(message(e)) });
      throw e;
    }
  }

  // ---- the person's own buttons ----

  /** Add photos…: the person picks (the pick first, inside their press); each is read through its media URL and added. */
  async addPhotos(): Promise<void> {
    const files = this.#o.api.files;
    if (files?.pickOpen === undefined || files.url === undefined) return this.#update({ note: { text: "Add photos… isn't available here.", error: true } });
    const picked = await files.pickOpen({ multiple: true, filters: [IMAGE_FILTER] });
    if ("cancelled" in picked) return;
    let added = 0;
    const problems: string[] = [];
    this.#update({ busy: "Adding photos…" });
    try {
      for (const g of picked.grants) {
        try {
          if (!isAddable(g.name).ok) throw new Error(`${g.name} isn't a photo format Photo library takes`);
          const res = await fetch(files.url(g.token));
          if (!res.ok) throw new Error(`reading ${g.name} failed (${res.status})`);
          const bytes = new Uint8Array(await res.arrayBuffer());
          await this.#serial(() => this.#o.editor.add(g.name, bytes));
          added++;
        } catch (e) {
          problems.push(message(e));
        }
      }
    } finally {
      await this.#photoCount();
      this.#update({ busy: undefined, note: { text: `${added === 0 ? "No photos added" : `Added ${added} photo${added === 1 ? "" : "s"}`}${problems.length > 0 ? `: ${problems.join("; ")}` : "."}`, ...(added === 0 && problems.length > 0 ? { error: true } : {}) } });
    }
  }

  /** Export…: the photo shown now goes to a NEW file the person names. Never over a file that exists. */
  async exportShown(): Promise<void> {
    const files = this.#o.api.files;
    const no = (text: string): void => this.#update({ note: { text, error: true } });
    if (files?.pickSave === undefined) return no("Export… isn't available here.");
    const active = await this.#o.editor.command("photo.inspect", {}).catch(() => undefined) as { id?: unknown; fileName?: unknown } | undefined;
    if (typeof active?.id !== "number") return no("There is no photo to export: open one in the library first.");
    const stem = baseName(typeof active.fileName === "string" && active.fileName !== "" ? active.fileName : "photo").replace(/\.[^.]*$/, "");
    let picked;
    try {
      picked = await files.pickSave({ suggestedName: `${stem}-export.jpg`, filters: [{ name: "Photo", extensions: [...LIBRARY_EXPORTS] }] });
    } catch (e) {
      return no(pickRefused(e, "Not exported yet: press Export… again to choose where."));
    }
    if ("cancelled" in picked) return;
    const g: FileGrant | undefined = picked.grants[0];
    if (g === undefined) return;
    const f = exportFormat(g.name);
    if ("refused" in f) return no(f.refused);
    try {
      this.#update({ busy: "Exporting…" });
      if (await this.#exists(g.token)) return no(exportExists(g.name));
      const bytes = await this.#serial(() => this.#o.editor.exportPhoto(active.id as number, f.ext));
      if (!looksLikeExport(f.ext, bytes)) throw new Error(`the editor's file isn't a .${f.ext} file, so nothing was written`);
      await this.#write(g.token, bytes);
      this.#update({ note: { text: `Exported ${g.name}.` } });
    } catch (e) {
      no(`Not exported: ${message(e)}`);
    } finally {
      this.#update({ busy: undefined });
    }
  }

  /** Made by the editor and not saved yet, in the order made. */
  #made: { name: string; bytes: Uint8Array }[] = [];
  #outTimer?: ReturnType<typeof setTimeout>;

  /** The editor's own window made files (an export with its options, a contact sheet), long after the press that asked for them: MOSS opens a picker
   *  only just after one. So the panel asks, and the press on its button (`saveMade`) opens it. */
  #handedOut(file: { name: string; bytes: Uint8Array }): void {
    this.#made.push(file);
    if (this.#outTimer !== undefined) clearTimeout(this.#outTimer);
    this.#outTimer = setTimeout(() => {
      this.#outTimer = undefined;
      if (!this.#disposed) this.#ask();
    }, this.#o.gatherMs ?? 400);
  }

  #ask(): void {
    const n = this.#made.length;
    this.#update({ made: n === 0 ? undefined : { text: madeText(this.#made.map((f) => f.name)), many: n > 1 } });
    this.#tellWaiting();
  }

  /** This panel, for the names that wait in it: a later one tells them from its own. */
  readonly #id = crypto.randomUUID();

  /** The names are kept by the host half: MOSS can end with no question asked (a logout on Linux, a crash), and the files end with it. */
  #tellWaiting(): void {
    void this.#channel?.request({ op: "made-waiting", id: this.#id, names: this.#made.map((f) => f.name) }).catch(() => undefined);
  }

  async #askLost(): Promise<void> {
    try {
      const names = ((await (await this.#waitChannel()).request({ op: "made-lost", id: this.#id })).msg as { names?: unknown } | null)?.names;
      if (Array.isArray(names) && names.length > 0 && !this.#disposed) this.#update({ lost: lostText(names.map(String)) });
    } catch {
      // It is still kept, and asked for again the next time the library opens.
    }
  }

  /** The person has read what wasn't saved. */
  lostRead(): void {
    this.#update({ lost: undefined });
    void this.#channel?.request({ op: "made-lost", id: this.#id, told: true }).catch(() => undefined);
  }

  /** The person's press on Save…: one file goes where they say, several into a folder they pick. What isn't written yet goes on waiting. */
  async saveMade(): Promise<void> {
    const files = this.#o.api.files;
    const made = [...this.#made], first = made[0];
    if (first === undefined || this.view.busy !== undefined) return;
    const no = (text: string): void => this.#update({ note: { text, error: true } });
    if (files?.pickSave === undefined || files.pickFolder === undefined) return no("Saving isn't available here.");
    let picked;
    try {
      picked = made.length === 1
        ? await files.pickSave({ suggestedName: first.name, filters: [{ name: "File", extensions: [extOf(first.name)] }] })
        : await files.pickFolder({ forWriting: true });
    } catch (e) {
      return no(pickRefused(e, "Not saved yet: press the button again to choose where."));
    }
    const g = "cancelled" in picked ? undefined : picked.grants[0];
    if (g === undefined) return;
    const what = made.length === 1 ? g.name : `${made.length} files`;
    let done = 0;
    try {
      this.#update({ busy: "Saving…" });
      const used = new Set<string>();
      for (const f of made) {
        const at = made.length === 1 ? g.token : `${g.token}/${await this.#freeName(g.token, baseName(f.name), used)}`;
        if (made.length === 1 && await this.#exists(at)) return no(exportExists(g.name));
        await this.#write(at, f.bytes);
        this.#made = this.#made.filter((x) => x !== f);
        done++;
      }
      this.#update({ note: { text: `Saved ${what}.` } });
    } catch (e) {
      no(done === 0 ? `Not saved: ${message(e)}` : `${done} of ${made.length} files saved, the rest not: ${message(e)}`);
    } finally {
      this.#update({ busy: undefined });
      this.#ask();
    }
  }

  /** A restore starts the library anew, and what waits here would go with it: why it can't be now. */
  #waitingFirst(): string | undefined {
    const n = this.#made.length;
    return n === 0 ? undefined : `${madeText(this.#made.map((f) => f.name))} Save ${n === 1 ? "it" : "them"} or press Don't save first.`;
  }

  /** The person said no: what was made is let go. */
  dropMade(): void {
    this.#made = [];
    this.#ask();
  }

  /** A name in the picked folder that nothing holds yet: "photo.jpg", else "photo 2.jpg". */
  async #freeName(folder: string, name: string, used: Set<string>): Promise<string> {
    const dot = name.lastIndexOf(".");
    const [stem, end] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let n = 1; n < 1000; n++) {
      const free = n === 1 ? name : `${stem} ${n}${end}`;
      if (used.has(free.toLowerCase()) || await this.#exists(`${folder}/${free}`)) continue;
      used.add(free.toLowerCase());
      return free;
    }
    throw new Error(`the folder is full of files named ${name}`);
  }

  /** Whether a picked file already holds something: an export and a backup go to a NEW file only (the picker's own question about
   *  replacing is the person's, but the library's files are never written over). */
  async #exists(token: string): Promise<boolean> {
    const stat = this.#o.api.files?.stat;
    if (stat === undefined) return false;
    const st = await stat.call(this.#o.api.files, token).catch(() => null);
    return st !== null && st.type === "file" && st.size > 0;
  }

  async #write(token: string, bytes: Uint8Array): Promise<void> {
    const ch = await this.#waitChannel(5_000);
    await ch.request({ op: "write", to: { kind: "grant", token } }, bytes, { timeoutMs: 40_000 });
  }

  /** Back up…: the library's backup to a file the person names (written through MOSS's files). */
  async backupTo(): Promise<void> {
    const files = this.#o.api.files;
    const no = (text: string): void => this.#update({ note: { text, error: true } });
    if (files?.pickSave === undefined) return no("Back up… isn't available here.");
    let picked;
    try {
      picked = await files.pickSave({ suggestedName: "photo-library-backup.zip", filters: [{ name: "Backup", extensions: ["zip"] }] });
    } catch (e) {
      return no(pickRefused(e, "Not backed up yet: press Back up… again to choose where."));
    }
    if ("cancelled" in picked || picked.grants[0] === undefined) return;
    const g = picked.grants[0];
    if (extOf(g.name) !== "zip") return no("A backup is a .zip file: choose a name ending in .zip");
    try {
      this.#update({ busy: "Backing up…" });
      if (await this.#exists(g.token)) return no(`${g.name} already exists: a backup is written to a new file. Choose another name.`);
      const bytes = await this.#serial(() => this.#o.editor.backup());
      await this.#write(g.token, bytes);
      this.#update({ note: { text: `Backed up to ${g.name}.` } });
    } catch (e) {
      no(`Not backed up: ${message(e)}`);
    } finally {
      this.#update({ busy: undefined });
    }
  }

  /** Restore…: the person picks a backup; the editor's own question (its confirm()) is asked of them, and only the file picker is fed. */
  async restorePicked(): Promise<void> {
    const files = this.#o.api.files;
    if (files?.pickOpen === undefined || files.url === undefined) return this.#update({ note: { text: "Restore… isn't available here.", error: true } });
    const first = this.#waitingFirst();
    if (first !== undefined) return this.#update({ note: { text: first, error: true } });
    const picked = await files.pickOpen({ filters: [{ name: "Backup", extensions: ["zip"] }] });
    if ("cancelled" in picked || picked.grants[0] === undefined) return;
    const g = picked.grants[0];
    try {
      this.#update({ busy: "Restoring…" });
      const res = await fetch(files.url(g.token));
      if (!res.ok) throw new Error(`reading ${g.name} failed (${res.status})`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (magicOf(bytes) !== "zip") throw new Error(`${g.name} isn't a backup zip`);
      await this.#restoreFrom(bytes, false);
    } catch (e) {
      this.#update({ note: e instanceof RestoreNotStarted ? { text: "Not restored: you answered no, so nothing was changed." } : { text: `Not restored: ${message(e)}`, error: true } });
    } finally {
      this.#update({ busy: undefined });
    }
  }

  setSession(session: string | undefined): void {
    if (session === this.#session || this.#disposed) return;
    this.#session = session;
    const old = this.#channel;
    this.#channel = undefined;
    void old?.close("the panel's session changed").catch(() => undefined);
    void this.#connect();
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    if (this.#outTimer !== undefined) clearTimeout(this.#outTimer);
    for (const u of this.#undo.splice(0)) u();
    void this.#channel?.close("the panel closed").catch(() => undefined);
    this.#channel = undefined;
  }
}
