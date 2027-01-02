// One Office panel's state and actions, apart from how it is drawn: its editor's download (fetched only on the
// person's press of "Get the editor"), the editor's start, the open document and where its Save writes, the person's
// Open…, Save and Save as…, a file the editor handed over that waits for a Save as…, and the channel to the host half
// that relays a bot's calls and carries every write.
import { openChannel } from "@waifucave/moss-plugin-sdk/ui";
import type { Channel, FileGrant, PluginApi } from "@waifucave/moss-plugin-sdk";
import { baseName, extOf, nameKey, OPEN_MAX, withExt, type OfficeApp } from "../shared/apps";
import { buildManifest, FALLBACK_NOTE, keptNote, lostInRoundTrip, offersSaveAs, refusalLine, refusalText, TOO_BIG_NOTE, UNREADABLE_NOTE, type Refused } from "../shared/save-guard";
import { looksLike, planSave, saveAsFormat, targetName, type Target } from "../shared/save";
import { CHANNEL, WHO_EVENT, type OpenAnswer, type PanelState, type SaveAnswer, type ToPanel, type WriteAnswer } from "../shared/wire";
import { glueLoaderOf, type Bundled, type EditorLike, type HeldFile } from "./editor";
import { DIFFERENT_DOCUMENT } from "./identity";
import { onSaveKey, pickRefused, savesInPage } from "../../../vendor/craft/save-key";
import { renamedPath } from "../../creative/shared/rename";
import { KeptWork, keptNot, type KeptCopy, type KeptOffer } from "./kept";
import { keptBack } from "./kept-offer";

export interface PanelView {
  /** A file of the person's own, on its own page: no other file is opened in its place. */
  aside?: true;
  /** "checking": the download's status has not answered yet (what the panel shows is the same as for a start, never the button).
   *  "unbundled": the editor is one MOSS builds and ships (`OfficeApp.bundled`), and this MOSS has no build of it. */
  fetched: PanelState["fetched"] | "checking" | "unbundled";
  got?: number;
  size: number;
  fetchError?: string;
  editor: EditorLike["status"];
  editorError?: string;
  name?: string;
  target?: Target;
  dirty: boolean;
  held?: HeldFile;
  /** One line under the header: what the last action did, or why it couldn't. `saveAs`: the note offers Save as…;
   *  `missing`: what the editor couldn't keep ("pictures (2), comments"). */
  note?: { text: string; error?: boolean; saveAs?: boolean; missing?: string };
  busy?: string;
  /** A copy of unsaved work of the file that was opened: the person keeps or discards it (kept.ts). `why`: "Keep" didn't work. */
  offer?: KeptOffer & { why?: string };
  /** The unsaved changes have a copy: as they stand now, as they were a moment ago, or as they were longer ago. */
  kept?: "current" | "behind" | "older";
}

type Api = Pick<PluginApi, "downloads" | "host" | "streams"> & { readonly files?: PluginApi["files"] };

export interface ControllerOptions {
  documentId?: string;
  /** The file is only looked at (`vendor/craft/view.ts`): no channel to the host half, so no bot finds it, no save and no new document. */
  view?: true;
  /** A file of the person's own outside a session: no bot's call goes to it (`Frames`). */
  aside?: true;
  /** A file is on its way to it: the one it is opened for (`aside`). */
  awaits?: true;
  /** The document's file has another name since Rename…: where it lies now. */
  onRenamed?: (path: string) => void;
  api: Api;
  app: OfficeApp;
  session?: string;
  editor: EditorLike;
  doc?: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;
  /** How often the download's progress is read while it runs. */
  pollMs?: number;
  /** How long after the editor starts a document is made when none was opened. */
  newAfterMs?: number;
  reconnectMs?: number;
  now?: () => number;
  /** MOSS's own build of the editor, looked up first: when it answers a build, the editor starts from it and nothing is
   *  downloaded; when it answers none, the panel says this MOSS has no build of it. Left out: the download, as before. */
  bundle?: () => Promise<Bundled | undefined>;
  /** Waited for before the editor starts (the panel's look setting, which the editor reads once, at its start). */
  beforeStart?: () => Promise<void>;
}

/** The most a Save or a bot's copy waits for the round trip of the opened document: over the editor's own bounds (EDITOR_SAVE_MAX_MS). */
export const CHECK_MAX_MS = 90_000;
/** What the panel says while a Save or a copy waits for the round trip. */
const CHECKING = "Checking what the editor kept…";
/** The formats whose content is compared. */
const GUARDED = ["docx", "xlsx", "pptx"];

/** How long the panel waits for the host half to write a file. */
export const WRITE_MS = 40_000;

