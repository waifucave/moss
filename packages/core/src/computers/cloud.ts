// Cloud computers (spec §9.2; plan §4 J, M3): a cloud computer is a plugin folder that contributes `computer` (its
// provider, size and region). This is the core's side: it notices the folders, asks the user before it creates,
// resizes or deletes a VM, has the folder's provider plugin (`computerProviders`) do it, and hands the VM a pairing
// token that works once (#254's review and the controller's rulings throughout).
//
// * Only the main computer acts: the one whose lease (lane H's) lets it act now (`CloudAuthority`). Its tenure (the
//   lease's scope and epoch) is taken when a change starts and looked at again after the user's card answer and
//   right before each provider call: an answer that comes after this computer lost the lease does nothing.
// * The cloud is the source of truth. Every VM carries the `moss-computer` label with its folder's id; before a VM
//   is made, the provider is asked for one with that label, and one that exists is adopted, never made twice. A new
//   main finds every VM the same way. `cloud.json` is only a cache: a `creating` entry, with its label, is written
//   before the provider is asked to create, and settled from the provider afterwards. A resize or a delete names the
//   instance by its id and its label, and the provider plugin acts only when the two match: never on a bare name.
// * A pairing token works once, for an hour, and is bound to the tenure that minted it. Its hash and expiry are kept
//   in the main's home (`pairing.json`, 0600), so a restart keeps them; the token itself goes only into the VM's
//   cloud-init. A VM still unpaired when its token expired, or when the main changed, gets a "pair again" card, which
//   deletes the empty VM and makes it again with a new token: nothing new is pushed into a running VM. Lane H's
//   authenticated pairing door consumes the token (`CloudPairingDoor`), binding it to the device that presented it.
// * Nothing here talks to a cloud: the provider plugins do, with the user's own credentials through the core's keyed
//   fetch. The tests use fakes; no real VM is made until the live gates.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { COMPUTER_NAME_RE, pluginIdToSegment } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";

/** The label every cloud computer's VM carries, with its folder's id (`/` written `--`). */
export const CLOUD_LABEL = "moss-computer";

/** The label value for a folder: its id, `/` written `--`, which both clouds take as a label value (lower case,
 *  digits and `-`); one over their 63 characters is written `h-` and the first 40 hex digits of its SHA-256. */
export const cloudLabelOf = (folder: string): string => {
  const seg = pluginIdToSegment(folder);
  return seg.length <= 63 ? seg : `h-${createHash("sha256").update(seg).digest("hex").slice(0, 40)}`;
};

/** A cloud computer's folder, as its `computer` contribution says (the plugin SDK's `ComputerSchema`). */
export interface CloudFolder {
  /** The plugin folder that contributes it, e.g. `computer-hetzner-1`. */
  folder: string;
  provider: string;
  name: string;
  size: string;
  region: string;
  image?: string;
  makeMain?: "ask" | "no";
  onRemove?: "ask" | "keep";
}

/** A VM as its provider lists it. */
export interface CloudInstance {
  serverId: string;
  /** Its `moss-computer` label. */
  label: string;
  region: string;
  size?: string;
  state: "creating" | "running" | "off" | "gone";
  address?: string;
}

/** What a provider plugin's `computerProviders` handler does (lane J's proposal for the point's shape). Every call but
 *  `create` and `list` names the instance by its id and its label, and the plugin acts only when the instance there
 *  carries that label. */
export interface CloudProviderHandler {
  /** Creates the VM with `userData` (cloud-init), the `moss-computer` label set to `label`, and no cloud identity. */
  create(args: { name: string; size: string; region: string; image?: string; userData: string; label: string }, ctx?: { signal?: AbortSignal }): Promise<{ serverId: string; address?: string }>;
  /** The VMs carrying the `moss-computer` label: with that value, or any value when `label` is left out. */
  list(args: { label?: string }, ctx?: { signal?: AbortSignal }): Promise<CloudInstance[]>;
  resize(args: { serverId: string; label: string; region: string; size: string }, ctx?: { signal?: AbortSignal }): Promise<void>;
  delete(args: { serverId: string; label: string; region: string }, ctx?: { signal?: AbortSignal }): Promise<void>;
  status(args: { serverId: string; label: string; region: string }, ctx?: { signal?: AbortSignal }): Promise<{ state: CloudInstance["state"]; address?: string }>;
  /** The VM has paired: clear what it was handed where the cloud allows (Google Cloud's `user-data`). */
  paired?(args: { serverId: string; label: string; region: string }, ctx?: { signal?: AbortSignal }): Promise<void>;
}

/** Whether this computer may act as the main computer now, and under which tenure (lane H's lease: its scope and
 *  epoch). */
export interface CloudAuthority {
  canAct(): boolean;
  /** `<scope>:<epoch>` while this computer holds the lease; undefined otherwise. */
  tenure(): string | undefined;
  /** How many times this computer has stopped holding the lease since it started (a hand-over). A token made while this
   *  computer was alone (scope `-`) is accepted after the group is founded only while this is unchanged: the founding is
   *  no hand-over, a hand-over and a return is. Absent, 0 always. */
  handovers?(): number;
}

