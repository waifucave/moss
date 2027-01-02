// Side chats and going on from an answer in a new session (agents/beside.ts, saved-fork.ts): over the real manager, the real session
// host, the scripted agent (another program's, which copies its own conversation) and MOSS's own agent on the embedded runtime.
import { afterEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { query as sdkQuery, type Options, type SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import type { AgentQuirks } from "../../contracts/agent-backend";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { testProviderNameFor } from "../../runtime-sdk/provider-selection";
import { DurableSessionHost } from "../../sessions/durable-host";
import { projectRecords } from "../../sessions/wire";
import { deleteSession } from "../../deletion/session-rpc";
import { startedId } from "../started-id";
import { Besides, besideOf } from "../beside";
import { MOSS_CODE_ID, MossCodeBackend } from "../moss-code/backend";
import { StartPlaces } from "../places";
import { agentRecordPath, readAgentRecord } from "../records";
import type { ContractError } from "../../contracts/common";
import { answerHash, cutAfter, forkSaved } from "../saved-fork";
import { waitFor, World, type WorldOptions } from "./world";

setDefaultTimeout(60_000);
let world: World | undefined;
afterEach(async () => { await world?.close(); world = undefined; });

const git = (dir: string, ...args: string[]): string => {
  const r = Bun.spawnSync(["git", ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t.invalid" } });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
};
const pointOf = (r: Record<string, unknown>) => (r["meta"] as { jetbrains?: unknown } | null)?.jetbrains;
const forks = (fork: AgentQuirks["sessions"]["fork"]): AgentQuirks => ({ ...WELL_BEHAVED_QUIRKS, sessions: { ...WELL_BEHAVED_QUIRKS.sessions, ...(fork === undefined ? {} : { fork }) } });

function make(o: WorldOptions = {}, more: { projects?: () => string; own?: () => MossCodeBackend } = {}) {
  const w = world = new World({ durableHost: true, namedHost: true, warmStart: false, quirks: forks({ point: "air" }), ...o });
  const host = w.host as unknown as DurableSessionHost;
  const places = new StartPlaces({ self: () => w.computer, userHome: w.userHome, startRoot: (r) => w.manager.startRoot(r) });
  const besides = new Besides({
    host, manager: w.manager, self: () => w.computer, backend: (id) => (id === "fake" ? w.backend : id === MOSS_CODE_ID ? more.own?.() : undefined), folder: (r) => w.manager.startRoot(r),
    fork: (from, at) => forkSaved(w.mossHome, from, at, more.projects?.()), worktree: { make: (r) => places.makeWorktree(r), drop: (t) => places.dropWorktree(t) },
  });
  const say = (id: string, text: string) => host.sendUser(id, { text, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
  const turns = (id: string) => host.history(id).filter((r) => r.type === "turn_ended").length;
  const idle = (id: string, n: number) => waitFor(() => (turns(id) >= n && host.get(id)?.status === "idle") || undefined, `${n} turn(s) of ${id}`);
  const start = async (prompt = "Go", more: object = {}) => {
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: "fake", root: "home/Studio/project1", prompt, ...more });
    if (prompt !== "") await idle(sessionId, 1);
    return sessionId;
  };
  const answers = (id: string) => host.history(id).flatMap((r) => (r.type === "driver" && (r.event.type === "agent_text" || r.event.type === "agent_text_end") ? [{ seq: r.seq, text: String(r.event["text"]) }] : []));
  /** The replies where a person presses them: as the window has them. A reply that takes a moment is written in pieces first
   *  (`answers` has those too), and a piece is no place to go on from. */
  const pressable = (id: string) => projectRecords(host.history(id), { kind: "coding" } as never).flatMap((e) => (e.type === "assistant_message" ? [{ seq: e.seq, text: String(e["text"]) }] : []));
  const refusal = (p: Promise<unknown>) => p.then(() => "done", (e: Error) => e.message);
  return { w, host, besides, say, idle, start, answers, pressable, refusal, turns };
}

describe("what an agent can do beside a session", () => {
  const b = (quirks: AgentQuirks, more: object = {}) => besideOf({ quirks, ...more });
  const unasked = (q: AgentQuirks): AgentQuirks => ({ ...q, marks: ["unasked-actions"] });
  test("one that copies its conversation from any answer has both, one with no read-only mode no side chat, one that can't copy neither", () => {
    expect(b(unasked(forks({ point: "air" })), { readOnlyMode: { option: "mode", values: ["plan"] } })).toEqual({ branches: "answer", sideChats: true });
    expect(b(unasked(forks({})))).toEqual({ branches: "end" });
    expect(b(forks(undefined))).toEqual({});
    expect(b(forks(undefined), { inProcess: true })).toEqual({ branches: "answer", sideChats: true });
    expect(b(forks({ point: "air" }), { userStartable: false })).toEqual({});
  });
  test("the bundled files say so: Claude Code and Codex from any answer, OpenCode as it stands", () => {
    const of = (id: string) => (JSON.parse(readFileSync(join(import.meta.dir, "../../../../../plugins/moss/plugins", id, "quirks.json"), "utf8")) as { quirks: AgentQuirks }).quirks.sessions.fork;
    expect([of("agent-claude-code"), of("agent-codex"), of("agent-opencode"), of("agent-cursor")]).toEqual([{ point: "air" }, { point: "air" }, {}, undefined]);
  });
});

describe("a saved conversation cut after an answer", () => {
  const line = (type: string, text: string) => JSON.stringify({ type, message: { content: [{ type: "text", text }] } });
  const lines = [line("user", "one"), line("assistant", "Yes."), line("user", "two"), line("assistant", "Yes."), line("assistant", "Other."), ""];
  test("the answer is found by its words and which of the same words it is", () => {
    const at = (text: string, nth: number) => cutAfter(lines, { sha256: answerHash(text), nth })?.length;
    expect([at("Yes.", 1), at("Yes.", 2), at("Other.", 1), at("Yes.", 3), at("No.", 1)]).toEqual([2, 4, 5, undefined, undefined]);
  });
});

describe("a side chat", () => {
  test("another program's agent begins on a copy of the conversation, hears what it is, and nothing of it reaches the session", async () => {
    const t = make({ script: [[{ say: "The table is oak." }]] });
    const id = await t.start("Which wood?");
    t.host.organize(id, { title: "The table" });
    const before = t.host.history(id).length;
    const sid = readAgentRecord(t.w.mossHome, id)!.agentSessionId!;
    const side = await t.besides.sideChat(id);
    expect(t.host.get(side.id)).toMatchObject({ kind: "coding", sideOf: id, level: "read-only", root: "home/Studio/project1", backend: "fake", startedBy: { kind: "user" } });
    expect(t.host.get(side.id)!.title).toBeUndefined();
    await t.say(side.id, "Why oak?");
    await t.idle(side.id, 1);
    const began = t.w.report("session").filter((r) => r["how"] === "fork");
    expect([began.length, began[0]!["from"], pointOf(began[0]!)]).toEqual([1, sid, undefined]);
    const heard = String(t.w.report("prompt").at(-1)!["text"]);
    for (const part of ['This is a side chat beside the session "The table"', "Change nothing", "Why oak?"]) expect(heard).toContain(part);
    // Told once.
    await t.say(side.id, "And the legs?");
    await t.idle(side.id, 2);
    expect(t.w.report("prompt").at(-1)!["text"]).toBe("And the legs?");
    // One of its own from then on, and the session is as it was.
    expect(readAgentRecord(t.w.mossHome, side.id)).toMatchObject({ agentSessionId: began[0]!["sessionId"] as string });
    expect(readAgentRecord(t.w.mossHome, side.id)!.fork).toBeUndefined();
    expect([t.host.history(id).length, readAgentRecord(t.w.mossHome, id)!.agentSessionId]).toEqual([before, sid]);
  });

  test("another program's agent is put in its read-only mode before it hears the first question", async () => {
    const quirks = { ...forks({ point: "air" }), marks: ["unasked-actions"] } as AgentQuirks;
    const t = make({ quirks, modes: ["agent", "plan"], readOnlyMode: { option: "mode", values: ["plan"] }, script: [[{ say: "Done." }]] });
    const id = await t.start();
    const side = await t.besides.sideChat(id);
    await t.say(side.id, "Why?");
    await t.idle(side.id, 1);
    const all = t.w.report().filter((r) => ["config", "prompt", "session"].includes(String(r["type"])));
    const from = all.findLastIndex((r) => r["how"] === "fork");
    expect(all.slice(from).map((r) => r["type"] === "config" ? r["value"] : r["type"])).toEqual(["session", "plan", "prompt"]);
  });

  test("asked again under the same id, as after an answer that was lost, a side chat and a branch are the ones made before", async () => {
    const t = make({ script: [[{ say: "Done." }]] });
    const id = await t.start();
    for (const [once, make] of [["a".repeat(24), (o: string) => t.besides.sideChat(id, o)], ["b".repeat(24), (o: string) => t.besides.branch(id, { place: "folder" }, o)]] as const) {
      const one = await make(once), had = t.host.list().length;
      expect([one.id, (await make(once)).id, t.host.list().length]).toEqual([startedId(once), one.id, had]);
    }
  });

  test("a session started again under the same id while it can't be read is asked for later: what its agent goes on with stays written down", async () => {
    const t = make({ script: [[{ say: "Done." }]] });
    const id = startedId("c".repeat(24)), w = t.w;
    const start = () => w.manager.start({ id, caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt: "Go.", root: "home/Studio/project1" });
    await start();
    await t.idle(id, 1);
    const kept = readFileSync(agentRecordPath(w.mossHome, id), "utf8"), get = t.host.get.bind(t.host);
    const spies = [spyOn(t.host, "get").mockImplementation((s) => (s === id ? undefined : get(s))), spyOn(t.host, "unsure").mockImplementation((s) => s === id)];
    try { expect(await start().then(() => "started", (e: ContractError) => e.code)).toBe("busy"); } finally { for (const s of spies) s.mockRestore(); }
    expect(readFileSync(agentRecordPath(w.mossHome, id), "utf8")).toBe(kept);
    // Readable again: it is the one made before.
    expect((await start()).sessionId).toBe(id);
  });

  test("it is archived, brought back and deleted with its session, and a second one stands beside the first", async () => {
    const t = make({ script: [[{ say: "Done." }]] });
    const id = await t.start();
    const [one, two] = [await t.besides.sideChat(id), await t.besides.sideChat(id)];
    expect(t.host.sideChats(id).map((s) => s.id).sort()).toEqual([one.id, two.id].sort());
    t.host.organize(id, { archived: true });
    expect(t.host.sideChats(id).map((s) => s.archived)).toEqual([true, true]);
    t.host.organize(id, { archived: false });
    expect(t.host.sideChats(id).map((s) => s.archived)).toEqual([false, false]);
    expect((await deleteSession({ home: t.w.mossHome, host: t.host, openCard: (() => { throw new Error("not asked"); }) as never }, id)).sort()).toEqual([id, one.id, two.id].sort());
    expect(t.host.list().filter((v) => v.kind === "coding")).toEqual([]);
  });

  test("it is still there after a restart, beside its session", async () => {
    const t = make({ script: [[{ say: "Done." }]] });
    const id = await t.start();
    const side = await t.besides.sideChat(id);
    await t.say(side.id, "Why?");
    await t.idle(side.id, 1);
    const again = new DurableSessionHost({ home: t.w.mossHome, clock: t.w.clock, computer: "Studio" });
    expect(again.sideChats(id).map((s) => [s.id, s.sideOf, s.level])).toEqual([[side.id, id, "read-only"]]);
    await again.close();
  });

  test("it is refused for an agent that can't hold one, and beside another side chat", async () => {
    const t = make({ script: [[{ say: "Done." }]], quirks: forks(undefined) });
    expect(await t.refusal(t.besides.sideChat(await t.start()))).toContain("can't hold a side chat");
    await t.w.close();
    const u = make({ script: [[{ say: "Done." }]] });
    const side = await u.besides.sideChat(await u.start());
    expect(await u.refusal(u.besides.sideChat(side.id))).toContain("a side chat already");
  });
});

describe("going on from an answer in a new session", () => {
  test("the new one has the conversation up to that answer and its agent the memory of it; the first stays as it is", async () => {
    const t = make({ script: [[{ say: "Same words." }], [{ say: "Same words." }], [{ say: "Third." }]] });
    const id = await t.start("one");
    for (const [n, text] of ["two", "three"].entries()) { await t.say(id, text); await t.idle(id, n + 2); }
    t.host.organize(id, { title: "The table" });
    t.host.organize(id, { pinned: true });
    const all = t.host.history(id).length, sid = readAgentRecord(t.w.mossHome, id)!.agentSessionId!;
    const made = await t.besides.branch(id, { seq: t.pressable(id)[1]!.seq, place: "folder" });
    const asked = (of: string) => t.host.history(of).flatMap((r) => (r.type === "input" && r.input.from === "user" ? [r.input.text] : []));
    expect([asked(made.id), t.pressable(made.id).map((a) => a.text), t.turns(made.id)]).toEqual([["one", "two"], ["Same words.", "Same words."], 2]);
    expect(t.host.get(made.id)).toMatchObject({ title: "The table (branch)", root: "home/Studio/project1", status: "idle" });
    expect([t.host.get(made.id)!.sideOf, t.host.get(made.id)!.pinned, t.host.get(made.id)!.level]).toEqual([undefined, undefined, t.host.get(id)!.level]);
    // Which one it goes on from is kept with it, goes along when it is moved, and is that one's alone: a side chat of it says only whose it is.
    expect([t.host.get(id)!.branchOf, t.host.get(made.id)!.branchOf, t.host.handedMeta(made.id).branchOf]).toEqual([undefined, id, id]);
    expect((await t.besides.sideChat(made.id)).view).toMatchObject({ sideOf: made.id });
    expect(t.host.list({}).filter((s) => s.sideOf === made.id).map((s) => s.branchOf)).toEqual([undefined]);
    await t.say(made.id, "Another way.");
    await t.idle(made.id, 3);
    expect(t.w.report("session").filter((r) => r["how"] === "fork").map((r) => [r["from"], pointOf(r)])).toEqual([[sid, { air: { fork: { version: 1, messageId: "moss-answer", messageFingerprint: `sha256:${answerHash("Same words.")}`, messageOccurrence: 2 } } }]]);
    expect([t.host.history(id).length, asked(id)]).toEqual([all, ["one", "two", "three"]]);
  });

  test("an answer goes by the place the person's window has it under: said in pieces, in one, or in two with nothing between", async () => {
    const long = "Oak lasts. ".repeat(400).trim();
    const t = make({ script: [[{ say: long }], [{ say: "Short." }]] });
    const id = await t.start("one");
    await t.say(id, "two");
    await t.idle(id, 2);
    const shown = (of: string) => projectRecords(t.host.history(of), { kind: "coding" } as never).filter((e) => e.type === "assistant_message");
    expect(shown(id).map((e) => e["text"])).toEqual([long, "Short."]);
    for (const [n, e] of shown(id).entries()) {
      const made = await t.besides.branch(id, { seq: e.seq, place: "folder" });
      expect(shown(made.id).map((x) => x["text"])).toEqual([long, "Short."].slice(0, n + 1));
    }
    // Two replies of one turn with nothing between them are one message in the window, under the first one's place.
    const twice = t.host.history(id).flatMap((r) => (r.type === "driver" && r.event.type === "agent_text_end" ? [{ ...r, event: { type: "agent_text", text: "Oak " } }, { ...r, seq: r.seq + 0.5, event: { type: "agent_text", text: "lasts." } }] : [r]));
    const real = t.host.history.bind(t.host);
    t.host.history = ((of: string, o?: { afterSeq?: number }) => (of === id ? twice.filter((r) => r.seq > (o?.afterSeq ?? -1)) : real(of, o))) as never;
    const joined = projectRecords(t.host.history(id), { kind: "coding" } as never).find((e) => e.type === "assistant_message")!;
    expect(joined["text"]).toBe("Oak lasts.");
    expect(await t.refusal(t.besides.branch(id, { seq: joined.seq, place: "folder" }))).toBe("done");
  });

  test("in a worktree of its own, whose folder its agent is told; the first folder isn't touched", async () => {
    const t = make({ script: [[{ say: "Done." }]] });
    const root = t.w.project;
    git(root, "init", "-q", "-b", "main");
    writeFileSync(join(root, "a.txt"), "one\n");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "first");
    writeFileSync(join(root, "a.txt"), "changed\n");
    const id = await t.start();
    const made = await t.besides.branch(id, { place: "worktree" });
    const now = t.host.get(made.id)!.root!;
    expect(now).toStartWith("home/Studio/MOSS/worktrees/");
    const folder = await t.w.manager.startRoot(now);
    expect([git(folder, "rev-parse", "--abbrev-ref", "HEAD").trim().startsWith("moss/"), readFileSync(join(folder, "a.txt"), "utf8"), readFileSync(join(root, "a.txt"), "utf8")]).toEqual([true, "one\n", "changed\n"]);
    await t.say(made.id, "Go on.");
    await t.idle(made.id, 2);
    expect(String(t.w.report("prompt").at(-1)!["text"])).toContain(folder);
    expect(t.w.report("session").at(-1)!["cwd"]).toBe(folder);
  });

  test("a message that waited while it worked isn't sent again in the new one, nor after a restart", async () => {
    const t = make({ script: [[{ say: "First." }, { wait: true } as never], [{ say: "Second." }]] });
    const id = await t.start("");
    await t.say(id, "one");
    await waitFor(() => t.answers(id)[0], "the first answer");
    await t.say(id, "two");
    process.kill(Number(t.w.report("started")[0]!["pid"]), "SIGUSR2");
    await t.idle(id, 2);
    const first = t.pressable(id)[0]!;
    const made = await t.besides.branch(id, { seq: first.seq, place: "folder" });
    const inputs = (h: DurableSessionHost) => h.history(made.id).flatMap((r) => (r.type === "input" ? [r.input.from === "user" ? r.input.text : r.input.from] : []));
    await Bun.sleep(200);
    expect([inputs(t.host), t.turns(made.id), t.host.waiting(made.id)]).toEqual([["one"], 1, 0]);
    const again = new DurableSessionHost({ home: t.w.mossHome, clock: t.w.clock, computer: "Studio" });
    expect(again.waiting(made.id)).toBe(0);
    await again.close();
  });

  test("an agent that copies only as it stands goes on from its last answer, in the same folder", async () => {
    const t = make({ script: [[{ say: "One." }], [{ say: "Two." }]], quirks: forks({}) });
    const id = await t.start("one");
    await t.say(id, "two");
    await t.idle(id, 2);
    expect(await t.refusal(t.besides.branch(id, { seq: t.pressable(id)[0]!.seq, place: "folder" }))).toContain("only go on from its last answer");
    expect(await t.refusal(t.besides.branch(id, { place: "worktree" }))).toContain("same folder only");
    const made = await t.besides.branch(id, { seq: t.pressable(id)[1]!.seq, place: "folder" });
    await t.say(made.id, "three");
    await t.idle(made.id, 3);
    const began = t.w.report("session").at(-1)!;
    expect([began["how"], pointOf(began)]).toEqual(["fork", undefined]);
  });

  // What the window and the phones offer rests on this: a reply the turn went on after is no place to go on from, though
  // a message written meanwhile stands under it.
  test("a turn that took a message and went on is gone on from by its last words alone", async () => {
    const t = make({ script: [[{ say: "Half" }, { wait: true }, { say: " done." }, { tool: { kind: "read", title: "Read a.txt", ask: false } }, { say: "More." }]], says: { steering: true } });
    const id = await t.start("");
    await t.say(id, "one");
    await waitFor(() => t.answers(id)[0], "the first words");
    await t.say(id, "two");
    await waitFor(() => t.w.report("steer")[0], "the message taken into the turn");
    process.kill(Number(t.w.report("started")[0]!["pid"]), "SIGUSR2");
    await t.idle(id, 1);
    const [first, last] = t.pressable(id);
    expect([first?.text, last?.text, t.turns(id)]).toEqual(["Half done.", "More.", 1]);
    expect(await t.refusal(t.besides.branch(id, { seq: first!.seq, place: "folder" }))).toContain("from the end of an answer");
    expect(await t.refusal(t.besides.branch(id, { seq: last!.seq, place: "folder" }))).toBe("done");
  });

  test("it is refused where there is no finished answer", async () => {
    const t = make();
    const id = await t.start("");
    expect(await t.refusal(t.besides.branch(id, { place: "folder" }))).toContain("no answer to go on from yet");
  });
});

const MODEL = "winter-test/calls";
describeWithEmbeddedRuntime("MOSS's own agent", (spawn) => {
  const own = (o: WorldOptions = {}) => {
    const resumed: string[] = [];
    let home = "", backend!: MossCodeBackend;
    const t = make({
      ...o,
      extraBackends: (wire) => [backend = new MossCodeBackend({
        clock: { now: () => Date.now() } as never, wire, defaultModel: () => MODEL, sandboxReady: () => true, pause: { mayAct: () => true },
        query: (p) => { resumed.push(String((p.options as { resume?: string } | undefined)?.resume ?? "new")); return sdkQuery(p); },
        baseOptions: (x) => baseOptions(home, spawn, x),
      })],
    }, { projects: () => join(home, "sdk", "projects"), own: () => backend });
    home = t.w.mossHome;
    const said = (sid: string) => [...new Bun.Glob(`sdk/projects/*/${sid}.jsonl`).scanSync(home)].map((f) => readFileSync(join(home, f), "utf8")).join("");
    return { ...t, resumed, said, sid: (id: string) => readAgentRecord(home, id)!.agentSessionId! };
  };

  test("a side chat knows what was said, reads a file, and a change it asks for isn't made", async () => {
    const t = own();
    const id = await t.start("Remember the word quince.", { backend: MOSS_CODE_ID, model: MODEL });
    const first = t.said(t.sid(id));
    const side = await t.besides.sideChat(id);
    const sid = t.sid(side.id);
    expect([sid === t.sid(id), t.said(sid).includes("quince")]).toEqual([false, true]);
    writeFileSync(join(t.w.project, "wood.txt"), "oak");
    await t.say(side.id, `CALL Read ${JSON.stringify({ file_path: join(t.w.project, "wood.txt") })}`);
    await t.idle(side.id, 1);
    expect(t.said(sid)).toContain("oak");
    await t.say(side.id, `CALL Write ${JSON.stringify({ file_path: join(t.w.project, "new.txt"), content: "x" })}`);
    await t.idle(side.id, 2);
    expect(existsSync(join(t.w.project, "new.txt"))).toBe(false);
    expect([t.resumed.includes(sid), t.said(t.sid(id))]).toEqual([true, first]);
  });

  test("a side chat knows what was said before while the session's agent is in the middle of a step, which goes on", async () => {
    const t = own({ level: "ask" });
    const id = await t.start("Remember the word quince.", { backend: MOSS_CODE_ID, model: MODEL });
    // It waits for the person's answer to a card, the step's call open in its saved conversation.
    await t.say(id, `CALL Write ${JSON.stringify({ file_path: join(t.w.project, "new.txt"), content: "x" })}`);
    await waitFor(() => t.w.approvals.pending().length > 0 || undefined, "its card");
    expect(t.said(t.sid(id))).toContain("new.txt");
    const side = await t.besides.sideChat(id);
    const sid = t.sid(side.id);
    await t.say(side.id, "Which word?");
    await t.idle(side.id, 1);
    const said = t.said(sid);
    expect([said.includes("quince"), said.includes("This is a side chat"), said.includes("Which word?"), t.resumed.at(-1)]).toEqual([true, true, true, sid]);
    expect(t.host.history(side.id).flatMap((r) => (r.type === "turn_ended" ? [r.end.reason] : []))).toEqual(["end_turn"]);
    expect([t.turns(id), t.host.get(id)!.status === "idle", t.said(t.sid(id)).includes("Which word?")]).toEqual([1, false, false]);
  });

  test("a side chat answers while the session's agent hasn't said anything yet", async () => {
    const t = own();
    const id = await t.start("", { backend: MOSS_CODE_ID, model: "winter-test/hang" });
    await t.say(id, "Remember the word quince.");
    await waitFor(() => (readAgentRecord(t.w.mossHome, id)?.agentSessionId !== undefined && t.said(t.sid(id)).includes("quince")) || undefined, "its first message kept");
    expect(t.host.get(id)!.status).not.toBe("idle");
    // (It has said nothing yet, so there is nothing to remember: the side chat begins afresh.)
    const side = await t.besides.sideChat(id);
    await t.w.manager.setModel(side.id, MODEL);
    await t.say(side.id, "Hello.");
    await t.idle(side.id, 1);
    expect([t.turns(id), t.host.get(id)!.status === "idle"]).toEqual([0, false]);
  });

  test("a new session from an earlier answer remembers what came before it and nothing after", async () => {
    const t = own();
    const id = await t.start("Remember the word quince.", { backend: MOSS_CODE_ID, model: MODEL });
    await t.say(id, "Remember the word medlar.");
    await t.idle(id, 2);
    const made = await t.besides.branch(id, { seq: t.pressable(id)[0]!.seq, place: "folder" });
    const sid = t.sid(made.id);
    expect([t.said(sid).includes("quince"), t.said(sid).includes("medlar")]).toEqual([true, false]);
    await t.say(made.id, "Go on.");
    await t.idle(made.id, 2);
    expect([t.resumed.at(-1), t.said(sid).includes("Go on."), t.said(t.sid(id)).includes("Go on.")]).toEqual([sid, true, false]);
  });
});

function baseOptions(home: string, spawn: SpawnClaudeCodeProcess, o: { model: string; cwd: string }): Options {
  const env: Record<string, string> = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", MOSS_HOME: join(home, "sdk") };
  mkdirSync(join(home, "sdk"), { recursive: true });
  const provider = testProviderNameFor(o.model);
  if (provider !== undefined) env["WINTER_TEST_PROVIDER"] = provider;
  return { brand: buildCoreBrand(undefined, home), model: o.model, cwd: o.cwd, env, spawnClaudeCodeProcess: spawn, settingSources: [] };
}
