// The account's side of the device registry (spec §8.1): with a waifucave account, signing in is enough to add a
// device. This device registers its link key and box key with the account service; every device of the account is
// taken into the registry from the account's list (`{via: "account"}`), and a device removed there is out here: one of its list, or one that never was on it
// (a phone, a computer paired without the account), which the answer names by its id.
//
// And revocation's fan-out (§8.1, the controller's rulings): after the local revoke, which cuts the links at once,
// the revoking device tells every service that keeps state for the revoked one: the account service, the hooks
// forwarder and push (their `DELETE /v1/devices/:id`), the handshake's account scope, and for a pair without an account
// the handshake's pair (ended) and group (the member removed). A step that fails is reported and can be sent again;
// the local revoke never waits on it.
import { ContractError } from "../contracts/common";
import type { SecretStore } from "../contracts/secret-store";
import type { AccountClient } from "../identity/account";
import type { BoxKey } from "../identity/box-key";
import type { DeviceKey } from "../identity/device-key";
import { ed25519FromSecret } from "../identity/keys";
import { groupKeyRef, HANDSHAKE_AUDIENCE, type HandshakeClient, pairKeyRef, pairSecretRef } from "../links/handshake";
import { computerNameFor, JOIN_LASTS_MS, type FileDeviceRegistry, type PendingRevoke } from "./registry";

/** A waifucave service that keeps per-device state, and the audience its account tokens name. */
export interface DeviceService {
  url: string;
  audience: string;
}

/** Waifucave's production services. The daemon passes them (or a dev profile's own) explicitly: nothing defaults to
 *  production, so a dev or test daemon never reaches it by accident. */
export const WAIFUCAVE_DEVICE_SERVICES = {
  hooks: { url: "https://hooks.waifucave.com", audience: "hooks.waifucave.com" },
  push: { url: "https://push.waifucave.com", audience: "push.waifucave.com" },
  handshake: { url: "https://handshake.waifucave.com", audience: HANDSHAKE_AUDIENCE },
} as const satisfies Record<string, DeviceService>;

export interface AccountDevicesOptions {
  registry: FileDeviceRegistry;
  account: AccountClient;
  device: DeviceKey;
  boxKey: BoxKey;
  /** The ids the account says were removed, as each answer has them. */
  heard?(removed: ReadonlySet<string>): void;
  /** The person's devices as one group: what the account says was removed is told to the others as a removal made here is. */
  group?: RevokeOptions["group"];
  /** Taken out here because the account says so: what is left of its pair with this device ends. */
  ended?(ids: readonly string[]): void;
  /** The account says that this device itself was removed. */
  selfRemoved?(): Promise<void>;
}

type Listing = Awaited<ReturnType<AccountClient["listDevices"]>>;

/** Puts out here what the account says was removed; the ids that were still let in. */
async function takeRemoved(o: Pick<AccountDevicesOptions, "registry" | "heard" | "group" | "ended">, listing: Listing): Promise<string[]> {
  const ids = new Set([...listing.removed, ...listing.devices.filter((d) => d.revokedAt !== undefined).map((d) => d.id)]);
  o.heard?.(ids);
  const self = o.registry.self().id, out: string[] = [], done: Promise<void>[] = [];
  for (const d of o.registry.list()) {
    if (d.id === self || !ids.has(d.id) || out.includes(d.id)) continue;
    const family = o.registry.phoneFamily(d.id);
    // (One the account alone brought in is told to the others where the group has it too: links/one-group.ts, `removedOnAccount`.)
    if (d.addedBy !== "account") o.group?.signRemoved(family);
    done.push(o.registry.revoke(d.id, "removed on the account"));
    out.push(...family);
  }
  if (out.length === 0) return out;
  o.group?.tellAll();
  o.ended?.(out);
  await Promise.all(done);
  return out;
}

/** Only what the account says was removed, without registering or adding anything: at the start, before anybody is let in. */
export async function syncRemoved(o: Pick<AccountDevicesOptions, "registry" | "account" | "heard" | "group" | "ended">): Promise<string[]> {
  return takeRemoved(o, await o.account.listDevices());
}

