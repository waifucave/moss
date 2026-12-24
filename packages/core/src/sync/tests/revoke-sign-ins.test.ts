// A revocation and the keys and sign-ins the person's computers hold (lead L12's key sync): the computer the person
// removes is named in ONE notice on the computer he removed it on, with what it held copies of (display names only);
// and the removed computer, once it is told, removes the copies another computer wrote. Two computers, each with the
// keys stream and the sign-in stream as the daemon wires them, a throwaway store each, dummy values only, nothing here
// starts the engine. A row's evidence is a count or a yes/no, never a value.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createMemoryMcpOAuthStore,
  encodeMcpOAuthClientRecord,
  encodeMcpOAuthTokenRecord,
} from "@waifucave/clover-agent-runtime/mcp-auth";
import type { SecretStore as NamedSecretStore } from "../../auth/secret-store";
import { SystemClock } from "../../clock/system-clock";
import { ContractError, Listeners } from "../../contracts/common";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import type { NoticeInput } from "../../engine-notices/store";
import { startKeySync } from "../../links/node";
import { makeLinkCluster, recordFor, type ClusterDevice } from "../../links/testing";
import { oauthKeptRef } from "../../runtime-sdk/model-plugins/oauth-renewal";
import { heldNames, sentenceWithNames } from "../key-items";
import { notifyingSecretStore, type KeySync, type NotifyingSecretStore } from "../keys";
import { startSignInSync, type SignInSync } from "../refresher";
import { notifyingMcpStore } from "../sign-ins";

const clock = new SystemClock();
setDefaultTimeout(30_000);
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const CODEX = "codex-oauth:default";
const XAI = "xai-oauth:default";
const PLUGIN = "acme/fish";
const PLUGIN_SECRET = "FISH_TOKEN";
const PLUGIN_ID = `plugin:${PLUGIN}:${PLUGIN_SECRET}`;
const MCP_HEX = "0123456789abcdef";
const MCP = `mcp-oauth:${MCP_HEX}`;
const MCP_ID = `named:${MCP}`;
const MCP_CLIENT = `mcp-oauth-client:${MCP_HEX}`;
const MCP_SECRET = `mcp-oauth-client-secret:${MCP_HEX}`;
const apiKey = (k: string) => JSON.stringify({ kind: "api-key", key: k });
const DUMMIES = ["sk-dummy-1", "sk-dummy-2", "at-dummy-3-x7q", "rt-dummy-4-k3v", "at-dummy-5-x7q", "rt-dummy-6-k3v", "cs-dummy-7", "at-dummy-8-x7q"];
const PLUGIN_NAME = "Fish Tracker";
const MCP_NAME = "Mail Server";

/** A row's evidence: a count or a yes/no, never a value. */
function ev(what: string, v: number | boolean): void {
  console.log(`[evidence] ${what}: ${v}`);
}

