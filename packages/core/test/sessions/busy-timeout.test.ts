// The sessions index and the routines store wait up to 5 s on another connection's lock (`moss doctor` reading the index,
// Migration C's read at a start) instead of failing at once. The sessions index is write-ahead (WAL), every commit flushed.
import { afterAll, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { Database as Db } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRoutineStore } from "../../src/routines/store";
import { SessionStore } from "../../src/sessions/store";
import { diagnoseRuntimeState, repairRuntimeState } from "../../src/runtime-state/doctor";

const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), "moss-busy-timeout-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const pragma = (db: Database, name: string) => Object.values(db.query(`PRAGMA ${name}`).get() as Record<string, unknown>)[0];

describe("the engine's own databases wait on another connection's lock", () => {
  test("the sessions index: busy_timeout 5000 ms, write-ahead (WAL), every commit flushed (synchronous FULL)", () => {
    const store = new SessionStore(temp());
    try {
      const db = (store as unknown as { db: Database }).db;
      expect(pragma(db, "busy_timeout")).toBe(5000);
      expect(pragma(db, "journal_mode")).toBe("wal");
      expect(pragma(db, "synchronous")).toBe(2);
    } finally {
      store.close();
    }
  });

  test("an index in rollback mode opens, is switched to WAL, and keeps its rows", () => {
    const home = temp();
    const first = new SessionStore(home);
    const sessionId = first.createSession("global", { cwd: "/tmp/x" });
    first.close();
    // Back to rollback, as an older engine left it.
    const raw = new Db(join(home, "sessions", "index.db"));
    raw.exec("PRAGMA journal_mode = DELETE");
    expect(pragma(raw, "journal_mode")).toBe("delete");
    const before = raw.query("SELECT session_id, scope FROM sessions").all();
    raw.close();
    const store = new SessionStore(home);
    try {
      const db = (store as unknown as { db: Database }).db;
      expect(pragma(db, "journal_mode")).toBe("wal");
      expect(db.query("SELECT session_id, scope FROM sessions").all()).toEqual(before);
      expect(before.length).toBe(1);
      expect((before[0] as { session_id: string }).session_id).toBe(sessionId);
    } finally {
      store.close();
    }
  });

  test("moss doctor's read-only look works beside a live engine's index, and rebuild-index still rebuilds it", async () => {
    const home = temp();
    const store = new SessionStore(home);
    let findings: unknown;
    try {
      store.createSession("global", { cwd: "/tmp/x" });
      expect(existsSync(join(home, "sessions", "index.db-wal"))).toBe(true);
      findings = await diagnoseRuntimeState(home);
    } finally {
      store.close();
    }
    expect(Array.isArray(findings)).toBe(true);
    expect((findings as { kind?: string; detail?: string }[]).filter((f) => /cannot be opened/.test(f.detail ?? ""))).toEqual([]);
    mkdirSync(join(home, "run"), { recursive: true });
    const r = await repairRuntimeState(home, { kind: "rebuild-index" });
    expect(r.applied).toBe(true);
    const again = new SessionStore(home);
    try {
      const db = (again as unknown as { db: Database }).db;
      expect(pragma(db, "journal_mode")).toBe("wal");
    } finally {
      again.close();
    }
  });

  test("the routines store: busy_timeout 5000 ms, WAL as before", () => {
    const store = openRoutineStore(join(temp(), "routines.db"));
    try {
      const db = (store as unknown as { db: Database }).db;
      expect(pragma(db, "busy_timeout")).toBe(5000);
      expect(pragma(db, "journal_mode")).toBe("wal");
    } finally {
      store.close();
    }
  });
});
