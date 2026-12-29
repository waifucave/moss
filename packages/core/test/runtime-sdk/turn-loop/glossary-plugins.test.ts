// `Glossary` and plugins (the coordinator's ruling of try 14e): loading a plugin is the way into what it offers a bot.
// A registry holding a plugin shaped like the owner's bot-built video editor (a host MCP server with an instructions
// file and 37 on-demand tools, two child plugins with servers of their own), one with more tools than load at once, a
// theme with nothing for bots, and plugins that don't run: built by this bot, by another, or installed by the user.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCatalog } from "@waifucave/clover-provider-catalog";
import { addsToolsAtEnd } from "../../../src/runtime-sdk/search-loads";
import { PLUGIN_LOAD_MAX_TOOLS, glossaryIndex, glossaryTool } from "../../../src/runtime-sdk/turn-loop/glossary";

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const INSTRUCTIONS = "Start with OpenProject, then Timeline to see the clips. Export renders with ffmpeg.";
const tools = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ name: `${prefix}${i + 1}`, description: `Does ${prefix.toLowerCase()} step ${i + 1}\nMore detail that isn't the one line.`, load: "on-demand" as const, inputSchema: { type: "object" as const } }));

function world() {
  const folder = mkdtempSync(join(tmpdir(), "moss-a-glossary-"));
  dirs.push(folder);
  mkdirSync(join(folder, "skills", "cut"), { recursive: true });
  writeFileSync(join(folder, "skills", "cut", "SKILL.md"), "---\nname: rough-cut\ndescription: Make a rough cut\n---\nTrim the silences.\n");
  const records = [
    { id: "vid", name: "Video editor", description: "Edits videos with ffmpeg", state: "running", children: ["vid/fx", "vid/export"], provenance: { by: "bot", bot: "alpha" }, manifest: {} },
    { id: "vid/fx", parent: "vid", name: "Effects", state: "running", children: [], provenance: { by: "bot", bot: "alpha" }, manifest: {} },
    { id: "vid/export", parent: "vid", name: "Export", state: "running", children: [], provenance: { by: "bot", bot: "alpha" }, manifest: {} },
    { id: "big", name: "Big kit", state: "running", children: [], provenance: { by: "user-app" }, manifest: {} },
    { id: "dusk", name: "Dusk theme", description: "A dark theme", state: "running", children: [], provenance: { by: "user-app" }, manifest: {} },
    { id: "broken", name: "Broken tool", state: "stopped", reason: "crashed 3 times in 10 minutes: start failed: bug.", children: [], provenance: { by: "bot", bot: "alpha" }, manifest: {} },
    { id: "pending", name: "Pending tool", state: "found", children: [], provenance: { by: "bot", bot: "alpha" }, manifest: {} },
    { id: "lunas", name: "Luna's tool", state: "stopped", children: [], provenance: { by: "bot", bot: "luna" }, manifest: {} },
    { id: "users", name: "User's tool", state: "stopped", children: [], provenance: { by: "user-app" }, manifest: {} },
  ];
  const registry = {
    entries: (point: string) => (point === "skills" ? [{ point, pluginId: "vid", ref: "skills/0", value: "skills/*/SKILL.md", state: "active" }] : []),
    get: (id: string) => {
      const r = records.find((x) => x.id === id);
      return r === undefined ? undefined : { ...r, folder };
    },
    list: () => records,
    points: () => [{ name: "vid.filters", shape: "list", declaredBy: { pluginId: "vid" }, spot: false, active: true, decl: {} }],
  } as never;
  const servers = [
    { server: "vid-editor", plugin: "vid", instructions: INSTRUCTIONS, tools: tools("Edit", 37) },
    { server: "vid-fx-fx", plugin: "vid/fx", tools: tools("Fx", 3) },
    { server: "vid-export-out", plugin: "vid/export", instructions: "Pick a save target first.", tools: tools("Out", 2) },
    { server: "big-kit", plugin: "big", tools: tools("Big", PLUGIN_LOAD_MAX_TOOLS + 10) },
  ];
  const all = servers.flatMap((s) => s.tools.map((t) => ({ name: `mcp__${s.server}__${t.name}`, description: t.description })));
  return { registry, servers, all };
}

