// The computer node's own parts in the daemon (lane J; the controller's wiring ruling): what `startDaemonParts`
// hands `startComputerNode` beyond its links, built here so the daemon's file holds one block.
//
// * Terminals: a paste of several lines raises a `confirm` card through the approval broker (`pasteCardRequest`).
//   Until the daemon's broker exists the node gets none, and such a paste is refused with a reason the panel shows
//   (`PASTE_CANT_ASK`, tree/terminals.ts), never dropped silently.
// * The safety reviewer, for another computer's calls here at "ask for risky actions" (R1): the daemon's `BashReviewer` (agent/reviewer.ts),
//   with the internal-jobs model and credentials the daemon already resolves for it (docs/claude/internal-jobs.md),
//   adapted to the node's `PeerReviewer` (`peerReviewer`). It fails closed: no reviewer, no runnable model, a timeout or
//   any other failure is `unavailable`, which needs the user's answer; it never passes a call by default.
// * The executor, for Bash on this computer's tree (its own sessions' and another computer's `tool.run`): lane C's fenced
//   process (`fencedSpawner`, C-M2 part 2) under `fencedExecutor`, when the daemon hands over its spawner. Without one
//   the node gets no executor, and such a call is refused ("no executor"); it never runs unsandboxed.
// * Answers, for another computer's call that needs the user's answer here (R1, R15): this computer's paired devices
//   check the signature, the card ids used are kept on disk (`FileAnswerLedger`, `levels/used-answers.json`), and
//   this computer's own call cards (`callCardRenderer`) are what an answer's card must match.
// * askUser, the calling computer's side (R1): another computer's card, raised as it is through the approval broker,
//   and the device's signature that approved it handed back (`brokerAsker`). Without a broker (or one without `get`),
//   none: such a call stays refused.
// * Not here: the fence (the daemon's one MossFence, passed in the node options, which the spawner is built on) and
//   MCP (lane A's host).
import type { Level, TreePatchChange } from "@waifucave/moss-protocol";
import type { Caller, Os, TurnOrigin } from "@waifucave/moss-protocol";
import type { ReviewInput, ReviewVerdict } from "../agent/reviewer";
import { runsUnreadable } from "../agent/review-unreadable";
import type { MossApprovalRequest } from "../approvals/broker";
import { plainOf } from "../approvals/strings";
import { createHash } from "node:crypto";
import type { AnswerDevices, ApprovalBroker } from "../contracts/approval-broker";
import type { Clock } from "../contracts/clock";
import { brokerAsker } from "./ask-user";
import { callCardRenderer } from "./call-cards";
import { FileAnswerLedger, usedAnswersPath } from "./store";
import type { FencedSpawner } from "../fence/spawn";
import type { PeerReviewer } from "../tree/judge";
import { hostOs } from "../tree/names";
import { fencedExecutor, type HolderNoticeAbout } from "./fenced-executor";
import { levelShellRoots, type PeerFloorOptions, type PeerOutsideDeps, type PeerWriteFolder } from "../fence/peer-floor";
import type { ComputerNodeOptions } from "./node";

/** MOSS's own words for the paste card. */
export const PASTE_CARD_TEXT = {
  title: "Paste several lines",
  what: "Paste these lines into the terminal? A shell runs each line as a command.",
  yes: "Paste",
  no: "Don't paste",
  more: (n: number) => `…and ${n} more line${n === 1 ? "" : "s"}`,
} as const;

/** The most lines the card shows, and the longest line. */
export const PASTE_CARD_LINES = 200;
export const PASTE_CARD_LINE_MAX = 4000;

/** The broker's request for a paste of several lines into terminal `terminalId` on `computer`: a `confirm` card (always
 *  a card, never an "always", denied after 10 minutes unanswered), each line of the paste on its own, its hiding
 *  characters out. */
export function pasteCardRequest(text: string, o: { computer: string; terminalId: string; origin?: TurnOrigin }): MossApprovalRequest {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n").map((l) => {
    const p = Array.from(plainOf(l));
    return p.length > PASTE_CARD_LINE_MAX ? `${p.slice(0, PASTE_CARD_LINE_MAX - 1).join("")}…` : p.join("");
  });
  const shown = lines.length > PASTE_CARD_LINES ? [...lines.slice(0, PASTE_CARD_LINES - 1), PASTE_CARD_TEXT.more(lines.length - PASTE_CARD_LINES + 1)] : lines;
  return {
    kind: "confirm", origin: o.origin ?? "user", computers: [o.computer], effect: "execute",
    words: { title: "Paste several lines?", does: "paste these lines into the terminal, where a shell runs each one as a command" },
    options: [{ id: "approve", kind: "approve", label: PASTE_CARD_TEXT.yes }, { id: "deny", kind: "deny", label: PASTE_CARD_TEXT.no }],
    fields: {
      title: { type: "text", text: PASTE_CARD_TEXT.title },
      what: { type: "text", text: PASTE_CARD_TEXT.what },
      computer: { type: "code", code: JSON.stringify(plainOf(o.computer)) },
      command: { type: "list", items: shown },
    },
  };
}

