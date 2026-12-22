// What a phone needs from this side for its first connection: a pairing's code names the relay this environment is on
// however soon after the start it is shown, and the log says in one plain line that a device came and was turned away. The
// link process is in memory here (it says what the real one says, when the real one does); the real one's rows are the
// phone core's (`native/phone-core/tests/engine.rs`) and `sidecar.test.ts`.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { fromBase64Url, fromUtf8, toHex, utf8 } from "../../identity/bytes";
import { DeviceKey } from "../../identity/device-key";
import { decode } from "../codec";
import { FrameReader, MAX_FRAME } from "../frames";
import { startDeviceLinks } from "../node";
import { saySeldom } from "../seldom";
import type { SidecarProcess } from "../sidecar-wire";

const RELAY = "https://relay.test/";
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s();
});

/** The link process in memory: ready at once with an address and no relay, as the real one is. */
class Link implements SidecarProcess {
  readonly stdout: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
  relay: string | undefined;
  readonly #reader = new FrameReader(MAX_FRAME + 16);
  #ctl!: ReadableStreamDefaultController<Uint8Array>;
  #exit!: (n: number) => void;
  #dead = false;

  constructor(readonly publicKey: string) {
    this.stdout = new ReadableStream<Uint8Array>({ start: (c) => void (this.#ctl = c) });
    this.exited = new Promise((r) => (this.#exit = r));
  }
  write(bytes: Uint8Array): void {
    for (const f of this.#reader.push(bytes)) {
      if (f[0] !== 0) continue;
      const m = JSON.parse(fromUtf8(f.subarray(1))) as Record<string, unknown>;
      if (m.op === "init") this.emit({ ev: "ready", publicKey: this.publicKey, relay: null, streamWindows: true });
      if (m.op === "netReport") this.emit({ ev: "netReport", id: m.id, mapping: "unknown", relay: this.relay ?? null, direct: ["192.168.1.5:4000"] });
      if (m.op === "shutdown") this.kill();
    }
  }
  emit(m: Record<string, unknown>): void {
    if (this.#dead) return;
    const body = utf8(JSON.stringify(m));
    const f = new Uint8Array(5 + body.byteLength);
    new DataView(f.buffer).setUint32(0, 1 + body.byteLength);
    f.set(body, 5);
    this.#ctl.enqueue(f);
  }
  /** Its relay is chosen (or another is). */
  onRelay(url: string): void {
    this.relay = url;
    this.emit({ ev: "addr", relay: url, direct: ["192.168.1.5:4000", "192.168.1.6:4000"] });
  }
  kill(): void {
    if (this.#dead) return;
    this.#dead = true;
    this.#ctl.close();
    this.#exit(0);
  }
}

async function environment(relay = "default") {
  const store = new MemorySecretStore();
  const key = await DeviceKey.loadOrCreate(store);
  let link!: Link;
  const links = await startDeviceLinks({
    home: mkdtempSync(join(tmpdir(), "moss-first-link-")), store, clock: new SystemClock(), self: { name: "Studio" }, driver: false,
    sidecar: { binary: "moss-link", relay, n0Lookup: false, spawn: () => (link = new Link(toHex(key.publicKey))) },
  } as Parameters<typeof startDeviceLinks>[0]);
  stops.push(() => links.close());
  return { links, link };
}

/** Where a pairing's code says this environment is. */
function saidBy(qr: string): { relay: unknown; lan: unknown } {
  const v = decode(fromBase64Url(qr.slice("clover-pair:1:".length))!) as unknown[];
  return { relay: v[3], lan: v[5] };
}

describe("a pairing's code", () => {
  test("shown just after the start, it waits for the relay being chosen and names it, with the addresses as they are by then", async () => {
    const { links, link } = await environment();
    const shown = links.pairing.begin();
    setTimeout(() => link.onRelay(RELAY), 300);
    const t = performance.now();
    expect(saidBy((await shown).qr!)).toEqual({ relay: RELAY, lan: ["192.168.1.5:4000", "192.168.1.6:4000"] });
    expect(performance.now() - t).toBeLessThan(3_000);
    // Known: the next one is shown at once, and follows the environment to another relay.
    link.onRelay("https://other.test/");
    await Bun.sleep(20);
    const again = performance.now();
    expect(saidBy((await links.pairing.begin()).qr!).relay).toBe("https://other.test/");
    expect(performance.now() - again).toBeLessThan(500);
  });

  test("with no relay to be had it is shown all the same, after a few seconds once, then at once", async () => {
    const { links } = await environment();
    expect(saidBy((await links.pairing.begin()).qr!)).toEqual({ relay: null, lan: ["192.168.1.5:4000"] });
    const t = performance.now();
    await links.pairing.begin();
    expect(performance.now() - t).toBeLessThan(500);
  }, 15_000);

  test("with relays off it waits for none", async () => {
    const { links } = await environment("disabled");
    const t = performance.now();
    expect(saidBy((await links.pairing.begin()).qr!).relay).toBeNull();
    expect(performance.now() - t).toBeLessThan(500);
  });
});

describe("the log", () => {
  test("says in one line that a device was turned away and why, never who, and not once per knock", async () => {
    const said: string[] = [];
    const err = spyOn(console, "error").mockImplementation((...a: unknown[]) => void said.push(a.join(" ")));
    stops.push(() => err.mockRestore());
    const { link } = await environment("disabled");
    for (let i = 0; i < 5; i++) link.emit({ ev: "refused", why: "unpaired", times: 3 });
    link.emit({ ev: "refused", why: "revoked", times: 1 });
    link.emit({ ev: "refused", why: "something else", times: 1 });
    await Bun.sleep(50);
    expect(said.filter((l) => l.startsWith("links: a device"))).toEqual([
      "links: a device this environment isn't paired with dialled in and was turned away; if it is yours, pair it again (3 times since last said)",
      "links: a device that was removed from this environment dialled in and was turned away",
    ]);
  });

  test("a repeated line is said again after a minute, with how often it happened", () => {
    const said: string[] = [];
    let now = 0;
    const say = saySeldom((l) => said.push(l), () => now);
    say("a");
    say("a");
    say("b");
    say("a", 4);
    now = 60_000;
    say("a");
    expect(said).toEqual(["a", "b", "a (6 times since last said)"]);
  });
});