/** How a card ended: `true` the user approved, `false` the user declined, `"unanswered"` nobody answered (the card was
 *  withdrawn, closed as stale, or the daemon stopped). Only a decline is the user's "no": a card that was never
 *  answered is asked again on a later pass and never read as "keep this VM", which would leave a billed VM hidden for
 *  good (the controller's ruling on #290; `approvals/cloud-cards.ts`). */
export type CloudAnswer = boolean | "unanswered";

/** The cards the user answers (lane C's broker shows them; any of the user's devices). */
export type CloudCard =
  | { kind: "cloud-create"; name: string; provider: string; size: string; region: string; folder: string; image?: string }
  | { kind: "cloud-resize"; name: string; provider: string; from: string; to: string; image?: string }
  | { kind: "cloud-delete"; name: string; provider: string; why: "folder-removed" | "asked" }
  | { kind: "cloud-repair"; name: string; provider: string; why: "token-expired" | "main-changed"; image?: string }
  | { kind: "cloud-make-main"; name: string }
  | { kind: "cloud-provider-removal"; provider: string; machines: string[]; action?: "switch-off" };

/** A VM's own state, as this main last saw it: a cache, settled from the provider. */
export interface CloudVm {
  name: string;
  folder: string;
  provider: string;
  label: string;
  /** Unknown while a create is in flight. */
  serverId?: string;
  region: string;
  size: string;
  address?: string;
  state: "creating" | "created" | "paired" | "deleting";
  createdAt: number;
  /** The device that paired with its token (lane H's pairing door). */
  device?: string;
}

export interface CloudState {
  vms: CloudVm[];
  /** Labels of VMs whose folder went and that the user chose to keep, or whose folder said `keep`. */
  kept: string[];
  /** Pairing tokens, by hash: never the token itself. */
  tokens: { hash: string; computer: string; expiresAt: number; tenure: string; handovers?: number }[];
}

export interface CloudStateStore {
  load(): CloudState;
  save(state: CloudState): void;
}

/** How long a removal question's answer, given after the wait ended, is still the person's answer for the next try. Ten
 *  minutes: long enough for "answer the card, then remove the plugin again" (the person walks to the card, answers, goes
 *  back), short enough that a "Delete them" never waits for a removal attempted hours or days later, for which the only
 *  card would be the plain plugin-removal card. */
export const REMOVAL_ANSWER_MAX_AGE_MS = 10 * 60_000;

/** The longest image name a folder may name: the create card shows it whole, so one it could not show is refused. */
export const CLOUD_IMAGE_MAX = 512;

/** What a VM of a custom image (not MOSS's own) is handed: nothing of MOSS's, no join ticket and no install. The person
 *  pairs it themselves, with the four words; MOSS never confirms such a pairing for them. */
export const CUSTOM_IMAGE_USER_DATA = "#cloud-config\n{}\n";

const EMPTY: CloudState = { vms: [], kept: [], tokens: [] };

/** `<MOSS home>/computers/cloud.json`, 0600, written whole: names, ids, labels and token hashes, never a credential
 *  or a token. */