/** The terminals' `confirmPaste` through the broker: true only when the person approved the card. */
export function confirmPasteVia(broker: Pick<ApprovalBroker, "request">, computer: () => string): (text: string, terminalId: string, signal?: AbortSignal) => Promise<boolean> {
  // The card comes down with `signal` (the terminal ended, the link lost, the caller cancelled).
  return async (text, terminalId, signal) => (await broker.request(pasteCardRequest(text, { computer: computer(), terminalId }), signal === undefined ? undefined : { signal })).allowed;
}

/** What the reviewer needs: the daemon's `BashReviewer` (agent/reviewer.ts), or anything with its `review`. */
export interface SafetyReviewer {
  review(input: ReviewInput, signal?: AbortSignal): Promise<ReviewVerdict>;
}

const PRECIS_MAX = 600;
const cut = (s: string) => {
  const p = Array.from(plainOf(s));
  return p.length > PRECIS_MAX ? `${p.slice(0, PRECIS_MAX - 1).join("")}…` : p.join("");
};
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const who = (as: Caller) => (as.kind === "peer" ? `another of the user's environments (device ${as.device})` : `a ${as.kind} caller`);

/** What the reviewer is shown for one call: a Bash command as a command, another tool as an external call (its name
 *  and a slice of its input), and a change to the folder tree as a write target (its paths and size, never its
 *  content). */
export function reviewInputFor(call: Parameters<PeerReviewer>[0], rules: readonly string[] = []): ReviewInput {
  const input = inputFor(call, rules);
  return call.asked === undefined ? input : { ...input, asked: plainOf(call.asked) };
}

function inputFor(call: Parameters<PeerReviewer>[0], rules: readonly string[]): ReviewInput {
  const p = (call.params ?? {}) as Record<string, unknown>;
  const why = `Asked of ${call.computer} by ${who(call.as)}.`;
  // No sandbox under it here (`tree/peer-open.ts`): judged by its harm, with the folder it starts in and what the person's rules keep bots from reading.
  const openCommand = call.open === undefined ? undefined : call.method === "tree.grant" ? str(p.command) : call.method === "tool.run" && str(p.tool) === "Bash" ? str((p.input as { command?: unknown } | undefined)?.command) : undefined;
  if (openCommand !== undefined) {
    return { class: "bash", command: openCommand, justification: why, open: true, ...(call.open?.cwd === undefined ? {} : { cwd: call.open.cwd }), ...(rules.length > 0 ? { rules } : {}) };
  }
  if (call.method === "tool.run") {
    const tool = str(p.tool) ?? "unknown";
    const input = (p.input ?? {}) as Record<string, unknown>;
    if (tool === "Bash" && typeof input.command === "string") return { class: "bash", command: input.command, justification: why };
    return { class: "external", precis: cut(`${tool} ${JSON.stringify(input)} (${why})`) };
  }
  if (call.method === "tree.patch") return { class: "fs", precis: plainOf(patchPrecis(p.changes, why)), ...(call.open === undefined ? {} : { open: true }) };
  const paths = ["path", "cwd", "file", "from", "to", "target", "source", "destination"]
    .flatMap((k) => (str(p[k]) !== undefined ? [`${k}: ${str(p[k])}`] : typeof p[k] === "object" && p[k] && str((p[k] as { path?: unknown }).path) ? [`${k}: ${(p[k] as { path: string }).path}`] : []));
  const data = p.data as { text?: unknown; data?: unknown } | undefined;
  const size = typeof data?.text === "string" ? `, ${data.text.length} characters` : typeof data?.data === "string" ? `, ${Buffer.byteLength(data.data, "base64")} bytes` : "";
  return { class: "fs", precis: cut(`${call.method} ${paths.join(", ")}${size} (${why})`), ...(call.open === undefined ? {} : { open: true }) };
}

/** A patch for the reviewer: every file and what happens to it, with its new size; never its text. */
function patchPrecis(changes: unknown, why = ""): string {
  return `tree.patch, all or none: ${(changes as readonly TreePatchChange[]).map((c) => `${c.now === null ? "remove" : c.from !== undefined ? `move ${c.from.path} to` : c.was === null ? "add" : "change"} ${c.path}${c.now === null ? "" : ` (${c.now.length} characters)`}`).join("; ")} (${why})`;
}
/** The most of a patch's files the reviewer is shown (characters); it never judges a list it was shown a part of. */
const PATCH_PRECIS_MAX = 6_000;

/** The node's reviewer for another computer's calls at "ask for risky actions": `safe` only on the reviewer's own
 *  safe verdict; `risky` on unsafe; `unavailable` (the user's answer, then) with no reviewer, no runnable model, or any
 *  failure: it fails closed. */
