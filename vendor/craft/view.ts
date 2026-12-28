// A file that is only looked at in a Craft editor (the `file.view` spot, the library's file beside its list). The editor is handed the
// file's bytes, a piece at a time, from the part that shows it: it knows no path, no save goes anywhere, and typing, pasting and
// dropping don't reach it. Its own buttons still do, so a document one of them changed is opened again as it was.

export interface ViewPiece { id: string; ask: number; at: number; dataBase64: string; next?: number }
export interface ViewProps {
  /** Another one: another file. */
  id: string;
  name: string;
  extension?: string;
  piece?: ViewPiece;
  /** Asks for the piece that begins at `at`; -1: all are here. */
  onNeed?: (id: string, ask: number, at: number) => void;
}

export interface ViewEditor {
  readonly status: string;
  readonly dirty: boolean;
  open(name: string, bytes: Uint8Array, discard?: boolean): Promise<{ opened: true } | { opened: false; reason: string; restarting?: true }>;
  restart?(afterMs?: number): void;
  onChange(fn: () => void): () => void;
}

export interface ViewSays { shown?: string; failed?: true; /** Why, in the editor's part's own words. */ why?: string; /** What the person did in the editor was dropped. */ dropped?: true }

/** How soon after a press or a key a change is the person's; an editor that calls a document changed by itself is left alone. */
const PERSONS_MS = 3_000;

/** An editor answers only while its page shows. */
const outOfSight = (): boolean => globalThis.document?.hidden === true;

export class FileView {
  says: ViewSays = {};
  #want?: { id: string; name: string };
  #ask = Date.now();
  #at = 0;
  #pieces: Uint8Array[] = [];
  #bytes?: Uint8Array<ArrayBuffer>;
  #shown?: string;
  #busy = false;
  #ended = false;
  #touched = -Infinity;
  readonly #off: () => void;

  constructor(private readonly editor: ViewEditor, private readonly tell: () => void, private readonly now: () => number = Date.now) {
    this.#off = editor.onChange(() => {
      if (editor.dirty && !this.#busy && this.#shown !== undefined && this.now() - this.#touched < PERSONS_MS) {
        this.#shown = undefined;
        this.#touched = -Infinity;
        this.says = { ...this.says, dropped: true };
        this.tell();
      }
      void this.#show();
    });
    globalThis.document?.addEventListener("visibilitychange", this.#seen);
  }

  readonly #seen = () => void this.#show();

  end(): void {
    this.#ended = true;
    this.#off();
    globalThis.document?.removeEventListener("visibilitychange", this.#seen);
  }

  /** The person asks for the file once more. */
  again(): void {
    if (this.says.failed !== true) return;
    this.says = {};
    this.tell();
    void this.#show();
  }

  touched(): void { this.#touched = this.now(); }

  give(p: ViewProps): void {
    // give() is also called directly from React effects. Never pass a reader's promise
    // back to React as the cleanup function for this piece.
    const need = (at: number) => { p.onNeed?.(p.id, this.#ask, at); };
    if (p.id !== this.#want?.id) {
      this.#want = { id: p.id, name: p.name };
      this.#ask++;
      this.#at = 0;
      this.#pieces = [];
      this.#bytes = undefined;
      this.says = {};
      this.tell();
      return need(0);
    }
    const piece = p.piece;
    if (piece === undefined || piece.id !== p.id || piece.ask !== this.#ask || piece.at !== this.#at || this.#bytes !== undefined) return;
    this.#pieces.push(Uint8Array.from(atob(piece.dataBase64), (c) => c.charCodeAt(0)));
    if (piece.next !== undefined) {
      this.#at = piece.next;
      return need(piece.next);
    }
    const all = new Uint8Array(this.#pieces.reduce((n, b) => n + b.length, 0));
    let n = 0;
    for (const b of this.#pieces) { all.set(b, n); n += b.length; }
    this.#pieces = [];
    this.#bytes = all;
    need(-1);
    void this.#show();
  }

  async #show(): Promise<void> {
    const want = this.#want, bytes = this.#bytes;
    if (this.#busy || this.#ended || outOfSight() || want === undefined || bytes === undefined || this.#shown === want.id || this.says.failed === true || this.editor.status !== "ready") return;
    this.#busy = true;
    // The editor gets a copy: the file is opened from these again.
    const r = await this.editor.open(want.name, bytes.slice(), true).catch((e: unknown) => ({ opened: false as const, reason: e instanceof Error ? e.message : String(e) }));
    this.#busy = false;
    if (this.#ended) return;
    if (!r.opened && "restarting" in r && r.restarting === true) return this.editor.restart?.(0);
    // Its page went out of sight meanwhile, where no editor answers: once it is seen again.
    if (!r.opened && outOfSight()) return;
    if (this.#want === want) {
      if (!r.opened) console.warn(`[view] ${want.name} wasn't shown: ${r.reason}`);
      if (r.opened) this.#shown = want.id;
      this.says = r.opened ? { ...this.says, shown: want.id } : { failed: true, ...(r.reason === "" ? {} : { why: shortWhy(r.reason) }) };
      this.tell();
    }
    void this.#show();
  }
}

/** A reason without the parts that are for a log: what stands in brackets, and what follows the first sentence. */
export function shortWhy(reason: string): string {
  const s = reason.split(/ \(|; |\. /)[0]!.trim().replace(/\.$/, "");
  return s === "" ? "" : `${s[0]!.toUpperCase()}${s.slice(1)}.`;
}

const LOOKS = new Set(["PageUp", "PageDown", "Home", "End", "Escape"]);
const ARROWS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
const WITH_COMMAND = new Set(["c", "a", "f", "0", "+", "-", "="]);

/** Keeps what changes a document from the editor: keys other than those that move, find, zoom and copy, and all text, pasting and
 *  dropping. `press`: false where a press on the canvas moves what is drawn there (a drawing), so none reaches it, nor an arrow. */
export function onlyLooks(win: Pick<Window, "addEventListener" | "removeEventListener">, canvas: EventTarget | undefined, press: boolean, touched: () => void): () => void {
  const stop = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };
  const key = (e: Event) => {
    const k = e as KeyboardEvent, command = k.metaKey || k.ctrlKey;
    if (LOOKS.has(k.key) || (press && ARROWS.has(k.key)) || (command && !k.altKey && WITH_COMMAND.has(k.key.toLowerCase()))) return touched();
    // The window's own (Tab to the next control, a press of a button by the keyboard) go on, but not to the editor.
    if (k.key === "Tab" || command || !(k.target === canvas || (k.target as { tagName?: string } | null)?.tagName === "INPUT" || (k.target as { tagName?: string } | null)?.tagName === "TEXTAREA")) return e.stopImmediatePropagation();
    stop(e);
  };
  const pointer = (e: Event) => { if (e.target !== canvas) return; if (press) touched(); else stop(e); };
  const all: [string, (e: Event) => void][] = [
    ["keydown", key],
    ...["beforeinput", "paste", "cut", "drop", "dragover", "compositionstart"].map((t): [string, (e: Event) => void] => [t, stop]),
    ...["pointerdown", "mousedown", "dblclick", "touchstart"].map((t): [string, (e: Event) => void] => [t, pointer]),
  ];
  const options = { capture: true, passive: false };
  for (const [t, f] of all) win.addEventListener(t, f, options);
  return () => { for (const [t, f] of all) win.removeEventListener(t, f, options); };
}
