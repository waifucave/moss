// The main computer's methods (`main.get`, `main.set`, `main.handOver`) and its `lease_changed` events, over two
// account-less daemons whose lease lives on their group's record at a local stand-in for the handshake. Choosing this
// computer is the user's terminal at once, or a sealed card from the app; choosing another one of the person's group is
// one card, where they press; an older MOSS shows its own. And the methods of the devices' one group: leave, add back, and
// what a paired phone reads to link with each environment.
import { fsWriteIo } from "../../file-writes";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Caller, DEVICES_METHODS } from "@waifucave/moss-protocol";
import { SystemClock } from "../../clock/system-clock";
import { type ApprovalRequest, deviceMayHaveCard } from "../../contracts/approval-broker";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { toBase64 } from "../../identity/bytes";
import { generateEd25519 } from "../../identity/keys";
import { HandshakeClient } from "../../links/handshake";
import { startFakeHandshake } from "../../links/handshake-fake";
import { MemoryNetwork } from "../../links/memory-wire";
import { decode, encode } from "../../links/codec";
import { frame, FrameReader } from "../../links/frames";
import { phoneBinding, phoneGrant, phoneIntroduction } from "../../links/phone-app";
import { ALPN_PHONE_APP } from "../../links/wire";
import { slowDrive } from "../../links/testing";
import { type DeviceLinks, startDeviceLinks } from "../../links/node";
import { rewritingHello } from "../../links/tests/rewriting-hello";
import { deviceIdOf, replacesPhoneBytes, samePhoneBytes } from "../belong";
import { LIST_SEALED_REF } from "../entry-seal";
import { answerKeyStatement } from "../registry";
import { brokerCardOpener, devicesEvents, devicesMethods, mountMainChoiceRequests, withHeldBy } from "../rpc";
import { TerminalChanges } from "../terminal-changes";

const clock = new SystemClock();
/** The coordinators' notes, printed when the hand-over doesn't happen in time (a CI-only failure to explain). */
const notes: string[] = [];
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
  made.clear();
  carried.length = 0;
});

const terminal: Caller = { kind: "user", client: "cli" };
const app: Caller = { kind: "user", client: "app" };

