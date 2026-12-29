// A coding session's own approval level (`AgentManager.setLevel`, `SessionView.level`): recorded when the session is made (its computer's), changed by the person, in force at once when lowered and when the running turn ends when raised. A bot's agent is judged as before.
// Over the real manager, the scripted agent and the real session host (`World`, `durableHost`). Throwaway homes only.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { botLevel } from "../../bots/level";
import { sessionMetaPath } from "../../sessions/ids";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { waitFor, World, type WorldOptions } from "./world";

setDefaultTimeout(60_000);

let world: World | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});
const make = (o: WorldOptions = {}) => (world = new World({ durableHost: true, warmStart: false, ...o }));
const personStart = (w: World, prompt = "") =>
  w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt, root: "home/Studio/project1" });

describe("a session's own approval level", () => {
  test("the coding default is taken only at creation and never changes an existing session", async () => {
    let start: "ask" | "accept-edits" = "ask";
    const w = make({ level: "automatic", codingStart: () => start });
    const first = await personStart(w);
    expect(w.host.get(first.sessionId)?.level).toBe("ask");
    start = "accept-edits";
    const second = await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m2", sentAt: w.clock.now() }, backend: "fake", prompt: "", root: "home/Studio/project1" });
    expect(w.host.get(second.sessionId)?.level).toBe("accept-edits");
    expect(w.host.get(first.sessionId)?.level).toBe("ask");
  });

  test("a new coding session starts at its environment's level, recorded in its view", async () => {
    const w = make({ level: "ask-risky" });
    const r = await personStart(w);
    expect(w.host.get(r.sessionId)?.level).toBe("ask-risky");
  });

  for (const saved of ["read-only", "ask", "accept-edits", "automatic"] as const) {
    test(`an older delegation with no recorded level is capped at Ask if risky on ${saved}`, async () => {
      const w = make({ level: saved, botLevelOf: () => botLevel(saved), script: [[{ tool: { kind: "other", title: "Check the task", ask: true } }, { say: "Done." }]] });
      const seen: (string | undefined)[] = [];
      const real = w.approvals.request.bind(w.approvals);
      w.approvals.request = async (req, opts) => {
        if (req.kind !== "agent-permission") return real(req, opts);
        seen.push(req.level);
        return { allowed: false, by: "level" };
      };
      await w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: "fake", prompt: "Look.", root: "home/Studio/project1" });
      await waitFor(() => seen.length > 0 || undefined, "a delegated request");
      expect(seen).toEqual(["ask-risky"]);
    });
  }

  test("a bot's agent has no level of its own, and session.setLevel refuses it", async () => {
    const w = make({ level: "ask-risky" });
    const r = await w.delegate();
    expect(w.host.get(r.sessionId)?.level).toBeUndefined();
    const err = await w.manager.setLevel(r.sessionId, "automatic").catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("refused");
    expect(w.host.get(r.sessionId)?.level).toBeUndefined();
  });

  test("idle: ask to accept-edits applies now, the view shows it, and the environment's later change leaves it alone", async () => {
    const w = make({ level: "ask" });
    const r = await personStart(w);
    expect(await w.manager.setLevel(r.sessionId, "accept-edits")).toBe("now");
    expect(w.host.get(r.sessionId)?.level).toBe("accept-edits");
    w.changeLevel("read-only");
    expect(w.host.get(r.sessionId)?.level).toBe("accept-edits");
  });

  test("raising during a turn waits for the turn's end; lowering during a turn applies now", async () => {
    const w = make({ level: "ask", script: [[{ exec: { seconds: 3 } }, { say: "done" }]] });
    const r = await personStart(w, "go");
    await waitFor(() => w.host.get(r.sessionId)?.status === "prompting" || undefined, "a running turn");
    expect(await w.manager.setLevel(r.sessionId, "accept-edits")).toBe("at-turn-end");
    // Recorded at once, though the turn keeps its old level.
    expect(w.host.get(r.sessionId)?.level).toBe("accept-edits");
    expect(await w.manager.setLevel(r.sessionId, "read-only")).toBe("now");
    expect(w.host.get(r.sessionId)?.level).toBe("read-only");
  });

  test("lowering during a turn: the next request the running turn makes carries the lowered level", async () => {
    const w = make({
      level: "accept-edits", held: true, // (With no sandbox at the higher level the running turn ends instead: `bot-agent-start.test.ts`.)
      script: [[
        { tool: { id: "t1", kind: "read", title: "First call", ask: true } },
        { exec: { seconds: 3 } },
        { tool: { id: "t2", kind: "other", title: "Second call", ask: true } },
      ]],
    });
    const seen: (string | undefined)[] = [];
    const real = w.approvals.request.bind(w.approvals);
    w.approvals.request = async (req, opts) => {
      if (req.kind === "agent-permission") seen.push((req as { level?: string }).level);
      return real(req, opts);
    };
    const r = await personStart(w, "go");
    await waitFor(() => (seen.length >= 1 ? true : undefined), "the first request");
    expect(await w.manager.setLevel(r.sessionId, "read-only")).toBe("now");
    await waitFor(() => (seen.length >= 2 ? true : undefined), "the second request");
    expect(seen.slice(0, 2)).toEqual(["accept-edits", "read-only"]);
  });

  test("a saved coding session that isn't running takes the level into its record and answers now; a saved bot's agent is refused; no session is not found", async () => {
    const w = make({ level: "ask" });
    w.host.open({ id: "coding_saved0001", kind: "coding", computer: w.computer }, new FakeSessionDriver());
    w.host.open({ id: "agent_saved000001", kind: "agent", bot: "alpha", computer: w.computer }, new FakeSessionDriver());
    expect(await w.manager.setLevel("coding_saved0001", "read-only")).toBe("now");
    expect(w.host.get("coding_saved0001")?.level).toBe("read-only");
    expect(((await w.manager.setLevel("agent_saved000001", "ask").catch((e: unknown) => e)) as { code?: string }).code).toBe("refused");
    expect(w.host.get("agent_saved000001")?.level).toBeUndefined();
    expect(((await w.manager.setLevel("coding_nobody0001", "ask").catch((e: unknown) => e)) as { code?: string }).code).toBe("not_found");
  });

  test("following the environment again: no level of its own is left, on disk either, and the environment's later change reaches it", async () => {
    const w = make({ level: "ask" });
    const r = await personStart(w);
    await w.manager.setLevel(r.sessionId, "read-only");
    expect(await w.manager.setLevel(r.sessionId, null)).toBe("now");
    expect(w.host.get(r.sessionId)?.level).toBeUndefined();
    expect(JSON.parse(readFileSync(sessionMetaPath(w.mossHome, undefined, r.sessionId), "utf8"))).not.toHaveProperty("level");
    w.changeLevel("accept-edits");
    expect(w.manager.sessionHooks().followedLevel?.(r.sessionId)).toBe("accept-edits");
  });

  test("following a higher environment during a turn waits for the turn's end, a lower one applies now", async () => {
    const w = make({ level: "ask", script: [[{ exec: { seconds: 3 } }, { say: "done" }]] });
    const r = await personStart(w, "go");
    await waitFor(() => w.host.get(r.sessionId)?.status === "prompting" || undefined, "a running turn");
    expect(await w.manager.setLevel(r.sessionId, "read-only")).toBe("now");
    expect(await w.manager.setLevel(r.sessionId, null)).toBe("at-turn-end");
    expect(w.host.get(r.sessionId)?.level).toBeUndefined();
    w.changeLevel("read-only");
    expect(await w.manager.setLevel(r.sessionId, null)).toBe("now");
  });

  test("an unknown session is not found, and nothing is recorded", async () => {
    const w = make();
    const err = await w.manager.setLevel("agent_nobody0000", "ask").catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("not_found");
  });

  test("the level is in the session's record on disk, so a restart keeps it", async () => {
    const w = make({ level: "ask" });
    const r = await personStart(w);
    await w.manager.setLevel(r.sessionId, "read-only");
    const meta = JSON.parse(readFileSync(sessionMetaPath(w.mossHome, undefined, r.sessionId), "utf8")) as { level?: string };
    expect(meta.level).toBe("read-only");
  });
});
