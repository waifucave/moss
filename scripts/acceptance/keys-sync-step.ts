// The key rows of the `computers` unit (lane KS11: the owner's key sync, lead L12): what the two real engines, Alpha and Beta,
// each on its own keychain and joined by the real link, do with a person's keys. They run after every other row of the unit
// (computers-step.ts COMPUTERS_LAST_STEPS), in this order, because the first gives Beta its plugins and restarts it, the second
// restarts Alpha's engine once, and the last row unpairs Beta.
//
// What Settings shows of a key is the plugin's sign-in rows (`plugin.auth.list`: `state`, `from`, `renewsOn`), the data MOSS's
// Providers pane draws (apps/desktop/src/main/core-pages.ts `listProviders`). Only a plugin that is loaded answers it, and a
// source Beta has none until its home is given the dev bundled plugins the run built for Alpha, so the first row does that.
//
// * A DUMMY API KEY signed in on Alpha (`plugin.auth.signIn` on the bundled Groq plugin, the door the Providers pane's key field
//   uses) arrives in Beta's keychain, and Beta's Settings data says it is from Alpha. Read false before and true after.
// * A DUMMY SIGN-IN (the Codex slot, written as `moss login` writes it, keys-sync-plant.ts) arrives the same way.
// * Alpha revokes Beta: when Beta learns of it, Beta's copies of the keys Alpha wrote are deleted, and Beta holds a notice of
//   the kind `keys-removed-revoked` (its KIND only: the words are the notices' own and are reworded elsewhere).
//
// There is no row for a turn on Beta with the copied key: no row of the unit starts a MOSS Code session that runs on Beta's own
// engine, so a turn row could not be shown to pass here; it is left out, not faked.
//
// Every row prints true and false and the row's own words, never a value, a length, a prefix or a hash of one. The bodies are
// here and take the run's doors as `KeysDeps`; run.ts supplies them and calls the steps.
import { KEYS_API_DUMMY } from "./keys-sync-plant";

export const KEYS_ARRIVE_STEP = "keys: a dummy API key signed in on Alpha arrives in Beta's keychain, and Beta's Settings data says it is from Alpha (false before on each, true after)";
export const KEYS_SIGN_IN_STEP = "keys: a dummy sign-in in Alpha's keychain (written as `moss login` writes it, expiry far ahead) arrives in Beta's keychain, and Beta's Settings data says it is from Alpha (false before on each, true after)";
export const KEYS_REVOKE_STEP = "keys: Alpha revokes Beta: Beta's copies of Alpha's keys are deleted when it learns of it (true before, false after), and Beta holds a keys-removed-revoked notice";

/** The unit's key rows, in the order they run. The revoke is last: it unpairs Beta, so every row that needs the pair runs before it. */
export const KEYS_SYNC_STEPS = [KEYS_ARRIVE_STEP, KEYS_SIGN_IN_STEP, KEYS_REVOKE_STEP] as const;

/** The plugins the rows look at: a key slot no other row of the unit touches (Groq's), Codex's sign-in slot, and the Anthropic
 *  key the run signed in on Alpha at the unit's start (it reaches Beta with the pairing's first meeting). */
export const KEYS_API_PLUGIN = "moss/model-groq";
export const KEYS_SIGN_IN_PLUGIN = "moss/model-codex-oauth";
export const KEYS_ANTHROPIC_PLUGIN = "moss/model-anthropic";
/** The kind of the notice a revoked computer holds when its copies were removed (`sync/keys.ts`). */
export const KEYS_REVOKED_NOTICE_KIND = "keys-removed-revoked";

/** The two engines, by the names the unit gives them. */
export type KeysWho = "Alpha" | "Beta";

/** One sign-in of a plugin as `plugin.auth.list` gives it (PluginAuthView): its place, its method, whether a credential is stored
 *  (`state`), and where it came from. */
export interface AuthEntryView {
  index: number;
  method: string;
  state: string;
  from?: { computer: string; at: number };
  renewsOn?: { computer: string; self?: boolean; waiting?: string };
}

/** What the run gives these rows: each engine's `plugin.auth.list` of a plugin, Alpha's `plugin.auth.signIn`, the preparing of
 *  Beta, its waiting and failing. */
export interface KeysDeps {
  auth(who: KeysWho, pluginId: string): Promise<AuthEntryView[]>;
  /** `plugin.auth.signIn` on Alpha with a key; the state it left the sign-in in. */
  signInKey(pluginId: string, index: number, key: string): Promise<string>;
  /** Beta given the plugins Alpha has, its settings pointed at the run's fake provider, and Beta's engine started again on them. */
  prepareBeta(): Promise<void>;
  /** Whether `who`'s own engine says the other computer is online (`computer.get`: Alpha's view of Beta, Beta's view of Alpha);
   *  undefined when it can't be asked. */
  online(who: KeysWho): Promise<boolean | undefined>;
  until<T>(what: string, ms: number, probe: () => Promise<T | undefined> | T | undefined, everyMs?: number): Promise<T>;
  fail(detail: string): never;
}

