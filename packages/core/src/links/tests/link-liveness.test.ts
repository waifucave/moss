// How soon a silent link reads as offline (timings.ts): the engine-level check, on the memory wire with a fake clock.
// A muted pair stays open and carries nothing, like a dropped forward or a computer that went to sleep.
import { afterEach, describe, expect, test } from "bun:test";
import { FakeClock, advanceAndSettle } from "../../contracts/fakes/clock";
import { makeLinkCluster } from "../testing";
import { LINK_IDLE_TIMEOUT_MS, LINK_KEEPALIVE_MS } from "../timings";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function pair() {
  const clock = new FakeClock();
  const c = await makeLinkCluster(["a", "b"], { clock });
  closers.push(() => c.close());
  const a = c.devices.get("a")!;
  const b = c.devices.get("b")!;
  b.transport.handle("who", () => "b");
  a.transport.handle("who", () => "a");
  const link = await a.transport.connect(b.id);
  await advanceAndSettle(clock, 500, 250);
  expect(await link.request<string>("who", null)).toBe("b");
  return { clock, c, a, b, link };
}

describe("a silent link", () => {
  test("the timings are the measured ones: a probe every 2 s, silence over 6 s is offline", () => {
    expect(LINK_KEEPALIVE_MS).toBe(2_000);
    expect(LINK_IDLE_TIMEOUT_MS).toBe(6_000);
  });

  test("reads as offline within the bound once the path goes silent without a close", async () => {
    const { clock, c, a, b, link } = await pair();
    c.net.mute(a.key.publicKey, b.key.publicKey);
    let at: number | undefined;
    const start = clock.monotonic();
    for (let t = 0; t < 12_000 && at === undefined; t += 250) {
      await advanceAndSettle(clock, 250);
      if (!link.view().up) at = clock.monotonic() - start;
    }
    expect(at).toBeDefined();
    expect(at!).toBeGreaterThan(LINK_IDLE_TIMEOUT_MS - 1);
    expect(at!).toBeLessThanOrEqual(LINK_IDLE_TIMEOUT_MS + LINK_KEEPALIVE_MS);
  });

  test("is not declared offline when the peer stalls for 3 s, and answers after", async () => {
    const { clock, c, a, b, link } = await pair();
    c.net.mute(a.key.publicKey, b.key.publicKey);
    await advanceAndSettle(clock, 3_000, 250);
    expect(link.view().up).toBe(true);
    c.net.unmute(a.key.publicKey, b.key.publicKey);
    await advanceAndSettle(clock, 4_000, 250);
    expect(link.view().up).toBe(true);
    expect(await link.request<string>("who", null)).toBe("b");
  });

  test("is not declared offline while a long transfer trickles across it over 20 s", async () => {
    const { clock, a, b, link } = await pair();
    // One 16 MiB frame on a slow link: its chunks arrive 1.5 s apart for 21 s, longer than the idle timeout three
    // times over. Any bytes heard count as life, so the link stays up whatever the probes do.
    let got = 0;
    a.transport.onStream("bulk", (s) => s.onData((c) => (got += c.length)));
    const s = (await b.transport.connect(a.id)).openStream("bulk", "files");
    for (let i = 0; i < 14; i++) {
      await s.write(new Uint8Array(1024));
      await advanceAndSettle(clock, 1_500, 250);
      expect(link.view().up).toBe(true);
    }
    expect(got).toBe(14 * 1024);
    s.end();
  });
});
