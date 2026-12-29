// A bot's character, in a document of its own (main/figures.ts): the avatar plugin's part and the renderers, each on its own plugin's
// connection. It says to the page around it whether the character stands; until then, and wherever it can't, the bot's face does.
import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { configureLayer, LayerRoot, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import type { LayerBridge, LayerMessage, MountInfo, SpotView } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { resolveTokens } from "../../../../../packages/plugin-sdk/src/formats/theme";
import { BotFigure } from "../../../../../plugins/moss/plugins/character/client";
import * as live2d from "../../../../../plugins/moss/plugins/live2d/client";
import * as vrm from "../../../../../plugins/moss/plugins/vrm/client";
import { FIGURE, type FigurePort } from "../../shared/figures";

const port = (window as Window & typeof globalThis & { figure: FigurePort }).figure;
const says = (stands: boolean) => window.parent.postMessage({ stands }, "moss-app://app");
const scheme = matchMedia("(prefers-color-scheme: dark)");
const tokens = () => {
  const appearance = scheme.matches ? "dark" : "light";
  return { ...resolveTokens(appearance, []), appearance };
};

async function start() {
  const info = await port.info();
  const strings = { lang: info.language, strings: {} };
  setWindowStrings(strings);
  const mount = info.id;
  const context: MountInfo["context"] = {
    bot: info.bot, os: navigator.platform.startsWith("Mac") ? "macos" : navigator.platform.startsWith("Win") ? "windows" : "linux",
    material: "none", safeMode: false, window: { narrow: false },
  };
  // Whose each place is: the avatar plugin's own, or a renderer's in its spot.
  const owners = new Map([[mount, FIGURE.plugin as string]]);
  let receive: (message: LayerMessage) => void = () => {};
  const unavailable = (): never => { throw new Error("Unavailable in a character's frame"); };
  const root: MountInfo = { mount, pluginId: FIGURE.plugin, strings, component: FIGURE.component, entryId: FIGURE.component, spot: "panel", props: {}, tokens: tokens(), css: [], context };
  const bridge: LayerBridge = {
    token: undefined, describe: async () => root,
    async resolve(_mount, spot, key): Promise<SpotView> {
      const r = spot === FIGURE.renderers ? info.renderers.find((x) => x.format === key) : undefined;
      const place = `${mount}:${String(key)}`;
      if (r !== undefined) owners.set(place, r.plugin);
      return {
        spot, ...(key !== undefined ? { key } : {}), shape: "keyed", hidden: false, conflict: false,
        items: r === undefined ? [] : [{ kind: "inline", mount: place, ref: `${r.plugin}#${r.format}`, pluginId: r.plugin, entryId: r.format, component: r.component, context }],
      };
    },
    entries: async () => [], setProps() {}, release() {}, reportSize() {}, sleep() {}, holdAwake() {},
    callback: unavailable, wake: unavailable, rectReply: unavailable, menu: unavailable, surface: unavailable, surfaceEnvironment: unavailable,
    open: unavailable, viewFrame: unavailable, webFrame: unavailable, activeSession: unavailable, windowDrag: unavailable, composer: unavailable,
    shell: unavailable, shellReport: unavailable, terminalInput: unavailable, userSend: unavailable, dragOffer: unavailable, dragClaim: unavailable, sealedFrame: unavailable,
    onMessage(fn) { receive = fn; return () => { receive = () => {}; }; },
    api: (m, method, params) => port.api(owners.get(m) ?? FIGURE.plugin, method, params),
    async reload() { location.reload(); return undefined; },
  };
  configureLayer({
    bridge,
    modules: {
      [FIGURE.plugin]: { [FIGURE.component]: () => <BotFigure bot={info.bot} stands={says} /> },
      "moss/live2d": live2d as unknown as Record<string, ComponentType>, "moss/vrm": vrm as unknown as Record<string, ComponentType>,
    },
  });
  port.event((pluginId, method, params) => receive({ type: "api-event", pluginId, method, params }));
  scheme.addEventListener("change", () => receive({ type: "tokens", tokens: Object.fromEntries([...owners.keys()].map((m) => [m, tokens()])) }));
  createRoot(document.getElementById("moss-root")!).render(<LayerRoot info={root} />);
}
void start().catch(() => says(false));
