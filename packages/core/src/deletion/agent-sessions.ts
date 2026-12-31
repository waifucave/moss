// The runtime's saved sessions a conversation had (`<store>/projects/<folder>/<uuid>.*`: the whole conversation, what the provider gave, what
// was allowed), found so that deleting the conversation takes them along. Only what is certain counts: an id MOSS wrote down for that session,
// never a folder's name or a file's age.
//
// | Where an id stands                          | Whose it is                                                                  |
// | :------------------------------------------ | :--------------------------------------------------------------------------- |
// | `run/agents/<id>.began`                     | every agent session this one began or was given (since 2026-12-24)           |
// | `run/agents/<id>.json`                      | the one it goes on with                                                      |
// | its record's `agent_started` lines          | its own, also one whose id was written over later                            |
// | the same, copied from another (`copiedFrom`) | the first one's: only gone when no session that stays names it               |
// | `sessions-runtime/<id>.json`                | a bot's (read by `session-files.ts`)                                         |
import { SAVED_ID } from "./saved-id";
import { lstat, readdir, readFile, rmdir } from "node:fs/promises";
import { join, sep } from "node:path";
import { BOT_ARCHIVE_DIR } from "@waifucave/moss-protocol";
import { sessionScratchDir } from "../bots/paths";
import { chatFolderOf } from "../bots/staged-files";
import { beganSessions, readAgentRecord, removeBegan } from "../agents/records";
import { storeHomeFor } from "../agent/paths";
import { buildCoreBrand } from "../runtime-sdk/brand";
import { tempPlacesOf } from "../runtime-sdk/session-temp";
import { runtimeSessionTemp } from "../fence/runtime-sockets";
import { removeOwnFolder } from "../fence/live-folder";
import { heldSteps, runHeldAsync, type HeldSteps } from "../platform/rename-retry";
import { botSegment, sessionFileStem, sessionLogPath, transcriptsDir } from "../sessions/ids";
import { deletedHere } from "./tombstones";

export { SAVED_ID } from "./saved-id";

const names = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);
const text = (path: string): Promise<string> => readFile(path, "utf8").catch(() => "");
/** The same, where an answer that isn't there must not be taken for none: undefined when the drive refuses it. */
const known = <T>(read: Promise<T>, none: T): Promise<T | undefined> => read.catch((err: unknown) => ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ENOTDIR" ? none : undefined));
const there = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);

/** The agent sessions the record at `path` names, its own apart from those of the session it was copied from. */
async function inLog(path: string): Promise<{ own: string[]; copied: string[] }> {
  const own: string[] = [], copied: string[] = [];
  for (const line of (await text(path)).split("\n")) {
    if (!line.includes('"agent_started"')) continue;
    try {
      const r = JSON.parse(line) as { copiedFrom?: unknown; event?: { type?: unknown; agentSessionId?: unknown } };
      if (r.event?.type === "agent_started" && typeof r.event.agentSessionId === "string") (r.copiedFrom === undefined ? own : copied).push(r.event.agentSessionId);
    } catch { /* a line cut short by a crash */ }
  }
  return { own, copied };
}

const archives = (home: string): string => join(home, ...BOT_ARCHIVE_DIR.split("/"));

/** Where a session's record lies: in the home, or in its bot's archive. */
async function logOf(home: string, s: { id: string; bot?: string }): Promise<string> {
  const live = sessionLogPath(home, s.bot, s.id);
  return s.bot === undefined || await there(live) ? live : join(archives(home), botSegment(s.bot), "transcripts", `${sessionFileStem(s.id)}.ndjson`);
}

/** What the sessions that stay go on with or began; every id, while the records that say so can't be listed. */
async function kept(home: string, going: (id: string) => boolean): Promise<{ has(id: string): boolean }> {
  const records = await known(readdir(join(home, "run", "agents")), []);
  if (records === undefined) return { has: () => true };
  return new Set(records.flatMap((n) => {
    const id = /^(.+)\.(?:json|began)$/.exec(n)?.[1];
    return id === undefined || going(id) ? [] : written(home, id);
  }));
}

const written = (home: string, id: string): string[] => {
  const current = readAgentRecord(home, id)?.agentSessionId;
  return [...beganSessions(home, id), ...(current === undefined ? [] : [current])];
};

