// A session an agent of the person's coding session starts (`Sessions`), by the session's level as its other acts: fully automatic starts it, the
// reviewer judges it where it judges, its no or none is a card with the whole task and the folder, ask is a card each time, read only refuses.
import { describe, expect, test } from "bun:test";
import type { Card, Level } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../approvals/broker";
import { botApprovalCheck } from "../../approvals/bot-check";
import { reviewInputOf } from "../../approvals/request-reviewer";
import type { ApprovalRequest } from "../../contracts/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import type { AgentSessionFacts } from "../bridge/tools";
import { agentToolJudge } from "../plugin-reach";

const FACTS: AgentSessionFacts = { id: "code_x", kind: "coding", backend: "moss-code", computer: "Studio", root: "/work/shop" };
const TASK = "Write the tests for the checkout.\nLeave the rest as it is.";

function at(level: Level, verdict: "safe" | "risky" | "unavailable" = "unavailable") {
  const reviewed: ApprovalRequest[] = [];
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, reviewer: async (r) => { reviewed.push(r); return verdict; } });
  const judge = agentToolJudge(botApprovalCheck(broker, { levelOf: () => level, commandsSandboxed: true }));
  const card = new Promise<Card | undefined>((resolve) => { broker.watch((e) => { if (e.type === "requested") resolve(e.card); }); setTimeout(() => resolve(undefined), 150); });
  const start = (more: { knows?: true } = {}) => judge(FACTS, { computer: "Studio", origin: "user", session: FACTS }, { served: "mcp__moss__Sessions", input: { task: TASK }, callId: "c1", startsSession: { folder: "home/Laptop/shop", agent: "codex", model: "gpt-6", ...more } });
  return { broker, reviewed, card, start };
}

describe("a session an agent starts", () => {
  test("fully automatic starts it with no card; read only refuses it with none", async () => {
    for (const [level, allowed] of [["automatic", true], ["read-only", false]] as const) {
      const j = at(level);
      expect([(await j.start()).allowed, await j.card, j.reviewed.length]).toEqual([allowed, undefined, 0]);
    }
  });

  for (const level of ["ask-risky", "accept-edits"] as const) {
    test(`${level}: the reviewer's yes starts it, told the task and the folder; its no is a card`, async () => {
      const yes = at(level, "safe");
      expect([(await yes.start()).allowed, await yes.card]).toEqual([true, undefined]);
      expect(JSON.stringify(reviewInputOf(yes.reviewed[0]!))).toContain("Write the tests for the checkout.");
      expect(JSON.stringify(reviewInputOf(yes.reviewed[0]!))).toContain("home/Laptop/shop");
      const no = at(level, "risky");
      const answer = no.start();
      expect(await no.card).toBeDefined();
      no.broker.cancelSession(FACTS.id);
      expect((await answer).allowed).toBe(false);
    });
  }

  test("ask: a card each time, in words, with the whole task, where it works and with what; no answer is kept", async () => {
    const j = at("ask", "safe");
    const answer = j.start();
    const card = (await j.card)!;
    expect(card.say?.ask).toBe("This coding session wants to start another session on Laptop");
    expect(card.fields.detail).toMatchObject({ code: TASK, language: "text" });
    expect(card.fields.host).toMatchObject({ code: "home/Laptop/shop" });
    expect(card.fields.source).toMatchObject({ rows: [{ label: "Agent", value: "codex" }, { label: "Model", value: "gpt-6" }] });
    expect(card.options.some((o) => o.remember !== undefined)).toBe(false);
    expect(j.reviewed).toHaveLength(0);
    j.broker.cancelSession(FACTS.id);
    expect((await answer).allowed).toBe(false);
  });

  test("ask: the card says when it begins with this whole conversation", async () => {
    const j = at("ask");
    const answer = j.start({ knows: true });
    expect((await j.card)!.fields.source).toMatchObject({ rows: [{ label: "Agent", value: "codex" }, { label: "Model", value: "gpt-6" }, { label: "Begins with", value: "This whole conversation" }] });
    j.broker.cancelSession(FACTS.id);
    expect((await answer).allowed).toBe(false);
  });
});
