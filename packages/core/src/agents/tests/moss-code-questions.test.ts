// MOSS's own coding agent asks the person with the blocking question (the owner's ruling of 2026-11-25: a coding agent's question
// waits for the answer). Its `AskUserQuestion` goes through the question bridge whose broker `session.answer` resolves: the card is in
// the session's log, the call waits for the answer, and the answer goes back to the model as the tool's input. While it waits the
// session waits on the person, never a stall.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CanUseTool, Options } from "@waifucave/clover-agent-sdk";
import { openQuestionsOf } from "../../bots/open-questions";
import { botQuestions } from "../../bots/questions";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeFence } from "../../contracts/fakes/fence";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { ASK_USER_QUESTION_TOOL } from "../../runtime-sdk/question-bridge";
import { DurableSessionHost } from "../../sessions/durable-host";
import { MossCodeBackend, type MossCodeDeps } from "../moss-code/backend";
import { waitFor } from "./world";

const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-code-questions-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const MODEL = "winter-test/calls";

/** A runtime that answers nothing and keeps the options it was opened with (its tools and its `canUseTool`). */
function keptQuery(kept: { options?: Options }): MossCodeDeps["query"] {
  return ((args: { prompt: AsyncIterable<string>; options: Options }) => {
    kept.options = args.options;
    async function* run() {
      yield { type: "system", subtype: "init", model: MODEL, permissionMode: "default" };
      for await (const _ of args.prompt) { /* idle */ }
    }
    return Object.assign(run(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [] });
  }) as unknown as MossCodeDeps["query"];
}