async function waitFor(cond: () => boolean | Promise<boolean>, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

class MapNamed implements NamedSecretStore {
  readonly items = new Map<string, string>();
  locked = false;
  #check(): void {
    if (this.locked) throw new ContractError("locked", "locked by the test");
  }
  async get(name: string): Promise<string | null> {
    this.#check();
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
  mcp: ReturnType<typeof notifyingMcpStore>;
  signIns: SignInSync;
  keys: KeySync;
  notices: NoticeInput[];
  logs: string[];
  /** The revoke door's own tell (`DeviceLinks.onRevokedHere`). */
  door: Listeners<string>;
  /** How many times this computer's own Codex grant ran. */
  grants: { n: number };
}

const pluginRef = (name: string) => ({ owner: { kind: "plugin" as const, pluginId: PLUGIN }, name });
const isPluginSignIn = (pluginId: string, name: string) => pluginId === PLUGIN && name === PLUGIN_SECRET;

async function world(names: string[], o: { pairAll?: boolean; leftRetryMs?: number } = {}) {
  const c = await makeLinkCluster(names, { clock, ...(o.pairAll === false ? { pairAll: false } : {}) });
  stops.push(() => c.close());
  let last = Date.now();
  const now = () => (last = Math.max(Date.now(), last + 1));
  const at = new Map<string, Computer>();
  for (const n of names) {
    const d = c.devices.get(n)!;
    const home = mkdtempSync(join(tmpdir(), "moss-ks13-"));
    stops.push(() => rmSync(home, { recursive: true, force: true }));
    const inner = new MapNamed();
    const named = notifyingSecretStore(inner);
    const contract = new MemorySecretStore();
    const mcp = notifyingMcpStore(createMemoryMcpOAuthStore());
    const notices: NoticeInput[] = [];
    const logs: string[] = [];
    const door = new Listeners<string>();
    const grants = { n: 0 };
    const signIns = await startSignInSync({
      home, self: d.id, key: d.key, stores: { named, contract, mcp }, transport: d.transport, registry: d.registry, now,
      holdsLease: () => false, grants: { [CODEX]: async () => { grants.n++; } }, more: () => [PLUGIN_ID, MCP_ID], isPluginSignIn,
      timeouts: { reachMs: 300, askMs: 3_000, waitMs: 2_000, catchUpMs: 2_000 },
      log: (l) => logs.push(l),
    });
    stops.push(() => signIns.close());
    const keys = await startKeySync({ key: d.key, transport: d.transport, registry: d.registry, clock: { now } as never, onRevokedHere: (fn) => door.add((id) => fn(id, true)) }, {
      home, contract, named, notices: { add: (x) => notices.push(x) }, scanEveryMs: 0, ...(o.leftRetryMs === undefined ? {} : { leftRetryMs: o.leftRetryMs }),
      signIns: signIns.stream, renewsOn: { renewsOn: (item) => signIns.renewsOn(item), watch: (fn) => signIns.watch(fn) },
      moreSignIns: () => [MCP], moreHeld: () => signIns.heldItems(),
      isPluginSignIn, pluginName: (id) => (id === PLUGIN ? PLUGIN_NAME : undefined), mcpName: (a) => (a === MCP ? MCP_NAME : undefined),
      signInsRevoked: () => signIns.revokedBy(), signInsLeft: signIns.left,
      log: (l) => logs.push(l),
    });
    stops.push(() => keys.close());
    at.set(n, { d, home, inner, named, contract, mcp, signIns, keys, notices, logs, door, grants });
  }
  const get = (n: string) => at.get(n)!;
  const link = (a: string, b: string) => get(a).d.transport.connect(get(b).d.id);
  /** The person revokes `target` on `by`: the registry, then the door's tell (what `devices.revoke` does). */
  const revoke = async (by: string, target: string) => {
    await get(by).d.registry.revoke(get(target).d.id);
    get(by).door.emit(get(target).d.id);
  };
  return { c, get, link, revoke };
}

/** Every kind of sign-in on one computer, with dummy material: Codex, xAI, a plugin's (token and renewal material), an
 *  MCP server's (token, registration, secret). */
async function signInEverything(k: Computer): Promise<void> {
  await k.named.set(CODEX, JSON.stringify({ kind: "oauth", accessToken: DUMMIES[2], refreshToken: DUMMIES[3], expiresAt: Date.now() + 3_600_000 }));
  await k.named.set(XAI, JSON.stringify({ kind: "oauth", accessToken: DUMMIES[4], refreshToken: DUMMIES[5], expiresAt: Date.now() + 3_600_000 }));
  await k.contract.set(pluginRef(PLUGIN_SECRET), DUMMIES[7]!);
  await k.contract.set(oauthKeptRef(PLUGIN, PLUGIN_SECRET), JSON.stringify({ refreshToken: DUMMIES[5], expiresAt: Date.now() + 3_600_000, tokenUrl: "https://fish.example/token", clientId: "fish-client" }), { synced: false });
  const serverUrl = "https://mcp.example/mcp";
  const issuer = "https://auth.example";
  await k.mcp.write(MCP_SECRET, DUMMIES[6]!);
  await k.mcp.write(MCP_CLIENT, encodeMcpOAuthClientRecord({ v: 1, kind: "mcp-oauth-client", serverUrl, issuer, clientId: "client-dummy", registeredVia: "dcr", redirectUri: "http://127.0.0.1:4567/callback" }));
  await k.mcp.write(MCP, encodeMcpOAuthTokenRecord({ v: 1, kind: "mcp-oauth", serverUrl, issuer, accessToken: DUMMIES[2]!, refreshToken: DUMMIES[3]!, expiresAt: Date.now() + 3_600_000, generation: 1 }));
}

const SIGN_IN_IDS = [`named:${CODEX}`, `named:${XAI}`, PLUGIN_ID, MCP_ID];
const heldOn = (k: Computer) => SIGN_IN_IDS.every((id) => k.signIns.stream.meta(id) !== undefined);

const HEAD = "You removed an environment from your devices. It held copies of these keys and sign-ins: ";
const TAIL = ". If that environment is no longer yours, change these keys and sign out of these sign-ins at their providers.";
const held = (k: Computer) => k.notices.filter((n) => n.kind === "keys-held-revoked");
const SIGN_IN_NAMES = ["Codex sign-in", "xAI sign-in", `${PLUGIN_NAME} sign-in`, `${MCP_NAME} MCP sign-in`];

describe("the person removes a computer: what it held is told once", () => {
  test("the notice names each kind of sign-in and a key, by display name; the environment is in `where`, no id or value in the sentence", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await w.link("Studio", "Laptop");
    await signInEverything(studio);
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await waitFor(() => heldOn(studio) && heldOn(laptop));
    await w.revoke("Studio", "Laptop");
    expect(held(studio)).toHaveLength(1);
    const n = held(studio)[0]!;
    expect(n.where).toEqual({ computer: studio.d.registry.get(laptop.d.id)?.computer ?? "Laptop" });
    // Order: keys, then the sign-ins (the slots, the plugin's, the MCP server's).
    expect(n.text).toBe(`${HEAD}OpenAI API key, Codex sign-in, xAI sign-in, ${PLUGIN_NAME} sign-in, ${MCP_NAME} MCP sign-in${TAIL}`);
    const leaks = [...DUMMIES, MCP_HEX, studio.d.id, laptop.d.id, "Laptop", PLUGIN].filter((v) => n.text.includes(v));
    expect(leaks).toEqual([]);
    expect([...n.text].length).toBeLessThanOrEqual(400);
    ev("notices of the kind on the revoking environment", held(studio).length);
    ev("names of the revoked environment, an id or a value in the sentence", leaks.length > 0);
  });

  test("with the stores locked at the revocation, the sign-ins and keys are still named (what the streams hold)", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    await w.link("Studio", "Laptop");
    await signInEverything(studio);
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await waitFor(() => heldOn(studio) && studio.keys.stream.meta("named:openai:default") !== undefined);
    studio.inner.locked = true;
    studio.contract.lock();
    await w.revoke("Studio", "Laptop");
    expect(held(studio)).toHaveLength(1);
    const text = held(studio)[0]!.text;
    for (const name of [...SIGN_IN_NAMES, "OpenAI API key"]) expect(text).toContain(name);
    expect(text.startsWith(HEAD) && text.endsWith(TAIL)).toBe(true);
    ev("names found with the stores locked", SIGN_IN_NAMES.length + 1);
  });

  test("an MCP sign-in whose server isn't known here is counted in plain words, never by its account", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    await w.link("Studio", "Laptop");
    await signInEverything(studio);
    await waitFor(() => heldOn(studio));
    // A second sign-in of a server nothing here names: the two read as "an MCP sign-in" and the named one as before.
    const other = "mcp-oauth:fedcba9876543210";
    await studio.mcp.write(other, encodeMcpOAuthTokenRecord({ v: 1, kind: "mcp-oauth", serverUrl: "https://other.example/mcp", issuer: "https://auth.example", accessToken: DUMMIES[2]!, refreshToken: DUMMIES[3]!, expiresAt: Date.now() + 3_600_000, generation: 1 }));
    await studio.signIns.stream.changed(`named:${other}`);
    await w.revoke("Studio", "Laptop");
    const text = held(studio)[0]!.text;
    expect(text).toContain(`${MCP_NAME} MCP sign-in`);
    expect(text).toContain("an MCP sign-in");
    expect(text.includes("fedcba9876543210") || text.includes(MCP_HEX)).toBe(false);
  });

  test("a phone is removed: no notice (a phone holds no keys)", async () => {
    const w = await world(["Studio", "Phone"], { pairAll: false });
    const studio = w.get("Studio");
    const phone = w.get("Phone");
    await studio.d.registry.add({ ...recordFor(phone.d.key, "Phone"), kind: "phone", runsCore: false, computer: undefined }, { via: "terminal" });
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await studio.keys.scan();
    await w.revoke("Studio", "Phone");
    // The registry records a list for any kind of device; the notice is only for a computer.
    ev("rotation records kept for the phone", studio.d.registry.rotations().filter((r) => r.device === phone.d.id).length);
    expect(held(studio)).toEqual([]);
  });

  test("an environment that was off: the notice says that it deletes its copies when it is next online, and what to do if it is lost", async () => {
    const w = await world(["Studio", "Laptop"]);
    const s = w.get("Studio");
    await s.named.set("openai:default", apiKey(DUMMIES[0]!));
    await s.named.set(CODEX, JSON.stringify({ kind: "oauth", accessToken: DUMMIES[2] }));
    await waitFor(() => s.keys.heldItems().length === 1);
    await s.d.registry.revoke(w.get("Laptop").d.id);
    s.keys.heldByRevoked(w.get("Laptop").d.id, false);
    expect(held(s).map((n) => n.text)).toEqual(["You removed an environment that was off. It deletes its copies of these keys and sign-ins when it is next online: OpenAI API key, Codex sign-in. If you lost it, change these keys and sign out of these sign-ins at their providers now."]);
  });

  test("nothing held: no notice", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.revoke("Studio", "Laptop");
    expect(w.get("Studio").notices).toEqual([]);
  });

  test("the same revocation told twice is one notice", async () => {
    const w = await world(["Studio", "Laptop"]);
    const s = w.get("Studio");
    await s.named.set("openai:default", apiKey(DUMMIES[0]!));
    await w.revoke("Studio", "Laptop");
    // The door tells even when the device was revoked already (the registry makes no second record).
    await w.revoke("Studio", "Laptop");
    expect(held(s)).toHaveLength(1);
  });

  test("more names than fit: as many as fit, then \"and N more\", the last sentence whole", async () => {
    const w = await world(["Studio", "Laptop"]);
    const s = w.get("Studio");
    const total = 30;
    for (let i = 1; i <= total; i++) await s.contract.set(pluginRef(`IMAP_PASSWORD_${String(i).padStart(2, "0")}`), DUMMIES[1]!);
    await s.named.set(CODEX, JSON.stringify({ kind: "oauth", accessToken: DUMMIES[2] }));
    await waitFor(() => s.keys.heldItems().length === total);
    await w.revoke("Studio", "Laptop");
    const text = held(s)[0]!.text;
    expect([...text].length).toBeLessThanOrEqual(400);
    expect(text.endsWith(TAIL)).toBe(true);
    const more = /, and (\d+) more\./.exec(text);
    expect(more).not.toBeNull();
    const shown = text.slice(HEAD.length, text.length - TAIL.length).split(", ").filter((x) => !x.startsWith("and "));
    // What is shown and what is counted are the whole list (keys and the Codex sign-in).
    expect(shown.length + Number(more![1])).toBe(total + 1);
    ev("names shown", shown.length);
    ev("names counted in 'and N more'", Number(more![1]));
  });
});

