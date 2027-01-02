// The group of the user's account-less devices at the handshake (spec §6.4: one group record holds their lease), kept
// by each of its computers (H-M2: ruling R18, lane I's "Group recovery" proposal adopted, H-M1's review):
//
// * **Keys.** Members tell each other their group keys over the link (`link.group.info`), so the lease's holder, a
//   member key, maps to a device on every member, not only on the one that admitted it.
// * **Merging (R18).** Two groups merge only inside a pairing the user confirmed: both group ids are in the transcript
//   whose words they checked, and the host's group survives (links/pairing.ts). The joiner takes its key along (the
//   service moves it out of the old group), and then invites its old group's computers (`link.group.invite`). Each
//   asks its user with a card before it follows, and invites the computers it checked on that card, hop by hop. A vote
//   never carries across groups: a mover votes at once only if the host group's quorum admitted it (a one-voter host
//   group is one), else after 7 days. A computer never moves on what a peer says of its group alone, and never goes
//   back on its own to a group it left.
// * **Voters and the quorum (proposal 1, 2).** The keeper reads from the service who votes and from when. Removing
//   another member takes a quorum of voters: this computer asks the other voters over the link
//   (`link.group.cosign`), and each one asks its user with a card first. A computer never co-signs on its own.
// * **Recovery (proposal 5).** A computer the service no longer names, though it never left, was removed by another
//   member; a computer whose revoke can't reach a quorum leaves on its own. Either founds a new group and, after a
//   card that names each computer it would invite, invites the ones the user checked. Each asks its user in turn.
// * **Fresh signatures.** A pair registration or group request the service never took, whose statements are past the
//   service's 10-minute window, is signed again. The peer's half comes over the link (`link.pair.resign`,
//   `link.group.admit`).
//
// **The person's devices are one group** (links/one-group.ts): who belongs is what the devices signed among themselves, and
// this record at the service only serves the lease. So between two members of that group nothing here asks the person:
// * a member follows another into its record, and agrees to the removal of a device it holds to be out itself, without a card;
// * members that find themselves on different records come together on one (`#together`), also those that were off;
// * where the service's votes don't reach for a removal, or a computer the person makes the main one doesn't vote yet
//   (`lead`), it founds a new record and the others follow.
// The cards below are for a computer on an older MOSS, which knows only the rules above.
//
// Who admits: this computer signs an admit only for a computer it invited to move (with the key that computer holds
// in the group it leaves), or to sign a pending join again (the key it paired with, not yet at the service), and never
// for a device that already has a live key in the group. Pairing admits on its own, inside the confirmed pairing.
import type { ApprovalRequest } from "../contracts/approval-broker";
import type { Clock } from "../contracts/clock";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import type { SecretStore } from "../contracts/secret-store";
import type { CardOpener } from "../devices/rpc";
import { JOIN_LASTS_MS, type FileDeviceRegistry, type GroupLeaving, type GroupRecord } from "../devices/registry";
import { cleanName } from "../devices/names";
import { fromBase64Url, randomBytes, toBase64Url, utf8 } from "../identity/bytes";
import { isStrictEd25519Point } from "../identity/ed25519-strict";
import { ed25519FromSecret, generateEd25519, type Ed25519Key, verifyEd25519 } from "../identity/keys";
import {
  admitStatement, groupKeyRef, groupStatement, HandshakeError, joinStatement, pairKeyRef, pairStatement, quorumOf, removeStatement,
  ROLLBACK_MS, STATEMENT_FRESH_MS, type GroupMember, type HandshakeClient,
} from "./handshake";
import { nameInLine } from "../approvals/title-name";
import { verbs } from "../approvals/verbs";
import type { CardWords } from "../approvals/card-words";

export const GROUP_LINK = {
  /** Both sides' group, key and size; the receiver answers with its own. */
  info: "link.group.info",
  /** "Admit this key into your group": the member's admit statement. */
  admit: "link.group.admit",
  /** "Agree to remove this member": a voter's remove statement, after its user's card. */
  cosign: "link.group.cosign",
  /** "Follow me to my new group" (recovery): the receiver's user decides by card. */
  invite: "link.group.invite",
  /** "Sign our pair's registration again at this `t`". */
  resign: "link.pair.resign",
} as const;

/** What each side of a link says about its group. */
export interface GroupInfo {
  group: string | null;
  key: string | null;
  /** Members at the service, as of its last read. */
  size: number;
  /** Signed in: groups are only for account-less devices (ruling R17). */
  account: boolean;
  /** The group it replaced after it was removed from that one. */
  recoveredFrom: string | null;
  /** The sender's group key's signature over `groupKeyStatement(group, its device id)`, base64url: that it holds the
   *  key it names (H-M2's check 2). */
  proof: string | null;
  /** The groups the sender moved out of (or left for one of its own): the one it is in took their place. */
  left?: string[];
  /** The keys it bound to phones, which only the computer that paired one learned from it: a key alone, for a device the
   *  receiver has and the service lists. */
  phones?: Record<string, string>;
  /** The removed devices whose step at the group's record the sender still has open, each with its keys: a member that holds them to be out
   *  finishes it too, should the sender be off by then. */
  open?: Record<string, string[]>;
}

export interface GroupKeeperOptions {
  registry: FileDeviceRegistry;
  store: SecretStore;
  handshake: HandshakeClient;
  transport: Pick<LinkTransport, "connect" | "handle" | "links" | "watch">;
  clock: Clock;
  signedIn(): Promise<boolean> | boolean;
  /** Asks this device's user (lane C's broker, `brokerCardOpener`). Without it nothing is co-signed and no invite is
   *  taken. */
  openCard?: CardOpener;
  /** The person's devices as one group. Without it (an older MOSS) every step below asks by card. */
  oneGroup?: {
    /** Whether `id` is a computer of the person's that keeps the group too. */
    member(id: string): boolean;
    /** Whether `id` is out of the group, as this computer reads what was signed. */
    isOut(id: string): boolean;
    /** Whether a pairing is being written down here: it settles which record this computer is on by itself. */
    pairing(): boolean;
  };
  /** A confirmed move is still settling at the service or on disk. */
  movingGroup?(): boolean;
  /** Called before this computer leaves a group: it releases its lease there if it holds it. */
  beforeLeave?(group: string): Promise<void>;
  /** The group changed (joined, merged, founded after a removal): the lease's scope follows. */
  onChanged?(): void;
  /** How long a co-signature or an invite waits for its card (5 minutes, inside the statements' 10-minute window). */
  cardTimeoutMs?: number;
  log?(line: string): void;
}

const CARD_TIMEOUT_MS = 5 * 60_000;
/** A linked member still on another record is asked again after this, then twice as long, up to `APART_TRIES` times: it may have been
 *  moving itself when asked. After that the links' own `refresh` goes on. */
const APART_FIRST_MS = 1_000;
const APART_TRIES = 7;

/** What a device is called, on a card: a row of its own, never a word inside a sentence of the engine's (the add card does the same,
 *  `devices/rpc.ts`), so no character in a name can end or continue what the engine says. Each row is marked as a human name (`name`), so a card draws
 *  a joiner in it (a family emoji, Persian) as written. */
