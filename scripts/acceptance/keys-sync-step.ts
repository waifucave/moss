// The key rows of the `computers` unit (lane KS11: the owner's key sync, lead L12): what the two real engines, Alpha and Beta,
// each on its own keychain and joined by the real link, do with a person's keys. They run after every other row of the unit
// (computers-step.ts COMPUTERS_LAST_STEPS), in this order, because the sign-in row restarts Alpha's engine once and the last
// row unpairs Beta.
//
// * A DUMMY API KEY set on Alpha arrives in Beta's keychain, and Beta's Settings data (`credential.list`'s row for it, the row
//   the Providers pane and the phone draw) says it came from Alpha. The row reads false before the set and true after.
// * A DUMMY SIGN-IN (the Codex slot, written as `moss login` writes it, keys-sync-plant.ts) arrives the same way.
// * A MOSS Code session Beta's own app starts on Beta runs a turn on the acceptance fake provider with the key that came from
//   Alpha (Beta has none of its own; the fake answers only the one key).
// * Alpha revokes Beta: when Beta learns of it, Beta's copies of the keys Alpha wrote are deleted, and Beta holds a notice of
//   the kind `keys-removed-revoked` (its KIND only: the words are the notices' own and are reworded elsewhere).
//
// Every row prints true and false and the row's own words, never a value, a length, a prefix or a hash of one. The bodies are
// here and take the run's doors as `KeysDeps`; run.ts supplies them and calls the four steps.
import { KEYS_API_DUMMY } from "./keys-sync-plant";

export const KEYS_ARRIVE_STEP = "keys: a dummy API key set on Alpha arrives in Beta's keychain, and Beta's Settings data says it is from Alpha (false before the set on each, true after)";
export const KEYS_SIGN_IN_STEP = "keys: a dummy sign-in in Alpha's keychain (written as `moss login` writes it, expiry far ahead) arrives in Beta's keychain, and Beta's Settings data says it is from Alpha (false before on each, true after)";
export const KEYS_BETA_TURN_STEP = "keys: a coding session Beta's own app starts on Beta runs a turn on the fake provider with the key that came from Alpha (Beta has none of its own)";
export const KEYS_REVOKE_STEP = "keys: Alpha revokes Beta: Beta's copies of Alpha's keys are deleted when it learns of it (true before, false after), and Beta holds a keys-removed-revoked notice";

/** The unit's key rows, in the order they run. The revoke is last: it unpairs Beta, so every row that needs the pair runs before it. */
export const KEYS_SYNC_STEPS = [KEYS_ARRIVE_STEP, KEYS_SIGN_IN_STEP, KEYS_BETA_TURN_STEP, KEYS_REVOKE_STEP] as const;

/** The providers the rows look at (`credential.list`'s `providerId`): a key slot no other row of the unit touches, Codex's
 *  sign-in slot, and the Anthropic key the run signed in on Alpha at the unit's start (the fake provider answers only it). */
export const KEYS_API_PROVIDER = "groq";
export const KEYS_SIGN_IN_PROVIDER = "codex-oauth";
export const KEYS_TURN_PROVIDER = "anthropic";
/** The kind of the notice a revoked computer holds when its copies were removed (`sync/keys.ts`). */
export const KEYS_REVOKED_NOTICE_KIND = "keys-removed-revoked";

/** The two engines, by the names the unit gives them. */
export type KeysWho = "Alpha" | "Beta";

/** One row of `credential.list` as these rows read it: the provider, whether a credential is stored, and where it came from. */
export interface CredentialRowView {
  providerId: string;
  present: boolean;
  from?: { computer: string; at: number };
  renewsOn?: { computer: string; self?: boolean; waiting?: string };
}

/** What the run gives these rows: each engine's `credential.list`, Alpha's `credential.set`, its waiting and failing. */
export interface KeysDeps {
  rows(who: KeysWho): Promise<CredentialRowView[]>;
  setKey(providerId: string, apiKey: string): Promise<void>;
  until<T>(what: string, ms: number, probe: () => Promise<T | undefined> | T | undefined, everyMs?: number): Promise<T>;
  fail(detail: string): never;
}

const rowFor = (rows: readonly CredentialRowView[], providerId: string): CredentialRowView | undefined => rows.find((r) => r.providerId === providerId);
const has = (rows: readonly CredentialRowView[], providerId: string): boolean => rowFor(rows, providerId)?.present === true;
const word = (b: boolean): string => (b ? "true" : "false");

