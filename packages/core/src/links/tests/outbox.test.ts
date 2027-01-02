// The outbox for deliveries to sessions other computers run (../outbox.ts) and the link's doors it drives
// (../bot-relay.ts): written before it is sent, retried until the other computer answers, taken there once by its id, in
// order; the sender told the truth. A message or a stop for a computer that is off is refused once the offline window
// runs out, with nothing left behind; only a report (an agent's, a routine's result) is held for it. On the in-memory
// network, temp folders only.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { ContractError, isContractError } from "../../contracts/common";
import type { DeliveredInput, Disposition } from "../../contracts/session-host";
import { linkDeliverySender, mountSessionDelivery, mountSessionStop, sessionStopCheck } from "../bot-relay";
import { AGENT_REPORT_LABEL, heldDelivery, LinkOutbox, type DeliverySender } from "../outbox";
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
/** An agent's report: held for a computer that is off, however long. */
const report = (text: string): DeliveredInput => ({ from: "task-notification", agent: "agent_abcdef", backend: "fake", stopReason: "end_turn", text, transcript: "t" } as DeliveredInput);
/** A routine's result (or a run's own input, by where it goes): held only for its bot's conversation. */
const routine = (text: string): DeliveredInput => ({ from: "routine", routine: "r_nightly", name: "Nightly", sideThread: "t_side000001", text });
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