/** Which items of the sign-ins named above this computer's stores hold now. */
async function present(k: Computer) {
  return {
    codex: (await k.named.get(CODEX)) !== null,
    xai: (await k.named.get(XAI)) !== null,
    plugin: (await k.contract.get(pluginRef(PLUGIN_SECRET))) !== null,
    pluginRenewal: (await k.contract.get(oauthKeptRef(PLUGIN, PLUGIN_SECRET))) !== null,
    mcp: (await k.mcp.read(MCP)) !== null,
    mcpRegistration: (await k.mcp.read(MCP_CLIENT)) !== null,
    mcpSecret: (await k.mcp.read(MCP_SECRET)) !== null,
  };
}
const ALL = { codex: true, xai: true, plugin: true, pluginRenewal: true, mcp: true, mcpRegistration: true, mcpSecret: true };
const NONE = { codex: false, xai: false, plugin: false, pluginRenewal: false, mcp: false, mcpRegistration: false, mcpSecret: false };
const OTHER_MCP = "mcp-oauth:1111222233334444";
const mcpToken = (access: string) => encodeMcpOAuthTokenRecord({ v: 1, kind: "mcp-oauth", serverUrl: "https://other.example/mcp", issuer: "https://auth.example", accessToken: access, refreshToken: DUMMIES[3]!, expiresAt: Date.now() + 3_600_000, generation: 1 });
const removedNotice = (k: Computer) => k.notices.filter((n) => n.kind === "keys-removed-revoked");

