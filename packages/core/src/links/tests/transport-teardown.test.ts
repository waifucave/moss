// What a transport gives the callers it ends: a request and a stream in flight when the connection closes each get
// "can't be reached", and each error names the one it is for (the request's method, the stream's label), so a
// rejection nobody handled would say which call it was. `bun test` fails the running row on an unhandled rejection,
// whatever listeners the row adds, so a row that finishes green has none.
import { afterEach, describe, expect, test } from "bun:test";
import { SystemClock } from "../../clock/system-clock";
import { isContractError } from "../../contracts/common";
import { makeLinkCluster } from "../testing";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

describe("a transport closed with work in flight", () => {
  test("a transport closed with a request and a stream in flight leaves no unhandled rejection, and the waiting caller still gets can't be reached", async () => {
    const c = await makeLinkCluster(["a", "b"], { clock });
    stops.push(() => c.close());
    const a = c.devices.get("a")!;
    const b = c.devices.get("b")!;
    b.transport.handle("hang", () => new Promise(() => {}));
    b.transport.onStream("blob", () => {});
    const link = await a.transport.connect(b.id);
    const stream = link.openStream("blob", "files");
    const streamEnded = new Promise<Error | undefined>((resolve) => stream.onEnd(resolve));
    await stream.write(new Uint8Array(8));

    // A caller waiting for its answer, as a real one does.
    const waiting = link.request("hang", null).catch((e: unknown) => e);
    await Bun.sleep(30);

    // The other computer goes away: this side's connection closes under both.
    await b.transport.close();

    const refused = (await waiting) as Error & { detail?: Record<string, unknown> };
    expect(isContractError(refused, "offline")).toBe(true);
    expect(refused.message).toContain("can't be reached");
    expect(refused.detail).toMatchObject({ peer: b.id, method: "hang" });

    const ended = (await streamEnded) as (Error & { detail?: Record<string, unknown> }) | undefined;
    expect(isContractError(ended, "offline")).toBe(true);
    expect(ended!.message).toContain("can't be reached");
    expect(ended!.detail).toMatchObject({ peer: b.id, label: "blob" });

    // A write to the ended stream fails for the caller that awaits it, with the stream's own error.
    const late = (await stream.write(new Uint8Array(8)).catch((e: unknown) => e)) as Error & { detail?: Record<string, unknown> };
    expect(isContractError(late, "offline")).toBe(true);
    expect(late.detail).toMatchObject({ label: "blob" });

    // Whatever else was due has run before the row ends.
    await Bun.sleep(60);
    await new Promise<void>((resolve) => setImmediate(resolve));
  });

  test("a request nobody awaits, in flight when the link ends, leaves no unhandled rejection and says so once in the log; an awaited one says nothing", async () => {
    const unhandled: unknown[] = [];
    const count = (e: unknown) => { unhandled.push(e); };
    process.on("unhandledRejection", count);
    try {
      const lines: string[] = [];
      const c = await makeLinkCluster(["a", "b"], { clock, transport: { log: (l: string) => lines.push(l) } });
      stops.push(() => c.close());
      const a = c.devices.get("a")!;
      const b = c.devices.get("b")!;
      b.transport.handle("hang", () => new Promise(() => {}));
      b.transport.handle("hang2", () => new Promise(() => {}));
      b.transport.handle("hang3", () => new Promise(() => {}));
      const link = await a.transport.connect(b.id);
      // Fire and forget, as product code that doesn't care for the answer does.
      void link.request("hang", null);
      const waiting = link.request("hang2", null).catch((e: unknown) => e);
      // One consumed with `await` in a try, one with `.catch` only: neither is a dropped request.
      const awaited = (async () => { try { await link.request("hang3", null); } catch { /* the caller's own */ } })();
      void awaited;
      await Bun.sleep(30);
      await b.transport.close();
      const refused = (await waiting) as Error & { detail?: Record<string, unknown> };
      expect(isContractError(refused, "offline")).toBe(true);
      expect(refused.detail).toMatchObject({ peer: b.id, method: "hang2" });
      await Bun.sleep(60);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
      expect(lines.filter((l) => l.includes("nobody waited for"))).toEqual(["links: a request nobody waited for (hang) ended with offline"]);
    } finally {
      process.off("unhandledRejection", count);
    }
  });
});
