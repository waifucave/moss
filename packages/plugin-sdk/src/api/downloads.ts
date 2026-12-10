// The component side of `downloads.fetch`: a page's call crosses one layer call, which the app gives up on after a while
// (30 s) though the engine's fetch carries on. So a page's `fetch` resolves only when the download is ready, and rejects
// only when it has failed: when the call itself gives up, it asks `downloads.status` until the download is `ready` or
// `failed`. A host half's call has no such limit and needs none of this.
import type { DownloadStatus } from "./plugin-api";

/** How often a page asks where a download stands once its fetch call gave up (well within a layer's call rate). */
export const DOWNLOAD_POLL_MS = 500;

/** `downloads.fetch` for a component: `call` is the layer's own call of a plugin-API path. */
export async function fetchUntilReady(
  call: (path: "downloads.fetch" | "downloads.status", args: readonly unknown[]) => Promise<unknown>,
  name: string,
  o: { pollMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ base: string }> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let first: unknown;
  try {
    return (await call("downloads.fetch", [name])) as { base: string };
  } catch (err) {
    first = err;
  }
  // The call ended without an answer it can trust: where the download stands says whether it is still going.
  for (;;) {
    let s: DownloadStatus;
    try {
      s = (await call("downloads.status", [name])) as DownloadStatus;
    } catch {
      throw first;
    }
    if (s.state === "ready" && s.base !== undefined) return { base: s.base };
    if (s.state === "failed") throw Object.assign(new Error(s.error ?? `${name} couldn't be downloaded`), { code: "failed" });
    if (s.state === "absent") throw first;
    await sleep(o.pollMs ?? DOWNLOAD_POLL_MS);
  }
}

/** The most `downloads.read` answers in one file. */
export const DOWNLOAD_READ_MAX_BYTES = 4 * 1024 * 1024;
