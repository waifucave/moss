// The `Simulator` tool with fakes only: a baguette session that keeps a small screen of its own and answers `describe_ui`, taps and typing as the real one
// does (its answers were read on a real simulator, scripts/acceptance/simulator-real.ts), and simctl's lists. No Simulator, no baguette.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServerTransport } from "@waifucave/moss-plugin-sdk";
import { PreviewHost, type PreviewHostApi } from "../host/index";
import { keyOf, type Pace } from "../host/simulator";
import { fieldShows } from "../host/screen";
import { serveSimulator, tools } from "../host/tools";
import { AGENT_EVENT, BAGUETTE, type AgentEvent } from "../shared/protocol";
import { fakeRun, IPAD, simctlAnswer, SIMCTL_LIST, UDID, type RunCall, type Reply } from "./fake-tool";

type Node = Record<string, unknown>;
const node = (role: string, label: string | null, frame: [number, number, number, number], more: Node = {}): Node => ({
  role, subrole: null, label, value: null, identifier: null, title: null, help: null, enabled: true, focused: false, hidden: false,
  frame: { x: frame[0], y: frame[1], width: frame[2], height: frame[3] }, children: [], ...more,
});
const PACE: Partial<Pace> = { quiet: 12, patience: 30, limit: 400, late: 800, empty: 60, poll: 3, find: 40, step: 2, answer: 300 };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

/** The head of a PNG of this size: all that is read of one here. */
const pngOf = (width: number, height: number) => { const b = Buffer.from(PNG.subarray(0, 24)); b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20); return b; };

const hosts: PreviewHost[] = [];
afterEach(async () => { for (const h of hosts.splice(0)) await h.dispose(); });

/** A form: a field, two buttons of one name, a switch, a button that is off, what is hidden and what is below the screen. */
function form() {
  const s = { board: 0, chosen: false, said: "Nobody yet", field: "", focused: false, dark: false, turn: "portrait", lines: [] as Record<string, unknown>[], pages: 0, mute: false, unread: 0, png: PNG, extra: [] as Node[], blank: 0, stall: 0, slow: 0, repeats: undefined as string | undefined, held: 1, settings: [] as string[], format: (text: string) => text };
  const tree = () => node("AXApplication", "Sample", [0, 0, 402, 874], {
    screen: { width: 402, height: 874, orientation: s.turn },
    children: [
      node("AXStaticText", s.said, [20, 100, 200, 20], { identifier: "greeting" }),
      node("AXTextField", null, [20, 140, 362, 44], { identifier: "name-field", value: s.field || "Your name", focused: s.focused }),
      node("AXButton", "Greet", [20, 200, 362, 44]),
      node("AXCheckBox", "Loud", [20, 260, 362, 44], { subrole: "AXSwitch", value: "0", activationPoint: { x: 351, y: 282 } }),
      node("AXButton", "Not now", [20, 320, 362, 44], { enabled: false }),
      node("AXGroup", null, [20, 380, 362, 44], { children: [node("AXButton", "Delete", [20, 380, 80, 44]), node("AXButton", "Delete", [120, 380, 80, 44])] }),
      node("AXButton", "More", [20, 440, 362, 44], { children: [node("AXStaticText", "More", [30, 450, 60, 20])] }),
      node("AXStaticText", "Secret", [20, 500, 100, 20], { hidden: true }),
      node("AXStaticText", "Row 40", [20, 2000, 100, 20]),
      ...s.extra,
    ],
  });
  const blank = () => node("AXApplication", null, [0, 0, 0, 0], { screen: { width: 402, height: 874, orientation: s.turn } });
  // The helper acknowledges the input immediately, but the app may publish several
  // old or intermediate accessibility trees before drawing its result.
  const pending: Node[] = [];
  const afterInput = new Map<string, () => Node[]>();
  const answer = (line: Record<string, any>): object | undefined => {
    // A line of no known kind is answered at once, and nothing happens.
    if (line.type === "ready") return { ok: false, error: "unknown kind: ready" };
    s.lines.push(line);
    if (s.mute) return undefined;
    if (line.type === "describe_ui") return s.unread-- > 0 ? { type: "describe_ui_result", ok: false, error: "no accessibility data" } : { type: "describe_ui_result", ok: true, tree: pending.shift() ?? (s.blank-- > 0 ? blank() : tree()) };
    pending.push(...(afterInput.get(line.type)?.() ?? []));
    if (line.type === "tap") {
      if (line.y >= 140 && line.y < 184) s.focused = true;
      if (line.y >= 200 && line.y < 244) s.said = `Hello, ${s.field}`;
    }
    if (line.type === "paste" && s.board-- > 0) return { ok: false, error: "xcrun simctl pasteboard command exited 60" };
    // iOS: a shortcut whose key stays down is done again and again, unless the simulator's own setting is off.
    const times = s.repeats === "0" ? 1 : s.held;
    if (line.type === "paste") { s.field = s.format((s.chosen ? "" : s.field) + String(line.text ?? "").repeat(times)); s.chosen = false; }
    if (line.type === "type") { s.field = s.format((s.chosen ? "" : s.field) + line.text); s.chosen = false; }
    if (line.type === "key" && line.code === "KeyA") s.chosen = true;
    if (line.type === "key" && line.code === "Backspace") { s.field = s.chosen ? "" : s.field.slice(0, -1); s.chosen = false; }
    return { ok: true };
  };
  return { s, answer, afterInput, tree, pending };
}

