// Paired commands use the connection that took the request until its answer comes back.
import { afterEach, expect, test } from "bun:test";
import { ContractError } from "../../contracts/common";
import { advanceAndSettle, FakeClock, flush } from "../../contracts/fakes/clock";
import { offlineAs } from "../../tree/remote";
import { makeLinkCluster } from "../testing";
import { CLOSE_SUPERSEDED } from "../wire";

const command = { session: "s_alpha", callId: "c1", tool: "Bash" };
let close: (() => Promise<void>) | undefined;
afterEach(async () => { await close?.(); });

async function pair() {
  const clock = new FakeClock();
  let onHello: (() => void) | undefined;
  const c = await makeLinkCluster(["a", "b"], {
    clock, perDevice: { a: { onPeerEpoch: () => onHello?.() }, b: { epoch: () => 1 } },
  });
  close = c.close;
  const a = c.devices.get("a")!, b = c.devices.get("b")!;
  await a.transport.connect(b.id);
  const link = a.transport.link(b.id);
  const old = await link.ready();
  const swap = async (beforeAdoption?: () => void) => {
    const hello = Promise.withResolvers<void>();
    onHello = () => { beforeAdoption?.(); hello.resolve(); };
    a.transport.networkChanged();
    await hello.promise;
    await flush();
    expect(old.retiring).toBe(true);
    expect(await link.ready()).not.toBe(old);
  };
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<string>();
  const runs: unknown[] = [];
  b.transport.handle("tool.run", (p) => {
    runs.push(p);
    started.resolve();
    return finish.promise;
  });
  return { clock, link, swap, old, started: started.promise, finish, runs,
    mute: () => c.net.mute(a.key.publicKey, b.key.publicKey),
    unmute: () => c.net.unmute(a.key.publicKey, b.key.publicKey) };
}

test("the selected connection goes before the write, so only its replacement gets the command", async () => {
  const p = await pair();
  let answer!: Promise<string>;
  await p.swap(() => {
    // The hello is being read. ready() still selects the old connection, which ends before its continuation.
    queueMicrotask(() => p.old.close(CLOSE_SUPERSEDED, "replaced"));
    answer = p.link.request<string>("tool.run", command);
  });
  p.finish.resolve("done");
  expect(await answer).toBe("done");
  expect(p.runs).toEqual([command]);
});

test("the selected connection ends before the write with no replacement, so nothing was sent", async () => {
  const p = await pair();
  const answer = p.link.request("tool.run", command).catch((e: unknown) => offlineAs("Beta", e));
  p.old.close(CLOSE_SUPERSEDED, "closed");
  expect(await answer).toMatchObject({ code: "computer_offline", detail: { notSent: true },
    message: "The connection to Beta closed before the command was sent." });
  expect(p.runs).toEqual([]);
});

test("a command cancelled before the write stays cancelled on the replacement", async () => {
  const p = await pair();
  const stop = new AbortController();
  let answer!: Promise<unknown>;
  await p.swap(() => {
    answer = p.link.request("tool.run", command, { signal: stop.signal }).catch((e: unknown) => e);
    stop.abort();
  });
  expect(await answer).toMatchObject({ code: "cancelled" });
  expect(p.runs).toEqual([]);
});

test("a command already running outlives retirement and answers once on its original connection", async () => {
  const p = await pair();
  const answer = p.link.request("tool.run", command);
  await p.started;
  await p.swap();
  await advanceAndSettle(p.clock, 6_000, 250);
  expect(p.old.isReady).toBe(true);
  p.finish.resolve("done");
  expect(await answer).toBe("done");
  expect(p.runs).toEqual([command]);
  await advanceAndSettle(p.clock, 500, 50);
  expect(p.link.sessions.size).toBe(1);
});

test("the reply already on its way when the grace expires reaches the caller", async () => {
  const p = await pair();
  const answer = p.link.request("tool.run", command);
  await p.started;
  await p.swap();
  await advanceAndSettle(p.clock, 4_950, 250);
  p.mute();
  p.finish.resolve("done");
  await advanceAndSettle(p.clock, 100);
  p.unmute();
  expect(await answer).toBe("done");
  expect(p.runs).toEqual([command]);
});

test("an answer lost with the old connection is uncertain and the command never goes again", async () => {
  const p = await pair();
  const answer = p.link.request("tool.run", command).catch((e: unknown) => offlineAs("Beta", e));
  await p.started;
  await p.swap();
  p.mute();
  p.finish.resolve("done");
  await flush();
  p.old.close(CLOSE_SUPERSEDED, "replaced");
  p.unmute();
  expect(await answer).toMatchObject({ code: "computer_offline", detail: { lostInFlight: true },
    message: "The command may have run on Beta. Check before running it again." });
  expect(p.link.up).toBe(true);
  expect(p.runs).toEqual([command]);
});

test("retirement keeps the caller's original deadline and never repeats a timed out command", async () => {
  const p = await pair();
  const answer = p.link.request("tool.run", command, { timeoutMs: 5_500 }).catch((e: unknown) => e);
  await p.started;
  await advanceAndSettle(p.clock, 250);
  await p.swap();
  await advanceAndSettle(p.clock, 5_250, 250);
  expect(await answer).toMatchObject({ code: "timeout", detail: { lostInFlight: true } });
  p.finish.resolve("late");
  await flush();
  expect(p.runs).toEqual([command]);
});

test("a refusal on the original connection stays a refusal", async () => {
  const p = await pair();
  const answer = p.link.request("tool.run", command).catch((e: unknown) => e);
  await p.started;
  await p.swap();
  await advanceAndSettle(p.clock, 5_500, 250);
  p.finish.reject(new ContractError("refused", "declined"));
  expect(await answer).toMatchObject({ code: "refused", message: "declined" });
  expect(p.runs).toEqual([command]);
});
