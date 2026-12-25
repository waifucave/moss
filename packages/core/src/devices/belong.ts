// The person's devices as ONE group (spec §8.1): what each device signs about who belongs, and the one reading of it.
//
// Every computer keeps the same set of signed statements and passes it to the others over their links
// (links/one-group.ts), each signed with the signer's own link key. Two say who belongs:
//
// * **In** ("this device belongs"): signed by a computer when the person confirmed a pairing on it, about the device it
//   paired with (for two computers, by each about the other). It holds the device's whole record: its key, its kind, its
//   name, and for a phone the key it answers cards with, so every member checks that phone's answers itself. It names the
//   outs about that device the pairing came after (`after`).
// * **Out** ("this device is out"): signed by the computer where the person removed it, or by the device that leaves. It
//   says which members its signer knows to belong (`known`), and which statements the one it removes had signed and it
//   counted (`keeps`).
//
// And a third that lets nobody in and takes nobody out: **same** ("these keys are one phone"), signed by a computer when a phone said
// so itself with both keys (`samePhoneBytes`). The keys are only shown as one device, and go together: one of them out, all of them out.
//
// How a set is read (`readGroup`), the same on every member whatever order the statements came in:
//
// * A device belongs only when the ins lead, signature by signature, from this device to it. Nobody's bare word counts, and what is
//   signed by one the ins don't lead to is as if it weren't there: it says nothing of anybody, and takes no room (`tidy`).
// * No clock and no number decides anything. An in stands against an out only when it names it: a new pairing the person confirms
//   comes after the outs known at that moment, and any other out ends it.
// * What a removed device signed counts only where the one that removed it keeps that very statement.
// * Two devices that each removed the other, neither having heard of it, are both out: the safe reading, and the only
//   one every member comes to.
//
// The phones read the same statements by the same rules (native/phone-core); `belong-vectors.json` beside the tests holds for both.
import { createHash, randomInt } from "node:crypto";
import { DeviceKind, DeviceOs, PhoneApp } from "@waifucave/moss-protocol";
import type { DeviceRecord } from "../contracts/device-registry";
import { fromBase64, toBase64 } from "../identity/bytes";
import type { DeviceKey } from "../identity/device-key";
import { answerKeyBytes, publicKeyFromBase64, verifyEd25519 } from "../identity/keys";
import { encode } from "../links/codec";
import { cleanName } from "./names";

/** A stay's name and a name's revision are numbers up to this. A stay's is only a name: 0 for a first pairing, any other for one after a
 *  removal (`freshStay`); nothing compares two by size. */
export const MAX_GEN = 2 ** 31 - 1;
/** The most statements of each kind one set holds, and the most a statement names. */
export const MAX_STATEMENTS = 1024;
export const MAX_NAMED = 1024;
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
  /** The outs about the device that the pairing came after, by id: it stands against these and no other. */
  after: string[];
}