/** How long a key or sign-in is given to reach the other computer (the run's scale applies): the link carries it as it is written. */
const ARRIVE_MS = 90_000;
/** How long Beta is given, after Alpha revokes it, to learn of it and remove its copies. */
const REMOVED_MS = 120_000;

/** What is wrong with the row of a copy that arrived on Beta, or undefined: on Beta it says it is from Alpha; on Alpha, the
 *  computer it was set on, it names no other computer. */
export function arrivedWrong(what: string, alpha: CredentialRowView | undefined, beta: CredentialRowView | undefined): string | undefined {
  const onAlpha = alpha?.present === true;
  const onBeta = beta?.present === true;
  const bad: string[] = [];
  if (!onAlpha) bad.push("it is not on Alpha (present false)");
  if (alpha?.from !== undefined) bad.push(`Alpha's own row says it is from ${alpha.from.computer}`);
  if (!onBeta) bad.push("it is not on Beta (present false)");
  if (onBeta && beta?.from === undefined) bad.push("Beta's row names no computer it came from");
  if (beta?.from !== undefined && beta.from.computer !== "Alpha") bad.push(`Beta's row says it is from ${beta.from.computer}, not Alpha`);
  return bad.length === 0 ? undefined : `${what}: ${bad.join("; ")}`;
}

/** What is wrong with the turn on Beta, or undefined: a request reached the fake provider with the key, and its reply is in
 *  Beta's session (the fake answers a request with any other key, or none, with a 401 and no reply). */
export function betaTurnWrong(o: { replied: boolean; requests: readonly { path: string; keyMatched: boolean; keyPresent: boolean }[]; stop?: string; error?: string }): string | undefined {
  const asked = o.requests.filter((r) => r.path.endsWith("/messages"));
  const why = `${o.stop === undefined ? "" : `stop ${o.stop}`}${o.error === undefined ? "" : `${o.stop === undefined ? "" : ": "}${o.error}`}`;
  if (asked.length === 0) return `the turn on Beta never reached the fake provider (${o.requests.length} other request(s))${why === "" ? "" : `: ${why}`}`;
  if (!asked.some((r) => r.keyMatched)) return `the fake provider got Beta's turn without the key that came from Alpha (a key was present: ${word(asked.some((r) => r.keyPresent))})${why === "" ? "" : `: ${why}`}`;
  if (!o.replied) return `the fake answered, but its reply isn't in Beta's session${why === "" ? "" : ` (${why})`}`;
  return undefined;
}

/** Row 1: a dummy API key set on Alpha is on Beta, from Alpha. False before on each, true after. */
export async function keysArriveStep(d: KeysDeps): Promise<string> {
  const p = KEYS_API_PROVIDER;
  const before = { alpha: has(await d.rows("Alpha"), p), beta: has(await d.rows("Beta"), p) };
  if (before.alpha || before.beta) d.fail(`the dummy key's slot (${p}) held a key before it was set (on Alpha ${word(before.alpha)}, on Beta ${word(before.beta)}): nothing to show arriving`);
  await d.setKey(p, KEYS_API_DUMMY);
  await d.until("the dummy key in Beta's keychain", ARRIVE_MS, async () => (has(await d.rows("Beta"), p) ? true : undefined), 500);
  const alpha = rowFor(await d.rows("Alpha"), p);
  const beta = rowFor(await d.rows("Beta"), p);
  const wrong = arrivedWrong(`the ${p} key`, alpha, beta);
  if (wrong !== undefined) d.fail(wrong);
  return `the ${p} API key: before the set, on Alpha ${word(before.alpha)} and on Beta ${word(before.beta)}; after it, on Alpha ${word(alpha?.present === true)} (no other computer named) and on Beta ${word(beta?.present === true)}, and Beta's Settings row says it is from Alpha: ${word(beta?.from?.computer === "Alpha")}`;
}

/** Row 2: a dummy sign-in in Alpha's store (`plant` stops Alpha's engine, writes it, starts the engine again and reconnects the
 *  run to it) is on Beta, from Alpha. False before on each, true after. */
