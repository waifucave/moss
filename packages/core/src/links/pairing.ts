// Pairing without an account (spec §8.1): a code or QR, the 4-word check on both devices, then the user's sealed card
// (or their own terminal). It runs over its own ALPN (`clover/pair/1`), the one door that takes a key the registry
// doesn't know for interactive pairing. A separate bounded phone-app introduction accepts only a grant
// signed by an already paired phone, then issues an in-memory offer pinned to its other app's keys.
//
// The QR carries the pairing's id and 32-byte secret, the host's link key and where to reach it. The short code a
// user can type carries 40 bits naming a rendezvous slot and 80 bits of secret; the host's key and addresses wait in
// the slot, sealed under the code's secret, so the service that holds the slot can't swap the host's key.
//
// The exchange, one framed CBOR message each way per step on one stream:
//   joiner → host  ["hello", {pairingId, device, pairKey, groupKey, group, account, answerKeyProof?, commit, proof}]
//   host → joiner  ["welcome", {device, pairKey, groupKey, group, fresh, t, account, answerKeyProof?, nonce, proof}] or ["refused", {reason}]
//   `device.answerKey` ({publicKey, held, alg?}) is the device's answer key (a phone's own, item 91), and `answerKeyProof` that
//   key's signature over `answerKeyStatement` (base64); both are in the transcript, the record canonically.
//   A phone's `device.app` (`moss` or `code`, `PhoneApp`) is the phone app it is (two apps, each paired on its own). It is part of the
//   record the transcript holds, as the record's tenth item and only when present (`canonicalRecord`, so a record with none
//   encodes as it always did), which the pair secret's proof and the four words both cover: an app changed on the way, or added
//   to or taken from a hello that was signed without it, fails the proof. A value that isn't one of the two, or any app on a
//   device that is not a phone, refuses the pairing. It is taken here and nowhere else, and never changes after.
//   joiner → host  ["reveal", {nonce}], the nonce `commit` committed to; both show the words only after it
//   host after approval, then the joining app or terminal automatically: ["confirm", {pairSig, admit?}]; a phone sends its
//   own at once, and may still send ["cancel"] while the host's person hasn't answered
// Each device adds the other once both confirms have crossed. The words and the pair secret cover both nonces
// (identity/sas.ts).
//
// The pair door (`clover/pair/1`) is the one that takes an unknown key, so it is kept narrow: a connection is turned
// away unless this device shows a pairing, its first frame must come within `FIRST_FRAME_MS`, and at most
// `MAX_DOOR_ATTEMPTS` run at once.
//
// Items 81 and 85: when either device has no account, each saves a credential for the pair: a fresh signing key
// (never the link key), the pair secret S the handshake's boxes are sealed with, and the registration both signed.
// Devices without an account also form one group per user for the lease: the host's group if it has one, else the
// joiner's, else a new one the host founds; the device not yet in it joins, admitted by the other.
import { hkdfSync } from "node:crypto";
import { AnswerKeyHolder, DeviceKind, DeviceOs, PAIRING_NEW_KEY, PAIRING_OTHER_REMOVED, PAIRING_REMOVED_THERE, PhoneApp, type PairingView as PairingViewSchema } from "@waifucave/moss-protocol";
import type { z } from "zod";
import type { Clock, TimerHandle } from "../contracts/clock";
import { ContractError, isContractError, Listeners, type Unsubscribe } from "../contracts/common";
import { nameProblem } from "../devices/names";
import { deviceIdFor, type DeviceRecord, type PairingProof } from "../contracts/device-registry";
import type { SecretRef, SecretStore } from "../contracts/secret-store";
import { type Bytes, constantTimeEqual, fromBase64, fromBase64Url, own, randomBytes, toBase64, toBase64Url, utf8 } from "../identity/bytes";
import type { DeviceKey } from "../identity/device-key";
import { isStrictEd25519Point } from "../identity/ed25519-strict";
import { type AnswerKeyAlg, answerKeyBytes, type Ed25519Key, ed25519FromSecret, generateEd25519, verifyEd25519, verifyKeySignature } from "../identity/keys";
import {
  canonicalRecord, derivePairId, derivePairSecret, finalTranscript, fullTranscript, joinerTranscript, nonceCommitment, PAIR_NONCE_BYTES,
  PAIR_PROOF_HOST, PAIR_PROOF_JOINER, type PairSide, pairProof, sasWords, verifyPairProof,
} from "../identity/sas";
import { type AnswerKeyRecord, answerKeyStatement, type FileDeviceRegistry, type GroupRecord } from "../devices/registry";
import { decode, encode } from "./codec";
import { FrameReader, frame } from "./frames";
import { saySeldom } from "./seldom";
import {
  admitStatement, groupKeyRef, groupStatement, type HandshakeClient, joinStatement, openPairBox, pairKeyRef, pairSecretRef, STATEMENT_FRESH_MS,
  pairStatement, sealPairBox,
} from "./handshake";
import { phoneIntroduction, type PhoneIntroduction } from "./phone-app";
import { ALPN_PHONE_APP, ALPN_PAIR, CLOSE_NORMAL, CLOSE_PROTOCOL, type DialTarget, type WireConn, type WireEndpoint, type WireStream, WIRE_PRIORITY } from "./wire";

type PairingView = z.infer<typeof PairingViewSchema>;

export const PAIRING_TTL_MS = 10 * 60_000;
// Keeps its old spelling on purpose: clients that keep the old name speak this value on the wire.
const QR_PREFIX = "clover-pair:1:";
const UPDATE_PAIRING = "Update MOSS on both environments and pair again.";
const STEP_TIMEOUT_MS = 30_000;
/** The longest a single timer is set for (a timer counts in 32 bits); a longer wait re-arms. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** How long an incoming pairing connection has to send its hello. */
const FIRST_FRAME_MS = 10_000;
/** How many incoming pairing connections may be under way at once. */
const MAX_DOOR_ATTEMPTS = 4;

/** Where a short code's slot lives: the handshake service's rendezvous (a request to lane I), or a stand-in. */
export interface PairingRendezvous {
  publish(slot: string, box: string, ttlSeconds: number): Promise<void>;
  lookup(slot: string): Promise<string | undefined>;
  remove(slot: string): Promise<void>;
}

/** A stand-in for the service's rendezvous. Like it, a slot is create-only: a box already there is never replaced, so
 *  no one can swap the host's key and addresses for their own. */
export class MemoryRendezvous implements PairingRendezvous {
  readonly slots = new Map<string, string>();
  async publish(slot: string, box: string): Promise<void> {
    if (this.slots.has(slot)) throw new ContractError("conflict", "the slot is taken");
    this.slots.set(slot, box);
  }
  async lookup(slot: string): Promise<string | undefined> {
    return this.slots.get(slot);
  }
  async remove(slot: string): Promise<void> {
    this.slots.delete(slot);
  }
}

/** How a confirm is approved: in the user's own terminal (no card), or by a sealed card the caller opened. */
export type PairApproval = { terminal: true } | { card: string; allowed: Promise<boolean> } | { cloud: string };

export type PairingStatus = "waiting" | "words" | "confirmed" | "paired" | "failed" | "cancelled";

export interface PairingState {
  view: PairingView;
  role: "host" | "joiner";
  appJoin?: boolean;
  status: PairingStatus;
  peer?: DeviceRecord;
  error?: string;
  /** While it waits: a device was turned away, in plain words. */
  note?: string;
}

export type PairingChange = { type: "changed"; pairing: PairingState } | { type: "removed"; pairingId: string };

/** Why a device's record was turned away at a pairing: a closed set the two sides send each other by code, so each says it in its own
 *  words and nothing a stranger's device wrote is ever shown as the reason. */
export type PairRefusal = "name" | "kind" | "os" | "app" | "record";
const PAIR_REFUSALS: readonly PairRefusal[] = ["name", "kind", "os", "app", "record"];
const REFUSAL_CORE: Record<PairRefusal, string> = {
  name: "its name isn't one MOSS takes (a name is 1 to 63 characters with something that shows, and no hidden or direction-changing characters)",
  kind: "it says it is a kind of device MOSS doesn't know",
  os: "it says it runs on a system MOSS doesn't know",
  app: "it says it is a phone app MOSS doesn't know",
  record: "what it sent about itself doesn't match its key",
};
/** What the host's person reads when a device was turned away at its pairing (the pairing goes on waiting for the right device). */
const HOST_NOTE: Record<PairRefusal, string> = Object.fromEntries(PAIR_REFUSALS.map((c) => [c, `A device tried to join and was turned away: ${REFUSAL_CORE[c]}. This code still works.`])) as Record<PairRefusal, string>;
/** What the joining device's person reads when the host turned this device away. */
const JOINER_REFUSED: Record<PairRefusal, string> = {
  name: "the other device turned this one away: this device's name isn't one MOSS takes (1 to 63 characters with something that shows, no hidden or direction-changing characters). Rename this device and try again",
  kind: "the other device turned this one away: this device says it is a kind of device MOSS doesn't know",
  os: "the other device turned this one away: this device says it runs on a system MOSS doesn't know",
  app: "the other device turned this one away: this device says it is a phone app MOSS doesn't know",
  record: "the other device turned this one away: what this device sent about itself doesn't match its key",
};
/** What the joining device's person reads when the host's own record is one it turns away. */
const HOST_REFUSED: Record<PairRefusal, string> = Object.fromEntries(PAIR_REFUSALS.map((c) => [c, `this device turned the other one away: ${REFUSAL_CORE[c]}`])) as Record<PairRefusal, string>;
/** What a device that comes with the key it was removed with is told, before any words. */
const REMOVED_CORE = "this device was removed: it comes back with a new key";
const isRefusal = (v: unknown): v is PairRefusal => typeof v === "string" && (PAIR_REFUSALS as readonly string[]).includes(v);

/** Whether what a phone says of itself is what its entry here holds, but for its name: the same key, system, app and answer key. */
const sameButName = (d: DeviceRecord, says: Pick<DeviceRecord, "kind" | "os" | "app" | "publicKey" | "answerKey">): boolean =>
  d.kind === says.kind && d.os === says.os && d.app === says.app && d.publicKey === says.publicKey && d.answerKey?.publicKey === says.answerKey?.publicKey &&
  d.answerKey?.held === says.answerKey?.held && ((d.answerKey as AnswerKeyRecord | undefined)?.alg ?? "ed25519") === ((says.answerKey as AnswerKeyRecord | undefined)?.alg ?? "ed25519");

interface Side {
  key: Bytes;
  record: Omit<DeviceRecord, "addedAt" | "addedBy">;
  pairKey: Bytes;
  groupKey: Bytes;
  group: string | null;
  account: string | null;
}