describe("the outbox for other environments' sessions", () => {
  test("a message to a session on the other environment is taken there, and the sender gets its answer", async () => {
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

  test("a delivery dials even after a recent failed connection when the peer is back", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock, transport: { failFastMs: 30_000, redialBackoffMs: [60_000] } });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!, laptop = c.devices.get("Laptop")!, r = onceById();
    stops.push(mountSessionDelivery(studio.transport, studio.registry, r.take));
    c.net.partition(studio.key.publicKey);
    await expect(laptop.transport.connect(studio.key.id)).rejects.toThrow();
    c.net.heal(studio.key.publicKey);
    const send = linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" });
    const box = new LinkOutbox({ dir: tempDir(), send, now: () => clock.now(), offlineWindowMs: 0 });
    stops.push(() => box.close());
    expect(await box.deliver("Studio", "c_studio1", msg("hello"))).toEqual({ disposition: "turn", seq: 1 });
    expect(r.taken).toHaveLength(1);
  });

  test("a network change restarts the known offline interval even after an earlier refusal", async () => {
    let now = 1000;
    const wall = new SystemClock();
    wall.now = () => now;
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock: wall, transport: { failFastMs: 0, redialBackoffMs: [60_000] } });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!, laptop = c.devices.get("Laptop")!, r = onceById();
    stops.push(mountSessionDelivery(studio.transport, studio.registry, r.take));
    c.net.partition(studio.key.publicKey);
    await expect(laptop.transport.connect(studio.key.id)).rejects.toThrow();
    const send = linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" });
    let tries = 0;
    const box = new LinkOutbox({ dir: tempDir(), now: () => now, retryFirstMs: 20,
      send: { ...send, deliver: async (...args) => { tries++; return send.deliver(...args); } } });
    stops.push(() => box.close());
    now += 60_000;
    await expect(box.deliver("Studio", "c_studio1", msg("first"))).rejects.toThrow("Studio is off");
    laptop.transport.networkChanged();
    expect(send.downSince!("Studio")).toBe(now);
    const sent = box.deliver("Studio", "c_studio1", msg("second"));
    await until("tried again after wake", () => tries >= 3);
    c.net.heal(studio.key.publicKey);
    expect(await sent).toMatchObject({ seq: 1 });
    expect(r.taken.map((t) => t.text)).toEqual(["second"]);
  });

  test("the link remembers when a peer was first found away, even before its first connection", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock, transport: { failFastMs: 0, dialTimeoutMs: 200 } });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!, laptop = c.devices.get("Laptop")!;
    const sender = linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" });
    c.net.partition(studio.key.publicKey);
    await expect(laptop.transport.connect(studio.key.id)).rejects.toThrow();
    const since = sender.downSince!("Studio");
    expect(since).toBeNumber();
    await expect(laptop.transport.connect(studio.key.id)).rejects.toThrow();
    expect(sender.downSince!("Studio")).toBe(since);
    c.net.heal(studio.key.publicKey);
    await laptop.transport.connect(studio.key.id);
    expect(sender.downSince!("Studio")).toBeUndefined();
  });

  test("a ping for an environment that is off is kept across a restart here, and arrives once also when its answer was lost", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock, transport: { failFastMs: 100, dialTimeoutMs: 200 } });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!, laptop = c.devices.get("Laptop")!, r = onceById();
    let answers = 0;
    // The first answer never comes back: taken there, and asked again.
    stops.push(mountSessionDelivery(studio.transport, studio.registry, async (...a) => {
      const answer = await r.take(...a);
      if (++answers === 1) throw new ContractError("timeout", "the answer was lost");
      return answer;
    }));
    c.net.partition(studio.key.publicKey);
    const dir = tempDir(), box = () => new LinkOutbox({ dir, now: () => clock.now(), retryFirstMs: 30, retryMaxMs: 60, offlineWindowMs: 50, send: linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" }) });
    const first = box();
    expect(await first.deliver("Studio", "c_studio1", { from: "notice", label: "ping, on Laptop", text: "Done", ping: "wait", deliveryId: "ping-0123456789" })).toEqual({ disposition: "queued", seq: 0, waitingFor: "Studio" });
    first.close();
    expect(entries(dir)).toHaveLength(1);
    const second = box();
    stops.push(() => second.close());
    second.attach({});
    c.net.heal(studio.key.publicKey);
    await until("the ping goes", () => second.waiting === 0);
    expect([r.taken, answers]).toEqual([[{ session: "c_studio1", text: "Done", id: "ping-0123456789" }], 2]);
    expect(entries(dir)).toEqual([]);
  });

  test("a routine's result sent while the other environment is off is held, and arrives once when it comes back, in order", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock, transport: { failFastMs: 100, dialTimeoutMs: 200 } });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    const r = onceById();
    stops.push(mountSessionDelivery(studio.transport, studio.registry, r.take));
    c.net.partition(studio.key.publicKey);
    const dir = tempDir();
    const outbox = new LinkOutbox({ dir, now: () => clock.now(), retryFirstMs: 50, retryMaxMs: 100, answerWaitMs: 2_000, offlineWindowMs: 100, send: linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" }) });
    stops.push(() => outbox.close());
    // Each send is told it waits for Studio, never "not sent": it is kept, on the drive, owner-only.
    for (const text of ["one", "two", "three"]) {
      expect(await outbox.deliver("Studio", "b_alpha", routine(text))).toEqual({ disposition: "queued", seq: 0, waitingFor: "Studio" });
    }
    // Long past the offline window: still held.
    await Bun.sleep(400);
    expect(outbox.waiting).toBe(3);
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

  test("a message to an environment whose doors aren't up yet (it is starting) lands once they are, within the window", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    const told: string[] = [];
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), retryFirstMs: 20, retryMaxMs: 40, answerWaitMs: 2_000, send: linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" }) });
    stops.push(() => outbox.close());
    outbox.attach({ onUndeliverable: (_e, why) => told.push(why) });
    // Studio's link is up but serves no `link.session.deliver` yet: never "the session has ended". Its sender waits.
    const sent = outbox.deliver("Studio", "c_studio1", msg("during the restart"));
    await Bun.sleep(100);
    const r = onceById();
    stops.push(mountSessionDelivery(studio.transport, studio.registry, r.take));
    expect(await sent).toEqual({ disposition: "turn", seq: 1 });
    expect(outbox.waiting).toBe(0);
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
    // Its sender waits through the second try, and hears the receiver's first answer.
    expect(await outbox.deliver("Studio", "c_studio1", msg("once"))).toEqual({ disposition: "turn", seq: 1 });
    expect(outbox.waiting).toBe(0);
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
    const input = { ...report("same"), deliveryId: "d_fixed0123456789" } as DeliveredInput;
    await outbox.deliver("Studio", "c_studio1", input);
    await outbox.deliver("Studio", "c_studio1", input);
    expect(outbox.waiting).toBe(1);
    open = true;
    await until("sent", () => outbox.waiting === 0);
    expect(sent).toEqual(["d_fixed0123456789"]);
  });

  test("a held report is kept across a restart and goes when the environment is back; a stop is never kept", async () => {
    const dir = tempDir();
    const away: DeliverySender = { deliver: async () => { throw new ContractError("offline", "away"); }, stop: async () => { throw new ContractError("offline", "away"); } };
    const first = new LinkOutbox({ dir, now: () => clock.now(), send: away, answerWaitMs: 500, offlineWindowMs: 50, retryFirstMs: 20 });
    await first.deliver("Studio", "c_studio1", report("before the restart"));
    const refused = await first.stop("Studio", "agent_abcdef", "stopped").catch((e: unknown) => e);
    expect(isContractError(refused, "computer_offline")).toBe(true);
    expect((refused as Error).message).toBe("Not delivered: Studio is off, so agent_abcdef wasn't stopped and may still be running there");
    first.close();
    expect(entries(dir)).toHaveLength(1);

    const got: string[] = [];
    const back: DeliverySender = {
      deliver: async (_c, s, i) => (got.push(`${s}:${(i as { text: string }).text}`), { disposition: "queued", seq: 4 }),
      stop: async (_c, s) => (got.push(`stop ${s}`), { stopped: true }),
    };
    const again = new LinkOutbox({ dir, now: () => clock.now(), send: back });
    stops.push(() => again.close());
    expect(again.waiting).toBe(1);
    again.attach({});
    await until("the report", () => again.waiting === 0);
    expect(got).toEqual(["c_studio1:before the restart"]);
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

  test("a late archived refusal tells the sender how to restore the session", async () => {
    let open = false;
    const why = "This session is archived. Restore it first.";
    const send: DeliverySender = {
      deliver: async () => { throw open ? new ContractError("closed", why, { archived: true }) : new ContractError("offline", "away"); },
      stop: async () => ({ stopped: true }),
    };
    const told: string[] = [];
    const box = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, retryFirstMs: 20 });
    stops.push(() => box.close());
    box.attach({ onUndeliverable: (_, reason) => told.push(reason) });
    expect(await box.deliver("Studio", "c_studio1", report("x"))).toMatchObject({ waitingFor: "Studio" });
    open = true;
    await until("the refusal", () => told.length === 1);
    expect(told).toEqual([why]);
  });

  test("an ended session's answer that comes after a report's sender was told it waits is said to the sending session", async () => {
    let open = false;
    const send: DeliverySender = {
      deliver: async () => { throw open ? new ContractError("closed", "session c_studio1 has ended") : new ContractError("offline", "away"); },
      stop: async () => ({ stopped: true }),
    };
    const told: { session: string; reason: string }[] = [];
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, retryFirstMs: 20, answerWaitMs: 500 });
    stops.push(() => outbox.close());
    outbox.attach({ onUndeliverable: (e, reason) => told.push({ session: e.session, reason }) });
    expect(await outbox.deliver("Studio", "c_studio1", report("x"))).toMatchObject({ waitingFor: "Studio" });
    open = true;
    await until("the refusal", () => told.length === 1);
    expect(told).toEqual([{ session: "c_studio1", reason: "c_studio1 has ended" }]);
    expect(outbox.waiting).toBe(0);
  });

  test("a session that ended there holds nothing back: the next message to that environment goes at once", async () => {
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

  test("a stop to an environment that stays off is refused at the window's end, saying the session may still be running there; a stop carries the copy's length", async () => {
    const seen: (number | undefined)[] = [];
    let open = false, tries = 0;
    // The outbox's clock is this row's own: the window ends when the row says so, however busy the machine is.
    let now = 1_000;
    const WINDOW = 60_000;
    const send: DeliverySender = {
      deliver: async () => ({ disposition: "turn", seq: 1 }),
      stop: async (_c, _s, _r, o) => { tries++; if (!open) throw new ContractError("offline", "away"); seen.push(o.seenSeq); return { stopped: true }; },
    };
    const told: string[] = [];
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => now, send, answerWaitMs: 50, retryFirstMs: 20, retryMaxMs: 20, offlineWindowMs: WINDOW });
    stops.push(() => outbox.close());
    outbox.attach({ onUndeliverable: (e, why) => told.push(`${e.kind} ${why}`) });
    let answered = false;
    const stopping = outbox.stop("Studio", "a_old", "stopped", { seenSeq: 4 }).catch((e: unknown) => e).finally(() => { answered = true; });
    await until("the stop is tried and tried again", () => tries >= 2);
    // A moment before the window's end it is still tried, and nobody is told anything.
    now += WINDOW - 1;
    const soFar = tries;
    await until("tried again inside the window", () => tries >= soFar + 2);
    expect([answered, outbox.waiting, told]).toEqual([false, 1, []]);
    now += 1;
    const err = await stopping;
    expect(isContractError(err, "computer_offline")).toBe(true);
    expect((err as Error).message).toBe("Not delivered: Studio is off, so a_old wasn't stopped and may still be running there");
    expect(outbox.waiting).toBe(0);
    // Its sender heard it: nothing said again.
    expect(told).toEqual([]);
    open = true;
    // Studio is back: the next stop goes, the old one never.
    await Bun.sleep(50);
    expect(await outbox.stop("Studio", "a_new", "stopped", { seenSeq: 9 })).toEqual({ stopped: true });
    expect(seen).toEqual([9]);
  });

  test("a stop whose window went by before it was tried (a slow drive) is tried once: off is said as off, and one that is on stops it", async () => {
    // Every look at the clock is past the window already.
    let now = 0, off = true, tries = 0;
    const send: DeliverySender = {
      deliver: async () => ({ disposition: "turn", seq: 1 }),
      stop: async () => { tries++; if (off) throw new ContractError("offline", "away"); return { stopped: true }; },
    };
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => (now += 400), send, answerWaitMs: 2_000, retryFirstMs: 20, retryMaxMs: 20, offlineWindowMs: 300 });
    stops.push(() => outbox.close());
    const err = await outbox.stop("Studio", "a_one", "stopped").catch((e: unknown) => e) as ContractError;
    expect([err.code, err.message]).toEqual(["computer_offline", "Not delivered: Studio is off, so a_one wasn't stopped and may still be running there"]);
    expect([tries > 0, outbox.waiting]).toEqual([true, 0]);
    off = false;
    expect(await outbox.stop("Studio", "a_two", "stopped")).toEqual({ stopped: true });
  });

  test("a stop whose try is still out when its answer is due hears what comes of it: off is said as off, and nothing is left", async () => {
    const out = Promise.withResolvers<{ stopped: boolean }>();
    let tries = 0;
    const told: string[] = [];
    const send: DeliverySender = { deliver: async () => ({ disposition: "turn", seq: 1 }), stop: () => { tries++; return out.promise; } };
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, answerWaitMs: 20, retryFirstMs: 10_000, offlineWindowMs: 60 });
    stops.push(() => outbox.close());
    outbox.attach({ onUndeliverable: (e, why) => told.push(`${e.kind} ${why}`) });
    const stopping = outbox.stop("Studio", "a_one", "stopped").catch((e: unknown) => e);
    // Its answer was due after 140 ms.
    await Bun.sleep(300);
    out.reject(new ContractError("offline", "away"));
    const err = await stopping as ContractError;
    expect([err.code, err.message]).toEqual(["computer_offline", "Not delivered: Studio is off, so a_one wasn't stopped and may still be running there"]);
    expect([tries, outbox.waiting, told]).toEqual([1, 0, []]);
  });

  test("a stop behind another delivery whose answer is due hears that its environment is off as soon as that one finds it out", async () => {
    const out = Promise.withResolvers<never>();
    let stopTries = 0;
    const send: DeliverySender = { deliver: () => out.promise, stop: async () => { stopTries++; throw new ContractError("offline", "away"); } };
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, answerWaitMs: 20, retryFirstMs: 10_000, offlineWindowMs: 60 });
    stops.push(() => outbox.close());
    const message = outbox.deliver("Studio", "c_studio1", msg("first")).catch((e: unknown) => e);
    const stopping = outbox.stop("Studio", "a_one", "stopped").catch((e: unknown) => e);
    await Bun.sleep(300);
    out.reject(new ContractError("offline", "away"));
    const err = await stopping as ContractError;
    expect([err.code, err.message, stopTries]).toEqual(["computer_offline", "Not delivered: Studio is off, so a_one wasn't stopped and may still be running there", 0]);
    await message;
  });

  test("a stop from before a start, asked longer ago than the window, is never sent", async () => {
    const dir = tempDir();
    let tries = 0;
    const first = new LinkOutbox({ dir, now: () => 1_000, send: { deliver: async () => ({ disposition: "turn", seq: 1 }), stop: () => new Promise(() => undefined) }, offlineWindowMs: 300 });
    void first.stop("Studio", "a_one", "stopped").catch(() => undefined);
    await until("written", () => entries(dir).length === 1);
    const told: string[] = [];
    const again = new LinkOutbox({ dir, now: () => 60_000, send: { deliver: async () => ({ disposition: "turn", seq: 1 }), stop: async () => { tries++; return { stopped: true }; } }, offlineWindowMs: 300 });
    stops.push(() => again.close(), () => first.close());
    again.attach({ onUndeliverable: (e, why) => told.push(`${e.kind} ${e.session} ${why}`) });
    await until("given up", () => again.waiting === 0);
    expect([tries, told.length]).toEqual([0, 1]);
    expect(told[0]).toBe("stop a_one Studio didn't take the stop in time");
  });

  test("a full outbox answers a new message busy at once (its sender tries again later) and writes nothing", async () => {
    const dir = tempDir();
    const send: DeliverySender = { deliver: async () => { throw new ContractError("offline", "away"); }, stop: async () => ({ stopped: false }) };
    const outbox = new LinkOutbox({ dir, now: () => clock.now(), send, maxEntries: 1, answerWaitMs: 300 });
    stops.push(() => outbox.close());
    await outbox.deliver("Studio", "c_studio1", report("first"));
    const err = await outbox.deliver("Studio", "c_studio1", msg("second")).catch((e: unknown) => e);
    expect(isContractError(err, "busy")).toBe(true);
    expect((err as Error).message).toContain("not sent");
    expect(entries(dir)).toHaveLength(1);
  });

  test("a message whose session now runs here goes to this environment's own host", async () => {
    const send: DeliverySender = { deliver: async () => { throw new ContractError("offline", "away"); }, stop: async () => ({ stopped: false }) };
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, retryFirstMs: 20, answerWaitMs: 300 });
    stops.push(() => outbox.close());
    let here = false;
    const local: string[] = [];
    outbox.attach({
      route: () => (here ? { here: true } : undefined),
      local: { deliver: async (s) => (local.push(s), { disposition: "folded", seq: 9 }), stop: async () => {} },
    });
    const sent = outbox.deliver("Studio", "b_alpha", msg("for alpha"));
    await Bun.sleep(30);
    here = true;
    expect(await sent).toEqual({ disposition: "folded", seq: 9 });
    expect(outbox.waiting).toBe(0);
    expect(local).toEqual(["b_alpha"]);
  });

  test("TaskStop of a session on the other environment stops it there; a bot's conversation is never stopped from another environment", async () => {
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

describe("an environment that is off: a message fails, a report is held", () => {
  /** Studio and Laptop on the in-memory network, Studio's door taking each delivery once by its id, and Laptop's outbox. */
  async function pair(o: { windowMs: number }) {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock, transport: { failFastMs: 100, dialTimeoutMs: 200 } });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    const r = onceById();
    stops.push(mountSessionDelivery(studio.transport, studio.registry, r.take));
    const dir = tempDir();
    const outbox = new LinkOutbox({
      dir, now: () => clock.now(), retryFirstMs: 30, retryMaxMs: 60, answerWaitMs: 2_000, offlineWindowMs: o.windowMs,
      send: linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" }),
      watchLinks: (fn) => laptop.transport.watch((v) => { if (v.up) { const n = laptop.registry.get(v.peer)?.computer; if (n) fn(n); } }),
    });
    stops.push(() => outbox.close());
    const told: string[] = [];
    outbox.attach({ onUndeliverable: (_e, why) => void told.push(why) });
    return { c, studio, r, dir, outbox, told };
  }

  test("a message to a session on an environment that is off comes back Not delivered within the window and nothing is left in the outbox", async () => {
    const p = await pair({ windowMs: 2_000 });
    p.c.net.partition(p.studio.key.publicKey);
    const at = Date.now();
    const err = await p.outbox.deliver("Studio", "c_studio1", msg("are you there")).catch((e: unknown) => e);
    const took = Date.now() - at;
    expect(isContractError(err, "computer_offline")).toBe(true);
    expect((err as Error).message).toBe("Not delivered: Studio is off");
    expect(took).toBeGreaterThanOrEqual(1_900);
    expect(took).toBeLessThan(6_000);
    expect(p.outbox.waiting).toBe(0);
    expect(entries(p.dir)).toEqual([]);
    // Studio has been off longer than the window: the next message is refused at its first try.
    const again = Date.now();
    expect(((await p.outbox.deliver("Studio", "c_studio1", msg("still?")).catch((e: unknown) => e)) as Error).message).toBe("Not delivered: Studio is off");
    expect(Date.now() - again).toBeLessThan(1_500);
    // Studio comes back: neither lands later, and the sender was answered, so nothing is said again.
    p.c.net.heal(p.studio.key.publicKey);
    await Bun.sleep(400);
    expect(p.r.taken).toEqual([]);
    expect(p.told).toEqual([]);
    expect(p.outbox.waiting).toBe(0);
  });

  test("a message to an environment that comes back within the window lands once", async () => {
    const p = await pair({ windowMs: 5_000 });
    p.c.net.partition(p.studio.key.publicKey);
    const sent = p.outbox.deliver("Studio", "c_studio1", msg("hello again"));
    await Bun.sleep(300);
    expect(p.r.taken).toEqual([]);
    p.c.net.heal(p.studio.key.publicKey);
    expect(await sent).toEqual({ disposition: "turn", seq: 1 });
    await Bun.sleep(200);
    expect(p.r.taken.map((t) => t.text)).toEqual(["hello again"]);
    expect(p.outbox.waiting).toBe(0);
    expect(entries(p.dir)).toEqual([]);
  });

  test("a routine's result to an off environment is held past the window and delivered once when it returns", async () => {
    const p = await pair({ windowMs: 100 });
    p.c.net.partition(p.studio.key.publicKey);
    expect(await p.outbox.deliver("Studio", "b_alpha", routine("3 issues found"))).toEqual({ disposition: "queued", seq: 0, waitingFor: "Studio" });
    // A message sent behind it is refused at the window's end; the result stays.
    const err = await p.outbox.deliver("Studio", "c_studio1", msg("behind it")).catch((e: unknown) => e);
    expect((err as Error).message).toBe("Not delivered: Studio is off");
    await Bun.sleep(500);
    expect(p.outbox.waiting).toBe(1);
    expect(entries(p.dir)).toHaveLength(1);
    p.c.net.heal(p.studio.key.publicKey);
    await until("the result", () => p.outbox.waiting === 0);
    await Bun.sleep(200);
    expect(p.r.taken.map((t) => t.text)).toEqual(["3 issues found"]);
    expect(p.told).toEqual([]);
  });

  test("a finished agent's report to an off environment is held past the window and delivered once when it returns", async () => {
    const p = await pair({ windowMs: 100 });
    p.c.net.partition(p.studio.key.publicKey);
    const agentReport = { from: "task-notification", agent: "agent_abcdef", backend: "fake", stopReason: "end_turn", text: "The build passed.", transcript: "t", deliveryId: "engine:report:agent_abcdef:7" } as DeliveredInput;
    // The engine's notice form of a report (an agent another computer ran) is held the same way.
    const asNotice = { from: "notice", label: AGENT_REPORT_LABEL, text: "The report of your agent.", deliveryId: "engine:report:agent_placed:2" } as DeliveredInput;
    expect(await p.outbox.deliver("Studio", "b_alpha", agentReport)).toMatchObject({ disposition: "queued", waitingFor: "Studio" });
    expect(await p.outbox.deliver("Studio", "b_alpha", asNotice)).toMatchObject({ disposition: "queued", waitingFor: "Studio" });
    await Bun.sleep(500);
    expect(p.outbox.waiting).toBe(2);
    p.c.net.heal(p.studio.key.publicKey);
    await until("both reports", () => p.outbox.waiting === 0);
    await Bun.sleep(200);
    expect(p.r.taken.map((t) => t.text)).toEqual(["The build passed.", "The report of your agent."]);
  });

  test("a message found on the drive at a start is refused only if its environment is off past the window; one for an environment that is on goes, and a report is held", async () => {
    const dir = tempDir();
    // Its engine stopped while its tries were out (a crash leaves them on the drive).
    const hang: DeliverySender = { deliver: () => new Promise<never>(() => {}), stop: () => new Promise<never>(() => {}) };
    const a = new LinkOutbox({ dir, now: () => clock.now(), send: hang, answerWaitMs: 60_000, retryFirstMs: 60_000 });
    stops.push(() => a.close());
    void a.deliver("Studio", "c_studio1", msg("to studio")).catch(() => {});
    void a.deliver("Desk", "c_desk1", msg("to desk")).catch(() => {});
    void a.deliver("Desk", "b_alpha", report("a result")).catch(() => {});
    await until("written", () => entries(dir).length === 3);
    // After the start Studio is on; Desk is off.
    const got: string[] = [];
    const after: DeliverySender = {
      deliver: async (c, s, i) => {
        if (c === "Desk") throw new ContractError("offline", "away");
        got.push(`${s}:${(i as { text: string }).text}`);
        return { disposition: "turn", seq: 1 };
      },
      stop: async () => ({ stopped: true }),
    };
    const b = new LinkOutbox({ dir, now: () => clock.now(), send: after, retryFirstMs: 20, retryMaxMs: 40, offlineWindowMs: 150 });
    stops.push(() => b.close());
    const told: { session: string; why: string }[] = [];
    b.attach({ onUndeliverable: (e, why) => void told.push({ session: e.session, why }) });
    await until("the message for Desk refused", () => told.length === 1);
    expect(got).toEqual(["c_studio1:to studio"]);
    // Its try may have been out when the engine stopped: never "not delivered".
    expect(told).toEqual([{ session: "c_desk1", why: "Desk went off while it was sent; it may or may not have arrived" }]);
    // The result for Desk is held.
    await Bun.sleep(200);
    expect(b.list().map((e) => e.session)).toEqual(["b_alpha"]);
  });

  test("a message found on the drive at a start that waits on a busy lane for an environment that is on stays queued", async () => {
    const dir = tempDir();
    const busy: DeliverySender = { deliver: async () => { throw new ContractError("busy", "the copy hasn't arrived yet"); }, stop: async () => ({ stopped: true }) };
    const a = new LinkOutbox({ dir, now: () => clock.now(), send: busy, answerWaitMs: 50, retryFirstMs: 60_000 });
    expect(await a.deliver("Studio", "c_studio1", msg("waits"))).toMatchObject({ waitingFor: "Studio" });
    a.close();
    expect(entries(dir)).toHaveLength(1);
    const b = new LinkOutbox({ dir, now: () => clock.now(), send: busy, retryFirstMs: 20, retryMaxMs: 40, offlineWindowMs: 50 });
    stops.push(() => b.close());
    const told: string[] = [];
    b.attach({ onUndeliverable: (_e, why) => void told.push(why) });
    await Bun.sleep(300);
    expect(b.waiting).toBe(1);
    expect(told).toEqual([]);
  });

  test("an answer lost in flight, then the environment off past the window: Not confirmed, never Not delivered, and nothing is sent again when it returns", async () => {
    const r = onceById();
    let calls = 0;
    let back = false;
    const send: DeliverySender = {
      async deliver(_c, session, input, o) {
        calls++;
        if (back) return r.take(session, input, "studio-device", { deliveryId: o.deliveryId });
        // The first try lands there as the lid closes, and its answer is lost with the link; then it is off.
        if (calls === 1) {
          await r.take(session, input, "studio-device", { deliveryId: o.deliveryId });
          throw new ContractError("offline", "the link to Studio was lost while a call was in flight", { lostInFlight: true });
        }
        throw new ContractError("offline", "Studio can't be reached");
      },
      stop: async () => ({ stopped: true }),
    };
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, retryFirstMs: 20, retryMaxMs: 40, offlineWindowMs: 200 });
    stops.push(() => outbox.close());
    const err = await outbox.deliver("Studio", "c_studio1", msg("as the lid closed")).catch((e: unknown) => e);
    expect(isContractError(err, "computer_offline")).toBe(true);
    expect((err as Error).message).toBe("Not confirmed: Studio went off while it was sent; it may or may not have arrived");
    expect(calls).toBeGreaterThan(1);
    // It returns: nothing goes again, and the one copy that landed is all there is.
    back = true;
    outbox.flush();
    await Bun.sleep(200);
    expect(r.taken.map((t) => t.text)).toEqual(["as the lid closed"]);
    expect(outbox.waiting).toBe(0);
    // A message whose tries never got out is still "Not delivered".
    back = false;
    calls = 1;
    expect(((await outbox.deliver("Studio", "c_studio1", msg("never out")).catch((e: unknown) => e)) as Error).message).toBe("Not delivered: Studio is off");
  });

  test("a message's refusal comes at its window's end, even when a report held for long has pushed the backoff far out", async () => {
    const away: DeliverySender = { deliver: async () => { throw new ContractError("offline", "away"); }, stop: async () => ({ stopped: false }) };
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send: away, retryFirstMs: 5_000, retryMaxMs: 60_000, answerWaitMs: 100, offlineWindowMs: 300 });
    stops.push(() => outbox.close());
    await outbox.deliver("Studio", "b_alpha", report("held"));
    // The next try of the report is seconds away; the message's window ends long before it.
    const at = Date.now();
    const err = await outbox.deliver("Studio", "c_studio1", msg("x")).catch((e: unknown) => e);
    expect((err as Error).message).toBe("Not delivered: Studio is off");
    expect(Date.now() - at).toBeLessThan(2_000);
    expect(outbox.waiting).toBe(1);
  });

  test("a message with a try out when MOSS stops is Not confirmed, never Not delivered", async () => {
    let calls = 0;
    const send: DeliverySender = {
      deliver: (): Promise<never> => {
        calls++;
        // Off first, then a try that is out when MOSS stops.
        return calls === 1 ? Promise.reject(new ContractError("offline", "away")) : new Promise<never>(() => {});
      },
      stop: async () => ({ stopped: true }),
    };
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, retryFirstMs: 20 });
    const sent = outbox.deliver("Studio", "c_studio1", msg("out")).catch((e: unknown) => e);
    await until("the second try out", () => calls === 2);
    outbox.close();
    expect(((await sent) as Error).message).toBe("Not confirmed: MOSS stopped while it was being sent to Studio; it may or may not have arrived");
  });

  test("only a routine's result for its bot's conversation is held; a run's own input to a side thread is not", () => {
    const run = routine("go");
    expect(heldDelivery(run, "b_alpha")).toBe(true);
    expect(heldDelivery(run, "t_side000001")).toBe(false);
    expect(heldDelivery(msg("hi"), "b_alpha")).toBe(false);
  });

  test("a message whose sender waits when MOSS stops is refused, never left for the next start", async () => {
    const dir = tempDir();
    const away: DeliverySender = { deliver: async () => { throw new ContractError("offline", "away"); }, stop: async () => ({ stopped: false }) };
    const outbox = new LinkOutbox({ dir, now: () => clock.now(), send: away, retryFirstMs: 20 });
    const sent = outbox.deliver("Studio", "c_studio1", msg("last words")).catch((e: unknown) => e);
    await Bun.sleep(50);
    outbox.close();
    const err = await sent;
    expect(isContractError(err, "closed")).toBe(true);
    expect((err as Error).message).toBe("Not delivered: MOSS stopped before Studio answered");
    expect(entries(dir)).toEqual([]);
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

describe("the link's doors take only a paired environment's own requests", () => {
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

  test("an environment that isn't paired, a revoked one, a phone, or one naming another environment can't deliver or stop", async () => {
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

describe("the sending session's record of a report held for an environment", () => {
  const sender = (o: { down: () => boolean; hang?: boolean }): DeliverySender => ({
    async deliver() {
      if (o.hang === true) return new Promise<never>(() => {});
      if (o.down()) throw new ContractError("offline", "Studio is off");
      return { disposition: "turn", seq: 1 };
    },
    async stop() { return { stopped: true }; },
  });
  const held = (text: string): DeliveredInput => ({ ...report(text), deliveryId: "m_held_0001" } as DeliveredInput);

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

describe("a report held for an environment the person removed", () => {
  test("is refused at its next try and the sender told; while the environment was only off, it waited", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock, transport: { failFastMs: 100, dialTimeoutMs: 200 } });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    const r = onceById();
    stops.push(mountSessionDelivery(studio.transport, studio.registry, r.take));
    c.net.partition(studio.key.publicKey);
    const dir = tempDir();
    const outbox = new LinkOutbox({ dir, now: () => clock.now(), send: linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" }), answerWaitMs: 300, retryFirstMs: 30, retryMaxMs: 60, offlineWindowMs: 50 });
    stops.push(() => outbox.close());
    const told: string[] = [];
    outbox.attach({ onUndeliverable: (_e, why) => void told.push(why) });
    expect(await outbox.deliver("Studio", "c_studio1", report("held"))).toMatchObject({ disposition: "queued", waitingFor: "Studio" });
    await Bun.sleep(200);
    expect(outbox.waiting).toBe(1);
    await laptop.registry.revoke(studio.id);
    await until("given up", () => outbox.waiting === 0);
    expect(told).toEqual(["Studio was removed from your environments"]);
    expect(r.taken).toEqual([]);
  });
});

describe("what an outbox entry waits through", () => {
  test("each try carries this environment's fence as it is then: a message written before the lease's epoch rose is taken", async () => {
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
    await first.deliver("Studio", "c_studio1", report("kept"));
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

describe("the person's own message, tried through the window and never kept", () => {
  const params = { message: { text: "go on", clientMessageId: "m-1" }, device: "devlaptop000000000", sentAt: 5 } as Parameters<NonNullable<DeliverySender["sendUser"]>>[2];
  test("the first message after a long disconnect gets one try, and a reachable environment answers", async () => {
    let tries = 0, back = false;
    const attempt = async () => {
      tries++;
      if (!back) throw new ContractError("offline", "away");
      return { seq: 1, disposition: "turn" as const };
    };
    const send: DeliverySender = { downSince: () => 1, deliver: attempt, sendUser: attempt, stop: async () => ({ stopped: true }) };
    const make = () => {
      const box = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send, offlineWindowMs: 200, retryFirstMs: 10 });
      stops.push(() => box.close());
      box.attach({});
      return box;
    };
    await expect(make().sendUser("Studio", "c_studio1", params)).rejects.toThrow("Studio is off");
    expect(tries).toBe(1);
    const box = make();
    await expect(box.deliver("Studio", "c_studio1", msg("hello"))).rejects.toThrow("Studio is off");
    expect([tries, box.waiting]).toEqual([2, 0]);
    back = true;
    expect(await box.deliver("Studio", "c_studio1", msg("again"))).toMatchObject({ seq: 1 });
    expect(await box.sendUser("Studio", "c_studio1", params)).toMatchObject({ seq: 1 });
  });

  /** A sender whose `sendUser` answers from a script: each try's params are kept, to show they are the same. */
  function scripted(answers: ((o?: { timeoutMs?: number }) => Promise<{ seq: number }>)[], opts: { userAnswerMs?: number; offlineWindowMs?: number } = {}) {
    const tries: unknown[] = [];
    const send: DeliverySender = {
      deliver: async () => { throw new Error("not used"); },
      stop: async () => { throw new Error("not used"); },
      sendUser: async (_c, _s, p, o) => {
        tries.push(structuredClone(p));
        const next = answers.length > 1 ? answers.shift()! : answers[0]!;
        return next(o);
      },
    };
    const dir = tempDir();
    const outbox = new LinkOutbox({ dir, now: () => clock.now(), retryFirstMs: 20, retryMaxMs: 40, offlineWindowMs: opts.offlineWindowMs ?? 300, ...(opts.userAnswerMs === undefined ? {} : { userAnswerMs: opts.userAnswerMs }), send });
    stops.push(() => outbox.close());
    return { tries, outbox, dir };
  }
  const off = () => Promise.reject(new ContractError("computer_offline", "Studio is off"));
  const lost = () => Promise.reject(new ContractError("timeout", "no answer"));

  test("an environment that is off through the window is Not delivered, and nothing is written", async () => {
    const t = scripted([off]);
    const err = await t.outbox.sendUser("Studio", "c_studio1", params).catch((e: unknown) => e);
    expect((err as Error).message).toBe("Not delivered: Studio is off");
    expect(isContractError(err, "computer_offline")).toBe(true);
    expect(t.tries.length).toBeGreaterThan(1);
    expect(new Set(t.tries.map((x) => JSON.stringify(x))).size).toBe(1);
    expect(entries(t.dir)).toEqual([]);
    expect(t.outbox.waiting).toBe(0);
  });

  test("the answer comes within the limit counted from the send's start, even where the window is longer", async () => {
    const t = scripted([off], { userAnswerMs: 400, offlineWindowMs: 10_000 });
    const at = Date.now();
    const err = await t.outbox.sendUser("Studio", "c_studio1", params).catch((e: unknown) => e);
    expect((err as Error).message).toBe("Not delivered: Studio is off");
    expect(Date.now() - at).toBeLessThan(1_500);
    expect(entries(t.dir)).toEqual([]);
  });

  test("a try that hangs is held to what is left of the limit, and the answer is Not confirmed", async () => {
    const hangs = (o?: { timeoutMs?: number }) => new Promise<{ seq: number }>((_r, reject) => setTimeout(() => reject(new ContractError("timeout", "no answer")), o?.timeoutMs ?? 60_000));
    const t = scripted([hangs], { userAnswerMs: 400, offlineWindowMs: 10_000 });
    const at = Date.now();
    const err = await t.outbox.sendUser("Studio", "c_studio1", params).catch((e: unknown) => e);
    expect((err as Error).message).toBe("Not confirmed: Studio went off while it was sent; it may or may not have arrived");
    expect(Date.now() - at).toBeLessThan(1_500);
    expect(t.tries).toHaveLength(1);
  });

  test("a session the receiver does not have is said as Not delivered, naming the environment", async () => {
    const t = scripted([() => Promise.reject(new ContractError("not_found", "no session c_gone"))]);
    const err = await t.outbox.sendUser("Studio", "c_gone", params).catch((e: unknown) => e);
    expect((err as Error).message).toBe("Not delivered: Studio doesn't have that session");
    expect(t.tries).toHaveLength(1);
  });

  test("a try whose answer was lost is Not confirmed, never Not delivered", async () => {
    const t = scripted([lost, off]);
    const err = await t.outbox.sendUser("Studio", "c_studio1", params).catch((e: unknown) => e);
    expect((err as Error).message).toBe("Not confirmed: Studio went off while it was sent; it may or may not have arrived");
    expect(entries(t.dir)).toEqual([]);
  });

  test("a try whose answer was lost, sent again with the same params, lands once on the second", async () => {
    const t = scripted([lost, async () => ({ seq: 7 })]);
    expect(await t.outbox.sendUser("Studio", "c_studio1", params)).toEqual({ seq: 7 });
    expect(t.tries).toHaveLength(2);
    expect(t.tries[0]).toEqual(t.tries[1]);
    expect(entries(t.dir)).toEqual([]);
  });

  test("the receiver's own refusal is the answer, at the first try", async () => {
    const t = scripted([() => Promise.reject(new ContractError("refused", "a side thread takes no messages from the user"))]);
    const err = await t.outbox.sendUser("Studio", "t_side0001", params).catch((e: unknown) => e);
    expect((err as Error).message).toBe("a side thread takes no messages from the user");
    expect(t.tries).toHaveLength(1);
  });

  test("an environment on an older MOSS, which takes the relay for a bot's conversation only, is said so", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    stops.push(studio.transport.handle("peer.session.send", async () => { throw new ContractError("refused", "peer.session.send reaches only a bot's main conversation; c_studio1 is a coding session"); }));
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), send: linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" }) });
    stops.push(() => outbox.close());
    const err = await outbox.sendUser("Studio", "c_studio1", params).catch((e: unknown) => e);
    expect((err as Error).message).toBe("Not delivered: Studio's MOSS is older and can't take a message for c_studio1 from another environment; update MOSS on Studio, then send it again");
  });

  test("a slow dial and a request that hangs still answer within the limit, the request given only what the dial left", async () => {
    const asked: number[] = [];
    const link = { request: (_m: string, _p: unknown, o?: { timeoutMs?: number }) => new Promise<never>((_r, reject) => { asked.push(o?.timeoutMs ?? -1); setTimeout(() => reject(new ContractError("timeout", "no answer")), o?.timeoutMs ?? 60_000); }) };
    const transport = { connect: async () => { await Bun.sleep(300); return link; } } as unknown as Parameters<typeof linkDeliverySender>[0]["transport"];
    const registry = { list: () => [{ id: "devstudio000000000", runsCore: true, computer: "Studio" }] } as unknown as Parameters<typeof linkDeliverySender>[0]["registry"];
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), offlineWindowMs: 10_000, userAnswerMs: 600, send: linkDeliverySender({ transport, registry, self: () => "Laptop" }) });
    stops.push(() => outbox.close());
    const at = Date.now();
    const err = await outbox.sendUser("Studio", "c_studio1", params).catch((e: unknown) => e);
    expect((err as Error).message).toBe("Not confirmed: Studio went off while it was sent; it may or may not have arrived");
    expect(Date.now() - at).toBeLessThan(800);
    expect(asked).toHaveLength(1);
    expect(asked[0]!).toBeLessThanOrEqual(300);
  });

  /** Studio and Laptop; Studio serves what `serve` mounts of its doors. */
  async function toStudio(serve: (studio: Awaited<ReturnType<typeof makeLinkCluster>>["devices"] extends Map<string, infer D> ? D : never) => void, o: { userAnswerMs?: number; offlineWindowMs?: number } = {}) {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock, transport: { failFastMs: 100, dialTimeoutMs: 200 } });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    serve(studio);
    const outbox = new LinkOutbox({ dir: tempDir(), now: () => clock.now(), offlineWindowMs: o.offlineWindowMs ?? 300, retryFirstMs: 30, retryMaxMs: 60, ...(o.userAnswerMs === undefined ? {} : { userAnswerMs: o.userAnswerMs }), send: linkDeliverySender({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" }) });
    stops.push(() => outbox.close());
    return outbox;
  }
  const olderWords = "Not delivered: Studio's MOSS is older and can't take a message for c_studio1 from another environment; update MOSS on Studio, then send it again";

  test("an environment with the delivery door and not the message door (an older MOSS) is read as older, in plain words", async () => {
    const r = onceById();
    const outbox = await toStudio((studio) => stops.push(mountSessionDelivery(studio.transport, studio.registry, r.take)));
    const err = await outbox.sendUser("Studio", "c_studio1", params).catch((e: unknown) => e);
    expect((err as Error).message).toBe(olderWords);
    expect(isContractError(err, "refused")).toBe(true);
  });

  test("an environment with no doors up is not read as older: Not delivered, starting or stopping, after the window", async () => {
    const outbox = await toStudio(() => {});
    const err = await outbox.sendUser("Studio", "c_studio1", params).catch((e: unknown) => e);
    expect((err as Error).message).toBe("Not delivered: Studio is starting or stopping");
  });

  test("the probe for an older MOSS is held to the limit too: a delivery door that never answers still gives an answer inside it", async () => {
    const outbox = await toStudio((studio) => stops.push(studio.transport.handle("link.session.deliver", () => new Promise(() => {}))), { userAnswerMs: 600, offlineWindowMs: 10_000 });
    const at = Date.now();
    const err = await outbox.sendUser("Studio", "c_studio1", params).catch((e: unknown) => e);
    expect(Date.now() - at).toBeLessThan(1_500);
    expect((err as Error).message).toMatch(/^Not (delivered|confirmed): Studio /);
  });
});
