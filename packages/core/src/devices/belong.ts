// The person's devices as ONE group (spec §8.1): what each device signs about who belongs, and the one reading of it.
//
// Every computer keeps the same set of signed statements and passes it to the others over their links
// (links/one-group.ts), each signed with the signer's own link key. Two say who belongs:
//
// * **In** ("this device belongs"): signed by a computer when the person confirmed a pairing on it, about the device it
//   paired with (for two computers, by each about the other). It holds the device's whole record: its key, its kind, its
//   name, and for a phone the key it answers cards with, so every member checks that phone's answers itself.
// * **Out** ("this device is out"): signed by the computer where the person removed it, or by the device that leaves. It
//   says which members its signer knows to belong (`known`) and which outs it had already heard (`heard`).
//
// And a third that lets nobody in and takes nobody out: **same** ("these keys are one phone"), signed by a computer when a phone said
// so itself with both keys (`samePhoneBytes`). The keys are only shown as one device, and go together: one of them out, all of them out.
//
// How a set is read (`readGroup`), the same on every member whatever order the statements came in:
//
// * A device belongs only when the ins lead, signature by signature, from this device to it. Nobody's bare word counts,
//   and a statement never comes to anything through a signer this device can't reach that way.
// * No clock decides anything. A device's stay has a number (`gen`): an out ends every stay up to its number, whenever
//   an in turns up, and only a new pairing the person confirms opens the next one.
// * What a removed device signed counts for nothing from its removal on: an in by it counts only for a device the one
//   that removed it named in `known`, and an out by it only when it is in that one's `heard`.
// * Two devices that each removed the other, neither having heard of it, are both out: the safe reading, and the only
//   one every member comes to.
import { createHash } from "node:crypto";
import { DeviceKind, DeviceOs, PhoneApp } from "@waifucave/moss-protocol";
import type { DeviceRecord } from "../contracts/device-registry";
import { fromBase64, toBase64 } from "../identity/bytes";
import type { DeviceKey } from "../identity/device-key";
import { answerKeyBytes, publicKeyFromBase64, verifyEd25519 } from "../identity/keys";
import { encode } from "../links/codec";
import { cleanName } from "./names";

/** The highest stay number taken: far above any a person reaches, far below where a number loses its last digit. */
export const MAX_GEN = 1_000_000;
/** The most statements one set may hold, and the most devices one statement may name. */
export const MAX_STATEMENTS = 1024;
export const MAX_NAMED = 128;
/** The most keys one phone may say are its own. */
export const MAX_SAME = 16;

/** A device's record as an in holds it: what a member needs to know it, and nothing of any one member's own. */
export type BelongRecord = Pick<DeviceRecord, "id" | "name" | "kind" | "runsCore" | "publicKey" | "os" | "computer" | "hasDisplay" | "app" | "phoneParent" | "answerKey">;

interface Signed {
  /** The signer's link key, base64; its device id is the key's hash. */
  key: string;
  /** Which of its own stays the signer signed it in. */
  stay: number;
  sig: string;
}

export interface InStatement extends Signed {
  device: BelongRecord;
  gen: number;
  /** Raised by a rename (a phone's name is its record's; a computer tells its own): the highest one names the device. */
  rev: number;
}

export interface OutStatement extends Signed {
  device: string;
  gen: number;
  /** The devices the signer knew to belong, itself among them. */
  known: string[];
  /** The outs it had heard and counted. */
  heard: { device: string; gen: number }[];
}

export interface SameStatement extends Signed {
  /** The phone's keys, each in the stay it was in: a key paired again later is not in it until the phone says so again. */
  phones: { device: string; gen: number }[];
}

export interface GroupSet {
  ins: InStatement[];
  outs: OutStatement[];
  same?: SameStatement[];
}

/** The id of the device whose link key this is (`deviceIdFor`, without its wait). */
export function deviceIdOf(publicKey: string): string {
  const raw = fromBase64(publicKey);
  const digest = createHash("sha256").update(raw ?? new Uint8Array(0)).digest().subarray(0, 20);
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of digest) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

function recordParts(d: BelongRecord): unknown[] {
  const ak = d.answerKey === undefined ? null : [d.answerKey.publicKey, d.answerKey.held, d.answerKey.alg ?? "ed25519"];
  return [d.id, d.name, d.kind, d.runsCore, d.publicKey, d.os ?? null, d.computer ?? null, d.hasDisplay ?? null, d.app ?? null, d.phoneParent ?? null, ak];
}

