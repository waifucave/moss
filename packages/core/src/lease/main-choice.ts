// Which computer is the main one (spec §6.4 "The main computer"): the one the user chose, otherwise one chosen for
// them. Kept in `<home>/lease/main.json` (no secret in it).
//
// * **Chosen automatically:** the always-on device. A headless server first, then a desktop; ties by device id, so every
//   computer that knows the same devices picks the same one. A cloud computer becomes main only after the user confirms
//   it (§9.2), so it's never picked automatically.
// * **The user's choice** is made on the chosen computer itself: there it's the user's own (their terminal, or a card
//   they answered), or a `peer.call` whose signed answer that computer checked (devices/rpc.ts). That computer then
//   tells its peers over the link that it's the main, and a peer takes only such a claim about the sender itself,
//   never one computer's word about another (`acceptClaim`). A claim grants nothing a member couldn't take anyway: any
//   member of the scope can take the lease from the handshake with `takeover`. What the claim decides is where a
//   takeover computer hands the bots back when that computer returns.
import { join } from "node:path";
import { Listeners, type Unsubscribe } from "../contracts/common";
import type { DeviceRecord } from "../contracts/device-registry";
import { jsonFileKept, readJsonFile, writeJsonFile } from "../devices/json-file";

export interface MainChoiceRecord {
  device: string;
  /** Shared time of the choice; the later of two wins. */
  at: number;
  /** Made here by the user (or by a signed answer checked here), or a peer's claim about itself. */
  via: "user" | "claim";
}

/** What `<home>/lease/main.json` holds: the person's choice (when one was made) and, beside it, the computer that last ran the bots.
 *  An older version reads the choice and ignores the field, and when it writes a choice it drops the field: nothing breaks, the field is
 *  taken as unknown (today's behaviour). */
export interface MainFile extends Partial<MainChoiceRecord> {
  /** The device that last ran the bots (this computer when it took the lease, another when this one learned it holds it): where the bots
   *  start again after a restart when the person chose no main, before the automatic one. Ruled 2026-12-15 by the controller. */
  lastRunner?: string;
}

export interface MainChoiceOptions {
  home: string;
  self: string;
  /** The paired devices (the registry's `list`). */
  devices(): DeviceRecord[];
  /** When a computer's home was first set up, as this computer knows it (`FileDeviceRegistry.since`); none for an older MOSS. */
  since?(id: string): number | undefined;
  /** The clock, for how long this engine has been running (`SINCE_WAIT_MS`). */
  now?(): number;
  /** How long the link to a computer has been up (ms). */
  linkAgeMs?(id: string): number | undefined;
}

/** How long a computer's date is waited for after it was paired before the lowest device id decides as it
 *  did before dates: an older MOSS never sends one. In that time no computer is the automatic main, so the one that runs the bots keeps them. */
export const SINCE_WAIT_MS = 15_000;

/** What `automaticMain` reads besides the devices. */
export interface RankOptions {
  since?(id: string): number | undefined;
  /** How long the link to a computer has been up (ms), undefined while it is down. */
  linkAgeMs?(id: string): number | undefined;
  /** How long this engine has been running (ms). */
  uptimeMs?(): number;
}

/** The automatic main: a headless server, then a desktop, by device id; never a cloud computer or a device with no
 *  core. Undefined when there is no such computer. */
export function automaticMain(devices: readonly DeviceRecord[], o: RankOptions = {}): string | undefined {
  const rank = (d: DeviceRecord) => (d.kind === "server" ? 0 : d.kind === "desktop" ? 1 : 9);
  const byId = (a: DeviceRecord, b: DeviceRecord) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const candidates = devices.filter((d) => d.runsCore && d.revokedAt === undefined && rank(d) < 9);
  candidates.sort((a, b) => rank(a) - rank(b) || byId(a, b));
  if (candidates.length === 0) return undefined;
  const best = rank(candidates[0]!);
  const group = candidates.filter((d) => rank(d) === best);
  if (group.length === 1 || o.since === undefined) return group[0]!.id;
  const dates = group.map((d) => o.since!(d.id));
  // Among computers of one rank the one set up first is the one already in use; the lower id breaks a tie.
  if (dates.every((x) => x !== undefined)) return [...group].sort((a, b) => o.since!(a.id)! - o.since!(b.id)! || byId(a, b))[0]!.id;
  // A date still on its way: nobody is the automatic main yet, so the computer that runs the bots keeps them.
  // Counted from the link coming up (each time), or, while it is down, from this engine's start: a computer paired long ago whose date never
  // arrives still keeps the runner for this long after a restart.
  const waiting = group.some((d, i) => {
    if (dates[i] !== undefined) return false;
    const age = o.linkAgeMs?.(d.id);
    return age !== undefined ? age < SINCE_WAIT_MS : (o.uptimeMs?.() ?? SINCE_WAIT_MS) < SINCE_WAIT_MS;
  });
  if (waiting) return undefined;
  // An older MOSS sent none: today's rule.
  return group[0]!.id;
}

