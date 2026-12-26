// The daemon's own record of each agent session (review 1): what a reattach after a restart trusts. It lives in
// `<home>/run/agents/<session>.json`, inside the daemon's run folder, which the fence denies to every bot and agent
// for reading and writing (`run-folder`). The `agent.json` in the transcript folder is the bot's copy to read, and
// nothing reads it back.
//
// A reattach takes who the session is (kind, bot, parent, backend, root, computer) from the session host's own view,
// and checks this record against it; the record adds only what the host doesn't keep: the agent's own session id and
// a routine's raised level. The root is resolved and checked again (`checkAgentRoot`) as if the agent were new.
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { LEVELS, type Level } from "@waifucave/moss-protocol";
import type { SessionFork } from "../contracts/agent-backend";
import { heldKept, type HeldTools } from "./held-tools";

export interface DaemonAgentRecord {
  v: 1;
  sessionId: string;
  backend: string;
  /** The plugin whose entry the backend was (`moss/agent-cursor`, or `moss` for the core's own): a reattach goes on
   *  only with the same plugin's backend, never another plugin's that took the id since (#233's review). */
  pluginId?: string;
  bot?: string;
  parent?: string;
  /** Model-named member folder, including when a peer reopens it. */
  projectMember?: true;
  computer: string;
  /** The root's tree path. */
  root: string;
  /** The folders the person gave the session beside it (`session.addFolder`), as tree paths. */
  folders?: string[];
  /** They changed since the agent was last told of them: its next prompt says which they are now. */
  foldersUntold?: true;
  /** The folder it worked in until the person changed it (`session.changeFolder`), until its agent was told. */
  rootWas?: string;
  /** The person took the folder's files back since the agent last heard from them (`session.goBack`): its next prompt says so. */
  wentBack?: true;
  /** The answer style the person chose for the session (`session.setStyle`), by name; none: the agent's own way. */
  style?: string;
  /** It changed since the agent last heard from them. */
  styleUntold?: true;
  /** The person let it split a big task among many agents at once (`session.setManyAgents`). */
  manyAgents?: true;
  /** The size, in tokens, at which the agent makes the conversation short, where the person chose one (`session.setCompactAt`). */
  compactSize?: number;
  /** The same as it was kept before 2026-12-23, a share of the model's window: it becomes the size it meant. */
  compactAt?: number;
  /** A routine's raised level the delegation runs at (§7). */
  level?: Level;
  /** The approval level the person chose for a session run here for another computer (`session.setLevel`), which keeps the
   *  session's view: this computer holds it so a restart keeps it. A session this computer keeps itself holds it in its own record. */
  chosen?: Level;
  /** The agent's own session id, for `session/load` or `session/resume`. */
  agentSessionId?: string;
  /** Whether the agent has said anything on that saved session (`heard.ts`): one it has is opened again, never replaced by an empty one.
   *  Absent in a record from before 2026-12-24, and in one copied or moved here: the session's own record then says. */
  heard?: boolean;
  /** An older saved session of the conversation that its agent said it can't open: it isn't tried at every start (`heard.ts`, `placeTaken`). */
  gaveUp?: string;
  /** A side chat or a session gone on from another (beside.ts), whose agent hasn't started yet: the saved session it begins as
   *  a copy of. Gone once it has one of its own (`agentSessionId`). */
  fork?: SessionFork;
  /** What its agent is told ahead of the person's first message there, until it has answered. */
  first?: string;
  /** A copy of another conversation of MOSS's own agent: the agent session whose prompt cache it asks for (`Options.promptCacheSharedWith`). */
  cacheOf?: string;
  /** The plugin agent definition it started from, `<plugin>:<id>`. */
  definition?: string;
  /** The tools that definition holds the session to (held-tools.ts), as they were when it started. */
  held?: HeldTools;
  /** A chat (`agents/chat.ts`): it sees its own folder alone. */
  chat?: true;
  /** The person opened it from MOSS's own window (`agent.start` from the app), which draws what an agent writes in
   *  OpenUI Lang: its instructions carry the visual answers section, at each start of the session (a reattach too). */
  visual?: true;
  /** The name of the session's bridge server (`moss_` and 16 hex digits). It is the session's for good: the agent's own
   *  history holds the tools it was offered under that name (`mcp__<server>__<tool>`, its frozen tool list and the tools it
   *  loaded), so a reattach after a restart goes on under the same name, never a new one that leaves that history naming a
   *  server the agent no longer has. */
  bridge?: string;
  startedAt: number;
}

