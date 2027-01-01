// What the agent runtime keeps of a conversation (the whole of it, under the runtime's own ids) goes when the person deletes the conversation:
// every agent session it ever had, its side chats' and its agents' too, a chat's with its versions, a bot's. Another conversation's stay,
// also where one was copied from the other. What can't be removed is said to be there still.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, relative } from "node:path";
import type { Options } from "@waifucave/clover-agent-sdk";
import { World, waitFor } from "../../agents/tests/world";
import { MOSS_CODE_ID, MossCodeBackend } from "../../agents/moss-code/backend";
import { beganSessions, noteAgentSession, readAgentRecord, writeAgentRecord } from "../../agents/records";
import { storeHomeFor } from "../../agent/paths";
import { chatFolderOf, chatsRootOf, receivedRootOf } from "../../bots/staged-files";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { CardOpener, MethodContext } from "../../devices/rpc";
import { runtimeSessionTemp } from "../../fence/runtime-sockets";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { DurableSessionHost } from "../../sessions/durable-host";
import { sessionLogPath } from "../../sessions/ids";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { agentSessionsOf, leftBehind, removeSavedSession } from "../agent-sessions";
import { clearLeftBehind, finishSessionDeletions, LeftBehind } from "../session-files";
import { deleteSession, sessionDeletionMethods, type SessionDeletionMethodsDeps } from "../session-rpc";
import { tombstoneBot, tombstoneSessions } from "../tombstones";

setDefaultTimeout(60_000);
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

const SUFFIXES = [".jsonl", ".provider-state.jsonl", ".permission-journal.jsonl", ".summary.json", ".lock"];
const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** The runtime's files of a saved session, as it leaves them; `cwd` is where it ran. */
function saved(home: string, id: string, folder = "-project", cwd = "/project"): void {
  const dir = join(storeHomeFor(home), "projects", folder);
  mkdirSync(join(dir, id, "subagents"), { recursive: true });
  for (const s of SUFFIXES) writeFileSync(join(dir, `${id}${s}`), `${JSON.stringify({ type: "user", cwd, message: "SENTINEL" })}\n`);
  writeFileSync(join(dir, id, "subagents", "agent-1.jsonl"), "SENTINEL");
}
/** Every path under `root` whose own name holds `needle`. */
function named(root: string, needle: string): string[] {
  return (readdirSync(root, { recursive: true }) as string[]).filter((p) => p.split(/[\\/]/).at(-1)!.includes(needle)).map((p) => relative(".", p));
}

function world() {
  const home = mkdtempSync(join(tmpdir(), "moss-saved-del-"));
  const clock = new FakeClock({ start: 1_800_000_000_000 });
  const host = new DurableSessionHost({ home, clock, approvals: new FakeApprovalBroker({ clock }), warn: () => {}, computer: "Studio" });
  cleanups.push(() => { for (const d of [home, receivedRootOf(home), chatsRootOf(home)]) rmSync(d, { recursive: true, force: true }); }, () => host.close());
  const logged: string[] = [];
  const deps: SessionDeletionMethodsDeps & { files: { deleteRuntimeTranscript(id: string): Promise<unknown> } } = {
    home, host, openCard: (async () => ({ allowed: Promise.resolve(false) })) as CardOpener, log: (l) => logged.push(l),
    files: { deleteRuntimeTranscript: async (id: string) => removeSavedSession(home, id) },
  };
  const open = (id: string, o: Partial<Parameters<DurableSessionHost["open"]>[0]> = {}) => host.open({ id, kind: "coding", computer: "Studio", backend: MOSS_CODE_ID, root: "home/Studio/project", ...o }, new FakeSessionDriver());
  /** The session's record, as an agent that started writes it; the last one is what it goes on with. */
  const ran = (id: string, ...agentSessions: string[]) => {
    const path = sessionLogPath(home, undefined, id);
    let seq = readFileSync(path, "utf8").trim().split("\n").length;
    for (const agentSessionId of agentSessions) writeFileSync(path, `${JSON.stringify({ type: "driver", event: { type: "agent_started", agentSessionId }, seq: seq++, sessionId: id, ts: 1 })}\n`, { flag: "a" });
    for (const s of agentSessions) saved(home, s);
    writeAgentRecord(home, { v: 1, sessionId: id, backend: MOSS_CODE_ID, computer: "Studio", root: "home/Studio/project", startedAt: 1, agentSessionId: agentSessions.at(-1)! });
  };
  return { home, host, clock, deps, logged, open, ran };
}
const left = (home: string) => (existsSync(join(storeHomeFor(home), "projects")) ? readdirSync(join(storeHomeFor(home), "projects"), { recursive: true }) as string[] : []).filter((f) => /\.jsonl$/.test(f) && !f.includes("subagents")).map((f) => f.split(/[\\/]/).at(-1)!.split(".")[0]!).filter((v, i, a) => a.indexOf(v) === i).sort();

