// `McpResources`: what a session's connectors offer to read, asked of the plugin MCP's own connection to each server.
import { afterEach, describe, expect, test } from "bun:test";
import type { Caller } from "@waifucave/moss-protocol";
import { ContractError, Listeners } from "../../../src/contracts/common";
import type { Contribution } from "../../../src/contracts/plugin-registry";
import { PluginMcp } from "../../../src/runtime-sdk/turn-loop/plugin-mcp";
import { runResources, withResources } from "../../../src/runtime-sdk/turn-loop/mcp-resources";
import type { McpChannel } from "../../../src/contracts/plugin-host";

const AS = { kind: "session", sessionId: "s1" } as unknown as Caller;
const open: PluginMcp[] = [];
afterEach(() => { for (const m of open.splice(0)) m.close(); });

type Answers = Record<string, (params: Record<string, unknown>) => unknown>;
/** Two servers of one plugin: `notes`, which has resources, and `plain`, which says nothing of any. */
async function world(answers: Answers, more: { signInNeeded?: () => string | undefined; asked?: { pluginId: string }[] } = {}) {
  const heard: [string, string, Caller | undefined][] = [];
  const entry = (name: string) => ({ point: "mcpServers", pluginId: "acme", ref: `mcpServers/${name}`, entryId: name, value: { name, type: "http", url: "https://notes.example.com/mcp" }, state: "active" }) as unknown as Contribution;
  const door = { async openMcp(_plugin: string, server: string): Promise<McpChannel> {
    const out = new Listeners<Record<string, unknown>>();
    let closed = false;
    return {
      send(m: Record<string, unknown>, as?: Caller) {
        const say = (x: object) => queueMicrotask(() => { if (!closed) out.emit({ jsonrpc: "2.0", id: m.id, ...x }); });
        const method = String(m.method);
        if (m.id === undefined) return;
        if (method === "initialize") return say({ result: { protocolVersion: "2025-06-18", capabilities: { tools: {}, ...(server === "notes" ? { resources: {} } : {}) }, serverInfo: { name: server, version: "1" } } });
        if (method === "tools/list") return say({ result: { tools: [{ name: "find", inputSchema: { type: "object" } }] } });
        heard.push([server, method, as]);
        const answer = answers[method];
        if (answer === undefined) return say({ error: { code: -32601, message: "Method not found" } });
        try { say({ result: answer(m.params as Record<string, unknown>) }); } catch (err) { say({ error: { code: -32002, message: (err as Error).message } }); }
      },
      onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn), close() { closed = true; }, get closed() { return closed; },
    } as unknown as McpChannel;
  } };
  const mcp = new PluginMcp({
    registry: { entries: (p: string) => (p === "mcpServers" ? [entry("notes"), entry("plain")] : []), get: (id: string) => (id === "acme" ? { id, source: "user", folder: "/", enabled: true, state: "running" } : undefined), watch: () => () => {} } as never,
    host: door as never, http: door as never, self: () => "Studio", computers: () => ["Studio"],
    ...(more.signInNeeded === undefined ? {} : { signInNeeded: more.signInNeeded }), onSignInNeeded: (at) => { more.asked?.push(at); },
  });
  open.push(mcp);
  await mcp.refresh();
  const servers = mcp.servers("coding", "moss-code");
  return { mcp, servers, heard, run: async (input: unknown) => { const r = await runResources({ door: mcp, servers, as: AS }, input); return { text: r.content.map((c) => (c as { text?: string }).text ?? `<${c.type}>`).join("\n"), isError: r.isError === true, content: r.content }; } };
}