/** What of it goes with a session handed to another computer (moves.ts): who its agent is, never a level, a folder or a computer. */
export const HandedRecord = z.object({
  backend: z.string().min(1).max(200), pluginId: z.string().max(200).optional(), definition: z.string().max(400).optional(), visual: z.literal(true).optional(),
  bridge: z.string().regex(/^moss_[0-9a-f]{16}$/).optional(), agentSessionId: z.string().regex(/^[\w-]{1,128}$/).optional(), startedAt: z.number().finite(),
  projectMember: z.literal(true).optional(), rootWas: z.string().min(1).max(4096).optional(),
});
export type HandedRecord = z.infer<typeof HandedRecord>;

const SavedFork = z.object({ from: z.string().min(1).max(256), at: z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/), nth: z.number().int().positive() }).optional() });

/** A bridge server name as the manager mints it: `moss_` and 16 hex digits. */
export const BRIDGE_NAME_RE = /^moss_[0-9a-f]{16}$/;

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function agentRecordPath(home: string, sessionId: string): string {
  if (!ID_RE.test(sessionId)) throw new Error("not an agent session id");
  return join(home, "run", "agents", `${sessionId}.json`);
}

export function writeAgentRecord(home: string, rec: DaemonAgentRecord): void {
  const path = agentRecordPath(home, rec.sessionId);
  mkdirSync(join(home, "run", "agents"), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 });
  renameSync(tmp, path);
}

const beganPath = (home: string, sessionId: string): string => agentRecordPath(home, sessionId).replace(/\.json$/, ".began");

/** Writes down that the session began, or was given, the agent session `agentSession`. The record names the last one alone, and goes when the
 *  session stops for good; this stays as long as the session does, so deleting it takes every one along (`deletion/agent-sessions.ts`). */
export function noteAgentSession(home: string, sessionId: string, agentSession: string): void {
  if (!/^[\w-]{1,128}$/.test(agentSession) || beganSessions(home, sessionId).includes(agentSession)) return;
  mkdirSync(join(home, "run", "agents"), { recursive: true, mode: 0o700 });
  appendFileSync(beganPath(home, sessionId), `${agentSession}\n`, { mode: 0o600 });
}

/** The computer that opened the session's agent here for a session it keeps itself: the last one to, after a takeover (`agent.open`). */
export function noteOpener(home: string, sessionId: string, device: string): void {
  if (/\s/.test(device) || openerOf(home, sessionId) === device) return;
  mkdirSync(join(home, "run", "agents"), { recursive: true, mode: 0o700 });
  appendFileSync(beganPath(home, sessionId), `for ${device}\n`, { mode: 0o600 });
}

export function openerOf(home: string, sessionId: string): string | undefined {
  try { return readFileSync(beganPath(home, sessionId), "utf8").split("\n").filter((l) => l.startsWith("for ")).at(-1)?.slice(4); } catch { return undefined; }
}

/** Every agent session the session began or was given, as written down (`noteAgentSession`). */
export function beganSessions(home: string, sessionId: string): string[] {
  try { return readFileSync(beganPath(home, sessionId), "utf8").split("\n").filter((l) => /^[\w-]{1,128}$/.test(l)); } catch { return []; }
}

export function removeBegan(home: string, sessionId: string): void { rmSync(beganPath(home, sessionId), { force: true }); }

export function readAgentRecord(home: string, sessionId: string): DaemonAgentRecord | undefined {
  const r = readAgentRecordFully(home, sessionId);
  return r.kind === "ok" ? r.record : undefined;
}