export async function keysSignInStep(d: KeysDeps, plant: () => Promise<void>): Promise<string> {
  const p = KEYS_SIGN_IN_PROVIDER;
  const before = { alpha: has(await d.rows("Alpha"), p), beta: has(await d.rows("Beta"), p) };
  if (before.alpha || before.beta) d.fail(`the Codex sign-in slot held a sign-in before the dummy was written (on Alpha ${word(before.alpha)}, on Beta ${word(before.beta)}): nothing to show arriving`);
  await plant();
  await d.until("the dummy sign-in in Beta's keychain", ARRIVE_MS, async () => (has(await d.rows("Beta"), p) ? true : undefined), 500);
  const alpha = rowFor(await d.rows("Alpha"), p);
  const beta = rowFor(await d.rows("Beta"), p);
  const wrong = arrivedWrong("the Codex sign-in", alpha, beta);
  if (wrong !== undefined) d.fail(wrong);
  return `the Codex sign-in: before the dummy was written, on Alpha ${word(before.alpha)} and on Beta ${word(before.beta)}; after Alpha's engine started on it, on Alpha ${word(alpha?.present === true)} (no other computer named) and on Beta ${word(beta?.present === true)}, and Beta's Settings row says it is from Alpha: ${word(beta?.from?.computer === "Alpha")}; Beta's row names Alpha as the computer that renews it: ${word(beta?.renewsOn?.computer === "Alpha")}; the token's expiry is far ahead, so none was renewed and no request left the machine`;
}

/** Row 3: Beta's own app starts a MOSS Code session on Beta and a turn runs on the fake provider with the key that came from
 *  Alpha. `turn` runs it (the run's doors) and says what the fake saw and what the session holds. */
export async function keysBetaTurnStep(d: KeysDeps, turn: () => Promise<{ replied: boolean; requests: { path: string; keyMatched: boolean; keyPresent: boolean }[]; stop?: string; error?: string }>): Promise<string> {
  const p = KEYS_TURN_PROVIDER;
  const row = await d.until(`Beta holding the ${p} key from Alpha`, ARRIVE_MS, async () => {
    const r = rowFor(await d.rows("Beta"), p);
    return r?.present === true && r.from?.computer === "Alpha" ? r : undefined;
  }, 1_000);
  const t = await turn();
  const wrong = betaTurnWrong(t);
  if (wrong !== undefined) d.fail(wrong);
  const asked = t.requests.filter((r) => r.path.endsWith("/messages"));
  return `Beta holds the ${p} key (present ${word(row.present)}), from Alpha (${word(row.from?.computer === "Alpha")}), and has none of its own; a MOSS Code session Beta's own app started on Beta ran a turn on the fake provider: ${asked.length} request(s) reached it, the key matched: ${word(asked.some((r) => r.keyMatched))}, the reply is in Beta's session: ${word(t.replied)}`;
}

/** Row 4, the unit's last: Alpha revokes Beta; Beta's copies of the keys Alpha wrote are gone when it learns of it, and it holds
 *  a notice of the kind `keys-removed-revoked`. `revoke` does the revoking (the card answered); `notices` reads Beta's own. */
export async function keysRevokeStep(d: KeysDeps, revoke: () => Promise<string>, notices: () => Promise<{ kind: string }[]>): Promise<string> {
  const keys = [KEYS_API_PROVIDER, KEYS_TURN_PROVIDER] as const;
  const before = await d.rows("Beta");
  const held = keys.filter((k) => has(before, k));
  if (held.length !== keys.length) d.fail(`Beta held no copy to remove before the revoke (${keys.map((k) => `${k} ${word(has(before, k))}`).join(", ")}): the rows before this one didn't bring them`);
  const how = await revoke();
  await d.until("Beta's copies of Alpha's keys to be removed", REMOVED_MS, async () => {
    const now = await d.rows("Beta");
    return keys.every((k) => !has(now, k)) ? true : undefined;
  }, 1_000);
  const after = await d.rows("Beta");
  const kinds = (await notices()).map((n) => n.kind);
  if (!kinds.includes(KEYS_REVOKED_NOTICE_KIND)) d.fail(`Beta's keys were removed, but its notices hold no ${KEYS_REVOKED_NOTICE_KIND} notice (its notices' kinds: ${kinds.join(", ") || "none"})`);
  return `Alpha revoked Beta (${how}); on Beta before: ${keys.map((k) => `${k} ${word(has(before, k))}`).join(", ")}; after Beta learned of it: ${keys.map((k) => `${k} ${word(has(after, k))}`).join(", ")}; Beta holds a ${KEYS_REVOKED_NOTICE_KIND} notice: true; its Codex sign-in copy is kept or removed as the sign-in sync decides (not judged here): ${word(has(after, KEYS_SIGN_IN_PROVIDER))}`;
}