describe("the removed environment removes the sign-in copies another environment wrote", () => {
  test("Codex, xAI, a plugin's sign-in with its renewal material and an MCP sign-in with its registration and secret are removed, with the key; nothing is left of their roles", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await w.link("Studio", "Laptop");
    await signInEverything(studio);
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await waitFor(async () => JSON.stringify(await present(laptop)) === JSON.stringify(ALL) && laptop.inner.items.has("openai:default"));
    expect(laptop.signIns.source.refresherOf(`named:${CODEX}`)).toBe(studio.d.id);
    await w.revoke("Studio", "Laptop");
    await waitFor(async () => JSON.stringify(await present(laptop)) === JSON.stringify(NONE) && !laptop.inner.items.has("openai:default"));
    expect(await present(laptop)).toEqual(NONE);
    const roles = await Bun.file(join(laptop.home, "sync", "sign-in-roles.json")).text();
    expect(SIGN_IN_IDS.filter((id) => roles.includes(id))).toEqual([]);
    expect(laptop.signIns.source.refresherOf(`named:${CODEX}`)).toBeUndefined();
    ev("sign-in items left on the removed environment", Object.values(await present(laptop)).filter(Boolean).length);
    ev("role entries left", SIGN_IN_IDS.filter((id) => roles.includes(id)).length);
    // The sign-in stream is closed: nothing of it answers or syncs here any more, and the router renews none of them.
    expect(await laptop.signIns.router.renew(`named:${CODEX}`, { force: true })).toBe("none");
    expect(laptop.grants.n).toBe(0);
  });

  test("removed while it was off: the sign-in copies go with the keys when it comes back", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await w.link("Studio", "Laptop");
    await signInEverything(studio);
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await waitFor(async () => JSON.stringify(await present(laptop)) === JSON.stringify(ALL) && laptop.inner.items.has("openai:default") && heldOn(laptop));
    w.c.net.partition(laptop.d.key.publicKey);
    await waitFor(() => !laptop.d.transport.links().some((l) => l.up));
    await w.revoke("Studio", "Laptop");
    w.c.net.heal(laptop.d.key.publicKey);
    laptop.d.transport.networkChanged();
    await waitFor(async () => JSON.stringify(await present(laptop)) === JSON.stringify(NONE) && !laptop.inner.items.has("openai:default"));
    await waitFor(() => removedNotice(laptop).length > 0);
    expect(removedNotice(laptop)).toHaveLength(1);
  });

  test("a sign-in only this environment ever wrote is kept (and still renewed here); the one it made as a key too", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    // Made here before the two meet, and taken by the other: nothing there ever wrote a version of it.
    await laptop.named.set(CODEX, JSON.stringify({ kind: "oauth", accessToken: DUMMIES[2], refreshToken: DUMMIES[3], expiresAt: Date.now() + 3_600_000 }));
    await laptop.mcp.write(OTHER_MCP, mcpToken(DUMMIES[2]!));
    await laptop.named.set("exa-api-key", DUMMIES[1]!);
    await waitFor(() => laptop.signIns.stream.meta(`named:${CODEX}`) !== undefined && laptop.signIns.stream.meta(`named:${OTHER_MCP}`) !== undefined && laptop.keys.stream.meta("named:exa-api-key") !== undefined);
    await w.link("Studio", "Laptop");
    await waitFor(() => studio.signIns.stream.meta(`named:${CODEX}`) !== undefined && studio.inner.items.has("exa-api-key"));
    await w.revoke("Studio", "Laptop");
    await Bun.sleep(300);
    expect((await laptop.named.get(CODEX)) !== null).toBe(true);
    expect((await laptop.mcp.read(OTHER_MCP)) !== null).toBe(true);
    expect(laptop.inner.items.get("exa-api-key")).toBe(DUMMIES[1]!);
    expect(removedNotice(laptop)).toEqual([]);
    // Its own renewal goes on, with its own grant, asking no one.
    expect(await laptop.signIns.router.renew(`named:${CODEX}`, { force: true })).toBe("renewed");
    expect(laptop.grants.n).toBe(1);
    ev("own sign-ins kept", 2);
  });

  test("the last writer isn't the test: a sign-in made elsewhere that this environment renewed last is removed, and one it made that another environment wrote last", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await w.link("Studio", "Laptop");
    // (a) made on Studio; the revoked computer wrote the last version (its own renewal).
    await studio.named.set(CODEX, JSON.stringify({ kind: "oauth", accessToken: DUMMIES[2], refreshToken: DUMMIES[3], expiresAt: Date.now() + 3_600_000 }));
    await waitFor(async () => (await laptop.named.get(CODEX)) !== null);
    await laptop.named.set(CODEX, JSON.stringify({ kind: "oauth", accessToken: DUMMIES[4], refreshToken: DUMMIES[5], expiresAt: Date.now() + 3_600_000 }));
    await laptop.signIns.stream.changed(`named:${CODEX}`);
    await waitFor(() => laptop.signIns.stream.meta(`named:${CODEX}`)?.by === laptop.d.id);
    // (b) made on the revoked computer; the other computer wrote the last version.
    await laptop.named.set(XAI, JSON.stringify({ kind: "oauth", accessToken: DUMMIES[2] }));
    await waitFor(async () => (await studio.named.get(XAI)) !== null);
    await studio.named.set(XAI, JSON.stringify({ kind: "oauth", accessToken: DUMMIES[4] }));
    await studio.signIns.stream.changed(`named:${XAI}`);
    await waitFor(() => laptop.signIns.stream.meta(`named:${XAI}`)?.by === studio.d.id);
    // Settings' "from" follows the last writer: (a) shows none, (b) shows the other computer. The rule below doesn't.
    expect(laptop.keys.origins.fromOf({ store: "named", name: CODEX })).toBeUndefined();
    expect(laptop.keys.origins.fromOf({ store: "named", name: XAI })?.computer).toBeDefined();
    // (c) made on the revoked computer, never written elsewhere.
    await laptop.mcp.write(OTHER_MCP, mcpToken(DUMMIES[2]!));
    await waitFor(() => laptop.signIns.stream.meta(`named:${OTHER_MCP}`) !== undefined);
    await w.revoke("Studio", "Laptop");
    await waitFor(async () => (await laptop.named.get(CODEX)) === null && (await laptop.named.get(XAI)) === null);
    expect((await laptop.mcp.read(OTHER_MCP)) !== null).toBe(true);
    ev("(a) renewed here last: removed", (await laptop.named.get(CODEX)) === null);
    ev("(b) made here, written elsewhere last: removed", (await laptop.named.get(XAI)) === null);
    ev("(c) made here, never written elsewhere: kept", (await laptop.mcp.read(OTHER_MCP)) !== null);
  });

  test("a third environment linked to the removed one keeps its sign-ins: the removals make no version, and nothing the removed one does after reaches it", async () => {
    const w = await world(["Studio", "Laptop", "Third"]);
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    const third = w.get("Third");
    await w.link("Studio", "Laptop");
    await w.link("Studio", "Third");
    await w.link("Laptop", "Third");
    await signInEverything(studio);
    await waitFor(async () => JSON.stringify(await present(laptop)) === JSON.stringify(ALL) && JSON.stringify(await present(third)) === JSON.stringify(ALL));
    await w.revoke("Studio", "Laptop");
    await waitFor(async () => JSON.stringify(await present(laptop)) === JSON.stringify(NONE));
    await Bun.sleep(300);
    expect(await present(third)).toEqual(ALL);
    expect(SIGN_IN_IDS.every((id) => third.signIns.stream.meta(id)?.deleted === false)).toBe(true);
    // A sign-in made on the removed computer afterwards isn't sent on.
    await laptop.named.set(XAI, JSON.stringify({ kind: "oauth", accessToken: DUMMIES[7] }));
    await laptop.signIns.stream.changed(`named:${XAI}`);
    await Bun.sleep(200);
    expect(JSON.parse((await third.named.get(XAI))!).accessToken).toBe(DUMMIES[4]);
    ev("third environment's sign-ins kept", Object.values(await present(third)).filter(Boolean).length);
  });

  test("after it, handing over and claiming do nothing and no role on disk changes", async () => {
    const w = await world(["Studio", "Laptop", "Third"]);
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    // A sign-in made here and never written elsewhere: this computer is its refresher, and it is kept.
    await laptop.named.set(CODEX, JSON.stringify({ kind: "oauth", accessToken: DUMMIES[2], refreshToken: DUMMIES[3], expiresAt: Date.now() + 3_600_000 }));
    await waitFor(() => laptop.signIns.stream.meta(`named:${CODEX}`) !== undefined);
    // And one made on the other computer, which is removed here: its going tells the removal has run.
    await studio.named.set(XAI, JSON.stringify({ kind: "oauth", accessToken: DUMMIES[4] }));
    await w.link("Studio", "Laptop");
    await w.link("Laptop", "Third");
    await waitFor(async () => (await laptop.named.get(XAI)) !== null);
    await w.revoke("Studio", "Laptop");
    // The link's own trigger runs it; wait until it is done (the removed sign-in gone, its renewal "none").
    await waitFor(async () => (await laptop.named.get(XAI)) === null);
    expect(await laptop.signIns.router.renew(`named:${XAI}`, { force: true })).toBe("none");
    const rolesFile = join(laptop.home, "sync", "sign-in-roles.json");
    const before = await Bun.file(rolesFile).text();
    expect(before.includes(laptop.d.id)).toBe(true);
    expect(await laptop.signIns.router.handOver()).toEqual([]);
    expect(await laptop.signIns.router.claimFrom(laptop.d.id)).toEqual([]);
    expect(await Bun.file(rolesFile).text()).toBe(before);
    expect(laptop.signIns.source.refresherOf(`named:${CODEX}`)).toBe(laptop.d.id);
    ev("sign-ins handed over or claimed after the removal", 0);
  });

  test("told again, it does nothing more", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await w.link("Studio", "Laptop");
    await signInEverything(studio);
    await waitFor(async () => JSON.stringify(await present(laptop)) === JSON.stringify(ALL));
    await w.revoke("Studio", "Laptop");
    await waitFor(async () => JSON.stringify(await present(laptop)) === JSON.stringify(NONE));
    await waitFor(() => removedNotice(laptop).length === 1);
    expect(await laptop.signIns.revokedBy()).toEqual([]);
    expect(await laptop.keys.revokedBy(studio.d.id)).toEqual([]);
    expect(removedNotice(laptop)).toHaveLength(1);
  });

  test("a removal that fails is logged by its code and the rest go on", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await w.link("Studio", "Laptop");
    await signInEverything(studio);
    await waitFor(async () => JSON.stringify(await present(laptop)) === JSON.stringify(ALL));
    const del = laptop.inner.delete.bind(laptop.inner);
    laptop.inner.delete = async (name: string) => {
      if (name === CODEX) throw new ContractError("failed", "no, with a dummy value rt-dummy-4-k3v in it");
      return del(name);
    };
    await w.revoke("Studio", "Laptop");
    await waitFor(async () => (await present(laptop)).xai === false && (await present(laptop)).mcp === false);
    expect((await present(laptop)).codex).toBe(true);
    expect(laptop.logs.some((l) => l.includes("removing a named sign-in after the revocation failed (failed)"))).toBe(true);
    expect(laptop.logs.some((l) => l.includes("rt-dummy"))).toBe(false);
    // The log names the kind, never the record's id (an MCP sign-in's id carries its account).
    expect(laptop.logs.some((l) => l.includes(MCP_HEX))).toBe(false);
    // The notice is made after the plugin's and the keys' removals too.
    await waitFor(() => removedNotice(laptop).length === 1);
    expect(removedNotice(laptop)[0]!.text).not.toContain("Codex");
  });
});

