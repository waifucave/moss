// The unsaved-work hold (src/update/unsaved-hold.ts, `app.unsavedHold`): the gate's `unsaved` busy reason, a hold that belongs
// to its connection, the lapse after three renewals missed, a wake that starts the count again; then the same on a real daemon
// (temp home, an `app` hello): an update that is staged while a panel holds waits, and goes on after the panel lets go.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_METHODS, ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, UNSAVED_HOLD_FEATURE, type WritableSocket } from "@waifucave/moss-protocol";
import { startDaemon, type RunningDaemon } from "../../src/daemon";
import { FileSecretStore } from "../../src/auth/secret-store";
import { mossCall } from "../../src/ipc/moss-client";
import type { MossConn } from "../../src/ipc/moss";
import { UpdateGate } from "../../src/update/gate";
import { UnsavedHolds, unsavedHoldHandlers } from "../../src/update/unsaved-hold";

/** A clock the test moves; the holds' own tick never fires (its interval is far longer than any test). */
function clockAndHolds(opts: { renewEveryMs?: number } = {}) {
  let now = 1_000_000;
  const holds = new UnsavedHolds({ now: () => now, tickMs: 3_600_000, wakeGapMs: 5_000, ...opts });
  /** Time passes awake: the engine's own ticks (each second) see every second go by. */
  const awake = (ms: number) => { for (let left = ms; left > 0; left -= 1000) { now += Math.min(1000, left); holds.count(); } };
  /** Time passes asleep: the clock runs on, the engine's ticks do not. */
  const asleep = (ms: number) => { now += ms; };
  return { holds, awake, asleep };
}

describe("the unsaved hold", () => {
  test("a held panel is one more busy reason on the gate, a count with no name; letting go clears it", () => {
    const { holds } = clockAndHolds();
    const gate = new UpdateGate();
    gate.register(holds.source());
    expect(gate.verdict()).toEqual({ idle: true, busy: [] });
    expect(holds.report(1, 2)).toEqual({ renewEveryMs: 10_000 });
    expect(gate.verdict()).toEqual({ idle: false, busy: ["unsaved:2"] });
    holds.report(1, 0);
    expect(gate.verdict()).toEqual({ idle: true, busy: [] });
    holds.dispose();
  });

  test("each connection holds apart: one closing drops only its own", () => {
    const { holds } = clockAndHolds();
    holds.report(1, 1);
    holds.report(2, 3);
    expect(holds.count()).toBe(4);
    holds.drop(1);
    expect(holds.count()).toBe(3);
    holds.drop(2);
    expect(holds.count()).toBe(0);
    holds.dispose();
  });

  test("a hold lapses after three renewals missed, not before; a renewal keeps it", () => {
    const { holds, awake } = clockAndHolds();
    holds.report(1, 1);
    awake(25_000);
    expect(holds.count()).toBe(1);
    holds.report(1, 1); // renewed at 25 s
    awake(29_000);
    expect(holds.count()).toBe(1); // 29 s after the renewal: two renewals and more missed, not yet three
    awake(2_000);
    expect(holds.count()).toBe(0); // 31 s: lapsed
    holds.dispose();
  });

  test("time asleep does not count: a wake starts the count again, and nothing lapses before the app has spoken", () => {
    const { holds, awake, asleep } = clockAndHolds();
    holds.report(1, 1);
    asleep(8 * 3_600_000); // a night
    expect(holds.count()).toBe(1);
    awake(29_000);
    expect(holds.count()).toBe(1);
    awake(2_000); // three renewals missed after the wake
    expect(holds.count()).toBe(0);
    holds.dispose();
  });

  test("the wake is seen even when the verdict is read before any tick runs", () => {
    const { holds, asleep } = clockAndHolds();
    holds.report(1, 1);
    asleep(3_600_000);
    const gate = new UpdateGate();
    gate.register(holds.source());
    expect(gate.verdict().busy).toEqual(["unsaved:1"]);
    holds.dispose();
  });

  test("the engine's own renewal interval is what it answers; the call takes a count and nothing else", () => {
    const { holds } = clockAndHolds({ renewEveryMs: 4_000 });
    const handlers = unsavedHoldHandlers(holds);
    expect(handlers["app.unsavedHold"]!({ connId: 7 } as MossConn, { held: 1 })).toEqual({ renewEveryMs: 4_000 });
    expect(holds.count()).toBe(1);
    const params = APP_METHODS.appUnsavedHold.params;
    expect(params.safeParse({ held: 2 }).success).toBe(true);
    expect(params.safeParse({ held: -1 }).success).toBe(false);
    expect(params.safeParse({ held: 1.5 }).success).toBe(false);
    expect(params.safeParse({ held: 1, file: "a name" }).success).toBe(false); // no name is accepted on the wire
    expect(APP_METHODS.appUnsavedHold.roles).toEqual(["app"]);
    holds.dispose();
  });
});

