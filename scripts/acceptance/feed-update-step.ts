// The upgrade pair's feed rows (scripts/try/run.sh --upgrade-from, through run.ts --feed): the OLD test twin finds the NEW one on
// the try's own feed, downloads and checks it, and installs it as it quits, through the real updater (electron-updater, then
// Squirrel.Mac's ShipIt, which replaces the bundle in place). The feed is a folder the try made (scripts/try/feed-make.ts: the new
// twin's zip and its update file under both channel names, signed with the try's own key) and this file serves from 127.0.0.1; the
// old twin takes it through its feed seam (packages/app-release/src/test-feed.ts), which only a test-marked build carries.
//
// What the rows prove: find, download, check (the update file's signature under the try's key, the zip's SHA-512, Squirrel's code
// signature check of the new app against the running one's), replace on quit, and then the try starts the new app by its path on
// the old twin's home (the upgrade rows that follow). What they do NOT prove: the app reopening by itself after an update
// (Squirrel reopens through Launch Services, without the try's temp home and test switches, so the seam installs on quit and
// never asks it to). Kept apart from run.ts (which starts a run when loaded) so the verdicts are unit-tested.
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { ENGINE_NAME } from "../release/lib";
import { FEED_SEAM_STRINGS } from "../test-build";

export const FEED_FIND_STEP = "update: the old twin finds the new build on its feed (the try's own, on 127.0.0.1): it reads the update file and its signature";
export const FEED_DOWNLOAD_STEP = "update: the old twin downloads the new build and checks it (the update file's signature under the try's key, the zip's SHA-512), with nothing shown on screen";
export const FEED_INSTALL_STEP = "update: the old twin installs the new build as it quits (the updater replaces the bundle in place, its own job and folder only), and the try starts it by its path as the new build: its code is the new twin's byte for byte";
export const FEED_STEPS = [FEED_FIND_STEP, FEED_DOWNLOAD_STEP, FEED_INSTALL_STEP] as const;
/** The line the old twin's seam logs (packages/app-release/src/test-feed.ts FEED_SEAM_MARKER; the same string). */
export const FEED_SEAM_MARKER = FEED_SEAM_STRINGS[2];
/** Said in the try's report each time (and once in its docs): what the feed rows don't prove. */
export const FEED_NOT_PROVEN = "not proven: the app reopening by itself after an update (the twin installs as it quits; the try starts the new app by its path)";

/** One request the feed server answered. */
export interface FeedRequest { path: string; status: number; bytes: number }

/** The feed folder served on 127.0.0.1 (a free port): its files by name, nothing else (no listing, no path with a slash or a dot
 *  segment), each request recorded. */
export function serveFeed(dir: string): Promise<{ url: string; requests: FeedRequest[]; close(): Promise<void> }> {
  const requests: FeedRequest[] = [];
  const names = new Set(readdirSync(dir).filter((n) => statSync(join(dir, n)).isFile()));
  const server: Server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? "/").split("?")[0]!);
    const name = path.replace(/^\/+/, "");
    if (req.method !== "GET" && req.method !== "HEAD" || name === "" || name.includes("/") || name.startsWith(".") || !names.has(name)) {
      requests.push({ path, status: 404, bytes: 0 });
      res.writeHead(404);
      res.end();
      return;
    }
    const file = join(dir, name);
    const size = statSync(file).size;
    const entry: FeedRequest = { path, status: 200, bytes: 0 };
    requests.push(entry);
    res.writeHead(200, { "Content-Length": size, "Content-Type": name.endsWith(".zip") ? "application/zip" : "text/plain" });
    if (req.method === "HEAD") { res.end(); return; }
    const s = createReadStream(file);
    s.on("data", (chunk) => { entry.bytes += chunk.length; });
    s.pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr === null || typeof addr === "string") { reject(new Error("the feed server has no port")); return; }
      resolve({ url: `http://127.0.0.1:${addr.port}/`, requests, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
}

/** Whether the update file under one of its names was served whole, with its signature. */
export function foundVerdict(requests: readonly FeedRequest[]): { ok: boolean; file?: string } {
  for (const name of ["latest-mac.yml", "beta-mac.yml"]) {
    const yml = requests.some((r) => r.path === `/${name}` && r.status === 200);
    const sig = requests.some((r) => r.path === `/${name}.sig` && r.status === 200);
    if (yml && sig) return { ok: true, file: name };
  }
  return { ok: false };
}

/** The app's log lines that say the update was refused or failed (a bad signature, a SHA-512 mismatch, Squirrel's own error). */
export function updateFailure(appLog: string): string | undefined {
  return appLog.split("\n").find((l) => /updater: .*(is refused|sha512 checksum mismatch|Could not|code signature|did not pass validation|ERR_UPDATER)/i.test(l))?.slice(0, 300);
}

/** Whether the zip went out whole (`size` bytes, at least once) and the app said it downloaded and checked the update (the seam's line,
 *  `updater: <FEED_SEAM_MARKER>: <version> downloaded and checked`, an evidence line: evidence-lines.ts). */
export function downloadVerdict(requests: readonly FeedRequest[], zip: string, size: number, appLog: string): { ok: boolean; why: string } {
  const failed = updateFailure(appLog);
  if (failed !== undefined) return { ok: false, why: `the app refused or failed the update: ${failed}` };
  const whole = requests.some((r) => r.path === `/${zip}` && r.status === 200 && r.bytes === size);
  const said = appLog.includes("updater: moss-test-feed-seam: ") && / downloaded and checked/.test(appLog);
  if (!whole) return { ok: false, why: `the feed never sent ${zip} whole (${size} bytes)` };
  if (!said) return { ok: false, why: "the app never said it downloaded and checked the update" };
  return { ok: true, why: `${zip} sent whole (${size} bytes); the app downloaded and checked it` };
}

/** SHA-256 of a file, or undefined when it isn't there. */
export function fileHash(path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** The parts of an app bundle the install is judged by: its code (app.asar) and its engine (daemon/moss-core). */
export function bundleCode(app: string): { asar?: string; core?: string } {
  const r = join(app, "Contents", "Resources");
  const asar = fileHash(join(r, "app.asar")), core = fileHash(join(r, "daemon", ENGINE_NAME));
  return { ...(asar !== undefined ? { asar } : {}), ...(core !== undefined ? { core } : {}) };
}

/** Whether the bundle that was the old twin is now the new twin: its code and engine are the new twin's bytes, not the old's. */
export function installVerdict(before: { asar?: string; core?: string }, now: { asar?: string; core?: string }, want: { asar?: string; core?: string }): { ok: boolean; why: string } {
  if (want.asar === undefined || want.core === undefined) return { ok: false, why: "the new twin's code can't be read" };
  if (now.asar === undefined || now.core === undefined) return { ok: false, why: "the updated bundle has no app.asar or no engine" };
  if (now.asar === want.asar && now.core === want.core) return { ok: true, why: "its app.asar and engine are the new twin's" };
  if (now.asar === before.asar && now.core === before.core) return { ok: false, why: "the bundle is still the old twin's" };
  return { ok: false, why: "the bundle is neither the old twin's nor the new one's" };
}