const inBytes = (s: Omit<InStatement, "sig">): Uint8Array => encode(["moss/group-in/1", s.key, s.stay, s.gen, s.rev, recordParts(s.device)]);
const outBytes = (s: Omit<OutStatement, "sig">): Uint8Array => encode(["moss/group-out/1", s.key, s.stay, s.device, s.gen, s.known, s.heard.map((h) => [h.device, h.gen])]);

const sameBytes = (s: Omit<SameStatement, "sig">): Uint8Array => encode(["moss/group-same/1", s.key, s.stay, s.phones.map((p) => [p.device, p.gen])]);

/** What a phone signs with its key `other` to say, to the environment `to` and over the link it proved with its key `caller`, that both
 *  are its own (`device.samePhone`). All three are device ids. */
export const samePhoneBytes = (to: string, caller: string, other: string): Uint8Array => encode(["moss/same-phone/1", to, caller, other]);

/** What of a registry's record an in says. A computer's answer keys are left out: it sends them itself, over its own
 *  link, with their own proofs. */
export function belongRecordOf(d: DeviceRecord): BelongRecord {
  return {
    id: d.id, name: d.name, kind: d.kind, runsCore: d.runsCore, publicKey: d.publicKey,
    ...(d.os === undefined ? {} : { os: d.os }), ...(d.computer === undefined ? {} : { computer: d.computer }),
    ...(d.hasDisplay === undefined ? {} : { hasDisplay: d.hasDisplay }), ...(d.app === undefined ? {} : { app: d.app }),
    ...(d.phoneParent === undefined ? {} : { phoneParent: d.phoneParent }),
    ...(d.kind === "phone" && d.answerKey !== undefined
      ? { answerKey: { publicKey: d.answerKey.publicKey, held: d.answerKey.held, ...(d.answerKey.alg === undefined || d.answerKey.alg === "ed25519" ? {} : { alg: d.answerKey.alg }) } }
      : {}),
  };
}

export function signIn(key: DeviceKey, stay: number, device: BelongRecord, gen: number, rev = 0): InStatement {
  const s = { key: key.publicKeyBase64, stay, device, gen, rev };
  return { ...s, sig: toBase64(key.sign(inBytes(s))) };
}

export function signOut(key: DeviceKey, stay: number, device: string, gen: number, known: readonly string[], heard: readonly { device: string; gen: number }[]): OutStatement {
  const s = {
    key: key.publicKeyBase64, stay, device, gen, known: [...new Set([...known, key.id])].filter((d) => d !== device).sort(),
    heard: heard.map((h) => ({ device: h.device, gen: h.gen })).sort((a, b) => (a.device < b.device ? -1 : a.device > b.device ? 1 : a.gen - b.gen)),
  };
  return { ...s, sig: toBase64(key.sign(outBytes(s))) };
}

export function signSame(key: DeviceKey, stay: number, phones: readonly { device: string; gen: number }[]): SameStatement {
  const s = { key: key.publicKeyBase64, stay, phones: phones.map((p) => ({ device: p.device, gen: p.gen })).sort((a, b) => (a.device < b.device ? -1 : a.device > b.device ? 1 : a.gen - b.gen)) };
  return { ...s, sig: toBase64(key.sign(sameBytes(s))) };
}

const isGen = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= MAX_GEN;
const isId = (s: unknown): s is string => typeof s === "string" && /^[a-z0-9]{16,64}$/.test(s);
const text = (s: unknown, max = 256): s is string => typeof s === "string" && s.length > 0 && s.length <= max;

