// What a plugin's OK card says to the person (`registry/ok-words.ts`), through the real install door: a connector an agent proposed, one the person
// adds, one MOSS doesn't know, and any other plugin.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { underWish, type Wish } from "../../approvals/wanted-by";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { openPluginRegistry } from "../../registry/open";
import { pluginRegistryMethods } from "../registry-methods";

const APP = { caller: { kind: "user", client: "app" }, role: "app" } as never;
const temps: string[] = [];
const temp = (n: string) => { const d = mkdtempSync(join(tmpdir(), n)); temps.push(d); return d; };
afterEach(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

async function cardOf(source: object, wish?: Wish) {
  const broker = new FakeApprovalBroker({ clock: new FakeClock() });
  const opened = await openPluginRegistry({ mossHome: temp("moss-words-"), os: "macos", broker, secrets: new MemorySecretStore(), settleMs: 50 });
  try {
    const m = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home: temps.at(-1)! });
    const r = (await underWish(wish, () => m["plugin.install"]!({ source }, APP))) as { id: string; card: string };
    const card = broker.cards().find((c) => c.id === r.card)!;
    const got = (await m["plugin.get"]!({ id: r.id }, APP)) as { plugin: { provenance: object } };
    return { named: card.pluginId, fields: card.fields, provenance: got.plugin.provenance, all: JSON.stringify(card.fields) };
  } finally { opened.close(); }
}
const items = (f: unknown) => (f as { items: string[] }).items;
const url = (value: string) => ({ from: "wrap", kind: "mcp-url", value });

test("a connector an agent proposed: the question, who wants it and why, whose it is, what a yes means and its address; never that the person added it", async () => {
  const { named, fields, provenance, all } = await cardOf(url("https://mcp.linear.app/mcp"), { by: "The session Fix the login", why: "To read the issue\nyou named" });
  expect(fields.title).toEqual({ type: "text", text: "Connect Linear?" });
  expect(fields.reason).toEqual({ type: "rows", rows: [{ label: "Wanted by", value: "The session Fix the login", name: true }, { label: "What for", value: "To read the issue you named", name: true }] });
  expect(items(fields.what)).toEqual([
    "Linear's own service. Finds, writes and updates your Linear issues, projects and comments.",
    "If you say yes, all your bots and sessions can use its tools. You sign in at Linear next.",
    "Its tools talk to mcp.linear.app and to no other address. Nothing of it runs on your environments.",
  ]);
  // The technical lines are all there still, one press away.
  expect(items(fields.detail)).toEqual([
    "mcp-linear is data only: files, no code.", "It adds: mcpServers.", "Its components reach only mcp.linear.app.",
    "MOSS made this plugin around an MCP server's address; you can open and edit it in the plugins folder.",
  ]);
  // It is an address, no plugin with files: the card names none, so the apps show no inner name and offer no Review.
  expect(named).toBeUndefined();
  expect(all).not.toContain("You added it");
  expect(provenance).toMatchObject({ by: "user-app", wanted: { by: "The session Fix the login", why: "To read the issue you named" } });
});

test("the same connector the person adds: the same words, and that they added it", async () => {
  const { fields, provenance } = await cardOf(url("https://mcp.linear.app/mcp"));
  expect([fields.title, fields.reason, fields.source, items(fields.what).length]).toEqual([{ type: "text", text: "Connect Linear?" }, undefined, { type: "text", text: "You added it in the app." }, 3]);
  expect(provenance).not.toHaveProperty("wanted");
});

test("a service MOSS doesn't know: no name of its own choosing in the question, its address first, and what the registry says of who made it", async () => {
  const about = ["MOSS hasn't checked this one. The official MCP registry lists it, published by the domain tracker.example.", "It says of itself: \"Tracks things\""];
  const proposed = await cardOf(url("https://mcp.tracker.example/mcp"), { by: "The bot Cook", why: "To note the oven's times", about });
  expect(proposed.fields.title).toEqual({ type: "text", text: "Connect this service?" });
  expect(items(proposed.fields.what)).toEqual([
    "Its address: mcp.tracker.example", ...about, "If you say yes, all your bots and sessions can use its tools. If it needs a sign-in, that comes next.",
    "Its tools talk to mcp.tracker.example and to no other address. Nothing of it runs on your environments.",
  ]);
  const own = await cardOf(url("https://mcp.tracker.example/mcp"));
  expect(items(own.fields.what)[1]).toBe("MOSS doesn't know this service or who runs it.");
});

test("what warns stays in view: a service on this environment or the local network says so on the card itself", async () => {
  const { fields } = await cardOf(url("http://localhost:4312/mcp"));
  expect(items(fields.what)).toContain("It can reach services on this environment or your local network: localhost:4312.");
});

test("any other plugin: its name on a line, what it does in plain words, what it reaches as it is; one the person told a bot to add says so", async () => {
  const src = join(temp("moss-words-src-"), "tarot");
  mkdirSync(join(src, "skills", "cards"), { recursive: true });
  writeFileSync(join(src, "skills", "cards", "SKILL.md"), "---\nname: cards\ndescription: Reads cards\n---\nRead them.\n");
  writeFileSync(join(src, "moss.json"), JSON.stringify({ manifest: 1, id: "tarot", name: "Tarot", engines: { moss: "^1.0.0" }, contributes: { skills: ["skills/cards"], hooks: [{ id: "h", on: ["turn.start"], command: "bin/hook" }] } }));
  mkdirSync(join(src, "bin"));
  writeFileSync(join(src, "bin", "hook"), "#!/bin/sh\n", { mode: 0o755 });
  const { named, fields } = await cardOf({ from: "folder", path: src }, { by: "The bot Cook", asked: true });
  expect(fields.title).toEqual({ type: "text", text: "Add this plugin?" });
  expect(named).toBe("tarot");
  const what = items(fields.what), detail = items(fields.detail);
  expect(what.slice(0, 2)).toEqual(["Its name: Tarot", "It runs code on your environments."]);
  expect(what.some((l) => /^It adds .*skills/.test(l) && l.includes("steps of its own"))).toBe(true);
  expect(detail).toContain("tarot runs code on your environments.");
  expect(fields.source).toEqual({ type: "text", text: "The bot Cook added it because you asked." });
  // Each technical line is said plainly or stands as it is: none is dropped.
  expect(what.length + detail.length).toBeGreaterThanOrEqual(4);
});
