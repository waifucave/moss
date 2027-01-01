// Lane H's methods and events of the protocol's devices area (packages/protocol/src/devices.ts), as handlers lane C's
// server mounts, in the shape lane D's are (`MethodContext`, `MethodHandler`). The server applies the allow lists and
// `userOnly` first; these check the caller again where they change something, and turn a sensitive change into a
// sealed card unless the user makes it in their own terminal (§5.5): a device's add (`device.pair.confirm`) and its
// revoke (`device.revoke`).
//
// The main computer's methods (`main.get`, `main.set`, `main.handOver`, H-M2) are here too. Choosing the main is a
// sensitive change (§5.5): a sealed card unless the user is in their own terminal. Choosing another computer asks that
// computer, which shows its own card (`mountMainChoiceRequests`), since its main choice is its own to take. The peer
// methods (`peer.*`, `sync.*`) ride the link and aren't here.
import {
  MOSS_ERR, DEVICES_METHODS, ERR, PhoneApp, ADD_CARD_WORDS_LEAD, ADD_CARD_ROW_LABELS, deviceKindWords,
  type AccountView, type Caller, type ChangeResult, type DeviceView, type LinkView, type MethodSpec, type Program,
} from "@waifucave/moss-protocol";
import { answerKeyWords } from "../identity/sas";
import { verbs } from "../approvals/verbs";
import type { z } from "zod";
import type { ApprovalBroker, ApprovalRequest } from "../contracts/approval-broker";
import type { Clock } from "../contracts/clock";
import { ContractError, isContractError, RPC_ERROR_OF, type Unsubscribe } from "../contracts/common";
import type { MainComputerHandle } from "../lease/main";
import { fromBase64 } from "../identity/bytes";
import { renameRemote } from "../links/relay";
import { answerKeyOf, type DeviceRecord } from "../contracts/device-registry";
import type { LinkTransport } from "../contracts/link-transport";
import type { AccountClient } from "../identity/account";
import type { PairingService, PairingState } from "../links/pairing";
import { cleanName, nameProblem } from "./names";
import { terminalChangeWords, type TerminalChange, type TerminalChanges } from "./terminal-changes";
import { type RevokeOptions, revokeDevice } from "./account-devices";
import { type BelongRecord, deviceIdOf, type GroupSet, replacesPhoneBytes, samePhoneBytes } from "./belong";
import { publicKeyFromBase64, verifyEd25519 } from "../identity/keys";
import { LINK_FEATURE_ONE_GROUP } from "../links/one-group";
import type { FileDeviceRegistry } from "./registry";
import { ANSWER_KEY_ROTATE_MAX_SKEW_MS, type AnswerKeyRotationRefusal, rotateOwnAnswerKey } from "../approvals/answer-key-rotation";
import { nameInLine } from "../approvals/title-name";
import { namedHere } from "../links/away";
import { isPhoneCaller } from "../rpc/phone-door";
import type { CardWords } from "../approvals/card-words";

/** A JSON-RPC failure with the code a client branches on (lane D's shape). Its message never holds a secret. */
export class MethodError extends Error {
  constructor(readonly code: number, message: string, readonly data?: Record<string, unknown>) {
    super(message);
    this.name = "MethodError";
  }
}

export interface MethodContext {
  caller: Caller;
  terminalClosed?: AbortSignal;
  /** Made at another of the person's environments, which carried it here (rpc/handler.ts). */
  from?: { device: string };
}

export type MethodHandler = (params: unknown, ctx: MethodContext) => Promise<unknown>;

function toMethodError(err: unknown): MethodError {
  if (err instanceof MethodError) return err;
  if (isContractError(err)) {
    const code = RPC_ERROR_OF[err.code] ?? ({ not_found: ERR.NOT_FOUND, invalid: ERR.INVALID_PARAMS } as Record<string, number>)[err.code] ?? ERR.INVALID_REQUEST;
    return new MethodError(code, err.message, { code: err.code });
  }
  return new MethodError(ERR.INTERNAL, err instanceof Error ? err.message : "failed");
}

