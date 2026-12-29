// Two real engines pair with no account (spec §8.1, lane DV's row): each a `startDaemon` on a home of its own, over one in-memory
// network (a source run has no link sidecar, and nothing here leaves the process). The app of each reaches its engine's socket as
// the app does: A shows a code, B joins it. A approves its sealed card while B displays the comparison words.
// Then the device list on both sides, the
// removal's own card, and the relay choice kept across a restart.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOSS_PROTOCOL_VERSION, ConnWriter, encodeLine, LineDecoder, METHODS, PAIRING_NEW_KEY, programAnswerKeyStatement, type WritableSocket } from "@waifucave/moss-protocol";
import { catalogPointDecl } from "../../plugin-sdk/src/catalogs/index";
import { FileSecretStore } from "../src/auth/secret-store";
import { notifyingSecretStore, type NotifyingSecretStore } from "../src/sync/keys";
import { Drivers } from "../src/bots/tests/fixtures";
import { FakePluginRegistry } from "../src/contracts/fakes/plugin-registry";
import { startDaemon, type RunningDaemon } from "../src/daemon";
import { copiesOwed } from "../src/devices/new-key";
import { orderThere, placedOrders } from "../src/deletion/placed";
import { toBase64 } from "../src/identity/bytes";
import { generateEd25519 } from "../src/identity/keys";
import { MemoryNetwork } from "../src/links/memory-wire";
import { KeychainValues, memoryVault, MossSecretStore } from "../src/secrets/moss-secret-store";
import { storeHomeFor } from "../src/agent/paths";

setDefaultTimeout(90_000);

const running: RunningDaemon[] = [];
afterEach(async () => {
  for (const d of running.splice(0)) await d.stop();
});

/** A raw MOSS connection: requests by id, and every notification the daemon sends. */
async function rpc(path: string) {
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: Record<string, unknown>) => void>();
  const heard: Record<string, unknown>[] = [];
  let next = 1;
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) {
      for (const l of decoder.push(chunk)) {
        const m = JSON.parse(l) as Record<string, unknown>;
        if (typeof m["id"] === "number") { pending.get(m["id"])?.(m); pending.delete(m["id"]); } else heard.push(m);
      }
    },
    drain() { writer.onDrain(); },
  } });
  const writer = new ConnWriter(socket as unknown as WritableSocket);
  return {
    heard,
    request(method: string, params?: unknown): Promise<Record<string, unknown>> {
      const id = next++;
      writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
      return new Promise((r) => pending.set(id, r));
    },
    close() { socket.end(); },
  };
}


type Engine = { daemon: RunningDaemon; home: string; app: Awaited<ReturnType<typeof rpc>>; keys: NotifyingSecretStore };

async function engine(root: string, name: string, net: MemoryNetwork, agents: false | { defaultModel: () => string } = false, contractSecrets?: MossSecretStore): Promise<Engine> {
  const home = join(root, name);
  const keys = notifyingSecretStore(new FileSecretStore(join(home, "secrets.json")));
  const daemon = await startDaemon({
    home, secrets: keys, agentProvider: null, appPeer: "none", ...(contractSecrets === undefined ? {} : { contractSecrets }),
    links: {
      wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null,
      mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name, os: "macos" },
    },
    parts: {
      userHome: join(root, `${name}-user`),
      node: { terminals: { launch: () => ({ cmd: ["/bin/cat"], env: {} }) } },
      bots: { registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [] }), drivers: () => new Drivers().factory, defaultModel: () => ({ model: "winter-test/calls" }) },
      agents,
    },
  });
  running.push(daemon);
  await daemon.mossParts.ready;
  const app = await rpc(daemon.socketPath);
  const hello = await app.request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token: readFileSync(join(home, "run", "app.token"), "utf8"), clientName: "test-app", features: [] });
  expect(hello["error"]).toBeUndefined();
  expect((await app.request("events.subscribe", { areas: ["devices"] }))["error"]).toBeUndefined();
  return { daemon, home, app, keys };
}

const ok = async <T>(e: Engine, method: string, params?: unknown): Promise<T> => {
  const r = await e.app.request(method, params);
  if (r["error"] !== undefined) throw new Error(`${method}: ${JSON.stringify(r["error"])}`);
  return r["result"] as T;
};
const until = async (what: string, f: () => Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 400; i++) { if (await f()) return; await Bun.sleep(15); }
  throw new Error(`timed out: ${what}`);
};
const approve = async (e: Engine, card: string): Promise<void> => {
  const broker = e.daemon.mossParts.broker()!;
  await until("the card", async () => broker.cards().some((c) => c.id === card));
  const c = broker.cards().find((x) => x.id === card)!;
  expect(await broker.answer(c.id, { optionId: "approve", hash: c.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(c.id)!, input: "click", at: Date.now() } }, { role: "app" })).toBe("accepted");
};
type Devices = { devices: { id: string; name: string; isThis: boolean }[] };

