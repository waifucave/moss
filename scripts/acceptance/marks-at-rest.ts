// A session's mark on its tab, at rest, in a real window: it goes on breathing, on the page's one clock (`plugin-sdk/src/ui/shards/one-clock.ts`), so the page
// draws a few pictures a second for it and never one for every frame of the screen; and while the window rests it stands where it is, then goes on from there.
import { fail, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";

/** The first mark at rest on the bar: whether its movements are held by the clock, and how often and how far they go in `ms`. */
const LOOK = (ms: number) => `(async () => {
  const mark = [...document.querySelectorAll('.cl-window__bar .moss-shard[data-mood=idle]')].find((m) => !m.hasAttribute('data-still') && m.getAnimations({ subtree: true }).length > 0);
  if (!mark) return '';
  const all = mark.getAnimations({ subtree: true }), a = all[0], from = performance.now(), at = Number(a.currentTime);
  let puts = 0, last = at;
  while (performance.now() - from < ${ms}) { await new Promise((r) => setTimeout(r, 4)); const t = Number(a.currentTime); if (t !== last) { puts++; last = t; } }
  return JSON.stringify({ byItself: all.filter((x) => x.playState === 'running').length, puts, went: last - at, took: performance.now() - from });
})()`;
interface Look { byItself: number; puts: number; went: number; took: number }

export async function marksAtRest(ctx: ExampleCtx): Promise<string> {
  const { cdp } = ctx;
  // The person's setting is part of what is looked at, so the row says it: a computer it runs on may have Reduce Motion on (GitHub's Macs do), and a mark stands still then.
  const motion = async (value: "no-preference" | "reduce" | undefined) => {
    for (const d of await treeDocs(cdp)) await cdp.send("Emulation.setEmulatedMedia", { features: value === undefined ? [] : [{ name: "prefers-reduced-motion", value }] }, d.session).catch(() => undefined);
  };
  await motion("no-preference");
  try { return await breathes(ctx, motion); } finally { await motion(undefined); }
}

async function breathes({ cdp }: ExampleCtx, motion: (value: "no-preference" | "reduce") => Promise<void>): Promise<string> {
  const look = async (doc: string, ms: number): Promise<Look | undefined> => {
    const said = await cdp.evaluate(doc, LOOK(ms)).catch(() => "");
    return typeof said === "string" && said !== "" ? JSON.parse(said) as Look : undefined;
  };
  const doc = await until("a session's mark at rest on the bar", 60_000, async () => {
    for (const d of await treeDocs(cdp)) if ((await look(d.session, 0)) !== undefined) return d.session;
    return undefined;
  });
  const seen = (await look(doc, 3_000)) ?? fail("the mark went while it was looked at");
  if (seen.byItself > 0) fail(`${seen.byItself} movements of a mark at rest run at the screen's own pace`);
  const each = (seen.puts * 1_000) / seen.took;
  // (Ten a second is the floor; a runner that is busy draws later, never more often.)
  if (each < 8 || each > 32) fail(`a mark at rest goes on ${each.toFixed(1)} times a second`);
  if (Math.abs(seen.went - seen.took) > 600) fail(`in ${Math.round(seen.took)} ms the mark went ${Math.round(seen.went)} ms on`);
  const rest = (on: boolean) => cdp.evaluate(doc, `(() => { document.documentElement.toggleAttribute('data-moss-resting', ${on}); document.dispatchEvent(new Event('moss:visibilitychange')); return true; })()`);
  await rest(true);
  try {
    await sleep(300);
    const stood = await look(doc, 1_500);
    if (stood === undefined || stood.puts !== 0) fail(`while the window rests the mark ${stood === undefined ? "is gone or was swapped for another drawing" : `still moved ${stood.puts} times`}`);
  } finally { await rest(false); }
  const back = await look(doc, 1_000);
  if (back === undefined || back.puts < 5 || back.went > back.took + 400) fail(`after its rest the mark goes on as ${JSON.stringify(back)}`);
  await motion("reduce");
  await until("the marks standing still under Reduce Motion", 10_000, async () => (await cdp.evaluate(doc, "(() => { const all = [...document.querySelectorAll('.cl-window__bar .moss-shard[data-mood=idle]')]; return all.length > 0 && all.every((m) => m.getAnimations({ subtree: true }).length === 0); })()") === true ? true : undefined));
  return `a mark at rest breathes ${each.toFixed(0)} times a second on the page's one clock, stands while the window rests and goes on from there; under Reduce Motion it stands still`;
}