/** The host half refused a write: the editor's file lacks content the document had when it was opened, or couldn't be compared with it. */
class SaveRefused extends Error {
  constructor(readonly refused: Refused) {
    super(refusalLine(refused));
  }
}

/** The round trip of one open: what it is made of and where it stands. */
interface Check { id: number; bytes: Uint8Array; path: string; state: "waiting" | "done"; run?: Promise<void> }

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 300);

export class PanelController {
  view: PanelView;
  readonly #o: ControllerOptions;
  readonly #listeners = new Set<() => void>();
  #channel?: Channel;
  /** The session whose tab holds this panel: it may come after the panel (the shell knows its sessions a moment later). */
  #session?: string;
  /** What the document's own file held when it was opened or last saved here, as the host half said it: handed back with a save. */
  #was: string | undefined;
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
  /** When the open document was handed to the editor. */
  #openedAt = 0;
  /** Opens in progress: the editor's own new document waits for them (it would take the place of the file's). */
  #opening = 0;
  /** Opens, saves, copies and adopts run one after another: a Save reads the document's name and target only when the
   *  open ahead of it is over, so it never writes the file an open is about to change. */
  #queue: Promise<unknown> = Promise.resolve();
  /** A Save was refused after the editor counted the document as saved: the document is still unsaved here. */
  #unwritten = false;
  /** A bot's calls the editor is answering: a save it makes meanwhile is the bot's, and OfficeSave alone writes for a bot. */
  #relaying = 0;
  /** The round trip of the opened document through the editor, made once the editor has confirmed the open: which open it is
   *  for (`id`), and where it stands. It runs in the same line as opens, saves and copies, so none of them overlaps it. */
  #checkId = 0;
  #check: Check | undefined;
  #editedMeanwhile = false;
  #openId: string | undefined;
  #verdict: { path: string; result: { kinds: string } | { passed: true } | { fallback: true; why?: string } } | undefined;
  /** What a Save back over the opened file can't keep whatever the editor writes (the host half found it at open). */
  #blocked: string | undefined;
  /** The copy of what isn't saved; none for a file that is only looked at. */
  readonly #work?: KeptWork;
  #cameBack?: Promise<void>;
  /** Files the host half sent that the editor hasn't shown yet. */
  #arriving = 0;
  readonly #undo: (() => void)[] = [];

