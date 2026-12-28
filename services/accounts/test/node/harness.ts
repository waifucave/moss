// Starts the account service (test/node/serve.mjs) from Bun against a sign-in stack, for end-to-end tests: this
// service's own and the core's (lane H's AccountClient). Import it as "@waifucave/moss-service-accounts/harness".
// It answers with the same `url`, `issuer` and `jwks` as the core's `startFakeAccountService`, so a test can swap one
// for the other. The signing key is made here, in memory, for this run.
//
// The child is watched (`watchWorkerChild`, services/shared/testing): both its streams are read to the end, and
// when it ends on its own the watcher says so at once (its code or signal, how long it lived, its last lines) and
// every promise through `guard()` fails with that reason instead of a row waiting out its own time. The Worker
// is never started again: a dead one stays a failure, only an honest and quick one.

import { generateKeyPairSync } from "node:crypto";
import { existsSync, rmdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { watchWorkerChild } from "../../../shared/testing/worker-child";

export interface AccountServiceHarness {
  /** The service's origin, http://127.0.0.1:<port>; also its issuer. */
  url: string;
  issuer: string;
  /** `{"keys":[...]}`: the public half of this run's signing key, for `verifyAccountToken`. */
  jwks: string;
  stop(): Promise<void>;
  /** `guard(promise)` fails at once with why, if the Worker ended on its own while `promise` was running. */
  guard<T>(promise: Promise<T>): Promise<T>;
  /** Why the Worker ended on its own, or null while it runs (and after a `stop()` the test asked for). */
  failure(): Error | null;
  /** The Worker's own last lines (stdout and stderr, at most 40, each cut at 300 characters), oldest first. */
  lastLines(): string[];
  /** Prints `lastLines()` to stderr under a heading naming why; a test run calls it when a row fails. */
  report(why: string): void;
}

export interface AccountServiceOptions {
  /** The sign-in stack's project URL and public key (lane M's stub: `url` and `anonKey`). */
  authUrl: string;
  anonKey: string;
  /** Seconds a token lives, at most 300. */
  tokenTtlSeconds?: number;
}

const serviceDir = join(dirname(import.meta.path), "../..");

/** Whether the harness can run here: wrangler installed, and node on the PATH. */
export function harnessReady(): boolean {
  return existsSync(join(serviceDir, "node_modules/wrangler/package.json")) || existsSync(join(serviceDir, "../../node_modules/wrangler/package.json"))
    ? Bun.which("node") !== null
    : false;
}

export async function startAccountService(options: AccountServiceOptions): Promise<AccountServiceHarness> {
  const key = generateKeyPairSync("ed25519");
  const kid = `harness-${crypto.randomUUID().slice(0, 8)}`;
  const signingJwks = JSON.stringify({ keys: [{ ...key.privateKey.export({ format: "jwk" }), kid }] });
  const jwks = JSON.stringify({ keys: [{ ...key.publicKey.export({ format: "jwk" }), kid, alg: "EdDSA", use: "sig" }] });
  const child = Bun.spawn([Bun.which("node")!, join(serviceDir, "test/node/serve.mjs")], {
    cwd: serviceDir,
    env: {
      ...process.env,
      CLOUDFLARE_CF_FETCH_ENABLED: "false",
      WRANGLER_SEND_METRICS: "false",
      ACCOUNTS_E2E: JSON.stringify({
        authUrl: options.authUrl,
        anonKey: options.anonKey,
        signingJwks,
        tokenTtl: options.tokenTtlSeconds ?? 300,
      }),
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  // The Worker's stderr still reaches this process's stderr as it did when it was inherited; both streams are also
  // kept to their last lines, for the report of a failed start or a Worker that ends on its own.
  const watch = watchWorkerChild(child, { label: "accounts" });
  const stop = async () => {
    await watch.stop();
    removeEmptyStateFolders(serviceDir);
  };
  let url: string;
  try {
    ({ url } = JSON.parse(await watch.nextLine()) as { url: string });
    // A Worker that ends during the wait fails the start at once, with why, instead of after every probe.
    await watch.guard(routeReady(url));
  } catch (err) {
    if (!watch.failure()) watch.report(`the start failed: ${err instanceof Error ? err.message : String(err)}`);
    await stop();
    throw err;
  }
  return {
    url,
    issuer: url,
    jwks,
    stop,
    guard: (promise) => watch.guard(promise),
    failure: () => watch.failure(),
    lastLines: () => watch.lastLines(),
    report: (why) => watch.report(why),
  };
}

/** Wrangler's runtime leaves an empty .wrangler/tmp behind; nothing else is in it, so it goes once the run is over. */
export function removeEmptyStateFolders(dir: string): void {
  for (const folder of [join(dir, ".wrangler/tmp"), join(dir, ".wrangler")]) {
    try {
      rmdirSync(folder);
    } catch {
      // Not there, or not empty: left as it is.
    }
  }
}

/** The route the rows use, `GET /v1/devices` without a sign-in: the Worker's own code answers it 401 "unauthorized". */
const readyRoute = "/v1/devices";
const readyLimitMs = 60_000;
// Each probe spends one token of the address rate limit (120 per minute) that the rows share, so the wait is paced
// 300 ms, 600 ms, 1.2 s, then 3 s, and makes at most 20 probes in all.
const readyPauses = [300, 600, 1_200];
const readyMaxProbes = 20;

/**
 * The Worker counts as ready once the route the rows use answers as the Worker itself answers it, twice in a row with
 * a short pause between: the first answer can come from the runtime before it has settled. A reset, a refusal or a
 * try that hangs is "not ready yet" and tried again until the limit.
 */
async function routeReady(origin: string): Promise<void> {
  const started = Date.now();
  let inARow = 0;
  let last = "no answer";
  let probes = 0;
  while (Date.now() - started < readyLimitMs && probes < readyMaxProbes) {
    probes++;
    try {
      const response = await fetch(`${origin}${readyRoute}`, { signal: AbortSignal.timeout(5_000) });
      const body = await response.text();
      if (response.status === 401 && (response.headers.get("content-type") ?? "").includes("application/json") && body.includes('"unauthorized"')) {
        if (++inARow === 2) {
          process.stderr.write(`accounts harness: ${readyRoute} answered twice in a row at ${origin} after ${Date.now() - started} ms\n`);
          return;
        }
      } else {
        inARow = 0;
        last = `${response.status} ${body.slice(0, 80)}`;
      }
    } catch (err) {
      inARow = 0;
      last = err instanceof Error ? err.message : String(err);
    }
    await Bun.sleep(readyPauses[probes - 1] ?? 3_000);
  }
  throw new Error(`${readyRoute} did not answer as the Worker does, twice in a row, within ${readyLimitMs} ms or ${readyMaxProbes} probes (last: ${last})`);
}