const entryOf = (entries: readonly AuthEntryView[], method: string): AuthEntryView | undefined => entries.find((e) => e.method === method);
/** Whether a credential is stored for the sign-in (`signed-in`; an expired or failed one reads false). */
const stored = (e: AuthEntryView | undefined): boolean => e?.state === "signed-in";
const word = (b: boolean): string => (b ? "true" : "false");

/** How long a key or sign-in is given to reach the other computer (the run's scale applies): the link carries it as it is written. */
const ARRIVE_MS = 90_000;
/** How long Beta is given, after Alpha revokes it, to learn of it and remove its copies. */
const REMOVED_MS = 120_000;
/** How long Beta's notice is given to appear once its keys are gone (it is added right after the removals). */
const NOTICE_MS = 30_000;

/** Waits until Beta holds the sign-in (`method` of `pluginId`). When it never does, the failure says where it stopped, read at
 *  that moment in true/false words only: whether Alpha's own row for it is signed in, whether Alpha says Beta is online and
 *  whether Beta says Alpha is online ("unreadable" when an engine can't be asked). */
async function untilOnBeta(d: KeysDeps, what: string, pluginId: string, method: string): Promise<void> {
  try {
    await d.until(what, ARRIVE_MS, async () => (stored(entryOf(await d.auth("Beta", pluginId), method)) ? true : undefined), 500);
  } catch (e) {
    const read = async (f: () => Promise<boolean | undefined>): Promise<string> => { try { const v = await f(); return v === undefined ? "unreadable" : word(v); } catch { return "unreadable"; } };
    const alphaHolds = await read(async () => stored(entryOf(await d.auth("Alpha", pluginId), method)));
    const alphaSeesBeta = await read(() => d.online("Alpha"));
    const betaSeesAlpha = await read(() => d.online("Beta"));
    const first = e instanceof Error ? e.message.slice(0, 200) : `${what}: not within the time`;
    return d.fail(`${first}; where it stopped, read at that moment: Alpha's own Settings row for it is signed in: ${alphaHolds}; Alpha says Beta is online: ${alphaSeesBeta}; Beta says Alpha is online: ${betaSeesAlpha}`);
  }
}

/** What is wrong with the row of a copy that arrived on Beta, or undefined: on Beta it says it is from Alpha; on Alpha, the
 *  computer it was set on, it names no other computer. */
export function arrivedWrong(what: string, alpha: AuthEntryView | undefined, beta: AuthEntryView | undefined): string | undefined {
  const onAlpha = stored(alpha);
  const onBeta = stored(beta);
  const bad: string[] = [];
  if (!onAlpha) bad.push("it is not on Alpha (not signed in)");
  if (alpha?.from !== undefined) bad.push(`Alpha's own row says it is from ${alpha.from.computer}`);
  if (!onBeta) bad.push("it is not on Beta (not signed in)");
  if (onBeta && beta?.from === undefined) bad.push("Beta's row names no computer it came from");
  if (beta?.from !== undefined && beta.from.computer !== "Alpha") bad.push(`Beta's row says it is from ${beta.from.computer}, not Alpha`);
  return bad.length === 0 ? undefined : `${what}: ${bad.join("; ")}`;
}

/** Both engines' entry of `method` on `pluginId`, or a failure naming the one that has none. */
async function entries(d: KeysDeps, pluginId: string, method: string): Promise<{ alpha: AuthEntryView; beta: AuthEntryView }> {
  const alpha = entryOf(await d.auth("Alpha", pluginId), method);
  const beta = entryOf(await d.auth("Beta", pluginId), method);
  if (alpha === undefined) d.fail(`${pluginId} has no ${method} sign-in on Alpha`);
  if (beta === undefined) d.fail(`${pluginId} has no ${method} sign-in on Beta (Beta's plugins weren't loaded)`);
  return { alpha, beta };
}

/** The arrive row: Beta is given Alpha's plugins and restarted (a source Beta has none, so it can't show a Settings row), then a dummy API
 *  key signed in on Alpha is on Beta, from Alpha. False before on each, true after. */
export async function keysArriveStep(d: KeysDeps): Promise<string> {
  const p = KEYS_API_PLUGIN;
  await d.prepareBeta();
  const first = await entries(d, p, "api-key");
  const before = { alpha: stored(first.alpha), beta: stored(first.beta) };
  if (before.alpha || before.beta) d.fail(`the dummy key's slot (${p}) held a key before it was signed in (on Alpha ${word(before.alpha)}, on Beta ${word(before.beta)}): nothing to show arriving`);
  const state = await d.signInKey(p, first.alpha.index, KEYS_API_DUMMY);
  if (state !== "signed-in") d.fail(`plugin.auth.signIn left ${p} ${state} on Alpha`);
  await untilOnBeta(d, "the dummy key in Beta's keychain", p, "api-key");
  const after = await entries(d, p, "api-key");
  const wrong = arrivedWrong("the Groq API key", after.alpha, after.beta);
  if (wrong !== undefined) d.fail(wrong);
  return `the Groq API key: before it was signed in, on Alpha ${word(before.alpha)} and on Beta ${word(before.beta)}; after it, on Alpha ${word(stored(after.alpha))} (no other computer named) and on Beta ${word(stored(after.beta))}, and Beta's Settings row says it is from Alpha: ${word(after.beta.from?.computer === "Alpha")} (Beta ran on Alpha's plugins, its settings at the run's fake provider)`;
}