  constructor(o: ControllerOptions) {
    this.#o = o;
    this.#session = o.session;
    this.#activeAt = (o.now ?? Date.now)();
    this.view = { fetched: "checking", size: o.app.size, editor: o.editor.status, dirty: o.editor.dirty, ...(o.aside === true ? { aside: true as const } : {}) };
    this.#undo.push(o.editor.onChange(() => this.#fromEditor()));
    if (o.view === true) return;
    this.#work = this.#keeping();
    this.#undo.push(o.editor.onHeld((f) => {
      // The editor's own save of the document counts it as saved; until somebody keeps the file, it isn't.
      if (o.app.writes.includes(extOf(f.name))) this.#stillUnsaved(this.view.dirty);
      // A plain Save the person chose inside the editor (its command search has one), of the document's own file: the panel's Save.
      const t = this.view.target;
      if (f.saveAs === false && !this.#relaying && this.view.busy === undefined && t !== undefined && nameKey(f.name) === nameKey(targetName(t))) return void this.save();
      this.#update({ held: f, note: { text: `${o.app.title} made ${f.name}: use Save as… to keep it.` } });
    }));
    const doc = o.doc ?? (typeof document === "undefined" ? undefined : document);
    if (doc !== undefined) {
      const vis = () => this.#push();
      doc.addEventListener("visibilitychange", vis);
      this.#undo.push(() => doc.removeEventListener("visibilitychange", vis));
      // The save key is the panel's Save (vendor/craft/save-key.ts).
      this.#undo.push(onSaveKey(doc, (as) => {
        if (!this.#front || this.view.busy !== undefined || this.view.editor !== "ready") return;
        void (as ? this.saveAs() : this.save());
      }));
    }
    this.#undo.push(o.api.host.on(WHO_EVENT, (data, call) => {
      const d = data as { nonce?: unknown; app?: unknown } | null;
      if (this.#session === undefined || call?.session !== this.#session || d?.app !== o.app.id || typeof d.nonce !== "string") return;
      void this.#channel?.send({ op: "mine", nonce: d.nonce }).catch(() => undefined);
    }));
  }

  #keeping(): KeptWork {
    const o = this.#o, a = o.app;
    const doc = o.doc ?? (typeof document === "undefined" ? undefined : document);
    return new KeptWork({
      app: a.id, ...(doc !== undefined ? { doc } : {}), ...(o.now !== undefined ? { now: o.now } : {}),
      unsaved: () => this.view.dirty,
      empty: () => o.awaits !== true && this.#arriving === 0 && this.view.name === undefined && !this.view.dirty,
      ready: () => this.view.editor === "ready" && this.view.busy === undefined && this.#relaying === 0 && this.#arriving === 0,
      take: () => this.#serial(async () => {
        if (!this.view.dirty) return undefined;
        const target = this.view.target, name = this.view.name ?? a.untitled;
        const plan = planSave(a, { name, ...(target !== undefined ? { target } : {}) }), format = plan.action === "write" ? plan.format : a.native;
        await this.#ensureChecked();
        const began = Date.now();
        const r = await o.editor.copy(format, `${name.replace(/\.[^.]*$/, "")} (kept).${format}`, this.#openedAt > 0);
        if (!looksLike(format, r.bytes)) throw new Error(`the editor's copy isn't a .${format} file`);
        const file = target?.kind === "path" ? target.path : target?.path ?? target?.token;
        return {
          name: extOf(name) === format ? baseName(name) : withExt(name, format), bytes: r.bytes, tookMs: Date.now() - began,
          ...(file !== undefined ? { file } : {}), ...(this.#was !== undefined ? { was: this.#was } : {}),
          target: { to: target, ...(this.#blocked !== undefined ? { blocked: this.#blocked } : {}), ...(this.#verdict !== undefined ? { verdict: this.#verdict } : {}) },
        };
      }),
      restore: (copy) => this.#serial(() => this.#restore(copy)),
      ask: (m, bytes) => (this.#channel === undefined ? Promise.reject(new Error("the Office plugin isn't connected; try again in a moment")) : this.#channel.request(m, bytes, { timeoutMs: WRITE_MS })),
      changed: () => {
        const w = this.#work!;
        this.#update({ offer: w.offer, kept: w.state });
      },
      large: () => this.#update({ note: { text: keptNot(this.view.name ?? a.untitled) } }),
    });
  }

  /** The copy is the document from now on, unsaved, with the file it is of as the place its Save writes. What the editor couldn't keep of that file is
   *  known from the first open, so Save still refuses where it did. */
  async #restore(copy: KeptCopy): Promise<string | undefined> {
    if (this.view.offer === undefined && this.view.name !== undefined) return "another document was opened";
    if (this.view.dirty) return "something here isn't saved";
    const said = (copy.target ?? {}) as { to?: Target; blocked?: string; verdict?: { path: string; result: { kinds: string } | { passed: true } | { fallback: true; why?: string } } };
    this.#opening++;
    try {
      const r = await this.#o.editor.open(copy.name, copy.bytes, false);
      if (!r.opened) return r.reason;
      // A document in a format the editor doesn't write went on in its own: that one has no file yet.
      const target = said.to !== undefined && extOf(targetName(said.to)) === extOf(copy.name) ? said.to : undefined;
      this.#openedAt = (this.#o.now ?? Date.now)();
      this.#unwritten = true;
      this.#blocked = said.blocked;
      this.#openId = undefined;
      this.#was = target === undefined ? undefined : copy.was;
      this.#checkId++;
      this.#check = undefined;
      this.#verdict = said.verdict;
      this.#update({ name: copy.name, target, dirty: true, note: undefined });
      void this.#tellVerdict();
      return undefined;
    } finally {
      this.#opening--;
    }
  }

  /** The editor is up and the host half answers: work that wasn't saved in this tab comes back. */
  #back(): void {
    const w = this.#work;
    if (w === undefined || this.#channel === undefined || this.view.editor !== "ready") return;
    this.#cameBack = w.connected().then((at) => {
      if (at !== undefined) this.#update({ note: { text: keptBack(at) } });
    }, () => undefined).then(() => { this.#cameBack = undefined; });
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
    this.#unwritten = true;
    this.#fromEditor();
  }

  #fromEditor(): void {
    const e = this.#o.editor;
    const wasReady = this.view.editor === "ready";
    if (this.#check !== undefined && this.#check.state !== "done" && e.dirty) this.#editedMeanwhile = true;
    this.#update({ editor: e.status, ...(e.error !== undefined ? { editorError: e.error } : {}), dirty: e.dirty || this.#unwritten, ...(e.name !== undefined ? { name: e.name } : {}) });
    if (!wasReady && e.status === "ready") {
      this.#back();
      this.#afterReady();
    }
  }

  /** The state the host half keeps for this panel. */
  state(): PanelState {
    const v = this.view;
    const hidden = !this.#front || (this.#o.doc ?? (typeof document === "undefined" ? undefined : document))?.hidden === true;
    return {
      app: this.#o.app.id, ...(this.#session !== undefined ? { session: this.#session } : {}),
      fetched: v.fetched === "checking" ? "absent" : v.fetched === "unbundled" ? "failed" : v.fetched, ready: v.editor === "ready", hidden, dirty: v.dirty,
      ...(v.name !== undefined ? { name: v.name } : {}),
      ...(v.target !== undefined ? { target: v.target.kind === "path" ? v.target.path : `${v.target.name} (picked${v.target.writable ? "" : ", read-only"})` } : {}),
      ...(v.target?.kind === "grant" && v.target.writable ? { picked: { token: v.target.token, name: v.target.name } } : {}),
      ...(v.held !== undefined ? { held: v.held.name } : {}),
      activeAt: this.#activeAt,
    };
  }

  #push(): void {
    void this.#channel?.send({ op: "state", state: this.state() }).catch(() => undefined);
  }

  /** The person used the panel. */
  touched(): void {
    this.#activeAt = (this.#o.now ?? Date.now)();
    this.#push();
  }

  /** Reads where the download stands; starts the editor if it is already there. Connects to the host half. */
  async init(): Promise<void> {
    if (this.#o.view !== true) void this.#connect();
    if (this.#o.bundle !== undefined) {
      const b = await this.#o.bundle().catch(() => undefined);
      if (this.#disposed) return;
      if (b === undefined) return this.#update({ fetched: "unbundled" });
      this.#update({ fetched: "ready" });
      await this.#o.beforeStart?.().catch(() => undefined);
      void this.#o.editor.start(b.base, b.load, b.files);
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

  /** "Get the editor" (and its retry): the person's own press fetches the download. */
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
    await this.#o.beforeStart?.().catch(() => undefined);
    const load = glueLoaderOf(this.#o.api, this.#o.app);
    await (load === undefined ? this.#o.editor.start(base) : this.#o.editor.start(base, load));
  }

  #afterReady(): void {
    // Documents (WordCraft) starts with no document: one is made when nothing was opened meanwhile.
    if (this.#o.app.id !== "wordcraft" || this.#o.view === true) return;
    const blank = () => {
      if (this.#disposed || this.view.name !== undefined || this.#opening > 0) return;
      // Its own work may still be on the way back.
      if (this.#cameBack !== undefined) return void this.#cameBack.then(blank);
      void this.#o.editor.call("execute", ["file.new", {}]).catch(() => undefined);
    };
    setTimeout(blank, this.#o.newAfterMs ?? 1500);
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
        void this.#tellVerdict();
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
        if (bytes === undefined) throw new Error("no file came with the open");
        const file = bytes;
        this.#arriving++;
        return reply(await this.#serial(async (): Promise<OpenAnswer> => {
          // Unsaved work is never replaced unasked, and a waiting open never replaces a document opened after it was asked for.
          if (this.view.dirty && m.discard !== true) return { opened: false, reason: `${this.view.name ?? "the open document"} has unsaved changes`, unsaved: true };
          if (m.at !== undefined && this.#openedAt > m.at) return { opened: false, reason: `${this.view.name ?? "another document"} was opened since` };
          return this.#openBytes(m.name, file, m.path !== undefined ? { kind: "path", path: m.path } : undefined, m.discard === true, { notes: m.notes, blocked: m.blocked, openId: m.openId, was: m.was });
        }).finally(() => void this.#arriving--));
      }
      case "call": {
        const wasDirty = this.view.dirty, saves = savesInPage(m.method, m.args);
        // What a bot has the editor itself save stays in the page: no file holds it.
        if (saves) this.#stillUnsaved(wasDirty);
        this.#relaying++;
        this.#work?.touched();
        const result = await e.call(m.method, m.args).finally(() => void this.#relaying--);
        if (saves) this.#stillUnsaved(wasDirty);
        return reply({ result });
      }
      case "save":
        return reply(await this.save(false, m.replace === true));
      case "copy": {
        const r = await this.#whileChecking(() => this.#serial(async () => {
          // A copy made before the round trip of the opened document has been made is made after it.
          await this.#ensureChecked();
          return e.copy(m.format, m.name);
        }));
        return reply({ name: r.name }, r.bytes);
      }
      case "adopt":
        await this.#serial(async () => {
          this.#was = m.was;
          this.#update({ target: { kind: "path", path: m.path }, name: baseName(m.path) });
          this.#o.editor.saved(baseName(m.path));
          await this.#o.editor.bindActive(baseName(m.path));
        });
        return reply({ ok: true });
    }
  }

  /** A document handed to the editor: from the host half (a path), or from the person's Open… (a read-only pick). It is the
   *  open document, and where Save writes, only once the editor has shown it (see `Editor.open`): until then, and if it
   *  never does, the name and the save target stay as they were. `notes`, `blocked` and `openId` are what the host half
   *  said of the file (shared/save-guard.ts). */
  openBytes(name: string, bytes: Uint8Array, target?: Target, notes?: string[], blocked?: string, openId?: string): Promise<OpenAnswer> {
    return this.#serial(() => this.#openBytes(name, bytes, target, false, { notes, blocked, openId }));
  }

  async #openBytes(name: string, bytes: Uint8Array, target?: Target, discard = false, said: { notes?: string[]; blocked?: string; openId?: string; was?: string } = {}): Promise<OpenAnswer> {
    this.#opening++;
    try {
      const r = await this.#o.editor.open(name, bytes, discard);
      if (!r.opened) {
        this.#update({ note: { text: `${name} wasn't opened: ${r.reason}`, error: true } });
        return r;
      }
      this.#openedAt = (this.#o.now ?? Date.now)();
      // From here this is the document the guard speaks of: what an earlier open found is dropped.
      const notes = said.notes ?? [];
      this.#unwritten = false;
      this.#blocked = said.blocked;
      this.#openId = said.openId;
      this.#was = said.was;
      this.#verdict = undefined;
      this.#checkId++;
      this.#check = undefined;
      // What the host half found in the file that a save can't keep is said with the open, with a way out. An open with nothing
      // to say says nothing: the file's name in the bar is the panel's one title.
      this.#update({ name, dirty: false, note: notes.length > 0 ? { text: [`Opened ${name}.`, ...notes].join(" "), ...(notes.some(offersSaveAs) ? { saveAs: true } : {}) } : undefined, ...(target !== undefined ? { target } : { target: undefined }) });
      // The editor's own list has confirmed the document: the round trip asks it for a copy of that one.
      if (target?.kind === "path" && said.blocked === undefined && GUARDED.includes(extOf(target.path))) this.#startCheck(bytes, target.path);
      void this.#work?.opened(target?.kind === "path" ? target.path : target?.path ?? target?.token);
      return { opened: true };
    } finally {
      this.#opening--;
    }
  }

  /** The editor's round trip of the document just opened, with nothing changed: what the editor fails to take in is what its
   *  in-place save would lose, whatever the person does to the document after. Queued after the open (the person works at
   *  once; a Save or a copy that comes first makes it itself) and only for a file that has a path of its own. When it can't
   *  be made (the document isn't a package this reads, the editor gives no copy of the document it confirmed, it times out,
   *  or the person changed the document before it came back) nothing is known, and the host half falls back to comparing
   *  each save with the original package (so there a deletion by the person is refused too). */
  #startCheck(bytes: Uint8Array, path: string): void {
    this.#editedMeanwhile = this.#o.editor.dirty;
    this.#check = { id: this.#checkId, bytes, path, state: "waiting" };
    void this.#serial(() => this.#ensureChecked());
  }

  /** Makes the round trip if it hasn't been made (inside the line of opens and saves). */
  async #ensureChecked(): Promise<void> {
    const c = this.#check;
    if (c === undefined || c.state === "done") return;
    await (c.run ??= this.#runCheck(c));
  }

  async #runCheck(c: Check): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<{ fallback: true; why: string }>((r) => (timer = setTimeout(() => r({ fallback: true, why: "the editor took too long to hand over a copy" }), CHECK_MAX_MS)));
    try {
      const result = await Promise.race([this.#roundTrip(c.bytes, c.path, c.id), late]);
      c.state = "done";
      this.#judged(c.path, c.id, result);
    } catch (e) {
      c.state = "done";
      this.#judged(c.path, c.id, { fallback: true, why: e instanceof Error ? e.message : String(e) });
    } finally {
      clearTimeout(timer);
    }
  }

  async #roundTrip(bytes: Uint8Array, path: string, id: number): Promise<{ kinds: string } | { passed: true } | { fallback: true; why?: string }> {
    const original = await buildManifest(bytes);
    if (original === undefined || original.partial) return { fallback: true, why: "the opened file can't be read as a package" };
    if (this.#editedMeanwhile || id !== this.#checkId) return { fallback: true, why: "the document was changed or replaced before the copy was made" };
    // The copy is made of the document the editor shows, which must be the one confirmed; it has a name of its own, so the
    // editor never takes it for a save of the open file.
    const stem = baseName(path).replace(/\.[^.]*$/, "");
    const trip = await this.#o.editor.copy(extOf(path), `${stem} (check).${extOf(path)}`, true);
    if (id !== this.#checkId || this.#editedMeanwhile) return { fallback: true, why: "the document was changed or replaced while the copy was made" };
    const made = await buildManifest(trip.bytes);
    if (made === undefined || made.partial) return { fallback: true, why: "the editor's copy can't be read as a package" };
    const kinds = lostInRoundTrip(original, made);
    return kinds === "" ? { passed: true } : { kinds };
  }

  /** The open's note while nothing has replaced it: the one it said, or (an open with nothing to say leaves none) its line. */
  #openNote(): NonNullable<PanelView["note"]> | undefined {
    const n = this.view.note;
    if (n === undefined) return this.view.name !== undefined ? { text: `Opened ${this.view.name}.` } : undefined;
    return n.text.startsWith("Opened ") ? n : undefined;
  }

  /** The round trip's result: said in the note, kept for the Save that refuses, and told to the host half. A result for an
   *  open that has been replaced is dropped. */
  #judged(path: string, id: number, result: { kinds: string } | { passed: true } | { fallback: true; why?: string }): void {
    if (id !== this.#checkId || this.#disposed) return;
    if ("kinds" in result) {
      this.#blocked = result.kinds;
      const n = this.#openNote();
      if (n !== undefined) this.#update({ note: { text: `${n.text} ${keptNote(result.kinds)}`, saveAs: true } });
    } else if ("fallback" in result) {
      // Said plainly: from here each save is compared with the original, so a deliberate removal is refused too. (A file the host
      // half already said it can't read is told that, not this.)
      const n = this.#openNote();
      if (n !== undefined && !n.text.includes(UNREADABLE_NOTE) && !n.text.includes(TOO_BIG_NOTE)) this.#update({ note: { ...n, text: `${n.text} ${FALLBACK_NOTE}` } });
    }
    this.#verdict = { path, result };
    void this.#tellVerdict();
  }

  async #tellVerdict(): Promise<void> {
    const v = this.#verdict;
    if (v === undefined) return;
    await this.#channel?.request({ op: "checked", path: v.path, ...(this.#openId !== undefined ? { id: this.#openId } : {}), result: v.result }, undefined, { timeoutMs: 10_000 }).then(() => undefined, () => undefined);
  }

  /** Shows "Checking what the editor kept…" while a job that waits for the round trip is waiting for it. */
  async #whileChecking<T>(job: () => Promise<T>): Promise<T> {
    const waiting = this.#check !== undefined && this.#check.state !== "done";
    if (waiting) this.#update({ busy: CHECKING });
    try {
      return await job();
    } finally {
      if (waiting && this.view.busy === CHECKING) this.#update({ busy: undefined });
    }
  }

  /** Open…: the person picks a file (the pick first, inside their press), read through its media URL. */
  async open(): Promise<void> {
    const files = this.#o.api.files;
    const a = this.#o.app;
    if (files?.pickOpen === undefined || files.url === undefined) return this.#update({ note: { text: "Open… isn't available here.", error: true } });
    const picked = await files.pickOpen({ filters: [{ name: a.title, extensions: [...a.writes, ...a.importOnly] }] });
    if ("cancelled" in picked) return;
    const g = picked.grants[0];
    if (g === undefined) return;
    // The pick says the file's size: one past what a panel opens is refused before it is read.
    if (g.size !== undefined && g.size > OPEN_MAX) return this.#update({ note: { text: `${g.name} is ${Math.round(g.size / 1024 / 1024)} MB; the Office panels open files of up to ${Math.round(OPEN_MAX / 1024 / 1024)} MB.`, error: true } });
    try {
      this.#update({ busy: `Opening ${g.name}…` });
      const res = await fetch(files.url(g.token));
      if (!res.ok) throw new Error(`reading ${g.name} failed (${res.status})`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      await this.openBytes(g.name, bytes, { kind: "grant", token: g.token, name: g.name, writable: false });
    } catch (e) {
      this.#update({ note: { text: message(e), error: true } });
    } finally {
      this.#update({ busy: undefined });
    }
  }

  /** Rename…: the document's own file gets another name, in its folder; what is open stays as it is, unsaved changes too. Only for a file opened from
   *  MOSS's folders: one picked with Open… or Save as… is known here by its permission only. */
  async rename(typed: string): Promise<boolean> {
    return this.#whileChecking(() => this.#serial(async () => {
      const t = this.view.target;
      const ch = this.#channel;
      if (t?.path === undefined) return false;
      try {
        const to = renamedPath(t.path, typed);
        if (to === t.path) return true;
        if (ch === undefined) throw new Error("the Office plugin isn't connected; try again in a moment");
        await this.#ensureChecked();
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
    }));
  }

  /** The copy of the unsaved work that a save of the document makes needless: named with the save, it goes with it though the panel is closed at once. */
  #ofWork(): { kept?: string } {
    const kept = this.#work?.copy;
    return kept === undefined ? {} : { kept };
  }

  /** `was`: what the file held when it was opened or last saved here, for a save over the document's own file; answers what it holds now. */
  async #write(to: Target, bytes: Uint8Array, own: { was?: string; replace?: boolean; kept?: string } = {}): Promise<string | undefined> {
    const ch = this.#channel;
    if (ch === undefined) throw new Error("the Office plugin isn't connected; try again in a moment");
    const wire = to.kind === "path" ? { kind: "path" as const, path: to.path } : { kind: "grant" as const, token: to.token };
    let answer: WriteAnswer | undefined;
    try {
      answer = (await ch.request({ op: "write", to: wire, ...({ made: (globalThis as any).__made, at: Date.now() } as object), ...(own.was !== undefined ? { was: own.was } : {}), ...(own.replace === true ? { replace: true } : {}), ...(own.kept !== undefined ? { kept: own.kept } : {}) }, bytes, { timeoutMs: WRITE_MS })).msg as WriteAnswer | undefined;
    } catch (e) {
      if ((e as { code?: unknown }).code === "timeout") throw new Error(`the write didn't answer in ${WRITE_MS / 1000} s; it may still complete`);
      throw e;
    }
    if (answer?.ok === false) throw new SaveRefused(answer.refused);
    if (own.kept !== undefined) this.#work?.written(own.kept);
    return answer?.was;
  }

  /** Save: to the document's own file, in its own format; anything else goes to Save as… (from the person's press), or
   *  is refused with why (a bot's). Never reports a save that didn't happen. */
  async save(fromPress = true, replace = false): Promise<SaveAnswer> {
    const r = await this.#whileChecking(() => this.#serial(() => this.#save(fromPress, replace)));
    return "saveAs" in r ? this.saveAs(r.saveAs) : r;
  }

  /** The save itself, run after any open ahead of it: the plan (name, target, format) is read here, not when Save was pressed. */
  async #save(fromPress: boolean, replace: boolean): Promise<SaveAnswer | { saveAs: string }> {
    const a = this.#o.app;
    // A refused Save leaves the panel as unsaved as it was: the editor's own Save counts the document as saved, but nothing was.
    const wasDirty = this.view.dirty;
    const plan = planSave(a, { name: this.view.name ?? "", ...(this.view.target !== undefined ? { target: this.view.target } : {}) });
    if (plan.action === "save-as") {
      if (fromPress) return { saveAs: plan.suggestedName };
      return { saved: false, reason: `${plan.reason}; save it with a path ending .${a.native}` };
    }
    const planned = { name: this.view.name, target: this.view.target };
    await this.#ensureChecked();
    // A file the editor can't write back whole is never written over, whatever it hands over: said before it is asked.
    if (this.#blocked !== undefined && plan.target.kind === "path") return this.#refuse({ kinds: this.#blocked }, false);
    try {
      this.#update({ busy: "Saving…" });
      // The editor calls the document saved as it hands it over; it is unsaved here, and has its copy, until the file is written.
      this.#stillUnsaved(wasDirty);
      const m0 = Date.now();
      const r = await this.#o.editor.save(plan.format);
      (globalThis as any).__made = Date.now() - m0;
      if (!looksLike(plan.format, r.bytes)) throw new Error(`the editor's file isn't a .${plan.format} file, so nothing was written`);
      // The document the plan was made for must still be the open one: nothing else may have moved the name or the target.
      if (this.view.name !== planned.name || this.view.target !== planned.target) throw new Error(DIFFERENT_DOCUMENT);
      this.#was = await this.#write(plan.target, r.bytes, { ...(this.#was !== undefined ? { was: this.#was } : {}), replace, ...this.#ofWork() });
      const to = plan.target.kind === "path" ? plan.target.path : plan.target.name;
      this.#unwritten = false;
      this.#o.editor.saved(targetName(plan.target));
      this.#fromEditor();
      this.#update({ note: { text: `Saved to ${to}.` } });
      return { saved: true, name: targetName(plan.target), to };
    } catch (e) {
      if (e instanceof SaveRefused) return this.#refuse(e.refused, wasDirty);
      this.#stillUnsaved(wasDirty);
      this.#update({ note: { text: `Not saved: ${message(e)}`, error: true } });
      return { saved: false, reason: message(e) };
    } finally {
      this.#update({ busy: undefined });
    }
  }

  /** A Save refused with the file as it was: the line, what is missing, and Save as… offered. With `stillUnsaved`, the document
   *  was unsaved before the Save, and the editor's own Save ran and counted it as saved: it isn't, so it stays unsaved here
   *  (a document that was clean stays clean: no unsaved prompt that wasn't there). */
  #refuse(r: Refused, stillUnsaved: boolean): SaveAnswer {
    if (stillUnsaved) this.#unwritten = true;
    this.#update({ ...(stillUnsaved ? { dirty: true } : {}), note: { text: refusalLine(r), error: true, saveAs: true, ...(r.how === undefined ? { missing: r.kinds } : {}) } });
    return { saved: false, reason: refusalText(r), ...(r.how === "changed" ? { changed: r.by ?? {} } : {}) };
  }

  /** Save as…: the person picks where (the pick first, inside their press), in a format the editor writes. The
   *  document's Save writes there from now on. */
  async saveAs(suggested?: string): Promise<SaveAnswer> {
    const files = this.#o.api.files;
    const a = this.#o.app;
    const no = (reason: string, shown = true): SaveAnswer => {
      if (shown) this.#update({ note: { text: reason, error: true } });
      return { saved: false, reason };
    };
    if (files?.pickSave === undefined) return no("Save as… isn't available here.");
    const name = suggested ?? `${baseName(this.view.name ?? a.untitled).replace(/\.[^.]*$/, "")}.${a.native}`;
    let picked;
    try {
      picked = await files.pickSave({ suggestedName: name, filters: [{ name: a.title, extensions: [...a.writes] }] });
    } catch (e) {
      const reason = pickRefused(e);
      this.#update({ note: { text: reason, error: true, saveAs: true } });
      return no(reason, false);
    }
    if ("cancelled" in picked) return no("cancelled", false);
    const g: FileGrant | undefined = picked.grants[0];
    if (g === undefined) return no("nothing was picked", false);
    const f = saveAsFormat(a, g.name);
    if ("refused" in f) return no(f.refused);
    return this.#serial(() => this.#saveAsTo(g, f.format, no));
  }

  async #saveAsTo(g: FileGrant, format: string, no: (reason: string, shown?: boolean) => SaveAnswer): Promise<SaveAnswer> {
    const f = { format };
    const wasDirty = this.view.dirty;
    try {
      this.#update({ busy: "Saving…" });
      // In the document's own format it is the editor's own save that is written there: a copy leaves the editor calling the
      // document changed, though every change is in the file.
      const own = wasDirty && this.view.target !== undefined && extOf(this.view.name ?? "") === f.format;
      this.#stillUnsaved(wasDirty);
      const r = own ? await this.#o.editor.save(f.format) : await this.#o.editor.copy(f.format, g.name, false, wasDirty);
      if (!looksLike(f.format, r.bytes)) throw new Error(`the editor's file isn't a .${f.format} file, so nothing was written`);
      const { path } = g as { path?: string };
      const target: Target = { kind: "grant", token: g.token, name: g.name, writable: true, ...(path !== undefined ? { path } : {}) };
      this.#was = await this.#write(target, r.bytes, this.#ofWork());
      this.#unwritten = false;
      this.#blocked = undefined;
      // The document has a file of its own now: the round trip for the file it was opened from is over.
      this.#checkId++;
      this.#o.editor.saved(g.name);
      await this.#o.editor.bindActive(g.name);
      this.#fromEditor();
      this.#update({ target, name: g.name, note: { text: `Saved as ${g.name}.` } });
      return { saved: true, name: g.name, to: g.name };
    } catch (e) {
      this.#stillUnsaved(wasDirty);
      return no(`Not saved: ${message(e)}`);
    } finally {
      this.#update({ busy: undefined });
    }
  }

  /** The file the editor handed over (an export, its own Save As), kept where the person picks: never the open file. */
  async saveHeld(): Promise<void> {
    const held = this.view.held;
    const files = this.#o.api.files;
    if (held === undefined) return;
    if (files?.pickSave === undefined) return this.#update({ note: { text: "Save as… isn't available here.", error: true } });
    const ext = extOf(held.name);
    let picked;
    try {
      picked = await files.pickSave({ suggestedName: held.name, ...(ext !== "" ? { filters: [{ name: ext.toUpperCase(), extensions: [ext] }] } : {}) });
    } catch (e) {
      return this.#update({ note: { text: pickRefused(e), error: true } });
    }
    if ("cancelled" in picked) return;
    const g = picked.grants[0];
    if (g === undefined) return;
    try {
      await this.#write({ kind: "grant", token: g.token, name: g.name, writable: true }, held.bytes);
      this.#update({ held: undefined, note: { text: `Saved ${g.name}.` } });
    } catch (e) {
      this.#update({ note: { text: `Not saved: ${message(e)}`, error: true } });
    }
  }

  dismissHeld(): void {
    this.#update({ held: undefined, note: undefined });
  }

  /** The panel's session became known (or changed): the host half learns it from the channel's meta, so the channel is
   *  opened again with it. The document, its state and the editor stay as they are. */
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
    for (const u of this.#undo.splice(0)) u();
    void this.#channel?.close("the panel closed").catch(() => undefined);
    this.#channel = undefined;
  }
}