export function handler<S extends MethodSpec>(spec: S, impl: (params: z.output<S["params"]>, ctx: MethodContext) => Promise<z.input<S["result"]>> | z.input<S["result"]>): MethodHandler {
  return async (raw, ctx) => {
    const parsed = spec.params.safeParse(raw);
    if (!parsed.success) throw new MethodError(ERR.INVALID_PARAMS, `${spec.name}: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
    try {
      return await impl(parsed.data as z.output<S["params"]>, ctx);
    } catch (err) {
      throw toMethodError(err);
    }
  };
}

function requireUser(ctx: MethodContext, what: string): void {
  if (ctx.caller.kind !== "user") throw new MethodError(MOSS_ERR.NOT_THE_USER, `only the user can ${what}`);
}

/** The user in their own terminal (§5.1): a sensitive change there needs no card. */
const inTerminal = (ctx: MethodContext): boolean => ctx.caller.kind === "user" && ctx.caller.client === "cli";

/** What a device added by a card records when the broker answered before giving the card's id. */
export const UNNAMED_CARD = "card:unnamed";

/** Opens a sealed card and hands back its id with the decision still to come. */
/** Opens a card. `checked` is the children the answer checked, for a card with a checkbox per child (the group's
 *  cards: the computers to invite, the keys to keep). */
export type CardOpener = (req: ApprovalRequest, opts?: { signal?: AbortSignal }) => Promise<{ card?: string; allowed: Promise<boolean>; checked?: Promise<readonly string[]>; answered?: Promise<boolean> }>;

/** The opener over lane C's broker: the card's id comes from its `requested` event, the checked children from its
 *  `resolved` one. */
export function brokerCardOpener(broker: Pick<ApprovalBroker, "request" | "watch">): CardOpener {
  return (req, opts) => new Promise((resolve) => {
    let settled = false;
    let cardId: string | undefined;
    let gotChecked: (c: readonly string[]) => void = () => undefined;
    const checked = new Promise<readonly string[]>((r) => (gotChecked = r));
    // The card is this request's own (`onCard`, INT #353's nit): never the first card of the same kind and change,
    // which a second change at the same time would raise too.
    const off: Unsubscribe = broker.watch((e) => {
      if (e.type === "resolved" && cardId !== undefined && e.cardId === cardId) {
        gotChecked(e.children ?? []);
        off();
      }
    });
    let allowed: Promise<boolean> = Promise.resolve(false);
    // Whether the person answered on the card itself (yes or no), not an expiry, a withdrawal or a cancel (lane XC).
    let answered: Promise<boolean> = Promise.resolve(false);
    const decided = broker.request(req, {
      ...(opts?.signal ? { signal: opts.signal } : {}),
      onCard: (id) => {
        if (settled) return;
        settled = true;
        cardId = id;
        resolve({ card: id, allowed, checked, answered });
      },
    });
    allowed = decided.then((d) => d.allowed);
    answered = decided.then((d) => d.by === "card", () => false);
    void allowed.finally(() => {
      if (!settled) {
        settled = true;
        resolve({ allowed, checked, answered });
      }
      // A card decided without a resolved event that names it (a level, a rule) checked nothing.
      setTimeout(() => {
        gotChecked([]);
        off();
      }, 0);
    }).catch(() => undefined);
  });
}

export interface DevicesMethodsDeps {
  registry: FileDeviceRegistry;
  /** This computer's program answer keys (lane RT's table), shown as four words each on its own row (lane XC, xc-6). */
  programKeys?: { registrations(device: string): readonly { program: Program; publicKey: string }[] };
  pairing: PairingService;
  transport: Pick<LinkTransport, "links" | "watch" | "connect">;
  /** What is asked of another of the person's environments, by the one door (`KeptThere.carry`), once the sessions are up. */
  carry?(computer: string, method: string, params: Record<string, unknown>, older: () => Promise<unknown>): Promise<unknown> | undefined;
  /** The main computer (the links' `main`); without it `main.*` answer that there's no lease here. */
  main?: Pick<MainComputerHandle, "lease" | "coordinator">;
  account?: AccountClient;
  /** Opens a page in the person's browser on this environment; it rejects with why it couldn't. */
  openPage?(url: string): Promise<void>;
  /** The person's devices as one group (the links' `oneGroup`). */
  oneGroup?: { leave(): Promise<void>; removedHere(): BelongRecord[]; addBack(id: string): DeviceRecord; members(): BelongRecord[]; statements(): Required<GroupSet>; samePhone(a: string, b: string): Promise<void>; replacesPhone(old: string, now: string): Promise<void>; seen?(id: string): { since?: number; at?: number } };
  /** Where a computer is reached (the links' `whereIs`). */
  whereIs?(id: string): { relay?: string; addrs: string[] };
  clock: Clock;
  openCard: CardOpener;
  /** What revocation's fan-out needs beyond the registry. */
  revoke: Omit<RevokeOptions, "registry">;
  /** Replacing this desktop's answer key (`device.answerKey.set` with a hand-over): lane C's broker, which shows its
   *  change card, and this computer's name. Read at each call: the broker comes up after the links, and until it does
   *  (or without it) a replacement is told to try again. */
  answerKeyRotation?: () => { broker: Pick<ApprovalBroker, "request" | "get" | "watch">; computer: string } | undefined;
  /** `false`: `device.answerKey.set` is served elsewhere, from before the links start (the daemon's `answerKeyMethods`
   *  over the registry as soon as it opens): a device's own answer key is local state and never waits on a link. */
  answerKey?: false;
  /** Whether a local app can answer the add card. Defaults to personAt for existing hosts. */
  pairingApp?: () => boolean;
  /** Whether one of the person's apps or phones is connected now. */
  personAt?: () => boolean;
  /** Where a change made in a terminal with no app or phone connected is kept until one connects and is shown it once
   *  (`terminal-changes.ts`); with `log`, the one plain line the engine writes for it. */
  terminalChanges?: TerminalChanges;
  log?: (line: string) => void;
}

/** How long a replacement's card waits for the user: then it is cancelled, and the app asks again with a new hand-over.
 *  With the hand-over's own bound (`ANSWER_KEY_ROTATE_MAX_SKEW_MS`), a yes never applies one older than both. */
export const ANSWER_KEY_ROTATION_CARD_MS = 10 * 60 * 1000;

/** How often a kept terminal change looks for one of the person's apps or phones (only while one waits). */
export const TERMINAL_CHANGE_LOOK_MS = 2_000;

/** Why a replacement of this desktop's answer key wasn't taken, for the app. */
const ROTATION_REFUSED: Record<AnswerKeyRotationRefusal, string> = {
  "no-current-key": "this desktop has no answer key to replace",
  "same-key": "that's the key this desktop already has",
  "not-current": "the hand-over isn't from the key this desktop has now",
  stale: "the hand-over is too old or too far ahead: sign it again",
  "bad-signature": "the hand-over or the new key's signature doesn't check out",
  "not-approved": "the change wasn't approved",
  "own-key-answered": "the key being replaced can't approve its own replacement",
  refused: "the device registry refused the new key",
};

/** What each phone app is called to the person (the card's row). */
const PHONE_APP_NAMES: Record<"moss" | "code", string> = { moss: "MOSS", code: "MOSS Code" };

/** What the removal card says will happen, before the person presses: to a computer that is off, one that is on, and a phone or a browser (it holds no keys). */
export const REVOKE_WORDS = {
  off: "It is off now: it loses access at once, and deletes its copies of your keys when it is next online. If you lost it, change your keys at their providers.",
  on: "It loses access and deletes its copies of your keys at once. If you lost it, change your keys at their providers.",
  noKeys: "It loses access at once.",
} as const;

/** What the card to leave says: on whichever device it is pressed, in one line. */
export const LEAVE_WORDS = {
  computer: "It is alone at once and deletes the keys it has from the others. The others list it until they hear of it.",
  phone: "It is out at once here, and on an environment that is off once that one hears of it.",
} as const;

export function devicesMethods(deps: DevicesMethodsDeps): Record<string, MethodHandler> {
  const M = DEVICES_METHODS;
  const { registry, pairing } = deps;
  const selfName = (): string => registry.self().name;
  /** A device's card (§5.5): the engine's own title and sentence, and what a device calls itself only as the value of a row of its
   *  own, never inside a sentence, so no character in a name can close or continue what the engine says. */
  const changeCard = (words: CardWords, change: "device-add" | "device-revoke" | "main-computer", options: ApprovalRequest["options"], title: string, what: string | undefined, rows: { label: string; value: string; name?: true }[], aboutDevice?: string, computersOnly?: ApprovalRequest["computersOnly"]): ApprovalRequest => ({
    kind: "change", origin: "user", computers: [], effect: "other", change, ...(options === undefined ? {} : { options }), ...(aboutDevice === undefined ? {} : { aboutDevice }), ...(computersOnly === undefined ? {} : { computersOnly }),
    fields: { title: { type: "text", text: title }, ...(what === undefined ? {} : { what: { type: "text", text: what } }), detail: { type: "rows", rows } },
    words,
  });

  // The add card (§5.5): the engine raises it, with its own four words and the other device's name, on every pairing an app began
  // (a page's included) the moment the words step is reached; the person compares the words on the card and presses it. A
  // pairing the user's own terminal began is confirmed there instead (`device.pair.confirm` with the words typed). The device that
  // joins, by its app or its terminal, is asked nothing. The card is raised once per pairing, and what a card says is the engine's,
  // never a caller's.
  const cardDriven = new Set<string>();
  const asked = new Map<string, Promise<ChangeResult>>();
  /** The pairings confirmed or joined from this environment's terminal: noted once they are paired. */
  const byTerminal = new Set<string>();
  /** Each pairing's card is withdrawn when the pairing ends any other way (cancelled, failed, a wrong guess): a yes on it later adds nothing. */
  const withdraw = new Map<string, AbortController>();
  const askToAdd = (pairingId: string): Promise<ChangeResult> => {
    const had = asked.get(pairingId);
    if (had) return had;
    const run = async (): Promise<ChangeResult> => {
      const state = pairing.get(pairingId);
      const real = state?.view.words;
      if (!state || real === undefined || state.status !== "words") throw new MethodError(ERR.INVALID_REQUEST, "the pairing isn't showing its words");
      // What the other device calls itself is its own word: checked when the pairing read it (`cleanName`) and again here, and drawn on a row
      // of its own, so it never reads as the engine's words. The kind is from the protocol's enum.
      const peer = state.peer;
      if (!peer || !cleanName(peer.name) || typeof peer.kind !== "string") throw new MethodError(ERR.INVALID_REQUEST, "the other device's name can't be shown");
      watchPairings();
      const ctl = new AbortController();
      withdraw.set(pairingId, ctl);
      const opened = await deps.openCard(changeCard({ title: "Add this device?", does: `add ${nameInLine(peer.name) ?? "this device"} to your devices. Compare the four words first`, acts: ["what", "detail"] }, "device-add", verbs("Add", "Don't add"), "Add this device?", `${ADD_CARD_WORDS_LEAD}${real.join(" ")}`, [
        { label: ADD_CARD_ROW_LABELS.name, value: peer.name, name: true },
        { label: ADD_CARD_ROW_LABELS.kind, value: deviceKindWords(peer.kind) },
        { label: ADD_CARD_ROW_LABELS.joins, value: registry.self().name, name: true },
      ], undefined, { thisOnly: true }), { signal: ctl.signal });
      if (!opened.card) {
        // Answered before its id was known: still a card's answer, never the user's terminal.
        if (!(await opened.allowed)) throw new MethodError(ERR.INVALID_REQUEST, "refused");
        await pairing.confirm(pairingId, real, { card: UNNAMED_CARD, allowed: Promise.resolve(true) });
        return { applied: true };
      }
      void pairing.confirm(pairingId, real, { card: opened.card, allowed: opened.allowed }).catch(() => undefined);
      return { applied: false, card: opened.card };
    };
    const once = run();
    asked.set(pairingId, once);
    // A failed ask is not kept. The pairing is over, or it never reached its words, or its card could not be built: then it is
    // ended here, at once and with a reason, never left at the words step with no card to press.
    once.catch(() => {
      deps.log?.("[devices] a pairing ended at its words step: its add card couldn't be shown");
      asked.delete(pairingId);
      pairing.abort(pairingId, "the card to add the device couldn't be shown");
      withdraw.delete(pairingId);
    });
    return once;
  };
  /** The pairing service is watched from the first pairing taken (or asked for): a card is withdrawn when its pairing ends, and a
   *  pairing the engine drives is asked for its card at its words step. */
  let watching = false;
  const watchPairings = (): void => {
    if (watching) return;
    watching = true;
    pairing.watch((c) => {
      if (c.type === "removed") {
        withdraw.get(c.pairingId)?.abort();
        withdraw.delete(c.pairingId);
        cardDriven.delete(c.pairingId);
        asked.delete(c.pairingId);
        byTerminal.delete(c.pairingId);
        return;
      }
      const pid = c.pairing.view.pairingId;
      if (c.pairing.status === "paired" && byTerminal.delete(pid) && deps.personAt?.() !== true) {
        noteTerminal({ kind: "paired", device: c.pairing.peer?.id ?? pid, name: c.pairing.peer?.name ?? "(no name)", at: deps.clock.now() });
      }
      if (c.pairing.status === "failed" || c.pairing.status === "cancelled") {
        withdraw.get(pid)?.abort();
        return;
      }
      if (c.pairing.role === "host" && c.pairing.status === "words" && cardDriven.has(pid)) void askToAdd(pid).catch(() => undefined);
    });
  };
  /** Watch the code shown here until a joiner has proved its side. */
  const drive = (id: string): void => {
    watchPairings();
    cardDriven.add(id);
    if (pairing.get(id)?.status === "words") void askToAdd(id).catch(() => undefined);
  };

  /** A name kept on disk, drawn or logged: through the one name rule and clamped again, whatever the file says. */
  const shownName = (n: unknown): string => (typeof n === "string" && cleanName(n.slice(0, 63)) ? n.slice(0, 63) : "(a device whose name can't be shown)");
  /** A change made in a terminal with no app or phone connected: one plain line in the engine's log, and kept to show. */
  const noteTerminal = (c: TerminalChange): void => {
    deps.log?.(`[devices] ${terminalChangeWords(c)}: ${shownName(c.name)}`);
    if (deps.terminalChanges === undefined) return;
    deps.terminalChanges.add(c);
    watchArrivals();
  };
  /** Shown when one of the person's apps or phones connects: each kept change as the engine's own card, until the person
   *  answers it (Remove it or Keep it; OK for a removal). A card that expires or is dismissed keeps its change, and it comes
   *  back at the next connection (each time an app or phone arrives where none was), never in a loop while one stays open.
   *  A paired device's card asks whether to keep it (Remove revokes it). Watched only while a change waits. */
  let arrivals: ReturnType<typeof setInterval> | undefined;
  let wasPresent = false;
  const showing = new Set<TerminalChange>();
  const watchArrivals = (): void => {
    if (arrivals !== undefined || deps.terminalChanges === undefined || deps.personAt === undefined) return;
    wasPresent = false;
    const look = (): void => {
      const present = deps.personAt?.() === true;
      const arrived = present && !wasPresent;
      wasPresent = present;
      const waiting = deps.terminalChanges!.pending();
      if (waiting.length === 0 && showing.size === 0) {
        if (arrivals !== undefined) { clearInterval(arrivals); arrivals = undefined; }
        return;
      }
      if (!arrived) return;
      for (const c of waiting) {
        if (showing.has(c)) continue;
        showing.add(c);
        void showTerminalChange(c).catch(() => false).then((done) => {
          showing.delete(c);
          if (done) deps.terminalChanges!.remove(c);
        });
      }
    };
    arrivals = setInterval(look, TERMINAL_CHANGE_LOOK_MS);
    (arrivals as { unref?: () => void }).unref?.();
    look();
  };
  /** One change's card; true once the person has answered it. */
  const showTerminalChange = async (c: TerminalChange): Promise<boolean> => {
    const d = registry.get(c.device);
    const still = c.kind === "paired" && d !== undefined && d.revokedAt === undefined && c.device !== registry.self().id;
    const name = shownName(c.name);
    // A computer made the main one from a terminal (lane XC 5c): said, OK only (making another one the main is the way back).
    const req = c.kind === "main"
      ? changeCard({ title: "Main environment changed", line: `${nameInLine(name) ?? "This environment"} was made the main environment from a terminal.`, acts: ["detail"] }, "main-computer", undefined, terminalChangeWords(c), undefined, [{ label: "This environment", value: name, name: true }])
      : changeCard({ title: still ? "Remove a device?" : "Device removed", line: `${nameInLine(name) ?? "A device"} was ${c.kind === "paired" ? "paired" : "removed"} from a terminal.${still ? " Remove it if it isn't yours." : ""}`, acts: ["detail"] }, "device-revoke", undefined, terminalChangeWords(c), still ? "Remove it if it isn't yours." : undefined, [
        { label: "The device", value: name, name: true },
      ], c.device);
    if (!still) req.options = [{ id: "approve", kind: "approve", label: "OK" }];
    else req.options = [{ id: "approve", kind: "approve", label: "Remove" }, { id: "deny", kind: "deny", label: "Keep" }];
    const opened = await deps.openCard(req);
    const yes = await opened.allowed;
    const answered = opened.answered === undefined ? yes : await opened.answered;
    if (answered && still && yes) await revokeDevice({ registry, ...deps.revoke }, c.device, "removed by the user after a pairing made in a terminal");
    return answered;
  };
  if ((deps.terminalChanges?.pending().length ?? 0) > 0) watchArrivals();

  /** A change made here: at once from the person's own terminal with none of their apps or phones connected, else once its card is answered. */
  const confirmed = async (ctx: MethodContext, change: () => unknown, card: ApprovalRequest): Promise<ChangeResult> => {
    // Applied is what the drive holds.
    const run = async (): Promise<void> => { await change(); await registry.kept(); };
    if (inTerminal(ctx) && deps.personAt?.() !== true) {
      await run();
      return { applied: true };
    }
    const opened = await deps.openCard(card);
    if (!opened.card) {
      if (!(await opened.allowed)) throw new MethodError(ERR.INVALID_REQUEST, "refused");
      await run();
      return { applied: true };
    }
    void opened.allowed.then((ok) => (ok ? run() : undefined)).catch((e: unknown) => deps.log?.(`[devices] a change after its card's yes: ${e instanceof Error ? e.message : String(e)}`));
    return { applied: false, card: opened.card };
  };

  /** Whose request this is, where it came from another of the person's devices. */
  const askedFrom = (ctx: MethodContext): Pick<CardWords, "by"> => {
    const from = ctx.caller.kind === "user" && ctx.caller.device !== undefined && ctx.caller.device !== registry.self().id ? registry.get(ctx.caller.device)?.name : undefined;
    return from === undefined ? {} : { by: from };
  };

  /** Another phone here has the same name: which of them this is, as the list says it. */
  const twinRows = (d: DeviceRecord, family: readonly string[]): { label: string; value: string }[] => {
    if (d.kind !== "phone" || !registry.list().some((x) => x.kind === "phone" && x.name === d.name && !family.includes(x.id))) return [];
    const v = listedDevice(registry, deps.transport, d, registry.self().id, false, undefined, (id) => deps.oneGroup?.seen?.(id) ?? {});
    const when = (at: number): string => new Date(at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
    return [{ label: "Paired", value: when(v.addedAt) }, { label: "Last seen", value: v.online ? "Online now" : v.lastSeenAt === undefined ? "Not seen yet" : when(v.lastSeenAt) }];
  };

  const methods: Record<string, MethodHandler> = {
    [M.deviceList.name]: handler(M.deviceList, (_p, ctx) => {
      const caller = ctx.caller.kind === "user" ? ctx.caller.device : undefined;
      const main = deps.main === undefined ? null : mainForList(deps.main);
      const self = registry.self().id;
      const removedHere = (deps.oneGroup?.removedHere() ?? []).filter((d) => d.phoneParent === undefined);
      const unconfirmed = registry.unconfirmed().slice(0, 64);
      return {
        ...(unconfirmed.length > 0 ? { unconfirmed: unconfirmed.map((d) => ({ id: d.id, name: d.name, kind: d.kind, runsCore: false, online: false, isThis: false, isMain: false, addedAt: d.addedAt })) } : {}),
        ...(removedHere.length > 0 ? { removedHere: removedHere.map((d) => deviceView({ ...d, addedAt: registry.get(d.id)?.addedAt ?? 0, addedBy: "group" }, self, undefined)) } : {}),
        devices: registry.list().filter((d) => !d.phoneParent && registry.phoneFamily(d.id)[0] === d.id).map((d) => ({
          ...listedDevice(registry, deps.transport, d, self, d.id === main, deps.programKeys?.registrations(self), (id) => deps.oneGroup?.seen?.(id) ?? {}),
          ...(caller !== undefined && d.kind === "phone" && registry.phoneFamily(d.id).includes(caller) ? { isCaller: true as const } : {}),
        })),
      };
    }),

    // A paired phone's own reading: every environment of the person's it may link with, and where each is reached.
    [M.deviceEnvironments.name]: handler(M.deviceEnvironments, (_p, ctx) => {
      requireUser(ctx, "read their environments");
      const main = deps.main === undefined ? null : mainForList(deps.main);
      const self = registry.self().id;
      // One on an older MOSS, which a phone of another environment's can't link with, is left out.
      const members = new Set((deps.oneGroup?.members() ?? []).map((m) => m.id));
      const otherApp = ctx.caller.kind === "user" && ctx.caller.device !== undefined ? registry.otherApp(ctx.caller.device) : undefined;
      return {
        ...(otherApp === undefined ? {} : { otherApp }),
        environments: registry.list().filter((d) => d.runsCore && (d.id === self || members.has(d.id))).slice(0, 64).map((d) => {
          const at = deps.whereIs?.(d.id);
          return {
            id: d.id, name: d.name, publicKey: d.publicKey, isThis: d.id === self, isMain: d.id === main, online: d.id === self || linkOf(deps.transport, d.id)?.up === true,
            ...(d.os === undefined ? {} : { os: d.os }), ...(d.computer === undefined ? {} : { computer: d.computer }),
            ...(at?.relay === undefined ? {} : { relay: at.relay }), addrs: (at?.addrs ?? []).slice(0, 8),
          };
        }),
        statements: deps.oneGroup?.statements() ?? { ins: [], outs: [], same: [] },
      };
    }),

    [M.deviceSamePhone.name]: handler(M.deviceSamePhone, async (p, ctx) => {
      requireUser(ctx, "say which keys are one phone");
      const a = ctx.caller.kind === "user" && ctx.caller.device !== undefined ? registry.get(ctx.caller.device) : undefined;
      const other = publicKeyFromBase64(p.publicKey);
      const sig = fromBase64(p.sig);
      if (deps.oneGroup === undefined || a === undefined || a.kind !== "phone" || !other || !sig) throw new MethodError(ERR.INVALID_REQUEST, "refused");
      const b = deviceIdOf(p.publicKey);
      if (!verifyEd25519(other, samePhoneBytes(registry.self().id, a.id, b), sig)) throw new MethodError(ERR.INVALID_REQUEST, "refused: that key didn't sign this");
      try {
        await deps.oneGroup.samePhone(a.id, b);
        await registry.kept();
      } catch (e) {
        if (isContractError(e, "not_found")) throw new MethodError(ERR.NOT_FOUND, e.message);
        throw new MethodError(ERR.INVALID_REQUEST, e instanceof Error ? e.message : "refused");
      }
      return { ok: true as const };
    }),

    [M.deviceReplacesPhone.name]: handler(M.deviceReplacesPhone, async (p, ctx) => {
      requireUser(ctx, "say which key a phone had before");
      const now = ctx.caller.kind === "user" && ctx.caller.device !== undefined ? registry.get(ctx.caller.device) : undefined;
      const key = publicKeyFromBase64(p.publicKey);
      const sig = fromBase64(p.sig);
      if (deps.oneGroup === undefined || now === undefined || now.kind !== "phone" || !key || !sig) throw new MethodError(ERR.INVALID_REQUEST, "refused");
      const old = deviceIdOf(p.publicKey);
      if (!verifyEd25519(key, replacesPhoneBytes(registry.self().id, now.id, old), sig)) throw new MethodError(ERR.INVALID_REQUEST, "refused: that key didn't sign this");
      try {
        await deps.oneGroup.replacesPhone(old, now.id);
        await registry.kept();
      } catch (e) {
        if (isContractError(e, "not_found")) throw new MethodError(ERR.NOT_FOUND, e.message);
        throw new MethodError(ERR.INVALID_REQUEST, e instanceof Error ? e.message : "refused");
      }
      return { ok: true as const };
    }),

    [M.deviceLeave.name]: handler(M.deviceLeave, async (_p, ctx): Promise<ChangeResult> => {
      requireUser(ctx, "leave their devices");
      // From a paired phone it is the phone that leaves: its removal, asked by itself.
      const phone = ctx.caller.kind === "user" && ctx.caller.device !== undefined ? registry.get(ctx.caller.device) : undefined;
      if (phone !== undefined && phone.id !== registry.self().id) {
        // Its own leaving, so it answers the card itself (or a computer does); no other phone sees it.
        return confirmed(ctx, () => revokeDevice({ registry, ...deps.revoke }, phone.id, "left"), changeCard({ title: "Leave your devices?", does: `take ${nameInLine(phone.name) ?? "this device"} out of your devices` }, "device-revoke", verbs("Leave", "Stay"), "Leave your devices?", LEAVE_WORDS.phone, [
          { label: "The device", value: phone.name, name: true }, { label: "What it is", value: deviceKindWords(phone.kind) },
        ], undefined, { askedBy: phone.id }));
      }
      if (deps.oneGroup === undefined) throw new MethodError(ERR.INVALID_REQUEST, "this environment has no other devices to leave");
      const others = registry.list().filter((d) => d.id !== registry.self().id);
      if (others.length === 0) throw new MethodError(ERR.INVALID_REQUEST, "this environment is with no other device");
      const main = deps.main === undefined ? null : mainForList(deps.main);
      if (main === registry.self().id && others.some((d) => d.runsCore)) throw new MethodError(ERR.INVALID_REQUEST, "this is the main environment: make another one the main one first");
      const one = deps.oneGroup;
      return confirmed(ctx, () => one.leave(), changeCard({ title: "Leave your devices?", does: `take ${nameInLine(registry.self().name) ?? "this environment"} out of your devices` }, "device-revoke", verbs("Leave", "Stay"), "Leave your devices?", LEAVE_WORDS.computer, [
        { label: "This environment", value: registry.self().name, name: true },
      ], undefined, { thisOnly: true }));
    }),

    [M.deviceAddBack.name]: handler(M.deviceAddBack, async (p, ctx): Promise<ChangeResult> => {
      requireUser(ctx, "add a device");
      const d = deps.oneGroup?.removedHere().find((x) => x.id === p.id);
      if (!d) throw new MethodError(ERR.NOT_FOUND, `no removed device ${p.id}`);
      return confirmed(ctx, () => { deps.oneGroup!.addBack(p.id); }, changeCard({ title: "Add this device back?", does: `add ${nameInLine(d.name) ?? "this device"} to your devices again`, acts: nameInLine(d.name) === undefined ? ["detail"] : [] }, "device-add", verbs("Add", "Don't add"), "Add this device back?", "It was removed on this environment alone. Your others have it.", [
        { label: "The device", value: d.name, name: true }, { label: "What it is", value: deviceKindWords(d.kind) },
      ], undefined, { thisOnly: true }));
    }),

    [M.deviceRename.name]: handler(M.deviceRename, async (p, ctx): Promise<ChangeResult> => {
      requireUser(ctx, "rename a device");
      // The one rule for a name (`names.ts`): a name this device would give itself is a name every other device takes.
      const why = nameProblem(p.name);
      if (why !== null) throw new MethodError(ERR.INVALID_REQUEST, why);
      const d = registry.get(p.id);
      if (!d || d.revokedAt !== undefined) throw new MethodError(ERR.NOT_FOUND, `no device ${p.id}`);
      // Another computer's name is its own: the rename goes to it, and it tells everyone (S4 of H-M1's review).
      if (d.runsCore && p.id !== registry.self().id) {
        try {
          await renameRemote(deps.transport, p.id, p.name);
        } catch (err) {
          if (isContractError(err, "offline")) throw new MethodError(MOSS_ERR.COMPUTER_OFFLINE, `${d.name} is offline: rename it while it's on`);
          throw err;
        }
        return { applied: true };
      }
      await registry.rename(p.id, p.name);
      return { applied: true };
    }),

    [M.deviceRevoke.name]: handler(M.deviceRevoke, async (p, ctx): Promise<ChangeResult> => {
      requireUser(ctx, "revoke a device");
      // One that is only named in the list (`unconfirmed`) has no link to cut and nothing at a service: taken out of it, asked as any other.
      const odd = registry.get(p.id) === undefined ? registry.unconfirmed().find((x) => x.id === p.id) : undefined;
      if (odd !== undefined) {
        return confirmed(ctx, () => { registry.forgetUnconfirmed(odd.id); }, changeCard({ title: "Remove a device?", does: `take ${nameInLine(odd.name) ?? "this device"} out of the list of your devices`, acts: nameInLine(odd.name) === undefined ? ["detail"] : [], ...askedFrom(ctx) }, "device-revoke", verbs("Remove", "Keep"), "Remove a device?", "It isn't let in now", [
          { label: "The device", value: odd.name, name: true }, { label: "What it is", value: deviceKindWords(odd.kind) },
        ], undefined, ctx.caller.kind === "user" && ctx.caller.device !== undefined ? { askedBy: ctx.caller.device } : { thisOnly: true }));
      }
      const d = registry.get(p.id);
      if (!d || d.revokedAt !== undefined) throw new MethodError(ERR.NOT_FOUND, `no device ${p.id}`);
      if (p.id === registry.self().id) throw new MethodError(ERR.INVALID_REQUEST, "this device can't revoke itself");
      const family = registry.phoneFamily(p.id);
      // A computer that is off keeps its copies of the keys until it is told; said before the person presses.
      const words = !d.runsCore ? REVOKE_WORDS.noKeys : deps.transport.links().some((l) => l.peer === p.id && l.up) ? REVOKE_WORDS.on : REVOKE_WORDS.off;
      const run = () => revokeDevice({ registry, ...deps.revoke }, p.id, "revoked by the user");
      // From a terminal with none of the person's apps or phones connected: at once, logged and kept to show; with one
      // connected, the card below, as for every other caller (a process the OS started for an approved command can't
      // quietly unpair the person's phone).
      if (inTerminal(ctx) && deps.personAt?.() !== true) {
        await run();
        noteTerminal({ kind: "removed", device: p.id, name: d.name, at: deps.clock.now() });
        return { applied: true };
      }
      const opened = await deps.openCard(changeCard({ title: "Remove a device?", does: `remove ${nameInLine(d.name) ?? "this device"} from your devices`, acts: nameInLine(d.name) === undefined ? ["detail"] : [], ...askedFrom(ctx) }, "device-revoke", verbs("Remove", "Keep"), "Remove this device?", words, [
        { label: "The device", value: d.name, name: true }, { label: "What it is", value: deviceKindWords(d.kind) },
        ...(registry.phoneHasApp(p.id, "moss") && registry.phoneHasApp(p.id, "code") ? [{ label: "The apps", value: "MOSS and MOSS Code" }] :
          d.kind === "phone" && (d.app === "moss" || d.app === "code") ? [{ label: "The app", value: PHONE_APP_NAMES[d.app] }] : []),
        ...twinRows(d, family),
      ], p.id,
        // Answered at a computer, or by the phone whose own request this is (a link's authenticated device, never what it says), never by another phone.
        { ...(ctx.caller.kind === "user" && ctx.caller.client !== "app" && ctx.caller.client !== "cli" && ctx.caller.device !== undefined && !family.includes(ctx.caller.device) ? { askedBy: ctx.caller.device } : {}) }));
      if (!opened.card) {
        if (!(await opened.allowed)) throw new MethodError(ERR.INVALID_REQUEST, "refused");
        await run();
        return { applied: true };
      }
      void opened.allowed.then((ok) => (ok ? run() : undefined)).catch(() => undefined);
      return { applied: false, card: opened.card };
    }),

    [M.devicePairBegin.name]: handler(M.devicePairBegin, async (_p, ctx) => {
      requireUser(ctx, "pair a device");
      const view = await pairing.begin({ appHost: !inTerminal(ctx), ...(ctx.terminalClosed ? { owner: ctx.terminalClosed } : {}) });
      if (!inTerminal(ctx)) drive(view.pairingId);
      return view;
    }),

    [M.devicePairJoin.name]: handler(M.devicePairJoin, async (p, ctx) => {
      requireUser(ctx, "pair a device");
      if (!inTerminal(ctx) && (ctx.caller.kind !== "user" || ctx.caller.client !== "app" || ctx.caller.device !== undefined)) {
        throw new MethodError(MOSS_ERR.NOT_THE_USER, "Join from this environment's own app.");
      }
      // One confirm, on the environment showing the code: this one asks nothing, in its app and in its terminal alike, and follows that confirm.
      const view = await pairing.join(p.code, { appJoin: true, ...(ctx.terminalClosed ? { owner: ctx.terminalClosed } : {}) });
      if (inTerminal(ctx)) {
        watchPairings();
        byTerminal.add(view.pairingId);
      }
      // The words event already happened inside join. Only the one that joins gets its comparison here.
      const state = pairing.get(view.pairingId);
      if (!state?.peer || state.status === "failed") throw new MethodError(ERR.INVALID_REQUEST, state?.error ?? "The pairing ended.");
      return { ...view, peerName: state.peer.name };
    }),

    [M.devicePairConfirm.name]: handler(M.devicePairConfirm, async (p, ctx): Promise<ChangeResult> => {
      requireUser(ctx, "pair a device");
      const state = pairing.get(p.pairingId);
      if (!state) throw new MethodError(ERR.NOT_FOUND, `no pairing ${p.pairingId}`);
      if (state.appJoin) throw new MethodError(ERR.INVALID_REQUEST, "Approve the pairing on the environment showing the code.");
      // A phone cannot answer this computer's add card. For a terminal-hosted
      // pairing with no local app, confirm the four typed words here.
      if (inTerminal(ctx) && !cardDriven.has(p.pairingId) && !(deps.pairingApp ?? deps.personAt)?.()) {
        watchPairings();
        byTerminal.add(p.pairingId);
        await pairing.confirm(p.pairingId, p.words, { terminal: true });
        return { applied: true };
      }
      // Words that aren't the pairing's end it at once, and withdraw its card: one guess per pairing, so this is no oracle on the words
      // (the card is already up by itself, so a wrong guess has to cost the pairing, not only itself). A caller that has the right ones
      // (nothing a page can) gets the card the engine raised, never a second.
      if (state.status !== "words" && state.status !== "confirmed") throw new MethodError(ERR.INVALID_REQUEST, "the pairing is over");
      const real = state.view.words;
      if (real === undefined || p.words.length !== 4 || p.words.some((w, i) => w.toLowerCase() !== real[i])) {
        pairing.abort(p.pairingId, "the words don't match");
        withdraw.get(p.pairingId)?.abort();
        throw new MethodError(ERR.INVALID_REQUEST, "the words don't match: pair again");
      }
      return askToAdd(p.pairingId);
    }),

    [M.devicePairCancel.name]: handler(M.devicePairCancel, async (p, ctx) => {
      requireUser(ctx, "cancel a pairing");
      await pairing.cancel(p.pairingId);
      return { ok: true as const };
    }),

    [M.accountStatus.name]: handler(M.accountStatus, async (p): Promise<AccountView> => {
      namedHere(p.computer, selfName);
      return deps.account ? deps.account.status() : { signedIn: false };
    }),

    [M.accountSignIn.name]: handler(M.accountSignIn, async (p, ctx) => {
      requireUser(ctx, "sign in");
      namedHere(p.computer, selfName);
      if (!deps.account) throw new MethodError(ERR.INVALID_REQUEST, "accounts aren't set up on this environment");
      // The sign-in comes back to this environment, so its page opens here, for a phone and for a press made at another environment.
      if (ctx.from !== undefined || isPhoneCaller(ctx.caller)) {
        if (deps.openPage === undefined) throw new MethodError(ERR.INVALID_REQUEST, "MOSS isn't open on this environment, so its page can't open.");
        const { url, done } = await deps.account.startSignIn(p.provider);
        void done.catch(() => undefined);
        await deps.openPage(url).catch((err: unknown) => { throw new ContractError("refused", err instanceof Error ? err.message : "Its page couldn't be opened."); });
        return { opened: true as const };
      }
      const { url, done } = await deps.account.startSignIn(p.provider);
      void done.catch(() => undefined);
      return { url };
    }),

    [M.accountSignOut.name]: handler(M.accountSignOut, async (p, ctx) => {
      requireUser(ctx, "sign out");
      namedHere(p.computer, selfName);
      await deps.account?.signOut();
      return { ok: true as const };
    }),

    [M.mainGet.name]: handler(M.mainGet, () => ({ lease: withHeldBy(mustMain(deps).lease.state(), registry) })),

    [M.mainSet.name]: handler(M.mainSet, async (p, ctx): Promise<ChangeResult> => {
      requireUser(ctx, "choose the main environment");
      const main = mustMain(deps);
      const d = registry.get(p.device);
      if (!d || d.revokedAt !== undefined) throw new MethodError(ERR.NOT_FOUND, `no device ${p.device}`);
      if (!d.runsCore) throw new MethodError(ERR.INVALID_PARAMS, `${d.name} doesn't run MOSS's core, so it can't be the main environment`);
      // The person was asked at another of their environments, which says so here: once whether it can be, once that they confirmed.
      if (p.step !== undefined || ctx.from !== undefined) {
        if (ctx.from === undefined || p.device !== registry.self().id) throw new MethodError(ERR.INVALID_REQUEST, "choose the main environment without a step");
        return mainAsked(main, d.name, p.step);
      }
      if (p.device !== registry.self().id) {
        try {
          const link = await deps.transport.connect(p.device);
          // One of the person's group takes this one's word that the person confirmed it here: one card, where they are. An
          // older MOSS shows its own.
          if ((linkOf(deps.transport, p.device)?.features ?? []).includes(LINK_FEATURE_ONE_GROUP)) {
            const step = async (step: "check" | "confirmed"): Promise<void> => {
              const older = (): Promise<unknown> => link.request(MAIN_CHOOSE, { [step]: true }, step === "check" ? {} : { timeoutMs: MAIN_CONFIRMED_MS });
              await ((d.computer === undefined ? undefined : deps.carry?.(d.computer, M.mainSet.name, { device: d.id, step }, older)) ?? older());
            };
            await step("check");
            return await confirmed(ctx, () => step("confirmed"), mainCard(d.name, true));
          }
          return await link.request<ChangeResult>(MAIN_CHOOSE, {});
        } catch (err) {
          if (isContractError(err, "offline") || isContractError(err, "computer_offline")) throw new MethodError(MOSS_ERR.COMPUTER_OFFLINE, `${d.name} is offline: choose it while it's on`);
          throw err;
        }
      }
      // The terminal's choice for this computer follows the pairing and removal rule (lane XC 5c, the review's nit): while
      // one of the person's apps or phones is connected it raises this computer's card too; with none, it applies at once
      // and is kept as a terminal change, shown when an app or phone next connects.
      const atOnce = inTerminal(ctx) && deps.personAt?.() !== true;
      const r = await chooseHere(main, deps.openCard, d.name, atOnce, deps.log);
      if (atOnce && r.applied) noteTerminal({ kind: "main", device: d.id, name: d.name, at: deps.clock.now() });
      return r;
    }),

    [M.mainHandOver.name]: handler(M.mainHandOver, async (_p, ctx) => {
      requireUser(ctx, "hand the bots over");
      return mustMain(deps).coordinator.handOver();
    }),

    [M.clockStatus.name]: handler(M.clockStatus, () => deps.clock.status()),

    [M.linkList.name]: handler(M.linkList, () => ({ links: deps.transport.links() })),

    ...(deps.answerKey === false ? {} : answerKeyMethods({ registry: () => registry, clock: deps.clock, ...(deps.answerKeyRotation ? { answerKeyRotation: deps.answerKeyRotation } : {}) })),
  };
  return methods;
}

/** What `device.answerKey.set` needs: the device registry as soon as it is open (until then the call is told to try
 *  again), the clock, and the broker for a replacement's card. */
export interface AnswerKeyMethodsDeps {
  registry: () => FileDeviceRegistry | undefined;
  clock: Clock;
  answerKeyRotation?: DevicesMethodsDeps["answerKeyRotation"];
}

/** `device.answerKey.set` alone (devicesMethods serves it with the rest, or the daemon serves it from before the links
 *  start, over the registry as soon as it opens). */
export function answerKeyMethods(deps: AnswerKeyMethodsDeps): Record<string, MethodHandler> {
  const M = DEVICES_METHODS;
  // Replacing the answer key: at most one card at a time (a new hand-over withdraws the one before), and each hand-over
  // used once while it could still be taken (its signature, for the skew window).
  let rotating: AbortController | undefined;
  const usedHandOvers = new Map<string, number>();
  const live = (): FileDeviceRegistry => {
    const r = deps.registry();
    if (r === undefined) throw new MethodError(ERR.RETRY, "this environment's device registry isn't open yet: try again in a moment", { code: "not_yet" });
    return r;
  };
  return {
    // This desktop's app-held answer key (item 91), registered on every connection: the registry takes it only with the
    // app's own signature (`setOwnAnswerKey`), so the first key and the same key again apply at once. Another key in
    // place of a held one is a sensitive change: it takes the current key's hand-over (`rotation`, checked before any
    // card shows) and the user's yes on a sealed change card bound to exactly that hand-over, answered by anything but
    // the key it replaces (lane C's `rotateOwnAnswerKey`). The call answers `{ applied: false, card }` once the card
    // shows; the key changes when the card is approved. One card at a time, cancelled after 10 minutes; each hand-over
    // counts once. Other computers take the new key from the peer update that follows (the hand-over travels with it):
    // until it reaches one, that computer still trusts the old key, which this desktop's app keeps until it has the
    // new one stored.
    [M.deviceAnswerKeySet.name]: handler(M.deviceAnswerKeySet, async (p, ctx): Promise<ChangeResult> => {
      requireUser(ctx, "set this desktop's answer key");
      if (ctx.caller.kind === "user" && ctx.caller.client !== "app") throw new MethodError(MOSS_ERR.NOT_THE_USER, "only this desktop's app holds its answer key");
      const signature = fromBase64(p.signature);
      if (signature === null) throw new MethodError(ERR.INVALID_PARAMS, "device.answerKey.set: the signature isn't base64");
      const registry = live();
      const held = registry.self().answerKey?.publicKey;
      if (held !== undefined && held !== p.publicKey) {
        if (!p.rotation) throw new MethodError(ERR.INVALID_REQUEST, "this desktop already has an answer key: replacing it takes the current key's hand-over");
        const rotationSignature = fromBase64(p.rotation.signature);
        if (rotationSignature === null) throw new MethodError(ERR.INVALID_PARAMS, "device.answerKey.set: the hand-over's signature isn't base64");
        const r = deps.answerKeyRotation?.();
        if (!r) throw new MethodError(ERR.RETRY, "replacing the answer key takes the approvals, which aren't running on this environment yet: try again in a moment");
        // Each hand-over counts once while it could be taken: keyed on what it says (from, to, at) and on its signature's
        // bytes, never on a base64 spelling.
        const now = deps.clock.now();
        for (const [k, at] of usedHandOvers) if (Math.abs(now - at) > ANSWER_KEY_ROTATE_MAX_SKEW_MS) usedHandOvers.delete(k);
        const keys = [`h:${p.rotation.from}|${p.publicKey}|${p.rotation.at}`, `s:${Buffer.from(rotationSignature).toString("hex")}`];
        if (keys.some((k) => usedHandOvers.has(k))) throw new MethodError(ERR.INVALID_REQUEST, "this hand-over was already used: sign a new one", { code: "used" });
        for (const k of keys) usedHandOvers.set(k, p.rotation.at);
        return rotate(r, {
          publicKey: p.publicKey, held: p.held, ...(p.alg ? { alg: p.alg } : {}), registration: signature,
          rotation: { from: p.rotation.from, at: p.rotation.at, signature: rotationSignature }, origin: "user",
        });
      }
      await registry.setOwnAnswerKey(p.publicKey, p.held, signature, undefined, p.alg ?? "ed25519");
      return { applied: true };
    }),
  };

  /** Runs the replacement: answers with its card once the card shows, or with the refusal its checks gave before one. */
  function rotate(r: NonNullable<ReturnType<NonNullable<DevicesMethodsDeps["answerKeyRotation"]>>>, ask: Parameters<typeof rotateOwnAnswerKey>[1]): Promise<ChangeResult> {
    // One replacement at a time: once this one's checks pass and its card shows, the card before (if one waits) is
    // withdrawn; a request that fails its checks withdraws nothing. This one's card is cancelled after
    // `ANSWER_KEY_ROTATION_CARD_MS`, so an orphaned card (an app that went away) never applies a key later.
    const ctl = new AbortController();
    const timer = deps.clock.setTimeout(() => ctl.abort(), ANSWER_KEY_ROTATION_CARD_MS);
    const done = () => {
      deps.clock.clearTimeout(timer);
      if (rotating === ctl) rotating = undefined;
    };
    return new Promise<ChangeResult>((resolve, reject) => {
      let shown = false;
      rotateOwnAnswerKey({
        broker: r.broker, devices: live(), computer: r.computer, now: () => deps.clock.now(), signal: ctl.signal,
        onCard: (card) => {
          shown = true;
          const before = rotating;
          rotating = ctl;
          before?.abort();
          resolve({ applied: false, card });
        },
      }, ask).then((out) => {
        done();
        // Once the card shows, its outcome reaches the app through the card and the device record, not this call.
        if (shown) return;
        if (out.ok) resolve({ applied: true });
        else reject(new MethodError(ERR.INVALID_REQUEST, ROTATION_REFUSED[out.why], { code: out.why }));
      }, (err: unknown) => {
        done();
        if (!shown) reject(err);
      });
    });
  }
}

/** The link's own request asking this computer to become the main one: it shows its own card first. */
export const MAIN_CHOOSE = "link.lease.choose";

function mustMain(deps: Pick<DevicesMethodsDeps, "main">): NonNullable<DevicesMethodsDeps["main"]> {
  if (!deps.main) throw new MethodError(ERR.INVALID_REQUEST, "there's no main environment on this daemon");
  return deps.main;
}

/** How long the chosen environment may take to become the main one: the bots' running turn ends first. */
const MAIN_CONFIRMED_MS = 60_000;

const mainCard = (name: string, other = false): ApprovalRequest => ({
  kind: "change", origin: "user", computers: [], effect: "other", change: "main-computer", options: verbs(other ? "Transfer" : "Make main"),
  words: { title: other ? "Transfer main?" : "Make this the main environment?", does: `make ${nameInLine(name) ?? "this environment"} the main environment, where your bots run`, acts: nameInLine(name) === undefined ? ["detail"] : [] },
  // This computer's name is a row of its own, never a word inside the engine's title (the add card does the same).
  fields: { title: { type: "text", text: other ? "Transfer main?" : "Make this the main environment?" }, detail: { type: "rows", rows: [{ label: other ? "To" : "This environment", value: name, name: true }] } },
});

/** Makes this computer the main one: at once from the user's terminal, otherwise once its card is approved. */
async function chooseHere(main: NonNullable<DevicesMethodsDeps["main"]>, openCard: CardOpener, name: string, terminal: boolean, log?: (line: string) => void, fromPeer = false): Promise<ChangeResult> {
  // A choice that can't move the lease here is refused where it was made, with the sentence saying why and what to do,
  // before any card opens (the person's yes would move nothing). Made on another computer, the sentence is read there,
  // so it names this one.
  await said(main.coordinator.checkChooseSelf(fromPeer ? name : undefined));
  if (terminal) {
    await said(main.coordinator.chooseSelf());
    return { applied: true };
  }
  const opened = await openCard(mainCard(name));
  if (!opened.card) {
    if (!(await opened.allowed)) throw new MethodError(ERR.INVALID_REQUEST, "refused");
    await said(main.coordinator.chooseSelf());
    return { applied: true };
  }
  // After the person's yes the call has long answered: when the lease can't move here, the plain line says why.
  void opened.allowed.then((ok) => (ok ? main.coordinator.chooseSelf() : undefined)).catch((err: unknown) => {
    log?.(`[devices] this environment couldn't become the main environment after the card's yes: ${err instanceof Error ? err.message : String(err)}`);
  });
  return { applied: false, card: opened.card };
}

/** One step of a choice confirmed at another of the person's environments. */
async function mainAsked(main: NonNullable<DevicesMethodsDeps["main"]>, self: string, step: "check" | "confirmed" | undefined): Promise<{ applied: true }> {
  if (step === undefined) throw new MethodError(ERR.INVALID_REQUEST, "say whether the person confirmed it");
  await said(main.coordinator.checkChooseSelf(self));
  if (step === "confirmed") await said(main.coordinator.chooseSelf());
  return { applied: true };
}

/** The lease's own refusal of the choice, as the method's error: its sentence is what the person reads. */
async function said<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (isContractError(err, "offline") || isContractError(err, "refused")) throw new MethodError(ERR.INVALID_REQUEST, err.message);
    throw err;
  }
}

