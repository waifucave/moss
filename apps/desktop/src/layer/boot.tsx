// A layer document's boot (spec §5.5): it learns which mount it is, loads the plugin's client module from the layer's
// own origin (the `moss` layer: the bundle of everything under `moss`, built with the app), and renders the
// entry's component. React and the UI API come from the layer's one copy, through the document's import map.
import { createRoot } from "react-dom/client";
import { configureLayer, LayerRoot, type ClientModule } from "@waifucave/moss-plugin-sdk/ui";
import type { MountInfo } from "@waifucave/moss-plugin-sdk/ui/bridge";

/** The part's own line; what went wrong is for the log ("the part … stopped" is what the app's log keeps of a page's console). */
function fail(text: string, why?: unknown): void {
  if (why !== undefined) console.error(`the part ${location.host} stopped before it was drawn: ${why instanceof Error ? why.message : String(why)}`);
  const p = document.createElement("p");
  p.className = "moss-part-missing";
  p.setAttribute("role", "status");
  p.textContent = text;
  document.getElementById("moss-root")?.replaceChildren(p);
}

/** A dynamic import the bundler leaves alone: the module is served at run time from this origin. */
const load = (url: string): Promise<Record<string, unknown>> => import(/* @vite-ignore */ url);

async function boot(): Promise<void> {
  const bridge = window.mossLayer;
  if (bridge === undefined) return fail("This part can't reach MOSS.");
  let info: MountInfo;
  try {
    info = await bridge.describe();
  } catch (err) {
    return fail("This part couldn't start. Quit MOSS Code and open it again.", err);
  }
  if (info.module === undefined) {
    configureLayer({ bridge });
    return fail("This part couldn't start. Its plugin may need an update.", `${info.pluginId}'s client entry isn't a built JavaScript module`);
  }
  // The `moss` bundle carries a module per child plugin; any other layer's module is its plugin's own. A module
  // that never delivers (a bad bundle, an old build served somewhere) still says so: an unhandled rejection would
  // leave the document empty.
  let mod: Record<string, unknown>;
  try {
    mod = await load(info.module);
  } catch (err) {
    return fail("This part couldn't start. Its plugin may need an update.", err);
  }
  const modules = (mod.modules as Record<string, ClientModule> | undefined) ?? { [info.pluginId]: mod as ClientModule };
  configureLayer({ bridge, modules, ...(info.sleepAfterMs !== undefined ? { sleepAfterMs: info.sleepAfterMs } : {}) });
  createRoot(document.getElementById("moss-root")!).render(<LayerRoot info={info} />);
}

void boot();