/** Registers this device with the account and takes the account's devices into the registry. */
export async function syncAccountDevices(o: AccountDevicesOptions): Promise<{ added: string[]; revoked: string[]; dropped: string[] }> {
  const sub = await o.account.accountId();
  if (sub === null) throw new ContractError("refused", "not signed in");
  const self = o.registry.self();
  // Refused (this device was removed, or the account is full), it still hears who was.
  const refused = await o.account.registerDevice({ name: self.name, kind: self.kind, ...(self.os ? { os: self.os } : {}), boxKey: o.boxKey.publicKeyBase64Url }).then(() => undefined, (err: unknown) => ({ err }));
  if (refused !== undefined && !(refused.err instanceof ContractError && (refused.err.code === "refused" || refused.err.code === "conflict"))) throw refused.err;
  const answer = await o.account.listDevices();
  const revoked = await takeRemoved(o, answer);
  if (answer.removed.includes(self.id) || answer.devices.some((d) => d.id === self.id && d.revokedAt !== undefined)) {
    await o.selfRemoved?.();
    return { added: [], revoked, dropped: [] };
  }
  if (refused !== undefined) throw refused.err;
  o.registry.setBoxKey(self.id, o.boxKey.publicKeyBase64Url);
  const added: string[] = [];
  const listing = answer.devices;
  // A device the account brought in that it no longer lists (it left at sign-out, or its revoke was kept past 30 days
  // and cut to its id): forgotten here, so it isn't trusted on the account's word any more.
  const listed = new Set(listing.map((d) => d.id));
  const dropped = o.registry.forgetAccountDevices((id) => !listed.has(id));
  for (const d of listing) {
    if (d.id === self.id) continue;
    const local = o.registry.get(d.id);
    if (d.revokedAt !== undefined) continue;
    if (!local) {
      const runsCore = d.kind === "desktop" || d.kind === "server" || d.kind === "cloud";
      try {
        await o.registry.add({ id: d.id, name: d.name, kind: d.kind, runsCore, publicKey: d.publicKey, ...(d.os ? { os: d.os } : {}), ...(runsCore ? { computer: computerNameFor(d.name) || "Computer" } : {}) }, { via: "account", account: sub });
        added.push(d.id);
      } catch (err) {
        // A key revoked here stays revoked: the account can't bring it back.
        if (!(err instanceof ContractError && err.code === "refused")) throw err;
        continue;
      }
    }
    if (o.registry.get(d.id)?.revokedAt === undefined) o.registry.setBoxKey(d.id, d.boxKey);
  }
  return { added, revoked, dropped };
}

export interface RevokeOptions {
  registry: FileDeviceRegistry;
  store: Pick<SecretStore, "get" | "delete">;
  handshake?: HandshakeClient;
  account?: AccountClient;
  services?: { hooks?: DeviceService; push?: DeviceService; handshake?: DeviceService };
  fetch?: (req: Request) => Promise<Response>;
  /** Removes the member from the group with a quorum of its voters (links/group.ts `GroupKeeper.removeMember`); without
   *  it the removal is this device's signature alone (v1's rule, enough with two voters). False when it wasn't there to take out. */
  removeGroupMember?(group: string, member: string, device?: string): Promise<boolean | void>;
  /** A step of the removal of `id` is looked at again in `ms`, by `retryRevokes(o, id)`. */
  later?(id: string, ms: number): void;
  now?(): number;
  /** The person's devices as one group (links/one-group.ts): the removal is signed here before anything is cut, and passed on after. */
  group?: { signRemoved(ids: readonly string[]): void; tellAll(): void };
}

export type RevokeStep = "account" | "hooks" | "push" | "handshake-account" | "handshake-pair" | "handshake-group";

export interface RevokeOutcome {
  /** The steps after the local revoke, each done or failed (with a reason that never holds a secret). */
  steps: { step: RevokeStep; ok: boolean; error?: string }[];
}

/** Revokes a device here (its links drop at once), then at every service that keeps state for it. Each step at a
 *  service is kept until the service confirms it, and sent again by `retryRevokes` (the links' refresh); an
 *  account-less pair's keys stay until the service has ended the pair, since they're what ends it (S5). */
