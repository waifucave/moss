// The built-in browser through OpenSky's js tool, against the run's own fixture site (never the live web, never the
// owner's own browser or its profile): Alpha's session calls `js` through the fake model's tool_use, the
// core's turn loop, the OpenSky plugin process, the core's attach broker, `api.browser.*`'s service underneath and
// the app's browser host, which draws the page offscreen in the bot's own partition. The fixture is a local server the app reaches by NAME
// (`MOSS_TEST_BROWSER_NAMES`, apps/desktop/src/main/browser/test-names.ts: a test or acceptance build only): the name
// resolves to a public-kind address and is dialled to this server, so the network filter judges it as any web address.
// Loopback itself stays refused to a bot's tab, and a row below holds that.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cpus, loadavg } from "node:os";
import { callTurn, pluginsListing, sleep, toSessionTab, treeDocs, until, waitToolListed, type ExampleCtx } from "./example-steps";
import { dumpFrames, ensureCodingSession, toCodingSession } from "./ui-steps";
import { F5_IDS, f5Wrong, SURF_TOOL, writeF5, type F5Seen } from "./f5-step";
import { linesSince } from "./log-since";
import { holdCard, type Hold } from "./hold-card";
import { holdSplit, holdSplitNote } from "./hold-split";
import { diagnosing, stallsSince } from "./stall-watch";
import { islandCardHolds, islandDrawsCard, islandShooter, islandStripLine, islandStripLineShown, islandUsageText, lookAtToday, settingsDrawnProblem, settingsUsageText, usageDrawnProblem } from "./usage-drawn";
import { scaled } from "./time-scale";

export const BROWSER_STEP = "a bot uses the built-in browser through OpenSky's js tool: it opens a fixture page in its own tab (drawn offscreen), reads its text and elements, takes a picture, navigates it, never reaches a loopback address, and its first click on a site is answered with Always allow and kept for that site; the bundled panel's layer lists that tab, shows it, hears the change as an event and hides it; the diff panel's layer reads a coding session's changed and new file and the column's layer its outputs, context and connectors; and the usage plugin's layer reads the session's counted tokens, which its Settings section and island tab draw; F5: a folder plugin's own Browser tool drives the session's tab, a folder live view lists, shows and hides it with no press and navigates only on a real press, a folder background part is refused the browser, and a folder terminal opens and speaks, its own write refused";

export const OPENsky_BROWSER_STEP = "a bot uses MOSS's built-in browser through OpenSky's js tool: it opens the fixture page in its own tab, chooses a country in its drop-down, clicks its button, and reads both changes back";
export const FIXTURE_NAME = "browser-fixture.test";
/** A second name for the same server: another site, as the browser and the approval judge it. */
export const OTHER_NAME = "browser-other.test";

export interface BrowserFixture {
  /** The app's `MOSS_TEST_BROWSER_NAMES` value. */
  readonly names: string;
  /** The address of the fixture as a bot is told it. */
  readonly url: string;
  /** The same page under the other name: another site. */
  readonly otherUrl: string;
  /** Every request the fixture saw: its path, the User-Agent, and the client hints a page on a secure origin sends
   *  (`Sec-CH-UA-Mobile`, `Sec-CH-UA-Platform`; empty when the request carried none). */
  readonly seen: { path: string; agent: string; mobile?: string; platform?: string }[];
  /** The loopback address of the same server: what a bot's tab must be refused. */
  readonly loopbackUrl: string;
  stop(): void;
}

const HOME = `<!doctype html><meta charset="utf-8"><title>Browser fixture home</title>
<h1>Browser fixture home</h1>
<p>This page is served by the acceptance run, nothing else.</p>
<a href="/second">Go to the second page</a>
<form onsubmit="return false"><label>Name <input aria-label="Name" type="text"></label><button type="button" onclick="document.getElementById('said').textContent='hello was clicked'">Say hello</button></form>
<label>Country <select aria-label="Country" id="country" onchange="document.getElementById('said').textContent+=' country:'+this.value"><option value="">Choose</option><option value="ca">Canada</option><option value="us">United States</option></select></label>
<p id="said"></p>`;
/** The device row's page: what the page itself reports of the browser it runs in, as plain words a read of the page gives
 *  back. `navigator.userAgentData` exists only on a secure origin, which http://127.0.0.1 is. */
const DEVICE = `<!doctype html><meta charset="utf-8"><title>Browser fixture device</title><h1>Browser fixture device page</h1>
<p id="out">not read</p><p id="ua"></p>
<script>
const d = navigator.userAgentData;
document.getElementById("out").textContent = ["mobile-token=" + /Mobile/.test(navigator.userAgent), "android=" + /Android/.test(navigator.userAgent), "touch-points=" + navigator.maxTouchPoints, "hints-mobile=" + (d ? d.mobile : "none"), "hints-platform=" + (d ? d.platform : "none")].join(" ");
document.getElementById("ua").textContent = "agent " + navigator.userAgent;
</script>`;
const SECOND = `<!doctype html><meta charset="utf-8"><title>Browser fixture second</title><h1>Browser fixture second page</h1><p>You followed the link.</p>`;

export function startBrowserFixture(): BrowserFixture {
  const seen: BrowserFixture["seen"] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req) {
      const u = new URL(req.url);
      seen.push({ path: u.pathname, agent: req.headers.get("user-agent") ?? "", mobile: req.headers.get("sec-ch-ua-mobile") ?? "", platform: req.headers.get("sec-ch-ua-platform") ?? "" });
      const html = u.pathname === "/" ? HOME : u.pathname === "/second" ? SECOND : u.pathname === "/device" ? DEVICE : undefined;
      return html === undefined ? new Response("not found", { status: 404 }) : new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  });
  return { names: `${FIXTURE_NAME}=${server.port};${OTHER_NAME}=${server.port}`, url: `http://${FIXTURE_NAME}:${server.port}/`, otherUrl: `http://${OTHER_NAME}:${server.port}/`, seen, loopbackUrl: `http://127.0.0.1:${server.port}/`, stop: () => server.stop(true) };
}

interface Card { id: string; kind: string; pluginId?: string }

class Failed extends Error {}
const fail = (m: string): never => { throw new Failed(m); };

/** The bundled panel's layer connection, as its component's plugin makes it: opened by the run through the app's `layer.token`. */
export interface PanelLink {
  request(method: string, params?: unknown): Promise<unknown>;
  /** The `core.event`s of `type` heard so far. */
  heard(type: string): { type: string; tab?: { id: string; place?: string }; watch?: string; value?: { method?: string; params?: unknown }; ended?: { reason?: string } }[];
  close(): void;
}

/** The bot's own turn through OpenSky's js tool on the built-in browser attach (`builtin`): the same
 *  tabs the built-in browser holds, through the daemon's attach broker.
 *  Where no OpenSky plugin lists js (a macOS source run, whose helper app this checkout never builds),
 *  the row says so and passes: the Linux headless run is where it proves the path. */
export async function openskyBrowserStep(ctx: ExampleCtx, session: string, fixture: BrowserFixture): Promise<string> {
  let listed = false;
  try {
    await until("a plugin to list js to the bots (tool.permissions)", scaled(20_000), async () => ((await pluginsListing(ctx, "js").catch(() => [])).length > 0 ? true : undefined));
    listed = true;
  } catch { /* not listed here: said below */ }
  if (!listed) return "not run: no OpenSky plugin lists js in this run (on a macOS source run its helper app is not built)";
  const code = [
    'const browser = await cua.browsers.get("builtin");',
    `const tab = await browser.tabs.new(${JSON.stringify(fixture.url)});`,
    "const before = await tab.snapshot();",
    'const m = /\\[(\\d+)\\] button "Say hello"/.exec(before);',
    'if (!m) throw new Error("no Say hello button in snapshot: " + before.slice(0, 300));',
    "await tab.click({ element_index: Number(m[1]) });",
    'await tab.select({ selector: "#country" }, "Canada");',
    "nodeRepl.write(await tab.snapshot());",
  ].join("\n");
  const r = await callTurn(ctx, session, "js", { code }, { always: true });
  const text = r.result.text.replace(/\s+/g, " ").trim();
  if (r.result.isError || !/hello was clicked/.test(text) || !/country:ca/.test(text)) {
    fail(`the bot's js turn on the built-in browser: ${text.slice(0, 500)}`);
  }
  if (!fixture.seen.some((s) => s.path === "/")) fail("the fixture saw no page request: the built-in tab did not load it");
  return "opened the fixture page through js, clicked its button, chose Canada in its drop-down, and read both changes back";
}

