// Which sessions a plugin hears of (`sessions.names`, `watchNames`), over the real session host and bots of two environments that share a bot: the one
// that runs the bots now names its conversation, and the other doesn't. When it was last used outlives a restart.
import { afterAll, expect, test } from "bun:test";
import { LeaseMainComputer } from "../../bots/main-computer";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir } from "../../bots/tests/fixtures";
import type { BotSide } from "../../bots/wiring";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { MemoryLeaseService, memoryLease } from "../../lease/testing";
import { areasApi } from "../api/areas";

afterAll(removeTemps);

type Name = { id: string; kind: string; name?: string; bot?: string; state: string; usedAt: number };
const ctx = { pluginId: "letters", process: "own", caller: { kind: "plugin", pluginId: "letters" }, record: { id: "letters", manifest: {}, granted: ["sessions.names"] } } as never;
const alphas = async () => (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs;
const api = (side: BotSide) => {
  const h = areasApi({ bots: () => side, node: () => undefined, links: () => undefined });
  return { names: () => h["sessions.names"]!(ctx, []) as Name[], watch: (fn: (n: { event: string; session: Name }) => void) => h["sessions.watchNames"]!(ctx, [fn]) as () => void };
};

test("a bot's conversation is named where the bots run: when another environment takes them over it ends here and begins there, and the other way again", async () => {
  const clock = new FakeClock(), service = new MemoryLeaseService(clock), names: Record<string, string> = { studio: "Studio", laptop: "Laptop" };
  const at = async (self: "studio" | "laptop") => {
    const lease = memoryLease(service, { self, clock, main: () => "studio", mayOutlast: () => true });
    if (self === "studio") await lease.acquire(); else await lease.refresh();
    const b = await boot({ home: tempDir(), plugins: await alphas(), clock, computer: names[self]!, main: new LeaseMainComputer({ lease, self: names[self]!, computerOf: (d) => names[d] }) });
    b.host.open({ id: `c_${self}001`, kind: "coding", computer: names[self]!, title: self }, new FakeSessionDriver());
    const heard: string[] = [], a = api(b.side);
    const stop = a.watch((n) => heard.push(`${n.event} ${n.session.id} ${n.session.bot ?? "-"}`));
    return { b, lease, stop, heard: () => heard.splice(0), ids: () => a.names().map((n) => n.id).sort() };
  };
  const studio = await at("studio"), laptop = await at("laptop"), alpha = studio.b.bots.mainSession("alpha");
  const settle = async () => { await studio.lease.refresh(); await laptop.lease.refresh(); await flush(); await flush(); };
  try {
    expect([studio.ids(), laptop.ids()]).toEqual([[alpha, "c_studio001"], ["c_laptop001"]]);
    expect(api(studio.b.side).names().find((n) => n.id === alpha)).toMatchObject({ kind: "bot", name: "Alpha", bot: "alpha", state: "idle" });

    await studio.lease.release();
    await laptop.lease.acquire({ byUser: true });
    await settle();
    expect([studio.ids(), laptop.ids()]).toEqual([["c_studio001"], [alpha, "c_laptop001"]]);
    expect([studio.heard(), laptop.heard()]).toEqual([[`ended ${alpha} alpha`], [`began ${alpha} alpha`]]);

    await laptop.lease.release();
    await studio.lease.acquire({ byUser: true });
    await settle();
    expect([studio.ids(), laptop.ids()]).toEqual([[alpha, "c_studio001"], ["c_laptop001"]]);
    expect([studio.heard(), laptop.heard()]).toEqual([[`began ${alpha} alpha`], [`ended ${alpha} alpha`]]);
  } finally {
    studio.stop();
    laptop.stop();
    await studio.b.shutdown();
    await laptop.b.shutdown();
  }
});

test("a side thread, a routine's run among them, says whose it is; when a session was last used is its last work, the same after the engine starts again", async () => {
  const home = tempDir(), clock = new FakeClock();
  let b = await boot({ home, plugins: await alphas(), clock });
  const alpha = b.bots.mainSession("alpha"), named = (id: string) => api(b.side).names().find((n) => n.id === id);
  const began = named(alpha)!.usedAt;
  clock.advance(60_000);
  await b.host.deliver(alpha, { from: "plugin", pluginId: "letters", text: "Hello" });
  await flush();
  expect(named(alpha)).toMatchObject({ state: "working", usedAt: began + 60_000 });
  clock.advance(5_000);
  b.drivers.for(alpha).end({ text: "Hello back" });
  await flush();
  expect(named(alpha)).toMatchObject({ state: "idle", usedAt: began + 65_000 });

  await b.shutdown();
  clock.advance(3_600_000);
  b = await boot({ home, plugins: await alphas(), clock });
  try {
    expect(named(alpha)).toMatchObject({ state: "idle", usedAt: began + 65_000 });

    const run = b.bots.runSideThread("alpha", { routine: "r_1", name: "Check", text: "Check." });
    await flush();
    const side = b.drivers.made.at(-1)!;
    expect(named(side.ctx.sessionId)).toMatchObject({ kind: "side-thread", bot: "alpha", state: "working", usedAt: clock.now() });
    side.driver.end({ text: "ok" });
    await run;
  } finally {
    await b.shutdown();
  }
});