export async function revokeDevice(o: RevokeOptions, id: string, reason?: string): Promise<RevokeOutcome> {
  // Snapshot both credentials before the registry cuts either link and ends the pair records.
  const entries = o.registry.phoneFamily(id).map((member) => ({
    id: member, pair: o.registry.pairWith(member), group: o.registry.group(), keys: o.registry.groupKeysOf(member), until: o.registry.joinsUntil(member),
  }));
  o.group?.signRemoved(o.registry.phoneFamily(id));
  // Out here at once, for the others and at the services too, also when the drive refuses it: whoever asked hears that at the end.
  const kept = o.registry.revoke(id, reason).then(() => undefined, (err: unknown) => ({ err }));
  o.group?.tellAll();
  const refused = await kept;
  const outcomes = await Promise.all(entries.map((entry) => revokeServices(o, entry)));
  if (refused !== undefined) throw refused.err;
  await o.registry.kept();
  return { steps: outcomes.flatMap((outcome) => outcome.steps) };
}

const LOOK_AGAIN_MS = 5_000;

/** How long a member leaves the removal at the group's record to the computer the person removed the device on, before it does it too. */
export const GROUP_STEP_AFTER_MS = 10 * 60_000;

/** The group took these devices out here (they were removed on another computer, or left): what this computer still has to tell the
 *  handshake, its own pair with each at once, and the group's record only if the one that removed it hasn't by then. */
export async function endAfterCut(o: RevokeOptions, ids: readonly string[], now: number): Promise<void> {
  for (const id of ids) {
    const pair = o.registry.pairs().filter((p) => p.peer === id).at(-1);
    const group = o.registry.group();
    const keys = o.registry.groupKeysOf(id);
    const steps = [...(pair ? ["handshake-pair"] : []), ...(group && keys.length > 0 ? ["handshake-group"] : [])];
    if (steps.length === 0) continue;
    o.registry.addPendingRevoke({
      device: id, steps, ...(pair ? { pair: pair.pairId } : {}),
      ...(group && keys.length > 0 ? { group: { id: group.id, member: keys[0]!, ...(keys.length > 1 ? { others: keys.slice(1) } : {}) }, groupAfter: now + GROUP_STEP_AFTER_MS } : {}),
    });
    await o.registry.kept().catch(() => undefined);
    await runRevokeSteps(o, id);
  }
}

async function revokeServices(o: RevokeOptions, { id, pair, group, keys, until }: {
  id: string; until: number; pair: ReturnType<FileDeviceRegistry["pairWith"]>; group: ReturnType<FileDeviceRegistry["group"]>; keys: ReturnType<FileDeviceRegistry["groupKeysOf"]>;
}): Promise<RevokeOutcome> {
  // Every key ever bound to it in the group, not only the last (H-M2's check 2).
  const memberKey = group?.members[id]?.key ?? keys[0];
  const now = (o.now ?? Date.now)();
  const steps: RevokeStep[] = [];
  if (pair) steps.push("handshake-pair");
  if (group && memberKey) steps.push("handshake-group");
  // A service that isn't configured has nothing to be told: its step isn't added (H-M1's review).
  if (o.account && (await o.account.accountId()) !== null) {
    steps.push("account");
    if (o.services?.hooks) steps.push("hooks");
    if (o.services?.push) steps.push("push");
    if (o.services?.handshake) steps.push("handshake-account");
  }
  o.registry.addPendingRevoke({
    device: id, steps, ...(pair ? { pair: pair.pairId } : {}),
    ...(group && memberKey ? { group: { id: group.id, member: memberKey, ...(keys.length > 1 ? { others: keys.filter((k) => k !== memberKey) } : {}) } } : {}),
    ...(until > now ? { groupUntil: Math.min(until, now + 2 * JOIN_LASTS_MS) } : {}),
  });
  // (Written down before a service hears it, so a step that is cut off is sent again.)
  await o.registry.kept().catch(() => undefined);
  const outcome = await runRevokeSteps(o, id);
  return outcome;
}

/** Sends every revocation step a service hasn't confirmed yet (`only`: that device's). */
export async function retryRevokes(o: RevokeOptions, only?: string): Promise<void> {
  for (const r of o.registry.pendingRevokes()) if (only === undefined || r.device === only) await runRevokeSteps(o, r.device);
}

/** The removals whose steps are being sent now: who comes meanwhile waits for the same ones, so nobody is asked twice. */
const running = new WeakMap<object, Map<string, Promise<RevokeOutcome>>>();

