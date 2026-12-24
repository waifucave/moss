// Starts test/node/serve.mjs from Bun with a made-up upstream beside it, both on this computer's loopback, for other packages' end-to-end tests; import it as
// "@waifucave/moss-service-cloud/harness". Every key is made here, in memory, for this run.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { existsSync, rmdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { createUpstream, type Plan, type Sent } from "./upstream";

export type { Plan, Sent } from "./upstream";

const serviceDir = join(dirname(import.meta.path), "../..");
const AUDIENCE = "cloud.waifucave.com";
const ISSUER = "https://accounts.test";
const UPSTREAM_KEY = "made-up-upstream-key";

export interface CloudHarness {
  /** The Worker's origin, http://127.0.0.1:<port>. */
  url: string;
  /** An account's token for it, as the account service signs them. */
  token(account: string, audience?: string): string;
  /** What the upstream answers next, one after the other; with none left, "Hello.". */
  plan(...plans: Plan[]): void;
  /** What the upstream was sent. */
  sent(): Sent[];
  stop(): Promise<void>;
}

/** Whether the harness can run here: wrangler installed, and node on the PATH. */
export function harnessReady(): boolean {
  return (existsSync(join(serviceDir, "node_modules/wrangler/package.json")) || existsSync(join(serviceDir, "../../node_modules/wrangler/package.json"))) && Bun.which("node") !== null;
}

/** `vars`: the Worker's settings as a test has them, over the local profile's. */
export async function startCloud(options: { vars?: Record<string, string> } = {}): Promise<CloudHarness> {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const kid = "harness";
  const made = createUpstream();
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 60, fetch: (request) => made.take(request) });
  const child = Bun.spawn([Bun.which("node")!, join(serviceDir, "test/node/serve.mjs")], {
    cwd: serviceDir,
    env: {
      ...process.env, CLOUDFLARE_CF_FETCH_ENABLED: "false", WRANGLER_SEND_METRICS: "false",
      CLOUD_E2E: JSON.stringify({
        vars: {
          ACCOUNT_ISSUER: ISSUER, ACCOUNT_JWKS: JSON.stringify({ keys: [{ ...publicKey.export({ format: "jwk" }), kid, alg: "ES256", use: "sig" }] }), CLOUD_AUDIENCE: AUDIENCE,
          UPSTREAM_URL: `http://127.0.0.1:${upstream.port}`, UPSTREAM_MODEL: "vendor-haiku", ...options.vars,
        },
        secrets: { UPSTREAM_KEY, PERSON_KEY: randomBytes(32).toString("base64url"), STATUS_KEY: "made-up-status-key" },
      }),
    },
    stdin: "pipe", stdout: "pipe", stderr: "inherit",
  });
  const stop = async (): Promise<void> => {
    await child.stdin.end();
    if ((await Promise.race([child.exited, Bun.sleep(10_000).then(() => null)])) === null) child.kill();
    await upstream.stop(true);
    // Wrangler's runtime leaves an empty .wrangler/tmp behind.
    for (const leftover of [join(serviceDir, ".wrangler/tmp"), join(serviceDir, ".wrangler")]) {
      try { rmdirSync(leftover); } catch { /* not there, or not empty: left as it is */ }
    }
  };
  const reader = child.stdout.getReader();
  let said = "";
  while (!said.includes("\n")) {
    const { done, value } = await reader.read();
    if (done) { await stop(); throw new Error("MOSS Cloud's harness ended before it was listening"); }
    said += new TextDecoder().decode(value);
  }
  const { url } = JSON.parse(said.slice(0, said.indexOf("\n"))) as { url: string };
  const part = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString("base64url");
  return {
    url,
    token(account, audience = AUDIENCE) {
      const now = Math.floor(Date.now() / 1000);
      const input = `${part({ alg: "ES256", kid, typ: "JWT" })}.${part({ iss: ISSUER, aud: audience, sub: account, dev: "studio", iat: now, exp: now + 300 })}`;
      return `${input}.${sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
    },
    plan: made.plan,
    sent: made.sent,
    stop,
  };
}
