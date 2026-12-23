// A shell command the sandbox stopped at a folder: MOSS asks for that folder itself, by the same checks, card and grant as `RequestAccess` (`openShellFolder`), so a
// bot needs no tool for it where the system names the path it stopped (macOS: the runtime's `sandbox_stopped_writes`; never read out of the command's own words).
//   * A command that FAILED is asked for at once. Once a folder is open the bot is told, the runtime's turn goes on under the wider sandbox, and the BOT runs the command
//     again: MOSS never runs one twice, since its first part may have done something.
//   * A command that ended well, or ran in the background, asks nothing: its result says what was stopped. The same command (or one that names the folder) asks before it
//     runs the next time.
//   * Said once: a folder the person said no to, or one no grant opens, isn't asked for or explained again in the same turn.
import { lstat } from "node:fs/promises";
import { dirname, sep } from "node:path";
import type { TurnOrigin } from "@waifucave/moss-protocol";
import type { BotSessionContext } from "../bots/service";
import { openShellFolder, type RequestAccessDeps } from "./request-access";
import { plainOf } from "./strings";

/** One write the sandbox stopped, as the runtime hands it on. */
export interface StoppedWrite { operation: string; path: string }

/** The most folders one command asks for; the others come up when it is run again. */
export const STOPPED_FOLDERS_MAX = 3;
/** The most commands remembered for their next try. */
const NOTED_MAX = 32;
const WHY_MAX = 500;

/** The hook's field, read as data: only well-formed entries. */
export function stoppedWritesOf(raw: unknown): StoppedWrite[] {
  const list = (raw as { sandbox_stopped_writes?: unknown } | null)?.sandbox_stopped_writes;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 50).filter((w): w is StoppedWrite => typeof (w as StoppedWrite | null)?.path === "string" && typeof (w as StoppedWrite).operation === "string" && (w as StoppedWrite).path.startsWith("/"));
}

/** The folder a stopped write needs: the one it is in, or the nearest above it that exists. */
async function folderOf(path: string): Promise<string> {
  let at = dirname(path);
  for (;;) {
    try { if ((await lstat(at)).isDirectory()) return at; } catch { /* not there: the one above */ }
    const up = dirname(at);
    if (up === at) return at;
    at = up;
  }
}