describe("a sign-in copy the store calls removed but still holds", () => {
  test("is removed again, and only then said to be gone", async () => {
    const w = await world(["Studio", "Laptop"], { leftRetryMs: 50 });
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await w.link("Studio", "Laptop");
    await signInEverything(studio);
    await waitFor(async () => JSON.stringify(await present(laptop)) === JSON.stringify(ALL));
    let kept = 1;
    const del = laptop.inner.delete.bind(laptop.inner);
    laptop.inner.delete = async (name: string) => (name === CODEX && kept-- > 0 ? true : del(name));
    await w.revoke("Studio", "Laptop");
    await waitFor(() => laptop.logs.some((l) => l.includes("a named sign-in is still here after it was removed; it is tried again")));
    await waitFor(async () => (await present(laptop)).codex === false);
    await waitFor(() => removedNotice(laptop).some((n) => n.text.includes("Codex")));
  });

  test("the person's own, made there in between, stays", async () => {
    const w = await world(["Studio", "Laptop"], { leftRetryMs: 300 });
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await w.link("Studio", "Laptop");
    await signInEverything(studio);
    await waitFor(async () => JSON.stringify(await present(laptop)) === JSON.stringify(ALL));
    let removals = 0;
    const del = laptop.inner.delete.bind(laptop.inner);
    laptop.inner.delete = async (name: string) => (name === CODEX && removals++ === 0 ? true : del(name));
    await w.revoke("Studio", "Laptop");
    await waitFor(() => laptop.logs.some((l) => l.includes("a named sign-in is still here after it was removed; it is tried again")));
    const own = JSON.stringify({ ...JSON.parse(laptop.inner.items.get(CODEX)!) as object, refreshToken: "rt-dummy-own" });
    await laptop.named.set(CODEX, own);
    await waitFor(() => !readdirSync(join(laptop.home, "sync")).includes("sign-ins-left.json"));
    expect(removals).toBe(1);
    expect(laptop.inner.items.get(CODEX)).toBe(own);
    expect(removedNotice(laptop).some((n) => n.text.includes("Codex"))).toBe(false);
  });
});

