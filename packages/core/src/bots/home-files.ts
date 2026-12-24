// The app sees only the bot's own tree. Check every name and open as
// its session through the fence, including the person's current Read rules.
import { lstat, readdir, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { Fence } from "../contracts/fence";
import { personReadDenied, type PersonReadRules } from "../fence/person-reads";
import { readDeniedByRuntime } from "../agent/stage-image";
import { ContractError } from "../contracts/common";
import { checkSegment, hostOs, mayBeShortName } from "../tree/names";
import { isReparsePoint } from "../tree/nofollow";
import { readOwnFile } from "./own-file";
import { botPaths } from "./paths";
import { LIST_MAX_ENTRIES, READ_MAX_BYTES } from "./memory";

function visible(name: string): boolean {
  const os = hostOs();
  try { checkSegment(name, os); } catch { return false; }
  return !mayBeShortName(name, os) && !/[\\\x00-\x1f]/.test(name);
}
const unavailable = () => new ContractError("not_found", "This file or folder is unavailable.");

export interface HomeReads {
  fence: Pick<Fence, "forCaller">;
  personReads(): PersonReadRules;
  userHome: string;
}

export function botHome(home: string, bot: string, path: string, sessionId: string, access: HomeReads): Promise<{ text: string } | { entries: { name: string; folder: boolean }[] }>;
/** Where one file of it is, once it passed the same checks: any kind, any size (`folder`: or a folder). */
export function botHome(home: string, bot: string, path: string, sessionId: string, access: HomeReads, only: "place" | "folder"): Promise<{ place: string }>;
export async function botHome(home: string, bot: string, path: string, sessionId: string, access: HomeReads, only?: "place" | "folder"): Promise<{ text: string } | { entries: { name: string; folder: boolean }[] } | { place: string }> {
  const caller = access.fence.forCaller({ kind: "session", sessionKind: "bot", sessionId, bot });
  // The session's operation judge knows which files belong to this bot.
  // Read the person's rules again after asynchronous filesystem work.
  const allowed = (file: string, op: "list" | "read" | "stat") => {
    const rules = access.personReads();
    return !rules.unreadable && !rules.held.some(r => r.rule === "Read") &&
      !personReadDenied(file, rules, { userHome: access.userHome }) &&
      !readDeniedByRuntime(file, home) && caller.check({ op, path: file }).allowed;
  };
  const parts = path === "" ? [] : path.split("/");
  if (!parts.every(visible) || parts[0]?.toLowerCase() === "agents") throw unavailable();
  try {
    const base = await realpath(home);
    const root = botPaths(base, bot).root;
    // Resolve from the engine's trusted home down, including the bot folder.
    const inspect = async (file: string) => {
      const st = await lstat(file);
      if (st.isSymbolicLink() || isReparsePoint(file) || await realpath(file) !== file) throw unavailable();
      if (!st.isDirectory() && !(st.isFile() && st.nlink === 1)) throw unavailable();
      return st;
    };
    let at = base;
    for (const part of [...relative(base, root).split(sep), ...parts]) {
      at = join(at, part);
      await inspect(at);
    }
    const file = (await inspect(at)).isFile();
    if (!allowed(at, file ? "read" : "list")) throw unavailable();
    if (only !== undefined) {
      if (!file && only !== "folder") throw unavailable();
      return { place: at };
    }
    if (file) {
      const read = readOwnFile(base, at, { maxBytes: READ_MAX_BYTES, whole: true });
      if (!read.ok) {
        if (read.why === "too-large") throw new ContractError("refused", "This file is too large to preview.");
        throw unavailable();
      }
      if (!read.data.includes(0)) {
        try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(read.data) }; } catch { /* binary */ }
      }
      throw new ContractError("refused", "Only text files can be previewed.");
    }
    const entries: { name: string; folder: boolean }[] = [];
    const names = await readdir(at);
    if (names.length > LIST_MAX_ENTRIES) throw new ContractError("refused", "Too many entries to show this folder.");
    for (let i = 0; i < names.length; i += 32) {
      const batch = await Promise.all(names.slice(i, i + 32).map(async name => {
        if (!visible(name) || (!path && name.toLowerCase() === "agents")) return;
        const child = join(at, name);
        const st = await inspect(child).catch(() => undefined);
        return st && { name, folder: st.isDirectory(), child };
      }));
      caller.oneFencedSet(() => {
        for (const entry of batch) {
          if (entry && allowed(entry.child, "stat")) entries.push({ name: entry.name, folder: entry.folder });
        }
      });
    }
    await inspect(at);
    if (!allowed(at, "list")) throw unavailable();
    entries.sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
    return { entries };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    throw unavailable();
  }
}
