// End to end over real sockets: this plugin's client, in Bun as the plugin host runs it, against the
// forwarder Worker on wrangler's local runtime (workerd), started by services/forwarder/test/node/serve.mjs.
// Every key is made here for the run, in memory. The only network is 127.0.0.1.
//
// It needs services/forwarder's dependencies installed (npm install there); without them it is skipped.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, rmdirSync } from "node:fs";
import { join } from "node:path";

import { watchWorkerChild } from "@waifucave/moss-service-shared/testing/worker-child";
import { type Clock, ForwarderClient, type ClientState, type Delivery } from "../src/client";
import { memoryKeys, type ForwarderKeys } from "../src/keys";
import { b64u, fromUtf8, utf8 } from "../src/wire/bytes";
import { PING, PONG } from "../src/wire/protocol";
import { FakeClock } from "./fakes";

const serviceDir = join(import.meta.dir, "../../../../../services/forwarder");
const ready = existsSync(join(serviceDir, "node_modules/wrangler/package.json"));
const stateDir = join(serviceDir, ".wrangler");
const stateDirExisted = existsSync(stateDir);
const node = Bun.which("node");

interface Harness {
  url: string;
  command(op: Record<string, unknown>): Promise<{ ok: boolean; error?: string }>;
  stop(): Promise<void>;
  guard<T>(promise: Promise<T>): Promise<T>;
  failure(): Error | null;
}

let harness: Harness;
let signingKey: CryptoKey;
const issuer = "https://accounts.e2e.test";

async function startHarness(jwks: string): Promise<Harness> {
  const secret = () => b64u(crypto.getRandomValues(new Uint8Array(32)));
  const child = Bun.spawn([node!, join(serviceDir, "test/node/serve.mjs")], {
    cwd: serviceDir,
    env: {
      ...process.env,
      CLOUDFLARE_CF_FETCH_ENABLED: "false",
      WRANGLER_SEND_METRICS: "false",
      FORWARDER_E2E: JSON.stringify({ jwks, issuer, tagKeys: JSON.stringify({ "1": secret() }), accountIdKey: secret(), ticketSecret: secret() }),
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  // Both streams are read to their end, always (the stdout pipe used to be read only when a command answered, so
  // everything wrangler and workerd wrote to it between commands was lost), and when the child ends on its own
  // the watcher says so at once — its code or signal, how long it lived, its last lines — and fails every
  // `guard()`ed promise with that reason. See services/shared/testing/worker-child.ts.
  const watch = watchWorkerChild(child, { label: "forwarder" });
  let url: string;
  try {
    ({ url } = JSON.parse(await watch.nextLine()) as { url: string });
  } catch (err) {
    if (!watch.failure()) watch.report(`the start failed: ${err instanceof Error ? err.message : String(err)}`);
    await watch.stop();
    throw err;
  }
  return {
    url,
    async command(op) {
      return watch.guard(
        (async () => {
          child.stdin.write(`${JSON.stringify(op)}\n`);
          await child.stdin.flush();
          return JSON.parse(await watch.nextLine()) as { ok: boolean; error?: string };
        })(),
      );
    },
    stop: () => watch.stop(),
    guard: (promise) => watch.guard(promise),
    failure: () => watch.failure(),
  };
}

async function token(account: string, device: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64u(utf8(JSON.stringify({ alg: "ES256", kid: "e2e", typ: "JWT" })));
  const claims = b64u(utf8(JSON.stringify({ iss: issuer, aud: "hooks.waifucave.com", sub: account, dev: device, iat: now, exp: now + 300 })));
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signingKey, utf8(`${header}.${claims}`));
  return `${header}.${claims}.${b64u(new Uint8Array(signature))}`;
}

/** `clock`: the client's time is the row's to move, with the product's own keep-alives; without one it is the machine's, with short ones. */
function computer(account: string, device: string, keys: Promise<ForwarderKeys>, clock?: Clock) {
  const deliveries: Delivery[] = [];
  const states: ClientState[] = [];
  let answered = 0;
  // What a failed row says: the states, what the client logged (why it dropped a connection), its keep-alives' slowest answer, and how long this process stood still.
  const from = performance.now(), said: string[] = [];
  const say = (what: string) => void said.push(`${Math.round(performance.now() - from)} ms ${what}`);
  const waiting: number[] = [];
  let slowest = 0, still = 0, ticked = performance.now();
  const ticks = setInterval(() => { const now = performance.now(); still = Math.max(still, now - ticked - 50); ticked = now; }, 50);
  ticks.unref();
  const story = () => [...said, `slowest keep-alive answer ${Math.round(slowest)} ms, ${waiting.length} not answered${waiting.length === 0 ? "" : ` (the oldest for ${Math.round(performance.now() - waiting[0]!)} ms)`}, this process stood still for ${Math.round(still)} ms at most`].join("\n  ");
  const client = new ForwarderClient({
    // The client's own kind of socket, its answered keep-alives counted.
    connect: (url) => {
      const socket = new WebSocket(url);
      const send = socket.send.bind(socket);
      if (waiting.length > 0) say(`(on the connection before, ${waiting.length} keep-alives got no answer, the first for ${Math.round(performance.now() - waiting[0]!)} ms)`);
      waiting.length = 0;
      socket.send = (data) => { if (data === PING) waiting.push(performance.now()); send(data); };
      socket.addEventListener("message", (event) => {
        if (event.data !== PONG) return;
        answered++;
        slowest = Math.max(slowest, performance.now() - (waiting.shift() ?? performance.now()));
      });
      return socket;
    },
    onState: (state) => { states.push(state); say(state); },
    log: (level, message) => say(`${level}: ${message}`),
    origin: harness.url,
    fetch: async (url, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set("authorization", `Bearer ${await token(account, device)}`);
      return fetch(url, { ...init, headers });
    },
    // The core's key store, in memory: the same promise for one computer across its restarts.
    keys: { publicKey: async () => (await keys).publicKey(), open: async (input) => (await keys).open(input) },
    onDelivery: (d) => deliveries.push(d),
    ...(clock === undefined ? { pingIntervalMs: 100, pongTimeoutMs: 2_000 } : { clock }),
  });
  return { client, deliveries, states, answered: () => answered, story };
}

/**
 * Waits for `predicate`, for `ms` of the time in which the Worker answers: beside the wait it is asked one ordinary request after the other, and a look
 * counts only when one was answered since the last. The local runtime stands still for seconds now and then (3.4 s seen for such a request, on an idle
 * Windows runner); that is the machine's, while something that stays away though the Worker answers is what a row is about. The row's own limit bounds it all.
 */
async function until(predicate: () => boolean | Promise<boolean>, what: string | (() => string), ms = 10_000): Promise<void> {
  let answers = 0, seen = 0, slowest = 0, waiting = true;
  const asking = (async () => {
    while (waiting) {
      const at = performance.now();
      await (await fetch(`${harness.url}/`)).text();
      slowest = Math.max(slowest, performance.now() - at);
      answers++;
      await Bun.sleep(20);
    }
  })();
  // A Worker that is gone fails the row through the harness's guard.
  asking.catch(() => {});
  try {
    for (let left = ms; !(await predicate()); await Bun.sleep(20)) {
      if (answers > seen) left -= 20;
      seen = answers;
      if (left <= 0) throw new Error(`timed out waiting for ${typeof what === "string" ? what : what()}\n  (the Worker answered ${answers} ordinary requests meanwhile, the slowest in ${Math.round(slowest)} ms)`);
    }
  } finally { waiting = false; }
}

/** Waits until the service holds nothing of `client`'s routines any more: it deletes a webhook when the acknowledgement reaches it. */
async function nothingHeld(client: ForwarderClient): Promise<void> {
  await until(async () => (await client.listRoutines()).every((r) => r.held === 0), "the acknowledged webhooks' deletion");
}

function hook(url: string, key: string, body: string | Uint8Array<ArrayBuffer>): Promise<Response> {
  return fetch(url, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "text/plain" }, body });
}