export class FileCloudStateStore implements CloudStateStore {
  readonly #path: string;
  readonly #log: ((line: string) => void) | undefined;
  constructor(mossHome: string, log?: (line: string) => void) {
    this.#path = join(mossHome, "computers", "cloud.json");
    this.#log = log;
  }
  load(): CloudState {
    try {
      return this.#read();
    } catch {
      return structuredClone(EMPTY);
    }
  }
  /** `load`, but only a file that isn't there is an empty state: a file that can't be read, isn't JSON or has the wrong
   *  shape throws, so a check that must know whether machines are listed never reads damage as "none". */
  loadStrict(): CloudState {
    try {
      return this.#read(true);
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return structuredClone(EMPTY);
      throw e;
    }
  }
  #read(strict = false): CloudState {
    const v = JSON.parse(readFileSync(this.#path, "utf8")) as Partial<CloudState>;
    if (strict && (v === null || typeof v !== "object" || !Array.isArray(v.vms) || (v.kept !== undefined && !Array.isArray(v.kept)) || (v.tokens !== undefined && !Array.isArray(v.tokens)))) {
      throw new Error("cloud.json isn't the shape MOSS writes");
    }
    // A name is shown in the engine's own sentences (the removal question and its note): a hand-edited file can't put text in them.
    // A dropped record is logged by its position, never by the text that failed.
    const all = Array.isArray(v.vms) ? v.vms : [];
    const vms = all.filter((m, i) => {
      const ok = typeof m?.name === "string" && COMPUTER_NAME_RE.test(m.name);
      if (!ok) this.#log?.(`cloud.json: machine record ${i + 1} dropped (its name isn't an environment name)`);
      return ok;
    });
    return { vms, kept: Array.isArray(v.kept) ? v.kept : [], tokens: Array.isArray(v.tokens) ? v.tokens : [] };
  }
  save(state: CloudState): void {
    mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
    const tmp = `${this.#path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(tmp, this.#path);
  }
}

const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const equal = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Pairing tokens that work once (§9.2 "Safety"): 32 random bytes, kept only as a hash with its expiry and the tenure
 *  that minted it, in the state store, until used or expired. */
export class PairingTokens {
  readonly #clock: { now(): number };
  readonly #ttlMs: number;
  readonly #state: () => CloudState;
  readonly #save: () => void;

  constructor(o: { clock: { now(): number }; ttlMs?: number; state?: () => CloudState; save?: () => void }) {
    this.#clock = o.clock;
    this.#ttlMs = o.ttlMs ?? 60 * 60 * 1000;
    const own = structuredClone(EMPTY);
    this.#state = o.state ?? (() => own);
    this.#save = o.save ?? (() => {});
  }

  /** A new token for `computer` under `tenure`; any earlier one for it stops working. */
  mint(computer: string, tenure = "", handovers = 0): string {
    const s = this.#state();
    s.tokens = s.tokens.filter((t) => t.computer !== computer);
    const token = randomBytes(32).toString("base64url");
    s.tokens.push({ hash: hash(token), computer, expiresAt: this.#clock.now() + this.#ttlMs, tenure, handovers });
    this.#save();
    return token;
  }

  /** Takes back every token for `computer` (the VM it was for was never made). */
  revoke(computer: string): void {
    const s = this.#state();
    s.tokens = s.tokens.filter((t) => t.computer !== computer);
    this.#save();
  }

  /** The computer a token was made for, once, under the same tenure; null for an unknown, used, expired or another
   *  tenure's token. */
  consume(token: string, tenure = "", handovers = 0): string | null {
    if (typeof token !== "string" || token.length < 32 || token.length > 128) return null;
    const s = this.#state();
    const h = hash(token);
    const i = s.tokens.findIndex((t) => equal(t.hash, h));
    if (i < 0) return null;
    const [t] = s.tokens.splice(i, 1);
    this.#save();
    return t!.expiresAt >= this.#clock.now() && this.#tenureHolds(t!, tenure, handovers) ? t!.computer : null;
  }

  /** Whether `computer` has a token still good under `tenure` (the same rule as `consume`). */
  waiting(computer: string, tenure = "", handovers = 0): boolean {
    const now = this.#clock.now();
    return this.#state().tokens.some((t) => t.computer === computer && t.expiresAt >= now && this.#tenureHolds(t, tenure, handovers));
  }

  /** A token is bound to the lease it was made under: the same scope and epoch. One exception, for the group's own
   *  founding: a token made while this computer was alone (no scope, `-:<epoch>`) still holds after the VM's pairing
   *  founded the group (the scope appears, the epochs start again) as long as this computer has not handed the lease over
   *  since it was made (`handovers` unchanged): the same holder, with no hand-over in between. A hand-over and a return
   *  makes the token another tenure's, refused. */
  #tenureHolds(t: { tenure: string; handovers?: number }, tenure: string, handovers: number): boolean {
    return t.tenure === tenure || (t.tenure.startsWith("-:") && (t.handovers ?? 0) === handovers);
  }
}

/** What lane H's authenticated pairing door calls when a device presents a cloud computer's token: the computer it
 *  was made for, bound to that device, once; null when the token doesn't hold. */
export interface CloudPairingDoor {
  consume(token: string, device: string): Promise<{ computer: string } | null>;
}

export interface CloudComputersOptions {
  clock: { now(): number };
  store: CloudStateStore;
  /** A `computerProviders` handler by id (lane D's plugin host). */
  provider: (id: string) => CloudProviderHandler | undefined;
  /** The installed providers' ids, to find every VM with the label (a removed folder's too). */
  providerIds: () => string[];
  /** The lease: only the main computer acts (lane H). */
  authority: CloudAuthority;
  /** Shows the user a card and gives back how it ended (lane C's broker). A plain boolean is the user's answer. */
  confirm: (card: CloudCard) => Promise<CloudAnswer>;
  /** The official image's cloud-init for a VM (`image.ts`): its name, and the main's own single-use token for this one
   *  pairing (it never goes into the VM: it only binds the pairing the cloud-init's ticket opens to this VM). It may
   *  refuse (throw) when the image can't be made yet (no pinned download); then nothing is created and nothing is billed.
   *  Called ONLY for MOSS's own image: a folder naming another image gets no ticket (`CUSTOM_IMAGE_USER_DATA`). */
  userData: (o: { name: string; token: string }) => string | Promise<string>;
  /** Gives up the join ticket `userData` offered for `name` (cancels its pairing): called on every path where the VM
   *  that ticket was for will not exist (a create that threw and left no VM, a revoked token, a lost lease). */
  dropTicket?: (name: string) => void;
  /** Throws, with a plain reason, when the image can't be made at all in this build (no pinned download): asked BEFORE
   *  the create card, so the person is never asked to approve a VM that cannot be made. Nothing is billed or begun. */
  imageReady?: () => void;
  /** Whether a computer of that name is in the tree, paired (lane H's device list). */
  isPaired?: (name: string) => boolean;
  /** Makes a computer the main one (lane H's main election). */
  makeMain?: (name: string) => Promise<void>;
  /** How long a `creating` entry waits for its provider before it is looked up again (default 15 minutes). */
  createWaitMs?: number;
  /** How long removing a provider plugin waits for the person's answer about its machines before it stops with "answer
   *  the card, then remove it again" (default 2 minutes). The card stays open, and the answer is used on the next try. */
  removalWaitMs?: number;
  /** How long an answer to that question, given AFTER the wait ended, may still be used by the next try (default
   *  `REMOVAL_ANSWER_MAX_AGE_MS`). */
  removalAnswerMaxAgeMs?: number;
  log?: (line: string) => void;
}

export interface ReconcileResult {
  created: string[];
  adopted: string[];
  resized: string[];
  deleted: string[];
  repaired: string[];
  declined: string[];
  failed: { name: string; reason: string }[];
}

const emptyResult = (): ReconcileResult => ({ created: [], adopted: [], resized: [], deleted: [], repaired: [], declined: [], failed: [] });

/** The core's side of cloud computers, on the main computer. */
export class CloudComputers {
  readonly #o: CloudComputersOptions;
  readonly #state: CloudState;
  readonly pairing: PairingTokens;
  /** The state as last read or written (JSON), to write only a change. */
  #saved: string;
  /** The removal questions asked and not yet used, by the machines they name: a card answered after the wait ended is
   *  not asked again. */
  readonly #removalAsks = new Map<string, { ask: Promise<CloudAnswer>; answeredAt?: number }>();
  /** One change per computer at a time. */
  readonly #busy = new Set<string>();

  constructor(o: CloudComputersOptions) {
    this.#o = o;
    this.#state = o.store.load();
    this.#saved = JSON.stringify(this.#state);
    this.pairing = new PairingTokens({ clock: o.clock, state: () => this.#state, save: () => this.#save() });
  }

  list(): CloudVm[] {
    return this.#state.vms.map((v) => ({ ...v }));
  }

  get(name: string): CloudVm | undefined {
    const v = this.#state.vms.find((x) => x.name === name);
    return v ? { ...v } : undefined;
  }

  /** Brings the VMs in line with the folders there are now, on the main computer only. `held` names folders that are
   *  there but off or waiting for the user's OK: their VMs are left alone. One folder's failure doesn't stop the rest;
   *  it is in `failed`. */
  async reconcile(folders: readonly CloudFolder[], held: ReadonlySet<string> = new Set()): Promise<ReconcileResult> {
    const out = emptyResult();
    const tenure = this.#o.authority.tenure();
    if (!this.#o.authority.canAct() || tenure === undefined) return out;
    const attempt = async (name: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        out.failed.push({ name, reason });
        this.#o.log?.(`cloud environment ${name}: ${reason}`);
      }
    };
    for (const f of folders) {
      if (f.onRemove === "keep") this.#keep(cloudLabelOf(f.folder));
      else this.#unkeep(cloudLabelOf(f.folder));
    }
    // What the clouds say: every VM with the label, per installed provider. A provider that can't be asked leaves
    // its VMs alone this time (nothing made, nothing deleted).
    const found = new Map<string, { provider: string; vm: CloudInstance }>();
    const unreachable = new Map<string, string>();
    for (const id of new Set([...this.#o.providerIds(), ...folders.map((f) => f.provider), ...this.#state.vms.map((v) => v.provider)])) {
      const p = this.#o.provider(id);
      if (!p) {
        unreachable.set(id, `no environment provider ${id}`);
        continue;
      }
      try {
        for (const vm of await p.list({})) if (vm.state !== "gone") found.set(vm.label, { provider: id, vm });
      } catch (e) {
        unreachable.set(id, `the environment provider ${id} couldn't be asked for its VMs (${(e as Error).message}); nothing was changed`);
        this.#o.log?.(`cloud provider ${id} can't be asked for its VMs: ${(e as Error).message}`);
      }
    }
    const seen = new Set<string>();
    for (const f of folders) {
      const label = cloudLabelOf(f.folder);
      seen.add(label);
      await attempt(f.name, async () => {
        if (!COMPUTER_NAME_RE.test(f.name)) throw new ContractError("invalid", `${f.name} isn't an environment name`);
        // The card shows the whole image name (the yes is bound to it); a name too long to show whole is refused, never cut.
        if (f.image !== undefined && Array.from(f.image).length > CLOUD_IMAGE_MAX) throw new ContractError("invalid", `${f.name}'s image name is longer than ${CLOUD_IMAGE_MAX} characters`);
        const why = unreachable.get(f.provider);
        if (why) throw new ContractError("not_installed", why);
        const other = this.#state.vms.find((v) => v.name === f.name && v.label !== label);
        if (other) throw new ContractError("conflict", `${f.name} is ${other.folder}'s environment already`);
        const renamed = this.#state.vms.find((v) => v.label === label && v.name !== f.name);
        if (renamed) throw new ContractError("conflict", `${f.folder}'s environment is ${renamed.name}; rename it in the tree, not in its folder`);
        const there = found.get(label);
        if (there) {
          const vm = this.#adopt(f, label, there.vm, out);
          if (vm.state === "deleting") return;
          if (vm.size !== f.size) {
            (await this.#resize(vm, f.size, tenure, f.image) ? out.resized : out.declined).push(f.name);
            return;
          }
          // A custom image gets no join ticket and no token (the person pairs it themselves), so "no token waiting" is
          // not a reason to pair it again.
          if (vm.state !== "paired" && f.image === undefined && !this.pairing.waiting(f.name, tenure, this.#o.authority.handovers?.() ?? 0)) {
            const why = this.#minted(f.name) ? "token-expired" : "main-changed";
            (await this.#repair(f, vm, why, tenure) ? out.repaired : out.declined).push(f.name);
          }
          return;
        }
        // None with the label. A create in flight (this main's, or one that crashed) waits for its provider.
        const pending = this.#state.vms.find((v) => v.label === label);
        if (pending?.state === "creating" && this.#o.clock.now() - pending.createdAt < (this.#o.createWaitMs ?? 15 * 60_000)) return;
        if (pending) this.#drop(pending.name);
        const made = await this.#create(f, label, tenure);
        if (made !== "exists") (made === "created" ? out.created : out.declined).push(f.name);
      });
    }
    // VMs with the label whose folder is gone: unless held, kept, or their provider couldn't be asked.
    for (const [label, { provider, vm }] of found) {
      if (seen.has(label) || this.#state.kept.includes(label)) continue;
      const cached = this.#state.vms.find((v) => v.label === label);
      if (held.has(cached?.folder ?? "") || [...held].some((h) => cloudLabelOf(h) === label)) continue;
      const name = cached?.name ?? label;
      await attempt(name, async () => {
        const answer = await this.#delete({ name, label, provider, serverId: vm.serverId, region: vm.region }, "folder-removed", tenure);
        if (answer === "yes") out.deleted.push(name);
        else {
          // Only the user's "keep it" is remembered; a card nobody answered is asked again on the next pass.
          if (answer === "no") this.#keep(label);
          out.declined.push(name);
        }
      });
    }
    // Cached VMs the clouds no longer have (and that no folder names): gone.
    for (const v of [...this.#state.vms]) {
      if (unreachable.has(v.provider) || seen.has(v.label) || found.has(v.label)) continue;
      this.#drop(v.name);
      // The machine is gone: its join pairing (open for its hour) and its token go with it.
      this.#unmint(v.name);
    }
    // Machines whose provider isn't there (its plugin is off or gone): MOSS can't manage them, and they may still bill.
    // Said plainly on every pass, never silently (the controller's ruling: never leave machines billing unannounced).
    for (const v of this.#state.vms) {
      if (v.state === "deleting" || !unreachable.has(v.provider) || this.#o.provider(v.provider) !== undefined) continue;
      const reason = `the provider ${v.provider} isn't installed or is off, so MOSS can no longer manage ${v.name}: it may still be running and billing; delete it in the provider's own console`;
      const at = out.failed.findIndex((x) => x.name === v.name);
      if (at >= 0) out.failed[at] = { name: v.name, reason };
      else out.failed.push({ name: v.name, reason });
    }
    this.#save();
    return out;
  }

  /** Deletes a VM: always the user's card first, whatever the folder says. */
  async delete(name: string, why: "folder-removed" | "asked" = "asked"): Promise<boolean> {
    const tenure = this.#mustAct();
    const vm = this.#state.vms.find((v) => v.name === name);
    if (!vm) throw new ContractError("not_found", `no cloud environment ${name}`);
    const p = this.#provider(vm.provider);
    const there = (await p.list({ label: vm.label })).find((x) => x.label === vm.label && x.state !== "gone");
    if (!there) {
      this.#drop(name);
      this.#unmint(name);
      this.#save();
      return true;
    }
    return (await this.#delete({ name, label: vm.label, provider: vm.provider, serverId: there.serverId, region: there.region }, why, tenure)) === "yes";
  }

  /** Lane H's pairing door, when a device presents a VM's token: the computer it was made for, once, under this main's
   *  tenure, bound to that device. Then the cloud is told to clear what it handed the VM, and the user is asked
   *  whether to make it the main computer, unless its folder said `no`. */
  door(folders: () => readonly CloudFolder[]): CloudPairingDoor {
    return {
      consume: async (token, device) => {
        const tenure = this.#o.authority.tenure();
        if (!this.#o.authority.canAct() || tenure === undefined) return null;
        const name = this.pairing.consume(token, tenure, this.#o.authority.handovers?.() ?? 0);
        if (!name) return null;
        const vm = this.#state.vms.find((v) => v.name === name);
        if (!vm) return null;
        vm.state = "paired";
        vm.device = device;
        this.#save();
        const p = this.#o.provider(vm.provider);
        if (p?.paired && vm.serverId) {
          await p.paired({ serverId: vm.serverId, label: vm.label, region: vm.region }).catch((e: Error) => this.#o.log?.(`cloud environment ${name}: its user-data wasn't cleared (${e.message})`));
        }
        const folder = folders().find((f) => f.name === name);
        if (folder?.makeMain !== "no" && this.#o.makeMain && (await this.#o.confirm({ kind: "cloud-make-main", name })) === true && this.#stillMain(tenure)) {
          await this.#o.makeMain(name);
        }
        return { computer: name };
      },
    };
  }

  #adopt(f: CloudFolder, label: string, i: CloudInstance, out: ReconcileResult): CloudVm {
    let vm = this.#state.vms.find((v) => v.label === label);
    const paired = this.#o.isPaired?.(f.name) ?? false;
    if (!vm) {
      vm = {
        name: f.name, folder: f.folder, provider: f.provider, label, serverId: i.serverId, region: i.region, size: i.size ?? f.size,
        ...(i.address ? { address: i.address } : {}), state: paired ? "paired" : "created", createdAt: this.#o.clock.now(),
      };
      this.#state.vms.push(vm);
      out.adopted.push(f.name);
    } else {
      vm.serverId = i.serverId;
      vm.region = i.region;
      if (i.size) vm.size = i.size;
      if (i.address) vm.address = i.address;
      if (vm.state === "creating") vm.state = "created";
      if (paired && vm.state !== "deleting") vm.state = "paired";
    }
    return vm;
  }

  /** `exists`: the cloud has one with the label by now (another main's), adopted on the next pass: never two. */
  async #create(f: CloudFolder, label: string, tenure: string): Promise<"created" | "declined" | "exists"> {
    return this.#one(f.name, async () => {
      const p = this.#provider(f.provider);
      // The image the card shows is the image the create uses: read once, here (a folder naming another image later is a
      // change that asks again). Only MOSS's own image (none named) gets a join ticket; any other is the person's to pair.
      const image = f.image;
      const own = image === undefined;
      if (own) this.#o.imageReady?.();
      // THE OK BEFORE ANYTHING IS MADE OR BILLED: no provider call that creates happens unless the user approved this card.
      if ((await this.#o.confirm({ kind: "cloud-create", name: f.name, provider: f.provider, size: f.size, region: f.region, folder: f.folder, ...(image !== undefined ? { image } : {}) })) !== true) return "declined";
      this.#guard(tenure);
      if ((await p.list({ label })).some((x) => x.label === label && x.state !== "gone")) return "exists";
      // The VM's image first: when it can't be made (no pinned download yet), nothing is written and nothing is made.
      const userData = await this.#image(f.name, tenure, own);
      // Written before the provider is asked, with its label, so a crash in between is settled from the cloud.
      const vm: CloudVm = { name: f.name, folder: f.folder, provider: f.provider, label, region: f.region, size: f.size, state: "creating", createdAt: this.#o.clock.now() };
      try {
        this.#guard(tenure);
        this.#state.vms.push(vm);
        this.#save();
      } catch (e) {
        this.#unmint(f.name);
        throw e;
      }
      await this.#made(p, vm, () => p.create({ name: f.name, size: f.size, region: f.region, ...(image !== undefined ? { image } : {}), userData, label }));
      return "created";
    });
  }

  /** The VM's cloud-init with a new single-use pairing token in it. When the image can't be made the token is revoked
   *  again, so none is left that no VM carries. */
  async #image(name: string, tenure: string, own = true): Promise<string> {
    // Not MOSS's own image: no token, no ticket, nothing for the main to confirm by itself (the person pairs it).
    if (!own) return CUSTOM_IMAGE_USER_DATA;
    const token = this.pairing.mint(name, tenure, this.#o.authority.handovers?.() ?? 0);
    try {
      return await this.#o.userData({ name, token });
    } catch (e) {
      this.#unmint(name);
      throw e;
    }
  }

  /** Takes back this VM's token and its join ticket (the pairing the ticket opened is cancelled): one pending pairing
   *  per VM, and none left when no VM carries it. */
  #unmint(name: string): void {
    this.pairing.revoke(name);
    try {
      this.#o.dropTicket?.(name);
    } catch (e) {
      this.#o.log?.(`cloud environment ${name}: its join ticket wasn't given up (${(e as Error).message})`);
    }
  }

  /** Settles a `creating` entry from the provider's answer. When the create throws, the cloud is asked by label at
   *  once: none there drops the entry (a retry may ask again); one there, or no answer, leaves it `creating`, settled
   *  by the next pass's lookup. */
  async #made(p: CloudProviderHandler, vm: CloudVm, create: () => Promise<{ serverId: string; address?: string }>): Promise<void> {
    let made: { serverId: string; address?: string };
    try {
      made = await create();
    } catch (e) {
      const there = await p.list({ label: vm.label }).then((l) => l.some((x) => x.label === vm.label && x.state !== "gone"), () => true);
      if (!there) {
        this.#drop(vm.name);
        this.#save();
        this.#unmint(vm.name);
      }
      throw e;
    }
    vm.serverId = made.serverId;
    if (made.address) vm.address = made.address;
    vm.state = "created";
    this.#save();
  }

  async #resize(vm: CloudVm, size: string, tenure: string, image?: string): Promise<boolean> {
    return this.#one(vm.name, async () => {
      if ((await this.#o.confirm({ kind: "cloud-resize", name: vm.name, provider: vm.provider, from: vm.size, to: size, ...(image !== undefined ? { image } : {}) })) !== true) return false;
      this.#guard(tenure);
      await this.#provider(vm.provider).resize({ serverId: vm.serverId!, label: vm.label, region: vm.region, size });
      vm.size = size;
      this.#save();
      return true;
    });
  }

  /** Pair again: the VM is still empty (unpaired) and its token is gone, so it is deleted and made again, with the
   *  user's card. */
  async #repair(f: CloudFolder, vm: CloudVm, why: "token-expired" | "main-changed", tenure: string): Promise<boolean> {
    return this.#one(f.name, async () => {
      const p = this.#provider(f.provider);
      const image = f.image;
      if ((await this.#o.confirm({ kind: "cloud-repair", name: f.name, provider: f.provider, why, ...(image !== undefined ? { image } : {}) })) !== true) return false;
      this.#guard(tenure);
      // Made before the empty VM goes: if the image can't be made, the old VM is left as it was.
      const userData = await this.#image(f.name, tenure, image === undefined);
      let fresh: CloudVm;
      try {
        this.#guard(tenure);
        vm.state = "deleting";
        this.#save();
        await p.delete({ serverId: vm.serverId!, label: vm.label, region: vm.region });
        this.#drop(f.name);
        fresh = { name: f.name, folder: f.folder, provider: f.provider, label: vm.label, region: f.region, size: f.size, state: "creating", createdAt: this.#o.clock.now() };
        this.#state.vms.push(fresh);
        this.#save();
        this.#guard(tenure);
      } catch (e) {
        this.#unmint(f.name);
        throw e;
      }
      await this.#made(p, fresh, () => p.create({ name: f.name, size: f.size, region: f.region, ...(image !== undefined ? { image } : {}), userData, label: vm.label }));
      return true;
    });
  }

  /** `yes`: deleted. `no`: the user declined (the VM is kept, and not asked about again). `later`: the card was never
   *  answered, so nothing is decided: the next pass asks again. */
  async #delete(t: { name: string; label: string; provider: string; serverId: string; region: string }, why: "folder-removed" | "asked", tenure: string): Promise<"yes" | "no" | "later"> {
    return this.#one(t.name, async () => {
      const p = this.#provider(t.provider);
      const answer = await this.#o.confirm({ kind: "cloud-delete", name: t.name, provider: t.provider, why });
      if (answer === "unanswered") return "later";
      if (answer !== true) return "no";
      this.#guard(tenure);
      const vm = this.#state.vms.find((v) => v.label === t.label);
      if (vm) vm.state = "deleting";
      this.#save();
      this.#guard(tenure);
      await p.delete({ serverId: t.serverId, label: t.label, region: t.region });
      this.#state.vms = this.#state.vms.filter((v) => v.label !== t.label);
      this.#unkeep(t.label);
      this.#unmint(t.name);
      this.#save();
      return "yes";
    });
  }

  /** Still the main under the tenure a change started in: refused otherwise, before anything happens. */
  #guard(tenure: string): void {
    if (!this.#stillMain(tenure)) throw new ContractError("not_main", "this environment lost the main environment's lease; nothing was done");
  }

  #stillMain(tenure: string): boolean {
    return this.#o.authority.canAct() && this.#o.authority.tenure() === tenure;
  }

  #mustAct(): string {
    const tenure = this.#o.authority.tenure();
    if (!this.#o.authority.canAct() || tenure === undefined) throw new ContractError("not_main", "only the main environment changes cloud environments");
    return tenure;
  }

  /** Whether a token was ever minted for `name` in this store (its hash still there, expired or not). */
  #minted(name: string): boolean {
    return this.#state.tokens.some((t) => t.computer === name);
  }

  #keep(label: string): void {
    if (!this.#state.kept.includes(label)) this.#state.kept.push(label);
  }

  #unkeep(label: string): void {
    this.#state.kept = this.#state.kept.filter((l) => l !== label);
  }

