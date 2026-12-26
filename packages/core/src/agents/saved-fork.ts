// A copy of a saved session of MOSS's own agent, under an id of its own, whole or up to one answer: what a side chat and a session
// gone on from another begin with (beside.ts). The runtime makes the copy (`forkSession`: the conversation and what belongs to it, the
// first one untouched); the copy alone is then cut after the answer, before anything opens it.
import { createHash } from "node:crypto";
import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { storeHomeFor } from "../agent/paths";
import { ContractError } from "../contracts/common";
import type { AnswerPoint } from "../contracts/agent-backend";
import { mossSessions } from "../runtime-sdk/sessions";

export const answerHash = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** The words of an assistant entry, as the person was shown them. */
function saidIn(entry: { type?: unknown; isSidechain?: unknown; message?: { content?: unknown } }): string {
  if (entry.type !== "assistant" || entry.isSidechain === true) return "";
  const { content } = entry.message ?? {};
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.flatMap((b: { type?: unknown; text?: unknown }) => (b?.type === "text" && typeof b.text === "string" ? [b.text] : [])).join("") : "";
}

/** The lines of a saved conversation up to an answer, that one included; undefined when it isn't there. */
export function cutAfter(lines: readonly string[], at: AnswerPoint): string[] | undefined {
  let nth = 0;
  for (const [i, line] of lines.entries()) {
    if (!line.includes('"assistant"')) continue;
    let said: string;
    try { said = saidIn(JSON.parse(line) as object); } catch { continue; }
    if (said !== "" && answerHash(said) === at.sha256 && ++nth === at.nth) return lines.slice(0, i + 1);
  }
  return undefined;
}

/** The lines of a saved conversation up to the end of the step that made one of `calls`: with its results and what came in with them, before the next answer. Undefined
 *  where none of them has its result. */
export function cutAfterStep(lines: readonly string[], calls: readonly string[]): string[] | undefined {
  const entryOf = (line: string): { type?: unknown; isSidechain?: unknown; message?: { content?: unknown } } | undefined => { try { return JSON.parse(line) as object; } catch { return undefined; } };
  for (const call of calls) {
    const at = lines.findIndex((line) => {
      if (!line.includes(call) || !line.includes('"tool_result"')) return false;
      const e = entryOf(line), content = e?.message?.content;
      return e?.type === "user" && e.isSidechain !== true && Array.isArray(content) && content.some((b: { type?: unknown; tool_use_id?: unknown }) => b?.type === "tool_result" && b.tool_use_id === call);
    });
    if (at < 0) continue;
    const next = lines.findIndex((line, i) => { if (i <= at || !line.includes('"assistant"')) return false; const e = entryOf(line); return e?.type === "assistant" && e.isSidechain !== true; });
    return lines.slice(0, next < 0 ? lines.length : next);
  }
  return undefined;
}

/** `projects`: where the runtime keeps saved sessions (this home's, unless a test's lie elsewhere). With `calls`, undefined while the step isn't saved with its results. */
export async function forkSaved(home: string, from: string, at?: AnswerPoint, projects?: string): Promise<string>;
export async function forkSaved(home: string, from: string, at: { calls: readonly string[] }, projects?: string): Promise<string | undefined>;
export async function forkSaved(home: string, from: string, at?: AnswerPoint | { calls: readonly string[] }, projects = join(storeHomeFor(home), "projects")): Promise<string | undefined> {
  const { sessionId } = await mossSessions(home).forkSession(from);
  if (at === undefined) return sessionId;
  for (const key of await readdir(projects)) {
    const path = join(projects, key, `${sessionId}.jsonl`);
    const text = await readFile(path, "utf8").catch(() => undefined);
    if (text === undefined) continue;
    const lines = text.split("\n").filter((l) => l !== "");
    const kept = "calls" in at ? cutAfterStep(lines, at.calls) : cutAfter(lines, at);
    if (kept === undefined) break;
    await writeFile(`${path}.cut`, `${kept.join("\n")}\n`, { mode: 0o600 });
    await rename(`${path}.cut`, path);
    return sessionId;
  }
  await mossSessions(home).deleteSession(sessionId).catch(() => {});
  if ("calls" in at) return undefined;
  throw new ContractError("refused", "The agent no longer has that answer in its memory, so it can't go on from there. Choose a later one.");
}
