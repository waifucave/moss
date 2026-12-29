// Who is signed in: the caller's Supabase access token, checked with waifucave's Supabase project itself
// (GET /auth/v1/user). Asking the project, rather than checking the JWT here, works whichever way the project signs
// its tokens and refuses a session that was signed out. Nothing of the token or of the answer is logged, and nothing is kept but a hash of the
// session's id (the token's `session_id`, the same over its refreshes), by which a removed device's session is known (account-do.ts).

import { fetchableUrl } from "../../shared/web";
import { b64u, fromB64u } from "../../shared/encoding";
import { ACCOUNT_RE } from "./wire";

export interface AuthEnv {
  /** The Supabase project's URL. */
  AUTH_URL: string;
  /** The project's public (anon) key, which Supabase wants beside a user's token. */
  AUTH_ANON_KEY: string;
}

/** `session`: which sign-in it is, when its token names one. */
export type Session = { account: string; session?: string } | { refused: true } | { unavailable: true };

const TIMEOUT_MS = 5_000;
const SESSION_ID_RE = /^[0-9a-f-]{16,64}$/i;
const MAX_ANSWER_BYTES = 64 * 1024;

export async function sessionOf(accessToken: string, env: AuthEnv, fetcher: typeof fetch = fetch): Promise<Session> {
  if (!env.AUTH_URL || !fetchableUrl(env.AUTH_URL) || !env.AUTH_ANON_KEY) return { unavailable: true };
  let response: Response;
  try {
    response = await fetcher(`${env.AUTH_URL.replace(/\/+$/, "")}/auth/v1/user`, {
      headers: { apikey: env.AUTH_ANON_KEY, authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { unavailable: true };
  }
  if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404) {
    await response.body?.cancel();
    return { refused: true };
  }
  if (!response.ok) {
    await response.body?.cancel();
    return { unavailable: true };
  }
  let user: { id?: unknown; is_anonymous?: unknown };
  try {
    const text = await response.text();
    if (text.length > MAX_ANSWER_BYTES) return { unavailable: true };
    user = JSON.parse(text) as typeof user;
  } catch {
    return { unavailable: true };
  }
  // An answer that names no user isn't the project's: nobody is signed out by it.
  if (user === null || typeof user !== "object" || typeof user.id !== "string") return { unavailable: true };
  // An anonymous Supabase sign-in is not a waifucave account.
  if (!ACCOUNT_RE.test(user.id) || user.is_anonymous === true) return { refused: true };
  const session = await sessionIn(accessToken);
  return { account: user.id, ...(session === undefined ? {} : { session }) };
}

/** Which sign-in a token is of, from its own claims: the project just took the token, so they are its word. */
async function sessionIn(accessToken: string): Promise<string | undefined> {
  try {
    const id = (JSON.parse(new TextDecoder().decode(fromB64u(accessToken.split(".")[1]!))) as { session_id?: unknown } | null)?.session_id;
    if (typeof id !== "string" || !SESSION_ID_RE.test(id)) return undefined;
    return b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id))));
  } catch {
    return undefined;
  }
}
