// The app sees only the bot's own tree. Use the same session read decision as
// a reply file, both when disclosing a name and when opening it later.
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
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

export async function botHome(home: string, bot: string, path: string, refusal: (real: string) => Promise<string | undefined>) {
  const parts = path === "" ? [] : path.split("/");
  if (!parts.every(visible) || parts[0]?.toLowerCase() === "agents") throw unavailable();
  try {
    const base = realpathSync(home);
    const root = botPaths(base, bot).root;
    // Resolve from the engine's trusted home down, including the bot folder.
    const inspect = (file: string) => {
      const st = lstatSync(file);
      if (st.isSymbolicLink() || isReparsePoint(file) || realpathSync(file) !== file) throw unavailable();
      if (!st.isDirectory() && !(st.isFile() && st.nlink === 1)) throw unavailable();
      return st;
    };
    let at = base;
    for (const part of [...relative(base, root).split(sep), ...parts]) {
      at = join(at, part);
      inspect(at);
    }
    if (await refusal(at)) throw unavailable();
    if (inspect(at).isFile()) {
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
    const names = readdirSync(at);
    if (names.length > LIST_MAX_ENTRIES) throw new ContractError("refused", "Too many entries to show this folder.");
    for (const name of names) {
      if (!visible(name) || (!path && name.toLowerCase() === "agents")) continue;
      const child = join(at, name);
      try {
        const st = inspect(child);
        if (!await refusal(child)) entries.push({ name, folder: st.isDirectory() });
      } catch { /* A missing or unreadable child has no row. */ }
    }
    entries.sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
    return { entries };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    throw unavailable();
  }
}