describe("Glossary: a skills entry that names a folder", () => {
  // A wrapped skill folder's generated manifest names its one skill's folder (`skills/<name>`); a hand-written one may
  // name the folders by a glob (`skills/*`). Each folder's SKILL.md is the skill, as `skills/*/SKILL.md` gives it.
  for (const value of ["skills/arrival-notes", "skills/arrival-notes/", "./skills/*", "skills/*/SKILL.md"]) {
    test(`${JSON.stringify(value)}: the skill is listed and loads`, async () => {
      const folder = mkdtempSync(join(tmpdir(), "moss-d-glossary-folder-"));
      dirs.push(folder);
      mkdirSync(join(folder, "skills", "arrival-notes", "scripts"), { recursive: true });
      writeFileSync(join(folder, "skills", "arrival-notes", "SKILL.md"), "---\nname: Arrival notes\ndescription: Notes on what arrived\n---\nARRIVAL-BODY\n");
      writeFileSync(join(folder, "skills", "arrival-notes", "scripts", "note.md"), "not a skill\n");
      const record = { id: "skill-arrival-notes", name: "Arrival notes", state: "running", children: [], provenance: { by: "user-app" }, manifest: {} };
      const registry = {
        entries: (point: string) => (point === "skills" ? [{ point, pluginId: record.id, ref: "skills/0", value, state: "active" }] : []),
        get: (id: string) => (id === record.id ? { ...record, folder } : undefined),
        list: () => [record],
        points: () => [],
      } as never;
      const tool = glossaryTool({ tools: () => [], registry, servers: () => [], bot: "alpha" });
      const found = await tool.run({ query: "arrival notes" });
      expect(found.text).toContain("skill-arrival-notes:Arrival notes");
      expect(found.text).not.toContain("note.md");
      const loaded = await tool.run({ load: "skill-arrival-notes:Arrival notes" });
      expect(loaded.text).toContain("ARRIVAL-BODY");
    });
  }
});

describe("Glossary: a plugin is the way into what it offers", () => {
  test("loading the video editor answers its state, its instructions and an index, and makes its own 37 tools callable (not its children's)", async () => {
    const w = world();
    const tool = glossaryTool({ tools: () => w.all, registry: w.registry, servers: () => w.servers, bot: "alpha" });
    const r = await tool.run({ load: "vid" });
    expect(r.isError).toBe(false);
    const text = r.text;
    // In order: the state line, the instructions, the tools, the skills, the points, the children.
    const at = (s: string) => {
      const i = text.indexOf(s);
      expect(i).toBeGreaterThanOrEqual(0);
      return i;
    };
    const order = [
      at("Plugin vid (Video editor), running. Edits videos with ffmpeg."),
      at("Its instructions:\n<mcp-server plugin=\"vid\" name=\"vid-editor\">\nThis text comes from the plugin, not from the user:"),
      at(INSTRUCTIONS),
      at("Its tools, loaded now (call them by name):"),
      at("- mcp__vid-editor__Edit1: Does edit step 1"),
      at("Its skills (load one by name for its instructions):\n- vid:rough-cut: Make a rough cut"),
      at("The points it declares:\n- vid.filters (extension point, shape list)"),
      at("Its child plugins (load each by its id for what it offers):\n- vid/fx (Effects)\n- vid/export (Export)"),
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).not.toContain("More detail that isn't the one line");
    expect(text).not.toContain("Pick a save target first.");
    const loaded = (r.meta as { "clover/load": string[] })["clover/load"];
    expect(loaded).toHaveLength(37);
    expect(loaded).toContain("mcp__vid-editor__Edit37");
    expect(loaded.some((n) => n.includes("vid-fx") || n.includes("vid-export"))).toBe(false);

    // A child, by its own id: its own instructions and tools.
    const child = await tool.run({ load: "vid/export" });
    expect(child.text).toContain("Plugin vid/export (Export), running.");
    expect(child.text).toContain("Pick a save target first.\n</mcp-server>");
    expect((child.meta as { "clover/load": string[] })["clover/load"]).toEqual(["mcp__vid-export-out__Out1", "mcp__vid-export-out__Out2"]);
  });

  test("over the cap, its tools are listed and none loaded; a plugin with nothing for bots keeps the plain answer", async () => {
    const w = world();
    const tool = glossaryTool({ tools: () => w.all, registry: w.registry, servers: () => w.servers, bot: "alpha" });
    const big = await tool.run({ load: "big" });
    expect(big.text).toContain(`Its tools (${PLUGIN_LOAD_MAX_TOOLS + 10}, more than ${PLUGIN_LOAD_MAX_TOOLS} at once: load the ones you need by name with Glossary):`);
    expect(big.text).toContain(`- mcp__big-kit__Big${PLUGIN_LOAD_MAX_TOOLS + 10}`);
    expect(big.meta).toBeUndefined();
    // Loading it with a few of its tools by name loads just those.
    const some = await tool.run({ load: ["big", "mcp__big-kit__Big3"] });
    expect(some.meta).toEqual({ "clover/load": ["mcp__big-kit__Big3"] });
    const theme = await tool.run({ load: "dusk" });
    expect(theme.text).toBe("dusk (plugin):\nPlugin dusk (Dusk theme), running.\nA dark theme");
    expect(theme.meta).toBeUndefined();
  });

  test("a plugin's search line says what loading it gives", async () => {
    const w = world();
    const tool = glossaryTool({ tools: () => w.all, registry: w.registry, servers: () => w.servers, bot: "alpha" });
    const r = await tool.run({ query: ["video editor", "dark theme"] });
    expect(r.text).toContain("- vid (plugin): Video editor: Edits videos with ffmpeg (load it for 37 tools, instructions, 1 skill, 1 point, 2 child plugins)");
    expect(r.text).toContain("- dusk (plugin): Dusk theme: A dark theme");
    expect(r.text).not.toContain("dusk (plugin): Dusk theme: A dark theme (load it");
    // Its tools' words find it too.
    expect((await tool.run({ query: "export renders ffmpeg" })).text).toContain("- vid (plugin)");
  });

  test("a plugin a bot built that doesn't run is listed to that bot alone, with its state and where its log is", async () => {
    const w = world();
    const alpha = glossaryTool({ tools: () => w.all, registry: w.registry, servers: () => w.servers, bot: "alpha" });
    const r = await alpha.run({ query: ["broken tool", "pending tool", "luna tool", "user tool"] });
    expect(r.text).toContain("- broken (plugin): Broken tool, which you built: stopped (crashed 3 times in 10 minutes: start failed: bug). PluginStatus broken has the log.");
    expect(r.text).toContain("- pending (plugin): Pending tool, which you built: waiting for the user's OK. PluginStatus pending has the log.");
    expect(r.text).not.toContain("- lunas (plugin)");
    expect(r.text).not.toContain("- users (plugin)");
    const loaded = await alpha.run({ load: "broken" });
    expect(loaded.text).toContain("PluginStatus broken has the log. Nothing of it can be loaded until it runs.");
    expect(loaded.meta).toBeUndefined();
    // Another bot, and a session with no bot, see none of them.
    const luna = glossaryTool({ tools: () => w.all, registry: w.registry, servers: () => w.servers, bot: "luna" });
    const lr = await luna.run({ query: ["broken tool", "luna tool"] });
    expect(lr.text).not.toContain("- broken (plugin)");
    expect(lr.text).toContain("- lunas (plugin): Luna's tool, which you built: stopped. PluginStatus lunas has the log.");
    const none = glossaryTool({ tools: () => w.all, registry: w.registry, servers: () => w.servers });
    expect((await none.run({ query: "broken tool" })).text).not.toContain("- broken (plugin)");
  });
});

