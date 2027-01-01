// The device registry (spec §8.1; contracts/device-registry.ts): every paired device, phones and browsers included,
// kept in `<home>/devices/registry.json` (public keys, names and dates; no secret is ever in it). This device's own
// key lives in the secret store (`DeviceKey`); the registry holds its public half like any other device's.
//
// Beyond the contract it keeps what lane H's pairing and handshake need:
// * the answer key a desktop's app holds apart from the link key (item 91): the app proves it holds the key by
//   signing a statement, and only then does the registry take it. A change of key is taken only with the current
//   key's signature over the new one (`answerKeyRotateStatement`), here and at every peer, so code that can sign
//   with the link key can remove an answer key (which only takes rights away) but never put its own in. A device
//   whose key was removed or lost gets a new one only by pairing again (or, later, a card answered on another
//   device);
// * the pairs of devices paired without an account (item 81), each with this device's own signing key for the pair
//   (the controller's ruling: a signing key per device per pair, never one key both hold);
// * the group those devices form (the controller's ruling on item 85: one group record per user's account-less
//   devices, which H-M2's lease uses);
// * what a revocation records: the synced keys the revoked device held, so the person is told which to change (§8.1).
import { dirname, join } from "node:path";
import type { DeviceKind, DeviceOs, PhoneApp, Program } from "@waifucave/moss-protocol";
import { AnswerKeyHolder, COMPUTER_NAME_RE, MOSS_PROGRAMS, programAnswerKeyRotateStatement, programAnswerKeyStatement } from "@waifucave/moss-protocol";
import { cleanName, nameProblem, safeDeviceName } from "./names";
import type { Clock } from "../contracts/clock";
import { ContractError, Listeners, type Unsubscribe } from "../contracts/common";
import {
  answerKeyOf, assertPhoneApp, deviceIdFor, holderFitsAlg, type DeviceChange, type DeviceRecord, type DeviceRegistry, type PairingProof,
} from "../contracts/device-registry";
import type { SecretMeta } from "../contracts/secret-store";
import { fromBase64, fromBase64Url, toBase64, utf8 } from "../identity/bytes";
import { encode } from "../links/codec";
import type { DeviceKey } from "../identity/device-key";
import { type AnswerKeyAlg, answerKeyBytes, publicKeyFromBase64, verifyEd25519, verifyKeySignature } from "../identity/keys";
import { queuedText, queueFileWrite } from "../file-writes";
import { readJson } from "../sessions/atomic-file";
import { jsonFileKept, readJsonFile, writeJsonFile } from "./json-file";
import { readIn, readOut, readSame, type BelongRecord, type GroupSet, type OutStatement } from "./belong";
import type { DeviceListSeal } from "./entry-seal";

/** What this device keeps of the person's devices as one group (links/one-group.ts). An older engine leaves it as it is. */
export interface BelongState extends GroupSet {
  /** The name of the stay this device is in: what it signs says so. */
  stay: number;
  /** The outs about this device it held when it last paired: that pairing came after them. Shown at each later one. */
  mine: OutStatement[];
  /** For a device paired here directly, the stay that pairing opened and the outs it came after (none: its first). */
  opened: Record<string, { gen: number; after: string[] }>;
  /** The devices the group's word took out here (or this computer's own removal): they come back when the group says so. One revoked and
   *  not here was removed on this computer alone, before there was a group. */
  cut: string[];
  /** The computers whose hello named the group, so what they are sent they know. */
  aware: string[];
  /** Where each computer last said it is reached. Only hints for a dial, which proves the key. */
  where: Record<string, Whereabouts>;
  /** Since when each device is paired and when it was last seen, on any of them: what the list tells two of the same name apart by. */
  seen?: Record<string, Seen>;
  /** This device is out: the outs that said so, told at its door to a member that hasn't heard, and the members it had. */
  parted?: { outs: OutStatement[]; from: string[] };
  /** The devices this one is no longer with because it was the one that went: none of them was removed. */
  leftBehind?: string[];
}

/** `gen`: the stay it is about. `since`: from the one it was paired with. */
export interface Seen { gen: number; since?: number; at?: number }

export interface Whereabouts {
  relay?: string;
  direct: string[];
  /** The computer's own count: a later one replaces an earlier. */
  n: number;
}

const NO_GROUP: BelongState = { ins: [], outs: [], stay: 0, mine: [], opened: {}, cut: [], aware: [], where: {} };

/** A pair of devices paired without an account (item 81). The pair's signing keys stay in the secret store. */
export interface PairRecord {
  /** Shared by both devices: chosen at pairing. */
  pairId: string;
  peer: string;
  createdAt: number;
  /** This device's signing key for this pair, public half, base64. */
  ownKey: string;
  /** The peer's signing key for this pair, public half, base64. */
  peerKey: string;
  /** The registration both devices signed (public: keys and signatures), kept until the service takes it. */
  registration?: { t: number; keys: [string, string]; sigs: [string, string] };
  /** When the handshake service took the pair's registration. */
  registeredAt?: number;
  endedAt?: number;
}

/** The user's account-less devices as one group (H-M2's lease record lives at the service under it). */
export interface GroupRecord {
  id: string;
  joinedAt: number;
  /** This device's signing key for the group, public half, base64; its seed is in the secret store. */
  ownKey: string;
  /** The members this device knows, by device id, with their group keys and when they vote (the service's last read;
   *  null: not yet known to vote). */
  members: Record<string, { key: string; since: number; votesFrom?: number | null }>;
  /** When this device votes in the group, as the service's last read said. */
  votesFrom?: number | null;
  /** How many members the service names, as of its last read (a merge's survivor rule compares these). */
  size?: number;
  /** How many of those members this device can't name (no device it knows holds the key), as of the last read: any
   *  turns off the main's exception to fencing (H-M2's check 4, L4). */
  unknownMembers?: number;
  /** The group this one replaced after this device was removed from it (group recovery's two-voter case). */
  recoveredFrom?: string;
  /** Every key ever bound to each device in this group, so a revoke removes them all (H-M2's check 2). */
  keysEver?: Record<string, string[]>;
  /** A founding or a join the service hasn't taken yet (it was unreachable), signed, to send again. */
  pendingCreate?: { group: string; key: string; t: number; sig: string };
  /** `via`: the device whose admit it is, to ask for a fresh one when this one goes stale. */
  pendingJoin?: { key: string; t: number; sig: string; by: string; bysig: string; from?: string; via?: string };
}

/** How this device left a group: moved with a merge or an invite, removed by another member, or left on its own
 *  (its revoke couldn't reach a quorum, so it started a new group). */
export type GroupLeaving = "moved" | "removed" | "left";

/** The synced keys a revoked device held, kept so the person is told which ones to change (§8.1). */
export interface RotationRecord {
  device: string;
  startedAt: number;
  items: { owner: string; name: string; rotatedAt?: number }[];
}

/** A setup date: a positive whole number of milliseconds, not in the future (a minute's skew allowed). */
export function validSince(at: unknown, now: number): at is number {
  return typeof at === "number" && Number.isSafeInteger(at) && at > 0 && at <= now + 60_000;
}

interface FileShape {
  v: 1;
  self: string;
  devices: DeviceRecord[];
  pairs: PairRecord[];
  group?: GroupRecord;
  rotations: RotationRecord[];
  /** The `at` of the last signed update each peer sent, so an old one can't be replayed. */
  updates: Record<string, number>;
  /** Each device's X25519 key for the handshake's account-scope boxes, base64url (lane I's need; the contract's
   *  `DeviceRecord` has no field for it yet). */
  boxKeys: Record<string, string>;
  /** This device's answer key's proofs, which its peers check before they take it (B1 of H-M1's review). */
  answerKeyProof?: AnswerKeyProof;
  /** Devices (this one too) whose answer key was removed: a new first key isn't taken for them. */
  answerKeyGone: Record<string, number>;
  /** A revocation's steps at the services that haven't been confirmed yet, to send again (S5). */
  pendingRevokes: PendingRevoke[];
  /** Groups this device left: moved out of in a merge, or was removed from by another member. It never goes back to one
   *  on its own. */
  groupsLeft: Record<string, { at: number; how: GroupLeaving }>;
  /** When each computer's MOSS home was first set up (ms epoch): the computer's own word (`own`: it said so itself over its link) or a
   *  third computer's report of it (kept only until the own word comes). Beside `updates`; an older engine ignores it. */
  since?: Record<string, { at: number; own?: true }>;
  /** The `at` of the last program-keys message each peer sent (`applyPeerProgramKeys`), so an old one can't be replayed. */
  programUpdates?: Record<string, number>;
  /** When this holder took each peer program key it holds (its own clock): a hand-over chain's first step must come
   *  after it, so an old hand-over signed before the held key was taken can't be spliced in (lane XC, xc-6). */
  programTakenAt?: Record<string, Partial<Record<Program, number>>>;
  /** A peer program key that came with no hand-over from the held one (an app reinstalled there): waiting on the
   *  person's card on THIS computer. At most one per device and program; a newer key replaces it. */
  programPending?: Record<string, Partial<Record<Program, PendingProgramKey>>>;
  /** The keys the person said no to on that card, never asked about again (at most `MAX_DECLINED_PROGRAM_KEYS`). */
  programDeclined?: Record<string, Partial<Record<Program, string[]>>>;
  /** The keys this holder replaced, never taken again, even with their own valid registration (at most
   *  `MAX_RETIRED_PROGRAM_KEYS`). */
  programRetired?: Record<string, Partial<Record<Program, string[]>>>;
  /** The person's devices as one group: the signed statements about who belongs. */
  belong?: BelongState;
  /** The phones that hold more than one key here, by their own word (devices/belong.ts `phones`): each row is shown and removed as one. */
  phoneRows?: string[][];
  /** Each paired device's seal by its id (devices/entry-seal.ts). An older engine keeps them as they are. */
  seals?: Record<string, string>;
}

/** The held key's hand-over to the next one: its signature over `programAnswerKeyRotateStatement` (base64). */
export interface ProgramKeyHandOverStep {
  from: string;
  to: string;
  at: number;
  signature: string;
}

/** A computer's program answer keys, as it sends them to its peers (lane XC): MOSS's, MOSS Code's and the host's, each
 *  with the key's own registration signature over `programAnswerKeyStatement` (base64), and the chain of hand-overs
 *  that led to it (`handOvers`, each signed by the key it replaces; outside the link signature, which they don't need). */
export interface PeerProgramKeys {
  keys: { program: Program; publicKey: string; held: AnswerKeyHolder; alg?: AnswerKeyAlg; registration: string; handOvers?: ProgramKeyHandOverStep[] }[];
  at: number;
}

/** A peer's program key waiting on the person's card here. */
export interface PendingProgramKey {
  publicKey: string;
  held: AnswerKeyHolder;
  alg?: AnswerKeyAlg;
  registration: string;
  /** When it came (this computer's clock). */
  at: number;
}

/** What a peer's program keys did here: a key waiting on the person's card (`pending`), or no longer waiting
 *  (`settled`: taken by a hand-over or the card's yes, declined, or the device revoked). */
export type ProgramKeyChange = { type: "pending"; device: string; program: Program; key: PendingProgramKey } | { type: "settled"; device: string; program: Program };