/** Takes another computer's request that this one become the main computer (the user chose it there): this computer
 *  shows its own sealed card, since a peer's word never makes the choice by itself (review N7, `main-computer`). */
export function mountMainChoiceRequests(o: {
  transport: Pick<LinkTransport, "handle">; registry: FileDeviceRegistry; main: NonNullable<DevicesMethodsDeps["main"]>; openCard: CardOpener;
  /** Where a choice that couldn't move the lease after its card's yes says why. */
  log?: (line: string) => void;
}): Unsubscribe {
  return o.transport.handle(MAIN_CHOOSE, async (raw, from) => {
    const d = o.registry.get(from);
    if (!d || d.revokedAt !== undefined || !d.runsCore) throw new ContractError("refused", "only a paired environment asks");
    const self = o.registry.self();
    // The person confirms where they press: asked first whether it can be, then told that they did.
    const ask = (raw ?? {}) as { check?: unknown; confirmed?: unknown };
    if (ask.check === true) { await mainAsked(o.main, self.name, "check"); return { ok: true }; }
    if (ask.confirmed === true) return mainAsked(o.main, self.name, "confirmed");
    return chooseHere(o.main, o.openCard, self.name, false, o.log, true);
  });
}

function linkOf(t: Pick<LinkTransport, "links">, id: string): LinkView | undefined {
  return t.links().find((l) => l.peer === id);
}

