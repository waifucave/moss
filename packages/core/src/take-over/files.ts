// The files the other coding agents' makers document for a person's own settings, and nothing else of theirs: no session, history or sign-in
// file. (Read 2026-12-23: code.claude.com/docs/en/settings, /permissions, /mcp, /skills; learn.chatgpt.com/docs/config-file/config-reference,
// /docs/agent-configuration/rules, developers.openai.com/codex/guides/agents-md, /codex/skills; opencode.ai/docs/config, /permissions,
// /mcp-servers, /skills, /rules, /migrate-v1.)
import { open, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";

const FILE_MAX = 16 * 1024 * 1024;
const SKILLS_MAX = 300;

export type Read = { text: string } | "none" | "unreadable";

/** A whole file of at most `max` bytes. Why one couldn't be read is never said with its words. */
export async function readText(path: string, max = FILE_MAX): Promise<Read> {
  let f;
  try { f = await open(path, "r"); } catch (err) { return (err as NodeJS.ErrnoException).code === "ENOENT" ? "none" : "unreadable"; }
  try {
    const s = await f.stat();
    if (!s.isFile() || s.size > max) return "unreadable";
    return { text: (await f.readFile("utf8")).slice(0, max) };
  } catch { return "unreadable"; } finally { await f.close().catch(() => undefined); }
}

/** The skills of a folder: each a folder with a SKILL.md, by its real place (two agents may share one). */
export async function skillsIn(dir: string): Promise<{ folder: string; name: string; text: string }[]> {
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => !n.startsWith(".")).sort().slice(0, SKILLS_MAX);
  const all = await Promise.all(names.map(async (name) => {
    const r = await readText(join(dir, name, "SKILL.md"), 1024 * 1024);
    if (typeof r === "string") return [];
    const folder = await realpath(join(dir, name)).catch(() => undefined);
    return folder === undefined ? [] : [{ folder, name, text: r.text }];
  }));
  return all.flat();
}

/** The `.rules` files of Codex's rules folder. */
export async function rulesIn(dir: string): Promise<Read[]> {
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(".rules")).sort().slice(0, 50);
  return Promise.all(names.map((n) => readText(join(dir, n), 1024 * 1024)));
}
