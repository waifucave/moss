// The background host's side of its connection (lane HS): its answers to the engine's requests, its ready report, its
// leaving on purpose, "stop everything" with its warning, and the person's input mapped onto a tab's page.
import { expect, test } from "bun:test";
import type { TabInputEvent } from "@waifucave/moss-protocol";
import { hostBundlePath, installHostHandlers, leaveFor, sayHostReady, stopEverything, type HostRuntimeDeps } from "../src/main/host-runtime";
import { electronInput, electronInputs, takesTab } from "../src/main/browser/tab-input";

function deps(over: Partial<HostRuntimeDeps> = {}) {
  const calls: { method: string; params: unknown }[] = [];
  const left: string[] = [];
  const inputs: { id: string; events: readonly TabInputEvent[] }[] = [];
  const answers: Record<string, unknown> = {};
  const client = { request: async <T,>(method: string, params?: unknown): Promise<T> => { calls.push({ method, params }); return (answers[method] ?? { ok: true }) as T; } };
  const d: HostRuntimeDeps = {
    release: "1.111.1", bundlePath: "/Applications/MOSS.app", safeMode: false,
    parts: () => ({ surfaces: 2, background: 1, tabs: ["t1"] }),
    client: () => client, leave: () => { left.push("left"); }, tabInput: (id, events) => { inputs.push({ id, events }); },
    log: () => {}, after: (_ms, fn) => fn(), ...over,
  };
  return { d, calls, left, inputs, answers };
}

test("the bundle a host runs from: the outermost app on macOS", () => {
  expect(hostBundlePath("/Applications/MOSS Code.app/Contents/Frameworks/MOSS Host.app/Contents/MacOS/MOSS Host", "darwin")).toBe("/Applications/MOSS Code.app");
  expect(hostBundlePath("/opt/moss-code/moss-code", "linux")).toBe("/opt/moss-code/moss-code");
});

test("the engine's requests: stop leaves after answering, adopt says what it runs, safe mode leaves for it, input reaches the tab", async () => {
  const t = deps();
  const handlers = new Map<string, (p: unknown) => unknown>();
  installHostHandlers({ handle: (m, fn) => handlers.set(m, fn) }, t.d);
  expect(handlers.get("host.adopt")!({ engine: "1.111.1" })).toEqual({ release: "1.111.1", safeMode: false, parts: { surfaces: 2, background: 1, tabs: ["t1"] } });
  expect(handlers.get("host.stop")!({ reason: "update" })).toEqual({ ok: true });
  expect(t.left).toEqual(["left"]);
  const events: TabInputEvent[] = [{ kind: "mouse", type: "down", x: 3, y: 4, button: "left", clicks: 1 }];
  handlers.get("host.tab.input")!({ id: "t1", events });
  expect(t.inputs).toEqual([{ id: "t1", events }]);
  handlers.get("host.safeMode")!({ on: true });
  await new Promise((r) => setTimeout(r, 0));
  expect(t.calls).toContainEqual({ method: "host.exiting", params: { reason: "safe-mode" } });
  expect(t.left).toEqual(["left", "left"]);
  // Out of safe mode: no exit that would read as a stop or a crash.
  const s = deps({ safeMode: true });
  const h2 = new Map<string, (p: unknown) => unknown>();
  installHostHandlers({ handle: (m, fn) => h2.set(m, fn) }, s.d);
  h2.get("host.safeMode")!({ on: false });
  expect(s.left).toEqual([]);
});

test("ready says what it runs and from which copy; leaving on purpose says why first", async () => {
  const t = deps();
  await sayHostReady(t.d.client()!, t.d);
  expect(t.calls[0]).toEqual({ method: "host.ready", params: { release: "1.111.1", bundlePath: "/Applications/MOSS.app", safeMode: false, parts: { surfaces: 2, background: 1, tabs: ["t1"] } } });
  await leaveFor(t.d, "quit-everything");
  expect(t.calls[1]).toEqual({ method: "host.exiting", params: { reason: "quit-everything" } });
  expect(t.left).toEqual(["left"]);
});

