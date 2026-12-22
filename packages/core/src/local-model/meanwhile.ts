// What was asked and answered on the local model since the bot's own model last had a turn in this conversation, kept
// beside the session's runtime state so a restart doesn't lose it: the person's own model is told once, when it is back.
// `<home>/sessions-runtime/<session>.local.json`, removed with the session (`deletion/session-files.ts`).
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeJsonAtomic } from "../sessions/atomic-file";

export interface Exchange { asked: string; answered: string }

/** The most kept of one conversation: its last exchanges. */
const MAX_CHARS = 6_000;

export function meanwhilePath(home: string, sessionId: string): string {
  return join(home, "sessions-runtime", `${sessionId.replace(/[^A-Za-z0-9._-]/g, "_")}.local.json`);
}

export interface Meanwhile {
  list(): readonly Exchange[];
  add(e: Exchange): void;
  clear(): void;
}

export function keptMeanwhile(home: string, sessionId: string): Meanwhile {
  const path = meanwhilePath(home, sessionId);
  let list: Exchange[] = [];
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as { said?: unknown };
    if (Array.isArray(raw.said)) list = raw.said.filter((e): e is Exchange => typeof (e as Exchange | null)?.asked === "string" && typeof (e as Exchange).answered === "string");
  } catch { /* none kept */ }
  return {
    list: () => list,
    add(e) {
      list = [...list, { asked: e.asked.slice(0, MAX_CHARS / 2), answered: e.answered.slice(0, MAX_CHARS / 2) }];
      while (list.length > 1 && list.reduce((n, x) => n + x.asked.length + x.answered.length, 0) > MAX_CHARS) list = list.slice(1);
      try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        writeJsonAtomic(path, { said: list });
      } catch { /* held in memory: a restart forgets it */ }
    },
    clear() {
      if (list.length === 0) return;
      list = [];
      rmSync(path, { force: true });
    },
  };
}
