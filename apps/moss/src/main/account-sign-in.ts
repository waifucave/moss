// The account card's "Sign in with Discord / Google": asks the engine to start the sign-in (`account.signIn`) and opens the
// page it answers in the person's own browser, an `https:` address only. Main passes the opener (a headless run's opens
// nothing; a test's records the address), so the window never sees the link.

import { saidWords } from "@waifucave/moss-plugin-sdk/ui/bridge";

export type AccountProvider = "discord" | "google";

export interface AccountSignInEngine {
  accountSignIn(provider: AccountProvider): Promise<{ url: string } | { ok: false; why: string }>;
}

const notSecure = (): string => saidWords("The sign-in page wasn't opened, because its address isn't a secure web address.");

/** A secure address, or one of a server on this computer, which has none. */
function opens(address: string): boolean {
  try {
    const u = new URL(address);
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
  } catch { return false; }
}

/** What goes on from a sign-in by the same press, as the window's buttons promise it (one press pays for one change). */
export interface SignInThen {
  /** The provider is reached with the person's account, which isn't signed in yet: that sign-in starts too. */
  account?: AccountProvider;
  /** What the key was given for: this choice is theirs once it is there. */
  pick?: { computer: string; id: string; value: string };
}

export interface SignInEngine extends AccountSignInEngine {
  signIn(pluginId: string, index: number, key?: string): Promise<{ state: string; authorizeUrl?: string } | { ok: false; why: string }>;
  settingsCall(method: string, params: Record<string, unknown>): Promise<{ ok: true; value: unknown } | { ok: false; why?: string }>;
}

/** One of a plugin's sign-ins: a browser's page opens from here, and what the press was for besides follows (`then`). */
export async function startSignIn(engine: SignInEngine, pluginId: string, index: number, key: string | undefined, then: SignInThen | undefined, open: (url: string) => void): Promise<{ state: string; picked?: boolean } | { ok: false; why: string }> {
  const r = await engine.signIn(pluginId, index, key);
  if ("ok" in r) return r;
  if (r.authorizeUrl !== undefined) {
    if (!opens(r.authorizeUrl)) return { ok: false, why: notSecure() };
    open(r.authorizeUrl);
    return { state: r.state };
  }
  if (then?.account !== undefined && r.state !== "signed-in") {
    const opened = await startAccountSignIn(engine, then.account, open);
    if (!opened.ok) return opened;
  }
  if (then?.pick !== undefined && r.state === "signed-in") return { state: r.state, picked: (await engine.settingsCall("settings.set", { ...then.pick })).ok };
  return { state: r.state };
}

/** What the page said goes on from a sign-in, in the shapes above alone. */
export function signInThen(raw: unknown): SignInThen | undefined {
  const t = (raw !== null && typeof raw === "object" ? raw : {}) as { account?: unknown; pick?: unknown };
  const pick = (t.pick !== null && typeof t.pick === "object" ? t.pick : {}) as { computer?: unknown; id?: unknown; value?: unknown };
  const text = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 300;
  if (t.account === "discord" || t.account === "google") return { account: t.account };
  return text(pick.computer) && text(pick.id) && text(pick.value) ? { pick: { computer: pick.computer, id: pick.id, value: pick.value } } : undefined;
}

export async function startAccountSignIn(engine: AccountSignInEngine, provider: AccountProvider, open: (url: string) => void): Promise<{ ok: true } | { ok: false; why: string }> {
  const r = await engine.accountSignIn(provider);
  if (!("url" in r)) return r;
  let secure = false;
  try { secure = new URL(r.url).protocol === "https:"; } catch { /* not an address at all */ }
  if (!secure) return { ok: false, why: notSecure() };
  open(r.url);
  return { ok: true };
}
