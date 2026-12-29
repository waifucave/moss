// The character on a phone, with the parts MOSS's own window draws it with: the avatar plugin's `BotFigure` (its framing, its table of moods) and the
// renderer of its format. The app tells it things (`Told`) and hears two: the page is there, and whether the character stands.
import type { ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { configureLayer, LayerRoot, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import type { LayerBridge, LayerMessage, MountInfo, SpotView } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { resolveTokens } from "../../../packages/plugin-sdk/src/formats/theme";
import { BotFigure } from "../plugins/character/client";
import { AVATAR, moodOf, PhoneEngine, RENDERERS } from "./engine";

const PART = "BotFigure", SPOT = "moss.character.renderer", MOUNT = "phone";

/** What the app says, one JSON object each. */
export type Told =
  | { type: "start"; bot: string; name: string; src: string; about?: { format?: unknown; face?: unknown }; language?: string; dark?: boolean; mood?: string; paused?: boolean }
  | { type: "mood"; mood: string }
  | { type: "speech"; frames?: unknown; cut?: boolean }
  | { type: "paused"; paused: boolean }
  | { type: "dark"; dark: boolean };
export type Heard = { type: "ready" } | { type: "stands"; stands: boolean };
export type Modules = Record<string, Record<string, ComponentType>>;

/** What her textures may take of a phone's graphics memory, in MiB: some 200 pixels are drawn, and the app and the page need the rest. */
export const PHONE_TEXTURES = 64;
const small = (parts: Record<string, ComponentType>) => Object.fromEntries(Object.entries(parts).map(([name, part]) => {
  const Part = part as ComponentType<{ props?: object }>;
  return [name, ((given: { props?: object }) => <Part {...given} props={{ ...given.props, textureBudget: PHONE_TEXTURES }} />) as ComponentType];
}));

const tokensOf = (dark: boolean) => { const appearance = dark ? "dark" : "light"; return { ...resolveTokens(appearance, []), appearance } as MountInfo["tokens"]; };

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
      case "paused": pause(m.paused === true); return;
      case "dark": this.#dark(m.dark === true); return;
    }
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
    const stands = (now: boolean) => { loaded = now; if (now) look(); else say(false); };
    const format = m.about?.format;
    if (this.#root !== undefined || typeof format !== "string" || !RENDERERS.some((r) => r.format.format === format)) return stands(false);
    const engine = this.#engine = new PhoneEngine({ bot: m.bot, name: m.name, format, src: m.src, ...(typeof m.about?.face === "object" && m.about.face !== null ? { face: m.about.face as Record<string, unknown> } : {}) }, (pluginId, method, params) => queueMicrotask(() => this.#receive({ type: "api-event", pluginId, method, params })), (now) => { drawn = now === "drawn"; if (drawn) look(); else say(false); });
    engine.mood(moodOf(m.mood));
    pause(m.paused === true);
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
