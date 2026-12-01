// The release's start-up audit skips the TLS-environment and home checks for `moss-core hook-shim` (and only for it; lane MQ, mq-16, the
// owner's ruling), because the shim opens no TLS connection and reads no key or keychain. This pins that claim, so the exemption stays true as the
// code changes: the shim's own static imports are exactly the ones named (any other needs a deliberate change here), and neither its own source nor
// those modules' use of it reaches a network, TLS or secret-store API. (Its imports load modules that contain network code for other purposes —
// the caller registry's transport — but the shim calls none of it: only `isCompiled`, `spawnPlan` and the job object.)
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SHIM = join(import.meta.dir, "../src/agents/claude-code/hook-shim.ts");
const MAIN = join(import.meta.dir, "../../cli/src/main.ts");
const src = readFileSync(SHIM, "utf8");
const code = src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

describe("hook-shim opens no connection and reads no secret", () => {
  test("its static imports are exactly the ones the exemption was granted for", () => {
    const specs = [...src.matchAll(/^import\s[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]!).sort();
    expect(specs).toEqual(["../../platform/win-job", "../bridge/main", "../process/launch", "node:child_process", "node:path"]);
  });
  test("no dynamic import or require, and none of the network, TLS, socket or secret-store APIs, in its own code", () => {
    for (const forbidden of [/\bfetch\s*\(/, /node:https?/, /node:net\b/, /node:tls/, /node:dgram/, /\bBun\.(connect|listen|secrets|serve)\b/, /\bWebSocket\b/, /SecretStore/, /Keychain/i, /\brequire\s*\(/, /\bimport\s*\(/, /TOKEN_NAMES/]) {
      expect([String(forbidden), forbidden.test(code)]).toEqual([String(forbidden), false]);
    }
  });
  test("main.ts exempts hook-shim from the TLS-environment and home checks only, on an exact positional match, never the dyld check", () => {
    const main = readFileSync(MAIN, "utf8");
    expect(main).toContain('const hookShimStart = process.argv[2] === "hook-shim";');
    expect(main).toContain("(hookShimStart ? undefined : homeRefusal())");
    expect(main).toContain("(hookShimStart ? undefined : tlsEnvRefusal(process.env, undefined, raw)) ?? keychain ?? dyldRefusal(raw)");
    expect(main.split("hookShimStart").length - 1).toBe(3); // the declaration and the two uses: nothing else is exempted
  });
});