/** Every saved session that goes with these sessions, by the session: read before anything of them is removed. */
export async function agentSessionsOf(home: string, gone: readonly { id: string; bot?: string }[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>(), going = new Set(gone.map((s) => s.id));
  const logs = await Promise.all(gone.map((s) => logOf(home, s)));
  const from = await Promise.all(gone.map(async (s, i) => ({ id: s.id, ...(await inLog(logs[i]!)), kept: written(home, s.id) })));
  const own = new Set(from.flatMap((f) => [...f.own, ...f.kept]));
  const copied = [...new Set(from.flatMap((f) => f.copied))].filter((id) => !own.has(id) && SAVED_ID.test(id));
  // What a session that stays goes on with or began is that one's, whatever a record here says.
  const stays = await kept(home, (id) => going.has(id));
  const named = new Set<string>();
  if (copied.length > 0) {
    const mine = new Set(logs);
    const live = await known(readdir(transcriptsDir(home)), []), away = await known(readdir(archives(home)), []);
    // (A record that can't be read now may name any of them: then all of them stay.)
    let whole = live !== undefined && away !== undefined;
    for (const dir of [...(live ?? []).map((n) => join(transcriptsDir(home), n)), ...(away ?? []).map((n) => join(archives(home), n, "transcripts"))]) {
      const its = await known(readdir(dir), []);
      if (its === undefined) { whole = false; break; }
      for (const n of its) {
        if (!n.endsWith(".ndjson") || mine.has(join(dir, n))) continue;
        const log = await known(readFile(join(dir, n), "utf8"), "");
        if (log === undefined) whole = false;
        else for (const id of copied) if (log.includes(id)) named.add(id);
      }
    }
    if (!whole) for (const id of copied) named.add(id);
  }
  for (const f of from) out.set(f.id, [...new Set([...f.own, ...f.kept, ...f.copied.filter((id) => !named.has(id))])].filter((id) => SAVED_ID.test(id) && !stays.has(id)));
  return out;
}

/** The sessions among these whose agent another computer runs for this one, which keeps them (`agent.open`): what that agent's runtime keeps lies
 *  there. A copy of a session that another computer keeps isn't one: it is deleted there, by the person. */
export async function placedOf(home: string, gone: readonly { id: string; bot?: string }[], self: string): Promise<{ id: string; computer: string; kept?: true }[]> {
  const out: { id: string; computer: string; kept?: true }[] = [];
  for (const s of gone) {
    const log = await logOf(home, s);
    try {
      const meta = JSON.parse(await text(log.replace(/\.ndjson$/, ".meta.json"))) as { kind?: unknown; computer?: unknown; kept?: { by?: unknown } };
      if (meta.kind === "bot" || typeof meta.computer !== "string" || meta.computer.toLowerCase() === self.toLowerCase()) continue;
      const first = JSON.parse((await text(log)).split("\n", 1)[0]!) as { copiedFrom?: unknown };
      // (A bot's agent that computer keeps goes with the bot's session here. A coding session's is asked for by itself.)
      if (first.copiedFrom === undefined || meta.kept?.by === self) out.push({ id: s.id, computer: meta.computer });
      else if (meta.kind === "agent" && typeof meta.kept?.by === "string") out.push({ id: s.id, computer: meta.computer, kept: true });
    } catch { /* no record to say so */ }
  }
  return out;
}

/** For another of the person's computers, which has deleted a session whose agent ran here (`agent.forget`): what the runtime keeps of that agent
 *  goes. `saved` are the ids that computer wrote down for it; those written down here count as well. False when some of it is still there. */
export async function forgetPlaced(home: string, id: string, saved: readonly string[]): Promise<boolean> {
  const stays = await kept(home, (other) => other === id);
  let whole = true;
  for (const s of new Set([...beganSessions(home, id), ...saved])) {
    if (!SAVED_ID.test(s) || stays.has(s)) continue;
    await removeSavedSession(home, s).catch(() => { whole = false; });
  }
  if (whole) removeBegan(home, id);
  return whole;
}

/** The folders in `top` that hold a `name`, asked 32 at a time. */
async function holding(top: string, name: string): Promise<string[]> {
  const dirs = (await names(top)).map((key) => join(top, key)), out: string[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: 32 }, async () => {
    while (next < dirs.length) { const dir = dirs[next++]!; if (await there(join(dir, name))) out.push(dir); }
  }));
  return out;
}

