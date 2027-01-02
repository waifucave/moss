// The character on a phone, with the parts MOSS's own window draws it with: the avatar plugin's `BotFigure` (its framing, its table of moods) and the
// renderer of its format. The app tells it things (`Told`) and hears two: the page is there, and whether the character stands.
import type { ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { configureLayer, LayerRoot, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import type { LayerBridge, LayerMessage, MountInfo, SpotView } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { resolveTokens } from "../../../packages/plugin-sdk/src/formats/theme";
import { BotFigure } from "../plugins/character/client";
import { Calm } from "./calm";
import { AVATAR, moodOf, PhoneEngine, RENDERERS } from "./engine";

const PART = "BotFigure", SPOT = "moss.character.renderer", MOUNT = "phone";

/** What the app says, one JSON object each. */
export type Told =
  | { type: "start"; bot: string; name: string; src: string; about?: { format?: unknown; face?: unknown; states?: unknown }; language?: string; dark?: boolean; mood?: string; paused?: boolean; calm?: boolean }
  | { type: "mood"; mood: string }
  | { type: "speech"; frames?: unknown; cut?: boolean }
  | { type: "paused"; paused: boolean }
  /** Less motion is asked for: she stands still, and her expression, a slow blink and her mouth stay. */
  | { type: "calm"; calm: boolean }
  /** Whether a second, smaller place shows her too (the bot's row in the side panel). */
  | { type: "small"; on: boolean }
  /** The chat is scrolled where the phone's frames don't keep up: she stops as she stands and gives one picture of it (`held`), which the app shows in place of
   *  this page until the chat has come to rest. */
  | { type: "hold"; on: boolean }
  | { type: "dark"; dark: boolean };
export type Heard = { type: "ready" } | { type: "stands"; stands: boolean }
  /** What stands in the circle at this moment, and how long its copy took (ms). */
  | { type: "small"; picture: string; took: number }
  | { type: "held"; picture: string } | { type: "note"; note: string };
export type Modules = Record<string, Record<string, ComponentType>>;

/** What her textures may take of a phone's graphics memory, in MiB: some 200 pixels are drawn, and the app and the page need the rest. */
export const PHONE_TEXTURES = 64;
const small = (parts: Record<string, ComponentType>) => Object.fromEntries(Object.entries(parts).map(([name, part]) => {
  const Part = part as ComponentType<{ props?: object }>;
  return [name, ((given: { props?: object }) => <Part {...given} props={{ ...given.props, textureBudget: PHONE_TEXTURES }} />) as ComponentType];
}));

const tokensOf = (dark: boolean) => { const appearance = dark ? "dark" : "light"; return { ...resolveTokens(appearance, []), appearance } as MountInfo["tokens"]; };

/** The second place's picture: its side in pixels (40 points, three to a point) and how often it comes, ten a second: the least a moving figure may have. She is
 *  drawn once, whatever shows her: this is a copy of what stands. */
export const SMALL = 120, SMALL_MS = 100;
/** The most of the picture she is held in: a circle of 64 points at four pixels to a point. */
export const HELD = 256;
/** What stands in `at` now, or undefined where nothing does. */
export function smallPicture(at: HTMLElement, side = SMALL): string | undefined {
  const box = at.getBoundingClientRect(), by = side / Math.min(box.width, box.height);
  const to = document.createElement("canvas"), ctx = to.getContext("2d", { willReadFrequently: true });
  if (ctx === null || !Number.isFinite(by)) return undefined;
  to.width = to.height = side;
  for (const c of at.querySelectorAll("canvas")) {
    const r = c.getBoundingClientRect();
    if (c.width > 0 && c.height > 0) ctx.drawImage(c, (r.left - box.left) * by, (r.top - box.top) * by, r.width * by, r.height * by);
  }
  const { data } = ctx.getImageData(0, 0, side, side);
  for (let i = 3; i < data.length; i += 4 * 7) if (data[i]! > 40) return to.toDataURL("image/webp", 0.8); // (A PNG where the browser writes no WebP.)
  return undefined;
}

/** Nobody sees her: the renderers stop at the picture they stand in (`data-moss-paused`, as where MOSS's window isn't seen). */
function pause(paused: boolean): void {
  document.documentElement.toggleAttribute("data-moss-paused", paused);
  document.dispatchEvent(new Event("moss:visibilitychange"));
}

export class FigurePage {
  #engine: PhoneEngine | undefined;
  #root: Root | undefined;
  #receive: (m: LayerMessage) => void = () => {};
  #owners = new Map<string, string>([[MOUNT, AVATAR]]);
  #small = false;
  #paused = false;
  #held = false;
  #copying = false;
  readonly #calm = new Calm(window);
  private readonly renderers: Modules;
  constructor(private readonly at: HTMLElement, modules: Modules, private readonly say: (m: Heard) => void) {
    this.renderers = Object.fromEntries(Object.entries(modules).map(([plugin, parts]) => [plugin, small(parts)]));
  }

  hear(raw: string): void {
    let m: Told;
    try { m = JSON.parse(raw) as Told; } catch { return; }
    switch (m?.type) {
      case "start": this.#start(m); return;
      case "mood": this.#engine?.mood(moodOf(m.mood)); return;
      case "speech": this.#engine?.speech(m.frames, m.cut === true); return;
      case "paused": this.#paused = m.paused === true; pause(this.#paused || this.#held); return;
      case "hold": this.#hold(m.on === true); return;
      case "calm": this.#calm.tell(m.calm === true); return;
      case "dark": this.#dark(m.dark === true); return;
      case "small": this.#small = m.on === true; this.#copies(); return;
    }
  }

  /** Copies while a second place shows her and she moves: a page nobody sees gets no frames, and one that is paused has nothing new. */
  #copies(): void {
    if (!this.#small || this.#copying) return;
    this.#copying = true;
    let last = Number.NEGATIVE_INFINITY;
    const step = (at: number) => {
      if (!this.#small) { this.#copying = false; return; }
      requestAnimationFrame(step);
      if (at - last < SMALL_MS - 8 || document.documentElement.hasAttribute("data-moss-paused")) return;
      last = at;
      const from = performance.now(), picture = smallPicture(this.at);
      if (picture !== undefined) this.say({ type: "small", picture, took: performance.now() - from });
    };
    requestAnimationFrame(step);
  }

  #hold(on: boolean): void {
    if (this.#held === on) return;
    this.#held = on;
    pause(this.#paused || on);
    const picture = on ? smallPicture(this.at, Math.min(HELD, Math.round(this.at.getBoundingClientRect().width * devicePixelRatio))) : undefined;
    if (picture !== undefined) this.say({ type: "held", picture });
  }

  #dark(dark: boolean): void {
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    this.#receive({ type: "tokens", tokens: Object.fromEntries([...this.#owners.keys()].map((m) => [m, tokensOf(dark)])) });
  }

  #start(m: Extract<Told, { type: "start" }>): void {
    // She stands once she is drawn, not once her model is read: the app takes the bot's face away then. What a renderer drew is on the screen two frames on.
    let loaded = false, drawn = false, said: boolean | undefined;
    const say = (now: boolean) => { if (said !== now) { said = now; this.say({ type: "stands", stands: now }); } };
    const look = () => { if (loaded && drawn) requestAnimationFrame(() => requestAnimationFrame(() => { if (loaded && drawn) say(true); })); };
    const note = (n: string) => this.say({ type: "note", note: `${(Date.now() / 1000 % 1000).toFixed(2)} ${n}` });
    let draws = 0, frames = 0;
    const gl = WebGL2RenderingContext.prototype, draw = gl.drawElements;
    gl.drawElements = function (this: WebGL2RenderingContext, ...a: Parameters<typeof draw>) { if (draws++ === 0) note("first draw call"); draw.apply(this, a); } as typeof draw;
    document.addEventListener("moss:drawn", () => {
      if (++frames > 3) return;
      note(`drawing ${frames} done, ${draws} calls`);
      if (Math.random() < 0.5 && frames === 1) { const at = performance.now(), p = smallPicture(this.at); note(`read back in ${(performance.now() - at).toFixed(0)} ms: ${p === undefined ? "empty" : "something"}`); }
    });
    const count = (n: number) => { if (said === true) { if (n < 4) note(`frame ${n} after`); } if (n < 4) requestAnimationFrame(() => count(said === true ? n + 1 : 0)); };
    requestAnimationFrame(() => count(0));
    const stands = (now: boolean) => { note(`model read ${now}`); loaded = now; if (now) look(); else say(false); };
    const format = m.about?.format;
    if (this.#root !== undefined || typeof format !== "string" || !RENDERERS.some((r) => r.format.format === format)) return stands(false);
    const engine = this.#engine = new PhoneEngine({ bot: m.bot, name: m.name, format, src: m.src, ...(typeof m.about?.face === "object" && m.about.face !== null ? { face: m.about.face as Record<string, unknown> } : {}),
      ...(typeof m.about?.states === "object" && m.about.states !== null ? { states: m.about.states as Record<string, unknown> } : {}) }, (pluginId, method, params) => queueMicrotask(() => this.#receive({ type: "api-event", pluginId, method, params })), (now) => { note(`said ${now}`); drawn = now === "drawn"; if (drawn) look(); else say(false); });
    engine.mood(moodOf(m.mood));
    this.#paused = m.paused === true;
    this.#held = false;
    pause(this.#paused);
    this.#calm.tell(m.calm === true);
    document.documentElement.style.colorScheme = m.dark === true ? "dark" : "light";
    const strings = { lang: m.language ?? "en", strings: {} };
    setWindowStrings(strings);
    const context: MountInfo["context"] = { bot: m.bot, os: "macos", material: "none", safeMode: false, window: { narrow: false } };
    const unavailable = (): never => { throw new Error("Unavailable on a phone"); };
    const root: MountInfo = { mount: MOUNT, pluginId: AVATAR, strings, component: PART, entryId: PART, spot: "panel", props: {}, tokens: tokensOf(m.dark === true), css: [], context };
    const bridge: LayerBridge = {
      token: undefined, describe: async () => root,
      resolve: async (_mount, spot, key): Promise<SpotView> => {
        const r = spot === SPOT ? RENDERERS.find((x) => x.format.format === key) : undefined, place = `${MOUNT}:${String(key)}`;
        if (r !== undefined) this.#owners.set(place, r.plugin);
        return {
          spot, ...(key !== undefined ? { key } : {}), shape: "keyed", hidden: false, conflict: false,
          items: r === undefined ? [] : [{ kind: "inline", mount: place, ref: `${r.plugin}#${r.format.id}`, pluginId: r.plugin, entryId: r.format.id, component: r.component, context }],
        };
      },
      entries: async () => [], setProps() {}, release() {}, reportSize() {}, sleep() {}, holdAwake() {},
      callback: unavailable, wake: unavailable, rectReply: unavailable, menu: unavailable, surface: unavailable, surfaceEnvironment: unavailable,
      open: unavailable, viewFrame: unavailable, webFrame: unavailable, activeSession: unavailable, windowDrag: unavailable, composer: unavailable,
      shell: unavailable, shellReport: unavailable, terminalInput: unavailable, userSend: unavailable, dragOffer: unavailable, dragClaim: unavailable, sealedFrame: unavailable,
      onMessage: (fn) => { this.#receive = fn; return () => { this.#receive = () => {}; }; },
      api: (place, method, params) => engine.api(this.#owners.get(place) ?? AVATAR, method, params),
      reload: async () => undefined,
    };
    configureLayer({ bridge, modules: { ...this.renderers, [AVATAR]: { [PART]: () => <BotFigure bot={m.bot} stands={stands} /> } } });
    this.#root = createRoot(this.at);
    this.#root.render(<LayerRoot info={root} />);
  }
}