const inside = (p: string, root: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

/** The folders a command's stopped writes need, each once and none inside another, in the order they were stopped, with the first path stopped in each. `skip`: folders
 *  whose writes are another part's to explain. */
export async function stoppedFolders(writes: readonly StoppedWrite[], skip: readonly string[] = []): Promise<{ folder: string; path: string }[]> {
  const all: { folder: string; path: string }[] = [];
  for (const w of writes) {
    if (inside(w.path, "/dev") || skip.some((s) => inside(w.path, s))) continue;
    const folder = await folderOf(w.path);
    if (!all.some((a) => a.folder === folder)) all.push({ folder, path: w.path });
  }
  return all.filter((a) => !all.some((b) => b !== a && inside(a.folder, b.folder)));
}

/** What a bot is told, and (`goOn`) the note its turn goes on with under the wider sandbox. */
export interface StoppedAnswer { say: string; goOn?: string }
export interface StoppedCall { command: string; description?: string; signal?: AbortSignal; /** Whether the turn can still go on under a changed sandbox. */ canGoOn: boolean }

/** One session's. */
export interface StoppedWrites {
  /** A command that ran here failed with these writes stopped. */
  failed(call: StoppedCall, writes: readonly StoppedWrite[]): Promise<StoppedAnswer | undefined>;
  /** A command that ended well, or in the background, had these stopped. */
  noted(command: string, writes: readonly StoppedWrite[]): void;
  /** Before a command runs: asked for what its last run was stopped at. An answer means the command must not run now. */
  before(call: StoppedCall): Promise<StoppedAnswer | undefined>;
  /** The runtime opened: its sandbox holds every folder open now. */
  opened(): void;
  /** A new turn of the person's or another's. */
  turnStarted(): void;
}

export function stoppedWrites(deps: RequestAccessDeps, ctx: BotSessionContext, origin: () => TurnOrigin | undefined): StoppedWrites {
  /** Open since the sandbox was drawn: the next one has them. */
  const waiting = new Set<string>();
  /** Asked for or explained in this turn, and not open. */
  const said = new Set<string>();
  const notes = new Map<string, readonly StoppedWrite[]>();
  /** One at a time: two commands stopped at one folder are one card. */
  let chain: Promise<unknown> = Promise.resolve();
  const folders = (writes: readonly StoppedWrite[]) => stoppedFolders(writes, [`${ctx.paths.scratch}${sep}home`]);

  const ask = async (call: StoppedCall, at: readonly { folder: string; path: string }[]): Promise<{ open: string[]; lines: string[] }> => {
    const open: string[] = [], lines: string[] = [];
    const why = plainOf((call.description ?? "").trim() || call.command.trim()).slice(0, WHY_MAX);
    let asked = 0;
    for (const { folder, path } of at) {
      if (call.signal?.aborted) break;
      if (waiting.has(folder)) { open.push(folder); continue; }
      if (said.has(folder)) continue;
      if (asked >= STOPPED_FOLDERS_MAX) { lines.push("It was stopped in more folders than that: they come up when you run it again."); break; }
      asked++;
      const r = await openShellFolder(deps, ctx, origin, folder, why, call.signal);
      if (r.ok && r.granted !== undefined) {
        waiting.add(folder);
        open.push(folder);
        if (r.say !== "") lines.push(r.say);
        continue;
      }
      said.add(folder);
      // Writable, and stopped all the same: a place held in every folder (a .git's hooks, an editor's settings).
      lines.push(r.ok ? `Your shell commands can write in ${folder}, but not to ${plainOf(path)}: that is protected in every folder.` : `The sandbox stopped the command at ${plainOf(path)}. ${r.say}`);
      // The person said no: nothing more is asked for this command.
      if (!r.ok && r.answered) break;
    }
    return { open, lines };
  };
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };
  const answer = (open: readonly string[], lines: readonly string[], ran: boolean, canGoOn: boolean): StoppedAnswer | undefined => {
    if (open.length === 0) return lines.length === 0 ? undefined : { say: lines.join("\n") };
    const what = [...new Set(open)].join(" and ");
    const again = ran ? "Run the command that needed it again yourself: its first part may have done something already, so look before you repeat it." : "It was not run: run it now.";
    if (!canGoOn) return { say: [`Your shell commands can write to ${what} from your next turn on: end this one and say what is left.`, ...lines].join("\n") };
    return { say: [`Your shell commands can write to ${what} now.`, ...lines].join("\n"), goOn: `Your shell commands can write to ${what} now. Go on from where you were. ${again} Inside it they still never change a .git.` };
  };

  return {
    failed: (call, writes) => inTurn(async () => {
      const at = await folders(writes);
      if (at.length === 0) return undefined;
      const r = await ask(call, at);
      return answer(r.open, r.lines, true, call.canGoOn);
    }),
    noted(command, writes) {
      const key = command.trim();
      notes.delete(key);
      if (writes.length === 0) return;
      notes.set(key, writes);
      while (notes.size > NOTED_MAX) notes.delete(notes.keys().next().value!);
    },
    before: (call) => {
      const key = call.command.trim();
      const hits = [...notes].filter(([k, writes]) => k === key || writes.some((w) => key.includes(dirname(w.path))));
      if (hits.length === 0 || !call.canGoOn) return Promise.resolve(undefined);
      return inTurn(async () => {
        for (const [k] of hits) notes.delete(k);
        const r = await ask(call, await folders(hits.flatMap(([, writes]) => writes)));
        // Nothing opened: the command runs as it is.
        return r.open.length === 0 ? undefined : answer(r.open, r.lines, false, true);
      });
    },
    opened: () => waiting.clear(),
    turnStarted: () => said.clear(),
  };
}
