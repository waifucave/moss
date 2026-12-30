// Which bots' characters are drawn alive in this window, and by whom. The bot whose chat is open is drawn at the top of it alone, and the sidebar shows
// that same drawing; each other one in view is drawn small in the sidebar, a few at a time (every one is a document of its own), and all of them together
// keep the product's share of the graphics processor. Everything else, and what isn't drawn yet, shows the still portrait.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { bridge } from "../bridge";
import { faceMotion } from "./Face";
import type { FigureSize } from "../../shared/view";

/** The most characters alive beside the open bot's. */
export const LIVE_OTHERS = 3;
/** The window comes first. */
export const LIVE_AFTER_MS = 4_000;
/** The next one is loaded when one stands, or after this. */
export const LIVE_LOAD_MS = 20_000;
/** On its battery with this much left, nothing moves by itself. */
export const LOW_BATTERY = 0.2;

type Painter = { side: number; paint(picture: ImageBitmap): void };

export class LiveCharacters {
  readonly #heard = new Set<() => void>();
  readonly #wants = new Set<string>();
  readonly #given = new Set<string>();
  readonly #painters = new Map<string, Painter>();
  #loading: { bot: string; timer: ReturnType<typeof setTimeout> } | undefined;
  #head: string | undefined;
  #saving = false;
  #ready = false;
  #waits: ReturnType<typeof setTimeout> | undefined;
  #version = 0;
  constructor(private readonly after = LIVE_AFTER_MS) {}

