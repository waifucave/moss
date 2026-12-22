import { describe, expect, test } from "bun:test";
import { untilDetached } from "./until-detached";

/** A clock the fake sleep moves. */
function fake() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => { t += ms; } };
}

describe("waiting for a detach to show in the disk table", () => {
  test("gone at once: no wait", async () => {
    const f = fake();
    expect(await untilDetached(() => [], "an image", f)).toBe(0);
  });

  test("gone after three asks: waits the polls it took and returns", async () => {
    const f = fake();
    let asks = 0;
    const waited = await untilDetached(() => (++asks <= 3 ? ["/tmp/x/a.dmg"] : []), "an image", { ...f, pollMs: 500 });
    expect(asks).toBe(4);
    expect(waited).toBe(1_500);
  });

  test("never gone: fails after the bound and says what is still listed and how long it waited", async () => {
    const f = fake();
    const err = await untilDetached(() => ["/tmp/x/a.dmg", "/tmp/x/mnt"], "the scan's image", { ...f, boundMs: 2_000, pollMs: 500 }).then(() => undefined, (e: Error) => e);
    expect(err?.message).toContain("the scan's image: still attached after waiting 2000 ms (bound 2000 ms)");
    expect(err?.message).toContain("/tmp/x/a.dmg | /tmp/x/mnt");
  });
});
