// Where a service finds the account service's public keys: a JWKS at a URL (ACCOUNT_JWKS_URL), fetched and cached
// per Worker instance, or inline (ACCOUNT_JWKS) for tests and emulators. The URL wins when both are set. In
// production the fetch goes through a service binding to the account service (ACCOUNT_SERVICE), since a Worker can't
// fetch another Worker's route on its own zone (error 1042); the URL itself is the fallback.
//
// A fetched set is used for 10 minutes, then fetched again; if that fails, the old set keeps working for up to a day,
// so a short outage of the account service never signs anyone out. A token whose `kid` the set doesn't have makes one
// early fetch, at most once a minute, so a key the account service has just added works within seconds.

import { type AccountIdentity, verifyAccountToken } from "./account-token";
import { fromB64u } from "./encoding";
import { fetchableUrl } from "./web";

export interface JwksEnv {
  ACCOUNT_JWKS?: string;
  ACCOUNT_JWKS_URL?: string;
  ACCOUNT_ISSUER: string;
  /** A service binding to the account service (moss-accounts), asked for the JWKS URL's path first. */
  ACCOUNT_SERVICE?: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
}

/** The longest an account token lives (the account service mints 5 minutes) and the clock skew allowed beside it. */
export const ACCOUNT_TOKEN_MAX_SECONDS = 300;
export const ACCOUNT_TOKEN_SKEW_SECONDS = 60;

const FRESH_MS = 10 * 60_000;
const STALE_MAX_MS = 24 * 3600_000;
const REFETCH_MIN_MS = 60_000;
/** After a failed or stale fetch, the next try waits this long, so an outage isn't met with a fetch per request. */
const RETRY_MS = 10_000;
const FETCH_TIMEOUT_MS = 5_000;
const MAX_JWKS_BYTES = 64 * 1024;

interface Cached {
  text: string;
  kids: Set<string>;
  fetchedAt: number;
}

const cache = new Map<string, Cached>();
const lastAttempt = new Map<string, number>();
const inflight = new Map<string, Promise<Cached | null>>();

function kidsOf(text: string): Set<string> {
  const kids = new Set<string>();
  try {
    const parsed = JSON.parse(text) as { keys?: { kid?: unknown }[] };
    for (const key of parsed.keys ?? []) if (typeof key.kid === "string") kids.add(key.kid);
  } catch {
    // An unreadable set has no keys.
  }
  return kids;
}

/** Whether a JWKS URL is one a service may fetch: https, or plain http to this machine for the local emulators. */
export function allowedJwksUrl(raw: string): boolean {
  return fetchableUrl(raw);
}