export const MAX_PROGRAM_HAND_OVERS = 16;
export const MAX_DECLINED_PROGRAM_KEYS = 16;
export const MAX_RETIRED_PROGRAM_KEYS = 64;
/** How far the two computers' clocks may differ when a hand-over's first step is held to the time this holder took
 *  the key (the local hand-over's own skew, `PROGRAM_KEY_HAND_OVER_SKEW_MS`). */
export const PROGRAM_HAND_OVER_CLOCK_SLACK_MS = 5 * 60 * 1000;

/** The keys `handOvers` walks through from `from` (the key held here) to `to`, excluding `to` (so the held key first),
 *  or null when it doesn't: each step signed by the key it replaces over `programAnswerKeyRotateStatement` naming this
 *  device and this program, its first step no earlier than `notBefore` and each later step no earlier than the one
 *  before. Steps from before the held key are skipped. Only the last `MAX_PROGRAM_HAND_OVERS` steps are read: a longer
 *  chain whose start is cut off doesn't reach the held key, and the new key falls back to the person's card. */
function programHandOverPath(id: string, program: Program, from: { publicKey: string; alg?: AnswerKeyAlg }, to: string, handOvers: unknown, notBefore: number): string[] | null {
  if (!Array.isArray(handOvers)) return null;
  let current = from.publicKey;
  let alg = algOf(from);
  let last = notBefore;
  const path: string[] = [];
  for (const h of handOvers.slice(-MAX_PROGRAM_HAND_OVERS) as Partial<ProgramKeyHandOverStep>[]) {
    if (typeof h !== "object" || h === null || typeof h.from !== "string" || typeof h.to !== "string" || !Number.isSafeInteger(h.at) || typeof h.signature !== "string") return null;
    if (h.from !== current) continue;
    if (h.at! < last) return null;
    // The held key signs with its own algorithm. A key between two hand-overs is the app's own Ed25519 key (MOSS, MOSS
    // Code and the host make no other); a step from a key that isn't one (a P-256 point) is refused, not guessed at.
    const k = answerKeyBytes(alg, h.from);
    const sig = fromBase64(h.signature);
    const statement = programAnswerKeyRotateStatement({ device: id, program, from: h.from, to: h.to, at: h.at! });
    if (k === null || sig === null || !verifyKeySignature(alg, k, utf8(statement), sig)) return null;
    path.push(current);
    current = h.to;
    alg = "ed25519";
    last = h.at!;
    if (current === to) return path;
  }
  return null;
}

const capped = (list: readonly string[], add: string, max: number): string[] => [...list.filter((x) => x !== add), add].slice(-max);

/** What a computer's link key signs over its program keys: the device, the time and every key with its registration. */
export function programKeysStatement(id: string, msg: PeerProgramKeys): Uint8Array {
  return encode(["moss/device-program-keys/1", id, msg.at, msg.keys.map((k) => [k.program, k.publicKey, k.held, k.alg ?? "ed25519", k.registration])]);
}

/** What a revocation still has to tell the services, kept until each confirms (devices/account-devices.ts). */
/** How long after a pairing the paired device can still come into the group's record: the service's 10 minutes, and one for the clocks. */
export const JOIN_LASTS_MS = 11 * 60_000;

export interface PendingRevoke {
  device: string;
  at: number;
  steps: string[];
  /** The account-less pair to end, whose keys are kept until the service has ended it. */
  pair?: string;
  /** The group and the revoked member's key in it, to remove at the service, with every other key ever bound to it. */
  group?: { id: string; member: string; others?: string[] };
  /** Not before this (ms): the computer the device was removed on tells the group's record first. */
  groupAfter?: number;
  /** Until this (ms) it could still come into the group's record by the pairing it was removed in: the group's step is done only once it was taken
   *  out there, or wasn't there after this. */
  groupUntil?: number;
}

/** What makes a peer take a device's answer key: the app's own registration of the key (signed by it), and the chain
 *  of rotations from each earlier key, each signed by the key it replaces. */
export interface AnswerKeyProof {
  /** The new key's signature over `answerKeyStatement`, base64. */
  registration: string;
  /** Oldest first; each `signature` is by `from` over `answerKeyRotateStatement`. At most `MAX_ROTATIONS` kept. */
  rotations: AnswerKeyRotation[];
}

export interface AnswerKeyRotation {
  from: string;
  to: string;
  at: number;
  signature: string;
  /** The algorithms of `from` and `to` (ed25519 when absent; B's #187). */
  fromAlg?: AnswerKeyAlg;
  toAlg?: AnswerKeyAlg;
}

/** An answer key as the registry keeps it: B's #187 adds `alg` to the contract's record; until it lands, here. */
export type AnswerKeyRecord = NonNullable<DeviceRecord["answerKey"]> & { alg?: AnswerKeyAlg };
const algOf = (k: object | undefined): AnswerKeyAlg => (k as { alg?: AnswerKeyAlg } | undefined)?.alg ?? "ed25519";

/** Long enough that a peer away for years of rotations still follows the chain (H-M1's review); a peer that can't
 *  re-anchors by pairing again. */
const MAX_ROTATIONS = 256;

const KINDS: readonly DeviceKind[] = ["desktop", "server", "cloud", "phone", "browser"];

// Keeps its old spelling on purpose: clients that keep the old name speak this value on the wire.
/** What a device's app signs to show it holds an answer key. The statement covers the key's algorithm (B's #187): a
 *  P-256 key's is `clover/answer-key/2` with `alg` last; an Ed25519 key's stays `clover/answer-key/1`. */
export function answerKeyStatement(deviceId: string, publicKey: string, held: string, alg: AnswerKeyAlg = "ed25519"): Uint8Array {
  return alg === "ed25519"
    ? utf8(`clover/answer-key/1\n${deviceId}\n${publicKey}\n${held}`)
    : utf8(`clover/answer-key/2\n${deviceId}\n${publicKey}\n${held}\n${alg}`);
}

// Keeps its old spelling on purpose: clients that keep the old name speak this value on the wire.
/** What the current answer key signs to hand over to the next one. */
export function answerKeyRotateStatement(deviceId: string, from: string, to: string, at: number): Uint8Array {
  return utf8(`clover/answer-key-rotate/1\n${deviceId}\n${from}\n${to}\n${at}`);
}

/** Whether `proof` carries a device's answer key from `from` (undefined: the device had none) to `to`. */
function provesAnswerKey(id: string, from: { publicKey: string; alg?: AnswerKeyAlg } | undefined, to: { publicKey: string; held: string; alg?: AnswerKeyAlg }, proof: AnswerKeyProof | undefined): boolean {
  if (!proof || typeof proof.registration !== "string" || !Array.isArray(proof.rotations)) return false;
  const next = answerKeyBytes(algOf(to), to.publicKey);
  const reg = fromBase64(proof.registration);
  if (!next || !reg || !verifyKeySignature(algOf(to), next, answerKeyStatement(id, to.publicKey, to.held, algOf(to)), reg)) return false;
  if (from === undefined || from.publicKey === to.publicKey) return true;
  // Walk the chain from the key this device knows to the new one, each step signed by the key it replaces, with that
  // key's own algorithm.
  let current = from.publicKey;
  let alg = algOf(from);
  for (const r of proof.rotations.slice(-MAX_ROTATIONS)) {
    if (!r || r.from !== current || typeof r.to !== "string" || typeof r.at !== "number" || typeof r.signature !== "string") continue;
    const k = answerKeyBytes(alg, r.from);
    const sig = fromBase64(r.signature);
    if (!k || !sig || !verifyKeySignature(alg, k, answerKeyRotateStatement(id, r.from, r.to, r.at), sig)) return false;
    current = r.to;
    alg = r.toAlg ?? "ed25519";
    if (current === to.publicKey) return true;
  }
  return false;
}

export interface FileDeviceRegistryOptions {
  /** The MOSS home; the registry is `devices/registry.json` in it. */
  home: string;
  key: DeviceKey;
  self: { name: string; kind?: DeviceKind; os?: DeviceOs; computer?: string; hasDisplay?: boolean;
    /** A phone's app (`moss` or `code`), written into its own record when the registry is made and never again: an
     *  existing registry keeps the app it has, whatever is passed here. Only a phone has one. */
    app?: PhoneApp };
  clock: Pick<Clock, "now">;
  /** What an entry needs to count (devices/entry-seal.ts). Without it (a test's list) every entry does. */
  seal?: DeviceListSeal;
  log?: (line: string) => void;
  /** For tests: the setup date this computer says for itself (otherwise its own record's `addedAt`). */
  setupDate?: number;
  /** For a revocation's rotation list: the synced items this computer holds, by owner and name only, never values
   *  (key sync's `rotationItems`, sync/key-items.ts). `setRotationItems` replaces it while running. */
  rotationItems?: () => Promise<RotationRecord["items"]>;
  /** The older form, when `rotationItems` isn't given: the synced items of a contract secret store. */
  syncedSecrets?: () => Promise<SecretMeta[]>;
}

const ENTRY_ID = /^[a-z0-9]{16,64}$/;
/** How long after a start the key store is asked again whether the list was sealed before, when it gave no answer. */
export const SEAL_AGAIN_MS = 60_000;

const lastSeenPath = (registry: string): string => join(dirname(registry), "last-seen.json");

/** The devices this one (`me`) is no longer with because it was the one that went. An older MOSS didn't note them (`leftBehind`): there they are the ones it parted
 *  from, and once it is paired again the ones it cut with no removal of them to show, where it holds an out about itself. */
export function leftBehindOf(s: BelongState, me: string): string[] {
  if (s.leftBehind !== undefined || s.parted !== undefined) return s.leftBehind ?? s.parted!.from;
  return [...s.mine, ...s.outs].some((o) => o.device === me) ? s.cut.filter((id) => !s.outs.some((o) => o.device === id)) : [];
}

export class FileDeviceRegistry implements DeviceRegistry {
  readonly #path: string;
  readonly #clock: Pick<Clock, "now">;
  readonly #setupDate: number | undefined;
  readonly #listeners = new Listeners<DeviceChange>();
  readonly #programListeners = new Listeners<ProgramKeyChange>();
  #rotationItems: FileDeviceRegistryOptions["rotationItems"];
  #oldNames: (() => ReadonlyArray<{ device?: string; name: string }>) | undefined;
  #state: FileShape;
  /** A confirmed move being sent to the service. Until it answers, keep the
   *  live group unchanged but make every save restartable as a pending join. */
  #moving: GroupRecord | undefined;
  /** When the record a new one replaces was made, by device. */
  readonly #removedAt = new Map<string, number>();
  readonly #seal: DeviceListSeal | undefined;
  readonly #log: (line: string) => void;
  /** The entries of the file without a good seal: kept there, let in nowhere (`unconfirmed`). */
  #apart: DeviceRecord[] = [];
  // Rows a newer registry understands stay outside the active device list, even
  // at first seal. Keep their original seals, never issue this version's for them.
  #unread: DeviceRecord[] = [];
  #unreadSeals: Record<string, string> = {};
  /** The devices of a list with no seal at all that the key store said nothing about: they go on in this run, unsealed. `asked`: it said since that the list was
   *  sealed before, so the next start sets them apart (nobody hears of them as removed: that would take their files with them). */
  #unsure: { ids: Set<string>; asked: boolean } | undefined;

