// A session without a bot keeps its work in `scratch/_/<id>` (MOSS Code's sockets and working files), and only that session writes it:
// `scratch/_` is no write root of any bot's commands and the fence refuses a bot's write there, while every BOT's scratch folder stays
// writable to bots and every read is as it was. The drawn settings, the fence's check and the file tools all follow one rule.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { setEntryRecords } from "../../src/mount/entry-records";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { rootCovered, botSandboxSettings } from "../../src/fence/sandbox-settings";

// A daemon an earlier test file started in this process may still have its scratch records set: these rows draw as an engine without them.
beforeEach(() => setEntryRecords(undefined));

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "store-scratch-")));
  temps.push(root);
  const userHome = join(root, "person"), mossHome = join(root, "moss");
  mkdirSync(userHome, { recursive: true });
  for (const d of [join(mossHome, "scratch", "luna"), join(mossHome, "scratch", "sol"), join(mossHome, "scratch", "_", "s_1", "home")]) mkdirSync(d, { recursive: true });
  const fence = new MossFence({ home: userHome, mossHome, temp: join(root, "fence-temp"), bots: ["luna", "sol"] });
  const bot: Caller = { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" };
  const coding: Caller = { kind: "session", sessionId: "c_1", sessionKind: "coding" };
  return { root, userHome, mossHome, fence, bot, coding };
}

test.skipIf(process.platform === "win32")("the fence: a bot writes inside any bot's scratch and not inside scratch/_/<id>; every read is allowed; a coding session writes in neither", () => {
  const w = world();
  const session = (c: Caller) => w.fence.forCaller(c);
  const botless = join(w.mossHome, "scratch", "_", "s_1", "a.txt");
  expect(session(w.bot).check({ op: "write", path: botless }).allowed).toBe(false);
  expect(session(w.bot).check({ op: "delete", path: botless }).allowed).toBe(false);
  expect(session(w.bot).check({ op: "write", path: join(w.mossHome, "scratch", "sol", "a.txt") }).allowed).toBe(true);
  expect(session(w.bot).check({ op: "write", path: join(w.mossHome, "scratch", "luna", "a.txt") }).allowed).toBe(true);
  expect(session(w.bot).check({ op: "read", path: botless }).allowed).toBe(true);
  // Another session without a bot (a coding session): no open access, so neither a bot's scratch nor another session's.
  expect(session(w.coding).check({ op: "write", path: botless }).allowed).toBe(false);
  expect(session(w.coding).check({ op: "write", path: join(w.mossHome, "scratch", "sol", "a.txt") }).allowed).toBe(false);
});

test.skipIf(process.platform === "win32")("the drawn settings: no write root of a bot lies at or under scratch/_, another bot's scratch is one, and scratch/_/<id> is covered by a deny at every level", () => {
  const w = world();
  const under = join(w.mossHome, "scratch", "_");
  for (const level of ["ask-risky", "accept-edits", "automatic"] as const) {
    const s = botSandboxSettings(w.fence.forCaller(w.bot).policy(), { mossHome: w.mossHome, userHome: w.userHome, level, ownFolders: [join(w.mossHome, "scratch", "luna")], os: "linux" }).filesystem ?? {};
    expect([level, (s.allowWrite ?? []).filter((r) => r === under || r.startsWith(`${under}/`))]).toEqual([level, []]);
    if (level === "accept-edits") expect(s.allowWrite ?? []).toContain(join(w.mossHome, "scratch", "sol"));
    expect([level, rootCovered(join(under, "s_1"), s.denyWrite ?? [], "linux")]).toEqual([level, true]);
  }
});