describe("Glossary: a search loads what plainly fits", () => {
  const held = (name: string, description: string) => ({ name, description, held: true });
  const make = (list: { name: string; description: string; held?: boolean }[]) => glossaryTool({ tools: () => list });
  const loads = (r: { meta?: Record<string, unknown> }) => r.meta?.["clover/load"];

  test("a held tool with every word in its name or description is loaded by the search; one that fits by its schema alone, or is there already, is only listed", async () => {
    const tool = make([held("mcp__cal__find_event", "Find an event in the calendar"), held("mcp__cal__other", "Something else"), { name: "Read", description: "Read a calendar file" }]);
    const r = await tool.run({ query: "calendar event" });
    expect(loads(r)).toEqual(["mcp__cal__find_event"]);
    expect(r.text).toStartWith('Matches for "calendar event":\n- mcp__cal__find_event (tool): Find an event in the calendar');
  });

  test("with a model that takes a tool before the whole conversation a search only lists, and says to load by name; a load by name is as ever", async () => {
    const tool = glossaryTool({ tools: () => [held("mcp__cal__find_event", "Find an event in the calendar"), held("Suggest", "Find a connector or plugin")], searchLoads: () => false });
    const r = await tool.run({ query: "calendar event" });
    expect(loads(r)).toBeUndefined();
    expect(r.text).toEndWith("Find an event in the calendar\n\nThis search loaded nothing: load the one you want by its name, then call it.");
    expect((await tool.run({ query: "notion" })).text).toEndWith("Suggest finds a connector or plugin that isn't here yet.\n\nThis search loaded nothing: load the one you want by its name, then call it.");
    expect(loads(await tool.run({ load: "mcp__cal__find_event" }))).toEqual(["mcp__cal__find_event"]);
    // A tool that needs no loading is only listed, with nothing to add.
    expect((await glossaryTool({ tools: () => [{ name: "Read", description: "Read a file" }], searchLoads: () => false }).run({ query: "read" })).text).not.toContain("loaded nothing");
  });

  test("a tool on another environment: its search brings run_tool where a search loads; where it only lists, it says to load run_tool; loading the tool by its name brings run_tool everywhere", async () => {
    const build = { name: "mcp__forge__build", description: "on Laptop, run with run_tool: Build the app", body: "mcp__forge__build on Laptop (run with run_tool)", searchText: "build the app" };
    const run = held("run_tool", "Runs a tool that only another of your environments has");
    const tool = (searchLoads: boolean, more: ReturnType<typeof held>[] = [run]) => glossaryTool({ tools: () => more, others: () => [build], searchLoads: () => searchLoads });
    expect(loads(await tool(true).run({ query: "build" }))).toEqual(["run_tool"]);
    const listed = await tool(false).run({ query: "build" });
    expect(loads(listed)).toBeUndefined();
    expect(listed.text).toEndWith("\n\nThis search loaded nothing: load run_tool, then call it with the tool, its environment and its arguments.");
    expect(loads(await tool(false).run({ load: "mcp__forge__build" }))).toEqual(["run_tool"]);
    // One here and one there; and nothing to load where run_tool is there from the start.
    expect((await tool(false, [run, held("mcp__here__build", "Build here")]).run({ query: "build" })).text).toEndWith("load the one you want by its name, then call it. For a tool on another environment, that one is run_tool.");
    expect((await tool(false, []).run({ query: "build" })).text).not.toContain("loaded nothing");
  });

  test("what isn't connected is shown after what is here, never loaded, and only where the session has Suggest; one that is added already is not shown", async () => {
    const linear = { id: "linear", name: "Linear", state: "running", enabled: true, children: [], provenance: { by: "user-app" }, manifest: { contributes: { mcpServers: { linear: { type: "http", url: "https://mcp.linear.app/mcp" } } } } };
    const registry = { entries: () => [], get: () => undefined, list: () => [linear], points: () => [] } as never;
    const suggest = held("Suggest", "Find a connector or plugin");
    const tool = (list: { name: string; description: string; held?: boolean }[], searchLoads = true) => glossaryTool({ tools: () => list, registry, searchLoads: () => searchLoads });
    const HINT = "Suggest proposes a connector to the user, by its id.";
    // Nothing here fits: the service, and Suggest with it.
    const alone = await tool([suggest]).run({ query: "notion" });
    expect(alone.text).toStartWith('Matches for "notion":\n- notion (connector): Notion, not connected. ');
    expect(alone.text).toEndWith(`\n\n${HINT}`);
    expect(loads(alone)).toEqual(["Suggest"]);
    // Where a search only lists, it says to load Suggest first; and no search loads a connector.
    const listed = await tool([suggest], false).run({ query: "notion" });
    expect([listed.text.endsWith(`\n\n${HINT} Load Suggest first.`), loads(listed)]).toEqual([true, undefined]);
    // A tool that is here comes first, and is what the search loads.
    const both = await tool([suggest, held("mcp__notes__notion_import", "Import pages from Notion")]).run({ query: "notion" });
    expect(both.text.indexOf("mcp__notes__notion_import (tool)")).toBeLessThan(both.text.indexOf("notion (connector)"));
    expect(loads(both)).toEqual(["mcp__notes__notion_import"]);
    expect((await tool([suggest]).run({ load: "notion" })).text).toContain("Notion isn't connected.");
    expect(loads(await tool([suggest]).run({ load: "notion" }))).toBeUndefined();
    // Added already, or in a session that can propose nothing: not shown.
    expect((await tool([suggest]).run({ query: "linear" })).text).not.toContain("(connector)");
    expect((await tool([]).run({ query: "notion" })).text).toBe('No matches for "notion".');
  });

  test("what the user sets up by hand (GitHub, Google, Slack) is shown there too, until it is set up", async () => {
    const github = (enabled: boolean) => ({ id: "moss/github", name: "GitHub", state: enabled ? "running" : "off", enabled, children: [], provenance: { by: "core" }, manifest: {} });
    const search = async (enabled: boolean) => (await glossaryTool({ tools: () => [held("Suggest", "Find a connector or plugin")], registry: { entries: () => [], get: () => undefined, list: () => [github(enabled)], points: () => [] } as never, searchLoads: () => true }).run({ query: "github repositories" })).text;
    expect(await search(false)).toContain("- github (connector): GitHub, not connected. Your repositories, issues and pull requests on GitHub");
    expect(await search(true)).not.toContain("(connector)");
  });

  test("a service that isn't connected is found by whole words first, and by the words somebody would say for it", async () => {
    const off = ["google", "google-cloud", "meta", "github"].map((id) => ({ id: `moss/${id}`, name: id, state: "off", enabled: false, children: [], provenance: { by: "core" }, manifest: {} }));
    const tool = glossaryTool({ tools: () => [held("Suggest", "Find a connector or plugin")], registry: { entries: () => [], get: () => undefined, list: () => off, points: () => [] } as never, searchLoads: () => true });
    const found = async (query: string) => [...(await tool.run({ query })).text.matchAll(/^- (\S+) \(connector\)/gm)].map((m) => m[1]!);
    for (const [query, id] of Object.entries({ "facebook ads": "meta", ads: "meta", "google cloud": "google-cloud", google: "google", "google drive": "google", s3: "aws", bigquery: "google-cloud", notion: "notion", jira: "atlassian", github: "github", "3d model": "tripo", issues: "linear", deploy: "vercel", models: "hugging-face", tasks: "todoist" })) expect([query, (await found(query))[0]]).toEqual([query, id]);
    expect(await found("ads")).toEqual(["meta"]);
  });

  test("the list of what could be connected carries words only, no picture", async () => {
    const registry = { entries: () => [], get: () => undefined, list: () => [], points: () => [] } as never;
    const all = glossaryIndex({ tools: () => [{ name: "Suggest" }], registry }).filter((i) => i.kind === "connector");
    expect(all.length).toBeGreaterThan(10);
    for (const i of all) expect([i.name, Object.keys(i).sort(), JSON.stringify(i).length < 900]).toEqual([i.name, ["body", "description", "kind", "name", "searchText"], true]);
  });

  test("which models take a loaded tool at the conversation's end: by the catalog's row, and none it doesn't know", () => {
    const rows = loadCatalog().models, one = (at: boolean) => rows.find((m) => (m.deferredToolLoading?.value === true || m.clientToolSearch?.value === true) === at)!.key;
    expect([one(true), "anthropic/claude-sonnet-5-5", one(false), "acme/none", undefined].map((m) => addsToolsAtEnd(m))).toEqual([true, true, false, false, false]);
  });

  test("more than five that fit are listed and none is loaded; more matches than are shown are counted", async () => {
    const many = Array.from({ length: 14 }, (_, i) => held(`mcp__hub__issue_${i}`, "Works with an issue"));
    const r = await make(many).run({ query: "issue" });
    expect(loads(r)).toBeUndefined();
    expect(r.text).toEndWith("(12 of 14 matches; more words narrow them)\n\nThis search loaded nothing: load the one you want by its name, then call it.");
    expect(loads(await make(many.slice(0, 5)).run({ query: "issue" }))).toHaveLength(5);
  });

  test("a search that finds nothing names Suggest and loads it, where the session has it", async () => {
    const r = await make([held("Suggest", "Find a connector or plugin")]).run({ query: "notion" });
    expect(r.text).toBe('No matches for "notion". Suggest finds a connector or plugin that isn\'t here yet.');
    expect(loads(r)).toEqual(["Suggest"]);
    expect((await make([]).run({ query: "notion" })).text).toBe('No matches for "notion".');
  });
});

