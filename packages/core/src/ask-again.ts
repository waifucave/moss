// A download whose server is briefly unwell is asked again: the one rule for everything the engine downloads (adapters, plugins, indexes, a plugin's
// own archives, the headless browser) and for the repo's scripts (scripts/fetch-retry.ts).
//
// * Asked again: a 5xx, a 429, a connection that breaks, is refused or times out. Four times in all, after 2, 4 and 8 s or what the server's
//   `Retry-After` asks (30 s at most each), never more than 60 s of waits, and never past the download's own time limit.
// * Not asked again: a 404 or any other clear no, a place it may not reach, and content that isn't what was pinned (its size, its fingerprint). Those
//   are errors of another kind: only what throws `BrieflyUnwell` is tried again, and a fingerprint is checked after all of this, once.

/** The server, or the way to it, is unwell for now: the only failure that is asked again. */
export class BrieflyUnwell extends Error {
  override readonly name = "BrieflyUnwell";
  /** `retryAfter`: the answer's own `Retry-After`, when it had one. */
  constructor(message: string, readonly retryAfter: string | null = null, options?: ErrorOptions) { super(message, options); }
}

/** An answer that says the server is unwell for now, never that the thing isn't there. */
export const unwellStatus = (status: number): boolean => status === 429 || (status >= 500 && status <= 599);

/** The connection's own errors (Node's codes and Bun's names). A name that doesn't resolve is a clear no; one that couldn't be asked for isn't. */
const BROKEN: ReadonlySet<string> = new Set([
  "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "ETIMEDOUT", "ETIMEOUT", "EPIPE", "EHOSTUNREACH", "ENETUNREACH", "ENETDOWN", "EAI_AGAIN", "UND_ERR_SOCKET",
  "ConnectionClosed", "ConnectionRefused", "ConnectionReset", "FailedToOpenSocket", "Timeout", "TimeoutError",
]);

/** The name of what broke, when an error is the connection's; undefined for any other error. */
export function brokenConnection(err: unknown): string | undefined {
  const e = err as { code?: unknown; name?: unknown } | null;
  for (const k of [e?.code, e?.name]) if (typeof k === "string" && BROKEN.has(k.replace(/^DNS_/, ""))) return k;
  return undefined;
}

/** Tries in all, the first included; the most one wait and all of them may take. */
export const TRIES = 4;
export const MAX_ONE_WAIT_MS = 30_000;
export const MAX_WAITS_MS = 60_000;

/** The wait before try `attempt + 1`: the server's `Retry-After` (seconds or a date) when it sends one, else 2, 4, 8 s; never more than 30 s. Pure. */
export function retryDelayMs(header: string | null, attempt: number, now: number = Date.now()): number {
  let ms = 2000 * 2 ** (attempt - 1);
  if (header !== null && header.trim() !== "") {
    const secs = Number(header);
    const at = Date.parse(header);
    if (Number.isFinite(secs) && secs >= 0) ms = secs * 1000;
    else if (Number.isFinite(at)) ms = Math.max(0, at - now);
  }
  return Math.min(ms, MAX_ONE_WAIT_MS);
}

export interface AskAgainOptions {
  tries?: number;
  maxWaitMs?: number;
  /** The whole download's own end, all tries and waits included. */
  until?: number;
  signal?: AbortSignal;
  /** A real wait by default; tests pass their own. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** One line for each time it is asked again: why, and after how long. */
  log?: (line: string) => void;
}

/** `ask`, and again while it throws `BrieflyUnwell`, within the limits above; then its last error, which says how often it was asked. */
export async function askAgain<T>(ask: () => Promise<T>, o: AskAgainOptions = {}): Promise<T> {
  const now = o.now ?? Date.now;
  const tries = o.tries ?? TRIES;
  let waited = 0;
  for (let attempt = 1; ; attempt++) {
    try {
      return await ask();
    } catch (err) {
      if (!(err instanceof BrieflyUnwell)) throw err;
      const wait = retryDelayMs(err.retryAfter, attempt, now());
      const over = attempt >= tries || waited + wait > (o.maxWaitMs ?? MAX_WAITS_MS) || now() + wait >= (o.until ?? Infinity) || o.signal?.aborted === true;
      if (over) throw attempt === 1 ? err : new BrieflyUnwell(`${err.message}, asked ${attempt} times`, err.retryAfter, { cause: err });
      o.log?.(`${err.message} (try ${attempt} of ${tries}); asking again in ${Math.round(wait / 1000)} s`);
      waited += wait;
      await pause(wait, o);
    }
  }
}

/** The wait between two tries; a download that is cancelled meanwhile ends at once. */
async function pause(ms: number, o: AskAgainOptions): Promise<void> {
  const { signal } = o;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;
  try {
    await Promise.race([
      o.sleep !== undefined ? o.sleep(ms) : new Promise<void>((done) => { timer = setTimeout(done, ms); }),
      ...(signal === undefined ? [] : [new Promise<never>((_, reject) => {
        stop = () => reject(new Error("it was cancelled"));
        if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true });
      })]),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (stop !== undefined) signal?.removeEventListener("abort", stop);
  }
}
