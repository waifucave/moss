// One panel's side of the copies of unsaved work (kept-store.ts has them). While a document has changes that aren't saved, a copy of it is handed to
// the plugin's half in the engine: only after something was done to it, a while after the last one, and when the person's hands are off it, because
// the editor makes its file on the page's own thread. The panel that comes back in the same tab gets its work back by itself; the same file opened
// anywhere else says that there is a copy, and the person keeps or discards it. Saved, or put away, the copy is gone.
import { KEPT_MAX, type KeptFound, type KeptOf, type KeptToHost } from "../shared/kept-wire";

export interface KeptCopy extends KeptFound { bytes: Uint8Array }
export type KeptOffer = KeptFound;

/** The least between two copies; after one that took the editor long, `RESTS` times as long as it took. */
export const EVERY_MS = 15_000;
const RESTS = 40;
/** The hands are off it for so long: a copy that takes no time needs a breath only, one that isn't known yet or holds the page needs a pause, and
 *  one that takes over a second waits until the person is away from it. */
const BREATH_MS = 800, PAUSE_MS = 3_000, AWAY_MS = 30_000;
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
  /** A copy of the changes is on this computer: they are there again when this page stops. */
  kept = false;
  /** The document is as the copy has it. */
  get current(): boolean { return this.kept && !this.#touched; }

  #tab?: string;
  #disk = false;
  #id: string = crypto.randomUUID();
  #unsaved = false;
  #touched = false;
  #busy = false;
  #ended = false;
  #tooLarge = false;
  #sent?: string;
  #sentOnDisk = false;
  #hand = 0;
  #down = false;
  #left = false;
  #last?: number;
  #took?: number;
  #timer?: ReturnType<typeof setInterval>;
  readonly #off: (() => void)[] = [];

  constructor(private readonly o: KeptSource) {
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

  #now(): number { return (this.o.now ?? Date.now)(); }

  /** Which tab this panel is in, and whether its copies may lie on the disk (never those of a private chat). */
  place(tab: string | undefined, disk: boolean): void {
    this.#tab = tab;
    this.#disk = disk;
    if (this.kept && disk !== this.#sentOnDisk) this.#touched = true;
  }

  /** Something was done to the document, by the person or a bot. */
  touched(): void {
    this.#hand = this.#now();
    this.#left = false;
    if (this.#touched) return;
    this.#touched = true;
    if (this.kept) this.o.changed();
  }

  /** The panel's state changed: from the first change to the save, copies are made. */
  look(): void {
    if (this.#busy || this.#ended) return;
    const unsaved = this.o.unsaved();
    if (unsaved === this.#unsaved) return;
    this.#unsaved = unsaved;
    if (!unsaved) return this.#let();
    this.#touched = true;
    this.#timer ??= setInterval(() => void this.tick(), LOOK_MS);
  }

  /** The document has nothing unsaved any more: its copy goes. */
  #let(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    const id = this.#id, had = this.#sent !== undefined || this.kept;
    this.#id = crypto.randomUUID();
    this.#sent = this.#last = undefined;
    this.#touched = this.#tooLarge = false;
    if (had) void this.o.ask({ op: "kept-drop", id }).catch(() => undefined);
    if (this.kept) { this.kept = false; this.o.changed(); }
  }

  #due(): boolean {
    const now = this.#now(), took = this.#took;
    if (this.#last !== undefined && now - this.#last < Math.max(EVERY_MS, (took ?? 0) * RESTS)) return false;
    if (this.#down) return false;
    const off = now - this.#hand;
    if (took !== undefined && took > LONG_MS) return off >= AWAY_MS || (this.#left && off >= PAUSE_MS);
    return off >= (took !== undefined && took <= QUICK_MS ? BREATH_MS : PAUSE_MS);
  }

  /** Looks whether a copy is due (its own clock asks every second). */
  async tick(): Promise<void> {
    if (!this.#unsaved || !this.#touched || this.#busy || this.#ended || this.#tooLarge || this.offer !== undefined || this.o.doc?.hidden === true || !this.o.ready() || !this.#due()) return;
    await this.#copy();
  }

  async #copy(): Promise<void> {
    this.#busy = true;
    this.#touched = false;
    try {
      const got = await this.o.take();
      this.#last = this.#now();
      if (got === undefined || this.#ended) return;
      const { bytes, tookMs, ...of } = got;
      this.#took = tookMs;
      if (bytes.length > KEPT_MAX) {
        this.#tooLarge = true;
        this.kept = false;
        return;
      }
      const is = await sum(bytes);
      if (is === undefined || is !== this.#sent || this.#sentOnDisk !== this.#disk) {
        const disk = this.#disk;
        await this.o.ask({ op: "kept-save", id: this.#id, of: { ...of, app: this.o.app, ...(this.#tab !== undefined ? { tab: this.#tab } : {}) }, disk }, bytes);
        this.#sent = is;
        this.#sentOnDisk = disk;
      }
      this.kept = true;
    } catch {
      // No channel, or an editor that didn't answer: tried again. What is there from before stays, but it isn't the work as it is now.
      this.#last = this.#now();
      this.#touched = true;
      this.kept = false;
    } finally {
      this.#busy = false;
      if (!this.#ended) { this.look(); this.o.changed(); }
    }
  }

  async #find(by: { tab?: string; file?: string; fresh?: true }): Promise<KeptFound | undefined> {
    return ((await this.o.ask({ op: "kept-find", app: this.o.app, ...by })).msg as { kept?: KeptFound | null } | undefined)?.kept ?? undefined;
  }

  /** The editor is up and the plugin's half answers. The first time, with nothing open, this tab's own work comes back: answers when it is from. A new
   *  document made outside a session is offered. A file that was opened before anybody answered is asked about now. */
  async connected(): Promise<number | undefined> {
    if (this.#unasked !== undefined) return void (await this.opened(this.#unasked));
    if (this.#came || this.#ended || !this.o.empty()) return undefined;
    this.#came = true;
    const own = await this.#find(this.#tab !== undefined ? { tab: this.#tab } : { fresh: true }).catch(() => void (this.#came = false));
    if (own === undefined || this.#ended || !this.o.empty()) return undefined;
    if (this.#tab === undefined) return void this.#show(own);
    if ((await this.#open(own)) === undefined) return own.at;
    return void (this.o.empty() && this.#show(own));
  }

  /** `file` was opened here: a copy of it that no panel is working on is offered. */
  async opened(file: string | undefined): Promise<void> {
    this.offer = this.#unasked = undefined;
    if (file === undefined) return;
    const found = await this.#find({ file }).catch(() => void (this.#unasked = file));
    if (found !== undefined && !this.#ended) this.#show(found);
  }
  #came = false;
  #unasked?: string;

  #show(k: KeptFound): void {
    this.offer = k;
    this.o.changed();
  }

  async #open(k: KeptFound): Promise<string | undefined> {
    this.#busy = true;
    try {
      const { bytes } = await this.o.ask({ op: "kept-read", id: k.id });
      if (bytes === undefined) throw new Error("this copy isn't there any more");
      const why = await this.o.restore({ ...k, bytes });
      if (why !== undefined) return why;
      this.#id = k.id;
      this.#sent = await sum(bytes);
      this.#sentOnDisk = this.#disk;
      this.#last = this.#now();
      this.#touched = false;
      this.kept = this.#unsaved = true;
      this.offer = undefined;
      this.#timer ??= setInterval(() => void this.tick(), LOOK_MS);
      return undefined;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    } finally {
      this.#busy = false;
      this.look();
      this.o.changed();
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
    if (offer !== undefined) void this.o.ask({ op: "kept-drop", id: offer.id }).catch(() => undefined);
    this.o.changed();
  }

  /** The person puts the document away with its changes: its copy goes with it, and no other is made. */
  async forget(): Promise<void> {
    this.dispose();
    await this.o.ask({ op: "kept-drop", id: this.#id }).catch(() => undefined);
  }

  dispose(): void {
    this.#ended = true;
    clearInterval(this.#timer);
    this.#timer = undefined;
    for (const off of this.#off.splice(0)) off();
  }
}
