// The engine's three tokens at boot (harness: the user's terminal, admin, remote: a paired phone) are read from, or made in, the
// secrets file. When that file's key can't be reached (a keyring that is locked and that nothing in this session can unlock, over a
// file already sealed under its key, or a home whose old logins may still sit in it) the read says `locked`. That is no reason
// for the engine not to start: it starts, says so, and asks again, backed off, until the store answers, then stops asking.
//
//   * Only `locked` is waited for. Anything else (a damaged file, a wrong key) still ends the boot, as before.
//   * While waiting, the `app` role works (its token is this run's, `run/app.token`, never in the store); the `cli` and
//     `remote` roles do not, and a saved login a provider needs says it is locked. Nothing is made in place of a token that may
//     still be in the keyring (the store refuses; `file-backend.ts`).
//   * The poll: the first ask after `firstMs`, each next one twice as long up to `maxMs`, so a locked computer costs one timer
//     wake-up every five minutes in the end and none once the tokens were read. No secret, key or key path is ever in a line.
import { ContractError } from "../contracts/common";
import type { TokenAuthority } from "../auth/tokens";
import { asRecheck } from "./keyring-ask";

export type BootTokens = { harness: string; admin: string; remote: string };

/** What the person is told while the tokens wait: plain, and the one thing to do. */
export const TOKENS_WAITING_SENTENCE = "MOSS's saved logins and its terminal and phone pairing tokens are locked in this environment's keyring, and nothing in this session can unlock it: the app and what needs no saved login keep working. Unlock the keyring once (sign in at the desktop) and MOSS picks them up on its own.";

export interface TokenWait {
  /** The tokens: empty strings until they are read (the object is filled in place, so a holder of it sees them arrive). */
  readonly tokens: BootTokens;
  /** The items made by the read that succeeded (`ensureTokensReporting`'s `minted`). */
  readonly minted: string[];
  /** The tokens have not been read yet. */
  waiting(): boolean;
  /** Tell the person while waiting (`say` once the engine has a way to), and once more when the wait ends (`ended`). */
  attach(o: { say: (text: string) => void; ended?: () => void }): void;
  /** Stop asking (the engine is stopping). */
  stop(): void;
}

export interface TokenWaitOptions {
  log: (line: string) => void;
  /** First and longest wait between two asks (tests shorten them). */
  firstMs?: number;
  maxMs?: number;
  /** Linux: the longest the first read may hold the boot up. A read still waiting then (a keyring that never answers) is left to finish on its own,
   *  and the engine starts as it does for a locked one. Unset: the boot waits for the read, as before. */
  startLimitMs?: number;
}

export async function ensureTokensOrWait(authority: TokenAuthority, o: TokenWaitOptions): Promise<TokenWait> {
  const tokens: BootTokens = { harness: "", admin: "", remote: "" };
  const minted: string[] = [];
  let waiting = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attached: { say: (text: string) => void; ended?: () => void } | undefined;
  const first = o.firstMs ?? 15_000, max = o.maxMs ?? 300_000;
  const take = (r: { tokens: BootTokens; minted: string[] }) => { Object.assign(tokens, r.tokens); minted.push(...r.minted); };
  const locked = (e: unknown): e is ContractError => e instanceof ContractError && e.code === "locked";
  const LATE = Symbol("late");
  // The boot read and the later asks are re-checks: they read the keyring's state and never ask it to unlock (`keyring-ask.ts`). The first USE that needs
  // a key (a saved login, a pairing) is what asks, off the boot.
  const firstRead = asRecheck(() => authority.ensureTokensReporting());
  let limit: ReturnType<typeof setTimeout> | undefined;
  try {
    take(o.startLimitMs === undefined ? await firstRead : await Promise.race([
      firstRead,
      new Promise<never>((_, reject) => { limit = setTimeout(() => reject(LATE), o.startLimitMs); limit.unref?.(); }),
    ]));
  } catch (e) {
    if (e === LATE) {
      waiting = true;
      o.log(`[secrets] the engine starts without its tokens: the keyring did not answer in time. ${TOKENS_WAITING_SENTENCE}`);
      // The read is not abandoned: if it ends well after all, its tokens are taken as a later ask's would be.
      firstRead.then((r) => {
        if (!waiting || stopped) return;
        take(r);
        waiting = false;
        o.log("[secrets] the keyring answered: the engine's tokens are read");
        attached?.ended?.();
      }, () => undefined);
    } else {
      if (!locked(e)) throw e;
      waiting = true;
      o.log(`[secrets] the engine starts without its tokens: ${e.message}. ${TOKENS_WAITING_SENTENCE}`);
    }
  } finally { if (limit !== undefined) clearTimeout(limit); }
  const ask = (delay: number): void => {
    if (stopped || !waiting) return;
    timer = setTimeout(() => {
      void asRecheck(() => authority.ensureTokensReporting()).then((r) => {
        if (!waiting) return;
        take(r);
        waiting = false;
        o.log("[secrets] the keyring answered: the engine's tokens are read");
        attached?.ended?.();
      }, (e: unknown) => {
        if (!locked(e)) o.log(`[secrets] asking for the tokens again failed (${e instanceof Error ? e.name : "error"}); trying again`);
        ask(Math.min(delay * 2, max));
      });
    }, delay);
    timer.unref?.();
  };
  ask(first);
  return {
    tokens, minted, waiting: () => waiting,
    attach(a) { attached = a; if (waiting) a.say(TOKENS_WAITING_SENTENCE); },
    stop() { stopped = true; if (timer !== undefined) clearTimeout(timer); },
  };
}
