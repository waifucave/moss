// A Codex that is there and refuses to say how full its plan is (its app-server answers `account/rateLimits/read` with an
// error): the run ends with the refusal, the log says which one it was and says it once, and the plan is read again by
// itself. A stand-in app-server only.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { UsageDb } from "../../src/usage/db";
import { UsagePricer } from "../../src/usage/pricing";
import { refusalFacts } from "../../../../plugins/usage-codex/src/codex";
import { UsageService, type LegacyServiceDeps } from "./sources-harness";
import { fakeClaude, fakeCodex, tempDir } from "./fixtures";

const NOW = Date.now();
const URL_IN_ERROR = "https://service.invalid/usage?account=acct-made-up";
const fetchFailed = (rest: string) => ({ code: -32603, message: `failed to fetch codex rate limits: ${rest}` });

function service(over: Partial<LegacyServiceDeps>) {
  const logs: string[] = [];
  const say = (m: string, meta?: Record<string, unknown>) => { logs.push(`${m} ${JSON.stringify(meta ?? {})}`); };
  const svc = new UsageService({
    db: new UsageDb(join(tempDir("home"), "usage", "usage.db")), pricer: new UsagePricer(), tracking: () => ({}),
    codexHome: tempDir("codex"), ingestEveryMs: 0, planWaitMs: 20_000, codexAppServerEveryMs: 60_000, claudeCliEveryMs: 60_000,
    log: { warn: say, info: say }, ...over,
  });
  return { svc, logs };
}
const runs = (markerPath: string): number => existsSync(markerPath) ? readFileSync(markerPath, "utf8").trim().split("\n").length : 0;

describe("a refusal in the log", () => {
  test("says the method, Codex's code and which of the known cases it is", () => {
    const said = (code: number, message: string) => refusalFacts("account/rateLimits/read", { code, message });
    expect(said(-32600, "codex account authentication required to read rate limits")).toBe("account/rateLimits/read, code -32600, not signed in to a plan");
    expect(said(-32600, "Not initialized")).toBe("account/rateLimits/read, code -32600, not initialized");
    expect(said(-32600, "Invalid request: unknown variant `account/rateLimits/read`")).toBe("account/rateLimits/read, code -32600, unknown to this version");
    const failed = (rest: string) => refusalFacts("account/rateLimits/read", fetchFailed(rest));
    expect(failed(`GET ${URL_IN_ERROR} failed: 401 Unauthorized; content-type=text/plain; body=x`)).toBe("account/rateLimits/read, code -32603, http 401");
    expect(failed(`GET ${URL_IN_ERROR} failed: 429 Too Many Requests; content-type=text/plain; body=x`)).toBe("account/rateLimits/read, code -32603, http 429");
    expect(failed("no snapshots returned")).toBe("account/rateLimits/read, code -32603, no limits given");
    expect(failed(`error sending request for url (${URL_IN_ERROR})`)).toBe("account/rateLimits/read, code -32603, no connection");
  });

  test("another case is its code alone; Codex's own words are never repeated", () => {
    expect(refusalFacts("initialize", { code: -32001, message: "made-up words", data: { account: "acct-made-up" } })).toBe("initialize, code -32001");
    expect(refusalFacts("initialize", { code: "made-up words" })).toBe("initialize, no code");
    expect(refusalFacts("initialize", null)).toBe("initialize, no code");
  });
});

describe("a Codex that refuses", () => {
  test("its run ends with the refusal, not at the time limit", async () => {
    const codex = fakeCodex(tempDir("bin"), "refused", undefined, fetchFailed(`error sending request for url (${URL_IN_ERROR})`));
    const { svc, logs } = service({ codexExecutable: () => codex.path, appServerTimeoutMs: 15_000 });
    const started = Date.now();
    expect((await svc.sourcePlan("codex")).source).toBe("none");
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(logs).toEqual(["[usage] codex: codex app-server gave no plan reading: read-refused (account/rateLimits/read, code -32603, no connection) {}"]);
  }, 30_000);

  test("the same refusal is said once, another one when it comes, and the plan is read again by itself, asked no more often", async () => {
    const offline = fakeCodex(tempDir("bin"), "refused", undefined, fetchFailed(`error sending request for url (${URL_IN_ERROR})`));
    const signedOut = fakeCodex(tempDir("bin2"), "refused", undefined, { code: -32600, message: "codex account authentication required to read rate limits" });
    const ok = fakeCodex(tempDir("bin3"), "ok", { primary: 12, secondary: 40, resetsAtSec: Math.floor(NOW / 1000) + 86_400 });
    let exe = ok.path, now = NOW;
    const { svc, logs } = service({ codexExecutable: () => exe, now: () => now });
    const ask = async (path: string) => { exe = path; now += 61_000; return svc.sourcePlan("codex"); };
    const first = await ask(ok.path);
    expect(logs).toEqual([]);
    // What was read last stands in, with the time it was read.
    for (let i = 0; i < 3; i++) expect(await ask(offline.path)).toMatchObject({ source: "codex-app-server", at: first.at! });
    now += 30_000; // within the minute: not asked
    await svc.sourcePlan("codex");
    expect(runs(offline.markerPath)).toBe(3);
    await ask(signedOut.path);
    const back = await ask(ok.path);
    expect(back.at).toBe(now);
    expect(runs(ok.markerPath)).toBe(2);
    await ask(offline.path); // a new one, though the words are the first one's
    expect(logs.map((l) => l.replace("[usage] codex: codex app-server gave no plan reading: ", ""))).toEqual([
      "read-refused (account/rateLimits/read, code -32603, no connection) {}",
      "read-refused (account/rateLimits/read, code -32600, not signed in to a plan) {}",
      "[usage] codex: the plan is read again, after 4 without an answer {}",
      "read-refused (account/rateLimits/read, code -32603, no connection) {}",
    ]);
  }, 60_000);

  test("a plan without limits and a program that ends early have words of their own", async () => {
    const free = fakeCodex(tempDir("bin"), "no-windows");
    const one = service({ codexExecutable: () => free.path });
    expect((await one.svc.sourcePlan("codex")).source).toBe("none");
    expect(one.logs[0]).toContain("no plan reading: no-windows");
    const two = service({ codexExecutable: () => "/usr/bin/false" });
    await two.svc.sourcePlan("codex");
    expect(two.logs[0]).toContain("no plan reading: exited (initialize not answered, exit 1)");
  }, 30_000);
});

test("Claude Code's unchanged failure is said once too", async () => {
  const claude = fakeClaude(tempDir("bin"), "no-report");
  let now = NOW;
  const { svc, logs } = service({ claudeExecutable: () => claude.path, now: () => now });
  for (let i = 0; i < 3; i++) { await svc.sourcePlan("claude-code"); now += 61_000; }
  expect(logs).toEqual(["[usage] claude-code: claude /usage gave no plan reading: no-report {}"]);
}, 60_000);