/** Removes a saved session whole: every `<id>.*` and `<id>/` beside it in the store, and its temp folder. What Windows still holds is waited for
 *  (`held`). Throws when any of it is still there. */
export async function removeSavedSession(home: string, id: string, held: HeldSteps = heldSteps()): Promise<void> {
  if (!SAVED_ID.test(id)) return;
  const projects = join(storeHomeFor(home), "projects");
  const temp = runtimeSessionTemp({ cwd: home, sessionId: id, brand: buildCoreBrand(undefined, home) });
  const left: string[] = [];
  // Every folder is asked: which one it is isn't known for sure (the session's folder may have been changed, which an environment its agent ran on doesn't
  // hear). In the temp folder, which can hold thousands, each is asked for the session's own name alone.
  // (There it has a name of its own, and one an older MOSS left has another: `tempPlacesOf`.)
  const folders = (await names(projects)).map((key) => ({ dir: join(projects, key), name: id }));
  for (const { top, name } of temp === undefined ? [] : tempPlacesOf(temp, id)) folders.push(...(await holding(top, name)).map((dir) => ({ dir, name })));
  for (const { dir, name } of folders) {
    const its = (await names(dir)).filter((n) => n === name || n.startsWith(`${name}.`)).map((n) => join(dir, n));
    if (its.length === 0) continue;
    for (const p of its) await runHeldAsync(held(p, () => { const code = removeOwnFolder(p); if (code !== undefined) throw Object.assign(new Error("still there"), { code }); })).catch(() => { /* seen below */ });
    for (const p of its) if (await there(p)) left.push(p);
    // The folder itself, once nothing is kept in it any more: its name is the path of the session's folder.
    await rmdir(dir).catch(() => { /* others' sessions, or a project's memory */ });
  }
  if (left.length > 0) throw new Error(`${left.length} of a saved session's files couldn't be removed`);
}

/** The folder a saved session ran in, by its own lines. */
async function ranIn(path: string): Promise<string | undefined> {
  for (const line of (await text(path)).split("\n", 50)) {
    try { const { cwd } = JSON.parse(line) as { cwd?: unknown }; if (typeof cwd === "string") return cwd; } catch { /* not one */ }
  }
  return undefined;
}

/** What deletions of an earlier MOSS left: saved sessions that are certainly a deleted conversation's, because a record MOSS wrote for that
 *  conversation still names them, or because they ran in a folder that was the deleted chat's, session's or bot's alone. Any other is left. */
export async function leftBehind(home: string): Promise<{ saved: string[]; /** The deleted sessions such a record is still there of. */ records: string[] }> {
  const { sessions, bots } = deletedHere(home);
  const gone = new Set(sessions);
  const records = [...new Set((await names(join(home, "run", "agents"))).flatMap((n) => /^(.+)\.(?:json|began)$/.exec(n)?.[1] ?? []))].filter((id) => gone.has(id));
  const out = new Set(records.flatMap((id) => written(home, id)));
  const folders = [
    ...sessions.flatMap((id) => { try { return [chatFolderOf(home, id), sessionScratchDir(home, { id })]; } catch { return []; } }),
    ...bots.map((bot) => join(home, "scratch", botSegment(bot))),
  ];
  // (The store's folders are named after the one the session ran in: only those that could be are opened.)
  const flat = (p: string) => p.replace(/[^A-Za-z0-9]/g, "-");
  const tails = folders.map((f) => flat(f.split(/[\\/]/).slice(-1)[0]!));
  const projects = join(storeHomeFor(home), "projects");
  if (tails.length > 0) for (const key of await names(projects)) {
    if (!tails.some((t) => flat(key).includes(t))) continue;
    for (const n of await names(join(projects, key))) {
      const id = n.endsWith(".jsonl") ? n.slice(0, -".jsonl".length) : "";
      if (!SAVED_ID.test(id)) continue;
      const cwd = await ranIn(join(projects, key, n));
      if (cwd !== undefined && folders.some((f) => cwd === f || cwd.startsWith(f + sep))) out.add(id);
    }
  }
  const stays = await kept(home, (id) => gone.has(id));
  return { saved: [...out].filter((id) => SAVED_ID.test(id) && !stays.has(id)), records };
}
