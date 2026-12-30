// Pairing without an account: the QR and the short code, the four words, the card, the pair credential and the group
// at the handshake (a local stand-in for lane I's service), and three devices that pair and then link.
import { PAIRING_REMOVED_THERE } from "@waifucave/moss-protocol";
import { fsWriteIo } from "../../file-writes";
import { afterEach, describe, expect, test } from "bun:test";
import { hkdfSync } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isContractError } from "../../contracts/common";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import type { Secret, SecretMeta, SecretRef } from "../../contracts/secret-store";
import { FileDeviceRegistry } from "../../devices/registry";
import { fromBase64Url, toBase64Url } from "../../identity/bytes";
import { decode, encode } from "../codec";
import { DeviceKey } from "../../identity/device-key";
import { generateEd25519 } from "../../identity/keys";
import { SystemClock } from "../../clock/system-clock";
import { EFF_SHORT_WORDLIST } from "../../identity/wordlist";
import { retryRevokes, revokeDevice } from "../../devices/account-devices";
import { groupKeyRef, HandshakeClient, openPairBox, pairKeyRef, pairSecretRef, sealPairBox } from "../handshake";
import { type FakeHandshake, startFakeHandshake } from "../handshake-fake";
import { MemoryNetwork } from "../memory-wire";
import { rewritingHello } from "./rewriting-hello";
import { FrameReader, frame } from "../frames";
import type { WireConn, WireEndpoint } from "../wire";
import { formatCode, MemoryRendezvous, PairingService, parseCode } from "../pairing";
import { MossLinkTransport } from "../transport";

const clock = new SystemClock();
let cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.reverse()) await f();
  cleanup = [];
});

/** A store whose writes of some items wait until `slowSet` lets them go (a disk slow to flush): the write lands after. */
class SlowSecretStore extends MemorySecretStore {
  constructor(private readonly slowSet: (ref: SecretRef) => Promise<void> | undefined) { super(); }
  override async set(ref: SecretRef, value: string | Secret, opts: { synced?: boolean } = {}): Promise<SecretMeta> {
    await this.slowSet(ref);
    return super.set(ref, value, opts);
  }
}

type Gate = { method: "registerPair" | "joinGroup" | "removeGroupMember"; wait: () => Promise<void>; unreachable?: readonly string[] };

/** A handshake client whose `method` waits for `wait()` before it asks the service (a slow answer); the methods named
 *  `unreachable` fail as with no network. */
function gatedHandshake(c: HandshakeClient, gate: Gate): HandshakeClient {
  return new Proxy(c, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (typeof v !== "function") return v;
      if (typeof prop === "string" && gate.unreachable?.includes(prop)) return async () => { throw new Error("no network"); };
      if (prop !== gate.method) return v.bind(target);
      return async (...args: unknown[]) => { await gate.wait(); return (v as (...a: unknown[]) => unknown).apply(target, args); };
    },
  });
}

async function device(net: MemoryNetwork, name: string, opts: { store?: MemorySecretStore; hs?: FakeHandshake; rendezvous?: MemoryRendezvous; account?: string; kind?: "phone"; os?: "ios" | "android"; app?: "moss" | "code"; rewriteHello?: (device: Record<string, unknown>, hello: Record<string, unknown>) => void; heard?: (message: unknown) => void; clockOffsetMs?: number; slowSet?: (ref: SecretRef) => Promise<void> | undefined; gate?: Gate; log?: (line: string) => void; onMerged?: (old: { id: string }, via: string) => void } = {}) {
  const store = opts.store ?? (opts.slowSet ? new SlowSecretStore(opts.slowSet) : new MemorySecretStore());
  const key = await DeviceKey.loadOrCreate(store);
  const home = mkdtempSync(join(tmpdir(), "moss-h-pair-"));
  const registry = await FileDeviceRegistry.open({ home, key, clock, self: { name, os: opts.os ?? "macos", ...(opts.kind ? { kind: opts.kind } : {}), ...(opts.app ? { app: opts.app } : {}) } });
  const wire = opts.rewriteHello ? rewritingHello(net.endpoint(key.publicKey), opts.rewriteHello, opts.heard) : net.endpoint(key.publicKey);
  const client = opts.hs ? new HandshakeClient({ baseUrl: opts.hs.url, clock }) : undefined;
  const handshake = client && opts.gate ? gatedHandshake(client, opts.gate) : client;
  const devClock = opts.clockOffsetMs ? { ...clock, now: () => clock.now() + opts.clockOffsetMs!, monotonic: () => clock.monotonic(), setTimeout: clock.setTimeout.bind(clock), clearTimeout: clock.clearTimeout.bind(clock), status: () => clock.status() } : clock;
  const pairing = new PairingService({
    self: key, registry, wire, clock: devClock, store, selfTarget: () => ({ relay: "https://relay.test/" }), account: () => opts.account ?? null,
    ...(handshake ? { handshake } : {}), ...(opts.rendezvous ? { rendezvous: opts.rendezvous } : {}), ...(opts.log ? { log: opts.log } : {}), ...(opts.onMerged ? { onMerged: opts.onMerged } : {}),
  });
  cleanup.push(() => pairing.close());
  return { name, home, store, key, registry, wire, pairing, client };
}
type Dev = Awaited<ReturnType<typeof device>>;

/** Runs a pairing to its words; returns both sides' words. */
async function toWords(host: Dev, joiner: Dev, use: "qr" | "code" = "qr") {
  const view = await host.pairing.begin();
  const joined = await joiner.pairing.join(use === "qr" ? view.qr! : view.code!);
  await waitFor(() => host.pairing.get(view.pairingId)?.status === "words");
  return { id: view.pairingId, hostWords: host.pairing.get(view.pairingId)!.view.words!, joinerWords: joined.words! };
}

async function pairBoth(host: Dev, joiner: Dev, use: "qr" | "code" = "qr") {
  const w = await toWords(host, joiner, use);
  expect(w.hostWords).toEqual(w.joinerWords);
  const done = [paired(host, w.id), paired(joiner, w.id)];
  await Promise.all([host.pairing.confirm(w.id, w.hostWords, { terminal: true }), joiner.pairing.confirm(w.id, w.joinerWords, { terminal: true })]);
  await Promise.all(done);
  return w;
}

/** Resolves when the pairing finished on this device: added, credential kept, group joined. */
function paired(d: Dev, id: string): Promise<void> {
  return new Promise((resolve) => {
    if (d.pairing.get(id)?.status === "paired") return resolve();
    const off = d.pairing.watch((c) => {
      if (c.type === "changed" && c.pairing.view.pairingId === id && c.pairing.status === "paired") {
        off();
        resolve();
      }
    });
  });
}

async function waitFor(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}

