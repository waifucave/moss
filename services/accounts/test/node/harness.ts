// Starts the account service (test/node/serve.mjs) from Bun against a sign-in stack, for end-to-end tests: this
// service's own and the core's (lane H's AccountClient). Import it as "@waifucave/moss-service-accounts/harness".
// It answers with the same `url`, `issuer` and `jwks` as the core's `startFakeAccountService`, so a test can swap one
// for the other. The signing key is made here, in memory, for this run.

import { generateKeyPairSync } from "node:crypto";
import { existsSync, rmdirSync } from "node:fs";
import { dirname, join } from "node:path";

export interface AccountServiceHarness {
  /** The service's origin, http://127.0.0.1:<port>; also its issuer. */
  url: string;
  issuer: string;
  /** `{"keys":[...]}`: the public half of this run's signing key, for `verifyAccountToken`. */
  jwks: string;
  stop(): Promise<void>;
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
  const ring = new LineRing();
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
  // kept in the ring, for the report of a failed start or a failed row.
  void ring.drain(child.stderr, (text) => process.stderr.write(text));
  const urlLine = deferred<string>();
  void ring.drain(child.stdout, undefined, (line) => {
    if (line.startsWith('{"url"')) urlLine.resolve(line);
  });
  void child.exited.then(() => urlLine.reject(new Error("the account service's harness exited before it was listening")));
  const report = (why: string) => {
    const lines = ring.lines();
    process.stderr.write(`accounts harness: the Worker's last ${lines.length} lines (${why})\n${lines.map((line) => `  | ${line}`).join("\n")}\n`);
  };
  const stop = async () => {
    await child.stdin.end();
    const exited = await Promise.race([child.exited, Bun.sleep(10_000).then(() => null)]);
    if (exited === null) child.kill();
    removeEmptyStateFolders(serviceDir);
  };
  let url: string;
  try {
    ({ url } = JSON.parse(await urlLine.promise) as { url: string });
    await routeReady(url);
  } catch (err) {
    report(`the start failed: ${err instanceof Error ? err.message : String(err)}`);
    child.kill();
    removeEmptyStateFolders(serviceDir);
    throw err;
  }
  return {
    url,
    issuer: url,
    jwks,
    stop,
    lastLines: () => ring.lines(),
    report,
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  promise.catch(() => {});
  return { promise, resolve, reject };
}

/** A value that would be a secret if it were one: a token, a bearer header, a long key-like run, or key=value for a secret's name. */
const secretLike = /eyJ[\w-]{8,}|bearer\s+\S+|[\w-]{40,}|(?:secret|token|password|passwd|api[_-]?key|anon[_-]?key|jwks|private)["']?\s*[:=]\s*\S+/i;

/** The last lines of the Worker's output: 40 at most, a line cut at 300 characters or at its first secret-like value. */
class LineRing {
  static readonly maxLines = 40;
  static readonly maxChars = 300;
  #kept: string[] = [];

  lines(): string[] {
    return [...this.#kept];
  }

  #add(raw: string, onLine?: (line: string) => void): void {
    const line = raw.replace(/\r$/, "");
    onLine?.(line);
    const hit = secretLike.exec(line);
    const shown = hit ? `${line.slice(0, hit.index)}[cut: a secret-like value follows]` : line;
    this.#kept.push(shown.length > LineRing.maxChars ? `${shown.slice(0, LineRing.maxChars)}...` : shown);
    if (this.#kept.length > LineRing.maxLines) this.#kept.shift();
  }

  /** Reads a stream to its end, line by line; `echo` gets the raw text as it comes, `onLine` each whole line. */
  async drain(stream: ReadableStream<Uint8Array>, echo?: (text: string) => void, onLine?: (line: string) => void): Promise<void> {
    const decoder = new TextDecoder();
    let pending = "";
    try {
      const reader = stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        echo?.(text);
        pending += text;
        let newline: number;
        while ((newline = pending.indexOf("\n")) >= 0) {
          this.#add(pending.slice(0, newline), onLine);
          pending = pending.slice(newline + 1);
        }
      }
    } catch {
      // The stream ended with the process.
    }
    if (pending) this.#add(pending, onLine);
  }
}
