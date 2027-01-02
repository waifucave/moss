// The real ApprovalBroker (lane C, C-M3; B's contract `contracts/approval-broker.ts`, rules 1-8). It keeps the
// contract's rules exactly as the reference fake does, and adds what a computer needs to live with it:
//   * saved rules (a card's "always") persist in `<home>/rules/saved-rules.json`, inside the fenced set, owner-only,
//     and are read back at start, so an "always" outlives a restart. The file holds a hash of each rule's key and a
//     scrubbed display string, never the raw key (a command can carry a secret); a key that looks like it carries a
//     credential is never offered "always" nor saved (#267's ruling 4);
//   * a card past its `expiresAt` is settled as expired whenever the broker next looks at it, whatever its timer did;
//   * paths are resolved on the computer the session runs on (its daemon builds the request). A request whose paths
//     weren't (`pathsUnresolved`, or with paths from a session on another computer than `localComputer`) always raises
//     a card, never matches or saves a rule, and the card says why (the controller's ruling on #267);
//   * resolved cards are kept for `card.get` for a day, at most 2,000 of them, then dropped oldest first;
//   * its levels, its fence, the safety reviewer and the device-answer verifier are the daemon's (injected).
// It runs B's conformance suite (`test/approvals/broker.test.ts`).
import { judgesAt, opensAt, type OpensOn } from "../fence/open-level";
import { whileCardWaits } from "./card-waits";
import { PRICE, PRICE_UNKNOWN, WHAT_IT_COSTS } from "../runtime-sdk/turn-loop/plugin-extras";
import { wishNow, withWish } from "./wanted-by";
import { createHash, randomBytes } from "node:crypto";

/** The test-marked build's label (scripts/test-build.ts): `false` in every real build, a string only in a test one. */
declare const __MOSS_TEST_BUILD__: string | false | undefined;
/** A test-marked build: whether the harness has answered a card as the app's origin yet (logged once per run). */
let harnessAnswered = false;
import {
  type AccessKind, type Card, type CardMeta, type CardOption, type CardOutcome, type Level, type Os, type Text,
  DEFAULT_LEVEL, UNATTENDED_CARD_TIMEOUT_MS, answerTimeOk, cardHashInput,
} from "@waifucave/moss-protocol";
import {
  ALWAYS_CARD_KINDS, bindsOutsideRequest, callBindingOf, cardExpires, cardMetaOf, deviceMayHaveCard, isBridgeCall, levelDecision, strictestLevel, WRITE_EFFECTS, writesRunLater,
  type AnswerOrigin, type AnswerResult, type ApprovalBroker, type ApprovalDecision, type ApprovalEvent,
  type ApprovalRequest, type CardAnswer, type CardRecord, type ProofVerifier, type Reviewer, type SavedRule,
  REVIEWER_SILENT,
  whyItAsks,
} from "../contracts/approval-broker";
import type { Clock, TimerHandle } from "../contracts/clock";
import { Listeners, type Unsubscribe } from "../contracts/common";
import type { Fence } from "../contracts/fence";
import type { HeldFolder, PathClass } from "./ordinary-paths";
import { shortFolder } from "./edit-folders";
import { looksCredentialBearing, plainOf, ruleDisplay, ruleKeyHash, shownCode } from "./strings";
import { ruleShapeOf } from "./bot-check";
import { cardSay, type CardWords } from "./card-words";
import { botOwnerPlugin } from "../runtime-sdk/turn-loop/only-backends";
import { APP_ACCESS_ID_PREFIX, APP_ACCESS_QUESTION, APP_ACCESS_UNLOCK, isAnyPluginId, isUserTurn, topPluginIdOf } from "@waifucave/moss-protocol";
import { nameInLine } from "./title-name";

/** A saved rule as it sits on disk: its key's hash (what a request matches on) and a scrubbed display string. */
export interface StoredRule {
  keyHash: string;
  display: string;
  computers: string[];
  cardId: string;
  savedAt: number;
  /** The bot whose card saved it (the owner's ruling: one bot's "always" is that bot's only); absent for the user's
   *  own session's, and for a rule saved before this, which then matches no bot's request. */
  bot?: string;
}

/** Where saved rules live between runs. */
export interface RuleStore {
  load(): StoredRule[];
  save(rules: readonly StoredRule[]): void;
}

/** A request as MOSS's own requesters build it: B's request, plus whether its paths are unresolved (made on a
 *  computer other than the session's, so not real paths). */
/** `host`: the engine's own fact of where something goes, which the reviewer reads too. `source`: a plugin's words, beside who asks, which it does not. */
export interface CardRows {
  first: boolean;
  /** The call spends the person's money: its card always has a row for the price. */
  costs?: boolean;
  /** The rows, or why the call can't be made: it is then refused with that sentence, and no card is shown. */
  ask(signal?: AbortSignal): Promise<readonly CardRow[] | { refused: string }>;
}
export interface CardRow { field: "host" | "source"; label: string; text: string }

export interface MossApprovalRequest extends ApprovalRequest {
  /** More rows for this request's card, asked for only when a card is about to be raised (a plugin's sentence about its own tool's call). `first`: asked
   *  before anything is decided, so that the reviewer reads them too (files that leave this environment). No answer: the card comes without them. */
  says?: CardRows;
  pathsUnresolved?: boolean;
  /** The card waits for the person however its turn started: no 10-minute deny (rule 6). Its requester closes it when
   *  what it asks about is gone (the cloud cards: approvals/cloud-cards.ts, the controller's ruling on #290). */
  waitsForUser?: boolean;
  /** A card every time (after read-only's deny): no level, saved rule or reviewer answers it, and it offers no
   *  "always". A bot's command while its sandbox isn't drawn from the fence yet (INT, #353's S3). */
  cardAlways?: boolean;
  /** Never contained, whatever its paths (the link race's interim: a write inside the shell's folders while one of its
   *  background commands runs): the reviewer, then a card. A `.git` or PATH folder stays a card. */
  notContained?: boolean;
  /** A bot's file tool's write (an edit) with a path outside the folders its shell may write at its level (`shellRoots`,
   *  set by `botApprovalCheck` only where the session is at accept edits): there the level's blanket "edits run" doesn't
   *  reach it, and it asks on a small card (one path, no input JSON), no reviewer first; a saved "always" for that file
   *  still answers it, as at ask for risky actions. */
  outsideWriteRoots?: boolean;
  /** A connector's tool the person has at Ask (`tool-permissions.ts`): below fully automatic a card, with no reviewer first and whatever the level
   *  would let run; a saved "always" for the tool still answers it. At read only a tool that changes things stays refused. */
  asksPerson?: boolean;
  /** With `outsideWriteRoots`: the folder the card offers as its second answer, "Any file in <folder>" (a real folder the bot check chose, never one the requester names): the answer
   *  `FOLDER_OPTION_ID` lets the bot's file tools write there with no card for the rest of the session. */
  folderOffer?: string;
  /** With `pathsUnresolved`: an agent's move or delete whose input names files its listing doesn't read
   *  (`namesUnlistedPaths`), so its card says that instead. */
  pathsUnlisted?: boolean;
  /** A headline that names the bot: MOSS's own words after its name ("wants to run a command outside the sandbox").
   *  The broker writes the card's `what` from them, the bot's name first as the user sees it (`botDisplayName`, from
   *  the bot side: the user layer's name over the plugin's), never from the request; the request's own `what` is not
   *  shown. */
  headlineByBot?: string;
  /** A question whether the asker may use an app, or the person's mouse and keyboard (`app-access.ts`): the card's mark, the
   *  app's row in Settings, and its one question, which the broker words with the bot's name as the user sees it ("Allow Alpha
   *  to use TextEdit?"). `who`: the asker's name where it is no bot; `title`: the whole question, where the card asks something else about that app (browser-choice.ts); `on`: the app's environment, when it isn't the conversation's. Never from a
   *  requester outside the core. */
  access?: { kind: AccessKind; row: string; name: string; who?: string; on?: string; title?: string; };
  /** Its card comes in a turn the bot began by itself as well (`raiseHeld`): the Mac itself stands in the way, its lock or a question of macOS, and nobody
   *  would hear of it otherwise (the owner, 2027-01-01: a routine stood before macOS's question, and nobody was asked). */
  evenUnasked?: true;
}

