// Who may unlock this Mac without a card (approvals/unlock-always.ts): the list's file, and what goes with the last one.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UNLOCK_HOLDERS_MAX, UnlockAlways, fileUnlockHolders, unlockHolder } from "../../src/approvals/unlock-always";

const home = () => mkdtempSync(join(tmpdir(), "moss-unlock-always-"));
const bot = { session: "s_alpha", bot: "alpha", waits: false }, helper = { session: "s_helper", top: "s_code", waits: true };

test("a bot's is the bot's in every session of its, a coding session's its own and its helpers'", () => {
  expect([unlockHolder(bot), unlockHolder({ session: "s_run", bot: "alpha" }), unlockHolder(helper), unlockHolder({ session: "s_code" })]).toEqual(["bot:alpha", "bot:alpha", "session:s_code", "session:s_code"]);
});

test("the list is there again after a restart, in a file only the person reads, and says no password", () => {
  const h = home();
  const a = new UnlockAlways({ store: fileUnlockHolders(h), now: () => 7 });
  a.give(bot, "Alpha");
  a.give({ ...helper, device: "dev_beta" }, "Notes");
  const b = new UnlockAlways({ store: fileUnlockHolders(h), now: () => 8 });
  expect(b.list()).toEqual([{ holder: "bot:alpha", name: "Alpha", at: 7 }, { holder: "session:s_code", name: "Notes", at: 7, device: "dev_beta" }]);
  expect([b.has(bot), b.has(helper), b.has({ session: "s_other" })]).toEqual([true, true, false]);
  const path = join(h, "rules", "unlock-always.json");
  expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ version: 1 });
  if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
});

test("a file that can't be read allows nobody; a newer MOSS's is left as it is", async () => {
  for (const text of ["not json", '{"version":1,"who":[{"holder":"anyone"}]}', '{"version":2,"who":[{"holder":"bot:alpha","name":"Alpha","at":1}]}']) {
    const h = home(), path = join(h, "rules", "unlock-always.json");
    new UnlockAlways({ store: fileUnlockHolders(h), now: () => 1 }).give(bot, "Alpha");
    writeFileSync(path, text);
    const a = new UnlockAlways({ store: fileUnlockHolders(h), now: () => 1 });
    expect(a.list()).toEqual([]);
    a.give(helper, "Notes");
    expect(readFileSync(path, "utf8") === text).toBe(text.includes('"version":2'));
  }
});

test("the kept password goes with the last one, and only then; a failure is told to who took it away", async () => {
  let deleted = 0, fails = false, changed = 0;
  const a = new UnlockAlways({ store: { load: () => [], save: () => {} }, now: () => 1, changed: () => { changed++; }, emptied: async () => { if (fails) throw new Error("The password couldn't be deleted. Try again."); deleted++; } });
  a.give(bot, "Alpha");
  a.give(helper, "Notes");
  await a.take("bot:alpha");
  await a.take("bot:nobody");
  expect([deleted, a.list().length]).toEqual([0, 1]);
  await a.take("session:s_code");
  expect([deleted, a.list()]).toEqual([1, []]);
  a.give(bot, "Alpha");
  fails = true;
  await expect(a.take("bot:alpha")).rejects.toThrow("couldn't be deleted");
  expect([a.list(), changed]).toEqual([[], 6]);
});

test("the bots that may answer macOS's questions stand in a file of their own, and neither list is the other's", () => {
  const home = mkdtempSync(join(tmpdir(), "moss-always-")), at = (file?: "question-always.json") => new UnlockAlways({ store: fileUnlockHolders(home, file), now: () => 5 });
  try {
    at("question-always.json").give({ session: "s_alpha", bot: "alpha", waits: false }, "Alpha");
    expect([at("question-always.json").list().map((h) => h.holder), at().list(), readdirSync(join(home, "rules"))]).toEqual([["bot:alpha"], [], ["question-always.json"]]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("as many as one row in Settings lists: the oldest goes first", () => {
  let now = 0;
  const a = new UnlockAlways({ store: { load: () => [], save: () => {} }, now: () => ++now });
  for (let i = 0; i <= UNLOCK_HOLDERS_MAX; i++) a.give({ session: "s", bot: `b${i}`, waits: false }, `B${i}`);
  expect([a.list().length, a.list()[0]!.holder]).toEqual([UNLOCK_HOLDERS_MAX, "bot:b1"]);
});
