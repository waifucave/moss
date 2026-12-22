// A download from an outside host, inside a CI job, tried again a bounded number of times when the host says it is busy or the
// connection drops: HTTP 429 or 503 (the server's `Retry-After` honoured, in seconds or as a date), or a reset, refused, timed-out or
// unresolved connection. Every other answer, a 404 or a 500 among them, is returned at once: a retry must not hide a real fault.
// The same rule as the headless browser's installer (packages/core/src/browser/headless/install.ts), for the repo's scripts: four tries
// in all, no single wait over 30 s, and no more than 60 s of waits.

export const RETRY_STATUSES: ReadonlySet<number> = new Set([429, 503]);

/** The connection errors that are the network's for a moment (Node's codes and Bun's names), never the request's. */
export const RETRY_ERRORS: ReadonlySet<string> = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "EPIPE", "ConnectionClosed", "ConnectionRefused", "FailedToOpenSocket", "TimeoutError"]);

export interface RetryOptions {
  /** Tries in all, the first included (default 4). */
  tries?: number;
  /** The most all the waits may take together (default 60 s). */
  maxWaitMs?: number;
  /** A fresh `AbortSignal.timeout` for each try, in ms (a signal shared by the tries would stay aborted after the first timeout). */
  timeoutMs?: number;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  /** One line per retry: what was answered and how long the wait is. */
  log?: (line: string) => void;
  now?: () => number;
}

const MAX_ONE_WAIT_MS = 30_000;

/** The wait before try `attempt + 1`: the server's `Retry-After` when it sends one, else 2 s, 4 s, 8 s; never more than 30 s. Pure. */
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

function transientError(e: unknown): string | undefined {
  const err = e as { code?: unknown; name?: unknown };
  for (const k of [err?.code, err?.name]) if (typeof k === "string" && RETRY_ERRORS.has(k)) return k;
  return undefined;
}

/** `fetch(url, init)`, tried again while the host is busy or the connection drops (above); the last answer or error is the result. */
export async function fetchWithRetry(url: string, init: RequestInit = {}, o: RetryOptions = {}): Promise<Response> {
  const get = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const tries = o.tries ?? 4;
  const maxWait = o.maxWaitMs ?? 60_000;
  const now = o.now ?? Date.now;
  let waited = 0;
  for (let attempt = 1; ; attempt++) {
    let res: Response | undefined;
    let why: string;
    try {
      res = await get(url, o.timeoutMs !== undefined ? { ...init, signal: AbortSignal.timeout(o.timeoutMs) } : init);
      if (!RETRY_STATUSES.has(res.status)) return res;
      why = `HTTP ${res.status}`;
    } catch (e) {
      const code = transientError(e);
      if (code === undefined || attempt >= tries) throw e;
      why = code;
      const wait = retryDelayMs(null, attempt, now());
      if (waited + wait > maxWait) throw e;
      o.log?.(`${url}: ${why} (try ${attempt} of ${tries}); trying again in ${Math.round(wait / 1000)} s`);
      waited += wait;
      await sleep(wait);
      continue;
    }
    if (attempt >= tries) return res;
    const wait = retryDelayMs(res.headers.get("retry-after"), attempt, now());
    if (waited + wait > maxWait) return res;
    await res.body?.cancel().catch(() => undefined);
    o.log?.(`${url}: ${why} (try ${attempt} of ${tries}); trying again in ${Math.round(wait / 1000)} s`);
    waited += wait;
    await sleep(wait);
  }
}