describe("the removed environment's notice names the keys and the sign-ins it removed", () => {
  test("one notice, kind and environment as before, with the keys and the sign-ins named", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await w.link("Studio", "Laptop");
    await signInEverything(studio);
    await studio.named.set("openai:default", apiKey(DUMMIES[0]!));
    await waitFor(async () => JSON.stringify(await present(laptop)) === JSON.stringify(ALL) && laptop.inner.items.has("openai:default"));
    await w.revoke("Studio", "Laptop");
    await waitFor(() => removedNotice(laptop).length > 0);
    await Bun.sleep(100);
    expect(laptop.notices.filter((n) => n.kind.startsWith("keys-"))).toHaveLength(1);
    expect(laptop.notices.find((n) => n.kind === "keys-removed-revoked")).toEqual({
      kind: "keys-removed-revoked",
      text: `This environment was removed from your devices on another of your environments, so the keys and sign-ins it had from your other environments were removed here: OpenAI API key, Codex sign-in, xAI sign-in, ${PLUGIN_NAME} sign-in, ${MCP_NAME} MCP sign-in.`,
      where: { computer: studio.d.registry.self().computer ?? "Studio" },
    });
  });

  test("a keys-only removal prints a long key name whole: the sentence is the one it always was", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await w.link("Studio", "Laptop");
    const secret = "IMAP_PASSWORD_FOR_THE_VERY_LONG_NAMED_MAILBOX";
    const name = `${PLUGIN_NAME} ${secret}`;
    expect([...name].length).toBeGreaterThan(40);
    await studio.contract.set(pluginRef(secret), DUMMIES[1]!);
    await waitFor(() => laptop.keys.stream.meta(`plugin:${PLUGIN}:${secret}`) !== undefined);
    await w.revoke("Studio", "Laptop");
    await waitFor(() => removedNotice(laptop).length > 0);
    expect(removedNotice(laptop)[0]!.text).toBe(`This environment was removed from your devices on another of your environments, so the keys it had from your other environments were removed here: ${name}.`);
  });

  test("only sign-ins removed: the notice is there, naming them", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await w.link("Studio", "Laptop");
    await studio.named.set(CODEX, JSON.stringify({ kind: "oauth", accessToken: DUMMIES[2], refreshToken: DUMMIES[3], expiresAt: Date.now() + 3_600_000 }));
    await waitFor(async () => (await laptop.named.get(CODEX)) !== null);
    await w.revoke("Studio", "Laptop");
    await waitFor(() => removedNotice(laptop).length > 0);
    expect(removedNotice(laptop)[0]!.text).toBe("This environment was removed from your devices on another of your environments, so the keys and sign-ins it had from your other environments were removed here: Codex sign-in.");
  });

  test("many names: as many as fit within the notice's limit, then \"and N more\", the end of the sentence whole", async () => {
    const w = await world(["Studio", "Laptop"]);
    const studio = w.get("Studio");
    const laptop = w.get("Laptop");
    await w.link("Studio", "Laptop");
    const total = 40;
    for (let i = 1; i <= total; i++) await studio.contract.set(pluginRef(`IMAP_PASSWORD_${String(i).padStart(2, "0")}`), DUMMIES[1]!);
    await waitFor(() => laptop.keys.heldItems().length === total);
    await w.revoke("Studio", "Laptop");
    await waitFor(() => removedNotice(laptop).length > 0);
    const text = removedNotice(laptop)[0]!.text;
    expect([...text].length).toBeLessThanOrEqual(400);
    expect(/, and \d+ more\.$/.test(text)).toBe(true);
    ev("characters in the removed environment's notice", [...text].length);
  });
});

