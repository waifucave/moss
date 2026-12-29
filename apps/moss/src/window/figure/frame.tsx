// A bot's character, in a document of its own (main/figures.ts): the part at `bot.head` and what fills the spots it declares (the renderers), each
// its plugin's own built client on its plugin's own connection. It says to the page around it whether the character stands; until then, and wherever it can't, the bot's face does.
import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { configureLayer, LayerRoot, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import type { LayerBridge, LayerMessage, MountInfo, SpotView } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { resolveTokens } from "../../../../../packages/plugin-sdk/src/formats/theme";
import type { FigurePart, FigurePort } from "../../shared/figures";

const port = (window as Window & typeof globalThis & { figure: FigurePort }).figure;
const says = (stands: boolean) => window.parent.postMessage({ stands }, "moss-app://app");
const scheme = matchMedia("(prefers-color-scheme: dark)");
const tokens = () => {
  const appearance = scheme.matches ? "dark" : "light";
  return { ...resolveTokens(appearance, []), appearance };
};

async function start() {
  const info = await port.info(), { head } = info, all = [head, ...info.parts];
  const strings = { ...head.strings, strings: Object.assign({}, ...info.parts.map((p) => p.strings.strings), head.strings.strings) as FigurePart["strings"]["strings"] };
  setWindowStrings(strings);
  for (const href of new Set(all.flatMap((p) => p.css))) {
    const sheet = document.createElement("link");
    sheet.rel = "stylesheet";
    sheet.href = href;
    document.head.append(sheet);
  }
  // A part whose module doesn't load is left out: what it would have drawn isn't drawn.
  const loaded = new Map<string, Record<string, ComponentType>>();
  await Promise.all([...new Map(all.map((p) => [p.plugin, p])).values()].map(async (p) => {
    try { loaded.set(p.plugin, await import(p.module) as Record<string, ComponentType>); } catch (e) { if (p.plugin === head.plugin) throw e; }
  }));
  const Head = loaded.get(head.plugin)![head.component] as ComponentType<{ bot: string; stands: (on: boolean) => void; still?: boolean }> | undefined;
  if (Head === undefined) throw new Error("no such part");
  const parts: FigurePart[] = info.parts.filter((p) => loaded.get(p.plugin)?.[p.component] !== undefined);
  const mount = info.id;
  const context: MountInfo["context"] = {
    bot: info.bot, os: navigator.platform.startsWith("Mac") ? "macos" : navigator.platform.startsWith("Win") ? "windows" : "linux",
    material: "none", safeMode: false, window: { narrow: false },
  };
  // Whose each place is: the head's own, or that of a part in one of its spots.
  const owners = new Map([[mount, head.plugin]]);
  let receive: (message: LayerMessage) => void = () => {};
  const unavailable = (): never => { throw new Error("Unavailable in a character's frame"); };
  const root: MountInfo = { mount, pluginId: head.plugin, strings, component: head.component, entryId: head.entry, spot: head.spot, props: {}, tokens: tokens(), css: [], context };
  const bridge: LayerBridge = {
    token: undefined, describe: async () => root,
    async resolve(_mount, spot, key): Promise<SpotView> {
      const items = parts.filter((p) => p.spot === spot && (key === undefined || p.key === key)).map((p, i) => {
        const place = `${mount}:${spot}:${p.key ?? ""}:${i}`;
        owners.set(place, p.plugin);
        return { kind: "inline" as const, mount: place, ref: `${p.plugin}#${p.entry}`, pluginId: p.plugin, entryId: p.entry, component: p.component, context };
      });
      return { spot, ...(key !== undefined ? { key } : {}), shape: key !== undefined ? "keyed" : "list", hidden: false, conflict: false, items: key !== undefined ? items.slice(0, 1) : items };
    },
    entries: async () => [], setProps() {}, release() {}, reportSize() {}, sleep() {}, holdAwake() {},
    callback: unavailable, wake: unavailable, rectReply: unavailable, menu: unavailable, surface: unavailable, surfaceEnvironment: unavailable,
    open: unavailable, viewFrame: unavailable, webFrame: unavailable, activeSession: unavailable, windowDrag: unavailable, composer: unavailable,
    shell: unavailable, shellReport: unavailable, terminalInput: unavailable, userSend: unavailable, dragOffer: unavailable, dragClaim: unavailable, sealedFrame: unavailable,
    onMessage(fn) { receive = fn; return () => { receive = () => {}; }; },
    api: (m, method, params) => port.api(owners.get(m) ?? head.plugin, method, params),
    async reload() { location.reload(); return undefined; },
  };
  configureLayer({
    bridge,
    modules: Object.fromEntries([...loaded].map(([id, m]) => [id, id === head.plugin ? { ...m, [head.component]: () => <Head bot={info.bot} stands={says} {...(info.still === true ? { still: true } : {})} /> } : m])),
  });
  port.event((pluginId, method, params) => receive({ type: "api-event", pluginId, method, params }));
  scheme.addEventListener("change", () => receive({ type: "tokens", tokens: Object.fromEntries([...owners.keys()].map((m) => [m, tokens()])) }));
  createRoot(document.getElementById("moss-root")!).render(<LayerRoot info={root} />);
}
void start().catch((e: unknown) => { console.error("the part didn't start:", e instanceof Error ? e.message : String(e)); says(false); });