test("a host.ready the engine refuses as not the installed program leaves; any other refusal stays", async () => {
  const t = deps();
  const refused = { request: async () => { throw Object.assign(new Error("host.ready is the installed host program's alone"), { code: -32020 }); } };
  await sayHostReady(refused as never, t.d);
  expect(t.left).toEqual(["left"]);
  // The engine could not confirm its program (not a verdict on it): the host stays, and says so.
  const unconfirmed = deps();
  const doubt = { request: async () => { throw Object.assign(new Error("the engine could not confirm this program is the installed host"), { code: -32023 }); } };
  await sayHostReady(doubt as never, unconfirmed.d);
  expect(unconfirmed.left).toEqual([]);
  const other = deps();
  const failed = { request: async () => { throw Object.assign(new Error("busy"), { code: -32000 }); } };
  await sayHostReady(failed as never, other.d);
  expect(other.left).toEqual([]);
});

test("stop everything: the engine's word on what is mid-work, the person's answer, and only then the stop", async () => {
  const t = deps();
  t.answers["host.menu"] = { done: false, working: { turns: 1, agents: 0, routines: 0 } };
  expect(await stopEverything(t.d, async () => false)).toBe("kept");
  expect(t.calls).toEqual([{ method: "host.menu", params: { action: "quit-everything" } }]);
  expect(await stopEverything(t.d, async () => true)).toBe("stopped");
  expect(t.calls.at(-1)).toEqual({ method: "host.menu", params: { action: "quit-everything", confirmed: true } });
  const idle = deps();
  idle.answers["host.menu"] = { done: true };
  expect(await stopEverything(idle.d, async () => { throw new Error("never asked"); })).toBe("stopped");
});

test("the person's input as Electron's: mouse, wheel, keys with known modifiers only, and an IME's text", () => {
  expect(electronInput({ kind: "mouse", type: "down", x: 1.6, y: 2.2, button: "left", clicks: 2, modifiers: ["Shift", "evil"] })).toEqual({ type: "mouseDown", x: 2, y: 2, button: "left", clickCount: 2, modifiers: ["shift"] });
  expect(electronInput({ kind: "wheel", x: 1, y: 1, dx: 0, dy: -40 })).toEqual({ type: "mouseWheel", x: 1, y: 1, deltaX: 0, deltaY: -40 });
  expect(electronInput({ kind: "key", type: "char", key: "a" })).toEqual({ type: "char", keyCode: "a" });
  expect(electronInput({ kind: "ime", text: "日本" })).toEqual({ type: "insertText", text: "日本" });
});

test("host.front: the engine's word that a window is in front reaches the host's island", () => {
  const heard: boolean[] = [];
  const t = deps({ front: (f) => { heard.push(f); } });
  const handlers = new Map<string, (p: unknown) => unknown>();
  installHostHandlers({ handle: (m, fn) => handlers.set(m, fn) }, t.d);
  expect(handlers.get("host.front")!({ front: true })).toEqual({ ok: true });
  handlers.get("host.front")!({ front: false });
  expect(heard).toEqual([true, false]);
  expect(() => handlers.get("host.front")!({ front: "yes" })).toThrow();
});

test("host.front also says whether MOSS or MOSS Code runs; an engine that doesn't say leaves it", () => {
  const heard: boolean[] = [];
  const t = deps({ apps: (running) => { heard.push(running); } });
  const handlers = new Map<string, (p: unknown) => unknown>();
  installHostHandlers({ handle: (m, fn) => handlers.set(m, fn) }, t.d);
  handlers.get("host.front")!({ front: false, apps: true });
  handlers.get("host.front")!({ front: true });
  handlers.get("host.front")!({ front: false, apps: false });
  expect(heard).toEqual([true, false]);
});

