// What a transport leaves behind when its connection closes with work in flight: the callers that wait get "can't be
// reached", and a promise nobody is looking at (a request or a write the caller let go of) is never the process's
// unhandled rejection. `bun test` fails the running row on an unhandled rejection, whatever listeners the row adds,
// so a row here that finishes green is the proof.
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

/** Lets timers and microtasks run, so a rejection nobody handled has been reported before the row ends. */
async function settle(): Promise<void> {
  await Bun.sleep(60);
  await new Promise<void>((resolve) => setImmediate(resolve));
}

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

    // One caller waits for its answer; another let go of its request, as a call made for its side effect does.
    const waiting = link.request("hang", null).catch((e: unknown) => e);
    void link.request("hang", null);
    await Bun.sleep(30);

    // The other computer goes away: this side's connection closes under both.
    await b.transport.close();
    const refused = await waiting;
    expect(isContractError(refused, "offline")).toBe(true);
    expect((refused as Error).message).toContain("can't be reached");
    const ended = await streamEnded;
    expect(isContractError(ended, "offline")).toBe(true);

    // A write to the stream after that fails for its caller too, and for no one else when the caller let go of it.
    const late = stream.write(new Uint8Array(8)).catch((e: unknown) => e);
    void stream.write(new Uint8Array(8));
    expect(isContractError(await late, "offline")).toBe(true);
    await settle();
  });
});