/** The computer the device list marks as main (`isMain`, which Settings > Devices reads to hide its "Make main" button there): with a lease record
 *  the lease's main; with none (no handshake service), the computer the bots are expected to start on (the person's choice, else where they ran
 *  last, else the automatic main), the same one the refusal line names. */
/** The lease with who holds it as this computer knows them (`heldBy`): itself, a computer it knows by name, or one it doesn't; null with no holder. */
export function withHeldBy<L extends { holder: string | null }>(lease: L, registry: { self(): { id: string }; get(id: string): { name: string; computer?: string; revokedAt?: number } | undefined }): L & { heldBy: { kind: "self" } | { kind: "computer"; computer: string } | { kind: "unknown" } | null } {
  const h = lease.holder;
  if (h === null) return { ...lease, heldBy: null };
  if (h === registry.self().id) return { ...lease, heldBy: { kind: "self" } };
  const d = registry.get(h);
  return { ...lease, heldBy: d !== undefined && d.revokedAt === undefined && d.computer !== undefined ? { kind: "computer", computer: d.computer } : { kind: "unknown" } };
}

export function mainForList(main: Pick<MainComputerHandle, "lease" | "coordinator">): string | null {
  return main.lease.hasScope() ? main.lease.state().main : main.coordinator.choice.expected();
}

