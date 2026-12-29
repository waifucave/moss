// What is kept beside a session's transcript, by its id (the deletion lane, item 3): deleted with it. Found by searching
// every place a session id names a file under the home (and the one outside it, the staged images' temp folder):
//
// | Where                                                     | What                                         |
// | :-------------------------------------------------------- | :------------------------------------------- |
// | `transcripts/<bot or _>/<stem>.ndjson`, `.meta.json`      | the log and meta (the host deletes these)    |
// | `sessions-runtime/<id>.json`, `.stderr.log`, `.stderr.log.1` | a bot session's driver state, its runtime's stderr |
// | `sessions-runtime/<id>.local.json`                        | what the local model answered while the bot's own was out of reach |
// | `sessions-runtime/local-model/*/<id>.kv`                  | what the local model has read of it, kept while its engine is let go |
// | the runtime's own files, `<store>/projects/<folder>/<uuid>.*` | by the ids MOSS wrote down (`agent-sessions.ts`) |
// | `agents/<id>/` or `bots/<bot>/agents/<id>/`               | an agent session's ACP transcript            |
// | `run/agents/<id>.json`, `.began`                          | a stopped agent's record (what a resume reads), its agent sessions' ids |
// | `scratch/_/<stem>/`                                       | a session with no bot: its working files     |
// | `outputs/<id>/`, `diffs/<id>/`                            | its outputs and captured diffs               |
// | `pages/<stem>/`                                           | the tools' pages it showed (`mcp-apps/kept.ts`) |
// | `plugin-data/<plugin>/kept/<copy>/`                       | the editors' copies of what wasn't saved in its panels (plugins/office/host/kept-store.ts) |
// | `<tmp>/<id>/` (`sessionTmpDirPath`)                       | pictures staged for it before they were kept |
// | `<home>-received/<id>/` (`receivedRootOf`)                | files and pictures the person sent it (beside the home) |
// | `<home>-chats/<id>/` (`chatFolderOf`)                     | a chat's own folder (beside the home)        |
// | `runtime-state.db`                                        | its runtime rows (the runtime's own §16 deletion) |
//
// A bot's scratch folder and memory are the bot's, not one conversation's: they stay (deleting the bot removes them).
// Before anything is removed the session is written to a journal (`transcripts/deleting.json`), so a stop in the middle
// is finished at the next start (`finishSessionDeletions`); nothing here follows a link (each path is removed as itself). What couldn't be
// removed stays in the journal, and whoever asked hears it (`LeftBehind`): nothing is said to be gone that is still there.
import { removeOwnFolder } from "../fence/live-folder";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BotId, SessionId } from "@waifucave/moss-protocol";
import { botPaths, sessionScratchDir } from "../bots/paths";
import { meanwhilePath } from "../local-model/meanwhile";
import { forgetReading, readingPaths } from "../local-model/reading";
import { transcriptPaths } from "../agents/transcript";
import { agentRecordPath, beganSessions, readAgentRecord, removeAgentRecord, removeBegan } from "../agents/records";
import { ContractError } from "../contracts/common";
import { heldSteps, runHeldAsync, type HeldSteps } from "../platform/rename-retry";
import { leftBehind, SAVED_ID } from "./agent-sessions";
import { deletedHere } from "./tombstones";
import { pointsDir } from "../sessions/work/points";
import { sessionTmpDirPath } from "../agent/session-tmp";
import { outdirPath } from "../sessions/outdir";
import { diffDirPath } from "../diffs/store";
import { pagesDir } from "../mcp-apps/kept";
import { transcriptsDir } from "../sessions/ids";
import { chatFolderOf, receivedRootOf } from "../bots/staged-files";
import { runtimeStderrPath } from "../runtime-sdk/turn-loop/runtime-stderr";

export interface DeletedSession {
  id: string;
  bot?: string;
  kind: string;
  /** The runtime's saved sessions that go with it (`agentSessionsOf`), read before its record went. */
  saved?: string[];
}

/** Part of what was to be deleted is still on the disk. The rest is gone, and this is tried again at the next start. */
export class LeftBehind extends ContractError {
  constructor(readonly sessions: readonly string[]) {
    super("failed", "It is off your list, but some of its files couldn't be removed. MOSS tries again the next time it starts.");
  }
}

export interface SessionFileDeps {
  home: string;
  /** Deletes a saved session of the runtime's whole (`removeSavedSession`); throws when any of it is still there. */
  deleteRuntimeTranscript?(backendSessionId: string, held?: HeldSteps): Promise<unknown>;
  /** How long a file that Windows still holds is waited for: the agent that ran in a chat's folder is told to stop just before, and the
   *  folder can't go until its program has ended. By default a few seconds for the whole deletion. */
  held?: HeldSteps;
  /** The runtime state's rows for the session (`runtime.onSessionDeleted`). */
  onRuntimeRows?(sessionId: string): void;
  log?(line: string): void;
}

