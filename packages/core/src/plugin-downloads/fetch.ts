// One archive's bytes, streamed to a temp file and hashed on the way. Over the engine's own pinned https fetch (the one
// the plugin installer and the agent adapters use: public addresses only, each name resolved once and connected to by
// the address checked, no environment proxy), following redirects by hand so every hop is checked the same way and
// stays on https (a GitHub release redirects to another host), within the plugin downloads' time limits. The body may
// not run past the size the manifest pins, nor end short of it; the caller compares the hash before unpacking anything. A server that is briefly
// unwell, or a connection that breaks, is asked again (`ask-again.ts`) from where the last try ended, all within the same time.
import { createHash, type Hash } from "node:crypto";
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
    const so: SoFar = { got: 0, hash: createHash("sha256") };
    return await askAgain(() => once(url, o, l, platform, file, until, so), { ...o.again, until, ...(o.signal !== undefined ? { signal: o.signal } : {}) });
  } finally {
    await file.close().catch(() => undefined);
  }
}

/** What the tries before brought: it is in the file, and hashed. */
interface SoFar { got: number; hash: Hash }

async function once(url: string, o: StreamOptions, l: Required<FetchLimits>, platform: PlatformFetch, file: FileHandle, until: number, so: SoFar): Promise<{ sha256: string }> {
  // All of it came, and the connection broke before its end was said.
  if (so.got === o.size) return { sha256: so.hash.digest("hex") };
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
  const afresh = async (): Promise<void> => {
    await file.truncate(0);
    so.got = 0;
    so.hash = createHash("sha256");
    o.progress?.(0);
  };
  try {
    let at = httpsUrl(url);
    let res: Response | undefined;
    for (let hop = 0; ; hop++) {
      arm(l.headersMs, `it sent no answer within ${Math.round(l.headersMs / 1000)} s`);
      // `identity`: the bytes as the pin counts them, never a compressed body whose length differs.
      res = await platform(at, { redirect: "manual", signal: ctl.signal, headers: { "accept-encoding": "identity", ...(so.got > 0 ? { range: `bytes=${so.got}-` } : {}) } });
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
      // The part asked for isn't there (the server's file is another one now): the next try takes the file from its beginning.
      if (so.got > 0 && res.status === 416) {
        await afresh();
        throw new BrieflyUnwell("it doesn't have the part that is missing");
      }
      throw unwellStatus(res.status) ? new BrieflyUnwell(`it answered ${res.status}`, res.headers.get("retry-after")) : new Error(`it answered ${res.status}`);
    }
    // Only the very part that is missing goes on; any other answer is the file from its beginning.
    if (so.got > 0 && !(res.status === 206 && res.headers.get("content-range") === `bytes ${so.got}-${o.size - 1}/${o.size}`)) {
      await afresh();
      if (res.status === 206) { await res.body?.cancel().catch(() => undefined); throw new BrieflyUnwell("it sent another part than the one asked for"); }
    }
    const from = so.got, length = Number(res.headers.get("content-length") ?? "NaN"), declared = Number.isFinite(length) ? from + length : length;
    if (Number.isFinite(declared) && declared !== o.size) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`it is ${declared} bytes, not the ${o.size} its manifest pins`);
    }
    const reader = res.body?.getReader();
    if (reader === undefined) throw new Error(`it is 0 bytes, not the ${o.size} its manifest pins`);
    const stalled = new Promise<never>((_, reject) => ctl.signal.addEventListener("abort", () => reject(reason(undefined)), { once: true }));
    stalled.catch(() => undefined);
    try {
      for (;;) {
        arm(l.stallMs, `it sent nothing for ${Math.round(l.stallMs / 1000)} s`);
        const { done, value } = await Promise.race([reader.read(), stalled]);
        if (done) break;
        const at = so.got;
        if (at + value.byteLength > o.size) throw new Error(`it is longer than the ${o.size} bytes its manifest pins`);
        let off = 0;
        while (off < value.byteLength) off += (await file.write(value, off, value.byteLength - off, at + off)).bytesWritten;
        so.hash.update(value);
        so.got = at + value.byteLength;
        o.progress?.(so.got);
      }
    } catch (err) {
      await reader.cancel().catch(() => undefined);
      throw err;
    }
    if (so.got !== o.size) {
      const short = `it ended after ${so.got} bytes, short of the ${o.size} its manifest pins`;
      // Its own answer said the whole size: the connection broke off. An answer that never said so is simply another file.
      throw declared === o.size ? new BrieflyUnwell(short) : new Error(short);
    }
    return { sha256: so.hash.digest("hex") };
  } catch (err) {
    const why = reason(err);
    throw why === err && brokenConnection(err) !== undefined ? new BrieflyUnwell(why.message, null, { cause: err }) : why;
  } finally {
    clearTimeout(total);
    if (phase !== undefined) clearTimeout(phase);
    o.signal?.removeEventListener("abort", onAbort);
  }
}
