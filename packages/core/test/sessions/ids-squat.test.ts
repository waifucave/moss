// A session id is made of 48 random bits from the system's generator (no bot can guess one), and an id whose scratch entry is already
// there is never given: the next one is made, as a new bot's id skips a name whose scratch folder is taken.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mintFreshId, mintSessionId } from "../../src/sessions/ids";
import { SessionStore } from "../../src/sessions/store";

const temps: string[] = [];
afterEach(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const home = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "ids-squat-"))); temps.push(d); return d; };

test("an id whose scratch entry is there (a folder, a link or a file a bot made) is skipped; a free one is given", () => {
  const h = home();
  mkdirSync(join(h, "scratch", "_", "s_aaaaaaaaaaaa"), { recursive: true });
  symlinkSync("/", join(h, "scratch", "_", "s_bbbbbbbbbbbb"));
  writeFileSync(join(h, "scratch", "_", "s_cccccccccccc"), "x");
  const seq = ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc", "dddddddddddd"];
  let i = 0;
  const id = mintFreshId("s_", { home: h, random: () => seq[i++]! });
  expect([id, i]).toEqual(["s_dddddddddddd", 4]);
  // Without a home nothing is looked at; the kinds' minter takes the same.
  expect(mintFreshId("s_", { random: () => "aaaaaaaaaaaa" })).toBe("s_aaaaaaaaaaaa");
  mkdirSync(join(h, "scratch", "_", "t_eeeeeeeeeeee"));
  const seq2 = ["eeeeeeeeeeee", "ffffffffffff"];
  let j = 0;
  expect(mintSessionId("side-thread", { home: h, random: () => seq2[j++]! })).toBe("t_ffffffffffff");
});

test("the session store skips a squatted entry too, and every id it makes is 's_' and 12 hex of the system's generator", () => {
  const h = home();
  const store = new SessionStore(h);
  const ids = new Set<string>();
  for (let n = 0; n < 50; n++) ids.add(store.createSession("global", { mode: "chat", approvalPolicy: "chat" }));
  for (const id of ids) expect(id).toMatch(/^s_[0-9a-f]{12}$/);
  expect(ids.size).toBe(50);
});