export interface OutStatement extends Signed {
  device: string;
  gen: number;
  /** The devices the signer knew to belong, itself among them. */
  known: string[];
  /** What the device had signed that counted for this out's signer, by id: this goes on counting, and nothing else it signed. */
  keeps: string[];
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

/** A statement's own name, the same everywhere: the hash of its signature. */
export const statementId = (s: { sig: string }): string => deviceIdOf(s.sig);

/** A name for the stay a pairing after a removal opens: one the device never had. */
export const freshStay = (): number => randomInt(1, MAX_GEN);

function recordParts(d: BelongRecord): unknown[] {
  const ak = d.answerKey === undefined ? null : [d.answerKey.publicKey, d.answerKey.held, d.answerKey.alg ?? "ed25519"];
  return [d.id, d.name, d.kind, d.runsCore, d.publicKey, d.os ?? null, d.computer ?? null, d.hasDisplay ?? null, d.app ?? null, d.phoneParent ?? null, ak];
}

const inBytes = (s: Omit<InStatement, "sig">): Uint8Array => encode(["moss/group-in/2", s.key, s.stay, s.gen, s.rev, recordParts(s.device), s.after]);
const outBytes = (s: Omit<OutStatement, "sig">): Uint8Array => encode(["moss/group-out/2", s.key, s.stay, s.device, s.gen, s.known, s.keeps]);

const sameBytes = (s: Omit<SameStatement, "sig">): Uint8Array => encode(["moss/group-same/2", s.key, s.stay, s.phones.map((p) => [p.device, p.gen])]);

/** What a phone signs with its key `other` to say, to the environment `to` and over the link it proved with its key `caller`, that both
 *  are its own (`device.samePhone`). All three are device ids. */
export const samePhoneBytes = (to: string, caller: string, other: string): Uint8Array => encode(["moss/same-phone/1", to, caller, other]);

/** What a phone signs with its key `old` to say, to the environment `to` and over the link it proved with its key `caller`, that `caller` is the
 *  same phone paired anew and `old` isn't used any more (`device.replacesPhone`). All three are device ids. */
export const replacesPhoneBytes = (to: string, caller: string, old: string): Uint8Array => encode(["moss/replaces-phone/1", to, caller, old]);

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

const names = (l: Iterable<string>): string[] => [...new Set(l)].sort().slice(0, MAX_NAMED);

export function signIn(key: DeviceKey, stay: number, device: BelongRecord, gen: number, rev = 0, after: readonly string[] = []): InStatement {
  const s = { key: key.publicKeyBase64, stay, device, gen, rev, after: names(after) };
  return { ...s, sig: toBase64(key.sign(inBytes(s))) };
}

export function signOut(key: DeviceKey, stay: number, device: string, gen: number, known: readonly string[], keeps: readonly string[]): OutStatement {
  const s = { key: key.publicKeyBase64, stay, device, gen, known: names([key.id, ...known].filter((d) => d !== device)), keeps: names(keeps) };
  return { ...s, sig: toBase64(key.sign(outBytes(s))) };
}

export function signSame(key: DeviceKey, stay: number, phones: readonly { device: string; gen: number }[]): SameStatement {
  const s = { key: key.publicKeyBase64, stay, phones: phones.map((p) => ({ device: p.device, gen: p.gen })).sort((a, b) => (a.device < b.device ? -1 : a.device > b.device ? 1 : a.gen - b.gen)) };
  return { ...s, sig: toBase64(key.sign(sameBytes(s))) };
}

const isGen = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= MAX_GEN;
const isId = (s: unknown): s is string => typeof s === "string" && /^[a-z0-9]{16,64}$/.test(s);
const isNames = (l: unknown): l is string[] => Array.isArray(l) && l.length <= MAX_NAMED && l.every(isId);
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
  if (typeof s !== "object" || s === null || !text(s.key) || !text(s.sig) || !isGen(s.stay) || !isGen(s.gen) || !isGen(s.rev) || !isNames(s.after)) return undefined;
  const device = readRecord(s.device);
  // A device never speaks for itself.
  if (device === undefined || deviceIdOf(s.key) === device.id) return undefined;
  const out: InStatement = { key: s.key, stay: s.stay, device, gen: s.gen, rev: s.rev, after: [...s.after], sig: s.sig };
  return signedBy(out, inBytes(out)) ? out : undefined;
}