async function fetchJwks(url: string, fetcher: typeof fetch, now: number): Promise<Cached | null> {
  const running = inflight.get(url);
  if (running) return running;
  lastAttempt.set(url, now);
  const attempt = (async (): Promise<Cached | null> => {
    try {
      const response = await fetcher(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      const text = await response.text();
      if (text.length > MAX_JWKS_BYTES) return null;
      const kids = kidsOf(text);
      if (kids.size === 0) return null;
      const entry = { text, kids, fetchedAt: now };
      cache.set(url, entry);
      return entry;
    } catch {
      return null;
    } finally {
      inflight.delete(url);
    }
  })();
  inflight.set(url, attempt);
  return attempt;
}

/** The kid in a token's header, or null. */
function kidOf(token: string): string | null {
  const header = token.split(".", 1)[0] ?? "";
  try {
    const parsed = JSON.parse(new TextDecoder().decode(fromB64u(header))) as { kid?: unknown };
    return typeof parsed.kid === "string" ? parsed.kid : null;
  } catch {
    return null;
  }
}

/** The JWKS to check a token against now, or null when none can be had. */
async function currentJwks(env: JwksEnv, kid: string | null, fetcher: typeof fetch, now: number): Promise<string | null> {
  const url = env.ACCOUNT_JWKS_URL;
  if (!url) return env.ACCOUNT_JWKS ?? null;
  if (!allowedJwksUrl(url)) return null;
  let entry = cache.get(url);
  const sinceAttempt = now - (lastAttempt.get(url) ?? 0);
  let due: boolean;
  if (!entry) due = sinceAttempt >= RETRY_MS;
  else if (now - entry.fetchedAt >= FRESH_MS) due = sinceAttempt >= RETRY_MS;
  else due = kid !== null && !entry.kids.has(kid) && sinceAttempt >= REFETCH_MIN_MS;
  // During a cold start the first request has already set lastAttempt, but there is no cached set yet.
  // Join that lookup, including its URL fallback, before treating the service as unavailable.
  if (due || (inflight.has(url) && (!entry || !entry.kids.has(kid ?? "") || now - entry.fetchedAt >= STALE_MAX_MS))) {
    const binding = env.ACCOUNT_SERVICE;
    const viaBinding = binding ? await fetchJwks(url, ((input: RequestInfo | URL, init?: RequestInit) => binding.fetch(input, init)) as typeof fetch, now) : null;
    entry = viaBinding ?? (await fetchJwks(url, fetcher, now)) ?? cache.get(url);
  }
  if (!entry || now - entry.fetchedAt >= STALE_MAX_MS) return null;
  return entry.text;
}

/** What a token's check says when the account service's keys can't be had now: nothing about the token. The caller
 *  answers 503 (`keysUnavailable`), never 401, so no device takes its sign-in for refused while the keys are away. */
export const KEYS_UNAVAILABLE = "unavailable";
export type TokenCheck = AccountIdentity | null | typeof KEYS_UNAVAILABLE;
/** Seconds after which a caller may ask again: when the keys are next fetched. */
export const KEYS_RETRY_SECONDS = RETRY_MS / 1000;

/**
 * Checks a device's account token against the service's configured keys (see the top of this file): the identity,
 * null for any token that isn't valid for this service, or `KEYS_UNAVAILABLE`. An erase token and a revoke
 * token are refused here, so no ordinary call takes one.
 */
export async function checkAccountTokenFrom(token: string, env: JwksEnv, audience: string, fetcher: typeof fetch = fetch): Promise<TokenCheck> {
  const identity = await checkAnyTokenFrom(token, env, audience, fetcher);
  return identity === KEYS_UNAVAILABLE || identity === null || (!identity.erase && identity.revoke === undefined) ? identity : null;
}

/** The same for the account service's erase token, and nothing else: the one token a service's account wipe takes. */
export async function checkEraseTokenFrom(token: string, env: JwksEnv, audience: string, fetcher: typeof fetch = fetch): Promise<TokenCheck> {
  const identity = await checkAnyTokenFrom(token, env, audience, fetcher);
  return identity === KEYS_UNAVAILABLE || identity === null || (identity.erase && identity.revoke === undefined) ? identity : null;
}

/** The same for the account service's revoke token for `device`, and nothing else: what a service's `DELETE …/devices/:id` takes beside a device's own token. */
export async function checkRevokeTokenFrom(token: string, env: JwksEnv, audience: string, device: string, fetcher: typeof fetch = fetch): Promise<TokenCheck> {
  const identity = await checkAnyTokenFrom(token, env, audience, fetcher);
  return identity === KEYS_UNAVAILABLE || identity === null || (!identity.erase && identity.revoke === device) ? identity : null;
}

/** A device's account token, or null: for a caller that answers the same whether the token or the keys failed. */
export async function verifyAccountTokenFrom(
  token: string,
  env: JwksEnv,
  audience: string,
  fetcher: typeof fetch = fetch,
): Promise<AccountIdentity | null> {
  const identity = await checkAccountTokenFrom(token, env, audience, fetcher);
  return identity === KEYS_UNAVAILABLE ? null : identity;
}

/** The account service's erase token, or null. */
export async function verifyEraseTokenFrom(
  token: string,
  env: JwksEnv,
  audience: string,
  fetcher: typeof fetch = fetch,
): Promise<AccountIdentity | null> {
  const identity = await checkEraseTokenFrom(token, env, audience, fetcher);
  return identity === KEYS_UNAVAILABLE ? null : identity;
}

/** The account service's revoke token for `device`, or null. */
export async function verifyRevokeTokenFrom(
  token: string,
  env: JwksEnv,
  audience: string,
  device: string,
  fetcher: typeof fetch = fetch,
): Promise<AccountIdentity | null> {
  const identity = await checkRevokeTokenFrom(token, env, audience, device, fetcher);
  return identity === KEYS_UNAVAILABLE ? null : identity;
}

async function checkAnyTokenFrom(
  token: string,
  env: JwksEnv,
  audience: string,
  fetcher: typeof fetch,
): Promise<TokenCheck> {
  const jwks = await currentJwks(env, kidOf(token), fetcher, Date.now());
  if (jwks === null) return KEYS_UNAVAILABLE;
  try {
    return await verifyAccountToken(token, {
      jwks,
      issuer: env.ACCOUNT_ISSUER,
      audience,
      skewSeconds: ACCOUNT_TOKEN_SKEW_SECONDS,
      maxLifetimeSeconds: ACCOUNT_TOKEN_MAX_SECONDS + ACCOUNT_TOKEN_SKEW_SECONDS,
    });
  } catch {
    return null;
  }
}

/** For tests: forget every fetched set. */
export function clearJwksCache(): void {
  cache.clear();
  lastAttempt.clear();
  inflight.clear();
}
