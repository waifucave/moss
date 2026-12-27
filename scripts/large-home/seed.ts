// The generated home is built with its engine stopped. No real model, repository or transcript.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeAgentRecord } from "../../packages/core/src/agents/records";
import type { SessionRecordBody } from "../../packages/core/src/contracts/session-host";
import type { SessionMeta } from "../../packages/core/src/sessions/durable-host";
import { SessionLogFile } from "../../packages/core/src/sessions/event-log";
import { mintSessionId, sessionLogPath, sessionMetaPath } from "../../packages/core/src/sessions/ids";
import { ensureOutdir } from "../../packages/core/src/sessions/outdir";

export const MODEL = "anthropic/claude-opus-5-5";
export const NEEDLE = "marigold";
export const LAST = "Delivery 5000";
export const OTHER = "Notebook 40";
export interface Bot { id: string; mainSession: string }

function history(home: string, id: string, bot: string | undefined, turns: number, end: number): void {
  const log = new SessionLogFile(sessionLogPath(home, bot, id), id);
  log.load();
  const output = "Row 1234  Reading the entries on this page and checking their totals.\n".repeat(256);
  const put = (body: SessionRecordBody, ts: number) => log.append({ ...body, seq: log.length, sessionId: id, ts }, { durable: false });
  for (let n = 1; n <= turns; n++) {
    const ts = end - (turns - n) * 10_000;
    const text = n === 17 && turns === 2500 ? "Find the marigold inventory." : `Check the notes on page ${n}.`;
    put({ type: "input", input: { from: "user", text, device: "seeddevice000000000", sentAt: ts, clientMessageId: `page-${n}` }, disposition: "turn" }, ts);
    put({ type: "turn_started", origin: "user" }, ts + 1);
    const driver = (event: { type: string; [key: string]: unknown }) => put({ type: "driver", event }, ts + 2);
    if (turns === 2500) {
      const callId = `page_${n}`;
      if (bot === undefined) {
        driver({ type: "agent_tool_call", id: callId, kind: "read", title: "Read", status: "pending" });
        driver({ type: "agent_tool_call_update", id: callId, status: "completed", output });
      } else {
        driver({ type: "tool_call", callId, name: "Read", argsJson: "{}" });
        driver({ type: "tool_result", callId, isError: false, output });
      }
    }
    const answer = `${turns === 2500 ? "Delivery" : "Notebook"} ${2 * n}. The entries agree with the figures in the ledger.`;
    driver({ type: bot === undefined ? "agent_text" : "assistant_message", text: answer });
    put({ type: "turn_ended", end: { reason: "end_turn", text: answer } }, ts + 3);
  }
  put({ type: "status", status: "idle" }, end + 4);
}

export function repository(user: string): void {
  const cwd = join(user, "work", "ledger");
  const git = (...args: string[]) => execFileSync("git", args, { cwd, env: { PATH: process.env.PATH, HOME: user }, maxBuffer: 8 << 20 });
  for (let d = 0; d < 100; d++) {
    const dir = join(cwd, `part-${d}`);
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 1000; i++) writeFileSync(join(dir, `page-${i}.txt`), `Page ${i}\n`);
  }
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Pages");
  if (git("ls-files", "-z").toString().split("\0").length !== 100_001) throw new Error("repository count");
  writeFileSync(join(cwd, "part-0", "page-0.txt"), "Revised page\n");
}

export function seed(home: string, user: string, computer: string, bots: Bot[]): string[] {
  repository(user);
  mkdirSync(join(user, "work", "notes"), { recursive: true });
  const now = Date.now() - 60_000;
  const ids = Array.from({ length: 300 }, (_, i) => {
    const id = mintSessionId("coding"), end = now - i * 60_000;
    const root = `home/${computer}/work/${i < 2 ? "ledger" : "notes"}`;
    const turns = i === 0 ? 2500 : 20, startedAt = end - turns * 10_000;
    history(home, id, undefined, turns, end);
    const meta: SessionMeta = { meta: 1, id, kind: "coding", backend: "moss-code", computer, root, model: MODEL, title: `Check pages ${i + 1}`, startedAt };
    writeFileSync(sessionMetaPath(home, undefined, id), JSON.stringify(meta));
    writeAgentRecord(home, { v: 1, sessionId: id, backend: "moss-code", computer, root, startedAt });
    if (i < 20) {
      const out = ensureOutdir(home, id);
      for (let n = 0; n < 100; n++) writeFileSync(join(out, `review-${i}-${n}.txt`), "Reviewed.\n");
    }
    return id;
  });
  for (const [i, b] of bots.entries()) history(home, b.mainSession, b.id, i === 0 ? 2500 : 20, now - (5 - i) * 60_000);
  return ids;
}
