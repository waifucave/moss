// The editors a bot isn't given with every message, from their own manifests and tools: the prompt names each in one line, a load brings all its tools and
// how to use them, and that text comes once in a conversation. The files form's reading, too.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TOOLS as CREATIVE } from "../../../../../plugins/creative/host/tools";
import { TOOLS as MEDIA } from "../../../../../plugins/media/host/tools";
import { TOOLS as OFFICE } from "../../../../../plugins/office/host/tools";
import { TOOLS as WHITEBOARD } from "../../../../../plugins/whiteboard/host/tools";
import { FileFormStream, filesInWords, takeFileForms } from "../../../src/bots/file-forms";
import type { PluginRegistry } from "../../../src/contracts/plugin-registry";
import { glossaryTool, RUNTIME_LOAD_KEY, stillAfterWait } from "../../../src/runtime-sdk/turn-loop/glossary";
import { PLUGIN_TEXT_RULE, pluginLine, textInPrompt, textsWithLoad } from "../../../src/runtime-sdk/turn-loop/plugin-texts";
import { mcpBlock } from "../../../src/runtime-sdk/turn-loop/prompt";
import type { BotMcpServer } from "../../../src/runtime-sdk/turn-loop/servers";

const PLUGINS = join(import.meta.dir, "..", "..", "..", "..", "..", "plugins");
const EDITORS = [["office", OFFICE], ["creative", CREATIVE], ["media", MEDIA], ["whiteboard", WHITEBOARD]] as const;
const manifestOf = (id: string) => JSON.parse(readFileSync(join(PLUGINS, id, "moss.json"), "utf8")) as { name: string; description: string; contributes: { mcpServers: Record<string, { tools: Record<string, string> }> } };
const servers: BotMcpServer[] = EDITORS.map(([id, tools]) => ({
  server: id, plugin: id, instructions: readFileSync(join(PLUGINS, id, "host", "instructions.md"), "utf8"),
  tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema as { type: "object" }, load: "on-demand" as const })),
}));
const registry = {
  entries: () => [], points: () => [], get: (id: string) => ({ manifest: manifestOf(id) }),
  list: () => EDITORS.map(([id]) => ({ id, name: manifestOf(id).name, state: "running", manifest: manifestOf(id) })),
} as unknown as Pick<PluginRegistry, "entries" | "get" | "list" | "points">;
const glossary = (told = new Set<string>()) => glossaryTool({
  tools: () => servers.flatMap((s) => s.tools.map((t) => ({ ...t, name: `mcp__${s.server}__${t.name}` }))), registry, servers: () => servers, told: (change) => change(told),
});
const loads = (r: { meta?: Record<string, unknown> }) => (r.meta?.[RUNTIME_LOAD_KEY] ?? []) as string[];