function backendWith(kept: { options?: Options }, questions?: MossCodeDeps["questions"]): MossCodeBackend {
  return new MossCodeBackend({
    clock: { now: () => Date.now() } as never, defaultModel: () => MODEL, sandboxReady: () => true, pause: { mayAct: () => true },
    baseOptions: (o) => ({ model: o.model, cwd: o.cwd, env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" }, settingSources: [] }) as Options,
    query: keptQuery(kept),
    ...(questions === undefined ? {} : { questions }),
  });
}

const spec = (sessionId: string) => {
  const fence = new FakeFence({ home: root, mossHome: join(root, ".moss") });
  return { sessionId, root, bridge: { name: "moss_testbridge", command: "x", args: [], env: {}, tools: [] }, fence: fence.policy(), inProcessBridge: { type: "sdk", name: "moss_testbridge", instance: {} } as never };
};

const QUESTION = { questions: [{ question: "Which database?", header: "Database", options: [{ label: "Postgres", description: "" }, { label: "SQLite", description: "" }] }] };

describe("MOSS Code's coding agent asks the person", () => {
  test("a MOSS Code session's question shows a card and its answer reaches the model", async () => {
    const home = mkdtempSync(join(root, "home-"));
    const host = new DurableSessionHost({ home, clock: new FakeClock() });
    host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "moss-code" }, new FakeSessionDriver());
    const questions = botQuestions({ host });
    const kept: { options?: Options } = {};
    const s = await backendWith(kept, (id, inner) => questions.canUseTool(id, inner)).start(spec("s_code"));
    try {
      await waitFor(() => kept.options, "the runtime's options");
      expect(kept.options!.tools).toContain(ASK_USER_QUESTION_TOOL);
      const canUseTool = (kept.options as unknown as { canUseTool: CanUseTool }).canUseTool;
      let settled = false;
      const asking = canUseTool(ASK_USER_QUESTION_TOOL, QUESTION, { signal: new AbortController().signal, toolUseID: "toolu_q1" } as never).then((r) => {
        settled = true;
        return r;
      });
      // The card is in the session's log, and the call waits for the person (the session waits on them: no stall).
      await waitFor(() => host.openQuestions("s_code").find((q) => q.callId === "toolu_q1"), "the question's card");
      await Bun.sleep(50);
      expect(settled).toBe(false);
      expect(s.waitingOnUser()).toBe(true);
      expect(questions.answer("s_code", "toolu_q1", { "Which database?": "SQLite" }, "user")).toEqual({ ok: true });
      const answer = await asking;
      expect(answer).toMatchObject({ behavior: "allow", updatedInput: { answers: { "Which database?": "SQLite" } } });
      expect(s.waitingOnUser()).toBe(false);
      expect(host.openQuestions("s_code")).toEqual([]);
    } finally {
      await s.stop();
    }
  }, 30_000);

  test("a skipped question ends the wait: the agent is told to go on without an answer, the record says skipped, and a second skip finds nothing", async () => {
    const home = mkdtempSync(join(root, "home-"));
    const host = new DurableSessionHost({ home, clock: new FakeClock() });
    host.open({ id: "s_skip", kind: "coding", computer: "Studio", backend: "moss-code" }, new FakeSessionDriver());
    const questions = botQuestions({ host });
    const kept: { options?: Options } = {};
    const s = await backendWith(kept, (id, inner) => questions.canUseTool(id, inner)).start(spec("s_skip"));
    try {
      await waitFor(() => kept.options, "the runtime's options");
      const canUseTool = (kept.options as unknown as { canUseTool: CanUseTool }).canUseTool;
      const asking = canUseTool(ASK_USER_QUESTION_TOOL, QUESTION, { signal: new AbortController().signal, toolUseID: "toolu_q4" } as never);
      await waitFor(() => host.openQuestions("s_skip").find((q) => q.callId === "toolu_q4"), "the question's card");
      // A phone is told that it can be skipped, and shows Skip only then.
      const told = () => openQuestionsOf(host.openQuestions("s_skip"), (callId) => questions.canSkip("s_skip", callId)).map((q) => [q.callId, q.canSkip]);
      expect(told()).toEqual([["toolu_q4", true]]);
      expect(questions.skip("s_skip", "toolu_q4")).toEqual({ ok: true });
      expect(questions.canSkip("s_skip", "toolu_q4")).toBe(false);
      expect(await asking).toEqual({ behavior: "deny", message: "The person skipped your question. Carry on without an answer, and do not ask the same thing again." });
      expect(s.waitingOnUser()).toBe(false);
      expect(host.openQuestions("s_skip")).toEqual([]);
      expect(told()).toEqual([]);
      const resolved = host.history("s_skip").flatMap((r) => (r.type === "driver" && r.event.type === "question_resolved" ? [r.event as unknown as { by: string; skipped?: boolean }] : []));
      expect(resolved).toMatchObject([{ by: "user", skipped: true }]);
      expect(questions.skip("s_skip", "toolu_q4")).toMatchObject({ ok: false, code: "not_found" });
    } finally {
      await s.stop();
    }
  }, 30_000);

  test("two questions, one answered and one skipped: the agent hears the answer and that the other was skipped; the record holds the answer alone", async () => {
    const home = mkdtempSync(join(root, "home-"));
    const host = new DurableSessionHost({ home, clock: new FakeClock() });
    host.open({ id: "s_part", kind: "coding", computer: "Studio", backend: "moss-code" }, new FakeSessionDriver());
    const questions = botQuestions({ host });
    const kept: { options?: Options } = {};
    const s = await backendWith(kept, (id, inner) => questions.canUseTool(id, inner)).start(spec("s_part"));
    try {
      await waitFor(() => kept.options, "the runtime's options");
      const canUseTool = (kept.options as unknown as { canUseTool: CanUseTool }).canUseTool;
      const both = { questions: [...QUESTION.questions, { question: "Which port?", header: "Port" }] };
      const asking = canUseTool(ASK_USER_QUESTION_TOOL, both, { signal: new AbortController().signal, toolUseID: "toolu_q5" } as never);
      await waitFor(() => host.openQuestions("s_part").find((q) => q.callId === "toolu_q5"), "the question's card");
      expect(questions.answer("s_part", "toolu_q5", { "Which database?": "SQLite" }, "user")).toEqual({ ok: true });
      expect(await asking).toMatchObject({ behavior: "allow", updatedInput: { answers: { "Which database?": "SQLite", "Which port?": "(The person skipped this question. Carry on without an answer to it.)" } } });
      const resolved = host.history("s_part").flatMap((r) => (r.type === "driver" && r.event.type === "question_resolved" ? [r.event as unknown as { answers: object }] : []));
      expect(resolved.map((e) => e.answers)).toEqual([{ "Which database?": "SQLite" }]);
    } finally {
      await s.stop();
    }
  }, 30_000);

  test("a question asked before the question bridge is up is refused with a plain reason, never asked as a permission", async () => {
    const kept: { options?: Options } = {};
    let asked = 0;
    const s = await backendWith(kept, () => undefined).start(spec("s_early"));
    try {
      await waitFor(() => kept.options, "the runtime's options");
      expect(kept.options!.tools).toContain(ASK_USER_QUESTION_TOOL);
      const canUseTool = (kept.options as unknown as { canUseTool: CanUseTool }).canUseTool;
      s.onPermission(async () => { asked++; return { outcome: "cancelled" } as never; });
      const answer = await canUseTool(ASK_USER_QUESTION_TOOL, QUESTION, { signal: new AbortController().signal, toolUseID: "toolu_q3" } as never);
      expect(answer).toMatchObject({ behavior: "deny" });
      expect((answer as { message: string }).message).toContain("can't be asked");
      expect(asked).toBe(0);
    } finally {
      await s.stop();
    }
  }, 30_000);

  test("without the question bridge the tool isn't offered, and a call to it is refused without a card", async () => {
    const kept: { options?: Options } = {};
    const s = await backendWith(kept).start(spec("s_plain"));
    try {
      await waitFor(() => kept.options, "the runtime's options");
      expect(kept.options!.tools).not.toContain(ASK_USER_QUESTION_TOOL);
      const canUseTool = (kept.options as unknown as { canUseTool: CanUseTool }).canUseTool;
      expect(await canUseTool(ASK_USER_QUESTION_TOOL, QUESTION, { signal: new AbortController().signal, toolUseID: "toolu_q2" } as never)).toMatchObject({ behavior: "deny" });
    } finally {
      await s.stop();
    }
  }, 30_000);
});
