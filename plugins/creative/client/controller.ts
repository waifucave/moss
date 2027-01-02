// One Creative panel's state and actions, apart from how it is drawn: its editor's download (fetched only on the person's
// press of "Get the editor"), the editor's start, the open document and where its Save writes, the person's Open…, Save and
// Save as…, and the channel to the host half that relays a bot's calls and carries every write.
//
// Rules kept here: opens, saves, copies and adopts run one after another (a save's plan is taken after any open ahead of
// it, and the name and target are checked again after the editor's save); an open moves the panel's name and target only
// when the editor's own report confirmed it; the panel's unsaved state is the shown document's own report (a save clears
// it by the editor's report, a refused save leaves it as it was); a copy made while the document had unsaved changes
// elsewhere than its own file leaves it unsaved.
import type { Bundled } from "../../../vendor/craft/bundle";
import { openChannel } from "@waifucave/moss-plugin-sdk/ui";
import type { Channel, FileGrant, PluginApi } from "@waifucave/moss-plugin-sdk";
import { baseName, extOf, LARGE, nameKey, OPEN_MAX, withExt, type CreativeApp } from "../shared/apps";
import { inPlaceRefusal, looksLike, noteFor, planSave, targetName, type Target, keptWords } from "../shared/save";
import { CHANNEL, WHO_EVENT, type OpenAnswer, type PanelState, type SaveAnswer, type ToPanel, type WriteAnswer } from "../shared/wire";
import type { Changed } from "../../office/shared/last-saved";
import { glueLoaderOf, type EditorLike, type PersonSave } from "./editor";
import { systemReader } from "./reader";
import type { Reads } from "../host/read";
import { canWriteLarge, heldBy, readFromPage, writeFromPage } from "./large";
import { onSaveKey, pickRefused, savesInPage } from "../../../vendor/craft/save-key";
import { DIFFERENT_DOCUMENT, unsavedReason } from "./identity";
import { renamedPath } from "../shared/rename";
import { KeptWork, keptNot, type KeptCopy, type KeptOffer } from "../../office/client/kept";
import { keptBack } from "../../office/client/kept-offer";

export interface PanelView {
  /** The picture the document was opened from, which is kept as it is (`CreativeApp.beside`). */
  kept?: { name: string; path?: string };
  /** A file of the person's own, on its own page: no other file is opened in its place. */
  aside?: true;
  /** "checking": the download's status has not answered yet (what the panel shows is the same as for a start, never the button). */
  fetched: PanelState["fetched"] | "checking" | "unbundled";
  got?: number;
  size: number;
  fetchError?: string;
  editor: EditorLike["status"];
  editorError?: string;
  name?: string;
  target?: Target;
  dirty: boolean;
  note?: { text: string; error?: boolean };
  busy?: string;
  /** What is being done takes long and holds the page: its words show at once, not after half a second. */
  held?: true;
  /** A question the person answers before a Save as… (the .svg rewrite notice). */
  sheet?: { text: string };
  /** A copy of unsaved work of the file that was opened: the person keeps or discards it (plugins/office/client/kept.ts). `why`: "Keep" didn't work. */
  offer?: KeptOffer & { why?: string };
  /** The unsaved changes have a copy: as they stand now, as they were a moment ago, or as they were longer ago. */
  copied?: "current" | "behind" | "older";
}

type Api = Pick<PluginApi, "downloads" | "host" | "streams"> & { readonly files?: PluginApi["files"] };

export interface ControllerOptions {
  /** The file is only looked at (`vendor/craft/view.ts`): no channel to the host half, so no bot finds it, no save and no new document. */
  view?: true;
  /** A file of the person's own outside a session: no bot's call goes to it (`Frames`). */
  aside?: true;
  /** A file is on its way to it: the one it is opened for (`aside`). */
  awaits?: true;
  /** The document's file has another name since Rename…: where it lies now. */
  onRenamed?: (path: string) => void;
  documentId?: string;
  api: Api;
  app: CreativeApp;
  session?: string;
  editor: EditorLike;
  bundle?: () => Promise<Bundled | undefined>;
  doc?: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;
  pollMs?: number;
  reconnectMs?: number;
  /** From how many bytes the page writes a file itself (LARGE). */
  largeBytes?: number;
  now?: () => number;
}

export const WRITE_MS = 40_000;
/** A large file's write: WRITE_MS and a second for each megabyte, at most this. */
export const WRITE_MAX_MS = 150_000;
/** A document of this part of LARGE, or one whose last save took so long, says "Saving…" before the editor makes its file. */
const HEAVY = 1 / 4;
const SLOW_MS = 700;
const lateWrite = (ms: number): string => `the write didn't answer in ${Math.round(ms / 1000)} s; it may still complete`;
/** A little longer than the engine gives a page (host/read.ts), so its own words arrive. */
const READ_WAIT_MS = 190_000;
const ABOUT_WAIT_MS = 60_000;

/** Once the page has drawn what was just changed; a page that isn't drawn (behind another tab) is not waited for. */
const drawn = (): Promise<void> => new Promise((done) => {
  setTimeout(done, 150);
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => setTimeout(done, 0));
});

/** The document's own file isn't what was opened or last saved here. */
class ChangedSince extends Error {
  constructor(readonly changed: Changed) {
    super("the file was changed since it was opened or last saved here, and saving would undo that: open it again, or use Save as");
  }
}
/** How long the host half may take over a large file before its save goes on without the answer. */
const SINCE_MS = 25_000;

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 300);

