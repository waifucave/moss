// One Media panel's state and actions, apart from how it is drawn: its editor's build (MOSS's own, in the plugin's folder), the
// editor's start, the open project and where its Save writes, the media the project records and which of them were
// loaded, the person's Open…, Import…, Save and Save as…, and the channel to the host half that relays a bot's calls, reads the media
// from beside the project and carries every write.
//
// Rules kept here: opens, saves, copies, exports and adopts run one after another (a save's plan is taken after any open ahead of it,
// and the name and target are checked again after the editor's save); an open moves the panel's name and target only when the editor's
// own report confirmed it; the media a project records are loaded only through the host half's fence (files in the project's own
// folder or below it, by the name recorded) and never written; the panel's unsaved state is the shown project's own report, minus
// what the panel itself loaded for it.
import { openChannel, windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import type { Channel, FileGrant, PluginApi } from "@waifucave/moss-plugin-sdk";
import { baseName, OPEN_MAX, type MediaApp } from "../shared/apps";
import { classifyMedia, findRecorded } from "../shared/fence";
import { exportKindOf } from "../shared/exports";
import { guardPlan, looksLike, planSave, relocateMedia, targetName, type LoadedMedia, type Target } from "../shared/save";
import { CHANNEL, WHO_EVENT, type OpenAnswer, type PanelState, type SaveAnswer, type ToPanel, type WriteAnswer } from "../shared/wire";
import { glueLoaderOf, type EditorLike, type HeldFile } from "./editor";
import type { Bundled } from "../../../vendor/craft/bundle";
import { onSaveKey, pickRefused, savesInPage } from "../../../vendor/craft/save-key";
import { renamedPath } from "../../creative/shared/rename";
import { readFromPage } from "../../creative/client/large";
import { KeptWork, keptNot, type KeptCopy, type KeptOffer } from "../../office/client/kept";
import { keptBack } from "../../office/client/kept-offer";
import { inWords } from "../../office/client/said";

export interface MissingMedia { name: string; recorded: string; why: string }

export interface PanelView {
  /** "unbundled": the editor ships with MOSS (`MediaApp.bundled`), and this MOSS has no build of it. */
  fetched: PanelState["fetched"] | "unbundled";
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
  /** A question the person answers first (replacing unsaved work). */
  sheet?: { text: string };
  /** A file the editor handed over that nobody asked for (what the person exported): kept until they save it or put it away. */
  held?: HeldFile;
  /** The media the open project records that weren't loaded, and why. */
  missing: MissingMedia[];
  /** A copy of unsaved work of the project that was opened: the person keeps or discards it (plugins/office/client/kept.ts). `why`: "Keep" didn't work. */
  offer?: KeptOffer & { why?: string };
  /** The unsaved changes have a copy: as they stand now, as they were a moment ago, or as they were longer ago. */
  kept?: "current" | "behind" | "older";
}

type Api = Pick<PluginApi, "downloads" | "host" | "streams"> & { readonly files?: PluginApi["files"] };

export interface ControllerOptions {
  documentId?: string;
  /** A project of the person's own, in no session (MOSS's file tabs): its copies are found by its file, or as a new one's. `awaits`: a file is on its way to it. */
  aside?: { awaits: boolean };
  /** A clip opened as its own file tab starts a sequence. Ordinary project imports stay in the bin. */
  sequenceFrom?: string;
  api: Api;
  app: MediaApp;
  session?: string;
  editor: EditorLike;
  doc?: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;
  pollMs?: number;
  reconnectMs?: number;
  now?: () => number;
  /** MOSS's own build of the editor: when it answers a build, the editor starts from it and nothing is downloaded; when it
   *  answers none, the panel says this MOSS has no build of it. Left out: the manifest's download. */
  bundle?: () => Promise<Bundled | undefined>;
}

export const WRITE_MS = 40_000;
export const MEDIA_READ_MS = 60_000;

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 300);
export const unsavedReason = (name: string): string => `${name} has unsaved changes`;

/** The project's own file isn't what was opened or last saved here. */
class ChangedSince extends Error {
  constructor(readonly changed: Extract<WriteAnswer, { ok: false }>["changed"]) {
    super("the file was changed since it was opened or last saved here, and saving would undo that: open it again, or use Save as");
  }
}