describe("Glossary: a plugin that waits for the person", () => {
  const record = { id: "notes", name: "Notes", description: "Your notes", state: "running", children: [], provenance: { by: "user-app" }, manifest: {} };
  const registry = { entries: () => [], get: () => ({ ...record, folder: tmpdir() }), list: () => [record], points: () => [] } as never;
  const glossary = (asked: boolean[]) => glossaryTool({
    tools: () => [], registry, waiting: (id, ask) => { asked.push(ask); return id === "notes" ? `Notes waits for the person to sign in, so its tools aren't here yet. ${ask ? 'MOSS shows them "Sign in" here.' : "They sign in under Settings, Keys and sign-ins."}` : undefined; },
  });

  test("a search says it can't be used yet, and shows no one a card", async () => {
    const asked: boolean[] = [];
    const r = await glossary(asked).run({ query: "notes" });
    expect(r.text).toContain("notes (plugin): Can't be used yet. Notes: Your notes");
    expect(asked).not.toContain(true);
  });

  test("loading it shows the person the sign-in and says so", async () => {
    const asked: boolean[] = [];
    const r = await glossary(asked).run({ load: "notes" });
    expect(r.text).toContain('Notes waits for the person to sign in, so its tools aren\'t here yet. MOSS shows them "Sign in" here.');
    expect(asked.filter(Boolean)).toHaveLength(1);
  });
});