/** A bot's name as the user sees it: in the app's language when the name has one, else its English, the usual
 *  fallback (the core has no app language today, so `en`); the bot's id when the bot side doesn't know it. */
export function botDisplayName(name: Text | undefined, id: string, lang = "en"): string {
  const picked = name === undefined ? undefined : typeof name === "string" ? name : name[lang] ?? name.en;
  return picked === undefined || picked.trim() === "" ? id : picked;
}

/** The card's reason for a request whose paths are unresolved, from MOSS's own table. */
export const UNRESOLVED_PATHS_REASON = "These paths weren't checked on the environment that runs this session, so this asks every time.";
/** The card's reason for an agent's request that names files its listing doesn't show. */
export const OUTSIDE_WRITE_ROOTS_REASON = "This file is outside the folders its commands may write to at \"Accept edits\" (your Documents-style folders and its own). Allow this one change?";
/** The option id of the card's folder answer ("Any file in <folder>"); the first option, `once`, is "Just this file". */
export function outsideFolderReason(computer: string | undefined, folder: string): string {
  return `This file is outside the folders its commands may write to at "Accept edits"${computer === undefined ? "" : ` on ${computer}`}. Its file tools may change files in ${folder} until this conversation ends or MOSS restarts (its commands still can't write there), or you can allow only this change.`;
}
export const FOLDER_OPTION_ID = "folder";
export { REVIEWER_SILENT };
export const UNLISTED_PATHS_REASON = "The agent's request names files MOSS couldn't list, so this asks every time. Check its input.";

/** A saved rule in memory: the raw key only for a rule saved in this run, which `rules()` lists; one read back from
 *  disk lists its display string. */
interface HeldRule extends StoredRule { ruleKey?: string }

export interface MossApprovalBrokerOptions {
  clock: Clock;
  /** Each computer's level (§9.1); default "ask for risky actions". */
  levels?: (computer: string) => Level;
  /** Each computer's fence, for rule 3: every computer the request names is asked. */
  fence?: (computer: string) => Pick<Fence, "touches"> | undefined;
  /** The safety reviewer; without one, "ask for risky actions" asks (no model can run). */
  reviewer?: Reviewer;
  /** Checks a paired device's signature (`deviceProofVerifier(registry)`); without one, no device answer counts. */
  verify?: ProofVerifier;
  /** This engine's link identity, distinct from its computer name. */
  localDevice?: string;
  /** Saved rules' store (`fileRuleStore(home)`); without one they last as long as the broker. */
  rules?: RuleStore;
  /** This computer's name: a request with paths that names another computer has paths this one didn't resolve. */
  localComputer?: string;
  /** Test seam: the system whose levels open it (`fence/open-level.ts`). Default: this one. */
  opensOn?: () => OpensOn;
  /** The class of a bot's edit's paths on this computer (`ordinary-paths.ts`, the controller's ruling R1): `ordinary`
   *  runs without asking at ask for risky actions; `review` goes to the reviewer, then a card; `card` (a `.git`, a
   *  folder on the user's PATH) is a card at ask for risky actions and at accept edits, with no reviewer. Without it,
   *  every edit is judged as before. */
  pathClass?: (paths: readonly string[]) => PathClass;
  /** The held folder a file change's paths touch on this computer (`heldFolderOfAny`: one of the person's PATH folders,
   *  the folder itself or a file directly in it, or anywhere in a tool home): a card at EVERY level, fully automatic
   *  included, with no "always"; refused where nobody can answer (a turn the user didn't start). */
  heldFolder?: (paths: readonly string[]) => HeldFolder | undefined;
  /** The kind a paired device was recorded with at pairing (`registry.get(id)?.kind`): what decides who is a computer for a
   *  computers-only card. Without it no paired device is one. */
  deviceKind?: (device: string) => string | undefined;
  /** Whether a session is a run of the person's own coding routine, whose cards wait for them (rule 6, `codingRoutineRun`). */
  routineRun?: (session: string) => boolean;
  /** The title of the task a copy of a bot does in this session (`isForkedTask`): its card says so. */
  taskOf?: (session: string) => string | undefined;
  /** Whether the person answers approvals on their phones too (Settings, on unless they turned it off): off, no phone is sent a card or answers one. */
  phonesAnswer?: () => boolean;
  log?: (line: string) => void;
}


interface Pending {
  card: Card;
  req: ApprovalRequest;
  resolve: (d: ApprovalDecision) => void;
  timer?: TimerHandle;
  done: boolean;
  channel?: string;
  /** A card raised without waiting (`raiseHeld`): it outlives its turn (no turn end, interrupt or failure withdraws it, and
   *  it never expires); `withdrawHeld` or the engine's stop ends it. */
  held?: boolean;
}

const DEFAULT_OPTIONS: CardOption[] = [
  { id: "approve", kind: "approve", label: "Allow" },
  { id: "deny", kind: "deny", label: "Deny" },
];
/** The answers of a card that binds a call between two environments: each end builds that card itself, and one that hasn't these words
 *  yet would build another, so they stay as they were until every environment knows the new ones. */
const BOUND_OPTIONS: CardOption[] = [{ id: "approve", kind: "approve", label: "Approve" }, DEFAULT_OPTIONS[1]!];

/** How long a resolved card stays readable (`card.get`), and how many are kept at most. */
export const RESOLVED_KEEP_MS = 24 * 60 * 60 * 1000;
export const RESOLVED_KEEP_MAX = 2_000;

/** A folder on its answer: one of the person's own by its name ("Documents"), any other by its end; the card's reason has it in full. */
function folderName(folder: string): string {
  return nameInLine(/^(?:\/Users|\/home|[A-Za-z]:\\Users)[\\/][^\\/]+[\\/]([^\\/]+)$/.exec(folder)?.[1]) ?? shortFolder(shownCode(folder));
}

/** The two lines of the small card about an app, or the person's own mouse and keyboard. It has no details, so what is good to know
 *  about the app stands in view. */
function accessWords(req: MossApprovalRequest): Pick<CardWords, "title" | "does" | "acts" | "by"> {
  if (req.access!.row === `${APP_ACCESS_ID_PREFIX}${APP_ACCESS_UNLOCK}`) return { acts: ["reason"], ...(req.access!.who === undefined || req.bot !== undefined ? {} : { by: req.access!.who }) };
  if (req.access!.row === `${APP_ACCESS_ID_PREFIX}${APP_ACCESS_QUESTION}`) return { acts: ["reason", "detail"] };
  const a = req.access!, on = plainOf((a.on ?? req.computers[0] ?? "").toWellFormed()), where = on === "" ? "" : ` on ${on}`;
  return {
    title: a.kind === "foreground" ? "Use your mouse and keyboard?" : `Use ${plainOf(a.name.toWellFormed())}?`,
    does: a.kind === "foreground" ? `move the pointer and type${where}` : a.name === "your own browser" ? `use your tabs and sign-ins${where}` : `use this app${where}`,
    acts: ["reason"],
    // (An agent of the person's is named as the question names it.)
    ...(a.who === undefined || req.bot !== undefined ? {} : { by: a.who }),
  };
}