describe("deleting a conversation takes what the agent runtime keeps of it", () => {
  test("every agent session it ever had, also one whose id was written over, with its side chats' and its agents'; another's in the same folder stays", async () => {
    const w = world();
    w.open("agent_main");
    w.host.duplicate("agent_main", "agent_side", undefined, { side: true });
    w.open("agent_child", { kind: "agent", parent: "agent_main" });
    w.open("agent_other");
    w.ran("agent_main", uuid(1), uuid(2));
    w.ran("agent_side", uuid(3));
    w.ran("agent_child", uuid(4));
    w.ran("agent_other", uuid(5));
    noteAgentSession(w.home, "agent_main", uuid(6)); // one its record never named: the local model's
    saved(w.home, uuid(6));
    const gone = await deleteSession(w.deps, "agent_main");
    expect(gone.sort()).toEqual(["agent_child", "agent_main", "agent_side"]);
    expect(left(w.home)).toEqual([uuid(5)]);
    for (const id of [uuid(1), uuid(2), uuid(3), uuid(4), uuid(6)]) expect(named(w.home, id)).toEqual([]);
    expect(named(w.home, uuid(5))).toHaveLength(SUFFIXES.length + 1);
    expect(beganSessions(w.home, "agent_main")).toEqual([]);
    // The last one of the folder takes the folder, whose name says where it ran.
    await deleteSession(w.deps, "agent_other");
    expect(readdirSync(join(storeHomeFor(w.home), "projects"))).toEqual([]);
  });

  test("its temp folders go wherever they lie, also one named after another folder than the conversation's (its folder was changed); others' stay", async () => {
    const w = world(), changed = join(w.home, "changed-to"), other = join(w.home, "other");
    for (const d of [changed, other]) mkdirSync(d);
    saved(w.home, uuid(1));
    const temp = (cwd: string, n: number) => runtimeSessionTemp({ cwd, sessionId: uuid(n), brand: buildCoreBrand(undefined, w.home) })!;
    const gone = [temp(w.home, 1), temp(changed, 1)], stays = temp(changed, 2);
    for (let i = 0; i < 100; i++) mkdirSync(join(dirname(dirname(stays)), `-tmp-other-${i}`, uuid(3)), { recursive: true });
    await removeSavedSession(w.home, uuid(1));
    expect(gone.map(existsSync)).toEqual([false, false]);
    expect(existsSync(dirname(gone[0]!))).toBe(false); // nothing else was in it
    expect(existsSync(stays)).toBe(true);
    expect(left(w.home)).toEqual([]);
  });

  test("a session resumed over an update: the folder the older MOSS left goes with it too, and another session's in the same project stays", async () => {
    const w = world();
    saved(w.home, uuid(1));
    const temp = runtimeSessionTemp({ cwd: w.home, sessionId: uuid(1), brand: buildCoreBrand(undefined, w.home) })!;
    const who = `moss-${process.getuid?.() ?? userInfo().username}`;
    const old = (n: number) => join(realpathSync(process.env.MOSS_TMPDIR!), who, who, "-Users-somebody-project", uuid(n));
    for (const n of [1, 2]) { mkdirSync(join(old(n), "scratchpad"), { recursive: true }); writeFileSync(join(old(n), "scratchpad", "plan.txt"), "plan"); }
    await removeSavedSession(w.home, uuid(1));
    expect([temp, old(1), old(2)].map(existsSync)).toEqual([false, false, true]);
    expect(left(w.home)).toEqual([]);
  });

  test("a chat goes with its other versions, whichever of them is deleted", async () => {
    for (const first of ["agent_chat", "agent_later"]) {
      const w = world();
      w.open("agent_chat", { chat: {} });
      w.host.duplicate("agent_chat", "agent_later", undefined, { upTo: 0, version: { root: "agent_chat", from: "agent_chat", at: 0 } });
      w.ran("agent_chat", uuid(1));
      w.ran("agent_later", uuid(2));
      expect((await deleteSession(w.deps, first)).sort()).toEqual(["agent_chat", "agent_later"]);
      expect(left(w.home)).toEqual([]);
    }
  });

  test("one copied from another: each takes its own, and the other's stays", async () => {
    for (const first of ["agent_one", "agent_copy"]) {
      const w = world();
      w.open("agent_one");
      await w.host.stop("agent_one", "stopped");
      w.ran("agent_one", uuid(1), uuid(2));
      const again = new DurableSessionHost({ home: w.home, clock: w.clock, approvals: new FakeApprovalBroker({ clock: w.clock }), warn: () => {}, computer: "Studio" });
      cleanups.push(() => again.close());
      again.duplicate("agent_one", "agent_copy", "One (copy)");
      saved(w.home, uuid(3));
      writeAgentRecord(w.home, { v: 1, sessionId: "agent_copy", backend: MOSS_CODE_ID, computer: "Studio", root: "home/Studio/project", startedAt: 1, agentSessionId: uuid(3) });
      const deps = { ...w.deps, host: again };
      await deleteSession(deps, first);
      expect(left(w.home)).toEqual(first === "agent_one" ? [uuid(3)] : [uuid(1), uuid(2)]);
      await deleteSession(deps, first === "agent_one" ? "agent_copy" : "agent_one");
      expect(left(w.home)).toEqual([]);
    }
  });

  test("one copied from another whose record can't be read now: the saved sessions both name stay", async () => {
    const w = world();
    w.open("agent_one");
    await w.host.stop("agent_one", "stopped");
    w.ran("agent_one", uuid(1), uuid(2));
    const again = new DurableSessionHost({ home: w.home, clock: w.clock, approvals: new FakeApprovalBroker({ clock: w.clock }), warn: () => {}, computer: "Studio" });
    cleanups.push(() => again.close());
    again.duplicate("agent_one", "agent_copy", "One (copy)");
    const log = sessionLogPath(w.home, undefined, "agent_one");
    renameSync(log, `${log}-aside`);
    symlinkSync(log, log);
    await deleteSession({ ...w.deps, host: again }, "agent_copy");
    expect(left(w.home)).toEqual([uuid(1), uuid(2)]);
    rmSync(log);
    renameSync(`${log}-aside`, log);
  });

  test("a stop in the middle: the journal holds what only its record named, and the next start removes it", async () => {
    const w = world();
    w.open("agent_main");
    w.ran("agent_main", uuid(1), uuid(2));
    const stopped = { ...w.deps, files: { deleteRuntimeTranscript: async () => { throw new Error("the engine stopped"); } } };
    await expect(deleteSession(stopped, "agent_main")).rejects.toBeInstanceOf(LeftBehind);
    expect(left(w.home)).toEqual([uuid(1), uuid(2)]);
    expect(await finishSessionDeletions({ home: w.home, ...w.deps.files })).toBe(1);
    expect(left(w.home)).toEqual([]);
    expect(await finishSessionDeletions({ home: w.home, ...w.deps.files })).toBe(0);
  });
});

