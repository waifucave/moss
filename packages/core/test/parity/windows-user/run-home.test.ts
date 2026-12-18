// Parity rows: a session's run home on Windows, for a STANDARD user (no Developer Mode, no elevation), where a plain
// symbolic link is refused (EPERM). Every session needs a run home (`requireRunHome`), so a run home that cannot be
// built is a session that cannot start. The rows run on windows-latest as a fresh standard user (the parity workflow's
// "windows (standard user)" job); off Windows they skip. Each prints one evidence line.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as moss from "@waifucave/clover-agent-sdk";
import { WINTER_BRAND } from "@waifucave/clover-agent-sdk";
import type { Options, Query } from "@waifucave/clover-agent-sdk";

import { ApprovalBroker } from "../../../src/agent/approvals";
import { PermissionGate } from "../../../src/agent/gate";
import { QuestionBroker } from "../../../src/agent/questions";
import { FileSecretStore } from "../../../src/auth/secret-store";
import { CORE_BRAND } from "../../../src/runtime-sdk/brand";
import { globalConfigFileNameOf } from "../../../src/runtime-sdk/host/run-home/mcp";
import { buildRunHome, createInMemoryRuntimeDirectoryStore, createRuntimeSdkHost } from "../../../src/runtime-sdk/host";
import { createMossSessionDrivers } from "../../../src/runtime-sdk/session-driver";
import { recoverRunRoots } from "../../../src/runtime-state/root-recovery";
import { openRuntimeStateDb, ProjectionCheckpoints, RuntimeSessionRecords } from "../../../src/runtime-state";
import type { WinterRuntimeSdk } from "../../../src/runtime-sdk/create";
import { SessionHub } from "../../../src/sessions/hub";
import { SessionStore } from "../../../src/sessions/store";
import type { Settings } from "../../../src/settings";
import { recordedRunHomes } from "../../helpers/run-homes";
import { cleanupRunHomeBeds, inputFor, put, runHomeBed } from "../../runtime-sdk/host/run-home/support";

// ROWS_EVERYWHERE lifts the skip for a local check on another OS (symlinks are fine there, so the rows pass).
// The instructions file and the config file are the engine's own brand's names (what `inputFor` builds with).
const INSTRUCTIONS = WINTER_BRAND.instructionsFile;
const GLOBAL_CONFIG = globalConfigFileNameOf(WINTER_BRAND);
const here = process.platform === "win32" || process.env.PARITY_ROWS_EVERYWHERE === "1";

afterAll(cleanupRunHomeBeds);

