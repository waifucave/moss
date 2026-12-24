import { expect, test } from "bun:test";
import { pluginsView, PLUGINS_VIEW, type PluginsView } from "./plugins-page";

/** The page as a table: what each press does to the view, as plugin-index/client has it. */
/** `away`: how often the page is looked for before it stands (the window loads again). */
function page(view: PluginsView, folded: boolean, away = 0) {
  const presses: string[] = [];
  let menu = "";
  return {
    presses,
    now: () => view,
    on: {
      wait: async () => undefined,
      read: async (js: string) => (away > 0 ? (away--, null) : js === PLUGINS_VIEW ? view : js.includes("All plugins") ? view !== "installed" || null : js.includes("show-all") ? (folded && view === "installed") || null : view === "installed" || null),
      press: async (what: string, selector: string, text?: string) => {
        presses.push(what);
        if (selector.includes("All plugins") && view === "installed") throw new Error("nothing leads back from the front page");
        if (selector.includes("All plugins")) view = "installed";
        else if (selector.includes("aria-haspopup") || selector.includes("More")) menu = selector;
        else if (selector.includes("show-all")) folded = false;
        else if (menu !== "") { view = ({ "From a folder": "add", "Make one": "add:dev", Updates: "updates", "Find plugins": "find", Indexes: "indexes" } as const)[text as "Updates"]; menu = ""; }
      },
    },
  };
}

test("each view is reached from any other, and the front page is left with every plugin listed", async () => {
  const views: PluginsView[] = ["installed", "add", "add:dev", "updates", "find", "indexes"];
  for (const from of views) for (const to of views) {
    const p = page(from, true);
    await pluginsView(p.on, to);
    expect([from, p.now()]).toEqual([from, to]);
    if (to === "installed") expect(p.presses.at(-1)).toBe("Show all");
    else if (from === to) expect(p.presses).toEqual([]);
  }
});

test("a view that never comes fails with the one that is there", async () => {
  const p = page("installed", false);
  await expect(pluginsView({ ...p.on, press: async () => undefined }, "add")).rejects.toThrow("the Plugins page shows installed, not add");
});

test("a page that isn't there yet is waited for, then read: from the front page nothing is pressed to go back", async () => {
  const p = page("installed", true, 7);
  await pluginsView(p.on, "installed");
  expect(p.presses).toEqual(["Show all"]);
});