function readRecord(v: unknown): BelongRecord | undefined {
  const d = v as Partial<BelongRecord> | null;
  if (typeof d !== "object" || d === null || !isId(d.id) || !text(d.publicKey) || typeof d.runsCore !== "boolean") return undefined;
  if (typeof d.name !== "string" || !cleanName(d.name) || !DeviceKind.safeParse(d.kind).success) return undefined;
  // The device is its key: a record that names another id is nobody's.
  if (!publicKeyFromBase64(d.publicKey) || deviceIdOf(d.publicKey) !== d.id) return undefined;
  const core = d.kind === "desktop" || d.kind === "server" || d.kind === "cloud";
  if (d.runsCore !== core) return undefined;
  if (d.os !== undefined && !DeviceOs.safeParse(d.os).success) return undefined;
  if (d.computer !== undefined && (!core || typeof d.computer !== "string" || d.computer.length > 63 || !cleanName(d.computer))) return undefined;
  if (d.hasDisplay !== undefined && typeof d.hasDisplay !== "boolean") return undefined;
  if (d.app !== undefined && (d.kind !== "phone" || !PhoneApp.safeParse(d.app).success)) return undefined;
  if (d.phoneParent !== undefined && (d.kind !== "phone" || !isId(d.phoneParent) || d.phoneParent === d.id)) return undefined;
  let answerKey: BelongRecord["answerKey"];
  if (d.answerKey !== undefined) {
    const a = d.answerKey as { publicKey?: unknown; held?: unknown; alg?: unknown } | null;
    if (d.kind !== "phone" || typeof a !== "object" || a === null || !text(a.publicKey) || !text(a.held, 32)) return undefined;
    if (a.alg !== undefined && a.alg !== "ed25519" && a.alg !== "p256") return undefined;
    if (!answerKeyBytes(a.alg ?? "ed25519", a.publicKey)) return undefined;
    answerKey = { publicKey: a.publicKey, held: a.held as NonNullable<DeviceRecord["answerKey"]>["held"], ...(a.alg === "p256" ? { alg: "p256" as const } : {}) };
  }
  return {
    id: d.id, name: d.name, kind: d.kind!, runsCore: d.runsCore, publicKey: d.publicKey,
    ...(d.os === undefined ? {} : { os: d.os }), ...(d.computer === undefined ? {} : { computer: d.computer }),
    ...(d.hasDisplay === undefined ? {} : { hasDisplay: d.hasDisplay }), ...(d.app === undefined ? {} : { app: d.app }),
    ...(d.phoneParent === undefined ? {} : { phoneParent: d.phoneParent }), ...(answerKey === undefined ? {} : { answerKey }),
  };
}

function signedBy(s: Signed, bytes: Uint8Array): boolean {
  const key = publicKeyFromBase64(s.key);
  const sig = fromBase64(s.sig);
  return key !== null && key !== undefined && sig !== null && verifyEd25519(key, bytes, sig);
}

/** An in as it came from another device: its shape and its signature checked, or undefined. */
export function readIn(v: unknown): InStatement | undefined {
  const s = v as Partial<InStatement> | null;
  if (typeof s !== "object" || s === null || !text(s.key) || !text(s.sig) || !isGen(s.stay) || !isGen(s.gen) || !isGen(s.rev)) return undefined;
  const device = readRecord(s.device);
  // A device never speaks for itself.
  if (device === undefined || deviceIdOf(s.key) === device.id) return undefined;
  const out: InStatement = { key: s.key, stay: s.stay, device, gen: s.gen, rev: s.rev, sig: s.sig };
  return signedBy(out, inBytes(out)) ? out : undefined;
}

/** An out as it came from another device: its shape and its signature checked, or undefined. */
export function readOut(v: unknown): OutStatement | undefined {
  const s = v as Partial<OutStatement> | null;
  if (typeof s !== "object" || s === null || !text(s.key) || !text(s.sig) || !isGen(s.stay) || !isGen(s.gen) || !isId(s.device)) return undefined;
  if (!Array.isArray(s.known) || s.known.length > MAX_NAMED || !s.known.every(isId)) return undefined;
  if (!Array.isArray(s.heard) || s.heard.length > MAX_STATEMENTS || !s.heard.every((h) => typeof h === "object" && h !== null && isId(h.device) && isGen(h.gen))) return undefined;
  const out: OutStatement = { key: s.key, stay: s.stay, device: s.device, gen: s.gen, known: [...s.known], heard: s.heard.map((h) => ({ device: h.device, gen: h.gen })), sig: s.sig };
  return signedBy(out, outBytes(out)) ? out : undefined;
}

/** A same as it came from another device: its shape and its signature checked, or undefined. */
export function readSame(v: unknown): SameStatement | undefined {
  const s = v as Partial<SameStatement> | null;
  if (typeof s !== "object" || s === null || !text(s.key) || !text(s.sig) || !isGen(s.stay)) return undefined;
  if (!Array.isArray(s.phones) || s.phones.length < 2 || s.phones.length > MAX_SAME || !s.phones.every((p) => typeof p === "object" && p !== null && isId(p.device) && isGen(p.gen))) return undefined;
  const out: SameStatement = { key: s.key, stay: s.stay, phones: s.phones.map((p) => ({ device: p.device, gen: p.gen })), sig: s.sig };
  return signedBy(out, sameBytes(out)) ? out : undefined;
}