const key = () => b64u(crypto.getRandomValues(new Uint8Array(32)));

/** A row, guarded by the harness: a Worker that ends mid-row fails the row at once with why, not at its timeout. */
function row(name: string, body: () => Promise<void>, timeoutMs?: number): void {
  test(name, async () => {
    await harness.guard(body());
  }, timeoutMs);
}

describe.skipIf(!ready || !node)("end to end against wrangler's local runtime", () => {
  beforeAll(async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    signingKey = pair.privateKey;
    const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    harness = await startHarness(JSON.stringify({ keys: [{ ...publicJwk, kid: "e2e", alg: "ES256", use: "sig" }] }));
  }, 120_000);

  // `harness.stop()` ends the harness's stdin and waits for wrangler to shut down on its own, for up to 10 s before it kills it (see `stop`). Bun's default hook bound is 5 s, which a loaded
  // three-core runner can pass while the Worker's runtime closes: the hook is bounded to cover that wait and the kill after it, not to wait longer than the harness does.
  afterAll(async () => {
    await harness?.stop();
    // wrangler leaves an empty .wrangler/tmp behind; remove what this run made, only if it is empty.
    if (!stateDirExisted) {
      for (const dir of [join(stateDir, "tmp"), stateDir]) {
        try {
          rmdirSync(dir);
        } catch {
          // Not empty, or already gone.
        }
      }
    }
  }, 30_000);

  row("a webhook posted to the Worker reaches the environment's socket, opened, and is deleted once taken", async () => {
    const clock = new FakeClock();
    const { client, deliveries, states, answered, story } = computer("e2e-account-1", "laptop", memoryKeys(), clock);
    await client.start();
    await clock.advance(0);
    await until(() => client.state === "open", "the connection");
    const routineKey = key();
    const { url } = await client.registerRoutine("on-push", routineKey);
    expect(url.startsWith(`${harness.url}/`)).toBe(true);
    expect((await hook(url, routineKey, "over real sockets")).status).toBe(202);
    await until(() => deliveries.length === 1, "the delivery");
    expect(fromUtf8(deliveries[0]!.request.body)).toBe("over real sockets");
    deliveries[0]!.ack();
    // Several keep-alives over the real socket, each answered by the auto-response, on the one connection made at the start. The client's time goes on
    // only once an answer is there, from one keep-alive to the next (30 s, three times the wait for an answer), so how fast the machine is doesn't
    // matter; an answer that doesn't come is said by `until`.
    for (let i = 1; i <= 4; i++) {
      await clock.advance(30_000);
      await until(() => answered() >= i, () => `the answer to keep-alive ${i}\n  ${story()}`);
      expect(answered()).toBe(i);
    }
    if (states.filter((s) => s === "open").length !== 1 || client.state !== "open") throw new Error(`the connection didn't last:\n  ${story()}`);
    await nothingHeld(client);
    const routines = await client.listRoutines();
    expect(routines).toEqual([{ id: "on-push", device: "laptop", held: 0, allowGet: false }]);
    await client.stop();
  }, 30_000);

  row("holds webhooks while the environment is away, and hands them over when it reconnects", async () => {
    const keys = memoryKeys();
    const first = computer("e2e-account-2", "desktop", keys);
    await first.client.start();
    await until(() => first.client.state === "open", "the connection");
    const routineKey = key();
    const { url } = await first.client.registerRoutine("nightly", routineKey);
    await first.client.stop();
    for (const body of ["one", "two", "three"]) expect((await hook(url, routineKey, body)).status).toBe(202);

    const again = computer("e2e-account-2", "desktop", keys);
    await again.client.start();
    await until(() => again.deliveries.length === 3, "the held webhooks");
    expect(again.deliveries.map((d) => fromUtf8(d.request.body))).toEqual(["one", "two", "three"]);
    for (const d of again.deliveries) d.ack();
    await nothingHeld(again.client);
    expect(await again.client.listRoutines()).toEqual([{ id: "nightly", device: "desktop", held: 0, allowGet: false }]);
    await again.client.stop();
  }, 30_000);

  row("delivers through a socket that stayed open while the Durable Object was evicted", async () => {
    const { client, deliveries } = computer("e2e-account-3", "pc", memoryKeys());
    await client.start();
    await until(() => client.state === "open", "the connection");
    const routineKey = key();
    const { url } = await client.registerRoutine("woken", routineKey);
    expect(await harness.command({ op: "evict", tag: client.tag })).toEqual({ ok: true });
    expect((await hook(url, routineKey, "after eviction")).status).toBe(202);
    await until(() => deliveries.length === 1, "the delivery after eviction");
    expect(fromUtf8(deliveries[0]!.request.body)).toBe("after eviction");
    deliveries[0]!.ack();
    await client.stop();
  }, 30_000);

  row("reconnects after eviction closes its socket, and the webhook waits for it", async () => {
    const { client, deliveries } = computer("e2e-account-4", "pc", memoryKeys());
    await client.start();
    await until(() => client.state === "open", "the connection");
    const routineKey = key();
    const { url } = await client.registerRoutine("reconnecting", routineKey);
    expect(await harness.command({ op: "evict", tag: client.tag, webSockets: "close" })).toEqual({ ok: true });
    expect((await hook(url, routineKey, "while reconnecting")).status).toBe(202);
    await until(() => deliveries.length === 1, "the delivery after reconnecting", 15_000);
    expect(fromUtf8(deliveries[0]!.request.body)).toBe("while reconnecting");
    await client.stop();
  }, 30_000);

  row("a webhook at the production cap (1 MiB) reaches the environment, with two environments on the account", async () => {
    const laptop = computer("e2e-account-5", "laptop", memoryKeys());
    const desktop = computer("e2e-account-5", "desktop", memoryKeys());
    await laptop.client.start();
    await desktop.client.start();
    await until(() => laptop.client.state === "open" && desktop.client.state === "open", "both connections");
    const routineKey = key();
    const { url } = await laptop.client.registerRoutine("big", routineKey);
    const body = crypto.getRandomValues(new Uint8Array(64 * 1024));
    const mib = new Uint8Array(1024 * 1024);
    for (let i = 0; i < 16; i++) mib.set(body, i * body.length);
    expect((await hook(url, routineKey, mib)).status).toBe(202);
    await until(() => laptop.deliveries.length === 1, "the 1 MiB delivery", 20_000);
    expect(laptop.deliveries[0]!.request.body.length).toBe(mib.length);
    expect(b64u(laptop.deliveries[0]!.request.body.subarray(0, 64))).toBe(b64u(mib.subarray(0, 64)));
    expect(desktop.deliveries).toHaveLength(0);
    laptop.deliveries[0]!.ack();
    const over = new Uint8Array(1024 * 1024 + 1);
    expect((await hook(url, routineKey, over)).status).toBe(413);
    await laptop.client.stop();
    await desktop.client.stop();
  }, 60_000);
});