export class PanelController {
  view: PanelView;
  readonly #o: ControllerOptions;
  readonly #listeners = new Set<() => void>();
  #channel?: Channel;
  #session?: string;
  /** What the project's own file held when it was opened or last saved here, as the host half said it: handed back with a save. */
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
  #openedAt = 0;
  #queue: Promise<unknown> = Promise.resolve();
  /** The project changed elsewhere than its own file: unsaved until a Save of it, an open or an adopt. */
  #stale = false;
  /** A bot's calls the editor is answering: a save it makes meanwhile is the bot's. */
  #relaying = 0;
  #sheet?: (yes: boolean) => void;
  /** Whether the project was opened with footage in its item list (a project that records footage is never saved in place: see guardPlan). */
  #openedFootage = false;
  /** The files loaded for the open project: the editor's virtual path and the tree path they were read from. */
  #loaded: LoadedMedia[] = [];
  /** The copy of what isn't saved: the project alone, never its media. */
  readonly #work: KeptWork;
  /** Files the host half sent that the editor hasn't shown yet. */
  #arriving = 0;
  readonly #undo: (() => void)[] = [];

  constructor(o: ControllerOptions) {
    this.#o = o;
    this.#session = o.session;
    this.#activeAt = (o.now ?? Date.now)();
    this.view = { fetched: "checking", size: o.app.size, editor: o.editor.status, dirty: o.editor.dirty, missing: [] };
    this.#work = this.#keeping();
    this.#undo.push(o.editor.onChange(() => this.#fromEditor()));
    if (o.editor.onHeld !== undefined) this.#undo.push(o.editor.onHeld((held) => this.#update({ held })));
    // The editor's own Save writes nothing: the panel's Save is what the person meant (a bot has MediaSave for it).
    this.#undo.push(o.editor.onOwnSave(() => {
      this.#stillUnsaved(true);
      if (this.#relaying === 0 && this.view.busy === undefined) void this.save();
    }));
    const doc = o.doc ?? (typeof document === "undefined" ? undefined : document);
    if (doc !== undefined) {
      const vis = () => this.#push();
      doc.addEventListener("visibilitychange", vis);
      this.#undo.push(() => doc.removeEventListener("visibilitychange", vis));
      // The save key is the panel's Save (vendor/craft/save-key.ts).
      this.#undo.push(onSaveKey(doc, (as) => {
        if (!this.#front || this.view.busy !== undefined || this.view.sheet !== undefined || this.view.editor !== "ready") return;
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
      empty: () => o.aside?.awaits !== true && this.#arriving === 0 && this.view.target === undefined && this.view.name === undefined && !this.view.dirty,
      ready: () => this.view.editor === "ready" && this.view.busy === undefined && this.view.sheet === undefined && this.#relaying === 0 && this.#arriving === 0,
      take: () => this.#serial(async () => {
        if (!this.view.dirty) return undefined;
        const format = a.copies[0]!, target = this.view.target, name = `${baseName(this.view.name ?? a.untitled).replace(/\.[^.]*$/, "")}.${format}`;
        // An editor may take a project it gave a copy of for saved.
        this.#stale = true;
        const began = Date.now();
        const r = await o.editor.copy(name, true);
        const tookMs = Date.now() - began;
        this.#fromEditor();
        if (!looksLike(format, r.bytes)) throw new Error(`the editor's copy isn't a .${format} file`);
        const file = target?.kind === "path" ? target.path : target?.token;
        return {
          name, bytes: relocateMedia(r.bytes, this.#loaded).bytes, tookMs, ...(file !== undefined ? { file } : {}), ...(this.#was !== undefined ? { was: this.#was } : {}),
          target: { to: target, footage: this.#openedFootage, media: this.#loaded.map((m) => m.tree), picked: this.#picked },
        };
      }),
      restore: (copy) => this.#serial(() => this.#restore(copy)),
      ask: (m, bytes) => (this.#channel === undefined ? Promise.reject(new Error("the Media plugin isn't connected; try again in a moment")) : this.#channel.request(m, bytes, { timeoutMs: WRITE_MS })),
      changed: () => {
        const w = this.#work;
        this.#update({ offer: w.offer, kept: w.state });
      },
      large: () => this.#update({ note: { text: keptNot(this.view.name ?? a.untitled) } }),
    });
  }

  /** Media picked with Import… since the project was opened: where they lie is known to MOSS alone, which gives them again to this permission while it lasts. */
  #picked: { name: string; token: string }[] = [];
  /** Those of them that a project that came back couldn't get again. */
  #lost: string[] = [];

  /** The copy is the project from now on, unsaved, with the file it is of as its own. Its media are read again from where they are: those beside the
   *  project, those that were brought in from MOSS's folders, and those picked with Import… while their permission lasts. One that can't be read is named. */
  async #restore(copy: KeptCopy): Promise<string | undefined> {
    if (this.view.offer === undefined && this.view.name !== undefined) return "another project was opened";
    if (this.view.dirty) return "something here isn't saved";
    const said = (copy.target ?? {}) as { to?: Target; footage?: boolean; media?: string[]; picked?: { name: string; token: string }[] };
    const r = await this.#o.editor.open(copy.name, copy.bytes, false);
    if (!r.opened) return r.reason;
    this.#openedAt = (this.#o.now ?? Date.now)();
    this.#openedFootage = said.footage === true;
    this.#stale = true;
    this.#loaded = [];
    this.#steps = [];
    this.#was = copy.was;
    this.#update({ name: copy.name, target: said.to, dirty: true, missing: [], note: undefined });
    const beside = said.to?.kind === "path" ? said.to.path : undefined;
    await this.#loadMedia(beside, new TextDecoder().decode(copy.bytes)).catch((e: unknown) => this.#step(`media: ${message(e)}`));
    const files = this.#o.api.files, e = this.#o.editor, called = (path: string) => baseName(path).toLowerCase();
    this.#picked = said.picked ?? [];
    const again = [
      ...(said.media ?? []).map((tree) => ({ name: baseName(tree), tree, read: () => readFromPage(files!, tree) })),
      ...this.#picked.map((p) => ({ name: p.name, tree: undefined, read: () => this.#readPicked(p) })),
    ];
    if (this.#o.app.relinks && files !== undefined && this.view.missing.length > 0) for (const { name, tree, read } of again) {
      try {
        const row = (await e.mediaRows()).find((x) => x.status !== "online" && x.status !== "generated" && called(x.path || x.name) === called(name));
        if (row === undefined) continue;
        const imp = await e.importMedia(name, await read());
        if (!(await e.relink(row.item, imp.path)).online) continue;
        await e.dropImported(imp.items.filter((id) => id !== row.item)).catch(() => undefined);
        if (tree !== undefined) this.#loaded = [...this.#loaded, { virtual: imp.path, tree }];
        this.#update({ missing: this.view.missing.filter((x) => called(x.recorded || x.name) !== called(name)) });
      } catch (err) {
        this.#step(`${tree ?? name}: ${message(err)}`);
      }
    }
    const from = new Set(this.#picked.map((p) => called(p.name)));
    this.#lost = this.view.missing.filter((x) => from.has(called(x.recorded || x.name))).map((x) => x.name);
    if (this.#lost.length > 0) this.#update({ missing: this.view.missing.map((x) => (from.has(called(x.recorded || x.name)) ? { ...x, why: "it was picked with Import… and can't be read any more" } : x)), note: { text: this.#pickAgain(), error: true } });
    this.#fromEditor();
    return undefined;
  }

  /** What a project that came back says of the media it couldn't get again. */
  #pickAgain(): string { return `${this.#lost.join(", ")} came from your own files and can't be read any more: pick it again with Import…`; }

  async #readPicked(p: { name: string; token: string }): Promise<Uint8Array> {
    const url = this.#o.api.files?.url;
    if (url === undefined) throw new Error("no way to read it");
    const res = await fetch(url(p.token));
    if (!res.ok) throw new Error(`reading ${p.name} failed (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** The editor is up and the host half answers: work that wasn't saved in this tab comes back. */
  #back(): void {
    if (this.#channel === undefined || this.view.editor !== "ready") return;
    void this.#work.connected().then((at) => { if (at !== undefined) this.#update({ note: this.#lost.length > 0 ? { text: [keptBack(at), inWords(this.#pickAgain())].join(windowLanguage().startsWith("ja") ? "" : " "), error: true } : { text: keptBack(at) } }); }, () => undefined);
  }

  /** Which tab the panel is in, and whether its chat is a private one (not known: it is taken for one). */
  setPlace(tab: string | undefined, privateChat: boolean | undefined): void {
    if (this.#o.aside !== undefined) return this.#work.place(undefined, true);
    this.#work.place(tab ?? [this.#session, this.#o.documentId ?? this.#o.app.id].join("/"), privateChat === false);
  }

  async keepOffer(): Promise<void> {
    const why = await this.#work.keep(), offer = this.#work.offer;
    if (why !== undefined && offer !== undefined) this.#update({ offer: { ...offer, why } });
  }
  discardOffer(): void { this.#work.discard(); }
  /** The person closes the panel with its changes: their copy goes too. */
  async forget(): Promise<void> { await this.#work.forget(); }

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
    this.#work.look();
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
      fetched: v.fetched === "unbundled" ? "failed" : v.fetched, ready: v.editor === "ready", hidden, dirty: v.dirty,
      ...(v.name !== undefined ? { name: v.name } : {}),
      ...(v.target !== undefined ? { target: v.target.kind === "path" ? v.target.path : `${v.target.name} (picked${v.target.writable ? "" : ", read-only"})` } : {}),
      ...(v.target?.kind === "grant" && v.target.writable ? { picked: { token: v.target.token, name: v.target.name } } : {}),
      ...(this.#loaded.length > 0 ? { media: this.#loaded.map((m) => m.tree) } : {}),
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

  async init(): Promise<void> {
    void this.#connect();
    if (this.#o.bundle !== undefined) {
      const b = await this.#o.bundle().catch(() => undefined);
      if (this.#disposed) return;
      if (b === undefined) return this.#update({ fetched: "unbundled" });
      this.#update({ fetched: "ready" });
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
        const ch = await openChannel(this.#o.api, CHANNEL, { app: this.#o.app.id, ...(this.#o.documentId ? { documentId: this.#o.documentId } : {}), ...(this.#session !== undefined ? { session: this.#session } : {}) });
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
        if (bytes === undefined) throw new Error("no file came with the open");
        const file = bytes;
        this.#arriving++;
        const answer = await this.#serial(async (): Promise<OpenAnswer> => {
          // Unsaved work is never replaced unasked, and a waiting open never replaces a project opened after it was asked for.
          if (this.view.dirty && m.discard !== true) return { opened: false, reason: unsavedReason(this.view.name ?? "the open project"), unsaved: true };
          if (m.at !== undefined && this.#openedAt > m.at) return { opened: false, reason: `${this.view.name ?? "another project"} was opened since` };
          return this.#openBytes(m.name, file, m.path !== undefined ? { kind: "path", path: m.path } : undefined, m.discard === true, m.was);
        }).finally(() => void this.#arriving--);
        await reply(answer);
        // The host holds the file for the frame that comes back once it has this answer; the editor restarts only after it.
        if (!answer.opened && answer.restarting === true) {
          await this.forget();
          e.restart();
        }
        return;
      }
      case "import": {
        if (bytes === undefined) throw new Error("no file came with the import");
        const file = bytes;
        this.#arriving++;
        this.#work.touched();
        const answer = await this.#serial(async (): Promise<OpenAnswer> => {
          try {
            const r = await this.#importOne(m.name, file, m.path);
            return { opened: true, note: r };
          } catch (err) {
            return { opened: false, reason: message(err) };
          }
        }).finally(() => void this.#arriving--);
        return reply(answer);
      }
      case "call": {
        const wasDirty = this.view.dirty;
        this.#relaying++;
        this.#work.touched();
        const result = await this.#call(m.method, m.args).finally(() => void this.#relaying--);
        // What a bot has the editor itself save stays in the page: no file holds it.
        if (savesInPage(m.method, m.args)) this.#stillUnsaved(wasDirty);
        return reply({ result });
      }
      case "save":
        return reply(await this.save(false, m.replace === true));
      case "copy": {
        const r = await this.#serial(async () => {
          const wasDirty = this.view.dirty;
          const got = await e.copy(m.name);
          // A copy elsewhere doesn't make the project's own file current.
          if (wasDirty) {
            this.#stale = true;
            this.#fromEditor();
          }
          return { name: got.name, bytes: relocateMedia(got.bytes, this.#loaded).bytes };
        });
        return reply({ name: r.name }, r.bytes);
      }
      case "export": {
        const kind = exportKindOf(this.#o.app, m.format);
        if (kind === undefined) return void (await reply.fail?.(`${m.format} isn't an export offered here`));
        try {
          const r = await this.#serial(() => e.exportAs(kind, m.resolution !== undefined ? { resolution: m.resolution } : undefined));
          return reply({ name: r.name }, r.bytes);
        } catch (err) {
          return void (await reply.fail?.(message(err)));
        }
      }
      case "adopt":
        await this.#serial(async () => {
          this.#stale = false;
          this.#was = undefined;
          this.#update({ target: { kind: "path", path: m.path }, name: baseName(m.path) });
          await e.saved(baseName(m.path));
          await e.bindActive();
          this.#fromEditor();
        });
        return reply({ ok: true });
    }
  }

  /** A bot's call to the editor. An inspect of the project also says which media were loaded from beside it and which weren't. */
  async #call(method: Extract<ToPanel, { op: "call" }>["method"], args: unknown[]): Promise<unknown> {
    // Which media were loaded from beside the project and which weren't, and why: the panel's own record, short.
    if (method === "inspect" && args[0] === "beside") return { beside: { loaded: this.#loaded.map((m) => ({ file: m.tree, editorPath: m.virtual })), missing: this.view.missing, steps: this.#steps } };
    const answer = await this.#o.editor.call(method === "request" ? "execute" : method, args);
    if (method === "inspect" && (args[0] === undefined || args[0] === "project") && answer !== null && typeof answer === "object") {
      return { ...answer, beside: { loaded: this.#loaded.map((m) => ({ file: m.tree, editorPath: m.virtual })), missing: this.view.missing } };
    }
    return answer;
  }

  openBytes(name: string, bytes: Uint8Array, target?: Target): Promise<OpenAnswer> {
    return this.#serial(() => this.#openBytes(name, bytes, target));
  }

  /** A project handed to the editor. It is the open project, and where Save writes, only once the editor has shown it. */
  async #openBytes(name: string, bytes: Uint8Array, target?: Target, discard = false, was?: string): Promise<OpenAnswer> {
    const r = await this.#o.editor.open(name, bytes, discard);
    if (!r.opened) {
      if (!r.unsaved && r.restarting !== true) this.#update({ note: { text: `${name} wasn't opened: ${r.reason}`, error: true } });
      return r;
    }
    this.#openedAt = (this.#o.now ?? Date.now)();
    this.#openedFootage = this.#o.app.saveGuard?.recordsFootage(bytes) === true;
    this.#stale = false;
    this.#loaded = [];
    this.#picked = [];
    this.#lost = [];
    this.#steps = [];
    this.#was = was;
    this.#update({ name, dirty: this.#o.editor.dirty, missing: [], note: { text: `Opened ${name}.` }, ...(target !== undefined ? { target } : { target: undefined }) });
    void this.#work.opened(target?.kind === "path" ? target.path : target?.token);
    const summary = await this.#loadMedia(target?.kind === "path" ? target.path : undefined, new TextDecoder().decode(bytes)).catch((e) => `its media couldn't be checked: ${message(e)}`);
    this.#update({ note: { text: `Opened ${name}.${summary !== "" ? ` ${summary}` : ""}`, ...(this.view.missing.length > 0 ? { error: true } : {}) } });
    return { opened: true, ...(summary !== "" ? { note: summary } : {}) };
  }

  /** What the last open did with each media item, in plain words (the rows read, the import, the relink, the drop, and any of them that
   *  failed and why): a failure there used to be swallowed, so a project could open with its clip missing and nothing said why. Said in
   *  a bot's inspect of the media loaded from beside the project. */
  #steps: string[] = [];
  #step(line: string): void {
    if (this.#steps.length < 40) this.#steps.push(line.slice(0, 240));
  }

  /** The media the open project records but the editor didn't find: each is read from beside the project when its recorded name is
   *  inside the project's folder (the host half's fence says so, and reads it), imported and linked; any other stays missing. */
  async #loadMedia(project: string | undefined, projectText = ""): Promise<string> {
    const e = this.#o.editor;
    const rows = await e.mediaRows();
    this.#step(`rows at open: ${rows.map((r) => `${r.item} ${r.name || r.path} ${r.status}`).join("; ") || "none"}`);
    const gone = rows.filter((r) => r.status !== "online" && r.status !== "generated");
    if (gone.length === 0) {
      await e.settle();
      return rows.length > 0 ? `${rows.length} media file(s), all online.` : "";
    }
    const loaded: LoadedMedia[] = [];
    const missing: MissingMedia[] = [];
    if (!this.#o.app.relinks) {
      // Footage the editor reports missing is never read from beside the project: its browser build has no relink. Said, not tried.
      const why = `${this.#o.app.title} can't relink footage in the browser, so it opens missing`;
      await e.settle();
      this.#update({ missing: gone.map((r) => ({ name: r.name, recorded: r.name, why })) });
      return `${gone.length} footage item(s) missing (${gone.map((r) => r.name).slice(0, 5).join(", ")}): ${why}.`;
    }
    for (const row of gone) {
      const recorded = row.path || row.name;
      const verdict = classifyMedia(recorded);
      if (project === undefined) {
        missing.push({ name: row.name || baseName(recorded), recorded, why: "the project was opened with Open…, so there is no folder to read its media from" });
        continue;
      }
      if (!verdict.inside) {
        // The host half is asked too, so the record of what was refused is its own (and its fence is the one that holds).
        await this.#readMedia(project, recorded).catch(() => undefined);
        missing.push({ name: row.name || baseName(recorded), recorded, why: verdict.why });
        continue;
      }
      try {
        const file = await this.#readMedia(project, recorded);
        const imp = await e.importMedia(baseName(verdict.rel), file.bytes);
        this.#step(`imported ${baseName(verdict.rel)} as ${imp.path}, items ${imp.items.join(",") || "none"}`);
        const linked = await e.relink(row.item, imp.path);
        this.#step(`relink item ${row.item} to ${imp.path}: ${linked.online ? "online" : `not online (${linked.why ?? "no reason"})`}`);
        // The import made an item of its own for the file; the project already has the one it records, now linked to the same file.
        if (linked.online) {
          const extra = imp.items.filter((id) => id !== row.item);
          await e.dropImported(extra).then(
            () => this.#step(`dropped the import's own item(s) ${extra.join(",") || "none"}`),
            (err: unknown) => this.#step(`could not drop the import's own item(s) ${extra.join(",")}: ${message(err)}`),
          );
        }
        if (linked.online) loaded.push({ virtual: imp.path, tree: file.path, recorded: findRecorded(projectText, verdict.rel) ?? recorded });
        else missing.push({ name: row.name || baseName(recorded), recorded, why: linked.why ?? "the editor didn't take the file" });
      } catch (err) {
        this.#step(`item ${row.item} (${recorded}) failed: ${message(err)}`);
        missing.push({ name: row.name || baseName(recorded), recorded, why: message(err) });
      }
    }
    this.#loaded = loaded;
    await e.settle();
    this.#update({ missing });
    const parts = [`${loaded.length} media file(s) loaded from beside the project`];
    if (missing.length > 0) parts.push(`${missing.length} missing (${missing.map((x) => `${x.name}: ${x.why}`).join("; ")}): use Import…`);
    return `${parts.join("; ")}.`;
  }

  /** One media file asked of the host half by the name the project records. */
  async #readMedia(project: string, recorded: string): Promise<{ bytes: Uint8Array; path: string }> {
    const ch = this.#channel;
    if (ch === undefined) throw new Error("the Media plugin isn't connected; try again in a moment");
    const got = await ch.request({ op: "media", project, recorded }, undefined, { timeoutMs: MEDIA_READ_MS });
    if (got.bytes === undefined) throw new Error("the host gave no file");
    return { bytes: got.bytes, path: String((got.msg as { path?: unknown } | null)?.path ?? "") };
  }

  /** A media file handed to the open project (by a bot or the Files panel): imported, never written. A missing item of the same name is linked to it. */
  async #importOne(name: string, bytes: Uint8Array, tree?: string): Promise<string> {
    const e = this.#o.editor;
    const rows = await e.mediaRows().catch(() => []);
    const first = tree !== undefined && tree === this.#o.sequenceFrom && !rows.length && !this.view.target && !this.view.dirty;
    const imp = await e.importMedia(name, bytes);
    if (tree !== undefined) this.#loaded = [...this.#loaded.filter((m) => m.virtual !== imp.path), { virtual: imp.path, tree }];
    if (first && e.app.id === "filmcraft") {
      const items = imp.items.length ? imp.items : (await e.mediaRows()).filter(row => row.path === imp.path).map(row => row.item);
      if (items.length) await e.call("execute", ["file.newSequenceFromClip", { items }]);
    }
    let linked = 0;
    for (const row of rows.filter((r) => r.status !== "online" && baseName(r.path || r.name).toLowerCase() === baseName(name).toLowerCase())) {
      if ((await e.relink(row.item, imp.path)).online) {
        linked++;
        this.#update({ missing: this.view.missing.filter((x) => x.name.toLowerCase() !== row.name.toLowerCase()) });
      }
    }
    this.#fromEditor();
    this.#update({ note: { text: `Imported ${baseName(name)}${linked > 0 ? ` and linked ${linked} missing item(s) to it` : ""}.` } });
    return `Imported ${baseName(name)}${linked > 0 ? `; ${linked} missing item(s) linked to it` : ""}.`;
  }

  /** Open…: the person picks a project (the pick first, inside their press), read through its media URL. */
  async open(): Promise<void> {
    const files = this.#o.api.files;
    const a = this.#o.app;
    if (files?.pickOpen === undefined || files.url === undefined) return this.#update({ note: { text: "Open… isn't available here.", error: true } });
    const picked = await files.pickOpen({ filters: [{ name: a.title, extensions: [...a.opens] }] });
    if ("cancelled" in picked) return;
    const g = picked.grants[0];
    if (g === undefined) return;
    if (g.size !== undefined && g.size > OPEN_MAX) return this.#update({ note: { text: `${g.name} is ${Math.round(g.size / 1024 / 1024)} MB; the Media panel opens files of up to ${Math.round(OPEN_MAX / 1024 / 1024)} MB.`, error: true } });
    try {
      this.#update({ busy: `Opening ${g.name}…` });
      const res = await fetch(files.url(g.token));
      if (!res.ok) throw new Error(`reading ${g.name} failed (${res.status})`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const target: Target = { kind: "grant", token: g.token, name: g.name, writable: false };
      let r = await this.openBytes(g.name, bytes, target);
      if (!r.opened && r.unsaved === true) {
        // Unsaved work is replaced only on the person's own yes.
        const yes = await this.#ask(`${r.reason}. Open ${g.name} in its place? The unsaved changes are lost.`);
        if (yes && this.#channel === undefined) this.#update({ note: { text: `${g.name} wasn't opened: the panel isn't connected to Media, and the unsaved changes are kept.`, error: true } });
        else if (yes) {
          r = await this.#serial(() => this.#openBytes(g.name, bytes, target, true));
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
      this.#update({ busy: undefined });
    }
  }

  /** Import…: the person picks media files (the pick first, inside their press); each is read and imported, never written. A picked
   *  file whose name is a missing item's is linked to it. */
  async importPicked(): Promise<void> {
    const files = this.#o.api.files;
    const a = this.#o.app;
    if (files?.pickOpen === undefined || files.url === undefined) return this.#update({ note: { text: "Import… isn't available here.", error: true } });
    const picked = await files.pickOpen({ filters: [{ name: "Media", extensions: [...a.imports] }], multiple: true });
    if ("cancelled" in picked) return;
    try {
      for (const g of picked.grants) {
        if (g.size !== undefined && g.size > OPEN_MAX) {
          this.#update({ note: { text: `${g.name} is ${Math.round(g.size / 1024 / 1024)} MB; the Media panel imports files of up to ${Math.round(OPEN_MAX / 1024 / 1024)} MB.`, error: true } });
          continue;
        }
        this.#update({ busy: `Importing ${g.name}…` });
        const bytes = await this.#readPicked(g);
        await this.#serial(async () => {
          await this.#importOne(g.name, bytes);
          this.#picked = [...this.#picked.filter((p) => p.name !== g.name), { name: g.name, token: g.token }];
        });
      }
    } catch (e) {
      this.#update({ note: { text: message(e), error: true } });
    } finally {
      this.#update({ busy: undefined });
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
      if (t?.kind !== "path") return false;
      try {
        const to = renamedPath(t.path, typed);
        if (to === t.path) return true;
        if (ch === undefined) throw new Error("the Media plugin isn't connected; try again in a moment");
        await ch.request({ op: "rename", from: t.path, to }, undefined, { timeoutMs: 30_000 });
        this.#o.editor.renamed(baseName(to));
        this.#update({ target: { kind: "path", path: to }, name: baseName(to), note: { text: `Renamed to ${baseName(to)}.` } });
        this.#work.touched();
        return true;
      } catch (e) {
        this.#update({ note: { text: `Not renamed: ${message(e)}`, error: true } });
        return false;
      }
    });
  }

  /** The copy of the unsaved work that a save of the document makes needless: named with the save, it goes with it though the panel is closed at once. */
  #ofWork(): { kept?: string } {
    const kept = this.#work.copy;
    return kept === undefined ? {} : { kept };
  }

  /** `was`: what the file held when it was opened or last saved here, for a save over the project's own file; answers what it holds now. */
  async #write(to: Target, bytes: Uint8Array, own: { was?: string; replace?: boolean; kept?: string } = {}): Promise<string | undefined> {
    const ch = this.#channel;
    if (ch === undefined) throw new Error("the Media plugin isn't connected; try again in a moment");
    const wire = to.kind === "path" ? { kind: "path" as const, path: to.path } : { kind: "grant" as const, token: to.token };
    let answer: WriteAnswer | undefined;
    try {
      answer = (await ch.request({ op: "write", to: wire, ...(own.was !== undefined ? { was: own.was } : {}), ...(own.replace === true ? { replace: true } : {}), ...(own.kept !== undefined ? { kept: own.kept } : {}) }, bytes, { timeoutMs: WRITE_MS })).msg as WriteAnswer | undefined;
    } catch (e) {
      if ((e as { code?: unknown }).code === "timeout") throw new Error(`the write didn't answer in ${WRITE_MS / 1000} s; it may still complete`);
      throw e;
    }
    if (answer?.ok === false) throw new ChangedSince(answer.changed);
    if (own.kept !== undefined) this.#work.written(own.kept);
    return answer?.was;
  }

  /** Save: to the project's own file (a .fcproj), or Save as… (from the person's press), or refused with why (a bot's). Never reports a
   *  save that didn't happen. */
  async save(fromPress = true, replace = false): Promise<SaveAnswer> {
    const r = await this.#serial(() => this.#save(fromPress, replace));
    return "saveAs" in r ? this.saveAs(r.saveAs) : r;
  }

  async #save(fromPress: boolean, replace: boolean): Promise<SaveAnswer | { saveAs: string }> {
    const a = this.#o.app;
    const plan = planSave(a, { name: this.view.name ?? "", ...(this.view.target !== undefined ? { target: this.view.target } : {}) });
    if (plan.action === "save-as") {
      if (fromPress) return { saveAs: plan.suggestedName };
      return { saved: false, reason: `${plan.reason}; save it with a path ending .${a.copies[0]}` };
    }
    const planned = { name: this.view.name, target: this.view.target };
    const wasDirty = this.view.dirty;
    try {
      this.#update({ busy: "Saving…" });
      const r = await this.#o.editor.save();
      if (!looksLike(plan.format, r.bytes)) throw new Error(`the editor's file isn't a .${plan.format} file, so nothing was written`);
      // A project that records footage is never written over its own file: the editor's own save took it as clean, what isn't on disk stays unsaved.
      const guarded = guardPlan(a, plan, r.bytes, this.#openedFootage);
      if (guarded.action === "save-as") {
        this.#stillUnsaved(wasDirty);
        this.#update({ note: { text: guarded.reason, error: true } });
        return fromPress ? { saveAs: guarded.suggestedName } : { saved: false, reason: guarded.reason };
      }
      // The project the plan was made for must still be the open one: nothing else may have moved the name or the target.
      if (this.view.name !== planned.name || this.view.target !== planned.target) throw new Error("The editor is showing a different project than the one this would save over: nothing was written.");
      // The clips loaded from beside the project are written back by the strings the project recorded for them (and nothing else changes).
      const bytes = relocateMedia(r.bytes, this.#loaded).bytes;
      this.#was = await this.#write(plan.target, bytes, { ...(this.#was !== undefined ? { was: this.#was } : {}), replace, ...this.#ofWork() });
      const to = plan.target.kind === "path" ? plan.target.path : plan.target.name;
      this.#stale = false;
      await this.#o.editor.saved(targetName(plan.target));
      this.#fromEditor();
      this.#update({ note: { text: `Saved to ${to}.` } });
      return { saved: true, name: targetName(plan.target), to };
    } catch (e) {
      // The editor may have taken its own save as the clean one: what isn't on disk stays unsaved here.
      this.#stillUnsaved(wasDirty);
      this.#update({ note: { text: `Not saved: ${message(e)}`, error: true } });
      return { saved: false, reason: message(e), ...(e instanceof ChangedSince ? { changed: e.changed } : {}) };
    } finally {
      this.#update({ busy: undefined });
    }
  }

  /** Save as…: the person picks where (the pick first, inside their press); a copy of the project in the format the editor writes.
   *  The project's name and target move there only once it is written. */
  async saveAs(suggested?: string): Promise<SaveAnswer> {
    const files = this.#o.api.files;
    const a = this.#o.app;
    const no = (reason: string, shown = true): SaveAnswer => {
      if (shown) this.#update({ note: { text: reason, error: true } });
      return { saved: false, reason };
    };
    if (files?.pickSave === undefined) return no("Save as… isn't available here.");
    const name = suggested ?? `${baseName(this.view.name ?? a.untitled).replace(/\.[^.]*$/, "")}.${a.copies[0]}`;
    let picked;
    try {
      picked = await files.pickSave({ suggestedName: name, filters: [{ name: a.title, extensions: [...a.copies] }] });
    } catch (e) {
      return no(pickRefused(e));
    }
    if ("cancelled" in picked) return no("cancelled", false);
    const g: FileGrant | undefined = picked.grants[0];
    if (g === undefined) return no("nothing was picked", false);
    const ext = g.name.slice(g.name.lastIndexOf(".") + 1).toLowerCase();
    if (!a.copies.includes(ext)) return no(`${a.title} saves ${a.copies.map((c) => `.${c}`).join(" or ")} files; choose a name ending in ${a.copies.map((c) => `.${c}`).join(" or ")}`);
    return this.#serial(() => this.#saveAsTo(g, ext, no));
  }

  async #saveAsTo(g: FileGrant, format: string, no: (reason: string, shown?: boolean) => SaveAnswer): Promise<SaveAnswer> {
    const wasDirty = this.view.dirty;
    try {
      this.#update({ busy: "Saving…" });
      const r = await this.#o.editor.copy(g.name);
      if (!looksLike(format, r.bytes)) throw new Error(`the editor's file isn't a .${format} file, so nothing was written`);
      const target: Target = { kind: "grant", token: g.token, name: g.name, writable: true };
      this.#was = await this.#write(target, relocateMedia(r.bytes, this.#loaded).bytes, this.#ofWork());
      this.#stale = false;
      // The copy's own bytes are what a later save of it is judged by.
      this.#openedFootage = false;
      await this.#o.editor.saved(g.name);
      await this.#o.editor.bindActive();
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

  /** The export the editor handed over, kept where the person picks: never the open project's own file. */
  async saveHeld(): Promise<void> {
    const held = this.view.held;
    const files = this.#o.api.files;
    if (held === undefined) return;
    if (files?.pickSave === undefined) return this.#update({ note: { text: "Save as… isn't available here.", error: true } });
    const ext = held.name.slice(held.name.lastIndexOf(".") + 1).toLowerCase();
    let picked;
    try {
      picked = await files.pickSave({ suggestedName: held.name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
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
    this.#work.dispose();
    this.#sheet?.(false);
    for (const u of this.#undo.splice(0)) u();
    void this.#channel?.close("the panel closed").catch(() => undefined);
    this.#channel = undefined;
  }
}