/** An out as it came from another device: its shape and its signature checked, or undefined. */
export function readOut(v: unknown): OutStatement | undefined {
  const s = v as Partial<OutStatement> | null;
  if (typeof s !== "object" || s === null || !text(s.key) || !text(s.sig) || !isGen(s.stay) || !isGen(s.gen) || !isId(s.device)) return undefined;
  if (!isNames(s.known) || !isNames(s.keeps)) return undefined;
  const out: OutStatement = { key: s.key, stay: s.stay, device: s.device, gen: s.gen, known: [...s.known], keeps: [...s.keeps], sig: s.sig };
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

/** Adds to `set` what `more` holds and it doesn't, each statement checked; whether anything was new. Who signed it isn't looked at
 *  here: `tidy` does that, for the set as a whole. */
export function mergeSets(set: GroupSet, more: unknown): boolean {
  const m = more as Partial<Record<"ins" | "outs" | "same", unknown>> | null;
  if (typeof m !== "object" || m === null) return false;
  let changed = false;
  const add = <T extends Signed>(into: T[], from: unknown, read: (v: unknown) => T | undefined): void => {
    if (!Array.isArray(from)) return;
    const have = new Set(into.map((s) => s.sig));
    for (const v of from.slice(0, MAX_STATEMENTS)) {
      const sig = (v as { sig?: unknown } | null)?.sig;
      if (typeof sig !== "string" || have.has(sig)) continue;
      const s = read(v);
      if (s) { into.push(s); have.add(s.sig); changed = true; }
    }
  };
  add(set.ins, m.ins, readIn);
  add(set.outs, m.outs, readOut);
  const same = set.same ?? [];
  add(same, m.same, readSame);
  if (same.length > 0) set.same = same;
  return changed;
}

/** Drops from `set` what is signed by one the ins don't lead to from this device, and, where a list is over its room, what doesn't
 *  count before what does; so a member's word always finds its place. Whether anything was dropped. */
export function tidy(set: GroupSet, self: string, o: ReadOptions = {}): boolean {
  const reach = reachOf(set, o.also === undefined ? new Set([self]) : new Set([self, ...o.also]));
  const before = set.ins.length + set.outs.length + (set.same?.length ?? 0);
  set.ins = set.ins.filter(reach.speaks);
  set.outs = set.outs.filter(reach.speaks);
  if (set.same) set.same = set.same.filter(reach.speaks);
  if (Math.max(set.ins.length, set.outs.length, set.same?.length ?? 0) > MAX_STATEMENTS) {
    const { counts, outs } = readGroup(set, self, o);
    // What leads to the signer of a statement that counts stays with it: a removal goes on counting when the one that signed it is out
    // itself. Only those: what leads to anybody else is worth no more than its own signer's word.
    const roots = new Set([self, ...(o.also ?? [])]);
    const leads = new Set<string>();
    leadsTo([...set.ins, ...set.outs, ...(set.same ?? [])].filter((s) => counts.has(statementId(s))), waysOf(set, roots), leads);
    // And to a remover without the one it removed, where there is such a way: it is asked first for it (`speakersFor`).
    for (const device of new Set(outs.map((x) => x.device))) leadsTo(outs.filter((x) => x.device === device), waysOf(set, roots, device), leads);
    // Of one signer's ins about one stay of a device, the latest name says all; the ones before it go first of those that count.
    const nameOf = (s: InStatement): string => `${s.key} ${s.stay} ${at(s.device.id, s.gen)} ${s.after.join()}`;
    const latest = new Map<string, number>();
    for (const s of set.ins) if (counts.has(statementId(s))) latest.set(nameOf(s), Math.max(latest.get(nameOf(s)) ?? 0, s.rev));
    const rank = (s: Signed, id: string): number => (leads.has(id) ? 0 : !counts.has(id) ? 2 : "rev" in s && (s as InStatement).rev < latest.get(nameOf(s as InStatement))! ? 1 : 0);
    const fit = <T extends Signed>(l: T[]): T[] => {
      if (l.length <= MAX_STATEMENTS) return l;
      const byId = l.map((s) => ({ s, id: statementId(s) })).map((x) => ({ ...x, rank: rank(x.s, x.id) })).sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : 1));
      return byId.slice(0, MAX_STATEMENTS).map((x) => x.s);
    };
    set.ins = fit(set.ins);
    set.outs = fit(set.outs);
    if (set.same) set.same = fit(set.same);
  }
  return set.ins.length + set.outs.length + (set.same?.length ?? 0) < before;
}

