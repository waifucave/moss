// The outbox for deliveries to sessions other computers run (../outbox.ts) and the link's doors it drives
// (../bot-relay.ts): written before it is sent, retried until the other computer answers, taken there once by its id, in
// order; the sender told the truth. On the in-memory network, temp folders only.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { ContractError, isContractError } from "../../contracts/common";
import type { DeliveredInput, Disposition } from "../../contracts/session-host";
import { linkDeliverySender, mountSessionDelivery, mountSessionStop, sessionStopCheck } from "../bot-relay";
import { LinkOutbox, type DeliverySender } from "../outbox";
import { makeLinkCluster } from "../testing";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "moss-outbox-"));
  dirs.push(d);
  return join(d, "outbox");
}

const msg = (text: string): DeliveredInput => ({ from: "session", session: "c_laptop1", text });
const entries = (dir: string) => readdirSync(dir).filter((n) => n.endsWith(".json") && n !== "wrote.json");
async function until(what: string, f: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await Bun.sleep(10);
  }
}

/** A receiver that takes each delivery once by its id, as the session host does, and answers a repeat the first answer. */
function onceById() {
  const taken: { session: string; text: string; id: string | undefined }[] = [];
  const answers = new Map<string, { disposition: Disposition; seq: number }>();
  const take = async (session: string, input: DeliveredInput, _from: string, meta: { deliveryId?: string }) => {
    if (meta.deliveryId !== undefined && answers.has(meta.deliveryId)) return answers.get(meta.deliveryId)!;
    taken.push({ session, text: (input as { text: string }).text, id: meta.deliveryId });
    const answer = { disposition: "turn" as Disposition, seq: taken.length };
    if (meta.deliveryId !== undefined) answers.set(meta.deliveryId, answer);
    return answer;
  };
  return { taken, take };
}