describe.skipIf(!here)("a standard user's run home on Windows", () => {
  test("a standard user's run home is built", async () => {
    const bed = runHomeBed("wu");
    put(join(bed.sdk, INSTRUCTIONS), "dummy user instructions\n");
    mkdirSync(join(bed.sdk, "skills", "x"), { recursive: true });
    put(join(bed.sdk, "skills", "x", "SKILL.md"), "dummy skill\n");
    put(join(bed.sdk, "commands", "c.md"), "dummy command\n");
    put(join(bed.sdk, "rules", "r.md"), "dummy rule\n");
    const run = await buildRunHome(inputFor(bed));
    const entries = readdirSync(run.dir).sort();
    for (const name of ["tasks", "file-history", "teams", "agent-memory", "workflows", "projects", "skills", "commands", "rules", "CLAUDE.md", ".claude.json", "settings.json"]) {
      expect([name, existsSync(join(run.dir, name))]).toEqual([name, true]);
    }
    expect(readFileSync(join(run.dir, "skills", "x", "SKILL.md"), "utf8")).toBe("dummy skill\n");
    expect(readFileSync(join(run.dir, "commands", "c.md"), "utf8")).toBe("dummy command\n");
    expect(readFileSync(join(run.dir, "rules", "r.md"), "utf8")).toBe("dummy rule\n");
    console.log(`parity run-home built: platform=${process.platform} entries=${entries.length} (${entries.join(",")})`);
    await run.dispose();
  });

  test("a file written through the run home's tasks folder lands in sdk/tasks", async () => {
    const bed = runHomeBed("wu");
    const run = await buildRunHome(inputFor(bed));
    mkdirSync(join(run.dir, "tasks", "t1"), { recursive: true });
    writeFileSync(join(run.dir, "tasks", "t1", "x.json"), "dummy-task");
    writeFileSync(join(run.dir, "projects", "p.txt"), "dummy-project");
    const landedTask = readFileSync(join(bed.sdk, "tasks", "t1", "x.json"), "utf8");
    const landedProject = readFileSync(join(bed.sdk, "projects", "p.txt"), "utf8");
    expect(landedTask).toBe("dummy-task");
    expect(landedProject).toBe("dummy-project");
    console.log(`parity run-home write-through: sdk/tasks/t1/x.json="${landedTask}" sdk/projects/p.txt="${landedProject}"`);
    await run.dispose();
  });

  test("removing the run home leaves sdk/ and its files in place", async () => {
    const bed = runHomeBed("wu");
    put(join(bed.sdk, "tasks", "keep.txt"), "dummy-keep");
    put(join(bed.sdk, "projects", "k", "s.jsonl"), "dummy-transcript");
    put(join(bed.sdk, "skills", "x", "SKILL.md"), "dummy skill\n");
    put(join(bed.sdk, "rules", "r.md"), "dummy rule\n");
    const run = await buildRunHome(inputFor(bed));
    const projects = lstatSync(join(run.dir, "projects"));
    const skill = lstatSync(join(run.dir, "skills", "x"));
    await run.dispose();
    expect(existsSync(run.dir)).toBe(false);
    expect(readFileSync(join(bed.sdk, "tasks", "keep.txt"), "utf8")).toBe("dummy-keep");
    expect(readFileSync(join(bed.sdk, "projects", "k", "s.jsonl"), "utf8")).toBe("dummy-transcript");
    expect(readFileSync(join(bed.sdk, "skills", "x", "SKILL.md"), "utf8")).toBe("dummy skill\n");
    expect(readFileSync(join(bed.sdk, "rules", "r.md"), "utf8")).toBe("dummy rule\n");
    expect(existsSync(join(bed.sdk, "tasks")) && existsSync(join(bed.sdk, "file-history"))).toBe(true);
    console.log(`parity run-home removal: run folder gone, sdk files kept (tasks/keep.txt, projects/k/s.jsonl, skills/x/SKILL.md, rules/r.md); lstat(projects) isSymbolicLink=${projects.isSymbolicLink()} isDirectory=${projects.isDirectory()}; lstat(skills/x) isSymbolicLink=${skill.isSymbolicLink()} isDirectory=${skill.isDirectory()}`);
  });

  test("CLAUDE.md and .claude.json in the run home read the generated files", async () => {
    const bed = runHomeBed("wu");
    put(join(bed.sdk, INSTRUCTIONS), "dummy user instructions\n");
    const run = await buildRunHome(inputFor(bed));
    const generated = readFileSync(join(run.dir, INSTRUCTIONS), "utf8");
    expect(generated).toContain("dummy user instructions");
    expect(readFileSync(join(run.dir, "CLAUDE.md"), "utf8")).toBe(generated);
    const config = readFileSync(join(run.dir, GLOBAL_CONFIG), "utf8");
    expect(config.length).toBeGreaterThan(2);
    expect(readFileSync(join(run.dir, ".claude.json"), "utf8")).toBe(config);
    console.log(`parity run-home generated files: CLAUDE.md ${generated.length} bytes == ${INSTRUCTIONS}; .claude.json ${config.length} bytes == ${GLOBAL_CONFIG}`);
    await run.dispose();
  });

  test("the boot sweep removes a run folder and leaves sdk/ in place", async () => {
    const bed = runHomeBed("wu");
    put(join(bed.sdk, "tasks", "keep.txt"), "dummy-keep");
    put(join(bed.sdk, "projects", "k", "s.jsonl"), "dummy-transcript");
    put(join(bed.sdk, "skills", "x", "SKILL.md"), "dummy skill\n");
    const run = await buildRunHome(inputFor(bed)); // a crashed incarnation's folder: built, never disposed
    const scan = mkdtempSync(join(tmpdir(), "moss-parity-scan-"));
    const rs = openRuntimeStateDb(bed.home);
    const reconciled: string[] = [];
    try {
      const report = await recoverRunRoots({ home: bed.home, rs, reconcile: async (root) => { reconciled.push(root); return "clean"; }, claudeResumeScanRoot: scan });
      expect(existsSync(run.dir)).toBe(false);
      expect(report.runFolders.noWorkingCopy).toBe(1);
      expect(reconciled).toEqual([]);
      expect(readFileSync(join(bed.sdk, "tasks", "keep.txt"), "utf8")).toBe("dummy-keep");
      expect(readFileSync(join(bed.sdk, "projects", "k", "s.jsonl"), "utf8")).toBe("dummy-transcript");
      expect(readFileSync(join(bed.sdk, "skills", "x", "SKILL.md"), "utf8")).toBe("dummy skill\n");
      console.log(`parity boot sweep: run folder removed (noWorkingCopy=${report.runFolders.noWorkingCopy}, failed=${report.runFolders.failed}, reconciled=${reconciled.length}); sdk tasks, projects and skills files kept`);
    } finally {
      rs.close();
      rmSync(scan, { recursive: true, force: true });
    }
  });
});

// ---- a test session through the session-create path (the fake child; no engine, no worker) --------------------------

type Frame = Record<string, unknown>;

