// The key rows of the `computers` unit (keys-sync-step.ts): their list and order, their place in the unit and the table, and the
// verdicts and the rows' bodies over a fake pair of engines. The engines themselves run in CI's `computers` unit.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMPUTERS_BOTH_RESTART_STEP, COMPUTERS_LAST_STEPS, COMPUTERS_STEPS } from "./computers-step";
import {
  arrivedWrong, KEYS_ANTHROPIC_PLUGIN, KEYS_API_PLUGIN, KEYS_ARRIVE_STEP, KEYS_REVOKE_STEP, KEYS_REVOKED_NOTICE_KIND, KEYS_SIGN_IN_PLUGIN, KEYS_SIGN_IN_STEP, KEYS_SYNC_STEPS,
  keysArriveStep, keysRevokeStep, keysSignInStep, type AuthEntryView, type KeysDeps, type KeysWho,
} from "./keys-sync-step";
import { dummySignInMaterial, KEYS_API_DUMMY, KEYS_SIGN_IN_ACCESS_DUMMY, KEYS_SIGN_IN_EXPIRES_AT, KEYS_SIGN_IN_REFRESH_DUMMY } from "./keys-sync-plant";
import { MOUNT_STEPS, PACKAGED_COMPUTERS_STEPS } from "./mount-step";
import { ENV_SHELL_STEPS } from "./env-shell-step";
import { MOVE_SESSION_STEPS } from "./move-session-step";
import { units } from "./shards";
import { FULL_STEPS, stepNumber } from "./steps";

test("the key rows run after every other row of the unit, in order, and the revoke is the unit's last (it unpairs Beta)", () => {
  expect([...KEYS_SYNC_STEPS]).toEqual([KEYS_ARRIVE_STEP, KEYS_SIGN_IN_STEP, KEYS_REVOKE_STEP]);
  const rows = units().find((u) => u.id === "computers")!.rows;
  expect(rows.slice(-KEYS_SYNC_STEPS.length)).toEqual([...KEYS_SYNC_STEPS]);
  expect(rows.at(-1)).toBe(KEYS_REVOKE_STEP);
  // Right after the restart row, which stays where it was, and the shell-choice rows (env-shell-step.ts), which run
  // before these because the revoke unpairs Beta: no row of the unit before the new ones changes its number.
  expect(rows[rows.indexOf(COMPUTERS_BOTH_RESTART_STEP) + 1]).toBe(ENV_SHELL_STEPS[0]);
  expect(rows.slice(0, rows.length - KEYS_SYNC_STEPS.length)).toEqual([...COMPUTERS_STEPS, ...MOUNT_STEPS, ...COMPUTERS_LAST_STEPS, ...ENV_SHELL_STEPS, ...MOVE_SESSION_STEPS]);
});

