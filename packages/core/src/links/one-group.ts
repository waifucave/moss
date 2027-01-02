// The person's devices as ONE group, kept on this computer (spec §8.1, "One group"): the signed statements about who
// belongs (devices/belong.ts reads them), passed between the computers over their links, and the device registry kept to
// what they say. The registry stays the one place that says who gets in: this file only adds to it and revokes in it.
//
// * **A pairing** the person confirmed makes each of the two computers sign for the other (`paired`), and a computer
//   sign for a phone. The rest follows by itself: every member hears the statements, checks them, and has the device.
//   Two groups that pair are one the same way, with no card for each hop.
// * **Members that are off** get the whole set with the first link that comes up. Every link that comes up carries it.
// * **Out.** A removal (`remove`) and a leaving (`leave`) are one signed statement each. A member that hears it cuts the
//   device. The one that is out hears it over its link, or at a member's door when it dials (transport.ts), and is alone
//   then: it keeps no other device. One that left tells a member that hasn't heard, at its own door.
// * **Pairings from before** are signed for at the first start (a phone's), or once the computer's hello names the
//   group (`LINK_FEATURE_ONE_GROUP`). An older MOSS is sent nothing of this and stays with the devices it knows.
// * **Where each one is reached** goes along (`where`), so two computers that never paired find each other. It is a
//   hint for a dial, which proves the key. Once linked they make a pair credential of their own (`link.pair.make`), so
//   the handshake serves them as it serves a pair made by a code.
import type { Clock } from "../contracts/clock";
import { ContractError, Listeners, type Unsubscribe } from "../contracts/common";
import type { DeviceRecord } from "../contracts/device-registry";
import type { LinkTransport } from "../contracts/link-transport";
import type { SecretStore } from "../contracts/secret-store";
import { type BelongRecord, belongRecordOf, deviceIdOf, freshStay, type GroupReading, type GroupSet, MAX_GEN, MAX_SAME, MAX_STATEMENTS, mergeSets, outsOf, type OutStatement, readGroup, readOut, signIn, signOut, signSame, statementId, tidy } from "../devices/belong";
import { type BelongState, type FileDeviceRegistry, leftBehindOf, type Seen, type Whereabouts } from "../devices/registry";
import { fromBase64Url, randomBytes, toBase64, toBase64Url } from "../identity/bytes";
import type { DeviceKey } from "../identity/device-key";
import { isStrictEd25519Point } from "../identity/ed25519-strict";
import { ed25519FromSecret, generateEd25519, verifyEd25519 } from "../identity/keys";
import { derivePairId } from "../identity/sas";
import { type HandshakeClient, pairKeyRef, pairSecretRef, pairStatement, STATEMENT_FRESH_MS } from "./handshake";
import { parseAddress } from "./known-addresses";
import type { DialTarget } from "./wire";

/** The hello feature of a computer that keeps its devices as one group. */
export const LINK_FEATURE_ONE_GROUP = "one-group-1";

export const ONE_GROUP_LINK = {
  /** request `{ins, outs, where}` → `{ok}`: everything the sender holds about who belongs. */
  tell: "link.devices.group",
  /** request `{secret, key, t}` → `{key, sig}`: a pair credential for two members that never paired by a code. */
  pairMake: "link.pair.make",
  /** request `{pair, sig, t}` → `{ok}`: the asker's half, so each side holds the whole registration. */
  pairMade: "link.pair.made",
} as const;

/** How long a leaving device waits for each member that is on to say it heard. */
const TELL_BEFORE_LEAVING_MS = 3_000;
const MAX_DIRECT = 8;

export interface OneGroupOptions {
  registry: FileDeviceRegistry;
  key: DeviceKey;
  store: Pick<SecretStore, "get" | "set" | "delete">;
  transport: Pick<LinkTransport, "connect" | "handle" | "links" | "watch">;
  clock: Pick<Clock, "now">;
  handshake?: HandshakeClient;
  /** Whether this computer is signed in: an account's devices find each other through it and make no pairs. */
  signedIn?(): Promise<boolean> | boolean;
  /** Whether the person's account says that `id` was removed (devices/removed-ids.ts): out here whoever still has it, and told to the others. */
  removedOnAccount?(id: string): boolean;
  /** This device has nobody and nothing to lose, and one it comes to pair with says that its key was removed there: it gets a new key, and keeps all it has. */
  onKeyRefused?(): void;
  /** Where this computer is reached now. */
  whereNow(): Omit<DialTarget, "key">;
  /** Every address this computer kept for a device, newest first. */
  known?(id: string): readonly string[];
  /** A device the group took out: what is left of its pair at the handshake ends. */
  onOut?(ids: readonly string[]): void;
  /** This device is out: it left (`left`), or was removed. `had` are the computers it was with. */
  onAlone?(how: "left" | "removed", had: readonly string[]): Promise<void> | void;
  log?(line: string): void;
}

export class OneGroup {
  readonly #o: OneGroupOptions;
  readonly #offs: Unsubscribe[] = [];
  readonly #changed = new Listeners<void>();
  #chain: Promise<unknown> = Promise.resolve();
  /** The last thing each member sent of which something was left out (`#keep`). */
  readonly #leftOver = new Map<string, unknown>();
  #closed = false;
  #removed = false;
  /** All pairings that bring this computer back start the same stay, even while the first is being saved. */
  #returningStay: number | undefined;
  /** What each member was last sent, so a set that says nothing new isn't sent again on the same link. */
  readonly #told = new Map<string, string>();
  /** Members whose door turned this device away though it belongs, and what was tried there. */
  readonly #refusedAt = new Map<string, "show" | "shown">();
  readonly #making = new Set<string>();
  #reading: GroupReading | undefined;

