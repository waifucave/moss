import { connectorAnswer, fakeCore, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { plain } from "../client/local";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { iconUrl, PluginIndexEntry, toDetail, toInstalled, toResults } from "../client/entry";
import { arrange, Detail, Installed, kindsOf, PluginIcon, stateText } from "../client/Installed";
import { S } from "../client/strings";
import type { InstalledPlugin } from "../client/types";
import { ENTRIES, INDEXES, INSTALLED, INSTALLED_ICONS, INSTALLED_LOG, INSTALLED_SETTINGS, installedDetail, NOW } from "../gallery/fixtures";

afterEach(cleanup);

/** How the fake core answers a setting's change, by key (a card's ask, a refusal); applied otherwise. */
const settingAnswers: Record<string, () => unknown> = {};
/** The development folders the fake core lists. */
let devFolders: { path: string; pluginId?: string; addedAt: number; expiresAt: number; lastReloadAt?: number }[] = [];
afterEach(() => {
  for (const k of Object.keys(settingAnswers)) delete settingAnswers[k];
  devFolders = [];
});

async function mount(params: { spot?: string; key?: string; tab?: string; id?: string } = { tab: "find" }, installState: "found" | "running" = "found", overrides: Parameters<typeof fakeCore>[0] = {}) {
  const core = fakeCore({
    "plugin.list": () => ({ plugins: INSTALLED, adultConfirmed: false }),
    "plugin.connector.list": () => ({ connectors: [] }),
    "plugin.ui": () => ({ plugins: Object.entries(INSTALLED_ICONS).map(([pluginId, icon]) => ({ pluginId, icon })) as never }),
    "plugin.get": ({ id }) => ({ plugin: installedDetail(id) }),
    "plugin.settings.get": ({ id }) => ({ settings: (INSTALLED_SETTINGS[id] ?? []) as never }),
    "plugin.auth.list": () => ({ auth: [] }),
    "plugin.logs": () => ({ lines: INSTALLED_LOG }),
    "plugin.remove": () => ({ applied: false, card: "card_1" }),
    "plugin.setEnabled": () => ({ applied: true }),
    "plugin.settings.set": ({ key }) => (settingAnswers[key]?.() ?? { applied: true }) as never,
    "plugin.restart": () => ({ ok: true }),
    "plugin.dev.list": () => ({ folders: devFolders as never }),
    "plugin.dev.add": () => ({ applied: false, card: "card_dev" }),
    "plugin.dev.remove": () => ({ ok: true }),
    "plugin.dev.renew": () => ({ applied: false, card: "card_renew" }),
    "plugin.grant.list": () => ({ grants: [{ token: "g1", path: "/Users/me/clips/a.mov", kind: "file", access: "read", addedAt: NOW }, { token: "g2", path: "/Users/me/exports", kind: "folder", access: "write", addedAt: NOW }] as never }),
    "plugin.grant.remove": () => ({ removed: true }),
    "plugin.setScope": () => ({ applied: true }),
    "plugin.setComputers": () => ({ applied: true }),
    "plugin.confirmAdult": () => ({ ok: true }),
    "computer.list": () => ({ computers: [{ name: "Studio" }, { name: "Laptop" }] as never }),
    "ui.secret": () => ({ opened: true }),
    "ui.pick": () => ({ token: "pick-1", name: "tarot" }),
    "plugin.update": ({ id, list }) => (list
      ? { updated: [], offered: [{ id: "tarot-panel", from: "1.2.0", to: "1.3.0", why: "you can apply it" }, { id: "mcp-linear", from: "0.0.0", to: "0.1.0", why: "it's pinned to its version" }] }
      : { updated: [], offered: [{ id: id!, from: "1.2.0", to: "1.3.0", why: "waiting for your yes on its card" }] }),
    "plugin.pin": () => ({ applied: true }),
    "notify.mutes": () => ({ muted: ["tarot-panel"] }),
    "notify.setMuted": () => ({ ok: true }),
    "plugin.index.add": () => ({ applied: false, card: "card_2" }),
    "plugin.index.remove": () => ({ applied: false, card: "card_3" }),
    "plugin.index.list": () => ({ indexes: INDEXES }),
    "plugin.index.search": ({ query }) => ({ entries: ENTRIES.filter((e) => !query || e.id.includes(query) || plain(e.name).toLowerCase().includes(query.toLowerCase())) }),
    "plugin.install": ({ source }) => {
      if (source.from === "wrap" && source.kind === "mcp-config") return { id: "mcp-a", state: "found", more: [{ id: "mcp-b", state: "found" }] } as never;
      if (source.from === "npm" && source.name === "bad") return Promise.reject(new Error("invalid: no such package"));
      const id = source.from === "index" ? source.id : "local";
      return id === "terminal-plus" ? Promise.reject(new Error("hash mismatch")) : { id, state: installState };
    },
    ...overrides,
  });
  const routes: unknown[] = [];
  render(
    <TestLayer runtime={runtimeWith({ core: () => core })}>
      <PluginIndexEntry props={{ route: "plugins", params, navigate: (r) => routes.push(r), now: NOW }} />
    </TestLayer>,
  );
  await act(() => settle());
  return { core, routes };
}

/** Which of the page's views is on: the front page, or one a menu leads to. */
const view = () => document.querySelector("[data-plugins-view]")?.getAttribute("data-plugins-view");
/** A pick from one of the page's menus. */
const go = async (menu: string, item: string) => {
  fireEvent.click(screen.getByRole("button", { name: menu }));
  fireEvent.click(within(screen.getByRole("menu")).getByRole(/^(Yours|By|Its|Agent|Pill|App|Settings|Avatar)/.test(item) ? "menuitemradio" : "menuitem", { name: item }));
  await act(() => settle());
};

const rows = () => within(screen.getByRole("list", { name: "Results" })).getAllByRole("listitem");

describe("the plugin index", () => {
  test("results name their index and their newest version", () => {
    const results = toResults(ENTRIES, INDEXES);
    expect(results.map((r) => [r.id, r.indexName, r.version])).toEqual([
      ["tarot-panel", "Community plugins", "1.2.0"],
      ["weather-routine", "Community plugins", "0.3.1"],
      ["chibi-pack", "Community plugins", "2.1.0"],
      ["terminal-plus", "Friends' plugins", "0.9.0"],
      ["story-mode", "Friends' plugins", "0.1.0"],
    ]);
  });

  test("lists every result, marks what is installed, newer or for adults (no review mark), and the indexes", async () => {
    await mount();
    expect(rows().map((r) => r.querySelector(".cl-plugin-index__name")?.textContent)).toEqual(["Tarot panel", "Weather routine", "Chibi pack", "Terminal plus", "Story mode18+"]);
    expect(rows()[0]!.textContent).toContain("Installed 1.2.0");
    expect(rows()[2]!.textContent).toContain("2.1.0 available");
    expect(within(rows()[1]!).getByRole("button", { name: "Install Weather routine" })).toBeTruthy();
    const indexes = within(screen.getByRole("list", { name: "Indexes" })).getAllByRole("listitem");
    expect(indexes.map((i) => i.textContent)).toEqual([
      "Community pluginshttps://plugins.example.org/index.json · Checked 12 min ago",
      "Friends' pluginshttps://plugins.example.net/index.json · Checked 3 h ago",
    ]);
  });

  test("searching asks the core again", async () => {
    const { core } = await mount();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search the plugin index" }), { target: { value: "chibi" } });
    fireEvent.submit(screen.getByRole("search"));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "plugin.index.search").map((c) => c.params)).toEqual([{ limit: 50 }, { query: "chibi", limit: 50 }]);
    expect(rows().map((r) => r.querySelector(".cl-plugin-index__name")?.textContent)).toEqual(["Chibi pack"]);
  });

  test("a search that fails says why and shows no older results; pressing Search again asks again", async () => {
    let down = false;
    const { core } = await mount({ tab: "find" }, "found", { "plugin.index.search": () => (down ? Promise.reject(new Error("failed: the list can't be reached")) : { entries: ENTRIES }) });
    expect(rows().length).toBeGreaterThan(0);
    down = true;
    fireEvent.change(screen.getByRole("searchbox", { name: "Search the plugin index" }), { target: { value: "chibi" } });
    fireEvent.submit(screen.getByRole("search"));
    await act(() => settle());
    expect(screen.queryByRole("list", { name: "Results" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe("That didn't work: the list can't be reached");
    down = false;
    fireEvent.submit(screen.getByRole("search"));
    await act(() => settle());
    expect(rows().length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(core.calls.filter((c) => c.method === "plugin.index.search")).toHaveLength(3);
  });

  test("install asks the core; a plugin waiting for its OK says so, and a failed one can be tried again", async () => {
    const { core } = await mount();
    fireEvent.click(screen.getByRole("button", { name: "Install Weather routine" }));
    fireEvent.click(screen.getByRole("button", { name: "Install Terminal plus" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "plugin.install").map((c) => c.params)).toEqual([
      { source: { from: "index", id: "weather-routine", index: INDEXES[0]!.url } },
      { source: { from: "index", id: "terminal-plus", index: INDEXES[1]!.url } },
    ]);
    expect(within(rows()[1]!).getByRole("status").textContent).toBe("Waiting for your OK");
    expect(within(rows()[3]!).getByRole("status").textContent).toBe("Couldn't install");
    expect(within(rows()[3]!).getByRole("button", { name: "Install Terminal plus" })).toBeTruthy();
  });

  test("from a placeholder: says what it is looking for, and searches for the key", async () => {
    const { core } = await mount({ spot: "panel", key: "terminal" });
    expect(screen.getByRole("note").textContent).toContain("Looking for a plugin for the terminal panel.");
    expect(core.calls.find((c) => c.method === "plugin.index.search")?.params).toEqual({ query: "terminal", limit: 50 });
    expect(rows().map((r) => r.querySelector(".cl-plugin-index__name")?.textContent)).toEqual(["Terminal plus"]);
  });

  test("the front page, and what its menus lead to: each has its title and the way back", async () => {
    await mount({});
    const title = () => screen.getByRole("heading", { level: 1 }).textContent;
    expect(title()).toBe("Plugins");
    for (const [menu, item, view] of [["More", "Updates", "Updates"], ["More", "Find plugins", "Find plugins"], ["More", "Indexes", "Indexes"], ["Add", "From an index", "Find plugins"], ["Add", "From a folder", "From a folder"], ["Add", "An MCP server", "An MCP server"], ["Add", "From npm", "From npm"], ["Add", "Make one", "Make one"]] as const) {
      await go(menu, item);
      expect(title()).toBe(view);
      fireEvent.click(screen.getByRole("button", { name: "All plugins" }));
      await act(() => settle());
      expect(title()).toBe("Plugins");
    }
    // The way picked is alone on the page, with one sentence and the rest behind the question mark; another is a press away in the same menu.
    await go("Add", "An MCP server");
    expect([screen.getAllByRole("region").map((r) => r.getAttribute("aria-label")), screen.queryByText(/secret store/)]).toEqual([["An MCP server"], null]);
    fireEvent.click(screen.getByRole("button", { name: "More about this" }));
    expect(screen.getByRole("tooltip").textContent).toContain("secret store");
    await go("Add", "From npm");
    expect([title(), screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))]).toEqual(["From npm", ["From npm"]]);
  });
});

describe("the Plugins page: what is installed", () => {
  const groupNames = () => screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"));
  const names = (group: string) => within(screen.getByRole("list", { name: group })).getAllByRole("listitem").map((li) => li.querySelector(".cl-plugin-index__name")?.textContent);

  test("the list narrows to what a plugin brings; what the person added comes before what came with the app", async () => {
    const p = (id: string, labels: string[], bundled = false): InstalledPlugin => ({ id, name: id, state: "running", enabled: true, source: "", children: [], labels, ...(bundled ? { bundled } : {}) }) as unknown as InstalledPlugin;
    const all = [p("a-moss", ["Tools", "Theme"], true), p("tarot", ["Tools", "App page"]), p("paint", ["Theme"])];
    const ids = (kind?: string) => arrange(all, { kind }).rest.map((x) => x.id);
    expect([kindsOf(all), ids(), ids("Theme"), ids("App page")]).toEqual([["Theme", "Tools", "App page"], ["paint", "tarot", "a-moss"], ["paint", "a-moss"], ["tarot"]]);
    render(<Installed plugins={all} query="" onQuery={() => undefined} onOpen={() => undefined} loading={false} />);
    fireEvent.click(screen.getByRole("radio", { name: "Themes" }));
    expect(screen.getAllByRole("button", { name: /^Open/ }).map((b) => b.getAttribute("aria-label"))).toEqual(["Open paint", "Open a-moss"]);
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    expect(screen.getAllByRole("button", { name: /^Open/ })).toHaveLength(3);
  });

  test("a row shows what the plugin brings as small labels, and its parts keep their own; none names a kind of plugin", async () => {
    await mount({});
    const row = screen.getByRole("button", { name: "Open Tarot panel" }).closest("li")!;
    expect([...row.querySelectorAll(".cl-plugin-index__label")].map((e) => e.textContent)).toEqual(["Tools", "Pill target", "App page"]);
    const listed = toInstalled(INSTALLED, "en", INSTALLED_ICONS);
    expect(listed.find((p) => p.id === "moss")?.labels).toEqual(["Tools", "Skills", "Settings section", "Theme", "Avatar renderer"]);
    expect(listed.find((p) => p.id === "moss")?.parts).toEqual([{ name: "Shell", labels: [] }, { name: "Settings", labels: [] }]);
    expect(listed.find((p) => p.id === "weather-routine")?.labels).toBeUndefined();
  });

  test("a row's menu: its page, on or off, a bot's parts beside it, and removing, which asks on a card; the plugin's page has the parts' switch too", async () => {
    const { core } = await mount({});
    fireEvent.click(screen.getByRole("button", { name: "More for Tarot panel" }));
    const parts = within(screen.getByRole("menu")).getByRole("menuitemradio", { name: "Its parts beyond Tarot's tab" });
    expect(parts.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(parts);
    await act(() => settle());
    await go("More for Tarot panel", "Turn off");
    await go("More for Tarot panel", "Remove…");
    expect(core.calls.filter((c) => /setEnabled|remove/.test(c.method)).map((c) => c.params)).toEqual([{ id: "tarot-panel", enabled: false, part: "app" }, { id: "tarot-panel", enabled: false }, { id: "tarot-panel" }]);
    expect(screen.getByRole("status").textContent).toBe("Answer the card to remove it.");
    fireEvent.click(screen.getByRole("button", { name: "More for MOSS" }));
    expect(within(screen.getByRole("menu")).queryByRole("menuitemradio")).toBeNull();
    cleanup();
    const page = await mount({ id: "tarot-panel" });
    const sw = screen.getByRole("switch", { name: "Its parts beyond Tarot's tab" });
    // In a person's words, the row's chip words, never a point's name; a switch, not a button saying On.
    const said = sw.closest(".cl-plugin-index__app-parts")!.textContent;
    expect(said).toBe("Its parts beyond Tarot's tab: Pill target, Tools");
    fireEvent.click(sw);
    await act(() => settle());
    expect(page.core.calls.find((c) => c.method === "plugin.setEnabled")?.params).toEqual({ id: "tarot-panel", enabled: false, part: "app" });
  });

  test("one plugin.list, no call per plugin; what needs the person first, then their plugins, the app's own after what they added", async () => {
    const { core } = await mount({});
    expect(core.calls.map((c) => c.method)).toEqual(["plugin.list", "plugin.ui", "plugin.connector.list"]);
    expect(groupNames()).toEqual(["Needs you", "Your plugins"]);
    expect(names("Needs you")).toEqual(["My panel", "Story mode", "Weather routine"]);
    expect(names("Your plugins")).toEqual(["linear", "Tarot panel", "Terminal plus", "MOSS"]);
    const row = (name: string) => screen.getByRole("button", { name: `Open ${name}` }).closest("li")!;
    const chips = (name: string) => [...row(name).querySelectorAll(".cl-plugin-index__chip")].map((c) => c.textContent);
    expect([chips("MOSS"), chips("Terminal plus"), chips("My panel"), chips("linear")]).toEqual([["Included"], ["Off"], ["In development"], []]);
    expect(row("Story mode").textContent).toContain("Can't load: needs a newer MOSS");
    expect(row("My panel").textContent).toContain("Stopped: it crashed three times in two minutes");
  });

  test("a few of the person's plugins stand on the page, the next are named, and Show all brings the rest; a search or a kind shows every match", async () => {
    const more = Array.from({ length: 9 }, (_, i) => ({ ...INSTALLED[0]!, id: `p-${i}`, name: `Plugin ${i}`, source: "local" as const, children: [], labels: i === 7 ? ["Skills", "Panel"] : ["Theme"] }));
    await mount({}, "found", { "plugin.list": () => ({ plugins: more, adultConfirmed: false }) });
    expect(names("Your plugins")).toEqual(["Plugin 0", "Plugin 1", "Plugin 2", "Plugin 3"]);
    expect(screen.getByText("Plugin 4, Plugin 5, Plugin 6 and 2 more")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(names("Your plugins")).toHaveLength(9);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    fireEvent.click(screen.getByRole("radio", { name: "Themes" }));
    expect([names("Your plugins").length, screen.queryByRole("button", { name: "Show all" })]).toEqual([8, null]);
    fireEvent.click(screen.getByRole("radio", { name: "Connectors" }));
    expect(screen.getByText("None of your plugins brings that (Connectors).")).toBeTruthy();
    // What has no button of its own is in the menu beside them.
    fireEvent.click(screen.getByRole("button", { name: "Order and filter" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitemradio", { name: "Panel" }));
    expect(names("Your plugins")).toEqual(["Plugin 7"]);
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    expect(names("Your plugins")).toHaveLength(4);
  });

  const connectorsOf = (n: number, added: Record<string, string> = {}) => ({
    connectors: Array.from({ length: n }, (_, i) => ({
      id: `site-${i}`, name: `site ${i}`, address: `https://mcp.site-${i}.example/mcp?login`, about: i === 1 ? "Reads your boards." : "Finds your notes.", access: "sign-in", docs: "https://site.example/docs", read: "2026-12-23",
      ...(i === 1 ? { limit: "An administrator may have to allow it first." } : {}), ...(added[`site-${i}`] !== undefined ? { plugin: added[`site-${i}`] } : {}),
    })),
  });
  const known = (id: string) => document.querySelector<HTMLElement>(`[data-connector="${id}"]`)!;
  const hear = async (core: { emit: (type: string, e: never) => void }) => { await act(async () => { core.emit("moss.settings.invalidate", { type: "moss.settings.invalidate" } as never); await settle(); }); };

  test("the person's own apps on a Mac stand first and connect with one press; what needs setting up opens its page, with its steps", async () => {
    const part = (id: string, over: object = {}) => ({ id, name: id, about: "Looks it up.", asks: "macOS asks next.", plugin: `moss/${id}`, on: false, ...over });
    const { core } = await mount({}, "found", {
      "plugin.connector.list": () => ({ ...connectorsOf(1), parts: [part("calendar"), part("mail", { on: true, picture: "aWNvbg==" }), part("google", { setUp: true })] }) as never,
      "plugin.install": () => ({ id: "moss/calendar", state: "off", card: "card_9" }) as never,
    });
    expect(names("Popular plugins")).toEqual(["calendar", "mail", "google", "site 0"]);
    // A picture where there is one, else the first letter.
    expect([known("mail").querySelector("img")?.getAttribute("src"), known("calendar").querySelector("img")]).toEqual(["data:image/png;base64,aWNvbg==", null]);
    expect([known("calendar").textContent?.includes("On this Mac"), within(known("mail")).getByRole("button", { name: "Open mail" }) !== null]).toEqual([true, true]);
    await act(async () => { fireEvent.click(within(known("calendar")).getByRole("button", { name: "Connect calendar" })); await settle(); });
    expect(core.calls.find((c) => c.method === "plugin.install")?.params).toEqual({ source: { from: "part", id: "moss/calendar" } });
    await act(async () => { fireEvent.click(within(known("google")).getByRole("button", { name: "Set up google" })); await settle(); });
    expect(core.calls.some((c) => c.method === "plugin.get" && (c.params as { id?: string }).id === "moss/google")).toBe(true);
  });

  test("popular plugins stand under the person's own: a letter, what each is for, its maker's address; a few, then all; a search or Connectors narrows them, another kind has none", async () => {
    await mount({}, "found", { "plugin.connector.list": () => connectorsOf(10) as never });
    expect(groupNames()).toEqual(["Needs you", "Your plugins", "Popular plugins"]);
    expect(names("Popular plugins")).toHaveLength(8);
    expect([known("site-0").querySelector(".cl-plugin-index__letter")?.textContent, known("site-0").querySelector("img")]).toEqual(["S", null]);
    expect(known("site-0").textContent).toContain("Finds your notes.Connector\u2002·\u2002mcp.site-0.example");
    expect(known("site-0").textContent).not.toContain("login");
    // What has to be so at the maker's first is behind its question mark.
    expect([within(known("site-1")).queryByRole("button", { name: "More about this" }) !== null, within(known("site-0")).queryByRole("button", { name: "More about this" })]).toEqual([true, null]);
    fireEvent.click(screen.getByRole("button", { name: "Show all popular plugins" }));
    expect(names("Popular plugins")).toHaveLength(10);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer popular plugins" }));
    fireEvent.click(screen.getByRole("radio", { name: "Skills" }));
    expect(screen.queryByRole("list", { name: "Popular plugins" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Connectors" }));
    expect(names("Popular plugins")).toHaveLength(10);
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "boards" } });
    expect(names("Popular plugins")).toEqual(["site 1"]);
    // Found among these, it isn't said that nothing matches.
    expect(screen.queryByText(/None of your plugins/)).toBeNull();
  });

  test("a core without the list shows the page as it was", async () => {
    await mount({}, "found", { "plugin.connector.list": () => { throw new Error("unknown method"); } });
    expect([groupNames(), screen.queryByRole("alert")]).toEqual([["Needs you", "Your plugins"], null]);
  });

  test("Connect adds it by its maker's address and waits for the card's OK; a sign-in is offered only once its maker asks, and then its page opens it", async () => {
    let state: "found" | "running" | undefined;
    let sign: "signed-out" | "refreshing" | "signed-in" | undefined;
    const { core } = await mount({}, "found", {
      "plugin.connector.list": () => connectorsOf(2, state === undefined ? {} : { "site-0": "mcp-site" }) as never,
      "plugin.list": () => ({ plugins: [...INSTALLED, ...(state === undefined ? [] : [{ ...INSTALLED[0]!, id: "mcp-site", name: "site 0", state, children: [] }])] as never, adultConfirmed: false }),
      "plugin.install": () => { state = "found"; return { id: "mcp-site", state: "found" } as never; },
      "plugin.auth.list": () => ({ auth: sign === undefined ? [] : [{ index: 3, method: "oauth-pkce", state: sign }] }) as never,
      "plugin.auth.signIn": () => { sign = "refreshing"; return { state: "refreshing" } as never; },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect site 0" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "plugin.install").map((c) => c.params)).toEqual([{ source: { from: "wrap", kind: "mcp-url", value: "https://mcp.site-0.example/mcp?login" }, connect: true }]);
    expect([known("site-0").dataset.step, known("site-0").textContent?.includes("Waiting for your OK"), screen.queryByRole("button", { name: /^Sign in/ })]).toEqual(["ok", true, null]);
    state = "running";
    await hear(core);
    expect([known("site-0").dataset.step, screen.queryByRole("button", { name: /^Sign in/ })]).toEqual(["added", null]);
    sign = "signed-out";
    await hear(core);
    fireEvent.click(screen.getByRole("button", { name: "Sign in to site 0" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "plugin.auth.signIn").map((c) => c.params)).toEqual([{ id: "mcp-site", index: 3 }]);
    expect(known("site-0").textContent).toContain("Finish signing in in your browser");
    sign = "signed-in";
    await hear(core);
    fireEvent.click(within(known("site-0")).getByRole("button", { name: "Open site 0" }));
    await act(() => settle());
    expect(core.calls.some((c) => c.method === "plugin.get" && (c.params as { id: string }).id === "mcp-site")).toBe(true);
    // Only what was connected here is asked for its sign-in, never each plugin of the list.
    expect(new Set(core.calls.filter((c) => c.method === "plugin.auth.list").map((c) => (c.params as { id: string }).id))).toEqual(new Set(["mcp-site"]));
  });

  /** The pictures asked for from now on: this world serves none, so each has failed already when it is looked for. */
  const picturesTried = () => {
    const tried: string[] = [], set = HTMLImageElement.prototype.setAttribute;
    HTMLImageElement.prototype.setAttribute = function (name: string, value: string) { if (name === "src" && !tried.includes(value)) tried.push(value); set.call(this, name, value); };
    return { tried, stop: () => { HTMLImageElement.prototype.setAttribute = set; } };
  };

  test("once it is connected its own picture stands where the letter was, and in the person's list; one that doesn't load leaves the letter", async () => {
    const { tried, stop } = picturesTried();
    await mount({}, "found", {
      "plugin.connector.list": () => connectorsOf(2, { "site-0": "mcp-site" }) as never,
      "plugin.list": () => ({ plugins: [{ ...INSTALLED[0]!, id: "mcp-site", name: "site 0", state: "running", children: [], icon: "mcp-site.png", treeHash: "sha256:a" }] as never, adultConfirmed: false }),
    });
    stop();
    for (const img of document.querySelectorAll("img")) fireEvent.error(img);
    // The one that isn't connected asks for none.
    expect(tried).toEqual(["/_icon/mcp-site?v=sha256%3Aa"]);
    expect(["site-0", "site-1"].map((id) => known(id).querySelector(".cl-plugin-index__letter")?.textContent)).toEqual(["S", "S"]);
  });

  test("a sign-in that didn't open after the yes says so at its connector", async () => {
    const { core } = await mount({}, "found", { "plugin.connector.list": () => connectorsOf(1) as never, "plugin.install": () => ({ id: "mcp-site", state: "found", card: "card_7" }) as never });
    fireEvent.click(screen.getByRole("button", { name: "Connect site 0" }));
    await act(() => settle());
    await act(async () => { core.emit("plugin_card_note", { type: "plugin_card_note", card: "card_7", change: "connector-sign-in", note: "Its sign-in service didn't answer. Try again later." } as never); await settle(); });
    expect(within(known("site-0")).getByRole("alert").textContent).toBe("That didn't work: Its sign-in service didn't answer. Try again later.");
  });

  test("one that can't be added says why in its place, and can be tried again", async () => {
    await mount({}, "found", { "plugin.connector.list": () => connectorsOf(1) as never, "plugin.install": () => Promise.reject(new Error("failed: the network is away")) });
    fireEvent.click(screen.getByRole("button", { name: "Connect site 0" }));
    await act(() => settle());
    expect(within(known("site-0")).getByRole("alert").textContent).toBe("That didn't work: the network is away");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Connect site 0" }).disabled).toBe(false);
  });

  test("each row: its own picture (an image of its files on the app's route), MOSS's mark for the app, else the puzzle; what it brings, else where it came from; no 0.0.0 for a wrapper", async () => {
    await mount({});
    const row = (name: string) => screen.getByRole("button", { name: `Open ${name}` }).closest("li")!;
    expect(row("Tarot panel").querySelector("img")?.getAttribute("src")).toBe("/_t/tarot-panel/assets/tarot%20card.png");
    expect(row("MOSS").querySelector(".cl-plugin-index__mark")).toBeTruthy();
    expect(row("MOSS").querySelector("img")).toBeNull();
    expect(row("linear").querySelector("img")).toBeNull();
    expect(row("linear").querySelector(".cl-plugin-index__mark")).toBeNull();
    expect(row("linear").querySelector("svg")).toBeTruthy();
    expect(row("Tarot panel").querySelector(".cl-plugin-index__line")?.textContent).toBe("ToolsPill targetApp page");
    expect(row("Tarot panel").querySelector("button")?.title).toBe("Draws a card each morning and keeps a reading journal beside the conversation.");
    expect(row("linear").querySelector(".cl-plugin-index__line")?.textContent).toBe("Wrapped by MOSS");
    expect(toInstalled(INSTALLED).find((p) => p.id === "mcp-linear")).not.toHaveProperty("version");
  });

  test("a plugin off, waiting for its OK or without UI shows its manifest icon on the app's picture-only route; one that doesn't load is the puzzle", async () => {
    expect(toInstalled(INSTALLED, "en", INSTALLED_ICONS).find((p) => p.id === "terminal-plus")?.icon).toEqual({ url: "/_icon/terminal-plus", mayFail: true });
    // One with a picture `plugin.ui` names keeps that; one with neither has none.
    expect(toInstalled(INSTALLED, "en", INSTALLED_ICONS).find((p) => p.id === "tarot-panel")?.icon).toEqual({ url: "/_t/tarot-panel/assets/tarot%20card.png" });
    expect(toInstalled(INSTALLED, "en", INSTALLED_ICONS).find((p) => p.id === "weather-routine")?.icon).toBeUndefined();
    await mount({});
    // This test's world serves no picture: it doesn't load, and the row shows the puzzle.
    const row = screen.getByRole("button", { name: "Open Terminal plus" }).closest("li")!;
    const img = row.querySelector("img");
    if (img !== null) fireEvent.error(img);
    await act(() => settle());
    expect(row.querySelector("img")).toBeNull();
    expect(row.querySelector("svg")).toBeTruthy();
  });

  test("the picture-only route's URL names the tree, so a load that failed for one tree is tried again for the next", async () => {
    const withTree = INSTALLED.map((p) => (p.id === "terminal-plus" ? { ...p, treeHash: "sha256:aa" } : p));
    expect(toInstalled(withTree as never, "en", INSTALLED_ICONS).find((p) => p.id === "terminal-plus")?.icon).toEqual({ url: "/_icon/terminal-plus?v=sha256%3Aaa", mayFail: true });
    // This test's world serves no picture: the first tree's load fails, and the puzzle shows.
    const view = render(<PluginIcon icon={{ url: "/_icon/x?v=sha256%3Aaa", mayFail: true }} />);
    const img = view.container.querySelector("img");
    if (img !== null) fireEvent.error(img);
    expect(view.container.querySelector("img")).toBeNull();
    expect(view.container.querySelector("svg")).toBeTruthy();
    // The same plugin, a new tree: a new URL, tried.
    // (Here that load fails too, at once; what counts is that it was tried.)
    const tried: string[] = [];
    const seen = new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n instanceof HTMLImageElement) tried.push(n.getAttribute("src") ?? "");
    });
    seen.observe(view.container, { childList: true, subtree: true });
    view.rerender(<PluginIcon icon={{ url: "/_icon/x?v=sha256%3Abb", mayFail: true }} />);
    await act(() => settle());
    seen.disconnect();
    expect(tried).toEqual(["/_icon/x?v=sha256%3Abb"]);
  });

  test("a plugin whose client didn't build says why in its row (the registry's reason, as the core made it plain)", () => {
    expect(stateText("invalid", "its client didn't build: client/index.tsx: Could not resolve \"left-pad\"")).toBe(`${stateText("invalid", undefined)}: its client didn't build: client/index.tsx: Could not resolve "left-pad"`);
  });

  test("a picture only from the plugin's own files: never a remote one, an absolute path or a step out", () => {
    expect(iconUrl("tarot", "a/b.png")).toBe("/_t/tarot/a/b.png");
    for (const bad of ["https://x.example/a.png", "data:image/png;base64,AA", "/etc/a.png", "../a.png", "a//b.png", "a/../../b.png", ""]) expect(iconUrl("tarot", bad)).toBeUndefined();
  });

  test("the search narrows by name, id or a part's name", async () => {
    await mount({});
    const search = screen.getByRole("searchbox", { name: "Search your plugins" });
    fireEvent.change(search, { target: { value: "tar" } });
    expect(groupNames()).toEqual(["Your plugins"]);
    expect(names("Your plugins")).toEqual(["Tarot panel"]);
    fireEvent.change(search, { target: { value: "terminal-" } });
    expect(names("Your plugins")).toEqual(["Terminal plus"]);
    fireEvent.change(search, { target: { value: "settings" } });
    expect(names("Your plugins")).toEqual(["MOSS"]);
    fireEvent.change(search, { target: { value: "spreadsheet" } });
    expect(screen.getByText("None of your plugins matches “spreadsheet”.")).toBeTruthy();
  });

  test("a state's own word is said once", () => {
    expect(stateText("stopped", "Stopped after three crashes in two minutes")).toBe("Stopped after three crashes in two minutes");
    expect(stateText("stopped", "plugin stopped: it crashed three times")).toBe("Stopped: it crashed three times");
    expect(stateText("stopped", "crashed 3 times in 10 minutes: its program didn't start within 30 seconds")).toBe("Stopped: crashed 3 times in 10 minutes: its program didn't start within 30 seconds");
    expect(stateText("found", "waiting for your OK")).toBe("Waiting for your OK");
  });

  test("opened: what it is, where from, what it may do, its tools, its settings (a key only as saved), its log", async () => {
    const { core } = await mount({});
    fireEvent.click(screen.getByRole("button", { name: "Open Tarot panel" }));
    await act(() => settle());
    expect(core.calls.map((c) => c.method).slice(3).sort()).toEqual(["command.list", "notify.mutes", "plugin.auth.list", "plugin.get", "plugin.grant.list", "plugin.logs", "plugin.settings.get", "tool.permissions"]);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Tarot panel");
    expect(screen.getByText("You added it in the app.")).toBeTruthy();
    const what = screen.getByRole("region", { name: "What it may do" }).textContent;
    expect(what).toContain("Reads your bots' conversations");
    expect(what).toContain("Reaches api.tarot.example");
    expect(within(screen.getByRole("list", { name: "Tools it gives your bots" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["DrawCard", "ReadJournal"]);
    const settings = screen.getByRole("region", { name: "Settings" });
    expect((within(settings).getByRole("textbox", { name: "Deck" }) as HTMLInputElement).value).toBe("Rider–Waite");
    expect(settings.textContent).toContain("Tarot API keySaved");
    expect(screen.getByRole("region", { name: "Its log" }).textContent).toContain("drew The Star");
    // The key: the app's own dialog, never a field here.
    expect(settings.querySelector("[data-setting='TAROT_KEY'] input")).toBeNull();
    fireEvent.click(within(settings).getByRole("button", { name: "Replace or remove…" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "ui.secret")?.params).toEqual({ id: "tarot-panel", key: "TAROT_KEY" });
  });

  test("a choice whose held value is not among its options still shows it, marked and not pressable; the options stay buttons", async () => {
    const row = INSTALLED_SETTINGS["tarot-panel"]!.find((r) => r.key === "spread")! as { value: unknown };
    const held = row.value;
    row.value = "grand";
    try {
      await mount({ id: "tarot-panel" });
      const spread = within(screen.getByRole("region", { name: "Settings" })).getByRole("radiogroup", { name: "Spread" });
      const radios = within(spread).getAllByRole("radio");
      expect(radios.map((r) => r.textContent)).toEqual(["grand", "three", "Celtic cross"]);
      expect(within(spread).getByRole("radio", { checked: true }).textContent).toBe("grand");
      expect((radios[0] as HTMLButtonElement).disabled).toBe(true);
      expect(spread.querySelector("select")).toBeNull();
    } finally {
      row.value = held;
    }
  });

  test("its plain settings are edited in place: a switch and a choice on the click, text and a number on Save or Enter; one that asks says so; a bot's has no control", async () => {
    const { core } = await mount({ id: "tarot-panel" });
    const answers = settingAnswers;
    const settings = screen.getByRole("region", { name: "Settings" });
    const sets = () => core.calls.filter((c) => c.method === "plugin.settings.set").map((c) => c.params);
    // A switch: saved on the click.
    fireEvent.click(within(settings).getByRole("switch", { name: "Reversed cards" }));
    await act(() => settle());
    // A choice, by its title (a language map's English).
    const spread = within(settings).getByRole("radiogroup", { name: "Spread" });
    expect(settings.querySelector("select")).toBeNull();
    expect(within(spread).getAllByRole("radio").map((o) => o.textContent)).toEqual(["three", "Celtic cross"]);
    expect(within(spread).getByRole("radio", { checked: true }).textContent).toBe("Celtic cross");
    // Pressed whenever the page was shown (a pick in a native menu would come after the press that opened it): one call, at the press.
    const realNow = Date.now;
    const t0 = realNow();
    Date.now = () => t0 + 10_000;
    const before = sets().length;
    try {
      fireEvent.keyDown(spread, { key: "ArrowLeft" });
      fireEvent.click(within(spread).getByRole("radio", { name: "three" }));
    } finally {
      Date.now = realNow;
    }
    expect(sets().length).toBe(before + 1);
    expect(sets().at(-1)).toMatchObject({ key: "spread", value: "three" });
    await act(() => settle());
    // A number: nothing until Save; empty puts the default back (null).
    const cards = within(settings).getByRole("spinbutton", { name: "Cards a day" }) as HTMLInputElement;
    expect([cards.min, cards.max]).toEqual(["1", "10"]);
    const save = (key: string) => within(settings.querySelector(`[data-setting='${key}']`) as HTMLElement).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save("cards").disabled).toBe(true);
    fireEvent.change(cards, { target: { value: "7" } });
    expect(sets()).toHaveLength(2);
    fireEvent.click(save("cards"));
    await act(() => settle());
    fireEvent.change(cards, { target: { value: "" } });
    fireEvent.submit(cards.closest("form")!);
    await act(() => settle());
    // Text, by Enter (the form's submit).
    const deck = within(settings).getByRole("textbox", { name: "Deck" });
    fireEvent.change(deck, { target: { value: "Thoth" } });
    fireEvent.submit(deck.closest("form")!);
    await act(() => settle());
    expect(sets()).toEqual([
      { id: "tarot-panel", key: "reversed", value: true },
      { id: "tarot-panel", key: "spread", value: "three" },
      { id: "tarot-panel", key: "cards", value: 7 },
      { id: "tarot-panel", key: "cards", value: null },
      { id: "tarot-panel", key: "deck", value: "Thoth" },
    ]);
    // One whose value feeds what the plugin runs: the row says so, and a card's ask is said on the status line.
    const region = settings.querySelector("[data-setting='region']")!;
    expect(region.textContent).toContain("Changing this asks you first.");
    answers.region = () => ({ applied: false, card: "card_9" });
    fireEvent.change(within(region as HTMLElement).getByRole("textbox", { name: "Region" }), { target: { value: "us" } });
    fireEvent.click(save("region"));
    await act(() => settle());
    expect(screen.getByRole("status").textContent).toBe("Answer the card to change it.");
    // A refused change: why, and the field shows what the core holds again (the page read it again).
    answers.deck = () => Promise.reject(new Error("invalid: deck: a string of up to 8,192 characters"));
    const deck2 = within(settings).getByRole("textbox", { name: "Deck" }) as HTMLInputElement;
    fireEvent.change(deck2, { target: { value: "Too long" } });
    fireEvent.click(save("deck"));
    await act(() => settle());
    expect(screen.getByRole("status").textContent).toBe("That didn't work: deck: a string of up to 8,192 characters");
    expect((within(settings).getByRole("textbox", { name: "Deck" }) as HTMLInputElement).value).toBe("Rider–Waite");
    // A bot's setting: its value and where it is set, no control.
    const voice = settings.querySelector("[data-setting='voice']")!;
    expect(voice.querySelector("input, select, button")).toBeNull();
    expect(voice.textContent).toContain("Set per bot, on that bot's Edit page.");
  });

  test("a plugin that holds notify: its notifications' mute switch reads notify.mutes and sets it on a click; its agent definitions", async () => {
    const { core } = await mount({ id: "tarot-panel" });
    const sw = screen.getByRole("switch", { name: "Tarot panel's notifications" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("region", { name: "Notifications" }).textContent).toContain("Muted");
    fireEvent.click(sw);
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "notify.setMuted")?.params).toEqual({ pluginId: "tarot-panel", muted: false });
    expect(screen.getByRole("region", { name: "Agent definitions" }).textContent).toContain("It adds an agent definition Reader: instructions an agent follows when your bot hands it work.");
  });

  test("the detail: the state as a badge beside the title, in the list's words", async () => {
    await mount({ id: "tarot-panel" });
    const head = screen.getByRole("heading", { level: 1 }).parentElement!;
    expect(head.querySelector(".cl-plugin-index__badge")?.textContent).toBe("On");
    expect(head.querySelector("img")?.getAttribute("src")).toBe("/_t/tarot-panel/assets/tarot%20card.png");
  });

  test("a connector's page has its tools in two groups; one tool and a whole group are set there, and what a card kept is taken back", async () => {
    const sent: unknown[] = [];
    await mount({ id: "tarot-panel" }, "found", {
      "tool.permissions": () => connectorAnswer({ pluginId: "tarot-panel", title: "Tarot", server: "tarot", set: true }) as never,
      "tool.setPermission": (p) => { sent.push(p); return { ok: true } as never; },
      "tool.takeBackRule": (p) => { sent.push(p); return { ok: true } as never; },
    });
    const group = (name: string) => screen.getByRole("region", { name });
    expect([group("Read only"), group("Can change things")].map((g) => g.querySelectorAll("[data-tool]").length)).toEqual([11, 14]);
    const pick = async (of: string, choice: string) => { fireEvent.click(within(screen.getByRole("radiogroup", { name: of })).getByRole("radio", { name: choice })); await act(() => settle()); };
    await pick("What Search may do", "Always block");
    await pick("Can change things: what every tool of Tarot here may do", "Always block");
    fireEvent.click(screen.getByRole("button", { name: "Take back Juniper's Always allow for Create a page" }));
    await act(() => settle());
    expect(sent[0]).toEqual({ server: "tarot", tool: "search", permission: "deny" });
    expect((sent[1] as { tools: string[] }).tools).toHaveLength(14);
    expect(sent[2]).toEqual({ server: "tarot", tool: "create_page", bot: "juniper" });
  });

  test("a connector that isn't connected yet says when its tools show", async () => {
    await mount({ id: "tarot-panel" }, "found", { "tool.permissions": () => ({ plugins: [], unconnected: [{ pluginId: "tarot-panel", name: "Tarot" }] }) as never });
    expect(screen.getByText("Its tools show here once it's connected.")).toBeTruthy();
  });

  test("a local server's plugin says whether it runs and how many models it lists, from the core's answer; any other says nothing (2026-11-24)", () => {
    const d = installedDetail("tarot-panel") as never;
    const pane = (local?: { running: boolean; models: number }) => {
      const r = render(<Detail plugin={toDetail(d, local === undefined ? {} : { auth: [], local })} onBack={() => undefined} onSwitch={() => undefined} onRestart={() => undefined} onRemove={() => undefined} onKey={() => undefined} onSignIn={() => undefined} onSignOut={() => undefined} />);
      const line = r.container.querySelector("[data-local-server]")?.textContent ?? null;
      r.unmount();
      return line;
    };
    expect(pane({ running: true, models: 3 })).toBe("Running, 3 models");
    expect(pane({ running: true, models: 1 })).toBe("Running, 1 model");
    expect(pane({ running: false, models: 0 })).toBe("Not running");
    expect(pane()).toBeNull();
  });

  test("a plugin that signs in to several services names each one's row; one with a single service needs no name", () => {
    const rows = (auth: object[]) => {
      const r = render(<Detail plugin={toDetail(installedDetail("tarot-panel") as never, { auth } as never)} onBack={() => undefined} onSwitch={() => undefined} onRestart={() => undefined} onRemove={() => undefined} onKey={() => undefined} onSignIn={() => undefined} onSignOut={() => undefined} />);
      const said = [...r.container.querySelectorAll("[data-sign-in]")].map((x) => x.textContent);
      r.unmount();
      return said;
    };
    const at = (index: number, name?: string, state = "signed-out") => ({ index, method: "oauth-pkce", state, ...(name === undefined ? {} : { name }) });
    expect(rows([at(0, "Gmail"), at(1, "Google Calendar", "signed-in")])).toEqual(["GmailSigned outSign in", "Google CalendarSigned inSign out…"]);
    expect(rows([at(0)])).toEqual(["Signed outSign in"]);
  });

  test("the detail says OK'd on <environment> for an OK carried from another environment, and nothing for one given here", () => {
    const d = installedDetail("tarot-panel") as never;
    const pane = (okFrom?: string) => {
      const view = toDetail(okFrom === undefined ? d : ({ ...(d as object), okFrom } as never), {});
      const r = render(<Detail plugin={view} onBack={() => undefined} onSwitch={() => undefined} onRestart={() => undefined} onRemove={() => undefined} onKey={() => undefined} onSignIn={() => undefined} onSignOut={() => undefined} />);
      const line = r.container.querySelector("[data-ok-from]")?.textContent ?? null;
      r.unmount();
      return line;
    };
    expect(pane("Laptop")).toBe("OK'd on Laptop");
    expect(pane()).toBeNull();
  });

  test("turned off, a plugin's buttons stay where they were: Restart keeps its place and does nothing, so a press on its way to Remove reaches Remove", () => {
    const d = installedDetail("tarot-panel") as unknown as object;
    let restarts = 0;
    const pane = (state: string, enabled: boolean) => <Detail plugin={toDetail({ ...d, state, enabled } as never, {})} onBack={() => undefined} onSwitch={() => undefined} onRestart={() => void restarts++} onRemove={() => undefined} onRemoveWithData={() => undefined} onKey={() => undefined} onSignIn={() => undefined} onSignOut={() => undefined} />;
    const r = render(pane("running", true));
    const row = () => [...r.container.querySelectorAll<HTMLButtonElement>(".cl-plugin-index__actions button")];
    const on = row();
    expect(on.map((b) => [b.textContent, b.disabled])).toEqual([[S.turnOff, false], [S.restart, false], [S.remove, false], [S.removeWithData, false]]);
    r.rerender(pane("off", false));
    const off = row();
    expect(off.map((b) => [b.textContent, b.disabled])).toEqual([[S.turnOn, false], [S.restart, true], [S.remove, false], [S.removeWithData, false]]);
    expect(off.every((b, i) => b === on[i])).toBe(true);
    off[1]!.click();
    expect(restarts).toBe(0);
  });

  test("a hidden setting (the plugin's own state) is not listed in the plugin's settings", () => {
    const d = installedDetail("tarot-panel") as never;
    const rows = [{ key: "region", type: "string", title: "Region", value: "eu" }, { key: "places", type: "string", title: "Places", hidden: true, value: "{}" }];
    expect(toDetail(d, { settings: rows }).settings.map((s) => s.key)).toEqual(["region"]);
  });

  test("MOSS's own notices are never muted here: no switch for the app's tree or its parts; a bundled bot's, like any plugin's, has one", () => {
    for (const id of ["moss", "moss/shell"]) {
      const d = { ...installedDetail("tarot-panel"), id, capabilities: ["notify"] } as never;
      expect(toDetail(d, {}).notifies).toBe(false);
    }
    for (const id of ["alpha", "tarot-panel"]) {
      const d = { ...installedDetail("tarot-panel"), id, capabilities: ["notify"] } as never;
      expect(toDetail(d, {}).notifies).toBe(true);
    }
  });

  test("a plugin's detail lists its child plugins' tools after its own", () => {
    const d = { ...installedDetail("tarot-panel"), manifest: { ...installedDetail("tarot-panel").manifest, contributes: { mcpServers: { own: { tools: { own_tool: "preload" } } } } } } as never;
    expect(toDetail(d, { childTools: ["kid_tool"] }).tools).toEqual(["own_tool", "kid_tool"]);
    expect(toDetail(d, {}).tools).toEqual(["own_tool"]);
  });

  test("an agent definition given as a file shows its name, cut like a named one", () => {
    const long = "x".repeat(200);
    const d = { ...installedDetail("tarot-panel"), manifest: { ...installedDetail("tarot-panel").manifest, contributes: { agents: [`agents/${long}.md`, { id: "r", name: long }] } } } as never;
    expect(toDetail(d, {}).agents.map((a: string) => a.length)).toEqual([80, 80]);
  });

  test("a yes that couldn't do what its card asked says why where the card's result shows, and the page reads again", async () => {
    const { core } = await mount({ id: "tarot-panel" });
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    await act(() => settle());
    const reads = core.calls.filter((c) => c.method === "plugin.list").length;
    act(() => core.emit("plugin_card_note", { type: "plugin_card_note", card: "card_1", change: "plugin-remove", note: "It was already removed." }));
    await act(() => settle());
    expect(screen.getByText("It was already removed.")).toBeTruthy();
    expect(core.calls.filter((c) => c.method === "plugin.list").length).toBeGreaterThan(reads);
  });

  test("a renew answered after the folder's 24 hours ended says so", async () => {
    const { core } = await mount({ tab: "add" });
    act(() => core.emit("plugin_card_note", { type: "plugin_card_note", card: "card_9", change: "dev-folder", note: "This folder's 24 hours had already ended; add it again from Plugins › Add." }));
    await act(() => settle());
    expect(screen.getByText("This folder's 24 hours had already ended; add it again from Plugins › Add.")).toBeTruthy();
  });

  test("a plugin not for this environment says so in its row, with the platforms it supports", () => {
    const notHere = { ...INSTALLED[0]!, state: "off", enabled: false, reason: "Not for this environment: it supports windows-x64" } as never;
    render(<Installed plugins={[notHere]} query="" onQuery={() => undefined} onOpen={() => undefined} />);
    expect(document.querySelector("[data-not-here]")?.textContent).toBe("Not for this environment: it supports windows-x64");
  });

  test("a plugin without notify has no mute switch", async () => {
    await mount({ id: "mcp-linear" });
    expect(screen.queryByRole("region", { name: "Notifications" })).toBeNull();
  });

  test("remove asks on the card and says so; back returns to the list", async () => {
    const { core } = await mount({ id: "tarot-panel" });
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "plugin.remove")?.params).toEqual({ id: "tarot-panel" });
    expect(screen.getByText("Answer the card to remove it.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /All plugins/ }));
    expect(view()).toBe("installed");
  });

  test("remove and delete its data sends deleteData with the id and asks on the card", async () => {
    const { core } = await mount({ id: "tarot-panel" });
    fireEvent.click(screen.getByRole("button", { name: "Remove and delete its data…" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "plugin.remove")?.params).toEqual({ id: "tarot-panel", deleteData: true });
    expect(screen.getByText("Answer the card to remove it.")).toBeTruthy();
  });

  test("a confirmed removal returns to the list and clears the card prompt before the next list arrives", async () => {
    let removed = false;
    let finish: (() => void) | undefined;
    const gate = new Promise<void>((done) => { finish = done; });
    const { core } = await mount({ id: "tarot-panel" }, "found", {
      "plugin.list": async () => {
        if (removed) await gate;
        return { plugins: INSTALLED.filter((p) => !removed || p.id !== "tarot-panel"), adultConfirmed: false };
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove and delete its data…" }));
    await act(() => settle());
    act(() => core.emit("plugin_removed", { type: "plugin_removed", id: "elsewhere" }));
    await act(() => settle());
    expect(screen.getByText("Answer the card to remove it.")).toBeTruthy();
    removed = true;
    act(() => core.emit("plugin_removed", { type: "plugin_removed", id: "tarot-panel" }));
    expect(view()).toBe("installed");
    expect(screen.queryByText("Answer the card to remove it.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Tarot panel" })).toBeNull();
    finish?.();
    await act(() => settle());
    expect(view()).toBe("installed");
  });

  test("no plugin is revoked or run anyway: no such group, filter or button (the owner's ruling, 2026-11-13)", async () => {
    await mount({ id: "story-mode" });
    expect(screen.getByRole("status").textContent).toContain("needs a newer MOSS");
    expect(screen.queryByRole("button", { name: /anyway/i })).toBeNull();
    expect(document.body.textContent).not.toMatch(/revoked|reviewed|official/i);
  });
});

describe("the Plugins page: adding one", () => {
  test("a folder from main's picker: the page holds a token and the name, installs with the token once, and says its card waits", async () => {
    const { core } = await mount({ tab: "add" });
    fireEvent.click(screen.getByRole("button", { name: "More about this" }));
    expect(screen.getByRole("tooltip").textContent).toContain("Unzip a .zip first, then choose the folder.");
    fireEvent.click(screen.getByRole("button", { name: "Choose a folder…" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "ui.pick")?.params).toEqual({ kind: "folder", use: "plugin.install" });
    expect(screen.getByText("Chosen: tarot")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Install tarot" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "plugin.install").map((c) => c.params)).toEqual([{ source: { from: "folder", path: "pick-1" } }]);
    expect(screen.getByRole("status").textContent).toBe("Answer the card: it asks for the plugin's OK before it runs.");
    expect(screen.queryByRole("button", { name: "Install tarot" })).toBeNull();
  });

  test("a Claude Code plugin or an agent file goes as a wrap of its token; an agent file asks the picker for a file", async () => {
    const { core } = await mount({ tab: "add" });
    fireEvent.click(screen.getByRole("radio", { name: "An agent file" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose a file…" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "ui.pick")?.params).toEqual({ kind: "file", use: "plugin.install", filters: [{ name: "Agent", extensions: ["md"] }] });
    fireEvent.click(screen.getByRole("button", { name: "Install tarot" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "plugin.install")?.params).toEqual({ source: { from: "wrap", kind: "agent-file", value: "pick-1" } });
  });

  test("npm, a pasted config (one card per server) and an address; a refusal says why", async () => {
    const { core } = await mount({});
    await go("Add", "From npm");
    fireEvent.change(screen.getByRole("textbox", { name: "Package name" }), { target: { value: "moss-tarot" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Version (optional)" }), { target: { value: "1.2.0" } });
    fireEvent.click(within(screen.getByRole("region", { name: "From npm" })).getByRole("button", { name: "Install" }));
    await act(() => settle());
    await go("Add", "An MCP server");
    fireEvent.change(screen.getByRole("textbox", { name: "MCP config" }), { target: { value: '{"mcpServers":{"a":{"command":"x"},"b":{"command":"y"}}}' } });
    fireEvent.click(screen.getByRole("button", { name: "Add the servers" }));
    await act(() => settle());
    expect(screen.getByRole("status").textContent).toBe("Answer the 2 cards: each asks for one plugin's OK before it runs.");
    fireEvent.change(screen.getByRole("textbox", { name: "MCP server address" }), { target: { value: "https://mcp.example.com/mcp" } });
    fireEvent.click(screen.getByRole("button", { name: "Add the server" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "plugin.install").map((c) => c.params)).toEqual([
      { source: { from: "npm", name: "moss-tarot", version: "1.2.0" } },
      { source: { from: "wrap", kind: "mcp-config", value: '{"mcpServers":{"a":{"command":"x"},"b":{"command":"y"}}}' } },
      { source: { from: "wrap", kind: "mcp-url", value: "https://mcp.example.com/mcp" } },
    ]);
    await go("Add", "From npm");
    fireEvent.change(screen.getByRole("textbox", { name: "Package name" }), { target: { value: "bad" } });
    fireEvent.click(within(screen.getByRole("region", { name: "From npm" })).getByRole("button", { name: "Install" }));
    await act(() => settle());
    expect(screen.getByRole("status").textContent).toBe("That didn't work: no such package");
  });

  test("a connector that asks for a sign-in after the yes shows Sign in right there; the press asks the app for it, and once done it says so", async () => {
    let state: "none" | "signed-out" | "refreshing" | "signed-in" = "none";
    const { core } = await mount({ tab: "add" }, "found", {
      "plugin.auth.list": () => ({ auth: state === "none" ? [] : [{ index: 0, method: "oauth-pkce", state }] }) as never,
      "plugin.auth.signIn": () => { state = "refreshing"; return { state: "refreshing" } as never; },
    });
    await go("Add", "An MCP server");
    fireEvent.change(screen.getByRole("textbox", { name: "MCP server address" }), { target: { value: "https://notes.example/mcp" } });
    fireEvent.click(screen.getByRole("button", { name: "Add the server" }));
    await act(() => settle());
    expect(screen.queryByRole("button", { name: /^Sign in to/ })).toBeNull();
    // The person said yes on the card, and the server asked for a sign-in.
    const heard = async (now: typeof state) => { state = now; await act(async () => { core.emit("moss.settings.invalidate", { type: "moss.settings.invalidate" }); await settle(); }); };
    await heard("signed-out");
    fireEvent.click(screen.getByRole("button", { name: "Sign in to local" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "plugin.auth.signIn").map((c) => c.params)).toEqual([{ id: "local", index: 0 }]);
    expect(screen.getByText("Finish signing in in your browser.")).toBeTruthy();
    await heard("signed-in");
    expect(screen.getByText("Signed in to local.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Sign in to/ })).toBeNull();
  });

  test("a sign-in page the app didn't open is said, not passed over", async () => {
    const { core } = await mount({ tab: "add" }, "found", {
      "plugin.auth.list": () => ({ auth: [{ index: 0, method: "oauth-pkce", state: "signed-out" }] }) as never,
      "plugin.auth.signIn": () => { throw new Error("The sign-in page wasn't opened, because its address isn't a secure web address."); },
    });
    await go("Add", "An MCP server");
    fireEvent.change(screen.getByRole("textbox", { name: "MCP server address" }), { target: { value: "https://notes.example/mcp" } });
    fireEvent.click(screen.getByRole("button", { name: "Add the server" }));
    await act(() => settle());
    await act(async () => { core.emit("moss.settings.invalidate", { type: "moss.settings.invalidate" }); await settle(); });
    fireEvent.click(screen.getByRole("button", { name: "Sign in to local" }));
    await act(() => settle());
    expect(screen.getByText("That didn't work: The sign-in page wasn't opened, because its address isn't a secure web address.")).toBeTruthy();
  });
});

describe("the Plugins page: updates and indexes", () => {
  test("updates: what is newer with why; Apply asks the core for that one and says its card waits; Hold back pins it", async () => {
    const { core } = await mount({ tab: "updates" });
    const list = within(screen.getByRole("list", { name: "Updates" })).getAllByRole("listitem");
    expect(list.map((li) => li.textContent)).toEqual([
      "Tarot panel1.2.0 → 1.3.0you can apply itHold backApply",
      "linear0.0.0 → 0.1.0it's pinned to its versionLet it update",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Apply Tarot panel's update" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "plugin.update").map((c) => c.params)).toContainEqual({ id: "tarot-panel" });
    expect(screen.getByRole("status").textContent).toBe("Its update waits for your yes on its card.");
    fireEvent.click(screen.getByRole("button", { name: "Let it update" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "plugin.pin")?.params).toEqual({ id: "mcp-linear", pinned: false });
  });

  test("indexes: each added one with its health; add by address alone, remove on its card", async () => {
    const { core } = await mount({ tab: "indexes" });
    expect(screen.queryByRole("region", { name: "MOSS's index" })).toBeNull();
    const yours = within(screen.getByRole("list", { name: "Indexes you added" })).getAllByRole("listitem");
    expect(yours.map((y) => y.querySelector(".cl-plugin-index__name")?.textContent)).toEqual(["Community plugins", "Friends' plugins"]);
    expect(yours[1]!.textContent).toContain("Checked 3 h ago");
    fireEvent.click(screen.getByRole("button", { name: "Remove Friends' plugins" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "plugin.index.remove")?.params).toEqual({ url: INDEXES[1]!.url });
    expect(screen.getByRole("status").textContent).toBe("Answer the card to go on.");
    const add = screen.getByRole("button", { name: "Add index" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "Index address (https://…)" }), { target: { value: "https://plugins.example.com/index.json" } });
    expect(screen.queryByRole("textbox", { name: /key/i })).toBeNull();
    fireEvent.click(add);
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "plugin.index.add")?.params).toEqual({ url: "https://plugins.example.com/index.json" });
  });

  test("the detail holds an index plugin's updates back, or lets them through", async () => {
    const { core } = await mount({ id: "tarot-panel" });
    fireEvent.click(screen.getByRole("button", { name: "Hold back" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "plugin.pin")?.params).toEqual({ id: "tarot-panel", pinned: true });
  });

  test("where a plugin's tools run is a choice in its settings, kept as the core holds it; a plugin with none on a device has no such row", async () => {
    let place = "attached";
    const { core } = await mount({ id: "tarot-panel" }, "found", { "plugin.get": (({ id }: { id: string }) => ({ plugin: { ...installedDetail(id), place } })) as never, "plugin.setPlace": ((p: { place: string }) => { place = p.place; return { applied: true }; }) as never });
    const picked = () => within(screen.getByRole("radiogroup", { name: "Runs on" })).getAllByRole("radio").filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent);
    expect(picked()).toEqual(["The device in use"]);
    fireEvent.click(screen.getByRole("radio", { name: "The bot’s or session’s own device" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "plugin.setPlace")?.params).toEqual({ id: "tarot-panel", place: "home" });
    expect(picked()).toEqual(["The bot’s or session’s own device"]);
    cleanup();
    await mount({ id: "tarot-panel" });
    expect(screen.queryByRole("radiogroup", { name: "Runs on" })).toBeNull();
  });

  test("the view the user is on outlives a reload of the window's document (installing a plugin with its own layer), per route", async () => {
    sessionStorage.clear();
    await mount({}, "found");
    expect(view()).toBe("installed");
    await go("More", "Updates");
    await act(() => settle());
    // The document goes with no unmount (a reload runs no cleanup): the window's session storage as it was.
    const atReload = Object.fromEntries(Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)!).map((k) => [k, sessionStorage.getItem(k)!]));
    cleanup();
    for (const [k, v] of Object.entries(atReload)) sessionStorage.setItem(k, v);
    await mount({}, "found");
    expect(view()).toBe("updates");
    // Left and opened again (an unmount): the first tab, as before.
    cleanup();
    await mount({}, "found");
    expect(view()).toBe("installed");
    // A link that names its own tab starts there.
    cleanup();
    await mount({ tab: "find" }, "found");
    expect(view()).toBe("find");
  });

  test("the search boxes outlive a reload of the window's document: the Installed filter and the Find query", async () => {
    sessionStorage.clear();
    await mount({ tab: "installed" }, "found");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search your plugins" }), { target: { value: "tar" } });
    const atReload = Object.fromEntries(Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)!).map((k) => [k, sessionStorage.getItem(k)!]));
    cleanup();
    for (const [k, v] of Object.entries(atReload)) sessionStorage.setItem(k, v);
    await mount({ tab: "installed" }, "found");
    expect((screen.getByRole("searchbox", { name: "Search your plugins" }) as HTMLInputElement).value).toBe("tar");
    // Left and opened again (an unmount): empty, as before.
    cleanup();
    await mount({ tab: "installed" }, "found");
    expect((screen.getByRole("searchbox", { name: "Search your plugins" }) as HTMLInputElement).value).toBe("");
  });

  test("a folder the user chose outlives a reload of the window's document, and a registry change landing before the press leaves it: the press installs it", async () => {
    sessionStorage.clear();
    const first = await mount({ tab: "add" });
    fireEvent.click(screen.getByRole("button", { name: "Choose a folder…" }));
    await act(() => settle());
    expect(screen.getByText("Chosen: tarot")).toBeTruthy();
    // The first plugin's install finishing: its layer loads the document again (no unmount, so the session storage stands).
    const atReload = Object.fromEntries(Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)!).map((k) => [k, sessionStorage.getItem(k)!]));
    cleanup();
    for (const [k, v] of Object.entries(atReload)) sessionStorage.setItem(k, v);
    const { core } = await mount({ tab: "add" });
    expect(first.core.calls.filter((c) => c.method === "plugin.install")).toEqual([]);
    expect(screen.getByText("Chosen: tarot")).toBeTruthy();
    // A registry event arrives as the press lands: the folder and its button stay, and the press installs it, once.
    act(() => core.emit("plugin_changed", { type: "plugin_changed", id: "local" }));
    fireEvent.click(screen.getByRole("button", { name: "Install tarot" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "plugin.install").map((c) => c.params)).toEqual([{ source: { from: "folder", path: "pick-1" } }]);
  });

  test("an index added from elsewhere while the page is open (MOSS asked in a chat) shows without reopening it", async () => {
    const indexes = [...INDEXES];
    const { core } = await mount({ tab: "indexes" }, "found", { "plugin.index.list": () => ({ indexes }) } as never);
    expect(document.body.textContent).not.toContain("added.example.com");
    indexes.push({ url: "https://added.example.com/index.json" } as never);
    act(() => core.emit("moss.settings.invalidate", { type: "moss.settings.invalidate" }));
    await act(() => settle());
    expect(document.body.textContent).toContain("added.example.com");
  });

  test("a press on Open shows that it took: opening, then the detail, even when a registry change lands before the detail has been read", async () => {
    let gets = 0;
    let release: (() => void) | undefined;
    const { core } = await mount({}, "found", {
      "plugin.get": (({ id }: { id: string }) => {
        gets++;
        // The first read waits (the page is replaced or the core is busy); the one after the change answers at once.
        return gets === 1 ? new Promise((done) => { release = () => done({ plugin: installedDetail(id) }); }) : { plugin: installedDetail(id) };
      }) as never,
    });
    fireEvent.click(screen.getByRole("button", { name: "Open Tarot panel" }));
    await act(() => settle());
    expect(screen.getByRole("status").textContent).toContain("Opening…");
    expect(screen.queryByRole("list", { name: "Installed plugins" })).toBeNull();
    act(() => core.emit("plugin_changed", { type: "plugin_changed", id: "tarot-panel" }));
    await act(() => settle());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Tarot panel");
    release?.();
    await act(() => settle());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Tarot panel");
  });

  test("a detail that cannot be read stays open, says why and tries again; one for a plugin that is gone goes back to the list", async () => {
    let fail = true;
    let listed = true;
    const { core } = await mount({}, "found", {
      "plugin.get": (({ id }: { id: string }) => (fail ? Promise.reject(new Error("invalid: this document isn't bound to a mount")) : { plugin: installedDetail(id) })) as never,
      "plugin.list": (() => ({ plugins: listed ? INSTALLED : INSTALLED.filter((p) => p.id !== "tarot-panel"), adultConfirmed: false })) as never,
    });
    fireEvent.click(screen.getByRole("button", { name: "Open Tarot panel" }));
    await act(() => settle());
    expect(screen.getByRole("status").textContent).toContain("Couldn't open it: this document isn't bound to a mount");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(() => settle());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Tarot panel");
    // Back to the list, then a plugin that went between the press and the read.
    const back = screen.getByRole("button", { name: "All plugins" });
    expect(back.querySelector('svg[data-moss-icon="chevron-left"][aria-hidden="true"]')).not.toBeNull();
    fireEvent.click(back);
    await act(() => settle());
    fail = true;
    fireEvent.click(screen.getByRole("button", { name: "Open Tarot panel" }));
    listed = false;
    act(() => core.emit("plugin_removed", { type: "plugin_removed", id: "tarot-panel" }));
    await act(() => settle());
    expect(screen.queryByRole("status")).toBeNull();
    expect(view()).toBe("installed");
  });

  test("development folders: listed with when they expire and reload; a folder from main's picker is added on a card; Renew asks on a card; Remove stops loading it", async () => {
    devFolders = [{ path: "/Users/me/dev/reel", pluginId: "reel", addedAt: NOW - 3_600_000, expiresAt: NOW + 3_600_000, lastReloadAt: NOW - 60_000 }];
    const { core } = await mount({});
    await go("Add", "Make one");
    const row = document.querySelector('[data-dev-folder="/Users/me/dev/reel"]')!;
    expect(row.textContent).toContain("Loads as reel");
    expect(row.textContent).toContain("Loaded again");
    fireEvent.click(screen.getByRole("button", { name: "Choose a development folder…" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "ui.pick" && (c.params as { use: string }).use === "plugin.dev.add")?.params).toEqual({ kind: "folder", use: "plugin.dev.add" });
    fireEvent.click(screen.getByRole("button", { name: "Add tarot as a development folder" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "plugin.dev.add")?.params).toEqual({ path: "pick-1" });
    expect(screen.getAllByRole("status").some((e) => e.textContent === "Answer the card to add the development folder.")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Keep /Users/me/dev/reel on for another 24 hours" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "plugin.dev.renew")?.params).toEqual({ path: "/Users/me/dev/reel" });
    fireEvent.click(screen.getByRole("button", { name: "Remove the development folder /Users/me/dev/reel" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "plugin.dev.remove")?.params).toEqual({ path: "/Users/me/dev/reel" });
  });

  test("a plugin's page: the files it may open (each can be taken back), and the adult confirm", async () => {
    const { core } = await mount({});
    fireEvent.click(screen.getByRole("button", { name: "Open Tarot panel" }));
    await act(() => settle());
    expect(screen.queryByRole("radio", { name: "Agents" })).toBeNull();
    expect(document.querySelector('[data-grant="g1"]')?.textContent).toContain("/Users/me/clips/a.mov");
    expect(document.querySelector('[data-grant="g2"]')?.textContent).toContain("folder, to save");
    fireEvent.click(screen.getByRole("button", { name: "Take back /Users/me/clips/a.mov" }));
    await act(() => settle());
    expect(core.calls.find((c) => c.method === "plugin.grant.remove")?.params).toEqual({ pluginId: "tarot-panel", token: "g1" });
  });

  test("an adult plugin says so until the user confirms", () => {
    const calls: unknown[] = [];
    const view = { ...toDetail(installedDetail("tarot-panel"), {}), adult: true };
    const common = { onBack: () => undefined, onSwitch: () => undefined, onRestart: () => undefined, onRemove: () => undefined, onKey: () => undefined, onSignIn: () => undefined, onSignOut: () => undefined };
    render(<Detail plugin={view} adultConfirmed={false} {...common} onConfirmAdult={() => calls.push(["adult"])} />);
    fireEvent.click(screen.getByRole("button", { name: "I am 18 or older" }));
    expect(calls).toEqual([["adult"]]);
    expect(screen.queryByRole("checkbox", { name: /Run on/ })).toBeNull();
    cleanup();
    render(<Detail plugin={view} adultConfirmed {...common} onConfirmAdult={() => undefined} />);
    expect(screen.queryByRole("button", { name: "I am 18 or older" })).toBeNull();
  });

  test("a plugin's command keys: each shows its key, and bound or why not (the app's, too bare, shared, or not running)", () => {
    const base = installedDetail("tarot-panel");
    const d = { ...base, manifest: { ...base.manifest, contributes: { commands: [
      { name: "draw", key: "mod+shift+k" }, { name: "quit", key: "mod+q" }, { name: "bare", key: "k" }, { name: "both", key: "mod+j" }, { name: "off", key: "mod+u" }, { name: "plain" },
    ] } } } as never;
    const listed = [
      { name: "tarot.draw", pluginId: base.id, keyState: { state: "bound" } },
      { name: "tarot.quit", pluginId: base.id, keyState: { state: "app", what: "Quit" } },
      { name: "tarot.bare", pluginId: base.id, keyState: { state: "bare" } },
      { name: "tarot.both", pluginId: base.id, keyState: { state: "clash", with: ["other.go"] } },
    ];
    const keys = toDetail(d, { commands: listed }).commandKeys!;
    expect(keys.map((k) => [k.name, k.key, k.bound])).toEqual([["draw", "mod+shift+k", true], ["quit", "mod+q", false], ["bare", "k", false], ["both", "mod+j", false], ["off", "mod+u", false]]);
    expect(keys[1]!.note).toBe("Not bound: Quit already uses it.");
    expect(keys[3]!.note).toBe("Not bound: other.go uses it too.");
    expect(keys[4]!.note).toBe("Not bound: it isn't running.");
    render(<Detail plugin={toDetail(d, { commands: listed })} onBack={() => undefined} onSwitch={() => undefined} onRestart={() => undefined} onRemove={() => undefined} onKey={() => undefined} onSignIn={() => undefined} onSignOut={() => undefined} />);
    const list = screen.getByRole("list", { name: "Keys for its commands" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
    expect(list.textContent).toContain("mod+shift+k");
    expect(list.textContent).toContain("Not bound: other.go uses it too.");
    expect(list.querySelectorAll("[data-key-bound]")).toHaveLength(1);
  });
});

describe("the words for the parts beside a bot", () => {
  test("every word is one the row's chips use (contributionLabels)", async () => {
    const { CONTRIBUTION_LABEL_ORDER } = await import("@waifucave/moss-plugin-sdk");
    const { PART_WORDS } = await import("../client/Installed");
    for (const w of Object.values(PART_WORDS)) expect(CONTRIBUTION_LABEL_ORDER as readonly string[]).toContain(w);
  });
});

test("a failed index read says why", async () => {
  await mount({ tab: "indexes" }, "found", { "plugin.index.list": () => { throw new Error("The engine is away."); } });
  expect(screen.getByText(/The engine is away/)).toBeTruthy();
});

for (const next of ["Hold back", "Check now"]) test(next + " clears an earlier pin refusal", async () => {
  let refuse = true;
  await mount({ tab: "updates" }, "found", { "plugin.pin": () => {
    if (refuse) throw new Error("The engine is away.");
    return { applied: true };
  } });
  fireEvent.click(screen.getByRole("button", { name: "Hold back" }));
  await act(() => settle());
  expect(screen.getByText(/The engine is away/)).toBeTruthy();
  refuse = false;
  fireEvent.click(screen.getByRole("button", { name: next }));
  await act(() => settle());
  expect(screen.queryByText(/The engine is away/)).toBeNull();
});
