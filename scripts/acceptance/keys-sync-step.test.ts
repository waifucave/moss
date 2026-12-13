// The key rows of the `computers` unit (keys-sync-step.ts): their list and order, their place in the unit and the table, and the
// verdicts and the rows' bodies over a fake pair of engines. The engines themselves run in CI's `computers` unit.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMPUTERS_BOTH_RESTART_STEP, COMPUTERS_LAST_STEPS, COMPUTERS_STEPS } from "./computers-step";
import {
  arrivedWrong, betaTurnWrong, KEYS_API_PROVIDER, KEYS_ARRIVE_STEP, KEYS_BETA_TURN_STEP, KEYS_REVOKE_STEP, KEYS_REVOKED_NOTICE_KIND, KEYS_SIGN_IN_PROVIDER, KEYS_SIGN_IN_STEP, KEYS_SYNC_STEPS, KEYS_TURN_PROVIDER,
  keysArriveStep, keysBetaTurnStep, keysRevokeStep, keysSignInStep, type CredentialRowView, type KeysDeps, type KeysWho,
} from "./keys-sync-step";
import { dummySignInMaterial, KEYS_API_DUMMY, KEYS_SIGN_IN_ACCESS_DUMMY, KEYS_SIGN_IN_EXPIRES_AT, KEYS_SIGN_IN_REFRESH_DUMMY } from "./keys-sync-plant";
import { MOUNT_STEPS, PACKAGED_COMPUTERS_STEPS } from "./mount-step";
import { units } from "./shards";
import { FULL_STEPS, stepNumber } from "./steps";

test("the key rows run after every other row of the unit, in order, and the revoke is the unit's last (it unpairs Beta)", () => {
  expect([...KEYS_SYNC_STEPS]).toEqual([KEYS_ARRIVE_STEP, KEYS_SIGN_IN_STEP, KEYS_BETA_TURN_STEP, KEYS_REVOKE_STEP]);
  const rows = units().find((u) => u.id === "computers")!.rows;
  expect(rows.slice(-KEYS_SYNC_STEPS.length)).toEqual([...KEYS_SYNC_STEPS]);
  expect(rows.at(-1)).toBe(KEYS_REVOKE_STEP);
  // Right after the restart row, which stays where it was: no row of the unit before the new ones changes its number.
  expect(rows[rows.indexOf(COMPUTERS_BOTH_RESTART_STEP) + 1]).toBe(KEYS_ARRIVE_STEP);
  expect(rows.slice(0, rows.length - KEYS_SYNC_STEPS.length)).toEqual([...COMPUTERS_STEPS, ...MOUNT_STEPS, ...COMPUTERS_LAST_STEPS]);
});

test("every key row is in the full table, once, after the unit's last old row and before the Office rows; none is in the packaged form", () => {
  const numbers = KEYS_SYNC_STEPS.map((s) => stepNumber(FULL_STEPS, s));
  expect(numbers).toEqual(KEYS_SYNC_STEPS.map((s) => FULL_STEPS.indexOf(s) + 1));
  expect(numbers[0]).toBe(stepNumber(FULL_STEPS, COMPUTERS_BOTH_RESTART_STEP) + 1);
  expect(numbers.slice(1).map((n, i) => n - numbers[i]!)).toEqual([1, 1, 1]);
  for (const s of KEYS_SYNC_STEPS) {
    expect(FULL_STEPS.filter((x) => x === s)).toHaveLength(1);
    expect((PACKAGED_COMPUTERS_STEPS as readonly string[]).includes(s)).toBe(false);
  }
});

test("the dummies say they are not secrets, and the sign-in's expiry is far ahead so nothing renews it", () => {
  for (const v of [KEYS_API_DUMMY, KEYS_SIGN_IN_ACCESS_DUMMY, KEYS_SIGN_IN_REFRESH_DUMMY]) expect(v).toMatch(/^ACCEPTANCE-DUMMY-.*-not-a-secret$/);
  expect(KEYS_SIGN_IN_EXPIRES_AT).toBeGreaterThan(Date.now() + 50 * 365 * 24 * 3_600_000);
  expect(dummySignInMaterial()).toEqual({ kind: "oauth", accessToken: KEYS_SIGN_IN_ACCESS_DUMMY, refreshToken: KEYS_SIGN_IN_REFRESH_DUMMY, expiresAt: KEYS_SIGN_IN_EXPIRES_AT });
});