describe("the editors, on demand", () => {
  test("their manifests ask for no tool to be loaded always", () => {
    for (const [id] of EDITORS) expect(Object.values(manifestOf(id).contributes.mcpServers[id]!.tools)).toEqual(["on-demand"]);
  });

  test("the prompt has one short line of each, and none of their texts", () => {
    const block = mcpBlock(servers.map((s) => ({ plugin: s.plugin, server: s.server, instructions: s.instructions!, ...(textInPrompt(s) ? {} : { unloaded: true as const, about: pluginLine(manifestOf(s.plugin).description) }) })));
    expect(block).toContain("load it by its name with Glossary");
    expect(block).toContain("- office: Documents, Sheets and Slides panels beside a session");
    expect(block).not.toContain("OfficeStatus");
    expect(block).toContain("- whiteboard: Draw whiteboards and diagrams");
    expect(block).not.toContain("DataPageEdit");
    expect(block.length).toBeLessThan(1_200);
  });

  test("a bot loads both editors by the plugin's name, including their instructions without a panel", async () => {
    const loaded = await glossary().run({ load: "whiteboard" });
    expect(loads(loaded)).toEqual(WHITEBOARD.map(t => `mcp__whiteboard__${t.name}`));
    expect(loaded.text).toContain("WhiteboardRead");
    expect(loaded.text).toContain("DataPageEdit");
    expect(loaded.text).toContain("without a window");
  });

  test("\"make me a slide deck\": the office tools come with one load by name, and a search for it names them first", async () => {
    const loaded = await glossary().run({ load: "office" });
    expect(loads(loaded)).toEqual(OFFICE.map((t) => `mcp__office__${t.name}`));
    expect(loaded.text).toContain(PLUGIN_TEXT_RULE);
    expect(loaded.text).toContain("Start with `OfficeStatus`");
    for (const query of ["slide deck", "make me a slide deck", "presentation"]) {
      const text = (await glossary().run({ query })).text;
      const first = text.split("\n")[1]!;
      expect([query, /office/i.test(first)]).toEqual([query, true]);
    }
  });

  test("a plugin's text comes with the first load of one of its tools, once, and again after the conversation was compacted", async () => {
    const told = new Set<string>();
    const g = glossary(told);
    expect((await g.run({ load: "mcp__office__OfficeOpen" })).text).toContain("Start with `OfficeStatus`");
    expect((await g.run({ load: "mcp__office__OfficeSave" })).text).not.toContain("Start with `OfficeStatus`");
    expect((await g.run({ query: "slides" })).text).not.toContain("Start with `OfficeStatus`");
    told.clear();
    expect(textsWithLoad(servers, (server) => server === "office", told)).toHaveLength(1);
    expect(textsWithLoad(servers, (server) => server === "office", told)).toEqual([]);
  });

  test("a plugin that is still starting is waited for a moment, and named when it hasn't listed its tools yet", async () => {
    let waits = 0;
    const plugin = (listsAfter: number) => ({ stillStarting: () => (waits < listsAfter ? [{ id: "office", name: "Office" }, { id: "other", name: "Not hers" }] : []), settled: async () => { waits += 1; } });
    const mine = (id: string) => id === "office";
    expect(await stillAfterWait(plugin(1), mine)).toEqual([]);
    expect(waits).toBe(1);
    expect(await stillAfterWait(plugin(1), mine)).toEqual([]); // nothing is starting: no wait
    expect(waits).toBe(1);
    const still = await stillAfterWait(plugin(9), mine);
    expect(still).toEqual([{ id: "office", name: "Office" }]);
    const none = { ...registry, list: () => [] } as unknown as typeof registry;
    const g = glossaryTool({ tools: () => [], registry: none, servers: () => [], starting: async () => still });
    const said = (await g.run({ query: "slides", load: "office" })).text;
    expect(said).toContain("Still starting: Office (office). What it brings isn't listed yet: ask again in a moment.");
    expect(said).not.toContain("nothing by that name");
  });

  test("a server with a tool that is always loaded has its text in the prompt, never with a load", () => {
    const web = { server: "web", plugin: "moss/web", instructions: "Search first.", tools: [{ name: "WebSearch", load: "preload" as const }, { name: "Other" }] };
    expect(textInPrompt(web)).toBe(true);
    expect(textsWithLoad([web], () => true, new Set())).toEqual([]);
    expect(mcpBlock([web])).toContain("Search first.");
  });
});

describe("files named in a message", () => {
  const block = (o: unknown) => `\`\`\`moss-bot\n${JSON.stringify(o)}\n\`\`\``;
  test("are taken out of it, one or several, with the title; other forms stay", () => {
    const choices = block({ type: "choices", items: ["A", "B"] });
    expect(takeFileForms(`Done.\n\n${block({ type: "files", items: ["/a.pdf", { path: "~/b.png" }, "/a.pdf"], title: " Both " })}\n\n${choices}`))
      .toEqual({ text: `Done.\n\n${choices}`, forms: [{ files: ["/a.pdf", "~/b.png"], title: "Both" }] });
    expect(takeFileForms(block({ type: "file", path: "/a.pdf" }))).toEqual({ text: "", forms: [{ files: ["/a.pdf"] }] });
    expect(takeFileForms(choices)).toBeUndefined();
    expect(takeFileForms("```moss-bot\n{\"type\":\"files\",\"items\":[\"C:\\Users\"]}\n```")).toEqual({ text: "", forms: [{ files: [] }] });
    expect(filesInWords(`Done.\n\n${block({ type: "files", items: ["/a.pdf"] })}`)).toBe("Done.\n\nFiles: /a.pdf");
  });

  test("never show while the message is being written; everything else does", () => {
    const text = `One \`code\`.\n\n${block({ type: "files", items: ["/a.pdf"] })}\nTwo.\n\n${block({ type: "choices", items: ["A"] })}\n\`\`\`js\n1\n\`\`\`\n`;
    for (const size of [1, 3, 11, 400]) {
      const s = new FileFormStream();
      let shown = "";
      for (let i = 0; i < text.length; i += size) shown += s.next(text.slice(i, i + size));
      expect(shown).toBe(text.replace(`${block({ type: "files", items: ["/a.pdf"] })}\n`, ""));
    }
  });
});