interface Pending {
  id: string;
  role: "host" | "joiner";
  appJoin?: boolean;
  appHost?: boolean;
  releaseOwner?: () => void;
  companion?: PhoneIntroduction;
  secret: Bytes;
  expiresAt: number;
  status: PairingStatus;
  view: PairingView;
  slot?: string;
  // Generated for this pairing, kept only if it completes.
  pairKey: Ed25519Key;
  groupKey: Ed25519Key;
  groupKeyIsNew: boolean;
  /** This side's nonce (S2), and the joiner's commitment to its nonce as the host received it. */
  nonce: Bytes;
  peerCommit?: Bytes;
  // Known once hello and welcome crossed.
  peer?: Side;
  /** A line for the host's person while the pairing waits: a device was turned away (never any of its own text). */
  note?: string;
  /** The code expires on its host and on a joining app waiting for that host. */
  timer?: TimerHandle;
  transcript?: Bytes;
  words?: string[];
  t?: number;
  group?: string;
  fresh?: boolean;
  stream?: WireStream;
  conn?: WireConn;
  /** The other clock reached this code's expiry before ours did. */
  peerExpired?: true;
  ownConfirm?: { pairSig: Bytes; admit?: Bytes };
  peerConfirm?: { pairSig: Bytes; admit?: Bytes };
  proof?: PairingProof;
  error?: string;
  done?: Promise<void>;
  waiters: ((m: unknown[]) => void)[];
  /** The stay this pairing opens for the other device, and the one this device is in from then on (devices/belong.ts). */
  peerStay?: { gen: number; after: string[]; named: boolean };
  ownStay?: number;
  /** Host side: a phone that is in already is paired once more by the key it has. */
  again?: true;
}

export interface PairingServiceOptions {
  self: DeviceKey;
  registry: FileDeviceRegistry;
  wire: WireEndpoint;
  clock: Pick<Clock, "now" | "setTimeout" | "clearTimeout">;
  store: Pick<SecretStore, "get" | "set" | "delete">;
  /** Where this device is reached, for the QR and the code's slot. */
  selfTarget(): Omit<DialTarget, "key"> | Promise<Omit<DialTarget, "key">>;
  /** The account this device is signed in with, as an opaque hash both sides compare; null without one. */
  account(): string | null;
  handshake?: HandshakeClient;
  rendezvous?: PairingRendezvous;
  ttlMs?: number;
  /** The pair door's limits, for tests: the first frame's deadline and how many attempts run at once. */
  door?: { firstFrameMs?: number; maxAttempts?: number };
  /** This device moved from its group into the host's in a confirmed pairing (R18): the old group's record, for the
   *  group keeper to ask the old group's computers to follow, each by its own card. */
  onMerged?(old: GroupRecord, via: string): void;
  /** The person's devices as one group (links/one-group.ts): a confirmed pairing is where a device comes to belong. */
  oneGroup?(): {
    hello(): { stay: number; left?: unknown[] };
    heardLeft(device: string, left: unknown): Promise<void>; isOut(id: string): boolean;
    stayFor(device: string, says: unknown, left: unknown): { gen: number; after: string[]; named: boolean };
    opens(device: string, stay: { gen: number; after: string[] }, mine?: number): void;
    paired(device: string): Promise<void>;
    replacesPhone(old: string, now: string): Promise<void>;
    wasRemoved(id: string): boolean; outsAbout(id: string): unknown[];
  } | undefined;
  /** Whether the account says that `id` was removed, for one this device never had. */
  removedByAccount?(id: string): boolean;
  /** This device's own new key (devices/new-key.ts). `due`: it was removed, and gets one at its next start. `told`: the one it is pairing with says that it was
   *  removed; whether it takes it, and gets a new key. */
  newKey?: { due(): boolean; told(host: string, outs: unknown): Promise<boolean> };
  /** A plain line for the daemon's log: that a device came to pair, and what became of it. Fixed words only: never a
   *  code, a key, a name or anything the other device sent. None said when left out. */
  log?(line: string): void;
}

export class PairingService {
  readonly #o: PairingServiceOptions;
  readonly #pending = new Map<string, Pending>();
  readonly #listeners = new Listeners<PairingChange>();
  readonly #off: Unsubscribe;
  readonly #say: (line: string) => void;
  #doorAttempts = 0;
  // The service was unreachable even for a membership read after a move.
  // Keep the live group until the service tells us which one it retained.
  #unsettled: { old: GroupRecord; pending: GroupRecord; complete: (accepted: boolean) => Promise<void> } | undefined;

  constructor(opts: PairingServiceOptions) {
    this.#o = opts;
    this.#say = saySeldom((line) => opts.log?.(`[pairing] ${line}`));
    const accept = (conn: WireConn) => void this.#accept(conn).catch(() => conn.close(CLOSE_PROTOCOL, "pairing failed"));
    const pair = opts.wire.onIncoming(ALPN_PAIR, accept);
    const phone = opts.wire.onIncoming(ALPN_PHONE_APP, accept);
    this.#off = () => { pair(); phone(); };
  }

  watch(fn: (c: PairingChange) => void): Unsubscribe {
    return this.#listeners.add(fn);
  }

