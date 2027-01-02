// The waifucave account's sign-in and sign-out, as the Account section drives them. A press asks the engine (`account.signIn`,
// through the app's door: main opens the engine's page in the person's browser, https only, and tells this page only that it
// opened); the card says "Finish signing in in your browser." until the account reads as signed in, the person presses a
// button again (the engine ends the earlier sign-in), the settings close, or the engine's own 10 minutes are over. A plugin's
// page is not told the engine's `account_changed`, so while a sign-in is pending the account is read again every 2 seconds.
import { saidWords } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState } from "react";
import { S } from "./strings";

export type AccountProvider = "discord" | "google";

/** How long the engine keeps a sign-in nobody finishes. */
export const ACCOUNT_SIGN_IN_WAIT_MS = 10 * 60_000;
/** How often the account is read again while a sign-in is pending. */
export const ACCOUNT_POLL_MS = 2_000;

export interface AccountControls {
  signedIn: boolean;
  /** Who is signed in (a name or an email), where the host knows it: said beside "Signed in". */
  who?: string;
  /** A sign-in was started and not finished: "Finish signing in in your browser." */
  waiting: boolean;
  /** A call is out: the buttons are off for that long and no longer. */
  busy: boolean;
  /** The engine's own sentence when it refused, or ours when it didn't answer. */
  note?: string;
  /** `key`: a provider's row (`<plugin>#<index>`) reached with the account, turned on by the same press. */
  onSignIn: (provider: AccountProvider, key?: string) => void;
  onSignOut: () => void;
}

/** A call's failure in words: the engine's or the app's own sentence, without the transport's prefix. */
export function sayOf(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const text = raw.replace(/^Error invoking remote method '[^']*':\s*/, "").replace(/^(?:[A-Za-z]*Error:\s*)+/, "").replace(/^[a-z]+\.[a-zA-Z.]+: /, "").replace(/\s+/g, " ").trim();
  if (text === "") return fallback;
  const said = saidWords(text);
  return said.length > 300 ? said.slice(0, 300).replace(/[\uD800-\uDBFF]$/, "") : said;
}

export interface AccountOptions {
  /** One call to the core; undefined while there is no core (nothing is offered). */
  call: ((method: string, params: unknown) => Promise<unknown>) | undefined;
  /** What `account.status` last said: undefined while unknown (nothing is offered). */
  signedIn: boolean | undefined;
  /** Reads Settings' account again (the status turned signed in, or signing out is done). */
  reload: () => void;
  /** A provider's row was turned on with the sign-in: the rows are read again. */
  onKey?: () => void;
  waitMs?: number;
  pollMs?: number;
}

export function useAccount(o: AccountOptions): AccountControls | undefined {
  // 0: no sign-in pending; else the number of presses, so a new press starts the time limit again.
  const [pending, setPending] = useState(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | undefined>(undefined);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const latest = useRef(o);
  latest.current = o;
  useEffect(() => {
    if (pending === 0) return;
    const limit = setTimeout(() => setPending(0), o.waitMs ?? ACCOUNT_SIGN_IN_WAIT_MS);
    const poll = setInterval(() => {
      const call = latest.current.call;
      if (call === undefined) return;
      void call("account.status", {}).then((s) => { if (live.current && (s as { signedIn?: unknown } | undefined)?.signedIn === true) latest.current.reload(); }, () => undefined);
    }, o.pollMs ?? ACCOUNT_POLL_MS);
    return () => { clearTimeout(limit); clearInterval(poll); };
  }, [pending, o.waitMs, o.pollMs]);
  useEffect(() => { if (o.signedIn === true) { setPending(0); setNote(undefined); } }, [o.signedIn]);
  if (o.call === undefined || o.signedIn === undefined) return undefined;
  const call = o.call;
  return {
    signedIn: o.signedIn,
    waiting: pending > 0,
    busy,
    ...(note !== undefined ? { note } : {}),
    onSignIn: (provider, key) => {
      setNote(undefined);
      setPending(0);
      setBusy(true);
      const at = key?.lastIndexOf("#") ?? -1;
      call("account.signIn", { provider, ...(key !== undefined ? { use: { id: key.slice(0, at), index: Number(key.slice(at + 1)) } } : {}) }).then(
        () => { if (live.current) { setPending((n) => n + 1); if (key !== undefined) latest.current.onKey?.(); } },
        (err: unknown) => { if (live.current) setNote(sayOf(err, S.accountSignInFailed)); },
      ).finally(() => { if (live.current) setBusy(false); });
    },
    onSignOut: () => {
      setNote(undefined);
      setBusy(true);
      call("account.signOut", {}).then(
        () => { if (live.current) o.reload(); },
        (err: unknown) => { if (live.current) setNote(sayOf(err, S.accountSignOutFailed)); },
      ).finally(() => { if (live.current) setBusy(false); });
    },
  };
}