describe("what can't be removed is not said to be gone", () => {
  const TERMINAL = { caller: { kind: "user", client: "cli" } } as unknown as MethodContext;
  const APP = { caller: { kind: "user", client: "app" } } as unknown as MethodContext;
  const busy = async () => { throw new Error("busy"); };

  test("in the terminal the person hears that files are left, and the session is off the list", async () => {
    const w = world();
    w.open("agent_main");
    w.ran("agent_main", uuid(1));
    const remove = sessionDeletionMethods({ ...w.deps, files: { deleteRuntimeTranscript: busy } })["session.delete"]!;
    await expect(remove({ id: "agent_main", confirm: true }, TERMINAL)).rejects.toThrow("some of its files couldn't be removed");
    expect(w.host.get("agent_main")).toBeUndefined();
    expect(readAgentRecord(w.home, "agent_main")?.agentSessionId).toBe(uuid(1)); // what names them stays with them
  });

  test("in the app a second card says so, and its yes tries again", async () => {
    const w = world();
    w.open("agent_main");
    w.ran("agent_main", uuid(1));
    let fails = true;
    const titles: string[] = [], answers: ((ok: boolean) => void)[] = [];
    const openCard = (async (card: { fields: { title: { text: string } } }) => {
      titles.push(card.fields.title.text);
      return { card: `card_${titles.length}`, allowed: new Promise<boolean>((r) => answers.push(r)) };
    }) as unknown as CardOpener;
    const remove = sessionDeletionMethods({ ...w.deps, openCard, files: { deleteRuntimeTranscript: async (id) => (fails ? busy() : removeSavedSession(w.home, id)) } })["session.delete"]!;
    expect(await remove({ id: "agent_main" }, APP)).toMatchObject({ applied: false });
    answers[0]!(true);
    await waitFor(() => titles.length === 2, "the second card");
    expect(titles).toEqual(["Delete this session?", "Some of its files couldn't be deleted. Try again?"]);
    expect(left(w.home)).toEqual([uuid(1)]);
    fails = false;
    answers[1]!(true);
    await waitFor(() => !existsSync(join(w.home, "transcripts", "deleting.json")), "nothing left to do at the next start");
    expect(left(w.home)).toEqual([]);
    expect(titles).toHaveLength(2);
  });
});