describe("the outbox for other computers' sessions", () => {
  test("a message to a session on the other computer is taken there, and the sender gets its answer", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    const r = onceById();
    stops.push(mountSessionDelivery(studio.transport, studio.registry, r.take));
    const dir = tempDir();
    const outbox = new LinkOutbox({ dir, now: () => clock.now(), send: linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" }) });
    stops.push(() => outbox.close());
    expect(await outbox.deliver("Studio", "c_studio1", msg("hello"))).toEqual({ disposition: "turn", seq: 1 });
    expect(r.taken).toMatchObject([{ session: "c_studio1", text: "hello" }]);
    expect(r.taken[0]!.id).toMatch(/^d_[A-Za-z0-9_-]{22}$/);
    expect(entries(dir)).toEqual([]);
    expect(outbox.waiting).toBe(0);
  });

  test("a message sent while the other computer is offline arrives once when it comes back, in order", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock, transport: { failFastMs: 100, dialTimeoutMs: 200 } });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    const r = onceById();
    stops.push(mountSessionDelivery(studio.transport, studio.registry, r.take));
    c.net.partition(studio.key.publicKey);
    const dir = tempDir();
    const outbox = new LinkOutbox({ dir, now: () => clock.now(), retryFirstMs: 50, retryMaxMs: 100, answerWaitMs: 2_000, send: linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" }) });
    stops.push(() => outbox.close());
    // Each send is told it waits for Studio, never "not sent": it is kept, on the drive, owner-only.
    for (const text of ["one", "two", "three"]) {
      expect(await outbox.deliver("Studio", "c_studio1", msg(text))).toEqual({ disposition: "queued", seq: 0, waitingFor: "Studio" });
    }
    expect(entries(dir)).toHaveLength(3);
    if (process.platform !== "win32") {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      for (const n of entries(dir)) expect(statSync(join(dir, n)).mode & 0o777).toBe(0o600);
    }
    expect(r.taken).toEqual([]);
    c.net.heal(studio.key.publicKey);
    await until("the three messages", () => r.taken.length === 3 && outbox.waiting === 0);
    await Bun.sleep(200);
    expect(r.taken.map((t) => t.text)).toEqual(["one", "two", "three"]);
    expect(new Set(r.taken.map((t) => t.id)).size).toBe(3);
    expect(entries(dir)).toEqual([]);
  });

  test("a message to a computer whose doors aren't up (it is starting or stopping for an update) waits and lands once they are", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    const told: string[] = [];
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), retryFirstMs: 20, retryMaxMs: 40, answerWaitMs: 2_000, send: linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" }) });
    stops.push(() => outbox.close());
    outbox.attach({ onUndeliverable: (_e, why) => told.push(why) });
    // Studio's link is up but serves no `link.session.deliver` yet: never "the session has ended".
    expect(await outbox.deliver("Studio", "c_studio1", msg("during the restart"))).toEqual({ disposition: "queued", seq: 0, waitingFor: "Studio" });
    const r = onceById();
    stops.push(mountSessionDelivery(studio.transport, studio.registry, r.take));
    await until("delivered once the doors are up", () => outbox.waiting === 0);
    expect(r.taken.map((t) => t.text)).toEqual(["during the restart"]);
    expect(told).toEqual([]);
  });

  test("a try whose answer was lost goes again with the same id, and the receiver takes it once", async () => {
    const r = onceById();
    const ids: string[] = [];
    let lose = true;
    const send: DeliverySender = {
      async deliver(_computer, session, input, o) {
        ids.push(o.deliveryId);
        const answer = await r.take(session, input, "studio-device", { deliveryId: o.deliveryId });
        // It landed, but the answer never came back.
        if (lose) { lose = false; throw new ContractError("timeout", "no answer"); }
        return answer;
      },
      stop: async () => ({ stopped: true }),
    };
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, retryFirstMs: 20, answerWaitMs: 2_000 });
    stops.push(() => outbox.close());
    expect(await outbox.deliver("Studio", "c_studio1", msg("once"))).toMatchObject({ waitingFor: "Studio" });
    await until("the second try", () => ids.length === 2 && outbox.waiting === 0);
    expect(ids[0]).toBe(ids[1]!);
    expect(r.taken.map((t) => t.text)).toEqual(["once"]);
  });

  test("a repeated delivery id is one delivery, never a second copy", async () => {
    const sent: string[] = [];
    let open = false;
    const send: DeliverySender = {
      async deliver(_c, _s, _i, o) {
        if (!open) throw new ContractError("offline", "away");
        sent.push(o.deliveryId);
        return { disposition: "turn", seq: 1 };
      },
      stop: async () => ({ stopped: true }),
    };
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, retryFirstMs: 20, answerWaitMs: 500 });
    stops.push(() => outbox.close());
    const input = { ...msg("same"), deliveryId: "d_fixed0123456789" } as DeliveredInput;
    await outbox.deliver("Studio", "c_studio1", input);
    await outbox.deliver("Studio", "c_studio1", input);
    expect(outbox.waiting).toBe(1);
    open = true;
    await until("sent", () => outbox.waiting === 0);
    expect(sent).toEqual(["d_fixed0123456789"]);
  });

  test("what waits is kept across a restart and goes when the computer is back", async () => {
    const dir = tempDir();
    const away: DeliverySender = { deliver: async () => { throw new ContractError("offline", "away"); }, stop: async () => { throw new ContractError("offline", "away"); } };
    const first = new LinkOutbox({ dir, now: () => clock.now(), send: away, answerWaitMs: 500 });
    await first.deliver("Studio", "c_studio1", msg("before the restart"));
    expect(await first.stop("Studio", "agent_abcdef", "stopped")).toEqual({ stopped: false, waitingFor: "Studio" });
    first.close();
    expect(entries(dir)).toHaveLength(2);

    const got: string[] = [];
    const back: DeliverySender = {
      deliver: async (_c, s, i) => (got.push(`${s}:${(i as { text: string }).text}`), { disposition: "queued", seq: 4 }),
      stop: async (_c, s) => (got.push(`stop ${s}`), { stopped: true }),
    };
    const again = new LinkOutbox({ dir, now: () => clock.now(), send: back });
    stops.push(() => again.close());
    expect(again.waiting).toBe(2);
    again.attach({});
    await until("both", () => again.waiting === 0);
    expect(got).toEqual(["c_studio1:before the restart", "stop agent_abcdef"]);
    expect(entries(dir)).toEqual([]);
  });

  test("the receiver's answer for an ended session is the sender's answer, and nothing is kept", async () => {
    const dir = tempDir();
    // The receiving host's own answer for a session that ended (`#live`), as the link passes it through.
    const send: DeliverySender = { deliver: async () => { throw new ContractError("closed", "session c_studio1 has ended"); }, stop: async () => ({ stopped: true }) };
    const outbox = new LinkOutbox({ dir, now: () => clock.now(), send });
    stops.push(() => outbox.close());
    expect(isContractError(await outbox.deliver("Studio", "c_studio1", msg("late")).catch((e: unknown) => e), "closed")).toBe(true);
    expect(entries(dir)).toEqual([]);
  });

  test("an ended session's answer that comes after the sender was told it waits is said to the sending session", async () => {
    let open = false;
    const send: DeliverySender = {
      deliver: async () => { throw open ? new ContractError("closed", "session c_studio1 has ended") : new ContractError("offline", "away"); },
      stop: async () => ({ stopped: true }),
    };
    const told: { session: string; reason: string }[] = [];
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, retryFirstMs: 20, answerWaitMs: 500 });
    stops.push(() => outbox.close());
    outbox.attach({ onUndeliverable: (e, reason) => told.push({ session: e.session, reason }) });
    expect(await outbox.deliver("Studio", "c_studio1", msg("x"))).toMatchObject({ waitingFor: "Studio" });
    open = true;
    await until("the refusal", () => told.length === 1);
    expect(told).toEqual([{ session: "c_studio1", reason: "c_studio1 has ended" }]);
    expect(outbox.waiting).toBe(0);
  });

  test("a session that ended there holds nothing back: the next message to that computer goes at once", async () => {
    const got: string[] = [];
    const send: DeliverySender = {
      deliver: async (_c, s, i) => {
        if (s === "c_ended") throw new ContractError("closed", `session ${s} has ended`);
        got.push(`${s}:${(i as { text: string }).text}`);
        return { disposition: "turn", seq: 1 };
      },
      stop: async () => ({ stopped: true }),
    };
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send });
    stops.push(() => outbox.close());
    expect(isContractError(await outbox.deliver("Studio", "c_ended", msg("to the ended one")).catch((e: unknown) => e), "closed")).toBe(true);
    expect(await outbox.deliver("Studio", "c_studio1", msg("next"))).toEqual({ disposition: "turn", seq: 1 });
    expect(got).toEqual(["c_studio1:next"]);
    expect(outbox.waiting).toBe(0);
  });

  test("one session asking to be sent again later holds back only that sender's messages to it, in order", async () => {
    let copyArrived = false;
    const got: string[] = [];
    const send: DeliverySender = {
      deliver: async (_c, s, i) => {
        // c_slow's computer lacks the sender's copy yet (the receiver's own `busy`); c_studio1 takes everything.
        if (s === "c_slow" && !copyArrived) throw new ContractError("busy", "c_laptop1's copy hasn't reached Studio yet");
        got.push(`${s}:${(i as { text: string }).text}`);
        return { disposition: "turn", seq: got.length };
      },
      stop: async () => ({ stopped: true }),
    };
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, retryFirstMs: 20, retryMaxMs: 40, answerWaitMs: 300 });
    stops.push(() => outbox.close());
    expect(await outbox.deliver("Studio", "c_slow", msg("a"))).toMatchObject({ waitingFor: "Studio" });
    expect(await outbox.deliver("Studio", "c_slow", msg("b"))).toMatchObject({ waitingFor: "Studio" });
    expect(await outbox.deliver("Studio", "c_studio1", msg("other"))).toEqual({ disposition: "turn", seq: 1 });
    copyArrived = true;
    await until("the held lane", () => outbox.waiting === 0);
    expect(got).toEqual(["c_studio1:other", "c_slow:a", "c_slow:b"]);
  });

  test("only busy answers in a row count toward giving up: a long time off never turns the first busy into a refusal", async () => {
    let calls = 0;
    const send: DeliverySender = {
      deliver: async () => {
        calls++;
        if (calls <= 6) throw new ContractError("offline", "away");
        if (calls === 7) throw new ContractError("busy", "the copy hasn't arrived yet");
        return { disposition: "turn", seq: 3 };
      },
      stop: async () => ({ stopped: true }),
    };
    const told: string[] = [];
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, busyTries: 2, retryFirstMs: 10, retryMaxMs: 20, answerWaitMs: 200 });
    stops.push(() => outbox.close());
    outbox.attach({ onUndeliverable: (_e, why) => told.push(why) });
    await outbox.deliver("Studio", "c_studio1", msg("x"));
    await until("delivered", () => outbox.waiting === 0);
    expect(calls).toBe(8);
    expect(told).toEqual([]);
  });

  test("the host's own delivery id goes on the link as one stable id, the same after a restart", async () => {
    const dir = tempDir();
    const ids: string[] = [];
    const away: DeliverySender = { deliver: async (_c, _s, _i, o) => { ids.push(o.deliveryId); throw new ContractError("offline", "away"); }, stop: async () => ({ stopped: false }) };
    const report = { from: "task-notification", agent: "a_x", backend: "fake", stopReason: "stopped", text: "Stopped.", transcript: "t", deliveryId: "report:a_x:stop" } as DeliveredInput;
    const first = new LinkOutbox({ dir, now: () => clock.now(), send: away, answerWaitMs: 200 });
    await first.deliver("Studio", "b_alpha", report);
    await first.deliver("Studio", "b_alpha", report);
    expect(first.waiting).toBe(1);
    first.close();
    const again = new LinkOutbox({ dir, now: () => clock.now(), send: away, answerWaitMs: 200 });
    stops.push(() => again.close());
    await again.deliver("Studio", "b_alpha", report);
    expect(again.waiting).toBe(1);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toMatch(/^h_[A-Za-z0-9_-]{43}$/);
  });

  test("a stop that waited past its limit is dropped and said so; a stop carries the copy's length", async () => {
    let now = clock.now();
    const seen: (number | undefined)[] = [];
    let open = false;
    const send: DeliverySender = {
      deliver: async () => ({ disposition: "turn", seq: 1 }),
      stop: async (_c, _s, _r, o) => { if (!open) throw new ContractError("offline", "away"); seen.push(o.seenSeq); return { stopped: true }; },
    };
    const told: string[] = [];
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => now, send, answerWaitMs: 200, stopMaxAgeMs: 60_000 });
    stops.push(() => outbox.close());
    outbox.attach({ onUndeliverable: (e, why) => told.push(`${e.kind} ${why}`) });
    expect(await outbox.stop("Studio", "a_old", "stopped", { seenSeq: 4 })).toEqual({ stopped: false, waitingFor: "Studio" });
    now += 61_000;
    open = true;
    expect(await outbox.stop("Studio", "a_new", "stopped", { seenSeq: 9 })).toEqual({ stopped: true });
    expect(seen).toEqual([9]);
    expect(told).toEqual(["stop Studio wasn't back within 1 minutes of the stop, so a_old wasn't stopped and goes on there"]);
  });

  test("a full outbox answers a new message busy at once (its sender tries again later) and writes nothing", async () => {
    const dir = tempDir();
    const send: DeliverySender = { deliver: async () => { throw new ContractError("offline", "away"); }, stop: async () => ({ stopped: false }) };
    const outbox = new LinkOutbox({ dir, now: () => clock.now(), send, maxEntries: 1, answerWaitMs: 300 });
    stops.push(() => outbox.close());
    await outbox.deliver("Studio", "c_studio1", msg("first"));
    const err = await outbox.deliver("Studio", "c_studio1", msg("second")).catch((e: unknown) => e);
    expect(isContractError(err, "busy")).toBe(true);
    expect((err as Error).message).toContain("not sent");
    expect(entries(dir)).toHaveLength(1);
  });

  test("a message whose session now runs here goes to this computer's own host", async () => {
    const send: DeliverySender = { deliver: async () => { throw new ContractError("offline", "away"); }, stop: async () => ({ stopped: false }) };
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, retryFirstMs: 20, answerWaitMs: 300 });
    stops.push(() => outbox.close());
    let here = false;
    const local: string[] = [];
    outbox.attach({
      route: () => (here ? { here: true } : undefined),
      local: { deliver: async (s) => (local.push(s), { disposition: "folded", seq: 9 }), stop: async () => {} },
    });
    await outbox.deliver("Studio", "b_alpha", msg("for alpha"));
    here = true;
    await until("taken here", () => local.length === 1 && outbox.waiting === 0);
    expect(local).toEqual(["b_alpha"]);
  });

  test("TaskStop of a session on the other computer stops it there; a bot's conversation is never stopped from another computer", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    const views: Record<string, { id: string; kind: "agent" | "bot" | "coding"; computer: string; bot?: string }> = {
      agent_onstudio: { id: "agent_onstudio", kind: "agent", computer: "Studio", bot: "alpha" },
      agent_onlaptop: { id: "agent_onlaptop", kind: "agent", computer: "Laptop", bot: "alpha" },
      b_alpha: { id: "b_alpha", kind: "bot", computer: "Studio", bot: "alpha" },
    };
    const stopped: string[] = [];
    stops.push(mountSessionStop(studio.transport, studio.registry, async (s) => { stopped.push(s); }, { check: sessionStopCheck({ host: { get: (id) => views[id] }, computer: () => "Studio" }) }));
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send: linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" }) });
    stops.push(() => outbox.close());
    expect(await outbox.stop("Studio", "agent_onstudio", "stopped")).toEqual({ stopped: true });
    expect(stopped).toEqual(["agent_onstudio"]);
    for (const target of ["b_alpha", "agent_onlaptop", "agent_nowhere"]) {
      expect(isContractError(await outbox.stop("Studio", target).catch((e: unknown) => e), "refused")).toBe(true);
    }
    expect(stopped).toEqual(["agent_onstudio"]);
  });
});

