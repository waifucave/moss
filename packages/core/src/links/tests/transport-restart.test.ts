// A computer's engine that was killed and is back before the other side's silence limit (timings.ts: 10 s between two
// computers). The other side still holds its link as up; the hello of the new engine carries another start mark than the
// last one seen, so the link reports down, then up: a listener that lets go of what belonged to the old engine on a down,
// and asks again on an up, sees both. A hello with no mark, the same mark (the same engine on another connection), or a
// first mark changes nothing. The wire is the memory wire with `killable` standing for the process that died without a word.
import { afterEach, describe, expect, test } from "bun:test";
import { advanceAndSettle, FakeClock } from "../../contracts/fakes/clock";
import { killPair, type KillPair } from "./restart-support";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

/** Lets the wire's real asynchrony (key hashing) and the fake clock's timers both run, `ms` of fake time in all. */
async function settle(clock: FakeClock, ms = 250): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await Bun.sleep(15);
    await advanceAndSettle(clock, ms / 4, ms / 4);
  }
  await Bun.sleep(15);
}

async function started(o: Parameters<typeof killPair>[1] = {}) {
  const clock = new FakeClock();
  const p = await killPair(clock, o);
  closers.push(() => p.close());
  p.other.transport.handle("who", () => "other");
  const link = await p.observer.transport.connect(p.other.id);
  await settle(clock, 500);
  expect(link.view().up).toBe(true);
  p.views.length = 0;
  return { clock, p, link };
}

/** The other computer's engine dies and a new one starts on the same key, and it dials the observer. */
async function restarted(clock: FakeClock, p: KillPair, opts: Parameters<KillPair["other"]["restart"]>[0] = {}) {
  p.other.restart(opts);
  p.other.transport.handle("who", () => "other, started again");
  await p.other.transport.connect(p.observer.id);
  await settle(clock);
}

const ups = (p: KillPair) => p.views.map((v) => v.up);

describe("an environment killed and back inside the silence limit", () => {
  test("is seen as down, then up, with the link's since reset, and nothing else; the link is up after and answers from the new engine", async () => {
    const { clock, p, link } = await started();
    const firstSince = link.view().since!;
    // Gone without a word, and back 3 s later: well inside the 10 s limit.
    p.other.kill();
    await advanceAndSettle(clock, 3_000, 250);
    expect(link.view().up).toBe(true);
    const at = clock.now();
    await restarted(clock, p);
    expect(ups(p)).toEqual([false, true]);
    expect(p.views[0]).toEqual({ peer: p.other.id, up: false, since: at });
    expect(p.views[1]!.since).toBe(at);
    expect(at).toBeGreaterThan(firstSince);
    expect(p.views[1]!.path).toBe("lan");
    const view = p.observer.transport.links().find((l) => l.peer === p.other.id)!;
    expect(view.up).toBe(true);
    expect(await link.request<string>("who", null)).toBe("other, started again");
    // Nothing follows: the retired connection's end is no view of the link.
    await advanceAndSettle(clock, 12_000, 250);
    expect(ups(p)).toEqual([false, true]);
    expect(p.observer.transport.links().find((l) => l.peer === p.other.id)!.up).toBe(true);
  });

  test("is seen the same when the observer is the one that dials (the new engine's answer carries the mark)", async () => {
    const { clock, p, link } = await started();
    p.other.kill();
    await advanceAndSettle(clock, 2_000, 250);
    p.other.restart();
    p.other.transport.handle("who", () => "other, started again");
    p.observer.transport.dialNow(p.other.id);
    await settle(clock);
    expect(ups(p)).toEqual([false, true]);
    expect(await link.request<string>("who", null)).toBe("other, started again");
  });

  test("a link that was down when the engine came back comes up as it always did: one up view", async () => {
    const { clock, p } = await started();
    p.other.kill();
    // Past the silence limit: the observer closes the link itself and reads it down.
    await advanceAndSettle(clock, 12_000, 250);
    expect(ups(p)).toEqual([false]);
    p.views.length = 0;
    await restarted(clock, p);
    expect(ups(p)).toEqual([true]);
  });
});

describe("the same engine reconnecting says nothing extra", () => {
  test("a second connection of one engine (both sides dial at once) bounces nothing", async () => {
    const { clock, p } = await started();
    const dials = p.net.dials.length;
    const seq = p.observer.transport.link(p.other.id).lastSeq;
    p.other.transport.networkChanged();
    p.observer.transport.networkChanged();
    await settle(clock);
    // Both dialled: new connections were agreed (the sequence moved), and the link stayed up on one of them.
    expect(p.net.dials.length).toBeGreaterThan(dials);
    expect(p.observer.transport.link(p.other.id).lastSeq).toBeGreaterThan(seq);
    await advanceAndSettle(clock, 8_000, 250);
    expect(p.views).toEqual([]);
  });

  test("its own connection dropped and dialled again is one down and one up, as a drop always was", async () => {
    const { clock, p, link } = await started();
    p.net.partition(p.other.key.publicKey, p.observer.key.publicKey);
    await settle(clock);
    expect(ups(p)).toEqual([false]);
    p.net.heal(p.other.key.publicKey, p.observer.key.publicKey);
    for (let i = 0; i < 6; i++) await settle(clock, 500);
    expect(ups(p)).toEqual([false, true]);
    expect(link.view().up).toBe(true);
  });
});

describe("a hello with no start mark", () => {
  test("after one that had a mark says nothing; a later new mark still reads as a restart", async () => {
    const { clock, p } = await started();
    await restarted(clock, p, { startMark: null });
    expect(p.views).toEqual([]);
    await restarted(clock, p, { startMark: "second_mark" });
    expect(ups(p)).toEqual([false, true]);
  });

  test("before the first mark says nothing, and the first mark is only remembered; the next new mark reads as a restart", async () => {
    const { clock, p } = await started({ other: { startMark: null } });
    await restarted(clock, p, { startMark: "first_mark" });
    expect(p.views).toEqual([]);
    await restarted(clock, p, { startMark: "second_mark" });
    expect(ups(p)).toEqual([false, true]);
  });

  test("a mark that is not a short base64url text reads as no mark", async () => {
    const { clock, p } = await started();
    await restarted(clock, p, { startMark: "x".repeat(65) });
    await restarted(clock, p, { startMark: "has a space" });
    expect(p.views).toEqual([]);
    await restarted(clock, p, { startMark: "another_mark" });
    expect(ups(p)).toEqual([false, true]);
  });
});

describe("the start mark", () => {
  test("is one value per transport, a short base64url text", async () => {
    const { p } = await started();
    const mark = p.other.transport.startMark!;
    expect(mark).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(p.observer.transport.startMark).not.toBe(mark);
  });
});
