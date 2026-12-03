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

export type BootTokens = { harness: string; admin: string; remote: string };

/** What the person is told while the tokens wait: plain, and the one thing to do. */
export const TOKENS_WAITING_SENTENCE = "MOSS's saved logins and its terminal and phone pairing tokens are locked in this computer's keyring, and nothing in this session can unlock it: the app and what needs no saved login keep working. Unlock the keyring once (sign in at the desktop) and MOSS picks them up on its own.";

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
  try {
    take(await authority.ensureTokensReporting());
  } catch (e) {
    if (!locked(e)) throw e;
    waiting = true;
    o.log(`[secrets] the engine starts without its tokens: ${e.message}. ${TOKENS_WAITING_SENTENCE}`);
  }
  const ask = (delay: number): void => {
    if (stopped || !waiting) return;
    timer = setTimeout(() => {
      void authority.ensureTokensReporting().then((r) => {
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