/** A held folder's card, in plain words: what the folder is, and the file. */
export function heldReason(h: HeldFolder): string {
  return h.kind === "path"
    ? `${h.folder} is a folder your shells run programs from by name (it is on your PATH). This changes ${h.path}.`
    : h.kind === "tool"
      ? `${h.folder} holds a tool's own programs and files (your shells and builds run them). This changes ${h.path}.`
      : `MOSS can't tell where ${h.path} is (it isn't a plain full path), so it can't tell whether your shells run programs from there.`;
}

export class MossApprovalBroker implements ApprovalBroker {
  readonly #clock: Clock;
  readonly #levels: (computer: string) => Level;
  readonly #fence: MossApprovalBrokerOptions["fence"];
  readonly #reviewer: Reviewer;
  /** Whether there is a reviewer at all: a broker built without one has nothing to say of it. */
  readonly #reviews: boolean;
  readonly #verify: ProofVerifier;
  readonly #localDevice: string | undefined;
  readonly #deviceKind: ((device: string) => string | undefined) | undefined;
  readonly #phonesAnswer: (() => boolean) | undefined;
  readonly #routineRun: ((session: string) => boolean) | undefined;
  readonly #taskOf: ((session: string) => string | undefined) | undefined;
  readonly #store: RuleStore | undefined;
  readonly #log: (line: string) => void;
  /** The bot side's names (`setBotNames`), for a headline that names the bot. */
  #botNames: ((id: string) => Text | undefined) | undefined;
  #isPrivate: ((id: string) => boolean) | undefined;
  #notHis: ((session: string) => boolean) | undefined;
  #unasked: ((id: string) => boolean) | undefined;
  readonly #localComputer: string | undefined;
  readonly #opensOn: (() => OpensOn) | undefined;
  readonly #pathClass: MossApprovalBrokerOptions["pathClass"];
  readonly #heldFolder: MossApprovalBrokerOptions["heldFolder"];
  readonly #pending = new Map<string, Pending>();
  readonly #resolved = new Map<string, CardRecord>();
  readonly #rules: HeldRule[];
  readonly #listeners = new Listeners<ApprovalEvent>();
  readonly #events: ApprovalEvent[] = [];