/** Adds to `set` what `more` holds and it doesn't, each statement checked; whether anything was new. Of one signer's ins about
 *  one device only the latest stay and name are kept. */
export function mergeSets(set: GroupSet, more: unknown): boolean {
  const m = more as Partial<Record<"ins" | "outs" | "same", unknown>> | null;
  if (typeof m !== "object" || m === null || !Array.isArray(m.ins) || !Array.isArray(m.outs)) return false;
  let changed = false;
  const haveIn = new Set(set.ins.map((s) => s.sig));
  for (const v of m.ins.slice(0, MAX_STATEMENTS)) {
    const sig = (v as { sig?: unknown } | null)?.sig;
    if (typeof sig !== "string" || haveIn.has(sig)) continue;
    const s = readIn(v);
    if (s && putIn(set, s)) { haveIn.add(s.sig); changed = true; }
  }
  const haveOut = new Set(set.outs.map((s) => s.sig));
  for (const v of m.outs.slice(0, MAX_STATEMENTS)) {
    const sig = (v as { sig?: unknown } | null)?.sig;
    if (typeof sig !== "string" || haveOut.has(sig) || set.outs.length >= MAX_STATEMENTS) continue;
    const s = readOut(v);
    if (s) { set.outs.push(s); haveOut.add(s.sig); changed = true; }
  }
  for (const v of Array.isArray(m.same) ? m.same.slice(0, MAX_STATEMENTS) : []) {
    const sig = (v as { sig?: unknown } | null)?.sig;
    if (typeof sig !== "string" || (set.same?.length ?? 0) >= MAX_STATEMENTS || set.same?.some((x) => x.sig === sig)) continue;
    const s = readSame(v);
    if (s) { (set.same ??= []).push(s); changed = true; }
  }
  return changed;
}

/** Puts one in into the set; false when the set holds one of the same signer and stay that says as much or more. */
export function putIn(set: GroupSet, s: InStatement): boolean {
  const at = set.ins.findIndex((x) => x.key === s.key && x.stay === s.stay && x.device.id === s.device.id);
  if (at >= 0) {
    const had = set.ins[at]!;
    // The same number twice (it can't come from one honest signer): the signature's text decides, alike everywhere.
    if (had.gen > s.gen || (had.gen === s.gen && (had.rev > s.rev || (had.rev === s.rev && had.sig >= s.sig)))) return false;
    set.ins[at] = s;
    return true;
  }
  if (set.ins.length >= MAX_STATEMENTS) return false;
  set.ins.push(s);
  return true;
}

export interface GroupReading {
  /** Every device that belongs, this one left out, with the record the group holds of it. */
  members: Map<string, BelongRecord>;
  /** Whether this device itself is out. */
  selfOut: boolean;
  /** The outs that count. */
  outs: OutStatement[];
  /** Devices out, with the last stay that ended. */
  gone: Map<string, number>;
  /** Which of its stays each member is in. */
  stays: Map<string, number>;
  /** The members that are one phone, by its own word: the ids of each, sorted. */
  phones: string[][];
}

/** Ends, in `gone`, every stay a same names together with one that has ended. */
function endTogether(gone: Map<string, number>, same: readonly SameStatement[]): void {
  for (let grew = true; grew;) {
    grew = false;
    for (const s of same) {
      if (!s.phones.some((p) => (gone.get(p.device) ?? -1) >= p.gen)) continue;
      for (const p of s.phones) if ((gone.get(p.device) ?? -1) < p.gen) { gone.set(p.device, p.gen); grew = true; }
    }
  }
}

const at = (device: string, gen: number): string => `${device}@${gen}`;

/** Reads the set as this device (`self`) sees it. `also`: devices this one trusts for reasons of its own (its account's),
 *  whose statements count as its own do. */
