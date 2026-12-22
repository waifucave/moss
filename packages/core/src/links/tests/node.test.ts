// The links as the daemon owns them (lane J's ask): two daemons' links on temp homes pair, link, survive a restart
// with the same identity and pairing, and hand lane J's computer node its transport, registry and tree name.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { SystemClock } from "../../clock/system-clock";
import { MemoryNetwork } from "../memory-wire";
import type { SecretStore as NamedSecretStore } from "../../auth/secret-store";
import type { NoticeInput } from "../../engine-notices/store";
import { notifyingSecretStore } from "../../sync/keys";
import { computerNodeLinks, type DeviceLinks, startDeviceLinks, startKeySync } from "../node";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

async function daemon(net: MemoryNetwork, name: string, home = mkdtempSync(join(tmpdir(), "moss-h-node-")), store = new MemorySecretStore()) {
  const links = await startDeviceLinks({ home, store, clock, self: { name, os: "macos" }, wire: (key) => net.endpoint(key.publicKey) });
  stops.push(() => links.close());
  return { links, home, store };
}

async function pair(a: DeviceLinks, b: DeviceLinks) {
  const view = await a.pairing.begin();
  const joined = await b.pairing.join(view.qr!);
  await waitFor(() => a.pairing.get(view.pairingId)?.status === "words");
  await Promise.all([a.pairing.confirm(view.pairingId, joined.words!, { terminal: true }), b.pairing.confirm(view.pairingId, joined.words!, { terminal: true })]);
  await waitFor(() => a.registry.get(b.key.id) !== undefined && b.registry.get(a.key.id) !== undefined);
}

describe("the daemon's links", () => {
  test("two daemons pair and link; a restart keeps the identity and the pairing, and links again", async () => {
    const net = new MemoryNetwork();
    const a = await daemon(net, "Studio");
    const b = await daemon(net, "Laptop");
    await pair(a.links, b.links);
    b.links.transport.handle("who", () => "laptop");
    expect(await (await a.links.transport.connect(b.links.key.id)).request<string>("who", null)).toBe("laptop");

    const id = b.links.key.id;
    await b.links.close();
    const again = await daemon(net, "Laptop", b.home, b.store);
    expect(again.links.key.id).toBe(id);
    expect(again.links.registry.get(a.links.key.id)?.revokedAt).toBeUndefined();
    again.links.transport.handle("who", () => "laptop again");
    const link = await a.links.transport.connect(id);
    await waitFor(() => link.view().up);
    expect(await link.request<string>("who", null)).toBe("laptop again");
  });

  test("the links register the lease's renew with the update gate, and hand lane J's node the memory hook and the lease", async () => {
    const net = new MemoryNetwork();
    const hooks = new Set<() => Promise<void> | void>();
    const updateGate = { beforeRestart: (fn: () => Promise<void> | void) => (hooks.add(fn), () => void hooks.delete(fn)) };
    const links = await startDeviceLinks({
      home: mkdtempSync(join(tmpdir(), "moss-h-node-")), store: new MemorySecretStore(), clock, self: { name: "Studio", os: "macos" },
      wire: (key) => net.endpoint(key.publicKey), updateGate,
    });
    expect(hooks.size).toBe(1);
    // A lone computer's lease is its own (no record to renew): the hook is a no-op there, never a failure.
    await Promise.all([...hooks].map((fn) => fn()));
    expect(typeof computerNodeLinks(links).memoryChanged).toBe("function");
    // Lane J's node takes the lease too (its fencing token on acts between computers): a lone computer's carries none.
    const lease = computerNodeLinks(links).lease;
    expect(lease).not.toBeNull();
    expect(lease!.self).toBe(links.key.id);
    expect(lease!.state().scope).toBeUndefined();
    // Without a main computer here (no group yet), the node is told so: `null`, never left out (lane J's #237).
    const bare = await startDeviceLinks({
      home: mkdtempSync(join(tmpdir(), "moss-h-node-")), store: new MemorySecretStore(), clock, self: { name: "Bare", os: "macos" },
      wire: (key) => net.endpoint(key.publicKey), mainComputer: false,
    });
    stops.push(() => bare.close());
    expect(computerNodeLinks(bare).lease).toBeNull();
    await links.close();
    expect(hooks.size).toBe(0);
  });

  test("lane J's environment node gets the transport, the registry and this environment's tree name", async () => {
    const net = new MemoryNetwork();
    const a = await daemon(net, "Studio");
    const handoff = computerNodeLinks(a.links);
    expect(handoff.self).toEqual({ name: "Studio", device: a.links.key.id });
    expect(handoff.transport).toBe(a.links.transport);
    expect(handoff.devices.self().computer).toBe("Studio");
    expect(a.links.registry.boxKey(a.links.key.id)).toBe(a.links.boxKey.publicKeyBase64Url);
  });

  test("the revoke door's own registry tells the key sync, which says once what the removed environment held", async () => {
    const net = new MemoryNetwork();
    const a = await daemon(net, "Studio");
    const b = await daemon(net, "Laptop");
    await pair(a.links, b.links);
    // The key sync as the daemon starts it, on these real links: a key in the named store, a sign-in the sign-in stream holds.
    const items = new Map([["openai:default", JSON.stringify({ kind: "api-key", key: "sk-dummy-1" })]]);
    const inner: NamedSecretStore = { get: async (n) => items.get(n) ?? null, set: async (n, v) => void items.set(n, v), delete: async (n) => items.delete(n) };
    const notices: NoticeInput[] = [];
    const sync = await startKeySync(a.links, {
      home: a.home, contract: a.store, named: notifyingSecretStore(inner), notices: { add: (n) => notices.push(n) }, scanEveryMs: 0,
      moreHeld: () => [{ store: "named", name: "codex-oauth:default" }],
    });
    stops.push(() => sync.close());
    // The door's registry (what `devices.revoke` is handed), not the plain one.
    await a.links.revokeOptions().registry.revoke(b.links.key.id);
    expect(notices).toEqual([{
      kind: "keys-held-revoked",
      text: "You removed an environment from your devices. It held copies of these keys and sign-ins: OpenAI API key, Codex sign-in. If that environment is no longer yours, change these keys and sign out of these sign-ins at their providers.",
      where: { computer: "Laptop" },
    }]);
    console.log(`[evidence] notices of the kind after the door's revoke: ${notices.length}`);
    // A second revoke through the door (already revoked) tells the listener again but makes no second notice.
    await a.links.revokeOptions().registry.revoke(b.links.key.id);
    expect(notices).toHaveLength(1);
  });
});

async function waitFor(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(10);
  }
}