  readonly subscribe = (heard: () => void): (() => void) => { this.#heard.add(heard); return () => this.#heard.delete(heard); };
  readonly version = (): number => this.#version;
  /** The bot whose chat is open. */
  get head(): string | undefined { return this.#head; }
  get saving(): boolean { return this.#saving; }
  /** Whether this one draws in the sidebar now. */
  given(bot: string): boolean { return this.#given.has(bot); }
  painter(bot: string): Painter | undefined { return this.#painters.get(bot); }
  /** What each drawing may take of the whole share. */
  get share(): number { return 1 / Math.max(1, this.#given.size + (this.#head === undefined ? 0 : 1)); }

  /** Counts the changes of settings: each character is asked for again. */
  rev = 0;
  changed(rev: number): void { if (rev !== this.rev) { this.rev = rev; this.#say(); } }

  /** A bot's place in the sidebar is in view; the returned function says it no longer is. */
  want(bot: string): () => void {
    this.#wants.add(bot);
    if (!this.#ready) this.#waits ??= setTimeout(() => { this.#ready = true; this.#next(); }, this.after);
    else this.#next();
    return () => { this.#wants.delete(bot); this.#end(bot); };
  }
  /** It stands, or can't be drawn: the next one may load. */
  loaded(bot: string): void {
    if (this.#loading?.bot !== bot) return;
    clearTimeout(this.#loading.timer);
    this.#loading = undefined;
    this.#next();
  }
  /** The open chat's bot; the returned function closes it. */
  open(bot: string): () => void {
    this.#head = bot;
    if (!this.#end(bot)) this.#say();
    return () => { if (this.#head === bot) { this.#head = undefined; this.#say(); this.#next(); } };
  }
  /** The sidebar's place for the open bot's drawing. */
  mirror(bot: string, painter: Painter): () => void {
    this.#painters.set(bot, painter);
    this.#say();
    return () => { if (this.#painters.get(bot) === painter) { this.#painters.delete(bot); this.#say(); } };
  }
  save(on: boolean): void {
    if (this.#saving === on) return;
    this.#saving = on;
    if (on) for (const bot of [...this.#given]) this.#end(bot);
    this.#say();
    this.#next();
  }

  #end(bot: string): boolean {
    if (!this.#given.delete(bot)) return false;
    if (this.#loading?.bot === bot) { clearTimeout(this.#loading.timer); this.#loading = undefined; }
    this.#say();
    this.#next();
    return true;
  }
  #next(): void {
    if (!this.#ready || this.#saving || this.#loading !== undefined || this.#given.size >= LIVE_OTHERS) return;
    const bot = [...this.#wants].find((b) => b !== this.#head && !this.#given.has(b));
    if (bot === undefined) return;
    this.#given.add(bot);
    this.#loading = { bot, timer: setTimeout(() => this.loaded(bot), LIVE_LOAD_MS) };
    this.#say();
  }
  #say(): void { this.#version++; for (const f of [...this.#heard]) f(); }
}

/** This window's. */
export const live = new LiveCharacters();
export const useLive = (): LiveCharacters => { useSyncExternalStore(live.subscribe, live.version); return live; };

interface Battery extends EventTarget { charging: boolean; level: number }
/** Follows the battery for the window; the returned function ends it. */
export function followBattery(to: Pick<LiveCharacters, "save"> = live, read = (navigator as { getBattery?: () => Promise<Battery> }).getBattery?.bind(navigator)): () => void {
  let off = (): void => {}, over = false;
  void read?.().then((b) => {
    if (over) return;
    const look = (): void => to.save(!b.charging && b.level <= LOW_BATTERY);
    for (const e of ["chargingchange", "levelchange"]) b.addEventListener(e, look);
    off = () => { for (const e of ["chargingchange", "levelchange"]) b.removeEventListener(e, look); };
    look();
  }, () => undefined);
  return () => { over = true; off(); };
}

/** The person asked for less motion. */
export function useCalm(): boolean {
  const asked = matchMedia("(prefers-reduced-motion: reduce)");
  const less = useSyncExternalStore((heard) => { asked.addEventListener?.("change", heard); return () => asked.removeEventListener?.("change", heard); }, () => asked.matches);
  return faceMotion.calm ?? less;
}

/** The document of the bot's character, asked again when a setting changed (`rev`). `small`: the sidebar's, drawn at a low rate. */
export function useFigure(bot: string, rev: number, o: { small?: boolean; on?: boolean } = {}): { url: string; size: FigureSize } | undefined {
  const [src, setSrc] = useState<{ bot: string; url: string; size: FigureSize }>();
  const open = useRef<string | undefined>(undefined);
  const on = o.on !== false, small = o.small === true;
  useEffect(() => {
    if (!on) return;
    let here = true;
    const host = bridge();
    void host.figureOpen?.(bot, open.current, ...(small ? [false, true] as const : [])).then((got) => {
      const url = got?.src;
      if (!here) { if (url !== undefined && url !== open.current) host.figureClose?.(url); return; }
      if (open.current !== undefined && open.current !== url) host.figureClose?.(open.current);
      open.current = url;
      setSrc(got === undefined ? undefined : { bot, url: got.src, size: got.size });
      if (got === undefined && small) live.loaded(bot);
    }, () => undefined);
    return () => { here = false; };
  }, [bot, rev, on, small]);
  useEffect(() => () => { if (open.current !== undefined) bridge().figureClose?.(open.current); open.current = undefined; setSrc(undefined); }, [on]);
  // Another bot's is never drawn under this one's name, not for a moment.
  return on && src?.bot === bot ? src : undefined;
}

/** The document in its frame: whether its character stands, and what it is told (its share, that the battery is low, where else its drawing shows). */
export function useStands(src: string | undefined, o: { bot: string; mirrors?: boolean }): { frame: React.RefObject<HTMLIFrameElement | null>; stands: boolean } {
  const all = useLive();
  const frame = useRef<HTMLIFrameElement>(null);
  const [standing, setStanding] = useState<string>();
  const [starts, setStarts] = useState(0);
  const painter = o.mirrors === true ? all.painter(o.bot) : undefined;
  const now = useRef(painter);
  now.current = painter;
  useEffect(() => {
    if (src === undefined) return;
    const heard = (e: MessageEvent) => {
      if (frame.current === null || e.source !== frame.current.contentWindow || `${e.origin}/` !== src) return;
      if (typeof e.data?.stands === "boolean") { setStanding(e.data.stands ? src : undefined); setStarts((n) => n + 1); }
      else if (typeof ImageBitmap !== "undefined" && e.data?.picture instanceof ImageBitmap) { if (now.current !== undefined) now.current.paint(e.data.picture); else e.data.picture.close(); }
    };
    window.addEventListener("message", heard);
    return () => window.removeEventListener("message", heard);
  }, [src]);
  const stands = src !== undefined && standing === src;
  const { share, saving } = all, side = painter?.side ?? 0;
  useEffect(() => { if (stands) frame.current?.contentWindow?.postMessage({ share, rests: saving, mirror: side }, new URL(src).origin === "null" ? src.replace(/\/$/, "") : new URL(src).origin); }, [stands, starts, src, share, saving, side]);
  return { frame, stands };
}
