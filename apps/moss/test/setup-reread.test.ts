// The setup guide's count follows the engine: after a change the app was told about, the setup is read again, and a read that
// got no answer in time (or lost its connection) is asked again, a few times, while a refusal is not. A newer change starts
// the tries afresh and an older answer never overwrites a newer one.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLIENT_ERR, RpcCallError, daemonEndpoint, dial } from "../src/main/client";
import { mossHello } from "../src/main/connection";
import { startFakeEngine } from "./fake-engine/engine";
import { MossEngine, type EngineClient } from "../src/main/engine";
import { SealedFrames } from "../src/main/sealed";
import type { MossView, SetupRow } from "../src/shared/view";

const closers: (() => unknown)[] = [];
const homes: string[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

const row = (providers: string[]): SetupRow => ({ ready: true, missing: [], providers, dismissed: false });
const until = async (what: () => boolean, ms = 3_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};

type Reply = SetupRow | Error | "late" | "slow-timeout";
/** The fake engine's client with `setup.state` made up from a script: one reply per read. */
async function scripted(replies: Reply[], late: { release: (() => void)[] } = { release: [] }): Promise<{ client: EngineClient; reads: () => number }> {
  const h = mkdtempSync(join(tmpdir(), "sr-"));
  homes.push(h);
  const e = await startFakeEngine({ home: h });
  closers.push(() => e.close());
  const real = (await dial(daemonEndpoint(h)))!;
  closers.push(() => real.close());
  await real.request("protocol.prove", { nonce: "n" });
  await real.request("protocol.hello", mossHello(e.token, "0.124.0", 1));
  let n = 0;
  const client: EngineClient = {
    request: async <T,>(method: string, params?: unknown, ms?: number): Promise<T> => {
      if (method !== "setup.state") return real.request<T>(method, params, ms);
      const r = replies[Math.min(n++, replies.length - 1)]!;
      if (r instanceof Error) throw r;
      if (r === "slow-timeout") { await new Promise<void>((res) => late.release.push(res)); throw timeout(); }
      if (r === "late") { await new Promise<void>((res) => late.release.push(res)); return row(["old"]) as T; }
      return r as T;
    },
  };
  return { client, reads: () => n };
}
const timeout = () => new RpcCallError(CLIENT_ERR.TIMEOUT, "setup.state took longer than 10000 ms");
const closed = () => new RpcCallError(CLIENT_ERR.CLOSED, "the connection closed");
const refused = () => new RpcCallError(-32601, "no such method");

async function start(client: EngineClient, waits = [5, 10, 15]): Promise<{ engine: MossEngine; told: MossView[] }> {
  const engine = new MossEngine(new SealedFrames("moss"), () => {}, [15, 30], waits);
  engine.setConnection("connected");
  const told: MossView[] = [];
  engine.onView((v) => told.push(v));
  await engine.attach(client);
  closers.push(() => engine.setConnection("connecting"));
  return { engine, told };
}
const countIn = (v: MossView | undefined): number | undefined => v?.setup?.providers.length;

describe("the setup read after a change is asked again when it got no answer", () => {
  test("a read that timed out is asked again and the window is told the new count", async () => {
    const s = await scripted([row(["a"]), timeout(), timeout(), row(["a", "b"])]);
    const { engine, told } = await start(s.client);
    expect(engine.view().setup?.providers).toEqual(["a"]);
    told.length = 0;
    engine.notification("core.event", { type: "plugin_auth_changed" });
    await until(() => s.reads() >= 4 || countIn(told.at(-1)) === 2, 500).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 60));
    expect(countIn(told.at(-1))).toBe(2);
    expect(s.reads()).toBe(4);
  });

  test("a read that lost its connection is asked again too", async () => {
    const s = await scripted([row(["a"]), closed(), row(["a", "b"])]);
    const { engine, told } = await start(s.client);
    told.length = 0;
    engine.notification("core.event", { type: "plugin_auth_changed" });
    await new Promise((r) => setTimeout(r, 200));
    expect(countIn(told.at(-1))).toBe(2);
  });

  test("it gives up after its tries, and says so by staying as it was", async () => {
    const s = await scripted([row(["a"]), timeout()]);
    const { engine } = await start(s.client, [5, 5]);
    engine.notification("core.event", { type: "plugin_changed" });
    await new Promise((r) => setTimeout(r, 150));
    expect(s.reads()).toBe(1 + 3);
    expect(engine.view().setup?.providers).toEqual(["a"]);
  });

  test("a refusal is asked once and not again", async () => {
    const s = await scripted([row(["a"]), refused()]);
    const { engine } = await start(s.client);
    engine.notification("core.event", { type: "plugin_auth_changed" });
    await new Promise((r) => setTimeout(r, 120));
    expect(s.reads()).toBe(2);
    expect(engine.view().setup?.providers).toEqual(["a"]);
  });

  test("a newer change starts afresh: the newest answer is the last one the window is told", async () => {
    const late = { release: [] as (() => void)[] };
    const s = await scripted([row(["a"]), "late", row(["a", "b", "c"])], late);
    const { engine, told } = await start(s.client);
    engine.notification("core.event", { type: "plugin_auth_changed" });
    await until(() => late.release.length === 1);
    engine.notification("core.event", { type: "plugin_auth_changed" });
    await until(() => countIn(told.at(-1)) === 3);
    late.release[0]!();
    await new Promise((r) => setTimeout(r, 80));
    expect(engine.view().setup?.providers).toEqual(["a", "b", "c"]);
    expect(countIn(told.at(-1))).toBe(3);
  });

  test("the window's own read superseding a try does not end the tries", async () => {
    const late = { release: [] as (() => void)[] };
    const s = await scripted([row(["a"]), "slow-timeout", timeout(), row(["a", "b"])], late);
    const { engine, told } = await start(s.client);
    engine.notification("core.event", { type: "plugin_auth_changed" });
    await until(() => late.release.length === 1);
    // The guide asks for the setup while the schedule's first read is out; both get no answer in time.
    expect(await engine.setup()).toMatchObject({ providers: ["a"] });
    late.release[0]!();
    await until(() => countIn(told.at(-1)) === 2, 500).catch(() => undefined);
    expect(countIn(told.at(-1))).toBe(2);
    expect(s.reads()).toBe(4);
  });

  test("a refusal during the tries is not asked again", async () => {
    const s = await scripted([row(["a"]), timeout(), refused()]);
    const { engine } = await start(s.client);
    engine.notification("core.event", { type: "plugin_auth_changed" });
    await new Promise((r) => setTimeout(r, 150));
    expect(s.reads()).toBe(3);
  });

  test("the tries stop when the connection changes", async () => {
    const s = await scripted([row(["a"]), timeout()]);
    const { engine } = await start(s.client, [30, 30, 30]);
    engine.notification("core.event", { type: "plugin_auth_changed" });
    await until(() => s.reads() >= 2);
    engine.setConnection("connecting");
    const n = s.reads();
    await new Promise((r) => setTimeout(r, 200));
    expect(s.reads()).toBe(n);
  });
});
