// An act on GitHub that a sandboxed command asked for, which the engine runs with the person's own sign-in (`github/door.ts`): judged by the session's
// level as any command nothing contains, on the ordinary card, for bots and for a coding session alike.
import { describe, expect, test } from "bun:test";
import type { Card, Level } from "@waifucave/moss-protocol";
import { botApprovalCheck, ON_GITHUB_SENTENCE } from "../../src/approvals/bot-check";
import { MossApprovalBroker } from "../../src/approvals/broker";
import type { BotSessionContext } from "../../src/bots/service";
import type { ApprovalRequest } from "../../src/contracts/approval-broker";
import { FakeClock } from "../../src/contracts/fakes/clock";

const LINE = "gh issue create -R acme/thing --title Hello --body there";

function at(level: Level, verdict: "safe" | "risky" = "risky", command = LINE, onGithub = true) {
  const reviewed: ApprovalRequest[] = [];
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, localComputer: "Studio", reviewer: async (r) => { reviewed.push(r); return verdict; } });
  const card = new Promise<Card | undefined>((resolve) => { broker.watch((e) => { if (e.type === "requested") resolve(e.card); }); setTimeout(() => resolve(undefined), 150); });
  const ctx = { botId: "luna", sessionId: "s1", kind: "bot", computer: "Studio", paths: { scratch: "/tmp" }, caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" }, ...(onGithub ? { onGithub: true } : {}) } as unknown as BotSessionContext;
  const asked = botApprovalCheck(broker, { levelOf: () => level, commandsSandboxed: true })(ctx, () => "user")("Bash", { command }, { signal: new AbortController().signal, toolUseID: "c1" } as never);
  return { broker, reviewed, card, asked };
}

describe("an act on GitHub", () => {
  test("fully automatic runs it with no card; read only refuses it with none", async () => {
    for (const [level, behavior] of [["automatic", "allow"], ["read-only", "deny"]] as const) {
      const j = at(level);
      expect([level, (await j.asked)!.behavior, await j.card, j.reviewed.length]).toEqual([level, behavior, undefined, 0]);
    }
  });
  test("in between the reviewer judges it, where the same words in the sandbox alone need nobody; its no is the ordinary card with the exact words", async () => {
    for (const level of ["ask-risky", "accept-edits"] as const) {
      expect((await at(level, "risky", LINE, false).asked)!.behavior).toBe("allow");
      const yes = at(level, "safe");
      expect([(await yes.asked)!.behavior, yes.reviewed.length, await yes.card]).toEqual(["allow", 1, undefined]);
      const no = at(level, "risky"), card = (await no.card)!;
      expect(card.fields.command).toMatchObject({ code: LINE });
      expect(card.fields.reason).toMatchObject({ text: ON_GITHUB_SENTENCE });
      no.broker.cancelSession("s1");
      expect((await no.asked)!.behavior).toBe("deny");
    }
  });
  test("ask shows the card at once; a push offers no \"always\", as its commits never come again", async () => {
    const j = at("ask", "safe", "git push https://github.com/acme/thing.git abc:refs/heads/new"), card = (await j.card)!;
    expect([j.reviewed.length, card.options.some((o) => o.remember !== undefined)]).toEqual([0, false]);
    j.broker.cancelSession("s1");
    expect((await j.asked)!.behavior).toBe("deny");
  });
});