  /** A listener can settle the card immediately. Finish telling everyone it opened
   *  before telling anyone it closed, including the router that places it. */
  #emit(event: ApprovalEvent): void {
    if (this.#events.push(event) > 1) return;
    try {
      for (const next of this.#events) this.#listeners.emit(next);
    } finally { this.#events.length = 0; }
  }

  constructor(opts: MossApprovalBrokerOptions) {
    this.#routineRun = opts.routineRun;
    this.#taskOf = opts.taskOf;
    this.#clock = opts.clock;
    this.#levels = opts.levels ?? (() => DEFAULT_LEVEL);
    this.#fence = opts.fence;
    this.#reviewer = opts.reviewer ?? (async () => "unavailable");
    this.#reviews = opts.reviewer !== undefined;
    this.#verify = opts.verify ?? (() => false);
    this.#localDevice = opts.localDevice;
    this.#deviceKind = opts.deviceKind;
    this.#phonesAnswer = opts.phonesAnswer;
    this.#store = opts.rules;
    this.#log = opts.log ?? (() => {});
    this.#localComputer = opts.localComputer;
    this.#opensOn = opts.opensOn;
    this.#pathClass = opts.pathClass;
    this.#heldFolder = opts.heldFolder;
    let loaded: StoredRule[] = [];
    // A fixed line: the parse error could quote the file.
    try { loaded = this.#store?.load() ?? []; } catch { this.#log("[approvals] the saved rules file is unreadable; starting with no saved rules"); }
    this.#rules = loaded.map((r) => ({ ...r, computers: [...r.computers] }));
  }

  #closed = false;

  async request(asked: ApprovalRequest, opts: { signal?: AbortSignal; onCard?: (cardId: string) => void; held?: boolean } = {}): Promise<ApprovalDecision> {
    const wished = withWish(asked);
    const req = wished.session !== undefined && this.#isPrivate?.(wished.session) === true ? { ...wished, computersOnly: { thisOnly: true as const } } : wished;
    if (opts.signal?.aborted || this.#closed) return { allowed: false, by: "cancelled" };
    if ((req as MossApprovalRequest).says?.first === true) {
      const no = await addRows(req as MossApprovalRequest, opts.signal);
      if (no !== undefined) return { allowed: false, by: "unable", why: no };
    }
    const auto = await this.#decide(req);
    if (this.#closed) return { allowed: false, by: "cancelled" };
    if (auto) return auto;
    // Stopped while the reviewer judged it: no card is raised, so none is left open (#267's review item 3).
    if (opts.signal?.aborted) return { allowed: false, by: "cancelled" };
    // Only a request with rows of its own waits for them: any other card is raised at once.
    if ((req as MossApprovalRequest).says !== undefined) {
      const no = await addRows(req as MossApprovalRequest, opts.signal);
      if (opts.signal?.aborted || this.#closed) return { allowed: false, by: "cancelled" };
      if (no !== undefined) return { allowed: false, by: "unable", why: no };
    }
    return whileCardWaits(() => this.#showCard(req, opts.signal, opts.onCard, opts.held === true));
  }

  cards(): Card[] {
    this.#sweepExpired();
    return [...this.#pending.values()].map((p) => structuredClone(p.card));
  }

  get(cardId: string): CardRecord | undefined {
    this.#sweepExpired();
    const p = this.#pending.get(cardId);
    if (p) return { card: structuredClone(p.card) };
    const r = this.#resolved.get(cardId);
    return r === undefined ? undefined : structuredClone(r);
  }

  aboutDevice(cardId: string): string | undefined {
    return this.#pending.get(cardId)?.req.aboutDevice ?? this.#resolved.get(cardId)?.aboutDevice;
  }

  #mayHave(req: Parameters<typeof deviceMayHaveCard>[0], device: string | undefined): boolean {
    if (device !== undefined && this.#deviceKind?.(device) === "phone" && this.#phonesAnswer?.() === false) return false;
    return deviceMayHaveCard(req, device, this.#deviceKind);
  }

  answerableBy(cardId: string, device: string | undefined): boolean {
    const p = this.#pending.get(cardId);
    if (p) return this.#mayHave(p.req, device);
    const r = this.#resolved.get(cardId);
    return r === undefined ? true : this.#mayHave(r, device);
  }

  pending(computer?: string): CardMeta[] {
    this.#sweepExpired();
    return [...this.#pending.values()]
      .filter((p) => computer === undefined || p.card.computer === computer)
      .map((p) => cardMetaOf(p.card));
  }

  frameChannel(cardId: string): string | undefined {
    this.#sweepExpired();
    const p = this.#pending.get(cardId);
    if (!p) return undefined;
    p.channel ??= `frame_${randomBytes(12).toString("hex")}`;
    return p.channel;
  }

  async answer(cardId: string, a: CardAnswer, from: AnswerOrigin): Promise<AnswerResult> {
    this.#sweepExpired();
    const p = this.#pending.get(cardId);
    if (!p) return this.#resolved.has(cardId) ? "already-answered" : "unknown-card";
    // A card about a device is never that device's to answer: not by its own link, and not as a signed answer another computer relays.
    // Refused here, at the engine, by the answering device's id, before any proof is looked at.
    // A computers-only card is a computer's alone (or its requester's), by the registry's kind of the device, not by anything it says.
    if (!this.#mayHave(p.req, from.device)) return "bad-origin";
    if (a.proof.via === "device") {
      // The local app signs with this computer's answer key even though its connection has no link device.
      if (p.req.computersOnly?.thisOnly) {
        if (from.role !== "app" || from.device !== undefined || this.#localDevice === undefined ||
            a.proof.device !== this.#localDevice || a.proof.device === p.req.aboutDevice) return "bad-origin";
      } else if (!this.#mayHave(p.req, a.proof.device)) return "bad-origin";
    }
    if (a.hash !== p.card.hash) return "hash-mismatch";
    const option = p.card.options.find((o) => o.id === a.optionId);
    if (!option) return "bad-option";
    const children = [...(a.children ?? [])];
    if (children.some((id) => !p.card.children?.some((c) => c.id === id))) return "bad-option";
    if (a.proof.via === "sealed-frame") {
      // THE TEST-BUILD RELAXATION (scripts/test-build.ts; a real build compiles it out): in a test-marked build the
      // harness's own `cli` connection (card-methods.ts's `testHarness`) counts as the app's origin, so the acceptance
      // run answers with no window. The minted channel, the hash, the option and this pending record still hold.
      // (The define is tested in each condition itself, never through a variable, so a real build folds it away.)
      if ((from.role !== "app" && !(typeof __MOSS_TEST_BUILD__ === "string" && from.role === "cli" && from.testHarness === true)) || p.channel === undefined || a.proof.frame !== p.channel) return "bad-origin";
      if (typeof __MOSS_TEST_BUILD__ === "string" && from.role !== "app" && !harnessAnswered) {
        harnessAnswered = true;
        this.#log(`[approvals] a test-marked build: the acceptance harness answered card ${cardId} as the app's origin (logged once per run)`);
      }
    } else {
      if (!answerTimeOk(p.card, a.proof.at, this.#clock.now())) return "bad-time";
      if (!(await this.#verify(p.card, a, from))) return "bad-proof";
    }
    if (p.done) return "already-answered";
    // The proof check awaited: a card whose time ran out meanwhile is expired, not answered.
    if (this.#expiredNow(p)) {
      this.#settle(p, "expired", { allowed: false, by: "expired", cardId });
      return "already-answered";
    }
    const allowed = option.kind === "approve";
    // A rule names the computers it holds on: a request that names none is never remembered (nor matched, rule 4).
    const remembered = allowed && option.remember === "always" && this.#rememberable(p.req);
    if (remembered) this.#saveRule(p.req.ruleKey!, p.req.computers, cardId, p.req.bot);
    const device = a.proof.via === "device" ? a.proof.device : undefined;
    // Rule 9: an approve carries the card's binding back.
    const binds = allowed && p.card.binds !== undefined ? { binds: structuredClone(p.card.binds) } : {};
    // ...and, answered by a device's signature, that proof, for the binding's computer (a `SignedCardAnswer`).
    const signed = allowed && p.card.binds !== undefined && a.proof.via === "device"
      ? { signed: { device: a.proof.device, at: a.proof.at, signature: a.proof.signature, ...(children.length > 0 ? { children: [...children] } : {}), ...(a.proof.program !== undefined ? { program: a.proof.program } : {}) } }
      : {};
    this.#settle(p, allowed ? "approved" : "denied", { allowed, by: "card", cardId, optionId: option.id, ...(device !== undefined && this.#localDevice !== undefined && device !== this.#localDevice ? { elsewhere: true as const } : {}), ...(remembered ? { remembered } : {}), ...binds, ...signed }, option.id, device, children);
    return "accepted";
  }

  withdrawSession(sessionId: string): number { return this.#endSession(sessionId, "withdrawn"); }

  /** Rules 1-5 alone (lane M4): the decision a request gets with no card, or undefined where it would raise one. Never
   *  raises a card; the reviewer is asked as `request` asks it. A closed broker answers `cancelled`. */
  async decideOnly(req: ApprovalRequest): Promise<ApprovalDecision | undefined> {
    if (this.#closed) return { allowed: false, by: "cancelled" };
    const decision = await this.#decide(req);
    // Shutdown may have drained the pending cards while the reviewer was working.
    return this.#closed ? { allowed: false, by: "cancelled" } : decision;
  }

  /** Raises the card for a request `decideOnly` left to a card, without waiting for it (lane M4: a bot's command that
   *  waits for the person while the bot carries on). The card outlives its turn: no turn's end, interrupt or failure
   *  withdraws it and it never expires; `withdrawHeld` ends it (the bot removed, its conversation deleted), and the
   *  engine's stop cancels it in memory, where its requester raises it again at the next start. `settled` hears how it
   *  ended. Returns the card's id, or undefined once the broker is closed. */
  raiseHeld(req: ApprovalRequest, settled: (d: ApprovalDecision) => void): string | undefined {
    if (this.#closed) return undefined;
    // An app's own question ("Allow it to use this app?") from a turn the bot began by itself: no answer yet, and the bot asks in words (the owner,
    // 2026-12-24: a turn nobody asked for shows no card). The two about the Mac itself are the exception (`evenUnasked`).
    if ((req as MossApprovalRequest).access !== undefined && (req as MossApprovalRequest).evenUnasked !== true && req.session !== undefined && this.#unasked?.(req.session) === true) return undefined;
    let id: string | undefined;
    void this.#showCard(req, undefined, (cardId) => { id = cardId; }, true).then(settled);
    return id;
  }

  /** Withdraws the held cards (`raiseHeld`) of a session, a bot, or one card. Returns how many. */
  withdrawHeld(of: { session?: string; bot?: string; cardId?: string }): number {
    let n = 0;
    for (const p of [...this.#pending.values()]) {
      if (p.held !== true) continue;
      if (of.session !== undefined && p.card.session !== of.session) continue;
      if (of.bot !== undefined && p.card.bot !== of.bot) continue;
      if (of.cardId !== undefined && p.card.id !== of.cardId) continue;
      this.#settle(p, "withdrawn", { allowed: false, by: "withdrawn", cardId: p.card.id });
      n++;
    }
    return n;
  }

  cancelSession(sessionId: string): number { return this.#endSession(sessionId, "cancelled"); }

  /** The daemon is stopping (INT, #292 review): every open card is cancelled, and a request from then on is refused
   *  (`cancelled`), never left waiting on a card no one can see. */
  close(): void {
    this.#closed = true;
    for (const p of [...this.#pending.values()]) this.#settle(p, "cancelled", { allowed: false, by: "cancelled", cardId: p.card.id });
  }

  rules(): SavedRule[] {
    return this.#rules.map((r) => ({ ruleKey: r.ruleKey ?? r.display, computers: [...r.computers], cardId: r.cardId, savedAt: r.savedAt, ...(r.bot === undefined ? {} : { bot: r.bot }) }));
  }

  /** The saved rules whose key hashes to `keyHash` (a tool's `tool:<name>` key, as `ruleKeyHash` makes it): who saved each
   *  and where, for the Tools tab, which survives a restart (a rule read back keeps its hash, not its key). */
  savedFor(keyHash: string): { bot?: string; computers: string[] }[] {
    return this.#rules.filter((r) => r.keyHash === keyHash).map((r) => ({ computers: [...r.computers], ...(r.bot === undefined ? {} : { bot: r.bot }) }));
  }

  /** Takes back the saved rules of one key for one bot, or for the person's own coding sessions (no bot), from the Tools tab; the file is written at once.
   *  Returns how many went. */
  forgetSaved(keyHash: string, bot: string | undefined): number {
    const before = this.#rules.length;
    for (let i = this.#rules.length - 1; i >= 0; i--) if (this.#rules[i]!.keyHash === keyHash && this.#rules[i]!.bot === bot) this.#rules.splice(i, 1);
    const removed = before - this.#rules.length;
    if (removed > 0) {
      const stored: StoredRule[] = this.#rules.map((r) => ({ keyHash: r.keyHash, display: r.display, computers: [...r.computers], cardId: r.cardId, savedAt: r.savedAt, ...(r.bot === undefined ? {} : { bot: r.bot }) }));
      try { this.#store?.save(stored); } catch { this.#log("[approvals] saving the rules failed; the change holds until the daemon restarts"); }
    }
    return removed;
  }

  /** A bot the person deleted (`bot.delete`): every rule saved for it goes, so a bot made later with the same id starts
   *  with none. Returns how many went. */
  forgetBot(bot: string): number {
    const before = this.#rules.length;
    for (let i = this.#rules.length - 1; i >= 0; i--) if (this.#rules[i]!.bot === bot) this.#rules.splice(i, 1);
    const removed = before - this.#rules.length;
    if (removed > 0) {
      const stored: StoredRule[] = this.#rules.map((r) => ({ keyHash: r.keyHash, display: r.display, computers: [...r.computers], cardId: r.cardId, savedAt: r.savedAt, ...(r.bot === undefined ? {} : { bot: r.bot }) }));
      try { this.#store?.save(stored); } catch { this.#log("[approvals] saving the rules failed; the change holds until the daemon restarts"); }
    }
    return removed;
  }

  watch(fn: (e: ApprovalEvent) => void): Unsubscribe { return this.#listeners.add(fn); }

  /** Where the broker reads a bot's name (the bot side, which starts after it): a card's headline names the bot as
   *  the user sees it (`headlineByBot`). Gives back the undo. */
  setBotNames(fn: (id: string) => Text | undefined): () => void {
    this.#botNames = fn;
    return () => { if (this.#botNames === fn) this.#botNames = undefined; };
  }

  /** Whether what a session does now was begun by somebody else than the person (`beganByOther`): its card about MOSS isn't one they started. */
  setNotHis(fn: (session: string) => boolean): () => void {
    this.#notHis = fn;
    return () => { if (this.#notHis === fn) this.#notHis = undefined; };
  }
  #byOther(req: ApprovalRequest): boolean {
    if ((req.kind !== "change" && req.kind !== "plugin-ok") || req.binds !== undefined || req.boundCard !== undefined) return false;
    return wishNow()?.wantedByOther === true || (req.session !== undefined && this.#notHis?.(req.session) === true);
  }

  /** The private chats (`SessionView.private`): their cards stay on this environment, seen and answered nowhere else. */
  setPrivateSessions(fn: (id: string) => boolean): () => void {
    this.#isPrivate = fn;
    return () => { if (this.#isPrivate === fn) this.#isPrivate = undefined; };
  }

  /** The sessions whose running turn the bot began by itself (`bots/unasked.ts`): judged as at ask if risky at most, and with no card. */
  setUnasked(fn: (id: string) => boolean): () => void {
    this.#unasked = fn;
    return () => { if (this.#unasked === fn) this.#unasked = undefined; };
  }

  /** The card in words (`Card.say`), from the request it is raised for. */
  #sayOf(req: MossApprovalRequest, card: Omit<Card, "hash">): NonNullable<Card["say"]> {
    let name: Text | undefined;
    if (req.bot !== undefined) try { name = this.#botNames?.(req.bot); } catch { /* the id stands */ }
    const shape = req.ruleKey === undefined ? undefined : ruleShapeOf(req.ruleKey);
    return cardSay({
      card, effect: req.effect, computers: req.computers, ...(req.paths === undefined ? {} : { paths: req.paths }),
      ...(req.bot === undefined ? {} : { bot: req.bot, name: botDisplayName(name, req.bot) }), ...(req.session === undefined ? {} : { session: req.session }), ...((task) => (task === undefined ? {} : { task }))(req.session === undefined ? undefined : this.#taskOf?.(req.session)),
      ...(shape === undefined ? {} : { rule: { kind: shape.kind, target: shape.kind === "file" ? shortFolder(ruleDisplay(shape.target)) : ruleDisplay(shape.target) } }),
      ...(req.headlineByBot === undefined ? {} : { headline: this.#headlineOf(req) }), ...(req.access !== undefined ? { words: { labels: { reason: "Good to know" }, ...accessWords(req), ...req.words, ask: this.#accessQuestion(req, req.access), said: ["title", "computer"] } } : req.words === undefined ? {} : { words: req.words }),
    });
  }

  /** The bot's name as the user sees it (the bot side's), its id where it isn't known here. */
  #botName(id: string): string {
    let name: Text | undefined;
    try { name = id === "" ? undefined : this.#botNames?.(id); } catch { name = undefined; }
    return botDisplayName(name, id);
  }

  /** The card's headline for a request with `headlineByBot`: the bot's name as the user sees it, then MOSS's words. */
  #headlineOf(req: MossApprovalRequest): string {
    return plainOf(`${this.#botName(req.bot ?? "")} ${req.headlineByBot}`);
  }

  /** "Allow Alpha to use TextEdit?", or "… on Laptop?" for an app on another environment: the whole question of a card about an app. */
  #accessQuestion(req: ApprovalRequest, access: NonNullable<MossApprovalRequest["access"]>): string {
    if (access.title !== undefined) return plainOf(access.title.toWellFormed());
    const who = access.who ?? (req.bot === undefined ? "MOSS Code" : this.#botName(req.bot));
    return plainOf(`Allow ${who.toWellFormed()} to use ${access.name.toWellFormed()}${access.on === undefined ? "" : ` on ${access.on.toWellFormed()}`}?`);
  }

  #saveRule(ruleKey: string, computers: readonly string[], cardId: string, bot: string | undefined): void {
    this.#rules.push({ keyHash: ruleKeyHash(ruleKey), display: ruleDisplay(ruleKey), ruleKey, computers: [...computers], cardId, savedAt: this.#clock.now(), ...(bot === undefined ? {} : { bot }) });
    const stored: StoredRule[] = this.#rules.map((r) => ({ keyHash: r.keyHash, display: r.display, computers: [...r.computers], cardId: r.cardId, savedAt: r.savedAt, ...(r.bot === undefined ? {} : { bot: r.bot }) }));
    // A fixed line: the error could name the file or quote what was written.
    try { this.#store?.save(stored); } catch { this.#log("[approvals] saving a rule failed; it holds until the daemon restarts"); }
  }

  #decide(req: ApprovalRequest): Promise<ApprovalDecision | undefined> {
    if (req.session === undefined || this.#unasked?.(req.session) !== true) return this.#decideAt(req);
    const level = req.level ?? strictestLevel(req.computers.map((c) => this.#levels(c))) ?? DEFAULT_LEVEL;
    return this.#decideAt(level === "automatic" ? { ...req, level: "ask-risky" } : req)
      // (Money is asked for each time here: an "always" was given for what the person asks for.)
      .then((d) => (d === undefined || (d.allowed && req.effect === "purchase") ? { allowed: false, by: "unasked" } : d));
  }

  async #decideAt(req: ApprovalRequest): Promise<ApprovalDecision | undefined> {
    if (bindsOutsideRequest(req)) return { allowed: false, by: "unbound" }; // rule 9: the level and the card name one computer
    if (ALWAYS_CARD_KINDS.includes(req.kind)) return undefined; // rule 1
    const bound = req.binds !== undefined || req.boundCard !== undefined;
    if (!bound && req.kind === "agent-permission" && isBridgeCall(req.agent)) return { allowed: true, by: "bridge" }; // rule 2
    const level = req.level ?? strictestLevel(req.computers.map((c) => this.#levels(c))) ?? DEFAULT_LEVEL;
    // read-only is absolute: only reads run, and no fenced-path card, saved rule or reviewer changes that.
    if (level === "read-only" && levelDecision(level, req.effect) !== "allow") return { allowed: false, by: "level", level };
    if (this.#unresolved(req)) return undefined; // paths no one resolved: a card every time, whatever rule or level
    if ((req as MossApprovalRequest).cardAlways === true) return undefined; // a card every time (#353's S3)
    // A connector's tool at Ask: the person's card at every level below fully automatic; no reviewer answers it, and only their saved "always" does.
    const asks = (req as MossApprovalRequest).asksPerson === true && level !== "automatic";
    if (level === "read-only" && !bound && !asks) return { allowed: true, by: "level", level };
    // Where the level opens this environment (`fence/open-level.ts`) a bot's or an agent's act is as the person's own: no place is held back from it.
    // Fully automatic asks nobody; at the two below it the reviewer reads what isn't plainly harmless (`#judged`).
    if (!bound && (req.kind === "tool" || req.kind === "agent-permission") && opensAt(level, this.#opensOn?.()) && this.#here(req)) {
      if (asks) return this.#ruleFor(req) ? { allowed: true, by: "rule" } : undefined;
      return judgesAt(level, this.#opensOn?.()) ? this.#judged(req, level) : { allowed: true, by: "level", level };
    }
    if (writesRunLater(req, this.#fence)) return { allowed: false, by: "fence" }; // rule 3: no bot or agent writes there
    // A file change in one of the person's PATH folders or tool homes (what their shells run by name): a card at every
    // level, fully automatic included; refused where nobody can answer (only a turn the user started may ask, as for a
    // command outside the sandbox). The run-later names inside such a folder stay refused above. "The user started it"
    // is the request's origin: a bot's runtime subagent carries its conversation's turn origin, and an agent's request
    // its driver's current one, so inside a turn the person started both get the card; a request whose own origin is a
    // subagent's or a task notification's (`agent`, `task-notification`) is refused, not carded, even when a turn the
    // person started is open: nobody answers in that turn's name.
    if (this.#held(req) !== undefined) return isUserTurn(req.origin) ? undefined : { allowed: false, by: "held" };
    if (bound) return undefined; // rule 9: the card is the proof, whatever a rule, the level or the reviewer would say
    if (req.paths?.length && this.#fence) { // rule 3
      for (const computer of req.computers) if (this.#fence(computer)?.touches(req.paths)) return undefined;
    }
    const paths = this.#editClass(req);
    // A `.git` or a folder on the user's PATH (R1): a card below automatic, every time (no saved rule answers it, and it
    // offers no "always"), whatever the reviewer would say.
    if (paths === "card" && (level === "ask-risky" || level === "accept-edits")) return undefined;
    if (this.#ruleFor(req)) return { allowed: true, by: "rule" }; // rule 4: a rule names every computer the request does
    if (asks) return undefined;
    // At accept edits a bot's file tool writes freely only where its shell does (the owner's ruling, 2026-12-01): a path
    // outside the shell's write roots asks on a card, with no reviewer first (a saved rule above still answers it).
    if (level === "accept-edits" && req.effect === "edit" && (req as MossApprovalRequest).outsideWriteRoots === true) return undefined;
    const verdict = levelDecision(level, req.effect, req.ownTarget, this.#contained(req, paths)); // rule 5
    if (verdict === "allow") return { allowed: true, by: "level", level };
    if (verdict === "deny") return { allowed: false, by: "level", level };
    if (verdict === "review" && await this.#passes(req)) return { allowed: true, by: "level", level };
    return undefined;
  }

  /** An act with no sandbox under it, at a level that judges risk: what is plainly harmless runs, the person's saved "always" holds, the reviewer reads the rest
   *  first, and only what it doesn't pass (or can't judge) asks. No place is refused; one that keeps keys or runs later is only read more carefully. */
  async #judged(req: ApprovalRequest, level: Level): Promise<ApprovalDecision | undefined> {
    const paths = this.#editClass(req);
    const careful = req.careful === true || writesRunLater(req, this.#fence) || this.#held(req) !== undefined || paths === "card"
      || (WRITE_EFFECTS.includes(req.effect) && req.paths !== undefined && req.paths.length > 0 && req.computers.some((c) => this.#fence?.(c)?.touches(req.paths!)));
    // Money is the person's to spend: no reviewer lets it go.
    if (careful && req.effect === "purchase") return undefined;
    if (!careful) {
      if (this.#ruleFor(req)) return { allowed: true, by: "rule" };
      const verdict = levelDecision(level, req.effect, req.ownTarget, this.#contained(req, paths));
      if (verdict === "allow") return { allowed: true, by: "level", level };
      // A purchase and another app's window stay the person's; a delete is a command like any other.
      if (verdict === "ask" && req.effect !== "delete") return undefined;
    }
    return await this.#passes(req, true) ? { allowed: true, by: "level", level } : undefined;
  }

  /** Whether the safety reviewer lets it through. Its card says why it asks: the reviewer's reason, or that it gave no answer. */
  async #passes(req: ApprovalRequest, open = false): Promise<boolean> {
    const answer = await this.#reviewer(open ? { ...req, open: true } : req), said = typeof answer === "string" ? answer : answer.verdict;
    // On the request itself: the card may be raised apart from this (`decideOnly`, then `raiseHeld`).
    const why = typeof answer === "string" ? undefined : whyItAsks(answer);
    const line = said === "unavailable" && this.#reviews ? [REVIEWER_SILENT, "Good to know"] as const : why === undefined ? undefined : [why, "Why it asks"] as const;
    if (line !== undefined) {
      req.fields = { ...req.fields, risk: { type: "text", text: line[0] } };
      req.words = { ...req.words, labels: { ...req.words?.labels, risk: line[1] } };
    }
    return said === "safe";
  }

  /** Rule 4: whether a saved "always" of the person's answers the request (a rule names every computer the request does). */
  #ruleFor(req: ApprovalRequest): boolean {
    if (!this.#rememberable(req)) return false;
    const hash = ruleKeyHash(req.ruleKey!);
    return this.#rules.some((r) => r.keyHash === hash && r.bot === req.bot && r.computers.length > 0 && req.computers.every((c) => r.computers.includes(c)));
  }

  #showCard(req: ApprovalRequest, signal: AbortSignal | undefined, onCard?: (cardId: string) => void, held = false): Promise<ApprovalDecision> {
    const issuedAt = this.#clock.now();
    // rule 6; `waitsForUser` holds only for a sensitive change (the cloud cards): a plugin's `confirm` always expires.
    // A held card (`raiseHeld`) never does: nothing waits on it, and the person answers whenever they like.
    const expires = held ? false : req.kind === "change" && (req as MossApprovalRequest).waitsForUser === true ? false : cardExpires(req.kind, req.origin, req.session !== undefined && this.#routineRun?.(req.session) === true);
    const once = ALWAYS_CARD_KINDS.includes(req.kind) || req.binds !== undefined || req.boundCard !== undefined; // rules 1 and 9
    const access = (req as MossApprovalRequest).access;
    const folderOffer = this.#outsideRoots(req) ? (req as MossApprovalRequest).folderOffer : undefined;
    const options = folderOffer !== undefined
      ? [
        // The first approve option is the card's primary one: "Just this file" (the narrow answer); the folder answer follows it and never leads.
        { id: "once", kind: "approve" as const, label: "Just this file" },
        { id: FOLDER_OPTION_ID, kind: "approve" as const, label: `Any file in ${folderName(folderOffer)}` },
        DEFAULT_OPTIONS[1]!,
      ]
      : once || !this.#rememberable(req)
      ? (req.options ?? (req.binds === undefined && req.boundCard === undefined ? DEFAULT_OPTIONS : BOUND_OPTIONS)).filter((o) => o.remember === undefined)
      : req.options ?? ([
        DEFAULT_OPTIONS[0]!, { id: "always", kind: "approve", label: "Always allow", remember: "always" }, DEFAULT_OPTIONS[1]!,
      ]);
    const unhashed: Omit<Card, "hash"> = {
      id: `card_${randomBytes(12).toString("hex")}`,
      kind: req.kind,
      computer: req.binds?.computer ?? req.computers[0] ?? null, // the binding's computer is one the request touches (rule 9)
      ...(req.session === undefined ? {} : { session: req.session }),
      ...(req.bot === undefined ? {} : { bot: req.bot }),
      ...(req.pluginId === undefined ? {} : { pluginId: req.pluginId }),
      ...ownedByOf(req),
      origin: req.origin,
      ...(this.#byOther(req) ? { wantedByOther: true as const } : {}),
      issuedAt,
      expiresAt: expires ? issuedAt + UNATTENDED_CARD_TIMEOUT_MS : null,
      ...(req.change === undefined ? {} : { change: req.change }),
      ...(access === undefined ? {} : { access: access.kind, accessRow: access.row }),
      ...(req.binds === undefined ? {} : { binds: callBindingOf(req.binds, (t) => createHash("sha256").update(t).digest("hex")) }),
      fields: {
        ...(this.#unresolved(req)
          ? { ...withoutRule(req.fields), reason: { type: "text" as const, text: (req as MossApprovalRequest).pathsUnlisted === true ? UNLISTED_PATHS_REASON : UNRESOLVED_PATHS_REASON } }
          : (() => {
            const h = this.#held(req);
            if (h !== undefined) return { ...withoutRule(req.fields), reason: { type: "text" as const, text: heldReason(h) } };
            if (this.#outsideRoots(req)) {
              const { detail: _json, ...small } = withoutRule(req.fields);
              const offered = (req as MossApprovalRequest).folderOffer;
              return offered === undefined
                ? { ...small, reason: { type: "text" as const, text: OUTSIDE_WRITE_ROOTS_REASON } }
                : { ...small, reason: { type: "text" as const, text: outsideFolderReason(req.computers[0], shownCode(offered)) } };
            }
            return withoutRule(req.fields);
          })()),
        // A headline that names the bot: written here, from the bot side's name, never from the requester.
        ...((req as MossApprovalRequest).headlineByBot === undefined ? {} : { what: { type: "code" as const, code: this.#headlineOf(req as MossApprovalRequest) } }),
        ...(access === undefined ? {} : { title: { type: "text" as const, text: this.#accessQuestion(req, access) } }),
        // The reach of an "always" on this card, from the same key, bot and computers `#saveRule` would store and the match in
        // `#decide` compares (the app words it; it never guesses it). Written here, never taken from the requester.
        ...(options.some((o) => o.remember === "always") && req.ruleKey !== undefined ? { rule: ruleFieldOf(req) } : {}),
      },
      options: structuredClone(options),
      ...(req.children === undefined ? {} : { children: structuredClone(req.children) }),
    };
    // The card in words, for every screen (card-words.ts). Not on a card that binds a call: the computer that holds the call
    // rebuilds that one from its own tables.
    if (req.binds === undefined && req.boundCard === undefined) unhashed.say = this.#sayOf(req as MossApprovalRequest, unhashed);
    // Rule 9, a holder's own card: shown exactly as it came, its binding as sealed.
    const bc = req.boundCard;
    if (bc !== undefined) {
      delete unhashed.change; delete unhashed.children;
      Object.assign(unhashed, {
        kind: bc.kind, computer: bc.binds.computer, binds: structuredClone(bc.binds), fields: structuredClone(bc.fields), options: structuredClone(bc.options),
        ...(bc.change === undefined ? {} : { change: bc.change }), ...(bc.children === undefined ? {} : { children: structuredClone(bc.children) }),
      });
    }
    const card: Card = { ...unhashed, hash: createHash("sha256").update(cardHashInput(unhashed)).digest("hex") };
    return new Promise<ApprovalDecision>((resolve) => {
      const p: Pending = { card, req, resolve, done: false, ...(held ? { held: true } : {}) };
      this.#pending.set(card.id, p);
      this.#log(`[approvals] card ${card.id} (${card.kind}${card.session === undefined ? "" : `, session ${card.session}`}) raised`);
      if (card.expiresAt !== null) {
        p.timer = this.#clock.setTimeout(() => this.#settle(p, "expired", { allowed: false, by: "expired", cardId: card.id }), UNATTENDED_CARD_TIMEOUT_MS);
      }
      signal?.addEventListener("abort", () => this.#settle(p, "cancelled", { allowed: false, by: "cancelled", cardId: card.id }), { once: true });
      try { onCard?.(card.id); } catch { /* the requester's own */ }
      if (p.done) return;
      this.#emit({ type: "requested", card: structuredClone(card), ...(req.aboutDevice === undefined ? {} : { aboutDevice: req.aboutDevice }) });
      if (signal?.aborted) this.#settle(p, "cancelled", { allowed: false, by: "cancelled", cardId: card.id });
    });
  }

  /** Whether the card is the accept-edits "outside the shell's folders" one (`outsideWriteRoots`, at the request's level). */
  #outsideRoots(req: ApprovalRequest): boolean {
    if ((req as MossApprovalRequest).outsideWriteRoots !== true || req.effect !== "edit") return false;
    return (req.level ?? strictestLevel(req.computers.map((c) => this.#levels(c))) ?? DEFAULT_LEVEL) === "accept-edits";
  }

  /** Whether a request's paths weren't resolved where its session runs. */
  #unresolved(req: ApprovalRequest): boolean {
    if ((req as MossApprovalRequest).pathsUnresolved === true) return true;
    if (!req.paths?.length || this.#localComputer === undefined) return false;
    return req.computers.some((c) => c !== this.#localComputer);
  }

  /** A bot's own edit's paths' class (`pathClass`), for a built-in edit tool's request on this computer (its paths are
   *  the tool's one path, resolved here); undefined for anything else. A move never has one: no bot tool moves, and an
   *  agent's move lists what its agent reports (ACP `locations`, a diff's path, a few input keys), which needn't name
   *  the file it moves away, so no listing vouches for the source. An agent's edit is judged by its own sandbox, as
   *  before (its listing can leave a file out just the same). */
  #editClass(req: ApprovalRequest): PathClass | undefined {
    if (req.effect !== "edit" || req.kind !== "tool" || this.#pathClass === undefined) return undefined;
    const here = this.#localComputer !== undefined && req.computers.length > 0 && req.computers.every((c) => c === this.#localComputer);
    if (!here || req.paths === undefined || req.paths.length === 0) return undefined;
    return this.#pathClass(req.paths);
  }

  /** Whether the request touches this computer alone. */
  #here(req: ApprovalRequest): boolean { return this.#localComputer !== undefined && req.computers.length > 0 && req.computers.every((c) => c === this.#localComputer); }

  /** The held folder a file change (a write, an edit, a move, a delete: a bot's tool's or an agent's) touches on this
   *  computer, if any (`heldFolder`). */
  #held(req: ApprovalRequest): HeldFolder | undefined {
    if (this.#heldFolder === undefined || (req.kind !== "tool" && req.kind !== "agent-permission")) return undefined;
    if (req.effect !== "edit" && req.effect !== "move" && req.effect !== "delete") return undefined;
    const here = this.#localComputer !== undefined && req.computers.length > 0 && req.computers.every((c) => c === this.#localComputer);
    if (!here || req.paths === undefined || req.paths.length === 0) return undefined;
    try { return this.#heldFolder(req.paths); } catch { return undefined; }
  }

  /** Whether a request stays inside what the fence and the sandbox confine (`ApprovalRequest.contained`): for an edit,
   *  a bot's own edit of ordinary files only (`#editClass`), whatever the requester said; a move, never; for a fetch or
   *  another tool, the requester's word (MOSS's own requesters only). */
  #contained(req: ApprovalRequest, paths: PathClass | undefined): boolean {
    if ((req as MossApprovalRequest).notContained === true) return false;
    if (req.effect === "edit") return paths === "ordinary";
    if (req.effect === "move") return false;
    return req.contained === true && (req.effect === "fetch" || req.effect === "other" || req.effect === "execute");
  }

  /** Whether a request may be remembered or matched: a key that doesn't look like it carries a credential, at least
   *  one computer, paths that were resolved, and no bound call (rule 9). */
  #rememberable(req: ApprovalRequest): boolean {
    return req.binds === undefined && req.boundCard === undefined && req.ruleKey !== undefined && req.ruleKey !== "" && !looksCredentialBearing(req.ruleKey) && req.computers.length > 0 && !this.#unresolved(req)
      && (req as MossApprovalRequest).cardAlways !== true && this.#editClass(req) !== "card" && this.#held(req) === undefined;
  }

  #expiredNow(p: Pending): boolean {
    return p.card.expiresAt !== null && this.#clock.now() >= p.card.expiresAt;
  }

  /** Every open card past its `expiresAt` settles as expired, whatever its timer did (a clock that jumped, a timer
   *  that fired late or never). */
  #sweepExpired(): void {
    for (const p of [...this.#pending.values()]) if (this.#expiredNow(p)) this.#settle(p, "expired", { allowed: false, by: "expired", cardId: p.card.id });
  }

  #endSession(sessionId: string, how: "withdrawn" | "cancelled"): number { // rule 7
    let n = 0;
    for (const p of [...this.#pending.values()]) {
      // A held card outlives its turn (`raiseHeld`): only `withdrawHeld` or the engine's stop ends it.
      if (p.card.session !== sessionId || p.held === true) continue;
      this.#settle(p, how, { allowed: false, by: how, cardId: p.card.id });
      n++;
    }
    return n;
  }

  #settle(p: Pending, outcome: CardOutcome, decision: ApprovalDecision, optionId?: string, device?: string, children?: string[]): void {
    if (p.done) return;
    p.done = true;
    if (p.timer) this.#clock.clearTimeout(p.timer);
    this.#pending.delete(p.card.id);
    // One line a card, so a call that waited on it is told by whether and how it ended (a tool call that timed out after 120 s with its card gone).
    this.#log(`[approvals] card ${p.card.id} (${p.card.kind}${p.card.session === undefined ? "" : `, session ${p.card.session}`}) settled: ${outcome}`);
    const how = {
      ...(optionId === undefined ? {} : { optionId }), ...(device === undefined ? {} : { device }),
      ...(children === undefined || children.length === 0 ? {} : { children }),
    };
    const about = p.req.aboutDevice === undefined ? {} : { aboutDevice: p.req.aboutDevice };
    this.#resolved.set(p.card.id, { card: p.card, outcome, ...how, ...about, ...(p.req.computersOnly === undefined ? {} : { computersOnly: p.req.computersOnly }), resolvedAt: this.#clock.now() });
    this.#pruneResolved();
    this.#emit({ type: "resolved", cardId: p.card.id, outcome, ...how, ...about });
    p.resolve(decision);
  }

  /** Resolved cards older than a day go, and past `RESOLVED_KEEP_MAX` the oldest (the map keeps resolve order). */
  #pruneResolved(): void {
    const cutoff = this.#clock.now() - RESOLVED_KEEP_MS;
    for (const [id, r] of this.#resolved) {
      if (this.#resolved.size > RESOLVED_KEEP_MAX || (r.resolvedAt ?? 0) < cutoff) this.#resolved.delete(id);
      else break;
    }
  }
}


/** The rule an "always" on this request would store, as the card's `rule` rows: the kind of thing and the thing (from the
 *  key), the bot it holds for (empty: a request naming no bot) and every computer it holds on. */
function ruleFieldOf(req: ApprovalRequest): { type: "rows"; rows: { label: string; value: string }[] } {
  const shape = ruleShapeOf(req.ruleKey!);
  return { type: "rows", rows: [
    { label: "kind", value: shape.kind },
    { label: "target", value: ruleDisplay(shape.target) },
    { label: "bot", value: req.bot ?? "" },
    { label: "computers", value: req.computers.join("\n") },
  ] };
}

/** Puts a request's further rows on it, once, in fields every screen already draws (a card's field names are a closed list), standing open. Answers why
 *  the call can't be made, where its plugin said so. */
async function addRows(req: MossApprovalRequest, signal: AbortSignal | undefined): Promise<string | undefined> {
  const says = req.says;
  if (says === undefined) return undefined;
  delete req.says;
  const none: readonly CardRow[] = says.costs === true ? [{ field: "source", label: PRICE, text: PRICE_UNKNOWN }] : [];
  const rows = await says.ask(signal).catch(() => none);
  if ("refused" in rows) return rows.refused;
  if (rows.length === 0) return undefined;
  const fields = { ...req.fields }, labels: Record<string, string> = { ...req.words?.labels };
  for (const r of rows) {
    const text = plainOf(r.text);
    if (r.field === "host") {
      fields.host = { type: "code", code: text };
      labels["host"] = r.label;
    } else {
      fields.source = { type: "rows", rows: [...(fields.source?.type === "rows" ? fields.source.rows : []), { label: r.label, value: text }] };
    }
  }
  // (Rows that say what it costs aren't about who it comes from.)
  if (says.costs === true) labels["source"] = WHAT_IT_COSTS;
  req.fields = fields;
  // (A field standing open would fold what the tool is given: the words of the call stay in view.)
  req.words = { ...req.words, labels, acts: [...new Set([...(req.words?.acts ?? []), ...rows.map((r) => r.field), ...(fields.detail === undefined ? [] : ["detail"])])] };
  return undefined;
}

/** The requester's fields without a `rule`: that field is the core's alone (the reach of an "always"), whether or not this card offers one. */
function withoutRule<T extends Record<string, unknown>>(fields: T): Omit<T, "rule"> {
  const { rule: _dropped, ...rest } = structuredClone(fields) as Record<string, unknown>;
  return rest as Omit<T, "rule">;
}

/** A card's `ownedBy` (who hears it with plain `approvals`): the plugin whose tool's call raised it (`toolPlugin`, which
 *  the core's approval check sets from the router's binding), and the plugin its bot was moved from (`botOwnerPlugin`),
 *  by top-level id, each once. Written here from the request's core-set fields, never from a requester's words. */
export function ownedByOf(req: Pick<ApprovalRequest, "toolPlugin" | "bot">): { ownedBy?: string[] } {
  const out: string[] = [];
  const add = (id: string | undefined) => {
    if (id === undefined || !isAnyPluginId(id)) return;
    const top = topPluginIdOf(id);
    if (!out.includes(top)) out.push(top);
  };
  add(req.toolPlugin);
  if (req.bot !== undefined) add(botOwnerPlugin(req.bot));
  return out.length === 0 ? {} : { ownedBy: out };
}