describe("a stop that waited", () => {
  test("is refused when the person wrote to the session after the copy it was asked on, and taken when they didn't", () => {
    const log = [
      { seq: 0, type: "input", input: { from: "session" } }, { seq: 1, type: "turn_started" },
      { seq: 2, type: "input", input: { from: "user" } },
    ];
    const check = sessionStopCheck({
      host: { get: () => ({ id: "c_studio1", kind: "coding", computer: "Studio" }) }, computer: () => "Studio",
      history: (_id, o) => log.filter((r) => r.seq > (o.afterSeq ?? -1)),
    });
    const peer = { device: "laptop", computer: "Laptop" };
    expect(() => check("c_studio1", peer, { seenSeq: 2 })).toThrow("had the person's own message");
    expect(() => check("c_studio1", peer, { seenSeq: 3 })).not.toThrow();
    expect(() => check("c_studio1", peer, {})).not.toThrow();
  });
});

describe("the link's doors take only a paired computer's own requests", () => {
  /** The door's handler, called as the link would with an authenticated peer device. */
  function door(mount: (t: { handle(method: string, fn: (p: unknown, from: string) => unknown): () => void }) => () => void) {
    let fn: ((p: unknown, from: string) => unknown) | undefined;
    mount({ handle: (_m, f) => ((fn = f), () => {}) });
    return (params: unknown, from: string) => Promise.resolve().then(() => fn!(params, from));
  }
  const devices: Record<string, { runsCore: boolean; computer?: string; revokedAt?: number }> = {
    laptop: { runsCore: true, computer: "Laptop" },
    phone: { runsCore: false },
    old: { runsCore: true, computer: "Old", revokedAt: 1 },
  };
  const registry = { get: (id: string) => devices[id] as never };

  test("a computer that isn't paired, a revoked one, a phone, or one naming another computer can't deliver or stop", async () => {
    const taken: string[] = [];
    const deliver = door((t) => mountSessionDelivery(t, registry, async (s) => (taken.push(s), { disposition: "turn", seq: 0 })));
    const stop = door((t) => mountSessionStop(t, registry, async (s) => { taken.push(`stop ${s}`); }, { check: () => {} }));
    const params = (computer: string) => ({ id: "c_studio1", computer, deliveryId: "d_0123456789abcdef", input: { from: "session", session: "c_laptop1", text: "hi" } });
    for (const [from, computer] of [["stranger", "Stranger"], ["old", "Old"], ["phone", "Laptop"], ["laptop", "Studio"]] as const) {
      expect(isContractError(await deliver(params(computer), from).catch((e: unknown) => e), "refused")).toBe(true);
      expect(isContractError(await stop({ id: "agent_abcdef", computer }, from).catch((e: unknown) => e), "refused")).toBe(true);
    }
    expect(taken).toEqual([]);
    expect(await deliver(params("Laptop"), "laptop")).toEqual({ disposition: "turn", seq: 0 });
    expect(await stop({ id: "agent_abcdef", computer: "Laptop" }, "laptop")).toEqual({ stopped: true });
    expect(taken).toEqual(["c_studio1", "stop agent_abcdef"]);
  });
});

