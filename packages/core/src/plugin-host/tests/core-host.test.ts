// The real plugin host (daemon side and host side, joined in one process) against the PluginHost conformance suite.
import { runPluginHostConformance } from "../../contracts/conformance/plugin-host";
import { LoopbackPluginHost } from "../loopback";
import { expect, test } from "bun:test";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import type { HandlerContext } from "../../contracts/sdk-types";

runPluginHostConformance((opts) => new LoopbackPluginHost(opts));

test("sleep leaves an in-flight call intact, and a silent call still uses up its remaining time", async () => {
  const clock = new FakeClock(), host = new LoopbackPluginHost({ clock });
  const saved = Promise.withResolvers<string>();
  const signals: AbortSignal[] = [];
  let writes = 0;
  host.define("notes", { save: (_: unknown, ctx: HandlerContext) => {
    signals.push(ctx.signal);
    return ++writes === 1 ? saved.promise : new Promise(() => {});
  } });
  const save = () => host.invoke({ pluginId: "notes", handler: "save", args: null, caller: { kind: "core" }, timeoutMs: 10_000 });
  const first = save();
  await flush();
  clock.advance(5_000);
  clock.stall(5 * 3_600_000);
  clock.advance(0);
  await flush();
  expect(signals[0]!.aborted).toBe(false);
  saved.resolve("kept");
  expect(await first).toBe("kept");
  expect(writes).toBe(1);
  const hung = save();
  await flush();
  clock.advance(5_000);
  clock.stall(90_000);
  clock.advance(4_999);
  await flush();
  expect(signals[1]!.aborted).toBe(false);
  clock.advance(1);
  await expect(hung).rejects.toMatchObject({ code: "timeout" });
  expect(signals[1]!.aborted).toBe(true);
  expect(clock.pending()).toBe(0);
});
