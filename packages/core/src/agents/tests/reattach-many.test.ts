// An engine that starts with many sessions of its own gives each its agent again, and answers others in between.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { SessionView } from "@waifucave/moss-protocol";
import { sessionLogPath, sessionMetaPath } from "../../sessions/ids";
import * as io from "../../sessions/durable-io";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { SessionLogFile } from "../../sessions/event-log";
import { writeAgentRecord } from "../records";
import { closePair, make } from "./pair";

// The sessions' files are written as ever, but not flushed to the drive one by one: the row is about turns given in between, and nearly all
// of the clean-up's time was flushes (it stops each of the 300 as the person would).
let flushes: { mockRestore(): void }[];
let appends: { mock: { calls: unknown[] } };
beforeEach(() => {
  const append = SessionLogFile.prototype.append;
  const log = spyOn(SessionLogFile.prototype, "append").mockImplementation(function (this: SessionLogFile, record) { append.call(this, record, { durable: false }); });
  flushes = [log, spyOn(io, "syncFile").mockImplementation(() => {}), spyOn(io, "syncDir").mockImplementation(() => {})];
  appends = log;
});
afterEach(async () => { try { await closePair(); } finally { for (const f of flushes) f.mockRestore(); } });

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
  // The engine quits (a restart, an update): its agents are let go together, and nothing is written for each session.
  const before = appends.mock.calls.length;
  await w.manager.close();
  await (w.host as unknown as DurableSessionHost).close();
  expect(appends.mock.calls.length - before).toBe(0);
}, 60_000);