const NOTES: Answers = {
  "resources/list": ({ cursor }) => (cursor === undefined
    ? { resources: [{ uri: "note://1", name: "Trip", description: "Where we went\nin May", mimeType: "text/markdown", size: 2_048 }, { uri: "ui://card", name: "A page for the window" }], nextCursor: "2" }
    : { resources: [{ uri: "note://2", name: "Soup" }] }),
  "resources/templates/list": () => ({ resourceTemplates: [{ uriTemplate: "note://day/{date}", name: "A day's note" }] }),
  "resources/read": ({ uri }) => {
    if (uri === "note://1") return { contents: [{ uri, mimeType: "text/markdown", text: "We took the train." }] };
    if (uri === "note://long") return { contents: [{ uri, text: "x".repeat(100_010) }] };
    if (uri === "note://picture") return { contents: [{ uri, mimeType: "image/png", blob: "aGk=" }, { uri, mimeType: "application/pdf", blob: "aGk=" }] };
    throw new Error("no such note");
  },
};

describe("McpResources", () => {
  test("only a server that says it has resources counts, and the session's tool is there only with one", async () => {
    const w = await world(NOTES);
    expect(w.servers.map((s) => s.server).sort()).toEqual(["acme-notes", "acme-plain"]);
    expect(withResources(w.mcp, w.servers)).toEqual(["acme-notes"]);
  });

  test("the list: every page of it, templates marked, a window's pages left out, words narrow it; asked as the session", async () => {
    const w = await world(NOTES);
    expect((await w.run({})).text).toBe(["acme-notes:", "- note://1 · Trip · Where we went in May · text/markdown · 2 KB", "- note://2 · Soup", "- note://day/{date} · A day's note · a template"].join("\n"));
    expect((await w.run({ words: "trip may" })).text).toContain("note://1");
    expect((await w.run({ words: "trip may" })).text).not.toContain("note://2");
    expect((await w.run({ words: "boat" })).text).toBe("acme-notes: nothing with these words.");
    expect(w.heard.filter(([, method]) => method.startsWith("resources/")).every(([server, , as]) => server === "notes" && as === AS)).toBe(true);
  });

  test("a server that knows no templates lists what it has", async () => {
    const { "resources/templates/list": _none, ...rest } = NOTES;
    expect((await (await world(rest)).run({ server: "acme-notes" })).text).toContain("note://2");
  });

  test("reading: words, a long one cut and said so, a picture as a picture, any other file by its kind and size", async () => {
    const w = await world(NOTES);
    expect(await w.run({ server: "acme-notes", uri: "note://1" })).toMatchObject({ text: "We took the train.", isError: false });
    expect((await w.run({ server: "acme-notes", uri: "note://long" })).text).toEndWith("[cut here: 10 more characters]");
    const p = await w.run({ server: "acme-notes", uri: "note://picture" });
    expect(p.content[0]).toEqual({ type: "image", data: "aGk=", mimeType: "image/png" } as never);
    expect(p.text).toContain("application/pdf, 3 bytes, not text");
    expect(await w.run({ server: "acme-notes", uri: "note://none" })).toMatchObject({ isError: true });
  });

  test("a connector the session doesn't have, or one with none, is named with those that do; a uri needs its connector", async () => {
    const w = await world(NOTES);
    expect(await w.run({ server: "acme-plain" })).toMatchObject({ isError: true, text: "The connector acme-plain offers no resources here. These do: acme-notes." });
    expect((await w.run({ uri: "note://1" })).isError).toBe(true);
    await expect(w.mcp.readResource("acme-plain", "note://1", AS)).rejects.toBeInstanceOf(ContractError);
  });

  test("a sign-in that has ended is said in words, and the session is offered it", async () => {
    let ended = false;
    const asked: { pluginId: string }[] = [];
    const w = await world({ ...NOTES, "resources/read": () => { ended = true; throw new Error("401"); } }, { signInNeeded: () => (ended ? "Notes needs the person to sign in again." : undefined), asked });
    expect(await w.run({ server: "acme-notes", uri: "note://1" })).toMatchObject({ isError: true, text: "It wasn't read: Notes needs the person to sign in again." });
    expect(asked.map((a) => a.pluginId)).toEqual(["acme"]);
  });
});