function listedDevice(registry: FileDeviceRegistry, transport: Pick<LinkTransport, "links">, device: DeviceRecord, self: string, main = false, keys?: readonly { program: Program; publicKey: string }[], seen: (id: string) => { since?: number; at?: number } = () => ({})): DeviceView {
  const d = device.kind === "phone" ? registry.get(registry.phoneFamily(device.id)[0]!) ?? device : device;
  // As any of the person's environments knows it (`OneGroup.seen`): this one may never have linked with it.
  const known = (x: DeviceRecord): DeviceRecord => { const s = seen(x.id), at = Math.max(x.lastSeenAt ?? 0, s.at ?? 0); return { ...x, addedAt: s.since ?? x.addedAt, ...(at > 0 ? { lastSeenAt: at } : {}) }; };
  const view = deviceView(known(d), self, linkOf(transport, d.id), main, keys);
  if (d.kind !== "phone" || !d.app) return view;
  const family = registry.phoneFamily(d.id).map((x) => registry.get(x)).filter((x) => x !== undefined && x.revokedAt === undefined) as DeviceRecord[];
  const last = Math.max(0, ...family.map((x) => known(x).lastSeenAt ?? 0));
  return {
    ...view, apps: (["moss", "code"] as const).filter((app) => app === d.app || family.some((x) => x.app === app)),
    online: view.online || family.some((x) => linkOf(transport, x.id)?.up === true), ...(last ? { lastSeenAt: last } : {}),
  };
}

