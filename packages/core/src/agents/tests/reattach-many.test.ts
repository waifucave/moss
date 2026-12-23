// An engine that starts with many sessions of its own gives each its agent again, and answers others in between.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { SessionView } from "@waifucave/moss-protocol";
import { sessionLogPath, sessionMetaPath } from "../../sessions/ids";
import { writeAgentRecord } from "../records";
import { closePair, make } from "./pair";

afterEach(closePair);

test("300 sessions are all given their agents again, and the engine does other things meanwhile", async () => {
  const w = make({ a: { durableHost: true, namedHost: true }, b: { durableHost: true, namedHost: true } }).b;
  const root = "home/Laptop/project1";
  const views = Array.from({ length: 300 }, (_, n): SessionView => {
    const id = `agent_many${String(n).padStart(5, "0")}`;
    mkdirSync(dirname(sessionLogPath(w.mossHome, undefined, id)), { recursive: true });
    writeFileSync(sessionLogPath(w.mossHome, undefined, id), `${JSON.stringify({ type: "status", status: "idle", seq: 0, sessionId: id, ts: 1 })}\n`);
    writeFileSync(sessionMetaPath(w.mossHome, undefined, id), JSON.stringify({ meta: 1, id, kind: "coding", startedAt: 1, computer: "Laptop", backend: "fake", root }));
    writeAgentRecord(w.mossHome, { v: 1, sessionId: id, backend: "fake", pluginId: w.backend.pluginId, computer: "Laptop", root, startedAt: 1, agentSessionId: `saved-session-${n}` } as never);
    return { id, kind: "coding", computer: "Laptop", backend: "fake", root, status: "idle", startedAt: 1, updatedAt: 1, needsYou: { cards: 0, questions: 0 } } as SessionView;
  });
  let between = 0, on = true;
  const tick = () => { if (on) { between++; setTimeout(tick, 0); } };
  setTimeout(tick, 0);
  await w.manager.reattachAll(views);
  on = false;
  expect(between).toBeGreaterThan(1);
  expect(views.filter((v) => w.host.get(v.id)?.status === "idle").length).toBe(300);
  // Given again already: no session is given one twice.
  expect(views.filter((v) => w.manager.reattach(v))).toEqual([]);
}, 60_000);
