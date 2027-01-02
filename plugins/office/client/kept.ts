// One panel's side of the copies of unsaved work (kept-store.ts has them). While a document has changes that aren't saved, a copy of it is handed to
// the plugin's half in the engine: only after something was done to it, a while after the last one, and when the person's hands are off it, because
// the editor makes its file on the page's own thread. The panel that comes back in the same tab gets its work back by itself; the same file opened
// anywhere else says that there is a copy, and the person keeps or discards it: never over changes made meanwhile, which would go with "Keep". Saved, or
// put away, the copy is gone.
import { KEPT_MAX, type KeptFound, type KeptOf, type KeptToHost } from "../shared/kept-wire";

/** What the panel says of a document whose copy would be larger than the largest that is kept (`KEPT_MAX`). */
export const keptNot = (name: string): string => `${name} takes more than ${KEPT_MAX / 1024 / 1024} MB, so no copy of its unsaved changes is kept: save it often`;

export interface KeptCopy extends KeptFound { bytes: Uint8Array }
export type KeptOffer = KeptFound;

/** The least between two copies; after one that took the editor long, `RESTS` times as long as it took. */
export const EVERY_MS = 15_000;
const RESTS = 40;
/** The hands are off it for so long: a copy that takes no time needs a breath only, one that isn't known yet or holds the page needs a pause, and
 *  one that takes over a second waits until the person is away from it. */
const BREATH_MS = 800, PAUSE_MS = 3_000, AWAY_MS = 30_000;
/** Somebody who never goes away from such a document has a copy at a longer pause, once the last one is this old. */
const OLD_MS = 5 * 60_000, REST_MS = 8_000;
/** A copy says how the work is while what was done since is no older than this. */
export const FRESH_MS = 60_000;
/** A document that came back stands when its page is still there after this. */
const STANDS_MS = 5_000;
const QUICK_MS = 100, LONG_MS = 1_000;
const LOOK_MS = 1_000;

type Doc = Pick<Document, "hidden" | "addEventListener" | "removeEventListener"> & { defaultView?: Pick<Window, "addEventListener" | "removeEventListener"> | null };

export interface KeptSource {
  app: string;
  doc?: Doc;
  now?: () => number;
  /** The document has changes that no file holds. */
  unsaved(): boolean;
  /** The panel has nothing open and nothing is on its way to it. */
  empty(): boolean;
  /** Nothing else is being done with the document now. */
  ready(): boolean;
  /** The document as it stands, or nothing when it has just been saved. `tookMs`: how long the editor was at it. */
  take(): Promise<(Omit<KeptOf, "app" | "tab"> & { bytes: Uint8Array; tookMs?: number }) | undefined>;
  /** Opens the copy as the document it is of, unsaved, with its own file as it is. Answers why not. */
  restore(copy: KeptCopy): Promise<string | undefined>;
  /** Asks the plugin's half; rejects while there is no channel. */
  ask(m: KeptToHost, bytes?: Uint8Array): Promise<{ msg: unknown; bytes?: Uint8Array }>;
  changed(): void;
  /** The document is too large for a copy: said once, until it is saved or another is open. */
  large?(): void;
  /** Its first copy may hold the page for seconds: it is made while the person is away, as every one that takes long. */
  slow?: true;
}

const sum = async (bytes: Uint8Array): Promise<string | undefined> => {
  const d = await globalThis.crypto?.subtle?.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>).catch(() => undefined);
  return d === undefined ? undefined : String.fromCharCode(...new Uint8Array(d));
};

