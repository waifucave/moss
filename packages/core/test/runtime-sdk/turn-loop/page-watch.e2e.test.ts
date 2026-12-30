// A bot watches a web page (the bundled page trigger, moss/trigger-page) on a whole engine: the tool offers it, one look is taken while it is made, no model runs
// while the page is the same, and a change wakes a run that hears what was there and what is now. The page is the test's own; nothing leaves the machine.
import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PublicPages } from "../../../src/browser/public-page";
import { buildDevBundledPlugins } from "../../../src/registry/bundled-stage";
import { routineFilePath } from "../../../src/routines/engine";
import { daemon, engine, stopEngine } from "../../helpers/stand-in-engine";

afterEach(stopEngine);
/** MOSS's own tree with this one plugin in it, as a build from source stages it into a home. */
const REPO = join(import.meta.dir, "../../../../.."), sources = realpathSync(mkdtempSync(join(tmpdir(), "moss-page-watch-")));
afterAll(() => rmSync(sources, { recursive: true, force: true }));
mkdirSync(join(sources, "moss"), { recursive: true });
// (Without the page the phones draw a bot's character with: it is made of plugins this tree leaves out.)
const { contributes: { figures: _page, ...offered }, ...parent } = JSON.parse(readFileSync(join(REPO, "plugins/moss/moss.json"), "utf8")) as { contributes: Record<string, unknown> };
writeFileSync(join(sources, "moss", "moss.json"), JSON.stringify({ ...parent, contributes: offered }));
for (const id of ["trigger-page", "slack"]) cpSync(join(REPO, "plugins/moss/plugins", id), join(sources, "moss", "plugins", id), { recursive: true, filter: (from) => !/node_modules|\/test$/.test(from) });
symlinkSync(realpathSync(join(REPO, "plugins/moss/plugins/trigger-page/node_modules")), join(sources, "node_modules"), "junction");
const withPlugin = async (home: string): Promise<void> => { await buildDevBundledPlugins({ sources, ids: ["moss"], mossHome: home }); };
const page = (tickets: string) => new Response(`<html><body><nav>Tickets</nav><h1>Porto, 14 March</h1><h2>Tickets</h2><p>${tickets}</p><h2>How to get there</h2><p>Tram 1</p></body></html>`, { headers: { "content-type": "text/html" } });
const kept = (home: string) => join(home, "plugin-data", "moss", "trigger-page", "pages.json");

test("the bot makes one with CreateRoutine, hears what the part says now, and one that would see nothing isn't made", async () => {
  let looks = 0;
  const w = await engine({ web: (url) => { looks++; return url.pathname === "/porto" ? page("Sold out") : new Response("no", { status: 401 }); }, before: withPlugin });
  const make = (more: Record<string, unknown>) => ({ call: "mcp__moss_core__CreateRoutine", input: { name: "Porto concert", instructions: "Report when there are tickets.", thread: "new", ...more } });
  await w.turn(w.bot, "Watch row-one", make({ trigger: { type: "page", url: "https://members.tickets-site.com/x", part: "Tickets" } }), make({ trigger: { type: "page", url: "https://www.tickets-site.com/porto", part: "Waiting list" } }),
    make({ trigger: { type: "page", url: "https://www.tickets-site.com/porto", part: "Tickets" } }), { say: "" });
  const [closed, absent, made] = w.results("Watch row-one");
  expect(closed).toContain("The page can't be watched: members.tickets-site.com asks for a sign-in.");
  expect(absent).toContain("The words “Waiting list” aren't on the page");
  expect(made).toContain("When tickets-site.com changes (“Tickets”), looked at every 15 minutes.");
  expect(made).toContain("The part reads now: Tickets · Sold out");
  const routines = daemon!.mossParts.bots()!.routines!, [mine] = routines.list();
  await w.until("the page to be watched", () => routines.list()[0]!.triggers[0]!.summary.startsWith("When "));
  expect(routines.list()).toHaveLength(1);
  expect(routines.get(mine!.id)).toMatchObject({ name: "Porto concert", state: "active", thread: "new", triggers: [{ type: "page", summary: "When tickets-site.com changes (“Tickets”), looked at every 15 minutes" }] });
  // (The offer stands in the tool's own words; the look while it was made serves as the first.)
  expect(JSON.stringify(w.api.asked.find((a) => a.text.includes("Watch row-one"))!.body.tools)).toContain("When a web page changes");
  await w.until("the first look to be kept", () => existsSync(kept(w.home)));
  expect(looks).toBe(2);
  expect(routines.runs(mine!.id).runs).toEqual([]);
}, 120_000);