/** For each stay of a computer the ins lead to from `roots` (without what `skip` signed), the in that leads there and the stay its signer
 *  signed in: the nearest to the roots, and of those as near the first by its id. */
function waysOf(set: GroupSet, roots: ReadonlySet<string>, skip?: string): Map<string, { id: string; up: string | undefined }> {
  const ways = new Map<string, { id: string; up: string | undefined }>();
  for (;;) {
    const near = new Map<string, { id: string; up: string | undefined }>();
    for (const s of set.ins) {
      const [node, up] = [at(s.device.id, s.gen), roots.has(by(s)) ? undefined : at(by(s), s.stay)];
      if (!s.device.runsCore || by(s) === skip || ways.has(node) || (up !== undefined && !ways.has(up))) continue;
      const id = idOf(s);
      if (near.get(node) === undefined || id < near.get(node)!.id) near.set(node, { id, up });
    }
    if (near.size === 0) return ways;
    for (const [node, way] of near) ways.set(node, way);
  }
}

/** Puts into `leads` the ins on the way to the signers of `statements`. */
function leadsTo(statements: readonly Signed[], ways: ReadonlyMap<string, { id: string; up: string | undefined }>, leads: Set<string>): void {
  const been = new Set<string>();
  for (const s of statements) {
    for (let node: string | undefined = at(by(s), s.stay); node !== undefined && !been.has(node);) {
      been.add(node);
      const way = ways.get(node);
      if (way !== undefined) leads.add(way.id);
      node = way?.up;
    }
  }
}

export interface ReadOptions {
  /** Devices this one trusts for reasons of its own (its account's), whose statements count as its own do. */
  also?: ReadonlySet<string>;
  /** The outs about this device itself that its own last pairing came after, by id. */
  after?: Iterable<string>;
}

export interface GroupReading {
  /** Every device that belongs, this one left out, with the record the group holds of it. */
  members: Map<string, BelongRecord>;
  /** The in each member's record is from. */
  from: Map<string, InStatement>;
  /** Whether this device itself is out. */
  selfOut: boolean;
  /** The outs that count. */
  outs: OutStatement[];
  /** The devices that are out, by an out or with another key of the same phone. */
  gone: Set<string>;
  /** Which of its stays each member is in. */
  stays: Map<string, number>;
  /** The members that are one phone, by its own word: the ids of each, sorted. */
  phones: string[][];
  /** The statements that count, by id. */
  counts: Set<string>;
}

const at = (device: string, gen: number): string => `${device}@${gen}`;

/** The stays some ins lead to, and which of them are a computer's: only a computer lets a device in or takes one out. */
interface Stays { nodes: Set<string>; cores: Set<string> }

const signerIds = new WeakMap<object, string>();
const by = (s: Signed): string => {
  let id = signerIds.get(s);
  if (id === undefined) signerIds.set(s, (id = deviceIdOf(s.key)));
  return id;
};
const ids = new WeakMap<object, string>();
const idOf = (s: Signed): string => {
  let id = ids.get(s);
  if (id === undefined) ids.set(s, (id = statementId(s)));
  return id;
};

/** What the ins lead to from `roots`, outs left out of it; without what `skip` signed. */
function reachOf(set: GroupSet, roots: ReadonlySet<string>, skip?: string): Stays & { speaks(s: Signed): boolean } {
  const nodes = new Set<string>();
  const cores = new Set<string>();
  const speaks = (s: Signed): boolean => roots.has(by(s)) || cores.has(at(by(s), s.stay));
  for (let grew = true; grew;) {
    grew = false;
    for (const s of set.ins) {
      const node = at(s.device.id, s.gen);
      if ((nodes.has(node) && (cores.has(node) || !s.device.runsCore)) || by(s) === skip || !speaks(s)) continue;
      nodes.add(node);
      if (s.device.runsCore) cores.add(node);
      grew = true;
    }
  }
  return { nodes, cores, speaks };
}

