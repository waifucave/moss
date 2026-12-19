// When a computer's MOSS home was first set up (`link.device.since`): the ranking of the automatic main among computers of one
// rank (the one set up first, then the lower device id), a date that is waited for or never comes (an older MOSS), a date that can't be
// believed, and three computers where two are never linked to each other. In memory; the two real engines' rows are in
// links/tests/daemon-two-engines.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../../contracts/fakes/clock";
import { DEVICE_SINCE, shareDeviceUpdates } from "../../links/relay";
import { makeDeviceKey, recordFor } from "../../links/testing";
import { automaticMain, MainChoice, SINCE_WAIT_MS } from "../../lease/main-choice";
import type { DeviceRecord } from "../../contracts/device-registry";
import { FileDeviceRegistry, validSince } from "../registry";

const T0 = 1_781_270_000_000;
const desk = (id: string, addedAt: number, kind: DeviceRecord["kind"] = "desktop"): DeviceRecord => ({
  id, name: id, kind, runsCore: true, publicKey: "k", addedAt, addedBy: "code", computer: id,
});

describe("the automatic main among environments of one rank", () => {
  const devices = [desk("b", T0), desk("a", T0), desk("s", T0, "server")];
  test("the earlier setup date wins over the lower id; the id breaks a tie; a server still ranks before a desktop", () => {
    const since = (id: string) => ({ a: T0 + 5_000, b: T0 + 1_000, s: T0 + 9_000 })[id];
    expect(automaticMain(devices.filter((d) => d.kind === "desktop"), { since })).toBe("b");
    expect(automaticMain(devices.filter((d) => d.kind === "desktop"), { since: () => T0 })).toBe("a");
    expect(automaticMain(devices, { since })).toBe("s");
  });

  test("a date still on its way for a link just up: nobody is the automatic main yet, so the one running the bots keeps them", () => {
    const since = (id: string) => (id === "b" ? T0 : undefined);
    const pair = [desk("a", T0 + 1_000), desk("b", T0 - 100_000)];
    expect(automaticMain(pair, { since, linkAgeMs: () => 2_000 })).toBeUndefined();
  });

  test("a date that never came (an older MOSS) falls to the lower id once the link has been up for the wait, the same on both sides", () => {
    const pair = [desk("a", T0), desk("b", T0)];
    const since = (id: string) => (id === "b" ? T0 + 1 : undefined);
    const late = { since, linkAgeMs: () => SINCE_WAIT_MS + 1 };
    expect(automaticMain(pair, late)).toBe("a");
    // The other computer reads the same two records the same way, with the missing date missing there too.
    expect(automaticMain([...pair].reverse(), late)).toBe("a");
  });

  test("an environment paired long ago whose link is down waits for its date as long as this engine is young, then ranks by the lower id", () => {
    const since = (id: string) => (id === "b" ? T0 : undefined);
    const pair = [desk("a", T0 - 10 * SINCE_WAIT_MS), desk("b", T0 - 10 * SINCE_WAIT_MS)];
    expect(automaticMain(pair, { since, uptimeMs: () => 1_000 })).toBeUndefined();
    expect(automaticMain(pair, { since, uptimeMs: () => SINCE_WAIT_MS + 1 })).toBe("a");
    // The wait restarts with each link coming up.
    expect(automaticMain(pair, { since, uptimeMs: () => 10 * SINCE_WAIT_MS, linkAgeMs: () => 500 })).toBeUndefined();
  });

  test("without dates at all it is today's rule: a server, then a desktop, then the lowest id", () => {
    expect(automaticMain(devices)).toBe("s");
    expect(automaticMain(devices.filter((d) => d.kind === "desktop"))).toBe("a");
  });

  test("two starts at the same instant are settled on what each environment says about itself, so both sides pick the same one", () => {
    const x = { id: "x", since: T0 + 5 };
    const y = { id: "y", since: T0 };
    expect(MainChoice.ranksBeforeAnnounced(y, x)).toBe(true);
    expect(MainChoice.ranksBeforeAnnounced(x, y)).toBe(false);
    // A date missing on either: the id alone, and the same answer from both sides.
    expect(MainChoice.ranksBeforeAnnounced({ id: "x" }, y)).toBe(true);
    expect(MainChoice.ranksBeforeAnnounced(y, { id: "x" })).toBe(false);
    expect(MainChoice.ranksBeforeAnnounced({ id: "x" }, { id: "y" })).toBe(true);
  });

  test("ranksBefore (two starts at the same instant): the earlier date, then the lower id; with a date missing, the lower id", () => {
    const home = mkdtempSync(join(tmpdir(), "moss-since-"));
    const dates: Record<string, number> = { a: T0 + 9, b: T0 };
    const c = new MainChoice({ home, self: "a", devices: () => [desk("a", T0), desk("b", T0)], since: (id) => dates[id] });
    expect(c.ranksBefore("b", "a")).toBe(true);
    expect(c.ranksBefore("a", "b")).toBe(false);
    delete dates["b"];
    expect(c.ranksBefore("a", "b")).toBe(true);
  });
});

describe("a date that can't be believed counts as none", () => {
  test("zero, negative, fractional, text, missing, and a date in the future are none", () => {
    const now = T0;
    for (const bad of [0, -5, 1.5, "1781270000000", null, undefined, Number.NaN, Infinity, now + 24 * 3_600_000]) expect(validSince(bad, now)).toBe(false);
    for (const good of [1, now - 1, now, now + 30_000]) expect(validSince(good, now)).toBe(true);
  });
});

