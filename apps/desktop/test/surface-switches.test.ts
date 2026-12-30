// A plugin's window on the screen opens by the person's switches: closed until they are read, and not gone for a moment while they are read again.
import { describe, expect, test } from "bun:test";
import { linesHere } from "../src/main/tray-menu";
import { SurfaceSwitches, type SwitchView } from "../src/main/surface-switches";

const settle = () => new Promise((r) => setTimeout(r, 1));
function rig() {
  const asked: { plugin: string; answer(v: readonly SwitchView[]): void; fail(): void }[] = [];
  let changes = 0;
  const later: { fn(): void; ms: number }[] = [];
  const s = new SurfaceSwitches({ ask: (plugin) => new Promise((answer, no) => { asked.push({ plugin, answer, fail: () => no(new Error("gone")) }); }), changed: () => { changes++; }, failed: () => {}, later: (fn, ms) => { later.push({ fn, ms }); } });
  return { s, asked, later, changes: () => changes, on: () => s.of("acme")?.get("shows") };
}

describe("the switches of a window on the screen", () => {
  test("never read is not known; read, a bot's counts when it is on for any bot", async () => {
    const r = rig();
    expect(r.s.of("acme")).toBeUndefined();
    r.s.read("acme");
    expect(r.s.of("acme")).toBeUndefined();
    r.asked[0]!.answer([{ key: "shows", value: true }, { key: "own", scope: "bot", someBot: true }, { key: "none", scope: "bot", value: true }]);
    await settle();
    expect([[...r.s.of("acme")!], r.changes()]).toEqual([[["shows", true], ["own", true], ["none", false]], 1]);
  });
  test("read again, with the plugins or after a change, what was read holds until the answer; one that fails changes nothing", async () => {
    const r = rig();
    r.s.read("acme");
    r.asked[0]!.answer([{ key: "shows", value: true }]);
    await settle();
    r.s.again(["acme", "acme"]);
    expect([r.asked.length, r.on()]).toEqual([2, true]);
    r.asked[1]!.fail();
    await settle();
    expect(r.on()).toBe(true);
    r.s.read("acme");
    // Changed once more before the answer: that answer isn't the last word.
    r.s.read("acme");
    r.asked[2]!.answer([{ key: "shows", value: true }]);
    await settle();
    expect(r.asked.length).toBe(4);
    r.asked[3]!.answer([{ key: "shows", value: false }]);
    await settle();
    expect(r.on()).toBe(false);
  });
  test("one that isn't answered is asked again soon, later each time, until it is", async () => {
    const r = rig();
    r.s.read("acme");
    for (let i = 0; i < 3; i++) { r.asked[i]!.fail(); await settle(); r.later[i]!.fn(); }
    expect([r.later.map((l) => l.ms), r.s.of("acme")]).toEqual([[2_000, 4_000, 8_000], undefined]);
    r.asked[3]!.answer([{ key: "shows", value: true }]);
    await settle();
    expect([r.on(), r.later.length]).toEqual([true, 3]);
  });
  test("a first read that failed waits for its time, however often its window is looked at; a change the person made asks at once", async () => {
    const r = rig();
    r.s.first("acme");
    r.asked[0]!.fail();
    await settle();
    for (let i = 0; i < 5; i++) r.s.first("acme");
    expect([r.asked.length, r.later.map((l) => l.ms), r.changes()]).toEqual([1, [2_000], 0]);
    r.s.read("acme");
    r.asked[1]!.answer([{ key: "shows", value: true }]);
    await settle();
    r.later[0]!.fn();
    r.s.first("acme");
    expect([r.asked.length, r.on()]).toEqual([2, true]);
  });
  test("a plugin that is gone is forgotten: back again, its window waits for its switches", async () => {
    const r = rig();
    r.s.read("acme");
    r.asked[0]!.answer([{ key: "shows", value: true }]);
    await settle();
    r.s.again([]);
    expect(r.s.of("acme")).toBeUndefined();
  });
});

test("the tray has a window's line only while that window is open; a command's line always", () => {
  const lines = [{ ref: "moss/character#put-away", surface: "moss/character#on-screen" }, { ref: "moss/pill#put-away", surface: "moss/pill#pill" }, { ref: "acme#sync" }];
  expect(linesHere(lines, new Set(["moss/pill#pill"])).map((l) => l.ref)).toEqual(["moss/pill#put-away", "acme#sync"]);
  expect(linesHere(lines, new Set(["moss/pill#pill", "moss/character#on-screen"]))).toEqual(lines);
});