async function waitFor(cond: () => boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

// The lease's steps wait in real time (a nudged main's 2 s, the others' 3 s takeover delay, a 2 s retry, a 15 s read): the hand-over and takeover
// steps below chain several of them, so on a loaded runner the 8 s waits ran out with every step still on its way. The steps keep their order and
// their reasons, at a tenth of the time.
const STEP_TIMINGS = { nudgeWaitMs: 200, takeoverDelayMs: 300, retryMs: 200, readEveryMs: 1_000, reachTimeoutMs: 1_000 };

/** The daemons that take a call by the one door, and what went that way. */
const made = new Map<string, (method: string, params: unknown, from: string) => Promise<unknown>>(), carried: unknown[] = [];

async function daemon(net: MemoryNetwork, hs: { url: string }, name: string, o: { personAt?: () => boolean; old?: boolean; /** Its MOSS takes the choice by the one door. */ door?: boolean; kept?: { home: string; store: MemorySecretStore } } = {}) {
  const store = o.kept?.store ?? new MemorySecretStore();
  const home = o.kept?.home ?? mkdtempSync(join(tmpdir(), "moss-h-main-"));
  /** The plain lines the devices' methods write. */
  const logs: string[] = [];
  const terminalChanges = new TerminalChanges(home);
  const links = await startDeviceLinks({
    home, store, clock, self: { name }, ...(o.old ? { oneGroup: false as const } : {}), wire: (k) => net.endpoint(k.publicKey),
    handshake: new HandshakeClient({ baseUrl: hs.url, clock }),
    mainComputer: { watchSleep: false, timings: STEP_TIMINGS, monotonic: () => performance.now(), log: (l: string) => void notes.push(`${Date.now() % 100_000} ${name} ${l}`) },
  });
  stops.push(() => links.close());
  const broker = new FakeApprovalBroker({ clock: new FakeClock() });
  /** The cards asked for, with who may have each. */
  const asked: ApprovalRequest[] = [];
  const open = brokerCardOpener(broker);
  const openCard: typeof open = (req, ...rest) => { asked.push(req); return open(req, ...rest); };
  const methods = devicesMethods({
    registry: links.registry, pairing: links.pairing, transport: links.transport, clock: links.clock, openCard, revoke: links.revokeOptions(), main: links.main!,
    ...(links.oneGroup ? { oneGroup: links.oneGroup } : {}), whereIs: links.whereIs,
    ...(o.personAt ? { personAt: o.personAt, terminalChanges } : {}),
    // The one door between two of them: the other one's own handler, as this environment's call.
    carry: (computer, method, params) => { const to = made.get(computer); return to === undefined ? undefined : (carried.push([computer, method, params["step"]]), to(method, params, links.key.id)); },
    log: (l: string) => void logs.push(l),
  });
  stops.push(mountMainChoiceRequests({ transport: links.transport, registry: links.registry, main: links.main!, openCard }));
  const events: { type: string; lease?: { holder: string | null } }[] = [];
  stops.push(devicesEvents({ registry: links.registry, transport: links.transport, pairing: links.pairing, clock: links.clock, main: links.main! }, (e) => events.push(e)));
  const call = (method: string, params: unknown, caller: Caller) => methods[method]!(params, { caller });
  if (o.door === true) made.set(name, (method, params, from) => methods[method]!(params, { caller: app, from: { device: from } }));
  return { links, broker, asked, call, events, terminalChanges, logs, kept: { home, store } };
}

async function pair(a: DeviceLinks, b: DeviceLinks) {
  const view = await a.pairing.begin();
  const joined = await b.pairing.join(view.qr!);
  await waitFor(() => a.pairing.get(view.pairingId)?.status === "words");
  await Promise.all([a.pairing.confirm(view.pairingId, joined.words!, { terminal: true }), b.pairing.confirm(view.pairingId, joined.words!, { terminal: true })]);
  await waitFor(() => a.registry.pairWith(b.key.id)?.registeredAt !== undefined && b.registry.group() !== undefined);
}

const approve = async (d: Awaited<ReturnType<typeof daemon>>, cardId: string, label: "This environment" | "To" = "This environment") => {
  const card = d.broker.cards().find((c) => c.id === cardId)!;
  expect(card.change).toBe("main-computer");
  // The computer's own name is the value of a row; the engine's title holds no name.
  expect((card.fields.title as { text: string }).text).toBe(label === "To" ? "Transfer main?" : "Make this the main environment?");
  expect((card.fields.detail as { type: string; rows: { label: string; name?: true }[] }).rows.map((r) => [r.label, r.name])).toEqual([[label, true]]);
  await press(d, cardId);
};
const press = async (d: Awaited<ReturnType<typeof daemon>>, cardId: string) => {
  const card = d.broker.cards().find((c) => c.id === cardId)!;
  const channel = d.broker.frameChannel(card.id)!;
  expect(await d.broker.answer(card.id, { optionId: "approve", hash: card.hash, proof: { via: "sealed-frame", frame: channel, input: "click", at: Date.now() } }, { role: "app" })).toBe("accepted");
};

describe("main.set from a terminal follows the pairing and removal rule (lane XC 5c)", () => {
  test("an app or phone connected: this environment's card; none: at once, kept as a terminal change and shown (OK only) when one connects", async () => {
    const hs = startFakeHandshake();
    stops.push(() => hs.stop());
    const net = new MemoryNetwork();
    let present = true;
    const a = await daemon(net, hs, "Studio", { personAt: () => present });
    const asked = (await a.call("main.set", { device: a.links.key.id }, terminal)) as { applied: boolean; card?: string };
    expect(asked.applied).toBe(false);
    expect(a.broker.cards().find((c) => c.id === asked.card)?.change).toBe("main-computer");
    expect(a.terminalChanges.pending()).toEqual([]);
    present = false;
    expect(await a.call("main.set", { device: a.links.key.id }, terminal)).toEqual({ applied: true });
    await waitFor(() => a.links.main!.lease.canAct());
    expect(a.terminalChanges.pending().map((c) => [c.kind, c.device, c.name])).toEqual([["main", a.links.key.id, "Studio"]]);
    // The person's app connects: the change is shown as the engine's card, OK only.
    present = true;
    await waitFor(() => a.broker.cards().some((c) => (c.fields.title as { text?: string } | undefined)?.text?.startsWith("Made the main environment from a terminal") === true), 10_000);
    const shown = a.broker.cards().find((c) => (c.fields.title as { text?: string } | undefined)?.text?.startsWith("Made the main environment") === true)!;
    expect(shown.change).toBe("main-computer");
    expect(shown.options.map((x) => x.label)).toEqual(["OK"]);
  });
});

describe("the main environment's methods", () => {
  test("an environment on an older MOSS shows its own card when it is chosen from another", async () => {
    const hs = startFakeHandshake();
    stops.push(() => hs.stop());
    const net = new MemoryNetwork();
    const a = await daemon(net, hs, "Studio");
    const b = await daemon(net, hs, "Laptop", { old: true });
    await pair(a.links, b.links);
    await b.links.transport.connect(a.links.key.id);
    const r = (await a.call("main.set", { device: b.links.key.id }, app)) as { applied: boolean; card?: string };
    expect(r.applied).toBe(false);
    expect(b.broker.cards().some((c) => c.id === r.card)).toBe(true);
    expect(a.broker.cards()).toEqual([]);
  }, 45_000);

  for (const door of [true, false]) test(`main.set here from the terminal, from the app by its card, and of another environment by one card where the person pressed${door ? "" : "; its MOSS older"}`, async () => {
    const hs = startFakeHandshake();
    stops.push(() => hs.stop());
    const net = new MemoryNetwork();
    const a = await daemon(net, hs, "Studio");
    const b = await daemon(net, hs, "Laptop", { door });
    await pair(a.links, b.links);
    await b.links.transport.connect(a.links.key.id);

    expect(await a.call("main.set", { device: a.links.key.id }, terminal)).toEqual({ applied: true });
    // A step is said by another of the person's environments only.
    await expect(a.call("main.set", { device: a.links.key.id, step: "confirmed" }, app)).rejects.toThrow("without a step");
    await waitFor(() => a.links.main!.lease.canAct());
    expect(((await a.call("main.get", {}, app)) as { lease: { holder: string; main: string } }).lease).toMatchObject({ holder: a.links.key.id, main: a.links.key.id });
    await waitFor(() => a.events.some((e) => e.type === "lease_changed" && e.lease?.holder === a.links.key.id));
    const list = (await a.call("device.list", {}, app)) as { devices: { id: string; isMain: boolean }[] };
    expect(list.devices.find((d) => d.id === a.links.key.id)?.isMain).toBe(true);

    // From the app on the studio, the user chooses the laptop: one card, here, and none there.
    const r = (await a.call("main.set", { device: b.links.key.id }, app)) as { applied: boolean; card?: string };
    expect(r.applied).toBe(false);
    expect(a.broker.cards().some((c) => c.id === r.card)).toBe(true);
    expect(b.broker.cards()).toEqual([]);
    expect(a.links.main!.lease.canAct()).toBe(true);
    await approve(a, r.card!, "To");
    await waitFor(() => b.links.main!.lease.canAct() && !a.links.main!.lease.canAct());
    await waitFor(() => a.links.main!.choice.current() === b.links.key.id);
    expect(carried).toEqual(door ? [["Laptop", "main.set", "check"], ["Laptop", "main.set", "confirmed"]] : []);

    // Hand over and quit, from the laptop: the studio takes the bots at once.
    expect(await b.call("main.handOver", {}, app)).toEqual({ to: a.links.key.id });
    // The studio may be mid-step (waiting on a nudge or a takeover delay) when the "take" arrives; it acts on it next.
    if (process.env.LANE_H_DEBUG) console.error(notes.join("\n"));
    await waitFor(() => a.links.main!.lease.canAct(), 20_000).catch((e: unknown) => {
      console.error(["hand-over not taken:", JSON.stringify({ a: a.links.main!.lease.state(), b: b.links.main!.lease.state(), lease: [...hs.groups.values()].map((g) => g.lease) }), ...notes].join("\n"));
      throw e;
    });
  }, 45_000);
});

describe("main.set when the lease can't move", () => {
  /** Studio holds the lease and Laptop's link to it is up; `o.personAt` for Laptop. */
  async function heldByStudio(o: { personAt?: () => boolean } = {}) {
    const hs = startFakeHandshake();
    const state = { up: true };
    stops.push(() => (state.up ? hs.stop() : undefined));
    const net = new MemoryNetwork();
    const a = await daemon(net, hs, "Studio");
    const b = await daemon(net, hs, "Laptop", o);
    await pair(a.links, b.links);
    await b.links.transport.connect(a.links.key.id);
    expect(await a.call("main.set", { device: a.links.key.id }, terminal)).toEqual({ applied: true });
    await waitFor(() => a.links.main!.lease.canAct() && b.links.main!.lease.state().holder === a.links.key.id);
    const stop = () => { hs.stop(); state.up = false; };
    return { a, b, stop };
  }
  const mainCards = (d: Awaited<ReturnType<typeof daemon>>) => d.broker.cards().filter((c) => c.change === "main-computer");
  const refusal = (p: Promise<unknown>) => p.then((r) => ({ answered: r }), (e: unknown) => ({ refused: (e as Error).message }));

  test("main.get and lease_changed carry who holds the lease as each environment knows them (heldBy)", async () => {
    const { a, b } = await heldByStudio();
    const held = async (x: typeof a) => ((await x.call("main.get", {}, app)) as { lease: { holder: string | null; heldBy?: unknown } }).lease;
    const onStudio = await held(a);
    const onLaptop = await held(b);
    expect(onStudio.holder).toBe(a.links.key.id);
    expect(onStudio.heldBy).toEqual({ kind: "self" });
    expect(onLaptop.heldBy).toMatchObject({ kind: "computer" });
    expect(withHeldBy({ holder: null }, a.links.registry).heldBy).toBeNull();
    expect(withHeldBy({ holder: "dev_nobody" }, a.links.registry).heldBy).toEqual({ kind: "unknown" });
  }, 45_000);

  test("Make main pressed in the app while this environment can't reach the handshake is refused at the press with a sentence saying what to do, and no card opens", async () => {
    const { a, b, stop } = await heldByStudio();
    stop();
    const r = await refusal(b.call("main.set", { device: b.links.key.id }, app));
    console.log(`Laptop's answer: ${JSON.stringify(r)}`);
    const text = "refused" in r ? r.refused : "";
    expect(r).toMatchObject({ refused: expect.stringContaining("Your bots are paused: this environment can't reach") });
    expect(text).toContain("or the MOSS service that says which environment runs them. They start again as soon as it reaches either.");
    expect(mainCards(b)).toEqual([]);
    expect(a.links.main!.lease.canAct()).toBe(true);
    expect(b.links.main!.choice.current()).toBe(a.links.key.id);
  }, 45_000);

  test("main set from a terminal while an app is connected, and this environment can't reach the handshake, is refused with the same sentence, and no card opens", async () => {
    const { b, stop } = await heldByStudio({ personAt: () => true });
    stop();
    const r = await refusal(b.call("main.set", { device: b.links.key.id }, terminal));
    console.log(`Laptop's answer: ${JSON.stringify(r)}`);
    expect(r).toMatchObject({ refused: expect.stringContaining("Your bots are paused: this environment can't reach") });
    expect(mainCards(b)).toEqual([]);
  }, 45_000);

  test("Make main pressed on Studio for Laptop, while Laptop can't reach the handshake, is refused with a sentence naming Laptop, and no card opens on either", async () => {
    const { a, b, stop } = await heldByStudio();
    stop();
    // Through the real request over the link (MAIN_CHOOSE): Laptop decides, and its sentence comes back to Studio.
    const r = await refusal(a.call("main.set", { device: b.links.key.id }, app));
    console.log(`Studio's answer: ${JSON.stringify(r)}`);
    const text = "refused" in r ? r.refused : "";
    expect(text).toContain("Your bots are paused: Laptop can't reach");
    expect(text).toContain("They start again as soon as it reaches either.");
    expect(text).not.toContain("This environment");
    expect([...mainCards(a), ...mainCards(b)]).toEqual([]);
    expect(a.links.main!.lease.canAct()).toBe(true);
  }, 45_000);

  test("when the handshake stops answering between Make main's card and the person's yes, nothing moves and a plain line says why", async () => {
    const { a, b, stop } = await heldByStudio();
    const r = (await b.call("main.set", { device: b.links.key.id }, app)) as { applied: boolean; card?: string };
    expect(r.applied).toBe(false);
    stop();
    await approve(b, r.card!);
    await waitFor(() => b.logs.some((l) => l.includes("couldn't become the main environment")), 15_000).catch((e: unknown) => {
      console.error(`Laptop's lines: ${JSON.stringify(b.logs)}; Laptop's lease: ${JSON.stringify(b.links.main!.lease.state())}`);
      throw e;
    });
    expect(b.logs.find((l) => l.includes("couldn't become the main environment"))).toContain("or the MOSS service that says which environment runs them");
    expect(a.links.main!.lease.canAct()).toBe(true);
  }, 45_000);
});

describe("the methods of the devices' one group", () => {
  type D = Awaited<ReturnType<typeof daemon>>;
  const idOf = (d: D) => d.links.key.id;
  const listed = async (d: D) => (await d.call("device.list", {}, app)) as { devices: { id: string; name: string; isMain: boolean }[]; removedHere?: { id: string; name: string }[] };
  const names = async (d: D) => (await listed(d)).devices.map((x) => x.name).sort();
  const until = async (what: string, cond: () => Promise<boolean>, ms = 15_000) => {
    const end = Date.now() + ms;
    while (!(await cond())) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await Bun.sleep(50);
    }
  };
  /** Studio is the main one; Laptop and Server were each paired with Studio only. */
  const three = async () => {
    const hs = startFakeHandshake({ registrationsPerMinute: 1000 });
    stops.push(() => hs.stop());
    const net = new MemoryNetwork();
    const [a, b, c] = [await daemon(net, hs, "Studio"), await daemon(net, hs, "Laptop"), await daemon(net, hs, "Server")];
    await pair(a.links, b.links);
    await pair(a.links, c.links);
    expect(await a.call("main.set", { device: idOf(a) }, terminal)).toEqual({ applied: true });
    await waitFor(() => a.links.main!.lease.canAct());
    for (const d of [a, b, c]) {
      await until(`${idOf(d)} to list all three with Studio as the main one`, async () => (await listed(d)).devices.length === 3 && (await listed(d)).devices.find((x) => x.isMain)?.name === "Studio");
    }
    await waitFor(() => c.links.transport.link(idOf(b)).up);
    return { a, b, c, net, hs };
  };

  test("with a slow drive, an environment that is chosen the moment it is in the list finishes its pairing first, and is not refused for want of a group", async () => {
    stops.push(slowDrive(200));
    const hs = startFakeHandshake({ registrationsPerMinute: 1000 });
    stops.push(() => hs.stop());
    const net = new MemoryNetwork();
    const [a, b] = [await daemon(net, hs, "Studio"), await daemon(net, hs, "Laptop")];
    const going = pair(a.links, b.links);
    await waitFor(() => b.links.registry.get(idOf(a)) !== undefined, 20_000);
    expect(b.links.registry.group()).toBeUndefined();
    await b.links.main!.coordinator.checkChooseSelf();
    expect(b.links.registry.group()?.id).toBe(a.links.registry.group()!.id);
    await going;
  }, 60_000);

  test("the main role goes to the one the person picks, from an environment that is neither: one card there", async () => {
    const { a, b, c } = await three();
    const r = (await b.call("main.set", { device: idOf(c) }, app)) as { applied: boolean; card?: string };
    expect(r.applied).toBe(false);
    await approve(b, r.card!, "To");
    await waitFor(() => c.links.main!.lease.canAct() && !a.links.main!.lease.canAct(), 30_000).catch((e: unknown) => {
      console.error([JSON.stringify({ b: b.logs, a: a.links.main!.lease.state(), c: c.links.main!.lease.state() }), ...notes.slice(-60)].join("\n"));
      throw e;
    });
    for (const d of [a, b, c]) await until("Server to be the main one everywhere", async () => (await listed(d)).devices.find((x) => x.isMain)?.name === "Server");
    expect([...a.broker.cards(), ...c.broker.cards()]).toEqual([]);
  }, 90_000);

  test("Leave asks on a card that says the others hear of it later; then this one is alone and no other lists it; the main one hands the role on first", async () => {
    const { a, b, c } = await three();
    await expect(a.call("device.leave", {}, app)).rejects.toThrow("make another one the main one first");
    const r = (await b.call("device.leave", {}, app)) as { applied: boolean; card?: string };
    expect(r.applied).toBe(false);
    const card = b.broker.cards().find((x) => x.id === r.card)!;
    expect((card.fields.title as { text: string }).text).toBe("Leave your devices?");
    expect(JSON.stringify(card.fields)).toContain("It is alone at once");
    expect(JSON.stringify(card.fields)).toContain("The others list it until they hear of it.");
    expect(await names(b)).toEqual(["Laptop", "Server", "Studio"]);
    await press(b, r.card!);
    await until("Laptop to be alone", async () => JSON.stringify(await names(b)) === '["Laptop"]');
    for (const d of [a, c]) await until("the others to drop it", async () => JSON.stringify(await names(d)) === '["Server","Studio"]');
    await expect(b.call("device.leave", {}, app)).rejects.toThrow("no other device");
  }, 90_000);

  test("a device one environment alone had removed before is said apart in its list, and Add back asks on a card and brings it back", async () => {
    const hs = startFakeHandshake({ registrationsPerMinute: 1000 });
    stops.push(() => hs.stop());
    const net = new MemoryNetwork();
    const before = [await daemon(net, hs, "Studio", { old: true }), await daemon(net, hs, "Laptop", { old: true }), await daemon(net, hs, "Server", { old: true })] as const;
    await pair(before[0].links, before[1].links);
    await pair(before[0].links, before[2].links);
    await pair(before[1].links, before[2].links);
    await before[1].links.registry.revoke(before[2].links.key.id, "removed there");
    for (const d of before) await d.links.close();
    const [a, b, c] = [await daemon(net, hs, "Studio", { kept: before[0].kept }), await daemon(net, hs, "Laptop", { kept: before[1].kept }), await daemon(net, hs, "Server", { kept: before[2].kept })];
    await until("Laptop to say Server is removed here", async () => (await listed(b)).removedHere?.length === 1);
    const parsed = DEVICES_METHODS.deviceList.result.parse(await b.call("device.list", {}, app));
    expect(parsed.removedHere?.map((d) => [d.id, d.name, d.kind])).toEqual([[idOf(c), "Server", "desktop"]]);
    expect(await names(b)).toEqual(["Laptop", "Studio"]);
    expect((await listed(a)).removedHere).toBeUndefined();
    const r = (await b.call("device.addBack", { id: idOf(c) }, app)) as { applied: boolean; card?: string };
    expect(r.applied).toBe(false);
    expect(await names(b)).toEqual(["Laptop", "Studio"]);
    await press(b, r.card!);
    await until("Server on Laptop's list", async () => JSON.stringify(await names(b)) === '["Laptop","Server","Studio"]');
    expect((await listed(b)).removedHere).toBeUndefined();
  }, 90_000);

  test("a device written into an environment's list from outside is said apart and gets no link, while the paired one links as before; Remove takes it out", async () => {
    const hs = startFakeHandshake({ registrationsPerMinute: 1000 });
    stops.push(() => hs.stop());
    const net = new MemoryNetwork();
    const [a, first, c] = [await daemon(net, hs, "Studio"), await daemon(net, hs, "Laptop"), await daemon(net, hs, "Server")];
    await pair(a.links, first.links);
    await first.links.close();
    const file = join(first.kept.home, "devices", "registry.json");
    // (The closed one's last steps may still write it down, in this process.)
    for (let was = ""; was !== readFileSync(file, "utf8");) { was = readFileSync(file, "utf8"); await Bun.sleep(400); await first.links.registry.kept(); }
    const kept = JSON.parse(readFileSync(file, "utf8")) as { devices: unknown[] };
    kept.devices.push(c.links.registry.self());
    writeFileSync(file, JSON.stringify(kept));
    // Server knows Laptop, so it dials it.
    await c.links.registry.add((({ addedAt: _a, addedBy: _b, ...d }) => d)(first.links.registry.self()), { via: "terminal" });
    const b = await daemon(net, hs, "Laptop", { kept: first.kept });
    const up = (d: D, peer: string) => d.links.transport.links().some((l) => l.peer === peer && l.up);
    await until("Studio's link with Laptop", async () => up(b, idOf(a)));
    void c.links.transport.connect?.(idOf(b)).catch(() => undefined);
    await Bun.sleep(1_500);
    expect([up(b, idOf(c)), up(c, idOf(b))]).toEqual([false, false]);
    const parsed = DEVICES_METHODS.deviceList.result.parse(await b.call("device.list", {}, app));
    expect(parsed.unconfirmed?.map((d) => [d.id, d.name, d.kind, d.online])).toEqual([[idOf(c), "Server", "desktop", false]]);
    expect(await names(b)).toEqual(["Laptop", "Studio"]);
    expect((await a.call("device.list", {}, app) as { unconfirmed?: unknown }).unconfirmed).toBeUndefined();
    // Asked on a card like any other removal.
    const r = (await b.call("device.revoke", { id: idOf(c) }, app)) as { applied: boolean; card?: string };
    expect(r.applied).toBe(false);
    expect((await b.call("device.list", {}, app) as { unconfirmed?: unknown[] }).unconfirmed?.length).toBe(1);
    await press(b, r.card!);
    await until("it to be out of the list", async () => (await b.call("device.list", {}, app) as { unconfirmed?: unknown }).unconfirmed === undefined);
    await b.links.registry.kept();
    expect(readFileSync(file, "utf8")).not.toContain(idOf(c));
    await expect(b.call("device.revoke", { id: idOf(c) }, app)).rejects.toThrow("no device");
  }, 60_000);

  test("while the key store says nothing, a list without seals goes on and nothing is signed for it; once it answers, only what the group's word brings is let in", async () => {
    const hs = startFakeHandshake({ registrationsPerMinute: 1000 });
    stops.push(() => hs.stop());
    const net = new MemoryNetwork();
    const [a, first, c] = [await daemon(net, hs, "Studio"), await daemon(net, hs, "Laptop"), await daemon(net, hs, "Server")];
    await pair(a.links, first.links);
    await until("Laptop to have signed for Studio", async () => first.links.registry.belong().ins.some((i) => i.device.id === idOf(a)));
    await first.links.close();
    const file = join(first.kept.home, "devices", "registry.json");
    for (let was = ""; was !== readFileSync(file, "utf8");) { was = readFileSync(file, "utf8"); await Bun.sleep(400); await first.links.registry.kept(); }
    const kept = JSON.parse(readFileSync(file, "utf8")) as { devices: unknown[]; seals?: unknown };
    kept.devices.push({ ...c.links.registry.self(), addedBy: "terminal" });
    delete kept.seals;
    writeFileSync(file, JSON.stringify(kept));
    const store = first.kept.store, get = store.get.bind(store);
    store.get = (ref) => (ref.name === LIST_SEALED_REF.name ? Promise.reject(new Error("no answer")) : get(ref));
    const b = await daemon(net, hs, "Laptop", { kept: first.kept });
    await until("Studio's link with Laptop", async () => b.links.transport.links().some((l) => l.peer === idOf(a) && l.up));
    await Bun.sleep(1_000);
    expect(await names(b)).toEqual(["Laptop", "Server", "Studio"]);
    expect([b.links, a.links].map((l) => l.registry.belong().ins.some((i) => i.device.id === idOf(c)))).toEqual([false, false]);
    expect(await names(a)).toEqual(["Laptop", "Studio"]);
    await b.links.close();
    await Bun.sleep(400);
    await b.links.registry.kept();
    store.get = get;
    const later = await daemon(net, hs, "Laptop", { kept: first.kept });
    await until("Studio, by the group's word", async () => JSON.stringify(await names(later)) === '["Laptop","Studio"]');
    expect(later.links.registry.unconfirmed().map((d) => d.name)).toEqual(["Server"]);
  }, 60_000);

  const answers = new WeakMap<MemorySecretStore, ReturnType<typeof generateEd25519>>();
  /** The person pairs a phone with `d`. */
  const phoneOn = async (net: MemoryNetwork, d: D, name: string, /** With the keys it had, saying so. */ had?: MemorySecretStore) => {
    const store = had ?? new MemorySecretStore();
    const p = await startDeviceLinks({
      home: mkdtempSync(join(tmpdir(), "moss-h-phone-")), store, clock, self: { name, kind: "phone", app: "moss" },
      wire: (k) => (had === undefined ? net.endpoint(k.publicKey) : rewritingHello(net.endpoint(k.publicKey), (_d, hello) => { hello.again = true; })),
      mainComputer: false, driver: false, memory: false, oneGroup: false,
    });
    stops.push(() => p.close());
    const answer = answers.get(store) ?? generateEd25519(), pub = toBase64(answer.publicKey);
    answers.set(store, answer);
    await p.registry.setOwnAnswerKey(pub, "none", answer.sign(answerKeyStatement(p.key.id, pub, "none")));
    const view = await d.links.pairing.begin();
    const joined = await p.pairing.join(view.qr!);
    await waitFor(() => d.links.pairing.get(view.pairingId)?.status === "words");
    await Promise.all([d.links.pairing.confirm(view.pairingId, joined.words!, { terminal: true }), p.pairing.confirm(view.pairingId, joined.words!, { terminal: true })]);
    return Object.assign(p, { answer, store });
  };
  type Phone = DeviceLinks & { answer: ReturnType<typeof generateEd25519> };
  const as = (p: DeviceLinks): Caller => ({ kind: "user", client: "ios", device: p.key.id });
  const iphones = async (d: D) => (await listed(d)).devices.filter((x) => x.name === "iPhone");
  /** What a phone says to `d` once it is paired anew as `now`: that `old` was its key before. */
  const anew = (d: D, old: DeviceLinks, now: DeviceLinks, to: D = d) => d.call("device.replacesPhone", { publicKey: old.key.publicKeyBase64, sig: toBase64(old.key.sign(replacesPhoneBytes(idOf(to), now.key.id, old.key.id))) }, as(now));

  test("a phone paired twice with two keys is one device on every member once it says so; removing it takes both, and a removed key is refused", async () => {
    const { a, b, c, net } = await three();
    const one = await phoneOn(net, a, "iPhone");
    const two = await phoneOn(net, b, "iPhone");
    const phones = iphones;
    for (const d of [a, b, c]) await until("both keys on every list", async () => (await phones(d)).length === 2);
    const say = (d: D, to: D = d) => d.call("device.samePhone", { publicKey: two.key.publicKeyBase64, sig: Buffer.from(two.key.sign(samePhoneBytes(idOf(to), one.key.id, two.key.id))).toString("base64") }, as(one));
    // Said to one environment, it counts for no other.
    await expect(say(a, b)).rejects.toThrow("refused");
    await say(a);
    for (const d of [a, b, c]) await until("every member shows one phone", async () => (await phones(d)).length === 1);
    const ids = await Promise.all([a, b, c].map(async (d) => (await phones(d))[0]!.id));
    expect(new Set(ids).size).toBe(1);
    // Either key finds its own row.
    for (const p of [one, two]) expect(((await c.call("device.list", {}, as(p))) as { devices: { id: string; isCaller?: true }[] }).devices.filter((x) => x.isCaller).map((x) => x.id)).toEqual([ids[0]!]);
    const read = DEVICES_METHODS.deviceEnvironments.result.parse(await c.call("device.environments", {}, as(two)));
    expect(read.statements.same).toHaveLength(1);
    const r = (await c.call("device.revoke", { id: ids[0] }, app)) as { card?: string };
    await press(c, r.card!);
    for (const d of [a, b, c]) {
      await until("the row gone with both keys", async () => (await phones(d)).length === 0);
      for (const p of [one, two]) expect(d.links.registry.get(p.key.id)?.revokedAt).toBeDefined();
    }
    await expect(say(a)).rejects.toThrow("was removed");
    for (const d of [a, b, c]) expect(await phones(d)).toEqual([]);
  }, 90_000);

  test("a phone paired anew says which key it had: one device on every member, the old key refused, its other app beside the new one", async () => {
    const { a, b, c, net, hs } = await three();
    const old = await phoneOn(net, a, "iPhone");
    // MOSS Code on it, let in by the first app's keys.
    const code = { link: generateEd25519(), answer: generateEd25519() };
    const codeId = deviceIdOf(toBase64(code.link.publicKey));
    await until("the phone's pairing written down", async () => a.links.registry.pairWith(old.key.id) !== undefined);
    await a.links.registry.add({ id: codeId, name: "iPhone", kind: "phone", runsCore: false, app: "code", publicKey: toBase64(code.link.publicKey), answerKey: { publicKey: toBase64(code.answer.publicKey), held: "none" } }, { via: "code", phoneParent: old.key.id });
    await a.links.oneGroup!.paired(codeId);
    const both = async (d: D) => { const l = await iphones(d); return l.length === 1 && JSON.stringify((l[0] as { apps?: string[] }).apps) === '["moss","code"]' ? l[0]!.id : undefined; };
    for (const d of [a, b, c]) await until("one phone with both apps on every list", async () => (await both(d)) === old.key.id);
    // Paired anew, with another environment; Server is off meanwhile.
    await c.links.close();
    const now = await phoneOn(net, b, "iPhone");
    for (const d of [a, b]) await until("the new key on both lists", async () => (await iphones(d)).length === 2);
    await expect(anew(b, old, now, a)).rejects.toThrow("didn't sign this");
    expect(await anew(b, old, now)).toEqual({ ok: true });
    const back = await daemon(net, hs, "Server", { kept: c.kept });
    const said = new TextEncoder().encode("yes to this card");
    for (const d of [a, b, back]) {
      await until("one phone with both apps again", async () => (await both(d)) !== undefined && d.links.registry.get(old.key.id)?.revokedAt !== undefined);
      const { registry } = d.links;
      expect([await registry.verifyAnswer(old.key.id, said, old.answer.sign(said)), await registry.verifyAnswer(now.key.id, said, now.answer.sign(said)), await registry.verifyAnswer(codeId, said, code.answer.sign(said))]).toEqual([false, true, true]);
      expect((await listed(d)).removedHere).toBeUndefined();
    }
    // Said once more, it is done already; and what was removed doesn't say it of another.
    expect(await anew(b, old, now)).toEqual({ ok: true });
    await expect(anew(b, now, old)).rejects.toThrow("aren't one phone");
    // The phone is still one: removing it takes both apps.
    const r = (await a.call("device.revoke", { id: await both(a) }, app)) as { card?: string };
    await press(a, r.card!);
    for (const d of [a, b, back]) await until("the phone off every list", async () => (await iphones(d)).length === 0);
  }, 90_000);

  /** The phone's other app, introduced by `first`, which is paired with `d`, as the phone's core does it; `replaces`: in place of the key that app had. */
  const otherApp = async (net: MemoryNetwork, d: D, first: Phone, o: { app?: "moss" | "code"; replaces?: string } = {}) => {
    const store = new MemorySecretStore(), name = "code";
    let wire!: ReturnType<MemoryNetwork["endpoint"]>;
    const p = await startDeviceLinks({
      home: mkdtempSync(join(tmpdir(), "moss-h-phone-")), store, clock, self: { name: "iPhone", kind: "phone", app: o.app ?? name },
      wire: (k) => (wire = net.endpoint(k.publicKey)), mainComputer: false, driver: false, memory: false, oneGroup: false,
    });
    stops.push(() => p.close());
    const answer = generateEd25519(), enrollment = generateEd25519(), pub = toBase64(answer.publicKey);
    answers.set(store, answer);
    await p.registry.setOwnAnswerKey(pub, "none", answer.sign(answerKeyStatement(p.key.id, pub, "none")));
    const grant = phoneGrant(idOf(d), first.key.id, o.app ?? name, enrollment.publicKey, o.replaces);
    const request = [first.key.id, o.app ?? name, enrollment.publicKey, first.key.sign(grant), first.answer.sign(grant), answer.publicKey, enrollment.sign(phoneBinding(grant, p.key.publicKey, answer.publicKey)),
      ...(o.replaces === undefined ? [] : [o.replaces])];
    /** Asks to come in, and joins with the offer it is given. What came of it. */
    const join_ = async (): Promise<string> => {
      const conn = await wire.dial({ key: d.links.key.publicKey }, { alpn: ALPN_PHONE_APP }), stream = conn.openStream(3), reader = new FrameReader();
      const offered = new Promise<string | undefined>((resolve) => {
        stream.onData((chunk) => { for (const body of reader.push(chunk)) resolve(decode(body) as string); });
        void conn.closed.then(() => resolve(undefined));
      });
      await stream.write(frame(encode(request)));
      const offer = await offered;
      if (offer === undefined) return "turned away";
      const view = await p.pairing.join(offer);
      await p.pairing.confirm(view.pairingId, view.words!, { terminal: true }).catch(() => undefined);
      await waitFor(() => ["paired", "failed"].includes(p.pairing.get(view.pairingId)?.status ?? "failed"));
      return p.pairing.get(view.pairingId)?.status ?? "failed";
    };
    /** Whether the engine would take the same introduction now. */
    const taken = async () => (await phoneIntroduction(d.links.registry, p.key.publicKey, request)) !== undefined;
    return Object.assign(p, { answer, store, join: join_, taken });
  };
  /** One phone with both apps on this environment's list: its row. */
  const bothApps = async (d: D) => { const l = await iphones(d); return l.length === 1 && [...((l[0] as { apps?: string[] }).apps ?? [])].sort().join() === "code,moss" ? l[0]!.id : undefined; };
  const told = async (d: D, p: DeviceLinks) => DEVICES_METHODS.deviceEnvironments.result.parse(await d.call("device.environments", {}, as(p))).otherApp;
  /** What may not change for the app that introduces the other one: its entry, its pairing and its link's key. */
  const entry = (d: D, p: DeviceLinks) => { const r = d.links.registry, x = r.get(p.key.id); return JSON.stringify([x?.addedAt, x?.publicKey, x?.answerKey, x?.revokedAt, r.pairWith(p.key.id)?.pairId]); };
  const isIn = (d: D, p: DeviceLinks) => { const x = d.links.registry.get(p.key.id); return x !== undefined && x.revokedAt === undefined; };

  test("a phone's app whose entry is broken is paired again by the other app's introduction: one phone on every member, the earlier key out, MOSS's pairing as it was", async () => {
    const { a, b, c, net } = await three();
    const moss = await phoneOn(net, a, "iPhone");
    await until("the phone's pairing written down", async () => a.links.registry.pairWith(moss.key.id) !== undefined);
    expect(await told(a, moss)).toBeUndefined();
    const code = await otherApp(net, a, moss);
    expect(await code.join()).toBe("paired");
    for (const d of [a, b, c]) await until("one phone with both apps on every list", async () => (await bothApps(d)) !== undefined);
    expect([await told(a, moss), await told(a, code)]).toEqual([code.key.id, moss.key.id]);
    const was = entry(a, moss);
    const gone: string[] = [];
    stops.push(a.links.registry.watch((x) => { if (x.type === "revoked") gone.push(x.id); }));

    // Without the name of the key it replaces there is no second one.
    const plain = await otherApp(net, a, moss);
    expect(await plain.join()).toBe("turned away");
    const again = await otherApp(net, a, moss, { replaces: code.key.id });
    expect(await again.join()).toBe("paired");
    for (const d of [a, b, c]) {
      await until("the earlier key out, the new one in", async () => !isIn(d, code) && isIn(d, again) && (await bothApps(d)) !== undefined);
      expect([isIn(d, moss), (await listed(d)).removedHere]).toEqual([true, undefined]);
    }
    expect(gone).toEqual([code.key.id]);
    expect(entry(a, moss)).toBe(was);
    expect([await told(a, moss), await told(a, again)]).toEqual([again.key.id, moss.key.id]);
    const said = new TextEncoder().encode("yes to this card");
    for (const d of [a, b, c]) expect(await Promise.all([moss, code, again].map((p) => d.links.registry.verifyAnswer(p.key.id, said, p.answer.sign(said))))).toEqual([true, false, true]);
    // Nobody was asked.
    expect(a.broker.cards()).toEqual([]);

    // And once more: whatever became of the phone's side of the last one.
    const third = await otherApp(net, a, moss, { replaces: again.key.id });
    expect(await third.join()).toBe("paired");
    for (const d of [a, b, c]) await until("the third in the second one's place", async () => !isIn(d, again) && isIn(d, third) && isIn(d, moss) && (await bothApps(d)) !== undefined);
    expect(entry(a, moss)).toBe(was);

    // The phone is removed: both apps go, and an introduction made before is worth nothing.
    const ready = await otherApp(net, a, moss, { replaces: third.key.id });
    expect(await ready.taken()).toBe(true);
    const r = (await a.call("device.revoke", { id: await bothApps(a) }, app)) as { card?: string };
    await press(a, r.card!);
    for (const d of [a, b, c]) await until("the phone off every list", async () => (await iphones(d)).length === 0);
    expect([await ready.taken(), await ready.join()]).toEqual([false, "turned away"]);
  }, 90_000);

  test("an introduction in place of an earlier key is refused once used, and for any key that isn't the other app's", async () => {
    const { a, net } = await three();
    const moss = await phoneOn(net, a, "iPhone"), other = await phoneOn(net, a, "Other phone");
    await until("both pairings written down", async () => [moss, other].every((p) => a.links.registry.pairWith(p.key.id) !== undefined));
    const code = await otherApp(net, a, moss), ofOther = await otherApp(net, a, other);
    // The phone has no other app yet: there is nothing to replace.
    expect(await (await otherApp(net, a, moss, { replaces: code.key.id })).taken()).toBe(false);
    expect([await code.join(), await ofOther.join()]).toEqual(["paired", "paired"]);
    for (const replaces of [moss.key.id, other.key.id, ofOther.key.id, idOf(a)]) expect(await (await otherApp(net, a, moss, { replaces })).join()).toBe("turned away");
    const again = await otherApp(net, a, moss, { replaces: code.key.id }), late = await otherApp(net, a, moss, { replaces: code.key.id });
    expect([await again.taken(), await late.taken()]).toEqual([true, true]);
    expect(await again.join()).toBe("paired");
    await until("the earlier key out", async () => !isIn(a, code));
    expect([await again.taken(), await late.taken(), await late.join()]).toEqual([false, false, "turned away"]);
    expect([moss, other, ofOther, again].map((p) => isIn(a, p))).toEqual([true, true, true, true]);
  }, 90_000);

  test("an exchange that fails midway leaves the earlier key and MOSS's pairing as they were, also when the engine ended in the middle", async () => {
    const { a, net, hs } = await three();
    const moss = await phoneOn(net, a, "iPhone");
    await until("the phone's pairing written down", async () => a.links.registry.pairWith(moss.key.id) !== undefined);
    const code = await otherApp(net, a, moss);
    expect(await code.join()).toBe("paired");
    await until("one phone with both apps", async () => (await bothApps(a)) !== undefined && a.links.registry.pairWith(code.key.id) !== undefined);
    const was = [moss, code].map((p) => entry(a, p));
    const store = a.kept.store, set = store.set.bind(store);
    store.set = async (ref, ...rest) => { if (ref.name.startsWith("pair")) throw new Error("the keychain didn't take it"); return set(ref, ...rest); };
    const again = await otherApp(net, a, moss, { replaces: code.key.id });
    await again.join();
    await until("nothing of the new key", async () => a.links.registry.get(again.key.id) === undefined);
    expect([moss, code].map((p) => entry(a, p))).toEqual(was);
    store.set = set;
    // The same once more, and the engine ends before the new one's pairing is written down.
    const halfIn = (d: D) => d.links.registry.add({ id: again.key.id, name: "iPhone", kind: "phone", runsCore: false, app: "code", publicKey: again.key.publicKeyBase64, answerKey: { publicKey: toBase64(again.answer.publicKey), held: "none" } }, { via: "code", phoneParent: moss.key.id, replaces: code.key.id });
    const restarted = async (d: D) => { await d.links.close(); await d.links.registry.kept(); return daemon(net, hs, "Studio", { kept: d.kept }); };
    await halfIn(a);
    const back = await restarted(a);
    expect([isIn(back, moss), isIn(back, code), isIn(back, again)]).toEqual([true, true, false]);
    expect([moss, code].map((p) => entry(back, p))).toEqual(was);
    expect(await told(back, moss)).toBe(code.key.id);
    // It ended after that, and only the earlier key was still to go out: it goes as the engine starts.
    await halfIn(back);
    const { ownKey, peerKey } = back.links.registry.pairWith(code.key.id)!;
    back.links.registry.addPair({ pairId: "whole-by-then", peer: again.key.id, ownKey, peerKey });
    const last = await restarted(back);
    await until("the earlier key out", async () => !isIn(last, code));
    expect([isIn(last, moss), isIn(last, again), await told(last, moss), entry(last, moss)]).toEqual([true, true, again.key.id, was[0]]);
  }, 90_000);

  test("a member that starts again while another one's exchange runs keeps the new key it has by the group, and the earlier one goes out", async () => {
    const { a, b, net, hs } = await three();
    const moss = await phoneOn(net, a, "iPhone");
    await until("the phone's pairing written down", async () => a.links.registry.pairWith(moss.key.id) !== undefined);
    const code = await otherApp(net, a, moss);
    expect(await code.join()).toBe("paired");
    for (const d of [a, b]) await until("one phone with both apps", async () => (await bothApps(d)) !== undefined);
    const again = await otherApp(net, a, moss, { replaces: code.key.id });
    // The moment in which the group has said that the new key is in, and not yet that the earlier one is out.
    const group = a.links.oneGroup!, replaces = group.replacesPhone.bind(group), goesOn = Promise.withResolvers<void>();
    group.replacesPhone = async (old, now) => { await goesOn.promise; return replaces(old, now); };
    const joining = again.join();
    await until("the new key in by the group", async () => isIn(b, again) && isIn(b, code));
    await b.links.close();
    await b.links.registry.kept();
    const back = await daemon(net, hs, "Laptop", { kept: b.kept });
    expect([back.links.registry.get(again.key.id)?.addedBy, isIn(back, code), isIn(back, moss)]).toEqual(["group", true, true]);
    expect(back.links.registry.cutExchange()).toBeUndefined();
    goesOn.resolve();
    expect(await joining).toBe("paired");
    for (const d of [a, back]) await until("the new key in and the earlier one out", async () => !isIn(d, code) && isIn(d, again) && isIn(d, moss) && (await bothApps(d)) !== undefined);
  }, 90_000);

  test("the other way round: MOSS's entry is made again by MOSS Code's introduction, and the phone stays one", async () => {
    const { a, b, c, net } = await three();
    const moss = await phoneOn(net, a, "iPhone");
    await until("the phone's pairing written down", async () => a.links.registry.pairWith(moss.key.id) !== undefined);
    const code = await otherApp(net, a, moss);
    expect(await code.join()).toBe("paired");
    for (const d of [a, b, c]) await until("one phone with both apps on every list", async () => (await bothApps(d)) !== undefined);
    const was = entry(a, code);
    const anew_ = await otherApp(net, a, code, { app: "moss", replaces: moss.key.id });
    expect(await anew_.join()).toBe("paired");
    for (const d of [a, b, c]) await until("the new key in the earlier one's place", async () => !isIn(d, moss) && isIn(d, anew_) && isIn(d, code) && (await bothApps(d)) !== undefined);
    expect(entry(a, code)).toBe(was);
    expect([await told(a, code), await told(a, anew_)]).toEqual([anew_.key.id, code.key.id]);
  }, 90_000);

  test("a device removed while the drive takes its time: its link is cut here at once, and the press and the other environments hear it once it is kept", async () => {
    const { a, b, c } = await three();
    const real = fsWriteIo.flush!, drive = Promise.withResolvers<void>();
    fsWriteIo.flush = async (path, kind) => { if (path.startsWith(a.kept.home)) await drive.promise; return real(path, kind); };
    try {
      const out = (d: D): boolean => d.links.registry.get(c.links.key.id)?.revokedAt !== undefined;
      const r = (await a.call("device.revoke", { id: c.links.key.id }, app)) as { card?: string };
      await press(a, r.card!);
      await until("out here, its link cut", async () => out(a) && !a.links.transport.links().some((l) => l.peer === c.links.key.id && l.up));
      await Bun.sleep(150);
      expect([out(b), a.events.some((e) => e.type === "device_removed")]).toEqual([false, false]);
      drive.resolve();
      await until("out for the other one, and on the person's screens", async () => out(b) && a.events.some((e) => e.type === "device_removed"));
    } finally { drive.resolve(); fsWriteIo.flush = real; }
  }, 60_000);

  test("a phone paired once more by the key it has is the same entry on every member, in the same statements", async () => {
    const { a, b, c, net } = await three();
    const phone = await phoneOn(net, a, "iPhone");
    for (const d of [a, b, c]) await until("the phone on every list", async () => (await iphones(d)).length === 1);
    const now = (d: D) => ({ added: d.links.registry.get(phone.key.id)?.addedAt, said: JSON.stringify(d.links.oneGroup!.statements()) });
    const was = [a, b, c].map(now);
    await phone.close();
    const same = await phoneOn(net, a, "iPhone", phone.store);
    expect(same.key.id).toBe(phone.key.id);
    // Also with a member it came to through the group.
    await same.close();
    await phoneOn(net, c, "iPhone", phone.store);
    expect(c.links.registry.pairWith(phone.key.id)).toBeDefined();
    await Bun.sleep(300);
    expect([a, b, c].map(now)).toEqual(was);
    for (const d of [a, b, c]) expect((await iphones(d)).map((x) => x.id)).toEqual([phone.key.id]);
  }, 90_000);

  test("a key that was said to be one phone with the old one stays when the old one is replaced", async () => {
    const { a, b, c, net } = await three();
    const old = await phoneOn(net, a, "iPhone"), now = await phoneOn(net, b, "iPhone");
    for (const d of [a, b, c]) await until("both keys on every list", async () => (await iphones(d)).length === 2);
    await b.call("device.samePhone", { publicKey: old.key.publicKeyBase64, sig: toBase64(old.key.sign(samePhoneBytes(idOf(b), now.key.id, old.key.id))) }, as(now));
    for (const d of [a, b, c]) await until("one phone on every list", async () => (await iphones(d)).length === 1);
    expect(await anew(b, old, now)).toEqual({ ok: true });
    for (const d of [a, b, c]) {
      await until("the old key out", async () => d.links.registry.get(old.key.id)?.revokedAt !== undefined);
      expect((await iphones(d)).map((x) => x.id)).toEqual([now.key.id]);
      expect(d.links.registry.get(now.key.id)?.revokedAt).toBeUndefined();
    }
  }, 90_000);

  test("two phones of one name stay two on every member, each with when it was paired and last seen", async () => {
    const { a, b, c, net } = await three();
    const one = await phoneOn(net, a, "iPhone");
    await waitFor(() => a.links.registry.get(one.key.id)?.lastSeenAt !== undefined);
    // Another one; or the same after its app was removed with all its keys, which nothing can show.
    const two = await phoneOn(net, b, "iPhone");
    await waitFor(() => b.links.registry.get(two.key.id)?.lastSeenAt !== undefined);
    const paired = [a.links.registry.get(one.key.id)!.addedAt, b.links.registry.get(two.key.id)!.addedAt];
    for (const d of [a, b, c]) {
      await until("both with their times", async () => { const l = await iphones(d); return l.length === 2 && l.every((x) => (x as { lastSeenAt?: number }).lastSeenAt !== undefined); });
      const l = await iphones(d);
      expect([one, two].map((p) => (l.find((x) => x.id === p.key.id) as unknown as { addedAt: number }).addedAt)).toEqual(paired);
    }
    // The card that removes one says which.
    const r = (await c.call("device.revoke", { id: two.key.id }, app)) as { card?: string };
    const rows = (c.broker.cards().find((x) => x.id === r.card)!.fields.detail as { rows: { label: string; value: string }[] }).rows;
    expect(rows.map((x) => x.label)).toEqual(["The device", "What it is", "The app", "Paired", "Last seen"]);
    // Neither speaks for a key nobody paired.
    const stranger = generateEd25519(), key = toBase64(stranger.publicKey);
    await expect(a.call("device.replacesPhone", { publicKey: key, sig: toBase64(stranger.sign(replacesPhoneBytes(idOf(a), one.key.id, deviceIdOf(key)))) }, as(one))).rejects.toThrow("doesn't know that key");
    for (const d of [a, b, c]) expect((await iphones(d)).length).toBe(2);
  }, 90_000);

  test("a paired phone reads every environment it may link with, and a phone that leaves is off every list", async () => {
    const { a, b, c, net } = await three();
    const phone = await startDeviceLinks({
      home: mkdtempSync(join(tmpdir(), "moss-h-phone-")), store: new MemorySecretStore(), clock, self: { name: "Phone", kind: "phone", app: "moss" }, wire: (k) => net.endpoint(k.publicKey),
      mainComputer: false, driver: false, memory: false, oneGroup: false,
    });
    stops.push(() => phone.close());
    const view = await b.links.pairing.begin();
    const joined = await phone.pairing.join(view.qr!);
    await waitFor(() => b.links.pairing.get(view.pairingId)?.status === "words");
    await Promise.all([b.links.pairing.confirm(view.pairingId, joined.words!, { terminal: true }), phone.pairing.confirm(view.pairingId, joined.words!, { terminal: true })]);
    for (const d of [a, b, c]) await until("the phone on every list", async () => (await names(d)).includes("Phone"));
    const asPhone: Caller = { kind: "user", client: "ios", device: phone.key.id };
    const r = (await b.call("device.environments", {}, asPhone)) as { environments: { name: string; publicKey: string; isThis: boolean; isMain: boolean; online: boolean }[] };
    expect(r.environments.map((e) => [e.name, e.isThis, e.isMain, e.online]).sort()).toEqual([["Laptop", true, false, true], ["Server", false, false, true], ["Studio", false, true, true]]);
    expect(r.environments.find((e) => e.name === "Server")!.publicKey).toBe(c.links.registry.self().publicKey);
    const left = (await b.call("device.leave", {}, asPhone)) as { applied: boolean; card?: string };
    expect(left.applied).toBe(false);
    // The phone that leaves answers its own card; another phone doesn't see it.
    const card = b.broker.cards().find((x) => x.id === left.card)!;
    const req = b.asked.at(-1)!;
    const kindOf = (id: string) => b.links.registry.get(id)?.kind;
    expect((card.fields.title as { text: string }).text).toBe("Leave your devices?");
    expect(deviceMayHaveCard(req, phone.key.id, kindOf)).toBe(true);
    expect(deviceMayHaveCard(req, "another-phone", () => "phone")).toBe(false);
    await press(b, left.card!);
    for (const d of [a, b, c]) await until("the phone off every list", async () => !(await names(d)).includes("Phone"));
  }, 90_000);
});
