// The daemon's agent record as a reattach reads it (records.ts): missing or malformed holds for good, a read error that
// passes by itself (too many open files at the start, a busy file) is tried again later and never ends a live agent.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeSessionDriver, FakeSessionHost } from "../../contracts/fakes/session-host";
import { AgentManager, REATTACH_RETRY_MS } from "../manager";
import { BridgeTokens } from "../bridge/tokens";
import { bridgeCommand } from "../bridge/main";
import { StallWatchdog } from "../watchdog";
import { AgentPeers } from "../remote";
import { agentRecordPath, readAgentRecord, readAgentRecordFully, writeAgentRecord } from "../records";
import { waitFor } from "./world";
import { closePair, delegate, LAPTOP, make, notification, STUDIO } from "./pair";

setDefaultTimeout(60_000);
afterEach(closePair);

const errno = (code: string) => Object.assign(new Error(`${code}: failed`), { code });

describe("reading an agent's record", () => {
  const home = mkdtempSync(join(tmpdir(), "moss-m7-records-"));
  afterEach(() => rmSync(join(home, "run"), { recursive: true, force: true }));

  test("a reattach keeps a new field but refuses a level it does not know", () => {
    const record = { v: 1 as const, sessionId: "agent_aaaaaaaa", backend: "fake", computer: "Studio", root: "home/Studio/p", startedAt: 1, extra: { style: "later" } };
    writeAgentRecord(home, record);
    expect(readAgentRecord(home, record.sessionId)).toEqual(record);
    for (const field of ["chosen", "level"]) {
      const read = () => JSON.stringify({ ...record, [field]: "later" });
      expect(readAgentRecordFully(home, record.sessionId, read)).toEqual({ kind: "malformed" });
    }
  });

  test("a record is read; a missing one is missing; one that doesn't parse or has the wrong shape is malformed", () => {
    writeAgentRecord(home, { v: 1, sessionId: "agent_aaaaaaaa", backend: "fake", computer: "Studio", root: "home/Studio/p", startedAt: 1 });
    expect(readAgentRecordFully(home, "agent_aaaaaaaa")).toMatchObject({ kind: "ok", record: { backend: "fake" } });
    expect(readAgentRecordFully(home, "agent_bbbbbbbb")).toEqual({ kind: "missing" });
    writeFileSync(agentRecordPath(home, "agent_cccccccc"), "{not json");
    expect(readAgentRecordFully(home, "agent_cccccccc")).toEqual({ kind: "malformed" });
    writeFileSync(agentRecordPath(home, "agent_dddddddd"), JSON.stringify({ v: 2, sessionId: "agent_dddddddd" }));
    expect(readAgentRecordFully(home, "agent_dddddddd")).toEqual({ kind: "malformed" });
    expect(readAgentRecord(home, "agent_bbbbbbbb")).toBeUndefined();
  });

  test("too many open files, a busy file, an I/O error, a read to try again: transient; any other read error holds for good", () => {
    for (const code of ["EMFILE", "ENFILE", "EBUSY", "EAGAIN", "EINTR", "EIO"]) {
      expect(readAgentRecordFully(home, "agent_aaaaaaaa", () => { throw errno(code); })).toEqual({ kind: "transient", code });
    }
    expect(readAgentRecordFully(home, "agent_aaaaaaaa", () => { throw errno("ENOENT"); })).toEqual({ kind: "missing" });
    expect(readAgentRecordFully(home, "agent_aaaaaaaa", () => { throw errno("EISDIR"); })).toEqual({ kind: "malformed" });
  });
});

test("a reattach whose record can't be read for a moment (too many open files) leaves the agent alone and reattaches it on the next try", async () => {
  const p = make({ b: { script: [[{ say: "First." }]] } });
  const r = await delegate(p);
  await waitFor(() => notification(p.a), "the first turn's end");
  const view = p.a.host.get(r.sessionId)!;
  p.peersA.close();
  await p.a.manager.close();
  const host = new FakeSessionHost({ clock: p.a.clock, approvals: p.a.approvals });
  host.open({ id: "s_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
  // The host restored the session dormant (the retry looks it up there); opening it is the reattach's.
  const opened = host.get.bind(host);
  host.get = (id: string) => opened(id) ?? (id === view.id ? { ...view, status: "idle" } : undefined);
  const stops: string[] = [];
  const stop = host.stop.bind(host);
  host.stop = async (id: string, reason?: string) => { stops.push(id); return stop(id, reason); };
  let failing = true;
  const lines: string[] = [];
  const manager = new AgentManager({
    home: p.a.mossHome, computer: "Studio", host, approvals: p.a.approvals, tree: p.a.tree, fence: p.a.fence, backends: () => [],
    tokens: new BridgeTokens(), bridge: { ...bridgeCommand(), socketPath: join(p.a.root, "unused.sock") }, watchdog: new StallWatchdog({ clock: p.a.clock }), clock: p.a.clock,
    log: (l) => lines.push(l),
    readRecord: (path) => { if (failing) throw errno("EMFILE"); return readFileSync(path, "utf8"); },
  });
  const peers = new AgentPeers(manager, { transport: p.net.endpoint(STUDIO), computer: (n) => (n === "Laptop" ? { device: LAPTOP, online: true } : undefined), mayCall: () => true, fence: p.fenceA, clock: p.a.clock, home: p.a.mossHome });
  try {
    expect(manager.reattach({ ...view, status: "idle" })).toBe(false);
    expect(stops).toEqual([]);
    expect(lines.some((l) => l.includes("couldn't be read yet (EMFILE)"))).toBe(true);
    expect(opened(view.id)).toBeUndefined();
    failing = false;
    p.a.clock.advance(REATTACH_RETRY_MS);
    await waitFor(() => opened(view.id) !== undefined, "the session reattached on the next try");
    expect(opened(view.id)).toMatchObject({ computer: "Laptop", kind: "agent", bot: "alpha" });
    expect(stops).toEqual([]);
  } finally {
    peers.close();
    await manager.close();
  }
});