test("the person's press, wheel, key and typed text take the tab; a move, a release or a pointer leaving never does, so a given-back tab stays given back until the next press", () => {
  const takes = (ev: TabInputEvent) => takesTab(ev);
  expect(takes({ kind: "mouse", type: "down", x: 1, y: 1, button: "left" })).toBe(true);
  expect(takes({ kind: "wheel", x: 1, y: 1, dx: 0, dy: 10 })).toBe(true);
  expect(takes({ kind: "key", type: "down", key: "a" })).toBe(true);
  expect(takes({ kind: "key", type: "char", key: "a" })).toBe(true);
  expect(takes({ kind: "ime", text: "日本" })).toBe(true);
  expect(takes({ kind: "mouse", type: "move", x: 1, y: 1 })).toBe(false);
  expect(takes({ kind: "mouse", type: "up", x: 1, y: 1, button: "left" })).toBe(false);
  expect(takes({ kind: "mouse", type: "enter", x: 1, y: 1 })).toBe(false);
  expect(takes({ kind: "mouse", type: "leave", x: 1, y: 1 })).toBe(false);
  expect(takes({ kind: "key", type: "up", key: "a" })).toBe(false);
  // After "Give back": the hover that follows takes nothing, the next press takes again.
  const afterGiveBack: TabInputEvent[] = [{ kind: "mouse", type: "move", x: 5, y: 5 }, { kind: "mouse", type: "up", x: 5, y: 5, button: "left" }];
  expect(afterGiveBack.some(takesTab)).toBe(false);
  expect([...afterGiveBack, { kind: "mouse", type: "down", x: 5, y: 5, button: "left" } as TabInputEvent].some(takesTab)).toBe(true);
});

test("an empty text takes the tab and reaches the page with nothing", () => {
  const take: TabInputEvent = { kind: "ime", text: "" };
  expect(takesTab(take)).toBe(true);
  expect(electronInputs([take, { kind: "ime", text: "a" }])).toEqual([{ type: "insertText", text: "a" }]);
});

test("Enter as a down and an up alone submits (its down is followed by the carriage return's char); Backspace deletes on its down; a sender's own char after Enter is not doubled", () => {
  const down = (key: string, modifiers?: string[]): TabInputEvent => ({ kind: "key", type: "down", key, ...(modifiers !== undefined ? { modifiers } : {}) });
  const up = (key: string): TabInputEvent => ({ kind: "key", type: "up", key });
  const char = (key: string): TabInputEvent => ({ kind: "key", type: "char", key });
  expect(electronInputs([down("Enter"), up("Enter")])).toEqual([{ type: "keyDown", keyCode: "Enter" }, { type: "char", keyCode: "\r" }, { type: "keyUp", keyCode: "Enter" }]);
  expect(electronInputs([down("Enter", ["Shift"])])).toEqual([{ type: "keyDown", keyCode: "Enter", modifiers: ["shift"] }, { type: "char", keyCode: "\r", modifiers: ["shift"] }]);
  // A sender that sends its own char (down, char, up) gets exactly one.
  for (const own of ["Enter", "\r", "\n"]) {
    expect(electronInputs([down("Enter"), char(own), up("Enter")]).map((e) => e.type)).toEqual(["keyDown", "char", "keyUp"]);
  }
  // A char of another key right after is not Enter's.
  expect(electronInputs([down("Enter"), char("a")]).map((e) => e.type)).toEqual(["keyDown", "char", "char"]);
  expect(electronInputs([down("Backspace"), up("Backspace")])).toEqual([{ type: "keyDown", keyCode: "Backspace" }, { type: "keyUp", keyCode: "Backspace" }]);
  expect(electronInputs([down("a")])).toEqual([{ type: "keyDown", keyCode: "a" }]);
  expect(electronInputs([{ kind: "mouse", type: "down", x: 1, y: 2 }])).toEqual([electronInput({ kind: "mouse", type: "down", x: 1, y: 2 })]);
});
