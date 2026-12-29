// The account card's "Sign in with Discord / Google": asks the engine to start the sign-in (`account.signIn`) and opens the
// page it answers in the person's own browser, an `https:` address only. Main passes the opener (a headless run's opens
// nothing; a test's records the address), so the window never sees the link.

import { saidWords } from "@waifucave/moss-plugin-sdk/ui/bridge";

export type AccountProvider = "discord" | "google";

export interface AccountSignInEngine {
  accountSignIn(provider: AccountProvider): Promise<{ url: string } | { ok: false; why: string }>;
}

export async function startAccountSignIn(engine: AccountSignInEngine, provider: AccountProvider, open: (url: string) => void): Promise<{ ok: true } | { ok: false; why: string }> {
  const r = await engine.accountSignIn(provider);
  if (!("url" in r)) return r;
  let secure = false;
  try { secure = new URL(r.url).protocol === "https:"; } catch { /* not an address at all */ }
  if (!secure) return { ok: false, why: saidWords("The sign-in page wasn't opened, because its address isn't a secure web address.") };
  open(r.url);
  return { ok: true };
}
