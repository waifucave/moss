// One tab of the computer as the person sees it here, the same as on their phones: watched, it is its newest picture and each
// new one (`browser.picture`), and nothing is streamed. "Take over" starts its stream (tabs.ts) and holds the tab
// (`browser.take`), so that what the person does here goes to the page (`browser.input`); "Give back" ends both, and it is
// pictures again. Who may do any of it is the computer's to say.

import type { LinkPriority, LinkStream } from "../protocol/rtc-link";
import { browserDecoders, type TabStreamDecoders } from "./tab-stream";
import { type BrowserLink, type TabStreamInbox, TabWatch, type TabWatchOptions, type WatchState } from "./tabs";

export interface ViewerLink extends BrowserLink {
  openStream(label: string, priority: LinkPriority, meta?: unknown): LinkStream;
}

export type ViewState = WatchState | { kind: "pictures"; /** The page it is on has no picture yet. */ loading?: true };

/** The protocol's `TabInputEvent`s this page sends, in the page's own pixels. */
export type ViewerInput =
  | { kind: "mouse"; type: "down" | "up" | "move"; x: number; y: number; button?: "left" | "middle" | "right"; clicks?: number }
  | { kind: "wheel"; x: number; y: number; dx: number; dy: number }
  | { kind: "key"; type: "down" | "up"; key: string; modifiers?: string[] }
  | { kind: "ime"; text: string };

export interface TabViewerOptions extends Omit<TabWatchOptions, "onState"> {
  /** What is shown, whether the person has the tab, and a plain line about something that didn't work. */
  onChange(state: ViewState, held: boolean, note?: string): void;
  paceMs?: number;
}

/** How often a new picture is asked for: the pace of a bot's screen. */
const PACE_MS = 1_000;
const INPUT_LABEL = "browser.input";
/** How much text goes in one line (a line is at most 4 KiB). */
const TEXT_PIECE = 600;

const code = (e: unknown): unknown => (e as { code?: unknown } | undefined)?.code;
const words = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const line = (e: ViewerInput): Uint8Array => new TextEncoder().encode(`${JSON.stringify(e)}\n`);

export class TabViewer {
  readonly #link: ViewerLink;
  readonly #inbox: TabStreamInbox;
  readonly #tab: string;
  readonly #o: TabViewerOptions;
  readonly #decoders: TabStreamDecoders;
  #state: ViewState = { kind: "starting" };
  #note: string | undefined;
  #watch: TabWatch | undefined;
  #input: LinkStream | undefined;
  #sent: Promise<void> = Promise.resolve();
  #held = false;
  #changing = false;
  #left = false;
  #visible = true;
  /** The computer's MOSS gives no single pictures: the tab is streamed for as long as it is watched. */
  #older = false;
  #answered = false;
  #number: number | undefined;
  #wake: (() => void) | undefined;

  constructor(link: ViewerLink, inbox: TabStreamInbox, tab: string, o: TabViewerOptions) {
    this.#link = link;
    this.#inbox = inbox;
    this.#tab = tab;
    this.#o = o;
    this.#decoders = o.decoders ?? browserDecoders();
  }

  get state(): ViewState {
    return this.#state;
  }
  get held(): boolean {
    return this.#held;
  }
  get canTakeOver(): boolean {
    return this.#visible && !this.#left && !this.#held && !this.#changing && (this.#state.kind === "pictures" || this.#state.kind === "live");
  }