/** Reads the set as this device (`self`) sees it. */
export function readGroup(set: GroupSet, self: string, o: ReadOptions = {}): GroupReading {
  const roots = new Set([self, ...(o.also ?? [])]);
  const everyone = reachOf(set, roots);
  const without = new Map<string, ReturnType<typeof reachOf>>();
  const reachWithout = (device: string): ReturnType<typeof reachOf> => {
    let r = without.get(device);
    if (!r) without.set(device, (r = reachOf(set, roots, device)));
    return r;
  };
  const ins = set.ins.filter(everyone.speaks);
  const candidates = set.outs.filter(everyone.speaks);

  /** Who speaks for what a device that is out had signed in that stay: those that removed it, or, when nobody did, the device itself
   *  as it left. `every`: they don't know each other, so only what all of them keep counts. */
  const said = new WeakMap<readonly OutStatement[], Map<string, { outs: OutStatement[]; every: boolean }>>();
  const speakFor = (device: string, stay: number, counted: readonly OutStatement[]): { outs: OutStatement[]; every: boolean } => {
    let known = said.get(counted);
    if (!known) said.set(counted, (known = new Map()));
    let says = known.get(at(device, stay));
    if (!says) known.set(at(device, stay), (says = speakersFor(device, stay, counted)));
    return says;
  };
  const speakersFor = (device: string, stay: number, counted: readonly OutStatement[]): { outs: OutStatement[]; every: boolean } => {
    const all = counted.filter((x) => x.device === device && x.gen === stay);
    let outs = all.filter((x) => by(x) !== device);
    if (outs.length === 0) return { outs: all, every: false };
    // One this device knows without the removed one's word goes before one that only the removed device brought in.
    const own = outs.filter((x) => reachWithout(device).speaks(x));
    if (own.length > 0) outs = own;
    // A remover the others didn't know, though it names them, was brought in behind their backs: it says nothing.
    const kept = outs.filter((r) => !outs.some((q) => by(q) !== by(r) && !q.known.includes(by(r)) && r.known.includes(by(q))));
    return { outs: kept, every: kept.some((r) => kept.some((q) => by(q) !== by(r) && !q.known.includes(by(r)))) };
  };
  /** Whether a statement of one that is out still counts: who speaks for it keeps this very one. */
  const kept = (s: Signed, counted: readonly OutStatement[]): boolean => {
    const says = speakFor(by(s), s.stay, counted);
    const keeps = (x: OutStatement): boolean => x.keeps.includes(idOf(s));
    return says.every ? says.outs.length > 0 && says.outs.every(keeps) : says.outs.some(keeps);
  };
  const outsAbout = (counted: readonly OutStatement[]): Map<string, OutStatement[]> => {
    const m = new Map<string, OutStatement[]>();
    for (const x of counted) m.set(x.device, [...(m.get(x.device) ?? []), x]);
    return m;
  };

  /** The ins that live, taking `counted` as the outs that count, and the stays they hold. */
  const living = (counted: readonly OutStatement[]): Stays & { ins: Set<InStatement>; good(s: Signed): boolean } => {
    const about = outsAbout(counted);
    const standing = ins.filter((s) => (about.get(s.device.id) ?? []).every((x) => s.after.includes(idOf(x))));
    const nodes = new Set<string>();
    const cores = new Set<string>();
    const lives = new Set<InStatement>();
    const good = (s: Signed): boolean => roots.has(by(s)) || cores.has(at(by(s), s.stay));
    for (let grew = true; grew;) {
      grew = false;
      for (const s of standing) {
        if (lives.has(s) || !(good(s) || kept(s, counted))) continue;
        lives.add(s);
        nodes.add(at(s.device.id, s.gen));
        if (s.device.runsCore) cores.add(at(s.device.id, s.gen));
        grew = true;
      }
    }
    return { nodes, cores, ins: lives, good };
  };

  /** Which outs count, taking `counted` as the ones that do. */
  const next = (counted: readonly OutStatement[]): OutStatement[] => {
    const live = living(counted);
    return candidates.filter((x) => {
      const who = by(x);
      // It leaves by itself: its own word is enough while nobody removed it.
      if (who === x.device) return !counted.some((r) => r.device === who && r.gen === x.stay && by(r) !== who);
      return live.good(x) || kept(x, counted);
    });
  };
  const keyOf = (l: readonly OutStatement[]): string => l.map((x) => x.sig).sort().join("|");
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
      const settled = all.filter((x) => turns.every((t) => t.includes(x)));
      const open = all.filter((x) => !settled.includes(x));
      const mutual = open.filter((x) => open.some((p) => p.device === by(x) && by(p) === x.device));
      counted = [...settled, ...(mutual.length > 0 ? mutual : open)];
      break;
    }
    seen.push({ key, outs: n });
    counted = n;
  }

  const live = living(counted);
  const same = (set.same ?? []).filter((s) => everyone.speaks(s) && (live.good(s) || kept(s, counted)));
  // One of a phone's keys out, all of them out, in the stays they were said to be one in; and its second app goes with its first.
  const out = new Set(counted.map((x) => x.device));
  const ended = new Set<string>();
  const here = (id: string): boolean => [...live.ins].some((s) => s.device.id === id && !ended.has(at(id, s.gen)));
  for (let grew = true; grew;) {
    grew = false;
    const end = (id: string, gen: number): void => { if (live.nodes.has(at(id, gen)) && !ended.has(at(id, gen))) { ended.add(at(id, gen)); out.add(id); grew = true; } };
    for (const s of same) {
      if (s.phones.some((p) => out.has(p.device) && (ended.has(at(p.device, p.gen)) || !live.nodes.has(at(p.device, p.gen))))) for (const p of s.phones) end(p.device, p.gen);
    }
    for (const s of live.ins) if (s.device.phoneParent !== undefined && out.has(s.device.phoneParent) && !here(s.device.phoneParent)) end(s.device.id, s.gen);
  }
  const from = new Map<string, InStatement>();
  for (const s of live.ins) {
    if (s.device.id === self || ended.has(at(s.device.id, s.gen))) continue;
    // Its signer is a member, or it is one a removed signer rightly brought in: the member's word names the device.
    const had = from.get(s.device.id);
    if (had === undefined) { from.set(s.device.id, s); continue; }
    const [own, hadOwn] = [live.good(s), live.good(had)];
    if (own !== hadOwn ? own : s.rev !== had.rev ? s.rev > had.rev : s.sig < had.sig) from.set(s.device.id, s);
  }
  const gone = new Set([...out].filter((id) => !from.has(id)));
  const phones: string[][] = [];
  for (const s of same) {
    const now = s.phones.filter((p) => from.get(p.device)?.gen === p.gen && from.get(p.device)?.device.kind === "phone").map((p) => p.device);
    if (now.length < 2) continue;
    const joined = phones.filter((row) => row.some((id) => now.includes(id)));
    for (const row of joined) phones.splice(phones.indexOf(row), 1);
    phones.push([...new Set([...now, ...joined.flat()])].sort());
  }
  phones.sort((a, b) => (a[0]! < b[0]! ? -1 : 1));
  const after = new Set(o.after ?? []);
  const selfOut = counted.some((x) => x.device === self && !after.has(idOf(x))) && ![...live.ins].some((s) => s.device.id === self);
  return {
    members: new Map([...from].map(([id, s]) => [id, s.device])), from, selfOut, outs: counted, gone,
    stays: new Map([...from].map(([id, s]) => [id, s.gen])), phones,
    counts: new Set([...live.ins, ...counted, ...same].map(idOf)),
  };
}

/** The outs about a device that a set holds, by id: what a pairing with it comes after. */
export const outsOf = (set: GroupSet, device: string): string[] => set.outs.filter((x) => x.device === device).map(idOf);