export function peerReviewer(reviewer: SafetyReviewer | undefined, log?: (line: string) => void, rules: () => readonly string[] = () => []): PeerReviewer {
  return async (call) => {
    const act = inputFor(call, []);
    if ("command" in act && runsUnreadable(act.command)) return "risky"; // by rule, as on this computer (`request-reviewer.ts`)
    if (!reviewer) return "unavailable";
    // More than it can be shown: the person is asked, on the card that names every file.
    if (call.method === "tree.patch" && patchPrecis((call.params as { changes: unknown }).changes).length > PATCH_PRECIS_MAX) return "unavailable";
    try {
      let kept: readonly string[] = [];
      try { kept = rules(); } catch { /* the review goes on without them */ }
      const from = performance.now();
      const v = await reviewer.review(reviewInputFor(call, kept));
      if (call.open !== undefined) log?.(`the reviewer read another environment's ${call.method} in ${Math.round(performance.now() - from)} ms: ${v.verdict}`);
      return v.verdict === "safe" ? "safe" : "risky";
    } catch (e) {
      log?.(`the safety reviewer couldn't judge ${call.method} from another environment, so it needs the user's answer: ${e instanceof Error ? e.message : String(e)}`);
      return "unavailable";
    }
  };
}

/** The node's own parts: its terminals' paste card (when there is a broker), its safety reviewer, and the broker's
 *  own record of a card for a level raise (`cardRecord`, #342): always given, so with no broker it finds no card and
 *  no card raises a level (fails closed); the registry judges the raise on that record, never the caller's copy. */
export function nodeParts(o: {
  computer: () => string;
  approvals?: Pick<ApprovalBroker, "request" | "get">;
  reviewer?: SafetyReviewer;
  /** What the person's read rules here keep from bots, for that reviewer. */
  readRules?: () => readonly string[];
  /** Lane C's fenced process on this computer (`fencedSpawner({ fence })`) and the user's home: the node's Bash. */
  bash?: { spawner: FencedSpawner; home: string; temp?: string; mossHome?: string; os?: Os;
    /** Another computer's command: the fenced process for its own write root (`peerFence`); none, refused. */
    peerSpawner?: (root: string, folder?: PeerWriteFolder) => FencedSpawner;
    /** What a peer's folder is judged against (step 3b); without it a peer's command writes only its temp folder. */
    peerFloor?: PeerFloorOptions & { pathFolders: () => readonly string[]; outside?: PeerOutsideDeps };
    /** The calling computer's name from its device, for the holder's notice (this computer's registry). */
    computerName?: (device: string) => string | undefined };
  /** This computer's paired devices and its MOSS home: the node takes another computer's signed answers. */
  answers?: { devices: AnswerDevices; mossHome: string; clock: Pick<Clock, "now"> };
  /** Whether any of the person's devices can sign an answer to another computer's card (`brokerAsker`'s `canSign`). */
  canSign?: () => boolean;
  log?: (line: string) => void;
  /** The engine's notice for the person here (shown in the apps), for a peer's folder the end left unchecked. Always
   *  kept in the log too. */
  holderNotice?: (text: string, about: HolderNoticeAbout) => void;
}): Pick<ComputerNodeOptions, "terminals" | "reviewer" | "cardRecord" | "executor" | "answers" | "askUser" | "peerEditRoots"> {
  const approvals = o.approvals;
  const holderNotice = o.holderNotice === undefined && o.log === undefined ? undefined : (text: string, about: HolderNoticeAbout) => {
    o.log?.(`[environments] notice for the person here: ${text}`);
    o.holderNotice?.(text, about);
  };
  const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
  return {
    ...(approvals && typeof approvals.get === "function" ? { askUser: brokerAsker({ broker: approvals, ...(o.canSign ? { canSign: o.canSign } : {}), ...(o.log ? { log: o.log } : {}) }) } : {}),
    ...(o.answers ? { answers: { devices: o.answers.devices, ledger: new FileAnswerLedger(usedAnswersPath(o.answers.mossHome), o.answers.clock), render: callCardRenderer(sha256) } } : {}),
    ...(o.bash ? { executor: fencedExecutor({ spawner: o.bash.spawner, home: o.bash.home, ...(o.bash.temp === undefined ? {} : { temp: o.bash.temp }), ...(o.bash.mossHome === undefined ? {} : { mossHome: o.bash.mossHome }), ...(o.bash.peerSpawner === undefined ? {} : { peerSpawner: o.bash.peerSpawner }), ...(o.bash.peerFloor === undefined ? {} : { peerFloor: o.bash.peerFloor }), ...(o.bash.computerName === undefined ? {} : { computerName: o.bash.computerName }), ...(holderNotice === undefined ? {} : { holderNotice }), ...(o.log === undefined ? {} : { log: o.log }), os: o.bash.os ?? hostOs() }) } : {}),
    ...(o.bash?.peerFloor === undefined ? {} : { peerEditRoots: (level: Level) => levelShellRoots(level, { ...o.bash!.peerFloor!, pathFolders: o.bash!.peerFloor!.pathFolders() }) }),
    terminals: approvals ? { confirmPaste: confirmPasteVia(approvals, o.computer) } : {},
    reviewer: peerReviewer(o.reviewer, o.log, o.readRules),
    // A broker (or a late-bound proxy for one) without `get` finds no card: a clean "no such card", not a TypeError.
    cardRecord: (id) => (typeof approvals?.get === "function" ? approvals.get(id) : undefined),
  };
}
