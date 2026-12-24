// A download from an outside host, inside a CI job or a build, tried again a bounded number of times when the host is briefly unwell: a 5xx or 429 (the
// server's `Retry-After` honoured, in seconds or as a date), or a connection that breaks, is refused or times out. Every other answer, a 404 among
// them, is returned at once: a retry must not hide a real fault. The rule and its limits are the engine's own (packages/core/src/ask-again.ts): four
// tries in all, no single wait over 30 s, and no more than 60 s of waits.
import { brokenConnection, MAX_WAITS_MS, retryDelayMs, TRIES, unwellStatus } from "../packages/core/src/ask-again";

export { retryDelayMs };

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

/** `fetch(url, init)`, tried again while the host is busy or the connection drops (above); the last answer or error is the result. */
export async function fetchWithRetry(url: string, init: RequestInit = {}, o: RetryOptions = {}): Promise<Response> {
  const get = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const tries = o.tries ?? TRIES;
  const maxWait = o.maxWaitMs ?? MAX_WAITS_MS;
  const now = o.now ?? Date.now;
  let waited = 0;
  for (let attempt = 1; ; attempt++) {
    let res: Response | undefined;
    let why: string;
    try {
      res = await get(url, o.timeoutMs !== undefined ? { ...init, signal: AbortSignal.timeout(o.timeoutMs) } : init);
      if (!unwellStatus(res.status)) return res;
      why = `HTTP ${res.status}`;
    } catch (e) {
      const code = brokenConnection(e);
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
