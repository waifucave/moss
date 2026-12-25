// MOSS Cloud's tests run inside workerd through @cloudflare/vitest-plugin. Every outbound request the Worker makes goes to the made-up upstream
// (test/node/upstream.ts); nothing reaches a network. All keys are made fresh for the run, in memory.

import { generateKeyPairSync, randomBytes } from "node:crypto";

import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

import { createUpstream, UPSTREAM } from "./test/node/upstream.ts";

const es256 = generateKeyPairSync("ec", { namedCurve: "P-256" });
const jwks = JSON.stringify({ keys: [{ ...es256.publicKey.export({ format: "jwk" }), kid: "test-es256", alg: "ES256", use: "sig" }] });
const upstream = createUpstream();

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          ACCOUNT_ISSUER: "https://accounts.test",
          ACCOUNT_JWKS: jwks,
          UPSTREAM_URL: UPSTREAM,
          UPSTREAM_MODEL: "vendor-haiku",
          UPSTREAM_KEY: "made-up-upstream-key",
          PERSON_KEY: randomBytes(32).toString("base64url"),
          STATUS_KEY: "made-up-status-key",
          TEST_SIGNING_KEYS: JSON.stringify({ es256: { ...es256.privateKey.export({ format: "jwk" }), kid: "test-es256" } }),
        },
        cf: false,
        outboundService: (request: Request) => upstream.outbound(request),
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["test/node/**"],
    testTimeout: 20_000,
    // The files share the made-up upstream above: one file at a time.
    fileParallelism: false,
  },
});
