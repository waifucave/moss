// Starts test/node/serve.mjs from Bun and hands back the local handshake's origin. For other packages' end-to-end
// tests (the web companion's); import it as "@waifucave/moss-service-handshake/harness".
//
// The child is watched (`watchWorkerChild`, services/shared/testing): both its streams are read to the end — the
// stdout pipe used to be read only as far as the first line, so what wrangler and workerd wrote there after that
// was lost, and a Worker that ended left nothing in the log — and when the child ends on its own the watcher says
// so at once (its code or signal, how long it lived, its last lines) and every promise through `guard()` fails
// with that reason instead of a row waiting out its own time for a Worker that is gone. The Worker is never
// started again: a dead one stays a failure, only an honest and quick one.

import { existsSync, rmdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { watchWorkerChild } from "../../../shared/testing/worker-child";

export interface HandshakeHarness {
  /** The handshake's origin, http://127.0.0.1:<port> */
  url: string;
  /** The account service's local profile beside it (services/accounts): its POST /dev/token mints tokens. */
  accounts: string;
  stop(): Promise<void>;
  /** `guard(promise)` fails at once with why, if the Worker ended on its own while `promise` was running. */
  guard<T>(promise: Promise<T>): Promise<T>;
  /** Why the Worker ended on its own, or null while it runs (and after a `stop()` the test asked for). */
  failure(): Error | null;
  /** The Worker's own last lines (stdout and stderr, at most 40, each cut at 300 characters), oldest first. */
  lastLines(): string[];
  /** Prints `lastLines()` to stderr under a heading naming why; a test run calls it when a row fails otherwise. */
  report(why: string): void;
}

const serviceDir = join(dirname(import.meta.path), "../..");

/** Whether the harness can run here: wrangler installed, and node on the PATH. */
export function harnessReady(): boolean {
  return existsSync(join(serviceDir, "node_modules/wrangler/package.json")) || existsSync(join(serviceDir, "../../node_modules/wrangler/package.json"))
    ? Bun.which("node") !== null
    : false;
}

export async function startHandshake(options: { webOrigins?: string } = {}): Promise<HandshakeHarness> {
  const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const child = Bun.spawn([Bun.which("node")!, join(serviceDir, "test/node/serve.mjs")], {
    cwd: serviceDir,
    env: {
      ...process.env,
      CLOUDFLARE_CF_FETCH_ENABLED: "false",
      WRANGLER_SEND_METRICS: "false",
      HANDSHAKE_E2E: JSON.stringify({ ticketSecret: secret, webOrigins: options.webOrigins ?? "" }),
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  // The Worker's stderr still reaches this process's stderr as it did when it was inherited; both streams are
  // also kept to their last lines, for the report of a failed start or a Worker that ends on its own.
  const watch = watchWorkerChild(child, { label: "handshake" });
  const stop = async () => {
    await watch.stop();
    // Wrangler's runtime leaves an empty .wrangler/tmp behind, in both services' folders.
    for (const folder of [serviceDir, join(serviceDir, "../accounts")]) {
      for (const leftover of [join(folder, ".wrangler/tmp"), join(folder, ".wrangler")]) {
        try {
          rmdirSync(leftover);
        } catch {
          // Not there, or not empty: left as it is.
        }
      }
    }
  };
  let url: string;
  let accounts: string;
  try {
    ({ url, accounts } = JSON.parse(await watch.nextLine()) as { url: string; accounts: string });
  } catch (err) {
    if (!watch.failure()) watch.report(`the start failed: ${err instanceof Error ? err.message : String(err)}`);
    await stop();
    throw err;
  }
  return {
    url,
    accounts,
    stop,
    guard: (promise) => watch.guard(promise),
    failure: () => watch.failure(),
    lastLines: () => watch.lastLines(),
    report: (why) => watch.report(why),
  };
}
