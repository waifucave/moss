// Runs MOSS Cloud's Worker on wrangler's local runtime (workerd) for end-to-end tests that talk to it over real sockets: the engine's
// (packages/core/test/runtime-sdk/moss-cloud.e2e.test.ts).
//
// Input:  CLOUD_E2E (environment, JSON): { vars, secrets }, made by the test in memory for this run. Nothing is written to disk but wrangler's own local
//         state folder.
// Output: one JSON line {"url": "..."} once listening. When stdin closes, the server stops.

import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { createTestHarness } from "wrangler";

import { watchOrigin, workerReady } from "../../../shared/testing/worker-ready.mjs";

const { vars, secrets } = JSON.parse(process.env.CLOUD_E2E ?? "{}");
const server = createTestHarness({ root: fileURLToPath(new URL("../..", import.meta.url)), workers: [{ configPath: "./wrangler.jsonc", vars, secrets }] });
const { url } = await server.listen();
const origin = await workerReady(url, { label: "cloud" });
// If workerd ends behind this process, this process ends too, so the test's watcher reports it at once (see watchOrigin).
watchOrigin(origin, "cloud");
process.stdout.write(`${JSON.stringify({ url: origin })}\n`);

for await (const _ of createInterface({ input: process.stdin })) {
  // Stdin only says when to stop.
}
await server.close();
