// The parts' tools: what they offer, and that a call goes to MOSS Connect and comes back as it said.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { infoPlist, USAGE } from "../scripts/build-helper";
import { answer, ask, OTHERS, type Answer, type Part } from "../src/serve";

const plugins = join(import.meta.dir, "../..");
const read = (id: string, f: string) => JSON.parse(readFileSync(join(plugins, id, f), "utf8")) as Record<string, any>;
const owner = read("mac-connect", "moss.json"), ids = (owner.helper.clients as string[]).map((c) => c.slice("moss/".length));
const parts = await Promise.all(ids.map(async (id) => ({ id, part: ((await import(join(plugins, id, "server.ts"))) as { PART: Part }).PART, manifest: read(id, "moss.json") })));
const swift = readdirSync(join(import.meta.dir, "../mac")).map((f) => readFileSync(join(import.meta.dir, "../mac", f), "utf8")).join("\n");

describe("the person's own apps", () => {
  test("each is a part of its own, off until it is connected, on a Mac alone, that says what macOS is asked for", () => {
    for (const { id, manifest } of parts) {
      expect([id, manifest.enabledByDefault, manifest.platforms, manifest.helper.of]).toEqual([id, false, ["darwin-arm64"], "moss/mac-connect"]);
      expect(swift).toMatch(new RegExp(`case [a-z, ]*\\b${manifest.helper.asks}\\b`));
    }
  });
  test("every tool is a call the app has; the ones that only read are named so in the manifest, and nothing that sends, adds, changes or deletes is", () => {
    for (const { id, part, manifest } of parts) {
      const server = Object.values(manifest.contributes.mcpServers)[0] as { readOnly?: string[] };
      expect([id, server.readOnly ?? []]).toEqual([id, part.tools.filter((t) => t.reads).map((t) => t.name)]);
      for (const t of part.tools) {
        expect(swift).toContain(`"${t.call}":`);
        expect([t.name, t.call.startsWith(`${manifest.helper.asks}.`)]).toEqual([t.name, true]);
        if (/send|delete|add|change|draft|mark/.test(t.name)) expect([t.name, t.reads]).toEqual([t.name, undefined]);
      }
    }
  });
  test("a call's answer comes back; other people's words say what they are; a refusal is an error in words", async () => {
    const mail = parts.find((p) => p.id === "mac-mail")!.part, asked: unknown[] = [];
    const call = (name: string, a: Answer) => answer(mail, { id: 1, method: "tools/call", params: { name, arguments: { words: "rope" } } }, async (q) => { asked.push(q); return a; }) as Promise<any>;
    const found = await call("find_mail", { ok: true, result: { mails: [], more: 0 } });
    expect(found.result.content[0].text).toBe(`${OTHERS}\n{"mails":[],"more":0}`);
    expect(asked).toEqual([{ op: "call", call: "mail.find", args: { words: "rope" } }]);
    expect((await call("send_mail", { ok: false, error: "macOS doesn't let MOSS Connect do this yet." })).result).toEqual({ content: [{ type: "text", text: "macOS doesn't let MOSS Connect do this yet." }], isError: true });
    expect((await call("nothing", { ok: true })).result.isError).toBe(true);
    expect(((await answer(mail, { id: 2, method: "tools/list" }, async () => ({ ok: true }))) as any).result.tools).toHaveLength(mail.tools.length);
    expect(await answer(mail, { method: "notifications/initialized" }, async () => ({ ok: true }))).toBeUndefined();
  });
  test("one line there, one line back; without the app it says so", async () => {
    const at = join(tmpdir(), `moss-connect-${process.pid}.sock`);
    const s = createServer((c) => c.on("data", (d) => c.end(`${JSON.stringify({ ok: true, result: JSON.parse(String(d)) })}\n`))).listen(at);
    expect(await ask(at, { op: "status" })).toEqual({ ok: true, result: { op: "status" } });
    await new Promise((r) => s.close(r));
    expect((await ask(at, {})).error).toContain("isn't running");
  });
  test("a change that wasn't answered in time may still be going on; a read just took too long", async () => {
    const at = join(tmpdir(), `moss-connect-late-${process.pid}.sock`);
    const s = createServer(() => {}).listen(at);
    const late = await ask(at, {}, 20);
    s.close();
    const music = parts.find((p) => p.id === "mac-music")!.part;
    const said = async (name: string) => ((await answer(music, { id: 1, method: "tools/call", params: { name, arguments: {} } }, async () => late)) as any).result.content[0].text as string;
    expect(await said("make_playlist")).toBe("It took too long. It may still be going on, or be done already.");
    expect(await said("find_music")).toBe("It took too long.");
  });
  test("a change whose connection closed without an answer may be done too", async () => {
    const at = join(tmpdir(), `moss-connect-gone-${process.pid}.sock`);
    const s = createServer((c) => c.on("data", () => c.end())).listen(at);
    const gone = await ask(at, {});
    s.close();
    const music = parts.find((p) => p.id === "mac-music")!.part;
    const r = (await answer(music, { id: 1, method: "tools/call", params: { name: "make_playlist", arguments: {} } }, async () => gone)) as any;
    expect(r.result.content[0].text).toBe("MOSS Connect gave no answer. It may still be going on, or be done already.");
  });
  test("macOS's questions name MOSS Connect, each with its reason, and the release signs it for exactly those", () => {
    const plist = infoPlist(owner.helper.identifier["darwin-arm64"], "1.2.3");
    expect(plist).toContain("<key>CFBundleIdentifier</key><string>com.waifucave.moss.connect</string>");
    expect(plist).toContain("<key>CFBundleDisplayName</key><string>MOSS Connect</string>");
    expect(plist).toContain("<key>LSUIElement</key><true/>");
    for (const k of Object.keys(USAGE)) expect(plist).toContain(`<key>${k}</key><string>`);
    expect(read("mac-connect", "moss.build.json").helper["darwin-arm64"].entitlements).toEqual(["com.apple.security.automation.apple-events", "com.apple.security.personal-information.addressbook", "com.apple.security.personal-information.calendars"]);
  });
  test("conditional inputs match the native calls", () => {
    const tool = (name: string) => parts.flatMap(({ part }) => part.tools).find(t => t.name === name)!;
    for (const name of ["draft_mail", "send_mail"]) {
      expect(tool(name).input.subject).toMatchObject({ description: "Required unless replying." });
      expect(tool(name).required).toEqual(["text"]);
    }
    expect(tool("add_person").description).toContain("firstName, lastName or organisation");
    expect(tool("control_music").input.volume).toEqual({ type: "integer", minimum: 0, maximum: 100 });
    expect(tool("add_to_playlist").input.songs).toMatchObject({ minItems: 1 });
  });
});
