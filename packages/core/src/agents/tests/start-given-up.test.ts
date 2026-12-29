// Another maker's agent that comes up and then says nothing (it waits for a network, or its first words aren't ACP's): the person's Stop, and the
// session's end, don't wait minutes for it.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { waitFor } from "./world";
import { oddWorld, type OddWorld } from "./odd-agent";

setDefaultTimeout(60_000);
let odd: OddWorld | undefined;
afterEach(async () => { await odd?.close(); odd = undefined; });

const SILENT = `if (first("silent")) on.initialize = () => new Promise(() => {});`;
/** The time a step takes; a start's own limit is two minutes. */
const took = async (fn: () => Promise<unknown>) => { const from = Date.now(); await fn(); return Date.now() - from; };

test("Stop while it hangs at its start ends it, and the next message starts it again and is answered", async () => {
  const o = (odd = await oddWorld(SILENT));
  await o.send("one");
  await waitFor(() => o.asked("initialize").length === 1 || undefined, "the first start");
  expect(await took(async () => { await o.stop(); await waitFor(() => o.ends().length === 1 || undefined, "the stopped turn's end"); })).toBeLessThan(10_000);
  expect(o.ends()[0]).toMatchObject({ reason: "interrupted" });
  expect(o.told()).toEqual([]);
  await o.send("two");
  await o.ended(2);
  expect(o.ends()[1]).toMatchObject({ reason: "end_turn", text: "done" });
  expect(o.alive(o.pids()[0]!)).toBe(false);
});

test("its session is ended while it hangs: at once, and its program with it", async () => {
  for (const warmStart of [false, true]) {
    const o = (odd = await oddWorld(SILENT, { warmStart }));
    if (!warmStart) await o.send("one");
    await waitFor(() => o.asked("initialize").length === 1 || undefined, "the start");
    expect(await took(() => o.world.host.stop(o.id))).toBeLessThan(10_000);
    expect(o.alive(o.pids()[0]!)).toBe(false);
    await o.close();
    odd = undefined;
  }
});

test("MOSS closes while it hangs: at once", async () => {
  const o = (odd = await oddWorld(SILENT));
  await o.send("one");
  await waitFor(() => o.asked("initialize").length === 1 || undefined, "the start");
  expect(await took(() => o.world.manager.close())).toBeLessThan(10_000);
  expect(o.alive(o.pids()[0]!)).toBe(false);
});

test("Stop while it opens its saved session again: the next message opens the same one", async () => {
  const o = (odd = await oddWorld(`on["session/load"] = () => (first("opening") ? new Promise(() => {}) : {});
on["session/prompt"] = () => { say("done"); if (first("gone")) setTimeout(() => process.exit(0), 50); return { stopReason: "end_turn" }; };`));
  await o.send("one");
  await o.ended(1);
  await waitFor(() => !o.alive(o.pids()[0]!) || undefined, "the first program's end");
  await o.send("two");
  await waitFor(() => o.asked("session/load").length === 1 || undefined, "its saved session");
  await o.stop();
  await waitFor(() => o.ends().length === 2 || undefined, "the stopped turn's end");
  await o.send("three");
  await o.ended(3);
  expect(o.ends()[2]).toMatchObject({ reason: "end_turn", text: "done" });
  expect(o.asked("session/load").map((p) => p["sessionId"])).toEqual(["s1", "s1"]);
  expect(o.asked("session/new")).toHaveLength(1);
});
