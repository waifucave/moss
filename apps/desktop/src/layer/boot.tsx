// A layer document's boot (spec §5.5): it learns which mount it is, loads the plugin's client module from the layer's
// own origin (the `moss` layer: the bundle of everything under `moss`, built with the app), and renders the
// entry's component. React and the UI API come from the layer's one copy, through the document's import map.
import { createRoot } from "react-dom/client";
import { kitText } from "../../../../packages/plugin-sdk/src/ui/kit-text";
import { onCaughtError } from "../../../../packages/app-release/src/reply-log";
import { configureLayer, EMPTY_STRINGS, LayerRoot, setWindowStrings, type ClientModule } from "@waifucave/moss-plugin-sdk/ui";
import type { LayerMessage, MountInfo } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { sayInPlace, sayPreparing } from "./place";

/** The part's own line; what went wrong is for the log ("the part … stopped" is what the app's log keeps of a page's console). */
function fail(text: string, why?: unknown, info?: MountInfo): void {
  if (why !== undefined) console.error(`the part ${location.host} stopped before it was drawn: ${why instanceof Error ? why.message : String(why)}`);
  sayInPlace(document.getElementById("moss-root")!, text, { info, reportSize: window.mossLayer?.reportSize });
}

/** A dynamic import the bundler leaves alone: the module is served at run time from this origin. */
const load = (url: string): Promise<Record<string, unknown>> => import(/* @vite-ignore */ url);

async function boot(): Promise<void> {
  // Until the app says the person's language, the system's.
  setWindowStrings({ lang: navigator.language, strings: {} });
  const bridge = window.mossLayer;
  if (bridge === undefined) return fail(kitText("moss.kit.part.unreachable"));
  // What the core says from here on is kept until the part listens: loading its code takes a while, and nothing of it is said twice.
  const early: LayerMessage[] = [];
  const stop = bridge.onMessage((m) => { early.push(m); });
  let info: MountInfo;
  try {
    info = await bridge.describe();
  } catch (err) {
    stop();
    return fail(kitText("moss.kit.part.notStarted"), err);
  }
  setWindowStrings(info.strings ?? EMPTY_STRINGS);
  if (info.module === undefined) {
    stop();
    configureLayer({ bridge });
    // Nothing is wrong: this document loads again by itself once the plugin's page is built.
    if (info.preparing === true) return sayPreparing(document.getElementById("moss-root")!, info, bridge.reportSize);
    return fail(kitText("moss.kit.part.needsUpdate"), `${info.pluginId}'s client entry isn't a built JavaScript module`, info);
  }
  // The `moss` bundle carries a module per child plugin; any other layer's module is its plugin's own. A module
  // that never delivers (a bad bundle, an old build served somewhere) still says so: an unhandled rejection would
  // leave the document empty.
  let mod: Record<string, unknown>;
  try {
    mod = await load(info.module);
  } catch (err) {
    stop();
    return fail(kitText("moss.kit.part.needsUpdate"), err, info);
  }
  const modules = (mod.modules as Record<string, ClientModule> | undefined) ?? { [info.pluginId]: mod as ClientModule };
  const localizeBundle = info.pluginId.startsWith("moss/") && typeof mod.localizeBundle === "function" ? mod.localizeBundle as typeof setWindowStrings : undefined;
  localizeBundle?.(info.strings ?? EMPTY_STRINGS);
  stop();
  configureLayer({ bridge, early, modules, ...(localizeBundle ? { localizeBundle } : {}), ...(info.sleepAfterMs !== undefined ? { sleepAfterMs: info.sleepAfterMs } : {}) });
  createRoot(document.getElementById("moss-root")!, { onCaughtError }).render(<LayerRoot info={info} />);
}

void boot();