const JOURNAL = "deleting.json";
const journalPath = (home: string) => join(transcriptsDir(home), JOURNAL);
const driverStem = (id: string) => id.replace(/[^A-Za-z0-9._-]/g, "_");

function readJournal(home: string): DeletedSession[] {
  try {
    const v = JSON.parse(readFileSync(journalPath(home), "utf8")) as unknown;
    // Only entries shaped as the engine writes them: a session id, and a bot id when there is one. A hand-made or
    // damaged entry is dropped, never turned into paths.
    return Array.isArray(v) ? (v as DeletedSession[]).filter((x) => x && SessionId.safeParse(x.id).success && (x.bot === undefined || BotId.safeParse(x.bot).success) && typeof x.kind === "string")
      .map(({ saved, ...x }) => ({ ...x, ...(Array.isArray(saved) ? { saved: saved.filter((s) => typeof s === "string" && SAVED_ID.test(s)) } : {}) })) : [];
  } catch {
    return [];
  }
}

function writeJournal(home: string, sessions: DeletedSession[]): void {
  if (sessions.length === 0) {
    rmSync(journalPath(home), { force: true });
    return;
  }
  mkdirSync(transcriptsDir(home), { recursive: true });
  const tmp = `${journalPath(home)}.tmp`;
  writeFileSync(tmp, JSON.stringify(sessions), { mode: 0o600 });
  renameSync(tmp, journalPath(home));
}

/** Writes the sessions about to be deleted into the journal, before anything of theirs is removed. */
export function journalSessionDeletion(home: string, sessions: DeletedSession[]): void {
  const have = readJournal(home);
  const known = (s: DeletedSession) => have.find((h) => h.id === s.id)?.saved ?? [];
  const now = sessions.map((s) => { const saved = [...new Set([...known(s), ...(s.saved ?? [])])]; return { ...s, ...(saved.length === 0 ? {} : { saved }) }; });
  writeJournal(home, [...have.filter((h) => !sessions.some((s) => s.id === h.id)), ...now]);
}

/** Takes sessions off the journal without removing anything (their deletion was refused before it began). */
export function unjournalSessions(home: string, ids: readonly string[]): void {
  writeJournal(home, readJournal(home).filter((x) => !ids.includes(x.id)));
}

/** The copies of unsaved work the bundled editors made in a session's panels: each says the tab it is of, `<session>/<tab>`. */
function keptCopies(home: string, session: string): string[] {
  const dirs = (at: string): string[] => { try { return readdirSync(at, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(at, e.name)); } catch { return []; } };
  return dirs(join(home, "plugin-data")).flatMap((plugin) => dirs(join(plugin, "kept"))).filter((copy) => {
    try {
      const { tab } = JSON.parse(readFileSync(join(copy, "meta.json"), "utf8")) as { tab?: unknown };
      return typeof tab === "string" && tab.startsWith(`${session}/`);
    } catch { return false; }
  });
}

/** Every path kept beside one session, besides its log and meta. */
export function sessionSidePaths(home: string, s: DeletedSession): string[] {
  const paths = [join(home, "sessions-runtime", `${driverStem(s.id)}.json`), runtimeStderrPath(home, s.id), `${runtimeStderrPath(home, s.id)}.1`, meanwhilePath(home, s.id), ...readingPaths(home, s.id)];
  paths.push(...keptCopies(home, s.id));
  // Each of these refuses an id it could never have made a folder for: then there is nothing of it to remove.
  const tryAdd = (make: () => string) => {
    try {
      paths.push(make());
    } catch {
      // never made
    }
  };
  tryAdd(() => outdirPath(home, s.id));
  tryAdd(() => diffDirPath(home, s.id));
  tryAdd(() => pagesDir(home, s.id));
  tryAdd(() => transcriptPaths(home, s.id, s.bot).dir);
  // A stopped agent's daemon record (`run/agents/<id>.json`, which a stop leaves for a later message to resume it by).
  tryAdd(() => agentRecordPath(home, s.id));
  tryAdd(() => agentRecordPath(home, s.id).replace(/\.json$/, ".began"));
  tryAdd(() => pointsDir(home, s.id));
  tryAdd(() => sessionTmpDirPath(s.id));
  // A coding session's files from a paired phone, in their folder beside the home (lane PH's `staged-files.ts`).
  if (/^[A-Za-z0-9_-]{1,96}$/.test(s.id)) tryAdd(() => join(receivedRootOf(home), s.id));
  if (s.bot === undefined) tryAdd(() => chatFolderOf(home, s.id));
  if (s.bot === undefined) tryAdd(() => sessionScratchDir(home, { id: s.id }));
  // A deleted bot's scratch folder, where its commands and its agents ran (its id is never given again, so it can be no other bot's).
  const bot = s.bot;
  if (bot !== undefined) tryAdd(() => { if (!deletedHere(home).bots.includes(bot)) throw new Error("the bot stays"); return botPaths(home, bot).scratch; });
  return paths;
}

