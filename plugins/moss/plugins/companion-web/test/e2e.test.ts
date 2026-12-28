// The web companion end to end, on this machine: the page's logic (services/web/src/app.ts, as a browser runs it)
// and this plugin's WebLinkHost, through the handshake Worker on wrangler's local runtime, over WebRTC data channels
// (node-datachannel on both ends here; the CI browser test puts a real Chrome on the page's end). Every key is made
// here for the run, in memory. The only network is 127.0.0.1.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup } from "node-datachannel";
import { RTCPeerConnection } from "node-datachannel/polyfill";

import { type Connect, connectWebSocket, HandshakeClient, HandshakeError, signerFromKeyPair } from "@waifucave/moss-service-handshake/client";
import { harnessReady, type HandshakeHarness, startHandshake } from "@waifucave/moss-service-handshake/harness";
import { Companion, MemoryStore, PairingError, type PairRecord } from "@waifucave/moss-service-web/app";
import { readInvite, type RtcEnvironment, type RtcLink } from "@waifucave/moss-service-web/protocol";

import { type DeviceChange, type DeviceInput, MemoryPairStore, type PairingProof } from "../src/contracts";
import { WebLinkHost } from "../src/web-host";
import { guardTracedRows, traceRtc, tracedTest } from "./rtc-trace";

const ready = harnessReady();
// Both ends are on this machine, so each binds to loopback and offers that one host candidate. Left to gather on every
// interface, a CI runner offered only its VM's own address (192.168.64.8) and ICE sat at "checking" for the whole 20 s,
// on both ends, with nothing to find in the code under test: what the test checks is the signalling and the link over
// whatever path ICE finds, not the runner's network.
const LOOPBACK = { bindAddress: "127.0.0.1" };
const rtc: RtcEnvironment = traceRtc({
  createPeerConnection: (config) => new RTCPeerConnection({ ...config, ...LOOPBACK } as never) as unknown as ReturnType<RtcEnvironment["createPeerConnection"]>,
  iceServers: [],
});

/**
 * Lane B's own FakeDeviceRegistry (packages/core/src/contracts/fakes), which checks an added device's id against its
 * key and refuses a second add, wrapped to keep what this plugin added. Core doesn't export its contracts, so the fake
 * is found through the core package's own entry.
 */
const contractsDir = join(dirname(fileURLToPath(import.meta.resolve("@waifucave/moss-core"))), "contracts");
const fakes = (await import(join(contractsDir, "fakes/device-registry.ts"))) as {
  FakeDeviceRegistry: { create(opts: { clock: { now(): number }; name?: string }): Promise<{ registry: BRegistry }> };
};

interface BRegistry {
  add(device: DeviceInput, proof: PairingProof): Promise<{ addedBy: string; kind: string }>;
  revoke(id: string): Promise<void>;
  watch(fn: (change: DeviceChange) => void): () => void;
  list(): { id: string; kind: DeviceInput["kind"]; addedBy: string }[];
}

class FakeRegistry {
  readonly added: { device: DeviceInput; proof: PairingProof }[] = [];
  private constructor(private readonly inner: BRegistry) {}
  static async create(): Promise<FakeRegistry> {
    return new FakeRegistry((await fakes.FakeDeviceRegistry.create({ clock: { now: () => Date.now() }, name: "Studio" })).registry);
  }
  async add(device: DeviceInput, proof: PairingProof): Promise<unknown> {
    const record = await this.inner.add(device, proof);
    this.added.push({ device, proof });
    return record;
  }
  watch(fn: (change: DeviceChange) => void): () => void {
    return this.inner.watch(fn);
  }
  revoke(id: string): Promise<void> {
    return this.inner.revoke(id);
  }
  list() {
    return this.inner.list();
  }
}

let harness: HandshakeHarness;
let addresses = 0;

// A Worker that ends on its own fails the row that is running at once, with why (see rtc-trace.ts). The harness
// is set in beforeAll; this is only called while a row runs, by which time it is.
guardTracedRows((promise) => harness.guard(promise));

beforeAll(async () => {
  if (ready) harness = await startHandshake();
}, 60_000);