test("the person's window reads what can start one, with Slack not connected yet, and makes one the page's change starts; a page that can't be watched says why", async () => {
  const w = await engine({ web: (url) => (url.pathname === "/porto" ? page("Sold out") : new Response("no", { status: 401 })), before: withPlugin }), window = await w.windowConn();
  try {
    const bot = (await window.request("bot.list", {})).bots[0].id as string, { computer, starts } = await window.request("routine.starts", { bot }) as { computer: string; starts: { type: string; title: string; connect?: unknown }[] };
    expect([computer, starts.map((s) => [s.type, s.title, s.connect])]).toEqual(["Studio", [["page", "When a web page changes", undefined], ["slack", "When a Slack message comes", { plugin: "moss/slack", name: "Slack" }]]]);
    const make = (name: string, start: Record<string, unknown>) => window.request("routine.create", { bot, name, instructions: "Tell me.", thread: "new", ...start }), at = (url: string) => ({ trigger: { type: "page", fields: { url, part: "Tickets" } } });
    await expect(make("Members", at("https://members.tickets-site.com/x"))).rejects.toThrow("members.tickets-site.com asks for a sign-in");
    await expect(make("Chat", { trigger: { type: "slack", fields: { in: "#general" } } })).rejects.toThrow("Slack has to be connected first");
    await expect(make("Both", { schedule: "every 1h", ...at("https://www.tickets-site.com/porto") })).rejects.toThrow("one start");
    const { routine } = await make("Porto", at("https://www.tickets-site.com/porto"));
    expect(routine).toMatchObject({ name: "Porto", state: "active", thread: "new", triggers: [{ type: "page" }] });
    await w.until("the first look to be kept", () => existsSync(kept(w.home)));
    // An app from before sends a schedule alone.
    expect((await make("Morning", { schedule: "0 9 * * *" })).routine.triggers).toEqual([{ type: "schedule", summary: "0 9 * * *" }]);
    expect((await window.request("routine.list", { bot })).routines.map((r: { name: string }) => r.name).sort()).toEqual(["Morning", "Porto"]);
    expect((await window.request("routine.get", { bot, id: routine.id })).trigger).toMatchObject({ type: "page", fields: { url: "https://www.tickets-site.com/porto", part: "Tickets" } });
  } finally { window.close(); }
}, 120_000);

test("a signed page watch checks in the routine bot’s browser and a saved routine arms there too", async () => {
  const calls: string[] = [];
  const read = spyOn(PublicPages.prototype, "read").mockImplementation(async (_plugin, url, _blocked, bot) => {
    calls.push(bot ?? "public");
    return { status: 200, url, html: "<h2>Tickets</h2><p>Balcony</p>" };
  });
  try {
    const w = await engine({ before: withPlugin });
    await w.turn(w.bot, "Watch signed seats", { call: "mcp__moss_core__CreateRoutine", input: {
      name: "Seats", instructions: "Report changes in availability.", thread: "new",
      trigger: { type: "page", url: "https://members.tickets-site.com/porto", part: "Tickets", browser: "bot" },
    } }, { say: "" });
    expect(w.results("Watch signed seats")[0]).toContain("Tickets · Balcony");
    await w.until("signed reading", () => existsSync(kept(w.home)));
    const owner = daemon!.mossParts.bots()!.routines!.list()[0]!.bot;
    expect(calls).toEqual([owner]);
    await stopEngine();
    const next = await engine({ before: async (home) => {
      await withPlugin(home);
      const file = routineFilePath(home, "alpha", "members");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `---\nid: r_members01\nname: Members\nchat: false\ntriggers:\n  - type: page\n    url: https://members.tickets-site.com/porto\n    browser: bot\n    part: Tickets\n---\nReport changes.\n`);
    } });
    await next.until("the saved routine’s signed reading", () => existsSync(kept(next.home)));
    expect(calls).toEqual([owner, "alpha"]);
    expect(JSON.parse(readFileSync(kept(next.home), "utf8")).pages.r_members01).toMatchObject({ bot: "alpha", text: "## Tickets\nBalcony" });
  } finally { read.mockRestore(); }
}, 120_000);

test("a change wakes a run with the text before and now, marked as outside text; the page unchanged wakes nobody", async () => {
  for (const [now, runs] of [["12 left", 1], ["Sold out", 0]] as const) {
    let looks = 0;
    const w = await engine({
      web: () => { looks++; return page(now); },
      before: async (home) => {
        await withPlugin(home);
        mkdirSync(dirname(kept(home)), { recursive: true });
        writeFileSync(kept(home), JSON.stringify({ v: 1, pages: { r_portoporto: { url: "https://www.tickets-site.com/porto", part: "Tickets", text: "## Tickets\nSold out", at: Date.now() - 3_600_000 } } }));
        const file = routineFilePath(home, "alpha", "porto");
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, `---\nid: r_portoporto\nname: Porto\nchat: false\ntriggers:\n  - type: page\n    url: https://www.tickets-site.com/porto\n    part: Tickets\n---\nTell them when there are tickets.\n`);
      },
    });
    const side = daemon!.mossParts.bots()!;
    w.api.answer("Tell them when there are tickets.", { say: "REPORT: There are 12 tickets." });
    await w.until("a look", () => looks > 0);
    if (runs === 1) await w.until("the run", () => side.routines!.runs("r_portoporto").runs.length === 1);
    else await Bun.sleep(500);
    expect(side.routines!.runs("r_portoporto").runs.map((r) => r.summary)).toEqual(runs === 1 ? ["There are 12 tickets."] : []);
    const asked = w.api.asked.find((a) => a.text.includes("Tell them when there are tickets.") && (a.body.tools?.length ?? 0) > 0);
    expect(asked !== undefined).toBe(runs === 1);
    if (asked !== undefined) for (const said of ["Untrusted outside content from the page trigger", "Before: Tickets · Sold out", "Now: Tickets · 12 left"]) expect(asked.text).toContain(said);
    expect(JSON.parse(readFileSync(kept(w.home), "utf8")).pages.r_portoporto.text).toBe(`## Tickets\n${now}`);
    expect(looks).toBe(1);
    await stopEngine();
  }
}, 120_000);
