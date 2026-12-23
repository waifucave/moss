// A paired phone that serves its browser as an ENVIRONMENT (`tree/computer-tools.ts`, `tree/route.ts`): `list_environments` lists it as
// kind "phone", online only while its app is open and connected; `attach_environment` attaches to it (no workspace_roots) or answers
// unavailable when it is closed; while attached, the shell and the file tools answer one plain line and nothing runs; attached back
// to this computer, Read works again. An in-memory directory and router; no link, no runtime, no disk.
import { describe, expect, test } from "bun:test";
import type { Caller } from "@waifucave/moss-protocol";
import { computerTools } from "../../src/tree/computer-tools";
import { TreeDoor } from "../../src/tree/door";
import { phoneOnlyLine, TreeRouter, type PhoneEnvironment } from "../../src/tree/route";
import type { TreeComputer, TreeDirectory } from "../../src/tree/tree";
import { NO_HOOKS } from "../../src/runtime-sdk/turn-loop/hooks";

const ALPHA_DEVICE = "aaaaaaaa11111111aaaaaaaa11111111";
const PHONE_DEVICE = "pppppppp22222222pppppppp22222222";
const PHONE = "Sams-iPhone";
const caller: Caller = { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" };

function world(o: { online?: boolean } = {}) {
  const alpha: TreeComputer = { name: "Alpha", aliases: [], online: true, level: "automatic", device: ALPHA_DEVICE, os: "macos", kind: "desktop", home: "/Users/sam" };
  const directory: TreeDirectory = {
    self: () => "Alpha",
    get: (n) => (n.toLowerCase() === "alpha" ? alpha : undefined),
    byDevice: (d) => (d === ALPHA_DEVICE ? alpha : undefined),
  };
  const phone: PhoneEnvironment = { name: PHONE, device: PHONE_DEVICE, online: o.online ?? true, os: "ios", alias: "Sam's iPhone" };
  const phones = () => [phone];
  const deps = { directory, names: () => ["Alpha"], phones, resolve: () => { throw new Error("no tree path in this test"); } };
  const router = new TreeRouter(deps, caller, { shell: "attached" });
  const ran: string[] = [];
  const book: string[] = [];
  const door = new TreeDoor({
    sessionId: "b_luna", sessionKind: "bot", bot: "luna", computer: "Alpha",
    gate: async () => undefined, here: () => undefined, origin: () => undefined, log: () => {},
    hooks: NO_HOOKS, hookSession: { id: "b_luna", kind: "bot", caller, bot: "luna", computer: "Alpha" },
  }, router, { ...deps, tools: { run: async (name) => { ran.push(name); return { computer: "Alpha", output: "", isError: false } as never; } } });
  const tools = computerTools({
    router, directory, names: () => ["Alpha"], phones,
    transfer: async () => { ran.push("transfer_files"); return { text: "Done.", isError: false }; },
    attached: (computer) => { book.push(router.attachedDevice ?? computer); },
  });
  const tool = (name: string) => tools.find((t) => t.name === name)!;
  return { phone, router, door, tool, ran, book };
}

describe("a phone as an environment", () => {
  test("list_environments lists a phone with its app open as kind phone, online, after the environments", async () => {
    const w = world();
    const r = await w.tool("list_environments").run({});
    const envs = (r.fields as { environments: Record<string, unknown>[] }).environments;
    expect(envs.map((e) => [e.name, e.kind, e.os, e.status, e.list_index])).toEqual([["Alpha", "desktop", "macos", "attached", 0], [PHONE, "phone", "ios", "online", 1]]);
    expect(envs[1]).toMatchObject({ environment_id: "pppppppp", selected_for_turn: false, session_start: false });
  });

  test("a phone whose app is closed is offline, and an attach answers unavailable and changes nothing", async () => {
    const w = world({ online: false });
    const envs = ((await w.tool("list_environments").run({})).fields as { environments: Record<string, unknown>[] }).environments;
    expect(envs[1]).toMatchObject({ kind: "phone", status: "offline" });
    const r = await w.tool("attach_environment").run({ environment_id: "pppppppp" });
    expect(r.isError).toBe(true);
    expect(r.fields).toMatchObject({ status: "unavailable", reason: "offline" });
    expect(w.router.attachedPhone).toBeUndefined();
    expect(w.router.route("Read", { file_path: "notes.txt" }).kind).not.toBe("refused");
  });

  test("attached to a phone: the answer has no workspace_roots; Read, Write, Edit, Glob, Grep, the shell and transfer_files answer one line and nothing runs", async () => {
    const w = world();
    const r = await w.tool("attach_environment").run({ environment_id: PHONE });
    expect(r.isError).toBe(false);
    expect(r.fields).toEqual({ environment_id: "pppppppp", status: "attached", persists_across_turns: true });
    expect(r.text).toContain("It has MOSS's built-in browser only: a new tab opens on the phone, while its MOSS app is open; a tab you opened elsewhere stays where it is. Clicks and typing there are JavaScript events");
    expect(r.text).toContain("apps and the person's own browser can't be used from one: call attach_environment with");
    expect(w.book).toEqual([PHONE_DEVICE]);
    const line = phoneOnlyLine(PHONE, "Alpha");
    expect(line).not.toContain("\n");
    expect(line).toContain("a phone has MOSS's built-in browser only");
    expect(line).toContain("attach_environment with Alpha");
    for (const [tool, input] of [["Read", { file_path: "/etc/hosts" }], ["Write", { file_path: "a.txt", content: "x" }], ["Edit", { file_path: "a.txt", old_string: "a", new_string: "b" }], ["Glob", { pattern: "*.ts" }], ["Grep", { pattern: "x" }], ["Bash", { command: "ls" }]] as const) {
      expect(w.router.route(tool, input)).toEqual({ kind: "refused", reason: line });
      expect(await w.door.dispatchRoutedCall({ name: tool, input, callId: `c-${tool}` }, new AbortController().signal)).toEqual({ kind: "denied", reason: line });
    }
    expect(w.door.phoneLineFor()).toBe(line);
    const t = await w.tool("transfer_files").run({ from: "a.txt", to: "home/Alpha/a.txt" });
    expect(t).toEqual({ text: line, isError: true });
    expect(w.ran).toEqual([]);
    const envs = ((await w.tool("list_environments").run({})).fields as { environments: Record<string, unknown>[] }).environments;
    expect(envs.map((e) => [e.name, e.status, e.selected_for_turn])).toEqual([["Alpha", "online", false], [PHONE, "attached", true]]);
  });

  test("attached back to this environment, Read works again and nothing answers the phone line", async () => {
    const w = world();
    await w.tool("attach_environment").run({ environment_id: PHONE });
    const back = await w.tool("attach_environment").run({ environment_id: "Alpha" });
    expect(back.isError).toBe(false);
    expect(back.text).toContain("New tabs of the built-in browser open here again");
    expect(w.router.attachedPhone).toBeUndefined();
    expect(w.router.route("Read", { file_path: "notes.txt" }).kind).not.toBe("refused");
    expect(w.door.phoneLineFor()).toBeUndefined();
    expect(w.book).toEqual([PHONE_DEVICE, ALPHA_DEVICE]);
  });

  test("a session recorded on a phone starts there again", () => {
    const w = world();
    const restored = new TreeRouter({ directory: { self: () => "Alpha", get: () => undefined }, names: () => ["Alpha"], phones: () => [w.phone], resolve: () => { throw new Error("x"); } }, caller, { shell: "attached", phone: { device: PHONE_DEVICE, name: PHONE } });
    expect(restored.attachedPhone).toEqual({ device: PHONE_DEVICE, name: PHONE });
    expect(restored.route("Bash", { command: "pwd" }).kind).toBe("refused");
  });
});