afterAll(async () => {
  await harness?.stop();
  cleanup();
}, 30_000);

interface Computer {
  host: WebLinkHost;
  registry: FakeRegistry;
  store: MemoryPairStore;
  links: RtcLink[];
  shown: string[][];
}

async function computer(options: { confirm?: boolean; store?: MemoryPairStore; registry?: FakeRegistry; connect?: Connect; before?: (request: Request) => Promise<void>; rtc?: RtcEnvironment } = {}): Promise<Computer> {
  const registry = options.registry ?? (await FakeRegistry.create());
  const store = options.store ?? new MemoryPairStore();
  const links: RtcLink[] = [];
  const shown: string[][] = [];
  // Each computer at its own address: pairings count against the handshake's registration limit per address.
  const address = `198.51.100.${++addresses}`;
  const host = new WebLinkHost({
    client: new HandshakeClient({
      origin: harness.url,
      fetch: async (request) => {
        await options.before?.(request);
        const headers = new Headers(request.headers);
        headers.set("cf-connecting-ip", address);
        return fetch(new Request(request, { headers }));
      },
      ...(options.connect ? { connect: options.connect } : {}),
    }),
    webOrigin: "https://moss.test",
    inviteHandshake: harness.url,
    computerName: "Studio",
    rtc: options.rtc ?? rtc,
    store,
    registry,
    confirm: async ({ words }) => {
      shown.push(words);
      return { confirmed: options.confirm ?? true, card: "card-1" };
    },
    adopt: (link) => {
      // The core's side, played here: the `web` call list's bot.list, and live events as notifications.
      link.handle("bot.list", () => ({ bots: [{ id: "alpha", name: "Alpha", mainSession: "s_alpha" }] }));
      link.handle("session.send", (params) => {
        link.notify("event", { type: "user_message", sessionId: (params as { id: string }).id, text: (params as { message: { text: string } }).message.text });
        return { seq: 1 };
      });
      links.push(link);
    },
  });
  return { host, registry, store, links, shown };
}

function browser(store = new MemoryStore(), options: { connect?: Connect; fetch?: (request: Request) => Promise<Response> } = {}): Companion {
  return new Companion({ store, rtc, handshake: "https://handshake.invalid", allowedHandshakes: [harness.url], name: "Test browser", ...options });
}

/**
 * Waits until the SERVICE counts the paired computer offline. `host.stop()` closes this end's socket at once, but the
 * service goes on counting it online until it has handled the close, which on a loaded runner takes a moment: a page that
 * connects in that gap is told its computer is online, dials a socket that is gone, and the restart tests then fail by
 * the gap's length and not by anything they check. What they mean is a computer that is really away, so they wait for it.
 */
async function serviceSeesOffline(record: PairRecord, timeoutMs = 10_000): Promise<void> {
  const pair = new HandshakeClient({ origin: harness.url }).pair(record.pair, await signerFromKeyPair(record.signer));
  const end = Date.now() + timeoutMs;
  while ((await pair.get()).peer.online) {
    if (Date.now() > end) throw new Error(`the service still counts the environment online after ${timeoutMs} ms`);
    await Bun.sleep(20);
  }
}

/** Waits until the SERVICE has ended the pair: the environment cuts the browser off first and tells the service then. */
async function serviceEnded(record: PairRecord, timeoutMs = 10_000): Promise<void> {
  const pair = new HandshakeClient({ origin: harness.url }).pair(record.pair, await signerFromKeyPair(record.signer));
  const end = Date.now() + timeoutMs;
  while (await pair.get().then(() => true, (err: unknown) => { if (err instanceof HandshakeError && err.status === 410) return false; throw err; })) {
    if (Date.now() > end) throw new Error(`the service still keeps the pair after ${timeoutMs} ms`);
    await Bun.sleep(20);
  }
}

/** A browser whose socket reaches the service only after `ms`: slower than the computer's whole answer. */
const slowSocket =
  (ms: number): Connect =>
  async (url) => {
    await Bun.sleep(ms);
    return connectWebSocket(url);
  };