export function deviceView(d: DeviceRecord, self: string, link: LinkView | undefined, isMain = false, ownKeys?: readonly { program: Program; publicKey: string }[]): DeviceView {
  // A phone that names no answer key answers with its own device key; how its OS holds that isn't recorded yet.
  // A phone answers with its own answer key only, never its link key (item 91).
  const answers = answerKeyOf(d) === undefined || (d.kind === "phone" && d.answerKey === undefined) ? undefined : { held: d.answerKey?.held ?? ("none" as const) };
  const keys = d.kind === "desktop" ? keyWordsOf(d, d.id === self ? ownKeys : undefined) : [];
  return {
    id: d.id, name: d.name, kind: d.kind, runsCore: d.runsCore, online: d.id === self || link?.up === true, isThis: d.id === self, isMain, addedAt: d.addedAt,
    ...(d.os ? { os: d.os } : {}), ...(d.computer ? { computer: d.computer } : {}), ...(d.hasDisplay !== undefined ? { hasDisplay: d.hasDisplay } : {}),
    ...(d.kind === "phone" && PhoneApp.safeParse(d.app).success ? { app: d.app } : {}),
    ...(link ? { link } : {}), ...(d.lastSeenAt !== undefined ? { lastSeenAt: d.lastSeenAt } : {}), ...(answers ? { answers } : {}),
    ...(keys.length > 0 ? { keys } : {}),
  };
}