describe("the sending session's record of a message held for a computer", () => {
  const sender = (o: { down: () => boolean; hang?: boolean }): DeliverySender => ({
    async deliver() {
      if (o.hang === true) return new Promise<never>(() => {});
      if (o.down()) throw new ContractError("offline", "Studio is off");
      return { disposition: "turn", seq: 1 };
    },
    async stop() { return { stopped: true }; },
  });
  const held = (text: string): DeliveredInput => ({ ...msg(text), deliveryId: "m_held_0001" } as DeliveredInput);

  test("its end is recorded after a restart, also when it is sent again meanwhile, and only once it was said to wait", async () => {
    const dir = tempDir();
    let down = true;
    const first: string[] = [];
    const a = new LinkOutbox({ dir, now: () => clock.now(), send: sender({ down: () => down }), answerWaitMs: 50, retryFirstMs: 60_000 });
    a.attach({ onState: (_e, s) => void first.push(s.state) });
    expect(await a.deliver("Studio", "c_studio1", held("held"))).toMatchObject({ disposition: "queued", waitingFor: "Studio" });
    expect(first).toEqual(["waiting"]);
    a.close();
    // After the restart: the same message sent again (a new wait on it), and Studio back.
    down = false;
    const after: string[] = [];
    const b = new LinkOutbox({ dir, now: () => clock.now(), send: sender({ down: () => down }), answerWaitMs: 2_000, retryFirstMs: 60_000 });
    stops.push(() => b.close());
    // Sent again before the outbox starts what waits: the restart's entry, with a new wait on it.
    const again = b.deliver("Studio", "c_studio1", held("held"));
    b.attach({ onState: (_e, s) => void after.push(s.state) });
    expect(await again).toEqual({ disposition: "turn", seq: 1 });
    expect(after).toEqual(["taken"]);
    expect(entries(dir)).toEqual([]);
  });

  test("a message its sender wasn't told waits records nothing when a restart sends it", async () => {
    const dir = tempDir();
    // Its try never answered before the engine stopped (no close: as a crash leaves it).
    const a = new LinkOutbox({ dir, now: () => clock.now(), send: sender({ down: () => false, hang: true }), answerWaitMs: 60_000, retryFirstMs: 60_000 });
    stops.push(() => a.close());
    const states: string[] = [];
    a.attach({ onState: (_e, s) => void states.push(s.state) });
    void a.deliver("Studio", "c_studio1", held("held")).catch(() => {});
    await until("written", () => entries(dir).length === 1);
    const b = new LinkOutbox({ dir, now: () => clock.now(), send: sender({ down: () => false }), retryFirstMs: 60_000 });
    stops.push(() => b.close());
    b.attach({ onState: (_e, s) => void states.push(s.state) });
    await until("delivered", () => b.waiting === 0);
    expect(states).toEqual([]);
  });
});