export class KeptWork {
  /** What a bot is told while the person is asked. */
  static readonly ASKING = "the person is being asked whether to keep changes that weren't saved; try again once they have answered";
  /** What waits for the person's word. */
  offer: KeptOffer | undefined;
  /** The last copy went well: it is how the work was a moment ago. */
  #made = false;
  /** The document is as the copy has it. */
  get current(): boolean { return this.#made && !this.#touched; }
  /** The changes have a copy: as they stand, as they were a moment ago, or as they were longer ago (what was done since would be lost). */
  get state(): "current" | "behind" | "older" | undefined {
    if (this.current) return "current";
    if (this.#made && this.#now() - this.#since <= FRESH_MS) return "behind";
    return this.#sent === undefined ? undefined : "older";
  }
  /** What the hold says of it (`useHoldAwake`'s `kept`). While there is none the hold says "older": nothing of the work is safe yet, but a copy may be on
   *  its way, so the panel has to hear when the person closes it with its changes. */
  get kept(): boolean | "older" { const is = this.state; return is === "older" ? is : is !== undefined; }

  #tab?: string;
  #disk = false;
  #id: string = crypto.randomUUID();
  readonly #panel: string = crypto.randomUUID();
  #unsaved = false;
  #touched = false;
  /** When the first thing was done that the copy hasn't. */
  #since = 0;
  #told: string | undefined;
  /** Copies the person is asked about once nothing in the panel is unsaved, and those of them that have waited (they are looked at again first). */
  #waiting: KeptFound[] = [];
  readonly #late = new Set<string>();
  #looking = false;
  #stands?: ReturnType<typeof setTimeout>;
  #busy = false;
  #copying = false;
  /** The document was saved while its copy was on its way. */
  #over = false;
  #ended = false;
  /** The person put the document away with its changes: nothing more of it is handed over. */
  #away = false;
  /** The work that is coming back now. */
  #coming?: Promise<unknown>;
  #tooLarge = false;
  #sent?: string;
  /** A copy under this name was handed over, whether or not its answer came. */
  #handed = false;
  #sentOnDisk = false;
  #hand = 0;
  #down = false;
  #left = false;
  #last?: number;
  #took?: number;
  #timer?: ReturnType<typeof setInterval>;
  readonly #off: (() => void)[] = [];

  constructor(private readonly o: KeptSource) {
    if (o.slow === true) this.#took = LONG_MS + 1;
    const doc = o.doc;
    if (doc === undefined) return;
    const on = (at: Pick<Document, "addEventListener" | "removeEventListener"> | Pick<Window, "addEventListener" | "removeEventListener">, type: string, fn: () => void) => {
      at.addEventListener(type, fn, true);
      this.#off.push(() => at.removeEventListener(type, fn, true));
    };
    for (const type of ["keydown", "beforeinput", "paste", "cut", "drop", "compositionend"]) on(doc, type, () => this.touched());
    on(doc, "pointerdown", () => { this.#down = true; this.touched(); });
    for (const type of ["pointerup", "pointercancel"]) on(doc, type, () => { this.#down = false; this.touched(); });
    for (const type of ["wheel", "pointermove"]) on(doc, type, () => { this.#hand = this.#now(); this.#left = false; });
    if (doc.defaultView) on(doc.defaultView, "blur", () => { this.#left = true; this.#down = false; });
  }

  #tell(): void { this.#told = this.state; this.o.changed(); }

  /** To the plugin's half, with who says it: one copy is one panel's. */
  #say(m: KeptToHost, bytes?: Uint8Array): Promise<{ msg: unknown; bytes?: Uint8Array }> {
    return this.o.ask({ ...m, by: { panel: this.#panel, ...(this.#tab !== undefined ? { tab: this.#tab } : {}) } }, bytes);
  }

  #now(): number { return (this.o.now ?? Date.now)(); }

  /** Which tab this panel is in, and whether its copies may lie on the disk (never those of a private chat). */
  place(tab: string | undefined, disk: boolean): void {
    this.#tab = tab;
    this.#disk = disk;
    if (this.#sent !== undefined && disk !== this.#sentOnDisk) this.#behind();
  }

  /** Something was done to the document, by the person or a bot. */
  touched(): void {
    this.#hand = this.#now();
    this.#left = false;
    if (this.#touched) return;
    this.#behind();
    if (this.#made) this.#tell();
  }

  #behind(): void {
    if (!this.#touched) this.#since = this.#now();
    this.#touched = true;
  }

  /** The panel's state changed: from the first change to the save, copies are made. */
  look(): void {
    if (this.#ended) return;
    const unsaved = this.o.unsaved();
    if (this.#busy) {
      // Saved while its copy is on its way: the plugin's half hears at once that it goes, as the panel may be closed before that copy is done.
      if (!unsaved && this.#copying && !this.#over) {
        this.#over = true;
        if (this.#handed) void this.#say({ op: "kept-drop", id: this.#id }).catch(() => undefined);
      }
      return;
    }
    // Something was done to the document under the question: it goes, and is asked once that is saved.
    if (unsaved && this.offer !== undefined) {
      this.#late.add(this.offer.id);
      this.#waiting.unshift(this.offer);
      this.offer = undefined;
      this.#tell();
    }
    if (unsaved === this.#unsaved) return;
    this.#unsaved = unsaved;
    if (!unsaved) {
      this.#let();
      return void this.#next();
    }
    this.#behind();
    this.#timer ??= setInterval(() => void this.tick(), LOOK_MS);
  }

  /** The name of the copy the plugin's half has of the work: a save of the document says it, and the copy goes with that. */
  get copy(): string | undefined { return this.#handed || this.#sent !== undefined ? this.#id : undefined; }

  /** The document was written to its file, and the copy `id` went with that. */
  written(id: string): void {
    if (this.#ended || id !== this.#id) return;
    // A later one is on its way: it holds no more than the file does, and goes too, as the panel may be closed before it is done.
    if (this.#copying) {
      this.#over = true;
      void this.#say({ op: "kept-drop", id }).catch(() => undefined);
      return;
    }
    this.#id = crypto.randomUUID();
    this.#handed = this.#made = false;
    this.#sent = this.#last = undefined;
    // What was changed while it was being written has no copy yet.
    this.#behind();
  }

  /** The document has nothing unsaved any more: its copy goes. */
  #let(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    const id = this.#id, had = this.#sent !== undefined || this.#handed;
    this.#id = crypto.randomUUID();
    this.#handed = false;
    this.#sent = this.#last = undefined;
    this.#touched = this.#tooLarge = false;
    if (had) void this.#say({ op: "kept-drop", id }).catch(() => undefined);
    this.#made = false;
    if (had || this.#told !== this.state) this.#tell();
  }

  #due(): boolean {
    const now = this.#now(), took = this.#took;
    if (this.#last !== undefined && now - this.#last < Math.max(EVERY_MS, (took ?? 0) * RESTS)) return false;
    if (this.#down) return false;
    const off = now - this.#hand;
    if (took !== undefined && took > LONG_MS) return off >= AWAY_MS || (this.#left && off >= PAUSE_MS) || (off >= REST_MS && now - (this.#last ?? this.#since) >= OLD_MS);
    return off >= (took !== undefined && took <= QUICK_MS ? BREATH_MS : PAUSE_MS);
  }

  /** Looks whether a copy is due (its own clock asks every second). */
  async tick(): Promise<void> {
    if (this.#told !== this.state) this.#tell();
    if (!this.#unsaved || !this.#touched || this.#busy || this.#ended || this.#tooLarge || this.offer !== undefined || this.o.doc?.hidden === true || !this.o.ready() || !this.#due()) return;
    await this.#copy();
  }

  async #copy(): Promise<void> {
    this.#busy = this.#copying = true;
    this.#touched = false;
    try {
      const got = await this.o.take();
      this.#last = this.#now();
      if (got === undefined || this.#ended) return;
      const { bytes, tookMs, ...of } = got;
      this.#took = tookMs;
      if (bytes.length > KEPT_MAX) {
        this.#tooLarge = true;
        this.#made = false;
        this.o.large?.();
        return;
      }
      const is = await sum(bytes);
      if (this.#over || this.#away) return;
      if (is === undefined || is !== this.#sent || this.#sentOnDisk !== this.#disk) {
        const disk = this.#disk;
        const hand = () => {
          this.#handed = true;
          return this.#say({ op: "kept-save", id: this.#id, of: { ...of, app: this.o.app, ...(this.#tab !== undefined ? { tab: this.#tab } : {}) }, disk }, bytes);
        };
        if (((await hand()).msg as { taken?: boolean } | undefined)?.taken === true && !this.#over && !this.#away) {
          this.#id = crypto.randomUUID();
          await hand();
        }
        this.#sent = is;
        this.#sentOnDisk = disk;
      }
      this.#made = true;
    } catch {
      // No channel, or an editor that didn't answer: tried again. What is there from before stays, but it isn't the work as it is now.
      this.#last = this.#now();
      this.#behind();
      this.#made = false;
    } finally {
      this.#busy = this.#copying = false;
      if (!this.#ended) {
        // What was changed since that save is begun anew.
        if (this.#over) { this.#unsaved = false; this.#let(); }
        this.look();
        this.#tell();
      }
      this.#over = false;
    }
  }

  async #find(by: { tab?: string; file?: string; fresh?: true; id?: string; not?: string }): Promise<KeptFound | undefined> {
    return ((await this.#say({ op: "kept-find", app: this.o.app, ...by })).msg as { kept?: KeptFound | null } | undefined)?.kept ?? undefined;
  }

  /** The editor is up and the plugin's half answers. The first time, with nothing open, this tab's own work comes back: answers when it is from. It is
   *  asked about instead when its file changed since, when its page stopped as it came back, or when something was begun here meanwhile; so is a new
   *  document made outside a session. A file that was opened before anybody answered is asked about now. Later times (the connection was gone): the copy
   *  is this panel's again, or made anew where it isn't there any more. */
  async connected(): Promise<number | undefined> {
    if (this.#sent !== undefined) await this.#again();
    if (this.#unasked !== undefined) return void (await this.opened(this.#unasked));
    if (this.#came || this.#ended || (this.#tab === undefined && !this.o.empty())) return undefined;
    this.#came = true;
    const own = await this.#find(this.#tab !== undefined ? { tab: this.#tab } : { fresh: true }).catch(() => void (this.#came = false));
    if (own === undefined || this.#ended) return undefined;
    if (this.#tab !== undefined && this.o.empty() && own.changed !== true && own.stopped !== true && (await this.#open(own)) === undefined) {
      // One that waited for its question as the page stopped waits again.
      const other = await this.#find({ tab: this.#tab, not: own.id }).catch(() => undefined);
      if (other !== undefined) this.#ask(other);
      return own.at;
    }
    return void this.#ask(own);
  }

  async #again(): Promise<void> {
    const id = this.#id;
    const is = await this.#say({ op: "kept-hold", id }).then((r) => (r.msg as { there?: boolean } | undefined)?.there, () => undefined);
    if (is !== false || id !== this.#id || this.#ended) return;
    this.#id = crypto.randomUUID();
    this.#sent = undefined;
    this.#handed = false;
    this.#made = false;
    this.#behind();
    this.#tell();
  }

  /** `file` was opened here: a copy of it that no panel is working on is asked about. */
  async opened(file: string | undefined): Promise<void> {
    if (this.offer !== undefined) this.#waiting.unshift(this.offer);
    this.offer = this.#unasked = undefined;
    // Those of a file are found again when it is opened; a new document's would be asked about nowhere else.
    this.#waiting = this.#waiting.filter((k) => k.file === undefined);
    const found = file === undefined ? undefined : await this.#find({ file }).catch(() => void (this.#unasked = file));
    if (this.#ended) return;
    if (found !== undefined) this.#ask(found);
    else void this.#next();
  }
  #came = false;
  #unasked?: string;

  #ask(k: KeptFound): void {
    if (this.#ended || k.id === this.#id || k.id === this.offer?.id || this.#waiting.some((x) => x.id === k.id)) return;
    this.#waiting.push(k);
    void this.#next();
  }

  /** The next question, once nothing here is unsaved. */
  async #next(): Promise<void> {
    if (this.#looking || this.#ended || this.offer !== undefined) return;
    let k = this.#waiting[0];
    if (k === undefined) return;
    if (this.o.unsaved()) return void this.#late.add(k.id);
    if (this.#late.has(k.id)) {
      this.#looking = true;
      const id = k.id, now = await this.#find({ id }).catch(() => k);
      this.#looking = false;
      if (this.#ended || this.offer !== undefined || this.#waiting[0]?.id !== id) return void this.#next();
      if (this.o.unsaved()) return;
      this.#late.delete(id);
      if (now === undefined) { this.#waiting.shift(); return void this.#next(); }
      k = now;
    }
    this.#waiting.shift();
    this.offer = k;
    this.#tell();
  }

  #open(k: KeptFound): Promise<string | undefined> {
    const coming = this.#bring(k);
    this.#coming = coming;
    return coming.finally(() => { if (this.#coming === coming) this.#coming = undefined; });
  }

  async #bring(k: KeptFound): Promise<string | undefined> {
    this.#busy = true;
    try {
      const { bytes } = await this.#say({ op: "kept-read", id: k.id });
      if (bytes === undefined) throw new Error("this copy isn't there any more");
      const why = this.o.unsaved() ? "something here isn't saved" : await this.o.restore({ ...k, bytes });
      if (why !== undefined) {
        void this.#say({ op: "kept-hold", id: k.id }).catch(() => undefined);
        return why;
      }
      this.#id = k.id;
      const is = await sum(bytes);
      // Closed as it came back: no clock starts, and nobody says that it stands.
      if (this.#ended) return undefined;
      this.#sent = is;
      this.#sentOnDisk = this.#disk;
      this.#last = this.#now();
      this.#touched = false;
      this.#made = this.#unsaved = true;
      this.#stands = setTimeout(() => void this.#say({ op: "kept-hold", id: k.id }).catch(() => undefined), STANDS_MS);
      this.offer = undefined;
      this.#timer ??= setInterval(() => void this.tick(), LOOK_MS);
      return undefined;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    } finally {
      this.#busy = false;
      this.look();
      this.#tell();
    }
  }

  /** The person's "Keep": the copy is the document from now on, unsaved. Answers why it isn't. */
  async keep(): Promise<string | undefined> {
    const offer = this.offer;
    if (offer === undefined || this.#busy) return undefined;
    return this.#open(offer);
  }

  /** The person's "Discard". */
  discard(): void {
    const offer = this.offer;
    this.offer = undefined;
    if (offer !== undefined) void this.#say({ op: "kept-drop", id: offer.id }).catch(() => undefined);
    this.#tell();
    void this.#next();
  }

  /** The person puts the document away with its changes: its copy goes with it, one that is just being made too, and no other is made. Work that is
   *  still coming back is this document's once it is there, and its copy goes then. */
  async forget(): Promise<void> {
    this.#away = true;
    this.dispose();
    await this.#coming;
    await this.#say({ op: "kept-drop", id: this.#id }).catch(() => undefined);
  }

  dispose(): void {
    this.#ended = true;
    clearTimeout(this.#stands);
    clearInterval(this.#timer);
    this.#timer = undefined;
    for (const off of this.#off.splice(0)) off();
  }
}