/** The sign-in row: a dummy sign-in in Alpha's store (`plant` stops Alpha's engine, writes it, starts the engine again and reconnects the
 *  run to it) is on Beta, from Alpha. False before on each, true after. Its expiry is the year 2100 and Alpha is the computer
 *  that renews it, so nothing renews it, and the revoke after it has none of Beta's to take over. */
export async function keysSignInStep(d: KeysDeps, plant: () => Promise<void>): Promise<string> {
  const p = KEYS_SIGN_IN_PLUGIN;
  const first = await entries(d, p, "oauth-pkce");
  const before = { alpha: stored(first.alpha), beta: stored(first.beta) };
  if (before.alpha || before.beta) d.fail(`the Codex sign-in slot held a sign-in before the dummy was written (on Alpha ${word(before.alpha)}, on Beta ${word(before.beta)}): nothing to show arriving`);
  await plant();
  await untilOnBeta(d, "the dummy sign-in in Beta's keychain", p, "oauth-pkce");
  const after = await entries(d, p, "oauth-pkce");
  const wrong = arrivedWrong("the Codex sign-in", after.alpha, after.beta);
  if (wrong !== undefined) d.fail(wrong);
  const renewer = after.beta.renewsOn?.computer;
  if (renewer !== undefined && renewer !== "Alpha") d.fail(`Beta's row says ${renewer} renews the Codex sign-in, not Alpha: the revoke after this row would renew it on Alpha, a request to the provider`);
  return `the Codex sign-in: before the dummy was written, on Alpha ${word(before.alpha)} and on Beta ${word(before.beta)}; after Alpha's engine started on it, on Alpha ${word(stored(after.alpha))} (no other computer named) and on Beta ${word(stored(after.beta))}, and Beta's Settings row says it is from Alpha: ${word(after.beta.from?.computer === "Alpha")}; Beta's row names Alpha as the computer that renews it: ${word(renewer === "Alpha")}`;
}

/** The revoke row, the unit's last: Alpha revokes Beta; Beta's copies of the keys Alpha wrote are gone when it learns of it, and it holds
 *  a notice of the kind `keys-removed-revoked`. `revoke` does the revoking (the card answered); `notices` reads Beta's own. */
export async function keysRevokeStep(d: KeysDeps, revoke: () => Promise<string>, notices: () => Promise<{ kind: string }[]>): Promise<string> {
  const keys = [KEYS_API_PLUGIN, KEYS_ANTHROPIC_PLUGIN] as const;
  const onBeta = async (): Promise<Record<string, boolean>> => Object.fromEntries(await Promise.all(keys.map(async (k) => [k, stored(entryOf(await d.auth("Beta", k), "api-key"))] as const)));
  const names = (r: Record<string, boolean>): string => keys.map((k) => `${k.replace("moss/model-", "")} ${word(r[k] === true)}`).join(", ");
  const before = await onBeta();
  if (!keys.every((k) => before[k] === true)) d.fail(`Beta held no copy to remove before the revoke (${names(before)}): the rows before this one didn't bring them`);
  const how = await revoke();
  await d.until("Beta's copies of Alpha's keys to be removed", REMOVED_MS, async () => {
    const now = await onBeta();
    return keys.every((k) => now[k] === false) ? true : undefined;
  }, 1_000);
  const after = await onBeta();
  // The notice is added AFTER the removal loop (sync/keys.ts `revokedBy`), so it can come a moment after the keys are gone:
  // read until it is there, and say the kinds seen when it never comes.
  let kinds: string[] = [];
  await d.until(`Beta's ${KEYS_REVOKED_NOTICE_KIND} notice`, NOTICE_MS, async () => {
    kinds = (await notices()).map((n) => n.kind);
    return kinds.includes(KEYS_REVOKED_NOTICE_KIND) ? true : undefined;
  }, 1_000).catch((e: unknown) => d.fail(`Beta's keys were removed, but its notices hold no ${KEYS_REVOKED_NOTICE_KIND} notice (its notices' kinds: ${kinds.join(", ") || "none"}): ${e instanceof Error ? e.message.slice(0, 200) : "not within the time"}`));
  const end = await onBeta();
  if (!keys.every((k) => end[k] === false)) d.fail(`Beta's copies were gone once, and at the row's end they aren't (${names(end)})`);
  const codex = stored(entryOf(await d.auth("Beta", KEYS_SIGN_IN_PLUGIN), "oauth-pkce"));
  return `Alpha revoked Beta (${how}); on Beta before: ${names(before)}; after Beta learned of it: ${names(after)}, and at the row's end: ${names(end)}; Beta holds a ${KEYS_REVOKED_NOTICE_KIND} notice: true; Beta's copy of the Codex sign-in, which the key sync leaves to the sign-in sync (not judged here): ${word(codex)}`;
}