export class MainChoice {
  readonly #o: MainChoiceOptions;
  readonly #path: string;
  readonly #listeners = new Listeners<string | null>();
  #record: MainChoiceRecord | undefined;
  /** The person's choice of this computer, while the drive still takes it. */
  #coming: MainChoiceRecord | undefined;
  #making: Promise<void> = Promise.resolve();
  #lastRunner: string | undefined;
  readonly #born: number;

  constructor(o: MainChoiceOptions) {
    this.#o = o;
    this.#born = o.now?.() ?? Date.now();
    this.#path = join(o.home, "lease", "main.json");
    const saved = readJsonFile<MainFile>(this.#path);
    if (saved && typeof saved.device === "string" && typeof saved.at === "number" && (saved.via === "user" || saved.via === "claim")) this.#record = { device: saved.device, at: saved.at, via: saved.via };
    // A missing or unreadable field is today's behaviour.
    if (saved && typeof saved.lastRunner === "string" && saved.lastRunner !== "") this.#lastRunner = saved.lastRunner;
  }

  #automatic(devices: readonly DeviceRecord[]): string | undefined {
    return automaticMain(devices, {
      ...(this.#o.since ? { since: (id: string) => this.#o.since!(id) } : {}),
      ...(this.#o.linkAgeMs ? { linkAgeMs: (id: string) => this.#o.linkAgeMs!(id) } : {}),
      uptimeMs: () => (this.#o.now?.() ?? Date.now()) - this.#born,
    });
  }

  /** Whether `a` is the better main than `b` among computers of one rank: the earlier setup date, then the lower id; with a date missing, the
   *  lower id (today's rule). Used where two computers start the bots at the same instant. */
  ranksBefore(a: string, b: string): boolean {
    const x = this.#o.since?.(a);
    const y = this.#o.since?.(b);
    if (x !== undefined && y !== undefined && x !== y) return x < y;
    return a < b;
  }

  /** This computer's own setup date, as it announces it. */
  ownSince(): number | undefined {
    return this.#o.since?.(this.#o.self);
  }

  /** Whether `a` is the better keeper than `b` on what each says about ITSELF: the earlier announced date, then the lower id (with either date
   *  missing, the lower id alone). Both computers read the same two pairs, so they always agree. */
  static ranksBeforeAnnounced(a: { id: string; since?: unknown }, b: { id: string; since?: unknown }): boolean {
    const x = typeof a.since === "number" ? a.since : undefined;
    const y = typeof b.since === "number" ? b.since : undefined;
    if (x !== undefined && y !== undefined && x !== y) return x < y;
    return a.id < b.id;
  }

  /** The dates this computer knows changed: the ranking is read again. */
  datesChanged(): void {
    this.#listeners.emit(this.current());
  }

  /** The computer that last ran the bots, while it is still a paired computer (or this one); undefined when none is known. */
  lastRunner(): string | undefined {
    const l = this.#lastRunner;
    if (l === undefined) return undefined;
    if (l === this.#o.self) return l;
    return this.#o.devices().some((d) => d.id === l && d.runsCore && d.revokedAt === undefined) ? l : undefined;
  }

  /** This computer took the lease, or learned that another computer holds it or was made the main: remembered, so that after a restart the
   *  bots start again where they ran. Nothing else changes. */
  noteRunner(device: string): void {
    if (device === "" || device === this.#lastRunner) return;
    this.#lastRunner = device;
    void this.#write();
  }

  /** Who should run the bots when nobody holds the lease: the computer the person chose, else the one that last ran them, else the automatic one. */
  expected(): string | null {
    const devices = this.#o.devices();
    const r = this.#record;
    if (r && devices.some((d) => d.id === r.device && d.runsCore && d.revokedAt === undefined)) return r.device;
    return this.lastRunner() ?? this.#automatic(devices) ?? null;
  }

  /** The record, if a choice was made (here or by a peer's claim). */
  record(): MainChoiceRecord | undefined {
    return this.#record ? { ...this.#record } : undefined;
  }

  /** The main computer now: the choice while the device is still a paired computer, else the automatic one. */
  current(): string | null {
    const devices = this.#o.devices();
    const r = this.#record;
    if (r && devices.some((d) => d.id === r.device && d.runsCore && d.revokedAt === undefined)) return r.device;
    return this.#automatic(devices) ?? null;
  }

  /** Whether this computer is the main one now. */
  isSelf(): boolean {
    return this.current() === this.#o.self;
  }

  /** Whether the current main was chosen by the user (rather than automatically). */
  chosen(): boolean {
    const r = this.#record;
    return r !== undefined && this.current() === r.device;
  }

  /** The user made this computer the main one (here, or by an answer this computer checked): followed and told once the drive holds it. Until then,
   *  and when the drive refuses it, the choice is as it was (nothing starts the bots for a choice nobody has heard of). */
  chooseSelf(at: number): Promise<MainChoiceRecord> {
    const choosing = this.#choose(at);
    this.#making = choosing.then(() => undefined, () => undefined);
    return choosing;
  }

  async #choose(at: number): Promise<MainChoiceRecord> {
    // Later than any choice this computer knows, so its claim wins at every peer even within the same millisecond.
    const mine: MainChoiceRecord = { device: this.#o.self, at: Math.max(Math.floor(at), (this.#newest()?.at ?? 0) + 1), via: "user" };
    this.#coming = mine;
    try {
      await this.#write();
    } catch (err) {
      if (this.#coming === mine) {
        this.#coming = undefined;
        void this.#write();
      }
      throw err;
    }
    // (A later choice may have come meanwhile: it stands.)
    if (this.#coming === mine) {
      this.#coming = undefined;
      this.#record = mine;
      this.#listeners.emit(this.current());
    }
    return mine;
  }

  /** The choice this computer has, or the later one the drive still takes. */
  #newest(): MainChoiceRecord | undefined { return this.#coming ?? this.#record; }

  /** Resolves once the choice stands: at once, or when the drive has taken or refused the one being made. */
  made(): Promise<void> { return this.#making; }

  /** Resolves once the drive holds the choice as it is now. */
  kept(): Promise<void> { return jsonFileKept(this.#path); }

  /** A peer says it is the main one. Taken only about the sender itself, from a paired computer, and only when later
 *   than the choice this computer has. Two choices made in the same millisecond are decided by the device id, the same
 *   way on both computers (the lower id is the main), so exactly one of the two keeps the bots. */
  acceptClaim(from: string, at: number): boolean {
    if (!Number.isFinite(at) || from === this.#o.self) return false;
    if (!this.#o.devices().some((d) => d.id === from && d.runsCore && d.revokedAt === undefined)) return false;
    const newest = this.#newest();
    if (newest && (newest.at > at || (newest.at === at && !(from < newest.device)))) return false;
    this.#coming = undefined;
    this.#set({ device: from, at, via: "claim" });
    return true;
  }

  /** The device was revoked or unpaired: the automatic choice applies again. */
  forget(device: string): void {
    if (this.#record?.device !== device) return;
    this.#record = undefined;
    void this.#write();
    this.#listeners.emit(this.current());
  }

  watch(fn: (main: string | null) => void): Unsubscribe {
    return this.#listeners.add(fn);
  }

  #write(): Promise<void> {
    return writeJsonFile(this.#path, { ...(this.#newest() ?? {}), ...(this.#lastRunner === undefined ? {} : { lastRunner: this.#lastRunner }) });
  }

  #set(r: MainChoiceRecord): void {
    this.#record = r;
    void this.#write();
    this.#listeners.emit(this.current());
  }
}