/** The child's wire, minimal: an init frame, then it waits until the prompt closes. */
class IdleQuery {
  private readonly buffer: Frame[] = [];
  private waiter: ((r: IteratorResult<Frame>) => void) | undefined;
  private done = false;
  readonly messaging = {
    listReachable: async () => [], deliver: async () => { throw new Error("never"); }, steerChild: async () => { throw new Error("never"); },
    resumeChild: async () => { throw new Error("never"); }, subscribeIdle: async () => { throw new Error("never"); }, senderClass: async () => "prompts" as const,
    readNotifications: async () => ({ notifications: [], remaining: 0 }), onIdleNotice: () => () => {},
  };
  constructor(prompt: AsyncIterable<string>, readonly options: Options) {
    options.abortController?.signal.addEventListener("abort", () => this.finish());
    void (async () => { for await (const _ of prompt) { /* no turn is sent */ } this.finish(); })();
    this.buffer.push({ type: "system", subtype: "init", session_id: options.resume ?? options.sessionId, model: "winter-test/echo", tools: [], cwd: options.cwd });
  }
  private finish(): void { this.done = true; const w = this.waiter; this.waiter = undefined; w?.({ value: undefined as never, done: true }); }
  next(): Promise<IteratorResult<Frame>> {
    const b = this.buffer.shift();
    if (b !== undefined) return Promise.resolve({ value: b, done: false });
    if (this.done) return Promise.resolve({ value: undefined as never, done: true });
    return new Promise((resolve) => { this.waiter = resolve; });
  }
  return(): Promise<IteratorResult<Frame>> { this.finish(); return Promise.resolve({ value: undefined as never, done: true }); }
  throw(e: unknown): Promise<IteratorResult<Frame>> { this.finish(); return Promise.reject(e); }
  [Symbol.asyncIterator](): this { return this; }
  async interrupt(): Promise<void> {}
  async setModel(): Promise<void> {}
  async supportedAgents() { return []; }
}

describe.skipIf(!here)("a standard user's session on Windows", () => {
  test("a standard user's test session starts", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-parity-session-")));
    // A coding folder inside MOSS's own folder is refused, so the working folder is a folder of its own.
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "moss-parity-work-")));
    const store = new SessionStore(home);
    const hub = new SessionHub(store);
    const rs = openRuntimeStateDb(home);
    const records = new RuntimeSessionRecords(rs);
    const checkpoints = new ProjectionCheckpoints(rs);
    const queries: IdleQuery[] = [];
    const sdk = createRuntimeSdkHost({
      sdk: { ...moss, query: (({ prompt, options }: { prompt: AsyncIterable<string>; options: Options }) => { const q = new IdleQuery(prompt, options); queries.push(q); options.spawnClaudeCodeProcess?.({} as never); return q as unknown as Query; }) as unknown as typeof moss.query },
      brand: CORE_BRAND,
      directoryStore: createInMemoryRuntimeDirectoryStore(),
      home,
      requireRunHome: true,
    });
    const runtime = { sdk, spawnHookFor: () => ({ pathToClaudeCodeExecutable: join(home, "moss-fake") }), trackQuery: () => {}, untrack: () => {} } as unknown as WinterRuntimeSdk;
    const settings = { runtimes: { winterLeg: { chat: true, dispatch: false, code: false }, winterIdleTimeoutSec: 10 } } as unknown as Settings;
    const runHomes = recordedRunHomes(home);
    const drivers = createMossSessionDrivers({
      home, settings: () => settings, runtime, records, checkpoints, store, hub,
      secrets: new FileSecretStore(join(home, "secrets.json")),
      buildSessionCapabilities: () => ({}),
      approvals: new ApprovalBroker(), questions: new QuestionBroker(), gate: new PermissionGate(),
      rootsOf: () => [], tmpDirOf: () => home, outDirOf: () => home, memoryKeyOf: () => "k",
      idleTimeoutMs: () => 60_000, endGraceMs: 20, log: () => {},
      runHome: runHomes.deps,
    });
    try {
      const sid = store.createSession("t", { mode: "chat", model: "winter-test/echo", cwd });
      const session = await drivers.create(sid);
      expect(runHomes.built).toHaveLength(1);
      expect(queries).toHaveLength(1);
      const dir = runHomes.built[0]!.dir;
      expect(existsSync(join(dir, "tasks")) && existsSync(join(dir, "projects"))).toBe(true);
      console.log(`parity session start: the child was started on run home ${runHomes.built[0]!.runId.slice(0, 8)}, folders ${readdirSync(dir).length}`);
      await session.end();
    } finally {
      drivers.beginShutdown?.();
      await drivers.endAll();
      try { store.close(); } catch { /* closed */ }
      try { rs.close(); } catch { /* closed */ }
      rmSync(home, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