  /** Whether the pairing with this device is confirmed here, and not over. */
  confirmedWith(device: string): boolean {
    return [...this.#pending.values()].some((p) => p.peer?.record.id === device && p.status === "confirmed");
  }

  /** A confirmed merge has picked its destination, but the service and our
   *  live record don't agree yet. The old record must not invite followers. */
  movingGroup(): boolean {
    if (this.#unsettled) return true;
    const here = this.#o.registry.group()?.id;
    return here !== undefined && [...this.#pending.values()].some((p) =>
      p.status === "confirmed" && p.ownConfirm && p.peerConfirm && this.#groupExchange(p) && p.group !== here);
  }

  /** Resolves once no pairing confirmed here is still being written down (its device is in the list a moment before its group is), or after `ms`. */
  async settled(ms = 10_000): Promise<void> {
    const going = [...this.#pending.values()].flatMap((p) => (p.done === undefined ? [] : [p.done]));
    if (going.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled(going), new Promise((r) => { timer = setTimeout(r, ms); })]);
    clearTimeout(timer);
  }

  list(): PairingState[] {
    return [...this.#pending.values()].filter((p) => !p.companion).map((p) => this.#state(p));
  }

  get(pairingId: string): PairingState | undefined {
    const p = this.#pending.get(pairingId);
    return p && !p.companion ? this.#state(p) : undefined;
  }

  /** Shows a code and QR for another device to join (`device.pair.begin`). `ttlMs`: how long this one waits (a cloud
   *  computer's takes as long as the VM needs to boot, `computers/cloud-join.ts`); the service's own by default.
   *  `qrOnly`: no short code and no rendezvous slot, only the QR's text (nobody types it). */
  async begin(opts: { ttlMs?: number; qrOnly?: boolean; appHost?: boolean; owner?: AbortSignal } = {}): Promise<PairingView> {
    if (this.#o.newKey?.due() === true) throw new ContractError("refused", PAIRING_NEW_KEY);
    const id = toBase64Url(randomBytes(16));
    const expiresAt = this.#o.clock.now() + (opts.ttlMs ?? this.#o.ttlMs ?? PAIRING_TTL_MS);
    const target = await this.#o.selfTarget();
    let secret: Bytes;
    let code: string | undefined;
    let slot: string | undefined;
    if (this.#o.rendezvous && opts.qrOnly !== true) {
      const raw = randomBytes(15);
      slot = toBase64Url(raw.subarray(0, 5));
      secret = codeSecret(raw.subarray(5));
      code = formatCode(raw);
      const box = sealPairBox(rendezvousKey(raw.subarray(5)), rendezvousContext(slot), {
        v: 1, id, key: toBase64Url(this.#o.self.publicKey), relay: target.relay ?? null, direct: target.direct ?? [], lan: target.lan ?? [], expiresAt,
      });
      await this.#o.rendezvous.publish(slot, box, Math.ceil((expiresAt - this.#o.clock.now()) / 1000));
    } else {
      secret = randomBytes(32);
    }
    const qr = QR_PREFIX + toBase64Url(encode([id, secret, this.#o.self.publicKey, target.relay ?? null, [...(target.direct ?? [])], [...(target.lan ?? [])], expiresAt]));
    const view: PairingView = { pairingId: id, qr, expiresAt, ...(code ? { code } : {}) };
    const p = this.#newPending(id, "host", secret, expiresAt, view, slot);
    p.appHost = opts.appHost === true;
    this.#bindOwner(p, opts.owner);
    this.#emit(p);
    return { ...view };
  }

  /** Joins another device's pairing by its code or QR (`device.pair.join`): dials it, and both show the same words. */
  async join(input: string, opts: { appJoin?: boolean; owner?: AbortSignal } = {}): Promise<PairingView> {
    if (this.#o.newKey?.due() === true) throw new ContractError("refused", PAIRING_NEW_KEY);
    const offer = await this.#parse(input.trim());
    if (offer.expiresAt <= this.#o.clock.now()) throw new ContractError("refused", "the pairing has expired");
    if (offer.hostKey.length !== 32) throw new ContractError("invalid", "not a pairing code");
    if (toBase64(offer.hostKey) === this.#o.self.publicKeyBase64) throw new ContractError("invalid", "this is this device's own pairing");
    const view: PairingView = { pairingId: offer.id, expiresAt: offer.expiresAt };
    const p = this.#newPending(offer.id, "joiner", offer.secret, offer.expiresAt, view);
    p.appJoin = opts.appJoin === true;
    this.#bindOwner(p, opts.owner);
    const conn = await this.#o.wire.dial({ key: offer.hostKey, ...(offer.relay ? { relay: offer.relay } : {}), direct: offer.direct, lan: offer.lan }, { alpn: ALPN_PAIR, timeoutMs: STEP_TIMEOUT_MS }).catch((err: unknown) => {
      this.#fail(p, "the other device can't be reached");
      throw new ContractError("offline", "the other device can't be reached", { cause: String(err) });
    });
    if (opts.owner?.aborted) {
      conn.close(CLOSE_NORMAL, "cancelled");
      throw new ContractError("refused", "Pairing cancelled.");
    }
    p.conn = conn;
    const stream = conn.openStream(WIRE_PRIORITY.control);
    this.#bind(p, stream);
    await this.#loadGroupKey(p);
    const own = this.#ownSide(p);
    const commit = nonceCommitment(p.nonce);
    const joinerPart = joinerTranscript(p.id, offer.hostKey, sideForTranscript(own), commit);
    // The host's door turns a connection away when it shows no pairing (or is busy): a refusal, not a lost network.
    const turnedAway = (err: unknown): never => {
      this.#fail(p, "the other device isn't showing this pairing");
      throw isContractError(err, "timeout") ? err : new ContractError("refused", p.error!);
    };
    const says = this.#o.oneGroup?.()?.hello();
    p.ownStay = says?.stay;
    // The one that shows the code was removed here, and may not have heard: it is shown why, for itself to check, and this pairing goes no further.
    const hostId = await deviceIdFor(offer.hostKey), hostOut = this.#removed(hostId);
    await this.#send(p, ["hello", {
      v: 1, hostCard: true, pairingId: p.id, device: own.record, pairKey: own.pairKey, groupKey: own.groupKey, group: own.group, account: own.account,
      ...this.#answerKeyProof(), ...says, ...(hostOut ? { yourOuts: this.#o.oneGroup?.()?.outsAbout(hostId) ?? [] } : {}), commit, proof: pairProof(p.secret, PAIR_PROOF_JOINER, joinerPart),
    }]).catch(turnedAway);
    const reply = await this.#next(p).catch((err: unknown) => (hostOut ? [] : turnedAway(err)));
    if (hostOut) {
      this.#fail(p, PAIRING_OTHER_REMOVED);
      conn.close(CLOSE_NORMAL, "out");
      throw new ContractError("refused", PAIRING_OTHER_REMOVED);
    }
    if (reply[0] === "refused") {
      const said = reply[1] as { reason?: string; code?: unknown; outs?: unknown } | undefined;
      if (said?.code === "out") {
        // It answers with the key the code names. This device looks for itself whether it is out, and has a new key soon where it is.
        this.#fail(p, (await this.#o.newKey?.told(await deviceIdFor(conn.peerKey), said.outs)) === true ? PAIRING_NEW_KEY : PAIRING_REMOVED_THERE);
        throw new ContractError("refused", p.error!);
      }
      // A peer can put anything in free text, including the code. Only show known reasons.
      const known = [UPDATE_PAIRING, "no such pairing", "the pairing is taken", "the pairing has expired", "already paired"];
      const reason = known.find((line) => line === said?.reason) ?? "the other device refused the pairing";
      // The local record may never have made it to disk, while the other
      // environment still lists us. Keep the refusal and use our own name.
      const help = reason === "already paired" && !this.#o.registry.get(hostId)
        ? `This environment is already paired there. In Settings → Devices there, remove “${own.record.name}”, then show a new code and pair again.`
        : reason;
      this.#fail(p, isRefusal(said?.code) ? JOINER_REFUSED[said.code] : help);
      throw new ContractError("refused", p.error ?? "the other device refused");
    }
    if (reply[0] !== "welcome") return this.#protocol(p);
    const w = reply[1] as Record<string, unknown>;
    const host = this.#readSide(w, conn.peerKey);
    if (typeof host === "string") {
      this.#fail(p, HOST_REFUSED[host]);
      conn.close(CLOSE_PROTOCOL, "refused");
      throw new ContractError("refused", p.error!);
    }
    if (toBase64(conn.peerKey) !== toBase64(offer.hostKey) || (await deviceIdFor(conn.peerKey)) !== host.record.id) return this.#protocol(p);
    if (typeof w.t !== "number" || typeof w.group !== "string" || typeof w.fresh !== "boolean") return this.#protocol(p);
    // The host's `t` dates the statements both sign, its admit of this device among them: an old one is refused, so a
    // host holding another device's old admit can't replay it here (I's review).
    if (Math.abs(w.t - this.#o.clock.now()) > STATEMENT_FRESH_MS) {
      this.#fail(p, "the other device's clock is too far off (or it replayed an old pairing)");
      conn.close(CLOSE_PROTOCOL, "stale t");
      throw new ContractError("refused", p.error!);
    }
    if (!(w.nonce instanceof Uint8Array) || w.nonce.length !== PAIR_NONCE_BYTES) return this.#protocol(p);
    const transcript = fullTranscript(joinerPart, sideForTranscript(host, false), { t: w.t, group: w.group, nonce: w.nonce });
    if (!(w.proof instanceof Uint8Array) || !verifyPairProof(p.secret, PAIR_PROOF_HOST, transcript, w.proof)) {
      this.#fail(p, "the other device doesn't hold the pairing's secret");
      conn.close(CLOSE_PROTOCOL, "bad proof");
      throw new ContractError("refused", p.error!);
    }
    // A compatibility hint only. It never authorizes a confirm or changes the signed transcript.
    if (p.appJoin && host.record.kind === "desktop" && w.hostCard !== true) {
      this.#fail(p, UPDATE_PAIRING);
      conn.close(CLOSE_NORMAL, UPDATE_PAIRING);
      throw new ContractError("refused", UPDATE_PAIRING);
    }
    // In the opposite direction the host accepted the request but this
    // environment still has its record. Give the same recovery advice here.
    const existing = this.#o.registry.get(hostId);
    if (p.appJoin && existing && existing.revokedAt === undefined) {
      this.#fail(p, `The other environment is already paired here. In Settings → Devices here, remove “${existing.name}”, then get a new code and pair again.`);
      conn.close(CLOSE_NORMAL, "already paired");
      throw new ContractError("refused", p.error!);
    }
    p.peer = host;
    p.t = w.t;
    p.group = w.group;
    p.fresh = w.fresh;
    p.peerStay = this.#o.oneGroup?.()?.stayFor(host.record.id, w.stay, w.left);
    if (typeof w.yours === "number") p.ownStay = w.yours;
    // The host's side is fixed now: reveal the nonce it couldn't see, then both show the words.
    await this.#send(p, ["reveal", { nonce: p.nonce, ...(p.peerStay?.named === true ? { yours: p.peerStay.gen } : {}) }]);
    this.#agreed(p, finalTranscript(transcript, p.nonce));
    return { ...p.view };
  }

  /** Whether `id` was removed from the person's devices: it is paired with a new key only, whichever side shows the code. */
  #removed(id: string): boolean {
    const group = this.#o.oneGroup?.();
    return (group !== undefined ? group.wasRemoved(id) : this.#o.registry.get(id)?.revokedAt !== undefined) || this.#o.removedByAccount?.(id) === true;
  }

  /** The user saw the same words on both devices (`device.pair.confirm`). The device is added once both confirmed. */
  async confirm(pairingId: string, words: readonly string[], approval: PairApproval): Promise<void> {
    const p = this.#pending.get(pairingId);
    if (!p) throw new ContractError("not_found", `no pairing ${pairingId}`);
    if (p.companion || p.status !== "words" || !p.words || !p.peer) throw new ContractError("conflict", "the pairing isn't showing its words");
    if (p.appJoin) throw new ContractError("conflict", "Approve the pairing on the environment showing the code.");
    if (words.length !== 4 || words.some((w, i) => w.toLowerCase() !== p.words![i])) {
      this.#fail(p, "the words don't match");
      p.conn?.close(CLOSE_PROTOCOL, "words differ");
      throw new ContractError("refused", "the words don't match: pair again");
    }
    if ("card" in approval) {
      p.status = "confirmed";
      this.#emit(p);
      const allowed = await approval.allowed;
      if (!allowed) {
        await this.#send(p, ["cancel", "not-approved"]).catch(() => undefined);
        this.#fail(p, "the card was denied");
        p.conn?.close(CLOSE_NORMAL, "denied");
        throw new ContractError("refused", "the card was denied");
      }
      p.proof = { via: "code", card: approval.card };
    } else if ("cloud" in approval) {
      // The main's own confirm for a VM it made from its own image after the create card (`computers/cloud-join.ts`).
      p.status = "confirmed";
      p.proof = { via: "cloud", computer: approval.cloud };
    } else {
      p.proof = { via: "terminal" };
    }
    if ((p.status as PairingStatus) === "failed" || (p.status as PairingStatus) === "cancelled") throw new ContractError("refused", p.error ?? "the pairing ended");
    return this.#confirm(p);
  }

  async #confirm(p: Pending): Promise<void> {
    p.status = "confirmed";
    const needsPair = this.#needsPair(p);
    const mineIsHost = p.role === "host";
    const keys = this.#pairKeys(p);
    const pairSig = needsPair ? p.pairKey.sign(pairStatement(keys.pairId, keys.ordered, p.t!)) : new Uint8Array(0);
    let admit: Bytes | undefined;
    if (this.#groupExchange(p) && !this.#isNewcomer(p)) {
      if (p.fresh && mineIsHost) {
        try { await this.#foundGroup(p); } catch (err) {
          this.#fail(p, isContractError(err, "failed") ? err.message : "the pairing could not be completed");
          p.conn?.close(CLOSE_NORMAL, "pairing failed");
          const group = this.#o.registry.group();
          if (group?.id === p.group && group?.ownKey === toBase64Url(p.groupKey.publicKey)) this.#o.registry.leaveGroup("left");
          await this.#o.store.delete(groupKeyRef(p.group!)).catch(() => false);
          throw new ContractError("failed", p.error ?? "the pairing could not be completed");
        }
        // The other device cancelled, or the code ran out, while the group was being made.
        if ((p.status as PairingStatus) === "failed" || (p.status as PairingStatus) === "cancelled") throw new ContractError("refused", p.error ?? "the pairing ended");
      }
      this.#o.registry.admits(p.peer!.record.id);
      admit = p.groupKey.sign(admitStatement(p.group!, toBase64Url(p.peer!.groupKey), p.t!));
    }
    p.ownConfirm = { pairSig: own(pairSig), ...(admit ? { admit } : {}) };
    await this.#send(p, ["confirm", { pairSig, ...(admit ? { admit } : {}) }]).catch((err: unknown) => {
      this.#fail(p, "the other device went away");
      throw err;
    });
    this.#emit(p);
    if (p.peerConfirm) await this.#finish(p);
  }

  /** A terminal owns its offer or join until both confirmations have crossed.
   *  Its socket may close even before the terminal learns the pairing id. */
  #bindOwner(p: Pending, owner?: AbortSignal): void {
    if (!owner) return;
    const lost = () => {
      if (p.ownConfirm && p.peerConfirm) return;
      if (p.status === "cancelled" || p.status === "failed" || p.status === "paired") return;
      this.#fail(p, "Pairing cancelled.");
      p.conn?.close(CLOSE_NORMAL, "cancelled");
      this.#remove(p);
    };
    if (owner.aborted) {
      lost();
      throw new ContractError("refused", "Pairing cancelled.");
    }
    owner.addEventListener("abort", lost, { once: true });
    p.releaseOwner = () => owner.removeEventListener("abort", lost);
  }

  async cancel(pairingId: string): Promise<void> {
    const p = this.#pending.get(pairingId);
    if (!p) return;
    // Both sides have confirmed: it is being written down on both, and ending it here alone would leave it paired on the other.
    if (p.ownConfirm && p.peerConfirm && p.status === "confirmed") {
      // Wait for the write itself. The last confirm may still be in transit,
      // in which case #finish has not assigned its promise yet.
      if (p.done !== undefined) {
        try { await p.done; } catch { this.#remove(p); }
        return;
      }
      await new Promise<void>((resolve) => {
        const off = this.watch((change) => {
          if (change.type === "removed" ? change.pairingId !== pairingId :
              change.pairing.view.pairingId !== pairingId || change.pairing.status === "confirmed") return;
          off();
          resolve();
        });
      });
      if ((p.status as PairingStatus) === "failed") this.#remove(p);
      return;
    }
    if (p.status === "failed") {
      await p.done?.catch(() => undefined);
      this.#remove(p);
      return;
    }
    return this.#end(p);
  }

  async #end(p: Pending): Promise<void> {
    if (p.status !== "paired") {
      p.status = "cancelled";
      if (p.slot) void this.#o.rendezvous?.remove(p.slot).catch(() => undefined);
      await this.#send(p, ["cancel"]).catch(() => undefined);
      p.conn?.close(CLOSE_NORMAL, "cancelled");
    }
    this.#remove(p);
  }

  /** Ends a pairing that is under way as failed, with a reason the person can read: a wrong guess at the words, a card that could
   *  not be shown. The other device is told by the closed connection. Does nothing to one that has ended already. */
  abort(pairingId: string, reason: string): void {
    const p = this.#pending.get(pairingId);
    if (!p || p.status === "paired" || p.status === "failed" || p.status === "cancelled") return;
    this.#fail(p, reason);
    p.conn?.close(CLOSE_PROTOCOL, reason.slice(0, 100));
  }

  async close(): Promise<void> {
    this.#off();
    for (const p of [...this.#pending.values()]) await this.#end(p);
  }

  // ---- the host's side ----

  async #accept(conn: WireConn): Promise<void> {
    // The door is shut while this device shows no pairing, and takes only a few attempts at once.
    const open = conn.alpn === ALPN_PHONE_APP
      ? this.#o.registry.list().some((d) => d.kind === "phone" && d.app && !d.phoneParent)
      : [...this.#pending.values()].some((p) => p.role === "host" && p.status === "waiting" &&
          (!p.companion || p.companion.link === toBase64(conn.peerKey)) && p.expiresAt > this.#o.clock.now());
    if (!open || this.#doorAttempts >= (this.#o.door?.maxAttempts ?? MAX_DOOR_ATTEMPTS)) {
      conn.close(CLOSE_NORMAL, open ? "busy" : "no pairing is open");
      return;
    }
    this.#doorAttempts++;
    try {
      await this.#acceptOne(conn);
    } finally {
      this.#doorAttempts--;
    }
  }

  async #acceptOne(conn: WireConn): Promise<void> {
    const deadline = setTimeout(() => conn.close(CLOSE_PROTOCOL, "no hello in time"), this.#o.door?.firstFrameMs ?? FIRST_FRAME_MS);
    const stream = await new Promise<WireStream | undefined>((resolve) => {
      const off = conn.onStream((s) => {
        off();
        resolve(s);
      });
      void conn.closed.then(() => resolve(undefined));
    });
    if (!stream) {
      clearTimeout(deadline);
      return;
    }
    const reader = new FrameReader(conn.alpn === ALPN_PHONE_APP ? 2048 : 64 * 1024);
    // Frames after the hello wait here until `#bind` takes the stream over.
    const early: Uint8Array[] = [];
    let got = false;
    let offData: Unsubscribe | undefined;
    const first = await new Promise<unknown[] | undefined>((resolve) => {
      offData = stream.onData((chunk) => {
        if (got) return void early.push(chunk);
        try {
          const frames = reader.push(chunk);
          // The joiner sends nothing after its hello until the welcome: a second frame is a protocol error.
          if (frames.length > 1) resolve(undefined);
          else if (frames.length === 1) {
            got = true;
            resolve(decode(frames[0]!) as unknown[]);
          }
        } catch {
          resolve(undefined);
        }
      });
      stream.onFin(() => resolve(undefined));
      stream.onReset(() => resolve(undefined));
      void conn.closed.then(() => resolve(undefined));
    });
    clearTimeout(deadline);
    offData?.();
    if (conn.alpn === ALPN_PHONE_APP) {
      await this.#parentWritten(first?.[0], conn);
      const intro = await phoneIntroduction(this.#o.registry, conn.peerKey, first);
      if (!intro || [...this.#pending.values()].some((p) => p.companion?.parent === intro.parent && p.status !== "paired")) {
        this.#say("a phone's other app asked to join and was turned away: it doesn't come from an app paired here, or one is joining already");
        conn.close(CLOSE_PROTOCOL, "phone app not authorized");
        return;
      }
      // Hand the offer only to this authenticated endpoint. It never enters a view, event or rendezvous.
      const id = toBase64Url(randomBytes(16));
      const secret = randomBytes(32);
      const expiresAt = this.#o.clock.now() + 60_000;
      const pending = this.#newPending(id, "host", secret, expiresAt, { pairingId: id, expiresAt });
      pending.companion = intro;
      const target = await this.#o.selfTarget();
      const offer = QR_PREFIX + toBase64Url(encode([id, secret, this.#o.self.publicKey, target.relay ?? null, [...(target.direct ?? [])], [...(target.lan ?? [])], expiresAt]));
      await stream.write(frame(encode(offer)));
      stream.finish();
      setTimeout(() => conn.close(CLOSE_NORMAL, "sent"), 5000);
      return;
    }
    const refuse = (reason: string, code?: PairRefusal | "out", outs?: unknown[]) => {
      this.#say(`a device came to pair and was turned away: ${reason}`);
      void stream.write(frame(encode(["refused", { reason, ...(code ? { code } : {}), ...(outs ? { outs } : {}) }]))).catch(() => undefined);
      stream.finish();
      setTimeout(() => conn.close(CLOSE_NORMAL, reason), 50);
    };
    if (!Array.isArray(first) || first[0] !== "hello" || typeof first[1] !== "object" || first[1] === null) return refuse("not a pairing");
    const h = first[1] as Record<string, unknown>;
    const p = typeof h.pairingId === "string" ? this.#pending.get(h.pairingId) : undefined;
    if (!p || p.role !== "host") return refuse("no such pairing");
    if (p.status !== "waiting") return refuse("the pairing is taken");
    if (p.expiresAt <= this.#o.clock.now()) {
      this.#fail(p, "expired");
      return refuse("the pairing has expired");
    }
    // A device turned away over its record is told why by code, and the host's person in plain words (a note on the pairing, which
    // goes on waiting for the right device; never any of the other device's own text). The note is set only for a device that holds the
    // pair secret: whoever can address the pairing (its id is in every client's view of it, not only in the code) could otherwise set
    // or flip it with a hello of any record. So the record is read first without its content rules (`unvetted` takes the first rule it
    // breaks), the proof is checked over it as the device sent it, and only then is the device turned away or the pairing taken on.
    const turnAway = (code: PairRefusal) => {
      p.note = HOST_NOTE[code];
      this.#emit(p);
      refuse(REFUSAL_CORE[code], code);
    };
    const badProof = () => {
      // One wrong proof ends the pairing, so a short code can't be guessed at online.
      this.#fail(p, "a device tried the pairing without its secret");
      return refuse("bad proof");
    };
    const unvetted: { code?: PairRefusal } = {};
    const joiner = this.#readSide(h, conn.peerKey, unvetted);
    const commitOk = h.commit instanceof Uint8Array && h.commit.length === 32;
    const joinerPart = typeof joiner !== "string" && commitOk ? joinerTranscript(p.id, this.#o.self.publicKey, sideForTranscript(joiner), h.commit as Uint8Array) : undefined;
    const proven = joinerPart !== undefined && h.proof instanceof Uint8Array && verifyPairProof(p.secret, PAIR_PROOF_JOINER, joinerPart, h.proof);
    // A record whose make-up is broken (its shape, its keys) can't be checked against the proof, so the device is told why by code and the
    // host's person is told nothing: no note, and the pairing goes on waiting.
    if (typeof joiner === "string") return refuse(REFUSAL_CORE[joiner], joiner);
    if (unvetted.code !== undefined) return proven ? turnAway(unvetted.code) : badProof();
    if ((await deviceIdFor(conn.peerKey)) !== joiner.record.id) return proven ? turnAway("record") : badProof();
    // One that left the person's devices says so with what it signed then; this one may not have heard.
    if (proven && h.left !== undefined && this.#o.registry.get(joiner.record.id)?.revokedAt === undefined) await this.#o.oneGroup?.()?.heardLeft(joiner.record.id, h.left).catch(() => undefined);
    // This device was removed, says the one that holds its code: it looks for itself, and gets a new key where it is so.
    if (proven && h.yourOuts !== undefined) {
      this.#fail(p, (await this.#o.newKey?.told(joiner.record.id, h.yourOuts)) === true ? PAIRING_NEW_KEY : PAIRING_REMOVED_THERE);
      return refuse("this device was removed");
    }
    const known = this.#o.registry.get(joiner.record.id);
    // A phone that has a pairing with this environment by this very key, whose link doesn't come up, says so: while the key is in, the person pairs
    // it once more and its entry stays as it is (`#finish`). Out, it is told so before any words, and comes with a new key by the same code.
    if (h.again === true && proven && joiner.record.kind === "phone" && p.companion === undefined && known !== undefined) {
      if (known.revokedAt !== undefined || this.#removed(known.id)) return refuse("this phone was removed from the person's devices", "out");
      if (!sameButName(known, joiner.record)) return refuse("already paired");
      p.again = true;
    }
    // A device that was removed comes back with a new key only; this one is told why, for itself to check, once it has shown that it holds the code.
    if (this.#removed(joiner.record.id)) return refuse(REMOVED_CORE, "out", proven ? this.#o.oneGroup?.()?.outsAbout(joiner.record.id) ?? [] : undefined);
    if (known?.revokedAt !== undefined && (!proven || p.companion !== undefined)) return refuse(REMOVED_CORE);
    if (known !== undefined && known.revokedAt === undefined && p.again !== true) return refuse("already paired");
    if (joinerPart === undefined) return refuse("not a pairing");
    if (!proven) return badProof();
    if (p.companion) {
      const d = joiner.record, intro = p.companion;
      const firstApp = this.#o.registry.get(intro.parent);
      if (p.conn || !firstApp || firstApp.revokedAt !== undefined || d.kind !== "phone" || d.runsCore || d.os !== firstApp.os ||
          d.app !== intro.app || d.publicKey !== intro.link || d.answerKey?.publicKey !== intro.answer ||
          d.answerKey?.held !== firstApp.answerKey?.held || joiner.account !== null || joiner.group !== null) return refuse("not authorized");
    }
    if (p.appHost && joiner.record.kind === "desktop" && h.hostCard !== true) {
      this.#fail(p, UPDATE_PAIRING);
      return refuse(UPDATE_PAIRING);
    }
    this.#say(`a ${joiner.record.kind === "phone" ? "phone" : "device"} came to pair with the code shown here`);
    p.conn = conn;
    this.#bind(p, stream, reader, early);
    p.peer = joiner;
    await this.#loadGroupKey(p);
    const mine = this.#ownSide(p);
    const hostGroup = this.#o.registry.group()?.id ?? null;
    p.group = hostGroup ?? joiner.group ?? toBase64Url(randomBytes(16));
    p.fresh = hostGroup === null && joiner.group === null;
    p.t = Math.floor(this.#o.clock.now());
    // (One paired once more goes on in the stay it is in.)
    p.peerStay = p.again === true ? undefined : this.#o.oneGroup?.()?.stayFor(joiner.record.id, h.stay, h.left);
    const says = this.#o.oneGroup?.()?.hello();
    p.ownStay = says?.stay;
    const transcript = fullTranscript(joinerPart, sideForTranscript(mine, false), { t: p.t, group: p.group, nonce: p.nonce });
    p.peerCommit = own(h.commit as Uint8Array); // 32 bytes: `joinerPart` exists only then
    await this.#send(p, ["welcome", {
      // A hint for any joiner but a phone that this MOSS asks its own person alone (an app or a terminal that joins an older one stops and says to update).
      // It authorizes nothing here or there and is outside the signed transcript: what is checked is the same with it and without.
      v: 1, ...(joiner.record.kind !== "phone" ? { hostCard: true } : {}), device: mine.record, ...this.#answerKeyProof(), pairKey: mine.pairKey, groupKey: mine.groupKey, group: p.group, fresh: p.fresh, t: p.t, account: mine.account,
      ...says, ...(p.peerStay?.named === true ? { yours: p.peerStay.gen } : {}),
      nonce: p.nonce, proof: pairProof(p.secret, PAIR_PROOF_HOST, transcript),
    }]);
    if (p.slot) void this.#o.rendezvous?.remove(p.slot).catch(() => undefined);
    // The joiner reveals the nonce it committed to; only then are the words fixed.
    let reveal: unknown[];
    try {
      reveal = await this.#next(p);
    } catch {
      this.#fail(p, "the other device went away");
      conn.close(CLOSE_NORMAL, "no reveal");
      return;
    }
    const nonce = (reveal[1] as { nonce?: unknown } | undefined)?.nonce;
    if (reveal[0] !== "reveal" || !(nonce instanceof Uint8Array) || nonce.length !== PAIR_NONCE_BYTES || !constantTimeEqual(nonceCommitment(nonce), p.peerCommit)) {
      this.#fail(p, "the other device's nonce doesn't match its commitment");
      conn.close(CLOSE_PROTOCOL, "bad reveal");
      return;
    }
    const yours = (reveal[1] as { yours?: unknown } | undefined)?.yours;
    if (typeof yours === "number") p.ownStay = yours;
    this.#agreed(p, finalTranscript(transcript, nonce));
  }

  // ---- both sides ----

  #agreed(p: Pending, transcript: Bytes): void {
    if (p.status !== "waiting" || this.#pending.get(p.id) !== p) throw new ContractError("refused", "Pairing cancelled.");
    p.transcript = transcript;
    p.words = sasWords(p.secret, transcript);
    p.status = "words";
    p.view = { ...p.view, words: p.words };
    if (p.appJoin) this.#armExpiry(p);
    this.#emit(p);
    void this.#pump(p);
  }

  async #loadGroupKey(p: Pending): Promise<void> {
    const g = this.#o.registry.group();
    if (g) {
      const stored = await this.#o.store.get(groupKeyRef(g.id));
      if (stored) {
        p.groupKey = ed25519FromSecret(stored.value);
        p.groupKeyIsNew = false;
      }
    }
  }

  /** Reads what the peer sends after the words: its confirm, or a cancel. */
  async #pump(p: Pending): Promise<void> {
    for (;;) {
      let m: unknown[];
      try {
        m = await this.#next(p, p.expiresAt - this.#o.clock.now() + STEP_TIMEOUT_MS);
      } catch {
        if (p.status !== "paired") this.#fail(p, p.error ?? (p.peerExpired || p.expiresAt <= this.#o.clock.now() ? "expired" : "the other device went away"));
        return;
      }
      if (m[0] === "cancel") {
        this.#fail(p, m[1] === "not-approved" ? "the other device did not approve the pairing" : "the other device cancelled");
        p.conn?.close(CLOSE_NORMAL, "cancelled");
        return;
      }
      if (m[0] !== "confirm" || typeof m[1] !== "object" || m[1] === null) {
        this.#fail(p, "protocol");
        p.conn?.close(CLOSE_PROTOCOL, "protocol");
        return;
      }
      const c = m[1] as { pairSig?: unknown; admit?: unknown };
      if (!(c.pairSig instanceof Uint8Array) || (c.admit !== undefined && !(c.admit instanceof Uint8Array))) {
        this.#fail(p, "protocol");
        return;
      }
      const keys = this.#pairKeys(p);
      if (this.#needsPair(p) && !verifyEd25519(p.peer!.pairKey, pairStatement(keys.pairId, keys.ordered, p.t!), c.pairSig)) {
        this.#fail(p, "the other device's pair signature is wrong");
        return;
      }
      if (this.#groupExchange(p) && this.#isNewcomer(p)) {
        if (!(c.admit instanceof Uint8Array) || !verifyEd25519(p.peer!.groupKey, admitStatement(p.group!, toBase64Url(p.groupKey.publicKey), p.t!), c.admit)) {
          this.#fail(p, "the other device's group admission is wrong");
          return;
        }
      }
      p.peerConfirm = { pairSig: own(c.pairSig), ...(c.admit instanceof Uint8Array ? { admit: own(c.admit) } : {}) };
      if (p.companion && p.status === "words" && this.#pending.get(p.id) === p) {
        const parent = this.#o.registry.get(p.companion.parent);
        const { replaces } = p.companion;
        if (!parent || parent.revokedAt !== undefined || !this.#o.registry.pairWith(parent.id) || (replaces !== undefined && !this.#o.registry.isOtherApp(parent.id, replaces, p.companion.app))) {
          this.abort(p.id, "the phone was removed");
          return;
        }
        p.proof = { via: "code", phoneParent: parent.id, ...(replaces === undefined ? {} : { replaces }) };
        try {
          await this.#confirm(p);
        } catch {
          this.abort(p.id, "the phone app could not be added");
        }
        return;
      }
      // Entering the code was the local act. Wait for the host's verified confirm before sending ours,
      // so cancelling on the joining screen still leaves the host with no admission or pair signature.
      if (p.appJoin && p.role === "joiner" && p.status === "words" && this.#pending.get(p.id) === p) {
        this.#stopExpiry(p);
        p.proof = { via: "code", joined: true };
        try {
          await this.#confirm(p);
        } catch {
          this.#fail(p, "the pairing could not be completed");
          p.conn?.close(CLOSE_NORMAL, "pairing failed");
        }
        return;
      }
      // This loop runs on its own (nobody awaits it): a pairing that could not be written down ends failed here, never as an
      // unhandled rejection. The confirm that awaits the same `p.done` is told why.
      if (p.ownConfirm) return void (await this.#finish(p).catch(() => this.#fail(p, p.error ?? "the pairing could not be written down")));
      return this.#untilAnswered(p);
    }
  }

  /** The other device has confirmed and the person here hasn't answered yet: its cancel, or its going away, ends the pairing, and the
   *  card for it with it. Once this side has confirmed too the pairing is decided, for both, and a cancel that comes after changes nothing. */
  async #untilAnswered(p: Pending): Promise<void> {
    let why = "the other device went away";
    try {
      const m = await this.#next(p, p.expiresAt - this.#o.clock.now() + STEP_TIMEOUT_MS);
      why = m[0] === "cancel" ? "the other device cancelled" : "protocol";
    } catch {
      // Gone, or silent past the code's life.
    }
    if (p.ownConfirm) return;
    this.#fail(p, p.peerExpired || p.expiresAt <= this.#o.clock.now() ? "expired" : why);
    p.conn?.close(why === "protocol" ? CLOSE_PROTOCOL : CLOSE_NORMAL, why);
  }

  /** A phone has its side of a pairing a moment before this computer has written its own down, and the phone's other app may ask in that
   *  moment. So it waits here until that is done, and is checked as ever then. Nothing is taken from it but which phone it names. */
  async #parentWritten(parent: unknown, conn: { closed: Promise<unknown> }): Promise<void> {
    const writing = () => [...this.#pending.values()].some((p) => p.role === "host" && p.companion === undefined && p.status === "confirmed" && p.peer?.record.id === parent);
    let gone = false;
    void conn.closed.then(() => { gone = true; });
    for (let i = 0; i < 200 && !gone && writing(); i++) await new Promise<void>((r) => setTimeout(r, 50));
  }

  /** Both confirmed: add the device, keep the pair's credential and join the group. */
  async #finish(p: Pending): Promise<void> {
    if (p.done) return p.done;
    // Track only this attempt's writes. A second pairing of an existing
    // phone must leave its previous credentials alone if the new save fails.
    let inserted = false, registered = false, joinedGroup = false;
    let newPair: string | undefined, newGroup: string | undefined;
    let movedFrom: GroupRecord | undefined;
    let checkpointKey: SecretRef | undefined;
    const items: SecretRef[] = [];
    p.done = (async () => {
      // Both sides confirmed in time: from here the pairing is being written down, and its expiry no longer ends it halfway.
      this.#stopExpiry(p);
      const peer = p.peer!;
      if (p.peerStay !== undefined) this.#o.oneGroup?.()?.opens(peer.record.id, p.peerStay, p.ownStay);
      if (p.again === true) {
        // Removed meanwhile: a removed key never comes back by this.
        if (this.#revokedNow(p)) await this.#endAsRevoked(p, []);
      } else {
        // Removed while the words were shown: with this key it stays out.
        if (this.#removed(peer.record.id)) await this.#endAsRevoked(p, []);
        this.#o.registry.clearRemoved(peer.record.id);
        // The host admitted it with its confirm: its key belongs to this group from here.
        await this.#o.registry.add(peer.record, p.proof!, this.#groupExchange(p) && !this.#isNewcomer(p) ? toBase64Url(peer.groupKey) : undefined);
        inserted = true;
      }
      if (this.#needsPair(p)) {
        const keys = this.#pairKeys(p);
        const written = [pairKeyRef(keys.pairId), pairSecretRef(keys.pairId)] as const;
        newPair = keys.pairId;
        items.push(...written);
        await this.#o.store.set(written[0], p.pairKey.seed(), { synced: false });
        await this.#o.store.set(written[1], toBase64(keys.secret), { synced: false });
        const sigs: [string, string] = p.role === "host"
          ? [toBase64Url(p.ownConfirm!.pairSig), toBase64Url(p.peerConfirm!.pairSig)]
          : [toBase64Url(p.peerConfirm!.pairSig), toBase64Url(p.ownConfirm!.pairSig)];
        // The device is in the lists from `add` on, and the store's writes wait on the disk while requests are served: a
        // removal may have landed meanwhile. The pair is recorded only for a device still paired, checked in the same step
        // as the record (no wait between them); a refusal of the record for a removed device ends the pairing the same way.
        if (this.#revokedNow(p)) await this.#endAsRevoked(p, written);
        try {
          this.#o.registry.addPair({
            pairId: keys.pairId, peer: peer.record.id, ownKey: toBase64Url(p.pairKey.publicKey), peerKey: toBase64Url(peer.pairKey),
            registration: { t: p.t!, keys: keys.ordered, sigs },
          });
        } catch (e) {
          if (this.#revokedNow(p)) await this.#endAsRevoked(p, written);
          throw e;
        }
        await this.#o.registry.kept();
        if (this.#revokedNow(p)) await this.#endAsRevoked(p, written);
        if (this.#o.handshake) {
          let taken = false;
          try {
            await this.#o.handshake.registerPair({ pair: keys.pairId, keys: keys.ordered, t: p.t!, sigs });
            taken = true;
          } catch {
            // Kept with its signatures: `retryRegistrations` sends it again.
          }
          // Removed while the service was asked: a pair the service took is ended there with the key this pairing holds,
          // and its items go (the removal saw a pair not yet registered, so it ended nothing at the service itself).
          if (this.#revokedNow(p)) {
            if (taken) await this.#o.handshake.endPair(keys.pairId, p.pairKey).catch(() => undefined);
            await this.#endAsRevoked(p, written);
          }
          registered = taken;
          if (taken) this.#o.registry.markPairRegistered(keys.pairId);
        }
      }
      if (this.#groupExchange(p)) {
        const peerGroupKey = toBase64Url(peer.groupKey);
        if (this.#isNewcomer(p)) {
          // A merge (R18): both groups were in the transcript the user checked, and the host's survives. This device
          // takes its key along (`from`), and the service moves it out of the old group. It votes at once only if the
          // host's admit is the host group's quorum (a one-voter group's); a vote never carries across groups.
          const old = this.#o.registry.group();
          if (old?.id !== p.group) {
            newGroup = p.group!;
            items.push(groupKeyRef(newGroup));
          }
          await this.#o.store.set(groupKeyRef(p.group!), p.groupKey.seed(), { synced: false });
          // The group's key this device already held (the same group) is never taken away; only one written for this join.
          const joinWritten = old?.id === p.group ? [] : [groupKeyRef(p.group!)];
          if (this.#revokedNow(p)) await this.#endAsRevoked(p, joinWritten);
          const mine = toBase64Url(p.groupKey.publicKey);
          const join = {
            key: mine, t: p.t!, sig: toBase64Url(p.groupKey.sign(joinStatement(p.group!, mine, p.t!, old?.id))), by: peerGroupKey, bysig: toBase64Url(p.peerConfirm!.admit!),
            ...(old ? { from: old.id } : {}),
          };
          const destination: GroupRecord = { id: p.group!, joinedAt: this.#o.clock.now(), ownKey: mine, members: {} };
          const pending = { ...destination, pendingJoin: { ...join, via: peer.record.id } };
          const service = this.#o.handshake;
          // If saving the previous record again fails, the drive may still
          // point at the pending move. Its key must outlive either snapshot.
          if (old && service) checkpointKey = joinWritten[0];
          const complete = old && service ? await this.#o.registry.prepareGroupMove(pending) : undefined;
          if (this.#revokedNow(p)) {
            await complete?.(false);
            await this.#endAsRevoked(p, joinWritten);
          }
          let joined = false, uncertain = false;
          if (service) {
            try {
              await service.joinGroup(destination.id, join);
              joined = true;
            } catch {
              // An answer may be lost after the service has already moved us.
              if (old && complete && !this.#revokedNow(p)) {
                const state = await this.#membership(old.id, destination.id, p.groupKey);
                joined = state === "new";
                uncertain = state === undefined && !this.#revokedNow(p);
                if (uncertain) this.#unsettled = { old, pending, complete };
              }
            }
          }
          joinedGroup = joined;
          if (old && joined) movedFrom = old;
          if (!uncertain) await complete?.(joined);
          checkpointKey = undefined;
          if (this.#revokedNow(p)) await this.#undoJoin(p, joined, mine, joinWritten);
          if (old) {
            if (joined) {
              // Older services may still need the explicit leave. The old
              // credential stays until the new membership is durable here.
              await service!.removeGroupMember(old.id, p.groupKey, mine).catch(() => undefined);
            } else if (!uncertain && old.id !== p.group) {
              await this.#o.store.delete(groupKeyRef(p.group!));
            }
          } else {
            this.#o.registry.setGroup(joined ? destination : pending);
          }
          // The host's key is bound here only once the service took the join it admitted (I's review): otherwise the
          // possession-proved `link.group.info` binds it later. Never for a device removed meanwhile: the join is undone the
          // same way (the old group was left already, and stays left).
          if (this.#revokedNow(p)) await this.#undoJoin(p, joined, mine, joinWritten);
          if (joined) this.#o.registry.addGroupMember(peer.record.id, peerGroupKey);
        } else {
          if (this.#revokedNow(p)) await this.#endAsRevoked(p, []);
          this.#o.registry.addGroupMember(peer.record.id, peerGroupKey);
        }
      }
      // Paired only while the device still is: the service's answers above are waited for while requests are served.
      if (this.#revokedNow(p)) await this.#endAsRevoked(p, []);
      // From here it belongs to the person's devices: this one signs for it, and every other member hears it.
      if (p.peerStay !== undefined) await this.#o.oneGroup?.()?.paired(peer.record.id);
      // Said to be paired, here and to the other device, once the drive holds all of it.
      await this.#o.registry.kept();
      if (this.#revokedNow(p)) await this.#endAsRevoked(p, []);
      if (p.companion?.replaces !== undefined) await this.#takesPlace(p.companion.replaces, peer.record.id);
      if (movedFrom) {
        if (movedFrom.id !== p.group) await this.#discardOldKey(movedFrom.id);
        if (this.#revokedNow(p)) await this.#endAsRevoked(p, []);
        this.#o.onMerged?.(movedFrom, peer.record.id);
      }
      if (p.again && newPair) {
        for (const old of this.#o.registry.endPairs(peer.record.id, newPair)) {
          this.#o.registry.addPendingRevoke({ device: old.pairId, steps: ["handshake-pair"], pair: old.pairId });
        }
      }
      p.status = "paired";
      this.#say(`paired with a ${p.peer?.record.kind === "phone" ? "phone" : "device"}`);
      this.#emit(p);
      p.stream?.finish();
      setTimeout(() => p.conn?.close(CLOSE_NORMAL, "paired"), 100);
      setTimeout(() => this.#remove(p), 1000);
    })().catch(async (err: unknown) => {
      if (p.status === "paired" || p.status === "failed") throw err;
      const why = isContractError(err, "failed") ? err.message : "the pairing could not be completed";
      this.#fail(p, why);
      p.conn?.close(CLOSE_NORMAL, "pairing failed");
      // After an accepted move the saved pending join (or its completed
      // replacement) and both keys must survive a later write error.
      if (movedFrom) throw new ContractError("failed", why);
      const registry = this.#o.registry, id = p.peer!.record.id;
      if (newPair) registry.dropPair(newPair);
      if (inserted && !this.#revokedNow(p)) {
        await registry.revokeAlone(id, "the pairing couldn't be saved").catch(() => undefined);
        // Nobody removed it. A later pairing can still use the same device.
        registry.clearRemoved(id);
      }
      if (newGroup && registry.group()?.id === newGroup) registry.leaveGroup("left");
      const durable = await registry.kept().then(() => true, () => false);
      for (const ref of items) {
        if (!durable && ref.name === checkpointKey?.name) continue;
        await this.#o.store.delete(ref).catch(() => false);
      }
      if (registered && newPair) await this.#o.handshake?.endPair(newPair, p.pairKey).catch(() => undefined);
      if (joinedGroup && newGroup) await this.#o.handshake?.removeGroupMember(newGroup, p.groupKey, toBase64Url(p.groupKey.publicKey)).catch(() => undefined);
      throw new ContractError("failed", why);
    });
    return p.done;
  }

  /** The new key of a phone's app is in and written down: the one it had goes out, for every member, and the phone's first app goes on with the new one.
   *  Could that not be done, the new one doesn't come in either, and the earlier one stays (the caller undoes it). */
  async #takesPlace(old: string, now: string): Promise<void> {
    const group = this.#o.oneGroup?.();
    try {
      if (group) await group.replacesPhone(old, now);
      else await this.#o.registry.revokeAlone(old, "the app was paired again");
      await this.#o.registry.kept();
    } catch (e) {
      // Out already, only the drive is slow to take it: the new one stays.
      if (this.#o.registry.get(old)?.revokedAt === undefined) throw e;
      (this.#o.log ?? ((l: string) => console.error(l)))("[pairing] a phone's app was paired again, and the drive hasn't taken that its earlier key is out");
    }
  }

  /** Undoes a join made for a device removed meanwhile: a join the service took is left there (a failed leave is logged,
   *  and the key still goes), a group record set for it here is let go (a pending join with it, which would be sent again),
   *  and the pairing ends as revoked with the join's key removed. */
  async #undoJoin(p: Pending, joined: boolean, mine: string, written: readonly SecretRef[]): Promise<never> {
    if (joined) {
      await this.#o.handshake!.removeGroupMember(p.group!, p.groupKey, mine).catch(() => {
        (this.#o.log ?? ((l: string) => console.error(l)))("[pairing] leaving the group joined for a removed device didn't go through at the service; its key here is deleted");
      });
    }
    if (this.#o.registry.group()?.id === p.group) this.#o.registry.leaveGroup("left");
    return this.#endAsRevoked(p, written);
  }

  /** Whether the device this pairing adds was removed (revoked) since its add. Read in the same step as what it guards. */
  #revokedNow(p: Pending): boolean {
    const d = this.#o.registry.get(p.peer!.record.id);
    return d === undefined || d.revokedAt !== undefined;
  }

  /** A device removed while its pairing was being written down ends that pairing as revoked: the items written for it here
   *  go, nothing more is recorded or bound for it, it is never marked paired, and the caller is refused (always throws). */
  async #endAsRevoked(p: Pending, written: readonly SecretRef[]): Promise<never> {
    for (const ref of written) await this.#o.store.delete(ref).catch(() => false);
    const why = "the device was removed while its pairing was being written down";
    this.#fail(p, why);
    p.conn?.close(CLOSE_NORMAL, "revoked");
    throw new ContractError("refused", p.error ?? why);
  }

  /** The founder creates a new group at the service before it admits the other device. */
  async #foundGroup(p: Pending): Promise<void> {
    if (this.#o.registry.group()?.id === p.group) return;
    await this.#o.store.set(groupKeyRef(p.group!), p.groupKey.seed(), { synced: false });
    const mine = toBase64Url(p.groupKey.publicKey);
    const create = { group: p.group!, key: mine, t: p.t!, sig: toBase64Url(p.groupKey.sign(groupStatement(p.group!, mine, p.t!))) };
    this.#o.registry.setGroup({ id: p.group!, joinedAt: this.#o.clock.now(), ownKey: mine, members: {}, ...(this.#o.handshake ? {} : { pendingCreate: create }) });
    p.groupKeyIsNew = false;
    await this.#o.registry.kept();
    if (this.#o.handshake) {
      try {
        await this.#o.handshake.createGroup(create);
      } catch {
        this.#o.registry.setGroup({ ...this.#o.registry.group()!, pendingCreate: create });
      }
    }
  }

  async #membership(from: string, to: string, key: Ed25519Key): Promise<"old" | "new" | undefined> {
    const mine = toBase64Url(key.publicKey);
    for (const id of [to, from]) {
      const row = await this.#o.handshake!.readGroup(id, key).catch(() => undefined);
      if (row?.members.some((m) => m.key === mine)) return id === to ? "new" : "old";
    }
    return undefined;
  }

  async #settleMove(): Promise<void> {
    const job = this.#unsettled;
    if (!job) return;
    const { old, pending, complete } = job, { via, by } = pending.pendingJoin!;
    const registry = this.#o.registry;
    const saved = await this.#o.store.get(groupKeyRef(pending.id));
    if (!saved) return;
    const key = ed25519FromSecret(saved.value);
    if (toBase64Url(key.publicKey) !== pending.ownKey) return;
    const state = await this.#membership(old.id, pending.id, key);
    if (this.#unsettled !== job || !state) return;
    this.#unsettled = undefined;
    const peer = via === undefined ? undefined : registry.get(via);
    const move = state === "new" && peer !== undefined && peer.revokedAt === undefined && !this.#removed(peer.id);
    await complete(move);
    if (move && via) registry.addGroupMember(via, by);
    await registry.kept();
    await this.#discardOldKey(move ? old.id : pending.id);
    if (move && via && !this.#removed(via)) this.#o.onMerged?.(old, via);
  }

  async #discardOldKey(from: string): Promise<void> {
    if (this.#o.registry.group()?.id === from) return;
    try { await this.#o.store.delete(groupKeyRef(from)); }
    catch { this.#o.log?.("[pairing] the key for the previous group could not be deleted"); }
  }

  /** Sends the registrations and group requests the service didn't take at pairing time (it was unreachable). A
   *  statement's `t` must be within 10 minutes of the service's clock; an older one needs fresh signatures over the
   *  link (H-M2). */
  async retryRegistrations(): Promise<void> {
    const hs = this.#o.handshake;
    if (!hs) return;
    await this.#settleMove();
    for (const pr of this.#o.registry.pairs()) {
      if (pr.registeredAt !== undefined || pr.endedAt !== undefined || !pr.registration) continue;
      try {
        await hs.registerPair({ pair: pr.pairId, keys: pr.registration.keys, t: pr.registration.t, sigs: pr.registration.sigs });
        this.#o.registry.markPairRegistered(pr.pairId);
      } catch {
        // next time
      }
    }
    const g = this.#o.registry.group();
    if (g?.pendingCreate) {
      try {
        await hs.createGroup(g.pendingCreate);
        const { pendingCreate: _c, ...rest } = this.#o.registry.group()!;
        this.#o.registry.setGroup(rest);
      } catch {
        // next time
      }
    }
    const g2 = this.#o.registry.group();
    if (g2?.pendingJoin) {
      try {
        const { via, ...join } = g2.pendingJoin;
        const registry = this.#o.registry;
        if (via) {
          const peer = registry.get(via);
          if (!peer || peer.revokedAt !== undefined || this.#removed(via)) return;
        }
        // A restart may find the saved move after the service accepted it,
        // even after the original request's timestamp has expired.
        let alreadyIn = false;
        if (join.from) {
          const key = await this.#o.store.get(groupKeyRef(g2.id));
          if (!key) return;
          const signer = ed25519FromSecret(key.value);
          if (toBase64Url(signer.publicKey) !== g2.ownKey) return;
          alreadyIn = await hs.readGroup(g2.id, signer)
            .then((r) => r.members.some((m) => m.key === g2.ownKey), () => false);
        }
        if (!alreadyIn) await hs.joinGroup(g2.id, join);
        const current = registry.group();
        if (current?.id !== g2.id || current.pendingJoin?.sig !== join.sig) return;
        const { pendingJoin: _j, ...rest } = current;
        registry.setGroup(rest);
        if (join.from) {
          await registry.kept();
          await this.#discardOldKey(join.from);
        }
      } catch {
        // next time
      }
    }
  }

  // ---- helpers ----

  #needsPair(p: Pending): boolean {
    const mine = this.#o.account();
    return mine === null || p.peer?.account === null || p.peer?.account !== mine;
  }

  /** A group forms between two devices that both have no account (R17). Two in different groups merge into the
   *  host's (R18): both group ids are in the transcript whose words the user checked. */
  #groupExchange(p: Pending): boolean {
    return this.#o.account() === null && p.peer?.account === null;
  }

  #isNewcomer(p: Pending): boolean {
    return this.#o.registry.group()?.id !== p.group && !(p.fresh && p.role === "host");
  }

  #pairKeys(p: Pending): { pairId: string; secret: Bytes; ordered: [string, string] } {
    const secret = derivePairSecret(p.secret, p.transcript!);
    const pairId = toBase64Url(derivePairId(secret));
    const mine = toBase64Url(p.pairKey.publicKey);
    const theirs = toBase64Url(p.peer!.pairKey);
    return { pairId, secret, ordered: p.role === "host" ? [mine, theirs] : [theirs, mine] };
  }

  /** This device's answer key's registration, beside its record, when it has one. */
  #answerKeyProof(): { answerKeyProof?: string } {
    const reg = this.#o.registry.ownAnswerKeyProof()?.registration;
    return reg ? { answerKeyProof: reg } : {};
  }

  #ownSide(p: Pending): Side {
    const self = this.#o.registry.self();
    const { addedAt: _a, addedBy: _b, revokedAt: _r, lastSeenAt: _l, ...record } = self;
    return {
      key: this.#o.self.publicKey, record, pairKey: own(p.pairKey.publicKey), groupKey: own(p.groupKey.publicKey),
      group: this.#o.registry.group()?.id ?? null, account: this.#o.account(),
    };
  }

  /** The other device's record as its hello sent it. `soft` takes the content rules (name, kind, os, app) as notes instead of refusals: the
   *  first one the record breaks is left in `soft.code` and the side is built as sent, so the caller can check the pair-secret proof over it
   *  before saying anything about what is wrong with it. What the record is made of (its shape, its keys) is refused at once either way. */
  #readSide(m: Record<string, unknown>, key: Bytes, soft?: { code?: PairRefusal }): Side | PairRefusal {
    const content = (code: PairRefusal): PairRefusal | undefined => {
      if (soft === undefined) return code;
      soft.code ??= code;
      return undefined;
    };
    const d = m.device as Record<string, unknown> | undefined;
    if (!d || typeof d !== "object") return "record";
    if (typeof d.id !== "string" || typeof d.name !== "string" || typeof d.kind !== "string" || typeof d.runsCore !== "boolean" || typeof d.publicKey !== "string") return "record";
    // What the other device calls itself is its own word, from a stranger's machine until the person has checked the four words:
    // the one rule for a name (`devices/names.ts`), a kind and an os from the enums, and the same rule for the tree name it may bring.
    // This is the one place a peer's record is validated, and the reason is one of a closed set (`PairRefusal`), never the peer's text.
    let refused: PairRefusal | undefined;
    if (nameProblem(d.name) !== null && (refused = content("name"))) return refused;
    if (!DeviceKind.safeParse(d.kind).success && (refused = content("kind"))) return refused;
    if (d.os !== undefined && !DeviceOs.safeParse(d.os).success && (refused = content("os"))) return refused;
    if (d.computer !== undefined && (typeof d.computer !== "string" || nameProblem(d.computer) !== null) && (refused = content("name"))) return refused;
    if (d.publicKey !== toBase64(key)) return "record";
    if (!helloKeysStrict(m)) return "record";
    if (m.group !== null && typeof m.group !== "string") return "record";
    if (m.account !== null && typeof m.account !== "string") return "record";
    // A device's answer key travels in its record (a phone's own, item 91; the link key never answers a card), with the
    // registration statement signed by that key: the record is in the transcript the user checks.
    let answerKey: DeviceRecord["answerKey"];
    if (d.answerKey !== undefined) {
      const ak = d.answerKey as { publicKey?: unknown; held?: unknown; alg?: unknown };
      if (ak?.alg !== undefined && ak.alg !== "ed25519" && ak.alg !== "p256") return "record";
      const alg: AnswerKeyAlg = (ak?.alg as AnswerKeyAlg | undefined) ?? "ed25519";
      const proof = typeof m.answerKeyProof === "string" ? fromBase64(m.answerKeyProof) : null;
      const raw = typeof ak?.publicKey === "string" ? answerKeyBytes(alg, ak.publicKey) : null;
      if (!raw || typeof ak.held !== "string" || !AnswerKeyHolder.safeParse(ak.held).success || !proof) return "record";
      // With the key's own algorithm: a phone's Secure Enclave key is P-256 (B's #187).
      if (!verifyKeySignature(alg, raw, answerKeyStatement(d.id, ak.publicKey as string, ak.held, alg), proof)) return "record";
      answerKey = { publicKey: ak.publicKey as string, held: ak.held as NonNullable<DeviceRecord["answerKey"]>["held"], ...(alg === "p256" ? { alg } : {}) } as AnswerKeyRecord;
    }
    // A phone's app (`moss` or `code`) travels in its record, so it is in the transcript the pair secret and the four words
    // cover: the one place it is taken from, and the app a phone has to say it is at the pairing. One that isn't one of the
    // two, or sits on a device that isn't a phone, refuses the pairing (a value dropped here would leave the two sides'
    // transcripts apart anyway).
    let app: DeviceRecord["app"];
    if (d.app !== undefined) {
      const parsed = PhoneApp.safeParse(d.app);
      if (!parsed.success || d.kind !== "phone") {
        const code = content("app");
        if (code) return code;
        app = d.app as DeviceRecord["app"];
      } else app = parsed.data;
    }
    const record: Side["record"] = {
      id: d.id, name: d.name, kind: d.kind as DeviceRecord["kind"], runsCore: d.runsCore, publicKey: d.publicKey,
      ...(app ? { app } : {}),
      ...(typeof d.os === "string" ? { os: d.os as DeviceRecord["os"] } : {}),
      ...(typeof d.computer === "string" ? { computer: d.computer } : {}),
      ...(typeof d.hasDisplay === "boolean" ? { hasDisplay: d.hasDisplay } : {}),
      ...(answerKey ? { answerKey } : {}),
    };
    return { key, record, pairKey: own(m.pairKey), groupKey: own(m.groupKey), group: m.group as string | null, account: m.account as string | null };
  }

  #newPending(id: string, role: "host" | "joiner", secret: Bytes, expiresAt: number, view: PairingView, slot?: string): Pending {
    const p: Pending = {
      id, role, secret, expiresAt, status: "waiting", view, pairKey: generateEd25519(), groupKey: generateEd25519(), groupKeyIsNew: true,
      nonce: randomBytes(PAIR_NONCE_BYTES),
      waiters: [], ...(slot ? { slot } : {}),
    };
    this.#pending.set(id, p);
    if (role === "host") this.#armExpiry(p);
    return p;
  }

  /** A pairing ends at the expiry its code shows the person: failed as "expired" (the step the pages draw as such), its connection
   *  closed; the pairing's watchers then withdraw its card. One timer per pairing, re-armed while a long wait (a cloud computer's) is
   *  longer than a timer can count, and cleared when the pairing ends or goes. */
  #armExpiry(p: Pending): void {
    const left = p.expiresAt - this.#o.clock.now();
    const capped = left > MAX_TIMER_MS;
    p.timer = this.#o.clock.setTimeout(() => {
      p.timer = undefined;
      if (capped) return this.#armExpiry(p);
      if (this.#pending.get(p.id) === p) this.abort(p.id, "expired");
    }, Math.min(Math.max(0, left), MAX_TIMER_MS));
  }

  #bind(p: Pending, stream: WireStream, reader = new FrameReader(64 * 1024), early: readonly Uint8Array[] = []): void {
    p.stream = stream;
    void p.conn?.closed.then(({ local, reason }) => {
      if (!local && reason === "expired") p.peerExpired = true;
    });
    const queue: unknown[][] = [];
    const deliver = (m: unknown[]) => {
      const w = p.waiters.shift();
      if (w) w(m);
      else queue.push(m);
    };
    (p as Pending & { queue: unknown[][] }).queue = queue;
    const take = (chunk: Uint8Array) => {
      try {
        for (const f of reader.push(chunk)) {
          const m = decode(f);
          if (Array.isArray(m)) deliver(m);
        }
      } catch {
        stream.reset(1);
      }
    };
    for (const c of early) take(c);
    stream.onData(take);
    const end = () => deliver(["__end"]);
    stream.onFin(end);
    stream.onReset(end);
  }

  async #next(p: Pending, timeoutMs = STEP_TIMEOUT_MS): Promise<unknown[]> {
    const queue = (p as Pending & { queue?: unknown[][] }).queue ?? [];
    const m = queue.shift() ?? (await new Promise<unknown[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        p.waiters.splice(p.waiters.indexOf(waiter), 1);
        reject(new ContractError("timeout", "the other device didn't answer"));
      }, Math.max(1000, timeoutMs));
      const waiter = (x: unknown[]) => {
        clearTimeout(timer);
        resolve(x);
      };
      p.waiters.push(waiter);
    }));
    if (m[0] === "__end") throw new ContractError("closed", "the other device went away");
    return m;
  }

  async #send(p: Pending, m: unknown[]): Promise<void> {
    if (!p.stream) throw new ContractError("closed", "no pairing stream");
    await p.stream.write(frame(encode(m)));
  }

  #protocol(p: Pending): never {
    this.#fail(p, "the other device answered something that isn't a pairing");
    p.conn?.close(CLOSE_PROTOCOL, "protocol");
    throw new ContractError("refused", p.error!);
  }

  #fail(p: Pending, reason: string): void {
    if (p.status === "paired" || p.status === "failed" || p.status === "cancelled") return;
    this.#stopExpiry(p);
    p.status = "failed";
    p.error = reason;
    if (p.role === "host") this.#say(`a pairing shown here ended: ${reason}`);
    if (p.slot) void this.#o.rendezvous?.remove(p.slot).catch(() => undefined);
    this.#emit(p);
  }

  #stopExpiry(p: Pending): void {
    if (p.timer) this.#o.clock.clearTimeout(p.timer);
    p.timer = undefined;
  }

  #remove(p: Pending): void {
    p.releaseOwner?.();
    this.#stopExpiry(p);
    if (this.#pending.get(p.id) !== p) return;
    this.#pending.delete(p.id);
    if (!p.companion) this.#listeners.emit({ type: "removed", pairingId: p.id });
  }

  #state(p: Pending): PairingState {
    return {
      view: { ...p.view }, role: p.role, status: p.status, ...(p.appJoin ? { appJoin: true } : {}),
      ...(p.peer && p.status !== "waiting" ? { peer: { ...p.peer.record, addedAt: 0, addedBy: p.proof?.via ?? "code" } } : {}),
      ...(p.error ? { error: p.error } : {}),
      ...(p.note && p.status === "waiting" ? { note: p.note } : {}),
    };
  }

  #emit(p: Pending): void {
    if (p.status === "failed" || p.status === "paired") p.releaseOwner?.();
    if (p.companion) {
      if (p.status === "failed") this.#remove(p);
      return;
    }
    this.#listeners.emit({ type: "changed", pairing: this.#state(p) });
  }

  async #parse(input: string): Promise<{ id: string; secret: Bytes; hostKey: Bytes; relay?: string; direct: string[]; lan: string[]; expiresAt: number }> {
    if (input.startsWith(QR_PREFIX)) {
      const bytes = fromBase64Url(input.slice(QR_PREFIX.length));
      let v: unknown;
      try {
        v = bytes ? decode(bytes) : undefined;
      } catch {
        v = undefined;
      }
      if (!Array.isArray(v) || v.length !== 7) throw new ContractError("invalid", "not a pairing code");
      const [id, secret, hostKey, relay, direct, lan, expiresAt] = v as [unknown, unknown, unknown, unknown, unknown, unknown, unknown];
      if (typeof id !== "string" || !(secret instanceof Uint8Array) || secret.length !== 32 || !(hostKey instanceof Uint8Array) || typeof expiresAt !== "number") throw new ContractError("invalid", "not a pairing code");
      // The host's link key, which the joiner dials and checks the handshake against: a strict Ed25519 point.
      if (!isStrictEd25519Point(hostKey)) throw new ContractError("invalid", "not a pairing code");
      return {
        id, secret: own(secret), hostKey: own(hostKey), ...(typeof relay === "string" ? { relay } : {}),
        direct: Array.isArray(direct) ? direct.filter((x): x is string => typeof x === "string") : [],
        lan: Array.isArray(lan) ? lan.filter((x): x is string => typeof x === "string") : [], expiresAt,
      };
    }
    const raw = parseCode(input);
    if (!raw) throw new ContractError("invalid", "not a pairing code");
    if (!this.#o.rendezvous) throw new ContractError("refused", "a short code needs the handshake service; scan the QR instead");
    const slot = toBase64Url(raw.subarray(0, 5));
    const box = await this.#o.rendezvous.lookup(slot);
    const offer = box === undefined ? undefined : (openPairBox(rendezvousKey(raw.subarray(5)), rendezvousContext(slot), box) as Record<string, unknown> | undefined);
    if (!offer || typeof offer.id !== "string" || typeof offer.key !== "string" || typeof offer.expiresAt !== "number") throw new ContractError("not_found", "no pairing has this code: check it, or start again");
    const hostKey = fromBase64Url(offer.key);
    if (!hostKey || !isStrictEd25519Point(hostKey)) throw new ContractError("invalid", "not a pairing code");
    return {
      id: offer.id, secret: codeSecret(raw.subarray(5)), hostKey, ...(typeof offer.relay === "string" ? { relay: offer.relay } : {}),
      direct: Array.isArray(offer.direct) ? (offer.direct as string[]) : [], lan: Array.isArray(offer.lan) ? (offer.lan as string[]) : [],
      expiresAt: offer.expiresAt,
    };
  }
}

/** A side as the transcript has it. The joiner's group is its own; the host's is the group the welcome names, which
 *  the transcript holds already (`fullTranscript`'s `group`), so a merge's two groups are both in what the user checks. */
function sideForTranscript(s: Side, withGroup = true): PairSide {
  return { key: s.key, record: canonicalRecord(s.record), pairKey: s.pairKey, groupKey: s.groupKey, group: withGroup ? s.group : null };
}

// ---- the short code: 15 bytes in Crockford base32, six groups of four ----

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A pairing hello's pair and group keys: each a strict Ed25519 point (identity/ed25519-strict.ts), since the pair key
 *  becomes the handshake's peer key and the group key signs the group's admits. */
export function helloKeysStrict(m: Record<string, unknown>): m is Record<string, unknown> & { pairKey: Uint8Array; groupKey: Uint8Array } {
  return m.pairKey instanceof Uint8Array && isStrictEd25519Point(m.pairKey) && m.groupKey instanceof Uint8Array && isStrictEd25519Point(m.groupKey);
}

export function formatCode(raw: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of raw) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return out.match(/.{1,4}/g)!.join("-");
}

export function parseCode(code: string): Bytes | undefined {
  const clean = code.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (!/^[0-9A-HJKMNP-TV-Z]{24}$/.test(clean)) return undefined;
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    value = (value << 5) | CROCKFORD.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
    value &= (1 << bits) - 1;
  }
  return out.length === 15 ? own(new Uint8Array(out)) : undefined;
}

// Keeps its old spelling on purpose: clients that keep the old name speak this value on the wire.
function codeSecret(part: Uint8Array): Bytes {
  return own(new Uint8Array(hkdfSync("sha256", part, new Uint8Array(0), utf8("clover/pair-code-secret/1"), 32)));
}

// Keeps its old spelling on purpose: clients that keep the old name speak this value on the wire.
function rendezvousKey(part: Uint8Array): Bytes {
  return own(new Uint8Array(hkdfSync("sha256", part, new Uint8Array(0), utf8("clover/pair-rendezvous/1"), 32)));
}

function rendezvousContext(slot: string) {
  return { scope: slot, from: "host", to: "joiner", kind: "signal" as const };
}