describe("pairing", () => {
  test("each side is told that it is paired once its own drive holds the pairing; one whose drive refuses it is told so, and isn't paired", async () => {
    const real = fsWriteIo.flush!;
    try {
      for (const refuses of [false, true]) {
        const net = new MemoryNetwork();
        const a = await device(net, "Studio"), b = await device(net, "Laptop"), w = await toWords(a, b);
        const drive = Promise.withResolvers<void>();
        fsWriteIo.flush = async (path, kind) => { await drive.promise; if (refuses) throw new Error("no space left"); return real(path, kind); };
        const confirmed = [a, b].map((d) => d.pairing.confirm(w.id, w.hostWords, { terminal: true }).then(() => "told", (e: Error) => e.message));
        await Bun.sleep(80);
        expect([a, b].map((d) => d.pairing.get(w.id)?.status)).toEqual(["confirmed", "confirmed"]);
        drive.resolve();
        const said = await Promise.all(confirmed);
        await Bun.sleep(30);
        if (refuses) {
          expect([a, b].map((d) => [d.pairing.get(w.id)?.status, d.registry.list().length])).toEqual([["failed", 1], ["failed", 1]]);
          expect(said.some((x) => x !== "told")).toBe(true);
        } else {
          await waitFor(() => [a, b].every((d) => d.pairing.get(w.id)?.status === "paired" && d.registry.list().length === 2));
        }
        fsWriteIo.flush = real;
      }
    } finally { fsWriteIo.flush = real; }
  });

  test("a failed second credential write ends the wait, removes the partial pair and allows Cancel", async () => {
    const net = new MemoryNetwork();
    const host = await device(net, "Studio", { account: "account" });
    const joining = await device(net, "Laptop", {
      slowSet: (ref) => ref.name.startsWith("pair:") && ref.name.endsWith(":secret") ? Promise.reject(new Error("storage unavailable")) : undefined,
    });
    const view = await host.pairing.begin();
    const joined = await joining.pairing.join(view.qr!, { appJoin: true });
    const id = view.pairingId;
    await waitFor(() => host.pairing.get(id)?.status === "words");
    await host.pairing.confirm(id, joined.words!, { terminal: true });
    await waitFor(() => joining.pairing.get(id)?.status === "failed");
    expect(joining.pairing.get(id)?.error).toBe("the pairing could not be completed");
    await joining.pairing.cancel(id);
    expect(joining.pairing.get(id)).toBeUndefined();
    expect(joining.registry.get(host.key.id)).toBeUndefined();
    expect(joining.registry.pairs()).toEqual([]);
    expect((await joining.store.list({ kind: "device" })).filter((m) => m.ref.name.startsWith("pair:"))).toEqual([]);
    await waitFor(() => host.registry.get(joining.key.id) !== undefined);
    const retry = await host.pairing.begin();
    await expect(joining.pairing.join(retry.qr!, { appJoin: true })).rejects.toThrow("remove “Laptop”");
    expect(host.registry.get(joining.key.id)?.revokedAt).toBeUndefined();
    expect(joining.registry.get(host.key.id)).toBeUndefined();
  });

  test("when only the joiner still lists the host the retry names the local entry to remove", async () => {
    const net = new MemoryNetwork();
    const host = await device(net, "Studio"), laptop = await device(net, "Laptop");
    await pairBoth(host, laptop);
    // Reopen with the same device identity and a missing local registry.
    await host.pairing.close();
    const reopened = await device(net, "Studio", { store: host.store });
    const retry = await reopened.pairing.begin();
    await expect(laptop.pairing.join(retry.qr!, { appJoin: true })).rejects.toThrow("here, remove “Studio”");
    expect(laptop.registry.get(host.key.id)?.revokedAt).toBeUndefined();
    expect(reopened.registry.get(laptop.key.id)).toBeUndefined();
  });

  test("a device removed in the same step its pair is recorded: the record is refused, the pairing ends refused, and the pair's items are gone", async () => {
    const net = new MemoryNetwork();
    const a = await device(net, "Studio");
    const b = await device(net, "Laptop");
    // The removal lands right as B records the pair.
    const addPair = b.registry.addPair.bind(b.registry);
    b.registry.addPair = (rec) => { void b.registry.revoke(rec.peer); return addPair(rec); };
    const w = await toWords(a, b);
    await a.pairing.confirm(w.id, w.hostWords, { terminal: true });
    await Bun.sleep(30);
    const outcome = await b.pairing.confirm(w.id, w.joinerWords, { terminal: true }).then(() => "finished", (e: unknown) => e);
    expect(isContractError(outcome) && outcome.code === "refused").toBe(true);
    expect(b.pairing.get(w.id)?.status).toBe("failed");
    expect(b.registry.pairs()).toEqual([]);
    expect((await b.store.list({ kind: "device" })).map((m) => m.ref.name).filter((n) => n.startsWith("pair:"))).toEqual([]);
  });

  // The service's answers are waited for while the engine serves requests: a device removed meanwhile (by the user's
  // revoke) is never bound into the group nor marked paired, nothing written for its pairing is kept, and the pairing is refused.
  async function revokedWhileAsked(gate: Omit<Gate, "wait">) {
    const hs = startFakeHandshake();
    cleanup.push(() => hs.stop());
    const net = new MemoryNetwork();
    let reached!: () => void, release!: () => void;
    const asking = new Promise<void>((r) => { reached = r; });
    const held = new Promise<void>((r) => { release = r; });
    const logged: string[] = [];
    const a = await device(net, "Studio", { hs });
    const b = await device(net, "Laptop", { hs, gate: { ...gate, wait: () => { reached(); return held; } }, log: (l) => logged.push(l) });
    const w = await toWords(a, b);
    await a.pairing.confirm(w.id, w.hostWords, { terminal: true });
    await waitFor(() => a.registry.group() !== undefined);
    const group = a.registry.group()!.id;
    // A's confirm reaches B first, so B's own confirm finishes the pairing (and answers with its outcome).
    await Bun.sleep(30);
    const bConfirm = b.pairing.confirm(w.id, w.joinerWords, { terminal: true }).then(() => "finished", (e: unknown) => e);
    await asking;
    await revokeDevice({ registry: b.registry, store: b.store, handshake: b.client! }, a.key.id);
    release();
    const outcome = await bConfirm;
    expect(isContractError(outcome) && outcome.code === "refused").toBe(true);
    expect(b.pairing.get(w.id)?.status).toBe("failed");
    expect(b.pairing.get(w.id)?.error).toBe("the device was removed while its pairing was being written down");
    expect(b.registry.group()).toBeUndefined();
    expect(await b.store.get(groupKeyRef(group))).toBeNull();
    expect((await b.store.list({ kind: "device" })).map((m) => m.ref.name).filter((n) => n.startsWith("pair:"))).toEqual([]);
    return { hs, group, logged, pairId: b.registry.pairs()[0]?.pairId };
  }

  test("a device removed while the service registers its pair is refused: the pair the service took is ended there, nothing is kept, and no group is joined", async () => {
    const { hs, group, pairId } = await revokedWhileAsked({ method: "registerPair" });
    expect(pairId).toBeDefined();
    expect(hs.ended.has(pairId!)).toBe(true);
    expect(hs.groups.get(group)?.members.size).toBe(1);
  });

  test("a device removed while the service takes the join is refused: this environment leaves that group at the service, its key is gone, no member key is bound and no group is set", async () => {
    const { hs, group, logged } = await revokedWhileAsked({ method: "joinGroup" });
    expect(hs.groups.get(group)?.members.size).toBe(1);
    expect(logged).toEqual([]);
  });

  test("the same, when leaving the joined group can't reach the service: the key still goes, no group is set, the pairing is refused, and one line says the leave didn't go through", async () => {
    const { hs, group, logged } = await revokedWhileAsked({ method: "joinGroup", unreachable: ["removeGroupMember"] });
    expect(hs.groups.get(group)?.members.size).toBe(2);
    expect(logged).toEqual(["[pairing] leaving the group joined for a removed device didn't go through at the service; its key here is deleted"]);
  });

  // Read only what reached the disk. Reopening the original path here
  // would also read the current process's pending write queue.
  async function restartFromDisk(d: Dev) {
    const home = mkdtempSync(join(tmpdir(), "moss-h-restart-"));
    mkdirSync(join(home, "devices"));
    copyFileSync(join(d.home, "devices", "registry.json"), join(home, "devices", "registry.json"));
    return FileDeviceRegistry.open({ home, key: d.key, clock, self: { name: d.name } });
  }

  for (const fault of ["new key", "pending save", "old key deletion", "last save", "lost reply", "offline after move"] as const) {
    test("moving between two groups keeps one usable membership through a restart: " + fault, async () => {
      const hs = startFakeHandshake({ registrationsPerMinute: 100 });
      cleanup.push(() => hs.stop());
      const net = new MemoryNetwork();
      const host = await device(net, "Studio", { hs }), laptop = await device(net, "Laptop", { hs });
      await pairBoth(host, await device(net, "Mini", { hs }));
      await pairBoth(laptop, await device(net, "Server", { hs }));
      const old = laptop.registry.group()!, next = host.registry.group()!.id;
      const flush = fsWriteIo.flush!, write = laptop.store.set.bind(laptop.store);
      const erase = laptop.store.delete.bind(laptop.store), service = laptop.client!;
      const submit = service.joinGroup.bind(service), read = service.readGroup.bind(service);
      let hit = false, offline = false;
      service.readGroup = async (id, signer) => {
        if (offline) throw new Error("offline");
        return read(id, signer);
      };
      const before = fault === "new key" || fault === "pending save";
      laptop.store.set = async (ref, value, options) => {
        if (fault === "new key" && ref.name === groupKeyRef(next).name) { hit = true; throw new Error("no room"); }
        return write(ref, value, options);
      };
      laptop.store.delete = async (ref) => {
        if (fault === "old key deletion" && ref.name === groupKeyRef(old.id).name) { hit = true; throw new Error("busy"); }
        return erase(ref);
      };
      fsWriteIo.flush = async (path, kind) => {
        if (kind === "file" && path.startsWith(laptop.home) && (fault === "pending save" || fault === "last save")) {
          const state = JSON.parse(readFileSync(path, "utf8")) as { group?: { id: string; pendingJoin?: unknown } };
          if (state.group?.id === next && (fault === "pending save") === !!state.group.pendingJoin) {
            hit = true;
            throw new Error("no room");
          }
        }
        return flush(path, kind);
      };
      let staged: FileDeviceRegistry | undefined;
      service.joinGroup = async (id, body) => {
        const accepted = await submit(id, body);
        staged = await restartFromDisk(laptop);
        if (fault === "lost reply" || fault === "offline after move") {
          hit = true;
          offline = fault === "offline after move";
          throw new Error("answer lost");
        }
        return accepted;
      };
      try {
        const w = await toWords(host, laptop);
        await host.pairing.confirm(w.id, w.hostWords, { terminal: true });
        await laptop.pairing.confirm(w.id, w.joinerWords, { terminal: true }).catch(() => undefined);
        await waitFor(() => ["paired", "failed"].includes(laptop.pairing.get(w.id)?.status ?? ""));
        expect(hit).toBe(true);
        expect(laptop.pairing.get(w.id)?.status).toBe(before || fault === "last save" ? "failed" : "paired");
        const expected = before ? old.id : next;
        if (offline) {
          expect(laptop.registry.group()?.id).toBe(old.id);
          const interrupted = await restartFromDisk(laptop);
          expect(interrupted.group()).toMatchObject({ id: next, pendingJoin: { from: old.id } });
          expect(await laptop.store.get(groupKeyRef(next))).not.toBeNull();
          offline = false;
          await laptop.pairing.retryRegistrations();
        }
        expect(laptop.registry.group()?.id).toBe(expected);
        expect(hs.groups.get(expected)?.members.has(old.ownKey)).toBe(true);
        expect(hs.groups.get(before ? next : old.id)?.members.has(old.ownKey)).toBe(false);
        expect(await laptop.store.get(groupKeyRef(expected))).not.toBeNull();
        const reopened = await restartFromDisk(laptop);
        expect(reopened.group()).toMatchObject({ id: expected, ownKey: old.ownKey });
        if (before) expect(staged).toBeUndefined();
        else {
          expect(staged?.group()).toMatchObject({ id: next, ownKey: old.ownKey, pendingJoin: { from: old.id } });
          expect(reopened.groupLeft(old.id)?.how).toBe("moved");
        }
        if (fault === "last save") {
          const resumed = new PairingService({ self: laptop.key, registry: reopened, store: laptop.store, clock,
            wire: new MemoryNetwork().endpoint(laptop.key.publicKey), selfTarget: () => ({}), account: () => null, handshake: service });
          cleanup.push(() => resumed.close());
          await resumed.retryRegistrations();
          expect(reopened.group()?.pendingJoin).toBeUndefined();
          expect(reopened.group()?.id).toBe(next);
          expect(await laptop.store.get(groupKeyRef(next))).not.toBeNull();
        }
      } finally {
        fsWriteIo.flush = flush;
      }
    }, 20_000);
  }

  test("a merge whose host is removed while this environment leaves its old group: the join is undone after its group was set, that group is let go, no member key is bound, and the pairing is refused", async () => {
    // Four devices pairing register more than the service's default ten a minute.
    const hs = startFakeHandshake({ registrationsPerMinute: 100 });
    cleanup.push(() => hs.stop());
    const net = new MemoryNetwork();
    let reached!: () => void, release!: () => void;
    const leaving = new Promise<void>((r) => { reached = r; });
    const held = new Promise<void>((r) => { release = r; });
    // Two groups first: the studio's (with the mini) and the laptop's (with the server).
    const a = await device(net, "Studio", { hs });
    const d = await device(net, "Mini", { hs });
    // The merge's notice (the group keeper invites the old group's other computers to follow on it).
    const merged: string[] = [];
    const b = await device(net, "Laptop", { hs, gate: { method: "removeGroupMember", wait: () => { reached(); return held; } }, onMerged: (old) => merged.push(old.id) });
    const c = await device(net, "Server", { hs });
    await pairBoth(a, d);
    await pairBoth(b, c);
    const hostGroup = a.registry.group()!.id;
    const oldGroup = b.registry.group()!.id;
    expect(oldGroup).not.toBe(hostGroup);
    await waitFor(() => hs.groups.get(hostGroup)?.members.size === 2);
    // The studio hosts the laptop: the laptop's group merges into the studio's. While the laptop takes itself out of its
    // old group at the service (after the service took its join), the user removes the studio on the laptop.
    const w = await toWords(a, b);
    await a.pairing.confirm(w.id, w.hostWords, { terminal: true });
    await Bun.sleep(30);
    const bConfirm = b.pairing.confirm(w.id, w.joinerWords, { terminal: true }).then(() => "finished", (e: unknown) => e);
    await leaving;
    expect(hs.groups.get(hostGroup)?.members.size).toBe(3);
    await revokeDevice({ registry: b.registry, store: b.store, handshake: b.client! }, a.key.id);
    release();
    const outcome = await bConfirm;
    expect(isContractError(outcome) && outcome.code === "refused").toBe(true);
    expect(b.pairing.get(w.id)?.status).toBe("failed");
    expect(b.pairing.get(w.id)?.error).toBe("the device was removed while its pairing was being written down");
    // The old group was left (the move went that far); the group set for the merge is let go, here and at the service.
    expect(b.registry.groupLeft(oldGroup)?.how).toBe("moved");
    expect(b.registry.groupLeft(hostGroup)?.how).toBe("left");
    expect(b.registry.group()).toBeUndefined();
    expect(hs.groups.get(hostGroup)?.members.size).toBe(2);
    expect(await b.store.get(groupKeyRef(hostGroup))).toBeNull();
    // The pair with the studio is ended and its items gone; the one with the server stays.
    const withStudio = b.registry.pairs().find((x) => x.peer === a.key.id)!;
    expect(withStudio.endedAt).toBeDefined();
    expect(await b.store.get(pairKeyRef(withStudio.pairId))).toBeNull();
    expect(await b.store.get(pairSecretRef(withStudio.pairId))).toBeNull();
    expect(b.registry.pairWith(c.key.id)).toBeDefined();
    // No merge notice went out: the old group's other computers are never invited into a group this one let go.
    expect(merged).toEqual([]);
  });

  // The store's writes wait on the disk while the engine serves requests, and the device is in the lists from the add on:
  // the person can remove it while its pair's items are still being written. Both ways the finish runs: from the confirm
  // (the other side confirmed first) and from the reader of the other side's confirm (this side confirmed first).
  for (const order of ["the confirm", "the other side's confirm"] as const) {
    test(`a device removed while its pairing is being written down (finished by ${order}): the pairing ends refused, no pair is recorded, the items it wrote are gone, nothing is left unhandled`, async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (e: unknown) => { unhandled.push(e); };
      process.on("unhandledRejection", onUnhandled);
      cleanup.push(() => { process.off("unhandledRejection", onUnhandled); });
      const net = new MemoryNetwork();
      const a = await device(net, "Studio");
      let reached!: () => void, release!: () => void;
      const writing = new Promise<void>((r) => { reached = r; });
      const gate = new Promise<void>((r) => { release = r; });
      const b = await device(net, "Laptop", { slowSet: (ref) => (ref.name.startsWith("pair:") ? (reached(), gate) : undefined) });
      const w = await toWords(a, b);
      let bConfirm: Promise<unknown>;
      if (order === "the confirm") {
        // A confirms first (its confirm returns once sent: it has not heard B's yet), and its confirm reaches B before B's own.
        await a.pairing.confirm(w.id, w.hostWords, { terminal: true });
        await Bun.sleep(30);
        bConfirm = b.pairing.confirm(w.id, w.joinerWords, { terminal: true }).then(() => "finished", (e: unknown) => e);
      } else {
        bConfirm = b.pairing.confirm(w.id, w.joinerWords, { terminal: true }).then(() => "finished", (e: unknown) => e);
        expect(await bConfirm).toBe("finished"); // sent; B finishes when A's confirm arrives
        void a.pairing.confirm(w.id, w.hostWords, { terminal: true }).catch(() => undefined);
      }
      await writing;
      // B lists A already (the add came first); the person removes it while the pair's items are being written.
      expect(b.registry.get(a.key.id)?.revokedAt).toBeUndefined();
      await b.registry.revoke(a.key.id);
      release();
      await waitFor(() => b.pairing.get(w.id)?.status === "failed");
      const outcome = await bConfirm;
      if (order === "the confirm") expect(isContractError(outcome) && outcome.code === "refused").toBe(true);
      expect(b.pairing.get(w.id)?.error).toBe("the device was removed while its pairing was being written down");
      expect(b.registry.pairs()).toEqual([]);
      expect((await b.store.list({ kind: "device" })).map((m) => m.ref.name).filter((n) => n.startsWith("pair:"))).toEqual([]);
      await Bun.sleep(20);
      expect(unhandled).toEqual([]);
    });
  }

  test("by QR: the same four words, both confirm, each adds the other; the pair's credential is saved and registered", async () => {
    const hs = startFakeHandshake();
    cleanup.push(() => hs.stop());
    const net = new MemoryNetwork();
    const a = await device(net, "Studio", { hs });
    const b = await device(net, "Laptop", { hs });
    const w = await pairBoth(a, b);
    expect(w.hostWords.every((x: string) => EFF_SHORT_WORDLIST.includes(x))).toBe(true);
    expect(a.registry.get(b.key.id)?.addedBy).toBe("terminal");
    expect(b.registry.get(a.key.id)?.name).toBe("Studio");
    await waitFor(() => a.registry.pairWith(b.key.id)?.registeredAt !== undefined);
    const pa = a.registry.pairWith(b.key.id)!;
    const pb = b.registry.pairWith(a.key.id)!;
    expect(pa.pairId).toBe(pb.pairId);
    expect(pa.ownKey).toBe(pb.peerKey);
    expect(pa.ownKey).not.toBe(toBase64Url(a.key.publicKey));
    expect(hs.pairs.get(pa.pairId)?.keys).toEqual([pa.ownKey, pb.ownKey]);
    expect(await a.store.get(pairKeyRef(pa.pairId))).not.toBeNull();
    expect((await b.store.get(pairSecretRef(pa.pairId)))?.value.reveal()).toBe((await a.store.get(pairSecretRef(pa.pairId)))?.value.reveal());
    // The group: the host founded it, the joiner joined, admitted by the host.
    const ga = a.registry.group()!;
    expect(b.registry.group()?.id).toBe(ga.id);
    await waitFor(() => hs.groups.get(ga.id)?.members.size === 2);
    expect(ga.members[b.key.id]?.key).toBe(b.registry.group()!.ownKey);
  });

  test("by short code through the rendezvous, with a sealed card", async () => {
    const net = new MemoryNetwork();
    const rendezvous = new MemoryRendezvous();
    const a = await device(net, "Studio", { rendezvous });
    const b = await device(net, "Server", { rendezvous });
    const w = await toWords(a, b, "code");
    expect(rendezvous.slots.size).toBe(0);
    let approve!: (v: boolean) => void;
    const allowed = new Promise<boolean>((r) => (approve = r));
    const confirmed = a.pairing.confirm(w.id, w.hostWords, { card: "card_pair01", allowed });
    await b.pairing.confirm(w.id, w.joinerWords, { terminal: true });
    expect(a.registry.get(b.key.id)).toBeUndefined();
    const done = [paired(a, w.id), paired(b, w.id)];
    approve(true);
    await confirmed;
    await Promise.all(done);
    expect(a.registry.get(b.key.id)?.addedBy).toBe("code");
    // Without the service the registration waits, signed, for `retryRegistrations`.
    expect(a.registry.pairWith(b.key.id)?.registration?.sigs.length).toBe(2);
    expect(a.registry.pairWith(b.key.id)?.registeredAt).toBeUndefined();
  });

  test("a QR whose host key is small-order or non-canonical is refused before anything is dialled", async () => {
    const net = new MemoryNetwork();
    const [host, joiner] = [await device(net, "Studio"), await device(net, "Phone")];
    const view = await host.pairing.begin();
    const prefix = "clover-pair:1:";
    const fields = decode(fromBase64Url(view.qr!.slice(prefix.length))!) as unknown[];
    const p = (1n << 255n) - 19n;
    const nonCanonical = Uint8Array.from({ length: 32 }, (_, i) => Number(((p + 1n) >> BigInt(8 * i)) & 0xffn));
    for (const bad of [new Uint8Array(32), Uint8Array.from(Buffer.from("ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f", "hex")), nonCanonical]) {
      const tampered = [...fields];
      tampered[2] = bad;
      const err = await joiner.pairing.join(`${prefix}${toBase64Url(encode(tampered))}`).catch((e: unknown) => e);
      expect(isContractError(err, "invalid")).toBe(true);
    }
    // The untouched QR still pairs.
    const joined = await joiner.pairing.join(view.qr!);
    expect(joined.words).toBeDefined();
  });

  test("a short code whose offer names a small-order host key is refused", async () => {
    const net = new MemoryNetwork();
    const rendezvous = new MemoryRendezvous();
    const [host, joiner] = [await device(net, "Studio", { rendezvous }), await device(net, "Server", { rendezvous })];
    const view = await host.pairing.begin();
    const raw = parseCode(view.code!)!;
    const slot = toBase64Url(raw.subarray(0, 5));
    const key = new Uint8Array(hkdfSync("sha256", raw.subarray(5), new Uint8Array(0), new TextEncoder().encode("clover/pair-rendezvous/1"), 32));
    const context = { scope: slot, from: "host", to: "joiner", kind: "signal" as const };
    const offer = openPairBox(key, context, rendezvous.slots.get(slot)!) as Record<string, unknown>;
    rendezvous.slots.set(slot, sealPairBox(key, context, { ...offer, key: toBase64Url(new Uint8Array(32)) }));
    const err = await joiner.pairing.join(view.code!).catch((e: unknown) => e);
    expect(isContractError(err, "invalid")).toBe(true);
  });

  test("words that differ end the pairing; nothing is added", async () => {
    const net = new MemoryNetwork();
    const a = await device(net, "Studio");
    const b = await device(net, "Laptop");
    const w = await toWords(a, b);
    const wrong = [...w.hostWords];
    wrong[3] = wrong[3] === "acid" ? "acorn" : "acid";
    expect(isContractError(await a.pairing.confirm(w.id, wrong, { terminal: true }).catch((e: unknown) => e), "refused")).toBe(true);
    expect(a.pairing.get(w.id)?.status).toBe("failed");
    await Bun.sleep(20);
    expect(a.registry.list()).toHaveLength(1);
    expect(b.registry.list()).toHaveLength(1);
  });

  test("an earlier desktop joining an app host gets an update message before either adds", async () => {
    const net = new MemoryNetwork();
    const host = await device(net, "Studio");
    const older = await device(net, "Laptop", { rewriteHello: (_, hello) => { delete hello.hostCard; } });
    const view = await host.pairing.begin({ appHost: true });
    await expect(older.pairing.join(view.qr!)).rejects.toThrow("Update MOSS on both environments");
    expect(host.pairing.get(view.pairingId)?.error).toContain("Update MOSS on both environments");
    expect(host.registry.get(older.key.id)).toBeUndefined();
    expect(older.registry.get(host.key.id)).toBeUndefined();
  });

  test("a kind that isn't the one the joiner signed is refused before any words, whichever way it was changed", async () => {
    for (const [is, says] of [["phone", "desktop"], [undefined, "phone"]] as const) {
      const net = new MemoryNetwork();
      const host = await device(net, "Studio");
      const joiner = await device(net, "Other", { ...(is ? { kind: is } : {}), rewriteHello: (d) => { d.kind = says; } });
      const view = await host.pairing.begin();
      expect(isContractError(await joiner.pairing.join(view.qr!).catch((e: unknown) => e), "refused")).toBe(true);
      expect(host.pairing.get(view.pairingId)?.status).toBe("failed");
      expect([host.registry.get(joiner.key.id), joiner.registry.get(host.key.id)]).toEqual([undefined, undefined]);
    }
  });

  test("a code with the wrong secret is refused, and the pairing is spent", async () => {
    const net = new MemoryNetwork();
    const rendezvous = new MemoryRendezvous();
    const a = await device(net, "Studio", { rendezvous });
    const b = await device(net, "Laptop", { rendezvous });
    const c = await device(net, "Other", { rendezvous });
    const view = await a.pairing.begin();
    const raw = parseCode(view.code!)!;
    expect(formatCode(raw)).toBe(view.code!);
    // Same slot, another secret: the box doesn't open, so the joiner can't even find the host.
    raw[14]! ^= 1;
    expect(isContractError(await b.pairing.join(formatCode(raw)).catch((e: unknown) => e), "not_found")).toBe(true);
    // A QR with a wrong secret reaches the host, which ends the pairing on the first bad proof.
    const qr = view.qr!;
    const forged = await forgeQrSecret(qr);
    expect(isContractError(await c.pairing.join(forged, { appJoin: true }).catch((e: unknown) => e), "refused")).toBe(true);
    await waitFor(() => a.pairing.get(view.pairingId)?.status === "failed");
    expect(isContractError(await b.pairing.join(qr).catch((e: unknown) => e), "refused")).toBe(true);
  });

  test("a denied card ends it on both sides", async () => {
    const net = new MemoryNetwork();
    const a = await device(net, "Studio");
    const b = await device(net, "Laptop");
    const w = await toWords(a, b);
    const denied = a.pairing.confirm(w.id, w.hostWords, { card: "card_x", allowed: Promise.resolve(false) }).catch((e: unknown) => e);
    expect(isContractError(await denied, "refused")).toBe(true);
    await waitFor(() => b.pairing.get(w.id)?.status === "failed");
    expect(b.registry.list()).toHaveLength(1);
  });

  describe("a device that has sent its part (a phone) while the person here hasn't answered the card", () => {
    /** The card is up here and unanswered; `answer` is the person's press on it. */
    const asked = async (opts: { slowSet?: (ref: SecretRef) => Promise<void> | undefined } = {}) => {
      const net = new MemoryNetwork();
      const host = await device(net, "Studio", opts);
      const phone = await device(net, "Phone", { kind: "phone" });
      const w = await toWords(host, phone);
      let answer: (yes: boolean) => void = () => {};
      const pressed = host.pairing.confirm(w.id, w.hostWords, { card: "card_x", allowed: new Promise<boolean>((r) => { answer = r; }) }).then(() => "paired", (e: Error) => e.message);
      await phone.pairing.confirm(w.id, w.joinerWords, { terminal: true });
      await new Promise((r) => setTimeout(r, 20));
      expect(host.pairing.get(w.id)?.status).toBe("confirmed");
      return { net, host, phone, id: w.id, answer, pressed };
    };

    test("its cancel ends the pairing here, and a yes after it adds nothing on either side", async () => {
      const p = await asked();
      const before = await p.host.store.list();
      await p.phone.pairing.cancel(p.id);
      await waitFor(() => p.host.pairing.get(p.id)?.status === "failed");
      expect(p.host.pairing.get(p.id)?.error).toBe("the other device cancelled");
      p.answer(true);
      expect(await p.pressed).toBe("the other device cancelled");
      expect([p.host.registry.get(p.phone.key.id), p.phone.registry.get(p.host.key.id)]).toEqual([undefined, undefined]);
      expect(await p.host.store.list()).toEqual(before);
    });

    test("a lost link ends it too, and a yes after it adds nothing", async () => {
      const p = await asked();
      p.net.partition(p.phone.key.publicKey);
      await waitFor(() => p.host.pairing.get(p.id)?.status === "failed");
      expect(p.host.pairing.get(p.id)?.error).toBe("the other device went away");
      p.answer(true);
      expect(await p.pressed).toBe("the other device went away");
      expect([p.host.registry.get(p.phone.key.id), p.phone.registry.get(p.host.key.id)]).toEqual([undefined, undefined]);
    });

    test("once both have confirmed it is decided: a cancel on either side while it is being written down leaves it paired on both", async () => {
      let let_go: () => void = () => {};
      const slow = new Promise<void>((r) => { let_go = r; });
      const p = await asked({ slowSet: (ref) => (ref.name.includes("pair") ? slow : undefined) });
      p.answer(true);
      await waitFor(() => p.host.registry.get(p.phone.key.id) !== undefined && p.phone.registry.get(p.host.key.id) !== undefined);
      let settled = false;
      const cancels = [p.host.pairing.cancel(p.id).then(() => { settled = true; }), p.phone.pairing.cancel(p.id)];
      await Promise.resolve();
      expect(settled).toBe(false);
      let_go();
      expect(await p.pressed).toBe("paired");
      await Promise.all(cancels);
      expect([p.host.registry.pairs().length, p.phone.registry.pairs().length]).toEqual([1, 1]);
      expect([p.host.registry.get(p.phone.key.id)?.revokedAt, p.phone.registry.get(p.host.key.id)?.revokedAt]).toEqual([undefined, undefined]);
    });
  });

  test("a phone's answer key (P-256, the Secure Enclave's) travels in its record with its own signature; its link key never answers a card", async () => {
    const net = new MemoryNetwork();
    const host = await device(net, "Studio");
    const phone = await device(net, "Phone", { kind: "phone" });
    const { answerKeyStatement } = await import("../../devices/registry");
    const { utf8 } = await import("../../identity/bytes");
    // The Secure Enclave's key is P-256 (B's #187): a raw uncompressed point, and r‖s signatures over SHA-256.
    const { generateKeyPairSync, sign } = await import("node:crypto");
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = pair.publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64");
    const es256 = (d: Uint8Array) => new Uint8Array(sign("sha256", d, { key: pair.privateKey, dsaEncoding: "ieee-p1363" }));
    await phone.registry.setOwnAnswerKey(pub, "secure-enclave", es256(answerKeyStatement(phone.key.id, pub, "secure-enclave", "p256")), undefined, "p256");
    await pairBoth(host, phone);
    expect(host.registry.get(phone.key.id)?.answerKey).toEqual({ publicKey: pub, held: "secure-enclave", alg: "p256" } as never);
    const data = utf8("an answer");
    expect(await host.registry.verifyAnswer(phone.key.id, data, es256(data))).toBe(true);
    expect(await host.registry.verifyAnswer(phone.key.id, data, phone.key.sign(data))).toBe(false);
    // The statement covers the algorithm: an Ed25519 statement doesn't register the same key.
    await expect(phone.registry.setOwnAnswerKey(pub, "secure-enclave", es256(answerKeyStatement(phone.key.id, pub, "secure-enclave")), undefined, "p256")).rejects.toThrow();
  });

  describe("the two phone apps", () => {
    test("only the signed companion on its own connection joins, and revocation cuts both credentials", async () => {
      const { phoneGrant, phoneBinding, phoneIntroduction } = await import("../phone-app");
      const { ALPN_PHONE_APP } = await import("../wire");
      const { answerKeyStatement } = await import("../../devices/registry");
      const { toBase64 } = await import("../../identity/bytes");
      const net = new MemoryNetwork();
      const host = await device(net, "Studio");
      const other = await device(net, "Laptop");
      const first = await device(net, "Phone", { kind: "phone", os: "ios", app: "code" });
      const second = await device(net, "Phone", { kind: "phone", os: "ios", app: "moss" });
      const answer = generateEd25519(), sibling = generateEd25519(), enrollment = generateEd25519();
      for (const [d, k] of [[first, answer], [second, sibling]] as const) {
        const pub = toBase64(k.publicKey);
        await d.registry.setOwnAnswerKey(pub, "keychain", k.sign(answerKeyStatement(d.key.id, pub, "keychain")));
      }
      await pairBoth(host, first);
      await pairBoth(other, first);
      const grant = phoneGrant(host.key.id, first.key.id, "moss", enrollment.publicKey);
      const binding = phoneBinding(grant, second.key.publicKey, sibling.publicKey);
      const request = [first.key.id, "moss", enrollment.publicKey, first.key.sign(grant), answer.sign(grant), sibling.publicKey, enrollment.sign(binding)];
      expect(await phoneIntroduction(other.registry, second.key.publicKey, request)).toBeUndefined();
      expect(await phoneIntroduction(host.registry, generateEd25519().publicKey, request)).toBeUndefined();
      const wrongSigner = [...request];
      wrongSigner[4] = sibling.sign(grant);
      expect(await phoneIntroduction(host.registry, second.key.publicKey, wrongSigner)).toBeUndefined();
      const conn = await second.wire.dial({ key: host.key.publicKey }, { alpn: ALPN_PHONE_APP });
      const stream = conn.openStream(3);
      const reader = new FrameReader();
      const offered = new Promise<string>((resolve, reject) => {
        stream.onData((chunk) => {
          for (const body of reader.push(chunk)) resolve(decode(body) as string);
        });
        void conn.closed.then(() => reject(new Error("the introduction ended")));
      });
      await stream.write(frame(encode(request)));
      const view = await second.pairing.join(await offered);
      const done = paired(second, view.pairingId);
      await second.pairing.confirm(view.pairingId, view.words!, { terminal: true });
      await done;
      // The phone's side is written down; the host's may take its drive a moment longer.
      for (let i = 0; i < 500 && host.registry.pairWith(second.key.id) === undefined; i++) await Bun.sleep(10);
      expect(host.registry.phoneFamily(second.key.id)).toEqual([first.key.id, second.key.id]);
      expect(host.registry.pairWith(second.key.id)).toBeDefined();
      expect(await phoneIntroduction(host.registry, second.key.publicKey, request)).toBeUndefined();
      await revokeDevice({ registry: host.registry, store: host.store }, second.key.id);
      for (const app of [first, second]) {
        expect(host.registry.get(app.key.id)?.revokedAt).toBeDefined();
        expect(host.registry.pairWith(app.key.id)).toBeUndefined();
      }
      expect(await phoneIntroduction(host.registry, second.key.publicKey, request)).toBeUndefined();
      expect(other.registry.get(first.key.id)?.revokedAt).toBeUndefined();
    });

    test("a phone's other app that asks while the phone's own pairing is still being written down waits for it, then joins", async () => {
      const { phoneGrant, phoneBinding } = await import("../phone-app");
      const { ALPN_PHONE_APP } = await import("../wire");
      const { answerKeyStatement } = await import("../../devices/registry");
      const { toBase64 } = await import("../../identity/bytes");
      const net = new MemoryNetwork();
      const host = await device(net, "Studio");
      const first = await device(net, "Phone", { kind: "phone", os: "ios", app: "code" });
      const second = await device(net, "Phone", { kind: "phone", os: "ios", app: "moss" });
      const answer = generateEd25519(), sibling = generateEd25519(), enrollment = generateEd25519();
      for (const [d, k] of [[first, answer], [second, sibling]] as const) {
        const pub = toBase64(k.publicKey);
        await d.registry.setOwnAnswerKey(pub, "keychain", k.sign(answerKeyStatement(d.key.id, pub, "keychain")));
      }
      // The computer is slow to write the pairing down; the phone has its own side already.
      const drive = Promise.withResolvers<void>(), set = host.store.set.bind(host.store);
      host.store.set = async (...a: Parameters<typeof set>) => { if (a[0].name.startsWith("pair:")) await drive.promise; return set(...a); };
      const w = await toWords(host, first), phoneDone = paired(first, w.id);
      const confirmed = [host, first].map((d) => d.pairing.confirm(w.id, w.hostWords, { terminal: true }));
      await phoneDone;
      expect(host.registry.pairWith(first.key.id)).toBeUndefined();
      const grant = phoneGrant(host.key.id, first.key.id, "moss", enrollment.publicKey);
      const binding = phoneBinding(grant, second.key.publicKey, sibling.publicKey);
      const conn = await second.wire.dial({ key: host.key.publicKey }, { alpn: ALPN_PHONE_APP });
      const stream = conn.openStream(3), reader = new FrameReader();
      const offered = new Promise<string>((resolve) => {
        stream.onData((chunk) => { for (const body of reader.push(chunk)) resolve(decode(body) as string); });
        void conn.closed.then(() => resolve("turned away"));
      });
      await stream.write(frame(encode([first.key.id, "moss", enrollment.publicKey, first.key.sign(grant), answer.sign(grant), sibling.publicKey, enrollment.sign(binding)])));
      expect(await Promise.race([offered, Bun.sleep(200).then(() => "still waiting")])).toBe("still waiting");
      drive.resolve();
      await Promise.all(confirmed);
      const view = await second.pairing.join(await offered), done = paired(second, view.pairingId);
      await second.pairing.confirm(view.pairingId, view.words!, { terminal: true });
      await done;
      await waitFor(() => host.registry.pairWith(second.key.id) !== undefined);
      expect(host.registry.phoneFamily(second.key.id)).toEqual([first.key.id, second.key.id]);
    });

    test("a phone that pairs as MOSS Code is recorded with that app, and device.list shows it; the same phone's other records name none", async () => {
      const net = new MemoryNetwork();
      const host = await device(net, "Studio");
      const phone = await device(net, "Phone", { kind: "phone", os: "ios", app: "code" });
      await pairBoth(host, phone);
      expect(host.registry.get(phone.key.id)).toMatchObject({ kind: "phone", os: "ios", app: "code" });
      // The phone's own record of the host has none: a desktop has no phone app.
      expect(phone.registry.get(host.key.id)?.app).toBeUndefined();
      const { deviceView } = await import("../../devices/rpc");
      expect(deviceView(host.registry.get(phone.key.id)!, host.key.id, undefined)).toMatchObject({ kind: "phone", app: "code" });
      expect(deviceView(host.registry.self(), host.key.id, undefined).app).toBeUndefined();
    });

    test("an Android phone pairs the same way, as either app", async () => {
      const net = new MemoryNetwork();
      const host = await device(net, "Studio");
      const phone = await device(net, "Pixel", { kind: "phone", os: "android", app: "moss" });
      await pairBoth(host, phone);
      expect(host.registry.get(phone.key.id)).toMatchObject({ kind: "phone", os: "android", app: "moss" });
    });

    test("an old client names no app and records none; a phone with both apps is two paired devices", async () => {
      const net = new MemoryNetwork();
      const host = await device(net, "Studio");
      const old = await device(net, "Old phone", { kind: "phone", os: "ios" });
      const moss = await device(net, "MOSS", { kind: "phone", os: "ios", app: "moss" });
      const code = await device(net, "MOSS Code", { kind: "phone", os: "ios", app: "code" });
      await pairBoth(host, old);
      await pairBoth(host, moss);
      await pairBoth(host, code);
      expect(host.registry.get(old.key.id)).toBeDefined();
      expect(host.registry.get(old.key.id)?.app).toBeUndefined();
      expect(host.registry.list().filter((d) => d.kind === "phone").map((d) => d.app ?? "none").sort()).toEqual(["code", "moss", "none"]);
      expect(new Set(host.registry.list().map((d) => d.id)).size).toBe(4);
    });

    test("a record with no app encodes exactly as it did before the field", async () => {
      const { canonicalRecord } = await import("../../identity/sas");
      const r = { id: "x".repeat(32), name: "Phone", kind: "phone", os: "ios", runsCore: false, publicKey: "AAAA", answerKey: { publicKey: "BBBB", held: "secure-enclave", alg: "p256" } };
      const before = encode([r.id, r.name, r.kind, r.os, r.runsCore, null, null, r.publicKey, ["BBBB", "secure-enclave", "p256"]]);
      expect(Buffer.from(canonicalRecord(r)).equals(Buffer.from(before))).toBe(true);
      expect(Buffer.from(canonicalRecord({ ...r, app: "moss" })).equals(Buffer.from(before))).toBe(false);
      expect(Buffer.from(canonicalRecord({ ...r, app: "moss" })).equals(Buffer.from(canonicalRecord({ ...r, app: "code" })))).toBe(false);
    });

    test("the app changed on the wire after the phone signed its hello fails the pairing: the host records no phone", async () => {
      const net = new MemoryNetwork();
      const host = await device(net, "Studio");
      const phone = await device(net, "Phone", { kind: "phone", os: "ios", app: "moss", rewriteHello: (d) => { d.app = "code"; } });
      const view = await host.pairing.begin();
      expect(isContractError(await phone.pairing.join(view.qr!).catch((e: unknown) => e), "refused")).toBe(true);
      await waitFor(() => host.pairing.get(view.pairingId)?.status === "failed");
      // Refused for the right reason: the proof over the transcript, which holds the record, didn't check out.
      expect(host.pairing.get(view.pairingId)?.error).toContain("without its secret");
      expect(host.registry.list().filter((d) => d.kind === "phone")).toEqual([]);
    });

    // The host's "a device tried to join and was turned away" note says something only to a device that holds the pair secret: a hello
    // from anyone else, with any record, sets nothing (the PD2 reviewer's note).
    test("a hello whose record the rules refuse sets no note unless its proof holds: a changed name, a wrong secret, and a broken record", async () => {
      const net = new MemoryNetwork();
      const host = await device(net, "Studio");
      const view = await host.pairing.begin();
      // 1. The name is changed on the wire after the joiner signed: the proof no longer holds, so nothing is said and the pairing ends.
      const changed = await device(net, "Laptop", { rewriteHello: (d) => { d.name = "Pi\u200Bxel"; } });
      expect(isContractError(await changed.pairing.join(view.qr!).catch((e: unknown) => e), "refused")).toBe(true);
      await waitFor(() => host.pairing.get(view.pairingId)?.status === "failed");
      expect(host.pairing.get(view.pairingId)?.note).toBeUndefined();
      expect(host.pairing.get(view.pairingId)?.error).toContain("without its secret");
      // 2. A QR with the wrong secret and a refused kind: the same.
      const host2 = await device(net, "Studio");
      const view2 = await host2.pairing.begin();
      const stranger = await device(net, "Stranger", { rewriteHello: (d) => { d.kind = "toaster"; } });
      expect(isContractError(await stranger.pairing.join(await forgeQrSecret(view2.qr!)).catch((e: unknown) => e), "refused")).toBe(true);
      await waitFor(() => host2.pairing.get(view2.pairingId)?.status === "failed");
      expect(host2.pairing.get(view2.pairingId)?.note).toBeUndefined();
      // 3. A record that is broken (its public key isn't the one on the connection) can't be checked against a proof: no note, and the
      //    pairing waits on for the right device.
      const host3 = await device(net, "Studio");
      const view3 = await host3.pairing.begin();
      const broken = await device(net, "Broken", { rewriteHello: (d) => { d.publicKey = "AAAA"; } });
      expect(isContractError(await broken.pairing.join(view3.qr!).catch((e: unknown) => e), "refused")).toBe(true);
      expect(host3.pairing.get(view3.pairingId)?.status).toBe("waiting");
      expect(host3.pairing.get(view3.pairingId)?.note).toBeUndefined();
      const fine = await device(net, "Fine");
      await fine.pairing.join(view3.qr!);
      await waitFor(() => host3.pairing.get(view3.pairingId)?.status === "words");
    });

    test("(control) the same rewriting wire, changing nothing, pairs", async () => {
      const net = new MemoryNetwork();
      const host = await device(net, "Studio");
      const phone = await device(net, "Phone", { kind: "phone", os: "ios", app: "moss", rewriteHello: () => {} });
      await pairBoth(host, phone);
      expect(host.registry.get(phone.key.id)?.app).toBe("moss");
    });

    test("an app added to a phone's hello that signed none, or taken off one that did, fails the same way", async () => {
      for (const [from, rewrite] of [["none", (d: Record<string, unknown>) => { d.app = "code"; }], ["moss", (d: Record<string, unknown>) => { delete d.app; }]] as const) {
        const net = new MemoryNetwork();
        const host = await device(net, "Studio");
        const phone = await device(net, `Phone ${from}`, { kind: "phone", os: "ios", ...(from === "moss" ? { app: "moss" as const } : {}), rewriteHello: rewrite });
        const view = await host.pairing.begin();
        expect(isContractError(await phone.pairing.join(view.qr!).catch((e: unknown) => e), "refused")).toBe(true);
        expect(host.registry.list().filter((d) => d.kind === "phone")).toEqual([]);
      }
    });

    test("an app that is not one of the two, or on a device that is not a phone, refuses the pairing", async () => {
      for (const [kind, app] of [["phone", "host"], ["phone", "other"], ["phone", 7], ["desktop", "moss"], ["desktop", "code"]] as const) {
        const net = new MemoryNetwork();
        const host = await device(net, "Studio");
        const joiner = await device(net, "Joiner", { ...(kind === "phone" ? { kind: "phone" as const, os: "ios" as const } : {}), rewriteHello: (d) => { d.app = app; } });
        const view = await host.pairing.begin();
        expect(isContractError(await joiner.pairing.join(view.qr!).catch((e: unknown) => e), "refused")).toBe(true);
        expect(host.registry.list()).toHaveLength(1);
      }
    });

    test("through the handshake's pair registration too: a phone with an app and an account-less group pairs, and keeps its app", async () => {
      const hs = startFakeHandshake();
      cleanup.push(() => hs.stop());
      const net = new MemoryNetwork();
      const host = await device(net, "Studio", { hs });
      const phone = await device(net, "Phone", { hs, kind: "phone", os: "android", app: "code" });
      await pairBoth(host, phone);
      expect(host.registry.get(phone.key.id)).toMatchObject({ kind: "phone", os: "android", app: "code" });
      expect(host.registry.pairs()).toHaveLength(1);
      expect(phone.registry.pairs()).toHaveLength(1);
    });

    test("a removed phone is out: with the key it had it is refused before any words, and with a new one it is paired", async () => {
      const net = new MemoryNetwork();
      const host = await device(net, "Studio");
      const phone = await device(net, "Phone", { kind: "phone", os: "ios", app: "moss" });
      await pairBoth(host, phone);
      await host.registry.revoke(phone.key.id);
      expect(host.registry.get(phone.key.id)).toMatchObject({ app: "moss" });
      expect(host.registry.list().some((d) => d.id === phone.key.id)).toBe(false);
      const view = await host.pairing.begin();
      await expect(phone.pairing.join(view.qr!)).rejects.toThrow(PAIRING_REMOVED_THERE);
      expect([host.registry.get(phone.key.id)?.revokedAt !== undefined, host.pairing.get(view.pairingId)?.status]).toEqual([true, "waiting"]);
      const anew = await device(net, "Phone", { kind: "phone", os: "ios", app: "moss" });
      await pairBoth(host, anew);
      expect(host.registry.list().filter((d) => d.kind === "phone")).toMatchObject([{ id: anew.key.id, app: "moss" }]);
      expect(host.registry.get(phone.key.id)?.revokedAt).toBeDefined();
    });
  });

  describe("a phone that says it is paired already, by the key it has", () => {
    /** The phone's app with the keys it had and nothing of its own list, as its pairing starts anew (native/phone-core). */
    const again = async (net: MemoryNetwork, old: Dev, o: { hs?: FakeHandshake; app?: "moss" | "code"; says?: boolean; heard?: (message: unknown) => void } = {}) => {
      await old.pairing.close();
      return device(net, "Renamed", { kind: "phone", os: "ios", app: o.app ?? "moss", store: old.store, ...(o.hs ? { hs: o.hs } : {}), ...(o.heard ? { heard: o.heard } : {}), ...(o.says === false ? {} : { rewriteHello: (_d, hello) => { hello.again = true; } }) });
    };
    const entry = (host: Dev, phone: Dev) => { const { lastSeenAt: _l, ...d } = host.registry.get(phone.key.id)!; return d; };

    test("while its key is in, the person pairs it once more: the entry stays as it is, and a new credential takes the place of the old one", async () => {
      const net = new MemoryNetwork(), hs = startFakeHandshake();
      cleanup.push(() => hs.stop());
      const host = await device(net, "Studio", { hs });
      const phone = await device(net, "Phone", { kind: "phone", os: "ios", app: "moss", hs });
      await pairBoth(host, phone);
      const was = entry(host, phone), first = host.registry.pairWith(phone.key.id)!;
      const anew = await again(net, phone, { hs });
      // The same words on both, and the person's yes: without it nothing changes.
      const seen = await toWords(host, anew);
      expect(seen.hostWords).toEqual(seen.joinerWords);
      await host.pairing.cancel(seen.id);
      expect([entry(host, phone), host.registry.pairWith(phone.key.id)?.pairId]).toEqual([was, first.pairId]);
      const more = await again(net, anew, { hs });
      await pairBoth(host, more);
      expect(entry(host, phone)).toEqual(was);
      const now = host.registry.pairWith(phone.key.id)!;
      expect([now.pairId === first.pairId, now.registeredAt !== undefined, now.pairId]).toEqual([false, true, more.registry.pairWith(host.key.id)!.pairId]);
      // The old one is ended at the service, and its keys here are gone.
      await retryRevokes({ registry: host.registry, store: host.store, handshake: host.client! });
      expect([hs.ended.has(first.pairId), hs.ended.has(now.pairId)]).toEqual([true, false]);
      expect([await host.store.get(pairKeyRef(first.pairId)), await host.store.get(pairSecretRef(first.pairId))].filter(Boolean)).toEqual([]);
      expect(await host.store.get(pairKeyRef(now.pairId))).toBeTruthy();
    });

    test("a removed key is told so before any words, and the same code goes on for a new one", async () => {
      const net = new MemoryNetwork();
      const host = await device(net, "Studio");
      const phone = await device(net, "Phone", { kind: "phone", os: "ios", app: "moss" });
      await pairBoth(host, phone);
      await host.registry.revoke(phone.key.id);
      const said: unknown[] = [];
      const anew = await again(net, phone, { heard: (m) => said.push(m) });
      const view = await host.pairing.begin();
      await expect(anew.pairing.join(view.qr!)).rejects.toThrow(PAIRING_REMOVED_THERE);
      expect(said).toEqual([["refused", { reason: "this phone was removed from the person's devices", code: "out" }]]);
      expect(host.pairing.get(view.pairingId)?.status).toBe("waiting");
      expect(host.registry.get(phone.key.id)?.revokedAt).toBeDefined();
      const fresh = await device(net, "Phone", { kind: "phone", os: "ios", app: "moss" });
      await fresh.pairing.join(view.qr!);
      await waitFor(() => host.pairing.get(view.pairingId)?.status === "words");
    });

    test("one removed while its words are shown stays out", async () => {
      const net = new MemoryNetwork();
      const host = await device(net, "Studio");
      const phone = await device(net, "Phone", { kind: "phone", os: "ios", app: "moss" });
      await pairBoth(host, phone);
      const anew = await again(net, phone);
      const w = await toWords(host, anew);
      await host.registry.revoke(phone.key.id);
      await Promise.allSettled([host.pairing.confirm(w.id, w.hostWords, { terminal: true }), anew.pairing.confirm(w.id, w.joinerWords, { terminal: true })]);
      await waitFor(() => host.pairing.get(w.id)?.status !== "confirmed");
      expect([host.registry.get(phone.key.id)?.revokedAt !== undefined, host.registry.pairWith(phone.key.id)]).toEqual([true, undefined]);
    });

    test("one that doesn't say so, or says it is another app than its entry, is refused; a key that isn't known pairs as any new one", async () => {
      const net = new MemoryNetwork();
      const host = await device(net, "Studio");
      const phone = await device(net, "Phone", { kind: "phone", os: "ios", app: "moss" });
      await pairBoth(host, phone);
      const was = entry(host, phone);
      const view = await host.pairing.begin();
      const silent = await again(net, phone, { says: false });
      await expect(silent.pairing.join(view.qr!)).rejects.toThrow("already paired");
      const other = await again(net, silent, { app: "code" });
      await expect(other.pairing.join(view.qr!)).rejects.toThrow("already paired");
      expect(entry(host, phone)).toEqual(was);
      const elsewhere = await device(net, "Laptop");
      await pairBoth(elsewhere, await again(net, other));
      expect(elsewhere.registry.get(phone.key.id)).toMatchObject({ kind: "phone", app: "moss" });
    });
  });

  test("a host whose t is out of the statements' window is refused at its welcome (I's review)", async () => {
    const net = new MemoryNetwork();
    const host = await device(net, "Studio", { clockOffsetMs: -15 * 60_000 });
    const joiner = await device(net, "Laptop");
    const view = await host.pairing.begin();
    expect(isContractError(await joiner.pairing.join(view.qr!).catch((e: unknown) => e), "refused")).toBe(true);
    expect(joiner.registry.list()).toHaveLength(1);
  });

  test("two devices on the same account keep no pair credential and form no group", async () => {
    const net = new MemoryNetwork();
    const a = await device(net, "Studio", { account: "acct-hash-1" });
    const b = await device(net, "Laptop", { account: "acct-hash-1" });
    await pairBoth(a, b);
    expect(a.registry.pairs()).toHaveLength(0);
    expect(a.registry.group()).toBeUndefined();
  });

  test("three devices: A pairs B and C, all three join A's group, and the links follow the registry", async () => {
    const hs = startFakeHandshake();
    cleanup.push(() => hs.stop());
    const net = new MemoryNetwork();
    const [a, b, c] = [await device(net, "Studio", { hs }), await device(net, "Laptop", { hs }), await device(net, "Server", { hs })];
    await pairBoth(a, b);
    await pairBoth(a, c);
    const group = a.registry.group()!.id;
    expect(b.registry.group()?.id).toBe(group);
    expect(c.registry.group()?.id).toBe(group);
    await waitFor(() => hs.groups.get(group)?.members.size === 3);
    expect(hs.pairs.size).toBe(2);

    const transports = new Map<string, MossLinkTransport>();
    for (const d of [a, b, c]) {
      const t = new MossLinkTransport({
        self: d.key.id, wire: d.wire, registry: d.registry, clock,
        directory: { target: (id) => { const r = d.registry.get(id); return r ? { key: Buffer.from(r.publicKey, "base64") as unknown as Uint8Array<ArrayBuffer>, relay: "https://relay.test/" } : undefined; } },
      });
      t.handle("test.whoami", async (_p, from) => ({ me: d.name, from }));
      transports.set(d.name, t);
      cleanup.push(() => t.close());
    }
    const ta = transports.get("Studio")!;
    expect(await (await ta.connect(b.key.id)).request<unknown>("test.whoami", {})).toEqual({ me: "Laptop", from: a.key.id });
    expect(await (await ta.connect(c.key.id)).request<unknown>("test.whoami", {})).toEqual({ me: "Server", from: a.key.id });
    // B and C never paired with each other.
    expect(isContractError(await transports.get("Laptop")!.connect(c.key.id).catch((e: unknown) => e), "refused")).toBe(true);
    // Revoking C on A cuts that link at once.
    const link = await ta.connect(c.key.id);
    await a.registry.revoke(c.key.id, "lost");
    expect(isContractError(await link.request<unknown>("test.whoami", {}).catch((e: unknown) => e), "refused")).toBe(true);
    expect(a.registry.pairWith(c.key.id)).toBeUndefined();
  });
});