  /** A background tab has no viewer. Leave an explicit take alone until the person gives it back. */
  setVisible(visible: boolean): void {
    if (this.#left || this.#visible === visible) return;
    this.#visible = visible;
    this.#wake?.();
    if (this.#older && !this.#held && !this.#changing) {
      if (!visible) this.#endStream();
      else if (!this.#watch) {
        this.#watch = this.#stream();
        void this.#watch.start();
      }
    }
    this.#say();
  }

  /** The newest picture, and each new one, until the tab is closed or left. */
  async start(): Promise<void> {
    this.#say();
    while (!this.#left) {
      if (!this.#visible) {
        await new Promise<void>((done) => { this.#wake = done; });
        continue;
      }
      let wait = this.#o.paceMs ?? PACE_MS;
      if (this.#watch === undefined && !this.#changing) {
        try {
          const r = await this.#link.request<{ image?: { number: number; data: string }; loading?: true }>("browser.picture", { id: this.#tab, ...(this.#number === undefined ? {} : { after: this.#number }) });
          if (this.#left || !this.#visible) continue;
          this.#answered = true;
          const picture = r.image === undefined ? undefined : await this.#decoders.decodeImage(Uint8Array.from(atob(r.image.data), (c) => c.charCodeAt(0)));
          if (this.#left || !this.#visible || this.#watch !== undefined || this.#changing) picture?.close();
          else {
            if (picture !== undefined) {
              this.#number = r.image!.number;
              this.#o.onPicture(picture);
            }
            const loading = r.loading === true;
            if (loading) this.#number = undefined;
            if (this.#state.kind !== "pictures" || (this.#state.loading === true) !== loading) this.#set({ kind: "pictures", ...(loading ? { loading } : {}) });
          }
        } catch (e) {
          if (this.#left) return;
          if (!this.#visible) continue;
          if (!this.#answered && code(e) !== "offline" && code(e) !== "timeout") {
            this.#older = true;
            this.#watch = this.#stream();
            return this.#watch.start();
          }
          if (code(e) === "not_found") return this.#set({ kind: "ended", reason: "closed" });
          // Out of reach: it is asked again, and goes on by itself.
          if (this.#watch === undefined && !this.#changing) this.#set({ kind: "failed", message: words(e) });
          wait *= 4;
        }
      }
      if (this.#left || !this.#visible) continue;
      await new Promise<void>((done) => {
        const t = setTimeout(done, wait);
        this.#wake = () => {
          clearTimeout(t);
          done();
        };
      });
    }
  }

  /** The person takes the tab over: its stream starts, and the agent waits until they give it back. */
  async takeOver(): Promise<void> {
    if (!this.canTakeOver) return;
    this.#changing = true;
    this.#note = undefined;
    let watch = this.#watch;
    try {
      if (watch === undefined) {
        watch = this.#watch = this.#stream();
        await watch.start();
      }
      const stream = watch.stream;
      if (stream === undefined || this.#watch !== watch) throw new Error("no stream");
      await this.#link.request("browser.take", { id: this.#tab, stream });
      // Left, or the stream ended, while the computer answered: the tab isn't ours to hold.
      if (this.#left || this.#watch !== watch) {
        await this.#link.request("browser.giveBack", { id: this.#tab }).catch(() => undefined);
        return;
      }
      const input = (this.#input = this.#link.openStream(INPUT_LABEL, "control", { stream }));
      input.onData((bytes) => {
        const said = readReply(bytes);
        if (said !== undefined && this.#held) this.#say(said);
      });
      this.#held = true;
    } catch {
      if (this.#left) return;
      if (this.#note === undefined) this.#note = "This tab can't be taken over right now.";
      // Nobody has it: nothing is streamed.
      if (!this.#older) this.#endStream();
    } finally {
      this.#changing = false;
      if (!this.#left) this.#say();
    }
  }

  /** The agent goes on, and the tab is seen in pictures. */
  async giveBack(): Promise<void> {
    if (!this.#held) return;
    this.#changing = true;
    await this.#release();
    if (!this.#older || !this.#visible) this.#endStream();
    this.#changing = false;
    if (!this.#left) this.#say();
  }

  /** What the person does in the page, while they have it and see it live. */
  send(...events: ViewerInput[]): void {
    const input = this.#input;
    if (!this.#held || input === undefined || this.#state.kind !== "live") return;
    if (this.#note !== undefined) this.#say((this.#note = undefined));
    for (const e of events) {
      const lines = e.kind === "ime" ? pieces(e.text).map((text) => line({ kind: "ime", text })) : [line(e)];
      // One after the other: a letter never overtakes the one before it.
      for (const l of lines) this.#sent = this.#sent.then(() => this.#input === input ? input.write(l) : undefined).catch(() => undefined);
    }
  }

  /** The page's own size, which `send`'s places are in. */
  get size(): { width: number; height: number } | undefined {
    return this.#watch?.size;
  }

  /** Lets go of everything: a tab held here is given back first. Safe to call more than once. */
  async leave(): Promise<void> {
    if (this.#left) return;
    this.#left = true;
    this.#wake?.();
    if (this.#held) await this.#release();
    const watch = this.#watch;
    this.#watch = undefined;
    await watch?.leave();
  }

  async #release(): Promise<void> {
    this.#held = false;
    const input = this.#input;
    // Finish typing on a voluntary handback. A stream ended by the host drops any lines still waiting.
    await this.#sent;
    if (this.#input !== input) return;
    this.#input = undefined;
    input?.end();
    await this.#link.request("browser.giveBack", { id: this.#tab }).catch(() => {
      this.#note = "Your environment didn't hear that the tab was given back.";
    });
  }

  #stream(): TabWatch {
    const watch: TabWatch = new TabWatch(this.#link, this.#inbox, this.#tab, {
      codecs: this.#o.codecs,
      decoders: this.#decoders,
      onPicture: (p) => (this.#watch === watch ? this.#o.onPicture(p) : p.close()),
      onState: (s) => {
        if (this.#watch !== watch) return;
        if (s.kind === "live" || this.#older) {
          if (s.kind === "ended" || s.kind === "failed") this.#lost();
          return this.#set(s);
        }
        if (s.kind === "starting") return;
        // The stream is over, and with it the hold. The tab goes on in pictures, where it is still there.
        this.#lost();
        if (s.kind === "ended" && s.reason === "closed") {
          this.#left = true;
          this.#wake?.();
          this.#watch = undefined;
          return this.#set(s);
        }
        this.#note = s.kind === "ended" && s.reason === "stopped" ? "The tab was given back." :
          this.#changing ? "This tab can't be taken over right now." : "The live view stopped.";
        this.#endStream();
        this.#say();
      },
    });
    return watch;
  }
  #lost(): void {
    this.#held = false;
    this.#input?.end();
    this.#input = undefined;
  }
  #endStream(): void {
    const watch = this.#watch;
    this.#watch = undefined;
    this.#number = undefined;
    void watch?.leave();
    if (this.#state.kind === "live") this.#state = { kind: "pictures" };
    this.#wake?.();
  }

  #set(state: ViewState): void {
    this.#state = state;
    this.#say();
  }
  #say(note = this.#note): void {
    this.#note = note;
    this.#o.onChange(this.#state, this.#held, note);
  }
}

function pieces(text: string): string[] {
  const out: string[] = [];
  let piece = "";
  // By characters: never between the two halves of one.
  for (const c of text) {
    if (piece.length + c.length > TEXT_PIECE) {
      out.push(piece);
      piece = "";
    }
    piece += c;
  }
  return piece === "" ? out : [...out, piece];
}

/** The computer's one sentence when the page isn't taking the input. */
function readReply(bytes: Uint8Array): string | undefined {
  try {
    const r = JSON.parse(new TextDecoder().decode(bytes)) as { error?: unknown };
    return typeof r.error === "string" ? r.error.slice(0, 200) : undefined;
  } catch {
    return undefined;
  }
}

/** The browser's name of a key as the protocol's. */
const KEYS: Record<string, string> = { ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right" };
const NAMED = new Set(["Enter", "Backspace", "Delete", "Tab", "Escape", "Home", "End", "PageUp", "PageDown", ...Object.keys(KEYS)]);

/** A key pressed on the picture: a letter is text, a named key or a letter with Control or Command a key. */
export function keyInput(e: { type: string; key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): ViewerInput | undefined {
  const type = e.type === "keyup" ? "up" : "down";
  const letter = [...e.key].length === 1;
  if (letter && !e.ctrlKey && !e.metaKey) return type === "down" ? { kind: "ime", text: e.key } : undefined;
  if (!letter && !NAMED.has(e.key)) return undefined;
  const modifiers = [e.altKey && "alt", e.ctrlKey && "control", e.metaKey && "meta", e.shiftKey && "shift"].filter((m) => m !== false);
  return { kind: "key", type, key: KEYS[e.key] ?? e.key, ...(modifiers.length > 0 ? { modifiers } : {}) };
}
