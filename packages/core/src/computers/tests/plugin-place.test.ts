// From where a plugin's servers are used (`plugin-place.ts`): the person's choice, then what the plugin says, then what is known of a program.
import { expect, test } from "bun:test";
import { KNOWN_HOME, knownPlace, placeOf, placeShown } from "../plugin-place";
import { pluginPlace, ranElsewhereLine } from "../../tree/route";

const stdio = (command: string, ...args: string[]) => ({ type: "stdio", command, args });
const registry = (records: Record<string, { placeChoice?: "home" | "attached"; manifest?: Record<string, unknown>; children?: string[] }>) => ({ get: (id: string) => (records[id] === undefined ? undefined : { id, children: [], ...records[id] }) as never });

test("the person's choice comes before the server's word, that before the plugin's, that before the list; without any it follows the attachment", () => {
  const server = stdio("npx", "-y", "@modelcontextprotocol/server-memory");
  expect(placeOf(registry({ a: {} }), "a", stdio("npx", "some-server"))).toBe("attached");
  expect(placeOf(registry({ a: {} }), "a", server)).toBe("home");
  expect(placeOf(registry({ a: { manifest: { place: "attached" } } }), "a", server)).toBe("attached");
  expect(placeOf(registry({ a: { manifest: { place: "attached" } } }), "a", { ...server, place: "home" })).toBe("home");
  expect(placeOf(registry({ a: { placeChoice: "attached", manifest: { place: "home" } } }), "a", { ...server, place: "home" })).toBe("attached");
  // A child takes its tree's.
  expect(placeOf(registry({ a: { manifest: { place: "home" } }, "a/b": {} }), "a/b", stdio("x"))).toBe("home");
  expect(placeOf(registry({ a: { placeChoice: "home" }, "a/b": { manifest: { place: "attached" } } }), "a/b", stdio("x"))).toBe("home");
});

test("the known programs, however they are started, and each with where that is read", () => {
  for (const s of [
    stdio("npx", "-y", "@modelcontextprotocol/server-memory@2025.8.4"), stdio("uvx", "basic-memory", "mcp"), stdio("/usr/local/bin/basic-memory", "mcp"), stdio("bunx", "claude-peers"),
    stdio("uv", "--directory", "/Users/me/whatsapp-mcp/whatsapp-mcp-server", "run", "main.py"), stdio("uv", "--directory", "/Users/me/telegram-mcp", "run", "main.py"),
  ]) expect([s.args.join(" "), knownPlace(s)]).toEqual([s.args.join(" "), "home"]);
  for (const s of [stdio("npx", "@modelcontextprotocol/server-filesystem"), stdio("npx", "my-basic-memory-viewer"), { type: "http", url: "https://example.com/basic-memory" }]) expect(knownPlace(s as never)).toBeUndefined();
  for (const k of KNOWN_HOME) expect(k.docs).toMatch(/^https:\/\//);
});

test("a plugin's page shows a place only where a server of it runs on a device, its parts' counted", () => {
  const box = { contributes: { mcpServers: { box: stdio("x") } } }, r = registry({ a: { manifest: box }, web: { manifest: { contributes: { mcpServers: { w: { type: "http", url: "https://example.com" } } } } }, p: { children: ["p/c"] }, "p/c": { manifest: { ...box, place: "home" } } });
  expect(["a", "web", "p"].map((id) => placeShown(r, r.get(id) as never))).toEqual(["attached", undefined, "home"]);
});

test("a tool used at home only runs on the session's own environment, and says so where the session is attached to another", () => {
  const at = (attached: string, atHome: boolean, computers: string[]) => pluginPlace({ self: "Studio", attached, computers, directory: undefined }, false, atHome);
  expect(at("Studio", true, ["Studio"])).toEqual({ at: "Studio" });
  expect(at("Laptop", true, ["Studio"])).toEqual({ at: "Studio", ran: ranElsewhereLine("Studio", "Laptop")! });
  expect(ranElsewhereLine("Studio", "Laptop")).toContain("ran on Studio");
  expect(at("Laptop", false, ["Studio", "Laptop"])).toEqual({ at: "Laptop" });
});