export function readGroup(set: GroupSet, self: string, also: ReadonlySet<string> = new Set()): GroupReading {
  const signer = new Map<string, string>();
  const by = (s: Signed): string => {
    let id = signer.get(s.key);
    if (id === undefined) signer.set(s.key, (id = deviceIdOf(s.key)));
    return id;
  };
  const root = (id: string): boolean => id === self || also.has(id);
  /** The stays reachable from this device by ins alone, those a skipped device signed left out. */
  const reach = (skip?: string): Set<string> => {
    const seen = new Set<string>();
    for (let grew = true; grew;) {
      grew = false;
      for (const s of set.ins) {
        const node = at(s.device.id, s.gen);
        if (seen.has(node) || !s.device || by(s) === skip) continue;
        if (!root(by(s)) && !(seen.has(at(by(s), s.stay)) && coreOf(by(s)))) continue;
        seen.add(node);
        grew = true;
      }
    }
    return seen;
  };
  /** Only computers let a device in or take one out. */
  const core = new Set(set.ins.filter((s) => s.device.runsCore).map((s) => s.device.id));
  const coreOf = (id: string): boolean => root(id) || core.has(id);
  const everyone = reach();
  const without = new Map<string, Set<string>>();
  const reachWithout = (device: string): Set<string> => {
    let r = without.get(device);
    if (!r) without.set(device, (r = reach(device)));
    return r;
  };
  const known = (id: string, stay: number, nodes: Set<string>): boolean => root(id) || nodes.has(at(id, stay));
  const candidates = set.outs.filter((o) => coreOf(by(o)) && known(by(o), o.stay, everyone));

  const ended = (device: string, stay: number, counted: readonly OutStatement[]): boolean => counted.some((o) => o.device === device && o.gen >= stay);
  /** Who speaks for what a device that is out had signed: those that removed it, or, when nobody did, the device itself as it left.
   *  `every`: they don't know each other, so only what all of them say counts. */
  const speakFor = (device: string, stay: number, counted: readonly OutStatement[]): { outs: OutStatement[]; every: boolean } => {
    const all = counted.filter((o) => o.device === device && o.gen >= stay);
    let outs = all.filter((o) => by(o) !== device);
    if (outs.length === 0) return { outs: all, every: false };
    // One this device knows without the removed one's word goes before one that only the removed device brought in.
    const own = outs.filter((o) => known(by(o), o.stay, reachWithout(device)));
    if (own.length > 0) outs = own;
    // A remover the others didn't know, though it names them, was brought in behind their backs: it says nothing.
    const kept = outs.filter((r) => !outs.some((q) => by(q) !== by(r) && !q.known.includes(by(r)) && r.known.includes(by(q))));
    return { outs: kept, every: kept.some((r) => kept.some((q) => by(q) !== by(r) && !q.known.includes(by(r)))) };
  };

  /** Whether what `who` signed in its stay counts for `devices` once it is out: whoever removed it knew them to belong (one that
   *  left by itself said so itself). */
  const stands = (who: string, stay: number, devices: readonly string[], counted: readonly OutStatement[]): boolean => {
    if (!everyone.has(at(who, stay))) return false;
    const says = speakFor(who, stay, counted);
    const names = (o: OutStatement): boolean => devices.every((d) => o.known.includes(d));
    return says.every ? says.outs.length > 0 && says.outs.every(names) : says.outs.some(names);
  };

  const living = (counted: readonly OutStatement[]): Set<string> => {
    const live = new Set<string>();
    for (let grew = true; grew;) {
      grew = false;
      for (const s of set.ins) {
        const node = at(s.device.id, s.gen);
        if (live.has(node) || ended(s.device.id, s.gen, counted)) continue;
        const who = by(s);
        if (!coreOf(who)) continue;
        if (!root(who) && !live.has(at(who, s.stay)) && !stands(who, s.stay, [s.device.id], counted)) continue;
        live.add(node);
        grew = true;
      }
    }
    return live;
  };

  const lists = (o: OutStatement, x: OutStatement): boolean => o.heard.some((h) => h.device === x.device && h.gen >= x.gen);
  /** Which outs count, taking `counted` as the ones that do. */
  const next = (counted: readonly OutStatement[]): OutStatement[] => {
    const live = living(counted);
    return candidates.filter((o) => {
      const who = by(o);
      // It leaves by itself: its own word is enough while nobody removed it.
      if (who === o.device) return !counted.some((r) => r.device === who && r.gen >= o.stay && by(r) !== who);
      if (!ended(who, o.stay, counted)) return root(who) || live.has(at(who, o.stay));
      // Its signer is out itself: only what the one that removed it (or it, as it left) had heard still counts.
      return speakFor(who, o.stay, counted).outs.some((r) => lists(r, o));
    });
  };
  const keyOf = (l: readonly OutStatement[]): string => l.map((o) => o.sig).sort().join("|");
  let counted: OutStatement[] = [];
  const seen: { key: string; outs: OutStatement[] }[] = [];
  for (;;) {
    const n = next(counted);
    const key = keyOf(n);
    if (key === keyOf(counted)) break;
    const again = seen.findIndex((x) => x.key === key);
    if (again >= 0) {
      // Outs that undo each other. What holds in every turn counts; of the rest, those of two devices that removed each other.
      const turns = seen.slice(again).map((x) => x.outs);
      const all = [...new Set(turns.flat())];
      const settled = all.filter((o) => turns.every((t) => t.includes(o)));
      const open = all.filter((o) => !settled.includes(o));
      const mutual = open.filter((o) => open.some((p) => p.device === by(o) && by(p) === o.device));
      counted = [...settled, ...(mutual.length > 0 ? mutual : open)];
      break;
    }
    seen.push({ key, outs: n });
    counted = n;
  }

  const live = living(counted);
  const members = new Map<string, BelongRecord>();
  const best = new Map<string, InStatement>();
  for (const s of set.ins) {
    if (s.device.id === self || !live.has(at(s.device.id, s.gen))) continue;
    const who = by(s);
    // Only ins that count themselves name the device: its signer is a member, or it is one a removed signer rightly brought in.
    const own = root(who) || live.has(at(who, s.stay));
    const had = best.get(s.device.id);
    const hadOwn = had !== undefined && (root(by(had)) || live.has(at(by(had), had.stay)));
    if (had === undefined || (own && !hadOwn) || (own === hadOwn && (s.gen > had.gen || (s.gen === had.gen && (s.rev > had.rev || (s.rev === had.rev && s.sig < had.sig)))))) best.set(s.device.id, s);
  }
  const stays = new Map<string, number>();
  for (const [id, s] of best) { members.set(id, s.device); stays.set(id, s.gen); }
  const gone = new Map<string, number>();
  for (const o of counted) gone.set(o.device, Math.max(gone.get(o.device) ?? 0, o.gen));
  const same = (set.same ?? []).filter((s) => {
    const who = by(s);
    return coreOf(who) && (root(who) || live.has(at(who, s.stay)) || stands(who, s.stay, s.phones.map((p) => p.device), counted));
  });
  // One of a phone's keys out, all of them out; and its second app goes with its first.
  for (let grew = true; grew;) {
    grew = false;
    endTogether(gone, same);
    for (const [id, d] of [...members]) {
      if ((gone.get(id) ?? -1) < stays.get(id)! && !(d.phoneParent !== undefined && gone.has(d.phoneParent) && !members.has(d.phoneParent))) continue;
      members.delete(id);
      gone.set(id, Math.max(gone.get(id) ?? 0, stays.get(id)!));
      stays.delete(id);
      grew = true;
    }
  }
  const phones: string[][] = [];
  for (const s of same) {
    const now = s.phones.filter((p) => members.get(p.device)?.kind === "phone" && stays.get(p.device) === p.gen).map((p) => p.device);
    if (now.length < 2) continue;
    const joined = phones.filter((row) => row.some((id) => now.includes(id)));
    for (const row of joined) phones.splice(phones.indexOf(row), 1);
    phones.push([...new Set([...now, ...joined.flat()])].sort());
  }
  phones.sort((a, b) => (a[0]! < b[0]! ? -1 : 1));
  const mine = Math.max(-1, ...set.ins.filter((s) => s.device.id === self && everyone.has(at(self, s.gen))).map((s) => s.gen));
  const selfGone = gone.get(self);
  return { members, selfOut: selfGone !== undefined && selfGone >= Math.max(0, mine), outs: counted, gone, stays, phones };
}

/** The number of the stay a device is in, or would be in: the highest any in or out names for it, and one more when that
 *  stay has ended (a new pairing opens the next). */
export function stayOf(set: GroupSet, device: string): { now: number; next: number } {
  const ins = Math.max(-1, ...set.ins.filter((s) => s.device.id === device).map((s) => s.gen));
  const gone = new Map<string, number>();
  for (const o of set.outs) gone.set(o.device, Math.max(gone.get(o.device) ?? 0, o.gen));
  // What went with another key of its phone, or with its first app, counts as ended too: a higher number than needed harms nothing.
  endTogether(gone, set.same ?? []);
  const withFirst = set.ins.filter((s) => s.device.id === device && s.device.phoneParent !== undefined && gone.has(s.device.phoneParent)).map((s) => s.gen);
  const outs = Math.max(-1, gone.get(device) ?? -1, ...withFirst);
  return { now: Math.max(0, ins), next: Math.min(MAX_GEN, Math.max(0, ins, outs + 1)) };
}