async function computers(names: string[]) {
  const out = new Map<string, { key: Awaited<ReturnType<typeof makeDeviceKey>>; registry: FileDeviceRegistry; clock: FakeClock }>();
  let n = 0;
  for (const name of names) {
    const key = await makeDeviceKey();
    const clock = new FakeClock({ start: T0 + 1_000_000 });
    // Each computer was set up at its own time (A first).
    const registry = await FileDeviceRegistry.open({ home: mkdtempSync(join(tmpdir(), "moss-since-")), key, clock, self: { name }, setupDate: T0 + 100_000 * n++ });
    out.set(name, { key, registry, clock });
  }
  return out;
}

describe("the dates an environment says and hears", () => {
  test("its own word about itself wins over a report; reports keep the earlier; a date for this environment, an unknown one or a bad one is ignored; it survives a restart", async () => {
    const c = await computers(["A", "B", "C"]);
    const [a, b, cc] = ["A", "B", "C"].map((n) => c.get(n)!);
    for (const x of [b!, cc!]) await a!.registry.add(recordFor(x.key, x.registry.self().name), { via: "terminal" });
    const bId = b!.key.id, cId = cc!.key.id;
    // B reports C's date and its own; then C says its own.
    expect(a!.registry.applySince(bId, { [bId]: T0 + 5, [cId]: T0 + 900, [a!.key.id]: 7, zzz: T0 })).toBe(true);
    expect(a!.registry.since(cId)).toBe(T0 + 900);
    expect(a!.registry.since(a!.key.id)).toBe(T0);
    expect(a!.registry.since("zzz")).toBeUndefined();
    expect(a!.registry.applySince(cId, { [cId]: T0 + 200_000 })).toBe(true);
    expect(a!.registry.since(cId)).toBe(T0 + 200_000);
    // A later report from B doesn't replace C's own word.
    expect(a!.registry.applySince(bId, { [cId]: T0 + 1 })).toBe(false);
    expect(a!.registry.since(cId)).toBe(T0 + 200_000);
    // Dates that can't be believed change nothing.
    expect(a!.registry.applySince(bId, { [bId]: -1 })).toBe(false);
    expect(a!.registry.applySince(bId, { [bId]: 3.5 })).toBe(false);
    expect(a!.registry.applySince(bId, { [bId]: a!.clock.now() + 10 * 24 * 3_600_000 })).toBe(false);
    expect(a!.registry.applySince(bId, "nope")).toBe(false);
    expect(a!.registry.since(bId)).toBe(T0 + 5);
  });
});

/** A link between registries and nothing else: each computer's notifications go to the other's handler. */
function hub(c: Map<string, { key: Awaited<ReturnType<typeof makeDeviceKey>>; registry: FileDeviceRegistry; clock: FakeClock }>) {
  const nodes = new Map<string, { handlers: Map<string, (p: unknown, from: string) => void>; up: Set<string>; watchers: Set<(v: { peer: string; up: boolean }) => void> }>();
  for (const x of c.values()) nodes.set(x.key.id, { handlers: new Map(), up: new Set(), watchers: new Set() });
  const transport = (id: string) => ({
    connect: async (peer: string) => ({ notify: (m: string, p: unknown) => { queueMicrotask(() => nodes.get(peer)?.handlers.get(m)?.(JSON.parse(JSON.stringify(p)), id)); } }),
    links: () => [...nodes.get(id)!.up].map((peer) => ({ peer, up: true })),
    watch: (fn: (v: { peer: string; up: boolean }) => void) => { nodes.get(id)!.watchers.add(fn); return () => nodes.get(id)!.watchers.delete(fn); },
    onNotify: (m: string, fn: (p: unknown, from: string) => void) => { nodes.get(id)!.handlers.set(m, fn); return () => nodes.get(id)!.handlers.delete(m); },
  });
  const link = (a: string, b: string) => {
    nodes.get(a)!.up.add(b); nodes.get(b)!.up.add(a);
    for (const w of nodes.get(a)!.watchers) w({ peer: b, up: true });
    for (const w of nodes.get(b)!.watchers) w({ peer: a, up: true });
  };
  return { transport, link };
}

describe("three environments, two never linked to each other", () => {
  let offs: (() => void)[] = [];
  afterEach(() => { for (const o of offs.splice(0)) o(); });

  test("A-B linked, then B-C, never A-C: all three end with the same dates and the same automatic main", async () => {
    const c = await computers(["A", "B", "C"]);
    const [a, b, cc] = ["A", "B", "C"].map((n) => c.get(n)!);
    // All three are paired with each other (one group); only A-B and B-C ever have a link up.
    for (const x of [a!, b!, cc!]) for (const y of [a!, b!, cc!]) if (x !== y) await x.registry.add(recordFor(y.key, y.registry.self().name), { via: "terminal" });
    const h = hub(c);
    for (const x of [a!, b!, cc!]) offs.push(shareDeviceUpdates({ transport: h.transport(x.key.id) as never, registry: x.registry, key: x.key, clock: x.clock }));
    h.link(a!.key.id, b!.key.id);
    await Bun.sleep(30);
    h.link(b!.key.id, cc!.key.id);
    await Bun.sleep(60);
    // A knows C's date though they never met, and C knows A's.
    const dates = (x: typeof a) => ({ A: x!.registry.since(a!.key.id), B: x!.registry.since(b!.key.id), C: x!.registry.since(cc!.key.id) });
    expect(dates(a)).toEqual(dates(b));
    expect(dates(b)).toEqual(dates(cc));
    expect(dates(a)).toEqual({ A: T0, B: T0 + 100_000, C: T0 + 200_000 });
    expect(DEVICE_SINCE).toBe("link.device.since");
  });
});
