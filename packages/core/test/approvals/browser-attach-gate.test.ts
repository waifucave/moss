// The built-in browser attach's gate: the Browser tool's setting and its per-site card, kept. Off
// refuses before any card; ask (the level) cards every time with no kept answer; the levels between
// keep the answer under the Browser tool's own rule key; always lets acts through with no card.
import { describe, expect, test } from "bun:test";
import type { Level } from "@waifucave/moss-protocol";
import { makeBrowserAttachGate } from "../../src/approvals/browser-attach-gate";
import type { MossApprovalRequest } from "../../src/approvals/broker";

function setup(opts: {
  computer?: () => string;
  setting?: { setting: "allow" } | { setting: "deny"; message: string } | undefined;
  level?: Level;
  allowed?: boolean;
  by?: string;
}) {
  const seen: MossApprovalRequest[] = [];
  const gate = makeBrowserAttachGate({
    broker: () => ({
      request: async (req: MossApprovalRequest) => {
        seen.push(req);
        return { allowed: opts.allowed ?? true, by: opts.by ?? "card" };
      },
    }) as never,
    setting: () => opts.setting,
    levelOf: () => opts.level,
    computer: opts.computer ?? (() => "Studio"),
    scratch: "/tmp",
  });
  return { gate, seen };
}

describe("the built-in browser attach gate", () => {
  test("a bot's browser act takes the registered environment name at the time of the act", async () => {
    let computer = "Studio";
    const { gate, seen } = setup({ computer: () => computer });
    const act = () => gate({ session: "s1", bot: "alpha", action: "act", host: "example.com", act: "click" });
    await act();
    computer = "Desk";
    await act();
    expect(seen.map((r) => r.computers)).toEqual([["Studio"], ["Desk"]]);
    expect(seen[1]!.fields.computer).toEqual({ type: "code", code: "Desk" });
  });

  test("the Browser tool turned off refuses every attach request, with no card", async () => {
    const { gate, seen } = setup({ setting: { setting: "deny", message: "off-message" } });
    expect(await gate({ session: "s1", action: "use" })).toBe("off-message");
    expect(await gate({ session: "s1", action: "act", host: "example.com", act: "click" })).toBe("off-message");
    expect(seen).toEqual([]);
  });

  test("always lets acts through with no card; looking never cards at any setting short of off", async () => {
    const always = setup({ setting: { setting: "allow" }, level: "ask" });
    expect(await always.gate({ session: "s1", action: "act", host: "example.com", act: "click" })).toBeUndefined();
    expect(always.seen).toEqual([]);
    const ask = setup({ level: "ask" });
    expect(await ask.gate({ session: "s1", action: "use" })).toBeUndefined();
    expect(await ask.gate({ session: "s1", action: "navigate", host: "example.com" })).toBeUndefined();
    expect(ask.seen).toEqual([]);
  });

  test("at ask the card is every time, with the old words and no kept answer", async () => {
    const { gate, seen } = setup({ level: "ask" });
    expect(await gate({ session: "s1", bot: "alpha", action: "act", host: "example.com", act: "click" })).toBeUndefined();
    expect(seen).toHaveLength(1);
    const req = seen[0]!;
    expect(req.cardAlways).toBe(true);
    expect(req.ruleKey).toBeUndefined();
    expect(req.effect).toBe("screen");
    expect(req.toolPlugin).toBe("moss/browser");
    expect(req.fields.title).toEqual({ type: "text", text: "Use the screen" });
    expect(req.fields.what).toEqual({ type: "code", code: "Click and type on example.com" });
    expect(req.fields.command).toEqual({ type: "code", code: "click" });
  });

  test("between ask and automatic the kept answer is the Browser tool's own rule; a decline refuses in plain words", async () => {
    const kept = setup({ level: "ask-risky" });
    expect(await kept.gate({ session: "s1", bot: "alpha", action: "act", host: "example.com", act: "type" })).toBeUndefined();
    expect(kept.seen[0]!.ruleKey).toBe("tool:mcp__browser__Browser@moss/browser(example.com)");
    expect(kept.seen[0]!.cardAlways).toBeUndefined();
    const declined = setup({ level: "ask-risky", allowed: false, by: "card" });
    expect(await declined.gate({ session: "s1", action: "act", host: "example.com", act: "click" }))
      .toBe("Refused: click and type on example.com was refused (the person declined it).");
    const leveled = setup({ level: "read-only", allowed: false, by: "level" });
    expect(await leveled.gate({ session: "s1", action: "act", host: "example.com", act: "click" }))
      .toBe("Refused: click and type on example.com was refused (this environment's level doesn't allow click and type in the browser).");
  });
});