test("the plant script loads no engine module until it runs as the script, so the step table's import of its constants costs nothing", () => {
  const text = readFileSync(join(import.meta.dir, "keys-sync-plant.ts"), "utf8");
  expect(text).not.toMatch(/^\s*import\s[^\n]*from\s*"[^"]*packages\//m);
  expect(text).toContain("if (import.meta.main)");
});

// ── a pair of engines in memory: each has its rows; Alpha's key set reaches Beta only when `sync` is on ──
interface World { alpha: Map<string, CredentialRowView>; beta: Map<string, CredentialRowView>; sync: boolean; calls: string[] }
const pair = (o: Partial<World> = {}): { w: World; d: KeysDeps } => {
  const w: World = { alpha: new Map(), beta: new Map(), sync: true, calls: [], ...o };
  const d: KeysDeps = {
    rows: async (who: KeysWho) => [...(who === "Alpha" ? w.alpha : w.beta).values()],
    setKey: async (providerId) => { w.calls.push(`set ${providerId}`); w.alpha.set(providerId, { providerId, present: true }); if (w.sync) w.beta.set(providerId, { providerId, present: true, from: { computer: "Alpha", at: 1 } }); },
    until: async (what, _ms, probe) => { for (let i = 0; i < 3; i++) { const v = await probe(); if (v !== undefined) return v; } throw new Error(`${what}: not within the time`); },
    fail: (detail) => { throw new Error(detail); },
  };
  return { w, d };
};

test("the key row passes when the key arrives from Alpha, prints booleans only, and fails when sync is off, when it was there before, or when Beta's row names no origin", async () => {
  const { w, d } = pair();
  const detail = await keysArriveStep(d);
  expect(detail).toContain("on Alpha false and on Beta false");
  expect(detail).toContain("on Alpha true");
  expect(detail).toContain("says it is from Alpha: true");
  expect(detail).not.toContain(KEYS_API_DUMMY);
  expect(w.calls).toEqual([`set ${KEYS_API_PROVIDER}`]);

  await expect(keysArriveStep(pair({ sync: false }).d)).rejects.toThrow("the dummy key in Beta's keychain");
  const there = pair();
  there.w.beta.set(KEYS_API_PROVIDER, { providerId: KEYS_API_PROVIDER, present: true });
  await expect(keysArriveStep(there.d)).rejects.toThrow("held a key before it was set");
  const noOrigin = pair();
  const set = noOrigin.d.setKey;
  noOrigin.d.setKey = async (p, k) => { await set(p, k); noOrigin.w.beta.set(p, { providerId: p, present: true }); };
  await expect(keysArriveStep(noOrigin.d)).rejects.toThrow("names no computer it came from");
});

test("the sign-in row plants through the run's own step, and passes only when Beta then holds it from Alpha", async () => {
  const { w, d } = pair();
  const detail = await keysSignInStep(d, async () => {
    w.calls.push("plant");
    w.alpha.set(KEYS_SIGN_IN_PROVIDER, { providerId: KEYS_SIGN_IN_PROVIDER, present: true });
    w.beta.set(KEYS_SIGN_IN_PROVIDER, { providerId: KEYS_SIGN_IN_PROVIDER, present: true, from: { computer: "Alpha", at: 1 }, renewsOn: { computer: "Alpha", self: false } });
  });
  expect(w.calls).toEqual(["plant"]);
  expect(detail).toContain("on Alpha false and on Beta false");
  expect(detail).toContain("on Alpha true (no other computer named) and on Beta true");
  expect(detail).toContain("names Alpha as the computer that renews it: true");
  expect(detail).not.toContain(KEYS_SIGN_IN_ACCESS_DUMMY);
  await expect(keysSignInStep(d, async () => {})).rejects.toThrow("held a sign-in before");
  await expect(keysSignInStep(pair().d, async () => { /* planted, but never arrives */ })).rejects.toThrow("the dummy sign-in in Beta's keychain");
});

