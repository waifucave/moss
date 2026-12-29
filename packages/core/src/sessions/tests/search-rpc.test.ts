// `session.search` over the host's sessions: which ones, for whom, and the previous app's beside them.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MOSS_ERR, type SessionView } from "@waifucave/moss-protocol";
import { sessionLogPath } from "../ids";
import { findOldCode, oldCodeSessions, sessionSearch } from "../search-rpc";

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const view = (id: string, kind: SessionView["kind"], more: Partial<SessionView> = {}): SessionView => ({ id, kind, computer: "Studio", status: "idle", startedAt: 1, updatedAt: 1, ...more });

test("coding sessions and agents are searched, a bot's conversation isn't; only the person asks", async () => {
  const home = mkdtempSync(join(tmpdir(), "search-"));
  homes.push(home);
  // One of another environment, whose record is copied here, and one put in the archive, are searched like any other.
  const views = [view("s_code", "coding", { updatedAt: 4 }), view("s_there", "coding", { updatedAt: 3, computer: "Beta" }), view("s_away", "agent", { updatedAt: 2, archived: true }), view("b_alpha", "bot", { bot: "alpha", updatedAt: 9 })];
  for (const v of views) {
    const path = sessionLogPath(home, v.bot, v.id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ type: "input", input: { from: "user", text: `lantern in ${v.id}`, device: "d", sentAt: 1, clientMessageId: "m" }, disposition: "turn", seq: 0, sessionId: v.id, ts: 7 })}\n`);
  }
  const s = sessionSearch({ home, list: () => views, old: async (query) => [{ id: "old1", title: `Old ${query}`, at: 5 }] });
  const ask = s.handlers["session.search"]!;
  const got = (await ask({ query: "lantern" }, { caller: { kind: "user", client: "app" } })) as { hits: { session: string }[]; old: unknown };
  expect(got.hits.map((h) => h.session)).toEqual(["s_code", "s_there", "s_away"]);
  expect(got.old).toEqual([{ id: "old1", title: "Old lantern", at: 5 }]);
  await expect(ask({ query: "lantern" }, { caller: { kind: "plugin", pluginId: "x" } } as never)).rejects.toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
  s.close();
});

test("of the previous app's sessions, its coding ones", () => {
  expect(oldCodeSessions({ sessions: [{ id: "a", mode: "code", title: "A", updatedAt: 2 }, { id: "b", mode: "chat", updatedAt: 1 }, { id: "c", mode: "code", updatedAt: 1 }] })).toEqual([{ id: "a", title: "A", at: 2 }, { id: "c", at: 1 }]);
});

test("the previous app's coding sessions are found behind any number of its chats", async () => {
  const all = Array.from({ length: 450 }, (_, n) => ({ id: `o${n}`, mode: n >= 420 ? "code" : "chat", updatedAt: 1_000 - n }));
  const asked: unknown[] = [];
  const found = await findOldCode("lantern", async (q) => {
    asked.push(q);
    const from = q.cursor === undefined ? 0 : Number(q.cursor), sessions = all.slice(from, from + q.limit);
    return { sessions, more: from + q.limit < all.length, cursor: String(from + q.limit) };
  });
  expect(found.map((s) => s.id)).toEqual(all.slice(420, 440).map((s) => s.id));
  expect(asked).toEqual([{ query: "lantern", limit: 200 }, { query: "lantern", limit: 200, cursor: "200" }, { query: "lantern", limit: 200, cursor: "400" }]);
});