test("every key row is in the full table, once, after the unit's last old row and before the Office rows; none is in the packaged form", () => {
  const numbers = KEYS_SYNC_STEPS.map((s) => stepNumber(FULL_STEPS, s));
  expect(numbers).toEqual(KEYS_SYNC_STEPS.map((s) => FULL_STEPS.indexOf(s) + 1));
  expect(numbers[0]).toBe(stepNumber(FULL_STEPS, COMPUTERS_BOTH_RESTART_STEP) + 1);
  expect(numbers.slice(1).map((n, i) => n - numbers[i]!)).toEqual([1, 1]);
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

// ── a pair of engines in memory: each has its plugins' sign-ins; Alpha's key reaches Beta only when `sync` is on ──
interface World { alpha: Map<string, AuthEntryView>; beta: Map<string, AuthEntryView>; sync: boolean; calls: string[]; alphaSeesBeta: boolean | undefined; betaSeesAlpha: boolean | undefined }
const METHODS: Record<string, string> = { [KEYS_API_PLUGIN]: "api-key", [KEYS_ANTHROPIC_PLUGIN]: "api-key", [KEYS_SIGN_IN_PLUGIN]: "oauth-pkce" };
const out = (plugin: string): AuthEntryView => ({ index: 0, method: METHODS[plugin]!, state: "signed-out" });
const on = (plugin: string, o: Partial<AuthEntryView> = {}): AuthEntryView => ({ ...out(plugin), state: "signed-in", ...o });
const pair = (o: Partial<World> = {}): { w: World; d: KeysDeps } => {
  const w: World = { alpha: new Map(), beta: new Map(), sync: true, calls: [], alphaSeesBeta: true, betaSeesAlpha: true, ...o };
  for (const p of Object.keys(METHODS)) { if (!w.alpha.has(p)) w.alpha.set(p, out(p)); if (!w.beta.has(p)) w.beta.set(p, out(p)); }
  const d: KeysDeps = {
    auth: async (who: KeysWho, pluginId) => [(who === "Alpha" ? w.alpha : w.beta).get(pluginId)!],
    signInKey: async (pluginId) => { w.calls.push(`sign in ${pluginId}`); w.alpha.set(pluginId, on(pluginId)); if (w.sync) w.beta.set(pluginId, on(pluginId, { from: { computer: "Alpha", at: 1 } })); return "signed-in"; },
    prepareBeta: async () => { w.calls.push("prepare Beta"); },
    online: async (who: KeysWho) => (who === "Alpha" ? w.alphaSeesBeta : w.betaSeesAlpha),
    until: async (what, _ms, probe) => { for (let i = 0; i < 3; i++) { const v = await probe(); if (v !== undefined) return v; } throw new Error(`${what}: not within the time`); },
    fail: (detail) => { throw new Error(detail); },
  };
  return { w, d };
};

test("the key row prepares Beta first, passes when the key arrives from Alpha, prints booleans only, and fails when sync is off, when it was there before, or when Beta's row names no origin", async () => {
  const { w, d } = pair();
  const detail = await keysArriveStep(d);
  expect(detail).toContain("on Alpha false and on Beta false");
  expect(detail).toContain("on Alpha true");
  expect(detail).toContain("says it is from Alpha: true");
  expect(detail).not.toContain(KEYS_API_DUMMY);
  expect(w.calls).toEqual(["prepare Beta", `sign in ${KEYS_API_PLUGIN}`]);

  await expect(keysArriveStep(pair({ sync: false }).d)).rejects.toThrow("the dummy key in Beta's keychain");
  const there = pair();
  there.w.beta.set(KEYS_API_PLUGIN, on(KEYS_API_PLUGIN));
  await expect(keysArriveStep(there.d)).rejects.toThrow("held a key before it was signed in");
  const noOrigin = pair();
  noOrigin.d.signInKey = async (p) => { noOrigin.w.alpha.set(p, on(p)); noOrigin.w.beta.set(p, on(p)); return "signed-in"; };
  await expect(keysArriveStep(noOrigin.d)).rejects.toThrow("names no computer it came from");
  const unsigned = pair();
  unsigned.d.signInKey = async () => "failed";
  await expect(keysArriveStep(unsigned.d)).rejects.toThrow("left moss/model-groq failed");
});

test("a wait for Beta that runs out says where it stopped: Alpha's own row, Alpha's view of Beta, Beta's view of Alpha, in true/false words", async () => {
  const stopped = pair({ sync: false, betaSeesAlpha: false });
  const plant = async () => { stopped.w.alpha.set(KEYS_SIGN_IN_PLUGIN, on(KEYS_SIGN_IN_PLUGIN)); };
  const err = await keysSignInStep(stopped.d, plant).then(() => "", (e: Error) => e.message);
  expect(err).toContain("the dummy sign-in in Beta's keychain");
  expect(err).toContain("Alpha's own Settings row for it is signed in: true");
  expect(err).toContain("Alpha says Beta is online: true");
  expect(err).toContain("Beta says Alpha is online: false");
  expect(err).not.toContain(KEYS_SIGN_IN_ACCESS_DUMMY);
  // The same words for the key row, and "unreadable" where an engine can't be asked.
  const key = pair({ sync: false, alphaSeesBeta: undefined });
  key.d.signInKey = async (p) => { key.w.alpha.set(p, on(p)); return "signed-in"; };
  const keyErr = await keysArriveStep(key.d).then(() => "", (e: Error) => e.message);
  expect(keyErr).toContain("the dummy key in Beta's keychain");
  expect(keyErr).toContain("Alpha's own Settings row for it is signed in: true");
  expect(keyErr).toContain("Alpha says Beta is online: unreadable");
  expect(keyErr).toContain("Beta says Alpha is online: true");
});

test("the sign-in row plants through the run's own step, and passes only when Beta then holds it from Alpha, with Alpha as its renewer", async () => {
  const arrive = (w: World, renewsOn: AuthEntryView["renewsOn"]) => async () => {
    w.calls.push("plant");
    w.alpha.set(KEYS_SIGN_IN_PLUGIN, on(KEYS_SIGN_IN_PLUGIN, { renewsOn: { computer: "Alpha", self: true } }));
    w.beta.set(KEYS_SIGN_IN_PLUGIN, on(KEYS_SIGN_IN_PLUGIN, { from: { computer: "Alpha", at: 1 }, ...(renewsOn === undefined ? {} : { renewsOn }) }));
  };
  const { w, d } = pair();
  const detail = await keysSignInStep(d, arrive(w, { computer: "Alpha", self: false }));
  expect(w.calls).toEqual(["plant"]);
  expect(detail).toContain("on Alpha false and on Beta false");
  expect(detail).toContain("on Alpha true (no other computer named) and on Beta true");
  expect(detail).toContain("names Alpha as the computer that renews it: true");
  expect(detail).not.toContain(KEYS_SIGN_IN_ACCESS_DUMMY);
  await expect(keysSignInStep(d, async () => {})).rejects.toThrow("held a sign-in before");
  await expect(keysSignInStep(pair().d, async () => { /* planted, but never arrives */ })).rejects.toThrow("the dummy sign-in in Beta's keychain");
  const other = pair();
  await expect(keysSignInStep(other.d, arrive(other.w, { computer: "Gamma", self: false }))).rejects.toThrow("Gamma renews the Codex sign-in, not Alpha");
});

test("what is wrong with an arrival, in the words of the row", () => {
  const a = on(KEYS_API_PLUGIN);
  const b = on(KEYS_API_PLUGIN, { from: { computer: "Alpha", at: 1 } });
  expect(arrivedWrong("k", a, b)).toBeUndefined();
  expect(arrivedWrong("k", a, { ...b, from: { computer: "Gamma", at: 1 } })).toContain("from Gamma, not Alpha");
  expect(arrivedWrong("k", { ...a, from: { computer: "Beta", at: 1 } }, b)).toContain("Alpha's own row says it is from Beta");
  expect(arrivedWrong("k", a, undefined)).toContain("it is not on Beta");
  expect(arrivedWrong("k", a, { ...b, state: "expired" })).toContain("it is not on Beta");
});

test("the revoke row prints true before and false after, asks for the notice's kind only, and fails when a copy stays or the notice is missing", async () => {
  const held = (): { w: World; d: KeysDeps } => {
    const p = pair();
    for (const k of [KEYS_API_PLUGIN, KEYS_ANTHROPIC_PLUGIN]) p.w.beta.set(k, on(k, { from: { computer: "Alpha", at: 1 } }));
    p.w.beta.set(KEYS_SIGN_IN_PLUGIN, on(KEYS_SIGN_IN_PLUGIN, { from: { computer: "Alpha", at: 1 } }));
    return p;
  };
  const removing = (w: World) => async () => { w.calls.push("revoke"); for (const k of [KEYS_API_PLUGIN, KEYS_ANTHROPIC_PLUGIN]) w.beta.set(k, out(k)); return "its card answered"; };
  const a = held();
  const detail = await keysRevokeStep(a.d, removing(a.w), async () => [{ kind: "something-else" }, { kind: KEYS_REVOKED_NOTICE_KIND }]);
  expect(detail).toContain("on Beta before: groq true, anthropic true");
  expect(detail).toContain("after Beta learned of it: groq false, anthropic false, and at the row's end: groq false, anthropic false");
  expect(detail).toContain(`${KEYS_REVOKED_NOTICE_KIND} notice: true`);
  expect(detail).toContain("(not judged here): true");

  // The notice is added after the removals: a read that finds none yet is followed by another, not a failure.
  const late = held();
  let reads = 0;
  await keysRevokeStep(late.d, removing(late.w), async () => (++reads < 3 ? [] : [{ kind: KEYS_REVOKED_NOTICE_KIND }]));
  expect(reads).toBe(3);
  const never = held();
  await expect(keysRevokeStep(never.d, removing(never.w), async () => [{ kind: "key-sync-conflict" }])).rejects.toThrow("kinds: key-sync-conflict");

  const stays = held();
  await expect(keysRevokeStep(stays.d, async () => "its card answered", async () => [{ kind: KEYS_REVOKED_NOTICE_KIND }])).rejects.toThrow("Beta's copies of Alpha's keys to be removed");
  // Gone once isn't enough: it is read again at the row's end.
  const again = held();
  await expect(keysRevokeStep(again.d, removing(again.w), async () => { again.w.beta.set(KEYS_API_PLUGIN, on(KEYS_API_PLUGIN)); return [{ kind: KEYS_REVOKED_NOTICE_KIND }]; })).rejects.toThrow("at the row's end they aren't (groq true, anthropic false)");
  const noNotice = held();
  await expect(keysRevokeStep(noNotice.d, removing(noNotice.w), async () => [{ kind: "key-sync-conflict" }])).rejects.toThrow(`hold no ${KEYS_REVOKED_NOTICE_KIND} notice`);
  const none = pair();
  await expect(keysRevokeStep(none.d, removing(none.w), async () => [])).rejects.toThrow("held no copy to remove");
  expect(none.w.calls).toEqual([]);
});