test("what is wrong with an arrival and with the turn on Beta, in the words of the row", () => {
  const a: CredentialRowView = { providerId: "x", present: true };
  const b: CredentialRowView = { providerId: "x", present: true, from: { computer: "Alpha", at: 1 } };
  expect(arrivedWrong("k", a, b)).toBeUndefined();
  expect(arrivedWrong("k", a, { ...b, from: { computer: "Gamma", at: 1 } })).toContain("from Gamma, not Alpha");
  expect(arrivedWrong("k", { ...a, from: { computer: "Beta", at: 1 } }, b)).toContain("Alpha's own row says it is from Beta");
  expect(arrivedWrong("k", a, undefined)).toContain("it is not on Beta");
  const ok = { path: "/v1/messages", keyMatched: true, keyPresent: true };
  expect(betaTurnWrong({ replied: true, requests: [ok] })).toBeUndefined();
  expect(betaTurnWrong({ replied: true, requests: [] })).toContain("never reached the fake provider");
  expect(betaTurnWrong({ replied: true, requests: [{ ...ok, keyMatched: false }], error: "401" })).toContain("without the key that came from Alpha");
  expect(betaTurnWrong({ replied: false, requests: [ok], stop: "end_turn" })).toContain("reply isn't in Beta's session");
});

test("the turn row waits for Beta's copy from Alpha, runs the turn only then, and fails with the fake's view when the key did not work", async () => {
  const { w, d } = pair();
  w.beta.set(KEYS_TURN_PROVIDER, { providerId: KEYS_TURN_PROVIDER, present: true, from: { computer: "Alpha", at: 1 } });
  const good = { replied: true, requests: [{ path: "/v1/messages", keyMatched: true, keyPresent: true }] };
  const detail = await keysBetaTurnStep(d, async () => good);
  expect(detail).toContain("from Alpha (true)");
  expect(detail).toContain("the key matched: true");
  await expect(keysBetaTurnStep(d, async () => ({ replied: false, requests: [{ path: "/v1/messages", keyMatched: false, keyPresent: true }], error: "invalid x-api-key" }))).rejects.toThrow("without the key that came from Alpha");
  let ran = false;
  await expect(keysBetaTurnStep(pair().d, async () => { ran = true; return good; })).rejects.toThrow("Beta holding the anthropic key from Alpha");
  expect(ran).toBe(false);
});

test("the revoke row prints true before and false after, asks for the notice's kind only, and fails when a copy stays or the notice is missing", async () => {
  const held = (): { w: World; d: KeysDeps } => {
    const p = pair();
    for (const k of [KEYS_API_PROVIDER, KEYS_TURN_PROVIDER]) p.w.beta.set(k, { providerId: k, present: true, from: { computer: "Alpha", at: 1 } });
    return p;
  };
  const removing = (w: World) => async () => { w.calls.push("revoke"); for (const k of [KEYS_API_PROVIDER, KEYS_TURN_PROVIDER]) w.beta.set(k, { providerId: k, present: false }); return "its card answered"; };
  const a = held();
  const detail = await keysRevokeStep(a.d, removing(a.w), async () => [{ kind: "something-else" }, { kind: KEYS_REVOKED_NOTICE_KIND }]);
  expect(detail).toContain("on Beta before: groq true, anthropic true");
  expect(detail).toContain("after Beta learned of it: groq false, anthropic false");
  expect(detail).toContain(`${KEYS_REVOKED_NOTICE_KIND} notice: true`);

  const stays = held();
  await expect(keysRevokeStep(stays.d, async () => "its card answered", async () => [{ kind: KEYS_REVOKED_NOTICE_KIND }])).rejects.toThrow("Beta's copies of Alpha's keys to be removed");
  const noNotice = held();
  await expect(keysRevokeStep(noNotice.d, removing(noNotice.w), async () => [{ kind: "key-sync-conflict" }])).rejects.toThrow(`hold no ${KEYS_REVOKED_NOTICE_KIND} notice`);
  const none = pair();
  await expect(keysRevokeStep(none.d, removing(none.w), async () => [])).rejects.toThrow("held no copy to remove");
  expect(none.w.calls).toEqual([]);
});