const stillThere = (path: string): boolean => { try { lstatSync(path); return true; } catch { return false; } };

/** Removes what is kept beside each deleted session, then takes it off the journal. One that can't be removed whole stays on it, the others
 *  still go, and it is thrown at the end (`LeftBehind`). */
export async function removeSessionFiles(deps: SessionFileDeps, sessions: DeletedSession[]): Promise<void> {
  const left: string[] = [];
  const journaled = readJournal(deps.home);
  const held = deps.held ?? heldSteps();
  for (const s of sessions) {
    forgetReading(s.id);
    // The runtime's own saved sessions: those read before its record went, those written down since, and a bot's, which its state names.
    const saved = new Set([...(s.saved ?? []), ...(journaled.find((j) => j.id === s.id)?.saved ?? []), ...beganSessions(deps.home, s.id)]);
    const current = readAgentRecord(deps.home, s.id)?.agentSessionId;
    if (current !== undefined) saved.add(current);
    const state = join(deps.home, "sessions-runtime", `${driverStem(s.id)}.json`);
    try {
      const raw = JSON.parse(readFileSync(state, "utf8")) as { backendSessionId?: unknown };
      if (typeof raw.backendSessionId === "string") saved.add(raw.backendSessionId);
    } catch {
      // No driver state.
    }
    let whole = true;
    const failed = (what: string, err?: unknown) => {
      whole = false;
      deps.log?.(`[sessions] ${s.id}: ${what} wasn't removed${err === undefined ? "" : ` (${(err as NodeJS.ErrnoException).code ?? (err instanceof Error ? err.name : "error")})`}; tried again at the next start`);
    };
    for (const id of saved) {
      if (!SAVED_ID.test(id)) continue;
      try { await deps.deleteRuntimeTranscript?.(id, held); } catch (err) { failed("a saved session of its agent", err); }
    }
    // What names the saved sessions goes only once they are gone.
    const names = new Set([state, ...["json", "began"].map((e) => join(deps.home, "run", "agents", `${s.id}.${e}`))]);
    for (const p of sessionSidePaths(deps.home, s)) {
      if (!whole && names.has(p)) continue;
      let kept = false;
      try {
        // A scratch folder may hold another computer's files, mounted: that is never entered, and stays (fence/live-folder.ts).
        await runHeldAsync(held(p, () => {
          const code = removeOwnFolder(p, (line) => { kept = p.startsWith(join(deps.home, "scratch")); console.error(`deletion: ${line}`); });
          if (!kept && stillThere(p)) throw Object.assign(new Error("still there"), { code });
        }));
      } catch (err) {
        failed("a file beside it", err);
      }
    }
    try {
      deps.onRuntimeRows?.(s.id);
    } catch {
      // The runtime's own deletion logs its failures.
    }
    if (whole) writeJournal(deps.home, readJournal(deps.home).filter((x) => x.id !== s.id));
    else left.push(s.id);
  }
  if (left.length > 0) throw new LeftBehind(left);
}

/** Tries again what a deletion of these sessions left (`LeftBehind`). */
export async function removeWhatIsLeft(deps: SessionFileDeps, ids: readonly string[]): Promise<void> {
  await removeSessionFiles(deps, readJournal(deps.home).filter((s) => ids.includes(s.id)));
}

/** At start: finishes every session deletion a stop cut short. Never throws. */
export async function finishSessionDeletions(deps: SessionFileDeps): Promise<number> {
  if (!existsSync(journalPath(deps.home))) return 0;
  const left = readJournal(deps.home);
  try {
    // (Nothing of these runs any more, and the start doesn't wait.)
    await removeSessionFiles({ ...deps, held: heldSteps({ budgetMs: 0 }) }, left);
  } catch {
    // Left in the journal for the next start.
  }
  return left.length;
}

/** At start: what deletions of an earlier MOSS left of the runtime's own files, where it is certain whose they were (`leftBehind`). Never throws. */
export async function clearLeftBehind(deps: SessionFileDeps): Promise<number> {
  let gone = 0;
  try {
    const { saved, records } = await leftBehind(deps.home);
    let whole = true;
    for (const id of saved) {
      try { await deps.deleteRuntimeTranscript?.(id, heldSteps({ budgetMs: 0 })); gone++; } catch { whole = false; /* tried again at the next start */ }
    }
    if (whole) for (const id of records) { removeAgentRecord(deps.home, id); removeBegan(deps.home, id); }
  } catch (err) {
    deps.log?.(`[sessions] what earlier deletions left couldn't be looked at (${err instanceof Error ? err.name : "error"})`);
  }
  if (gone > 0) deps.log?.(`[sessions] ${gone} saved session(s) of deleted conversations were still there; removed`);
  return gone;
}