async function rpc(path: string) {
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: any) => void>();
  let next = 1;
  let closed = false;
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) { for (const l of decoder.push(chunk)) { const m = JSON.parse(l); if (typeof m.id === "number") { pending.get(m.id)?.(m); pending.delete(m.id); } else if (m.method === "app.ping") writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, result: { ok: true } })); } },
    drain() { writer.onDrain(); },
    close() { closed = true; },
  } });
  const writer = new ConnWriter(socket as unknown as WritableSocket);
  return {
    get closed() { return closed; },
    request(method: string, params?: unknown): Promise<any> { const id = next++; writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params })); return new Promise((r) => pending.set(id, r)); },
    close() { socket.end(); },
  };
}

describe("the unsaved hold on a real daemon", () => {
  let daemon: RunningDaemon | undefined;
  afterEach(async () => { await daemon?.stop(); daemon = undefined; });

  test("an update staged while a panel holds waits, and goes on after the panel lets go; the hold drops with its connection", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-unsaved-boot-"));
    daemon = await startDaemon({ home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, appPeer: "none" });
    const token = readFileSync(join(home, "run", "app.token"), "utf8");
    expect(existsSync(join(home, "run", "app.token"))).toBe(true);
    const cli = (method: string) => mossCall(daemon!.socketPath, { role: "cli", token: daemon!.tokens.harness, clientName: "unsaved-test" }, method, {});
    const hello = (c: Awaited<ReturnType<typeof rpc>>) => c.request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token, clientName: "test-app", features: ["app.quit"] });

    const app = await rpc(daemon.socketPath);
    const h = await hello(app);
    expect(h.error).toBeUndefined();
    expect(h.result.features).toContain(UNSAVED_HOLD_FEATURE);

    // The panel holds: the update is staged (update.apply) and waits.
    expect((await app.request("app.unsavedHold", { held: 1 })).result).toEqual({ renewEveryMs: 10_000 });
    expect(await cli("update.status")).toMatchObject({ idle: false, busy: ["unsaved:1"] });
    expect(await cli("update.apply")).toEqual({ at: "when-idle" });
    expect(daemon.updateGate.closed).toBe(false);

    // The panel lets go: the update goes on.
    expect((await app.request("app.unsavedHold", { held: 0 })).result).toEqual({ renewEveryMs: 10_000 });
    expect(await cli("update.status")).toMatchObject({ idle: true, busy: [] });
    expect(await cli("update.apply")).toEqual({ at: "now" });
    daemon.updateGate.reopen();

    // A hold that is still there when its connection closes goes with it; a name is not accepted on the wire.
    expect((await app.request("app.unsavedHold", { held: 2, file: "a name" })).error).toBeDefined();
    expect((await app.request("app.unsavedHold", { held: 2 })).result).toBeDefined();
    expect(await cli("update.status")).toMatchObject({ idle: false, busy: ["unsaved:2"] });
    app.close();
    for (let i = 0; i < 100; i++) {
      const s = (await cli("update.status")) as { idle: boolean };
      if (s.idle) break;
      await Bun.sleep(20);
    }
    expect(await cli("update.status")).toMatchObject({ idle: true, busy: [] });
  });
});