export async function browserStep(ctx: ExampleCtx, session: string, fixture: BrowserFixture, openLayer?: (pluginId: string) => Promise<PanelLink>, codeSession: string = session): Promise<string> {
  // The tabs' owner: the session's own (a code session's tab is its session's; a bot's session's, its bot's).
  const bot = (await ctx.rpc.request<{ session: { kind?: string; bot?: string } }>("session.get", { id: session })).session;
  const tabOwner: Record<string, string> = bot.kind === "bot" && bot.bot !== undefined ? { kind: "bot", bot: bot.bot } : { kind: "session", session };
  const lines: string[] = [];
  // The first turn after the engine starts is offered only the tools listed by then: OpenSky's js is
  // the browser door now (the Browser tool is gone). Where no OpenSky plugin lists js (a macOS source
  // run, whose helper app this checkout never builds), the row says so and passes; packaged runs and
  // the Linux headless run prove it for real.
  let jsListed = false;
  try {
    await until("a plugin to list js to the bots (tool.permissions)", scaled(20_000), async () => ((await pluginsListing(ctx, "js").catch(() => [])).length > 0 ? true : undefined));
    jsListed = true;
  } catch { /* not listed here: said below */ }
  if (!jsListed) return "not run: no OpenSky plugin lists js in this run (on a macOS source run its helper app is not built)";
  const jsCall = async (code: string, opts: { always?: boolean; pressAlways?: boolean } = {}) => {
    const r = await callTurn(ctx, session, "js", { code }, opts);
    return { text: r.result.text.replace(/\s+/g, " ").trim(), isError: r.result.isError, cards: r.cards };
  };
  const noCards = (what: string, r: { cards: string[] }) => { if (r.cards.length > 0) fail(`${what} (looking) raised ${r.cards.length} card(s): ${r.cards.join("; ")}`); };
  // 1. Open the fixture page in the session's own built-in tab. js has no card of its own: OpenSky asks app by app, and the
  // built-in browser keeps its own rules, where looking asks nothing.
  const opened = await jsCall(`const browser = await cua.browsers.get("builtin");\nconst fixtureTab = await browser.tabs.new(${JSON.stringify(fixture.url)});\nnodeRepl.write("TABID:" + fixtureTab.id);\nnodeRepl.write(await fixtureTab.snapshot());`);
  noCards("open", opened);
  if (opened.isError) fail(`open: ${opened.text.slice(0, 300)}`);
  const tabId = /TABID:(\S+)/.exec(opened.text)?.[1];
  if (tabId === undefined) fail(`open gave no tab id: ${opened.text.slice(0, 300)}`);
  lines.push(`open: ${opened.text.slice(0, 80)}`);
  // 2. Read it: its heading and its link and field as elements.
  const read = await jsCall("nodeRepl.write(await fixtureTab.snapshot());");
  noCards("read", read);
  if (read.isError || !/Browser fixture home/.test(read.text) || !/Go to the second page/.test(read.text) || !/Name/.test(read.text)) fail(`read: ${read.text.slice(0, 400)}`);
  lines.push("read: the heading, the link and the field");
  // 3. A picture of it.
  const shot = await jsCall("const s = await fixtureTab.screenshot(); nodeRepl.write(s.width + \"x\" + s.height);");
  noCards("screenshot", shot);
  if (shot.isError) fail(`screenshot: ${shot.text.slice(0, 300)}`);
  lines.push(`screenshot: ${shot.text.slice(0, 60)}`);
  // 4. Navigate it (the same tab), and read the second page.
  const nav = await jsCall(`await fixtureTab.goto(${JSON.stringify(`${fixture.url}second`)}); nodeRepl.write(await fixtureTab.snapshot());`);
  noCards("navigate", nav);
  if (nav.isError) fail(`navigate: ${nav.text.slice(0, 300)}`);
  if (!/Browser fixture second page/.test(nav.text)) fail(`read after navigate: ${nav.text.slice(0, 400)}`);
  lines.push("navigate: the second page");
  const tabs = await jsCall("nodeRepl.write((await cua.listTabs()).map((t) => t.id).join(\",\"));");
  noCards("tabs", tabs);
  if (tabs.isError || !tabs.text.includes(tabId!)) fail(`tabs: the session's tabs should name ${tabId}: ${tabs.text.slice(0, 300)}`);
  lines.push("one tab");
  // 5. The server saw a real browser's requests, and only for the fixture's own paths.
  const paths = fixture.seen.map((s) => s.path);
  if (!paths.includes("/") || !paths.includes("/second")) fail(`the fixture saw ${paths.join(", ") || "nothing"}: the page was not loaded by the app's browser`);
  if (!fixture.seen.some((s) => /Chrome|Electron/.test(s.agent))) fail(`no request came from a browser (${fixture.seen.map((s) => s.agent.slice(0, 30)).join(" | ")})`);
  lines.push(`the fixture saw ${paths.length} request(s) from the browser`);
  // A page that doesn't load: the bot is told so with the reason, at the opening and when it reads the tab again, never handed an empty page; then the site that is there.
  const nowhere = await jsCall(`try { await fixtureTab.goto("http://nowhere.invalid/"); nodeRepl.write("LOADED"); } catch (e) { nodeRepl.write("SAID:" + e.message); }\ntry { nodeRepl.write("READ:" + await fixtureTab.snapshot()); } catch (e) { nodeRepl.write("AGAIN:" + e.message); }\nawait fixtureTab.goto(${JSON.stringify(`${fixture.url}second`)}); nodeRepl.write(await fixtureTab.snapshot());`);
  noCards("a page that doesn't load", nowhere);
  if (nowhere.isError || !/SAID:The page http:\/\/nowhere\.invalid\/ didn't load: ERR_NAME_NOT_RESOLVED/.test(nowhere.text) || !/AGAIN:The page http:\/\/nowhere\.invalid\/ didn't load/.test(nowhere.text) || !/Browser fixture second page/.test(nowhere.text)) fail(`a page that doesn't load: ${nowhere.text.slice(0, 500)}`);
  lines.push(`a page that doesn't load is told with its reason (${/ERR_\w+/.exec(nowhere.text)?.[0]})`);
  // 6. Loopback, by the tab's owner (browser/network.ts): refused to a bot's tab, whatever the name; a code session's tab
  //    reaches it (its dev servers, SESSION_POLICY), as the filter's rule says.
  const before = fixture.seen.length;
  const loop = await jsCall(`try { await fixtureTab.goto(${JSON.stringify(fixture.loopbackUrl)}); nodeRepl.write("REACHED"); } catch (e) { nodeRepl.write("REFUSED:" + e.message); }`);
  noCards("loopback navigate", loop);
  if (tabOwner.kind !== "bot") for (const end = Date.now() + scaled(10_000); fixture.seen.length <= before && Date.now() < end;) await sleep(100);
  const reached = fixture.seen.length > before;
  if (tabOwner.kind === "bot") {
    if (reached || !/REFUSED/.test(loop.text)) fail(`a bot's tab reached the loopback address (${fixture.loopbackUrl}): ${loop.text.slice(0, 200)}`);
    lines.push("loopback refused");
  } else {
    if (!reached || loop.isError) fail(`a code session's tab didn't reach the loopback address (${fixture.loopbackUrl}), which its rule allows: ${loop.text.slice(0, 200)}`);
    lines.push("loopback reached (a code session's tab)");
  }
  // 7. Acting: the gate's card per bot and site. Looking above raised none at the browser gate; the first
  // click on this site asks, and "Always allow" keeps the answer for this bot and site; the next click
  // here runs with no card; the same page under another name is another site and asks again.
  const looked = fixture.seen.length;
  if (looked === 0) fail("the fixture saw nothing before the acting clauses");
  const buttonRef = async (url: string): Promise<string> => {
    const nav = await jsCall(`await fixtureTab.goto(${JSON.stringify(url)}); nodeRepl.write(await fixtureTab.snapshot());`);
    if (nav.isError) fail(`navigate ${url}: ${nav.text.slice(0, 200)}`);
    if (nav.cards.length > 0) fail(`navigate (a looking verb) raised ${nav.cards.join("; ")}`);
    const readOnce = async () => {
      const page = await jsCall("nodeRepl.write(await fixtureTab.snapshot());");
      return { page, m: /\[(\d+)\] button "Say hello"/.exec(page.text) };
    };
    const t0 = Date.now();
    let reads = 1;
    let got = await readOnce();
    for (const end = t0 + scaled(20_000); (got.page.isError || got.m === null) && Date.now() < end;) { await sleep(500); reads++; got = await readOnce(); }
    const hit = got.m;
    if (got.page.isError || hit === null) fail(`read of ${url} showed no "Say hello" element in ${reads} read(s) over ${Date.now() - t0} ms: ${got.page.text.slice(0, 300)}`);
    return hit![1]!;
  };
  const ref = await buttonRef(fixture.url);
  // Always allow is pressed on the card itself.
  const first = await jsCall(`await fixtureTab.click({ element_index: ${ref} }); nodeRepl.write(await fixtureTab.snapshot());`, { pressAlways: true });
  if (first.isError) fail(`the first click: ${first.text.slice(0, 300)}`);
  if (first.cards.length !== 1) fail(`the first click on a site raised ${first.cards.length} card(s), expected exactly one (the broker's per-site card): ${first.cards.join("; ") || "none"}`);
  const afterClick = await jsCall("nodeRepl.write(await fixtureTab.snapshot());");
  if (afterClick.isError || !/hello was clicked/.test(afterClick.text)) fail(`the first click did not reach the button: the page reads ${afterClick.text.slice(0, 300)}; the click said: ${first.text.slice(0, 200)}; the fixture's last requests: ${fixture.seen.slice(-6).map((r) => r.path).join(" ")}`);
  const again = await jsCall(`await fixtureTab.click({ element_index: ${ref} }); nodeRepl.write("clicked again");`);
  if (again.isError || again.cards.length > 0) fail(`the next click on the same site: ${again.cards.length} card(s) (${again.cards.join("; ")}), ${again.text.slice(0, 200)}`);
  // The number still means that button, and a text sent to it is refused in OpenSky's own words, which reach the session as they are.
  const words = await jsCall(`nodeRepl.write("SAME NUMBER:" + (await fixtureTab.snapshot()).includes('[${ref}] button "Say hello"')); try { await fixtureTab.typeText(${ref}, "words"); nodeRepl.write("TYPED"); } catch (e) { nodeRepl.write("SAID:" + e.message); }`);
  if (!words.text.includes("SAME NUMBER:true")) fail(`the button's number was another one after the clicks: ${words.text.slice(0, 300)}`);
  if (!/SAID:.*is no field that takes text/.test(words.text)) fail(`a text for a button's number wasn't refused in words: ${words.text.slice(0, 300)}`);
  lines.push("a button keeps its number, and a text for it is refused in words");
  const otherRef = await buttonRef(fixture.otherUrl);
  // Answered once, not Always allow: another site asks again, and its kept answer is not saved here
  // (the island clause below clicks this site again and expects its card).
  const other = await jsCall(`await fixtureTab.click({ element_index: ${otherRef} }); nodeRepl.write(await fixtureTab.snapshot());`);
  if (other.cards.length !== 1) fail(`a click on another site raised ${other.cards.length} card(s) (${other.cards.join("; ") || "none"}), not one`);
  if (other.isError || !/hello was clicked/.test(other.text)) fail(`a click on another site: ${other.text.slice(0, 300)}`);
  lines.push("click: one card on the first site (Always allow kept), none on the next, one on another site");
  // 8. The person's panel (the bundled browser view's own layer): it lists the bot's tab, places it in its view and hears
  // that change as an event, takes it back out of sight; the tab stays the bot's and draws nothing on screen of its own.
  if (openLayer === undefined) fail("panel: this run has no layer token door (the app's layer.token from source, the harness's on a test-marked core)");
  else {
    const back = await jsCall(`await fixtureTab.goto(${JSON.stringify(fixture.url)}); nodeRepl.write(await fixtureTab.snapshot());`);
    if (back.isError) fail(`navigate before the panel: ${back.text.slice(0, 200)}`);
    const panel = await openLayer("moss/browser-view");
    try {
      await panel.request("events.subscribe", { areas: ["browser", "plugins"] });
      const listed = (await panel.request("browser.tabs", { owner: tabOwner })) as { tabs: { id: string; place: string }[] };
      if (listed.tabs.length !== 1 || listed.tabs[0]!.place !== "headless") fail(`the panel saw ${JSON.stringify(listed.tabs).slice(0, 300)}, not the bot's one tab out of sight`);
      const id = listed.tabs[0]!.id;
      const shown = (await panel.request("browser.show", { id, view: "browser", viewport: { width: 800, height: 600 } })) as { tab: { place: string } };
      if (shown.tab.place !== "shown") fail(`browser.show left the tab ${shown.tab.place}`);
      const deadline = Date.now() + scaled(10_000);
      while (!panel.heard("tab_changed").some((e) => e.tab?.id === id && e.tab.place === "shown") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
      if (!panel.heard("tab_changed").some((e) => e.tab?.id === id && e.tab.place === "shown")) fail("the panel heard no tab_changed for the tab it showed");
      // `browser.onCdpEvent` (2.32): the panel's component watches the tab's page events through the core's layer route, and a
      // navigation the person makes in the panel reaches it as Page.* events; only the page's own domain comes through.
      const watch = (await panel.request("plugin.layer.watch", { call: "browser.onCdpEvent", args: [id, null] })) as { watch: string };
      await panel.request("browser.navigate", { id, url: fixture.otherUrl });
      const cdpDeadline = Date.now() + scaled(15_000);
      const cdpHeard = () => panel.heard("plugin_api_event").filter((e) => e.watch === watch.watch && typeof e.value?.method === "string");
      while (!cdpHeard().some((e) => /^Page\.(frameNavigated|loadEventFired|domContentEventFired)$/.test(e.value!.method!)) && Date.now() < cdpDeadline) await new Promise((r) => setTimeout(r, 100));
      const methods = [...new Set(cdpHeard().map((e) => e.value!.method!))];
      if (!methods.some((m) => /^Page\.(frameNavigated|loadEventFired|domContentEventFired)$/.test(m))) fail(`the panel's onCdpEvent heard no page event after a navigation (heard: ${methods.join(", ") || "none"}; every watch event: ${JSON.stringify(panel.heard("plugin_api_event")).slice(0, 400)}; the tab now: ${JSON.stringify(panel.heard("tab_changed").slice(-1)).slice(0, 300)})`);
      if (methods.some((m) => !m.startsWith("Page."))) fail(`the panel's onCdpEvent heard more than the page's own events: ${methods.join(", ")}`);
      await panel.request("plugin.layer.unwatch", { watch: watch.watch });
      const hidden = (await panel.request("browser.hide", { id })) as { tab: { place: string } };
      if (hidden.tab.place !== "headless") fail(`browser.hide left the tab ${hidden.tab.place}`);
      lines.push(`panel: lists the bot's tab, shows it (the change reaches the panel as an event), hears its page events (${methods.slice(0, 3).join(", ")}), hides it again`);
    } finally {
      panel.close();
    }
  }
  // 9. The turns above were counted: the usage plugin's own layer (capability `usage.read`) reads the day's usage grouped by
  // bot and finds Alpha's tokens, as its island tab and its Settings section do (row 4.19; the tab and section's drawing is held
  // by the plugin's component tests).
  if (openLayer === undefined) lines.push("usage: not run here (this target has no layer token door)");
  else {
    const usage = await openLayer("moss/usage");
    try {
      const deadline = Date.now() + scaled(20_000);
      // Grouped by bot for a bot's session, by session for a code session.
      const groupBy = tabOwner.kind === "bot" ? "bot" : "session";
      const key = tabOwner.kind === "bot" ? tabOwner.bot! : session;
      let counted: { key: string; inputTokens: number; outputTokens: number } | undefined;
      while (counted === undefined && Date.now() < deadline) {
        const r = (await usage.request("usage.summary", { from: Date.now() - 24 * 3_600_000, to: Date.now() + 3_600_000, groupBy })) as { groups: { key: string; inputTokens: number; outputTokens: number }[] };
        counted = r.groups.find((g) => g.key === key && g.inputTokens + g.outputTokens > 0);
        if (counted === undefined) await new Promise((r2) => setTimeout(r2, 1000));
      }
      if (counted === undefined) fail(`the usage plugin's layer found no tokens for ${key} after the turns (usage.summary grouped by ${groupBy})`);
      lines.push(`usage: the usage plugin's layer reads ${counted!.inputTokens} in / ${counted!.outputTokens} out for ${key}`);
    } finally {
      usage.close();
    }
  }
  // 9b. The terminal and files panels' own layers (rows 2.33, 4.16, 4.18), on the code session the window shows (lane MC: the
  // panels read code sessions, `sessions.read`): each reads the session as its component does (`sessions.get`: the folder
  // and the computer it runs on), then the files panel lists that folder and reads a file in
  // it through `files.*`, and the terminal panel opens a shell there, types a line and hears it come back as `terminal_output`.
  // The diff panel (4.17) reads a coding session's folder changes (`session.diff`), and the slim column its outputs, context
  // and connectors (`session.outputs`/`context`/`connectors`), each from its own layer.
  if (openLayer === undefined) fail("panels: this run has no layer token door");
  else {
    const filesLayer = await openLayer("moss/panel-files");
    try {
      const conv = (await filesLayer.request("plugin.layer.call", { call: "sessions.get", args: [codeSession] })) as { result: { root?: string; computer?: string } };
      // A session with no folder of its own would use the computer's home folder in the tree.
      const computer = conv.result.computer;
      const root = conv.result.root ?? `home/${computer}`;
      if (typeof computer !== "string") fail(`the files panel's sessions.get gave no computer (${JSON.stringify(conv.result).slice(0, 200)})`);
      else {
        const listed = (await filesLayer.request("plugin.layer.call", { call: "files.list", args: [root] })) as { result: { path: string; type: string }[] };
        if (!Array.isArray(listed.result)) fail(`the files panel's files.list of the session folder gave ${JSON.stringify(listed).slice(0, 200)}`);
        const first = listed.result.find((s) => s.type === "file");
        let readNote = "no file in the folder to read";
        if (first !== undefined) {
          const text = (await filesLayer.request("plugin.layer.call", { call: "files.readText", args: [first.path] })) as { result: unknown };
          if (typeof text.result !== "string") fail(`the files panel's files.readText of ${first.path} gave ${JSON.stringify(text).slice(0, 200)}`);
          readNote = `reads ${first.path.split(/[\\/]/).pop()}`;
        }
        lines.push(`files panel: lists the session folder (${listed.result.length} entries), ${readNote}`);
        const term = await openLayer("moss/panel-terminal");
        try {
          await term.request("events.subscribe", { areas: ["computers"] });
          const open = (await term.request("terminal.open", { computer, cwd: root, session: codeSession, cols: 80, rows: 24 })) as { terminalId: string };
          await term.request("terminal.resize", { terminalId: open.terminalId, cols: 100, rows: 30 });
          await term.request("terminal.write", { terminalId: open.terminalId, data: process.platform === "win32" ? "\"moss-panel-$(20+22)\"\r" : "echo moss-panel-$((20+22))\r" });
          const until2 = Date.now() + scaled(process.platform === "win32" ? 60_000 : 15_000);
          const out = () => term.heard("terminal_output").map((e) => (e as unknown as { terminalId: string; data: string })).filter((e) => e.terminalId === open.terminalId).map((e) => e.data).join("");
          while (!/moss-panel-42/.test(out()) && Date.now() < until2) await new Promise((r) => setTimeout(r, 100));
          if (!/moss-panel-42/.test(out())) fail(`the terminal panel's shell never answered the typed line (heard ${JSON.stringify(out().slice(-200))})`);
          await term.request("terminal.close", { terminalId: open.terminalId });
          lines.push("terminal panel: opens a shell in the session folder, resizes it, takes a typed line and hears its output, closes it");
        } finally {
          term.close();
        }
      }
    } finally {
      filesLayer.close();
    }
    // The diff panel (4.17): a real coding session (MOSS's own coding agent, started the app's way with no prompt) on a
    // git folder in the user's home with one committed file changed and one new file; the panel's own layer reads its
    // changes (`session.diff`) and gets both, with their hunks, the branch as the base.
    const computerName = (await ctx.rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
    const work = join(ctx.userHome, "diff-work");
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    const gitIn = (...args: string[]) => {
      const r = spawnSync("git", args, { cwd: work, encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: work, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Acceptance", GIT_AUTHOR_EMAIL: "acceptance@example.invalid", GIT_COMMITTER_NAME: "Acceptance", GIT_COMMITTER_EMAIL: "acceptance@example.invalid" } });
      if (r.status !== 0) fail(`git ${args.join(" ")} in the diff folder: ${r.stderr.slice(0, 200)}`);
    };
    gitIn("init", "-q", "-b", "main");
    writeFileSync(join(work, "notes.txt"), "first line\nsecond line\n");
    gitIn("add", "notes.txt");
    gitIn("commit", "-q", "-m", "the first commit");
    writeFileSync(join(work, "notes.txt"), "first line\nSECOND LINE, changed\n");
    writeFileSync(join(work, "fresh.txt"), "a new file\n");
    // Where a session starts: the folder as the start page asks for it, and a session in a worktree of its own, whose row says so
    // while the folder's own work stays where it is. Before the folder's own session, which later rows take as the newest.
    const place = await ctx.rpc.request<{ git?: { branch?: string } }>("agent.folders", { computer: computerName, root: `home/${computerName}/diff-work` });
    if (place.git?.branch !== "main") fail(`agent.folders gave ${JSON.stringify(place).slice(0, 300)} for the diff folder`);
    const own = (await ctx.rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer: computerName, root: `home/${computerName}/diff-work`, worktree: {} }, 60_000)).session;
    const ownRow = async () => (await ctx.rpc.request<{ session: { root?: string; branch?: string; worktree?: boolean } }>("session.get", { id: own })).session;
    let placed = await ownRow();
    for (let i = 0; i < 40 && placed.branch === undefined; i++) { await new Promise((r) => setTimeout(r, 250)); placed = await ownRow(); }
    if (!placed.root?.startsWith(`home/${computerName}/MOSS/worktrees/diff-work/`) || !placed.branch?.startsWith("moss/") || placed.worktree !== true) fail(`a session in a worktree of its own said ${JSON.stringify([placed.root, placed.branch, placed.worktree])}`);
    // The last commit's text, with the line ends the person's own git writes there (Git for Windows: \r\n), and nothing in it read as changed.
    const ownNotes = readFileSync(join(ctx.userHome, ...placed.root!.split("/").slice(2), "notes.txt"), "utf8");
    if (ownNotes.replaceAll("\r\n", "\n") !== "first line\nsecond line\n") fail(`the worktree isn't the last commit's files: notes.txt holds ${JSON.stringify(ownNotes.slice(0, 200))}`);
    const ownChanges = (await ctx.rpc.request<{ files: { path: string; added: number; removed: number }[] }>("session.diff", { id: own })).files;
    if (ownChanges.length > 0) fail(`a worktree nobody touched reads as changed: ${JSON.stringify(ownChanges.map((f) => [f.path, f.added, f.removed])).slice(0, 300)} (notes.txt holds ${JSON.stringify(ownNotes.slice(0, 200))})`);
    await ctx.rpc.request("session.stop", { id: own });
    lines.push(`start: a session in a worktree of its own (${placed.branch}), beside the folder it came from`);
    const coding = (await ctx.rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer: computerName, root: `home/${computerName}/diff-work` }, 60_000)).session;
    const diffLayer = await openLayer("moss/panel-diff");
    try {
      type DiffFile = { path: string; status: string; added: number; removed: number; hunks?: { lines: { kind: string; text: string }[] }[] };
      const d = (await diffLayer.request("session.diff", { id: coding })) as { base: string; target: string; files: DiffFile[]; notice?: string };
      const changed = d.files.find((f) => f.path === "notes.txt");
      const added = d.files.find((f) => f.path === "fresh.txt");
      const lineKinds = changed?.hunks?.flatMap((h) => h.lines.map((l) => `${l.kind}:${l.text}`)) ?? [];
      if (d.base !== "main" || d.target !== "working tree") fail(`the diff panel's session.diff compared ${d.base} with ${d.target}, not main with the working tree`);
      if (changed === undefined || changed.status !== "modified" || changed.added !== 1 || changed.removed !== 1 || !lineKinds.includes("del:second line") || !lineKinds.includes("add:SECOND LINE, changed")) fail(`the changed file read ${JSON.stringify(changed).slice(0, 300)}`);
      if (added === undefined || added.status !== "added" || added.added !== 1 || added!.hunks?.[0]?.lines[0]?.text !== "a new file") fail(`the new file read ${JSON.stringify(added).slice(0, 300)}`);
      if (d.files.length !== 2) fail(`session.diff listed ${d.files.map((f) => f.path).join(", ")}, not just the two files`);
      lines.push(`diff panel: a coding session (${coding}) on a git folder; its layer's session.diff compared main with the working tree and gave notes.txt changed (+1 −1, its hunk) and fresh.txt added`);
    } finally {
      diffLayer.close();
    }
    // The column's reads (the slim column's context and outputs, a coding session's connectors), from the column's own
    // layer: a file delivered to the coding session's outputs folder is listed by name and kind; the code session's last
    // measured turn (one turn run here) against its model's window; the coding session's plugin MCP servers counted.
    await ctx.turn(codeSession, "say hello for the column", 150_000);
    const column = await openLayer("moss/panel");
    try {
      mkdirSync(join(ctx.home, "outputs", coding), { recursive: true });
      writeFileSync(join(ctx.home, "outputs", coding, "summary.md"), "# What changed\n");
      const outs = (await column.request("session.outputs", { id: coding, limit: 4 })) as { items: { id: string; name: string; kind: string }[]; more: number };
      if (JSON.stringify(outs) !== JSON.stringify({ items: [{ id: "summary.md", name: "summary.md", kind: "page" }], more: 0 })) fail(`the column's session.outputs gave ${JSON.stringify(outs).slice(0, 300)}`);
      // A code session's context is what its agent reports; MOSS's own agent reports none today, which the read says
      // (`{ reported: false }`), never nothing.
      const ctxUse = (await column.request("session.context", { id: codeSession })) as { used: number; tokens: number; window: number } | { reported: false } | null;
      const measured = ctxUse !== null && "used" in ctxUse && ctxUse.used > 0 && ctxUse.used <= 1 && ctxUse.tokens > 0 && ctxUse.window > 0;
      const unreported = ctxUse !== null && "reported" in ctxUse && ctxUse.reported === false && Object.keys(ctxUse).length === 1;
      if (!measured && !unreported) fail(`the column's session.context for the code session gave ${JSON.stringify(ctxUse)}`);
      // What the session changed, its branches and its tasks; and its row says the same (`SessionView.branch` and the counts).
      const work4 = (await column.request("session.changes", { id: coding })) as { label: string; repository: string; added: number; removed: number; files: number; prs: unknown[]; canCreatePr: boolean } | null;
      const branches = (await column.request("session.branches", { id: coding })) as { current?: string };
      const tasks = (await column.request("session.tasks", { id: coding })) as { running: number; finished: number };
      const said = JSON.stringify([work4?.label, work4?.repository, work4?.added, work4?.removed, work4?.files, work4?.prs, work4?.canCreatePr, branches.current, tasks.running, tasks.finished]);
      if (said !== JSON.stringify(["main", "diff-work", 2, 1, 2, [], false, "main", 0, 0])) fail(`the column's session.changes, session.branches and session.tasks gave ${said}`);
      const row = (await ctx.rpc.request<{ session: { branch?: string; changes?: number; added?: number; removed?: number } }>("session.get", { id: coding })).session;
      if (row.branch !== "main" || row.changes !== 2 || row.added !== 2 || row.removed !== 1) fail(`the coding session's row said ${JSON.stringify([row.branch, row.changes, row.added, row.removed])}`);
      lines.push("column: the coding session's changes (+2 −1 in 2 files on main), its branches and tasks, and the same on its row");
      const conns = (await column.request("session.connectors", { id: coding })) as { total: number; needSignIn: number };
      if (!Number.isInteger(conns.total) || !Number.isInteger(conns.needSignIn) || conns.needSignIn > conns.total) fail(`the column's session.connectors gave ${JSON.stringify(conns)}`);
      lines.push(`column: session.outputs lists summary.md (a page); session.context ${ctxUse !== null && "used" in ctxUse ? `reads the code session's last turn at ${ctxUse.tokens} of ${ctxUse.window} tokens` : "says the code session's agent reported none"}; session.connectors counts ${conns.total} servers for the coding session, ${conns.needSignIn} waiting for a sign-in`);
    } finally {
      column.close();
    }
  }
  // 10. The same usage, as drawn: the Settings window's Usage section, and the island's Usage tab while a card keeps the island
  // open (the click on the other site raises one; it is pressed after the tab is read). Offscreen, in the app's own frames.
  if (ctx.inspectTurn === undefined) lines.push("usage drawn: not run here (this run has no inspected turn)");
  else {
    // lane HS: the island is the host's while one runs (the window then draws only its own cards and Settings).
    const islandCdp = ctx.islandCdp ?? ctx.cdp;
    // A third-party plugin's tab, installed from its folder and OK'd on its card: it sits on the island's dots beside Usage and
    // Devices, labelled with its plugin's name, and is drawn by its own frame.
    const tabId = "acceptance-tab";
    const tabFolder = join(import.meta.dir, "fixtures", tabId);
    if (!existsSync(join(tabFolder, "client", "index.tsx"))) fail("the third-party tab fixture is missing");
    await ctx.rpc.request("plugin.install", { source: { from: "folder", path: tabFolder } }, 60_000);
    const okCard = await until("the third-party tab's OK card", 60_000, async () => (await ctx.rpc.request<{ cards: { id: string; kind: string; pluginId?: string }[] }>("card.list")).cards.find((c) => c.kind === "plugin-ok" && c.pluginId === tabId));
    const okText = JSON.stringify((await ctx.rpc.request<{ card: unknown }>("card.get", { id: okCard.id })).card);
    await ctx.pressCard("the third-party tab's OK card", (c) => c.id === okCard.id);
    await until("the third-party tab's plugin running", 60_000, async () => ((await ctx.rpc.request<{ plugin: { state: string } }>("plugin.get", { id: tabId }).catch(() => undefined))?.plugin.state === "running" ? true : undefined));
    // The app's own card is gone with the answer. The window that took the card while MOSS was in front was once kept in no
    // list (the island had shown the card's buttons first), so nothing closed it: it stayed open beside the island's card.
    await until("the app's own card for the answered OK card closed", 15_000, async () => ((await ctx.cdp.absent((u) => u.startsWith(`moss-sealed://card/${encodeURIComponent(okCard.id)}/own`))) ? true : undefined));
    lines.push("the app's own card closed with the answer");
    if (process.env.MOSS_ACCEPT_RENDERS) writeFileSync(join(process.env.MOSS_ACCEPT_RENDERS, "third-party-tab-ok-card.json"), okText);
    lines.push(`third-party tab OK card says: ${okText.replace(/\s+/g, " ").slice(0, 600)}`);
    const islandLook = { done: false };
    /** What the island does with a session's card while a person reads it: its window's size, its buttons, and one place at a time. */
    const cardOnIsland = async (): Promise<void> => {
    const toolCard = (await ctx.rpc.request<{ cards: { id: string; kind: string; session?: string }[] }>("card.list")).cards.find((c) => c.kind === "tool" && c.session === session);
    if (toolCard === undefined) return;
    islandLook.done = true;
    let okHold: Hold | undefined;
    try {
    // The card on the island's top, the pointer on it: the window it sits in keeps the size it was given (a hovered card is drawn
    // a little grown, and was once read as a bigger room: the window followed, the pointer left, and the card flipped between
    // two heights, its buttons not showing at each turn), and its buttons show.
    let logBefore = "";
    let holdAt = Date.now();
    const held = await islandCardHolds(islandCdp, 5_000, () => { logBefore = ctx.appLog(); holdAt = Date.now(); });
    // What the log gained since the pointer came (ctx.appLog() is two files joined: a length is no mark in it, log-since.ts).
    const after = linesSince(logBefore, ctx.appLog());
    const resized = after.filter((l) => /surface: island bounds/.test(l));
    const hidden = after.filter((l) => /sealed: .* button:(approve|deny) not visible/.test(l));
    if (resized.length > 0) fail(`the island card's window was resized ${resized.length} time(s) while the pointer rested on the card (${resized.slice(0, 3).map((l) => l.replace(/^\S+\s+/, "")).join("; ")}); readings: ${held.states.map((x) => `[${x.at}ms ${x.sig}]`).join(" ")}`);
    // Split by what came with them (hold-split.ts): the island's frame hidden and shown again (a loaded runner), or neither (the buttons
    // under the resting pointer), with the STALLs said in the hold and the load.
    if (hidden.length > 0) fail(`the island card's buttons stopped showing ${hidden.length} time(s) while the pointer rested on it (${holdSplitNote(holdSplit(after), diagnosing() ? stallsSince(holdAt) : undefined, `${loadavg()[0]!.toFixed(2)} on ${cpus().length} CPUs`)})`);
    lines.push(`island tool card: its window held its size for 5 s under the pointer, its buttons kept showing, ${held.states.length} reading(s) of the card`);
    // From here the card is held as a person holds a card they read (the pointer over it), so the island does not fold it into the strip while the window's moves and the reads below go on.
    okHold = holdCard(islandCdp, toolCard.id);
    // One place at a time (the owner's ruling): the window in front, the island lets go of the card and the window takes it
    // (its conversation, or its own card); the window back, the island takes it again. The seam says which, a headless window
    // never being the focused one.
    if (ctx.setMainFront === undefined) fail("this run has no seam to say the window is in front");
    {
      const seen = (re: RegExp) => ctx.appLog().split("\n").some((l) => re.test(l) && l.includes(toolCard.id));
      ctx.setMainFront!(true);
      await until("the card moved to the window", 20_000, async () => (seen(/moved to the (?:window's own card|conversation) \(window foreground\)/) ? true : undefined));
      await until("the island let go of the card", 20_000, async () => (((await islandDrawsCard(islandCdp, toolCard.id)) || islandCdp.silent.length > 0) ? undefined : true));
      ctx.setMainFront!(false);
      await until("the card moved back to the island", 20_000, async () => (seen(/moved to the island \(window not foreground\)/) ? true : undefined));
      await until("the island drew the card again", 30_000, async () => ((await islandDrawsCard(islandCdp, toolCard.id)) ? true : undefined));
      lines.push("one place at a time: with the window in front the card left the island for the window, and with it back the island drew it again");
    }
    } finally {
      ctx.setMainFront?.(false);
      await okHold?.stop();
    }
    };
    const settings = await settingsUsageText(ctx.cdp).catch((e: unknown) => fail(`the Settings Usage section: ${(e as Error).message}`));
    const settingsProblem = settingsDrawnProblem(settings);
    if (settingsProblem !== undefined) fail(`the Settings Usage section drew, but ${settingsProblem}`);
    // (The page opened again and read is the look's own small use: its turns are what Today counts.)
    const { seen: { island, islandError }, again } = await lookAtToday(async () => {
      const otherButton = await buttonRef(fixture.otherUrl);
      let island: string | undefined;
      let islandError: string | undefined;
      await ctx.inspectTurn!(session, `ACCEPTANCE-CALL js ${JSON.stringify({ code: `await fixtureTab.click({ element_index: ${otherButton} }); nodeRepl.write(await fixtureTab.snapshot());` })}`, 150_000, async () => {
        if (!islandLook.done) await cardOnIsland();
        const renders = process.env.MOSS_ACCEPT_RENDERS;
        const shooter = renders ? islandShooter(islandCdp, renders, ctx.setAppearance) : undefined;
        try { island = await islandUsageText(islandCdp, shooter?.shoot, { label: "Weather · Acceptance tab", words: "21 degrees and clear", say: (line) => ctx.rpc.request("command.run", { name: "acceptance-tab.say", args: line }, 30_000) }); } catch (e) { islandError = (e as Error).message; }
        await shooter?.done();
      });
      return { island, islandError };
    }, (r) => r.islandError !== undefined || r.island === undefined || usageDrawnProblem(r.island) !== undefined);
    if (again) lines.push("the day changed while the island's Usage tab was looked at: one more small use was made and the tab was looked at again");
    if (!islandLook.done) fail("the click raised no card of the session to look at on the island");
    if (islandError !== undefined || island === undefined) fail(`the island's Usage tab: ${islandError ?? "the click raised no card to hold the island open"}`);
    const islandProblem = usageDrawnProblem(island!);
    if (islandProblem !== undefined) fail(`the island's Usage tab drew, but ${islandProblem}`);
    if (!/\[devices\] Environments \d+ of \d+ online/.test(island!)) fail(`the island's Devices tab drew no rows (${island!.slice(-200)})`);
    const lineRead = /\[line\] (.*)/.exec(island!)?.[1];
    if (lineRead === undefined) fail(`the island drew no line from the third-party plugin (${island!.slice(-200)})`);
    lines.push(`island line: the third-party plugin's line is drawn in the island's rows with its name and the bot's: ${lineRead}`);
    lines.push(`devices tab read: ${/\[devices\] (.*)/.exec(island!)?.[1]?.slice(0, 120) ?? ""}`);
    lines.push("usage drawn: the Settings Usage section and the island's Usage tab show MOSS's counted tokens; a third-party plugin's tab sits on the dots and draws its own words");
    // The closed strip's line (the owner's ruling: when MOSS isn't in front): shown under the closed strip, gone while the window
    // is in front, back after; then a card waiting (the plugin's own removal card) takes the strip, and the line does not come back
    // over it.
    if (ctx.setMainFront === undefined) fail("this run has no seam to say the window is in front");
    const stripRead = await islandStripLine(islandCdp, { say: (line) => ctx.rpc.request("command.run", { name: "acceptance-tab.say", args: line }, 30_000), front: ctx.setMainFront! }).catch((e: unknown) => fail(`the island's closed strip line: ${(e as Error).message}`));
    lines.push(`closed strip line: ${stripRead}`);
    // Removed again, so no later step meets its tab.
    const gone = await ctx.rpc.request<{ card?: string }>("plugin.remove", { id: tabId }).catch(() => undefined);
    if (gone?.card !== undefined) {
      await until("the strip's line gone while a card waits", 30_000, async () => (((await islandStripLineShown(islandCdp)) || islandCdp.silent.length > 0) ? undefined : true));
      await sleep(2_500);
      if (await islandStripLineShown(islandCdp)) fail("the strip's line came back over a waiting card");
      lines.push("closed strip line: a waiting card took the strip (the line went, and stayed gone while the card waited)");
      await ctx.pressCard("the third-party tab's removal card", (c) => c.id === gone.card);
    }
  }
  // 11. F5: `browser.*` and the terminal by capability, never by a plugin's id (f5-step.ts). Three folder plugins: a Browser
  // tool of its own (`browserTools`), a live view and a terminal.
  if (openLayer === undefined) fail("F5: this run has no layer token door");
  else lines.push(`F5: ${await f5Clause(ctx, session, fixture, openLayer, tabOwner)}`);
  // Closed again, so no later step meets the tab.
  await jsCall("nodeRepl.write((await cua.listTabs()).length);").catch(() => undefined);
  return lines.join("; ");
}

async function f5Clause(ctx: ExampleCtx, session: string, fixture: BrowserFixture, openLayer: (pluginId: string) => Promise<PanelLink>, tabOwner: Record<string, string>): Promise<string> {
  const folders = writeF5(join(ctx.root, "f5-plugins"));
  const installed: string[] = [];
  const install = async (id: string, folder: string): Promise<string> => {
    const r = await ctx.rpc.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
    if (r.id !== id) fail(`F5: ${folder} installed as ${r.id}`);
    installed.push(id);
    const card = await until(`${id}'s OK card`, 30_000, async () => (await ctx.rpc.request<{ cards: Card[] }>("card.list")).cards.find((c) => c.kind === "plugin-ok" && c.pluginId === id));
    const text = JSON.stringify((await ctx.rpc.request<{ card: Card }>("card.get", { id: card.id })).card);
    await ctx.pressCard(`${id}'s OK card`, (c) => c.id === card.id);
    await until(`${id} running`, 60_000, async () => (((await ctx.rpc.request<{ plugin?: { state?: string } }>("plugin.get", { id }).catch(() => undefined))?.plugin?.state === "running") ? true : undefined));
    return text;
  };
  try {
    const surfCard = await install(F5_IDS.surf, folders.surf);
    await install(F5_IDS.term, folders.term);
    // The plugin running is not Surf listed: its host MCP server's listing reaches the engine a moment later, and a
    // turn started before it is offered no Surf (run 50475905749, the runner held up 14.4 s: the model answered text
    // with 100 tools and no Surf). Wait for the listing itself, as the Browser turns above do for Browser.
    await waitToolListed(ctx, SURF_TOOL);
    const surf = async (input: Record<string, unknown>) => {
      const r = await callTurn(ctx, session, SURF_TOOL, input);
      return { text: r.result.text.replace(/\s+/g, " ").trim(), cards: r.cards };
    };
    const open = await surf({ verb: "open", url: fixture.url });
    const read = await surf({ verb: "read" });
    const click = await surf({ verb: "click" });
    // The live view (browser-press): a third party's part in Alpha's composer, holding `browser`, acting for the person from
    // its own frame through the app's door. Looking with no press; a navigate with no press refused; on a real press, it goes.
    await install(F5_IDS.view, folders.view);
    const viewDoc = async () => {
      for (const d of (await ctx.cdp.documents()).filter((x) => x.url.startsWith(`moss-plugin://${F5_IDS.view}/`))) {
        const ready = await ctx.cdp.evaluate(d.session, "typeof window.__accView === 'object' && document.querySelector('[data-acc-view=\"go\"]') !== null").catch(() => false);
        if (ready === true) return d.session;
      }
      return undefined;
    };
    // A conversation in front, so its composer (and the part in it) is drawn: a code session's tab (MOSS Code's window has
    // no bots), or the bot's own when the step runs in a bot's session.
    const treeDocs = async () => (await ctx.cdp.documents()).filter((d) => d.url.startsWith("moss-plugin://moss/"));
    const composerShown = async () => {
      for (const d of await treeDocs()) if ((await ctx.cdp.evaluate(d.session, "!!document.querySelector('.cl-composer textarea')").catch(() => false)) === true) return true;
      return undefined;
    };
    if ((await composerShown()) === undefined) {
      await toSessionTab(ctx);
      await until("a session's composer drawn", 20_000, composerShown);
    }
    const viewSession = await until("acc-view's part drawn in the session's composer", 60_000, viewDoc, async () => `documents: ${(await ctx.cdp.documents()).map((d) => d.url.slice(0, 50)).join(" | ")}; the app's layer lines: ${ctx.appLog().split("\n").filter((l) => /layers: /.test(l)).slice(-6).map((l) => l.slice(0, 140)).join(" | ")}`);
    const inView = async (expr: string) => String(await ctx.cdp.evaluate(viewSession, expr).catch((e: unknown) => `refused ${(e as Error).message}`));
    const list = await inView(`window.__accView.list(${JSON.stringify(tabOwner)})`);
    const tabId = /"id":"(tab_[^"]+)"/.exec(list)?.[1] ?? fail(`F5: acc-view listed no tab of the session's (${list.slice(0, 200)})`);
    const show = await inView(`window.__accView.show(${JSON.stringify(tabId)})`);
    const hide = await inView(`window.__accView.hide(${JSON.stringify(tabId)})`);
    const navNoPress = await inView(`window.__accView.navigate(${JSON.stringify(tabId)}, ${JSON.stringify(fixture.otherUrl)})`);
    await inView(`(window.__accView.target = { id: ${JSON.stringify(tabId)}, url: ${JSON.stringify(fixture.otherUrl)} }, "set")`);
    // Pressed with a real click on the part's own frame (its document reports the trusted pointerdown; the main process credits
    // the press to that frame).
    const at = await until("acc-view's button on the screen", 20_000, async () => ctx.cdp.centerOf(viewSession, '[data-acc-view="go"]').catch(() => undefined));
    await ctx.cdp.click(viewSession, at.x, at.y);
    const navPressed = await until("acc-view's pressed navigate answered", 20_000, async () => {
      const said = await inView("document.querySelector('[data-acc-view=\"go\"]').getAttribute('data-said') || ''");
      return said === "" ? undefined : said;
    });
    const seenView: F5Seen["view"] = { list, show, hide, navNoPress, navPressed, otherUrl: fixture.otherUrl };
    // A background part holding `browser`: refused.
    await install(F5_IDS.bg, folders.bg);
    const bg = await until("acc-bg's background part answered", 45_000, async () => {
      // lane HS: a background part runs in the host while one runs.
      for (const cdp of ctx.islandCdp !== undefined ? [ctx.islandCdp, ctx.cdp] : [ctx.cdp]) for (const d of (await cdp.documents()).filter((x) => x.url.startsWith(`moss-plugin://${F5_IDS.bg}/`))) {
        const v = await cdp.evaluate(d.session, "(() => { const e = document.querySelector('[data-acc-bg]'); return e ? e.getAttribute('data-acc-bg') : ''; })()").catch(() => "");
        if (typeof v === "string" && v !== "" && v !== "waiting") return v;
      }
      return undefined;
    });
    // The terminal: a third party's layer, holding `terminal`, opens one and hears its shell; its own write is refused.
    const term = await openLayer(F5_IDS.term);
    let seenTerm: F5Seen["term"];
    try {
      await term.request("events.subscribe", { areas: ["computers"] });
      const computer = (await ctx.rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
      const opened = (await term.request("terminal.open", { computer, cols: 80, rows: 24 })) as { terminalId: string };
      const output = await until("acc-term's shell to speak", 15_000, async () => (term.heard("terminal_output").some((e) => (e as unknown as { terminalId: string }).terminalId === opened.terminalId) ? true : undefined)).catch(() => false);
      const inputRefused = await term.request("plugin.layer.call", { call: "terminal.input", args: [opened.terminalId, { data: "echo from-the-plugin\r" }] }).then(() => "written", (e: unknown) => (e instanceof Error ? e.message : String(e)));
      await term.request("terminal.close", { terminalId: opened.terminalId }).catch(() => undefined);
      seenTerm = { output, inputRefused };
    } finally {
      term.close();
    }
    const seen: F5Seen = { surfCard, open, read, click, view: seenView, bg, term: seenTerm };
    const wrong = f5Wrong(seen);
    if (wrong.length > 0) fail(`F5: ${wrong.join("; ")}`);
    return `acc-surf's card named Surf as a Browser tool; Alpha's Surf opened her tab and read it with no card (${read.text.slice(0, 60)}), its click raised ${click.cards.join(", ")} and acted; acc-view's part listed, showed and hid her tab with no press, was refused a navigate with no press and navigated on a real press; acc-bg's background part was refused the browser; acc-term's layer opened a terminal that spoke, and its own write was refused`;
  } finally {
    for (const id of installed.reverse()) await ctx.rpc.request("plugin.remove", { id }).catch(() => undefined);
  }
}



export const DEVICE_STEP = "a code session's Browser panel, with Phone picked in its device menu, shows its page as a phone's (the page reads a mobile user agent with Android, touch points, client hints mobile with platform Android, and the server sees a mobile User-Agent, with Sec-CH-UA-Mobile ?1 where the browser sends that header at all), and Fit puts the desktop's values back (no Mobile, no touch points, mobile false, the desktop's own header); a part of the page the person points at stands in the message box with its picture, nothing sent";

/** The device row: the person's own presses in the window (the panel's device menu), and the page read through the session's
 *  own js tool on the built-in browser, so what is read is what the page itself reports and what the server saw. Nothing here sets the preview. */
export async function browserDeviceStep(ctx: ExampleCtx, fixture: BrowserFixture): Promise<string> {
  const { cdp } = ctx;
  const code = await ensureCodingSession(ctx) ?? fail("this run could not start a coding session");
  let jsListed = false;
  try {
    await until("a plugin to list js to the coding sessions (tool.permissions)", scaled(20_000), async () => ((await pluginsListing(ctx, "js").catch(() => [])).length > 0 ? true : undefined));
    jsListed = true;
  } catch { /* not listed here: said below */ }
  if (!jsListed) return "not run: no OpenSky plugin lists js in this run (on a macOS source run its helper app is not built)";
  // One name everywhere: `js` suffix-matches whatever spelling this session is offered the tool under
  // (`mcp__opensky__js` on the bridge, `cua_repl__js` for a bot), so no fallback pair is needed.
  const js = async (codeStr: string) => {
    const r = await callTurn(ctx, code, "js", { code: codeStr });
    return { text: r.result.text.replace(/\s+/g, " ").trim(), isError: r.result.isError, cards: r.cards };
  };
  const url = `${fixture.loopbackUrl}device`;
  const inPanel = async <T>(js: string): Promise<T | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const v = await cdp.evaluate(d.session, js).catch(() => undefined);
      if (v !== null && v !== undefined && v !== false) return v as T;
    }
    return undefined;
  };
  const press = async (what: string, selector: string, text?: string, ms = 20_000) => {
    const at = await until(what, ms, async () => {
      for (const d of await treeDocs(cdp)) {
        const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
        if (c !== undefined) return { session: d.session, c };
      }
      return undefined;
    }, () => dumpFrames(cdp));
    await cdp.click(at.session, at.c.x, at.c.y);
    await sleep(700);
  };
  const panelState = async () => (await inPanel<string>(`(() => { const f = document.querySelector('.cl-browser__frame'); if (!f) return null; const size = document.querySelector('.cl-browser__device-size'); return JSON.stringify({ placeholder: !!f.querySelector('.cl-browser__placeholder'), bezel: document.querySelector('.cl-browser__bezel')?.getAttribute('data-device') ?? null, size: size ? size.textContent : null, error: document.querySelector('.cl-browser__error-text')?.textContent ?? null, frame: Math.round(f.getBoundingClientRect().width) + 'x' + Math.round(f.getBoundingClientRect().height) }); })()`)) ?? "no Browser panel drawn";
  const serverSaw = () => JSON.stringify(fixture.seen.filter((r) => r.path === "/device").slice(-3).map((r) => ({ agent: r.agent.slice(-60), mobile: r.mobile, platform: r.platform })));
  const lastDevice = () => fixture.seen.filter((r) => r.path === "/device").at(-1);
  /** What the page reports of itself, read through the session's js tool. */
  const readPage = async (): Promise<string> => {
    const r = await js("nodeRepl.write(await deviceTab.snapshot());");
    if (r.isError) fail(`read: ${r.text.slice(0, 300)}`);
    return /mobile-token=\S+ android=\S+ touch-points=\S+ hints-mobile=\S+ hints-platform=\S+/.exec(r.text)?.[0] ?? "";
  };
  /** Loads the page again (a new request, so the server sees the headers) until it reads `want`; what it read last, if never. */
  const reloadUntil = async (what: string, want: (page: string) => boolean): Promise<string> => {
    let last = "";
    await until(what, 45_000, async () => {
      const re = await js("await deviceTab.reload();");
      if (re.isError) fail(`reload: ${re.text.slice(0, 300)}`);
      await sleep(600);
      last = await readPage();
      return want(last) ? true : undefined;
    }, async () => `the page reported ${JSON.stringify(last)}; the panel drew ${await panelState()}; the server saw ${serverSaw()}`);
    return last;
  };

  // The session's own tab, on the loopback address (a code session's tab may reach it, and it is a secure origin), drawn out of sight.
  const opened = await js(`const deviceTab = await (await cua.browsers.get("builtin")).tabs.new(${JSON.stringify(url)}); nodeRepl.write(await deviceTab.snapshot());`);
  if (opened.isError) fail(`open: ${opened.text.slice(0, 300)}`);
  // The panel shows one of the session's tabs (the browser row's tab may still be there, and the panel
  // would show that one): close every other tab of this session's, so the panel shows the device page's.
  await js(`for (const t of await cua.listTabs()) { if (!String(t.url).includes("/device")) await (await cua.getTab(t.id)).close(); } nodeRepl.write("closed others");`);
  const desktop = await until("the page's own report at desktop", 30_000, async () => (await readPage()) || undefined, async () => `the server saw ${serverSaw()}`);
  if (!/mobile-token=false android=false touch-points=0 hints-mobile=false/.test(desktop)) fail(`before any device the page reported ${desktop}, not a desktop's`);
  const before = lastDevice();
  // A desktop's request says ?0, or carries no Sec-CH-UA-Mobile at all: either way not a phone's ?1.
  if (before === undefined || /Mobile/.test(before.agent) || before.mobile === "?1") fail(`before any device the server saw ${serverSaw()}, not a desktop's agent (Sec-CH-UA-Mobile ?0 or none)`);

  // The person: the window on that coding session, its Browser panel open, the panel's device menu, Phone.
  await toCodingSession(cdp, code, press);
  // The bar draws its shortcuts only while the panel is closed: with it open on another tab the panel button closes it first.
  if ((await inPanel<boolean>("!!document.querySelector('.cl-panel__view[data-view=browser]:not([hidden])')")) === undefined) {
    if ((await inPanel<boolean>("!!document.querySelector('button.cl-panel-toggle[aria-label=Browser]')")) === undefined) await press("the panel button (to show the shortcuts)", "button.cl-panel-toggle[aria-label=Panel][aria-pressed=true]");
    await press("the Browser toggle", "button.cl-panel-toggle[aria-label=Browser]");
  }
  await until("the panel showing the session's tab live (its placeholder gone)", 45_000, async () => {
    const st = JSON.parse(await panelState().catch(() => "{}") || "{}") as { placeholder?: boolean; frame?: string };
    return st.frame !== undefined && st.placeholder === false ? true : undefined;
  }, async () => `the panel drew ${await panelState()}; frames: ${await dumpFrames(cdp)}`);
  await press("the panel's device button", ".cl-browser__button[aria-label=Device]");
  await press("Phone in the device menu", ".cl-browser__device-kind", "Phone");
  // The phone's bezel with a size read out (the size may be cut to what the panel leaves: the width isn't what this row tests).
  await until("the phone's frame drawn (its size read out)", 30_000, async () => {
    const st = JSON.parse(await panelState()) as { bezel?: string | null; size?: string | null };
    return st.bezel === "phone" && typeof st.size === "string" && st.size !== "" ? true : undefined;
  }, async () => `the panel drew ${await panelState()}`);

  const phone = await reloadUntil("the page reading as a phone", (page) => /mobile-token=true android=true touch-points=[1-9]/.test(page) && /hints-mobile=true hints-platform=Android/.test(page));
  const seenPhone = lastDevice();
  // Electron sends no UA client-hint headers on a navigation (the desktop's request above carried none): where the header
  // comes at all it must say ?1 and Android; where the desktop's came with none, the phone's may too (the page's own
  // navigator.userAgentData, read above, is what carries the hints then).
  const noHeaders = before!.mobile === "" && seenPhone?.mobile === "" && seenPhone?.platform === "";
  if (seenPhone === undefined || !/Mobile/.test(seenPhone.agent) || !/Android/.test(seenPhone.agent) || (!noHeaders && (seenPhone.mobile !== "?1" || !/Android/.test(seenPhone.platform ?? "")))) fail(`as a phone the page reported ${phone} and the panel drew ${await panelState()}, but the server saw ${serverSaw()}, not a mobile User-Agent with Android (and, where the headers come, Sec-CH-UA-Mobile ?1 and platform Android)`);
  const drawnPhone = await panelState();

  // The person: Fit. The tab leaves the view and comes back, and the app takes the preview off.
  await press("the panel's device button", ".cl-browser__button[aria-label=Device]");
  await press("Fit in the device menu", ".cl-browser__device-kind", "Fit");
  await until("the panel back at Fit with the tab live", 30_000, async () => {
    const st = JSON.parse(await panelState()) as { placeholder?: boolean; bezel?: string | null };
    return st.bezel === null && st.placeholder === false ? true : undefined;
  }, async () => `the panel drew ${await panelState()}`);
  const fit = await reloadUntil("the page reading as a desktop again", (page) => /mobile-token=false android=false touch-points=0 hints-mobile=false/.test(page));
  const seenFit = lastDevice();
  if (seenFit === undefined || /Mobile/.test(seenFit.agent) || /Android/.test(seenFit.agent) || seenFit.mobile === "?1" || seenFit.mobile !== before!.mobile) fail(`at Fit the page reported ${fit} and the panel drew ${await panelState()}, but the server saw ${serverSaw()}, not the desktop's User-Agent with the desktop's Sec-CH-UA-Mobile (${before!.mobile || "none"})`);

  // The person points at the page's heading: a press in its picture, and what was pressed is in the message box, with its picture. Nothing
  // is sent, the page got no press, and the session's tab is still its agent's.
  const asked = ctx.requests().length;
  // (Off while the panel takes the page for loading: a press on it then does nothing, and the wait after it would say nothing of why.)
  await press("the pointer button, on once the page has loaded", ".cl-browser__button[aria-label='Point at a part of the page']:not(:disabled)");
  const layer = await until("the page's picture to point in", 20_000, () => inPanel<string>("(() => { const l = document.querySelector('.cl-browser__point'), i = l?.querySelector('img'); return i && i.complete && i.naturalWidth > 0 ? i.naturalWidth + ' px wide' : null; })()"), async () => `the panel said ${await inPanel<string>("document.querySelector('.cl-browser__error')?.innerText")}`);
  // The page begins with its heading: the picture fills the frame at the page's own size.
  await until("a press on the page's heading in its picture", 20_000, async () => {
    for (const d of await treeDocs(cdp)) {
      const r = await cdp.evaluate(d.session, "(() => { const r = document.querySelector('.cl-browser__point')?.getBoundingClientRect(); return r ? { x: r.x, y: r.y } : null; })()").catch(() => null) as { x: number; y: number } | null;
      if (r === null) continue;
      await cdp.click(d.session, r.x + 60, r.y + 40);
      return true;
    }
    return undefined;
  });
  const chip = await until("the part in the message box, with its picture", 20_000, () => inPanel<string>("(() => { const c = document.querySelector('.cl-composer__attachment[data-kind=part]'), i = c?.querySelector('img'); return i && i.complete && i.naturalWidth > 0 ? c.innerText.replace(/\\s+/g, ' ') + ' (' + i.naturalWidth + ' by ' + i.naturalHeight + ')' : null; })()"), async () => `the panel said ${await inPanel<string>("document.querySelector('.cl-browser__error')?.innerText")}`);
  if (!chip.includes("Browser fixture device page") || !chip.includes("127.0.0.1")) fail(`the part in the message box isn't the page's heading with its page: ${chip}`);
  if ((await inPanel<boolean>("!!document.querySelector('.cl-browser__give-back')")) === true) fail("pointing at the page took its tab over");
  const sent = ctx.requests().slice(asked).filter((r) => r.tools.length > 0);
  if (sent.length > 0) fail(`pointing at a part of the page sent something: ${sent.length} turn(s), the last ${JSON.stringify(sent.at(-1)!.lastUserText.slice(-120))}`);
  await press("the part's cross", ".cl-composer__attachment[data-kind=part] .cl-composer__remove");
  return `Phone in the panel's device menu: the page reported ${phone}; the panel drew ${drawnPhone}; the server saw mobile ${seenPhone!.mobile || "(no header)"} and platform ${seenPhone!.platform || "(no header)"} (…${seenPhone!.agent.slice(-40)}); Fit: the page reported ${fit}, the server saw mobile ${seenFit!.mobile || "(no header)"} (…${seenFit!.agent.slice(-40)}); pointed at in its picture (${layer}): ${chip} in the message box`;
}

/** What the panel shows live floats (row 48 of the owner's list), with the pages in the background host: the person's own presses in the
 *  window. The sign in the panel's row makes the small window with the page's picture in it; a press on the picture leads back to the panel's
 *  tab and ends it; the cross ends it. A headless run's window is never shown: what its page drew is read from its canvas. */
export async function floatingPictureStep(ctx: ExampleCtx, session: string, fixture: BrowserFixture): Promise<string> {
  const { cdp } = ctx;
  if ((await pluginsListing(ctx, "js").catch(() => [])).length === 0) return "not run: no OpenSky plugin lists js in this run";
  const opened = await callTurn(ctx, session, "js", { code: `const floated = await (await cua.browsers.get("builtin")).tabs.new(${JSON.stringify(fixture.url)}); for (const t of await cua.listTabs()) { if (t.id !== floated.id) await (await cua.getTab(t.id)).close(); } nodeRepl.write("open");` });
  if (opened.result.isError) fail(`the page to float: ${opened.result.text.slice(0, 300)}`);
  const inPanel = async <T>(js: string): Promise<T | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const v = await cdp.evaluate(d.session, js).catch(() => undefined);
      if (v !== null && v !== undefined && v !== false) return v as T;
    }
    return undefined;
  };
  const press = async (what: string, selector: string, text?: string, ms = 20_000) => {
    const at = await until(what, ms, async () => {
      for (const d of await treeDocs(cdp)) {
        const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
        if (c !== undefined) return { session: d.session, c };
      }
      return undefined;
    }, () => dumpFrames(cdp));
    await cdp.click(at.session, at.c.x, at.c.y);
    await sleep(700);
  };
  /** The small window's page, while there is one (a page that closed stays in the client's own list, so the browser is asked). */
  const small = async (): Promise<string | undefined> => {
    const { targetInfos } = await cdp.send<{ targetInfos: { targetId: string; url: string }[] }>("Target.getTargets");
    const id = targetInfos.find((t) => t.url.endsWith("/float.html"))?.targetId;
    return id === undefined ? undefined : [...cdp.frames.values()].find((f) => f.targetId === id)?.session;
  };
  await toCodingSession(cdp, session, press);
  if ((await inPanel<boolean>("!!document.querySelector('.cl-panel__view[data-view=browser]:not([hidden])')")) === undefined) {
    if ((await inPanel<boolean>("!!document.querySelector('button.cl-panel-toggle[aria-label=Browser]')")) === undefined) await press("the panel button (to show the shortcuts)", "button.cl-panel-toggle[aria-label=Panel][aria-pressed=true]");
    await press("the Browser toggle", "button.cl-panel-toggle[aria-label=Browser]");
  }
  const float = async (): Promise<{ session: string; size: string }> => {
    await press("the sign that floats the page", "[data-panel-float]:not(:disabled):not([aria-pressed=true])", undefined, 45_000);
    const s = await until("the small window's page", 30_000, async () => small(), async () => `the panel says ${JSON.stringify(await inPanel("document.querySelector('.cl-panel-tabs__problem')?.textContent"))}`);
    // The page is a white ground with words: its middle column holds light and dark, which an empty canvas doesn't.
    const size = await until("the page's picture drawn in the small window", 30_000, async () => (await cdp.evaluate(s!, `(() => { const c = document.getElementById("picture"); if (c.width < 50 || c.height < 50) return null; const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let light = 0, dark = 0; for (let i = 0; i < d.length; i += 4) { if (d[i] > 230) light++; else if (d[i] < 90) dark++; } return light > 100 && dark > 5 ? c.width + "x" + c.height : null; })()`).catch(() => undefined)) as string | undefined ?? undefined);
    return { session: s!, size: size! };
  };
  const pressIn = async (s: string, selector: string) => { const c = await cdp.centerOf(s, selector) ?? fail(`no ${selector} in the small window`); await cdp.click(s, c.x, c.y); };
  const gone = (what: string) => until(what, 15_000, async () => ((await small()) === undefined ? true : undefined));
  const first = await float();
  await pressIn(first.session, "#back");
  await gone("the small window gone after a press on its picture");
  if ((await until("the panel back at the page", 15_000, async () => inPanel<boolean>("!!document.querySelector('.cl-panel__view[data-view=browser]:not([hidden])')"))) !== true) fail("the panel doesn't show the page after the press");
  const second = await float();
  await pressIn(second.session, "#close");
  await gone("the small window gone after its cross");
  await until("the sign ready again", 10_000, async () => inPanel<boolean>("!!document.querySelector('[data-panel-float]:not(:disabled):not([aria-pressed=true])')"));
  return `the page floated twice (${first.size}); a press on it led back to the panel, its cross ended it`;
}
