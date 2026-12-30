// A plugin's net.socket over a REAL plugin-host process (socket-wire.ts): the plugin's code in a worker holds what looks
// like the SDK's keyed socket; the daemon's real one (B's gate, the model plugins' handler, `createKeyedSocket`) talks to
// a WebSocket server of the test's on loopback, which the test's connection stands in for `voice.example.test` (TLS and
// the pinned address left out: pinned-fetch.test.ts has the address rule).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultWsConnect } from "@waifucave/clover-provider-runtime";
import type { Caller } from "@waifucave/moss-protocol";
import { catalogPointDecl } from "../../../../plugin-sdk/src/catalogs/index";
import { SystemClock } from "../../clock/system-clock";
import { FakePluginRegistry } from "../../contracts/fakes/plugin-registry";
import { guardApiRouter } from "../../contracts/plugin-host";
import { modelPluginApiHandlers } from "../../runtime-sdk/model-plugins/plugin-api";
import { createApiRouter } from "../api/router";
import { CorePluginHost, type HostedRecord } from "../core-host";
import { pluginNetworkAllowed } from "../daemon-host";
import { HOST_PROCESS_ENTRY, spawnHostProcess } from "../launch";
import type { RpcPeer } from "../link";

const USER: Caller = { kind: "user", client: "app" };
const KEY = "sk-netsocket-0123456789abcdef";
const BASE = "wss://voice.example.test";

const HOST_JS = `
const failure = (e) => ({ code: e?.code, message: String(e?.message ?? e) });
const text = (b) => new TextDecoder().decode(b);
let kept;
const watch = (s) => { const got = []; let closed; s.onmessage = (t) => got.push(t); s.onbytes = (b) => got.push(["bytes", b.length, text(b.slice(0, 60))]); const end = new Promise((r) => (s.onclose = (i) => { closed = { ...i, error: i.error && failure(i.error) }; r(closed); })); return { s, got, end }; };
const until = async (fn) => { for (let i = 0; i < 400 && !fn(); i++) await new Promise((r) => setTimeout(r, 10)); };
export async function open(a, ctx) { try { const s = await ctx.api.net.socket(a.url, a.init ?? {}, a.options ?? {}); s.close(); return { protocol: s.protocol, bytes: typeof s.sendBytes }; } catch (e) { return failure(e); } }
export async function talk(a, ctx) {
  const s = await ctx.api.net.socket(a.url, { protocols: ["live.v1"] }, { bytes: true });
  const w = watch(s);
  const sent = [s.send("hello"), s.sendBytes(new Uint8Array([104, 105])), s.sendBytes(new Uint8Array(1024 * 1024 + 1))];
  await until(() => w.got.length >= 3);
  s.close(4001, "done");
  return { protocol: s.protocol, sent, got: w.got, end: await w.end, after: s.send("late") };
}
export async function much(a, ctx) {
  const s = await ctx.api.net.socket(a.url, {}, { bytes: true });
  let got = 0, last = -1, inOrder = true;
  s.onbytes = (b) => { got += b.length; inOrder &&= b[0] === (last + 1) % 256; last = b[0]; };
  const end = new Promise((r) => (s.onclose = r));
  for (let i = 0; i < a.n; i++) s.sendBytes(new Uint8Array(a.size).fill(i % 256));
  const waiting = s.waiting;
  await until(() => got === a.n * a.size);
  s.close();
  await end;
  return { got, inOrder, waited: waiting > 256 * 1024, left: s.waiting };
}
export async function several(a, ctx) {
  const all = []; const out = [];
  for (let i = 0; i < 5; i++) try { all.push(await ctx.api.net.socket(a.url)); out.push("open"); } catch (e) { out.push(failure(e)); }
  const ends = all.map((s) => new Promise((r) => (s.onclose = r)));
  for (const s of all) s.close();
  await Promise.all(ends);
  const again = await ctx.api.net.socket(a.url); again.close();
  return out;
}
export async function long(a, ctx) {
  const s = await ctx.api.net.socket(a.url);
  const w = watch(s);
  const text = '"\\\\"\\u65e5'.repeat(a.n);
  const sent = [s.send(text), s.send("x".repeat(16 * 1024 * 1024 + 1))];
  await until(() => w.got.length > 0);
  s.close();
  return { sent, bytes: new TextEncoder().encode(text).length, same: w.got[0] === text };
}
export async function many(a, ctx) {
  const all = await Promise.all(Array.from({ length: a.n }, () => ctx.api.net.socket(a.url)));
  const last = await ctx.api.net.socket(a.url).then(() => "open", (e) => ({ status: e.status, message: e.message }));
  const text = "y".repeat(15 * 1024 * 1024);
  const taken = all.slice(0, 6).map((s) => s.send(text));
  for (const s of all) s.close();
  return { last, taken };
}
export async function brief(a, ctx) { const w = watch(await ctx.api.net.socket(a.url, {}, { bytes: true })); const end = await w.end; return { got: w.got, end }; }
export async function keep(a, ctx) { kept = watch(await ctx.api.net.socket(a.url)); return "open"; }
export async function later(a) { const n = kept.got.length; kept.s.send(a.text); await until(() => kept.got.length > n); return kept.got.slice(n); }
export async function ended() { return await kept.end; }
export async function viaCall(a, ctx) { return "socket" in ctx.api.net; }
`;

