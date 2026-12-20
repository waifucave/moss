// A computer's write grant (src/tree/mount-grants.ts) given to a computer whose engine was killed and is back before this
// side's silence limit: the real LinkTransport and the real tree service, the in-memory wire with the killed engine's
// connections going silent without a close. The holder's link holds the peer as up; the new engine's hello says it is another
// engine, the link reports down then up, and the service lets go of what the old process held (`tree.renew` is the grant's own
// door: the same device and session ask for it, and only a live grant answers). Not covered: the real sidecar wire.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock, advanceAndSettle } from "../../src/contracts/fakes/clock";
import { killPair } from "../../src/links/tests/restart-support";
import { LocalHolder } from "../../src/tree/holder";
import { RENEW_REFUSED } from "../../src/tree/mount-grants";
import { TreeService } from "../../src/tree/service";

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});

describe("a mount's write grant given to an environment whose engine started again before the link read down", () => {
  test("is taken before, and unknown after: the holder dropped it when the link went down and up, and the new engine asks again", async () => {
    const clock = new FakeClock();
    const p = await killPair(clock);
    closers.push(() => p.close());
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-h-grants-")));
    closers.push(() => rmSync(home, { recursive: true, force: true }));
    // The observer is the holder: it serves its folder tree to the other computer, which asks for write grants.
    const holder = new LocalHolder({ clock, name: () => "Studio", home });
    const service = new TreeService({ transport: p.observer.transport, holder, clock, mayCall: (d) => d === p.other.id });
    closers.push(() => service.close());
    const session = "s_alpha";
    const g = holder.mountGrants.add({ device: p.other.id, session, real: home, folder: "home/Studio", level: "automatic" });

    const link = await p.other.transport.connect(p.observer.id);
    await advanceAndSettle(clock, 500, 250);
    const renewed = await link.request<{ expiresAt: number }>("tree.renew", { grant: g.id, session });
    expect(renewed.expiresAt).toBeGreaterThan(clock.now());
    expect(holder.mountGrants.size).toBe(1);
    p.views.length = 0;

    // The other computer's engine dies without a word and a new one starts, 2 s later; the holder's link is still up.
    p.other.kill();
    await advanceAndSettle(clock, 2_000, 250);
    expect(holder.mountGrants.size).toBe(1);
    const transport = p.other.restart();
    const again = await transport.connect(p.observer.id);
    await advanceAndSettle(clock, 250, 50);

    expect(p.views.map((v) => v.up)).toEqual([false, true]);
    expect(holder.mountGrants.size).toBe(0);
    const err = await again.request("tree.renew", { grant: g.id, session }).then(() => undefined, (e: unknown) => e as { code?: string; message?: string });
    expect(err?.code).toBe("refused");
    expect(err?.message).toBe(RENEW_REFUSED);
  });
});