describe("the pair door and the words' commitment (S2, S6.3 of H-M1's review)", () => {
  test("the door turns a connection away while no pairing is shown, and once a pairing is spent", async () => {
    const net = new MemoryNetwork();
    const a = await device(net, "Studio");
    const stranger = net.endpoint(generateEd25519().publicKey);
    const conn = await stranger.dial({ key: a.key.publicKey }, { alpn: "clover/pair/1" });
    expect((await conn.closed).reason).toBe("no pairing is open");
  });

  test("an opened connection that sends no hello is closed when its first frame is late", async () => {
    const net = new MemoryNetwork();
    const store = new MemorySecretStore();
    const key = await DeviceKey.loadOrCreate(store);
    const registry = await FileDeviceRegistry.open({ home: mkdtempSync(join(tmpdir(), "moss-h-pair-")), key, clock, self: { name: "Studio" } });
    const pairing = new PairingService({
      self: key, registry, wire: net.endpoint(key.publicKey), clock, store, selfTarget: () => ({}), account: () => null, door: { firstFrameMs: 50 },
    });
    cleanup.push(() => pairing.close());
    await pairing.begin();
    const stranger = net.endpoint(generateEd25519().publicKey);
    const conn = await stranger.dial({ key: key.publicKey }, { alpn: "clover/pair/1" });
    conn.openStream(3);
    expect((await conn.closed).reason).toBe("no hello in time");
  });

  test("a code's slot is create-only, so no one swaps the host's key in it", async () => {
    const r = new MemoryRendezvous();
    await r.publish("slot", "box-1");
    expect(isContractError(await r.publish("slot", "box-2").catch((e: unknown) => e), "conflict")).toBe(true);
    expect(await r.lookup("slot")).toBe("box-1");
  });

  test("the words and the pair secret cover both nonces, and the commitment binds the joiner's", async () => {
    const { finalTranscript, nonceCommitment, sasWords, derivePairSecret } = await import("../../identity/sas");
    const { randomBytes } = await import("../../identity/bytes");
    const secret = randomBytes(32);
    const full = randomBytes(64);
    const n1 = randomBytes(32);
    const n2 = randomBytes(32);
    expect(sasWords(secret, finalTranscript(full, n1))).not.toEqual(sasWords(secret, finalTranscript(full, n2)));
    expect(toBase64Url(derivePairSecret(secret, finalTranscript(full, n1)))).not.toBe(toBase64Url(derivePairSecret(secret, finalTranscript(full, n2))));
    expect(toBase64Url(nonceCommitment(n1))).not.toBe(toBase64Url(nonceCommitment(n2)));
    expect(toBase64Url(nonceCommitment(n1))).toBe(toBase64Url(nonceCommitment(new Uint8Array(n1))));
  });
});

async function forgeQrSecret(qr: string): Promise<string> {
  const { decode, encode } = await import("../codec");
  const { fromBase64Url } = await import("../../identity/bytes");
  const prefix = "clover-pair:1:";
  const v = decode(fromBase64Url(qr.slice(prefix.length))!) as unknown[];
  const secret = new Uint8Array(v[1] as Uint8Array);
  secret[0]! ^= 1;
  v[1] = secret;
  return prefix + toBase64Url(encode(v));
}
