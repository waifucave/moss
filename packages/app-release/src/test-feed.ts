// The test twin's feed seam (scripts/try/run.sh --upgrade-from: the old twin finds, downloads, checks and installs the new
// one through the real updater). A test-marked MOSS Code only, and only when the try names both halves:
//
//   MOSS_TEST_UPDATE_FEED_URL   the try's own feed: `http://127.0.0.1:<port>/` and nothing else (no other host, no https,
//                               no user, query or fragment), a folder the try serves from inside its own folder
//   MOSS_TEST_UPDATE_FEED_KEY   the try's own Ed25519 public key, 32 bytes in base64 (scripts/try/test-feed-key.ts makes
//                               the pair; the private half never leaves the try's temp folder)
//
//   MOSS_TEST_UPDATE_INSTALLS_NOTHING  `1` (the acceptance's row, on a build from source): all of the above, but the app only ends
//                               where the install would be; read in apps/desktop/src/main/index.ts
//
// The caller reads this module ONLY behind the compile-time `__MOSS_TEST_BUILD__` or `__MOSS_ACCEPTANCE_BUILD__` (apps/desktop/src/main/index.ts), so a
// real build carries none of it: not the variables' names, not the provider below, not the marker line. The release's feed
// guard (scripts/release/feed-guard.ts) refuses a real build that carries any of them (scripts/test-build.ts
// FEED_SEAM_STRINGS). Everything else is the real updater's: electron-updater's generic provider reads the update file
// (`latest-mac.yml`, `beta-mac.yml`) only once its `.sig` verifies over exactly those bytes under the given key
// (`verifyingExecutor`, the production path's own check), electron-updater checks the zip's SHA-512 against that file, and
// Squirrel checks the new app's code signature against the running app's before ShipIt replaces it in place. The install
// never reopens the app by itself (updater.ts: the seam installs as the app quits; the try starts the new app by its path).
import { GenericProvider } from "electron-updater/out/providers/GenericProvider";
import { publicKeyFromRaw } from "@waifucave/moss-update-feed";
import { verifyingExecutor } from "./updater";

/** The marker the seam logs, which only a test build's main process carries. */
export const FEED_SEAM_MARKER = "moss-test-feed-seam";

/** What the seam gives the updater: the feed's address, the key, and the provider electron-updater builds for it. */
export interface TestFeed {
  url: string;
  publicKey: string;
  /** A provider class for electron-updater's `custom` provider: the generic one, reading update files only through the
   *  verifying executor under `publicKey`. */
  provider: new (...args: never[]) => unknown;
  /** The line the updater logs once, naming the feed (never the key). */
  line: string;
}

/** The feed address, if it is one the seam takes: plain http on 127.0.0.1 with a port, a path, nothing else. */
export function loopbackFeedUrl(text: string | undefined): string | undefined {
  if (text === undefined || text === "") return undefined;
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return undefined;
  }
  if (u.protocol !== "http:" || u.hostname !== "127.0.0.1" || u.port === "" || u.username !== "" || u.password !== "" || u.search !== "" || u.hash !== "") return undefined;
  const port = Number(u.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return undefined;
  return `http://127.0.0.1:${port}${u.pathname.endsWith("/") ? u.pathname : `${u.pathname}/`}`;
}

/** The key, if it is one: 32 bytes in canonical base64 that make an Ed25519 public key. */
export function feedKey(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  try {
    publicKeyFromRaw(text);
    return text;
  } catch {
    return undefined;
  }
}

/** The seam from the environment, or undefined: both variables must be set and well formed, else the app's updater stays
 *  off as in every test build (and says why when only one is good). */
export function testFeedFromEnv(env: Readonly<Record<string, string | undefined>>, log: (line: string) => void = () => {}): TestFeed | undefined {
  const rawUrl = env.MOSS_TEST_UPDATE_FEED_URL, rawKey = env.MOSS_TEST_UPDATE_FEED_KEY;
  if (rawUrl === undefined && rawKey === undefined) return undefined;
  const url = loopbackFeedUrl(rawUrl), publicKey = feedKey(rawKey);
  if (url === undefined || publicKey === undefined) {
    log(`updater: ${FEED_SEAM_MARKER}: not taken (${url === undefined ? "the feed address isn't http://127.0.0.1:<port>/" : "the key isn't an Ed25519 public key in base64"})`);
    return undefined;
  }
  class VerifiedTestFeedProvider extends GenericProvider {
    constructor(...args: ConstructorParameters<typeof GenericProvider>) {
      super(...args);
      const self = this as unknown as { executor: Parameters<typeof verifyingExecutor>[0] };
      self.executor = verifyingExecutor(self.executor, publicKey);
    }
  }
  return { url, publicKey, provider: VerifiedTestFeedProvider as never, line: `updater: ${FEED_SEAM_MARKER}: the try's feed ${url}, checked with the try's key` };
}
