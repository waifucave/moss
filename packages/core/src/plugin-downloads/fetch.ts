// One archive's bytes, streamed to a temp file and hashed on the way. Over the engine's own pinned https fetch (the one
// the plugin installer and the agent adapters use: public addresses only, each name resolved once and connected to by
// the address checked, no environment proxy), following redirects by hand so every hop is checked the same way and
// stays on https (a GitHub release redirects to another host), within the plugin downloads' time limits. The body may
// not run past the size the manifest pins, nor end short of it; the caller compares the hash before unpacking anything. A server that is briefly
// unwell is asked again (`ask-again.ts`), from the first byte, all within the same time.
import { createHash } from "node:crypto";
import { askAgain, BrieflyUnwell, brokenConnection, unwellStatus, type AskAgainOptions } from "../ask-again";
import { open, type FileHandle } from "node:fs/promises";
import { DOWNLOAD_LIMITS, MAX_HOPS, httpsUrl, type FetchLimits } from "../registry/indexes/client";
import { pinnedFetch, type PlatformFetch } from "../plugin-host/pinned-fetch";

export interface StreamOptions {
  /** The exact size the manifest pins. */
  size: number;
  /** The temp file written (created, never opened over). */
  dest: string;
  /** The pinned fetch by default; tests pass their own seam. */
  platform?: PlatformFetch;
  limits?: FetchLimits;
  signal?: AbortSignal;
  /** Bytes so far, as they arrive. */
  progress?: (got: number) => void;
  again?: Pick<AskAgainOptions, "sleep" | "log">;
}

/** Fetches `url` into `dest`, giving the SHA-256 (hex) of exactly `size` bytes, or throws with why in a few words. */
export async function streamDownload(url: string, o: StreamOptions): Promise<{ sha256: string }> {
  const l: Required<FetchLimits> = { ...DOWNLOAD_LIMITS, ...o.limits };
  const platform = o.platform ?? pinnedFetch();
  // The temp file first: a refused open (no room, no access) leaves no timer and no listener behind.
  const file = await open(o.dest, "wx", 0o600);
  const until = Date.now() + l.totalMs;
  try {
    let tried = false;
    return await askAgain(async () => {
      // Nothing of a try that broke off stays.
      if (tried) { await file.truncate(0); o.progress?.(0); }
      tried = true;
      return await once(url, o, l, platform, file, until);
    }, { ...o.again, until, ...(o.signal !== undefined ? { signal: o.signal } : {}) });
  } finally {
    await file.close().catch(() => undefined);
  }
}

async function once(url: string, o: StreamOptions, l: Required<FetchLimits>, platform: PlatformFetch, file: FileHandle, until: number): Promise<{ sha256: string }> {
  const ctl = new AbortController();
  const fail = (why: string) => ctl.abort(new Error(why));
  const total = setTimeout(() => fail(`it took longer than ${Math.round(l.totalMs / 1000)} s`), Math.max(0, until - Date.now()));
  const onAbort = () => fail("it was cancelled");
  if (o.signal?.aborted === true) onAbort();
  o.signal?.addEventListener("abort", onAbort, { once: true });
  let phase: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number, why: string) => {
    if (phase !== undefined) clearTimeout(phase);
    phase = setTimeout(() => ctl.abort(new BrieflyUnwell(why)), ms);
  };
  const reason = (err: unknown): Error => (ctl.signal.aborted && ctl.signal.reason instanceof Error ? ctl.signal.reason : err instanceof Error ? err : new Error(String(err)));
  try {
    let at = httpsUrl(url);
    let res: Response | undefined;
    for (let hop = 0; ; hop++) {
      arm(l.headersMs, `it sent no answer within ${Math.round(l.headersMs / 1000)} s`);
      // `identity`: the bytes as the pin counts them, never a compressed body whose length differs.
      res = await platform(at, { redirect: "manual", signal: ctl.signal, headers: { "accept-encoding": "identity" } });
      if (res.status < 300 || res.status >= 400) break;
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => undefined);
      if (location === null) throw new Error(`it answered ${res.status} with nowhere to go`);
      if (hop + 1 > MAX_HOPS) throw new Error(`it redirected more than ${MAX_HOPS} times`);
      let next: URL;
      try {
        next = new URL(location, at);
      } catch {
        throw new Error("it redirected to something that isn't a URL");
      }
      if (next.protocol !== "https:") throw new Error("it redirected off https");
      at = httpsUrl(next.href);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw unwellStatus(res.status) ? new BrieflyUnwell(`it answered ${res.status}`, res.headers.get("retry-after")) : new Error(`it answered ${res.status}`);
    }
    const declared = Number(res.headers.get("content-length") ?? "NaN");
    if (Number.isFinite(declared) && declared !== o.size) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`it is ${declared} bytes, not the ${o.size} its manifest pins`);
    }
    const reader = res.body?.getReader();
    if (reader === undefined) throw new Error(`it is 0 bytes, not the ${o.size} its manifest pins`);
    const stalled = new Promise<never>((_, reject) => ctl.signal.addEventListener("abort", () => reject(reason(undefined)), { once: true }));
    stalled.catch(() => undefined);
    const hash = createHash("sha256");
    let got = 0;
    try {
      for (;;) {
        arm(l.stallMs, `it sent nothing for ${Math.round(l.stallMs / 1000)} s`);
        const { done, value } = await Promise.race([reader.read(), stalled]);
        if (done) break;
        const at = got;
        got += value.byteLength;
        if (got > o.size) throw new Error(`it is longer than the ${o.size} bytes its manifest pins`);
        hash.update(value);
        let off = 0;
        while (off < value.byteLength) off += (await file.write(value, off, value.byteLength - off, at + off)).bytesWritten;
        o.progress?.(got);
      }
    } catch (err) {
      await reader.cancel().catch(() => undefined);
      throw err;
    }
    if (got !== o.size) {
      const short = `it ended after ${got} bytes, short of the ${o.size} its manifest pins`;
      // Its own answer said the whole size: the connection broke off. An answer that never said so is simply another file.
      throw declared === o.size ? new BrieflyUnwell(short) : new Error(short);
    }
    return { sha256: hash.digest("hex") };
  } catch (err) {
    const why = reason(err);
    throw why === err && brokenConnection(err) !== undefined ? new BrieflyUnwell(why.message, null, { cause: err }) : why;
  } finally {
    clearTimeout(total);
    if (phase !== undefined) clearTimeout(phase);
    o.signal?.removeEventListener("abort", onAbort);
  }
}