describe("what deletions of an earlier MOSS left", () => {
  test("a deleted conversation's own is cleared: named by a record MOSS wrote for it, or run in a folder that was its alone; any other is left", async () => {
    const w = world();
    const chat = chatFolderOf(w.home, "agent_chat"), scratch = join(w.home, "scratch", "nova");
    const flat = (p: string) => p.replace(/[^A-Za-z0-9]/g, "-");
    saved(w.home, uuid(1), flat(chat), chat);
    saved(w.home, uuid(2), flat(scratch), join(scratch, "work"));
    saved(w.home, uuid(3)); // named by the deleted session's record
    saved(w.home, uuid(4)); // in the same project folder, named by nothing: nobody can say whose it was
    saved(w.home, uuid(5), flat(chat), "/project"); // lies there and ran elsewhere
    writeAgentRecord(w.home, { v: 1, sessionId: "agent_gone", backend: MOSS_CODE_ID, computer: "Studio", root: "home/Studio/project", startedAt: 1, agentSessionId: uuid(3) });
    expect((await leftBehind(w.home)).saved).toEqual([]); // nothing was deleted yet
    tombstoneSessions(w.home, ["agent_chat", "agent_gone"], 1);
    tombstoneBot(w.home, "nova", 1);
    expect(await clearLeftBehind({ home: w.home, ...w.deps.files })).toBe(3);
    expect(left(w.home)).toEqual([uuid(4), uuid(5)]);
    expect(named(w.home, "agent_gone")).toEqual([]);
    expect(await clearLeftBehind({ home: w.home, ...w.deps.files })).toBe(0);
  });

  test("one a conversation that stays goes on with is never taken", async () => {
    const w = world();
    for (const id of ["agent_gone", "agent_here"]) writeAgentRecord(w.home, { v: 1, sessionId: id, backend: MOSS_CODE_ID, computer: "Studio", root: "home/Studio/project", startedAt: 1, agentSessionId: uuid(1) });
    tombstoneSessions(w.home, ["agent_gone"], 1);
    expect((await leftBehind(w.home)).saved).toEqual([]);
    expect((await agentSessionsOf(w.home, [{ id: "agent_gone" }])).get("agent_gone")).toEqual([]);
  });
});

describeWithEmbeddedRuntime("a session on MOSS's own agent, as the runtime really leaves it", (spawn) => {
  test("nothing of it is on the disk after its deletion; the other session goes on", async () => {
    const model = "winter-test/calls";
    let w!: World;
    w = new World({
      durableHost: true, bridgeServerName: "moss_testbridge",
      extraBackends: (wire) => [new MossCodeBackend({
        clock: { now: () => Date.now() } as never, wire, defaultModel: () => model, sandboxReady: () => true, pause: { mayAct: () => true },
        baseOptions: (x): Options => ({
          brand: buildCoreBrand(undefined, w.mossHome), model: x.model, cwd: x.cwd, spawnClaudeCodeProcess: spawn, settingSources: [],
          env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", MOSS_HOME: storeHomeFor(w.mossHome), WINTER_TEST_PROVIDER: "calls" },
        }),
      })],
    });
    cleanups.push(() => w.close());
    const ended = (id: string) => w.host.history(id).filter((r) => r.type === "turn_ended").length;
    const start = async (prompt: string) => {
      const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt, model });
      await waitFor(() => ended(sessionId) === 1, "its first turn");
      return sessionId;
    };
    const one = await start("SENTINEL one"), two = await start("SENTINEL two");
    const its = readAgentRecord(w.mossHome, one)!.agentSessionId!, others = readAgentRecord(w.mossHome, two)!.agentSessionId!;
    expect(beganSessions(w.mossHome, one)).toEqual([its]);
    expect(named(w.mossHome, its).length).toBeGreaterThan(1);
    const deps: SessionDeletionMethodsDeps = {
      home: w.mossHome, host: w.host as unknown as DurableSessionHost, openCard: (async () => ({ allowed: Promise.resolve(false) })) as CardOpener,
      files: { deleteRuntimeTranscript: async (id) => removeSavedSession(w.mossHome, id) },
    };
    await deleteSession(deps, one);
    expect([...named(w.mossHome, its), ...named(w.mossHome, one)]).toEqual([]);
    expect(named(w.mossHome, others).length).toBeGreaterThan(1);
    await w.host.sendUser(two, { text: "and now?", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => ended(two) === 2, "the other's next turn");
    expect(readAgentRecord(w.mossHome, two)!.agentSessionId).toBe(others);
  });
});