async function runRevokeSteps(o: RevokeOptions, id: string): Promise<RevokeOutcome> {
  const pending = o.registry.pendingRevokes().find((r) => r.device === id);
  if (!pending) return { steps: [] };
  const here = running.get(o.registry) ?? new Map<string, Promise<RevokeOutcome>>();
  running.set(o.registry, here);
  const which = `${id}|${pending.at}`;
  const now = here.get(which) ?? sendRevokeSteps(o, id, pending).finally(() => here.delete(which));
  here.set(which, now);
  return now;
}

async function sendRevokeSteps(o: RevokeOptions, id: string, pending: PendingRevoke): Promise<RevokeOutcome> {
  const steps: RevokeOutcome["steps"] = [];
  const run = async (step: RevokeStep, fn: () => Promise<void>) => {
    if (!pending.steps.includes(step)) return;
    try {
      await fn();
      o.registry.doneRevokeStep(id, step, pending.at);
      steps.push({ step, ok: true });
    } catch (err) {
      steps.push({ step, ok: false, error: err instanceof Error ? err.message : "failed" });
    }
  };
  const pairId = pending.pair;
  if (pairId) {
    const hs = o.handshake;
    const registered = o.registry.pairs().find((p) => p.pairId === pairId)?.registeredAt !== undefined;
    await run("handshake-pair", async () => {
      if (hs && registered) {
        const stored = await o.store.get(pairKeyRef(pairId));
        if (!stored) throw new ContractError("not_found", "the pair's key is gone");
        await hs.endPair(pairId, ed25519FromSecret(stored.value));
      } else if (!hs && registered) {
        throw new ContractError("offline", "no handshake to end the pair at yet");
      }
      // Ended at the service (or never registered there): its keys can go.
      await o.store.delete(pairKeyRef(pairId));
      await o.store.delete(pairSecretRef(pairId));
    });
  }
  const g = pending.group, now = (o.now ?? Date.now)();
  if (g && (pending.groupAfter === undefined || pending.groupAfter <= now)) {
    await run("handshake-group", async () => {
      if (o.removeGroupMember) {
        let there = true;
        for (const k of [g.member, ...(g.others ?? [])]) if ((await o.removeGroupMember(g.id, k, id)) === false) there = false;
        if (there || pending.groupUntil === undefined || pending.groupUntil <= now) return;
        // Soon, then each time twice as long after the removal, and once when it can't come any more.
        o.later?.(id, Math.min(pending.groupUntil - now, Math.max(LOOK_AGAIN_MS, now - pending.at)));
        throw new ContractError("busy", "it is removed and can't get in; one last step finishes by itself");
      }
      if (!o.handshake) throw new ContractError("offline", "no handshake to remove the member at yet");
      const stored = await o.store.get(groupKeyRef(g.id));
      if (!stored) throw new ContractError("not_found", "the group's key is gone");
      for (const k of [g.member, ...(g.others ?? [])]) await o.handshake.removeGroupMember(g.id, ed25519FromSecret(stored.value), k);
    });
  }
  const account = o.account;
  if (account && pending.steps.some((s) => s === "account" || s === "hooks" || s === "push" || s === "handshake-account")) {
    await run("account", () => account.revokeDevice(id));
    const fetcher = o.fetch ?? ((req: Request) => fetch(req));
    const del = async (svc: DeviceService | undefined, path: string) => {
      // A step kept from before the service was unconfigured: nothing to tell, so it's done.
      if (!svc) return;
      const token = await account.tokens.current(svc.audience);
      if (!token) throw new ContractError("refused", "no account token");
      const res = await fetcher(new Request(`${svc.url.replace(/\/+$/, "")}${path}`, { method: "DELETE", headers: { authorization: `Bearer ${token.value.reveal()}` }, redirect: "error" }));
      if (!res.ok && res.status !== 404) throw new ContractError("failed", `${svc.audience} answered ${res.status}`);
    };
    const s = o.services ?? {};
    await run("hooks", () => del(s.hooks, `/v1/devices/${encodeURIComponent(id)}`));
    await run("push", () => del(s.push, `/v1/devices/${encodeURIComponent(id)}`));
    await run("handshake-account", () => del(s.handshake, `/v1/accounts/self/devices/${encodeURIComponent(id)}`));
  }
  return { steps };
}