async function invite(c: Computer, code = "481516") {
  const url = await c.host.createInvite({ code, expiresAt: Date.now() + 10 * 60_000 });
  expect(url.startsWith("https://moss.test/#pair=")).toBe(true);
  return readInvite(new URL(url).hash)!;
}

async function pairUp(c: Computer, b = browser()): Promise<{ record: PairRecord; words: string[]; b: Companion }> {
  let words: string[] = [];
  const record = await b.pair(await invite(c), { onWords: (w) => (words = w) });
  return { record, words, b };
}

describe.skipIf(!ready)("the web companion", () => {
  tracedTest("a browser pairs once: both ends show the same four words, and the environment registers it", async () => {
    const c = await computer();
    await c.host.start();
    const { record, words } = await pairUp(c);
    expect(words).toHaveLength(4);
    expect(c.shown).toEqual([words]);
    expect(record.computerName).toBe("Studio");
    expect(c.registry.added).toHaveLength(1);
    expect(c.registry.added[0]!.device).toMatchObject({ id: record.device, name: "Test browser", kind: "browser", runsCore: false });
    expect(c.registry.added[0]!.proof).toEqual({ via: "code", card: "card-1" });
    // B's registry took it: the id matches the key, and it was added by code.
    expect(c.registry.list().find((d) => d.id === record.device)).toMatchObject({ kind: "browser", addedBy: "code" });
    expect((await c.store.list()).map((p) => p.pair)).toEqual([record.pair]);
    c.host.stop();
  }, 30_000);

  tracedTest("then connects over WebRTC: requests, notifications and streams both ways", async () => {
    const c = await computer();
    await c.host.start();
    const { record, b } = await pairUp(c);
    const connection = await b.connect(record);
    expect(await connection.link.request<unknown>("bot.list", {})).toEqual({ bots: [{ id: "alpha", name: "Alpha", mainSession: "s_alpha" }] });

    const events: unknown[] = [];
    connection.link.onNotify("event", (e) => events.push(e));
    await connection.link.request("session.send", { id: "s_alpha", message: { text: "hello from the web", clientMessageId: "m1" } });
    for (let i = 0; i < 100 && events.length === 0; i++) await Bun.sleep(10);
    expect(events).toEqual([{ type: "user_message", sessionId: "s_alpha", text: "hello from the web" }]);

    // A stream from the page: 1 MB in chunks, received whole on the computer.
    const computerLink = c.links.at(-1)!;
    const received = new Promise<number>((resolve) => {
      computerLink.onStream("upload", (stream) => {
        let total = 0;
        stream.onData((chunk) => (total += chunk.length));
        stream.onEnd(() => resolve(total));
      });
    });
    const upload = connection.link.openStream("upload", "files", { name: "notes.txt" });
    for (let i = 0; i < 16; i++) await upload.write(new Uint8Array(64 * 1024).fill(i));
    upload.end();
    expect(await received).toBe(16 * 64 * 1024);

    await expect(connection.link.request("nope", {})).rejects.toMatchObject({ code: "not_found" });
    connection.close();
    c.host.stop();
  }, 30_000);

  tracedTest("a refusal on the environment refuses the browser; nothing is kept", async () => {
    const c = await computer({ confirm: false });
    await c.host.start();
    const err = await pairUp(c).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PairingError);
    expect((err as PairingError).code).toBe("refused");
    expect(c.registry.added).toEqual([]);
    expect(await c.store.list()).toEqual([]);
    c.host.stop();
  }, 30_000);

  tracedTest("an invite works once; a wrong code is refused", async () => {
    const c = await computer();
    await c.host.start();
    const first = await invite(c);
    await browser().pair(first, { onWords: () => undefined });
    const again = await browser()
      .pair(first, { onWords: () => undefined, timeoutMs: 5000 })
      .catch((e: unknown) => e);
    expect(again).toBeInstanceOf(Error);

    const tampered = { ...(await invite(c)), code: "000000" };
    const wrong = await browser()
      .pair(tampered, { onWords: () => undefined })
      .catch((e: unknown) => e);
    expect((wrong as PairingError).code).toBe("code");
    c.host.stop();
  }, 30_000);

  tracedTest("a browser whose socket opens late still pairs: it asks only once its socket is open", async () => {
    // The computer confirms at once and ends the invite right after `paired`. Had the request gone out before the
    // socket was open, the answers would wait in the invite's inbox, which its end deletes: a "refused" pairing.
    const c = await computer();
    await c.host.start();
    const record = await browser(new MemoryStore(), { connect: slowSocket(400) }).pair(await invite(c), { onWords: () => undefined });
    expect(record.computerName).toBe("Studio");
    expect(c.registry.added).toHaveLength(1);
    const wrong = await browser(new MemoryStore(), { connect: slowSocket(400) })
      .pair({ ...(await invite(c)), code: "000000" }, { onWords: () => undefined })
      .catch((e: unknown) => e);
    expect((wrong as PairingError).code).toBe("code");
    c.host.stop();
  }, 30_000);

  tracedTest("a restarted environment answers the browsers it already paired", async () => {
    const store = new MemoryPairStore();
    const first = await computer({ store });
    await first.host.start();
    const { record, b } = await pairUp(first);
    first.host.stop();
    await serviceSeesOffline(record);
    const second = await computer({ store, registry: first.registry });
    await second.host.start();
    const connection = await b.connect(record);
    expect(await connection.link.request<unknown>("bot.list", {})).toMatchObject({ bots: [{ id: "alpha" }] });
    connection.close();
    second.host.stop();
  }, 30_000);

  tracedTest("an environment that restarts slowly is dialled only once it is online, so no signal waits in its inbox", async () => {
    // The browser's socket is open long before the restarted computer's. Signals sent before then would wait in the
    // computer's inbox, which keeps the newest 16: an offer with many ICE candidates behind it could be lost.
    const store = new MemoryPairStore();
    const first = await computer({ store });
    await first.host.start();
    const sent: number[] = [];
    const b = browser(new MemoryStore(), {
      fetch: (request) => {
        if (request.method === "POST" && new URL(request.url).pathname.endsWith("/messages")) sent.push(Date.now());
        return fetch(request);
      },
    });
    const record = await b.pair(await invite(first), { onWords: () => undefined });
    first.host.stop();
    await serviceSeesOffline(record);
    sent.length = 0;
    // The earliest the service can see the computer online: when its socket starts connecting. The service marks it
    // present on accepting the upgrade, which can be before this side's connect resolves, so the time is taken before
    // the connect, never after (a signal may be sent a moment before the client hears its socket opened).
    let computerUp = Infinity;
    const second = await computer({
      store,
      registry: first.registry,
      connect: async (url) => {
        await Bun.sleep(1500);
        computerUp = Math.min(computerUp, Date.now());
        return connectWebSocket(url);
      },
    });
    await second.host.start();
    const connection = await b.connect(record);
    expect(await connection.link.request<unknown>("bot.list", {})).toMatchObject({ bots: [{ id: "alpha" }] });
    expect(sent.length).toBeGreaterThan(0);
    expect(Math.min(...sent)).toBeGreaterThanOrEqual(computerUp);
    connection.close();
    second.host.stop();
  }, 30_000);

  tracedTest("revoking the browser cuts it off at once, before the handshake has answered", async () => {
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const asked: string[] = [];
    const c = await computer({ before: async (request) => { if (request.method === "DELETE") { asked.push(new URL(request.url).pathname); await answered; } } });
    await c.host.start();
    const { record, b } = await pairUp(c);
    const connection = await b.connect(record);
    const closed = new Promise((resolve) => connection.link.onClose(resolve));
    await c.registry.revoke(record.device);
    await closed;
    for (let i = 0; i < 100 && (await c.store.list()).length > 0; i++) await Bun.sleep(10);
    expect([await c.store.list(), c.host.links().size]).toEqual([[], 0]);
    // The handshake hears of it too, once it answers.
    answer();
    await serviceEnded(record);
    expect(asked).toContain(`/v1/pairs/${record.pair}`);
    connection.close();
    c.host.stop();
  }, 30_000);

  tracedTest("a browser revoked while it is connecting never comes in", async () => {
    let connected: () => void = () => undefined;
    const c = await computer({
      rtc: { ...rtc, createPeerConnection: (config) => {
        const pc = rtc.createPeerConnection(config);
        // The two ends have met, and the environment hasn't taken the link yet: its first channel is there, or the connection says so.
        // (Both channels can come before the connection's own word; the link is whole with the second.)
        (pc as unknown as EventTarget).addEventListener("datachannel", () => connected());
        (pc as unknown as EventTarget).addEventListener("connectionstatechange", () => { if (pc.connectionState === "connected") connected(); });
        return pc;
      } },
    });
    await c.host.start();
    const { record, b } = await pairUp(c);
    connected = () => void c.host.revoke(record.device);
    const connecting = b.connect(record).then((connection) => new Promise<string>((resolve) => connection.link.onClose(() => resolve("closed"))), () => "refused");
    expect(["closed", "refused"]).toContain(await connecting);
    expect([c.links.length, c.host.links().size, await c.store.list()]).toEqual([0, 0, []]);
    c.host.stop();
  }, 30_000);

  tracedTest("a browser revoked while its pairing is being finished is not kept", async () => {
    const box: { c?: Computer } = {};
    // The registry has the browser, and the environment still tells it so over the handshake.
    const c = (box.c = await computer({ before: async (request) => {
      const added = box.c?.registry.added[0];
      if (added !== undefined && request.method === "POST" && request.url.endsWith("/messages")) await box.c!.registry.revoke(added.device.id);
    } }));
    await c.host.start();
    const { record, b } = await pairUp(c);
    await serviceEnded(record);
    expect(await c.store.list()).toEqual([]);
    await expect(b.connect(record, { timeoutMs: 3000 })).rejects.toBeInstanceOf(PairingError);
    c.host.stop();
  }, 30_000);

  tracedTest("revoking the browser ends its pairing on both ends", async () => {
    const c = await computer();
    await c.host.start();
    const { record, b } = await pairUp(c);
    const connection = await b.connect(record);
    const closed = new Promise((resolve) => connection.link.onClose(resolve));
    await c.registry.revoke(record.device);
    await closed;
    for (let i = 0; i < 100 && (await c.store.list()).length > 0; i++) await Bun.sleep(10);
    expect(await c.store.list()).toEqual([]);
    await serviceEnded(record);
    await expect(b.connect(record, { timeoutMs: 3000 })).rejects.toBeInstanceOf(PairingError);
    connection.close();
    c.host.stop();
  }, 30_000);

  tracedTest("forgetting on the page ends the pairing on the environment", async () => {
    const c = await computer();
    await c.host.start();
    const other = await pairUp(c);
    await other.b.forget(other.record);
    for (let i = 0; i < 200 && (await c.store.list()).length > 0; i++) await Bun.sleep(10);
    expect(await c.store.list()).toEqual([]);
    expect(await other.b.paired()).toEqual([]);
    c.host.stop();
  }, 30_000);

  tracedTest("the host half fills the companions entry: the pairing screen's link, through lane B's confirm card", async () => {
    const host = await import("../host/index");
    const registry = await FakeRegistry.create();
    await host.start({
      plugin: { id: "moss/companion-web", namespace: "moss", version: "0.0.0", computer: "Studio" } as never,
      settings: { get: async <T>(key: string) => (key === "handshakeOrigin" ? harness.url : "https://moss.test") as T, watch: () => () => {}, set: async () => {} },
      confirm: async () => true,
      registry,
      adoptLink: () => undefined,
      pairs: new MemoryPairStore(),
    });
    const { url, qr } = await host.companion.pairing({ code: "161803", expiresAt: Date.now() + 60_000 });
    expect(qr).toBe(url);
    const read = readInvite(new URL(url).hash)!;
    expect(url.startsWith("https://moss.test/#pair=")).toBe(true);
    expect(read).toMatchObject({ code: "161803", name: "Studio", handshake: harness.url });
    host.stop();
    await expect(host.companion.pairing({ code: "1", expiresAt: Date.now() + 1000 })).rejects.toThrow("not running");
  }, 30_000);
});