test("two engines on two temp homes pair without an account, list each other, and the removal asks on its sealed card", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-dv-pair-")));
  const net = new MemoryNetwork();
  const a = await engine(root, "Studio", net);
  const b = await engine(root, "Laptop", net);

  // The user's terminal on A hears the words (the one place a typed confirm needs them); the apps never do.
  const terminal = await rpc(a.daemon.socketPath);
  expect((await terminal.request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "cli", token: a.daemon.tokens.harness, clientName: "test-terminal", features: [] }))["error"]).toBeUndefined();
  expect((await terminal.request("events.subscribe", { areas: ["devices"] }))["error"]).toBeUndefined();

  // A shows a code; B joins it, both from the app.
  const begun = await ok<{ pairingId: string; qr: string }>(a, "device.pair.begin", {});
  const joined = await ok<{ pairingId: string; words?: string[] }>(b, "device.pair.join", { code: begun.qr });
  const stepOf = (c: { heard: Record<string, unknown>[] }, step: string) => c.heard.map((m) => (m["params"] ?? m) as Record<string, unknown>).map((p) => (p["event"] ?? p) as Record<string, unknown>).find((ev) => ev["type"] === "pairing_changed" && ev["step"] === step);
  await until("A's terminal hearing the words", async () => stepOf(terminal, "words") !== undefined);
  const words = stepOf(terminal, "words")!["words"] as string[];
  expect(words).toHaveLength(4);
  // A's app hears the step and the other device's name; never the words.
  await until("A's app hearing the step", async () => stepOf(a.app, "words") !== undefined);
  expect(stepOf(a.app, "words")!["peerName"]).toBe("Laptop");
  // The words are ordinary words, and a few of them ("card", "step", "name", "area") are also words the events themselves use, so one word
  // alone proves nothing: what must never be heard is the four together, in any form the engine writes them (the phrase, a list, a joined string).
  const heardAll = JSON.stringify([a.app.heard, b.app.heard]);
  for (const form of [words.join(" "), words.join(","), words.join("-"), JSON.stringify(words), words.join(`","`)]) expect(heardAll).not.toContain(form);
  expect(joined.words).toEqual(words);
  // The host alone has a card and nothing is added yet.
  const brokerA = a.daemon.mossParts.broker()!;
  const brokerB = b.daemon.mossParts.broker()!;
  await until("the host card alone", async () => brokerA.cards().length === 1 && brokerB.cards().length === 0);
  expect(JSON.stringify(brokerA.cards()[0])).toContain(words.join(" "));
  expect(brokerB.cards()).toHaveLength(0);
  expect((await ok<Devices>(a, "device.list", {})).devices).toHaveLength(1);
  // A page that asks to confirm (any caller but the terminal) gets the same card back, never a second.
  const again = await ok<{ applied: boolean; card?: string }>(a, "device.pair.confirm", { pairingId: begun.pairingId, words });
  expect(again).toEqual({ applied: false, card: brokerA.cards()[0]!.id });
  expect(brokerA.cards()).toHaveLength(1);
  expect((await ok<Devices>(b, "device.list", {})).devices).toHaveLength(1);
  await approve(a, brokerA.cards()[0]!.id);
  terminal.close();
  await until("both lists holding both environments", async () => (await ok<Devices>(a, "device.list", {})).devices.length === 2 && (await ok<Devices>(b, "device.list", {})).devices.length === 2);
  const listA = (await ok<Devices>(a, "device.list", {})).devices;
  const listB = (await ok<Devices>(b, "device.list", {})).devices;
  expect(listA.map((d) => d.name).sort()).toEqual(["Laptop", "Studio"]);
  expect(listB.map((d) => d.name).sort()).toEqual(["Laptop", "Studio"]);
  expect(listA.filter((d) => d.isThis).map((d) => d.name)).toEqual(["Studio"]);
  expect(listB.filter((d) => d.isThis).map((d) => d.name)).toEqual(["Laptop"]);

  // Removing the other computer asks first, on a sealed card; only approving it takes the device away.
  const laptop = listA.find((d) => !d.isThis)!;
  const removal = await ok<{ applied: boolean; card?: string }>(a, "device.revoke", { id: laptop.id });
  expect(removal.applied).toBe(false);
  expect((await ok<Devices>(a, "device.list", {})).devices).toHaveLength(2);
  await approve(a, removal.card!);
  await until("the laptop gone from A", async () => (await ok<Devices>(a, "device.list", {})).devices.length === 1);
  expect((await ok<Devices>(a, "device.list", {})).devices[0]!.name).toBe("Studio");
});

