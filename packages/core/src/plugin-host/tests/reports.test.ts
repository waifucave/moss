import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRIVATE_CHATS_USAGE, type SessionView } from "@waifucave/moss-protocol";
import { EngineNoticeStore } from "../../engine-notices/store";
import { UsageLedger } from "../../usage/ledger";
import type { ApiCallContext } from "../api/router";
import { reports } from "../api/reports";

const at = Date.UTC(2026, 11, 16, 11);
const close: (() => void)[] = [];
afterEach(() => { for (const f of close.splice(0)) f(); });

function world() {
  const home = mkdtempSync(join(tmpdir(), "plugin-reports-"));
  const ledger = new UsageLedger({ path: join(home, "usage.db"), computer: "Studio" });
  let notices = new EngineNoticeStore({ home, minIntervalMs: 0 });
  close.push(() => { notices.close(); ledger.close(); rmSync(home, { recursive: true, force: true }); });
  const calls = () => reports({
    notices, now: () => at, ledger: () => ledger,
    sessionOf: (id) => ({ id, bot: "alpha", private: id === "c_private" } as SessionView),
  });
  const invoke = (path: "recordCost" | "bell", arg: unknown, pluginId = "sample") =>
    calls()[path]!({ pluginId, path } as ApiCallContext, [arg]);
  return { invoke, ledger, list: () => notices.list(), dismiss: () => notices.dismiss(),
    reopen: () => { notices.close(); notices = new EngineNoticeStore({ home, minIntervalMs: 0 }); } };
}

test("a service reports once, with its bot and session, and a missing charge never prices as zero", () => {
  const { invoke, ledger } = world();
  const paid = { id: "one", label: "Audio", session: "b_alpha", costUsd: 0.12 };
  invoke("recordCost", paid);
  invoke("recordCost", paid);
  invoke("recordCost", { id: "two", label: "Audio", bot: "alpha" });
  expect(ledger.rows({ since: 0, bot: "alpha", session: "b_alpha" }).rows).toHaveLength(2);
  for (const q of [{ bot: "alpha" }, { session: "b_alpha" }]) {
    expect(ledger.summary({ from: 0, to: at + 1, groupBy: "kind", ...q })).toEqual([
      { key: "service:Audio", inputTokens: 0, outputTokens: 0, costUsd: 0.12 },
      { key: "unpriced:Audio", inputTokens: 0, outputTokens: 0 },
    ]);
  }
  expect(() => invoke("recordCost", { ...paid, costUsd: -1 })).toThrow();
  invoke("recordCost", { ...paid, id: "free", session: "b_beta", costUsd: 0 });
  invoke("recordCost", { id: "other", label: "Audio", session: "b_beta" });
  expect(ledger.totals({ session: "b_beta" }).costUsd).toBeUndefined();
  invoke("recordCost", { ...paid, id: "private-use", session: "c_private" });
  expect(ledger.rows({ since: 0, session: PRIVATE_CHATS_USAGE }).rows[0]).toMatchObject({ at: new Date(at).setHours(0, 0, 0, 0) });
});

test("a plugin says when an amount is the provider's own word; else it is an estimate", () => {
  const { invoke, ledger } = world();
  invoke("recordCost", { id: "one", label: "Audio", session: "b_alpha", costUsd: 0.12, reported: true });
  invoke("recordCost", { id: "two", label: "Audio", session: "b_alpha", costUsd: 0.03 });
  invoke("recordCost", { id: "three", label: "Audio", session: "b_alpha", reported: true });
  expect(ledger.rows({ since: 0 }).rows.map((r) => [r.costUsd, r.reportedUsd])).toEqual([[0.12, 0.12], [0.03, undefined], [undefined, undefined]]);
});

test("bell conditions are bounded per plugin, updated in place and settled after a restart", () => {
  const w = world();
  const first = { key: "busy", text: "Try later." };
  w.invoke("bell", first);
  const id = w.list().notices[0]!.id;
  w.invoke("bell", { ...first, text: "Check Settings." });
  expect(w.list().notices).toMatchObject([{ id, text: "Check Settings.", count: 1 }]);
  w.reopen();
  w.invoke("bell", first, "another");
  w.invoke("bell", { key: "busy" });
  expect(w.list().notices).toHaveLength(1);
  w.dismiss();
  w.invoke("bell", first, "another");
  expect(w.list().unseen).toBe(0);
  for (let i = 0; i < 8; i++) w.invoke("bell", { ...first, key: String(i) });
  expect(() => w.invoke("bell", first)).toThrow();
  w.invoke("bell", { key: "1" });
  w.invoke("bell", first);
  expect(w.list().unseen).toBe(8);
});