const nameRows = (rows: readonly { label: string; value: string }[]): { type: "rows"; rows: { label: string; value: string; name: true }[] } => ({ type: "rows", rows: rows.map((r) => ({ ...r, name: true as const })) });

export class GroupKeeper {
  readonly #o: GroupKeeperOptions;
  readonly #offs: Unsubscribe[] = [];
  /** One change to the group at a time. */
  #chain: Promise<unknown> = Promise.resolve();
  /** Co-signatures asked for and declined, so a retry doesn't show the same card again: `<device>|<target key>`. */
  readonly #declined = new Set<string>();
  /** The open steps the linked members were told of: `<member key>|<when it was removed>`. */
  readonly #toldOpen = new Set<string>();
  readonly #asking = new Map<string, Promise<{ by: string; sig: string } | undefined>>();
  /** Computers this one invited to move into its group, with the key each brings: the only admits it signs. */
  readonly #expected = new Map<string, { group: string; key: string }>();
  /** The keys the user chose to keep in a removal (or that they declined it), by `<group>|<member>`. */
  readonly #keeps = new Map<string, readonly string[] | "declined">();
  /** Members on another record than this computer's, and how often each was asked again. */
  readonly #apart = new Map<string, { tries: number; timer?: ReturnType<typeof setTimeout> }>();
  #leaving: string | undefined;
  #closed = false;

