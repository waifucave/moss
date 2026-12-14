// The record stream's own timer (lane KS16): each tick scans the source and then pulls from every linked computer, so a
// version a peer missed while the link stayed up arrives at the next tick with no link change. The pulls go through the
// one-at-a-time folded pull, so a tick never starts a second pull while one runs. Short injected intervals, no real wait.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LinkView } from "@waifucave/moss-protocol";
import { SystemClock } from "../../clock/system-clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { FileDeviceRegistry } from "../../devices/registry";
import { type ClusterDevice, makeDeviceKey, makeLinkCluster, recordFor } from "../../links/testing";
import { type RecordFrom, type RecordSource, RecordStream, type RecordStreamOptions } from "../record-stream";

const clock = new SystemClock();
setDefaultTimeout(20_000);
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const DAY = Date.UTC(2026, 11, 10, 12);
const DUMMY = "sk-dummy-1";
type Transport = RecordStreamOptions<string>["transport"];

async function settles(cond: () => boolean, ms = 3_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) return false;
    await Bun.sleep(10);
  }
  return true;
}

class MapSource implements RecordSource<string> {
  readonly items = new Map<string, string>();
  stream: RecordStream<string> | undefined;
  list(): string[] {
    return [...this.items.keys()];
  }
  read(id: string): string | undefined {
    return this.items.get(id);
  }
  apply(id: string, value: string | undefined, _from: RecordFrom): void {
    if (value === undefined) this.items.delete(id);
    else this.items.set(id, value);
    void this.stream?.changed(id);
  }
  encode(v: string): string {
    return v;
  }
  decode(t: string): string | undefined {
    return t;
  }
  accepts(id: string): boolean {
    return id.startsWith("k:");
  }
}

/** A computer's transport that can show its stream no links (nothing is pushed), with no event either way. */
class Hideable implements Transport {
  hidden = false;
  constructor(readonly real: ClusterDevice["transport"]) {}
  connect: Transport["connect"] = (peer, opts) => this.real.connect(peer, opts);
  handle: Transport["handle"] = (method, fn) => this.real.handle(method, fn);
  links: Transport["links"] = () => (this.hidden ? [] : this.real.links());
  watch: Transport["watch"] = (fn) => this.real.watch(fn);
}

describe("the stream's tick pulls", () => {
  test("a version a peer missed while the link stayed up arrives at the stream's next tick, with no link change", async () => {
    const c = await makeLinkCluster(["A", "B"], { clock });
    stops.push(() => c.close());
    const make = async (name: string, scanEveryMs: number | undefined, wrap: boolean) => {
      const d = c.devices.get(name)!;
      const home = mkdtempSync(join(tmpdir(), "moss-ks16-records-"));
      stops.push(() => rmSync(home, { recursive: true, force: true }));
      const source = new MapSource();
      const transport = wrap ? new Hideable(d.transport) : d.transport;
      const stream = await RecordStream.start<string>({
        home, prefix: "test:", fileName: "test-records", self: d.id, key: d.key, store: new MemorySecretStore(), transport,
        registry: d.registry, now: () => DAY, source, ...(scanEveryMs ? { scanEveryMs } : {}),
      });
      source.stream = stream;
      stops.push(() => stream.close());
      return { d, source, stream, transport };
    };
    const a = await make("A", undefined, true);
    const b = await make("B", 40, false);
    await a.d.transport.connect(b.d.id);
    await settles(() => a.d.transport.links().some((l) => l.up) && b.d.transport.links().some((l) => l.up));
    await Bun.sleep(300); // the exchange of the first link-up is over
    // A writes while it shows its stream no link: nothing is pushed. B's link to A stays up, with no event.
    (a.transport as Hideable).hidden = true;
    a.source.items.set("k:signin", DUMMY);
    await a.stream.changed("k:signin");
    (a.transport as Hideable).hidden = false;
    expect(b.source.items.has("k:signin")).toBe(false);
    expect(await settles(() => b.source.items.get("k:signin") === DUMMY)).toBe(true);
    expect(b.stream.meta("k:signin")).toMatchObject({ by: a.d.id, deleted: false });
  });

  test("a tick with a pull already running starts no second pull", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-ks16-lone-"));
    stops.push(() => rmSync(home, { recursive: true, force: true }));
    const key = await makeDeviceKey();
    const registry = await FileDeviceRegistry.open({ home, key, clock, self: { name: "Studio" } });
    const peerKey = await makeDeviceKey();
    await registry.add({ ...recordFor(peerKey, "Laptop"), kind: "desktop", runsCore: true }, { via: "terminal" });
    let heads = 0;
    const held: (() => void)[] = [];
    let hold = true;
    const transport = {
      handle: () => () => undefined,
      links: () => [{ peer: peerKey.id, up: true }] as never,
      watch: () => () => undefined,
      connect: async () => ({
        request: async (method: string) => {
          if (method === "sync.heads") {
            heads++;
            if (hold) await new Promise<void>((r) => held.push(r));
            return { heads: {} };
          }
          return { ok: true };
        },
      }) as never,
    };
    const stream = await RecordStream.start<string>({
      home, prefix: "test:", fileName: "test-records", self: key.id, key, store: new MemorySecretStore(), transport, registry,
      now: () => DAY, source: new MapSource(), scanEveryMs: 20,
    });
    stops.push(() => {
      hold = false;
      for (const r of held.splice(0)) r();
      return stream.close();
    });
    // The pull of the link already up is running (held). Many ticks pass: no second pull starts.
    expect(await settles(() => heads === 1)).toBe(true);
    await Bun.sleep(300);
    expect(heads).toBe(1);
    // Released, the ticks go on pulling (one pull at a time, folded).
    hold = false;
    for (const r of held.splice(0)) r();
    expect(await settles(() => heads >= 3)).toBe(true);
  });
});
