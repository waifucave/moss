import { expect, test } from "bun:test";
import { PLUGIN_USAGE } from "../src/moss-plugin-cli";
import { runCli } from "./helpers/run-cli";

// Each verb the usage names is one the command takes. With no engine, a verb that needs one says so; `review` answered with
// the usage that names it.
test("every verb moss plugin's usage names reaches the engine, or works without it", async () => {
  const named = [...new Set(PLUGIN_USAGE.split("\n").flatMap((l) => l.replace(/^(usage:)?\s*moss plugin /, "").split(" | ")).map((p) => p.trim().split(" ")[0]!))]
    .filter((v) => !["new", "validate", "claude"].includes(v));
  expect(named).toContain("review");
  const got: Record<string, string> = {}, left = [...named];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let v = left.shift(); v !== undefined; v = left.shift()) got[v] = (await runCli(["plugin", v, "x"])).err.trim();
  }));
  expect(got).toEqual(Object.fromEntries(named.map((v) => [v, "MOSS isn't running on this environment: start it, then try again"])));
}, 60_000);

test("moss plugin claude restart asks for a name when none is given", async () => {
  const none = await runCli(["plugin", "claude", "restart"]);
  expect(none.err).toContain("usage: moss plugin claude restart <plugin>");
  expect(none.code).toBe(1);
}, 30_000);
