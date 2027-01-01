// The window's bridge as main answers it for changes: one press of the person's (a click or a key in the page) pays for one change, for a moment
// (main/press.ts). Which calls ask for a press is read from main's own handlers, so a new one is asked about here too. What was refused is kept,
// and a page's tests can say that nothing was.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MossBridge } from "../src/shared/view";
import { PressRecord } from "../src/main/press";
import { SETTINGS_CALLS, settingsParams } from "../src/main/settings-calls";

const source = (file: string): string => readFileSync(join(import.meta.dir, "..", "src", "main", file), "utf8");
/** Every call of the bridge main lets through only after a press, with what it answers when there was none. */
const gated: ReadonlyMap<string, unknown> = (() => {
  const channels = new Map(source("index.ts").split(/\n  handle\(/).slice(1).flatMap((h) => {
    const asks = /(?:!personPressed\(w|personPressed\(w[^)]*\) (?:\?|&&)|pairingPress\(w\) \?\?)/.test(h.split(/\n  (?:\/\/|ipcMain|const|handle)/)[0]!);
    return asks ? [[/^"([^"]+)"/.exec(h)![1]!, /(?:return|:) false\b/.test(h.split("\n  handle(")[0]!) ? false : { ok: false, why: "A press is needed." }] as const] : [];
  }));
  return new Map([...source("preload.ts").matchAll(/^\s+(\w+): .*ipcRenderer\.invoke\("([^"]+)"/gm)].flatMap(([, name, channel]) => (channels.has(channel!) ? [[name!, channels.get(channel!)] as const] : [])));
})();
export const pressedCalls: ReadonlySet<string> = new Set(gated.keys());

const PAGE = "page", WINDOW = 1;
let presses = new PressRecord();
let refused: string[] = [];
const press = (): void => { presses.mouseDown(WINDOW); presses.frameSaw(WINDOW, PAGE); };

/** What was refused for want of a press since the last look. */
export const takeRefused = (): string[] => refused.splice(0);

/** The same bridge, its changes let through as main does it. */
export function onePress(bridge: MossBridge): MossBridge {
  presses = new PressRecord();
  refused = [];
  for (const kind of ["click", "keydown"]) { document.removeEventListener(kind, press, true); document.addEventListener(kind, press, true); }
  return new Proxy(bridge, { get: (t, name: string) => {
    const call = t[name as keyof MossBridge] as unknown;
    if (typeof call !== "function" || !gated.has(name)) return call;
    return async (...a: unknown[]) => {
      const reads = name === "settingsCall" && (SETTINGS_CALLS[a[0] as string] !== "press" || (a[0] === "plugin.update" && settingsParams("plugin.update", a[1]).list === true));
      if (!reads && !presses.takeWrite(WINDOW, PAGE).ok) { refused.push(name === "settingsCall" ? String(a[0]) : name); return gated.get(name); }
      return (call as (...x: unknown[]) => unknown).apply(t, a);
    };
  } });
}