/** Read errors that pass by themselves (too many open files, a busy or briefly unavailable file, an I/O error): the read is tried
 *  again later. Any other error counts as for good. */
const TRANSIENT_READ_ERRORS: ReadonlySet<string> = new Set(["EMFILE", "ENFILE", "EBUSY", "EAGAIN", "EINTR", "EIO"]);

/** The daemon's record, or why not: `missing` and `malformed` hold for good; `transient` is a read error that may pass
 *  (a reattach tries again later instead of ending a live agent). `read` is for tests. */
export type AgentRecordRead =
  | { kind: "ok"; record: DaemonAgentRecord }
  | { kind: "missing" }
  | { kind: "malformed" }
  | { kind: "transient"; code: string };

export function readAgentRecordFully(home: string, sessionId: string, read: (path: string) => string = (path) => readFileSync(path, "utf8")): AgentRecordRead {
  let text: string;
  try {
    text = read(agentRecordPath(home, sessionId));
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string" && TRANSIENT_READ_ERRORS.has(code)) return { kind: "transient", code };
    return code === "ENOENT" ? { kind: "missing" } : { kind: "malformed" };
  }
  let r: Partial<DaemonAgentRecord>;
  try {
    r = JSON.parse(text) as Partial<DaemonAgentRecord>;
  } catch {
    return { kind: "malformed" };
  }
  if (r === null || typeof r !== "object") return { kind: "malformed" };
  if (r.v !== 1 || r.sessionId !== sessionId || typeof r.backend !== "string" || typeof r.root !== "string" || typeof r.computer !== "string") return { kind: "malformed" };
  if (r.level !== undefined && !(LEVELS as readonly string[]).includes(r.level)) return { kind: "malformed" };
  if (r.chosen !== undefined && !(LEVELS as readonly string[]).includes(r.chosen)) return { kind: "malformed" };
  if (r.first !== undefined && typeof r.first !== "string") delete r.first;
  if (r.cacheOf !== undefined && typeof r.cacheOf !== "string") delete r.cacheOf;
  // (A list that can't be read holds it to nothing, never to everything.)
  if (r.held !== undefined) r.held = heldKept(r.held)!;
  if (r.fork !== undefined && !SavedFork.safeParse(r.fork).success) return { kind: "malformed" };
  // A name of any other shape is dropped, not trusted: the session then gets a new one.
  if (r.bridge !== undefined && !(typeof r.bridge === "string" && BRIDGE_NAME_RE.test(r.bridge))) delete r.bridge;
  if (r.visual !== undefined && r.visual !== true) delete r.visual;
  if (r.heard !== undefined && typeof r.heard !== "boolean") delete r.heard;
  if (r.gaveUp !== undefined && typeof r.gaveUp !== "string") delete r.gaveUp;
  return { kind: "ok", record: r as DaemonAgentRecord };
}

const movingPath = (home: string, sessionId: string): string => `${agentRecordPath(home, sessionId)}.moving`;

/** A session's move is about to change two records, the host's view and this one: both states are kept until both are written. */
export function markMoving(home: string, before: DaemonAgentRecord, after: DaemonAgentRecord): void {
  writeFileSync(movingPath(home, before.sessionId), JSON.stringify([before, after]), { mode: 0o600 });
}
export function unmarkMoving(home: string, sessionId: string): void { rmSync(movingPath(home, sessionId), { force: true }); }

/** After a stop in between: the record follows the host's view, whichever of the two states that has. */
export function settleMoving(home: string, view: { id: string; computer: string; root?: string }): void {
  let states: DaemonAgentRecord[];
  try { states = JSON.parse(readFileSync(movingPath(home, view.id), "utf8")) as DaemonAgentRecord[]; } catch { return; }
  const now = states.find((r) => r.sessionId === view.id && r.computer === view.computer && r.root === view.root);
  if (now !== undefined) writeAgentRecord(home, now);
  unmarkMoving(home, view.id);
}

export function removeAgentRecord(home: string, sessionId: string): void {
  try {
    rmSync(agentRecordPath(home, sessionId), { force: true });
  } catch {
    // Already gone.
  }
}