  private constructor(path: string, state: FileShape, opts: FileDeviceRegistryOptions) {
    this.#path = path;
    this.#state = state;
    this.#clock = opts.clock;
    this.#setupDate = opts.setupDate;
    this.#seal = opts.seal;
    this.#log = opts.log ?? (() => {});
    const synced = opts.syncedSecrets;
    this.#rotationItems = opts.rotationItems ?? (synced === undefined ? undefined : async () => (await synced()).filter((m) => m.synced)
      .map((m) => ({ owner: m.ref.owner.kind === "plugin" ? `plugin:${m.ref.owner.pluginId}` : m.ref.owner.kind, name: m.ref.name })));
  }

  /** Opens the registry, writing it with this device as its first entry if it isn't there yet. A registry written
   *  for another device key is refused: the key is the device. */
  static async open(opts: FileDeviceRegistryOptions): Promise<FileDeviceRegistry> {
    const path = join(opts.home, "devices", "registry.json");
    const existing = readJsonFile<FileShape>(path);
    const kind = opts.self.kind ?? "desktop";
    const runsCore = kind === "desktop" || kind === "server" || kind === "cloud";
    if (existing) {
      if (existing.v !== 1 || existing.self !== opts.key.id) throw new ContractError("conflict", "the device registry belongs to another device key");
      const unread: DeviceRecord[] = [];
      if (Array.isArray(existing.devices)) existing.devices = existing.devices.filter((d) => {
        if (typeof d !== "object" || d === null || Array.isArray(d)) return false;
        if (typeof d.kind === "string" && !KINDS.includes(d.kind)) {
          if (d.id === existing.self) throw new ContractError("conflict", "this device needs a newer MOSS");
          unread.push(d);
          return false;
        }
        return ENTRY_ID.test(String(d.id));
      });
      // This device's own name, from before the one rule for names (`names.ts`) or from the operating system, is made safe now: every
      // other device turns away a name that fails it, and a person could not have chosen it.
      const own = existing.devices.find((d) => d.id === existing.self);
      const cleaned = own !== undefined && nameProblem(own.name) !== null;
      if (own !== undefined && cleaned) own.name = safeDeviceName(own.name);
      const reg = new FileDeviceRegistry(path, {
        ...existing, pairs: existing.pairs ?? [], rotations: existing.rotations ?? [], updates: existing.updates ?? {}, boxKeys: existing.boxKeys ?? {},
        answerKeyGone: existing.answerKeyGone ?? {}, pendingRevokes: existing.pendingRevokes ?? [], groupsLeft: existing.groupsLeft ?? {},
      }, opts);
      reg.#unread = unread;
      for (const d of unread) {
        if (ENTRY_ID.test(d.id) && typeof existing.seals?.[d.id] === "string") reg.#unreadSeals[d.id] = existing.seals[d.id]!;
      }
      const sealed = await reg.#judge();
      const out = reg.#dropRemoved();
      if (out > 0) reg.#log(`[devices] ${out} removed device(s) still stood in the group's record here: taken out of it`);
      if ((cleaned && !sealed) || out > 0) await reg.#save().catch(() => undefined);
      const seen = readJson(lastSeenPath(path)) as Record<string, unknown> | undefined;
      for (const d of reg.#state.devices) {
        const at = seen?.[d.id];
        if (typeof at === "number" && Number.isSafeInteger(at) && at > (d.lastSeenAt ?? 0)) d.lastSeenAt = at;
      }
      return reg;
    }
    { const why = nameProblem(opts.self.name); if (why !== null) throw new ContractError("invalid", why); }
    if (opts.self.app !== undefined) assertPhoneApp(kind, opts.self.app);
    const self: DeviceRecord = {
      id: opts.key.id, name: opts.self.name, kind, runsCore, publicKey: opts.key.publicKeyBase64,
      addedAt: opts.clock.now(), addedBy: "self",
      ...(opts.self.os === undefined ? {} : { os: opts.self.os }),
      ...(runsCore ? { computer: ((c) => (computerNameProblem(c) === null ? c : computerNameFor(c) || "Computer"))(opts.self.computer ?? opts.self.name) } : {}),
      ...(opts.self.hasDisplay === undefined ? {} : { hasDisplay: opts.self.hasDisplay }),
      ...(opts.self.app === undefined ? {} : { app: opts.self.app }),
    };
    const state: FileShape = { v: 1, self: self.id, devices: [self], pairs: [], rotations: [], updates: {}, boxKeys: {}, answerKeyGone: {}, pendingRevokes: [], groupsLeft: {} };
    await writeJsonFile(path, state);
    const reg = new FileDeviceRegistry(path, state, opts);
    await reg.#seal?.begin().catch((e: unknown) => reg.#log(`[devices] the key store didn't take that the list is sealed; asked again at the next start: ${e instanceof Error ? e.message : String(e)}`));
    return reg;
  }

  /** This computer has a new key (devices/new-key.ts): the list is written for it. Its own row goes on under the new id; what an app signed for the old one is
   *  made anew by the app. The devices the person removed stay removed, the others were with the old key. */
  static async withNewKey(home: string, old: string, key: DeviceKey): Promise<void> {
    const path = join(home, "devices", "registry.json");
    const st = readJsonFile<FileShape>(path);
    if (st === undefined || st.self !== old) return;
    const own = st.devices.find((d) => d.id === old);
    if (own === undefined) throw new ContractError("conflict", "the device registry has no row of its own device");
    const { answerKey: _a, answerKeys: _k, ...self } = own;
    const behind = new Set(st.belong === undefined ? [] : leftBehindOf({ ...NO_GROUP, ...st.belong }, old));
    await writeJsonFile(path, {
      v: 1, self: key.id,
      devices: [{ ...self, id: key.id, publicKey: key.publicKeyBase64 }, ...st.devices.filter((d) => d.id !== old && d.revokedAt !== undefined && !behind.has(d.id))],
      pairs: (st.pairs ?? []).filter((p) => p.endedAt !== undefined), rotations: st.rotations ?? [], updates: {}, boxKeys: {}, answerKeyGone: {}, pendingRevokes: st.pendingRevokes ?? [],
      groupsLeft: { ...st.groupsLeft, ...(st.group === undefined ? {} : { [st.group.id]: { at: Date.now(), how: "removed" as const } }) },
    } satisfies FileShape);
  }

  /** Which entries count (devices/entry-seal.ts); true when it wrote the file. The group's statements are read again too, each by its signature. */
  async #judge(): Promise<boolean> {
    const seal = this.#seal, st = this.#state;
    if (seal === undefined) return false;
    if (st.belong !== undefined) {
      const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
      const read = <T>(v: unknown, one: (x: unknown) => T | undefined): T[] => list(v).flatMap((x) => { const s = one(x); return s === undefined ? [] : [s]; });
      const { ins, outs, same } = st.belong;
      st.belong = { ...st.belong, ins: read(ins, readIn), outs: read(outs, readOut), ...(same === undefined ? {} : { same: read(same, readSame) }) };
      const lost = list(ins).length + list(outs).length + list(same).length - st.belong.ins.length - st.belong.outs.length - (st.belong.same?.length ?? 0);
      if (lost > 0) this.#log(`[devices] ${lost} statement(s) about the devices aren't signed as they should be and don't count`);
    }
    const seals = st.seals !== null && typeof st.seals === "object" ? st.seals : {};
    const live = st.devices.filter((d) => d.id !== st.self && d.revokedAt === undefined);
    const good = new Set(live.filter((d) => seal.holds(d, seals[d.id])));
    // The first of two entries of one device is the device.
    const seen = new Set<string>();
    for (const d of good) if (seen.has(d.id)) good.delete(d); else seen.add(d.id);
    let begun: boolean | undefined;
    try { begun = await seal.begun(); } catch (e) { this.#log(`[devices] the key store didn't say whether the device list was sealed before: ${e instanceof Error ? e.message : String(e)}`); }
    if (begun === true || good.size > 0) {
      this.#setApart(live.filter((d) => !good.has(d)));
      if (begun === false) await seal.begin().catch(() => undefined);
      return false;
    }
    if (begun === undefined && live.length > 0) {
      this.#unsure = { ids: new Set(live.map((d) => d.id)), asked: false };
      this.#askAgain();
      return false;
    }
    return this.#sealFirst(live.length);
  }

  /** The list as it is, sealed for the first time: the file first, then the store's word, so a stop in between only does it again. */
  async #sealFirst(n: number): Promise<boolean> {
    try { await this.#save(); await this.#seal!.begin(); } catch (e) { this.#log(`[devices] the device list is sealed at the next start: ${e instanceof Error ? e.message : String(e)}`); return true; }
    if (n > 0) this.#log(`[devices] the device list is sealed from now on (${n} paired)`);
    return true;
  }

  #setApart(gone: readonly DeviceRecord[]): void {
    if (gone.length === 0) return;
    const out = new Set(gone);
    this.#state.devices = this.#state.devices.filter((d) => !out.has(d));
    this.#apart.push(...gone);
    this.#log(`[devices] ${gone.length} device(s) in the list weren't confirmed by this MOSS and aren't let in; Devices shows them`);
  }

  #askAgain(): void {
    const t = setTimeout(() => void (async () => {
      const waiting = this.#unsure;
      if (waiting === undefined) return;
      let begun: boolean;
      try { begun = await this.#seal!.begun(); } catch { this.#askAgain(); return; }
      if (begun) {
        waiting.asked = true;
        this.#log(`[devices] ${waiting.ids.size} device(s) in the list weren't confirmed by this MOSS; they aren't let in from the next start on`);
        void this.#save();
        return;
      }
      this.#unsure = undefined;
      await this.#sealFirst(waiting.ids.size);
    })().catch(() => undefined), SEAL_AGAIN_MS);
    (t as { unref?: () => void }).unref?.();
  }

  /** The devices the file names that this engine never confirmed. They are in no other answer of the registry. */
  unconfirmed(): { id: string; name: string; kind: DeviceKind; addedAt: number }[] {
    const seen = new Set<string>();
    return this.#apart.flatMap((d) => {
      if (seen.has(d.id)) return [];
      seen.add(d.id);
      return [{ id: d.id, name: typeof d.name === "string" && nameProblem(d.name) === null ? d.name : "Unnamed device", kind: KINDS.includes(d.kind) ? d.kind : "desktop", addedAt: Number.isSafeInteger(d.addedAt) && d.addedAt > 0 ? d.addedAt : 0 }];
    });
  }

  /** Whether the entry goes on only because the key store hasn't said whether the list was sealed before: nothing is signed or passed on for it. */
  unsure(id: string): boolean { return this.#unsure?.ids.has(id) === true; }

  /** Takes one of them out of the file. */
  forgetUnconfirmed(id: string): boolean {
    const had = this.#apart.length;
    this.#apart = this.#apart.filter((d) => d.id !== id);
    if (this.#apart.length === had) return false;
    for (const p of this.#state.pairs) if (p.peer === id && p.endedAt === undefined) p.endedAt = this.#clock.now();
    if (this.#state.group) delete this.#state.group.members[id];
    void this.#save();
    this.#listeners.emit({ type: "revoked", id, reason: "taken out of the list by the user" });
    return true;
  }

  /** The device comes in now, by a way that counts: what stood in the file under its id is no more. */
  #comesIn(id: string): void {
    this.#unsure?.ids.delete(id);
    // Its key in the group comes with this way in.
    if (this.#state.group) delete this.#state.group.members[id];
    if (!this.#apart.some((d) => d.id === id)) return;
    this.#apart = this.#apart.filter((d) => d.id !== id);
    delete this.#state.answerKeyGone[id];
    delete this.#state.updates[id];
  }

  self(): DeviceRecord {
    return { ...this.#find(this.#state.self)! };
  }

  /** Devices whose pairing the drive still takes. They are in no list, and not known to anyone who asks, until it has them: a device is there for the
   *  whole engine in the step that says so (`added`), so nobody meets one (a link that comes up) before the others heard of it. */
  readonly #coming = new Set<DeviceRecord>();
  readonly #admitted = new Map<string, { at: number; until: number }>();
  #shown(d: DeviceRecord): boolean { return d.revokedAt !== undefined || !this.#coming.has(d); }

  list(): DeviceRecord[] {
    return this.#state.devices.filter((d) => d.revokedAt === undefined && this.#shown(d)).map((d) => ({ ...d }));
  }

  /** Every device, revoked ones too (the sidecar closes their links as revoked). */
  all(): DeviceRecord[] {
    return this.#state.devices.filter((d) => this.#shown(d)).map((d) => ({ ...d }));
  }

  get(id: string): DeviceRecord | undefined {
    const d = this.#find(id);
    return d && this.#shown(d) ? { ...d } : undefined;
  }

  /** One removal unit, with separate link and answer keys for the two apps, and for each key a phone said is its own too. The first
   *  is the one its row is shown by, the same on every member. */
  phoneFamily(id: string): string[] {
    const one = this.#phoneApps(id);
    const all = new Set(one);
    for (let grew = true; grew;) {
      grew = false;
      for (const row of this.#state.phoneRows ?? []) {
        if (!row.some((x) => all.has(x))) continue;
        for (const x of row) {
          const d = this.#find(x);
          if (d?.kind !== "phone" || d.revokedAt !== undefined || all.has(x)) continue;
          for (const y of this.#phoneApps(x)) all.add(y);
          grew = true;
        }
      }
    }
    if (all.size === one.length) return one;
    const first = [...all].filter((x) => { const d = this.#find(x); return d !== undefined && d.phoneParent === undefined && d.revokedAt === undefined; }).sort()[0] ?? one[0]!;
    return [first, ...[...all].filter((x) => x !== first).sort()];
  }

  /** Which keys are one phone, as the group's statements say; told as a change of the devices in a row that is new or gone. */
  setPhoneRows(rows: readonly (readonly string[])[]): void {
    const was = this.#state.phoneRows ?? [];
    if (JSON.stringify(was) === JSON.stringify(rows)) return;
    if (rows.length > 0) this.#state.phoneRows = rows.map((r) => [...r]);
    else delete this.#state.phoneRows;
    void this.#save();
    for (const id of new Set([...was, ...rows].flat())) {
      const d = this.#find(id);
      if (d !== undefined && d.revokedAt === undefined) this.#listeners.emit({ type: "changed", device: { ...d } });
    }
  }

  /** The apps paired on the phone `id` belongs to. */
  phoneHasApp(id: string, app: DeviceRecord["app"]): boolean {
    return this.phoneFamily(id).some((x) => this.#find(x)?.app === app);
  }

  /** The key of the phone's other app here, by the signed introduction of one of the two. */
  otherApp(id: string): string | undefined {
    const other = this.#phoneApps(id).find((x) => x !== id);
    return other === undefined || this.#find(other)?.revokedAt !== undefined ? undefined : other;
  }

  /** Whether `other` is the key that the phone's other app, `app`, has here now: what an introduction in its place may name. */
  isOtherApp(id: string, other: string, app: DeviceRecord["app"]): boolean {
    return this.otherApp(id) === other && this.#find(other)?.app === app;
  }

  /** An app of a phone that THIS engine was pairing again as it ended: both of its keys are here. `whole`: the new one's pairing was written down. A key
   *  that came by the group is another member's exchange, which the group's statements settle. */
  cutExchange(): { old: string; now: string; whole: boolean } | undefined {
    const on = this.#state.devices.filter((d) => d.kind === "phone" && d.revokedAt === undefined);
    for (const now of on) {
      const first = now.phoneParent === undefined ? undefined : on.find((d) => d.id === now.phoneParent);
      if (!first || now.addedBy !== "code") continue;
      const old = on.find((d) => d.id !== now.id && d.app === now.app && on.indexOf(d) < on.indexOf(now) && (d.phoneParent === first.id || d.id === first.phoneParent));
      if (old) return { old: old.id, now: now.id, whole: this.pairWith(now.id) !== undefined };
    }
    return undefined;
  }

  #phoneApps(id: string): string[] {
    const d = this.#find(id);
    if (d?.kind !== "phone") return [id];
    const root = d.phoneParent ?? id;
    const child = this.#state.devices.find((x) => x.phoneParent === root && x.revokedAt === undefined);
    return child ? [root, child.id] : [root];
  }

  /** `member`: the key it takes into this device's group, bound in the same step it comes into the list: whoever removes it from then on has it removed from
   *  the group too, also while its pairing is still being written down. */
  async add(device: Omit<DeviceRecord, "addedAt" | "addedBy" | "revokedAt">, proof: PairingProof, member?: string): Promise<DeviceRecord> {
    const existing = this.#find(device.id);
    if (existing && existing.revokedAt === undefined) throw new ContractError("conflict", `${device.id} is already paired`);
    if (existing?.revokedAt !== undefined) throw new ContractError("refused", `${device.id} was revoked; pair it again with a new key`);
    if (proof.via === "self") throw new ContractError("invalid", "only this device is added as itself");
    const key = publicKeyFromBase64(device.publicKey);
    if (!key || (await deviceIdFor(key)) !== device.id) throw new ContractError("invalid", "the id doesn't match the key");
    { const why = nameProblem(device.name); if (why !== null) throw new ContractError("invalid", why); }
    if (!KINDS.includes(device.kind)) throw new ContractError("invalid", `unknown device kind ${String(device.kind)}`);
    // A phone's app is taken as the pairing gave it, here and nowhere else; an account's device list carries none.
    if (device.app !== undefined) assertPhoneApp(device.kind, device.app);
    // A record's answer key as its pairing or the account gave it: its holder and algorithm must be known ones; a key
    // that doesn't fit its algorithm (a P-256 point labelled Ed25519) is kept, and simply never verifies an answer
    // (B's DeviceRegistry conformance, `answer-alg`).
    if (device.answerKey !== undefined) this.#checkAnswerKeyLabel(device.answerKey);
    // Every computer has its tree name (§9.1; lane J's ask): the one it names, if it passes lane J's rules, else one made
    // from its name; unique here ignoring case, with a `-2` on a collision (S4 of H-M1's review).
    const computer = device.runsCore ? { computer: this.#treeName(device.computer ?? device.name, device.id) } : {};
    // Recheck after the asynchronous id derivation. No await between eligibility, insertion and save.
    if (this.#find(device.id) || device.phoneParent !== undefined) throw new ContractError("refused", "invalid device registration");
    const record: DeviceRecord = { ...stripUndefined(device), ...computer, addedAt: this.#addedNow(device.id), addedBy: proof.via };
    if ("phoneParent" in proof) {
      const first = this.#find(proof.phoneParent);
      // In place of the key the other app has here, or as the phone's first other app.
      const fits = first !== undefined && (proof.replaces === undefined ? first.phoneParent === undefined && !this.phoneHasApp(first.id, device.app) : this.isOtherApp(first.id, proof.replaces, device.app));
      if (!first || !fits || first.kind !== "phone" || first.runsCore || first.revokedAt !== undefined || !first.app ||
          !first.answerKey || !(this.pairWith(first.id) || first.addedBy === "group") || device.kind !== "phone" || device.runsCore || !device.app ||
          first.app === device.app || !device.answerKey || first.answerKey.publicKey === device.answerKey.publicKey ||
          first.os !== device.os) throw new ContractError("refused", "this phone cannot add another app");
      record.phoneParent = first.id;
      record.name = first.name;
    }
    this.#comesIn(record.id);
    this.#state.devices.push(record);
    this.#coming.add(record);
    const bound = member !== undefined && this.#state.group !== undefined && this.#state.group.members[record.id] === undefined && this.addGroupMember(record.id, member);
    try {
      await this.#save();
    } catch (err) {
      if (bound) this.#unbind(record.id, member!);
      // The person hears that it isn't paired, so it isn't.
      this.#state.devices = this.#state.devices.filter((x) => x !== record);
      void this.#save();
      throw err;
    } finally { this.#coming.delete(record); }
    // (Removed while the drive took it: nobody hears that it came.)
    if (record.revokedAt === undefined) this.#listeners.emit({ type: "added", device: { ...record } });
    return { ...record };
  }

  /** A device that was removed comes back: by a new pairing the person confirmed (the caller adds it next). Only its
   *  record goes; what was said about its keys goes with it, since the pairing brings them anew. */
  clearRemoved(id: string): void {
    const d = this.#find(id);
    if (!d || d.revokedAt === undefined || id === this.#state.self) return;
    this.#removedAt.set(id, d.addedAt);
    this.#state.devices = this.#state.devices.filter((x) => x !== d);
    delete this.#state.answerKeyGone[id];
    delete this.#state.updates[id];
    void this.#save();
  }

  /** Takes in a device the group says belongs, by the record a member signed (devices/belong.ts read it: the way of
   *  signatures to it was checked there). In place of a removed record of its, when it is back. */
  addFromGroup(device: BelongRecord): DeviceRecord | undefined {
    const had = this.#find(device.id);
    if (device.id === this.#state.self || (had !== undefined && had.revokedAt === undefined)) return undefined;
    if (nameProblem(device.name) !== null || !KINDS.includes(device.kind)) return undefined;
    if (had !== undefined) this.clearRemoved(device.id);
    const parent = device.phoneParent === undefined ? undefined : this.#find(device.phoneParent);
    const { phoneParent: _p, computer: _c, ...rest } = device;
    const record: DeviceRecord = {
      ...stripUndefined(rest), ...(device.runsCore ? { computer: this.#treeName(device.computer ?? device.name, device.id) } : {}),
      // A phone's second app is shown with its first only where that one is here, and no other second app is.
      ...(parent?.kind === "phone" && parent.revokedAt === undefined && !parent.phoneParent && !this.phoneHasApp(parent.id, device.app) ? { phoneParent: parent.id } : {}),
      addedAt: this.#addedNow(device.id), addedBy: "group",
    };
    this.#comesIn(record.id);
    this.#state.devices.push(record);
    void this.#save();
    this.#listeners.emit({ type: "added", device: { ...record } });
    return { ...record };
  }

  /** This device signs `id` into its group now; the signature is taken `aheadMs` longer than one of now. */
  admits(id: string, aheadMs = 0): void {
    const at = this.#clock.now();
    this.#admitted.set(id, { at, until: at + Math.max(0, aheadMs) + JOIN_LASTS_MS });
  }

  /** When `id` last came in, or was last signed into the group here: undefined for one that isn't known. */
  cameIn(id: string): number | undefined {
    const at = [this.#find(id)?.addedAt, this.pairWith(id)?.createdAt, this.#admitted.get(id)?.at].filter((x): x is number => x !== undefined);
    return at.length > 0 ? Math.max(...at) : undefined;
  }

  /** Until when `id` could still come into the group's record by the way it last came in. */
  joinsUntil(id: string): number { return Math.max((this.cameIn(id) ?? 0) + JOIN_LASTS_MS, this.#admitted.get(id)?.until ?? 0); }

  /** The devices this one is no longer with: it left the person's devices, or was taken out. Their links are cut, and
   *  the door tells a member that hasn't heard. */
  async partFrom(ids: readonly string[]): Promise<void> {
    const gone = ids.map((id) => this.#find(id)).filter((d): d is DeviceRecord => d !== undefined && d.revokedAt === undefined && d.id !== this.#state.self);
    for (const d of gone) d.revokedAt = this.#clock.now();
    await Promise.all(gone.map((d) => this.#finishRevoke(d.id, "this environment left your devices", true)));
  }

  /** What this device keeps of the group (its own copy: `setBelong` writes it back). */
  belong(): BelongState {
    return structuredClone({ ...NO_GROUP, ...this.#state.belong });
  }

  setBelong(state: BelongState): void {
    this.#state.belong = state;
    void this.#save();
  }

  /** Whether a removed device that dials in is told why at the door (it is a computer the group's word took out, or one
   *  this device parted from), rather than only turned away. */
  toldAtDoor(id: string): boolean {
    const d = this.#find(id);
    const b = this.#state.belong;
    return d !== undefined && d.revokedAt !== undefined && d.runsCore && b !== undefined && (b.cut.includes(id) || b.parted?.from.includes(id) === true);
  }

  /** When a record is made, never the same as the one before it for that device: a record made anew is another pairing
   *  (`pairingOf` in the links reads it). */
  #addedNow(id: string): number {
    const before = this.#removedAt.get(id);
    const now = this.#clock.now();
    return before !== undefined && now <= before ? before + 1 : now;
  }

  /** Where the old names of the computers come from (the computer node, once it is up): a name another computer had
   *  before a rename still finds it, so a computer paired or renamed onto it takes a suffix like a current name does. */
  setOldNames(fn: (() => ReadonlyArray<{ device?: string; name: string }>) | undefined): void {
    this.#oldNames = fn;
  }

  /** Where a revocation's rotation list comes from from now on (the key sync, once it is up). */
  setRotationItems(fn: FileDeviceRegistryOptions["rotationItems"]): void {
    this.#rotationItems = fn;
  }

  async revoke(id: string, reason?: string): Promise<void> {
    // Mark every member before starting any asynchronous rotation or notifying listeners.
    const family = this.phoneFamily(id);
    if (family.includes(this.#state.self)) throw new ContractError("refused", "this device can't revoke itself");
    const active = family.filter((member) => this.#find(member)?.revokedAt === undefined);
    for (const member of active) {
      const d = this.#find(member);
      if (!d) throw new ContractError("not_found", `no device ${member}`);
      d.revokedAt = this.#clock.now();
    }
    await Promise.all(active.map((member) => this.#finishRevoke(member, reason)));
  }

  /** The group says who is out, each one by itself: a phone's other app goes on where it does, by itself from now on. */
  async revokeAlone(id: string, reason?: string): Promise<void> {
    const d = this.#find(id);
    if (d === undefined || d.revokedAt !== undefined) return;
    if (id === this.#state.self) throw new ContractError("refused", "this device can't revoke itself");
    d.revokedAt = this.#clock.now();
    for (const x of this.#state.devices) if (x.phoneParent === id && x.revokedAt === undefined) delete x.phoneParent;
    await this.#finishRevoke(id, reason);
  }

  async #finishRevoke(id: string, reason?: string, parted = false): Promise<void> {
    const d = this.#find(id);
    if (!d) throw new ContractError("not_found", `no device ${id}`);
    if (d.revokedAt === undefined) return;
    // Its program keys go at once (lane XC): nothing it signed counts here again. And everything this holder kept about
    // them (xc-6): the last message's time, when each key was taken, a key waiting on a card, the declined and the
    // retired keys, so none of it outlives the record.
    delete d.answerKeys;
    const hadPending = Object.keys(this.#state.programPending?.[id] ?? {}) as Program[];
    for (const m of [this.#state.programUpdates, this.#state.programTakenAt, this.#state.programPending, this.#state.programDeclined, this.#state.programRetired]) {
      if (m !== undefined) delete m[id];
    }
    for (const p of this.#state.pairs) if (p.peer === id && p.endedAt === undefined) p.endedAt = d.revokedAt;
    if (this.#state.group) delete this.#state.group.members[id];
    const held = this.#rotationItems && !parted ? this.#rotationItems().catch((): RotationRecord["items"] => []) : undefined;
    const startedAt = d.revokedAt;
    void this.#save();
    // Out at once: its links are cut now, whatever the drive or the look at the keys still takes.
    // A card waiting on one of its keys is withdrawn.
    for (const program of hadPending) this.#programListeners.emit({ type: "settled", device: id, program });
    this.#listeners.emit({ type: "revoked", id, ...(reason === undefined ? {} : { reason }), ...(parted ? { parted: true as const } : {}) });
    const items = held === undefined ? [] : await held;
    if (items.length > 0) {
      this.#state.rotations.push({ device: id, startedAt, items: items.map((i) => ({ owner: i.owner, name: i.name })) });
      void this.#save();
    }
    await this.kept();
  }

  async rename(id: string, name: string): Promise<void> {
    const d = this.#find(id);
    if (!d || d.revokedAt !== undefined) throw new ContractError("not_found", `no device ${id}`);
    { const why = nameProblem(name); if (why !== null) throw new ContractError("invalid", why); }
    const { name: wasName, computer: wasComputer } = d;
    d.name = name;
    // A computer's tree name follows its name (§9.1; lane J keeps the old one as an alias). This device's own change
    // reaches every peer's device list over the link (`shareDeviceUpdates`), since a hello no longer renames.
    if (d.runsCore) d.computer = this.#treeName(name, id);
    try {
      await this.#save();
    } catch (err) {
      if (d.name === name) {
        d.name = wasName;
        if (wasComputer !== undefined) d.computer = wasComputer;
        void this.#save();
      }
      throw err;
    }
    this.#listeners.emit({ type: "changed", device: { ...d } });
  }

  async verify(id: string, data: Uint8Array, signature: Uint8Array): Promise<boolean> {
    const d = this.#find(id);
    if (!d || d.revokedAt !== undefined) return false;
    const key = fromBase64(d.publicKey);
    return key !== null && verifyEd25519(key, data, signature);
  }

  async verifyAnswer(id: string, data: Uint8Array, signature: Uint8Array): Promise<boolean> {
    const d = this.#find(id);
    // Never a phone's link key (the controller's ruling, item 91): only the answer key its record names. On main,
    // `answerKeyOf` still falls back to a phone's link key; lane B's #234 drops that fallback, and with it on main the
    // phone check here is redundant and goes.
    const keyText = d === undefined || (d.kind === "phone" && d.answerKey === undefined) ? undefined : answerKeyOf(d);
    if (keyText === undefined) return false;
    // With the key's own algorithm: a phone's Secure Enclave key is P-256 (B's #187).
    const alg = algOf(d!.answerKey as AnswerKeyRecord | undefined);
    const key = answerKeyBytes(alg, keyText);
    return key !== null && verifyKeySignature(alg, key, data, signature);
  }

  watch(fn: (change: DeviceChange) => void): Unsubscribe {
    return this.#listeners.add(fn);
  }

  /** Records that a device was seen over its link. */
  seen(id: string): void {
    const d = this.#find(id);
    if (!d || d.revokedAt !== undefined) return;
    d.lastSeenAt = this.#clock.now();
    this.#saveSeen();
  }

  // ---- the answer key (item 91) ----

  /** Takes this device's app's answer key, after checking the app signed `answerKeyStatement` with it. A different key
   *  from the one held needs the held key's signature handing over to it (`rotation`, `answerKeyRotateStatement`); a
   *  first key after one was removed isn't taken (pair again). */
  async setOwnAnswerKey(
    publicKey: string, held: AnswerKeyHolder, signature: Uint8Array, rotation?: { from: string; at: number; signature: Uint8Array }, alg: AnswerKeyAlg = "ed25519",
  ): Promise<DeviceRecord> {
    this.#checkAnswerKey({ publicKey, held, alg });
    const self = this.#find(this.#state.self)!;
    if (self.kind !== "desktop" && self.kind !== "phone") throw new ContractError("refused", "only a desktop's or a phone's app holds an answer key apart from the link key");
    const key = answerKeyBytes(alg, publicKey)!;
    if (!verifyKeySignature(alg, key, answerKeyStatement(self.id, publicKey, held, alg), signature)) throw new ContractError("refused", "the app didn't sign the answer key's statement");
    const held0 = self.answerKey as AnswerKeyRecord | undefined;
    const current = held0?.publicKey;
    const rotations = [...(this.#state.answerKeyProof?.rotations ?? [])];
    if (current !== undefined && current !== publicKey) {
      if (!rotation || rotation.from !== current) throw new ContractError("refused", "a new answer key needs the current one's signature handing over to it");
      if (!verifyKeySignature(algOf(held0), answerKeyBytes(algOf(held0), current)!, answerKeyRotateStatement(self.id, current, publicKey, rotation.at), rotation.signature)) {
        throw new ContractError("refused", "the current answer key didn't sign the hand-over");
      }
      rotations.push({
        from: current, to: publicKey, at: rotation.at, signature: toBase64(rotation.signature),
        ...(algOf(held0) === "ed25519" ? {} : { fromAlg: algOf(held0) }), ...(alg === "ed25519" ? {} : { toAlg: alg }),
      });
    } else if (current === undefined && this.#state.answerKeyGone[self.id] !== undefined) {
      throw new ContractError("refused", "this device's answer key was removed: pair it again to answer cards");
    }
    const taken = { publicKey, held, ...(alg === "ed25519" ? {} : { alg }) } as AnswerKeyRecord;
    const hadProof = this.#state.answerKeyProof;
    self.answerKey = taken;
    this.#state.answerKeyProof = { registration: toBase64(signature), rotations: rotations.slice(-MAX_ROTATIONS) };
    try {
      await this.#save();
    } catch (err) {
      if (self.answerKey === taken) {
        if (held0 === undefined) delete self.answerKey; else self.answerKey = held0;
        if (hadProof === undefined) delete this.#state.answerKeyProof; else this.#state.answerKeyProof = hadProof;
        void this.#save();
      }
      throw err;
    }
    this.#listeners.emit({ type: "changed", device: { ...self } });
    return { ...self };
  }

  /** Removes this device's answer key (the app lost it, or the user turned answering off). Peers drop it too, and a
   *  new one takes pairing again. */
  clearOwnAnswerKey(): void {
    const self = this.#find(this.#state.self)!;
    if (!self.answerKey) return;
    delete self.answerKey;
    delete this.#state.answerKeyProof;
    this.#state.answerKeyGone[self.id] = this.#clock.now();
    void this.#save();
    this.#listeners.emit({ type: "changed", device: { ...self } });
  }

  /** This device's answer key's proofs, for its peers (`shareDeviceUpdates`). */
  ownAnswerKeyProof(): AnswerKeyProof | undefined {
    const p = this.#state.answerKeyProof;
    return p ? { registration: p.registration, rotations: p.rotations.map((r) => ({ ...r })) } : undefined;
  }

  /** When `id`'s home was first set up, as far as this computer knows: its own record's `addedAt` for this computer (the registry file is
   *  made once, so an existing home keeps its original date), and what it said itself or another computer reported for a peer. A value
   *  that isn't a positive whole number, or lies in the future, counts as none. */
  since(id: string): number | undefined {
    const at = id === this.#state.self ? (this.#setupDate ?? this.self().addedAt) : this.#state.since?.[id]?.at;
    return validSince(at, this.#clock.now()) ? at : undefined;
  }

  /** Every date this computer knows (its own and each peer's), for the `link.device.since` message. */
  sinceAll(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const d of this.#state.devices) {
      if (d.revokedAt !== undefined || !d.runsCore) continue;
      const at = this.since(d.id);
      if (at !== undefined) out[d.id] = at;
    }
    return out;
  }

  /** Takes the dates a paired computer sent over its link: `from` is the device the link authenticated. Its own entry is its own word and
   *  wins over any report of it; an entry for a third computer is a report, kept (the earlier of two) only while that computer's own
   *  word hasn't come; one for this computer is ignored. Returns whether anything changed. */
  applySince(from: string, dates: unknown): boolean {
    const d = this.#find(from);
    if (!d || d.revokedAt !== undefined || from === this.#state.self || dates === null || typeof dates !== "object" || Array.isArray(dates)) return false;
    const now = this.#clock.now();
    const map = (this.#state.since ??= {});
    let changed = false;
    for (const [id, at] of Object.entries(dates as Record<string, unknown>)) {
      if (id === this.#state.self || !validSince(at, now)) continue;
      const known = this.#find(id);
      if (!known || known.revokedAt !== undefined) continue;
      const cur = map[id];
      if (id === from) {
        if (cur?.own === true && cur.at === at) continue;
        map[id] = { at: at as number, own: true };
        changed = true;
      } else if (cur === undefined || (cur.own !== true && (at as number) < cur.at)) {
        map[id] = { at: at as number };
        changed = true;
      }
    }
    if (changed) {
      void this.#save();
      this.#listeners.emit({ type: "changed", device: { ...d } });
    }
    return changed;
  }

  /** Takes a peer's new answer key or name from what it sent, signed with its link key (`peerUpdateStatement`). A new
   *  answer key also needs `proof`: the key's own registration and, when the peer had one before, the chain of
   *  hand-overs from it (B1). Removing it needs only the link key. */
  async applyPeerUpdate(id: string, update: PeerUpdate, signature: Uint8Array, proof?: AnswerKeyProof): Promise<boolean> {
    const d = this.#find(id);
    if (!d || d.revokedAt !== undefined || id === this.#state.self) return false;
    if (!(await this.verify(id, peerUpdateStatement(id, update), signature))) return false;
    if (update.at <= (this.#state.updates[id] ?? 0)) return false;
    if (update.answerKey) {
      try {
        this.#checkAnswerKey(update.answerKey);
      } catch {
        return false;
      }
      const current = d.answerKey as AnswerKeyRecord | undefined;
      const same = current !== undefined && current.publicKey === update.answerKey.publicKey && current.held === update.answerKey.held && algOf(current) === algOf(update.answerKey);
      if (!same) {
        if (current === undefined && this.#state.answerKeyGone[id] !== undefined) return false;
        if (!provesAnswerKey(id, current, update.answerKey, proof)) return false;
      }
    }
    if (update.name !== undefined) {
      if (!cleanName(update.name)) return false;
      d.name = update.name;
    }
    if (update.computer !== undefined && d.runsCore) {
      if (computerNameProblem(update.computer) !== null) return false;
      d.computer = this.#treeName(update.computer, id);
    }
    if (update.answerKey === null) {
      if (d.answerKey) this.#state.answerKeyGone[id] = this.#clock.now();
      delete d.answerKey;
    } else if (update.answerKey !== undefined) d.answerKey = { ...update.answerKey };
    this.#state.updates[id] = update.at;
    // (One the drive refuses holds here all the same, and is said as any file that waits.)
    await this.#save().catch(() => undefined);
    if (d.revokedAt !== undefined) return false;
    this.#listeners.emit({ type: "changed", device: { ...d } });
    return true;
  }

  // ---- a peer's program keys (lane XC: a yes pressed in MOSS, MOSS Code or on the host's own card, checked here) ----

  /** Takes a paired computer's program answer keys from what IT sent over its own link: `id` is the device the link
   *  authenticated (never a field of the message, so no computer passes on a third one's keys), and its link key signs
   *  `programKeysStatement`. Each key counts only with its own registration signature over `programAnswerKeyStatement`
   *  naming that device and that program; one bad key refuses the whole message. The first key of a program is kept; a
   *  different one is not taken (a rotation's hand-over is owed) and is noted, so an answer signed with it is refused
   *  with words that say to pair again (`programKeyReplaced`). Nothing here changes what a key does on its own computer. */
  async applyPeerProgramKeys(id: string, msg: PeerProgramKeys, signature: Uint8Array): Promise<boolean> {
    const d = this.#find(id);
    if (!d || d.revokedAt !== undefined || id === this.#state.self || d.kind !== "desktop") return false;
    if (typeof msg !== "object" || msg === null || !Number.isSafeInteger(msg.at) || !Array.isArray(msg.keys) || msg.keys.length > MOSS_PROGRAMS.length) return false;
    if (!(await this.verify(id, programKeysStatement(id, msg), signature))) return false;
    const seen = (this.#state.programUpdates ??= {});
    if (msg.at <= (seen[id] ?? 0)) return false;
    const programs = new Set<string>();
    for (const k of msg.keys) {
      if (typeof k !== "object" || k === null || !(MOSS_PROGRAMS as readonly string[]).includes(k.program) || programs.has(k.program) || typeof k.registration !== "string") return false;
      programs.add(k.program);
      try {
        this.#checkAnswerKey(k);
      } catch {
        return false;
      }
      const raw = answerKeyBytes(algOf(k), k.publicKey);
      const sig = fromBase64(k.registration);
      const statement = programAnswerKeyStatement({ device: id, program: k.program, publicKey: k.publicKey, held: k.held, ...(k.alg === undefined ? {} : { alg: k.alg }) });
      if (raw === null || sig === null || !verifyKeySignature(algOf(k), raw, utf8(statement), sig)) return false;
    }
    let changed = false;
    const events: ProgramKeyChange[] = [];
    const now = this.#clock.now();
    for (const k of msg.keys) {
      const program = k.program;
      const held = d.answerKeys?.[program];
      const key = { publicKey: k.publicKey, held: k.held, ...(k.alg === undefined || k.alg === "ed25519" ? {} : { alg: k.alg }) };
      // A key this holder replaced is never taken again, with its own valid registration or not (a rollback).
      if (this.#state.programRetired?.[id]?.[program]?.includes(k.publicKey) === true) continue;
      if (held === undefined) {
        this.#takeProgramKey(d, program, key, now);
        changed = true;
        continue;
      }
      if (held.publicKey === k.publicKey && algOf(held) === algOf(k)) continue;
      // A hand-over chain from the held key (xc-6): each step signed by the key it replaces, its first step after this
      // holder took the held key (within the clocks' slack), so an old hand-over can't be spliced in.
      const takenAt = this.#state.programTakenAt?.[id]?.[program] ?? d.addedAt;
      const path = programHandOverPath(id, program, held, k.publicKey, k.handOvers, takenAt - PROGRAM_HAND_OVER_CLOCK_SLACK_MS);
      if (path !== null) {
        // Every key the chain passed through is retired with the held one (K1 -> K2 -> K3 taken at once: K2 is refused
        // outright later, never asked about on a card).
        this.#takeProgramKey(d, program, key, now, path);
        changed = true;
        if (this.#state.programPending?.[id]?.[program] !== undefined) {
          delete this.#state.programPending[id]![program];
          events.push({ type: "settled", device: id, program });
        }
        continue;
      }
      // No chain from the held key: the person decides on this computer's card. A key they said no to isn't asked
      // about again; a newer key replaces the one waiting (one card per device and program).
      if (this.#state.programDeclined?.[id]?.[program]?.includes(k.publicKey) === true) continue;
      const waiting = this.#state.programPending?.[id]?.[program];
      const pending: PendingProgramKey = waiting?.publicKey === k.publicKey ? waiting : { ...key, registration: k.registration, at: now };
      ((this.#state.programPending ??= {})[id] ??= {})[program] = pending;
      events.push({ type: "pending", device: id, program, key: { ...pending } });
    }
    seen[id] = msg.at;
    await this.#save().catch(() => undefined);
    if (d.revokedAt !== undefined) return false;
    if (changed) this.#listeners.emit({ type: "changed", device: { ...d } });
    for (const e of events) this.#programListeners.emit(e);
    return true;
  }

  /** Holds `key` as `program`'s on `d`, retiring the key it replaces and every key a hand-over chain passed through
   *  (`through`; never taken again), and noting when it was taken. */
  #takeProgramKey(d: DeviceRecord, program: Program, key: { publicKey: string; held: AnswerKeyHolder; alg?: AnswerKeyAlg }, now: number, through: readonly string[] = []): void {
    const old = d.answerKeys?.[program];
    const gone = [...(old !== undefined ? [old.publicKey] : []), ...through].filter((k) => k !== key.publicKey);
    if (gone.length > 0) {
      const retired = ((this.#state.programRetired ??= {})[d.id] ??= {});
      let list = retired[program] ?? [];
      for (const k of gone) list = capped(list, k, MAX_RETIRED_PROGRAM_KEYS);
      retired[program] = list;
    }
    d.answerKeys = { ...d.answerKeys, [program]: key };
    ((this.#state.programTakenAt ??= {})[d.id] ??= {})[program] = now;
  }

  /** The peer program keys waiting on the person's card here. */
  pendingProgramKeys(): { device: string; program: Program; key: PendingProgramKey }[] {
    const out: { device: string; program: Program; key: PendingProgramKey }[] = [];
    for (const [device, byProgram] of Object.entries(this.#state.programPending ?? {})) {
      for (const [program, key] of Object.entries(byProgram ?? {})) if (key !== undefined) out.push({ device, program: program as Program, key: { ...key } });
    }
    return out;
  }

  /** The person's answer on this computer's card for a waiting key (`publicKey`, so a card about an older key that a
   *  newer one replaced settles nothing). Yes: it becomes the held key and the one it replaces is retired. No: it is
   *  declined, never asked about again. False when that key is no longer the one waiting. */
  settlePendingProgramKey(id: string, program: Program, publicKey: string, yes: boolean): boolean {
    const d = this.#find(id);
    const waiting = this.#state.programPending?.[id]?.[program];
    if (!d || d.revokedAt !== undefined || waiting === undefined || waiting.publicKey !== publicKey) return false;
    delete this.#state.programPending![id]![program];
    if (yes) this.#takeProgramKey(d, program, { publicKey: waiting.publicKey, held: waiting.held, ...(waiting.alg === undefined || waiting.alg === "ed25519" ? {} : { alg: waiting.alg }) }, this.#clock.now());
    else {
      const declined = ((this.#state.programDeclined ??= {})[id] ??= {});
      declined[program] = capped(declined[program] ?? [], publicKey, MAX_DECLINED_PROGRAM_KEYS);
    }
    void this.#save();
    if (yes) this.#listeners.emit({ type: "changed", device: { ...d } });
    this.#programListeners.emit({ type: "settled", device: id, program });
    return true;
  }

  /** What a peer's program keys did here (a key waiting on a card, or no longer waiting). */
  watchProgramKeys(fn: (change: ProgramKeyChange) => void): Unsubscribe {
    return this.#programListeners.add(fn);
  }

  /** Whether a paired computer's `program` key verifies `signature` over `data`: a desktop, not revoked, and that
   *  program's key alone (MOSS Code's is the device's single key where it has one). One program's key never passes as
   *  another's. */
  async verifyProgramAnswer(id: string, program: Program, data: Uint8Array, signature: Uint8Array): Promise<boolean> {
    const d = this.#find(id);
    if (!d || d.revokedAt !== undefined || d.kind !== "desktop") return false;
    const k = program === "code" ? (d.answerKey ?? d.answerKeys?.code) : d.answerKeys?.[program];
    if (k === undefined) return false;
    const raw = answerKeyBytes(algOf(k), k.publicKey);
    return raw !== null && verifyKeySignature(algOf(k), raw, data, signature);
  }

  /** Whether `id` sent a different `program` key than the one held here that wasn't taken (an app reinstalled there):
   *  one waiting on the person's card here, or one they declined. Its answers are refused in words that say so. */
  programKeyReplaced(id: string, program: Program): boolean {
    return this.#state.programPending?.[id]?.[program] !== undefined || (this.#state.programDeclined?.[id]?.[program]?.length ?? 0) > 0;
  }

  #checkAnswerKeyLabel(k: { publicKey: string; held: string; alg?: unknown }): void {
    if (k.alg !== undefined && k.alg !== "ed25519" && k.alg !== "p256") throw new ContractError("invalid", `unknown answer key algorithm ${String(k.alg)}`);
    if (typeof k.publicKey !== "string" || fromBase64(k.publicKey) === null) throw new ContractError("invalid", "an answer key is base64");
    if (!AnswerKeyHolder.safeParse(k.held).success) throw new ContractError("invalid", `unknown answer key holder ${k.held}`);
    if (!holderFitsAlg(k.held as AnswerKeyHolder, k.alg as AnswerKeyAlg | undefined)) throw new ContractError("invalid", `${k.held} holds only P-256 keys; this one is ${String(k.alg ?? "ed25519")}`);
  }

  #checkAnswerKey(k: { publicKey: string; held: string; alg?: unknown }): void {
    if (k.alg !== undefined && k.alg !== "ed25519" && k.alg !== "p256") throw new ContractError("invalid", `unknown answer key algorithm ${String(k.alg)}`);
    if (!answerKeyBytes(algOf(k as { alg?: AnswerKeyAlg }), k.publicKey)) throw new ContractError("invalid", "an answer key is a 32-byte Ed25519 key, or a P-256 key's 65-byte point");
    if (!AnswerKeyHolder.safeParse(k.held).success) throw new ContractError("invalid", `unknown answer key holder ${k.held}`);
    if (!holderFitsAlg(k.held as AnswerKeyHolder, k.alg as AnswerKeyAlg | undefined)) throw new ContractError("invalid", `${k.held} holds only P-256 keys; this one is ${String(k.alg ?? "ed25519")}`);
  }

  // ---- pairs and the group (items 81 and 85) ----

  pairs(): PairRecord[] {
    return this.#state.pairs.map((p) => ({ ...p }));
  }

  pairWith(peer: string): PairRecord | undefined {
    const p = this.#state.pairs.find((x) => x.peer === peer && x.endedAt === undefined);
    return p ? { ...p } : undefined;
  }

  addPair(p: Omit<PairRecord, "createdAt">): PairRecord {
    if (this.#state.pairs.some((x) => x.pairId === p.pairId)) throw new ContractError("conflict", `pair ${p.pairId} exists`);
    const d = this.#find(p.peer);
    if (!d || d.revokedAt !== undefined) throw new ContractError("not_found", `no device ${p.peer}`);
    const record: PairRecord = { ...p, createdAt: this.#clock.now() };
    this.#state.pairs.push(record);
    void this.#save();
    return { ...record };
  }

  /** Ends the pairs with a device that goes on being paired: a new one takes their place in the same step. Returns those that were in use. */
  endPairs(peer: string, keep?: string): PairRecord[] {
    const live = this.#state.pairs.filter((x) => x.peer === peer && x.endedAt === undefined && x.pairId !== keep);
    for (const x of live) x.endedAt = this.#clock.now();
    if (live.length > 0) void this.#save();
    return live.map((x) => ({ ...x }));
  }

  /** Forgets a pair that never got its two signatures (its keys here mean nothing to anyone). */
  dropPair(pairId: string): void {
    this.#state.pairs = this.#state.pairs.filter((x) => x.pairId !== pairId);
    void this.#save();
  }

  /** A pair registration signed again (its statements' `t` had passed the service's window). */
  setPairRegistration(pairId: string, registration: NonNullable<PairRecord["registration"]>): void {
    const p = this.#state.pairs.find((x) => x.pairId === pairId);
    if (!p) throw new ContractError("not_found", `no pair ${pairId}`);
    p.registration = { t: registration.t, keys: [...registration.keys], sigs: [...registration.sigs] };
    void this.#save();
  }

  markPairRegistered(pairId: string): void {
    const p = this.#state.pairs.find((x) => x.pairId === pairId);
    if (!p) throw new ContractError("not_found", `no pair ${pairId}`);
    p.registeredAt = this.#clock.now();
    void this.#save();
  }

  group(): GroupRecord | undefined {
    return this.#state.group ? { ...this.#state.group, members: { ...this.#state.group.members } } : undefined;
  }

  /** Save a confirmed move before the service can retire the old membership.
   *  The usual pendingJoin is enough to finish the same request after restart.
   *  No active member of the new group is published ahead of the service. */
  async prepareGroupMove(next: GroupRecord): Promise<(accepted: boolean) => Promise<void>> {
    const from = next.pendingJoin?.from;
    if (!from || from !== this.#state.group?.id || this.#moving) throw new ContractError("conflict", "the pairing could not be completed");
    this.#moving = next;
    try {
      await this.#save();
    } catch (error) {
      this.#moving = undefined;
      // Supersede the failed write in the retry queue as well.
      await this.#save().catch(() => undefined);
      throw error;
    }
    return async (accepted) => {
      this.#moving = undefined;
      if (this.#state.group?.id !== from) throw new ContractError("conflict", "the pairing could not be completed");
      if (accepted) {
        const { pendingJoin: _done, ...active } = next;
        this.#state.groupsLeft[from] = { at: this.#clock.now(), how: "moved" };
        this.setGroup(active);
      } else {
        await this.#save();
      }
    };
  }

  setGroup(group: GroupRecord): void {
    this.#state.group = { ...group, members: { ...group.members } };
    // (A copy read before a removal is written back without the removed one.)
    this.#dropRemoved();
    // In it again, it isn't one this device left.
    delete this.#state.groupsLeft[group.id];
    void this.#save();
  }

  /** Binds a device's member key: from a confirmed pairing, an invited move, or a key the device proved it holds and
   *  the service lists. A bound key is never overwritten, and a key bound to one device is never bound to another
   *  (H-M2's check 2). Nor is a removed device's, whoever asks and whenever they began to. False when it isn't bound. */
  addGroupMember(device: string, key: string): boolean {
    const g = this.#state.group;
    if (!g) throw new ContractError("not_found", "no group");
    if (this.#find(device)?.revokedAt !== undefined) return false;
    const bound = g.members[device];
    if (bound) return bound.key === key;
    if (key === g.ownKey || Object.values(g.members).some((m) => m.key === key)) return false;
    g.members[device] = { key, since: this.#clock.now() };
    const ever = (g.keysEver ??= {});
    ever[device] = [...new Set([...(ever[device] ?? []), key])];
    void this.#save();
    return true;
  }

  /** Takes the devices the list says are removed out of the group's record; how many there were. */
  #dropRemoved(): number {
    const members = this.#state.group?.members;
    const out = Object.keys(members ?? {}).filter((id) => this.#find(id)?.revokedAt !== undefined);
    for (const id of out) delete members![id];
    return out.length;
  }

  /** A binding made for a device that didn't come in after all. */
  #unbind(device: string, key: string): void {
    const g = this.#state.group;
    if (g?.members[device]?.key === key) delete g.members[device];
    const ever = g?.keysEver?.[device]?.filter((k) => k !== key);
    if (ever !== undefined) { if (ever.length > 0) g!.keysEver![device] = ever; else delete g!.keysEver![device]; }
  }

  /** Binds a device's new key in place of one the service no longer lists (it was dropped there, and joined again). */
  rebindGroupMember(device: string, key: string): void {
    const g = this.#state.group;
    if (!g || key === g.ownKey || Object.entries(g.members).some(([d, m]) => d !== device && m.key === key)) return;
    delete g.members[device];
    this.addGroupMember(device, key);
  }

  /** Every key this group record ever bound to `device` (its current one among them). */
  groupKeysOf(device: string): string[] {
    const g = this.#state.group;
    if (!g) return [];
    return [...new Set([...(g.keysEver?.[device] ?? []), ...(g.members[device] ? [g.members[device].key] : [])])];
  }

  /** What the service's read of the group says: who votes from when, and how many members it has. A member the read
   *  doesn't name is kept (a read can cross a join in flight); a revoke drops it. */
  groupRead(group: string, read: { size: number; self?: number | null; members: Record<string, number | null | undefined>; unknown?: number }): void {
    const g = this.#state.group;
    if (!g || g.id !== group) return;
    g.size = read.size;
    if (read.unknown !== undefined) g.unknownMembers = read.unknown;
    if (read.self !== undefined) g.votesFrom = read.self;
    for (const [device, m] of Object.entries(g.members)) if (device in read.members) m.votesFrom = read.members[device] ?? null;
    void this.#save();
  }

  /** Leaves the group record behind (merged into another, or removed from it); the next `setGroup` names the new one. */
  leaveGroup(how: GroupLeaving): void {
    const g = this.#state.group;
    if (!g) return;
    this.#state.groupsLeft[g.id] = { at: this.#clock.now(), how };
    delete this.#state.group;
    void this.#save();
  }

  /** The groups this device left for another one (not those it was removed from), the latest last. */
  groupsLeftFor(): string[] {
    return Object.entries(this.#state.groupsLeft).filter(([, l]) => l.how !== "removed").sort((a, b) => a[1].at - b[1].at).slice(-32).map(([id]) => id);
  }

  groupLeft(id: string): { at: number; how: GroupLeaving } | undefined {
    const l = this.#state.groupsLeft[id];
    return l ? { ...l } : undefined;
  }

  // ---- box keys (the handshake's account scope) ----

  /** A device's X25519 key, base64url: this device's own, or one the account's device list gave. */
  boxKey(id: string): string | undefined {
    const d = this.#find(id);
    return d && d.revokedAt === undefined ? this.#state.boxKeys[id] : undefined;
  }

  setBoxKey(id: string, key: string): void {
    const raw = fromBase64Url(key);
    if (!raw || raw.length !== 32) throw new ContractError("invalid", "an X25519 key is 32 bytes");
    if (!this.#find(id)) throw new ContractError("not_found", `no device ${id}`);
    if (this.#state.boxKeys[id] === key) return;
    this.#state.boxKeys[id] = key;
    void this.#save();
  }

  // ---- the account's end (the deletion lane) ----

  /**
   * The account was deleted (here or on another device): the devices it alone brought in (`addedBy: "account"`, with no
   * pair made by code and not in a group) are forgotten here, their records and box keys, and their links cut (a
   * `revoked` change per id). Forgotten, not revoked: the person's other computers stay theirs, and can be paired again
   * by code, or by a new account, with the keys they have. A device also paired by code or in the group stays. Returns
   * the ids forgotten. With `only`, just the ones it picks (a sync forgets those the account no longer lists).
   */
  forgetAccountDevices(only?: (id: string) => boolean): string[] {
    const self = this.#state.self;
    const inGroup = new Set(Object.keys(this.#state.group?.members ?? {}));
    const gone = this.#state.devices.filter((d) => d.id !== self && d.addedBy === "account" && d.revokedAt === undefined && !this.pairWith(d.id) && !inGroup.has(d.id) && (only === undefined || only(d.id)));
    if (gone.length === 0) return [];
    const ids = new Set(gone.map((d) => d.id));
    this.#state.devices = this.#state.devices.filter((d) => !ids.has(d.id));
    for (const id of ids) {
      delete this.#state.boxKeys[id];
      delete this.#state.updates[id];
    }
    void this.#save();
    for (const id of ids) this.#listeners.emit({ type: "revoked", id, reason: only === undefined ? "the account was deleted" : "the account no longer lists it" });
    return [...ids];
  }

  /** The account was deleted: the steps of a pending revoke that would tell the account's services are dropped (there
   *  is no account left to tell, and no token to tell it with); the steps at a pair or the group stay. */
  dropAccountRevokeSteps(): void {
    const accountSteps = new Set(["account", "hooks", "push", "handshake-account"]);
    let changed = false;
    for (const r of this.#state.pendingRevokes) {
      const kept = r.steps.filter((s) => !accountSteps.has(s));
      if (kept.length !== r.steps.length) {
        r.steps = kept as typeof r.steps;
        changed = true;
      }
    }
    if (!changed) return;
    this.#state.pendingRevokes = this.#state.pendingRevokes.filter((r) => r.steps.length > 0);
    void this.#save();
  }

  // ---- a revocation's steps at the services (S5) ----

  pendingRevokes(): PendingRevoke[] {
    return this.#state.pendingRevokes.map((r) => ({ ...r, steps: [...r.steps], ...(r.group ? { group: { ...r.group, ...(r.group.others ? { others: [...r.group.others] } : {}) } } : {}) }));
  }

  addPendingRevoke(r: Omit<PendingRevoke, "at">): void {
    if (r.steps.length === 0) return;
    // A step at the group's record that is still open goes on beside what is new.
    const had = this.#state.pendingRevokes.find((x) => x.device === r.device);
    if (r.group === undefined && had?.group !== undefined && had.steps.includes("handshake-group")) {
      r = { ...r, steps: [...r.steps, "handshake-group"], group: had.group, ...(had.groupAfter === undefined ? {} : { groupAfter: had.groupAfter }), ...(had.groupUntil === undefined ? {} : { groupUntil: had.groupUntil }) };
    }
    this.#state.pendingRevokes = [...this.#state.pendingRevokes.filter((x) => x.device !== r.device), { ...r, at: this.#clock.now() }];
    void this.#save();
  }

  /** A step the service confirmed. `at`: of the removal it was done for; a later one of the same device keeps its own. */
  doneRevokeStep(device: string, step: string, at?: number): void {
    const r = this.#state.pendingRevokes.find((x) => x.device === device && (at === undefined || x.at === at));
    if (!r) return;
    r.steps = r.steps.filter((s) => s !== step);
    if (r.steps.length === 0) this.#state.pendingRevokes = this.#state.pendingRevokes.filter((x) => x !== r);
    void this.#save();
  }

  // ---- rotation (§8.1) ----

  rotations(): RotationRecord[] {
    return this.#state.rotations.map((r) => ({ ...r, items: r.items.map((i) => ({ ...i })) }));
  }

  markRotated(device: string, owner: string, name: string): void {
    for (const r of this.#state.rotations) {
      if (r.device !== device) continue;
      for (const i of r.items) if (i.owner === owner && i.name === name && i.rotatedAt === undefined) i.rotatedAt = this.#clock.now();
    }
    void this.#save();
  }

  #find(id: string): DeviceRecord | undefined {
    return this.#state.devices.find((d) => d.id === id);
  }

  /** A tree name for device `id` from `want`: `want` if it passes lane J's rules, else one made from it; then unique
   *  among this registry's other computers ignoring case, their old names included (`Studio`, `Studio-2`, `Studio-3`…). */
  #treeName(want: string, id: string): string {
    let base = computerNameProblem(want) === null ? want : computerNameFor(want);
    if (computerNameProblem(base) !== null) base = "Computer";
    const taken = new Set(this.#state.devices.filter((d) => d.id !== id && d.revokedAt === undefined && d.computer).map((d) => d.computer!.toLowerCase()));
    // Another computer's old name is taken too: it still finds that computer, and a second holder would be refused.
    for (const o of this.#oldNames?.() ?? []) if (o.device !== id) taken.add(o.name.toLowerCase());
    if (!taken.has(base.toLowerCase())) return base;
    for (let n = 2; ; n++) {
      const suffix = `-${n}`;
      const name = `${base.slice(0, 63 - suffix.length).replace(/-+$/, "")}${suffix}`;
      if (!taken.has(name.toLowerCase()) && computerNameProblem(name) === null) return name;
    }
  }

  /** Resolves once the drive holds what the registry says now. */
  #save(): Promise<void> {
    const seal = this.#seal, st = this.#state;
    const unsure = this.#unsure;
    if (seal !== undefined && unsure?.asked !== false) st.seals = Object.fromEntries(st.devices.filter((d) => d.id !== st.self && d.revokedAt === undefined && unsure?.ids.has(d.id) !== true).map((d) => [d.id, seal.of(d)]));
    const move = this.#moving, from = move?.pendingJoin?.from, via = move?.pendingJoin?.via;
    const peer = via === undefined ? undefined : this.#find(via);
    const checkpoint = move && from && from === st.group?.id && peer && peer.revokedAt === undefined
      ? { ...st, group: move, groupsLeft: { ...st.groupsLeft, [from]: { at: this.#clock.now(), how: "moved" as const } } }
      : st;
    const saved = this.#unread.length === 0 ? checkpoint : { ...checkpoint, seals: { ...this.#unreadSeals, ...st.seals } };
    return writeJsonFile(this.#path, this.#apart.length + this.#unread.length === 0 ? saved : { ...saved, devices: [...st.devices, ...this.#apart, ...this.#unread] });
  }

  /** Resolves once the drive holds every change made so far; rejects with the sentence for the person when it refused. Whoever tells anyone that a key, a
   *  pairing or a removal is done (an answer to the person, a word to another device, a request to a service) waits for it. */
  kept(): Promise<void> {
    return jsonFileKept(this.#path);
  }

  /** Runs `tell` once the drive holds every change made so far (at once when it does), or has refused: what the person's screens hear of the devices. */
  whenKept(tell: () => void): void {
    if (queuedText(this.#path) === undefined) tell();
    else void this.kept().then(tell, tell);
  }

  /** When each device was last seen, in a file of its own: it changes with every link, nobody is told that it is kept, and written beside the main
   *  thread it never meets a write of the registry itself. (The registry's own file keeps the dates it had at its last write.) */
  #saveSeen(): void {
    const seen = Object.fromEntries(this.#state.devices.filter((d) => d.revokedAt === undefined && d.lastSeenAt !== undefined).map((d) => [d.id, d.lastSeenAt]));
    void queueFileWrite(lastSeenPath(this.#path), `${JSON.stringify(seen, null, 2)}\n`, { mode: 0o600, dirMode: 0o700, flush: true, what: "when devices were last seen" });
  }
}

/** What a device signs to tell its peers about a new name or answer key. */
export interface PeerUpdate {
  name?: string;
  /** A computer's tree name. */
  computer?: string;
  answerKey?: { publicKey: string; held: AnswerKeyHolder; alg?: AnswerKeyAlg } | null;
  at: number;
}

// Keeps its old spelling on purpose: clients that keep the old name speak this value on the wire.
/** The update as signed: canonical CBOR, so no field's value can read as another's or as "no change". */
export function peerUpdateStatement(id: string, update: { name?: string; computer?: string; answerKey?: { publicKey: string; held: string; alg?: AnswerKeyAlg } | null; at: number }): Uint8Array {
  // A P-256 key's algorithm is signed too (B's #187); an Ed25519 key's update reads as before.
  const ak = update.answerKey === undefined ? ["keep"] : update.answerKey === null ? ["none"]
    : algOf(update.answerKey) === "ed25519" ? ["key", update.answerKey.publicKey, update.answerKey.held] : ["key", update.answerKey.publicKey, update.answerKey.held, algOf(update.answerKey)];
  return encode(["clover/device-update/3", id, update.at, update.name === undefined ? ["keep"] : ["set", update.name], update.computer === undefined ? ["keep"] : ["set", update.computer], ak]);
}

/** Names Windows keeps for devices, which lane J's tree refuses as a computer's name. */
const WINDOWS_DEVICE_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** Why `name` can't be a computer's tree name, by lane J's rules (letters, digits and single hyphens, at most 63, and
 *  no name Windows keeps for a device); null when it can. */
export function computerNameProblem(name: string): string | null {
  if (name.length === 0 || name.length > 63 || !COMPUTER_NAME_RE.test(name)) return "an environment's name is letters, digits and hyphens";
  if (WINDOWS_DEVICE_NAMES.test(name)) return `${name} is a name Windows keeps for a device`;
  return null;
}

/** A computer's tree name from its display name: letters and digits, the rest as single hyphens (`Studio 2` →
 *  `Studio-2`); empty when nothing usable is left. */
export function computerNameFor(name: string): string {
  return name.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63).replace(/-+$/, "");
}

function stripUndefined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}
