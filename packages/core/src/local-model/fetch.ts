// One of the model's files over the network, from the byte where the last try ended. The engine's own pinned https fetch (`plugin-host/pinned-fetch.ts`:
// public addresses only, no proxy from the environment), redirects followed by hand so every hop stays on https (a GitHub release redirects to another
// host), no time limit in all, only on silence: 1.2 GB on a slow line takes hours. What arrives is checked by the caller, as one whole.
import { httpsUrl, MAX_HOPS } from "../registry/indexes/client";
import type { PlatformFetch } from "../plugin-host/pinned-fetch";

const HEADERS_MS = 30_000;
const STALL_MS = 60_000;

/** What the server gives isn't the file that is asked for: another size, or a place in it that wasn't asked for. */
export class WrongFile extends Error { override readonly name = "WrongFile"; }

export interface FetchFrom {
  url: string;
  /** Its whole size, and how much of it is here already. */
  bytes: number;
  from: number;
  platform: PlatformFetch;
  signal: AbortSignal;
  /** Takes the next bytes, in order. The next are read once it is done. */
  take(chunk: Uint8Array): Promise<void>;
  /** The server gives it from the beginning only: what is here goes. */
  anew(): Promise<void>;
  limits?: { headersMs?: number; stallMs?: number };
}

export async function fetchFrom(o: FetchFrom): Promise<void> {
  const ctl = new AbortController();
  const stop = (): void => ctl.abort(o.signal.reason);
  if (o.signal.aborted) stop();
  o.signal.addEventListener("abort", stop, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const within = (ms: number): void => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(new Error(`nothing came for ${Math.round(ms / 1000)} s`)), ms); };
  const ended = new Promise<never>((_, no) => ctl.signal.addEventListener("abort", () => no(ctl.signal.reason), { once: true }));
  ended.catch(() => undefined);
  try {
    let at = httpsUrl(o.url), res: Response;
    for (let hop = 0; ; hop++) {
      within(o.limits?.headersMs ?? HEADERS_MS);
      res = await Promise.race([o.platform(at, { redirect: "manual", signal: ctl.signal, headers: { "accept-encoding": "identity", ...(o.from > 0 ? { range: `bytes=${o.from}-` } : {}) } }), ended]);
      if (res.status < 300 || res.status >= 400) break;
      const to = res.headers.get("location");
      await res.body?.cancel().catch(() => undefined);
      if (to === null || hop >= MAX_HOPS) throw new Error(`it answered ${res.status} and led nowhere`);
      at = httpsUrl(new URL(to, at).href);
    }
    // 416: there is nothing after what is here, so what is here isn't the beginning of it.
    const range = /^bytes (\d+)-\d+\/(\d+)$/.exec(res.headers.get("content-range") ?? "");
    const whole = res.status === 206 ? Number(range?.[2]) : Number(res.headers.get("content-length") ?? "NaN");
    if (res.status !== 200 && res.status !== 206) {
      await res.body?.cancel().catch(() => undefined);
      if (res.status === 416) throw new WrongFile("there is nothing after the part that is here");
      throw new Error(`it answered ${res.status}`);
    }
    if ((Number.isFinite(whole) && whole !== o.bytes) || (res.status === 206 && Number(range?.[1]) !== o.from)) {
      await res.body?.cancel().catch(() => undefined);
      throw new WrongFile(`it is ${whole} bytes, not ${o.bytes}`);
    }
    let got = o.from;
    if (res.status === 200 && got > 0) { await o.anew(); got = 0; }
    const reader = res.body?.getReader();
    if (reader === undefined) throw new Error("it sent nothing");
    try {
      for (;;) {
        within(o.limits?.stallMs ?? STALL_MS);
        const { done, value } = await Promise.race([reader.read(), ended]);
        if (done) break;
        got += value.byteLength;
        if (got > o.bytes) throw new WrongFile(`it is longer than ${o.bytes} bytes`);
        clearTimeout(timer);
        await o.take(value);
        if (ctl.signal.aborted) throw ctl.signal.reason;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    if (got < o.bytes) throw new Error(`the connection ended after ${got} of ${o.bytes} bytes`);
  } finally {
    clearTimeout(timer);
    o.signal.removeEventListener("abort", stop);
  }
}