test("an engine that was removed asks to be started again, has a new key then, and is paired as a new device; its app registers its key anew, and the other's key it had is gone", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-dv-new-key-"))), net = new MemoryNetwork();
  // Its secrets are its own, across the restart.
  const secrets = new MossSecretStore({ home: join(root, "Laptop"), values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
  const a = await engine(root, "Studio", net);
  let b = await engine(root, "Laptop", net, false, secrets);
  const pair = async () => {
    const begun = await ok<{ pairingId: string; qr: string }>(a, "device.pair.begin", {});
    await ok(b, "device.pair.join", { code: begun.qr });
    const broker = a.daemon.mossParts.broker()!;
    await until("the host's card", async () => broker.cards().length === 1);
    await approve(a, broker.cards()[0]!.id);
    await until("both lists holding both", async () => (await ok<Devices>(a, "device.list", {})).devices.length === 2 && (await ok<Devices>(b, "device.list", {})).devices.length === 2);
  };
  const idOf = async (e: Engine) => (await ok<Devices>(e, "device.list", {})).devices.find((d) => d.isThis)!.id;
  await pair();
  // Each has the other's key.
  const key = (n: number) => JSON.stringify({ kind: "api-key", key: `sk-dummy-${n}` });
  await a.keys.set("openai:default", key(1));
  await b.keys.set("anthropic:default", key(2));
  const has = async (e: Engine) => [await e.keys.get("openai:default") !== null, await e.keys.get("anthropic:default") !== null];
  await until("both keys on both", async () => (await has(a)).every(Boolean) && (await has(b)).every(Boolean));
  const old = await idOf(b);
  await approve(a, (await ok<{ card?: string }>(a, "device.revoke", { id: old })).card!);
  await until("the laptop alone", async () => (await ok<Devices>(b, "device.list", {})).devices.length === 1);
  // Until it has its new key it says so to whoever pairs it.
  await expect(ok(b, "device.pair.begin", {})).rejects.toThrow(PAIRING_NEW_KEY);
  // The supervisor and the app start an engine that asks for it again at once.
  expect(await Promise.race([b.daemon.releaseRestart.then(() => "asks"), Bun.sleep(30_000).then(() => "doesn't")])).toBe("asks");
  // Before it starts again the copy is gone, and its own is there.
  expect([await has(a), await has(b)]).toEqual([[true, true], [false, true]]);
  b.app.close();
  running.splice(running.indexOf(b.daemon), 1);
  await b.daemon.stop();
  b = await engine(root, "Laptop", net, false, secrets);
  const now = await idOf(b);
  expect(now).not.toBe(old);
  expect([await has(b), copiesOwed(b.home, "keys"), copiesOwed(b.home, "signIns")]).toEqual([[false, true], undefined, undefined]);
  const appKey = generateEd25519(), publicKey = toBase64(appKey.publicKey);
  const signature = toBase64(appKey.sign(new TextEncoder().encode(programAnswerKeyStatement({ device: now, program: "code", publicKey, held: "none" }))));
  expect(await ok<{ applied: boolean }>(b, "device.programKey.set", { publicKey, held: "none", signature })).toMatchObject({ applied: true });
  await pair();
  expect((await ok<Devices>(a, "device.list", {})).devices.map((d) => d.id).sort()).toEqual([await idOf(a), now].sort());
  b.app.close();
});

test("what a deleted session's agent left on the other environment goes there once the two engines are linked", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-dv-placed-")));
  const net = new MemoryNetwork();
  const session = "agent_placed01", saved = "22222222-0000-4000-8000-000000000001", other = "22222222-0000-4000-8000-000000000002";
  // Studio still owes the deletion: Laptop couldn't be reached when the session was deleted.
  orderThere(join(root, "Studio"), [{ id: session, computer: "Laptop", saved: [saved] }]);
  const kept = join(storeHomeFor(join(root, "Laptop")), "projects", "-there");
  mkdirSync(kept, { recursive: true });
  for (const id of [saved, other]) writeFileSync(join(kept, `${id}.jsonl`), "{}\n");
  const agents = { defaultModel: () => "winter-test/calls" };
  const a = await engine(root, "Studio", net, agents);
  const b = await engine(root, "Laptop", net, agents);
  const begun = await ok<{ pairingId: string; qr: string }>(a, "device.pair.begin", {});
  await ok(b, "device.pair.join", { code: begun.qr });
  const broker = a.daemon.mossParts.broker()!;
  await until("the host's card", async () => broker.cards().length === 1);
  expect(existsSync(join(kept, `${saved}.jsonl`))).toBe(true);
  await approve(a, broker.cards()[0]!.id);
  await until("the agent's files gone there", async () => !existsSync(join(kept, `${saved}.jsonl`)) && placedOrders(a.home).length === 0);
  expect(existsSync(join(kept, `${other}.jsonl`))).toBe(true);
});

