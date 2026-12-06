// The release's start-up audit skips the TLS-environment and home checks for `moss-core hook-shim` (and only for it; lane MQ, mq-16, the
// owner's ruling), because the shim opens no TLS connection and reads no key or keychain. This pins that claim, so the exemption stays true as the
// code changes: the shim's whole static import closure is exactly the files named (any other needs a deliberate change here), and neither its own source nor
// those modules' use of it reaches a network, TLS or secret-store API. (Its imports load modules that contain network code for other purposes —
// the caller registry's transport — but the shim calls none of it: only `isCompiled`, `spawnPlan` and the job object.)
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const SHIM = join(import.meta.dir, "../src/agents/claude-code/hook-shim.ts");
const MAIN = join(import.meta.dir, "../../cli/src/main.ts");
const src = readFileSync(SHIM, "utf8");
const code = src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

/** The shim's whole static import closure: every relative module it reaches, and the bare/builtin specifiers they import. */
function closure(entry: string): { files: Map<string, string>; externals: Set<string> } {
  const files = new Map<string, string>();
  const externals = new Set<string>();
  const visit = (file: string): void => {
    if (files.has(file)) return;
    const text = readFileSync(file, "utf8");
    files.set(file, text);
    for (const m of text.matchAll(/^(?:import|export)\s[^;]*?from\s+["']([^"']+)["']/gm)) {
      const spec = m[1]!;
      if (spec.startsWith(".")) visit(existsSync(join(dirname(file), `${spec}.ts`)) ? join(dirname(file), `${spec}.ts`) : join(dirname(file), spec, "index.ts"));
      else externals.add(spec);
    }
    for (const m of text.matchAll(/^import\s+["']([^"']+)["']/gm)) externals.add(m[1]!);
  };
  visit(entry);
  return { files, externals };
}
const stripComments = (t: string): string => t.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

describe("hook-shim opens no connection and reads no secret", () => {
  test("its whole import closure is exactly these files and these built-ins (any other needs a deliberate change here)", () => {
    const { files, externals } = closure(SHIM);
    const names = [...files.keys()].map((f) => f.slice(join(import.meta.dir, "../src/").length)).sort();
    expect(names).toEqual(["agents/claude-code/hook-shim.ts", "agents/process/compiled.ts", "agents/process/spawn-plan.ts", "platform/ffi.ts", "platform/win-job.ts"]);
    expect([...externals].sort()).toEqual(["node:child_process", "node:path"]);
  });
  test("no module of the closure opens a connection, reads a secret store or loads code dynamically (bun:ffi is the job object's only native call)", () => {
    const { files } = closure(SHIM);
    for (const [file, text] of files) {
      const c = stripComments(text);
      for (const forbidden of [/\bfetch\s*\(/, /node:https?/, /node:net\b/, /node:tls/, /node:dgram/, /\bBun\.(connect|listen|secrets|serve)\b/, /\bWebSocket\b/, /SecretStore/, /Keychain/i, /TOKEN_NAMES/]) {
        expect([file, String(forbidden), forbidden.test(c)]).toEqual([file, String(forbidden), false]);
      }
    }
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