const temps: string[] = [];
const seen: { path: string; auth: string | null }[] = [];
const server = { open: 0, port: 0, stop: () => {} };

beforeAll(() => {
  const s = Bun.serve<{ path: string }>({
    hostname: "127.0.0.1", port: 0,
    fetch(req, srv) {
      const path = new URL(req.url).pathname;
      seen.push({ path, auth: req.headers.get("authorization") });
      if (path === "/no") return new Response(`no: ${req.headers.get("authorization")}`, { status: 403, headers: { "x-why": "secret detail" } });
      if (path === "/away") return new Response(null, { status: 302, headers: { location: "https://other.example.test/" } });
      return srv.upgrade(req, { data: { path }, headers: path === "/talk" ? { "sec-websocket-protocol": "live.v1" } : {} }) ? undefined : new Response("?", { status: 400 });
    },
    websocket: {
      maxPayloadLength: 32 * 1024 * 1024,
      open(ws) { server.open++; if (ws.data.path === "/brief") { ws.send("one"); ws.send(new Uint8Array([104, 105])); ws.close(4002, "bye"); } if (ws.data.path === "/talk") ws.send(`your key is ${KEY}`); },
      message(ws, m) { ws.send(m); },
      close() { server.open--; },
    },
  });
  server.port = s.port!;
  server.stop = () => void s.stop(true);
});
afterAll(() => { server.stop(); for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world(capabilities: string[], userEndpoint?: string, models?: true) {
  const folder = mkdtempSync(join(tmpdir(), "moss-netsocket-"));
  temps.push(folder);
  mkdirSync(join(folder, "host"));
  writeFileSync(join(folder, "host", "index.js"), HOST_JS);
  writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module" }));
  const child = { manifest: 1, name: "Talker", capabilities, auth: [{ method: "api-key", secret: "api-key" }], host: { entry: "host/index.js", runtime: "bun" }, ...(models ? { contributes: { models: [{ provider: "talker" }] } } : {}) };
  const registry = new FakePluginRegistry({
    catalog: catalogPointDecl,
    plugins: [{ id: "moss", manifest: { manifest: 1, id: "moss", name: "MOSS" } as never, source: "bundled" }, { id: "moss/talker", manifest: child as never, source: "bundled" }],
  });
  const handlers = modelPluginApiHandlers({
    registry, secret: async () => undefined,
    tokens: () => ({ current: async () => ({ value: KEY, generation: 1 }), newer: async () => null }),
    socketConnect: (_host, _port, options) => defaultWsConnect("127.0.0.1", server.port, { ...options, tls: false }),
    ...(userEndpoint !== undefined ? { userEndpoint: () => userEndpoint } : {}),
  });
  const router = guardApiRouter(createApiRouter({ registry, handlers: [handlers], allowNetwork: pluginNetworkAllowed, ...(userEndpoint !== undefined ? { userEndpoint: () => userEndpoint } : {}) }), (id) => {
    const r = registry.get(id);
    return r === undefined ? undefined : { id: r.id, source: r.source };
  });
  const record: HostedRecord = { id: "moss/talker", source: "bundled", folder, entry: "host/index.js", dataFolder: join(folder, "data"), ...(models ? { models } : {}) };
  const wire: string[] = [];
  let link: { peer: RpcPeer; kill(): void } | undefined;
  const host = new CorePluginHost({
    clock: new SystemClock(), computer: "Studio", record: (id) => (id === record.id ? record : undefined),
    connect: () => {
      if (link === undefined || link.peer.closed) {
        const p = (link = spawnHostProcess({ cmd: [process.execPath, HOST_PROCESS_ENTRY], env: { ...(process.env as Record<string, string>), MOSS_COMPUTER: "Studio" }, onOutput: (l) => void wire.push(l) }));
        // What the daemon tells the process, for the key's sake.
        const { request, notify } = { request: p.peer.request.bind(p.peer), notify: p.peer.notify.bind(p.peer) };
        const note = (v: unknown) => void wire.push(JSON.stringify(v, (_k, x) => (x instanceof Uint8Array ? Buffer.from(x).toString("latin1") : x)) ?? "");
        Object.assign(p.peer, { request: (m: string, x: unknown) => (note(x), request(m, x)), notify: (m: string, x: unknown) => (note(x), notify(m, x)) });
      }
      return link!.peer;
    },
    log: (_id, lines) => void wire.push(...lines),
  });
  host.serveApi(router);
  const call = <T>(handler: string, args: unknown = {}) => host.invoke<T>({ pluginId: "moss/talker", handler, args, caller: USER, timeoutMs: 60_000 });
  /** The plugin's hosts, changed. */
  const named = (hosts: string[]) => registry.put({ id: "moss/talker", manifest: { ...child, capabilities: hosts } as never, source: "bundled" });
  return { host, registry, named, call, wire, end: () => link?.kill() };
}

const closedAll = async () => { for (let i = 0; i < 200 && server.open > 0; i++) await Bun.sleep(10); return server.open; };

describe("a plugin's net.socket", () => {
  test("texts and bytes go both ways, the core adds the key, and the plugin gets it in nothing", async () => {
    const w = world(["network:voice.example.test"]);
    try {
      const r = await w.call<Record<string, unknown>>("talk", { url: `${BASE}/talk` });
      expect(r).toEqual({
        protocol: "live.v1", sent: [true, true, false], got: [`your key is ${"*".repeat(KEY.length)}`, "hello", ["bytes", 2, "hi"]],
        end: { code: 4001, reason: "done" }, after: false,
      });
      expect(seen.at(-1)).toEqual({ path: "/talk", auth: `Bearer ${KEY}` });
      expect(w.wire.join("\n")).not.toContain(KEY);
      expect(await w.call<boolean>("viaCall")).toBe(true);
    } finally { w.end(); }
  }, 60_000);

  test("only wss to the hosts its OK names; a refusal says its number alone, and a redirect isn't followed", async () => {
    const w = world(["network:voice.example.test", "network:public"]);
    const seenBefore = seen.length;
    try {
      const open = (url: string, more = {}) => w.call<{ code?: string; message?: string }>("open", { url, ...more });
      expect((await open("wss://other.example.test/x"))).toMatchObject({ code: "host_not_declared" });
      expect((await open("ws://voice.example.test/x"))).toMatchObject({ code: "invalid" });
      expect((await open("wss://voice.example.test:8443/x")).code).toMatch(/refused|host_not_declared/);
      expect((await open(`${BASE}/x`, { init: { headers: { authorization: "mine" } } }))).toMatchObject({ code: "credential_header" });
      expect((await open(`${BASE}/x`, { options: { auth: "waifucave" } }))).toMatchObject({ code: "unknown_auth" });
      expect(seen.length).toBe(seenBefore);
      const no = await open(`${BASE}/no`);
      expect(no).toMatchObject({ code: "refused" });
      expect(no.message).toContain("403");
      expect(no.message).not.toContain("secret detail");
      expect((await open(`${BASE}/away`))).toMatchObject({ code: "redirect_refused" });
      expect(await open(`${BASE}/x`)).toEqual({ protocol: "", bytes: "undefined" } as never);
    } finally { w.end(); }
  }, 60_000);

  test("a provider the person pointed at an address of their own: its key goes nowhere else", async () => {
    const w = world(["network:voice.example.test"], "https://mine.example.test");
    try {
      const r = await w.call<{ code: string; message: string }>("open", { url: `${BASE}/x` });
      expect(r.code).toBe("refused");
      expect(r.message).toContain("https://mine.example.test");
    } finally { w.end(); }
  }, 60_000);

  test("a provider the person pointed at an address of their own: a socket to that address has its key", async () => {
    const w = world(["network:voice.example.test"], "https://mine.example.test:8443");
    try {
      expect(await w.call<unknown>("open", { url: "wss://mine.example.test:8443/x" })).toEqual({ protocol: "", bytes: "undefined" });
      expect(seen.at(-1)).toEqual({ path: "/x", auth: `Bearer ${KEY}` });
      expect(await w.call<unknown>("open", { url: "wss://mine.example.test/x" })).toMatchObject({ code: "refused" });
    } finally { w.end(); }
  }, 60_000);

  test("more than the window at once waits, and arrives whole and in order", async () => {
    const w = world(["network:voice.example.test"]);
    try {
      expect(await w.call<unknown>("much", { url: `${BASE}/x`, n: 300, size: 20_000 })).toEqual({ got: 6_000_000, inOrder: true, waited: true, left: 0 });
      expect(await w.call<unknown>("much", { url: `${BASE}/x`, n: 3, size: 1024 * 1024 })).toEqual({ got: 3 * 1024 * 1024, inOrder: true, waited: true, left: 0 });
    } finally { w.end(); }
  }, 60_000);

  test("a server that speaks and closes at once is heard to its last word", async () => {
    const w = world(["network:voice.example.test"]);
    try {
      expect(await w.call<unknown>("brief", { url: `${BASE}/brief` })).toEqual({ got: ["one", ["bytes", 2, "hi"]], end: { code: 4002, reason: "bye" } });
    } finally { w.end(); }
  }, 60_000);

  test("four at once; the fifth is refused, and one that closed makes room", async () => {
    const w = world(["network:voice.example.test"]);
    try {
      const r = await w.call<unknown[]>("several", { url: `${BASE}/x` });
      expect(r.slice(0, 4)).toEqual(["open", "open", "open", "open"]);
      expect(r[4]).toMatchObject({ code: "refused" });
      expect((r[4] as { message: string }).message).toContain("4 sockets open");
    } finally { w.end(); }
  }, 60_000);

  test("a model plugin's: a text of a whole request's length goes over and comes back as it was, and one longer isn't taken", async () => {
    const w = world(["network:voice.example.test"], undefined, true);
    try {
      const r = await w.call<{ sent: boolean[]; bytes: number; same: boolean }>("long", { url: `${BASE}/x`, n: 2_700_000 });
      expect(r).toMatchObject({ sent: [true, false], same: true });
      expect(r.bytes).toBeGreaterThan(15 * 1024 * 1024);
      expect(w.wire.join("\n")).not.toContain("dropped");
    } finally { w.end(); }
  }, 60_000);

  test("a model plugin's: 48 at once, the next refused as MOSS's own and no fault of the provider, and what they hold together has an end", async () => {
    const w = world(["network:voice.example.test"], undefined, true);
    try {
      const r = await w.call<{ last: { status: number; message: string }; taken: boolean[] }>("many", { url: `${BASE}/x`, n: 48 });
      expect(r.last).toEqual({ status: 403, message: expect.stringContaining("48 sockets open") });
      expect(r.taken).toEqual([true, true, true, true, false, false]);
    } finally { w.end(); }
  }, 60_000);

  test("it outlives the call it was opened in", async () => {
    const w = world(["network:voice.example.test"]);
    try {
      await w.call("keep", { url: `${BASE}/x` });
      expect(await w.call<string[]>("later", { text: "still here" })).toEqual(["still here"]);
      expect(await w.call<string[]>("later", { text: "and now" })).toEqual(["and now"]);
    } finally { w.end(); }
  }, 60_000);

  test("it closes when the plugin is turned off, when its host half stops, and when its OK no longer names the host", async () => {
    const w = world(["network:voice.example.test"]);
    try {
      await w.call("keep", { url: `${BASE}/x` });
      await w.registry.setEnabled("moss/talker", false);
      expect(await w.call<unknown>("ended")).toMatchObject({ code: 1008, error: { code: "refused" } });
      expect(await closedAll()).toBe(0);
      await w.registry.setEnabled("moss/talker", true);
      await w.call("keep", { url: `${BASE}/x` });
      expect(server.open).toBe(1);
      await w.host.stop("moss/talker", "the test");
      expect(await closedAll()).toBe(0);
      await w.host.restart("moss/talker");
      await w.call("keep", { url: `${BASE}/x` });
      expect(server.open).toBe(1);
      // An edit that takes the host off its list: the plugin runs on, without it.
      w.named([]);
      expect(await w.call<unknown>("ended")).toMatchObject({ code: 1008, error: { code: "refused" } });
      expect(await closedAll()).toBe(0);
    } finally { w.end(); }
  }, 60_000);
});