/** A computer's answer keys as four words each (lane XC, xc-6): MOSS Code's single key and each program key, this
 *  computer's own from its own table (`own`), a paired computer's as this computer holds them. */
function keyWordsOf(d: DeviceRecord, own: readonly { program: Program; publicKey: string }[] | undefined): { program: Program; words: string[] }[] {
  const byProgram = new Map<Program, string>();
  for (const [program, k] of Object.entries(d.answerKeys ?? {}) as [Program, { publicKey: string } | undefined][]) if (k !== undefined) byProgram.set(program, k.publicKey);
  for (const k of own ?? []) byProgram.set(k.program, k.publicKey);
  if (d.answerKey !== undefined) byProgram.set("code", d.answerKey.publicKey);
  return (["moss", "code", "host"] as const).flatMap((p) => (byProgram.has(p) ? [{ program: p, words: answerKeyWords(byProgram.get(p)!) }] : []));
}

/** The devices area's events, from the registry, the links, the pairings and the account. */
export function devicesEvents(
  deps: { registry: FileDeviceRegistry; transport: Pick<LinkTransport, "links" | "watch">; pairing: PairingService; account?: AccountClient; clock: { now(): number }; main?: Pick<MainComputerHandle, "lease"> },
  emit: (event: Record<string, unknown> & { type: string; ts: number }) => void,
): Unsubscribe {
  const ts = () => deps.clock.now();
  const self = deps.registry.self().id;
  const offs: Unsubscribe[] = [];
  offs.push(deps.registry.watch((c) => {
    deps.registry.whenKept(() => {
      if (c.type === "revoked") emit({ type: "device_removed", ts: ts(), id: c.id, revoked: true });
      else if (deps.registry.get(c.device.id)?.revokedAt === undefined) emit({ type: "device_changed", ts: ts(), device: listedDevice(deps.registry, deps.transport, c.device, self) });
    });
  }));
  offs.push(deps.transport.watch((link) => {
    emit({ type: "link_changed", ts: ts(), link });
    const d = deps.registry.get(link.peer);
    if (d && d.revokedAt === undefined) emit({ type: "device_changed", ts: ts(), device: listedDevice(deps.registry, deps.transport, d, self) });
  }));
  offs.push(deps.pairing.watch((c) => {
    if (c.type !== "changed") return;
    const step = pairingStep(c.pairing);
    emit({
      type: "pairing_changed", ts: ts(), pairingId: c.pairing.view.pairingId, step,
      ...(step === "words" && c.pairing.view.words ? { words: c.pairing.view.words } : {}),
      ...(c.pairing.peer ? { peerName: c.pairing.peer.name.slice(0, 63) } : {}),
      ...(c.pairing.error ? { reason: c.pairing.error } : c.pairing.note ? { reason: c.pairing.note } : {}),
    });
  }));
  if (deps.account) offs.push(deps.account.watch((account) => emit({ type: "account_changed", ts: ts(), account })));
  if (deps.main) {
    let last = "";
    offs.push(deps.main.lease.watch((lease) => {
      const key = JSON.stringify(lease);
      if (key === last) return;
      last = key;
      emit({ type: "lease_changed", ts: ts(), lease: withHeldBy(lease, deps.registry) });
    }));
  }
  return () => {
    for (const off of offs.splice(0)) off();
  };
}

function pairingStep(p: PairingState): "waiting" | "words" | "card" | "done" | "failed" | "expired" {
  switch (p.status) {
    case "waiting": return "waiting";
    case "words": return "words";
    case "confirmed": return "card";
    case "paired": return "done";
    case "cancelled": return "failed";
    case "failed": return p.error === "expired" ? "expired" : "failed";
  }
}