describe("the sentence helpers", () => {
  test("names are given once, and an MCP sign-in is one name however many of its items are listed", () => {
    const r = heldNames([
      { store: "named", name: MCP }, { store: "named", name: MCP_CLIENT }, { store: "named", name: MCP_SECRET },
      { store: "named", name: CODEX }, { store: "named", name: CODEX },
    ], { mcpName: () => MCP_NAME });
    expect(r.names).toEqual(["Codex sign-in", `${MCP_NAME} MCP sign-in`]);
    expect(r.signIns).toBe(2);
    const two = heldNames([{ store: "named", name: "mcp-oauth:aaaaaaaaaaaaaaaa" }, { store: "named", name: "mcp-oauth:bbbbbbbbbbbbbbbb" }]);
    expect(two.names).toEqual(["2 MCP sign-ins"]);
  });

  test("the sentence fits its limit with its last words whole", () => {
    const names = Array.from({ length: 50 }, (_, i) => `Name number ${i}`);
    const s = sentenceWithNames("Head: ", names, " Tail.", 120);
    expect([...s].length).toBeLessThanOrEqual(120);
    expect(s.endsWith(", and 30 more Tail.") || /, and \d+ more Tail\.$/.test(s)).toBe(true);
    expect(sentenceWithNames("Head: ", ["a", "b"], " Tail.", 120)).toBe("Head: a, b Tail.");
  });
});
