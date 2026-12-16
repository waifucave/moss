// The sessions index and the routines store wait up to 5 s on another connection's lock (`moss doctor` reading the index,
// Migration C's read at a start) instead of failing at once; their journal modes are as before.
import { afterAll, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRoutineStore } from "../../src/routines/store";
import { SessionStore } from "../../src/sessions/store";

const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), "moss-busy-timeout-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const pragma = (db: Database, name: string) => Object.values(db.query(`PRAGMA ${name}`).get() as Record<string, unknown>)[0];

describe("the engine's own databases wait on another connection's lock", () => {
  test("the sessions index: busy_timeout 5000 ms, its journal mode unchanged (rollback)", () => {
    const store = new SessionStore(temp());
    try {
      const db = (store as unknown as { db: Database }).db;
      expect(pragma(db, "busy_timeout")).toBe(5000);
      expect(pragma(db, "journal_mode")).toBe("delete");
    } finally {
      store.close();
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