describe("a message for a computer the person removed", () => {
  test("is refused at its next try and the sender told; while the computer was only off, it waited", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock, transport: { failFastMs: 100, dialTimeoutMs: 200 } });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    const r = onceById();
    stops.push(mountSessionDelivery(studio.transport, studio.registry, r.take));
    c.net.partition(studio.key.publicKey);
    const dir = tempDir();
    const outbox = new LinkOutbox({ dir, now: () => clock.now(), send: linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" }), answerWaitMs: 300, retryFirstMs: 30, retryMaxMs: 60 });
    stops.push(() => outbox.close());
    const told: string[] = [];
    outbox.attach({ onUndeliverable: (_e, why) => void told.push(why) });
    expect(await outbox.deliver("Studio", "c_studio1", msg("held"))).toMatchObject({ disposition: "queued", waitingFor: "Studio" });
    await Bun.sleep(200);
    expect(outbox.waiting).toBe(1);
    await laptop.registry.revoke(studio.id);
    await until("given up", () => outbox.waiting === 0);
    expect(told).toEqual(["Studio was removed from your computers"]);
    expect(r.taken).toEqual([]);
  });
});

describe("what an outbox entry waits through", () => {
  test("each try carries this computer's fence as it is then: a message written before the lease's epoch rose is taken", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    const r = onceById();
    // Studio has seen the lease at epoch 4: anything stamped earlier is an old main's.
    stops.push(mountSessionDelivery(studio.transport, studio.registry, r.take, { isStale: (epoch) => epoch < 4 }));
    let epoch = 3;
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send: linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" }), fence: () => ({ scope: "group:1", epoch }), answerWaitMs: 300, retryFirstMs: 20, retryMaxMs: 40 });
    stops.push(() => outbox.close());
    const told: string[] = [];
    outbox.attach({ onUndeliverable: (_e, why) => void told.push(why) });
    // Written while this computer's view is behind: refused not_main, and it waits (never final).
    expect(await outbox.deliver("Studio", "c_studio1", msg("report"))).toMatchObject({ disposition: "queued" });
    await Bun.sleep(150);
    expect(outbox.waiting).toBe(1);
    expect(r.taken).toEqual([]);
    // Its view catches up (the lease renewed at epoch 4): the next try carries the new fence and lands, once.
    epoch = 4;
    await until("delivered", () => outbox.waiting === 0);
    expect(r.taken.map((t) => t.text)).toEqual(["report"]);
    expect(told).toEqual([]);
  });

  test("a receiver's own trouble (a plain error, its disk) is tried again, not final", async () => {
    let calls = 0;
    const send: DeliverySender = {
      deliver: async () => {
        calls++;
        if (calls === 1) throw new ContractError("failed", "ENOSPC: no space left on device");
        return { disposition: "turn", seq: 2 };
      },
      stop: async () => ({ stopped: true }),
    };
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, retryFirstMs: 10, retryMaxMs: 20, answerWaitMs: 50 });
    stops.push(() => outbox.close());
    const told: string[] = [];
    outbox.attach({ onUndeliverable: (_e, why) => void told.push(why) });
    await outbox.deliver("Studio", "c_studio1", msg("x"));
    await until("delivered", () => outbox.waiting === 0);
    expect(calls).toBe(2);
    expect(told).toEqual([]);
  });

  test("busy answers give up only after enough time as well as enough tries", async () => {
    let now = clock.now();
    const send: DeliverySender = { deliver: async () => { throw new ContractError("busy", "the copy hasn't arrived yet"); }, stop: async () => ({ stopped: true }) };
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => now, send, busyTries: 3, busyMaxMs: 60_000, retryFirstMs: 5, retryMaxMs: 10, answerWaitMs: 20 });
    stops.push(() => outbox.close());
    const told: string[] = [];
    outbox.attach({ onUndeliverable: (_e, why) => void told.push(why) });
    await outbox.deliver("Studio", "c_studio1", msg("x"));
    // Many tries within the minute: still waiting.
    await Bun.sleep(200);
    expect(outbox.waiting).toBe(1);
    expect(told).toEqual([]);
    // A minute later, the next busy gives it up, said so.
    now += 61_000;
    await until("given up", () => outbox.waiting === 0);
    expect(told).toEqual(["the copy hasn't arrived yet"]);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("an entry a start can't read now is kept and read again; only one that isn't an entry is removed", async () => {
    const dir = tempDir();
    const away: DeliverySender = { deliver: async () => { throw new ContractError("offline", "away"); }, stop: async () => ({ stopped: false }) };
    const first = new LinkOutbox({ dir, now: () => clock.now(), send: away, answerWaitMs: 20, retryFirstMs: 60_000 });
    await first.deliver("Studio", "c_studio1", msg("kept"));
    first.close();
    const [name] = entries(dir);
    writeFileSync(join(dir, "0000000000000099-d_notAnEntry000000000000.json"), "{ not json");
    chmodSync(join(dir, name!), 0o000);
    const taken: string[] = [];
    const ok: DeliverySender = { deliver: async (_c, _s, i) => { taken.push((i as { text: string }).text); return { disposition: "turn", seq: 1 }; }, stop: async () => ({ stopped: true }) };
    const again = new LinkOutbox({ dir, now: () => clock.now(), send: ok, retryFirstMs: 20, retryMaxMs: 40 });
    stops.push(() => again.close());
    again.attach({});
    expect(again.waiting).toBe(0);
    expect(entries(dir)).toEqual([name!]);
    chmodSync(join(dir, name!), 0o600);
    await until("read again and delivered", () => taken.length === 1);
    expect(taken).toEqual(["kept"]);
  });
});