test("the relay choice: n0's public relays until chosen, kept in the settings, refused without an https address, and read back after a restart", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-dv-relay-")));
  const first = await engine(root, "Studio", new MemoryNetwork());
  expect(await ok(first, "device.relay.get", {})).toEqual({ mode: "n0" });
  expect((await first.app.request("device.relay.set", { mode: "custom", url: "http://relay.example.test" }))["error"]).toBeDefined();
  expect(await ok(first, "device.relay.set", { mode: "custom", url: "https://relay.example.test" })).toEqual({ mode: "custom", url: "https://relay.example.test/" });
  first.app.close();
  await running.splice(running.indexOf(first.daemon), 1)[0]!.stop();
  const again = await engine(root, "Studio", new MemoryNetwork());
  expect(await ok(again, "device.relay.get", {})).toEqual({ mode: "custom", url: "https://relay.example.test/" });
  expect(await ok(again, "device.relay.set", { mode: "off" })).toEqual({ mode: "off" });
  expect(await ok(again, "device.relay.set", { mode: "n0" })).toEqual({ mode: "n0" });
});

test("a third engine paired with one is one of all three: every list has them with no card on the one that wasn't asked, it is linked with it, and one that leaves is off every list", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-dv-group-")));
  const net = new MemoryNetwork();
  const [a, b, c] = [await engine(root, "Studio", net), await engine(root, "Laptop", net), await engine(root, "Server", net)];
  const pair = async (host: Engine, joiner: Engine): Promise<void> => {
    const begun = await ok<{ pairingId: string; qr: string }>(host, "device.pair.begin", {});
    await ok(joiner, "device.pair.join", { code: begun.qr });
    const broker = host.daemon.mossParts.broker()!;
    await until("the host's card", async () => broker.cards().length === 1);
    await approve(host, broker.cards()[0]!.id);
    await until("the host's card answered", async () => broker.cards().length === 0);
  };
  const names = async (e: Engine): Promise<string> => (await ok<Devices>(e, "device.list", {})).devices.map((d) => d.name).sort().join(",");
  await pair(a, b);
  await until("two on both lists", async () => (await names(a)) === "Laptop,Studio" && (await names(b)) === "Laptop,Studio");
  await pair(a, c);
  for (const e of [a, b, c]) await until("all three on each list", async () => (await names(e)) === "Laptop,Server,Studio");
  expect(b.daemon.mossParts.broker()!.cards()).toEqual([]);
  expect(c.daemon.mossParts.broker()!.cards()).toEqual([]);
  await until("Laptop linked with Server", async () => (await ok<{ devices: { name: string; online: boolean }[] }>(b, "device.list", {})).devices.find((d) => d.name === "Server")!.online);

  // A key saved on each reaches the other, as on any of the person's environments.
  await a.keys.set("exa-api-key", "dummy-from-studio");
  await b.keys.set("web-search-api-key", "dummy-from-laptop");
  await until("each key on both", async () => (await b.keys.get("exa-api-key")) === "dummy-from-studio" && (await a.keys.get("web-search-api-key")) === "dummy-from-laptop");

  const leaving = await ok<{ applied: boolean; card?: string }>(b, "device.leave", {});
  expect(leaving.applied).toBe(false);
  expect(await names(b)).toBe("Laptop,Server,Studio");
  await approve(b, leaving.card!);
  await until("Laptop alone", async () => (await names(b)) === "Laptop");
  for (const e of [a, c]) await until("Laptop off the others' lists", async () => (await names(e)) === "Server,Studio");
  // It deletes the key it had from the others and keeps its own; theirs stay.
  await until("the others' key gone from Laptop", async () => (await b.keys.get("exa-api-key")) === null);
  expect(await b.keys.get("web-search-api-key")).toBe("dummy-from-laptop");
  expect(await a.keys.get("exa-api-key")).toBe("dummy-from-studio");

  // Paired again in the same run, with one of them: on every list, and the keys sync anew.
  await pair(c, b);
  for (const e of [a, b, c]) await until("all three on each list again", async () => (await names(e)) === "Laptop,Server,Studio");
  await until("the others' key on Laptop again", async () => (await b.keys.get("exa-api-key")) === "dummy-from-studio");
  await a.keys.set("exa-api-key", "dummy-newer");
  await until("a change after it, on Laptop too", async () => (await b.keys.get("exa-api-key")) === "dummy-newer");
});
