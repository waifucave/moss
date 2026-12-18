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

/** Why `path` can't name a module of a download for `downloads.import`, or null: a relative `/`-separated path with no
 *  `..`, `.` or empty part, no `\`, `?`, `#` or `:` (so no scheme), ending in `.js` or `.mjs`. */
export function downloadModulePathProblem(path: unknown): string | null {
  if (typeof path !== "string" || path === "" || path.length > 1024) return "it isn't a path";
  if (path.startsWith("/")) return "it is absolute";
  // eslint-disable-next-line no-control-regex
  if (/[\\?#:\u0000-\u001f\u007f%]/.test(path)) return "it holds a character a module's path in a download doesn't (\\ ? # : % or a control character)";
  if (path.split("/").some((p) => p === "" || p === "." || p === "..")) return "it has an empty, . or .. part";
  if (!/\.m?js$/.test(path)) return "it isn't a .js or .mjs file";
  return null;
}

/** The URL `downloads.import` loads: the layer's own origin, the download's `base`, then `path`, checked to stay under
 *  that origin and base. Throws with why. */
export function downloadModuleUrl(origin: string, base: string, path: string): string {
  const problem = downloadModulePathProblem(path);
  if (problem !== null) throw Object.assign(new Error(`${JSON.stringify(String(path).slice(0, 200))} isn't a module of the download: ${problem}`), { code: "invalid" });
  if (!/^\/_x\/[^/]+\/[^/]+\/$/.test(base)) throw Object.assign(new Error(`the download's base ${JSON.stringify(base)} isn't one MOSS serves`), { code: "invalid" });
  const prefix = `${origin}${base}`;
  const url = new URL(path, prefix);
  // Judged by the whole URL (an app scheme's `origin` reads "null" to a parser that doesn't know it as standard): it must be
  // exactly the origin, the base and the path, with nothing resolved away.
  if (!url.href.startsWith(prefix) || url.href !== `${prefix}${path}`) {
    throw Object.assign(new Error(`${JSON.stringify(path.slice(0, 200))} leads out of the download`), { code: "invalid" });
  }
  return url.href;
}

/** What `downloads.import`'s `{ frame }` takes, read structurally (the SDK's tests have no DOM). */
interface FrameLike {
  ownerDocument?: unknown;
  getAttribute?(name: string): string | null;
  contentWindow?: { origin?: string } | null;
  contentDocument?: { URL?: string; createElement(tag: string): ScriptLike; head?: { appendChild(n: unknown): unknown } | null; documentElement?: { appendChild(n: unknown): unknown } | null } | null;
}
interface ScriptLike { type: string; src: string; addEventListener(type: "load" | "error", fn: () => void, o?: { once?: boolean }): void }

/** Why `frame` can't run a download's module for the component, or null: it must be an iframe of the component's own
 *  document (`ownDocument`), with no `src` or `srcdoc`, still about:blank, on the component's own origin. */
export function downloadFrameProblem(frame: unknown, ownDocument: unknown, origin: string): string | null {
  const f = frame as FrameLike | null;
  if (f === null || typeof f !== "object" || typeof f.getAttribute !== "function") return "it isn't a frame";
  if (f.ownerDocument !== ownDocument) return "it isn't a frame of this part's own document";
  if (f.getAttribute("src") !== null || f.getAttribute("srcdoc") !== null) return "it has a src or srcdoc";
  const doc = f.contentDocument;
  if (doc === null || doc === undefined || f.contentWindow === null || f.contentWindow === undefined) return "it has no document yet (add it to the page first)";
  if (doc.URL !== "about:blank") return "its document isn't about:blank";
  if (f.contentWindow.origin !== origin) return "it isn't on this part's own origin";
  return null;
}

/** Runs the module at `url` in `frame` as a module script, resolving on its `load` and rejecting on its `error`. */
function runInFrame(frame: FrameLike, url: string): Promise<void> {
  const doc = frame.contentDocument!;
  return new Promise<void>((resolve, reject) => {
    const script = doc.createElement("script");
    script.type = "module";
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener("error", () => reject(Object.assign(new Error(`the module ${url} didn't load in the frame`), { code: "failed" })), { once: true });
    script.src = url;
    const at = doc.head ?? doc.documentElement;
    if (at === null || at === undefined) return reject(Object.assign(new Error("the frame's document has nowhere to add a script"), { code: "invalid" }));
    at.appendChild(script);
  });
}

/** `downloads.import` for a component: waits for the download as `fetchUntilReady` does, then imports the module at `path`
 *  under its `base` on the layer's own origin, in the component's realm (`load`, the page's own dynamic import, which the
 *  layer's CSP lets reach its own origin), or with `{ frame }` as a module script in that child frame. */
export async function importFromDownload(
  call: (path: "downloads.fetch" | "downloads.status", args: readonly unknown[]) => Promise<unknown>,
  name: string,
  path: string,
  o: { origin: string; document?: unknown; load: (url: string) => Promise<Record<string, unknown>>; frame?: unknown; pollMs?: number; sleep?: (ms: number) => Promise<void> },
): Promise<Record<string, unknown> | undefined> {
  // The path and the frame first: a bad one is refused before anything is fetched.
  const problem = downloadModulePathProblem(path);
  if (problem !== null) throw Object.assign(new Error(`${JSON.stringify(String(path).slice(0, 200))} isn't a module of the download: ${problem}`), { code: "invalid" });
  if (o.frame !== undefined) {
    const why = downloadFrameProblem(o.frame, o.document, o.origin);
    if (why !== null) throw Object.assign(new Error(`downloads.import can't run ${path} in that frame: ${why}`), { code: "invalid" });
  }
  const { base } = await fetchUntilReady(call, name, o);
  const url = downloadModuleUrl(o.origin, base, path);
  if (o.frame === undefined) return o.load(url);
  // Checked again after the wait: the page may have changed the frame meanwhile.
  const why = downloadFrameProblem(o.frame, o.document, o.origin);
  if (why !== null) throw Object.assign(new Error(`downloads.import can't run ${path} in that frame: ${why}`), { code: "invalid" });
  await runInFrame(o.frame as FrameLike, url);
  return undefined;
}