export class PanelController {
  view: PanelView;
  readonly #o: ControllerOptions;
  readonly #listeners = new Set<() => void>();
  #channel?: Channel;
  #session?: string;
  #disposed = false;
  #activeAt: number;
  // A tab behind another can still have a visible iframe document.
  #front = true;
  setFront(front: boolean): void {
    if (this.#front === front) return;
    this.#front = front;
    if (front) this.touched();
    else this.#push();
  }
  #openedAt = 0;
  #queue: Promise<unknown> = Promise.resolve();
  /** The document changed elsewhere than its own file: unsaved until a Save of it, an open or an adopt. */
  #stale = false;
  #sheet?: (yes: boolean) => void;
  #heavy = false;
  readonly #undo: (() => void)[] = [];
  /** What the document's own file held when it was opened or last saved here: handed back with a save. */
  #was?: string;
  /** The copy of what isn't saved; none for a file that is only looked at. */
  readonly #work?: KeptWork;
  /** Files the host half sent that the editor hasn't shown yet, and a bot's calls it is answering. */
  #arriving = 0;
  #relaying = 0;

  constructor(o: ControllerOptions) {
    this.#o = o;
    this.#session = o.session;
    this.#activeAt = (o.now ?? Date.now)();
    this.view = { fetched: "checking", size: o.app.size, editor: o.editor.status, dirty: o.editor.dirty, ...(o.aside === true ? { aside: true as const } : {}) };
    this.#undo.push(o.editor.onChange(() => this.#fromEditor()));
    if (o.view === true) return;
    this.#work = this.#keeping();
    // The person's own Save inside the editor (Ctrl/Cmd+S): the file is written through MOSS and the editor told it is stored.
    const person = o.editor.onPersonSave?.((save) => void this.#personSave(save));
    if (person !== undefined) this.#undo.push(person);
    const doc = o.doc ?? (typeof document === "undefined" ? undefined : document);
    if (doc !== undefined) {
      const vis = () => this.#push();
      doc.addEventListener("visibilitychange", vis);
      this.#undo.push(() => doc.removeEventListener("visibilitychange", vis));
      // PDF and Vector have no save of the person's own that MOSS hears: their save key is the panel's Save (vendor/craft/save-key.ts).
      // Design's own save is heard; its Save as may come under the document's own name, which reads as a plain Save, so with Shift
      // the key is the panel's there too: a Save as always asks for the place.
      this.#undo.push(onSaveKey(doc, (as) => {
        if (!this.#front || this.view.busy !== undefined || this.view.sheet !== undefined || this.view.editor !== "ready") return;
        void (as ? this.saveAs() : this.save());
      }, person === undefined ? undefined : "as"));
    }
    this.#undo.push(o.api.host.on(WHO_EVENT, (data, call) => {
      const d = data as { nonce?: unknown; app?: unknown } | null;
      if (this.#session === undefined || call?.session !== this.#session || d?.app !== o.app.id || typeof d.nonce !== "string") return;
      void this.#channel?.send({ op: "mine", nonce: d.nonce }).catch(() => undefined);
    }));
  }

  /** The editor gives copies: an older build of PDF's and Photo's has no command for it, and their documents go without. Asked when the first is due, and
   *  again while it doesn't say. */
  #gives?: boolean;
  #asking = false;
  #copies(): boolean {
    if (this.#gives === undefined && !this.#asking) {
      this.#asking = true;
      void this.#o.editor.givesCopies().then((yes) => { this.#gives = yes; }, () => undefined).finally(() => { this.#asking = false; });
    }
    return this.#gives === true;
  }
  #keeping(): KeptWork {
    const o = this.#o, a = o.app;
    const doc = o.doc ?? (typeof document === "undefined" ? undefined : document);
    return new KeptWork({
      app: a.id, ...(doc !== undefined ? { doc } : {}), ...(o.now !== undefined ? { now: o.now } : {}),
      unsaved: () => this.view.dirty,
      empty: () => o.awaits !== true && this.#arriving === 0 && this.view.target === undefined && this.view.name === undefined && !this.view.dirty,
      ready: () => this.view.editor === "ready" && this.view.busy === undefined && this.view.sheet === undefined && this.#relaying === 0 && this.#arriving === 0 && this.#copies(),
      take: () => this.#serial(async () => {
        if (!this.view.dirty) return undefined;
        const format = a.copies[0]!, name = baseName(this.view.name ?? a.untitled), target = this.view.target;
        // An editor may take a document it gave a copy of for saved.
        this.#stale = true;
        const began = Date.now();
        const r = await o.editor.copy(format, withExt(name, format), true);
        const tookMs = Date.now() - began;
        this.#fromEditor();
        if (!looksLike(format, r.bytes)) throw new Error(`the editor's copy isn't a .${format} file`);
        const file = target?.path ?? (target?.kind === "grant" ? target.token : undefined);
        return { name: withExt(name, format), bytes: r.bytes, tookMs, ...(file !== undefined ? { file } : {}), ...(this.#was !== undefined ? { was: this.#was } : {}), ...(target !== undefined ? { target } : {}) };
      }),
      restore: (copy) => this.#serial(() => this.#restore(copy)),
      ask: (m, bytes) => (this.#channel === undefined ? Promise.reject(new Error("the Creative plugin isn't connected; try again in a moment")) : this.#channel.request(m, bytes, { timeoutMs: WRITE_MS })),
      changed: () => {
        const w = this.#work!;
        this.#update({ offer: w.offer, copied: w.state });
      },
      large: () => this.#update({ note: { text: keptNot(this.view.name ?? a.untitled) } }),
      ...(a.slowCopies === true ? { slow: true as const } : {}),
    });
  }

  /** The copy is the document from now on, unsaved, with the file it is of as its own. */
  async #restore(copy: KeptCopy): Promise<string | undefined> {
    if (this.view.offer === undefined && this.view.name !== undefined) return "another document was opened";
    if (this.view.dirty) return "something here isn't saved";
    const r = await this.#o.editor.open(copy.name, copy.bytes, false);
    if (!r.opened) return r.reason;
    // Opened from a file the editor doesn't write (an .ai, a .fig): the document has no file of its own yet.
    const of = copy.target as Target | undefined, target = of !== undefined && extOf(targetName(of)) === extOf(copy.name) ? of : undefined;
    this.#openedAt = (this.#o.now ?? Date.now)();
    this.#stale = true;
    this.#was = target === undefined ? undefined : copy.was;
    this.#heavy = this.#weighs(copy.bytes);
    this.#update({ name: copy.name, target, dirty: true, note: undefined, kept: undefined });
    return undefined;
  }

  /** The editor is up and the host half answers: work that wasn't saved in this tab comes back. */
  #back(): void {
    if (this.#work === undefined || this.#channel === undefined || this.view.editor !== "ready") return;
    void this.#work.connected().then((at) => { if (at !== undefined) this.#update({ note: { text: keptBack(at) } }); }, () => undefined);
  }

  /** Which tab the panel is in, and whether its chat is a private one (not known: it is taken for one). */
  setPlace(tab: string | undefined, privateChat: boolean | undefined): void {
    this.#work?.place(this.#o.aside === true ? undefined : tab ?? [this.#session, this.#o.documentId ?? this.#o.app.id].join("/"), this.#o.aside === true || privateChat === false);
  }

  async keepOffer(): Promise<void> {
    const why = await this.#work?.keep();
    const offer = this.#work?.offer;
    if (why !== undefined && offer !== undefined) this.#update({ offer: { ...offer, why } });
  }
  discardOffer(): void { this.#work?.discard(); }
  /** The person closes the panel with its changes: their copy goes too. */
  async forget(): Promise<void> { await this.#work?.forget(); }

  /** The content version acknowledged by this panel's own host, for an outside-change indicator. */
  get savedVersion(): string | undefined { return this.#was; }

  subscribe(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  #serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(job, job);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  #update(patch: Partial<PanelView>): void {
    this.view = { ...this.view, ...patch };
    for (const fn of [...this.#listeners]) fn();
    this.#push();
    this.#work?.look();
  }

  /** The document is not in a file as it stands: a save that did not end in one leaves it unsaved, whatever its editor says. */
  #stillUnsaved(wasDirty: boolean): void {
    if (!wasDirty) return;
    this.#stale = true;
    this.#fromEditor();
  }

  #fromEditor(): void {
    const e = this.#o.editor, was = this.view.editor;
    this.#update({ editor: e.status, ...(e.error !== undefined ? { editorError: e.error } : {}), dirty: e.dirty || this.#stale, ...(e.name !== undefined ? { name: e.name } : {}) });
    if (was !== "ready" && e.status === "ready") this.#back();
  }

  state(): PanelState {
    const v = this.view;
    const hidden = !this.#front || (this.#o.doc ?? (typeof document === "undefined" ? undefined : document))?.hidden === true;
    return {
      app: this.#o.app.id, ...(this.#session !== undefined ? { session: this.#session } : {}),
      fetched: v.fetched === "checking" ? "absent" : v.fetched === "unbundled" ? "failed" : v.fetched, ready: v.editor === "ready", hidden, dirty: v.dirty,
      ...(v.name !== undefined ? { name: v.name } : {}),
      ...(v.kept?.path !== undefined ? { kept: v.kept.path } : {}),
      ...(v.target !== undefined ? { target: v.target.kind === "path" ? v.target.path : v.target.path ?? `${v.target.name} (picked${v.target.writable ? "" : ", read-only"})` } : {}),
      ...(v.target?.kind === "grant" && v.target.writable && v.target.path === undefined ? { picked: { token: v.target.token, name: v.target.name } } : {}),
      activeAt: this.#activeAt,
    };
  }

  #push(): void {
    void this.#channel?.send({ op: "state", state: this.state() }).catch(() => undefined);
  }

  touched(): void {
    this.#activeAt = (this.#o.now ?? Date.now)();
    this.#push();
  }

  /** The computer's own text recognition, where the PDF editor looks for it (client/reader.ts). */
  #offerReader(): void {
    const channel = async (): Promise<Channel> => {
      while (this.#channel === undefined) {
        if (this.#disposed) throw new Error("the panel closed");
        await new Promise((r) => setTimeout(r, 100));
      }
      return this.#channel;
    };
    (globalThis as { mossReader?: unknown }).mossReader = systemReader({
      about: async () => ((await (await channel()).request({ op: "read-about" }, undefined, { timeoutMs: ABOUT_WAIT_MS })).msg as { reads?: Reads | null }).reads ?? undefined,
      read: async (id, picture, language) => {
        const a = (await (await channel()).request({ op: "read-page", id, ...(language !== undefined ? { language } : {}) }, picture, { timeoutMs: READ_WAIT_MS })).msg as { lines?: unknown };
        if (typeof a.lines !== "string") throw new Error("the page could not be read");
        return a.lines;
      },
      stop: (id) => void this.#channel?.send({ op: "read-stop", id }).catch(() => undefined),
    }, typeof navigator === "undefined" ? {} : { locale: navigator.language });
  }

  async init(): Promise<void> {
    // A file only shown has no channel to MOSS, so nothing could read a page for it.
    if (this.#o.app.id === "pdfcraft" && this.#o.view !== true) this.#offerReader();
    if (this.#o.view !== true) void this.#connect();
    if (this.#o.bundle) {
      const build = await this.#o.bundle().catch(() => undefined);
      if (this.#disposed) return;
      if (!build) return this.#update({ fetched: "unbundled" });
      this.#update({ fetched: "ready" });
      void this.#o.editor.start(build.base, build.load, build.files);
      return;
    }
    try {
      const s = await this.#o.api.downloads.status(this.#o.app.id);
      this.#update({ fetched: s.state, size: s.size || this.#o.app.size, ...(s.got !== undefined ? { got: s.got } : {}), ...(s.error !== undefined ? { fetchError: s.error } : {}) });
      if (s.state === "ready" && s.base !== undefined) void this.#start(s.base);
      else if (s.state === "fetching") void this.#follow();
    } catch (e) {
      this.#update({ fetched: "failed", fetchError: message(e) });
    }
  }

  getEditor(): Promise<void> {
    this.#update({ fetched: "fetching", got: 0, fetchError: undefined });
    const fetching = this.#o.api.downloads.fetch(this.#o.app.id);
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
      const s = await this.#o.api.downloads.status(this.#o.app.id).catch(() => undefined);
      if (s === undefined || this.view.fetched !== "fetching") continue;
      if (s.state === "fetching") this.#update({ got: s.got ?? 0 });
      else if (s.state === "failed") this.#update({ fetched: "failed", fetchError: s.error ?? "the download failed" });
      else if (s.state === "ready" && s.base !== undefined) {
        this.#update({ fetched: "ready", got: this.view.size });
        void this.#start(s.base);
      }
    }
  }

  async #start(base: string): Promise<void> {
    const load = glueLoaderOf(this.#o.api, this.#o.app);
    await (load === undefined ? this.#o.editor.start(base) : this.#o.editor.start(base, load));
  }

  async #connect(): Promise<void> {
    while (!this.#disposed && this.#channel === undefined) {
      try {
        await this.#o.api.host.call("hello", {});
        const ch = await openChannel(this.#o.api, CHANNEL, { app: this.#o.app.id, ...(this.#o.documentId ? { documentId: this.#o.documentId } : {}), ...(this.#o.aside === true ? { aside: true } : {}), ...(this.#session !== undefined ? { session: this.#session } : {}) });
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
        this.#back();
        return;
      } catch {
        await new Promise((r) => setTimeout(r, this.#o.reconnectMs ?? 2000));
      }
    }
  }

  async #serve(m: ToPanel, bytes: Uint8Array | undefined, reply: ((msg: unknown, bytes?: Uint8Array) => Promise<void>) & { fail?(t: string): Promise<void> } | undefined): Promise<void> {
    if (reply === undefined) return;
    const e = this.#o.editor;
    if (this.view.offer !== undefined && m.op !== "open") throw new Error(KeptWork.ASKING);
    switch (m.op) {
      case "open": {
        const large = bytes === undefined ? m.path : undefined;
        if (bytes === undefined && large === undefined) throw new Error("no file came with the open");
        this.#arriving++;
        const answer = await this.#serial(async (): Promise<OpenAnswer> => {
          // Unsaved work is never replaced unasked, and a waiting open never replaces a document opened after it was asked for.
          if (this.view.dirty && m.discard !== true) return { opened: false, reason: unsavedReason(this.view.name ?? "the open document"), unsaved: true };
          if (m.at !== undefined && this.#openedAt > m.at) return { opened: false, reason: `${this.view.name ?? "another document"} was opened since` };
          let file = bytes, was = m.was;
          if (file === undefined) {
            this.#update({ busy: `Opening ${m.name}…` });
            try {
              file = await readFromPage(this.#o.api.files!, large!);
              was = await heldBy(file);
            } catch (e) {
              return { opened: false, reason: message(e), unread: true };
            } finally {
              this.#update({ busy: undefined, held: undefined });
            }
          }
          return this.#openBytes(m.name, file, m.path !== undefined ? { kind: "path", path: m.path } : undefined, m.discard === true, was);
        }).finally(() => void this.#arriving--);
        await reply(answer);
        // The host holds the file for the frame that comes back once it has this answer; the editor restarts only after it.
        if (!answer.opened && answer.restarting === true) {
          await this.forget();
          e.restart();
        }
        return;
      }
      case "call": {
        const wasDirty = this.view.dirty;
        this.#work?.touched();
        this.#relaying++;
        const result = await e.call(m.method, m.args).finally(() => void this.#relaying--);
        // What a bot has the editor itself save stays in the page: no file holds it.
        if (savesInPage(m.method, m.args)) this.#stillUnsaved(wasDirty);
        return reply({ result });
      }
      case "save":
        return reply(await this.save(false, m.replace === true));
      case "copy": {
        const r = await this.#serial(async () => {
          const wasDirty = this.view.dirty;
          const got = await e.copy(m.format, m.name);
          // A copy elsewhere doesn't make the document's own file current.
          if (wasDirty) {
            this.#stale = true;
            this.#fromEditor();
          }
          return got;
        });
        return reply({ name: r.name, ...(this.#was !== undefined ? { was: this.#was } : {}) }, r.bytes);
      }
      case "adopt":
        await this.#serial(async () => {
          this.#stale = false;
          this.#was = m.was;
          this.#update({ target: { kind: "path", path: m.path }, name: baseName(m.path) });
          await e.saved(baseName(m.path));
          await e.bindActive(baseName(m.path));
          this.#fromEditor();
        });
        return reply({ ok: true });
    }
  }

  openBytes(name: string, bytes: Uint8Array, target?: Target): Promise<OpenAnswer> {
    return this.#serial(() => this.#openBytes(name, bytes, target));
  }

  /** A document handed to the editor. It is the open document, and where Save writes, only once the editor has shown it. */
  async #openBytes(name: string, bytes: Uint8Array, target?: Target, discard = false, was?: string): Promise<OpenAnswer> {
    const r = await this.#o.editor.open(name, bytes, discard);
    if (!r.opened) {
      if (!r.unsaved && r.restarting !== true) this.#update({ note: { text: `${name} wasn't opened: ${r.reason}`, error: true } });
      return r;
    }
    this.#openedAt = (this.#o.now ?? Date.now)();
    this.#stale = false;
    this.#was = was;
    this.#heavy = this.#weighs(bytes);
    const kept = this.#o.app.beside?.includes(extOf(name)) === true ? { name, ...(target?.path !== undefined ? { path: target.path } : {}) } : undefined;
    this.#update({ name, dirty: this.#o.editor.dirty, note: { text: `Opened ${name}.` }, kept, ...(target !== undefined ? { target } : { target: undefined }) });
    void this.#work?.opened(target?.path ?? (target?.kind === "grant" ? target.token : undefined));
    return { opened: true };
  }

  history(action: "undo" | "redo"): Promise<void> {
    return this.#serial(async () => {
      this.#update({ busy: action === "undo" ? "Undoing…" : "Redoing…", note: undefined });
      try {
        await this.#o.editor.call("execute", [`edit.${action}`, {}]);
        await this.#o.editor.refresh();
        this.#fromEditor();
      } catch (e) {
        this.#update({ note: { text: message(e), error: true } });
      } finally {
        this.#update({ busy: undefined, held: undefined });
      }
    });
  }

  /** Open…: the person picks a file (the pick first, inside their press), read through its media URL. */
  async open(): Promise<void> {
    const files = this.#o.api.files;
    const a = this.#o.app;
    if (files?.pickOpen === undefined || files.url === undefined) return this.#update({ note: { text: "Open… isn't available here.", error: true } });
    const picked = await files.pickOpen({ filters: [{ name: a.title, extensions: [...a.opens] }] });
    if ("cancelled" in picked) return;
    const g = picked.grants[0];
    if (g === undefined) return;
    const max = a.openMax ?? OPEN_MAX;
    if (g.size !== undefined && g.size > max) return this.#update({ note: { text: `${g.name} is ${Math.round(g.size / 1024 / 1024)} MB; ${a.title} opens files of up to ${Math.round(max / 1024 / 1024)} MB.`, error: true } });
    try {
      this.#update({ busy: `Opening ${g.name}…` });
      const res = await fetch(files.url(g.token));
      if (!res.ok) throw new Error(`reading ${g.name} failed (${res.status})`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      let r = await this.openBytes(g.name, bytes, { kind: "grant", token: g.token, name: g.name, writable: false });
      if (!r.opened && r.unsaved === true) {
        // Unsaved work is replaced only on the person's own yes.
        const yes = await this.#ask(`${r.reason}. Open ${g.name} in its place? The unsaved changes are lost.`);
        if (yes && this.#channel === undefined) this.#update({ note: { text: `${g.name} wasn't opened: the panel isn't connected to Creative, and the unsaved changes are kept.`, error: true } });
        else if (yes) {
          r = await this.#serial(() => this.#openBytes(g.name, bytes, { kind: "grant", token: g.token, name: g.name, writable: false }, true));
          // The editor restarts to drop the changes: this file waits at the host, which opens it in the frame that comes back.
          if (!r.opened && r.restarting === true) {
            try {
              await this.#channel!.request({ op: "keep", name: g.name, at: (this.#o.now ?? Date.now)() }, bytes);
              this.#update({ note: { text: `Opening ${g.name} in a restarted editor…` } });
              // Only now, with the host holding the file, does the editor restart.
              await this.forget();
              this.#o.editor.restart(100);
            } catch (e) {
              this.#update({ note: { text: `${g.name} wasn't opened, and the unsaved changes are kept: ${message(e)}`, error: true } });
            }
          }
        } else this.#update({ note: { text: `${g.name} wasn't opened: ${r.reason}.` } });
      }
    } catch (e) {
      this.#update({ note: { text: message(e), error: true } });
    } finally {
      this.#update({ busy: undefined, held: undefined });
    }
  }

  /** A question the person answers in the panel (the sheet): resolves with their answer. */
  #ask(text: string): Promise<boolean> {
    this.#sheet?.(false);
    return new Promise((resolve) => {
      this.#sheet = (yes) => {
        this.#sheet = undefined;
        this.#update({ sheet: undefined });
        resolve(yes);
      };
      this.#update({ sheet: { text } });
    });
  }

  answerSheet(yes: boolean): void {
    this.#sheet?.(yes);
  }

  /** Rename…: the document's own file gets another name, in its folder; what is open stays as it is, unsaved changes too. Only for a file opened from
   *  MOSS's folders: one picked with Open… or Save as… is known here by its permission only. */
  async rename(typed: string): Promise<boolean> {
    return this.#serial(async () => {
      const t = this.view.target;
      const ch = this.#channel;
      if (t?.path === undefined) return false;
      try {
        const to = renamedPath(t.path, typed);
        if (to === t.path) return true;
        if (ch === undefined) throw new Error("the Creative plugin isn't connected; try again in a moment");
        await ch.request({ op: "rename", from: t.path, to }, undefined, { timeoutMs: 30_000 });
        this.#o.editor.renamed(baseName(to));
        this.#update({ target: t.kind === "path" ? { kind: "path", path: to } : { ...t, token: to, path: to, name: baseName(to) }, name: baseName(to), note: { text: `Renamed to ${baseName(to)}.` } });
        this.#o.onRenamed?.(to);
        this.#work?.touched();
        return true;
      } catch (e) {
        this.#update({ note: { text: `Not renamed: ${message(e)}`, error: true } });
        return false;
      }
    });
  }

  #weighs = (bytes: Uint8Array): boolean => bytes.length >= (this.#o.largeBytes ?? LARGE) * HEAVY;

  /** The editor's file. An editor makes it on the page's own thread, and nothing is drawn meanwhile: where that takes long, the words
   *  are on the screen first. */
  async #make(file: () => Promise<{ name: string; bytes: Uint8Array }>): Promise<{ name: string; bytes: Uint8Array }> {
    this.#update({ busy: "Saving…", held: this.#heavy || undefined });
    if (this.#heavy) await drawn();
    const now = this.#o.now ?? Date.now, began = now();
    const r = await file();
    this.#heavy = this.#weighs(r.bytes) || now() - began >= SLOW_MS;
    return r;
  }

  /** The copy of the unsaved work that a save of the document makes needless: named with the save, it goes with it though the panel is closed at once. */
  #ofWork(): { kept?: string } {
    const kept = this.#work?.copy;
    return kept === undefined ? {} : { kept };
  }

  /** `was`: what the file held when it was opened or last saved here, for a save over the document's own file; answers what it holds now. */
  async #write(to: Target, bytes: Uint8Array, o: { fresh?: boolean; was?: string; replace?: boolean; kept?: string } = {}): Promise<string | undefined> {
    const ch = this.#channel;
    if (ch === undefined) throw new Error("the Creative plugin isn't connected; try again in a moment");
    const files = this.#o.api.files;
    const wire = to.kind === "path" ? { kind: "path" as const, path: to.path } : { kind: "grant" as const, token: to.token };
    if (bytes.length >= (this.#o.largeBytes ?? LARGE) && canWriteLarge(files)) {
      const path = to.kind === "path" ? to.path : to.token;
      const check = async () => {
        if (o.fresh === true && (await files.stat(path)) !== null) throw new Error(`${baseName(path)} is already there`);
        if (o.was !== undefined && o.replace !== true) {
          const r = await ch.request({ op: "since", to: wire, was: o.was }, undefined, { timeoutMs: SINCE_MS });
          const changed = (r.msg as { changed?: Changed }).changed;
          if (changed !== undefined) throw new ChangedSince(changed);
        }
      };
      const ms = Math.min(WRITE_MAX_MS, WRITE_MS + Math.ceil(bytes.length / 1_000_000) * 1_000);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error(lateWrite(ms))), ms)));
      await Promise.race([writeFromPage(files, path, bytes, undefined, check), late]).finally(() => clearTimeout(timer));
      const now = await heldBy(bytes);
      if (now !== undefined) await ch.request({ op: "wrote", to: wire, was: now, ...(o.kept !== undefined ? { kept: o.kept } : {}) }, undefined, { timeoutMs: SINCE_MS }).then(() => { if (o.kept !== undefined) this.#work?.written(o.kept); }, () => undefined);
      return now;
    }
    let answer: WriteAnswer | undefined;
    try {
      answer = (await ch.request({ op: "write", to: wire, ...(o.fresh === true ? { fresh: true as const } : {}), ...(o.was !== undefined ? { was: o.was } : {}), ...(o.replace === true ? { replace: true } : {}), ...(o.kept !== undefined ? { kept: o.kept } : {}) }, bytes, { timeoutMs: WRITE_MS })).msg as WriteAnswer | undefined;
    } catch (e) {
      if ((e as { code?: unknown }).code === "timeout") throw new Error(lateWrite(WRITE_MS));
      throw e;
    }
    if (answer?.ok === false) throw new ChangedSince(answer.changed);
    if (o.kept !== undefined) this.#work?.written(o.kept);
    return answer?.was;
  }

  /** Save: to the document's own file in its own format (PDF); anything else goes to Save as… (from the person's press), or
   *  is refused with why (a bot's). Never reports a save that didn't happen. */
  async save(fromPress = true, replace = false): Promise<SaveAnswer> {
    const r = await this.#serial(() => this.#save(fromPress, replace));
    return "saveAs" in r ? this.saveAs(r.saveAs) : r;
  }

  async #save(fromPress: boolean, replace: boolean): Promise<SaveAnswer | { saveAs: string }> {
    const a = this.#o.app;
    const plan = planSave(a, { name: this.view.name ?? "", ...(this.view.target !== undefined ? { target: this.view.target } : {}) });
    if (plan.action === "save-as") {
      // A document opened from a file that is never written in place says so, word for word (to the person and to a bot).
      const says = inPlaceRefusal(a, this.view.target !== undefined ? targetName(this.view.target) : this.view.name ?? "");
      if (fromPress) {
        if (says !== undefined) this.#update({ note: { text: says } });
        return { saveAs: plan.suggestedName };
      }
      return { saved: false, reason: says ?? `${plan.reason}; save it with a path ending .${a.copies[0]}` };
    }
    if (plan.action === "beside") return this.#saveBeside(plan, fromPress);
    const planned = { name: this.view.name, target: this.view.target };
    const wasDirty = this.view.dirty;
    try {
      const r = await this.#make(() => this.#o.editor.save(plan.format));
      if (!looksLike(plan.format, r.bytes)) throw new Error(`the editor's file isn't a .${plan.format} file, so nothing was written`);
      // The document the plan was made for must still be the open one: nothing else may have moved the name or the target.
      if (this.view.name !== planned.name || this.view.target !== planned.target) throw new Error(DIFFERENT_DOCUMENT);
      this.#was = await this.#write(plan.target, r.bytes, { ...(this.#was !== undefined ? { was: this.#was } : {}), replace, ...this.#ofWork() });
      const to = plan.target.kind === "path" ? plan.target.path : plan.target.name;
      this.#stale = false;
      await this.#o.editor.saved(targetName(plan.target));
      this.#fromEditor();
      this.#update({ note: { text: `Saved to ${to}.` } });
      return { saved: true, name: targetName(plan.target), to };
    } catch (e) {
      this.#stillUnsaved(wasDirty);
      this.#update({ note: { text: `Not saved: ${message(e)}`, error: true } });
      return { saved: false, reason: message(e), ...(e instanceof ChangedSince ? { changed: e.changed } : {}) };
    } finally {
      this.#update({ busy: undefined, held: undefined });
    }
  }

  /** The first Save of a picture that is kept as it is: a document beside it, only where nothing is yet; the document is that file
   *  from then on. With a file of that name there already, the person says where (a bot is told). */
  async #saveBeside(plan: { path: string; format: string; suggestedName: string }, fromPress: boolean): Promise<SaveAnswer | { saveAs: string }> {
    const wasDirty = this.view.dirty;
    const from = this.view.name ?? "the picture";
    const taken = `${plan.suggestedName} is already there`;
    try {
      const ch = this.#channel;
      if (ch === undefined) throw new Error("the Creative plugin isn't connected; try again in a moment");
      // Looked at first, while the person's press still counts for the picker.
      if (((await ch.request({ op: "there", path: plan.path }, undefined, { timeoutMs: 10_000 })).msg as { there?: unknown }).there === true) {
        if (!fromPress) return { saved: false, reason: `${taken}: save with a path of another name ending .${plan.format}` };
        this.#update({ note: { text: `${taken}. Choose where to save.` } });
        return { saveAs: plan.suggestedName };
      }
      const r = await this.#make(() => this.#o.editor.copy(plan.format, plan.suggestedName));
      if (!looksLike(plan.format, r.bytes)) throw new Error(`the editor's file isn't a .${plan.format} file, so nothing was written`);
      const target: Target = { kind: "path", path: plan.path };
      this.#was = await this.#write(target, r.bytes, { fresh: true, ...this.#ofWork() });
      this.#stale = false;
      await this.#o.editor.saved(plan.suggestedName);
      await this.#o.editor.bindActive(plan.suggestedName);
      this.#fromEditor();
      this.#update({ target, name: plan.suggestedName, note: { text: `${keptWords(from, plan.suggestedName)}.` } });
      return { saved: true, name: plan.suggestedName, to: plan.path, kept: from };
    } catch (e) {
      this.#stillUnsaved(wasDirty);
      this.#update({ note: { text: `Not saved: ${message(e)}`, error: true } });
      return { saved: false, reason: message(e) };
    } finally {
      this.#update({ busy: undefined, held: undefined });
    }
  }

  /** Save as…: the person picks where (the pick first, inside their press), in a format the editor writes; an .svg opened in
   *  Vector shows its rewrite notice first. The file picked may be the file that was opened (the dialog asks about replacing
   *  it). The document's name and target move there only once it is written. */
  async saveAs(suggested?: string, mode: "save" | "export" | "copy" = "save"): Promise<SaveAnswer> {
    const files = this.#o.api.files;
    const a = this.#o.app;
    const no = (reason: string, shown = true): SaveAnswer => {
      if (shown) this.#update({ note: { text: reason, error: true } });
      return { saved: false, reason };
    };
    if (files?.pickSave === undefined) return no("Save as… isn't available here.");
    const from = this.view.target !== undefined ? targetName(this.view.target) : this.view.name;
    const note = mode === "save" && this.view.target !== undefined ? noteFor(a, from) : undefined;
    if (note !== undefined && !(await this.#ask(note))) return no("cancelled", false);
    const formats = mode === "export" ? a.exports : a.copies;
    const name = suggested ?? `${baseName(this.view.name ?? a.untitled).replace(/\.[^.]*$/, "")}.${formats[0]}`;
    let picked;
    try {
      picked = await files.pickSave({ suggestedName: name, filters: [{ name: a.title, extensions: [...formats] }] });
    } catch (e) {
      return no(pickRefused(e, mode === "save" ? undefined : `Not saved yet: press ${mode === "copy" ? "Save a copy…" : "Export…"} again to choose where.`));
    }
    if ("cancelled" in picked) return no("cancelled", false);
    const g: FileGrant | undefined = picked.grants[0];
    if (g === undefined) return no("nothing was picked", false);
    const ext = extOf(g.name);
    const words = formats.map((c) => `.${c}`).join(", ").replace(/, ([^,]*)$/, " or $1");
    if (!formats.includes(ext)) return no(`${a.title} ${mode === "export" ? "exports" : "saves"} ${words} files; choose a name ending in ${words}`);
    // An export is a copy under another name: never over the document's own file (a .fig opened as a copy, above all).
    // A picture that was opened and kept may be the one picked: the person chose its name, and the picker asked about replacing it.
    if (mode !== "save" && from !== undefined && nameKey(g.name) === nameKey(from) && !(mode === "export" && a.beside?.includes(ext) === true)) return no(inPlaceRefusal(a, from) ?? `${mode === "copy" ? "a copy" : "an export"} goes under another name than ${from}`);
    return this.#serial(() => this.#saveAsTo(g, ext, no, mode === "copy"));
  }

  /** `apart`: a copy to give away. The document stays the file it was. */
  async #saveAsTo(g: FileGrant, format: string, no: (reason: string, shown?: boolean) => SaveAnswer, apart = false): Promise<SaveAnswer> {
    const wasDirty = this.view.dirty;
    try {
      // (A copy to give away is made aside: the editor goes on calling the document as unsaved as it is.)
      const r = await this.#make(() => this.#o.editor.copy(format, g.name, apart ? true : undefined));
      if (!looksLike(format, r.bytes)) throw new Error(`the editor's file isn't a .${format} file, so nothing was written`);
      const { path } = g as { path?: string };
      const target: Target = { kind: "grant", token: g.token, name: g.name, writable: true, ...(path !== undefined ? { path } : {}) };
      // Library SVG saves can return the original tree path through EditPlace. Keep the
      // opened version check even though the panel reached it through its Save As route.
      const current = this.view.target;
      const same = path !== undefined && path === current?.path;
      // An export is a copy: the document keeps its own name, file and unsaved state.
      const exported = apart || !this.#o.app.copies.includes(format);
      const was = await this.#write(target, r.bytes, { ...(same && this.#was !== undefined ? { was: this.#was } : {}), ...(exported ? {} : this.#ofWork()) });
      if (exported) {
        this.#stillUnsaved(wasDirty);
        this.#update({ note: { text: `${apart ? "Saved a copy as" : "Exported"} ${g.name}.` } });
        return { saved: true, name: g.name, to: g.name };
      }
      this.#stale = false;
      this.#was = was;
      await this.#o.editor.saved(g.name);
      await this.#o.editor.bindActive(g.name);
      this.#fromEditor();
      this.#update({ target, name: g.name, note: { text: `Saved as ${g.name}.` } });
      return { saved: true, name: g.name, to: g.name };
    } catch (e) {
      this.#stillUnsaved(wasDirty);
      return no(`Not saved: ${message(e)}`);
    } finally {
      this.#update({ busy: undefined, held: undefined });
    }
  }

  /** The person's Ctrl/Cmd+S in the editor: written to the document's own file (a Save of the file that was opened), or, for a
   *  Save as (or a document opened from a .fig or a .json, which saves as .figcraft), beside the opened file or where the person
   *  picks. Only once the file is written is the editor told it is stored; until then it keeps the document unsaved. */
  async #personSave(s: PersonSave): Promise<void> {
    await this.#serial(async () => {
      const a = this.#o.app;
      const e = this.#o.editor;
      const name = baseName(s.name);
      try {
        this.#update({ busy: "Saving…" });
        if (!a.copies.includes(extOf(name))) throw new Error(`${a.title} saves ${a.copies.map((c) => `.${c}`).join(" or ")} files; ${name} isn't one`);
        if (!looksLike(extOf(name), s.bytes)) throw new Error(`the editor's file isn't a .${extOf(name)} file, so nothing was written`);
        const t = this.view.target;
        let to: Target | undefined;
        // The editor's save of the document's own file under its own name (a first Save of a file it was handed comes as a Save as
        // with that same name) is that file's save. Any other name (a Save as to another name, or a document that has no file to
        // write in place: a .fig, a .json, a new one, which the editor names by what it holds) is saved where the person says, in
        // the picker, which asks before it replaces a file: a file is never written under a name of the editor's choosing.
        if (t !== undefined && nameKey(name) === nameKey(targetName(t)) && !(t.kind === "grant" && !t.writable) && a.inPlace.includes(extOf(name))) to = t;
        else {
          const files = this.#o.api.files;
          if (files?.pickSave === undefined) throw new Error("Save as… isn't available here");
          const from = t !== undefined ? targetName(t) : this.view.name;
          const suggested = from !== undefined && from !== "" ? `${baseName(from).replace(/\.[^.]*$/, "")}.${a.copies[0]}` : name;
          const picked = await files.pickSave({ suggestedName: suggested, filters: [{ name: a.title, extensions: [...a.copies] }] });
          if ("cancelled" in picked || picked.grants[0] === undefined) throw new Error("no place was chosen");
          const g = picked.grants[0];
          if (!a.copies.includes(extOf(g.name))) throw new Error(`${a.title} saves ${a.copies.map((c) => `.${c}`).join(" or ")} files; ${g.name} isn't one`);
          to = { kind: "grant", token: g.token, name: g.name, writable: true };
        }
        this.#was = await this.#write(to, s.bytes, { ...(to === t && this.#was !== undefined ? { was: this.#was } : {}), ...this.#ofWork() });
        const moved = t === undefined || targetName(t) !== targetName(to) || (t.kind === "path" && to.kind === "path" && t.path !== to.path);
        this.#stale = false;
        e.confirmSaved?.(s.id);
        if (moved) {
          e.adoptName?.(targetName(to));
          await e.bindActive(targetName(to));
        }
        this.#fromEditor();
        if (moved) this.#update({ target: to, name: targetName(to) });
        this.#update({ note: { text: `Saved to ${to.kind === "path" ? to.path : to.name}.` } });
      } catch (err) {
        this.#update({ note: { text: pickRefused(err), error: true } });
      } finally {
        this.#update({ busy: undefined, held: undefined });
      }
    });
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
    this.#work?.dispose();
    this.#sheet?.(false);
    for (const u of this.#undo.splice(0)) u();
    void this.#channel?.close("the panel closed").catch(() => undefined);
    this.#channel = undefined;
  }
}
