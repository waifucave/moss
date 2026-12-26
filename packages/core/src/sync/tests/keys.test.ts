// The person's API keys on his paired computers (lead L12's key sync): a key set on one computer appears in the other's
// secret store, and a removal follows; only `key` items go (device items, `anthropic:console`, tokens and sign-ins
// never leave); a phone gets nothing and its push is refused; a revoked computer gets nothing new, and when told it was
// revoked removes the keys others wrote and keeps its own, with a notice; two changes made apart keep the later and
// say so; a locked store takes the key once it unlocks; the state file and the log hold no value; the rotation list a
// revocation keeps names the provider keys and the sign-ins.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SecretStore as NamedSecretStore } from "../../auth/secret-store";
import { SystemClock } from "../../clock/system-clock";
import { ContractError } from "../../contracts/common";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { makeLinkCluster, recordFor, type ClusterDevice } from "../../links/testing";
import { startKeySync } from "../../links/node";
import type { NoticeInput } from "../../engine-notices/store";
import { keyItemDisplayName, keyItemKind, pluginSignInsOf } from "../key-items";
import { KeySync, notifyingSecretStore, type NotifyingSecretStore } from "../keys";

const clock = new SystemClock();
setDefaultTimeout(20_000);
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const DAY = Date.UTC(2026, 11, 10, 12);
const apiKey = (k: string) => JSON.stringify({ kind: "api-key", key: k });
const DUMMIES = ["sk-dummy-1", "sk-dummy-2", "sk-dummy-3", "sk-dummy-4", "sk-dummy-5", "pw-dummy-6", "tok-dummy-7"];
const OPENAI = { store: "named", name: "openai:default" } as const;
const PLUGIN = "acme-mail";

async function waitFor(cond: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

/** The named store in memory: get, set, delete, and a lock that makes each throw. */
class MapNamed implements NamedSecretStore {
  readonly items = new Map<string, string>();
  locked = false;
  /** Names this computer can't read (an item another program made): their reads fail. */
  readonly unreadable = new Set<string>();
  #check(): void {
    if (this.locked) throw new ContractError("locked", "locked by the test");
  }
  async get(name: string): Promise<string | null> {
    this.#check();
    if (this.unreadable.has(name)) throw new Error("not readable here");
    return this.items.get(name) ?? null;
  }
  async set(name: string, value: string): Promise<void> {
    this.#check();
    this.items.set(name, value);
  }
  async delete(name: string): Promise<boolean> {
    this.#check();
    return this.items.delete(name);
  }
}

interface Computer {
  d: ClusterDevice;
  home: string;
  inner: MapNamed;
  named: NotifyingSecretStore;
  contract: MemorySecretStore;
  sync: KeySync;
  notices: NoticeInput[];
  logs: string[];
}

/** Counts the `sync.heads` each computer's transport serves (one per pull started against it). */
const headsServed = new Map<string, number>();

async function world(names: string[], o: { pairAll?: boolean; scanEveryMs?: number; conflictBurstMs?: number; leftRetryMs?: number; isPluginSignIn?: (pluginId: string, name: string) => boolean } = {}) {
  const c = await makeLinkCluster(names, { clock, ...(o.pairAll === false ? { pairAll: false } : {}) });
  stops.push(() => c.close());
  let now = DAY;
  const tick = () => (now += 1_000);
  const at = new Map<string, Computer>();
  for (const n of names) {
    const d = c.devices.get(n)!;
    const handle = d.transport.handle.bind(d.transport);
    (d.transport as { handle: unknown }).handle = (method: string, fn: (params: unknown, from: string) => unknown) =>
      handle(method as never, ((params: unknown, from: string) => {
        if (method === "sync.heads") headsServed.set(d.id, (headsServed.get(d.id) ?? 0) + 1);
        return fn(params, from);
      }) as never);
    const home = mkdtempSync(join(tmpdir(), "moss-ks1-keys-"));
    stops.push(() => rmSync(home, { recursive: true, force: true }));
    const inner = new MapNamed();
    const named = notifyingSecretStore(inner);
    const contract = new MemorySecretStore();
    const notices: NoticeInput[] = [];
    const logs: string[] = [];
    const sync = await startKeySync({ key: d.key, transport: d.transport, registry: d.registry, clock: { now: () => now } as never }, {
      home, contract, named, notices: { add: (n) => notices.push(n) }, scanEveryMs: o.scanEveryMs ?? 0, ...(o.leftRetryMs !== undefined ? { leftRetryMs: o.leftRetryMs } : {}), ...(o.conflictBurstMs !== undefined ? { conflictBurstMs: o.conflictBurstMs } : {}),
      // In these tests `acme-mail`'s `token` is its oauth-pkce sign-in; its other secrets are keys.
      isPluginSignIn: o.isPluginSignIn ?? ((pluginId, name) => pluginId === PLUGIN && name === "token"),
      pluginName: (id) => (id === PLUGIN ? "Acme Mail" : undefined),
      log: (l) => logs.push(l),
    });
    stops.push(() => sync.close());
    at.set(n, { d, home, inner, named, contract, sync, notices, logs });
  }
  const get = (n: string) => at.get(n)!;
  const link = (a: string, b: string) => get(a).d.transport.connect(get(b).d.id);
  return { c, get, link, tick };
}

