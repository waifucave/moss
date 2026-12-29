import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeProvider, MemoryStore } from "@waifucave/moss-core";
import { MossClient } from "../src/client";
import { encodeLine, METHODS, PROTOCOL_VERSION } from "@waifucave/moss-protocol";
import { describeWithWinterBinary, MOSS_BIN, testWithMossBinary as sessionTest } from "./helpers/winter-binary";
import { START_MS, startEngine, startHook, type Engine } from "./helpers/engine";
import { rejection } from "./helpers/rejection";
import { until } from "./helpers/settle";

// Fix wave 2 (CLI, Winter Phase 8b): every `session.create` spawns a `winter` child, so the tests
// below that CREATE a session run as `sessionTest` — `test` when `MOSS_RUNTIME_EXECUTABLE` names a
// built binary, `test.skip` otherwise (a FAIL at import under `MOSS_RUNTIME_REQUIRE_BINARY=1`, CI).
// Tests a bare daemon can serve (status, trust, plugins, routines, memory, skills) stay plain `test`.
//
// The settings seed points every session at the in-process `winter-test/echo` double (selected by
// name inside the spawned child; nothing reaches the network) and names the binary for the daemon's
// own resolution (`settings.runtimes.winterExecutable`, the first stop in P8b-2's chain — the env var
// is the second, so either alone would do). Titles are off: the seed's `openai-compatible` provider
// has no key and its endpoint is a closed port, and a titler call against it is pure noise.
const MOSS_SEED = (): Record<string, unknown> => ({
  schemaVersion: 2,
  provider: { type: "openai-compatible", model: "winter-test/echo", baseUrl: "http://127.0.0.1:9/v1" },
  titles: { enabled: false },
  ...(MOSS_BIN ? { runtimes: { winterExecutable: MOSS_BIN, winterIdleTimeoutSec: 10 } } : {}),
});

