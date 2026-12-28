// pictures-code, the review's pictures and full_window_scenes=panel-tabs: the side panel's tabs, one, three and seven of them, with short names and long ones, and the list
// of all of them open. The long names are those of pages this scene serves itself, on this computer alone.
import type { Cdp } from "../../../scripts/acceptance/cdp";

const PAGES = ["Opening hours for the reading room", "Which lamps go where", "Every map of the valley, by year", "Tea"];

export async function tabsScene({ cdp, press, shoot, doc, key, point, page }: {
  cdp: Cdp;
  press(what: string, selector: string, text?: string): Promise<void>;
  shoot(name: string, ready?: () => Promise<unknown>): Promise<void>;
  doc(selector: string, text?: string): Promise<{ session: string } | undefined>;
  key(name: string, code: number, modifiers?: number): Promise<void>;
  point(selector: string | undefined, text?: string): Promise<void>;
  page<T>(js: string): Promise<T>;
}) {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const until = async (what: string, f: () => Promise<unknown>) => {
    for (const end = Date.now() + 30_000; Date.now() < end; await wait(250)) if (await f()) return;
    throw new Error(`Missing ${what}`);
  };
  /** What the row says of itself, printed beside its picture, and what holds for every one of them. */
  const row = async (name: string, arrow: boolean) => {
    const r = await page<{ tabs: { name: string; w: number; front: boolean; icon: boolean; cut: boolean; ink: string; ground: string; edge: string }[]; order: string[]; in: boolean }>(`(() => {
      const row = document.querySelector(".cl-window__panel .cl-panel-tabs"), view = row.getBoundingClientRect(), plus = row.querySelector(".cl-panel-tabs__new-wrap").getBoundingClientRect();
      const front = row.querySelector(".cl-tab[data-active]").getBoundingClientRect();
      return {
        tabs: [...row.querySelectorAll("[data-panel-tab]")].map((e) => { const c = getComputedStyle(e); return { name: e.querySelector("[role=tab]").title, w: e.getBoundingClientRect().width, front: e.hasAttribute("data-active"), icon: e.hasAttribute("data-compact"), cut: e.querySelector("[data-cut]") !== null, ink: c.color, ground: c.backgroundColor, edge: c.boxShadow }; }),
        order: [...row.querySelectorAll("button")].filter((e) => !e.closest(".cl-tab")).map((e) => e.getAttribute("aria-label")),
        in: front.left >= view.left - 1 && front.right <= plus.left + 1,
      };
    })()`);
    console.log(`tabs ${name}: ${JSON.stringify(r)}`);
    const has = await doc("[data-open-tabs]") !== undefined;
    if (has !== arrow) throw new Error(`${name}: the list's arrow is ${has ? "" : "not "}there`);
    if (has && r.order.indexOf("Panel tabs") !== 0) throw new Error(`${name}: the arrow is not the first after the tabs: ${r.order.join(", ")}`);
    if (!has && r.tabs.some((t) => t.cut || t.icon)) throw new Error(`${name}: a name is cut and no arrow says so`);
    const wide = r.tabs.filter((t) => !t.front && t.w > 134.5);
    if (wide.length > 0) throw new Error(`${name}: wider than 134: ${JSON.stringify(wide)}`);
    const own = r.tabs.find((t) => t.front);
    if (own?.cut === true && own.w < 319) throw new Error(`${name}: the front tab's name is cut at ${own.w}`);
    if (!r.in) throw new Error(`${name}: the tab in front is not in sight`);
  };
  // Off the tabs: one the pointer rests on shows its whole name in a copy over its neighbours, + among them.
  const away = async () => { await point(".cl-composer__box"); await wait(500); };
  const shot = async (name: string, arrow: boolean) => { await shoot(name, away); await row(name, arrow); };
  const add = async (kind: string) => {
    await away();
    if (await doc(".cl-panel-tabs__new[aria-label='New tab']")) await press("a new tab", ".cl-panel-tabs__new[aria-label='New tab']");
    await press(kind, `[data-panel-option="${kind}"]`);
    await wait(1_200);
  };
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => new Response(`<title>${PAGES[Number(new URL(req.url).pathname.slice(1))]}</title><body style="font:16px sans-serif">The house and its rooms`, { headers: { "content-type": "text/html" } }) });
  const visit = async (n: number) => {
    await add("browser");
    await press("the address", ".cl-browser__address");
    await cdp.send("Input.insertText", { text: `http://127.0.0.1:${server.port}/${n}` }, (await doc(".cl-browser__address"))!.session);
    const at = (await doc(".cl-browser__address"))!.session;
    for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }, at);
    await until(PAGES[n]!, () => doc("[data-panel-tab]", PAGES[n]!));
    await wait(1_000);
  };
  const front = async (name: string) => { await away(); await press(name, "[data-panel-tab] [role=tab]", name); };
  try {
    await press("the panel", "button.cl-panel-toggle[aria-label=Panel]");
    await wait(1_200);
    // Whatever was open there before is closed, as a person closes it.
    for (let i = 0; i < 12 && await doc("[data-panel-tab]"); i++) { await press("a tab's cross", "[data-panel-tab][data-active] .cl-tab__close"); await wait(500); }
    if (await doc("[data-panel-tab]")) throw new Error("The panel still has a tab");
    await press("Changes", '[data-panel-option="diff"]');
    await wait(2_000);
    await shot("tabs-one", false);
    await add("files");
    await shot("tabs-two-short", false);
    await visit(0);
    // The long one in front shows its whole name, for which the others go to their icons; behind another it fades. The arrow is there for both.
    await shot("tabs-three-long-front", true);
    await front("Changes");
    await shot("tabs-three", true);
    await shoot("tabs-three-list", async () => { await key("Escape", 27); await press("the list", "[data-open-tabs]"); await wait(500); });
    await key("Escape", 27);
    await point("[data-panel-tab]:nth-of-type(3) [role=tab]");
    await shoot("tabs-three-hover", async () => { await away(); await point("[data-panel-tab]:nth-of-type(3) [role=tab]"); await wait(900); });
    await visit(1); await visit(2); await visit(3); await add("terminal");
    await front("Changes");
    await shot("tabs-seven", true);
    await shoot("tabs-seven-list", async () => { await key("Escape", 27); await press("the list", "[data-open-tabs]"); await wait(500); });
    await press("a tab of the list", ".cl-panel-tabs__list [role=menuitemradio]", PAGES[2]!);
    await wait(1_000);
    await shot("tabs-seven-long-front", true);
    await press("Fill", "[data-panel-expand]");
    await wait(1_000);
    await shot("tabs-seven-full", true);
    await press("Split", "[data-panel-expand]");
    await press("the panel again", "button.cl-panel-toggle[aria-label=Panel][aria-pressed=true]");
  } finally { void server.stop(true); }
}
