// The plugin API while the engine's sides are still coming up: a page's call and every watch are held until they are, through the real gate and
// the real areas; a side that never comes up is a refusal.
import { describe, expect, test } from "bun:test";
import { API_CALLS, COMPONENT_CALLS, listenerArgOf, type ApiCallPath } from "@waifucave/moss-plugin-sdk";
import type { ContractError } from "../../contracts/common";
import { areasParts, type AreaServices } from "../api/areas";
import { createApiRouter } from "../api/router";

const GRANTED = ["bots.read", "conversation.read", "sessions.read", "computers.read", "devices.read", "usage.read", "files", "terminal", "browser", "browser.cdp"];

function world(startWaitMs: number) {
  const watching: ((v: unknown) => void)[] = [];
  const side = { host: { list: () => [{ id: "s_code", kind: "coding" }], get: () => undefined, watch: (fn: (v: unknown) => void) => (watching.push(fn), () => {}) } };
  let bots: unknown;
  let ended!: () => void;
  let starting: Promise<void> | undefined = new Promise((r) => { ended = r; });
  const services = { bots: () => bots, node: () => undefined, links: () => undefined, browser: () => undefined, starting: () => starting } as unknown as AreaServices;
  const parts = areasParts(services);
  const router = createApiRouter({ registry: { get: () => ({ id: "tarot", enabled: true, state: "running", granted: GRANTED }) as never }, handlers: [parts.handlers], starting: () => starting, startWaitMs });
  return {
    watching, handlers: parts.handlers,
    call: (path: string, args: unknown[], process: "ui" | "shared" = "ui") => router({ pluginId: "tarot", process, path, args, caller: { kind: "plugin", pluginId: "tarot" } }),
    up: () => { bots = side; starting = undefined; ended(); },
    without: () => { starting = undefined; ended(); },
  };
}
const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as ContractError);

describe("the plugin API while the engine starts", () => {
  test("a page's watch and list asked for before the bot side is up are answered when it is, and the watch hears what comes", async () => {
    const w = world(5_000);
    const got: unknown[] = [];
    const watch = w.call("sessions.watch", [(v: unknown) => got.push(v)]);
    const list = w.call("sessions.list", []);
    w.up();
    expect(typeof (await watch)).toBe("function");
    expect(((await list) as { id: string }[]).map((s) => s.id)).toEqual(["s_code"]);
    w.watching[0]!({ id: "s_new", kind: "coding" });
    expect(got).toEqual([{ id: "s_new", kind: "coding" }]);
  });

  test("a start longer than a call is held says `not_yet`; one that ends without the side, `refused`", async () => {
    const w = world(20);
    expect((await failure(w.call("sessions.watch", [() => {}])))?.code).toBe("not_yet");
    const held = failure(w.call("bots.watch", [() => {}]));
    w.without();
    expect((await held)?.code).toBe("refused");
    expect((await held)?.message).toBe("the bot side didn't come up on this environment");
  });

  test("a host half's call is answered at once (the engine's start waits for the plugins'), its watch is held", async () => {
    const w = world(5_000);
    expect((await failure(w.call("sessions.list", [], "shared")))?.code).toBe("not_yet");
    const watch = w.call("sessions.watch", [() => {}], "shared");
    w.up();
    expect(typeof (await watch)).toBe("function");
  });

  test("every watch of these areas a page can open says `not_yet` while its side is coming up", async () => {
    const w = world(1);
    // Not a terminal's output: only one the page opened has any.
    const watches = [...COMPONENT_CALLS].filter((path) => path !== "terminal.onData" && listenerArgOf(path) !== undefined && Object.hasOwn(w.handlers, path) && (API_CALLS[path as ApiCallPath] as { notYet?: string }).notYet === undefined);
    const said: Record<string, string | undefined> = {};
    for (const path of watches) {
      const args: unknown[] = Array.from({ length: listenerArgOf(path)!.at }, () => (path.startsWith("files.") ? "home/Studio/a" : "x"));
      said[path] = (await failure(w.call(path, [...args, () => {}])))?.code;
    }
    expect(Object.keys(said).length).toBeGreaterThan(8);
    expect(Object.fromEntries(Object.entries(said).filter(([, code]) => code !== "not_yet"))).toEqual({});
  });
});