const pluginRef = (name: string) => ({ owner: { kind: "plugin" as const, pluginId: PLUGIN }, name });

describe("the person's keys across his environments", () => {
  test("a key set on one environment appears in the other's store, and a removal follows; where it came from is told", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    w.tick();
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await studio.named.set("exa-api-key", DUMMIES[1]!);
    await studio.contract.set(pluginRef("imap-password"), DUMMIES[5]!);
    await waitFor(() => laptop.inner.items.get("openai:default") === apiKey(DUMMIES[0]!) && laptop.inner.items.get("exa-api-key") === DUMMIES[1]);
    await waitFor(() => (laptop.sync.stream.meta(`plugin:${PLUGIN}:imap-password`) !== undefined));
    expect((await laptop.contract.get(pluginRef("imap-password")))?.value.reveal()).toBe(DUMMIES[5]!);
    // Written by the Studio: the laptop's credential row says so; the Studio's own says nothing came from elsewhere.
    expect(laptop.sync.origins.fromOf(OPENAI)).toEqual({ computer: studio.d.registry.self().computer ?? "Studio", at: DAY + 1_000 });
    expect(studio.sync.origins.fromOf(OPENAI)).toBeUndefined();
    // No echo: the laptop's write of what it took made no version of its own.
    expect(laptop.sync.stream.meta("named:openai:default")?.by).toBe(studio.d.id);
    w.tick();
    await studio.named.delete("openai:default");
    await waitFor(() => !laptop.inner.items.has("openai:default"));
    expect(laptop.inner.items.get("exa-api-key")).toBe(DUMMIES[1]!);
  });

  test("a key written from another process (the CLI) is found by the scan and sent", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    w.get("Studio").inner.items.set("anthropic:default", apiKey(DUMMIES[2]!));
    await w.get("Studio").sync.scan();
    await waitFor(() => w.get("Laptop").inner.items.get("anthropic:default") === apiKey(DUMMIES[2]!));
  });

  test("device items, anthropic:console, tokens, sign-ins and non-key material never leave", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const s = w.get("Studio");
    await s.contract.set({ owner: { kind: "device" }, name: "device:file-id-key" }, DUMMIES[3]!);
    await s.contract.set({ owner: { kind: "core" }, name: "routine-webhook:r1" }, DUMMIES[3]!);
    await s.contract.set(pluginRef("token"), DUMMIES[6]!);
    for (const name of ["anthropic:console", "codex-oauth:default", "mcp-oauth:github", "mcp-oauth-client:github", "harness-token", "remote-token", "admin-token"]) {
      await s.named.set(name, JSON.stringify({ kind: "bearer", token: DUMMIES[6] }));
    }
    // A provider slot holding something other than an API key doesn't go either.
    await s.named.set("anthropic:default", JSON.stringify({ kind: "bearer", token: DUMMIES[6] }));
    // One key that does go, to know the rest had their chance.
    await s.named.set("openai:default", apiKey(DUMMIES[0]!));
    await s.sync.scan();
    await waitFor(() => w.get("Laptop").inner.items.has("openai:default"));
    await Bun.sleep(100);
    expect([...w.get("Laptop").inner.items.keys()]).toEqual(["openai:default"]);
    expect((await w.get("Laptop").contract.list()).filter((m) => m.ref.owner.kind !== "device" || m.ref.name !== "device:record-sync-key")).toEqual([]);
    expect(s.sync.stream.ids()).toEqual(["named:openai:default"]);
    // The allow list itself.
    expect(keyItemKind({ store: "named", name: "anthropic:console" })).toBeUndefined();
    expect(keyItemKind({ store: "named", name: "harness-token" })).toBeUndefined();
    expect(keyItemKind({ store: "named", name: "codex-oauth:default" })).toBe("sign-in");
    expect(keyItemKind({ store: "named", name: "mcp-oauth:github" })).toBe("sign-in");
    expect(keyItemKind({ store: "plugin", pluginId: PLUGIN, name: "imap-password" })).toBe("sign-in");
    expect(keyItemKind({ store: "plugin", pluginId: PLUGIN, name: "imap-password" }, { isPluginSignIn: () => false })).toBe("key");
  });

  test("a phone gets nothing: its heads list nothing, its push is refused, and nothing is pushed to it", async () => {
    const w = await world(["Studio", "Phone"], { pairAll: false });
    const s = w.get("Studio");
    const phone = w.get("Phone");
    await s.d.registry.add({ ...recordFor(phone.d.key, "Phone"), kind: "phone", runsCore: false, computer: undefined }, { via: "terminal" });
    await phone.d.registry.add(recordFor(s.d.key, "Studio"), { via: "terminal" });
    const pushed: unknown[] = [];
    phone.d.transport.handle("sync.push", (p) => {
      pushed.push(p);
      return { ok: true, took: 0, conflicts: 0 };
    });
    const link = await phone.d.transport.connect(s.d.id);
    await s.named.set("openai:default", apiKey(DUMMIES[0]!));
    await Bun.sleep(100);
    expect(pushed).toEqual([]);
    expect(await link.request("sync.heads", { prefixes: ["keys:"] })).toEqual({ heads: {} });
    await expect(link.request("sync.pull", { stream: "keys:all" })).rejects.toThrow("only a paired environment syncs");
    await expect(link.request("sync.push", { stream: "keys:all", entries: [] })).rejects.toThrow("only a paired environment syncs");
  });

  test("a revoked environment gets nothing new, and is told: it removes the keys others wrote and keeps its own, and says which", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    w.tick();
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    w.tick();
    await laptop.named.set("exa-api-key", DUMMIES[1]!);
    await waitFor(() => laptop.inner.items.has("openai:default") && studio.inner.items.has("exa-api-key"));
    await studio.d.registry.revoke(laptop.d.id);
    await waitFor(() => !laptop.inner.items.has("openai:default"));
    expect(laptop.inner.items.get("exa-api-key")).toBe(DUMMIES[1]!);
    expect(laptop.notices).toEqual([{
      kind: "keys-removed-revoked",
      text: `This environment was removed from your devices on another of your environments, so the keys it had from your other environments were removed here: ${keyItemDisplayName(OPENAI)}.`,
      where: { computer: studio.d.registry.self().computer ?? "Studio" },
    }]);
    // Nothing new reaches it, and its own change isn't taken.
    w.tick();
    await studio.named.set("anthropic:default", apiKey(DUMMIES[2]!));
    w.tick();
    await laptop.named.set("exa-api-key", DUMMIES[3]!);
    await Bun.sleep(150);
    expect(laptop.inner.items.has("anthropic:default")).toBe(false);
    expect(studio.inner.items.get("exa-api-key")).toBe(DUMMIES[1]!);
    // The revocation's rotation list names the keys by name, provider keys among them, never a value.
    const rot = studio.d.registry.rotations()[0]!;
    expect(rot.items.map((i) => `${i.owner}/${i.name}`).sort()).toEqual(["core/exa-api-key", "core/openai:default"]);
  });

  test("the rotation list names provider keys, tool keys, sign-ins and plugin secrets, and never anthropic:console or device items", async () => {
    const w = await world(["Studio", "Old"]);
    const s = w.get("Studio");
    await s.named.set("openai:default", apiKey(DUMMIES[0]!));
    await s.named.set("web-search-api-key", DUMMIES[1]!);
    await s.named.set("codex-oauth:default", JSON.stringify({ kind: "oauth", accessToken: DUMMIES[6] }));
    await s.named.set("anthropic:console", JSON.stringify({ kind: "bearer", token: DUMMIES[6] }));
    // A provider slot holding something other than an API key isn't named.
    await s.named.set("anthropic:default", JSON.stringify({ kind: "bearer", token: DUMMIES[6] }));
    await s.contract.set(pluginRef("imap-password"), DUMMIES[5]!);
    await s.contract.set(pluginRef("token"), DUMMIES[6]!);
    await s.contract.set({ owner: { kind: "device" }, name: "device:file-id-key" }, DUMMIES[3]!);
    await s.d.registry.revoke(w.get("Old").d.id);
    const items = s.d.registry.rotations()[0]!.items.map((i) => `${i.owner}/${i.name}`).sort();
    expect(items).toEqual(["core/codex-oauth:default", "core/openai:default", "core/web-search-api-key", `plugin:${PLUGIN}/imap-password`, `plugin:${PLUGIN}/token`]);
    expect(JSON.stringify(s.d.registry.rotations()).includes("dummy")).toBe(false);
  });

  test("a key changed on two environments apart: the later is kept on both, and the environment whose value was replaced says so", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    // Each write's version is made before the clock moves on (the store tells the stream without waiting).
    w.tick();
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await studio.sync.stream.changed("named:openai:default");
    w.tick();
    await laptop.named.set("openai:default", apiKey(DUMMIES[1]!));
    await laptop.sync.stream.changed("named:openai:default");
    await w.link("Studio", "Laptop");
    await waitFor(() => studio.inner.items.get("openai:default") === apiKey(DUMMIES[1]!));
    // Told where the value was replaced (the Studio); the laptop, whose value stayed, is told only if it saw both.
    await waitFor(() => studio.notices.length > 0);
    const tree = (c: Computer) => c.d.registry.self().computer ?? c.d.name;
    const text = `Your ${keyItemDisplayName(OPENAI)} was changed on two of your environments at about the same time; the one from the environment shown is kept.`;
    expect(studio.notices).toEqual([{ kind: "key-sync-conflict", text, where: { computer: tree(laptop) } }]);
    expect(text.includes(tree(laptop)) || text.includes(tree(studio))).toBe(false);
    expect(laptop.notices.every((n) => n.text === text && n.where?.computer === tree(laptop))).toBe(true);
    expect(laptop.inner.items.get("openai:default")).toBe(apiKey(DUMMIES[1]!));
  });

  test("two different keys that clash in one burst with the same environment kept give one notice naming both", async () => {
    const w = await world(["Studio", "Laptop"], { conflictBurstMs: 150 });
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    w.tick();
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await studio.named.set("exa-api-key", DUMMIES[1]!);
    await studio.sync.stream.changed("named:openai:default");
    await studio.sync.stream.changed("named:exa-api-key");
    w.tick();
    await laptop.named.set("openai:default", apiKey(DUMMIES[2]!));
    await laptop.named.set("exa-api-key", DUMMIES[3]!);
    await laptop.sync.stream.changed("named:openai:default");
    await laptop.sync.stream.changed("named:exa-api-key");
    await w.link("Studio", "Laptop");
    await waitFor(() => studio.notices.length > 0);
    await Bun.sleep(400);
    const tree = (c: Computer) => c.d.registry.self().computer ?? c.d.name;
    expect(studio.notices).toHaveLength(1);
    const n = studio.notices[0]!;
    expect(n.kind).toBe("key-sync-conflict");
    expect(n.text).toMatch(/^Your .+ and .+ were changed on two of your environments at about the same time; the ones from the environment shown are kept\.$/);
    expect(n.text).toContain(keyItemDisplayName(OPENAI));
    expect(n.text.includes(tree(laptop)) || n.text.includes(tree(studio))).toBe(false);
    expect(n.where).toEqual({ computer: tree(laptop) });
  });

  test("a locked store refuses the key and takes it once it unlocks (by hand for the named store, on its own for the contract store)", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    laptop.inner.locked = true;
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await waitFor(() => laptop.logs.some((l) => l.includes("named:openai:default") && l.includes("locked")));
    expect(laptop.sync.stream.meta("named:openai:default")).toBeUndefined();
    laptop.inner.locked = false;
    await laptop.sync.catchUp();
    expect(laptop.inner.items.get("openai:default")).toBe(apiKey(DUMMIES[0]!));
    // The contract store: its unlock pulls again by itself.
    laptop.contract.lock();
    await studio.contract.set(pluginRef("imap-password"), DUMMIES[5]!);
    await waitFor(() => laptop.logs.some((l) => l.includes("imap-password") && l.includes("locked")));
    laptop.contract.unlock();
    await waitFor(() => laptop.sync.stream.meta(`plugin:${PLUGIN}:imap-password`) !== undefined);
    expect((await laptop.contract.get(pluginRef("imap-password")))?.value.reveal()).toBe(DUMMIES[5]!);
  });

  test("the state file, the log and the notices hold no value", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await laptop.named.set("openai:default", apiKey(DUMMIES[1]!));
    await studio.contract.set(pluginRef("imap-password"), DUMMIES[5]!);
    laptop.inner.locked = true;
    await studio.named.set("exa-api-key", DUMMIES[2]!);
    await Bun.sleep(150);
    laptop.inner.locked = false;
    await laptop.sync.catchUp();
    await studio.d.registry.revoke(laptop.d.id);
    await waitFor(() => laptop.notices.some((n) => n.kind === "keys-removed-revoked"));
    for (const c of [studio, laptop]) {
      const text = [readFileSync(join(c.home, "sync", "keys.json"), "utf8"), c.logs.join("\n"), JSON.stringify(c.notices)].join("\n");
      for (const v of DUMMIES) expect(text.includes(v)).toBe(false);
    }
  });

  test("keys pull once per tick: the stream's timer pulls and the keys' own timer adds none", async () => {
    headsServed.clear();
    const w = await world(["Studio", "Laptop"], { scanEveryMs: 200 });
    await w.link("Studio", "Laptop");
    const laptop = w.get("Laptop");
    await Bun.sleep(300); // the link-up exchange is over
    headsServed.set(laptop.d.id, 0);
    const from = Date.now();
    await Bun.sleep(500);
    const ticks = Math.ceil((Date.now() - from) / 200);
    // The Studio's ticks pull from the Laptop once each (the Laptop's own pull from the Studio and are served there).
    expect(headsServed.get(laptop.d.id) ?? 0).toBeGreaterThan(0);
    expect(headsServed.get(laptop.d.id) ?? 0).toBeLessThanOrEqual(ticks);
  });

  test("an environment that was off when it was revoked is told as it dials back: it removes the keys others wrote, with the notice", async () => {
    const w = await world(["Studio", "Laptop"], { scanEveryMs: 100 });
    await w.link("Studio", "Laptop");
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await waitFor(() => laptop.inner.items.has("openai:default"));
    w.c.net.partition(laptop.d.key.publicKey);
    await waitFor(() => !laptop.d.transport.links().some((l) => l.up));
    await studio.d.registry.revoke(laptop.d.id);
    w.c.net.heal(laptop.d.key.publicKey);
    laptop.d.transport.networkChanged();
    await laptop.d.transport.connect(studio.d.id).catch(() => undefined);
    await waitFor(() => !laptop.inner.items.has("openai:default"));
    expect(laptop.notices.map((n) => n.kind)).toEqual(["keys-removed-revoked"]);
  });

  test("an environment removed while it was off drops the copies the moment it comes back, with no look due", async () => {
    const w = await world(["Studio", "Laptop"]); // no timer looks: only the answer at the Studio's door says it
    await w.link("Studio", "Laptop");
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await laptop.named.set("exa-api-key", DUMMIES[1]!);
    await waitFor(() => laptop.inner.items.has("openai:default"));
    w.c.net.partition(laptop.d.key.publicKey);
    await waitFor(() => !laptop.d.transport.links().some((l) => l.up));
    await studio.d.registry.revoke(laptop.d.id);
    await Bun.sleep(50);
    expect(laptop.inner.items.has("openai:default")).toBe(true); // off: nothing has told it
    w.c.net.heal(laptop.d.key.publicKey);
    laptop.d.transport.networkChanged();
    await waitFor(() => !laptop.inner.items.has("openai:default"));
    await waitFor(() => laptop.notices.some((n) => n.kind === "keys-removed-revoked"));
    expect(laptop.inner.items.get("exa-api-key")).toBe(DUMMIES[1]!); // its own stays
  });

  test("a copy that can't be removed at that moment is removed as soon as it can be, and said then", async () => {
    const w = await world(["Studio", "Laptop"], { leftRetryMs: 50 });
    await w.link("Studio", "Laptop");
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await waitFor(() => laptop.inner.items.has("openai:default") && laptop.sync.stream.meta("named:openai:default") !== undefined);
    laptop.inner.locked = true;
    await studio.d.registry.revoke(laptop.d.id);
    await waitFor(() => laptop.logs.some((l) => l.includes("tried again")));
    expect(laptop.inner.items.has("openai:default")).toBe(true);
    expect(laptop.notices).toEqual([]);
    laptop.inner.locked = false;
    await waitFor(() => !laptop.inner.items.has("openai:default"));
    await waitFor(() => laptop.notices.length > 0);
    expect(laptop.notices.map((n) => n.kind)).toEqual(["keys-removed-revoked"]);
    await waitFor(() => !readdirSync(join(laptop.home, "sync")).includes("keys-left.json"));
  });

  test("a copy the store calls removed but still holds is removed again, and only then said to be gone", async () => {
    const w = await world(["Studio", "Laptop"], { leftRetryMs: 50 });
    await w.link("Studio", "Laptop");
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await studio.named.set("anthropic:default", apiKey(DUMMIES[0]!));
    await studio.named.set("openai:default", apiKey(DUMMIES[1]!));
    await waitFor(() => ["openai:default", "anthropic:default"].every((n) => laptop.inner.items.has(n) && laptop.sync.stream.meta(`named:${n}`) !== undefined));
    let kept = 2;
    const del = laptop.inner.delete.bind(laptop.inner);
    laptop.inner.delete = async (name) => (name === "openai:default" && kept-- > 0 ? true : del(name));
    await studio.d.registry.revoke(laptop.d.id);
    await waitFor(() => laptop.logs.some((l) => l.includes("openai:default is still here after it was removed; it is tried again")));
    await waitFor(() => laptop.inner.items.size === 0);
    await waitFor(() => laptop.notices.length === 2);
    // The first notice names the one that went, the second the one that went later.
    expect(laptop.notices.map((n) => n.text.includes(keyItemDisplayName(OPENAI)))).toEqual([false, true]);
    await waitFor(() => !readdirSync(join(laptop.home, "sync")).includes("keys-left.json"));
  });

  test("a key that is on its way in as the environment learns of its removal isn't kept, and none is taken afterwards; its own stays", async () => {
    const w = await world(["Studio", "Laptop"], { leftRetryMs: 50 });
    await w.link("Studio", "Laptop");
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await laptop.named.set("exa-api-key", DUMMIES[2]!);
    await waitFor(() => studio.inner.items.has("exa-api-key"));
    // The Laptop's store takes its time with the key that arrives.
    let write!: () => void;
    const slow = new Promise<void>((r) => { write = r; });
    let writing = false;
    const set = laptop.inner.set.bind(laptop.inner);
    laptop.inner.set = async (name, value) => { writing = true; await slow; return set(name, value); };
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await waitFor(() => writing);
    await studio.d.registry.revoke(laptop.d.id);
    await waitFor(() => laptop.d.transport.link(studio.d.id).revokedByPeer);
    write();
    await waitFor(() => laptop.notices.some((n) => n.kind === "keys-removed-revoked"));
    expect([...laptop.inner.items.keys()]).toEqual(["exa-api-key"]);
    await studio.named.set("anthropic:default", apiKey(DUMMIES[1]!));
    await laptop.sync.catchUp().catch(() => 0);
    await Bun.sleep(150);
    expect([...laptop.inner.items.keys()]).toEqual(["exa-api-key"]);
  });

  test("a key another of the person's environments brings again while the old copy is still to be removed stays", async () => {
    const w = await world(["Studio", "Laptop", "Tower"], { leftRetryMs: 50 });
    await w.link("Studio", "Laptop");
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    const tower = w.get("Tower");
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await waitFor(() => laptop.inner.items.has("openai:default") && laptop.sync.stream.meta("named:openai:default") !== undefined);
    const del = laptop.inner.delete.bind(laptop.inner);
    laptop.inner.delete = async () => { throw new ContractError("busy", "not now"); };
    await studio.d.registry.revoke(laptop.d.id);
    await waitFor(() => laptop.logs.some((l) => l.includes("tried again")));
    laptop.sync.close();
    // It takes part again, with the Tower alone; the Studio stays away.
    const again = await KeySync.start({
      home: laptop.home, self: laptop.d.id, key: laptop.d.key, transport: laptop.d.transport, registry: laptop.d.registry, now: () => DAY + 60_000,
      contract: laptop.contract, named: laptop.named, notices: { add: (n) => laptop.notices.push(n) }, scanEveryMs: 0, leftRetryMs: 50, log: (l) => laptop.logs.push(l),
    });
    stops.push(() => again.close());
    await w.link("Tower", "Laptop");
    for (let i = 0; i < 90; i++) w.tick(); // the Tower's key is the later one
    await tower.named.set("openai:default", apiKey(DUMMIES[0]!));
    await waitFor(() => again.stream.meta("named:openai:default")?.by === tower.d.id);
    laptop.inner.delete = del;
    await waitFor(() => !readdirSync(join(laptop.home, "sync")).includes("keys-left.json"));
    expect(laptop.inner.items.get("openai:default")).toBe(apiKey(DUMMIES[0]!));
    expect(laptop.notices).toEqual([]);
  });

  test("an engine that stops before its copies are gone removes them at its next start, never offers them as its own, and keeps a key the person has set there since", async () => {
    const w = await world(["Studio", "Laptop"], { leftRetryMs: 60_000 });
    await w.link("Studio", "Laptop");
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await studio.named.set("anthropic:default", apiKey(DUMMIES[1]!));
    await waitFor(() => ["openai:default", "anthropic:default"].every((n) => laptop.inner.items.has(n) && laptop.sync.stream.meta(`named:${n}`) !== undefined));
    laptop.inner.locked = true;
    await studio.d.registry.revoke(laptop.d.id);
    await waitFor(() => laptop.logs.filter((l) => l.includes("tried again")).length === 2);
    laptop.sync.close();
    laptop.inner.locked = false;
    expect(readFileSync(join(laptop.home, "sync", "keys-left.json"), "utf8").includes("dummy")).toBe(false); // names, never a value
    laptop.inner.items.set("anthropic:default", apiKey(DUMMIES[2]!)); // the person's own now
    const again = await startKeySync({ key: laptop.d.key, transport: laptop.d.transport, registry: laptop.d.registry, clock: { now: () => DAY + 60_000 } as never }, {
      home: laptop.home, contract: laptop.contract, named: laptop.named, notices: { add: (n) => laptop.notices.push(n) }, scanEveryMs: 0, log: (l) => laptop.logs.push(l),
    });
    stops.push(() => again.close());
    await waitFor(() => !laptop.inner.items.has("openai:default"));
    expect(again.stream.meta("named:openai:default")).toBeUndefined();
    expect(laptop.inner.items.get("anthropic:default")).toBe(apiKey(DUMMIES[2]!));
    await waitFor(() => laptop.notices.some((n) => n.kind === "keys-removed-revoked"));
  });

  test("a change made while the other environment is off waits for the link: nothing is queued, mailed or staged in the home", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await studio.contract.set(pluginRef("imap-password"), DUMMIES[5]!);
    await Bun.sleep(50);
    // (The state file is written beside its place and moved there: on a busy computer that can still be under way.)
    const files = (): string[] => readdirSync(studio.home, { recursive: true }).map(String).sort();
    await waitFor(() => files().includes(join("sync", "keys.json")) && !files().some((f) => f.startsWith(join("sync", "keys.json.tmp-"))));
    expect(files()).toEqual(["sync", join("sync", "keys.json")]);
    await w.link("Studio", "Laptop");
    await waitFor(() => w.get("Laptop").inner.items.has("openai:default"));
  });

  test("an item this environment can't read is left as it is; the other keys still go", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await waitFor(() => laptop.inner.items.has("openai:default"));
    studio.inner.unreadable.add("openai:default");
    studio.inner.items.set("anthropic:default", apiKey(DUMMIES[1]!));
    await studio.sync.scan();
    await waitFor(() => laptop.inner.items.has("anthropic:default"));
    expect(studio.sync.stream.meta("named:openai:default")?.deleted).toBe(false);
    expect(laptop.inner.items.get("openai:default")).toBe(apiKey(DUMMIES[0]!));
  });

  test("a secret of a plugin the registry doesn't know, or whose manifest isn't loaded, counts as a sign-in and never goes", async () => {
    const plugins = new Map<string, { manifest?: unknown }>([[PLUGIN, { manifest: {} }], ["half-loaded", {}]]);
    const w = await world(["Studio", "Laptop"], { isPluginSignIn: pluginSignInsOf({ get: (id) => plugins.get(id) }, (_p, n) => n === "token") });
    await w.link("Studio", "Laptop");
    const s = w.get("Studio");
    const gone = { owner: { kind: "plugin" as const, pluginId: "gone-plugin" }, name: "token" };
    const half = { owner: { kind: "plugin" as const, pluginId: "half-loaded" }, name: "access" };
    await s.contract.set(gone, DUMMIES[6]!);
    await s.contract.set(half, DUMMIES[6]!);
    await s.contract.set(pluginRef("token"), DUMMIES[6]!);
    await s.contract.set(pluginRef("imap-password"), DUMMIES[5]!);
    await waitFor(() => w.get("Laptop").sync.stream.meta(`plugin:${PLUGIN}:imap-password`) !== undefined);
    await Bun.sleep(100);
    expect(s.sync.stream.ids()).toEqual([`plugin:${PLUGIN}:imap-password`]);
    for (const ref of [gone, half, pluginRef("token")]) expect(await w.get("Laptop").contract.get(ref)).toBeNull();
  });

  test("a plugin secret the store keeps to this environment (synced: false) never goes", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const s = w.get("Studio");
    await s.contract.set(pluginRef("local-only"), DUMMIES[3]!, { synced: false });
    await s.contract.set(pluginRef("imap-password"), DUMMIES[5]!);
    await waitFor(() => w.get("Laptop").sync.stream.meta(`plugin:${PLUGIN}:imap-password`) !== undefined);
    await s.sync.scan();
    await Bun.sleep(100);
    expect(s.sync.stream.ids()).toEqual([`plugin:${PLUGIN}:imap-password`]);
    expect(await w.get("Laptop").contract.get(pluginRef("local-only"))).toBeNull();
  });

  test("a provider slot that comes to hold a sign-in's material is left as it is: no removal goes out, and another environment's key doesn't overwrite it", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await waitFor(() => laptop.inner.items.get("openai:default") === apiKey(DUMMIES[0]!));
    // On the Studio the slot now holds something else: the laptop keeps its key, and the record isn't a removal.
    const other = JSON.stringify({ kind: "bearer", token: DUMMIES[6] });
    studio.inner.items.set("openai:default", other);
    await studio.sync.scan();
    await Bun.sleep(100);
    expect(laptop.inner.items.get("openai:default")).toBe(apiKey(DUMMIES[0]!));
    expect(studio.sync.stream.meta("named:openai:default")?.deleted).toBe(false);
    // On the laptop the anthropic slot holds a sign-in's material: the Studio's key for it doesn't replace it.
    laptop.inner.items.set("anthropic:default", other);
    await studio.named.set("anthropic:default", apiKey(DUMMIES[1]!));
    await waitFor(() => laptop.logs.some((l) => l.includes("anthropic:default holds something other than an API key here")));
    expect(laptop.inner.items.get("anthropic:default")).toBe(other);
    expect(laptop.logs.join("\n").includes("dummy")).toBe(false);
  });

  test("a revoked environment leaves a provider slot that holds a sign-in's material now, even when another environment wrote the key it had", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await studio.named.set("anthropic:default", apiKey(DUMMIES[0]!));
    await studio.named.set("openai:default", apiKey(DUMMIES[1]!));
    await waitFor(() => laptop.inner.items.has("anthropic:default") && laptop.inner.items.has("openai:default"));
    const other = JSON.stringify({ kind: "bearer", token: DUMMIES[6] });
    laptop.inner.items.set("anthropic:default", other);
    await studio.d.registry.revoke(laptop.d.id);
    await waitFor(() => !laptop.inner.items.has("openai:default"));
    expect(laptop.inner.items.get("anthropic:default")).toBe(other);
  });

  test("a revocation made while the stores can't be read still lists the synced keys", async () => {
    const w = await world(["Studio", "Laptop", "Old"]);
    await w.link("Studio", "Laptop");
    const s = w.get("Studio");
    await s.named.set("openai:default", apiKey(DUMMIES[0]!));
    await s.contract.set(pluginRef("imap-password"), DUMMIES[5]!);
    await w.get("Laptop").named.set("exa-api-key", DUMMIES[1]!);
    await waitFor(() => s.inner.items.has("exa-api-key") && s.sync.stream.meta(`plugin:${PLUGIN}:imap-password`) !== undefined && s.sync.stream.meta("named:openai:default") !== undefined);
    s.inner.locked = true;
    s.contract.lock();
    await s.d.registry.revoke(w.get("Old").d.id);
    const items = s.d.registry.rotations()[0]!.items.map((i) => `${i.owner}/${i.name}`).sort();
    expect(items).toEqual(["core/exa-api-key", "core/openai:default", `plugin:${PLUGIN}/imap-password`]);
  });
});

test("conversation secrets travel with provider keys and removals, unrelated core items stay here", async () => {
  const w = await world(["Studio", "Laptop"]);
  await w.link("Studio", "Laptop");
  const a = w.get("Studio"), b = w.get("Laptop");
  const ref = { owner: { kind: "core" as const }, name: "chat-secret:calendar" };
  const local = { ...ref, name: "unrelated" };
  const value = crypto.randomUUID();
  w.tick();
  await a.contract.set(local, value);
  await a.contract.set(ref, value);
  await waitFor(() => b.sync.stream.meta("named:" + ref.name) !== undefined);
  expect((await b.contract.get(ref))?.value.reveal() === value).toBe(true);
  expect(await b.contract.get(local)).toBeNull();
  w.tick();
  await a.contract.delete(ref);
  await waitFor(() => b.sync.stream.meta("named:" + ref.name)?.deleted === true);
  expect(await b.contract.get(ref)).toBeNull();
});