  constructor(o: OneGroupOptions) {
    this.#o = o;
    const t = o.transport;
    this.#offs.push(t.handle(ONE_GROUP_LINK.tell, async (raw, from) => {
      this.#mustBeComputer(from);
      // Answered as soon as it is written down: what follows may cut this very link (the sender leaves).
      const news = this.#keep(raw, true, from);
      const act = (): void => { if (news) void this.#serial(() => this.#act(from)).catch((e: unknown) => this.#log(`after ${from}'s word: ${errText(e)}`)); };
      // A device it takes out is out here at once; its answer goes once the drive holds its word. One that says it leaves itself is answered first.
      const leaves = news && this.isOut(from);
      if (!leaves) act();
      try { await this.#o.registry.kept(); } finally { if (leaves) act(); }
      return { ok: true };
    }));
    this.#offs.push(t.handle(ONE_GROUP_LINK.pairMake, (raw, from) => this.#pairAsked(raw, from)));
    this.#offs.push(t.handle(ONE_GROUP_LINK.pairMade, (raw, from) => this.#pairMade(raw, from)));
    const up = new Set<string>();
    const linked = (peer: string, features: readonly string[]): void => {
      if (!features.includes(LINK_FEATURE_ONE_GROUP) || !this.#isComputer(peer)) return;
      up.add(peer);
      this.#told.delete(peer);
      this.#refusedAt.delete(peer);
      void this.#serial(async () => {
        const s = this.#state();
        if (!s.aware.includes(peer)) {
          s.aware.push(peer);
          this.#save(s);
        }
        await this.#settle();
        this.#tell(peer);
      }).then(() => this.#makePair(peer)).catch((e: unknown) => this.#log(`an environment linked: ${errText(e)}`));
    };
    this.#offs.push(t.watch((v) => {
      // A phone is on or off here: the others hear when it was seen (once an hour: `#tell`).
      if (o.registry.get(v.peer)?.kind === "phone") void this.#serial(async () => this.tellAll()).catch(() => undefined);
      if (!v.up) up.delete(v.peer);
      else if (!up.has(v.peer)) linked(v.peer, v.features ?? []);
    }));
    for (const l of t.links()) if (l.up) linked(l.peer, l.features ?? []);
    // A rename of a phone (its name is what its record says) or of anything the group holds goes to the others.
    this.#offs.push(o.registry.watch((c) => {
      if (c.type === "changed" && !c.device.runsCore && c.device.id !== o.key.id) void this.#serial(() => this.#renamed(c.device)).catch(() => undefined);
    }));
    void this.#serial(() => this.#settle()).catch((e: unknown) => this.#log(`at the start: ${errText(e)}`));
  }

  /** The devices that belong as the statements say (this one left out), with the record the group holds of each. */
  members(): BelongRecord[] {
    return [...this.#read().members.values()];
  }

  /** The devices that belong but were removed on this computer alone, before there was a group: they stay out here until the person adds
   *  them back. */
  removedHere(): BelongRecord[] {
    const cut = new Set(this.#state().cut);
    return this.members().filter((m) => this.#o.registry.get(m.id)?.revokedAt !== undefined && !cut.has(m.id) && this.#o.removedOnAccount?.(m.id) !== true);
  }

  /** The person adds back a device that was removed on this computer alone (and a phone's other app with it). */
  addBack(id: string): DeviceRecord {
    const m = this.removedHere().find((x) => x.id === id);
    if (!m) throw new ContractError("not_found", "that device isn't one of yours any more");
    const root = m.phoneParent ?? m.id;
    const family = this.removedHere().filter((x) => x.id === id || (m.kind === "phone" && (x.id === root || x.phoneParent === root)));
    let back: DeviceRecord | undefined;
    for (const x of family.sort(parentsFirst)) {
      const r = this.#o.registry.addFromGroup(x);
      if (x.id === id) back = r;
    }
    if (!back) throw new ContractError("refused", "that device can't be added back here: pair it again");
    this.#changed.emit();
    return back;
  }

  /** What a paired phone checks for itself: the statements as they are held here. */
  statements(): Required<GroupSet> {
    const s = this.#state();
    return { ins: s.ins, outs: s.outs, same: s.same ?? [] };
  }

  /** A phone said that both keys are its own (the caller checked its signature): from now on they are one device in every member's list,
   *  and go together. Both must be phones that belong now, of the same system and app. */
  samePhone(a: string, b: string): Promise<void> {
    return this.#serial(async () => {
      const s = this.#state();
      const r = this.#read(s);
      const [da, db] = [r.members.get(a), r.members.get(b)];
      const here = (id: string): boolean => { const d = this.#o.registry.get(id); return d !== undefined && d.revokedAt === undefined; };
      if (!da || !db || !here(a) || !here(b)) {
        if ([a, b].some((x) => !r.members.has(x) && r.gone.has(x)) || [a, b].some((x) => this.#o.registry.get(x)?.revokedAt !== undefined)) throw new ContractError("refused", "one of the two was removed");
        throw new ContractError("not_found", "this environment doesn't know both");
      }
      if (a === b || da.kind !== "phone" || db.kind !== "phone" || da.os !== db.os || da.app !== db.app) throw new ContractError("refused", "these two aren't one phone");
      if (r.phones.some((row) => row.includes(a) && row.includes(b))) return;
      if ((s.same?.length ?? 0) >= MAX_STATEMENTS) throw new ContractError("refused", "too many");
      (s.same ??= []).push(signSame(this.#o.key, s.stay, [a, b].map((device) => ({ device, gen: r.stays.get(device)! }))));
      this.#save(s);
      await this.#settle();
      this.tellAll();
      this.#changed.emit();
    });
  }

  /** A phone paired anew said with its key `old` that its key `now` stands in its place (the caller checked its signature): `old` is out for
   *  all, as when the person removes it, and the phone's other keys and its other app go on, one phone with `now`. Nobody comes in by it:
   *  `now` and each of those belong already. */
  replacesPhone(old: string, now: string): Promise<void> {
    return this.#serial(async () => {
      const s = this.#state();
      const r = this.#read(s);
      const [was, is] = [r.members.get(old), r.members.get(now)];
      if (was === undefined) {
        // Out already: nothing is left to do.
        if (r.gone.has(old) || this.#o.registry.get(old)?.revokedAt !== undefined) return;
        throw new ContractError("not_found", "this environment doesn't know that key");
      }
      const ofAccount = this.#ofAccount();
      if (old === now || is === undefined || was.kind !== "phone" || is.kind !== "phone" || was.os !== is.os || was.app !== is.app || ofAccount.has(old) || ofAccount.has(now)) throw new ContractError("refused", "these two aren't one phone");
      const keys = phoneKeys(r, old).filter((id) => id !== old);
      if (keys.length + 1 > MAX_SAME || s.ins.length + keys.length > MAX_STATEMENTS || s.outs.length >= MAX_STATEMENTS || (s.same?.length ?? 0) >= MAX_STATEMENTS) throw new ContractError("refused", "too many");
      // What is one phone with a key goes out with it, in the stays it was said in (`readGroup`): so each of those is given a new stay here,
      // the new key too where it was said to be one with the old one already.
      // (One that isn't keeps the stay it is in: with two of them, the members might each read another one, and not see one phone.)
      const goes = goesWith(r, old);
      const phones = keys.includes(now) ? [] : [{ device: now, gen: r.stays.get(now)! }];
      for (const id of keys) {
        if (!goes.has(id)) {
          phones.push({ device: id, gen: r.stays.get(id)! });
          continue;
        }
        const { phoneParent, ...record } = r.members.get(id)!;
        const gen = freshStay(), after = r.from.get(id)!.after;
        s.ins.push(signIn(this.#o.key, s.stay, phoneParent === undefined || phoneParent === old ? record : { ...record, phoneParent }, gen, 0, after));
        if (s.opened[id] !== undefined) s.opened[id] = { gen, after };
        phones.push({ device: id, gen });
      }
      if (phones.length > 1) (s.same ??= []).push(signSame(this.#o.key, s.stay, phones));
      const known = [...r.members.keys(), ...this.#o.registry.list().map((d) => d.id)].filter((x) => x !== old);
      const gens = new Set(s.ins.filter((i) => i.device.id === old && r.counts.has(statementId(i))).map((i) => i.gen));
      for (const gen of gens) s.outs.push(signOut(this.#o.key, s.stay, old, gen, known, []));
      this.#save(s);
      await this.#settle();
    });
  }

  /** Told when who belongs changed. */
  watch(fn: () => void): Unsubscribe {
    return this.#changed.add(fn);
  }

  /** Whether `id` is out, as this computer reads the statements: what another member's own steps rest on. */
  isOut(id: string): boolean {
    return this.#goneHere(id, this.#state(), this.#read());
  }

  /** Whether `id` was removed, here or by the group's word: it comes back with a new key only. Not one that left by itself, nor one this computer is no longer
   *  with because it was the one that went. */
  wasRemoved(id: string): boolean {
    const s = this.#state();
    if (this.#o.registry.get(id)?.revokedAt === undefined && !this.isOut(id)) return false;
    if (leftBehindOf(s, this.#o.key.id).includes(id)) return false;
    const about = s.outs.filter((o) => o.device === id);
    return about.length === 0 || about.some((o) => deviceIdOf(o.key) !== id);
  }

  /** The outs about `id` held here: what a removed device is shown when it comes to pair, to check for itself. */
  outsAbout(id: string): unknown[] {
    return this.#state().outs.filter((o) => o.device === id).slice(-64);
  }

  /** `host` says, as this device comes to pair with it, that this one was removed. Only a removal by one of this person's own devices counts as one, which the outs
   *  it shows prove here. With none of those it is another's word: a device that has no other of the person's and isn't signed in gets a new key for it and keeps
   *  all it has; any other is as it was. Whether it gets a new key. */
  async toldOut(host: string, outs: unknown): Promise<boolean> {
    if (await this.door.turnedAway(host, { outs })) return true;
    return this.#serial(async () => {
      const me = this.#o.key.id;
      const read = (Array.isArray(outs) ? outs : []).slice(0, 64).map(readOut).filter((o): o is OutStatement => o !== undefined && o.device === me);
      const s = this.#state();
      this.#take(s, { outs: read });
      if (this.#read(s).selfOut) {
        await this.#alone("removed", read);
        return true;
      }
      if (this.#o.registry.list().some((d) => d.id !== me) || (await this.#o.signedIn?.()) === true || this.#o.onKeyRefused === undefined) return false;
      this.#o.onKeyRefused();
      return true;
    });
  }

  /** The account named more removed devices (`removedOnAccount`): the ones the group still has go, and the others hear it from here. */
  accountSaid(): Promise<void> {
    return this.#serial(() => this.#settle());
  }

  /** Out, and not by outs a pairing here came after (one with an older MOSS, for which nothing is signed). */
  #goneHere(id: string, s: BelongState, r: GroupReading): boolean {
    if (!r.gone.has(id)) return false;
    const after = new Set(s.opened[id]?.after ?? []);
    const about = r.outs.filter((o) => o.device === id);
    return about.length === 0 || about.some((o) => !after.has(statementId(o)));
  }

  /** Whether other computers belong besides `peer` (a removal by one computer alone isn't one by the group). */
  hasOthers(peer: string): boolean {
    return this.members().some((m) => m.runsCore && m.id !== peer);
  }

  // ---- pairing (links/pairing.ts) ----

  /** What this device says of itself in a pairing: the stay it signs in, a new one when it is out, and every out about it that it holds,
   *  so the other one's word comes after them. */
  hello(): { stay: number; left?: unknown[] } {
    const s = this.#state();
    const left = outsAboutMe(s, this.#o.key.id);
    // Once a pairing has opened, the confirmed stay is on the drive too.
    const stay = s.parted && Object.keys(s.opened).length === 0 ? (this.#returningStay ??= freshStay()) : s.stay;
    return { stay, ...(left.length > 0 ? { left } : {}) };
  }

  /** The device pairing here shows the outs about itself: one a member signed is news here as from anybody, before it is looked up. */
  async heardLeft(device: string, left: unknown): Promise<void> {
    const outs = shownOuts(device, left);
    if (outs.length > 0) await this.#heard({ outs }, device);
  }

  /** The stay a pairing with `device` opens, and the outs it comes after: those it shows and those known here. `says`: the stay it names
   *  (a computer does); not taken when this computer knows it to be out and it doesn't, `named` then. */
  stayFor(device: string, says: unknown, left: unknown): { gen: number; after: string[]; named: boolean } {
    const s = this.#state();
    const shown = shownOuts(device, left).map(statementId);
    const here = outsOf(s, device);
    const after = [...new Set([...shown, ...here])].sort();
    const said = typeof says === "number" && Number.isSafeInteger(says) && says >= 0 && says <= MAX_GEN ? says : undefined;
    const knows = here.every((id) => shown.includes(id));
    if (said !== undefined && knows) return { gen: said, after, named: false };
    return { gen: after.length === 0 ? 0 : freshStay(), after, named: said !== undefined };
  }

  /** A pairing with `device` is being written down: the stay it opens is known before its record is there, so what ended its last one
   *  doesn't end this one. `mine`: the stay this device is in from now on. */
  opens(device: string, stay: { gen: number; after: string[] }, mine?: number): void {
    const s = this.#state();
    s.opened[device] = { gen: stay.gen, after: stay.after };
    s.mine = outsAboutMe(s, this.#o.key.id);
    if (mine !== undefined) s.stay = mine;
    this.#save(s);
  }

  /** The person confirmed a pairing with `device` (its record is in the registry, `opens` was called): this computer signs for it. */
  paired(device: string): Promise<void> {
    return this.#serial(async () => {
      // This device left, or that one was removed, while the pairing was still being written down: there is nothing to sign, and whom it left stays noted.
      const d = this.#o.registry.get(device);
      if (d === undefined || d.revokedAt !== undefined) return;
      const s = this.#state();
      s.cut = s.cut.filter((x) => x !== device);
      if (s.leftBehind !== undefined) s.leftBehind = s.leftBehind.filter((x) => x !== device);
      const returning = s.parted !== undefined;
      if (s.parted) {
        // With a device of its own again. What it signed as it left goes on being said, for a member that hasn't heard.
        s.outs.push(...s.parted.outs.filter((o) => !s.outs.some((x) => x.sig === o.sig)));
        s.cut = [...new Set([...s.cut, ...s.parted.from])].filter((x) => x !== device);
        delete s.parted;
      }
      this.#save(s);
      await this.#settle();
      // A link already up may have signed while parted. Now it can tell the other members too.
      if (returning) this.tellAll();
    });
  }

  // ---- out ----

  /** The person removed these devices here (a phone's two apps go together). Signed first; the caller then revokes them,
   *  which cuts their links at once, and `tellAll` passes it on. */
  signRemoved(ids: readonly string[]): void {
    const s = this.#state();
    const r = this.#read(s);
    const known = [...r.members.keys(), ...this.#o.registry.list().map((d) => d.id)].filter((x) => !ids.includes(x));
    for (const id of ids) {
      // Each stay it is known in by a statement that counts (two that paired with it before they were one group may each have named one).
      const gens = new Set(s.ins.filter((i) => i.device.id === id && r.counts.has(statementId(i))).map((i) => i.gen));
      if (gens.size === 0) gens.add(s.opened[id]?.gen ?? 0);
      const keeps = this.#signedBy(id, s, r);
      for (const gen of gens) s.outs.push(signOut(this.#o.key, s.stay, id, gen, known, keeps));
      if (!s.cut.includes(id)) s.cut.push(id);
      if (s.leftBehind !== undefined) s.leftBehind = s.leftBehind.filter((x) => x !== id);
      delete s.opened[id];
      delete s.where[id];
    }
    this.#save(s);
  }

  /** What the account says was removed and somebody of the group signed in is out by this computer's word too: a member that isn't signed in hears it over the
   *  links alone, and may not know the one it was removed on (which the account brought in here). Whether anything was signed. */
  #signForAccount(s: BelongState, r: GroupReading): boolean {
    const removed = this.#o.removedOnAccount, me = this.#o.key;
    if (removed === undefined) return false;
    const stays = new Map(s.ins.filter((i) => i.device.id !== me.id && removed(i.device.id)).map((i) => [`${i.device.id} ${i.gen}`, { id: i.device.id, gen: i.gen }]));
    for (const o of s.outs) if (o.key === me.publicKeyBase64) stays.delete(`${o.device} ${o.gen}`);
    if (stays.size === 0) return false;
    const gone = new Set([...stays.values()].map((x) => x.id));
    const known = [...r.members.keys(), ...this.#o.registry.list().map((d) => d.id)].filter((x) => !gone.has(x));
    for (const { id, gen } of stays.values()) s.outs.push(signOut(me, s.stay, id, gen, known, this.#signedBy(id, s, r)));
    s.cut = [...new Set([...s.cut, ...gone])];
    if (s.leftBehind !== undefined) s.leftBehind = s.leftBehind.filter((x) => !gone.has(x));
    for (const id of gone) {
      delete s.opened[id];
      delete s.where[id];
    }
    this.#save(s);
    return true;
  }

  /** What `id` signed that counts here: what a removal of it keeps. */
  #signedBy(id: string, s: GroupSet, r: GroupReading): string[] {
    return [...s.ins, ...s.outs, ...(s.same ?? [])].filter((x) => deviceIdOf(x.key) === id).map(statementId).filter((x) => r.counts.has(x));
  }

  /** Passes what changed on to every member that is on. */
  tellAll(except?: string): void {
    for (const l of this.#o.transport.links()) if (l.up && l.peer !== except && (l.features ?? []).includes(LINK_FEATURE_ONE_GROUP)) this.#tell(l.peer);
  }

  /** This device leaves: it is alone at once. The members that are on hear it first; the others when they link with one
   *  that did, or at this device's door. */
  leave(): Promise<void> {
    return this.#serial(async () => {
      const s = this.#state();
      const r = this.#read(s);
      const known = [...r.members.keys(), ...this.#o.registry.list().filter((d) => d.id !== this.#o.key.id).map((d) => d.id)];
      const out = signOut(this.#o.key, s.stay, this.#o.key.id, s.stay, known, this.#signedBy(this.#o.key.id, s, r));
      const message = { ins: s.ins, outs: [...s.outs, out], same: s.same ?? [], where: {} };
      const on = this.#o.transport.links().filter((l) => l.up && (l.features ?? []).includes(LINK_FEATURE_ONE_GROUP) && this.#isComputer(l.peer));
      await Promise.all(on.map(async (l) => {
        try {
          await (await this.#o.transport.connect(l.peer)).request(ONE_GROUP_LINK.tell, message, { timeoutMs: TELL_BEFORE_LEAVING_MS });
        } catch (e) {
          this.#log(`leaving: ${l.peer} didn't say it heard (${errText(e)}); it hears it at the door here`);
        }
      }));
      await this.#alone("left", [out]);
    });
  }

  // ---- the doors (transport.ts) ----

  /** What the transport asks at its door, and when another's turns this device away. */
  readonly door = {
    feature: LINK_FEATURE_ONE_GROUP,
    told: (peer: string): boolean => this.#o.registry.toldAtDoor(peer),
    atDoor: async (peer: string, shows: unknown): Promise<unknown> => {
      // (It is turned away already; why, it hears as the others do.)
      await this.#o.registry.kept().catch(() => undefined);
      const parted = this.#state().parted;
      if (parted) return { ins: [], outs: parted.outs };
      // What it shows is read like any member's, but for what it signed itself: a removed device's own word counts for
      // nothing. The rest may be news here (its removal was undone by one this computer hadn't heard).
      const m = shows as { ins?: unknown; outs?: unknown } | undefined;
      if (m && Array.isArray(m.ins) && Array.isArray(m.outs)) {
        const others = (l: unknown[]): unknown[] => l.filter((x) => {
          const key = (x as { key?: unknown } | null)?.key;
          return typeof key === "string" && deviceIdOf(key) !== peer;
        });
        const same = (m as { same?: unknown }).same;
        await this.#heard({ ins: others(m.ins), outs: others(m.outs), ...(Array.isArray(same) ? { same: others(same) } : {}) }, peer, false);
      }
      return { ins: [], outs: this.#read().outs.filter((o) => o.device === peer || o.device === this.#o.key.id) };
    },
    turnedAway: (peer: string, said: unknown): Promise<boolean> => this.#serial(async () => {
      const outs = ((said as { outs?: unknown } | null)?.outs);
      if (!Array.isArray(outs) || !this.#isComputer(peer)) return false;
      const s = this.#state();
      const read = outs.slice(0, 64).map(readOut).filter((o) => o !== undefined);
      this.#take(s, { outs: read });
      this.#save(s);
      const r = this.#read(s);
      const mine = new Set(s.mine.map(statementId));
      const about = read.filter((o) => o.device === this.#o.key.id && !mine.has(statementId(o)));
      // A refusal can be the first hello. Without a successful hello we haven't signed for the
      // other computer yet, so #take discarded its word. Check its own signed removal against
      // the direct pairing as we would on a link, without sharing or keeping a new membership.
      const paired = s.opened[peer];
      if (paired && !s.aware.includes(peer)) {
        const device = this.#o.registry.get(peer)!;
        const direct = about.filter((o) => o.stay === paired.gen && o.key === device.publicKey);
        const check = this.#state();
        if (direct.length > 0 && this.#signFor(check, device)) {
          this.#take(check, { outs: direct });
          if (this.#read(check).selfOut) {
            await this.#alone("removed", direct);
            return true;
          }
        }
      }
      // Out by the statements this device can follow itself; or signed by one it doesn't know yet, and handed to it by a
      // member it does know, about itself.
      const stranger = about.some((o) => !s.ins.some((i) => i.device.id === deviceIdOf(o.key)) && r.members.has(peer));
      if (r.selfOut || stranger) {
        await this.#alone("removed", about);
        return true;
      }
      await this.#settle();
      if (this.#isComputer(peer)) this.#refusedAt.set(peer, this.#refusedAt.get(peer) === "show" ? "shown" : "show");
      return false;
    }),
    shows: (peer: string): unknown => {
      if (this.#refusedAt.get(peer) !== "show") return undefined;
      const s = this.#state();
      return { ins: s.ins, outs: s.outs, same: s.same ?? [] };
    },
  };

  // ---- since when, and last seen ----

  /** Since when a device is one of the person's and when it was last seen, as far as any of the group knows. */
  seen(id: string): { since?: number; at?: number } {
    const { gen: _gen, ...seen } = this.#seenNow(this.#state())[id] ?? { gen: 0 };
    return seen;
  }

  /** What was heard, with what this computer knows itself: of the members alone, each in the stay it is in. */
  #seenNow(s: BelongState): Record<string, Seen> {
    const r = this.#read(s), all: Record<string, Seen> = {};
    for (const [id, gen] of r.stays) {
      const d = this.#o.registry.get(id), here = d !== undefined && d.revokedAt === undefined ? d : undefined, had = s.seen?.[id]?.gen === gen ? s.seen[id] : undefined;
      const own = here !== undefined && here.addedBy !== "group" && here.addedBy !== "account" ? here.addedAt : undefined;
      const since = [own, had?.since].filter((x) => x !== undefined), at = [here?.lastSeenAt, had?.at].filter((x) => x !== undefined);
      all[id] = { gen, ...(since.length === 0 ? {} : { since: Math.min(...since) }), ...(at.length === 0 ? {} : { at: Math.max(...at) }) };
    }
    return all;
  }

  // ---- where the others are ----

  /** Where a member is reached, as it said itself: for a dial with no address of its own to go on. */
  where(id: string): Omit<DialTarget, "key"> | undefined {
    const w = this.#state().where[id];
    return w ? { ...(w.relay === undefined ? {} : { relay: w.relay }), direct: [...w.direct] } : undefined;
  }

  /** This computer's addresses changed (or may have): said to the members when they did. */
  moved(): Promise<void> {
    return this.#serial(async () => {
      const s = this.#state();
      if (!this.#noteWhere(s)) return;
      this.#save(s);
      this.tellAll();
    });
  }

  close(): void {
    this.#closed = true;
    for (const off of this.#offs.splice(0)) off();
  }

  // ---- the set ----

  #state(): BelongState {
    return this.#o.registry.belong();
  }

  #save(s: BelongState): void {
    this.#reading = undefined;
    this.#o.registry.setBelong(s);
  }

  /** An account's devices are the account's, not the group's: their statements count here, and this computer signs for none of them. */
  #ofAccount(): Set<string> {
    return new Set(this.#o.registry.list().filter((d) => d.addedBy === "account" && !this.#o.registry.unsure(d.id)).map((d) => d.id));
  }

  #read(s?: BelongState): GroupReading {
    if (s === undefined && this.#reading) return this.#reading;
    const st = s ?? this.#state();
    const r = readGroup(st, this.#o.key.id, { also: this.#ofAccount(), after: st.mine.map(statementId) });
    if (s === undefined) this.#reading = r;
    return r;
  }

  /** Puts what `more` holds into the state, and drops what is signed by one nobody here leads to; whether anything was left out, and
   *  whether the set is another one now. */
  #take(s: BelongState, more: unknown): { news: boolean; left: boolean } {
    const was = digestOf(s);
    mergeSets(s, more);
    const left = tidy(s, this.#o.key.id, { also: this.#ofAccount(), after: s.mine.map(statementId) });
    return { news: digestOf(s) !== was, left };
  }

  /** Takes in what `from` sent and, when something was new, brings the registry to it and passes it on. */
  async #heard(raw: unknown, from: string, member = true): Promise<void> {
    if (this.#keep(raw, member, from)) await this.#serial(() => this.#act(from));
  }

  /** Writes down what `raw` says that is new, in one step; whether anything was. What nobody here leads to yet is tried again when
   *  something else was new: another member may have brought in the one that signed it. */
  #keep(raw: unknown, member = true, from?: string): boolean {
    if (this.#closed) return false;
    const s = this.#state();
    if (s.parted) {
      // Said by one it is pairing with this moment: read once the pairing is written down (`paired`).
      if (from !== undefined && member) this.#leftOver.set(from, raw);
      return false;
    }
    const took = this.#take(s, raw);
    if (from !== undefined && member) {
      if (took.left) this.#leftOver.set(from, raw);
      else this.#leftOver.delete(from);
    }
    let news = took.news;
    if (news) this.#again(s);
    if (member && mergeWhere(s.where, (raw as { where?: unknown } | null)?.where, this.#o.key.id)) news = true;
    // (Nothing is passed on for it: each member tells the others itself.)
    const seen = member ? mergeSeen(this.#seenNow(s), (raw as { seen?: unknown } | null)?.seen) : undefined;
    if (seen !== undefined) s.seen = seen;
    if (news || seen !== undefined) this.#save(s);
    return news;
  }

  /** Takes in what is left of what the members sent, as long as something of it is new; whether anything was. */
  #again(s: BelongState): boolean {
    let news = false;
    for (let again = true; again;) {
      again = false;
      for (const [peer, more] of [...this.#leftOver]) {
        const t = this.#take(s, more);
        if (!t.left) this.#leftOver.delete(peer);
        if (mergeWhere(s.where, (more as { where?: unknown } | null)?.where, this.#o.key.id)) news = true;
        if (t.news) again = news = true;
      }
    }
    return news;
  }

  async #act(from: string): Promise<void> {
    await this.#settle();
    // (It has what it just sent; one that couldn't take what it was told last is told now.)
    this.tellAll(this.#told.has(from) ? from : undefined);
  }

  /** Sign once for a confirmed direct pairing, in the stay it opened. */
  #signFor(s: BelongState, d: DeviceRecord): boolean {
    if (d.id === this.#o.key.id || d.kind === "browser" || d.addedBy === "group" || d.addedBy === "account" || d.addedBy === "self" || this.#o.registry.unsure(d.id)) return false;
    const { gen, after } = s.opened[d.id] ?? { gen: 0, after: [] };
    if (s.ins.some((i) => i.key === this.#o.key.publicKeyBase64 && i.device.id === d.id && i.gen === gen && after.every((x) => i.after.includes(x)))) return false;
    s.ins.push(signIn(this.#o.key, s.stay, belongRecordOf(d), gen, 0, after));
    return true;
  }

  /** Signs for the devices paired with here that nothing was signed for yet, and brings the registry to what the
   *  statements say. */
  async #settle(): Promise<void> {
    if (this.#closed || this.#removed) return;
    const reg = this.#o.registry;
    const me = this.#o.key.id;
    // The same account list is used at startup, on a late answer and at every refresh.
    if (this.#o.removedOnAccount?.(me)) return this.#alone("removed", []);
    const s = this.#state();
    let changed = this.#noteWhere(s);
    for (const d of reg.list()) {
      if (d.runsCore && !s.aware.includes(d.id)) continue;
      if (this.#signFor(s, d)) changed = true;
    }
    // What a member said before this computer had signed for it is read now.
    if (!s.parted && this.#again(s)) changed = true;
    if (changed) this.#save(s);
    let r = this.#read(s);
    if (!r.selfOut && this.#signForAccount(s, r)) {
      changed = true;
      r = this.#read(s);
    }
    if (r.selfOut) {
      await this.#alone("removed", r.outs.filter((o) => o.device === me));
      return;
    }
    // One step here, whatever the drive takes (a pairing may come meanwhile): what it still has to hold is waited for at the end.
    const kept: Promise<void>[] = [];
    // Out first, so a device that takes a name another one had finds it free.
    const out: string[] = [];
    for (const d of reg.list()) {
      if (d.id === me || d.addedBy === "account" || r.members.has(d.id)) continue;
      if (this.#goneHere(d.id, s, r) || d.addedBy === "group") out.push(d.id);
    }
    if (out.length > 0) {
      const cut = this.#state();
      cut.cut = [...new Set([...cut.cut, ...out])];
      if (cut.leftBehind !== undefined) cut.leftBehind = cut.leftBehind.filter((x) => !out.includes(x));
      for (const id of out) delete cut.opened[id];
      this.#save(cut);
      for (const id of out) if (reg.get(id)?.revokedAt === undefined) kept.push(reg.revokeAlone(id, "removed from your devices"));
      this.#o.onOut?.(out);
      this.#log(`${out.length} device(s) removed from the group were removed here`);
    }
    const cut = new Set(this.#state().cut);
    let added = 0;
    for (const m of [...r.members.values()].sort(parentsFirst)) {
      const had = reg.get(m.id);
      if (had !== undefined && had.revokedAt !== undefined && !cut.has(m.id)) continue;
      if (had === undefined || had.revokedAt !== undefined) {
        if (reg.addFromGroup(m)) added++;
        this.#refusedAt.delete(m.id);
        if (cut.has(m.id)) {
          const back = this.#state();
          back.cut = back.cut.filter((x) => x !== m.id);
          this.#save(back);
        }
      } else if (!had.runsCore && had.name !== m.name) kept.push(reg.rename(m.id, m.name).catch(() => undefined));
    }
    reg.setPhoneRows(r.phones);
    if (added > 0) this.#log(`${added} device(s) of the group were added here`);
    if (changed || out.length > 0 || added > 0) {
      this.tellAll();
      this.#changed.emit();
    }
    await Promise.all(kept);
  }

  /** This device is out: it keeps no other device of the group, and tells a member that dials in and hasn't heard. */
  async #alone(how: "left" | "removed", outs: GroupSet["outs"]): Promise<void> {
    if (this.#removed) return;
    const reg = this.#o.registry;
    const gone = reg.list().filter((d) => d.id !== this.#o.key.id && d.addedBy !== "account");
    const computers = gone.filter((d) => d.runsCore).map((d) => d.id);
    const s = this.#state();
    this.#leftOver.clear();
    this.#returningStay = undefined;
    this.#save({ ins: [], outs: [], stay: s.stay, mine: unique([...outsAboutMe(s, this.#o.key.id), ...outs]), opened: {}, cut: [], aware: [], where: {}, leftBehind: [...new Set([...leftBehindOf(s, this.#o.key.id), ...gone.map((d) => d.id)])].slice(-1024), parted: { outs, from: [...new Set([...s.cut, ...(s.parted?.from ?? []), ...gone.map((d) => d.id)])] } });
    this.#told.clear();
    this.#refusedAt.clear();
    const kept = reg.partFrom(gone.map((d) => d.id));
    kept.catch(() => undefined); // (waited for below)
    reg.setPhoneRows([]);
    this.#log(how === "left" ? "this environment left the person's devices" : "this environment was removed from the person's devices");
    await this.#o.onAlone?.(how, computers);
    if (how === "removed") this.#removed = true;
    this.#changed.emit();
    await kept;
  }

  /** A device's new name here (a phone's): signed again with it, when the group knows it by another. */
  async #renamed(d: DeviceRecord): Promise<void> {
    const s = this.#state();
    const m = this.#read(s).members.get(d.id);
    if (!m || m.name === d.name || d.revokedAt !== undefined) return;
    const now = this.#read(s).from.get(d.id)!;
    const rev = Math.min(MAX_GEN, Math.max(...s.ins.filter((i) => i.device.id === d.id && i.gen === now.gen).map((i) => i.rev)) + 1);
    s.ins.push(signIn(this.#o.key, s.stay, { ...m, name: d.name }, now.gen, rev, now.after));
    this.#save(s);
    this.tellAll();
  }

  #noteWhere(s: BelongState): boolean {
    const now = this.#o.whereNow();
    const direct = [...new Set([...(now.lan ?? []), ...(now.direct ?? [])])].slice(0, MAX_DIRECT);
    if (now.relay === undefined && direct.length === 0) return false;
    const had = s.where[this.#o.key.id];
    if (had && had.relay === now.relay && had.direct.length === direct.length && had.direct.every((a) => direct.includes(a))) return false;
    s.where[this.#o.key.id] = { ...(now.relay === undefined ? {} : { relay: now.relay }), direct, n: Math.max(this.#o.clock.now(), (had?.n ?? 0) + 1) };
    return true;
  }

  /** A handoff can lose the last membership announcement without a down
   *  event. Send the current set, never replay a pair request. */
  replaced(peer: string): void {
    this.#told.delete(peer);
    this.#tell(peer);
  }

  /** Sends a member everything this computer holds, unless it was sent just that on this link. */
  #tell(peer: string): void {
    if (this.#closed || !this.#isComputer(peer)) return;
    const s = this.#state();
    if (s.parted) return;
    const seen = this.#seenNow(s);
    // (When one was seen is news once an hour.)
    const digest = JSON.stringify([digestOf(s), Object.entries(s.where).map(([id, w]) => [id, w.n]), Object.entries(seen).map(([id, x]) => [id, x.since, Math.floor((x.at ?? 0) / 3_600_000)]).sort()]);
    if (this.#told.get(peer) === digest) return;
    this.#told.set(peer, digest);
    // Once the drive holds it; what it refuses is said all the same (signed as it is, it is true, and the others then have it for this one).
    void this.#o.registry.kept().catch(() => undefined).then(() => this.#o.transport.connect(peer))
      .then((l) => l.request(ONE_GROUP_LINK.tell, { ins: s.ins, outs: s.outs, same: s.same ?? [], where: s.where, seen }))
      .catch((e: unknown) => {
        if (this.#told.get(peer) === digest) this.#told.delete(peer);
        this.#log(`telling ${peer} who belongs: ${errText(e)}`);
      });
  }

  // ---- a pair credential for two members that never paired by a code ----

  async #makePair(peer: string): Promise<void> {
    const reg = this.#o.registry;
    const hs = this.#o.handshake;
    // One side asks: the lower id.
    if (!hs || this.#closed || this.#o.key.id > peer || reg.pairWith(peer) || this.#making.has(peer) || reg.get(peer)?.addedBy !== "group") return;
    if ((await this.#o.signedIn?.()) === true) return;
    this.#making.add(peer);
    try {
      const own = generateEd25519();
      const secret = randomBytes(32);
      const mine = toBase64Url(own.publicKey);
      const t = hs.now();
      const link = await this.#o.transport.connect(peer);
      const r = await link.request<{ key?: unknown; sig?: unknown }>(ONE_GROUP_LINK.pairMake, { secret: toBase64(secret), key: mine, t });
      const pairId = toBase64Url(derivePairId(secret));
      const theirs = typeof r?.key === "string" ? fromBase64Url(r.key) : null;
      const sig = typeof r?.sig === "string" ? fromBase64Url(r.sig) : null;
      if (!theirs || !isStrictEd25519Point(theirs) || !sig || !verifyEd25519(theirs, pairStatement(pairId, [mine, r.key as string], t), sig)) throw new ContractError("invalid", "a bad answer to a pair");
      const keys: [string, string] = [mine, r.key as string];
      const sigs: [string, string] = [toBase64Url(own.sign(pairStatement(pairId, keys, t))), r.sig as string];
      await this.#o.store.set(pairKeyRef(pairId), own.seed(), { synced: false });
      await this.#o.store.set(pairSecretRef(pairId), toBase64(secret), { synced: false });
      if (!this.#isComputer(peer) || reg.pairWith(peer)) return;
      reg.addPair({ pairId, peer, ownKey: mine, peerKey: keys[1], registration: { t, keys, sigs } });
      await reg.kept();
      await link.request(ONE_GROUP_LINK.pairMade, { pair: pairId, sig: sigs[0], t });
      await this.#register(pairId);
    } finally {
      this.#making.delete(peer);
    }
  }

  async #pairAsked(raw: unknown, from: string): Promise<{ key: string; sig: string }> {
    this.#mustBeComputer(from);
    const reg = this.#o.registry;
    const p = raw as { secret?: unknown; key?: unknown; t?: unknown } | undefined;
    const secret = typeof p?.secret === "string" ? Buffer.from(p.secret, "base64") : undefined;
    const theirs = typeof p?.key === "string" ? fromBase64Url(p.key) : null;
    if (!secret || secret.length !== 32 || !theirs || !isStrictEd25519Point(theirs) || typeof p?.t !== "number") throw new ContractError("invalid", "link.pair.make takes a secret, a key and t");
    const had = reg.pairWith(from);
    // One that was never finished (the other side has none, or it wouldn't ask) makes room for this one.
    if (had && had.registration) throw new ContractError("conflict", "these two have a pair already");
    if (had) reg.dropPair(had.pairId);
    if (Math.abs(p.t - (this.#o.handshake?.now() ?? this.#o.clock.now())) > STATEMENT_FRESH_MS) throw new ContractError("invalid", "t is out of the service's window");
    const own = generateEd25519();
    const mine = toBase64Url(own.publicKey);
    const pairId = toBase64Url(derivePairId(new Uint8Array(secret)));
    const keys: [string, string] = [p.key as string, mine];
    await this.#o.store.set(pairKeyRef(pairId), own.seed(), { synced: false });
    await this.#o.store.set(pairSecretRef(pairId), toBase64(new Uint8Array(secret)), { synced: false });
    if (reg.pairWith(from)) throw new ContractError("conflict", "these two have a pair already");
    reg.addPair({ pairId, peer: from, ownKey: mine, peerKey: keys[0] });
    await reg.kept();
    return { key: mine, sig: toBase64Url(own.sign(pairStatement(pairId, keys, p.t))) };
  }

  async #pairMade(raw: unknown, from: string): Promise<{ ok: boolean }> {
    this.#mustBeComputer(from);
    const reg = this.#o.registry;
    const p = raw as { pair?: unknown; sig?: unknown; t?: unknown } | undefined;
    const pr = reg.pairWith(from);
    const sig = typeof p?.sig === "string" ? fromBase64Url(p.sig) : null;
    const theirs = pr ? fromBase64Url(pr.peerKey) : null;
    if (typeof p?.pair !== "string" || pr?.pairId !== p.pair || typeof p.t !== "number" || !sig || !theirs) throw new ContractError("refused", "no such pair with this device");
    const keys: [string, string] = [pr.peerKey, pr.ownKey];
    if (!verifyEd25519(theirs, pairStatement(pr.pairId, keys, p.t), sig)) throw new ContractError("invalid", "the pair isn't signed by the one that asks");
    const stored = await this.#o.store.get(pairKeyRef(pr.pairId));
    if (!stored) throw new ContractError("not_found", "the pair's key is gone");
    const own = toBase64Url(ed25519FromSecret(stored.value).sign(pairStatement(pr.pairId, keys, p.t)));
    reg.setPairRegistration(pr.pairId, { t: p.t, keys, sigs: [p.sig as string, own] });
    await reg.kept();
    void this.#register(pr.pairId).catch(() => undefined);
    return { ok: true };
  }

  /** Tells the handshake of a pair both have signed; one it doesn't take now is sent again with the others (`retryRegistrations`). */
  async #register(pairId: string): Promise<void> {
    const reg = this.#o.registry;
    const pr = reg.pairs().find((x) => x.pairId === pairId);
    if (!this.#o.handshake || !pr?.registration) return;
    const { t, keys, sigs } = pr.registration;
    try {
      await this.#o.handshake.registerPair({ pair: pairId, keys, t, sigs });
    } catch {
      return;
    }
    if (reg.pairWith(pr.peer)?.pairId !== pairId) return;
    reg.markPairRegistered(pairId);
    this.#changed.emit();
  }

  /** On the links' timer: what a member that is on still lacks (its pair, or an earlier word that didn't arrive). */
  async refresh(): Promise<void> {
    await this.moved();
    this.tellAll();
    for (const l of this.#o.transport.links()) if (l.up && (l.features ?? []).includes(LINK_FEATURE_ONE_GROUP)) await this.#makePair(l.peer).catch(() => undefined);
  }

  // ---- helpers ----

  #isComputer(id: string): boolean {
    const d = this.#o.registry.get(id);
    return d !== undefined && d.revokedAt === undefined && d.runsCore && id !== this.#o.key.id;
  }

  #mustBeComputer(id: string): void {
    if (!this.#isComputer(id)) throw new ContractError("refused", "only one of the person's environments speaks for their devices");
  }

  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#chain.then(fn, fn);
    this.#chain = next.catch(() => undefined);
    return next;
  }

  #log(line: string): void {
    this.#o.log?.(`[devices] ${line}`);
  }
}

/** Which statements a set holds. */
const digestOf = (s: GroupSet): string => JSON.stringify([s.ins, s.outs, s.same ?? []].map((l) => l.map((x) => x.sig).sort()));
const unique = (l: readonly OutStatement[]): OutStatement[] => l.filter((o, n) => l.findIndex((x) => x.sig === o.sig) === n).slice(-64);
/** Every out about this device it holds: from before its last pairing, and since. */
const outsAboutMe = (s: BelongState, me: string): OutStatement[] => unique([...s.mine, ...(s.parted?.outs ?? []), ...s.outs.filter((o) => o.device === me)]);
/** The outs about itself a device shows in a pairing, each checked for its form and signature: whoever signed one, it was there before. */
const shownOuts = (device: string, left: unknown): OutStatement[] =>
  (Array.isArray(left) ? left.slice(0, 64) : []).map(readOut).filter((o): o is OutStatement => o !== undefined && o.device === device);

/** A phone's first app before its second. */
const parentsFirst = (a: BelongRecord, b: BelongRecord): number => (a.phoneParent === undefined ? 0 : 1) - (b.phoneParent === undefined ? 0 : 1);

/** `mine` with what another says of the same stays; undefined when nothing of it is new. */
function mergeSeen(mine: Record<string, Seen>, more: unknown): Record<string, Seen> | undefined {
  if (typeof more !== "object" || more === null) return undefined;
  const time = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
  let changed = false;
  for (const [id, had] of Object.entries(mine)) {
    const x = Object.hasOwn(more, id) ? (more as Record<string, Partial<Seen> | null>)[id] : undefined;
    if (typeof x !== "object" || x === null || x.gen !== had.gen) continue;
    if (time(x.since) && (had.since === undefined || x.since < had.since)) { had.since = x.since; changed = true; }
    if (time(x.at) && (had.at === undefined || x.at > had.at)) { had.at = x.at; changed = true; }
  }
  return changed ? mine : undefined;
}

/** Every key of the phone `id` is of: its two apps, and what it said is its own too. */
function phoneKeys(r: GroupReading, id: string): string[] {
  const all = new Set([id]);
  for (let grew = true; grew;) {
    const before = all.size;
    for (const m of r.members.values()) if (m.phoneParent !== undefined && r.members.has(m.phoneParent) && (all.has(m.id) || all.has(m.phoneParent))) all.add(m.id).add(m.phoneParent);
    for (const row of r.phones) if (row.some((x) => all.has(x))) for (const x of row) all.add(x);
    grew = all.size > before;
  }
  return [...all].sort();
}

/** The phone's keys whose stay ends when `id` goes out, as the statements are read (`readGroup`): what was said to be one phone with it, and the second app
 *  it let in. (The second app of any other key stays: that key goes on.) */
function goesWith(r: GroupReading, id: string): Set<string> {
  const all = new Set([id]);
  for (const m of r.members.values()) if (m.phoneParent === id) all.add(m.id);
  // (Two rows have no key in common.)
  for (const row of r.phones) if (row.some((x) => all.has(x))) for (const x of row) all.add(x);
  return all;
}

/** Takes the newer word of each computer on where it is reached. */
function mergeWhere(into: Record<string, Whereabouts>, more: unknown, self: string): boolean {
  if (typeof more !== "object" || more === null || Array.isArray(more)) return false;
  let changed = false;
  for (const [id, v] of Object.entries(more as Record<string, unknown>).slice(0, 64)) {
    const w = v as Partial<Whereabouts> | null;
    if (id === self || !/^[a-z0-9]{16,64}$/.test(id) || typeof w !== "object" || w === null || typeof w.n !== "number" || !Number.isSafeInteger(w.n) || !Array.isArray(w.direct)) continue;
    if ((into[id]?.n ?? 0) >= w.n) continue;
    const relay = typeof w.relay === "string" && w.relay.length <= 2048 && /^https?:\/\//.test(w.relay) ? w.relay : undefined;
    into[id] = { ...(relay === undefined ? {} : { relay }), direct: w.direct.map(parseAddress).filter((a): a is string => a !== undefined).slice(0, MAX_DIRECT), n: w.n };
    changed = true;
  }
  return changed;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