describe("MossClient", () => {
  // Three engines for all the rows, started before the first one; a row makes its own session, folder, or bad name in one of them and
  // looks only at that.
  //  - `seeded`: no provider named, so daemon.ts auto-detects from the seeded settings (an `openai-compatible` provider with no key: the
  //    agent's model layer is off, which is fine, for the CHILD talks to the model and the seed names the `winter-test/echo` double for it).
  //  - `none`: an explicit `null`, a deterministic no-provider daemon whatever the host has; the seed still names the child's double.
  //  - `fake`: a provider is configured.
  let seeded: Engine, none: Engine, fake: Engine;
  beforeAll(async () => {
    const start = (provider?: FakeProvider | null) => startEngine({
      settings: MOSS_SEED(),
      ...(provider !== undefined ? { agentProvider: provider ? { provider, model: "fake-1" } : null } : {}),
      // The helper the computer tool drives is present (a fake): the tool and its seeded skill are offered only where it is.
      computerUse: { launcher: { installed: () => true, launch: async () => {} } },
    });
    seeded = await start();
    none = await start(null);
    fake = await start(new FakeProvider([]));
  }, startHook(3));
  afterAll(async () => { for (const e of [seeded, none, fake]) await e?.daemon.stop(); }, 60_000);

  // First: it counts the sessions of an engine that has none yet.
  sessionTest("daemonStatus client method round-trip (no provider configured)", async () => {
    const { daemon } = none;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "ds", onEvent: () => {} });
    const before = await client.daemonStatus();
    expect(before).toMatchObject({ socketPath: daemon.socketPath, provider: null, sessionsCount: 0, pluginsCount: 0 });
    expect(typeof before.version).toBe("string");
    expect(before.uptimeMs).toBeGreaterThanOrEqual(0);
    await client.createSession("global");
    const after = await client.daemonStatus();
    expect(after.sessionsCount).toBe(1);
    client.close();
  });

  sessionTest("connect + hello + create + attach + send + receive own event", async () => {
    const { daemon } = seeded;
    const events: any[] = [];
    const client = await MossClient.connect({
      socketPath: daemon.socketPath,
      token: daemon.tokens.harness,
      clientName: "cli-test",
      onEvent: (e) => events.push(e),
    });
    const { sessionId } = await client.createSession("global");
    await client.attach(sessionId);
    await client.send(sessionId, "ping");
    await until(() => events.some((e) => e.type === "user_message" && e.text === "ping"), "the message comes back as an event", 4_000);
    client.close();
  });

  // Review finding (version skew): a FILE attachment stages nothing, so the client learns from the hello answer — before
  // it sends anything — whether the daemon takes an original image path in `images`.
  test("the client reads the daemon's hello features: a current daemon takes original image paths", async () => {
    const { daemon } = seeded;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "cli-test", onEvent: () => {} });
    expect(client.supportsOriginalImagePaths()).toBe(true);
    client.close();
  });

  test("…and an older daemon, whose hello says nothing, does not (the TUI then puts the path in the text)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-oldhello-"));
    const socketPath = join(dir, "old.sock");
    const answer = (features?: string[]) => ({ ok: true, serverVersion: "0.0.1", protocolVersion: PROTOCOL_VERSION, ...(features === undefined ? {} : { features }) });
    const servers: Array<{ stop(): void }> = [];
    try {
      for (const [name, reply, expected] of [["older", answer(), false], ["unrelated features only", answer(["something-else"]), false], ["announced", answer(["image-original-paths"]), true]] as const) {
        const path = `${socketPath}-${name.split(" ")[0]}`;
        const server = Bun.listen({
          unix: path,
          socket: {
            data(socket, chunk) {
              for (const line of new TextDecoder().decode(chunk).split("\n").filter(Boolean)) {
                const req = JSON.parse(line);
                socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: reply })}\n`);
              }
            },
          },
        });
        servers.push(server);
        const client = await MossClient.connect({ socketPath: path, token: "t", clientName: "cli-test", onEvent: () => {} });
        expect({ name, supports: client.supportsOriginalImagePaths() }).toEqual({ name, supports: expected });
        client.close();
      }
    } finally {
      for (const s of servers) s.stop();
    }
  });

  test("bad token raises a clear error", async () => {
    const { daemon } = seeded;
    await expect(MossClient.connect({
      socketPath: daemon.socketPath, token: "wrong", clientName: "x", onEvent: () => {},
    })).rejects.toThrow(/invalid token/);
  });

  sessionTest("client can add a directory and receive directory_added", async () => {
    const { daemon } = seeded;
    const events: any[] = [];
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "cli", onEvent: (e) => events.push(e) });
    const { sessionId } = await client.createSession("global", { cwd: mkdtempSync(join(tmpdir(), "moss-cli-cwd-")) });
    await client.attach(sessionId);
    const extra = mkdtempSync(join(tmpdir(), "moss-cli-extra-"));
    const roots = await client.addDir(sessionId, extra);
    expect(roots).toContain(realpathSync(extra));
    await until(() => events.some((e) => e.type === "directory_added"), "directory_added", 4_000);
    client.close();
  });

  // Live child-transcript view T3: the two thin wrappers over thread.send/agent.stop. Full
  // queued/resumed/unknown-agent coverage already lives at the protocol/core level (T1's
  // server.test.ts) — this just pins the CLIENT's own round-trip (request + zod-validated
  // result), same "unknown agent -> clear rejection" shape client.test.ts already exercises for
  // other RPCs above (no bg-agent fixture is reachable through this file's plain `startDaemon`).
  sessionTest("sendToThread/agentStop against an unknown agent reject with a clear error (client-side round-trip)", async () => {
    const { daemon } = seeded;
    const client = await MossClient.connect({
      socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "cli", onEvent: () => {},
    });
    const { sessionId } = await client.createSession("global");
    await client.attach(sessionId);
    expect(((await rejection(client.sendToThread(sessionId, "ghost", "hi"))) as Error).message).toMatch(/ghost/);
    expect(((await rejection(client.agentStop(sessionId, "ghost"))) as Error).message).toMatch(/ghost/);
    client.close();
  });

  sessionTest("createSession returns trusted; trustDir makes a later create trusted", async () => {
    const { daemon } = seeded;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "t", onEvent: () => {} });
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "moss-cli-trust-")));
    const first = await client.createSession("global", { cwd });
    expect(first.trusted).toBe(false);
    expect(await client.trustDir(cwd)).toBe(true);
    const second = await client.createSession("global", { cwd });
    expect(second.trusted).toBe(true);
    client.close();
  });

  sessionTest("bg client methods round-trip", async () => {
    if (process.platform !== "darwin") { return; }
    const { daemon } = seeded;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "bg", onEvent: () => {} });
    const { sessionId } = await client.createSession("global", { cwd: mkdtempSync(join(tmpdir(), "moss-cli-bg-")), approvalPolicy: "auto" });
    // no tasks yet:
    expect((await client.bgList(sessionId)).length).toBe(0);
    expect((await client.bgKillAll(sessionId)).killed).toBe(0);
    client.close();
  });

  sessionTest("steer/interrupt client methods round-trip", async () => {
    const { daemon } = seeded;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "si", onEvent: () => {} });
    const { sessionId } = await client.createSession("global", { cwd: mkdtempSync(join(tmpdir(), "moss-si-")), approvalPolicy: "auto" });
    // idle interrupt → wasRunning:false
    expect((await client.interrupt(sessionId)).wasRunning).toBe(false);
    // steer with no running turn → injected:false (starts a turn)
    expect((await client.steer(sessionId, "hi")).injected).toBe(false);
    client.close();
  });

  // 2026-10-07: on the MOSS leg `session.compact` asks the session to compact — `/compact` goes through
  // its driver as its next turn — and answers `requested: true` at once (it was a typed
  // `not_supported_on_winter_leg` refusal from the SDK 0.0.4 carry until then).
  sessionTest("compact client method round-trip (the MOSS leg answers requested)", async () => {
    const { daemon } = seeded;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "cc", onEvent: () => {} });
    const { sessionId } = await client.createSession("global", { cwd: mkdtempSync(join(tmpdir(), "moss-cc-")), approvalPolicy: "auto" });
    expect(await client.compact(sessionId)).toEqual({ compacted: false, uptoSeq: 0, summaryChars: 0, requested: true });
    client.close();
  });

  // 5c T3 review regression: since T1, EVERY skills.list response carries the shipped
  // writing-skills builtin (source:"builtin") — this must survive listSkills' SkillsListResult
  // validation (client.ts throws "invalid result from server" on any unparseable element, and
  // z.array() fails wholesale on one), which is exactly how `moss skills` and /skills broke when
  // the wire schema's source enum lagged behind core's SkillMeta.
  test("listSkills client method round-trip: the always-present builtin passes the VALIDATED client path", async () => {
    const { daemon } = seeded;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "sk", onEvent: () => {} });
    const skills = await client.listSkills(process.cwd()); // throws if any element fails schema validation
    // Lane B (2026-09-22): + the truthful session-availability pair (a built-in skill cannot reach a
    // session's runtime child yet) — and it must pass the VALIDATED path, which is this test's point.
    // + the weak-model computer-use skill every boot seeds as a managed copy into sdk/skills (a user-scope skill).
    expect(skills).toEqual([
      { name: "computer-use", description: expect.any(String), source: "user", path: expect.stringMatching(/sdk[\\/]skills[\\/]computer-use[\\/]SKILL\.md$/), loadsInSessions: true },
      { name: "writing-skills", description: expect.any(String), source: "builtin", path: expect.any(String), loadsInSessions: false, sessionNote: expect.any(String) },
    ]);
    client.close();
  });

  // WS-21 made `mcp.add`/`mcp.remove`/`mcp.get` default a missing scope to "local" (which needs a
  // project cwd); the CLI's user-scope doors sent no scope, so `moss mcp add -s user` through a live
  // daemon was refused. A user-scope add/get/remove must round-trip against a real daemon.
  test("mcpAdd/mcpGet/mcpRemove round-trip at USER scope through a live daemon", async () => {
    const { daemon } = seeded;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "mcp", onEvent: () => {} });
    const added = await client.mcpAdd("probe", { type: "http", url: "https://example.invalid/mcp" });
    expect(added).toMatchObject({ ok: true, name: "probe", transport: "http" });
    expect(await client.mcpGet("probe")).toMatchObject({ ok: true, found: true, transport: "http", url: "https://example.invalid/mcp" });
    expect(await client.mcpRemove("probe")).toMatchObject({ ok: true, removed: true });
    expect(await client.mcpGet("probe")).toMatchObject({ found: false });
    client.close();
  });

  test("pluginList client method round-trip (no plugins installed)", async () => {
    const { daemon } = seeded;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "pl", onEvent: () => {} });
    expect(await client.pluginList()).toEqual({ ok: true, plugins: [] });
    client.close();
  });

  // Re-scoped (fix wave 2): this test scripted the ENGINE's `ask_user`/`task_create` tools through a
  // `FakeProvider`, which is not the session's model on the MOSS leg (the child's `AskUserQuestion`
  // reaches the same broker through the question bridge — core's `question-bridge.test.ts` and the
  // chat e2e prove that path; no `winter-test/*` double calls it). What the CLIENT owns is the
  // round-trip: `askUserRespond` against the daemon's broker with nothing pending answers the
  // documented `{ ok: true, alreadyResolved: true }`, and `taskList` on the MOSS leg answers the
  // empty list (the child owns tasks — the recorded 8c carry), both through the validated schemas.
  sessionTest("askUserRespond + taskList client methods round-trip (nothing pending; the child owns tasks on the MOSS leg)", async () => {
    const { daemon } = none;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "aq", onEvent: () => {} });
    const { sessionId } = await client.createSession("global", { cwd: mkdtempSync(join(tmpdir(), "moss-aq-")), approvalPolicy: "auto" });
    const answered = await client.askUserRespond({ sessionId, callId: "q-never-asked", answers: { "Pick one": "B" } });
    expect(answered).toEqual({ ok: true, alreadyResolved: true });
    const list = await client.taskList({ sessionId });
    expect(list).toEqual({ ok: true, tasks: [] });
    client.close();
  });

  // Task 3 (ask_user CC parity): proves the CLI client's askUserRespond ACTUALLY forwards an
  // optional `notes` map over the wire — the protocol/core sides already have their own T1/T2
  // tests, but nothing else exercises client.ts's (hand-written, non-generated) param type, which
  // is what main.ts's new note prompt calls through.
  // Re-scoped (fix wave 2), same reason as above: the `notes` map is proven to be ACCEPTED on the
  // wire (client.ts's hand-written param type → the daemon's `AskUserRespondParams` — an unknown
  // key would be a typed INVALID_PARAMS, not `ok`); the persisted-event mirror is core's own
  // `question-bridge.test.ts` on the MOSS leg.
  sessionTest("askUserRespond forwards optional notes on the wire (accepted by the daemon's param schema)", async () => {
    const { daemon } = none;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "aqn", onEvent: () => {} });
    const { sessionId } = await client.createSession("global", { cwd: mkdtempSync(join(tmpdir(), "moss-aqn-")), approvalPolicy: "auto" });
    const result = await client.askUserRespond({
      sessionId, callId: "q-never-asked", answers: { "Pick one": "B" }, notes: { "Pick one": "went with B because it's simpler" },
    });
    expect(result).toEqual({ ok: true, alreadyResolved: true });
    client.close();
  });

  // Re-pinned (fix wave 2): the MOSS leg's `threadsFor` reports the main thread `running` only
  // while a turn is in flight — a freshly created session is idle, so `completed`.
  sessionTest("threadList client method round-trip (main thread reported from the driver; idle ⇒ completed)", async () => {
    const { daemon } = seeded;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "th", onEvent: () => {} });
    const { sessionId } = await client.createSession("global");
    expect(await client.threadList({ sessionId })).toEqual({ ok: true, threads: [{ threadId: "main", status: "completed" }] });
    client.close();
  });

  // 2026-09-19 (daemon.ts's `providerInfo`, see its own doc comment): `daemon.status`'s `provider`
  // field is derived from `settings.provider.model` (the tag) whenever an internal router is built
  // at all — never from the injected `agentProvider` handle's own id/model — so a DeepSeek/Claude-
  // default home (whose daemon never builds a real `agentProvider`) still reports its real default
  // model instead of `null`. The `seeded` engine ALSO builds a non-null router here (settings
  // are present, so daemon.ts's `else if (settings)` branch fires) — the explicit `null` of `none`
  // is the ONLY thing that forces `provider: null`, so `FakeProvider` below is not load-bearing for
  // the router, just this suite's existing convention for "a provider is configured". Either way the
  // reported identity comes from `MOSS_SEED`'s `provider.model` (`winter-test/echo`), never the
  // FakeProvider's own `"fake"`/`"fake-1"`.
  test("daemonStatus reports the configured provider", async () => {
    const { daemon } = fake;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "dsp", onEvent: () => {} });
    const status = await client.daemonStatus();
    expect(status.provider).toEqual({ id: "winter-test", model: "winter-test/echo" });
    client.close();
  });

  test("quotaState client method round-trip (no provider → inert ok state)", async () => {
    const { daemon } = none;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "qs", onEvent: () => {} });
    expect(await client.quotaState()).toEqual({ kind: "ok", inputTokens: 0, outputTokens: 0 });
    client.close();
  });

  test("trustList/trustRemove client methods round-trip", async () => {
    const { daemon } = none;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "tr", onEvent: () => {} });
    expect(await client.trustList()).toEqual([]);
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "moss-cli-trustlist-")));
    await client.trustDir(dir);
    expect(await client.trustList()).toEqual([dir]);
    expect(await client.trustRemove(dir)).toBe(true);
    expect(await client.trustList()).toEqual([]);
    expect(await client.trustRemove(dir)).toBe(false); // idempotent — already untrusted
    client.close();
  });

  // Phase 4b Task 2: the CLI-facing wrapper over the harness-role plugin.revokeToken RPC (used by
  // `moss plugin disable/remove`). `plugin_tokens` lives in the daemon's own sqlite, which this
  // test doesn't have direct access to (RunningDaemon doesn't expose SessionStore) — but the
  // handler is idempotent for a never-minted id, so the round-trip is fully exercisable without it.
  test("pluginRevokeToken client method round-trips (idempotent on a never-minted id)", async () => {
    const { daemon } = none;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "prt", onEvent: () => {} });
    expect(await client.pluginRevokeToken("never-minted-plugin")).toEqual({ ok: true });
    client.close();
  });

  // Final-review Fix 1: the CLI-facing wrapper over the harness/admin-role plugin.restart RPC
  // (used by `moss plugin restart <id>`). A `FakeProvider` daemon DOES wire a real
  // PluginSupervisor (daemon.ts only builds one `if (agentProvider)`) but this fixture home has no
  // plugins directory, so the supervisor tracks nothing — restarting an id it never saw is exactly
  // `plugin.restart`'s typed NOT_FOUND path (ipc/server.ts), fully exercisable without a real
  // spawned plugin process. The deeper "restarts a circuit-open plugin and it re-spawns" behavior
  // is covered at the ipc/server.ts level (core/test/server.test.ts) with an injected fake spawn.
  test("restartPlugin client method rejects a plugin id the supervisor has never tracked", async () => {
    const { daemon } = fake;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "rsp", onEvent: () => {} });
    expect(((await rejection(client.restartPlugin("never-existed"))) as Error).message).toMatch(/unknown plugin/);
    client.close();
  });

  // Phase 5 routines T3: the four routines.* client methods, round-tripped against a real daemon
  // (its RoutineStore is wired unconditionally, provider or not — daemon.ts's own precedent for
  // peripheral/hardware). Mirrors the shape of the plugin-lifecycle round-trip tests above.
  test("routines client methods round-trip: create, list, update, delete", async () => {
    const { daemon } = none;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "routines", onEvent: () => {} });

    const { routine } = await client.routinesCreate({ spec: "every 30m", prompt: "check inbox" });
    expect(routine.spec).toBe("every 30m");
    expect(routine.policy).toBe("auto");
    expect(routine.enabled).toBe(true);

    expect((await client.routinesList()).routines).toHaveLength(1);

    const updated = await client.routinesUpdate({ id: routine.id, patch: { enabled: false } });
    expect(updated.routine.enabled).toBe(false);

    const deleted = await client.routinesDelete(routine.id);
    expect(deleted).toEqual({ ok: true, removed: true });
    expect((await client.routinesList()).routines).toHaveLength(0);

    client.close();
  });

  test("routinesCreate rejects an invalid spec", async () => {
    const { daemon } = none;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "routines-bad", onEvent: () => {} });
    expect(((await rejection(client.routinesCreate({ spec: "not a spec", prompt: "x" }))) as Error).message).toMatch(/\(code -32602\)/);
    client.close();
  });

  // Phase 5b Task 4: memoryList/memoryRead/memoryDelete round-tripped against a real daemon
  // (its MemoryStore is wired unconditionally, same daemon.ts precedent as RoutineStore above).
  // No `memoryWrite` client method exists (write is tool-only, per the brief — CLI/slash only
  // list/show/rm), so this seeds the fact directly through a second `MemoryStore` instance
  // pointed at the SAME mossHome: both are stateless fact-file readers/writers over the same
  // directory, no in-process cache to desync (memory.ts's own `list`/`read` re-read from disk on
  // every call) — the daemon's own instance sees whatever this one writes.
  //
  // T2 (design doc "dashboard rewire") makes memory.enabled default ON route these RPCs onto
  // MEMDIR files instead (ipc/server.ts's `memoryFileDir`) — since this test seeds the LEGACY
  // store directly, it explicitly disables the new backend so the RPCs still read from where it
  // wrote. Files-backed RPC coverage lives in core's own daemon-memory-rpc.test.ts.
  test("memoryList/memoryRead/memoryDelete round-trip against a real daemon", async () => {
    const { home, daemon } = none;
    // WS-21: `memory.enabled` moved to `sdk/settings.json` as claude's `autoMemoryEnabled` (read live).
    const settings = join(home, "sdk", "settings.json"), before = existsSync(settings) ? readFileSync(settings) : undefined;
    mkdirSync(join(home, "sdk"), { recursive: true });
    writeFileSync(settings, JSON.stringify({ autoMemoryEnabled: false }));
    const seed = new MemoryStore({ mossHome: home, trust: { isTrusted: () => true } });
    const wrote = await seed.write("user", { name: "captain", description: "prefers concise replies", type: "user", body: "Sam prefers short answers." }, { source: "rpc" });
    expect(wrote.ok).toBe(true);

    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "memory", onEvent: () => {} });

    const { facts } = await client.memoryList("user");
    expect(facts).toEqual([{ name: "captain", description: "prefers concise replies", type: "user" }]);

    const { fact } = await client.memoryRead("user", "captain");
    expect(fact).toEqual({ name: "captain", description: "prefers concise replies", type: "user", body: "Sam prefers short answers." });

    await client.memoryDelete("user", "captain");
    expect((await client.memoryList("user")).facts).toEqual([]);
    expect(((await rejection(client.memoryRead("user", "captain"))) as Error).message).toMatch(/not found/);

    client.close();
    // The engine is the other rows' too: its own setting stands again.
    if (before === undefined) rmSync(settings); else writeFileSync(settings, before);
  });

  test("memoryRead rejects an invalid name", async () => {
    const { daemon } = none;
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "memory-bad", onEvent: () => {} });
    expect(((await rejection(client.memoryRead("user", "Not A Valid Slug"))) as Error).message).toMatch(/\(code -32602\)/);
    client.close();
  });

  sessionTest("init prompt reaches the session (canned MOSS.md-generation prompt)", async () => {
    const { INIT_PROMPT } = await import("../src/main");
    expect(INIT_PROMPT).toMatch(/MOSS\.md/i);
    const { daemon } = seeded;
    const events: any[] = [];
    const client = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "init", onEvent: (e) => events.push(e) });
    const { sessionId } = await client.createSession("global", { cwd: mkdtempSync(join(tmpdir(), "moss-init-")), approvalPolicy: "auto" });
    await client.attach(sessionId);
    await client.send(sessionId, INIT_PROMPT);
    await until(() => events.some((e) => e.type === "user_message" && e.text === INIT_PROMPT), "the prompt comes back as an event", 4_000);
    client.close();
  });

  sessionTest("resume continues an existing session (no new session)", async () => {
    const { daemon } = seeded;
    const c1 = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "a", onEvent: () => {} });
    const { sessionId } = await c1.createSession("global", { cwd: mkdtempSync(join(tmpdir(), "r-")), approvalPolicy: "auto" });
    await c1.attach(sessionId); await c1.send(sessionId, "first"); c1.close();
    const seen: any[] = [];
    const c2 = await MossClient.connect({ socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "b", onEvent: (e) => seen.push(e) });
    const tip = (await c2.listSessions()).sessions.find((r: any) => r.sessionId === sessionId)!.lastSeq;
    await c2.attach(sessionId, tip); await c2.send(sessionId, "second");
    await until(() => seen.some((e) => e.type === "user_message" && e.text === "second"), "the second message comes back as an event", 4_000);
    // attach-from-tip (not 0): the historical "first" message must NOT be replayed to the resuming client
    expect(seen.some((e) => e.type === "user_message" && e.text === "first")).toBe(false);
    c2.close();
  });

  // session-activity-hygiene T9 (amendment): `session.list` has always SENT `cwd` — `store.list()`
  // selects it and the handler returns rows verbatim — but `SessionListResult` never declared it, and
  // `validated()`'s safeParse strips every undeclared key. So the field reached the wire and died at
  // this client, silently: `moss agents` could not show a cwd column for data the daemon was already
  // putting on the socket. (Swift's own `WinterClient.listSessions()` reads `s["cwd"]` off the raw
  // JSON and has been consuming it all along — the TS schema was the odd one out.)
  //
  // This is a LIVE round-trip on purpose: a schema unit test would pass the day the daemon stopped
  // populating the field, and a daemon-side test would pass the day the schema stopped declaring it.
  // Only both ends at once prove the value survives.
  sessionTest("session.list round-trips `cwd` through the client's schema validation (T9)", async () => {
    const { daemon } = seeded;
    const client = await MossClient.connect({
      socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "cli-cwd", onEvent: () => {},
    });
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "moss-cli-listcwd-")));
    const { sessionId } = await client.createSession("global", { cwd });
    const withCwd = (await client.listSessions()).sessions.find((s: { sessionId: string }) => s.sessionId === sessionId);
    expect(withCwd!.cwd).toBe(cwd);

    // Absent stays ABSENT — a session created without one must not acquire a fabricated cwd (the
    // store writes NULL, `store.list()` maps it to undefined, and the optional field omits it).
    const { sessionId: bare } = await client.createSession("global");
    const withoutCwd = (await client.listSessions()).sessions.find((s: { sessionId: string }) => s.sessionId === bare);
    expect(withoutCwd!.cwd).toBeUndefined();
    client.close();
  });

  // mac-chat-parity T4 (the T9/`dirs` precedent, applied to `approvalPolicy`): the field is declared
  // in the SAME schema `listSessions()` validates against, so it carries the identical silent-strip
  // hazard — and the identical LIVE round trip is the only thing that closes both ends at once. A
  // schema unit test passes the day the daemon stops populating the field; a daemon-side test passes
  // the day the schema stops declaring it. This one fails on either.
  //
  // Read AFTER a real `session.setPolicy` as well as at create time, because the field's whole
  // purpose is to report what the setter wrote — a row that only ever echoed the creation argument
  // would satisfy a create-only assertion while telling a picker nothing it did not already know.
  describeWithWinterBinary("a session's policy, its runtime up", () => {
    // `session.setPolicy` answers once the session's own runtime has it: that one is up before the row, in the start's time.
    let client: MossClient, plain = "";
    beforeAll(async () => {
      const { daemon } = seeded;
      let answered = false;
      client = await MossClient.connect({
        socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "cli-policy", onEvent: (e) => { answered ||= e.type === "turn_completed" && e.sessionId === plain; },
      });
      ({ sessionId: plain } = await client.createSession("global"));
      await client.attach(plain);
      await client.send(plain, "are you up?");
      await until(() => answered, "the session's runtime started and answered", START_MS);
    }, startHook());
    afterAll(() => client?.close());

    test("session.list round-trips `approvalPolicy` through the client's schema validation (mac-chat-parity T4)", async () => {
      const policyOf = async (id: string) =>
        (await client.listSessions()).sessions.find((s: { sessionId: string }) => s.sessionId === id)!.approvalPolicy;

      const { sessionId } = await client.createSession("global", { approvalPolicy: "bypass" });
      expect(await policyOf(sessionId)).toBe("bypass");

      // The daemon's own default, never absent: a row that omitted its policy would be
      // indistinguishable from an older daemon's, which is the one reading absence is reserved for.
      expect(await policyOf(plain)).toBe("ask");

      await client.setPolicy(plain, "plan");
      expect(await policyOf(plain)).toBe("plan");
    });
  });

  // working-directories T3 (the T9-hygiene precedent, applied to `dirs`): `SessionListResult`'s
  // `dirs` field is declared in the SAME schema `listSessions()` validates against — the risk T9
  // found is exactly this: an undeclared field the daemon already sends dies silently at
  // `validated()`'s safeParse. A schema-only unit test would pass the day the daemon stopped
  // populating `dirs`; a daemon-only test would pass the day the schema stopped declaring it. Only
  // a LIVE round trip through a real daemon + the real client proves the value survives both ends.
  //
  // Also pins the `cwd` alias (`cwd === dirs[0]?.path`) two ways: (1) a GENUINELY pre-branch row —
  // `cwd` set at create time, `dirs` column forced back to NULL by hand (working-directories T6:
  // `session.create` now writes `dirs` DIRECTLY at INSERT time — unlocked — so the lazy migration
  // this pins is reachable only by a row that predates T6; there is no such row in a fresh test
  // daemon, so this test fakes one via a second sqlite connection to the daemon's own index.db,
  // mirroring `session-set-dirs.test.ts`'s identical T6 fix) — and (2) after a REAL `session.setDirs`
  // write, which changes `dirs[0].path` without ever touching the stored `cwd` column
  // (`setDirsRaw`'s own contract) — proving `session.list`'s `cwd` is populated FROM `dirs` at read
  // time, not trusted from that now-stale column.
  sessionTest("session.list round-trips `dirs` through the client's schema validation, cwd kept an alias (working-directories T3)", async () => {
    const { home, daemon } = seeded;
    const client = await MossClient.connect({
      socketPath: daemon.socketPath, token: daemon.tokens.harness, clientName: "cli-dirs", onEvent: () => {},
    });

    // (1) A genuinely pre-branch-style row: `cwd` set at create time, `dirs` column forced NULL.
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "moss-cli-listdirs-")));
    const { sessionId } = await client.createSession("global", { cwd });
    const raw = new Database(join(home, "sessions", "index.db"));
    raw.run("UPDATE sessions SET dirs = NULL WHERE session_id = ?", [sessionId]);
    raw.close();
    const migrated = (await client.listSessions()).sessions.find((s: { sessionId: string }) => s.sessionId === sessionId);
    expect(migrated!.dirs).toEqual([{ path: cwd, locked: true }]);
    expect(migrated!.cwd).toBe(cwd);
    expect(migrated!.cwd).toBe(migrated!.dirs![0]!.path); // the alias, stated as itself

    // (2) A REAL session.setDirs write changes the primary — `dirs` reflects it, and `cwd` (the
    // alias) follows it too, even though `setDirsRaw` never touches the `cwd` column. A FRESH,
    // cwd-LESS session (not the migrated one above): the migrated row's `dirs[0]` derives
    // `locked: true` (T1's `deriveFromCwd`), and `setPrimary` correctly REFUSES over a locked
    // primary (T2) — this proves the write path on a session where it's actually legal to write.
    const { sessionId: bareId } = await client.createSession("global");
    const newPrimary = realpathSync(mkdtempSync(join(tmpdir(), "moss-cli-listdirs-2-")));
    const written = await client.sessionSetDirs({ sessionId: bareId, op: "setPrimary", path: newPrimary });
    expect(written.dirs).toEqual([{ path: newPrimary, locked: false }]);
    const afterWrite = (await client.listSessions()).sessions.find((s: { sessionId: string }) => s.sessionId === bareId);
    expect(afterWrite!.dirs).toEqual([{ path: newPrimary, locked: false }]);
    expect(afterWrite!.cwd).toBe(newPrimary);

    // Absent stays ABSENT for a chat session — `dirs` applies to code/cowork only (same
    // participation gate as `activity`), mirroring the `cwd` test's own bare-session absence check.
    const chatCreate = await client.request(METHODS.sessionCreate, { scope: "global", mode: "chat" });
    const chatRow = (await client.listSessions()).sessions.find((s: { sessionId: string }) => s.sessionId === chatCreate.sessionId);
    expect(chatRow!.dirs).toBeUndefined();
    client.close();
  });
});

describe("MossClient against a hostile/fake server", () => {
  test("skips unknown future event types and times out hung requests", async () => {
    const sock = join(mkdtempSync(join(tmpdir(), "moss-fake-")), "fake.sock");
    Bun.listen({
      unix: sock,
      socket: {
        data(s, chunk) {
          for (const line of new TextDecoder().decode(chunk).split("\n").filter(Boolean)) {
            const msg = JSON.parse(line);
            if (msg.method === METHODS.hello) {
              s.write(encodeLine({ jsonrpc: "2.0", id: msg.id, result: { ok: true, serverVersion: "fake", protocolVersion: PROTOCOL_VERSION } }));
              // immediately push an unknown future event, then a known one:
              s.write(encodeLine({ jsonrpc: "2.0", method: METHODS.event, params: { type: "quantum_flux", seq: 1, sessionId: "s_x", ts: 1 } }));
              s.write(encodeLine({ jsonrpc: "2.0", method: METHODS.event, params: { type: "session_created", seq: 1, sessionId: "s_x", ts: 1, scope: "global" } }));
            }
            // all other requests: never answer (hang)
          }
        },
      },
    });
    const events: any[] = [];
    const client = await MossClient.connect({
      socketPath: sock, token: "t", clientName: "fc", timeoutMs: 200, onEvent: (e) => events.push(e),
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(events).toHaveLength(1); // future event skipped, known one delivered
    expect(events[0].type).toBe("session_created");
    await expect(client.request(METHODS.sessionList)).rejects.toThrow("MOSS did not answer in time");
    client.close();
  });

  // orb-regressions fix round 1 (2026-07-29), review finding I1 — the TS twin of the WinterKit bug.
  //
  // `request(method, params?)` builds `encodeLine({jsonrpc, id, method, params})`, and
  // `JSON.stringify` DROPS a key whose value is `undefined` — so a params-less call emitted
  // `{"jsonrpc":"2.0","id":N,"method":"session.list"}` with no `params` key at all, character-for-
  // character the frame that killed the orb from Swift. It has one live params-less caller today
  // (`listSessions()`), which survived only because `session.list`'s handler happens not to call
  // `parseParams`. Any no-argument method the CLI calls without params — or a schema growing onto
  // `session.list` — would have reproduced `-32602 invalid params: (root)` in the CLI/TUI while
  // both Swift suites stayed green. Pinned on the WIRE (not end-to-end against a daemon) so this
  // stays RED for a CLI-only regression even though the daemon now normalizes `params ?? {}` too.
  test("a params-less request still puts an empty params object on the wire", async () => {
    const sock = join(mkdtempSync(join(tmpdir(), "moss-fake-params-")), "fake.sock");
    const lines: any[] = [];
    Bun.listen({
      unix: sock,
      socket: {
        data(s, chunk) {
          for (const line of new TextDecoder().decode(chunk).split("\n").filter(Boolean)) {
            const msg = JSON.parse(line);
            lines.push(msg);
            if (msg.method === METHODS.hello) {
              s.write(encodeLine({ jsonrpc: "2.0", id: msg.id, result: { ok: true, serverVersion: "fake", protocolVersion: PROTOCOL_VERSION } }));
            } else if (msg.method === METHODS.sessionList) {
              s.write(encodeLine({ jsonrpc: "2.0", id: msg.id, result: { sessions: [] } }));
            } else {
              s.write(encodeLine({ jsonrpc: "2.0", id: msg.id, result: {} }));
            }
          }
        },
      },
    });
    const client = await MossClient.connect({ socketPath: sock, token: "t", clientName: "v", timeoutMs: 500, onEvent: () => {} });

    await client.listSessions();                 // the one live params-less caller
    await client.request(METHODS.sessionDispatch); // a no-argument method with a real z.object({})

    const listFrame = lines.find((l) => l.method === METHODS.sessionList);
    const dispatchFrame = lines.find((l) => l.method === METHODS.sessionDispatch);
    expect(listFrame).toBeTruthy();
    expect(dispatchFrame).toBeTruthy();
    // `"params" in frame` is the assertion that matters — JSON.stringify drops undefined values,
    // so a missing key is exactly the pre-fix wire shape.
    expect("params" in listFrame).toBe(true);
    expect(listFrame.params).toEqual({});
    expect("params" in dispatchFrame).toBe(true);
    expect(dispatchFrame.params).toEqual({});
    client.close();
  });

  test("client rejects a malformed result for a validated method", async () => {
    const sock = join(mkdtempSync(join(tmpdir(), "moss-fake2-")), "fake.sock");
    Bun.listen({
      unix: sock,
      socket: {
        data(s, chunk) {
          for (const line of new TextDecoder().decode(chunk).split("\n").filter(Boolean)) {
            const msg = JSON.parse(line);
            if (msg.method === METHODS.hello) {
              s.write(encodeLine({ jsonrpc: "2.0", id: msg.id, result: { ok: true, serverVersion: "fake", protocolVersion: PROTOCOL_VERSION } }));
            } else if (msg.method === METHODS.sessionCreate) {
              s.write(encodeLine({ jsonrpc: "2.0", id: msg.id, result: { sessionned: 42 } })); // wrong shape
            }
          }
        },
      },
    });
    const client = await MossClient.connect({ socketPath: sock, token: "t", clientName: "v", timeoutMs: 500, onEvent: () => {} });
    await expect(client.createSession("global")).rejects.toThrow(/invalid result/);
    client.close();
  });
});
