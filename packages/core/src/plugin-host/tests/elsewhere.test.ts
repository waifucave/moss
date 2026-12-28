// `elsewhere.*`: a bundled plugin's host half tells itself something on the person's other environments, over real links between two of them.
import { afterEach, describe, expect, test } from "bun:test";
import { apiCallAllowed } from "@waifucave/moss-plugin-sdk";
import type { ElsewhereEvent } from "@waifucave/moss-plugin-sdk";
import { SystemClock } from "../../clock/system-clock";
import { makeLinkCluster } from "../../links/testing";
import { mountSyncStreams } from "../../sync/streams";
import { Elsewhere, ELSEWHERE_MAX_BYTES } from "../elsewhere";

let stops: (() => unknown)[] = [];
afterEach(async () => { for (const s of stops.reverse()) await s(); stops = []; });
async function until(what: string, f: () => boolean): Promise<void> {
  const end = Date.now() + 10_000;
  while (!f()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await Bun.sleep(5); }
}

async function two() {
  const c = await makeLinkCluster(["Laptop", "Studio"], { clock: new SystemClock() });
  stops.push(() => c.close());
  const side = (name: string) => {
    const dev = c.devices.get(name)!, door = new Elsewhere(), api = door.api();
    door.join({ transport: dev.transport, registry: dev.registry });
    stops.push(() => door.leave());
    const call = (path: "elsewhere.tell" | "elsewhere.watch", plugin: string, ...args: unknown[]) => api[path]!({ pluginId: plugin } as never, args) as unknown;
    return {
      id: dev.id, dev,
      tell: (plugin: string, says: unknown, to?: string) => call("elsewhere.tell", plugin, says, to) as Promise<string[]>,
      watch: (plugin: string) => { const heard: ElsewhereEvent[] = []; return { heard, off: call("elsewhere.watch", plugin, (e: ElsewhereEvent) => { heard.push(e); }) as () => void }; },
    };
  };
  return { laptop: side("Laptop"), studio: side("Studio") };
}

describe("a plugin on the person's other environments", () => {
  test("hears itself alone, from whom, and that a link is there", async () => {
    const { laptop, studio } = await two();
    const slack = studio.watch("moss/slack"), google = studio.watch("moss/google");
    await laptop.dev.transport.connect(studio.id);
    await until("the link", () => slack.heard.length > 0);
    expect(slack.heard).toEqual([{ from: laptop.id, up: true }]);
    expect(await laptop.tell("moss/slack", { hello: 1 })).toEqual([studio.id]);
    expect(await laptop.tell("moss/slack", { hello: 2 }, studio.id)).toEqual([studio.id]);
    expect(slack.heard.slice(1)).toEqual([{ from: laptop.id, says: { hello: 1 } }, { from: laptop.id, says: { hello: 2 } }]);
    expect(google.heard).toEqual([{ from: laptop.id, up: true }]);
    // One that begins to listen later is told who is there.
    expect(studio.watch("moss/slack").heard).toEqual([{ from: laptop.id, up: true }]);
  });

  test("where that plugin doesn't listen, or no link is up, nobody took it", async () => {
    const { laptop, studio } = await two();
    expect(await laptop.tell("moss/slack", { hello: 1 })).toEqual([]);
    const mine = laptop.watch("moss/slack");
    await laptop.dev.transport.connect(studio.id);
    await until("the link", () => mine.heard.length > 0);
    expect(await laptop.tell("moss/slack", { hello: 1 })).toEqual([]);
    const there = studio.watch("moss/slack");
    expect(await laptop.tell("moss/slack", { hello: 1 })).toEqual([studio.id]);
    there.off();
    expect(await laptop.tell("moss/slack", { hello: 1 })).toEqual([]);
  });

  test("an engine that doesn't know the stream refuses it, and that counts as nobody", async () => {
    const c = await makeLinkCluster(["Laptop", "Studio"], { clock: new SystemClock() });
    stops.push(() => c.close());
    const dev = c.devices.get("Laptop")!, there = c.devices.get("Studio")!, door = new Elsewhere();
    // (As an engine from before has it: `sync.push` for its own streams alone.)
    mountSyncStreams(there.transport, "live:", { heads: () => ({}), pull: () => ({}), push: () => ({ ok: true }) });
    door.join({ transport: dev.transport, registry: dev.registry });
    stops.push(() => door.leave());
    await dev.transport.connect(there.id);
    expect(await door.api()["elsewhere.tell"]!({ pluginId: "moss/slack" } as never, [{ hello: 1 }])).toEqual([]);
  });

  test("a message over the limit is refused where it is told", async () => {
    const { laptop } = await two();
    await expect(laptop.tell("moss/slack", "x".repeat(ELSEWHERE_MAX_BYTES + 1))).rejects.toThrow("at most");
  });

  test("it is the bundled tree's alone", () => {
    for (const call of ["elsewhere.tell", "elsewhere.watch"] as const) {
      expect(apiCallAllowed(call, "moss", [])).toBe(true);
      for (const where of ["shared", "own", "ui"] as const) expect(apiCallAllowed(call, where, [])).toBe(false);
    }
  });
});