  #drop(name: string): void {
    this.#state.vms = this.#state.vms.filter((v) => v.name !== name);
  }

  #provider(id: string): CloudProviderHandler {
    const p = this.#o.provider(id);
    if (!p) throw new ContractError("not_installed", `no environment provider ${id}`);
    return p;
  }

  async #one<T>(name: string, fn: () => Promise<T>): Promise<T> {
    if (this.#busy.has(name)) throw new ContractError("conflict", `${name} is being changed already`);
    this.#busy.add(name);
    try {
      return await fn();
    } finally {
      this.#busy.delete(name);
    }
  }

  /** Written only when it differs from what was last read or written: a person with no cloud computer has no file. */
  #save(): void {
    const now = JSON.stringify(this.#state);
    if (now === this.#saved) return;
    this.#o.store.save(this.#state);
    this.#saved = now;
  }

  /** A provider plugin is about to be removed: while it still has machines, the person is asked FIRST, on a card naming
   *  them: delete them, or keep them and keep paying. NOTHING is done by the answer itself: it returns what to do once
   *  the removal itself is confirmed (`commit`), so a "Delete them" followed by a declined removal deletes nothing. A card
   *  nobody answers refuses the removal ("answer the card, then remove it again": the card stays open and its answer is
   *  used on the next try); machines are never left billing without the person's word. `undefined`: nothing to ask.
   *  Machines are looked up and deleted through THEIR OWN provider (a plugin may provide several); one whose provider
   *  isn't there is never dropped from the state, the commit stops and says so. */
  async askRetire(providerIds: readonly string[], action: "remove" | "switch-off" = "remove"): Promise<{ commit: () => Promise<"deleted" | "kept">; note: string } | undefined> {
    const tenure = this.#o.authority.tenure();
    if (!this.#o.authority.canAct() || tenure === undefined) return undefined;
    const mine = () => this.#state.vms.filter((v) => providerIds.includes(v.provider) && v.state !== "deleting");
    const machines = mine();
    if (machines.length === 0) return undefined;
    const names = machines.map((v) => v.name);
    const key = JSON.stringify([action, [...names].sort()]);
    let entry = this.#removalAsks.get(key);
    // An answer given after the wait ended is the person's for the next try only while it is recent; an older one is
    // dropped and the question asked again, so a "Delete them" never rides on a removal attempted much later.
    if (entry?.answeredAt !== undefined && this.#o.clock.now() - entry.answeredAt > (this.#o.removalAnswerMaxAgeMs ?? REMOVAL_ANSWER_MAX_AGE_MS)) {
      this.#removalAsks.delete(key);
      entry = undefined;
    }
    const reused = entry !== undefined;
    if (entry === undefined) {
      const made: { ask: Promise<CloudAnswer>; answeredAt?: number } = {
        ask: this.#o.confirm({ kind: "cloud-provider-removal", provider: [...new Set(machines.map((v) => v.provider))].join(", "), machines: names, ...(action === "switch-off" ? { action } : {}) }),
      };
      void made.ask.then(() => { made.answeredAt = this.#o.clock.now(); }, () => undefined);
      this.#removalAsks.set(key, made);
      entry = made;
    }
    const ask = entry.ask;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<"waiting">((resolve) => { timer = setTimeout(() => resolve("waiting"), this.#o.removalWaitMs ?? 120_000); });
    const answer = await Promise.race([ask, waited]).finally(() => clearTimeout(timer));
    if (answer === "waiting") throw new ContractError("refused", `not removed: the question about ${names.join(", ")} is still waiting for your answer; answer its card, then remove the plugin again`);
    this.#removalAsks.delete(key);
    if (answer === "unanswered") throw new ContractError("refused", `not removed: ${names.join(", ")} would be left running and billing, and the question about them wasn't answered; remove the plugin again to be asked again`);
    if (answer !== true) {
      return {
        note: `${names.join(", ")} ${names.length === 1 ? "is" : "are"} kept, and keep billing until you delete ${names.length === 1 ? "it" : "them"} in the provider's own console.`,
        commit: async () => {
          // Keeping on a switch-off is doing nothing: the machines are marked kept only when their provider goes for good. A
          // kept mark made now would outlast switching it on again and hide a machine whose folder was removed meanwhile.
          if (action === "remove") for (const v of mine()) this.#keep(v.label);
          this.#save();
          this.#o.log?.(`cloud environments ${names.join(", ")}: kept; once the provider is removed MOSS can no longer manage them and they keep billing until you delete them in the provider's own console`);
          return "kept" as const;
        },
      };
    }
    return {
      // Said on the removal's own card whenever the machines will be deleted by it, and that an earlier answer is being
      // used when this question wasn't asked in this call.
      note: reused
        ? `Your earlier answer is being used: ${names.join(", ")} will be deleted when you confirm this.`
        : `${names.join(", ")} will be deleted when you confirm this, as you answered.`,
      commit: async () => {
        for (const v of mine()) {
          this.#guard(tenure);
          const p = this.#provider(v.provider);
          const there = (await p.list({ label: v.label })).find((x) => x.label === v.label && x.state !== "gone");
          if (there) await p.delete({ serverId: there.serverId, label: v.label, region: there.region });
          this.#state.vms = this.#state.vms.filter((x) => x.label !== v.label);
          this.#unkeep(v.label);
          this.#unmint(v.name);
          this.#save();
        }
        return "deleted" as const;
      },
    };
  }

  /** `askRetire` and its commit in one step (for a caller with no later confirmation of its own). */
  async retireProvider(providerIds: readonly string[], action: "remove" | "switch-off" = "remove"): Promise<"none" | "deleted" | "kept"> {
    const r = await this.askRetire(providerIds, action);
    return r === undefined ? "none" : r.commit();
  }
}