  constructor(o: GroupKeeperOptions) {
    this.#o = o;
    const t = o.transport;
    this.#offs.push(t.handle(GROUP_LINK.info, async (raw, from) => {
      this.#mustBeMember(from);
      const theirs = parseInfo(raw);
      if (!theirs) throw new ContractError("invalid", "link.group.info: bad params");
      // After the answer: the loser of a merge acts, the other only learns the key.
      setTimeout(() => void this.#serial(() => this.#consider(from, theirs)).catch((e: unknown) => this.#log(`after ${from}'s info: ${errText(e)}`)), 0);
      return this.#info();
    }));
    this.#offs.push(t.handle(GROUP_LINK.admit, async (raw, from) => this.#admitFor(raw, from)));
    this.#offs.push(t.handle(GROUP_LINK.cosign, async (raw, from) => this.#cosignFor(raw, from)));
    this.#offs.push(t.handle(GROUP_LINK.invite, async (raw, from) => this.#invited(raw, from)));
    this.#offs.push(t.handle(GROUP_LINK.resign, async (raw, from) => this.#resignFor(raw, from)));
    const up = new Set<string>();
    this.#offs.push(t.watch((v) => {
      if (v.up && !up.has(v.peer)) {
        up.add(v.peer);
        if (this.#isMember(v.peer)) void this.exchange(v.peer).catch((e: unknown) => this.#log(`exchanging with ${v.peer}: ${errText(e)}`));
      } else if (!v.up) up.delete(v.peer);
    }));
  }

  /** Tells a linked computer this one's group and takes in its own. */
  async exchange(peer: string): Promise<void> {
    if (this.#closed) return;
    const link = await this.#o.transport.connect(peer);
    const theirs = parseInfo(await link.request<unknown>(GROUP_LINK.info, await this.#info()));
    if (!theirs) throw new ContractError("invalid", "a bad link.group.info answer");
    await this.#serial(() => this.#consider(peer, theirs));
  }

  /** Re-reads the group at the service (its voters, its size, whether this device is still in it) and sends what the
   *  service hasn't taken, signed again if its statements went stale. The links' `refresh` calls it. */
  async refresh(): Promise<void> {
    await this.#serial(async () => {
      await this.#resignPending();
      await this.#read();
    });
    // And the linked computers again: a merge the service turned away (rate-limited, unreachable) goes on.
    this.#tellLinked();
  }

  /** Removes a member other than this device: with this computer's remove, and as many of the other voters' as a quorum
   *  needs, each asked over the link and agreed to by its user. Refused (`refused`) short of a quorum: the revocation
   *  keeps the step and tries again (S5). False when the key isn't in the group, so nothing was taken out. */
  async removeMember(group: string, member: string, device?: string): Promise<boolean> {
    const g = this.#o.registry.group();
    // This device left that group already: nothing of its own is there to remove.
    if (!g || g.id !== group) return true;
    if (this.#isBackWith(device, member)) return true;
    const key = await this.#key(g);
    if (!key) throw new ContractError("not_found", "the group's key is gone");
    const read = await this.#o.handshake.readGroup(group, key);
    const target = read.members.find((m) => m.key === member);
    if (!target) {
      const open = this.#o.registry.pendingRevokes().find((r) => r.device === device);
      if (this.#o.oneGroup && open !== undefined && this.#open(group)[open.device] !== undefined && !this.#toldOpen.has(`${member}|${open.at}`)) {
        this.#toldOpen.add(`${member}|${open.at}`);
        this.#tellLinked();
      }
      return false;
    }
    // A service without group recovery yet (v1: no member shows `votesFrom`) takes any member's removal alone.
    if (read.members.every((m) => m.votesFrom === undefined)) {
      if (!this.#isBackWith(device, member)) await this.#o.handshake.removeGroupMember(group, key, member);
      return true;
    }
    const now = this.#o.handshake.now();
    const name = (device && this.#o.registry.get(device)?.name) ?? "the device";
    // The keys its removal would roll back: the user keeps the ones they recognise (the controller's ruling).
    // The service's own preview when it has one, else this computer's reading of the same rule.
    const preview = await this.#o.handshake.rollbackPreview(group, key, member).catch(() => undefined);
    // This computer is never dropped by its own removal's rollback, so its card never lists it.
    const dropped = (preview ? read.members.filter((m) => preview.drops.includes(m.key)) : rolledBack(read.members, member, now)).filter((m) => m.key !== g.ownKey);
    // What the removed one let in is for the group to say: a member it brought in stays, any other key goes with it.
    const keeps = this.#o.oneGroup
      ? dropped.filter((m) => { const d = deviceOfKey(g, m.key); return d !== undefined && this.#isMember(d); }).map((m) => m.key)
      : await this.#keepsFor(g, group, member, name, dropped, device);
    const eligible = eligibleVoters(read.members, member, now);
    const need = quorumOf(eligible.length);
    const t = now;
    const removes: { by: string; sig: string }[] = [];
    if (eligible.some((m) => m.key === g.ownKey)) removes.push({ by: g.ownKey, sig: toBase64Url(key.sign(removeStatement(group, member, t, keeps))) });
    if (removes.length < need) {
      const others = eligible.filter((m) => m.key !== g.ownKey).map((m) => ({ key: m.key, device: deviceOfKey(g, m.key) }));
      const asked = others.filter((o) => o.device !== undefined && !this.#declined.has(`${o.device}|${member}`) && this.#isMember(o.device));
      const results = await firstN(asked.map((o) => this.#askCosign(o.device!, group, member, t, keeps, name, device)), need - removes.length);
      removes.push(...results);
    }
    if (eligible.length === 0 || removes.length < need) {
      // No quorum to remove it: this computer leaves instead, founds a new group and invites the others (the
      // reviewer's fallback). The revoked device is never invited.
      this.#log(`no quorum to remove ${name}: starting a new group`);
      await this.#serial(() => this.#startOver(g, "left"));
      return true;
    }
    // (Paired again while the others were asked.)
    if (!this.#isBackWith(device, member)) await this.#o.handshake.removeGroupMember(group, key, member, { t, removes, ...(keeps.length > 0 ? { keep: [...keeps] } : {}) });
    return true;
  }

  /** Whether the person paired `device` again and `member` is its key now: then a removal from before isn't about it. Refused while its key isn't
   *  known here yet: the step stays, and is looked at again. */
  #isBackWith(device: string | undefined, member: string): boolean {
    if (device === undefined) return false;
    const removed = this.#o.registry.pendingRevokes().find((r) => r.device === device)?.at;
    const came = this.#o.registry.cameIn(device);
    // (Confirmed again, and still being written down.)
    const coming = removed !== undefined && came !== undefined && came > removed && this.#o.clock.now() - came < JOIN_LASTS_MS;
    if (!this.#isMember(device) && !coming) return false;
    const now = this.#o.registry.group()?.members[device]?.key;
    if (now === undefined) throw new ContractError("busy", "it was paired again, and its key in the group isn't known here yet");
    return now === member;
  }

  /** The removals of `group` that wait for the pairing they came in to run out, by device. */
  #open(group: string): Record<string, string[]> {
    return Object.fromEntries(this.#o.registry.pendingRevokes()
      .flatMap((r) => (r.group?.id === group && r.groupUntil !== undefined && r.steps.includes("handshake-group") ? [[r.device, [r.group.member, ...(r.group.others ?? [])]] as const] : [])));
  }

  /** A linked member's open steps: this computer looks after each device it holds to be out itself, whose key is nobody's here that is in. */
  async #takeOpen(g: GroupRecord, open: Record<string, string[]> | undefined): Promise<void> {
    for (const [device, keys] of Object.entries(open ?? {})) {
      const had = this.#o.registry.pendingRevokes().find((r) => r.device === device);
      if (had?.steps.includes("handshake-group") || !(await this.#hearsOut(device)) || this.#isMember(device)) continue;
      const now = this.#o.registry.group();
      if (now?.id !== g.id || keys.some((k) => { const d = deviceOfKey(now, k); return k === now.ownKey || (d !== undefined && d !== device); })) continue;
      this.#o.registry.addPendingRevoke({
        ...(had ?? {}), device, steps: [...(had?.steps ?? []), "handshake-group"], groupAfter: this.#o.clock.now() + JOIN_LASTS_MS,
        group: { id: g.id, member: keys[0]!, ...(keys.length > 1 ? { others: keys.slice(1) } : {}) },
      });
    }
  }

  /** Asks this device's user which of the keys a removal would roll back to keep: one card, a checkbox each, none
   *  checked. Asked once per removal while the daemon runs; a declined card stops the removal there. */
  async #keepsFor(g: GroupRecord, group: string, member: string, name: string, dropped: GroupMember[], aboutDevice?: string): Promise<readonly string[]> {
    if (dropped.length === 0) return [];
    const id = `${group}|${member}`;
    const known = this.#keeps.get(id);
    if (known === "declined") throw new ContractError("refused", "the user didn't go on with the removal");
    if (known) return known;
    const ids = dropped.map((_, i) => `k${i + 1}`);
    const answer = await this.#ask({
      kind: "change", origin: "user", computers: [], effect: "other", change: "device-revoke", computersOnly: {}, ...(aboutDevice === undefined ? {} : { aboutDevice }),
      fields: {
        title: { type: "text", text: "Remove this device?" },
        what: { type: "text", text: "The device named below let the ones listed under it in during the last 7 days. They leave with it, unless you check them to keep them. Check only the ones you recognise." },
        detail: nameRows([{ label: "The device to remove", value: name }]),
      },
      words: { title: "Remove a device?", does: `remove ${nameInLine(name) ?? "this device"} from your devices, and the ones it let in that you leave unticked`, acts: nameInLine(name) === undefined ? ["detail"] : [] },
      options: verbs("Remove", "Keep"),
      children: dropped.map((m, i) => ({ id: ids[i]!, label: this.#labelOf(g, m), checked: false })),
    }, { noTimeout: true });
    if (!answer.ok) {
      this.#keeps.set(id, "declined");
      throw new ContractError("refused", "the user didn't go on with the removal");
    }
    const keeps = dropped.filter((_, i) => answer.checked.includes(ids[i]!)).map((m) => m.key);
    this.#keeps.set(id, keeps);
    return keeps;
  }

  #labelOf(g: GroupRecord, m: GroupMember): string {
    const d = deviceOfKey(g, m.key);
    const name = d ? this.#o.registry.get(d)?.name : undefined;
    // One this computer never linked to: when it joined, and its key's start, so two on one day differ.
    const at = new Date(m.joinedAt).toISOString();
    return name ?? `a device that joined on ${at.slice(0, 10)} at ${at.slice(11, 16)} UTC (key ${m.key.slice(0, 8)})`;
  }

  close(): void {
    this.#closed = true;
    for (const a of this.#apart.values()) clearTimeout(a.timer);
    this.#apart.clear();
    for (const off of this.#offs.splice(0)) off();
  }

  // ---- what each side says ----

  async #info(): Promise<GroupInfo> {
    const g = this.#o.registry.group();
    const key = g ? await this.#key(g) : undefined;
    const account = await this.#o.signedIn();
    // Links come up as soon as the device is listed. Never advertise the
    // departing record, even on a link that replaces the first one. Once
    // the move settles, pairingDone or #moveVia announces the new record.
    if ((g && this.#leaving === g.id) || this.#o.movingGroup?.() || this.#o.registry.group()?.id !== g?.id) {
      return { group: null, key: null, size: 0, account, recoveredFrom: null, proof: null };
    }
    return {
      group: g?.id ?? null, key: g?.ownKey ?? null, size: g ? sizeOf(g) : 0,
      account, recoveredFrom: g?.recoveredFrom ?? null,
      proof: g && key ? toBase64Url(key.sign(groupKeyStatement(g.id, this.#o.registry.self().id))) : null,
      ...(this.#o.oneGroup ? { left: this.#o.registry.groupsLeftFor(), phones: this.#phoneKeys(g), ...(g && Object.keys(this.#open(g.id)).length > 0 ? { open: this.#open(g.id) } : {}) } : {}),
    };
  }

  /** A linked member of the same group says its key. It's bound only if it proves holding the key, the service lists
   *  the key, the device has no key bound yet, and no other device has that one (H-M2's check 2: a paired member
   *  can't rebind its own key or take another's). Nothing else follows from what a peer says of its group. */
  async #consider(peer: string, theirs: GroupInfo): Promise<void> {
    if (this.#closed || theirs.account || (await this.#o.signedIn())) return;
    if (this.#o.oneGroup?.member(peer) === true) {
      try {
        if (await this.#together(peer, theirs)) return;
      } finally {
        this.#stillApart(peer, theirs);
      }
    }
    const mine = this.#o.registry.group();
    if (theirs.group === null || mine?.id !== theirs.group || !theirs.key || !theirs.proof) return;
    if (this.#o.oneGroup?.member(peer) === true) {
      await this.#bindPhones(mine, theirs.phones);
      await this.#takeOpen(mine, theirs.open);
    }
    const bound = mine.members[peer];
    if (bound && (bound.key === theirs.key || this.#o.oneGroup?.member(peer) !== true)) return;
    if (theirs.key === mine.ownKey || Object.values(mine.members).some((m) => m.key === theirs.key)) return;
    const raw = fromBase64Url(theirs.key);
    const sig = fromBase64Url(theirs.proof);
    if (!raw || raw.length !== 32 || !sig || !verifyEd25519(raw, groupKeyStatement(mine.id, peer), sig)) return;
    const key = await this.#key(mine);
    if (!key) return;
    const members = (await this.#o.handshake.readGroup(mine.id, key)).members;
    if (!members.some((m) => m.key === theirs.key)) return;
    // A member that was dropped at the service and joined again brings a new key; its old one is listed no more.
    if (bound && !members.some((m) => m.key === bound.key)) this.#o.registry.rebindGroupMember(peer, theirs.key);
    else if (!bound) this.#o.registry.addGroupMember(peer, theirs.key);
  }

  /** Asks a linked member again, soon, while the two are on different records. */
  #stillApart(peer: string, theirs: GroupInfo): void {
    const was = this.#apart.get(peer);
    if (theirs.group === null || this.#o.registry.group()?.id === theirs.group) {
      clearTimeout(was?.timer);
      this.#apart.delete(peer);
      return;
    }
    if (this.#closed || was?.timer !== undefined || (was?.tries ?? 0) >= APART_TRIES) return;
    const tries = (was?.tries ?? 0) + 1;
    const timer = setTimeout(() => {
      this.#apart.set(peer, { tries });
      if (!this.#isMember(peer) || !this.#o.transport.links().some((l) => l.peer === peer && l.up)) return void this.#apart.delete(peer);
      void this.exchange(peer).catch((e: unknown) => this.#log(`asking ${peer} again: ${errText(e)}`));
    }, APART_FIRST_MS * 2 ** (tries - 1));
    (timer as { unref?: () => void }).unref?.();
    this.#apart.set(peer, { tries, timer });
  }

  #phoneKeys(g: GroupRecord | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [d, m] of Object.entries(g?.members ?? {})) if (this.#o.registry.get(d)?.runsCore === false) out[d] = m.key;
    return out;
  }

  /** The keys of phones another member paired: bound here for a phone this computer has, when the service lists the key. */
  async #bindPhones(g: GroupRecord, phones: Record<string, string> | undefined): Promise<void> {
    const news = Object.entries(phones ?? {}).filter(([d, k]) => g.members[d] === undefined && k !== g.ownKey && this.#isMember(d) && this.#o.registry.get(d)?.runsCore === false);
    if (news.length === 0) return;
    const key = await this.#key(g);
    if (!key) return;
    const listed = new Set((await this.#o.handshake.readGroup(g.id, key)).members.map((m) => m.key));
    for (const [d, k] of news) if (listed.has(k)) this.#o.registry.addGroupMember(d, k);
  }

  /** Two members of the person's one group on different records (one was off at a merge, or was dropped at the service):
   *  one follows, and both pick the same one: away from a record the other one left, else to the larger, else to the lower id.
   *  True when this computer moved. */
  async #together(peer: string, theirs: GroupInfo): Promise<boolean> {
    const mine = this.#o.registry.group();
    if (theirs.group === null || mine?.id === theirs.group || this.#o.oneGroup?.pairing() === true || this.#o.movingGroup?.()) return false;
    // This one's own record never got to the service (it was out of reach, or whoever let this one in had moved on by then): it joins
    // the other's, and only then lets its own go.
    const waiting = mine?.pendingCreate !== undefined || mine?.pendingJoin !== undefined;
    if (mine && !waiting) {
      const theyLeft = theirs.left?.includes(mine.id) === true;
      const weLeft = this.#o.registry.groupsLeftFor().includes(theirs.group);
      if (weLeft && !theyLeft) return false;
      // Two moves crossed: both records have followers from the other.
      // Their cached sizes can disagree indefinitely. Use one stable order.
      if (weLeft && mine.id < theirs.group) return false;
      if (!theyLeft && !weLeft) {
        const size = sizeOf(mine);
        if (size > theirs.size || (size === theirs.size && mine.id < theirs.group)) return false;
      }
      this.#log(`following ${peer} into its group`);
      await this.#moveVia(peer, theirs.group, mine, "merge", Object.keys(mine.members));
      return true;
    }
    const key = generateEd25519();
    const own = toBase64Url(key.publicKey);
    const hs = this.#o.handshake;
    const t = hs.now();
    const link = await this.#o.transport.connect(peer);
    const admit = await link.request<{ by: string; sig: string }>(GROUP_LINK.admit, { group: theirs.group, key: own, t });
    if (typeof admit?.by !== "string" || typeof admit.sig !== "string") throw new ContractError("invalid", "a bad admit");
    await this.#o.store.set(groupKeyRef(theirs.group), key.seed(), { synced: false });
    try {
      await hs.joinGroup(theirs.group, { key: own, t, sig: toBase64Url(key.sign(joinStatement(theirs.group, own, t))), by: admit.by, bysig: admit.sig });
    } catch (err) {
      await this.#o.store.delete(groupKeyRef(theirs.group));
      throw err;
    }
    const now = this.#o.registry.group();
    if (now !== undefined) {
      // Another one was set here meanwhile (a pairing's): it is kept.
      if (!waiting || now.id !== mine!.id || (now.pendingCreate === undefined && now.pendingJoin === undefined)) return true;
      this.#o.registry.leaveGroup("removed");
      await this.#o.store.delete(groupKeyRef(now.id));
      if (this.#o.registry.group() !== undefined) return true;
    }
    this.#o.registry.setGroup({ id: theirs.group, joinedAt: this.#o.clock.now(), ownKey: own, members: { [peer]: { key: admit.by, since: this.#o.clock.now() } } });
    this.#o.onChanged?.();
    await this.#readQuiet();
    this.#tellLinked(peer);
    return true;
  }

  /** This computer leaves its record for good (it is out of the person's devices): none is founded in its place. */
  async leave(): Promise<void> {
    await this.#serial(async () => {
      const g = this.#o.registry.group();
      if (!g) return;
      await this.#leave(g, "removed", true);
      this.#o.onChanged?.();
    });
  }

  /** The person made this computer the main one, and it doesn't vote in its record yet: it founds one of its own, where it
   *  does, and the others follow. */
  async lead(): Promise<void> {
    await this.#serial(async () => {
      const g = this.#o.registry.group();
      if (!g || !this.#o.oneGroup || g.votesFrom === undefined || (g.votesFrom !== null && g.votesFrom <= this.#o.handshake.now())) return;
      this.#log("made the main environment before it votes: starting a new group");
      await this.#startOver(g, "left");
    });
  }

  // ---- joining and leaving ----

  /** This device moved into another group in a confirmed pairing (pairing.ts `onMerged`): its old group's computers
   *  are invited to follow, each by its own card. */
  merged(old: GroupRecord, via: string): void {
    const group = this.#o.registry.group()?.id;
    if (!group) return;
    const devices = Object.keys(old.members).filter((d) => d !== via && this.#isMember(d));
    this.#inviteAll(old, group, "merge", devices);
  }

  /** Moves into `group` with `peer`'s admit, taking this computer's key along from `old`, then invites the computers
   *  its user checked. */
  async #moveVia(peer: string, group: string, old: GroupRecord, reason: "merge" | "recovery", next: string[]): Promise<void> {
    // An invite can have waited behind another move in the serial queue.
    const current = this.#o.registry.group();
    if (current?.id === group) return;
    if (current?.id !== old.id || this.#o.movingGroup?.() || this.#o.oneGroup?.pairing()) throw new ContractError("conflict", "the group changed while moving");
    this.#leaving = old.id;
    try {
      await this.#follow(peer, group, old, reason, next);
    } finally {
      this.#leaving = undefined;
    }
  }

  async #follow(peer: string, group: string, old: GroupRecord, reason: "merge" | "recovery", next: string[]): Promise<void> {
    const hs = this.#o.handshake;
    const key = await this.#key(old);
    if (!key) throw new ContractError("not_found", "the group's key is gone");
    const mine = old.ownKey;
    const t = hs.now();
    const link = await this.#o.transport.connect(peer);
    const admit = await link.request<{ by: string; sig: string }>(GROUP_LINK.admit, { group, key: mine, t });
    if (typeof admit?.by !== "string" || typeof admit.sig !== "string") throw new ContractError("invalid", "a bad admit");
    await this.#o.beforeLeave?.(old.id).catch(() => undefined);
    await this.#o.store.set(groupKeyRef(group), key.seed(), { synced: false });
    try {
      await hs.joinGroup(group, { key: mine, t, sig: toBase64Url(key.sign(joinStatement(group, mine, t, old.id))), by: admit.by, bysig: admit.sig, from: old.id });
    } catch (err) {
      await this.#o.store.delete(groupKeyRef(group));
      throw err;
    }
    // The service took the key out of the old group with the join; a service that didn't takes its own removal.
    if (!(await this.#leave(old, "moved", true))) {
      // A group set here meanwhile (a pairing's merge) is kept: this move doesn't write over it.
      this.#log(`moving into ${group}: another group was set here meanwhile and is kept`);
      return;
    }
    this.#o.registry.setGroup({ id: group, joinedAt: this.#o.clock.now(), ownKey: mine, members: { [peer]: { key: admit.by, since: this.#o.clock.now() } } });
    this.#o.onChanged?.();
    await this.#readQuiet();
    this.#tellLinked(peer);
    this.#inviteAll(old, group, reason, next.filter((d) => d !== peer));
  }

  /** Invites `devices` of `old` to move into `group`, expecting each to bring its key from `old`. */
  #inviteAll(old: GroupRecord, group: string, reason: "merge" | "recovery", devices: string[]): void {
    for (const device of devices) {
      const k = old.members[device]?.key;
      if (!k || !this.#isMember(device)) continue;
      this.#expected.set(device, { group, key: k });
      void (async () => {
        const link = await this.#o.transport.connect(device);
        await link.request(GROUP_LINK.invite, { group, reason, from: old.id }, { timeoutMs: 24 * 3600_000 });
      })().catch((e: unknown) => this.#log(`inviting ${device}: ${errText(e)}`));
    }
  }

  /** Leaves `old`: true when this computer's group record let it go (or holds none), false when a different group is
   *  current (one set meanwhile, which is kept and which the caller doesn't write over). */
  async #leave(old: GroupRecord, how: GroupLeaving, removeSelf: boolean): Promise<boolean> {
    await this.#o.beforeLeave?.(old.id).catch(() => undefined);
    const key = await this.#key(old);
    if (key && removeSelf) {
      try {
        await this.#o.handshake.removeGroupMember(old.id, key, old.ownKey);
      } catch (err) {
        this.#log(`leaving ${old.id}: ${errText(err)}`);
      }
    }
    const now = this.#o.registry.group();
    if (now === undefined) return true;
    if (now.id !== old.id) return false;
    await this.#o.store.delete(groupKeyRef(old.id));
    // The key's removal waits on the disk while requests are served: a group set meanwhile (a pairing's merge) is kept,
    // and only the group this leaves is let go, checked in the same step as the leave.
    const after = this.#o.registry.group();
    if (after === undefined) return true;
    if (after.id !== old.id) return false;
    this.#o.registry.leaveGroup(how);
    return true;
  }

  /** A pairing here is done: the linked members hear which record this computer is on now, and say theirs. */
  pairingDone(): void {
    this.#tellLinked();
  }

  /** The other linked computers hear of the change: the old group's follow, the new group's learn the key. */
  #tellLinked(except?: string): void {
    for (const l of this.#o.transport.links()) {
      if (!l.up || l.peer === except || !this.#isMember(l.peer)) continue;
      void this.exchange(l.peer).catch((e: unknown) => this.#log(`telling ${l.peer}: ${errText(e)}`));
    }
  }

  // ---- reading the group ----

  async #read(): Promise<void> {
    const g = this.#o.registry.group();
    if (!g || g.pendingCreate || g.pendingJoin) return;
    const key = await this.#key(g);
    if (!key) return;
    let members: GroupMember[];
    try {
      members = (await this.#o.handshake.readGroup(g.id, key)).members;
    } catch (err) {
      if (err instanceof HandshakeError && (err.code === "not_member" || err.status === 410 || err.status === 404)) return this.#removed(g);
      throw err;
    }
    if (!members.some((m) => m.key === g.ownKey)) return this.#removed(g);
    const own = members.find((m) => m.key === g.ownKey)!;
    const byDevice: Record<string, number | null> = {};
    for (const [device, m] of Object.entries(g.members)) {
      const at = members.find((x) => x.key === m.key);
      if (at) byDevice[device] = at.votesFrom ?? null;
    }
    const known = new Set([g.ownKey, ...Object.values(g.members).map((m) => m.key)]);
    const unknown = members.filter((m) => !known.has(m.key)).length;
    this.#o.registry.groupRead(g.id, { size: members.length, self: own.votesFrom ?? null, members: byDevice, unknown });
  }

  async #readQuiet(): Promise<void> {
    await this.#read().catch((e: unknown) => this.#log(`reading the group: ${errText(e)}`));
  }

  /** The service no longer names this device, and it never left: another member removed it. */
  async #removed(g: GroupRecord): Promise<void> {
    // A read of the old record can land after the service accepted the
    // move but before prepareGroupMove's completion published the new one.
    if (this.#o.movingGroup?.() || this.#o.registry.group()?.id !== g.id) return;
    this.#log(`removed from group ${g.id} by another member`);
    if (this.#o.oneGroup) {
      // It still belongs (one that is out is told so, links/one-group.ts): it goes back in through a member (`#together`).
      if (!(await this.#leave(g, "removed", false))) return;
      this.#o.onChanged?.();
      this.#tellLinked();
      return;
    }
    await this.#startOver(g, "removed");
  }

  /** Founds a new group in place of `old` (proposal 5; with an account, the account replaces the group, proposal 6),
   *  then shows a card naming each computer it would invite. */
  async #startOver(old: GroupRecord, how: "removed" | "left"): Promise<void> {
    // A group set while this one was left (a pairing's merge) is this computer's group now: no new one is founded.
    if (!(await this.#leave(old, how, how === "left"))) return;
    if (await this.#o.signedIn()) return;
    const hs = this.#o.handshake;
    const key = generateEd25519();
    const id = toBase64Url(randomBytes(16));
    const mine = toBase64Url(key.publicKey);
    const t = hs.now();
    const create = { group: id, key: mine, t, sig: toBase64Url(key.sign(groupStatement(id, mine, t))) };
    await this.#o.store.set(groupKeyRef(id), key.seed(), { synced: false });
    this.#o.registry.setGroup({ id, joinedAt: this.#o.clock.now(), ownKey: mine, members: {}, recoveredFrom: old.id, pendingCreate: create });
    try {
      await this.#o.registry.kept();
      await hs.createGroup(create);
      const { pendingCreate: _c, ...rest } = this.#o.registry.group()!;
      this.#o.registry.setGroup(rest);
    } catch (err) {
      this.#log(`founding the new group: ${errText(err)}`);
    }
    this.#o.onChanged?.();
    // A card first, naming each computer it would invite, so the user can leave one out (the controller's ruling). A
    // computer the user revoked, as lost or otherwise, is never on it.
    const computers = Object.keys(old.members).filter((d) => this.#isMember(d) && this.#o.registry.get(d)?.runsCore === true);
    if (this.#o.oneGroup) {
      // The members follow by themselves; one on an older MOSS is asked there, by its own card.
      this.#inviteAll(old, id, "recovery", computers);
      this.#tellLinked();
      return;
    }
    if (computers.length > 0) void this.#inviteByCard(old, id, computers).catch((e: unknown) => this.#log(`inviting: ${errText(e)}`));
  }

  async #inviteByCard(old: GroupRecord, group: string, computers: string[]): Promise<void> {
    const picked = await this.#pick({
      title: "Start a new group for your devices?",
      detail: "This environment can't stay in your devices' group: another device removed it, or its revoke couldn't get your devices' agreement. The environments you check are asked to move with it; leave out any you don't trust.",
      words: { title: "Start a new group?", does: "start a new group for your devices, with the ticked environments" },
    }, computers);
    if (picked) this.#inviteAll(old, group, "recovery", picked);
  }

  /** A card with a checked box for each computer; the ones still checked when the user agrees, or undefined. */
  async #pick(text: { title: string; detail: string; words: CardWords; rows?: readonly { label: string; value: string }[] }, computers: string[], change: "device-add" | "device-revoke" = "device-add"): Promise<string[] | undefined> {
    const ids = computers.map((_, i) => `c${i + 1}`);
    const answer = await this.#ask({
      kind: "change", origin: "user", computers: [], effect: "other", change, words: text.words, options: verbs(text.rows === undefined ? "Start" : "Move"),
      // The engine's words never hold a device's name: it is a row of its own (`nameRows`), and a checkbox is the name alone.
      fields: text.rows === undefined
        ? { title: { type: "text", text: text.title }, detail: { type: "list", items: [text.detail] } }
        : { title: { type: "text", text: text.title }, what: { type: "text", text: text.detail }, detail: nameRows(text.rows) },
      ...(computers.length > 0 ? { children: computers.map((d, i) => ({ id: ids[i]!, label: this.#o.registry.get(d)?.name ?? "an environment", checked: true })) } : {}),
    }, { noTimeout: true });
    if (!answer.ok) return undefined;
    return computers.filter((_, i) => answer.checked.includes(ids[i]!));
  }

  // ---- what the others ask ----

  async #admitFor(raw: unknown, from: string): Promise<{ by: string; sig: string }> {
    this.#mustBeMember(from);
    const p = raw as { group?: unknown; key?: unknown; t?: unknown } | undefined;
    const asked = typeof p?.key === "string" ? fromBase64Url(p.key) : null;
    if (typeof p?.group !== "string" || typeof p.key !== "string" || typeof p.t !== "number" || !asked || !isStrictEd25519Point(asked)) {
      throw new ContractError("invalid", "link.group.admit takes a group, a key and t");
    }
    if (await this.#o.signedIn()) throw new ContractError("refused", "a signed-in device keeps no group");
    const g = this.#o.registry.group();
    if (!g || g.id !== p.group || g.pendingCreate || g.pendingJoin) throw new ContractError("refused", "not this environment's group");
    if (Math.abs(p.t - this.#o.handshake.now()) > STATEMENT_FRESH_MS) throw new ContractError("invalid", "t is out of the service's window");
    const key = await this.#key(g);
    if (!key) throw new ContractError("not_found", "the group's key is gone");
    // Only a computer this one invited, with the key it was expected to bring, or a pending join signed again with the
    // key it paired with. One key per device: never one that already has a live key here.
    const expected = this.#expected.get(from);
    // Or a member of the person's one group, with any key of its own: the statements it belongs by were checked here.
    const invited = (expected !== undefined && expected.group === p.group && expected.key === p.key) || this.#o.oneGroup?.member(from) === true;
    // The key bound at pairing (bindings are never overwritten), and only while its join is pending (not live below).
    const resign = g.members[from]?.key === p.key;
    if (!invited && !resign) throw new ContractError("refused", "this environment didn't invite that key");
    const live = new Set((await this.#o.handshake.readGroup(g.id, key)).members.map((m) => m.key));
    const known = g.members[from]?.key;
    // (Removed while the service was asked.)
    this.#mustBeMember(from);
    if (this.#leaving === g.id || this.#o.movingGroup?.() || this.#o.registry.group()?.id !== g.id) throw new ContractError("conflict", "the group is changing");
    if (live.has(p.key) || (known !== undefined && live.has(known))) throw new ContractError("refused", "that device already has a key in the group");
    if (invited) this.#expected.delete(from);
    if (known !== undefined && known !== p.key) this.#o.registry.rebindGroupMember(from, p.key);
    else this.#o.registry.addGroupMember(from, p.key);
    this.#o.registry.admits(from, p.t - this.#o.handshake.now());
    return { by: g.ownKey, sig: toBase64Url(key.sign(admitStatement(p.group, p.key, p.t))) };
  }

  async #cosignFor(raw: unknown, from: string): Promise<{ by: string; sig: string }> {
    this.#mustBeMember(from);
    const p = raw as { group?: unknown; key?: unknown; t?: unknown; keeps?: unknown; name?: unknown; device?: unknown } | undefined;
    if (typeof p?.group !== "string" || typeof p.key !== "string" || typeof p.t !== "number") throw new ContractError("invalid", "link.group.cosign takes a group, a member key and t");
    const keeps = Array.isArray(p.keeps) ? p.keeps.filter((k): k is string => typeof k === "string").slice(0, 32) : [];
    const g = this.#o.registry.group();
    if (!g || g.id !== p.group || g.members[from] === undefined) throw new ContractError("refused", "not a member of this environment's group");
    if (p.key === g.ownKey) throw new ContractError("refused", "this environment doesn't agree to its own removal");
    if (Math.abs(p.t - this.#o.handshake.now()) > STATEMENT_FRESH_MS) throw new ContractError("invalid", "t is out of the service's window");
    const key = await this.#key(g);
    if (!key) throw new ContractError("not_found", "the group's key is gone");
    const target = deviceOfKey(g, p.key);
    // The person removed it, on this computer or another, and what was signed about that was checked here: no second card.
    const about = target ?? (typeof p.device === "string" ? p.device : undefined);
    if (about !== undefined && this.#o.oneGroup?.member(from) === true && (await this.#hearsOut(about))) {
      return { by: g.ownKey, sig: toBase64Url(key.sign(removeStatement(p.group, p.key, p.t, keeps))) };
    }
    // Its name as this computer knows it, else as the asker named it.
    const name = (target && this.#o.registry.get(target)?.name) ?? (typeof p.name === "string" && cleanName(p.name) ? p.name : "a device this environment doesn't know");
    const asker = this.#o.registry.get(from)?.name ?? "another environment";
    const keptNames = keeps.map((k) => {
      const d = deviceOfKey(g, k);
      return (d && this.#o.registry.get(d)?.name) ?? "a device this environment doesn't know";
    });
    const { ok } = await this.#ask({
      kind: "change", origin: "user", computers: [], effect: "other", change: "device-revoke", computersOnly: {}, ...(target === undefined ? {} : { aboutDevice: target }),
      fields: {
        title: { type: "text", text: "Remove this device?" },
        what: { type: "text", text: "Another of your devices asks to revoke the device named below." },
        detail: nameRows([{ label: "The device to remove", value: name }, { label: "Asked by", value: asker }, ...keptNames.map((n) => ({ label: "Kept", value: n }))]),
      },
      words: { title: "Remove a device?", by: asker, does: `remove ${nameInLine(name) ?? "a device"} from your devices`, acts: nameInLine(name) === undefined || nameInLine(asker) === undefined ? ["detail"] : [] },
      options: verbs("Remove", "Keep"),
    });
    if (!ok) throw new ContractError("refused", "the user didn't agree");
    return { by: g.ownKey, sig: toBase64Url(key.sign(removeStatement(p.group, p.key, p.t, keeps))) };
  }

  /** Whether `device` is out, waiting a moment for the word of it that travels beside the ask. */
  async #hearsOut(device: string): Promise<boolean> {
    for (let i = 0; i < 20; i++) {
      if (this.#o.oneGroup!.isOut(device)) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  }

  async #invited(raw: unknown, from: string): Promise<{ joined: boolean }> {
    this.#mustBeMember(from);
    const p = raw as { group?: unknown; reason?: unknown; from?: unknown } | undefined;
    if (typeof p?.group !== "string" || typeof p.from !== "string" || (p.reason !== "merge" && p.reason !== "recovery")) {
      throw new ContractError("invalid", "link.group.invite takes a group, a reason and the group left");
    }
    if (await this.#o.signedIn()) throw new ContractError("refused", "a signed-in device keeps no group");
    const mine = this.#o.registry.group();
    if (mine?.id === p.group) return { joined: true };
    if (this.#o.registry.groupLeft(p.group)) throw new ContractError("refused", "this environment left that group");
    // Only from a computer of this computer's own group, about leaving that group.
    if (!mine || mine.id !== p.from || mine.members[from] === undefined) throw new ContractError("refused", "not from this environment's group");
    const asker = this.#o.registry.get(from)?.name ?? "Another environment";
    const others = Object.keys(mine.members).filter((d) => d !== from && this.#isMember(d));
    const picked = this.#o.oneGroup?.member(from) === true ? others : await this.#pick(p.reason === "merge"
      ? {
        title: "Move this environment into a new group?",
        detail: "The device named below was paired with another of your devices and moved into its group. The environments you check are asked to move too.",
        rows: [{ label: "The device asking", value: asker }],
        words: { title: "Move to a new group?", by: asker, does: "move this environment and the ticked ones into another group of devices", acts: ["what", "detail"] },
      }
      : {
        title: "Move this environment to a new group?",
        detail: "The device named below can't stay in your devices' group: another device removed it, or its revoke couldn't get your devices' agreement. Say yes only if you know why. The environments you check are asked to move too.",
        rows: [{ label: "The device asking", value: asker }],
        words: { title: "Move to a new group?", by: asker, does: "move this environment and the ticked ones into another group of devices", acts: ["what", "detail"] },
      }, others);
    if (!picked) throw new ContractError("refused", "the user didn't agree");
    await this.#serial(() => this.#moveVia(from, p.group as string, mine, p.reason as "merge" | "recovery", picked));
    return { joined: true };
  }

  async #resignFor(raw: unknown, from: string): Promise<{ sig: string }> {
    const p = raw as { pair?: unknown; t?: unknown } | undefined;
    if (typeof p?.pair !== "string" || typeof p.t !== "number") throw new ContractError("invalid", "link.pair.resign takes a pair and t");
    const pr = this.#o.registry.pairWith(from);
    if (!pr || pr.pairId !== p.pair || !pr.registration) throw new ContractError("refused", "no such pair with this device");
    if (Math.abs(p.t - this.#o.handshake.now()) > STATEMENT_FRESH_MS) throw new ContractError("invalid", "t is out of the service's window");
    const stored = await this.#o.store.get(pairKeyRef(pr.pairId));
    if (!stored) throw new ContractError("not_found", "the pair's key is gone");
    return { sig: toBase64Url(ed25519FromSecret(stored.value).sign(pairStatement(pr.pairId, pr.registration.keys, p.t))) };
  }

  // ---- fresh signatures for what the service never took ----

  async #resignPending(): Promise<void> {
    const hs = this.#o.handshake;
    const now = hs.now();
    for (const pr of this.#o.registry.pairs()) {
      if (pr.registeredAt !== undefined || pr.endedAt !== undefined || !pr.registration || now - pr.registration.t <= STATEMENT_FRESH_MS) continue;
      try {
        const stored = await this.#o.store.get(pairKeyRef(pr.pairId));
        if (!stored) continue;
        const t = hs.now();
        const link = await this.#o.transport.connect(pr.peer);
        const { sig } = await link.request<{ sig: string }>(GROUP_LINK.resign, { pair: pr.pairId, t });
        const own = toBase64Url(ed25519FromSecret(stored.value).sign(pairStatement(pr.pairId, pr.registration.keys, t)));
        const sigs: [string, string] = pr.registration.keys[0] === pr.ownKey ? [own, sig] : [sig, own];
        this.#o.registry.setPairRegistration(pr.pairId, { t, keys: pr.registration.keys, sigs });
        await hs.registerPair({ pair: pr.pairId, keys: pr.registration.keys, t, sigs });
        this.#o.registry.markPairRegistered(pr.pairId);
      } catch (err) {
        this.#log(`signing pair ${pr.pairId} again: ${errText(err)}`);
      }
    }
    const g = this.#o.registry.group();
    if (!g) return;
    const key = await this.#key(g);
    if (!key) return;
    if (g.pendingCreate && now - g.pendingCreate.t > STATEMENT_FRESH_MS) {
      const t = hs.now();
      const create = { group: g.id, key: g.ownKey, t, sig: toBase64Url(key.sign(groupStatement(g.id, g.ownKey, t))) };
      this.#o.registry.setGroup({ ...g, pendingCreate: create });
      try {
        await this.#o.registry.kept();
        await hs.createGroup(create);
        const { pendingCreate: _c, ...rest } = this.#o.registry.group()!;
        this.#o.registry.setGroup(rest);
      } catch (err) {
        this.#log(`founding the group again: ${errText(err)}`);
      }
    }
    const g2 = this.#o.registry.group()!;
    if (g2.pendingJoin && now - g2.pendingJoin.t > STATEMENT_FRESH_MS) {
      const by = g2.pendingJoin.via ?? deviceOfKey(g2, g2.pendingJoin.by);
      if (!by) return;
      try {
        const t = hs.now();
        const link = await this.#o.transport.connect(by);
        const admit = await link.request<{ by: string; sig: string }>(GROUP_LINK.admit, { group: g2.id, key: g2.ownKey, t });
        const from = g2.pendingJoin.from;
        const join = { key: g2.ownKey, t, sig: toBase64Url(key.sign(joinStatement(g2.id, g2.ownKey, t, from))), by: admit.by, bysig: admit.sig, ...(from ? { from } : {}) };
        this.#o.registry.setGroup({ ...g2, pendingJoin: join });
        await this.#o.registry.kept();
        await hs.joinGroup(g2.id, join);
        const { pendingJoin: _j, ...rest } = this.#o.registry.group()!;
        this.#o.registry.setGroup(rest);
        this.#o.onChanged?.();
      } catch (err) {
        this.#log(`joining the group again: ${errText(err)}`);
      }
    }
  }

  // ---- helpers ----

  #askCosign(device: string, group: string, member: string, t: number, keeps: readonly string[], name: string, target?: string): Promise<{ by: string; sig: string } | undefined> {
    const id = `${device}|${member}|${t}`;
    const running = this.#asking.get(id);
    if (running) return running;
    const p = (async () => {
      try {
        const link = await this.#o.transport.connect(device);
        const r = await link.request<{ by: string; sig: string }>(GROUP_LINK.cosign, { group, key: member, t, keeps: [...keeps], name, ...(target === undefined ? {} : { device: target }) }, { timeoutMs: (this.#o.cardTimeoutMs ?? CARD_TIMEOUT_MS) + 30_000 });
        return typeof r?.by === "string" && typeof r.sig === "string" ? r : undefined;
      } catch (err) {
        if (err instanceof ContractError && err.code === "refused") this.#declined.add(`${device}|${member}`);
        return undefined;
      } finally {
        this.#asking.delete(id);
      }
    })();
    this.#asking.set(id, p);
    return p;
  }

  async #ask(req: ApprovalRequest, o: { noTimeout?: boolean } = {}): Promise<{ ok: boolean; checked: readonly string[] }> {
    if (!this.#o.openCard) return { ok: false, checked: [] };
    const opened = await this.#o.openCard(req);
    const ms = this.#o.cardTimeoutMs ?? CARD_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const ok = await (o.noTimeout ? opened.allowed : Promise.race([opened.allowed, new Promise<boolean>((r) => (timer = setTimeout(() => r(false), ms)))]));
      return { ok, checked: ok ? ((await opened.checked) ?? []) : [] };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async #key(g: GroupRecord): Promise<Ed25519Key | undefined> {
    const stored = await this.#o.store.get(groupKeyRef(g.id));
    return stored ? ed25519FromSecret(stored.value) : undefined;
  }

  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#chain.then(fn, fn);
    this.#chain = next.catch(() => undefined);
    return next;
  }

  /** A member device this keeper deals with: any paired, unrevoked device but this one. Phones are voting members of
   *  the group too (the controller's ruling); they never hold or take the lease, which only computers run. */
  #isMember(id: string): boolean {
    const d = this.#o.registry.get(id);
    return d !== undefined && d.revokedAt === undefined && id !== this.#o.registry.self().id;
  }

  #mustBeMember(id: string): void {
    if (!this.#isMember(id)) throw new ContractError("refused", "only a paired device speaks for the group");
  }

  #log(line: string): void {
    this.#o.log?.(`[group] ${line}`);
  }
}

/** The voters a change to `target` counts: those who vote now, not the target, and not the keys it admitted lately
 *  (a quorum's removal of it undoes those). */
export function eligibleVoters(members: GroupMember[], target: string, now: number): GroupMember[] {
  // Transitively, as lane I's service counts them: those keys can't co-sign either (403 not_voter).
  const lately = new Set(rolledBack(members, target, now).map((m) => m.key));
  return members.filter((m) => m.key !== target && m.votesFrom != null && m.votesFrom <= now && !lately.has(m.key));
}

/** The members a quorum's removal of `target` would roll back: the keys it admitted in the last 7 days, and theirs. */
export function rolledBack(members: GroupMember[], target: string, now: number): GroupMember[] {
  const since = now - ROLLBACK_MS;
  const out = new Map<string, GroupMember>();
  const walk = (k: string) => {
    for (const m of members) {
      if (out.has(m.key) || m.key === target || m.joinedAt < since || !(m.admittedBy ?? []).includes(k)) continue;
      out.set(m.key, m);
      walk(m.key);
    }
  };
  walk(target);
  return [...out.values()];
}

function sizeOf(g: GroupRecord): number {
  return g.size ?? 1 + Object.keys(g.members).length;
}

function deviceOfKey(g: GroupRecord, key: string): string | undefined {
  for (const [device, m] of Object.entries(g.members)) if (m.key === key) return device;
  return undefined;
}

function parseInfo(raw: unknown): GroupInfo | undefined {
  const p = raw as Partial<GroupInfo> | undefined;
  if (!p || typeof p !== "object") return undefined;
  const str = (x: unknown) => (typeof x === "string" ? x : null);
  return {
    group: str(p.group), key: str(p.key), size: typeof p.size === "number" && Number.isFinite(p.size) ? p.size : 0,
    account: p.account === true, recoveredFrom: str(p.recoveredFrom), proof: str(p.proof),
    ...(Array.isArray(p.left) ? { left: p.left.filter((x): x is string => typeof x === "string").slice(0, 64) } : {}),
    ...(typeof p.open === "object" && p.open !== null ? { open: Object.fromEntries(Object.entries(p.open).slice(0, 32).flatMap(([d, k]) => {
      const keys = Array.isArray(k) ? k.filter((x): x is string => typeof x === "string").slice(0, 8) : [];
      return keys.length > 0 ? [[d, keys]] : [];
    })) } : {}),
    ...(typeof p.phones === "object" && p.phones !== null ? { phones: Object.fromEntries(Object.entries(p.phones).filter((e): e is [string, string] => typeof e[1] === "string").slice(0, 64)) } : {}),
  };
}

// Keeps its old spelling on purpose: clients that keep the old name speak this value on the wire.
/** What a member signs with its group key to show it holds the key it names for its device. */
export function groupKeyStatement(group: string, device: string): Uint8Array {
  return utf8(`clover/group-key/1\n${group}\n${device}`);
}

/** The first `n` defined results of `ps`, as soon as they're in (or all there are, once every one has settled). */
async function firstN<T>(ps: Promise<T | undefined>[], n: number): Promise<T[]> {
  const out: T[] = [];
  if (n <= 0 || ps.length === 0) return out;
  return new Promise((resolve) => {
    let left = ps.length;
    for (const p of ps) {
      void p.then((v) => {
        if (v !== undefined && out.length < n) out.push(v);
        left--;
        if (out.length >= n || left === 0) resolve(out.slice());
      });
    }
  });
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
