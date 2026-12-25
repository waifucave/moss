// A command an agent opens in a terminal tab in the person's own shell, by the session's level (the owner, 2026-12-24): fully automatic
// runs it; where the safety reviewer judges it is asked, and told that nothing contains the command; its no, or none, is a card
// with the exact line; ask is a card each time; read only refuses. No saved rule answers it, and a bot's agent has none.
import { describe, expect, test } from "bun:test";
import type { Card, Level } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../approvals/broker";
import { botApprovalCheck } from "../../approvals/bot-check";
import { reviewInputOf } from "../../approvals/request-reviewer";
import type { ApprovalRequest } from "../../contracts/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import type { AgentSessionFacts } from "../bridge/tools";
import { agentToolJudge, type AgentToolJudged } from "../plugin-reach";

const FACTS: AgentSessionFacts = { id: "code_x", kind: "coding", backend: "moss-code", computer: "Studio", root: "/work/shop" };
const LINE = "brew install jq && echo \"done\"";

function at(level: Level, verdict: "safe" | "risky" | "unavailable" = "unavailable", facts = FACTS, os: "macos" | "windows" = "windows") {
  const reviewed: ApprovalRequest[] = [];
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, localComputer: "Studio", opensOn: () => os, reviewer: async (r) => { reviewed.push(r); return verdict; } });
  const judge = agentToolJudge(botApprovalCheck(broker, { levelOf: () => level, commandsSandboxed: true, readRulesHeld: () => true }));
  const card = new Promise<Card | undefined>((resolve) => { broker.watch((e) => { if (e.type === "requested") resolve(e.card); }); setTimeout(() => resolve(undefined), 150); });
  const open = () => judge(facts, { computer: "Studio", origin: "user", session: facts }, { served: "Bash", input: { command: LINE }, callId: "c1", outsideTab: { cwd: "/work/shop" } });
  return { broker, reviewed, card, open };
}

describe("a terminal in the person's own shell", () => {
  test("fully automatic: it runs, with no card and no reviewer", async () => {
    const j = at("automatic");
    expect((await j.open()).allowed).toBe(true);
    expect([await j.card, j.reviewed.length]).toEqual([undefined, 0]);
  });

  test("read only: refused, with no card", async () => {
    const j = at("read-only");
    expect((await j.open()).allowed).toBe(false);
    expect(await j.card).toBeUndefined();
  });

  for (const level of ["ask-risky", "accept-edits"] as const) {
    // (Where bots keep their sandbox at this level, it is told that this is outside of it.)
    for (const [os, told, said] of [["macos", { open: true }, "in a terminal tab the user sees"], ["windows", { unsandboxed: true }, "outside the sandbox"]] as const) {
      test(`${level} on ${os}: the reviewer's yes runs it, and it was told of the terminal tab`, async () => {
        const j = at(level, "safe", FACTS, os);
        expect((await j.open()).allowed).toBe(true);
        expect(await j.card).toBeUndefined();
        const input = reviewInputOf(j.reviewed[0]!);
        expect(input).toMatchObject({ class: "bash", command: LINE, ...told, cwd: "/work/shop" });
        expect((input as { justification: string }).justification).toContain(said);
      });
    }
    for (const verdict of ["risky", "unavailable"] as const) {
      test(`${level}: the reviewer's ${verdict} is a card with the exact line, and the person's no refuses it`, async () => {
        const j = at(level, verdict);
        const answer = j.open();
        const card = (await j.card)!;
        expect(card.fields.command).toMatchObject({ type: "code", code: LINE });
        expect(JSON.stringify(card.fields.reason)).toContain("It runs as you");
        expect(JSON.stringify(card.fields.reason)).toContain("read rules won't hold");
        expect(card.options.some((o) => o.remember !== undefined)).toBe(false);
        j.broker.cancelSession(FACTS.id);
        expect((await answer).allowed).toBe(false);
      });
    }
  }

  test("ask: a card each time, with no reviewer asked first", async () => {
    const j = at("ask", "safe");
    const answer = j.open();
    expect((await j.card)!.fields.command).toMatchObject({ code: LINE });
    expect(j.reviewed).toHaveLength(0);
    j.broker.cancelSession(FACTS.id);
    expect((await answer).allowed).toBe(false);
  });

  test("a bot's agent has no such terminal, at any level", async () => {
    const j = at("automatic", "safe", { ...FACTS, id: "agent_x", kind: "agent", bot: "alpha" });
    expect(await j.open()).toMatchObject({ allowed: false, message: expect.stringContaining("only a coding session of the person's") });
  });

  test("a refusal names the tool the agent called, whatever it was judged as: by the person's no, and by the level", async () => {
    const calls: Omit<AgentToolJudged, "callId">[] = [
      { as: "Terminal", served: "Bash", input: { command: LINE }, outsideTab: { cwd: "/work/shop" } },
      { as: "Panel", served: "mcp__web__WebFetch", input: { url: "https://example.com/" } },
      { as: "Workspace", served: "mcp__moss__Workspace", input: { remove: ["/work/a"] }, removesWorktrees: ["/work/a"] },
      { as: "Sessions", served: "mcp__moss__Sessions", input: { task: "Go." }, startsSession: { folder: "home/Studio/app", agent: "moss-code" } },
      { as: "Routines", served: "mcp__moss__Routines", input: { instructions: "Look." }, makesRoutine: { name: "Hourly look", schedule: "every 1h", folder: "home/Studio/shop", agent: "moss-code" } },
      { served: "Bash", input: { command: LINE }, outsideTab: { cwd: "/work/shop" } },
    ];
    for (const [level, why] of [["ask", "the person declined it"], ["read-only", "this environment's level doesn't allow it"]] as const) {
      for (const c of calls) {
        const clock = new FakeClock();
        const broker = new MossApprovalBroker({ clock, levels: () => level, reviewer: async () => "unavailable" });
        const off = broker.watch((e) => {
          if (e.type !== "requested") return;
          queueMicrotask(() => void broker.answer(e.card.id, { optionId: e.card.options.find((o) => o.kind === "deny")!.id, hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: clock.now() } }, { role: "app" }));
        });
        const judge = agentToolJudge(botApprovalCheck(broker, { levelOf: () => level, commandsSandboxed: true }));
        expect(await judge(FACTS, { computer: "Studio", origin: "user", session: FACTS }, { ...c, callId: "c1" })).toEqual({ allowed: false, message: `${c.as ?? "Bash"} was refused: ${why}.` });
        off();
      }
    }
  });

  test("the same command inside the sandbox is judged as before", async () => {
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "ask-risky", reviewer: async () => { throw new Error("not asked"); } });
    const judge = agentToolJudge(botApprovalCheck(broker, { levelOf: () => "ask-risky", commandsSandboxed: true }));
    expect((await judge(FACTS, { computer: "Studio", origin: "user", session: FACTS }, { served: "Bash", input: { command: LINE }, callId: "c1" })).allowed).toBe(true);
  });
});
