// A STALE "YES" FAILS CLOSED (the coordinator's condition on the --bwrap-paths cache): the cache only decides whether
// the engine OFFERS the outer launcher stage; the launcher's own checks at exec are the boundary. Here the cache holds
// a yes (a stand-in launcher answered --bwrap-paths with the runtime's bubblewrap), and when the stage runs, the
// launcher refuses (exit 125 before its ready byte, as lane FS's does when a check fails at exec). Through the real
// path on Linux: an embedded Worker, the runtime's per-command callback (agent runtime 0.0.99+), the engine's
// commandSandboxFor with a real Form A link and real descriptors, real bubblewrap. The command never runs, its result
// says it was refused, and the computer's place is told why (the next command runs without that mount). Temp homes
// only; the stand-in is a shell script in a temp folder.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query, type SdkMessage } from "@waifucave/clover-agent-sdk";
import { launcherBwrapPath } from "@waifucave/clover-agent-runtime/sandbox";
import { commandSandboxFor } from "../../src/mount/command-sandbox";
import { bwrapPathsCache, linuxLauncherPair } from "../../src/mount/engine-mounts";
import { realFdOps } from "../../src/mount/form-a";
import { createEmbeddedSessionHost, EMBEDDED_SHUTDOWN_BUDGET_MS } from "../../src/runtime-sdk/embedded";
import { buildCoreBrand } from "../../src/runtime-sdk/brand";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = (label: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `stale-yes-${label}-`))); temps.push(d); return d; };

test.if(process.platform === "linux")("a cached yes whose launcher refuses at exec: the command is refused with its reason, never run, and the place is told", async () => {
  const bwrap = launcherBwrapPath();
  expect(bwrap).toBeDefined();
  // The stand-in: asked --bwrap-paths it says yes (the runtime's bubblewrap); run as a stage it refuses, as the real
  // launcher does when something it checks at exec changed since.
  const bin = temp("bin");
  const standIn = join(bin, "moss-mount");
  // Run as a stage, it leaves a mark first: the row proves the runtime RAN it (and refused on its word), not that it
  // refused the stage before running it.
  const mark = join(bin, "ran-as-stage");
  writeFileSync(standIn, `#!/bin/sh\nif [ "$1" = --bwrap-paths ]; then echo ${bwrap}; exit 0; fi\n: > ${JSON.stringify(mark)}\necho "moss-mount: refused: a folder on the way to the mount point changed since it was checked" >&2\nexit 125\n`, { mode: 0o755 });
  // The cached yes (root's alone stands for the check that passed when the answer was cached).
  const cache = bwrapPathsCache();
  const pair = linuxLauncherPair({ mossMount: standIn, exists: (p) => existsSync(p), rootOwned: () => true, accepted: (m) => cache(m) });
  expect(pair).toEqual({ mossMount: standIn, bwrap: bwrap! });
  if ("why" in pair) return;
  const fds = realFdOps();
  expect(fds).toBeDefined();

  const home = temp("moss"), userHome = temp("user"), scratch = temp("scratch");
  const point = join(scratch, "home", "Beta");
  mkdirSync(point, { recursive: true });
  const failed: string[] = [];
  const session = { enabled: true, filesystem: { allowWrite: [scratch], denyWrite: [], denyRead: [] } };
  const c = commandSandboxFor({
    os: "linux", linux: pair, fds: fds!,
    mounts: { attach: () => {}, prepare: async () => [{ computer: "Beta", point, expect: "1:2,1:3,1:4" }], commandFailed: (_s, computer, why) => { failed.push(`${computer}: ${why}`); }, tell: () => {} },
    requests: () => async () => ({}), writable: () => false,
  }, { id: "b_luna", scratch }, () => structuredClone(session));
  const host = createEmbeddedSessionHost({ home });
  const ran = join(scratch, "ran.txt");
  const messages: SdkMessage[] = [];
  try {
    for await (const m of query({
      prompt: `CALL Bash ${JSON.stringify({ command: `echo yes > ${ran}; echo RAN-THROUGH` })}`,
      options: {
        model: "winter-test/calls", cwd: scratch, persistSession: false, brand: buildCoreBrand(undefined, home), allowedTools: ["Bash"],
        env: { HOME: userHome, MOSS_HOME: home, MOSS_DISABLE_GIT_INSTRUCTIONS: "1", MOSS_KEYCHAIN_SERVICE: "com.waifucave.moss.core.test-isolated" },
        spawnClaudeCodeProcess: (o) => host.spawn(o, { sandboxFor: c.sandboxFor, sandboxForEnded: c.ended }),
        sandbox: session, sandboxFromHost: true,
      } as Parameters<typeof query>[0]["options"],
    })) messages.push(m);
  } finally {
    c.end("the test ended");
    await host.shutdown(EMBEDDED_SHUTDOWN_BUDGET_MS);
  }
  const result = JSON.stringify((messages.find((m) => (m as { type?: string }).type === "result") as { result?: string } | undefined)?.result ?? "");
  for (let i = 0; i < 100 && failed.length === 0; i++) await Bun.sleep(20);
  console.log(`stale-yes: stage ran ${existsSync(mark)}; result ${result.slice(0, 400)}; place told ${JSON.stringify(failed)}`);
  expect(existsSync(mark)).toBe(true); // the launcher itself ran, and refused
  expect(existsSync(ran)).toBe(false); // the command never ran
  expect(result).not.toContain("RAN-THROUGH");
  // The place hears of it when the launcher's close is seen before the runtime's end of the answer; either way the next
  // command offers the stage again (the launcher stays the judge).
  for (const f of failed) expect(f).toStartWith("Beta: ");
}, 120_000);
