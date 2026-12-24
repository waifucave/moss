// The Plugins page's views, the way a person gets to them: the front page lists what is installed, "Add" and "…" at its head open menus that lead to
// the others, and each of those has its way back.

/** `add`: from a folder; `add:dev`: the folder of a plugin being written ("Make one"). */
export type PluginsView = "installed" | "add" | "add:dev" | "updates" | "find" | "indexes";

/** The page, whichever of its views is on (a plugin opened is none of them). */
export const PLUGINS_PAGE = "[data-plugins-view]";
/** Which view is on, null in a document without the page. */
export const PLUGINS_VIEW = `document.querySelector('${PLUGINS_PAGE}')?.getAttribute('data-plugins-view') ?? null`;
/** The way back to every plugin, which each other view and a plugin opened has. */
const BACK = ".cl-page__head [aria-label='All plugins']";
/** A plugin's row menu, by its id. */
export const pluginMenu = (id: string): string => `li[data-plugin=${JSON.stringify(id)}] [aria-haspopup=menu]`;

const ITEM = "[role=menu] .cl-menu__item";
const WAYS: Record<Exclude<PluginsView, "installed">, { menu: string; text?: string; item: string }> = {
  add: { menu: ".cl-page__button[aria-haspopup=menu]", text: "Add", item: "From a folder" },
  "add:dev": { menu: ".cl-page__button[aria-haspopup=menu]", text: "Add", item: "Make one" },
  updates: { menu: ".cl-page__head [aria-label=More]", item: "Updates" },
  find: { menu: ".cl-page__head [aria-label=More]", item: "Find plugins" },
  indexes: { menu: ".cl-page__head [aria-label=More]", item: "Indexes" },
};

/** Goes to a view from whichever is on. `read` evaluates in the document that has the page; `press` waits for what it presses. The front page is
 *  left with every plugin listed. */
export async function pluginsView(on: { read: (js: string) => Promise<unknown>; press: (what: string, selector: string, text?: string) => Promise<unknown>; wait?: (ms: number) => Promise<unknown> }, to: PluginsView): Promise<void> {
  const wait = on.wait ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const reach = async (view: PluginsView): Promise<void> => {
    for (let i = 0; i < 40; i++) {
      if (await on.read(PLUGINS_VIEW) === view) return;
      await wait(250);
    }
    throw new Error(`the Plugins page shows ${String(await on.read(PLUGINS_VIEW))}, not ${view}`);
  };
  // A plugin with a layer of its own that comes or goes loads the window again: for that moment there is no page, so neither a view nor a way back.
  const standing = async (): Promise<unknown> => {
    let view: unknown;
    for (let i = 0; i < 120; i++) {
      view = await on.read(PLUGINS_VIEW);
      if (view != null || await on.read(`document.querySelector(${JSON.stringify(BACK)}) !== null || null`) === true) break;
      await wait(250);
    }
    return view;
  };
  const now = await standing();
  if (now !== to) {
    if (now !== "installed") {
      await on.press("the way back to all plugins", BACK);
      await reach("installed");
    }
    if (to !== "installed") {
      const way = WAYS[to];
      await on.press(`the menu that leads to ${way.item}`, way.menu, way.text);
      await on.press(way.item, ITEM, way.item);
      await reach(to);
    }
  }
  if (to !== "installed") return;
  // The rows come with the list's answer; past a few, the rest stand behind "Show all".
  for (let i = 0; i < 40 && await on.read("document.querySelector('.cl-plugin-index__result') !== null || null") !== true; i++) await wait(250);
  if (await on.read("document.querySelector('.cl-plugin-index__show-all[aria-expanded=false]') !== null || null") === true) await on.press("Show all", ".cl-plugin-index__show-all");
}