function make(o: { list?: string; answer?: (c: RunCall) => Reply | undefined; pace?: Partial<Pace>; deaf?: number; rest?: number; folder?: string } = {}) {
  const app = form();
  const spawned: { name?: string; udid: string }[] = [];
  const stopped: string[] = [];
  const events: AgentEvent[] = [];
  const run = fakeRun((c) => {
    if (c.args[1] === "io") writeFileSync(c.args.at(-1)!, app.s.png);
    if (c.args[0] === "orientation") app.s.turn = String(c.args[3]);
    if (c.args[0] === "-extract" && c.args[1] === "CFBundleIdentifier") return { stdout: "com.example.App\n" };
    const own = o.answer?.(c);
    if (own !== undefined) return own;
    if (c.args[1] === "spawn" && c.args[3] === "defaults") {
      const [what, domain, key, , value] = c.args.slice(4);
      expect([domain, key]).toEqual(["com.apple.Accessibility", "KeyRepeatEnabled"]);
      if (what === "read") return app.s.repeats === undefined ? { code: 1, stderr: "The domain/default pair of (com.apple.Accessibility, KeyRepeatEnabled) does not exist" } : { stdout: `${app.s.repeats}\n` };
      app.s.repeats = what === "delete" ? undefined : value === "true" ? "1" : "0";
      app.s.settings.push(what === "delete" ? "as it was" : value!);
      return {};
    }
    if (o.list !== undefined && c.args[1] === "list" && c.args[2] === "devices") return { stdout: o.list };
    return simctlAnswer(c);
  });
  const api: PreviewHostApi = {
    outside: {
      run: run.run,
      stop: async (name: string) => { stopped.push(name); },
      spawn: (async (_program: string, args: readonly string[], opts?: { name?: string }) => {
        spawned.push({ name: opts?.name, udid: args[2]! });
        let output!: ReadableStreamDefaultController<Uint8Array>;
        const stdout = new ReadableStream<Uint8Array>({ start(c) { output = c; } });
        const begun = Bun.sleep(o.deaf ?? 0);
        const stdin = new WritableStream<Uint8Array>({ async write(b) {
          if (o.deaf !== undefined) await begun;
          for (const l of new TextDecoder().decode(b).trim().split("\n")) {
            const a = app.answer(JSON.parse(l));
            // A Mac that stalls: one answer comes late.
            if (l.includes('"describe_ui"') && app.s.slow > 0) await Bun.sleep(app.s.slow);
            if (l.includes('"touch1-move"') && app.s.stall > 0) { await Bun.sleep(app.s.stall); app.s.stall = 0; }
            if (a !== undefined) output.enqueue(new TextEncoder().encode(JSON.stringify(a) + "\n"));
          }
        } });
        return { name: opts?.name, stdout, stdin, exited: new Promise(() => {}) };
      }) as never,
    },
    ui: { send: (event, data) => { if (event === AGENT_EVENT) events.push(data as AgentEvent); } },
    streams: { open: async () => new WritableStream<Uint8Array>() },
    ...(o.folder === undefined ? {} : { storage: { dataFolder: o.folder } }),
    downloads: { status: async () => ({ state: "ready", size: 1 }), fetch: async () => ({ base: "" }) },
  };
  const host = new PreviewHost(api, { pace: { ...PACE, ...o.pace }, ...(o.rest === undefined ? {} : { keyRestMs: o.rest }) });
  hosts.push(host);
  let session = "s1";
  const replies = new Map<number, (r: any) => void>();
  const transport: McpServerTransport = { start: async () => {}, close: async () => {}, send: async (m: any) => { replies.get(m.id)?.(m); } };
  void serveSimulator(transport, host.simulators, { currentCaller: async () => ({ sessionId: session, sessionKind: "coding" as const }) });
  let id = 0;
  const rpc = (method: string, params: unknown) => new Promise<any>((r) => { replies.set(++id, r); transport.onmessage!({ jsonrpc: "2.0", id, method, params } as never); });
  /** One call: its text, and whether it failed. */
  const use = async (args: Record<string, unknown>, by = "s1") => {
    session = by;
    const { result } = await rpc("tools/call", { name: "Simulator", arguments: args });
    return { text: result.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n") as string, failed: result.isError === true, pictures: result.content.filter((c: any) => c.type === "image") };
  };
  const taps = () => app.s.lines.filter((l) => l.type === "tap").map((l) => [l.x, l.y]);
  return { ...app, host, run, spawned, stopped, events, use, rpc, taps };
}
const PHONE = "iPhone 17 (6A8E3D1B)";
const one = { simulator: "iPhone 17" };

describe("the tool", () => {
  test("it is one tool, with its verb in do", async () => {
    const t = make();
    const { result } = await t.rpc("tools/list", {});
    expect(result.tools.map((x: any) => x.name)).toEqual(["Simulator"]);
    expect(result.tools[0].inputSchema.required).toEqual(["do"]);
    // What every session that loads it pays for.
    expect(JSON.stringify(tools).length).toBeLessThan(4200);
  });

  test("a wrong field, a wrong value and no verb are said in one line, and nothing runs", async () => {
    const t = make();
    expect(await t.use({})).toMatchObject({ failed: true, text: expect.stringContaining("Simulator takes do, one of: list, start") });
    expect((await t.use({ do: "fly" })).text).toStartWith("do takes one of: list");
    expect((await t.use({ do: "tap", x: "1", y: 2 })).text).toBe("x takes a number.");
    expect((await t.use({ do: "tap", label: "Greet" })).text).toStartWith('Simulator has no field "label".');
    expect((await t.use({ do: "tap", x: 1, y: 2, times: 99 })).text).toBe("times takes 1 to 50.");
    expect(t.run.calls).toEqual([]);
  });
});

describe("which simulator", () => {
  test("the list gives id, name, system, how it stands and who uses it, the running ones first", async () => {
    const t = make();
    await t.use({ do: "read", ...one });
    await t.use({ do: "read", simulator: "7b1c2d3e" }, "s2");
    expect((await t.use({ do: "list" })).text).toBe([
      "- 6A8E3D1B · iPhone 17 · iOS 26.2 · running · this session",
      "- 7B1C2D3E · iPad Pro 11-inch · iOS 26.2 · running · another session",
      "- 11111111 · iPhone 17 Pro · iOS 26.2 · stopped",
      "- 0D9E8F7A · iPhone SE (3rd generation) · iOS 26.2 · stopped",
    ].join("\n"));
  });

  test("it is named by its short id, its whole id, its name, or as it is shown; then the session's own is the one meant", async () => {
    const t = make();
    for (const simulator of ["6A8E3D1B", UDID, "iphone 17", PHONE]) expect((await t.use({ do: "read", simulator })).text).toStartWith(PHONE);
    expect((await t.use({ do: "read" })).text).toStartWith(PHONE);
    expect(t.spawned).toEqual([{ name: "agent-1", udid: UDID }]);
  });

  test("two of one name are both said with their whole ids; one that isn't there and one that is stopped are said", async () => {
    const list = JSON.parse(SIMCTL_LIST);
    const other = "22222222-2222-3333-4444-555555555555";
    list.devices["com.apple.CoreSimulator.SimRuntime.iOS-27-0"] = [{ udid: other, name: "iPhone 17", state: "Shutdown" }];
    const t = make({ list: JSON.stringify(list) });
    const both = await t.use({ do: "read", ...one });
    expect(both.failed).toBe(true);
    expect(both.text).toContain(UDID);
    expect(both.text).toContain(other);
    expect((await t.use({ do: "read", simulator: "iPhone 5" })).text).toBe('There is no simulator "iPhone 5" on this Mac. do: "list" shows them.');
    expect((await t.use({ do: "tap", simulator: "iPhone 17 Pro", x: 1, y: 1 })).text).toBe('iPhone 17 Pro (11111111) is stopped. Start it with do: "start".');
  });

  test("without a name: several running are said, none running says how to start one", async () => {
    const t = make();
    expect((await t.use({ do: "read" })).text).toBe("2 simulators are running: iPhone 17 (6A8E3D1B), iPad Pro 11-inch (7B1C2D3E). Say which one in simulator.");
    const none = make({ list: SIMCTL_LIST.replaceAll("Booted", "Shutdown") });
    expect((await none.use({ do: "read" })).text).toBe('No simulator is running. Start one with do: "start".');
  });

  test("one that another session uses is refused until it is free or taken on purpose; reading isn't mixed up with it", async () => {
    const t = make();
    await t.use({ do: "read", ...one });
    const held = await t.use({ do: "tap", ...one, x: 5, y: 5 }, "s2");
    expect(held).toMatchObject({ failed: true, text: `${PHONE} is in use by another session. Use another simulator, or give take: true if the person wants this one.` });
    expect(t.taps()).toEqual([]);
    expect((await t.use({ do: "read", ...one, take: true }, "s2")).failed).toBe(false);
    await t.host.endAgent("s2");
    expect((await t.use({ do: "read", ...one }, "s3")).failed).toBe(false);
  });

  test("no Xcode and no simulators are said in a sentence for the person", async () => {
    const bare = make({ answer: (c) => (c.args[1] === "list" ? { code: 72, stderr: "xcrun: error: unable to find utility \"simctl\"" } : undefined) });
    expect((await bare.use({ do: "read" })).text).toStartWith("Simulators need Xcode, and it isn't ready on this Mac: xcrun: error: unable to find utility");
    const empty = make({ list: '{"devices":{}}' });
    expect((await empty.use({ do: "list" })).text).toStartWith("This Mac has no iOS simulator.");
  });

  test("a list that takes too long is asked for once more; then the Mac is said to be busy, not Xcode to be missing", async () => {
    let cut = 1;
    const t = make({ answer: (c) => (c.args[1] === "list" && c.args[2] === "devices" && cut-- > 0 ? { code: null } : undefined) });
    expect((await t.use({ do: "read", ...one })).failed).toBe(false);
    cut = 2;
    expect((await t.use({ do: "read" })).text).toBe("This Mac is too busy to say which simulators it has. Nothing was done. Try again in a moment.");
  });

  test("a gesture uses the session's live device without listing runtimes and forgets it on shutdown", async () => {
    const t = make();
    const lists = () => t.run.calls.filter(c => c.args[1] === "list" && c.args[2] === "devices").length;
    await t.use({ do: "read", ...one });
    const initial = lists();
    expect((await t.use({ do: "tap", name: "Greet" })).failed).toBe(false);
    expect((await t.use({ do: "swipe", value: "up" })).failed).toBe(false);
    expect(lists()).toBe(initial);
    await t.use({ do: "tap", ...one, name: "Greet" });
    expect(lists()).toBe(initial + 1);
    t.host.simulators.gone(UDID);
    expect((await t.use({ do: "tap", name: "Greet" })).failed).toBe(true);
    expect(lists()).toBe(initial + 2);
    expect(t.taps()).toHaveLength(2);
  });

  test("start picks a stopped iPhone of its own, says how long it took, and it ends with its session", async () => {
    const t = make();
    expect((await t.use({ do: "start" })).text).toMatch(/^Started iPhone 17 Pro \(11111111\), iOS 26\.2, in \d+\.\d s\.$/);
    expect(t.run.calls.some((c) => c.args[0] === "heal")).toBe(false);
    await t.host.endAgent("s1");
    expect(t.run.calls.at(-1)?.args).toEqual(["simctl", "shutdown", "11111111-2222-3333-4444-555555555555"]);
  });

  test("start takes an ordinary iPhone of the newest system before a folding one", async () => {
    const at = (n: number) => `${n}`.repeat(8) + "-2222-3333-4444-555555555555";
    const list = JSON.stringify({ devices: {
      "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [{ udid: at(1), name: "iPhone 17", state: "Shutdown" }],
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [{ udid: at(2), name: "iPhone Duo", state: "Shutdown" }, { udid: at(3), name: "iPad (A16)", state: "Shutdown" }, { udid: at(4), name: "iPhone 17 Pro", state: "Shutdown" }],
    } });
    expect((await make({ list }).use({ do: "start" })).text).toStartWith("Started iPhone 17 Pro (44444444), iOS 27.2");
  });

  test("Apple's Device Hub over the input: repaired right after a start of our own, only said on one that ran before", async () => {
    const t = make({ answer: (c) => (c.args.includes("notifyutil") ? { stdout: "com.apple.coredevice.dtuhidd.active 1\n" } : undefined) });
    await t.use({ do: "start" });
    expect(t.run.calls.filter((c) => c.program === BAGUETTE).map((c) => c.args[0])).toEqual(["heal"]);
    expect((await t.use({ do: "tap", ...one, name: "Greet" })).text).toContain("Apple's Device Hub is open");
    expect(t.run.calls.filter((c) => c.program === BAGUETTE)).toHaveLength(1);
  });

  test("two sessions have a process each; a third simulator takes the one that waits longest; a session's end ends its own", async () => {
    const list = JSON.stringify(JSON.parse(SIMCTL_LIST, (k, v) => (k === "state" ? "Booted" : v)));
    const t = make({ list });
    await t.use({ do: "read", ...one }, "s1");
    await t.use({ do: "read", simulator: "7B1C2D3E" }, "s2");
    await t.use({ do: "read", simulator: "11111111" }, "s3");
    expect(t.spawned.map((s) => s.name)).toEqual(["agent-1", "agent-2", "agent-1"]);
    expect(t.stopped).toEqual(["agent-1"]);
    await t.host.endAgent("s2");
    expect(t.stopped).toEqual(["agent-1", "agent-2"]);
  });

  test("calls for three simulators at the same moment all get their answer, each from a process of its own", async () => {
    const t = make({ list: JSON.stringify(JSON.parse(SIMCTL_LIST, (k, v) => (k === "state" ? "Booted" : v))) });
    const all = await Promise.all(["6A8E3D1B", "7B1C2D3E", "11111111"].map((simulator, i) => t.use({ do: "read", simulator }, `s${i}`)));
    expect(all.map((r) => [r.failed, /\((\w+)\)/.exec(r.text)?.[1]])).toEqual([[false, "6A8E3D1B"], [false, "7B1C2D3E"], [false, "11111111"]]);
    expect(new Set(t.spawned.slice(0, 2).map((s) => s.name)).size).toBe(2);
  });

  test("a process nobody uses ends after a while", async () => {
    const t = make({ pace: { idle: 20 } });
    await t.use({ do: "read", ...one });
    await Bun.sleep(80);
    expect(t.stopped).toEqual(["agent-1"]);
    expect((await t.use({ do: "read", ...one })).failed).toBe(false);
  });
});

describe("the screen as text", () => {
  test("a line an element: kind, name, value, place and state, without what is hidden, below the screen or said twice", async () => {
    const t = make();
    expect((await t.use({ do: "read", ...one })).text).toBe([
      `${PHONE}, 402x874 portrait, app "Sample"`,
      'text "Nobody yet" 20,100 200x20',
      'field id "name-field" = "Your name" 20,140 362x44',
      'button "Greet" 20,200 362x44',
      'switch "Loud" = "off" 20,260 362x44',
      'button "Not now" 20,320 362x44 disabled',
      'button "Delete" 20,380 80x44',
      'button "Delete" 120,380 80x44',
      'button "More" 20,440 362x44',
    ].join("\n"));
  });

  test("one element by its name, and what is at a point", async () => {
    const t = make();
    expect((await t.use({ do: "read", ...one, name: "Greet" })).text).toBe('button "Greet" 20,200 362x44');
    expect((await t.use({ do: "read", x: 130, y: 390 })).text).toBe('button "Delete" 120,380 80x44');
    expect((await t.use({ do: "read", x: 390, y: 860 })).text).toBe("Nothing with a text is at 390,860.");
    expect((await t.use({ do: "read", x: 500, y: 1 })).text).toBe("500,1 is outside the screen, which is 402x874.");
  });

  test("the clock, the signal and the battery are left out, wherever the tree puts them", async () => {
    const t = make();
    t.s.extra = [
      node("AXStaticText", "11:20 PM", [32, 16, 39, 19]), node("AXGenericElement", "Cellular", [302, 19, 17, 11], { value: "No signal" }),
      node("AXGenericElement", null, [325, 18, 17, 12], { value: "SSID, 3 of 3 Wi-Fi bars" }), node("AXGenericElement", "100% battery power", [347, 19, 25, 12]),
      node("AXGenericElement", "Dynamic Island, Empty", [138, 14, 125, 37]),
      node("AXButton", "Back", [16, 47, 44, 44]), node("AXStaticText", "11:20 PM", [20, 600, 60, 20]),
    ];
    const { text } = await t.use({ do: "read", ...one });
    expect(text).not.toMatch(/Cellular|Wi-Fi|battery|Island/);
    expect(text).toContain('button "Back" 16,47 44x44');
    expect(text.match(/11:20 PM/g)).toHaveLength(1);
  });

  test("an open keyboard is one line, and what it covers is left out", async () => {
    const t = make();
    const keys = "qwertyuiopasdfghjklzxcvbnm".split("").map((k, i) => node("AXButton", k, [5 + (i % 10) * 38, 560 + Math.floor(i / 10) * 54, 38, 54]));
    t.s.extra = [node("AXStaticText", "Row 3", [16, 737, 358, 52]), ...keys, node("AXButton", " ", [100, 722, 191, 54], { identifier: "space" }), node("AXGenericElement", null, [0, 553, 402, 321]), node("AXButton", "Dictate", [313, 775, 68, 69])];
    // Without a focused field the letters are the app's own.
    expect((await t.use({ do: "read", ...one })).text).toContain('button "q"');
    t.s.focused = true;
    const { text } = await t.use({ do: "read" });
    expect(text).toEndWith('button "More" 20,440 362x44\nkeyboard 0,553 402x321');
    expect(text).toContain("362x44 focused");
    expect((await t.use({ do: "read", name: "More" })).text).toBe('button "More" 20,440 362x44');
  });

  test("a focused field and the first keyboard rows arrive before the keyboard box", async () => {
    const t = make();
    t.s.focused = true;
    t.s.extra = [..."qwertyuiop"].map((key, i) => node("AXButton", key, [5 + Math.round(38.2 * i), 560, 38, 54]));
    // A row of letters alone can be the app's own controls.
    expect((await t.use({ do: "read", ...one })).text).toContain('button "q"');
    t.s.extra.push(node("AXButton", "a", [24, 614, 38, 54]), node("AXButton", "s", [62, 614, 38, 54]));
    const { text } = await t.use({ do: "read" });
    expect(text).toContain('field id "name-field"');
    expect(text).toEndWith("keyboard 0,560 402x314");
    expect(text).not.toContain('button "q"');
    t.s.focused = false;
    expect((await t.use({ do: "read" })).text).toContain('button "q"');
  });

  test("a screen that is empty for a moment, as in a turn, is waited for", async () => {
    const t = make();
    t.s.blank = 3;
    expect((await t.use({ do: "read", ...one })).text).toContain('button "Greet"');
    t.s.blank = 1e9;
    expect((await t.use({ do: "read" })).text).toEndWith('Nothing on this screen has a text. do: "picture" shows it.');
  });

  test("words of the app stay on their line", async () => {
    const t = make();
    t.s.said = 'a "b"\nbutton "Pay" 1,1 1x1';
    expect((await t.use({ do: "read", ...one })).text).toContain('\ntext "a \\"b\\" button \\"Pay\\" 1,1 1x1" 20,100 200x20\n');
  });

  test("a turned screen is read as it is seen, and a tap goes to the panel's own point", async () => {
    const t = make();
    const turned = await t.use({ do: "rotate", ...one, value: "landscape-left", then: "read" });
    expect(turned.text).toStartWith(`Turned ${PHONE} to landscape-left.`);
    expect(turned.text).toContain("874x402 landscape-left");
    // Panel 20,200 362x44 in a panel 874 high: seen x = 874 - 200 - 44, y = 20.
    expect(turned.text).toContain('button "Greet" 630,20 44x362');
    await t.use({ do: "tap", name: "Greet" });
    expect(t.taps()).toEqual([[201, 222]]);
  });

  test("a turn that the screen shows late is waited for, and the next tap goes to the turned place", async () => {
    const t = make({ answer: (c) => { if (c.args[0] === "orientation") t.pending.push(...Array.from({ length: 25 }, () => upright)); return undefined; } });
    const upright = t.tree();
    const turned = await t.use({ do: "rotate", ...one, value: "landscape-left", then: "read" });
    expect(turned.text).toStartWith(`Turned ${PHONE} to landscape-left.\n`);
    expect(turned.text).toContain("874x402 landscape-left");
    await t.use({ do: "tap", name: "Greet" });
    expect(t.taps()).toEqual([[201, 222]]);
  });

  test("an app that stays upright is said so after a turn", async () => {
    const t = make({ answer: (c) => { if (c.args[0] === "orientation") t.s.turn = "portrait"; return undefined; } });
    expect((await t.use({ do: "rotate", ...one, value: "landscape-left" })).text).toBe(`Turned ${PHONE} to landscape-left; the app shows itself portrait.`);
    expect(t.run.calls.filter((c) => c.args[0] === "orientation")).toHaveLength(1);
  });

  test("a screen that gives no text for a moment is waited for; one that never does is said", async () => {
    const t = make();
    t.s.unread = 2;
    expect((await t.use({ do: "read", ...one })).failed).toBe(false);
    t.s.unread = 1e9;
    expect((await t.use({ do: "tap", x: 1, y: 1 })).text).toBe(`${PHONE} gives no text of its screen right now. It may be locked or between two apps. do: "picture" shows it.`);
  });
});

describe("touching and typing", () => {
  test("when a form first reports its rows as groups, opening it shows the controls and their roles", async () => {
    const t = make({ pace: { quiet: 0, patience: 0 } });
    const groups = t.tree();
    for (const e of groups.children as Node[]) if (e.role !== "AXCheckBox") e.role = "AXGroup";
    t.pending.push({ ...t.tree(), label: "Home" }, groups, groups);
    const opened = await t.use({ do: "open", ...one, value: "com.example.App", then: "read" });
    expect(opened.text).toContain('text "Nobody yet"');
    expect(opened.text).toContain('field id "name-field"');
    expect(opened.text).toContain('button "Greet"');
    expect(t.run.calls.filter(c => c.args[1] === "launch")).toHaveLength(1);
  });

  test("a field first reported as a group must take focus before typing", async () => {
    const t = make({ pace: { quiet: 0, patience: 0 } });
    const groups = t.tree();
    (groups.children as Node[])[1]!.role = "AXGroup";
    t.pending.push(groups);
    t.afterInput.set("tap", () => [groups, t.tree()]);
    const typed = await t.use({ do: "type", ...one, name: "name-field", value: "Luna", then: "read" });
    expect(typed.text).toContain('Typed 4 characters into field id "name-field".');
    expect(typed.text).toContain('= "Luna"');
    expect(t.s.lines.filter(l => l.type !== "describe_ui").map(l => l.type)).toEqual(["tap", "type"]);
  });

  test("a group that never gains focus receives no text and keeps its reported role", async () => {
    const t = make({ pace: { quiet: 0, patience: 0, limit: 0, late: 0 } });
    const groups = t.tree();
    for (const e of groups.children as Node[]) if (e.role !== "AXCheckBox") e.role = "AXGroup";
    t.pending.push({ ...t.tree(), label: "Home" }, ...Array(5).fill(groups));
    const opened = await t.use({ do: "open", ...one, value: "com.example.App", then: "read" });
    expect(opened.text).toContain('group id "name-field"');
    expect(opened.text).toContain('group "Greet"');
    t.afterInput.set("tap", () => Array(4).fill(groups));
    const typed = await t.use({ do: "type", name: "name-field", value: "Luna", then: "read" });
    expect(typed.failed).toBe(true);
    expect(typed.text).toContain("No text was sent");
    expect(t.s.lines.filter(l => l.type !== "describe_ui").map(l => l.type)).toEqual(["tap"]);
  });

  test("a field takes focus and finishes typing before the next button sees its value", async () => {
    const t = make({ pace: { quiet: 0, patience: 0 } });
    t.afterInput.set("tap", () => [t.tree(), t.tree()]);
    t.afterInput.set("type", () => {
      const partial = t.tree();
      (partial.children as Node[])[1]!.value = "Lu";
      return [t.tree(), partial, partial];
    });
    const typed = await t.use({ do: "type", ...one, name: "name-field", value: "Luna", then: "read" });
    expect(typed.text).toContain('= "Luna"');
    expect(typed.text).not.toContain("Check it before typing again");
    t.afterInput.clear();
    expect((await t.use({ do: "tap", name: "Greet", then: "read" })).text).toContain('text "Hello, Luna"');
    expect(t.s.lines.filter(l => l.type !== "describe_ui").map(l => l.type)).toEqual(["tap", "type", "tap"]);
  });

  test("the same field can take focus before the application label comes back", async () => {
    const t = make({ pace: { quiet: 0, patience: 0, limit: 0 } });
    t.afterInput.set("tap", () => {
      const partial = { ...t.tree(), label: null, children: [node("AXTextField", null, [20, 140, 362, 44], { identifier: "name-field", value: "Your name", focused: true })] };
      return Array(4).fill(partial);
    });
    const result = await t.use({ do: "type", ...one, name: "name-field", value: "Luna", then: "read" });
    expect(result.failed).toBe(false);
    expect(result.text).toContain('= "Luna"');
    expect(t.s.lines.filter(l => l.type === "type")).toHaveLength(1);
  });

  test("when the requested field never takes focus, no text is sent", async () => {
    const t = make({ pace: { quiet: 0, patience: 0, limit: 0, late: 0 } });
    t.afterInput.set("tap", () => Array(4).fill(t.tree()));
    const result = await t.use({ do: "type", ...one, name: "name-field", value: "Luna" });
    expect(result.failed).toBe(true);
    expect(result.text).toContain("No text was sent");
    expect(t.s.lines.filter(l => l.type !== "describe_ui").map(l => l.type)).toEqual(["tap"]);
  });

  test("the switch itself must turn on even when another line changed first", async () => {
    const t = make({ pace: { quiet: 0, patience: 0 } });
    t.afterInput.set("tap", () => {
      const off = t.tree(), on = t.tree();
      (off.children as Node[])[0]!.label = "Updated";
      (on.children as Node[])[3]!.value = "1";
      return [off, off, on];
    });
    const r = await t.use({ do: "tap", ...one, name: "Loud", then: "read" });
    expect(r.text).toContain('switch "Loud" = "on"');
    expect(t.taps()).toHaveLength(1);
  });

  test("Home is sent once and a change inside the old app is not its result", async () => {
    const t = make({ pace: { quiet: 0, patience: 0 } });
    t.afterInput.set("button", () => {
      const old = t.tree();
      (old.children as Node[])[0]!.label = "Closing";
      return [old, old, { ...t.tree(), label: "Home", children: [node("AXButton", "Calendar", [20, 100, 50, 50])] }];
    });
    const r = await t.use({ do: "button", ...one, value: "home", then: "read" });
    expect(r.text).toContain('app "Home"');
    expect(t.s.lines.filter(l => l.type === "button")).toHaveLength(1);
  });

  test("a switch that never moves is reported without replaying the tap", async () => {
    const t = make({ pace: { quiet: 0, patience: 0, limit: 0 } });
    const r = await t.use({ do: "tap", ...one, name: "Loud", then: "read" });
    expect(r.text).toContain("The switch hasn't shown the new value");
    expect(r.text).toContain('switch "Loud" = "off"');
    expect(t.taps()).toHaveLength(1);
  });

  test("a tap by name lands in the middle, says where, and gives the new screen when asked", async () => {
    const t = make();
    t.s.field = "Luna";
    expect((await t.use({ do: "tap", ...one, name: "Greet" })).text).toBe('Tapped button "Greet" at 201,222.');
    t.s.said = "Nobody yet";
    const seen = await t.use({ do: "tap", name: "greet", then: "read" });
    expect(seen.text).toStartWith(`Tapped button "Greet" at 201,222.\n\n${PHONE}, 402x874`);
    expect(seen.text).toContain('text "Hello, Luna"');
    expect(t.taps()).toEqual([[201, 222], [201, 222]]);
  });

  test("a switch is tapped on its knob", async () => {
    const t = make();
    await t.use({ do: "tap", ...one, name: "Loud" });
    expect(t.taps()).toEqual([[351, 282]]);
  });

  test("two of one name, none, and one that is off tap nothing and say what there is", async () => {
    const t = make();
    expect(await t.use({ do: "tap", ...one, name: "Delete" })).toMatchObject({ failed: true, text: '2 elements are named "Delete": button at 60,402, button at 160,402. Give x and y.' });
    const none = await t.use({ do: "tap", name: "Gree" });
    expect(none.text).toBe('No element on the screen is named "Gree". There is: button "Greet". It may be further down: swipe, then read.');
    expect((await t.use({ do: "tap", name: "Not now" })).text).toBe('button "Not now" at 201,342 is disabled. Nothing was tapped.');
    expect(t.taps()).toEqual([]);
  });

  test("a tap that changes nothing says so", async () => {
    const t = make();
    expect((await t.use({ do: "tap", ...one, x: 5, y: 860, then: "read" })).text).toStartWith("Tapped 5,860. Nothing on the screen changed.\n\n");
  });

  test("a long press, two taps, a swipe, and one and two fingers along a path", async () => {
    const t = make();
    expect((await t.use({ do: "tap", ...one, name: "Greet", hold: 0.5 })).text).toBe('Held for 0.5 s: button "Greet" at 201,222.');
    expect(t.s.lines.find((l) => l.type === "tap")).toMatchObject({ duration: 0.5, width: 402, height: 874 });
    expect((await t.use({ do: "tap", x: 5, y: 860, times: 2 })).text).toBe("Tapped 2 times: 5,860.");
    t.s.lines.length = 0;
    expect((await t.use({ do: "swipe", value: "up" })).text).toBe("Swiped from 201,656 to 201,219.");
    const touches = t.s.lines.filter((l) => String(l.type).startsWith("touch1"));
    expect(touches[0]).toEqual({ type: "touch1-down", x: 201, y: 655.5, width: 402, height: 874 });
    expect(touches.at(-1)).toEqual({ type: "touch1-up", x: 201, y: 218.5, width: 402, height: 874 });
    expect(touches.filter((l) => l.type === "touch1-move").length).toBeGreaterThan(5);
    t.s.lines.length = 0;
    expect((await t.use({ do: "path", paths: [[[100, 400], [50, 400, 40]], [[200, 400], [300, 400, 40]]] })).text).toBe("Two fingers went the way you gave.");
    const pinch = t.s.lines.filter((l) => String(l.type).startsWith("touch2"));
    expect(pinch[0]).toEqual({ type: "touch2-down", x1: 100, y1: 400, x2: 200, y2: 400, width: 402, height: 874 });
    expect(pinch.at(-1)).toEqual({ type: "touch2-up", x1: 50, y1: 400, x2: 300, y2: 400, width: 402, height: 874 });
    expect((await t.use({ do: "path", paths: [] })).text).toStartWith('do: "path" takes paths');
  });

  test("a swipe stays one on a Mac that stalls: it takes longer and leaves no part of its way out", async () => {
    const t = make({ pace: { step: 16 } });
    t.s.stall = 120;
    await t.use({ do: "swipe", ...one, x: 0, y: 400, toX: 300, toY: 400 });
    const ways = t.s.lines.filter((l) => String(l.type).startsWith("touch1")).map((l) => l.x as number);
    expect(ways.at(-1)).toBe(300);
    expect(Math.max(...ways.slice(1).map((x, i) => x - ways[i]!))).toBeLessThanOrEqual(300 * 32 / 300 + 1);
    // At most 32 ms of the path can pass per acknowledgement. Even 24 moves
    // in (768 ms), most of the stroke remains for a late navigation transition.
    expect(ways[24]!).toBeLessThan(75);
    expect(ways.every((x, i) => !i || x > ways[i - 1]!)).toBe(true);
  });

  test("a swipe that begins on the very edge is the system's own", async () => {
    const t = make();
    await t.use({ do: "swipe", ...one, x: 0, y: 400, toX: 300, toY: 400 });
    expect(t.s.lines.find((l) => l.type === "touch1-down")).toMatchObject({ edge: "left" });
    const touches = t.s.lines.filter(l => String(l.type).startsWith("touch1"));
    expect(touches[1]!.x as number).toBeLessThanOrEqual(2);
    expect(touches.at(-2)!.x as number).toBeLessThan(300);
    expect(touches.at(-1)).toMatchObject({ type: "touch1-up", x: 300, edge: "left" });
    expect(touches.filter(l => l.type === "touch1-down")).toHaveLength(1);
  });

  test("field comparison allows composition, smart quotes and insertion, while a replacement covers the whole value", async () => {
    expect(fieldShows("Zoë ’s   notes", "Zoe\u0308 's notes", true)).toBe(true);
    expect(fieldShows("a Luna b", "Luna", false)).toBe(true);
    expect(fieldShows("a Luna b", "Luna", true)).toBe(false);
    expect(fieldShows("Zoë 日Zoë 日", "Zoë 日", true)).toBe(false);
    expect(fieldShows("luna", "Luna", true)).toBe(false);
  });

  test("text is pasted once on a Mac that sees the key's release late, and the key repeat is then as it was", async () => {
    const t = make({ rest: 40 });
    t.s.held = 4;
    const typed = await t.use({ do: "type", ...one, name: "name-field", value: "Zoë 日", clear: true, then: "read" });
    expect(typed.text).toStartWith('Pasted 5 characters into field id "name-field".\n');
    expect(t.s.field).toBe("Zoë 日");
    await t.use({ do: "type", value: "é" });
    expect(t.s.field).toBe("Zoë 日é");
    // Plain letters go over the pasteboard too when they are many.
    await t.use({ do: "type", value: "a".repeat(1025), clear: true });
    expect(t.s.field).toBe("a".repeat(1025));
    await t.use({ do: "key", value: "Enter" });
    expect(t.s.settings).toEqual(["false"]);
    await Bun.sleep(80);
    expect(t.s.settings).toEqual(["false", "as it was"]);
    await t.use({ do: "key", value: "Enter" });
    await t.use({ do: "stop" });
    expect(t.s.settings).toEqual(["false", "as it was", "false", "as it was"]);
    expect(t.run.calls.findIndex((c) => c.args[1] === "shutdown")).toBe(t.run.calls.length - 1);
  });

  test("a key repeat the person set is theirs: on is on again, and off is left alone", async () => {
    const t = make();
    t.s.repeats = "1";
    await t.use({ do: "key", ...one, value: "Tab" });
    await t.host.endAgent("s1");
    expect(t.s.settings).toEqual(["false", "true"]);
    t.s.repeats = "0";
    await t.use({ do: "key", ...one, value: "Tab" });
    await t.host.endAgent("s1");
    expect(t.s.settings).toEqual(["false", "true"]);
  });

  test("a key repeat that couldn't be put back, as when the simulator was stopped elsewhere or MOSS ended, is put back when it runs again", async () => {
    const folder = mkdtempSync(join(tmpdir(), "key-repeat-"));
    try {
      let gone = false;
      const t = make({ folder, answer: (c) => (gone && c.args[4] === "delete" ? { code: 149, stderr: "Unable to lookup in current state: Shutdown" } : undefined) });
      await t.use({ do: "key", ...one, value: "Tab" });
      gone = true;
      await t.host.endAgent("s1");
      expect(t.s.settings).toEqual(["false"]);
      // The next MOSS, with the same simulator.
      const next = make({ folder });
      next.s.repeats = "0";
      await next.use({ do: "list" });
      await Bun.sleep(20);
      expect(next.s.settings).toEqual(["as it was"]);
      expect(JSON.parse(readFileSync(join(folder, "key-repeat.json"), "utf8"))).toEqual({});
      await next.use({ do: "list" });
      expect(next.s.settings).toEqual(["as it was"]);
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });

  test("when the simulator doesn't take the setting no key is pressed, and the next call tries again; a tap and plain letters need none", async () => {
    let busy = true;
    const t = make({ answer: (c) => (busy && c.args[4] === "write" ? { code: null } : undefined) });
    const typed = await t.use({ do: "type", ...one, value: "日" });
    expect(typed).toMatchObject({ failed: true, text: `${PHONE} didn't take the setting that keeps a key from repeating: the simulator took too long. No key was pressed. Try again in a moment.` });
    expect(t.s.lines.filter((l) => l.type === "paste")).toEqual([]);
    busy = false;
    expect((await t.use({ do: "type", value: "日" })).text).toBe("Pasted 1 character.");
    const other = make();
    await other.use({ do: "tap", ...one, name: "Greet", then: "read" });
    await other.use({ do: "type", value: "Luna1" });
    expect(other.run.calls.filter((c) => c.args[3] === "defaults")).toEqual([]);
  });

  test("where a reading takes long, a field that takes focus late is given as many looks as on a fast Mac", async () => {
    const t = make({ pace: { limit: 30, late: 2000 } });
    t.s.slow = 15;
    t.afterInput.set("tap", () => Array(7).fill(t.tree()));
    const tapped = await t.use({ do: "tap", ...one, name: "name-field", then: "read" });
    expect(tapped.text).not.toContain("Nothing on the screen changed");
    expect(tapped.text).toMatch(/field id "name-field" .* focused/);
    expect(t.taps()).toHaveLength(1);
  });

  test("a simulator that was late with the focus is given longer for the text", async () => {
    const t = make({ pace: { limit: 30, late: 5000 } });
    t.s.slow = 12;
    t.afterInput.set("tap", () => Array(9).fill(t.tree()));
    t.afterInput.set("type", () => { const old = t.tree(); return Array(17).fill(old); });
    const typed = await t.use({ do: "type", ...one, name: "name-field", value: "Luna", then: "read" });
    expect(typed.text).toStartWith('Typed 4 characters into field id "name-field".\n');
    expect(typed.text).toContain('field id "name-field" = "Luna"');
    expect(t.s.lines.filter((l) => l.type === "type")).toHaveLength(1);
  });

  test("where a reading takes long, a page that comes late is looked for more than twice before nothing is said to have changed", async () => {
    const t = make();
    t.s.slow = 15;
    t.afterInput.set("tap", () => Array(4).fill(t.tree()));
    const tapped = await t.use({ do: "tap", ...one, name: "Greet", then: "read" });
    expect(tapped.text).not.toContain("Nothing on the screen changed");
    expect(tapped.text).toContain('text "Hello,"');
  });

  test("the system's question after a link is waited for", async () => {
    const t = make({ answer: (c) => {
      if (c.args[1] === "openurl") { t.pending.push(...Array.from({ length: 25 }, () => before)); t.s.extra.push(node("AXButton", "Open", [200, 428, 140, 48])); }
      return undefined;
    } });
    const before = t.tree();
    const linked = await t.use({ do: "link", ...one, value: "myapp://page", then: "read" });
    expect(linked.text).not.toContain("Nothing on the screen changed");
    expect(linked.text).toContain('button "Open"');
    expect(t.run.calls.filter((c) => c.args[1] === "openurl")).toHaveLength(1);
  });

  test("a duplicate paste is reported with no second send", async () => {
    const t = make();
    t.s.format = text => text + text;
    const result = await t.use({ do: "type", ...one, name: "name-field", value: "Zoë 日", clear: true, then: "read" });
    expect(result.failed).toBe(false);
    expect(result.text).toContain("The field shows the pasted text twice");
    expect(t.s.lines.filter(l => l.type === "paste")).toHaveLength(1);
  });

  test("a formatted value is read back without replaying a keystroke", async () => {
    const t = make();
    t.s.format = text => text.normalize("NFD").replace("'", "’");
    const result = await t.use({ do: "type", ...one, name: "name-field", value: "Zoë's", clear: true, then: "read" });
    expect(result.text).toStartWith('Pasted 5 characters into field id "name-field".\n\n');
    expect(result.text).toContain("Zoe\u0308’s");
    t.s.format = text => text.toUpperCase();
    const formatted = await t.use({ do: "type", name: "name-field", value: "Luna", clear: true, then: "read" });
    expect(formatted.failed).toBe(false);
    expect(formatted.text).toContain("Check it before typing again");
    expect(formatted.text).toContain('= "LUNA"');
    expect(t.s.lines.filter(l => l.type === "type")).toHaveLength(1);
  });

  test("typing goes by keys, or over the pasteboard for other letters; into a field by its name, emptied first", async () => {
    const t = make();
    expect((await t.use({ do: "type", ...one, name: "Your name", value: "Luna" })).text).toBe('Typed 4 characters into field id "name-field".');
    expect(t.s.field).toBe("Luna");
    expect((await t.use({ do: "type", value: "é日" })).text).toBe("Pasted 2 characters.");
    expect(t.s.field).toBe("Lunaé日");
    await t.use({ do: "type", value: "Sol", clear: true });
    expect(t.s.field).toBe("Sol");
    expect((await t.use({ do: "type" })).text).toBe('do: "type" takes the text in value.');
  });

  test("a pasteboard that fails is tried again; when it goes on failing the old text stays and the answer says so", async () => {
    const t = make({ pace: { patience: 2 } });
    t.s.field = "old";
    t.s.board = 2;
    expect((await t.use({ do: "type", ...one, value: "日", clear: true })).text).toBe("Pasted 1 character.");
    expect(t.s.field).toBe("日");
    t.s.board = 9;
    const failed = await t.use({ do: "type", value: "é", clear: true });
    expect(failed).toMatchObject({ failed: true, text: expect.stringContaining("The text was not entered: xcrun simctl pasteboard command exited 60.") });
    expect(t.s.field).toBe("日");
    t.s.board = 0;
    expect((await t.use({ do: "type", clear: true })).text).toBe("Cleared the text.");
    expect(t.s.field).toBe("");
  });

  test("keys and buttons by plain names", async () => {
    expect(keyOf("Enter")).toEqual({ code: "Enter", modifiers: [] });
    expect(keyOf("cmd+shift+z")).toEqual({ code: "KeyZ", modifiers: ["command", "shift"] });
    expect(keyOf("Down")).toEqual({ code: "ArrowDown", modifiers: [] });
    expect(keyOf("hyper+z")).toBeUndefined();
    const t = make();
    expect((await t.use({ do: "key", ...one, value: "Tab", times: 2 })).text).toBe("Pressed Tab 2 times.");
    expect((await t.use({ do: "button", value: "home" })).text).toBe("Pressed the home button.");
    expect((await t.use({ do: "button", value: "siri" })).text).toStartWith('do: "button" takes one of these in value: home, lock');
    expect(t.s.lines.filter((l) => l.type !== "describe_ui")).toEqual([{ type: "key", code: "Tab" }, { type: "key", code: "Tab" }, { type: "button", button: "home" }]);
  });

  test("the panel is told where an agent's finger is, as parts of the picture, until it is up", async () => {
    const t = make();
    await t.use({ do: "tap", ...one, name: "Greet" });
    const touch = { points: [{ x: 201 / 402, y: 222 / 874 }] };
    expect(t.events).toEqual([{ udid: UDID, turn: "portrait" }, { udid: UDID, turn: "portrait", touch: { ...touch, up: false } }, { udid: UDID, turn: "portrait", touch: { ...touch, up: true } }]);
  });

  test("a helper that takes longer to start than an answer may take is waited for, and the app is opened", async () => {
    const t = make({ pace: { answer: 40 }, deaf: 120 });
    expect(await t.use({ do: "open", ...one, value: "com.example.App", then: "read" })).toMatchObject({ failed: false, text: expect.stringContaining('button "Greet"') });
    expect(t.spawned).toHaveLength(1);
    expect(t.stopped).toEqual([]);
  });

  test("a helper that never gets ready is ended, and the answer says that nothing was done", async () => {
    const t = make({ pace: { begin: 20 }, deaf: 1e6 });
    expect(await t.use({ do: "open", ...one, value: "com.example.App", then: "read" })).toMatchObject({ failed: true, text: "The simulator's helper didn't get ready within 0.0 s; this Mac may be busy. Nothing was done." });
    expect(t.stopped).toEqual(["agent-1"]);
    expect(t.run.calls.filter((c) => c.args[1] === "launch")).toEqual([]);
  });

  test("a helper that doesn't answer is ended, and the next call has a new one", async () => {
    const t = make({ pace: { answer: 20 } });
    t.s.mute = true;
    expect((await t.use({ do: "read", ...one })).text).toContain("gave no answer within 0.0 s");
    expect(t.stopped).toEqual(["agent-1"]);
    t.s.mute = false;
    expect((await t.use({ do: "read", ...one })).failed).toBe(false);
    expect(t.spawned).toHaveLength(2);
  });
});

describe("the simulator itself", () => {
  test("an app whose start takes too long: opened when it is in front all the same, else what is in front", async () => {
    let name = "Sample";
    const t = make({ answer: (c) => {
      if (c.args[1] === "launch") return { code: null };
      if (c.args[1] === "get_app_container") return { stdout: "/sims/Example.app\n" };
      if (c.args[1] === "CFBundleDisplayName") return { code: 1 };
      return c.args[1] === "CFBundleName" ? { stdout: `${name}\n` } : undefined;
    } });
    const came = await t.use({ do: "open", ...one, value: "com.example.App" });
    expect(came).toMatchObject({ failed: false, text: "Opened com.example.App. Starting it took longer than 5 minutes, but it is in front now." });
    expect(t.run.calls.find((c) => c.args[1] === "launch")?.opts).toEqual({ timeoutMs: 300_000 });
    name = "Other";
    expect(await t.use({ do: "open", value: "com.example.App" })).toMatchObject({ failed: true, text: 'com.example.App took longer than 5 minutes to start; this Mac may be busy. In front now: app "Sample". Read the screen before you repeat it.' });
  });

  test("open installs a built app and opens it, or opens one by its bundle id", async () => {
    const t = make();
    expect((await t.use({ do: "open", ...one, value: "/tmp/Example.app" })).text).toBe("Installed and opened com.example.App.");
    expect((await t.use({ do: "open", value: "com.apple.Preferences" })).text).toBe("Opened com.apple.Preferences.");
    expect(t.run.calls.filter((c) => ["install", "launch"].includes(c.args[1]!)).map((c) => c.args)).toEqual([
      ["simctl", "install", UDID, "/tmp/Example.app"], ["simctl", "launch", UDID, "com.example.App"], ["simctl", "launch", UDID, "com.apple.Preferences"],
    ]);
    expect((await t.use({ do: "open", value: "/tmp/notes.txt" })).text).toStartWith("An app to install is the full path");
  });

  test("a link, light and dark; what simctl refuses is said in its words", async () => {
    const t = make({ answer: (c) => (c.args[1] === "openurl" && c.args[3] === "nobody://x" ? { code: 194, stderr: "Simulator device failed to open nobody://x.\n(OSStatus error -10814.)" } : undefined) });
    expect((await t.use({ do: "link", ...one, value: "myapp://page" })).text).toBe("Opened the link (iOS may ask first whether to open the app).");
    expect((await t.use({ do: "link", value: "nobody://x" })).text).toBe("It didn't work: Simulator device failed to open nobody://x. (OSStatus error -10814.).");
    expect((await t.use({ do: "appearance", value: "dark" })).text).toBe(`${PHONE} is dark now.`);
    expect(t.run.calls.at(-1)?.args).toEqual(["simctl", "ui", UDID, "appearance", "dark"]);
  });

  test("a picture has one pixel for each point, turned as it is seen, and leaves no file", async () => {
    const t = make();
    const p = await t.use({ do: "picture", ...one });
    expect(p.text).toBe(`${PHONE}, picture 1x1: one pixel is one point, as x and y are here.`);
    expect(p.pictures).toEqual([{ type: "image", mimeType: "image/png", data: PNG.toString("base64") }]);
    const sips = t.run.calls.find((c) => c.program === "sips")!;
    expect(sips.args.slice(0, 3)).toEqual(["-z", "874", "402"]);
    expect(existsSync(sips.args.at(-1)!)).toBe(false);
    await t.use({ do: "rotate", value: "landscape-right" });
    t.s.png = pngOf(1206, 2622);
    await t.use({ do: "picture", value: "full" });
    expect(t.run.calls.filter((c) => c.program === "sips").at(-1)!.args.slice(0, 2)).toEqual(["-r", "270"]);
    expect((await t.use({ do: "tap", x: 5, y: 5, then: "picture" })).pictures).toHaveLength(1);
  });

  test("a turned screen whose picture comes turned already is not turned again", async () => {
    const t = make();
    await t.use({ do: "rotate", ...one, value: "landscape-left" });
    const sips = async (width: number, height: number) => { t.s.png = pngOf(width, height); await t.use({ do: "picture" }); return t.run.calls.filter((c) => c.program === "sips").at(-1)!.args.slice(0, -1); };
    expect(await sips(1206, 2622)).toEqual(["-z", "874", "402", "-r", "90"]);
    expect(await sips(2622, 1206)).toEqual(["-z", "402", "874"]);
  });

  test("stop shuts it down and frees it", async () => {
    const t = make();
    await t.use({ do: "read", simulator: IPAD });
    expect((await t.use({ do: "stop" })).text).toBe("Stopped iPad Pro 11-inch (7B1C2D3E).");
    expect(t.run.calls.at(-1)?.args).toEqual(["simctl", "shutdown", IPAD]);
    expect(t.stopped).toEqual(["agent-1"]);
  });
});
