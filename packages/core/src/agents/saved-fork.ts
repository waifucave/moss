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

/** `projects`: where the runtime keeps saved sessions (this home's, unless a test's lie elsewhere). */
export async function forkSaved(home: string, from: string, at?: AnswerPoint, projects = join(storeHomeFor(home), "projects")): Promise<string> {
  const { sessionId } = await mossSessions(home).forkSession(from);
  if (at === undefined) return sessionId;
  for (const key of await readdir(projects)) {
    const path = join(projects, key, `${sessionId}.jsonl`);
    const text = await readFile(path, "utf8").catch(() => undefined);
    if (text === undefined) continue;
    const kept = cutAfter(text.split("\n"), at);
    if (kept === undefined) break;
    await writeFile(`${path}.cut`, `${kept.join("\n")}\n`, { mode: 0o600 });
    await rename(`${path}.cut`, path);
    return sessionId;
  }
  await mossSessions(home).deleteSession(sessionId).catch(() => {});
  throw new ContractError("refused", "The agent no longer has that answer in its memory, so it can't go on from there. Choose a later one.");
}
