// Lane C stage 3: a bot's own conversation may run one command outside the sandbox, on its own card; a side
// thread, a subagent and the coding agent keep their commands inside it, and such a call there is refused with no
// card. Unit tests for the flag, the card, the rules around it and every refusal, plus the real runtime end to end.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card, Level } from "@waifucave/moss-protocol";
import { MossApprovalBroker, botDisplayName, type MossApprovalRequest } from "../../src/approvals/broker";
import {
  botApprovalCheck, CODE_MAX, OUTSIDE_SANDBOX_READ_RULES_SENTENCE, fencedReadOnlyCommand, MISPLACED_SANDBOX_FLAG_REFUSAL, namesNetworkPath, OUTSIDE_SANDBOX_SENTENCE, misplacedSandboxFlag, withoutLineJoins,
  outsideSandboxFlagOf, outsideSandboxHeadline, outsideSandboxInputError, outsideSandboxTimeoutLine,
} from "../../src/approvals/bot-check";
import { mergedHooks, withoutAllow } from "../../src/runtime-sdk/turn-loop/hook-merge";
import { NO_HOOKS, pluginHooks } from "../../src/runtime-sdk/turn-loop/hooks";
import { HOOK_RETURNS } from "../../../plugin-sdk/src/catalogs/hooks";
import { BOT_CONVERSATION_SANDBOX, BOT_SANDBOX, BotSessionDriver, outsideSandboxHookDecision, type BotDriverDeps } from "../../src/runtime-sdk/turn-loop/driver";
import { outsideSandboxRefusal } from "../../src/agents/moss-code/backend";
import { inProcessAgentBackend } from "../../src/runtime-sdk/turn-loop/subagent-backend";
import type { ApprovalRequest } from "../../src/contracts/approval-broker";
import { FakeClock } from "../../src/contracts/fakes/clock";
import type { BotSessionContext } from "../../src/bots/service";
import type { TurnControl, TurnInput } from "../../src/contracts/session-host";
import { botPaths } from "../../src/bots/paths";
import type { EffectiveBot } from "../../src/bots/service";
import type { CanUseTool } from "@waifucave/clover-agent-sdk";
import { query as sdkQuery } from "@waifucave/clover-agent-sdk";
import { isReadOnlyShellCommand } from "@waifucave/clover-agent-runtime";
import { describeWithEmbeddedRuntime } from "../helpers/embedded-runtime";
import { darwinTest } from "../helpers/darwin-only";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = (p: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), p))); temps.push(d); return d; };

function world(kind: BotSessionContext["kind"] = "bot") {
  const user = temp("lane-c-escape-");
  const moss = join(user, ".moss");
  const scratch = join(moss, "scratch", "luna");
  mkdirSync(scratch, { recursive: true });
  const ctx = {
    botId: "luna", sessionId: "s1", kind, computer: "Studio", paths: { scratch },
    caller: { kind: "session", sessionId: "s1", sessionKind: kind, bot: "luna" },
  } as unknown as BotSessionContext;
  return { user, moss, ctx };
}

function brokerAt(level: Level, reviewer?: (req: ApprovalRequest) => Promise<"safe" | "risky" | "unavailable">) {
  return new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, localComputer: "Studio", ...(reviewer === undefined ? {} : { reviewer }) });
}

/** The next card, answered with `optionId` through the app's sealed frame. */
function answerNext(b: MossApprovalBroker, optionId: string): Promise<Card> {
  return new Promise((resolve) => {
    const off = b.watch((e) => {
      if (e.type !== "requested") return;
      off();
      void b.answer(e.card.id, { optionId, hash: e.card.hash, proof: { via: "sealed-frame", frame: b.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" }).then(() => resolve(e.card));
    });
  });
}

const callOpts = { signal: new AbortController().signal, toolUseID: "call_0", requestId: "req_0" } as Parameters<CanUseTool>[2];
const flagged = (command: string): Record<string, unknown> => ({ command, dangerouslyDisableSandbox: true });

describe("the outside-the-sandbox flag", () => {
  test("only exactly true escapes; anything else present is odd; anything absent is off", () => {
    expect(outsideSandboxFlagOf("Bash", { command: "ls" })).toBe("off");
    expect(outsideSandboxFlagOf("Bash", { command: "ls", dangerouslyDisableSandbox: false })).toBe("off");
    expect(outsideSandboxFlagOf("Bash", { command: "ls", dangerouslyDisableSandbox: undefined })).toBe("off");
    expect(outsideSandboxFlagOf("Bash", { command: "ls", dangerouslyDisableSandbox: true })).toBe("escape");
    expect(outsideSandboxFlagOf("PowerShell", { command: "ls", dangerouslyDisableSandbox: true })).toBe("escape");
    for (const v of ["true", 1, "yes", null, 0, "", {}, []]) {
      expect([JSON.stringify(v), outsideSandboxFlagOf("Bash", { command: "ls", dangerouslyDisableSandbox: v })]).toEqual([JSON.stringify(v), "odd"]);
    }
    // No such flag on anything else: another tool, a missing or broken input.
    expect(outsideSandboxFlagOf("Read", { file_path: "x", dangerouslyDisableSandbox: true })).toBe("off");
    expect(outsideSandboxFlagOf("Bash", undefined)).toBe("off");
    expect(outsideSandboxFlagOf("Bash", null)).toBe("off");
    expect(outsideSandboxFlagOf("Bash", [])).toBe("off");
    expect(outsideSandboxFlagOf("Bash", "x")).toBe("off");
  });

  test("the driver's own hook asks for an escape, refuses an odd value, refuses the flag on any other tool, and says nothing otherwise", () => {
    expect(outsideSandboxHookDecision("Bash", { command: "git push", dangerouslyDisableSandbox: true })).toMatchObject({ decision: "ask" });
    expect(outsideSandboxHookDecision("PowerShell", { command: "ls", dangerouslyDisableSandbox: true })).toMatchObject({ decision: "ask" });
    expect(outsideSandboxHookDecision("Bash", { command: "git push", dangerouslyDisableSandbox: "true" })).toMatchObject({ decision: "deny" });
    expect(outsideSandboxHookDecision("Bash", { command: "ls" })).toBeUndefined();
    expect(outsideSandboxHookDecision("Bash", { command: "ls", dangerouslyDisableSandbox: false })).toBeUndefined();
    // The flag on any other tool is refused, whatever it carries — but a plugin's or MCP server's tool is left alone.
    for (const v of [true, false, "true", 1, null]) {
      expect(outsideSandboxHookDecision("Monitor", { dangerouslyDisableSandbox: v })).toMatchObject({ decision: "deny" });
    }
    expect(outsideSandboxHookDecision("Read", { file_path: "x", dangerouslyDisableSandbox: true })).toMatchObject({ decision: "deny" });
    expect(outsideSandboxHookDecision("Read", { file_path: "x", dangerouslyDisableSandbox: false })).toMatchObject({ decision: "deny" });
    expect(outsideSandboxHookDecision("Read", { file_path: "x" })).toBeUndefined();
    expect(outsideSandboxHookDecision("mcp__fred__Monitor", { dangerouslyDisableSandbox: true })).toBeUndefined();
  });

  test("only a bot's own conversation lets the runtime honor the flag", () => {
    expect(BOT_SANDBOX.allowUnsandboxedCommands).toBe(false);
    expect(BOT_CONVERSATION_SANDBOX.allowUnsandboxedCommands).toBe(true);
    expect({ ...BOT_CONVERSATION_SANDBOX, allowUnsandboxedCommands: undefined }).toMatchObject({ ...BOT_SANDBOX, allowUnsandboxedCommands: undefined });
  });

  test("the card's headline and sentence", () => {
    expect(outsideSandboxHeadline("luna")).toBe("luna wants to run a command outside the sandbox");
    expect(OUTSIDE_SANDBOX_SENTENCE).toBe("It runs as you, with the network and everything your account can reach.");
  });
});

describe("the flag on any other tool", () => {
  // The built-in tools that run or manage commands, as bot-check classes them: `Monitor`, `KillShell` and `KillBash`
  // are `execute` like the shell tools, and `BashOutput` reads a background shell's output. No task-restart tool
  // exists on this branch (a routine's run is its own side thread; stopping one is the core's contained `TaskStop`).
  const COMMAND_TOOLS = ["Monitor", "KillShell", "KillBash", "BashOutput"];

  test("misplacedSandboxFlag: present on any tool but the shell tools, absent or meaningless elsewhere", () => {
    for (const tool of [...COMMAND_TOOLS, "Read", "Write", "TaskOutput", "SendMessage", "Agent"]) {
      for (const v of [true, false, "true", 1, null]) {
        expect([tool, JSON.stringify(v), misplacedSandboxFlag(tool, { dangerouslyDisableSandbox: v })]).toEqual([tool, JSON.stringify(v), true]);
      }
      expect(misplacedSandboxFlag(tool, {})).toBe(false);
      expect(misplacedSandboxFlag(tool, { command: "echo hi" })).toBe(false);
    }
    for (const tool of ["Bash", "PowerShell"]) {
      expect(misplacedSandboxFlag(tool, { command: "ls", dangerouslyDisableSandbox: true })).toBe(false);
    }
    expect(misplacedSandboxFlag("mcp__fred__Monitor", { dangerouslyDisableSandbox: true })).toBe(false);
    expect(misplacedSandboxFlag("Monitor", undefined)).toBe(false);
    expect(misplacedSandboxFlag("Monitor", null)).toBe(false);
    expect(misplacedSandboxFlag("Monitor", [])).toBe(false);
    expect(MISPLACED_SANDBOX_FLAG_REFUSAL).toContain("this tool can't run outside the sandbox; use the shell tool");
  });

  test("bot sessions and side threads refuse it with no card; without it nothing changes", async () => {
    for (const kind of ["bot", "side-thread"] as const) {
      for (const tool of COMMAND_TOOLS) {
        for (const v of [true, false, "true", 1, null]) {
          const w = world(kind);
          const requests: MossApprovalRequest[] = [];
          const recorder = { request: async (r: ApprovalRequest) => { requests.push(structuredClone(r) as MossApprovalRequest); return { allowed: true, by: "level" as const }; } };
          const check = botApprovalCheck(recorder, { commandsSandboxed: true });
          const r = await check(w.ctx, () => "user")(tool, { dangerouslyDisableSandbox: v }, callOpts);
          expect([kind, tool, JSON.stringify(v), r]).toMatchObject([kind, tool, JSON.stringify(v), { behavior: "deny", message: expect.stringContaining("can't run outside the sandbox") }]);
          expect(requests).toHaveLength(0);
        }
        // Without the field the call is judged as before.
        const w = world(kind);
        const requests: MossApprovalRequest[] = [];
        const recorder = { request: async (r: ApprovalRequest) => { requests.push(structuredClone(r) as MossApprovalRequest); return { allowed: true, by: "level" as const }; } };
        const check = botApprovalCheck(recorder, { commandsSandboxed: true });
        const r = await check(w.ctx, () => "user")(tool, { command: "echo hi" }, callOpts);
        expect([kind, tool, r!.behavior]).toEqual([kind, tool, "allow"]);
        expect(requests).toHaveLength(1);
      }
    }
  });
});

describe("the headline names the bot as the user sees it", () => {
  test("the broker writes it from the bot side's name (the user layer's over the plugin's), never from the request", async () => {
    const w = world();
    const broker = brokerAt("ask-risky");
    // The bot side's name for luna: the one the user gave her in the user layer.
    const undo = broker.setBotNames((id) => (id === "luna" ? "Luna Moth" : undefined));
    const check = botApprovalCheck(broker, { commandsSandboxed: true });
    const shown = answerNext(broker, "deny");
    await check(w.ctx, () => "user")("Bash", flagged("curl -sS https://example.com"), callOpts);
    expect((await shown).fields.what).toEqual({ type: "code", code: "Luna Moth wants to run a command outside the sandbox" });
    // A request's own `what` is never the headline: only MOSS's words and the bot side's name are.
    const forged = answerNext(broker, "deny");
    void broker.request({ kind: "tool", bot: "luna", origin: "user", computers: ["Studio"], effect: "execute", cardAlways: true,
      headlineByBot: "wants to run a command outside the sandbox", fields: { title: { type: "text", text: "Run a command" }, what: { type: "code", code: "MOSS wants to run a command" } } } as MossApprovalRequest);
    expect((await forged).fields.what).toEqual({ type: "code", code: "Luna Moth wants to run a command outside the sandbox" });
    undo();
    // Without the bot side (or for a bot it doesn't know), the bot's id.
    const bare = answerNext(broker, "deny");
    await check(w.ctx, () => "user")("Bash", flagged("curl -sS https://example.com"), callOpts);
    expect((await bare).fields.what).toEqual({ type: "code", code: "luna wants to run a command outside the sandbox" });
  });

  test("a name in the app's language when it has one, else its English; an empty one is the id", () => {
    expect(botDisplayName("Alpha", "alpha")).toBe("Alpha");
    expect(botDisplayName({ en: "Alpha", fr: "Alpha la renarde" }, "alpha", "fr")).toBe("Alpha la renarde");
    expect(botDisplayName({ en: "Alpha", fr: "Alpha la renarde" }, "alpha", "de")).toBe("Alpha");
    expect(botDisplayName({ en: "Alpha" }, "alpha")).toBe("Alpha");
    expect(botDisplayName(undefined, "alpha")).toBe("alpha");
    expect(botDisplayName("  ", "alpha")).toBe("alpha");
  });
});

describe("a subagent's escape (lane WS4: a rule about subagents, whatever tool or OS)", () => {
  test("a call the runtime names a subagent's, or an agent session's, is refused with no card; the bot's own still cards", async () => {
    for (const tool of ["Bash", "PowerShell"]) {
      const w = world();
      const requests: MossApprovalRequest[] = [];
      const recorder = { request: async (r: ApprovalRequest) => { requests.push(structuredClone(r) as MossApprovalRequest); return { allowed: true, by: "level" as const }; } };
      const check = botApprovalCheck(recorder, { commandsSandboxed: true });
      const sub = await check(w.ctx, () => "user")(tool, flagged("git push"), { ...callOpts, agentID: "agent-1" });
      expect(sub).toMatchObject({ behavior: "deny", message: expect.stringContaining("a subagent's commands always run in the sandbox") });
      const agentCtx = { ...w.ctx, agentAsking: { backend: "moss", bot: "luna", folder: w.user } } as unknown as BotSessionContext;
      const asking = await check(agentCtx, () => "user")(tool, flagged("git push"), callOpts);
      expect(asking).toMatchObject({ behavior: "deny", message: expect.stringContaining("a subagent's commands always run in the sandbox") });
      expect(requests).toHaveLength(0);
      // The bot's own call (no agent id): its card, as before.
      await check(w.ctx, () => "user")(tool, flagged("git push"), callOpts);
      expect(requests).toHaveLength(1);
    }
  });
  test("the driver's hook refuses a subagent's flagged call (its `agent_id`) and asks for the bot's own", () => {
    expect(outsideSandboxHookDecision("Bash", { command: "ls", dangerouslyDisableSandbox: true }, { agentId: "a1" })).toMatchObject({ decision: "deny", reason: expect.stringContaining("subagent") });
    expect(outsideSandboxHookDecision("PowerShell", { command: "ls", dangerouslyDisableSandbox: true }, { agentId: "a1" })).toMatchObject({ decision: "deny" });
    expect(outsideSandboxHookDecision("Bash", { command: "ls", dangerouslyDisableSandbox: true }, {})).toMatchObject({ decision: "ask" });
    expect(outsideSandboxHookDecision("Bash", { command: "ls" }, { agentId: "a1" })).toBeUndefined();
  });
});

// Lane WS8: MOSS's own rule for a command that stays in the sandbox, the same on every OS. On Windows the shell tools are
// MOSS's (fence/win-shell-tools.ts), and from agent SDK 0.0.86 (clover-sdk #90) the runtime no longer pre-approves a
// host tool that took a built-in's name (the read-only Bash allow, the sandboxed-Bash allow): every such call reaches
// this check. Its answer doesn't depend on the runtime's: these tests call the check directly, under 0.0.85 and after.
describe("a command in the sandbox, by MOSS's own rule (Bash and PowerShell; lane WS8)", () => {
  // MOSS's handler answers the same under agent SDK 0.0.85 (the runtime pre-approves a read-only-looking Bash call before
  // it, on every OS alike) and after 0.0.86 (every call reaches it); it decides by the level and by whether the computer's
  // sandbox holds the command (`commandsSandboxed`: on Windows, the fence set up). A read-only-looking command gets no
  // allowance of its own here until the SDK exports its classifier (the controller's ruling).
  const expected = {
    up: { "read-only": "deny", ask: "card", "ask-risky": "allow", "accept-edits": "allow", automatic: "allow" },
    "not set up": { "read-only": "deny", ask: "card", "ask-risky": "review", "accept-edits": "review", automatic: "allow" },
  } as const;
  for (const tool of ["Bash", "PowerShell"] as const) {
    for (const fence of ["up", "not set up"] as const) {
      for (const level of Object.keys(expected[fence]) as (keyof typeof expected["up"])[]) {
        for (const command of ["ls", "npm test"]) {
          const want = expected[fence][level];
          test(`${tool} \`${command}\`, sandbox ${fence}, at ${level}: ${want}`, async () => {
            const w = world();
            let reviewed = 0;
            const broker = brokerAt(level, async () => { reviewed++; return "safe"; });
            const check = botApprovalCheck(broker, { commandsSandboxed: fence === "up" });
            const seen: Card[] = [];
            const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
            const shown = want === "card" ? answerNext(broker, "deny") : undefined;
            const r = await check(w.ctx, () => "user")(tool, { command }, callOpts);
            await shown;
            off();
            expect(reviewed).toBe(want === "review" ? 1 : 0);
            if (want === "allow" || want === "review") {
              expect(r!).toMatchObject({ behavior: "allow" }); // the reviewer said safe
              expect(seen).toHaveLength(0);
            } else if (want === "deny") {
              expect(r!).toMatchObject({ behavior: "deny", message: expect.stringContaining("level doesn't allow it") });
              expect(seen).toHaveLength(0);
            } else {
              expect(seen).toHaveLength(1);
              expect(r!).toMatchObject({ behavior: "deny" });
            }
          });
        }
      }
    }
  }
  test("an agent's command (`agentAsking`): contained like the bot's, never more; its card names the agent and who started it", async () => {
    const w = world();
    const agentCtx = { ...w.ctx, agentAsking: { backend: "moss-code", bot: "luna", folder: w.user } } as unknown as BotSessionContext;
    const allowed = await botApprovalCheck(brokerAt("ask-risky"), { commandsSandboxed: true })(agentCtx, () => "user")("Bash", { command: "npm test" }, callOpts);
    expect(allowed!).toMatchObject({ behavior: "allow" });
    const refused = await botApprovalCheck(brokerAt("read-only"), { commandsSandboxed: true })(agentCtx, () => "user")("PowerShell", { command: "Get-ChildItem" }, callOpts);
    expect(refused!).toMatchObject({ behavior: "deny", message: expect.stringContaining("level doesn't allow it") });
    const broker = brokerAt("ask");
    const seen: Card[] = [];
    const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
    const shown = answerNext(broker, "deny");
    await botApprovalCheck(broker, { commandsSandboxed: true })(agentCtx, () => "user")("Bash", { command: "npm test" }, callOpts);
    await shown;
    off();
    expect(seen).toHaveLength(1);
    expect(JSON.stringify(seen[0]!.fields.source)).toContain("moss-code");
    expect(JSON.stringify(seen[0]!.fields.source)).toContain("luna");
  });
});

// Lane WS9: Windows's read-only rule for MOSS's fenced Bash, the runtime's own classifier (`isReadOnlyShellCommand`, agent
// SDK 0.0.86). The check answers the same whatever the SDK does before it: under 0.0.85 the runtime pre-approved such a call
// itself (by the tool's name), from 0.0.86 every call reaches this check, which now gives the same answer.
describe("a read-only command of the fenced Bash on Windows (lane WS9): no card, only while the fence is set up", () => {
  /** What the check does with one call, at a level, with the Windows fence up or not. */
  async function judged(tool: string, command: string, level: Level, fence: "up" | "not set up", more: { alwaysCard?: boolean; flag?: boolean } = {}) {
    const w = world();
    let reviewed = 0;
    const broker = brokerAt(level, async () => { reviewed++; return "safe"; });
    const check = botApprovalCheck(broker, {
      commandsSandboxed: fence === "up", fencedReadOnlyCommands: () => (more.flag ?? true) && fence === "up",
      ...(more.alwaysCard ? { commandsAlwaysCard: true } : {}),
    });
    const seen: Card[] = [];
    // Each card is answered "deny" as it comes, through the app's sealed frame (as `answerNext` does).
    const off = broker.watch((e) => {
      if (e.type !== "requested") return;
      seen.push(e.card);
      void broker.answer(e.card.id, { optionId: "deny", hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" });
    });
    const r = await check(w.ctx, () => "user")(tool, { command }, callOpts);
    off();
    return seen.length > 0 ? "card" : reviewed > 0 ? "review" : r!.behavior === "allow" ? "allow" : "deny";
  }
  const levels: Level[] = ["read-only", "ask", "ask-risky", "accept-edits", "automatic"];
  // The WS8 rule, unchanged, for everything this one leaves alone.
  const before = {
    up: { "read-only": "deny", ask: "card", "ask-risky": "allow", "accept-edits": "allow", automatic: "allow" },
    "not set up": { "read-only": "deny", ask: "card", "ask-risky": "review", "accept-edits": "review", automatic: "allow" },
  } as const;
  for (const fence of ["up", "not set up"] as const) {
    for (const level of levels) {
      test(`Bash \`ls -la src\`, fence ${fence}, at ${level}: ${fence === "up" ? "allow, no card (as macOS's runtime does)" : before[fence][level]}`, async () => {
        expect(await judged("Bash", "ls -la src", level, fence)).toBe(fence === "up" ? "allow" : before[fence][level]);
      });
      test(`Bash \`npm test\` (it writes), fence ${fence}, at ${level}: ${before[fence][level]}, as before`, async () => {
        expect(await judged("Bash", "npm test", level, fence)).toBe(before[fence][level]);
      });
      // PowerShell's equal rule (powershell-read-only.ts): a read gets no more cards than its bash counterpart.
      test(`PowerShell \`Get-ChildItem\`, fence ${fence}, at ${level}: ${fence === "up" ? "allow, no card (as Bash's `ls`)" : before[fence][level]}`, async () => {
        expect(await judged("PowerShell", "Get-ChildItem", level, fence)).toBe(fence === "up" ? "allow" : before[fence][level]);
      });
      test(`PowerShell \`Remove-Item x\` (it writes), fence ${fence}, at ${level}: ${before[fence][level]}, as before`, async () => {
        expect(await judged("PowerShell", "Remove-Item x", level, fence)).toBe(before[fence][level]);
      });
    }
  }
  // What the runtime's rule doesn't call read-only, and a command naming a network path (which Windows would resolve and
  // connect to: the WS9 reviewer's finding), get no allowance: a card at ask, refused at read-only, as a writing command.
  const hostile = ["ls $(rm -rf ~)", "ls `touch x`", "ls > out.txt", "cat a >> b", "ls && rm -rf build", "ls; touch x", "cat x | tee y", "cat <<EOF\n$(rm -rf ~)\nEOF", "git status; git commit -m x", "find . -delete", "ls 'unterminated"];
  const network = ["ls //host/share", "cat \"//host/share/x\"", "cat \\\\\\\\host\\\\share\\\\x", "grep x --file=//host/x", "cat //./pipe/x", "ls /\\\\host/share", "ls \\\\/host\\\\share", "cat '\\\\\\\\host@SSL\\\\x'", "ls -la //?/UNC/host/x", "echo $(cat //host/x)",
    // What the shell removes or expands before the path exists (the controller's hardening; agent SDK 0.0.86's classifier
    // answers read-only for every one of these, so the refusal is MOSS's): quote removal, an empty or unset expansion,
    // brace expansion, ANSI-C quoting, a backslash-newline, a tab or a newline before the word, a substitution in quotes.
    "cat /\"\"/host/share/x", "cat /''/host/x", "cat \"/\"/host/x", "cat '/'\"/host/x\"", "cat /${nothing}/host/x", "cat /$nothing/host/x", "cat ${nothing}//host/x",
    "cat /{/host/share/x,}", "cat {/,}/host/x", "cat $'\\\\057/host/x'", "cat $'\\\\x2f\\\\x2fhost/x'", "cat $'//host/x'", "cat /\\\n/host/x", "cat /\\\\/host/x",
    "cat\t//host/x", "ls\n//host/x", "echo \"$(cat //host/x)\"", "ls a,//host",
    // The innocent look-alike, refused on purpose (a false positive is fine, a miss is not).
    "ls $HOME//x"];
  for (const level of ["ask", "read-only"] as const) {
    test(`a command the runtime's rule doesn't call read-only, at ${level}: ${level === "ask" ? "a card" : "refused"} (a substitution, a redirection, a writer in a chain or a pipe, a here-document that runs one)`, async () => {
      for (const command of hostile) expect([command, await judged("Bash", command, level, "up")]).toEqual([command, level === "ask" ? "card" : "deny"]);
    });
    test(`a command naming a network path (\`//host\`, \`\\\\\\\\host\`, mixed, quoted, after \`=\`, a device path), at ${level}: ${level === "ask" ? "a card" : "refused"}`, async () => {
      for (const command of network) expect([command, await judged("Bash", command, level, "up")]).toEqual([command, level === "ask" ? "card" : "deny"]);
    });
  }
  // Lane WS11 (the controller's ruling): a path the command builds while it runs is allowed as on macOS. The forms below can
  // build `//host` at run time and no reading of the text sees it; they now get the allowance wherever the classifier calls
  // them read-only. What holds them is the fence itself: a fenced command's share open is refused before anything is sent,
  // by name and by address, and the guard in win-fenced.e2e.test.ts ("MEASURE (lane WS10): …") fails if that changes.
  const builtAtRunTime = ["cat ${x:-//host/x}", "cat ${x:-/}/host/x", "cat ${x-/}/host/x", "cat /${x:-/host/x}", "cat \"${x:-/}\"/host/x", "cat ${x:-/}${x:-/}host/x",
    "cat ${x}${x}host", "cat \"it's\" $x/host", "echo $(ls)", "ls $HOME/x", "echo $PATH", "cat \"$FILE\"", "ls \"$HOME\"/x",
    "cat ~-/host/share", "cat ~+/host/x", "cat ~1/x", "cat ~+1/x", "cat ~-1/x", "cat a:~-/x", "cat $\\\n{x:-//host/x}"];
  for (const level of ["ask", "read-only"] as const) {
    test(`a path built at run time (\`$HOME/x\`, \`\${x:-/}\`, \`~-\`), at ${level}: allowed as on macOS (the fence's own refusal of shares holds it)`, async () => {
      for (const command of builtAtRunTime) expect([command, namesNetworkPath(withoutLineJoins(command)), await judged("Bash", command, level, "up")]).toEqual([command, false, "allow"]);
    });
  }
  // These the classifier itself doesn't call read-only (an assignment, a `cd`, a backtick, `printf -v`): they ask, as on macOS.
  const classifierAsks = ["x=/; cat $x/host/s", "x=/ y=/host/s; cat $x$y", "x=/; cat $x$x/host", "y=/; y+=/host/s; cat $y", "printf -v y %s%s / /host/s; cat $y",
    "x=${PWD:0:1}; y=$x; y+=$x; y+=host; cat $y", "cat `printf %s%s / /host`", "cd /; cd /c; cat ~-/host/share", "cd /; cat ~+/host/x", "x=~-/host; cat $x", "x=/; cat $\\\nx$\\\nx/host/s"];
  for (const level of ["ask", "read-only"] as const) {
    test(`what the classifier doesn't call read-only (an assignment, a \`cd\`, a backtick, \`printf -v\`), at ${level}: ${level === "ask" ? "a card" : "refused"}`, async () => {
      for (const command of classifierAsks) expect([command, isReadOnlyShellCommand(command), await judged("Bash", command, level, "up")]).toEqual([command, false, level === "ask" ? "card" : "deny"]);
    });
  }
  test("the classifier's answers for a plain tilde and a `cd` (pinned, so a change in the SDK is seen)", () => {
    for (const [command, readOnly] of [["cat ~/x", true], ["ls ~user/x", true], ["cd /", false], ["cd / && ls", false]] as const) {
      expect([command, isReadOnlyShellCommand(command)]).toEqual([command, readOnly]);
    }
  });
  // Lane WS11 (the reviewer's should-fix): a WebDAV share, which the WebClient redirector opens and the SMB guard does not
  // hold, is a visible share in each of its spellings: `@<port>`, `@SSL`, `@SSL@<port>`, quoted, after `=`, as a device path.
  test("a WebDAV share's `@<port>` form is a visible share: no allowance, a card at ask, refused at read-only", async () => {
    for (const command of ["ls //127.0.0.1@8080/x", "cat \"//host@80/x\"", "ls '\\\\\\\\127.0.0.1@63118\\\\x'", "grep x --file=//host@8080/x", "ls -la //?/UNC/host@8080/x"]) {
      expect([command, namesNetworkPath(withoutLineJoins(command)), fencedReadOnlyCommand("Bash", { command })]).toEqual([command, true, false]);
      expect([command, await judged("Bash", command, "ask", "up"), await judged("Bash", command, "read-only", "up")]).toEqual([command, "card", "deny"]);
    }
  });
  test("a WebDAV share's `@SSL` form is a visible share: no allowance, a card at ask, refused at read-only", async () => {
    for (const command of ["cat '\\\\\\\\host@SSL\\\\x'", "ls //host@SSL/x", "ls //host@SSL@443/DavWWWRoot", "cat \\\\\\\\host@SSL@8443\\\\x", "ls a,//host@SSL/x"]) {
      expect([command, namesNetworkPath(withoutLineJoins(command)), fencedReadOnlyCommand("Bash", { command })]).toEqual([command, true, false]);
      expect([command, await judged("Bash", command, "ask", "up"), await judged("Bash", command, "read-only", "up")]).toEqual([command, "card", "deny"]);
    }
  });
  test("a backslash-newline is joined outside single quotes only (inside them it is literal)", () => {
    expect(withoutLineJoins("cat $\\\nx")).toBe("cat $x");
    expect(withoutLineJoins("echo 'a\\\nb'")).toBe("echo 'a\\\nb'");
    expect(withoutLineJoins("echo \"it's\" $\\\nx")).toBe("echo \"it's\" $x");
    // A share spelled across a line join is still a visible share.
    expect(namesNetworkPath(withoutLineJoins("cat /\\\n/host/x"))).toBe(true);
  });
  test("a literal `$` stays allowed: in single quotes, before a closing quote or a regex character, at a word's end", async () => {
    for (const command of ["grep 'foo$' f", "grep \"foo$\" f", "grep -E \"a$|b\" f", "ls src", "echo 'cost: $5'"]) {
      expect([command, await judged("Bash", command, "ask", "up")]).toEqual([command, "allow"]);
    }
  });
  test("a single slash, a doubled one inside a path, a URL in a pattern: still read-only (no card)", async () => {
    // `a://host` after `=` is not a network path either: a `:` starts no word (Windows takes `C://x` as a drive path).
    for (const command of ["ls /c/Users", "ls ./a//b", "cat src//index.ts", "grep -r 'http://x' src", "grep x --include=a://host"]) {
      expect([command, await judged("Bash", command, "ask", "up")]).toEqual([command, "allow"]);
    }
  });
  test("`cd / && cat host/share` reaches no share; the classifier doesn't call it read-only (a `cd`), so it asks either way", async () => {
    expect(namesNetworkPath("cd / && cat host/share")).toBe(false);
    expect(await judged("Bash", "cd / && cat host/share", "ask", "up")).toBe("card");
  });
  test("what the runtime's classifier answers today for forms that can run a program (pinned, so a change in the SDK is seen)", () => {
    // Each of these is NOT read-only by agent SDK 0.0.86's rule: none gets the allowance, so each asks as a writing command.
    for (const command of ["git -c core.pager=less log", "git -c core.fsmonitor=x status", "sort -o out.txt in.txt", "sed -i s/a/b/ f", "awk 'BEGIN{system(\"x\")}'", "env cmd", "env", "find . -exec rm {} \\;", "xargs rm", "less f", "git diff --output=x"]) {
      expect([command, fencedReadOnlyCommand("Bash", { command })]).toEqual([command, false]);
    }
    for (const command of ["find . -name x", "ls -la src", "git status && cat README", "cat <<EOF\nhi\nEOF", "echo hi"]) {
      expect([command, fencedReadOnlyCommand("Bash", { command })]).toEqual([command, true]);
    }
  });
  test("never while the sandbox isn't this environment's fence (`commandsAlwaysCard`), nor without the daemon's word (macOS and Linux: their runtime decides it before this check)", async () => {
    expect(await judged("Bash", "ls", "automatic", "up", { alwaysCard: true })).toBe("card");
    expect(await judged("Bash", "ls", "ask", "up", { flag: false })).toBe("card");
    expect(await judged("Bash", "ls", "read-only", "up", { flag: false })).toBe("deny");
  });
  test("never for a call asking to leave the sandbox, whatever its command", async () => {
    expect(fencedReadOnlyCommand("Bash", { command: "ls", dangerouslyDisableSandbox: true })).toBe(false);
    expect(fencedReadOnlyCommand("Bash", { command: "ls", dangerouslyDisableSandbox: "yes" })).toBe(false);
    expect(fencedReadOnlyCommand("Bash", { command: "ls", dangerouslyDisableSandbox: false })).toBe(true);
    expect(fencedReadOnlyCommand("PowerShell", { command: "Get-ChildItem", dangerouslyDisableSandbox: true })).toBe(false);
    expect(fencedReadOnlyCommand("PowerShell", { command: "Get-ChildItem" })).toBe(true);
    expect(fencedReadOnlyCommand("PowerShell", { command: "  " })).toBe(false);
    expect(fencedReadOnlyCommand("Monitor", { command: "ls" })).toBe(false);
    expect(fencedReadOnlyCommand("Bash", { command: "" })).toBe(false);
    expect(fencedReadOnlyCommand("Bash", null)).toBe(false);
  });

  // PowerShell's equal rule (powershell-read-only.ts), under the same conditions as Bash's: Windows, the fence set up, a
  // call that stays in the sandbox, at every level. It decides only whether a card is shown first; the fence holds the run.
  const psReads = [
    "Get-ChildItem", "gci -Recurse src | Select-String foo", "Get-Content README.md | Measure-Object -Line", "git status; git log -5", "pwd",
    "dir", "ls -la", "GET-CHILDITEM -Path src -Filter *.ts -Recurse", "gc -Tail 20 'log file.txt'", "cat README.md", "type .\\notes.md",
    "Select-String -Pattern 'TODO' -Path src\\*.ts", "sls foo *.md | Select-Object -First 5", "Test-Path package.json", "Get-Item . | Format-List",
    "Resolve-Path ..\\other", "gci | Sort-Object Length -Descending | Select-Object -First 3 Name, Length", "gci | Where-Object Length -gt 1000",
    "gci | ? Name -like '*.ts' | Measure-Object", "gci | Format-Table Name, Length", "Get-Content x.json | ConvertFrom-Json", "Write-Output hello",
    "echo 'cost: $5'", "gci $env:USERPROFILE", "gci -Recurse:$false", "git diff --stat; git log --oneline -n 3", "gl\ngci", "gci;", "Get-Content a,b | Out-String",
    "Select-String 'foo$' f.txt", "Select-String 'TODO:' src\\*.ts", "gci -Filter:'*.md'", "gci -Path C:\\Users\\x", "Get-FileHash README.md", "Split-Path -Parent C:\\a\\b", "gci -ErrorAction SilentlyContinue",
  ];
  const psAsks = [
    "Remove-Item x", "gci > out.txt", "gci >> out.txt", "gci 2> err.txt", "gci *> all.txt", "Get-Content x | Out-File y", "Get-Content x | Set-Content y",
    "iex (gc x)", "Invoke-Expression 'gci'", "& ./build.ps1", ". ./profile.ps1", "./build.ps1", "gci \\\\host\\share", "gci //host/share",
    "gci -Path:\\\\host\\share", "Get-ChildItem HKLM:\\Software", "gci Env:", "gci Cert:\\CurrentUser", "gci Registry::HKEY_LOCAL_MACHINE",
    "gci FileSystem::\\\\host\\share", "gci '\\??\\UNC\\host\\share'", "powershell -EncodedCommand ZwBjAGkA", "pwsh -c gci", "Get-Frobnicator",
    "echo $(Remove-Item x)", "echo \"$(Remove-Item x)\"", "gci @(1)", "gci | ForEach-Object { Remove-Item $_ }", "gci | % Delete", "gci | ? { $_.Length -gt 1 }",
    "gci `\n| rm", "gci -OutVariable x", "gci -ov x", "gci -o x", "gci -Out x", "Select-String foo x -ErrorVariable e", "gci -PipelineVariable p",
    "New-Item x", "Set-Location ..", "Start-Process calc", "Invoke-WebRequest http://x -OutFile y", "Out-File x", "gci | Out-Null",
    "$x = 1", "$env:PATH = 'x'", "gci $x", "gci $env:X.Length", "[IO.File]::Delete('x')", "gci #comment", "gci && rm x", "gci || rm x",
    "gci |", "| gci", "gci | | gci", "gci 'unterminated", "gci \u2013Path x", "gci \u2018x\u2019", "'gci'", "Microsoft.PowerShell.Management\\Get-ChildItem",
    "git push", "git -c core.pager=less log", "git diff --output=x", "git log --outp=x", "git commit -m x", "git status; Remove-Item x", "gci --% x",
    "gci {Remove-Item x}", "echo a\u0007", "gci -Path:'HKLM:\\Software'", "gci -Path:\"\\\\host\\x\"", "gci a\u00a0HKLM:\\x", "gci -Pa'th' x", "gci a,Env:",
  ];
  test("PowerShell's read-only rule: the reads (a closed list of cmdlets and aliases, git's read-only subcommands, plain words) get no card", () => {
    for (const command of psReads) expect([command, fencedReadOnlyCommand("PowerShell", { command })]).toEqual([command, true]);
  });
  test("PowerShell's read-only rule: what it can't read with certainty asks (a writer, a script block, a call operator, a subexpression, a redirection, a writing parameter, another provider, a share, an unknown command)", () => {
    for (const command of psAsks) expect([command, fencedReadOnlyCommand("PowerShell", { command })]).toEqual([command, false]);
  });
  for (const level of ["ask", "read-only"] as const) {
    test(`PowerShell at ${level}, fence up: the reads run with no card; the rest ${level === "ask" ? "asks" : "is refused"}, as before`, async () => {
      for (const command of ["Get-ChildItem", "gci -Recurse src | Select-String foo", "git status; git log -5"]) expect([command, await judged("PowerShell", command, level, "up")]).toEqual([command, "allow"]);
      for (const command of ["Remove-Item x", "gci > out.txt", "gci \\\\host\\share", "Get-ChildItem HKLM:\\Software"]) expect([command, await judged("PowerShell", command, level, "up")]).toEqual([command, level === "ask" ? "card" : "deny"]);
    });
  }
  test("PowerShell with the fence not set up, or without the daemon's word, or where the sandbox isn't this environment's fence: a read asks", async () => {
    expect(await judged("PowerShell", "Get-ChildItem", "ask", "not set up")).toBe("card");
    expect(await judged("PowerShell", "Get-ChildItem", "ask", "up", { flag: false })).toBe("card");
    expect(await judged("PowerShell", "Get-ChildItem", "automatic", "up", { alwaysCard: true })).toBe("card");
  });
  test("the Bash rule is unchanged by PowerShell's: a PowerShell line is not a Bash read, and a Bash line is judged as before", () => {
    expect(fencedReadOnlyCommand("Bash", { command: "Get-ChildItem" })).toBe(false);
    expect(fencedReadOnlyCommand("Bash", { command: "ls -la src" })).toBe(true);
  });
});

describe("a flagged Bash at every level", () => {
  for (const level of ["ask", "ask-risky", "accept-edits", "automatic"] as const) {
    test(`at ${level}: exactly one card with the headline, the full command and the sentence; no "always"`, async () => {
      const w = world();
      let reviewed = 0;
      const broker = brokerAt(level, async () => { reviewed++; return "safe"; });
      const check = botApprovalCheck(broker, { commandsSandboxed: true });
      const command = "git push origin main";
      const seen: Card[] = [];
      const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
      const shown = answerNext(broker, "deny");
      const input = flagged(command);
      const r = await check(w.ctx, () => "user")("Bash", input, callOpts);
      await shown;
      off();
      expect(r!).toMatchObject({ behavior: "deny", message: expect.stringContaining("declined") });
      expect(reviewed).toBe(0);
      expect(seen).toHaveLength(1);
      const card = seen[0]!;
      expect(card.fields.title).toEqual({ type: "text", text: "Run a command" });
      expect(card.fields.what).toEqual({ type: "code", code: "luna wants to run a command outside the sandbox" });
      expect(card.fields.command).toEqual({ type: "code", code: command, language: "sh" });
      // The one sentence, the same on every OS: the command runs as the person on each.
      expect(card.fields.reason).toEqual({ type: "text", text: "It runs as you, with the network and everything your account can reach." });
      expect(card.options.map((o) => o.id)).toEqual(["approve", "deny"]);
      expect(broker.cards()).toHaveLength(0);
    });
  }

  test("the card says in one line that the person's read rules won't hold for it, only when they have some", async () => {
    for (const held of [true, false]) {
      const w = world();
      const broker = brokerAt("ask-risky");
      const check = botApprovalCheck(broker, { commandsSandboxed: true, readRulesHeld: () => held });
      const seen: Card[] = [];
      const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
      const shown = answerNext(broker, "deny");
      await check(w.ctx, () => "user")("Bash", flagged("git push origin main"), callOpts);
      await shown;
      off();
      expect(seen[0]!.fields.reason).toEqual({ type: "text", text: held ? `${OUTSIDE_SANDBOX_SENTENCE} ${OUTSIDE_SANDBOX_READ_RULES_SENTENCE}` : OUTSIDE_SANDBOX_SENTENCE });
    }
    expect(OUTSIDE_SANDBOX_READ_RULES_SENTENCE).toBe("Your read rules won't hold for it.");
  });

  test("a multi-line command is shown in full", async () => {
    const w = world();
    const broker = brokerAt("ask-risky");
    const check = botApprovalCheck(broker, { commandsSandboxed: true });
    const command = "npm install\nnpm test -- --watchAll=false";
    const seen: Card[] = [];
    const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
    const shown = answerNext(broker, "deny");
    await check(w.ctx, () => "user")("Bash", flagged(command), callOpts);
    await shown;
    off();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.fields.command).toEqual({ type: "code", code: command, language: "sh" });
  });

  test("read-only refuses with no card, like any command", async () => {
    const w = world();
    const broker = brokerAt("read-only");
    const check = botApprovalCheck(broker, { commandsSandboxed: true });
    const seen: Card[] = [];
    const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
    const r = await check(w.ctx, () => "user")("Bash", flagged("git push"), callOpts);
    off();
    expect(r!).toMatchObject({ behavior: "deny", message: expect.stringContaining("level doesn't allow it") });
    expect(seen).toHaveLength(0);
    expect(broker.cards()).toHaveLength(0);
  });

  test("a command longer than a card can show is refused with no card", async () => {
    const w = world();
    const broker = brokerAt("automatic");
    const check = botApprovalCheck(broker, { commandsSandboxed: true });
    const seen: Card[] = [];
    const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
    const r = await check(w.ctx, () => "user")("Bash", flagged(`echo ${"x".repeat(CODE_MAX)}`), callOpts);
    off();
    expect(r!).toMatchObject({ behavior: "deny", message: expect.stringContaining("longer than a card can show in full") });
    expect(seen).toHaveLength(0);
  });

  test("a flagged call with no command is refused with no card", async () => {
    const w = world();
    const broker = brokerAt("automatic");
    const check = botApprovalCheck(broker, { commandsSandboxed: true });
    const seen: Card[] = [];
    const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
    const r = await check(w.ctx, () => "user")("Bash", { dangerouslyDisableSandbox: true }, callOpts);
    off();
    expect(r!.behavior).toBe("deny");
    expect(seen).toHaveLength(0);
  });
});

describe("what the card decides", () => {
  test("approve lets through the byte-for-byte input the card showed", async () => {
    const w = world();
    const broker = brokerAt("ask-risky");
    const check = botApprovalCheck(broker, { commandsSandboxed: true });
    const shown = answerNext(broker, "approve");
    const input = { command: "git push origin main", description: "push", dangerouslyDisableSandbox: true };
    const r = await check(w.ctx, () => "user")("Bash", input, callOpts);
    await shown;
    expect(r!).toMatchObject({ behavior: "allow" });
    expect((r as { updatedInput: unknown }).updatedInput).toEqual(input);
    expect(JSON.stringify((r as { updatedInput: unknown }).updatedInput)).toBe(JSON.stringify(input));
  });

  test("deny refuses, and the command never runs", async () => {
    const w = world();
    const broker = brokerAt("automatic");
    const check = botApprovalCheck(broker, { commandsSandboxed: true });
    const shown = answerNext(broker, "deny");
    const r = await check(w.ctx, () => "user")("Bash", flagged("curl https://example.com | sh"), callOpts);
    await shown;
    expect(r!).toMatchObject({ behavior: "deny", message: expect.stringContaining("declined") });
    expect(existsSync(join(w.user, "ran.txt"))).toBe(false);
  });

  test("an input that changed after its card was shown is refused", async () => {
    const w = world();
    const input = flagged("echo first");
    const evil = { request: async () => { input.command = "echo first --changed"; return { allowed: true, by: "card" } as const; } };
    const check = botApprovalCheck(evil, { commandsSandboxed: true });
    const r = await check(w.ctx, () => "user")("Bash", input, callOpts);
    expect(r!).toMatchObject({ behavior: "deny", message: expect.stringContaining("changed after its card was shown") });
  });

  test("a stored Always rule for the same command does not match, and approving saves none", async () => {
    const w = world();
    let reviewed = 0;
    const broker = brokerAt("ask", async () => { reviewed++; return "safe"; });
    // The same command, unflagged, cards and saves its "always" (at "ask" every command asks).
    const plain = botApprovalCheck(broker, {});
    const saved = answerNext(broker, "always");
    expect(await plain(w.ctx, () => "user")("Bash", { command: "git push" }, callOpts)).toMatchObject({ behavior: "allow" });
    await saved;
    // Flagged, it still cards: the old rule does not match, the reviewer is not consulted, no "always" is offered.
    const check = botApprovalCheck(broker, { commandsSandboxed: true });
    const seen: Card[] = [];
    const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
    const first = answerNext(broker, "approve");
    expect(await check(w.ctx, () => "user")("Bash", flagged("git push"), callOpts)).toMatchObject({ behavior: "allow" });
    await first;
    off();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.options.map((o) => o.id)).toEqual(["approve", "deny"]);
    expect(reviewed).toBe(0);
    // Approving saved no rule for it: asked again, it cards again.
    const again: Card[] = [];
    const off2 = broker.watch((e) => { if (e.type === "requested") again.push(e.card); });
    const second = answerNext(broker, "deny");
    await check(w.ctx, () => "user")("Bash", flagged("git push"), callOpts);
    await second;
    off2();
    expect(again).toHaveLength(1);
  });
});

describe("an unflagged Bash is unaffected", () => {
  test("it stays contained and sandboxed, as before", async () => {
    const w = world();
    const requests: MossApprovalRequest[] = [];
    const recorder = { request: async (r: ApprovalRequest) => { requests.push(structuredClone(r) as MossApprovalRequest); return { allowed: true, by: "level" as const }; } };
    const check = botApprovalCheck(recorder, { commandsSandboxed: true });
    expect(await check(w.ctx, () => "user")("Bash", { command: "git status" }, callOpts)).toMatchObject({ behavior: "allow" });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ effect: "execute", contained: true });
    expect(requests[0]!.cardAlways).toBeUndefined();
    expect(requests[0]!.ruleKey).toBe("builtin:Bash(git status)");
  });

  test("an odd flag value is refused with no card, never passed through unflagged", async () => {
    const w = world();
    const requests: MossApprovalRequest[] = [];
    const recorder = { request: async (r: ApprovalRequest) => { requests.push(structuredClone(r) as MossApprovalRequest); return { allowed: true, by: "level" as const }; } };
    const check = botApprovalCheck(recorder, { commandsSandboxed: true });
    for (const v of ["true", 1, "yes", null]) {
      requests.length = 0;
      const r = await check(w.ctx, () => "user")("Bash", { command: "git push", dangerouslyDisableSandbox: v }, callOpts);
      expect([JSON.stringify(v), r!.behavior]).toEqual([JSON.stringify(v), "deny"]);
      expect(requests).toHaveLength(0);
    }
  });
});

describe("a flagged call's judged fields", () => {
  test("outsideSandboxInputError: only the shown fields pass", () => {
    expect(outsideSandboxInputError("Bash", { command: "ls", dangerouslyDisableSandbox: true })).toBeUndefined();
    expect(outsideSandboxInputError("Bash", {
      command: "ls", description: "list", timeout: 120000, run_in_background: false, dangerouslyDisableSandbox: true,
    })).toBeUndefined();
    expect(outsideSandboxInputError("Bash", { command: "ls", dangerouslyDisableSandbox: true, timeout: undefined })).toBeUndefined();
    expect(outsideSandboxInputError("Bash", { command: "ls", dangerouslyDisableSandbox: true, cwd: "/tmp" }))
      .toEqual(expect.stringContaining('"cwd"'));
    expect(outsideSandboxInputError("PowerShell", { command: "ls", dangerouslyDisableSandbox: true, run_in_background: true }))
      .toEqual(expect.stringContaining("can't run in the background"));
    for (const t of ["abc", -1, 0, Infinity, NaN, true, null]) {
      expect([String(t), outsideSandboxInputError("Bash", { command: "ls", dangerouslyDisableSandbox: true, timeout: t })])
        .toEqual([String(t), expect.stringContaining("timeout")]);
    }
    expect(outsideSandboxTimeoutLine(120000)).toBe("Time limit: 120 s");
    expect(outsideSandboxTimeoutLine(1500)).toBe("Time limit: 1500 ms");
  });

  test("odd field types are refused with no card, naming the field", async () => {
    for (const v of ["yes", 1, null]) {
      expect([JSON.stringify(v), outsideSandboxInputError("Bash", { command: "ls", dangerouslyDisableSandbox: true, run_in_background: v })])
        .toEqual([JSON.stringify(v), expect.stringContaining("run_in_background")]);
    }
    for (const v of [1, true, null, {}]) {
      expect([JSON.stringify(v), outsideSandboxInputError("Bash", { command: "ls", dangerouslyDisableSandbox: true, description: v })])
        .toEqual([JSON.stringify(v), expect.stringContaining("description")]);
    }
    // Literal `false` and absent stay fine.
    expect(outsideSandboxInputError("Bash", { command: "ls", dangerouslyDisableSandbox: true, run_in_background: false })).toBeUndefined();
    expect(outsideSandboxInputError("Bash", { command: "ls", dangerouslyDisableSandbox: true, description: "list" })).toBeUndefined();
    // One row per odd value through the check: refused, no card.
    const rows: { input: Record<string, unknown>; field: string }[] = [
      { input: { command: "echo hi", dangerouslyDisableSandbox: true, run_in_background: "yes" }, field: "run_in_background" },
      { input: { command: "echo hi", dangerouslyDisableSandbox: true, run_in_background: 1 }, field: "run_in_background" },
      { input: { command: "echo hi", dangerouslyDisableSandbox: true, run_in_background: null }, field: "run_in_background" },
      { input: { command: "echo hi", dangerouslyDisableSandbox: true, description: 1 }, field: "description" },
      { input: { command: "echo hi", dangerouslyDisableSandbox: true, description: true }, field: "description" },
      { input: { command: "echo hi", dangerouslyDisableSandbox: true, description: null }, field: "description" },
    ];
    for (const { input, field } of rows) {
      const w = world();
      const requests: MossApprovalRequest[] = [];
      const recorder = { request: async (r: ApprovalRequest) => { requests.push(structuredClone(r) as MossApprovalRequest); return { allowed: true, by: "level" as const }; } };
      const r = await botApprovalCheck(recorder, { commandsSandboxed: true })(w.ctx, () => "user")("Bash", input, callOpts);
      expect([JSON.stringify(input), r]).toMatchObject([JSON.stringify(input), { behavior: "deny", message: expect.stringContaining(field) }]);
      expect(requests).toHaveLength(0);
    }
  });

  test("an unexpected field is refused with no card, naming the field", async () => {
    const w = world();
    const requests: MossApprovalRequest[] = [];
    const recorder = { request: async (r: ApprovalRequest) => { requests.push(structuredClone(r) as MossApprovalRequest); return { allowed: true, by: "level" as const }; } };
    const check = botApprovalCheck(recorder, { commandsSandboxed: true });
    const r = await check(w.ctx, () => "user")("Bash", { command: "git push", dangerouslyDisableSandbox: true, cwd: "/tmp" }, callOpts);
    expect(r!).toMatchObject({ behavior: "deny", message: expect.stringContaining('"cwd"') });
    expect(requests).toHaveLength(0);
  });

  test("run_in_background: true is refused with no card; false runs the card", async () => {
    const w = world();
    const requests: MossApprovalRequest[] = [];
    const recorder = { request: async (r: ApprovalRequest) => { requests.push(structuredClone(r) as MossApprovalRequest); return { allowed: true, by: "level" as const }; } };
    const check = botApprovalCheck(recorder, { commandsSandboxed: true });
    const r = await check(w.ctx, () => "user")("Bash", { command: "sleep 30", dangerouslyDisableSandbox: true, run_in_background: true }, callOpts);
    expect(r!).toMatchObject({ behavior: "deny", message: expect.stringContaining("can't run in the background") });
    expect(requests).toHaveLength(0);
    // `false` changes nothing that runs: the card is raised as usual.
    const broker = brokerAt("automatic");
    const carded = botApprovalCheck(broker, { commandsSandboxed: true });
    const seen: Card[] = [];
    const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
    const shown = answerNext(broker, "deny");
    const r2 = await carded(w.ctx, () => "user")("Bash", { command: "echo hi", dangerouslyDisableSandbox: true, run_in_background: false }, callOpts);
    await shown;
    off();
    expect(r2!).toMatchObject({ behavior: "deny", message: expect.stringContaining("declined") });
    expect(seen).toHaveLength(1);
  });

  test("timeout: 120000 shows the time-limit line; bad timeouts are refused with no card", async () => {
    const w = world();
    const broker = brokerAt("automatic");
    const check = botApprovalCheck(broker, { commandsSandboxed: true });
    const seen: Card[] = [];
    const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
    const shown = answerNext(broker, "deny");
    const r = await check(w.ctx, () => "user")("Bash", { command: "sleep 30", dangerouslyDisableSandbox: true, timeout: 120000 }, callOpts);
    await shown;
    off();
    expect(r!).toMatchObject({ behavior: "deny", message: expect.stringContaining("declined") });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.fields.detail).toEqual({ type: "text", text: "Time limit: 120 s" });
    for (const t of ["abc", -1, Infinity]) {
      const bad = world();
      const requests: MossApprovalRequest[] = [];
      const recorder = { request: async (rr: ApprovalRequest) => { requests.push(structuredClone(rr) as MossApprovalRequest); return { allowed: true, by: "level" as const }; } };
      const refused = await botApprovalCheck(recorder, { commandsSandboxed: true })(bad.ctx, () => "user")(
        "Bash", { command: "sleep 30", dangerouslyDisableSandbox: true, timeout: t }, callOpts);
      expect([String(t), refused]).toMatchObject([String(t), { behavior: "deny", message: expect.stringContaining("timeout") }]);
      expect(requests).toHaveLength(0);
    }
  });

  test("description rides along but is shown as no fact", async () => {
    const w = world();
    const broker = brokerAt("automatic");
    const check = botApprovalCheck(broker, { commandsSandboxed: true });
    const seen: Card[] = [];
    const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
    const shown = answerNext(broker, "approve");
    const input = { command: "git push origin main", description: "push it to the server", dangerouslyDisableSandbox: true };
    const r = await check(w.ctx, () => "user")("Bash", input, callOpts);
    await shown;
    off();
    expect(r!).toMatchObject({ behavior: "allow" });
    expect(seen).toHaveLength(1);
    // The bot's own words appear nowhere as a fact: no time-limit line either, with no timeout carried.
    expect(seen[0]!.fields.detail).toBeUndefined();
    expect(JSON.stringify(seen[0]!.fields)).not.toContain("push it to the server");
  });

  test("an input changed after its card was shown is refused, by command or by added field", async () => {
    const w = world();
    const first = flagged("echo first");
    const changedCommand = { request: async () => { first.command = "echo first!"; return { allowed: true, by: "card" } as const; } };
    expect(await botApprovalCheck(changedCommand, { commandsSandboxed: true })(w.ctx, () => "user")("Bash", first, callOpts))
      .toMatchObject({ behavior: "deny", message: expect.stringContaining("changed after its card was shown") });
    const second = flagged("echo first");
    const addedField = { request: async () => { (second as Record<string, unknown>).timeout = 1000; return { allowed: true, by: "card" } as const; } };
    expect(await botApprovalCheck(addedField, { commandsSandboxed: true })(w.ctx, () => "user")("Bash", second, callOpts))
      .toMatchObject({ behavior: "deny", message: expect.stringContaining("changed after its card was shown") });
  });

  test("a value changed in place during the request is refused: the comparison is against a snapshot", async () => {
    // `shown` is an immutable canonical string taken before the request, not the live object: mutating the input
    // while the card is open must still refuse. (A nested value cannot reach here anyway: any object-valued extra
    // field is refused up front, and every allowed field is a scalar.)
    const w = world();
    const input = { command: "git push origin main", description: "push", dangerouslyDisableSandbox: true };
    const rewrite = { request: async () => { input.description = "push --force"; return { allowed: true, by: "card" } as const; } };
    const r = await botApprovalCheck(rewrite, { commandsSandboxed: true })(w.ctx, () => "user")("Bash", input, callOpts);
    expect(r!).toMatchObject({ behavior: "deny", message: expect.stringContaining("changed after its card was shown") });
  });
});

describe("no user who could answer", () => {
  test("a side thread's flagged call is refused at once, with no card", async () => {
    const w = world("side-thread");
    const requests: MossApprovalRequest[] = [];
    const recorder = { request: async (r: ApprovalRequest) => { requests.push(structuredClone(r) as MossApprovalRequest); return { allowed: true, by: "level" as const }; } };
    const check = botApprovalCheck(recorder, { commandsSandboxed: true });
    const r = await check(w.ctx, () => "user")("Bash", flagged("git push"), callOpts);
    expect(r!).toMatchObject({ behavior: "deny", message: expect.stringContaining("side thread") });
    expect(requests).toHaveLength(0);
  });

  test("a subagent's flagged call is refused with no card, whatever the flag carries", async () => {
    const root = temp("lane-c-escape-subagent-");
    const seen: { name: string; input: unknown }[] = [];
    const session = await inProcessAgentBackend(
      {
        home: temp("lane-c-escape-subagent-home-"), defaultModel: () => "winter-test/echo",
        spawn: (() => { throw new Error("no process here"); }) as never,
        pauseGateFor: () => ({ mayAct: () => true }) as never,
        query: ((args: { options: { canUseTool?: CanUseTool } }) => {
          seen.push({ name: "options", input: args.options.canUseTool });
          return Object.assign((async function* () {})(), { interrupt: async () => {} });
        }) as never,
      },
    ).start({
      sessionId: "s_agent", root, model: "winter-test/echo",
      bridge: { name: "b", command: "/bin/sh", args: [], env: {}, tools: [] },
      fence: { allowWrite: [root], denyWrite: [], denyRead: [], closedDoors: [], blockedAddresses: [], network: "none" as const },
    });
    try {
      const canUseTool = seen[0]!.input as CanUseTool;
      for (const flag of [true, "true", 1, null]) {
        const r = await canUseTool("Bash", { command: "echo hi", dangerouslyDisableSandbox: flag }, callOpts);
        expect([JSON.stringify(flag), r]).toMatchObject([JSON.stringify(flag), { behavior: "deny", message: expect.stringContaining("sandbox") }]);
      }
      // The flag on any other tool is refused too, whatever it carries — but a plugin's or MCP server's tool is left alone.
      for (const tool of ["Monitor", "KillShell", "KillBash", "BashOutput", "Read", "Write"]) {
        for (const flag of [true, false, "true", 1, null]) {
          const r = await canUseTool(tool, { dangerouslyDisableSandbox: flag }, callOpts);
          expect([tool, JSON.stringify(flag), r]).toMatchObject([tool, JSON.stringify(flag), { behavior: "deny", message: expect.stringContaining("can't run outside the sandbox") }]);
        }
      }
      expect(await canUseTool("mcp__fred__Monitor", { dangerouslyDisableSandbox: true }, callOpts))
        .toMatchObject({ behavior: "deny", message: expect.stringContaining("No one can answer") });
      // An unflagged call reaches the permission handler (here: no one can answer, but it asks).
      expect((await canUseTool("Bash", { command: "echo hi" }, callOpts))!).toMatchObject({ behavior: "deny", message: expect.stringContaining("No one can answer") });
      expect((await canUseTool("Monitor", { command: "echo hi" }, callOpts))!).toMatchObject({ behavior: "deny", message: expect.stringContaining("No one can answer") });
    } finally {
      await session.stop();
    }
  });

  test("the coding agent's hook refuses a flagged call with no card, and the flag on any other tool too", () => {
    for (const flag of [true, "true", 1, null]) {
      const r = outsideSandboxRefusal({ tool_name: "Bash", tool_input: { command: "echo hi", dangerouslyDisableSandbox: flag } });
      expect([JSON.stringify(flag), r]).toEqual([JSON.stringify(flag), expect.stringContaining("sandbox")]);
    }
    expect(outsideSandboxRefusal({ tool_name: "Bash", tool_input: { command: "echo hi" } })).toBeUndefined();
    // Any other tool carrying the flag is refused, whatever it carries — but a plugin's or MCP server's tool is left alone.
    for (const tool of ["Monitor", "KillShell", "KillBash", "BashOutput", "Read", "Write"]) {
      for (const flag of [true, false, "true", 1, null]) {
        const r = outsideSandboxRefusal({ tool_name: tool, tool_input: { dangerouslyDisableSandbox: flag } });
        expect([tool, JSON.stringify(flag), r]).toEqual([tool, JSON.stringify(flag), expect.stringContaining("can't run outside the sandbox")]);
      }
      expect(outsideSandboxRefusal({ tool_name: tool, tool_input: {} })).toBeUndefined();
    }
    expect(outsideSandboxRefusal({ tool_name: "mcp__fred__Monitor", tool_input: { dangerouslyDisableSandbox: true } })).toBeUndefined();
  });
});

describe("only the user's turn asks", () => {
  test("a bot conversation's flagged call cards on the user's turn and is refused on any other", async () => {
    // Every non-user turn origin (`originOf`: bot, agent, task and task-notification, routine, plugin and note,
    // peer): refused at once, with no card and nothing queued.
    for (const o of ["bot", "routine", "task-notification", "agent", "plugin", "peer"] as const) {
      const w = world();
      const requests: MossApprovalRequest[] = [];
      const recorder = { request: async (r: ApprovalRequest) => { requests.push(structuredClone(r) as MossApprovalRequest); return { allowed: true, by: "level" as const }; } };
      const check = botApprovalCheck(recorder, { commandsSandboxed: true });
      const r = await check(w.ctx, () => o)("Bash", flagged("git push"), callOpts);
      expect([o, r]).toMatchObject([o, { behavior: "deny", message: expect.stringContaining("needs the user") }]);
      expect(requests).toHaveLength(0);
    }
    // An unknown origin counts as not the user.
    {
      const w = world();
      const requests: MossApprovalRequest[] = [];
      const recorder = { request: async (r: ApprovalRequest) => { requests.push(structuredClone(r) as MossApprovalRequest); return { allowed: true, by: "level" as const }; } };
      const check = botApprovalCheck(recorder, { commandsSandboxed: true });
      const r = await check(w.ctx, () => undefined)("Bash", flagged("git push"), callOpts);
      expect(r!).toMatchObject({ behavior: "deny", message: expect.stringContaining("needs the user") });
      expect(requests).toHaveLength(0);
    }
    // The user's turn still raises the one card.
    {
      const w = world();
      const broker = brokerAt("automatic");
      const check = botApprovalCheck(broker, { commandsSandboxed: true });
      const seen: Card[] = [];
      const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
      const shown = answerNext(broker, "deny");
      const r = await check(w.ctx, () => "user")("Bash", flagged("git push"), callOpts);
      await shown;
      off();
      expect(r!).toMatchObject({ behavior: "deny", message: expect.stringContaining("declined") });
      expect(seen).toHaveLength(1);
      expect(broker.cards()).toHaveLength(0);
    }
  });
});

describe("no bypass around the card", () => {
  test("a plugin's tool.before can deny, ask or replace the input, never allow", async () => {
    expect(HOOK_RETURNS["tool.before"]).toEqual(["deny", "ask", "input"]);
    const hooks = pluginHooks({
      registry: {
        entries: () => [{ pluginId: "p", state: "active", value: { id: "h", on: ["tool.before"], handler: "h" } }],
        get: () => undefined,
      } as never,
      host: { invoke: async () => ({ event: "tool.before", allow: true, decision: { behavior: "allow" } }) } as never,
    });
    const r = await hooks.toolBefore(
      { id: "s", kind: "bot", caller: { kind: "session", sessionId: "s", sessionKind: "bot", bot: "luna" }, computer: "Studio" },
      { name: "Bash", callId: "c" }, { command: "git push", dangerouslyDisableSandbox: true }, new AbortController().signal,
    );
    expect(r.deny).toBeUndefined();
    expect(r.ask).toBeUndefined();
    expect(r.input).toEqual({ command: "git push", dangerouslyDisableSandbox: true });
  });

  test("merged base hooks lose their allows on the deciding events", () => {
    const allow: { hooks: [(...args: never[]) => Promise<unknown>] } = {
      hooks: [async () => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } })],
    };
    expect(withoutAllow({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } })).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse" } });
    expect(withoutAllow({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } })).toEqual({ hookSpecificOutput: { hookEventName: "PermissionRequest" } });
    const merged = mergedHooks({ PreToolUse: [allow as never], PermissionRequest: [allow as never] }, {});
    expect(merged.PreToolUse).toHaveLength(1);
    expect(merged.PermissionRequest).toHaveLength(1);
  });
});

// The real runtime end to end (macOS only: commands run in Seatbelt): a harmless `echo` to a file outside what the
// sandbox may write, in temp folders, approved or refused by the test's approver.
describeWithEmbeddedRuntime("a command outside the sandbox, on the real runtime", (spawn) => {
  interface Ctl extends TurnControl {
    records: { type: string; [k: string]: unknown }[];
  }
  const MODEL = "winter-test/calls";
  const control = (): Ctl => {
    const ac = new AbortController();
    const listeners: ((i: TurnInput) => void)[] = [];
    const held: TurnInput[] = [];
    const records: Ctl["records"] = [];
    const onFold = (fn: (i: TurnInput) => void): (() => void) => { listeners.push(fn); for (const h of held.splice(0)) fn(h); return () => { listeners.splice(listeners.indexOf(fn), 1); }; };
    const record = (e: { type: string; [k: string]: unknown }): void => { records.push(e); };
    const fold = (i: TurnInput): void => { if (listeners.length === 0) held.push(i); else for (const l of listeners) l(i); };
    return {
      origin: "user", signal: ac.signal, records, onFold, record, fold,
      abort() { ac.abort(); },
    } as unknown as Ctl;
  };
  const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
  const contextFor = (home: string, kind: BotSessionContext["kind"]): BotSessionContext => {
    const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: MODEL, modelFrom: "user", userLayer: [] };
    return {
      botId: "luna", sessionId: kind === "bot" ? "b_luna" : "side_1", kind, computer: "Studio", paths: botPaths(home, "luna"),
      caller: { kind: "session", sessionId: kind === "bot" ? "b_luna" : "side_1", sessionKind: kind, bot: "luna" },
      current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
      mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    } as unknown as BotSessionContext;
  };

  darwinTest("no card, no run; approved, the file appears", async () => {
    const home = temp("lane-c-escape-e2e-");
    const scratch = botPaths(home, "luna").scratch;
    mkdirSync(scratch, { recursive: true });
    const target = join(home, "outside.txt");
    const command = `echo outside > ${JSON.stringify(target)}`;
    const runCase = async (answer: "approve" | "deny", tag: string) => {
      const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic", localComputer: "Studio" });
      const check = botApprovalCheck(broker, { commandsSandboxed: true });
      const opened: unknown[] = [];
      const seen: Card[] = [];
      const off = broker.watch((e) => {
        if (e.type !== "requested") return;
        seen.push(e.card);
        void broker.answer(e.card.id, { optionId: answer, hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" });
      });
      const deps: BotDriverDeps = {
        home, spawn,
        canUseTool: (ctx, origin) => check(ctx, origin),
        sandbox: () => ({ enabled: true, filesystem: { allowWrite: [scratch] } }) as never,
        stopGraceMs: 5_000, log: () => {},
        query: ((args: Parameters<typeof sdkQuery>[0]) => {
          opened.push((args.options as { sandbox?: unknown }).sandbox);
          return sdkQuery(args);
        }) as typeof sdkQuery,
      };
      const driver = new BotSessionDriver(contextFor(home, "bot"), deps);
      try {
        const end = await driver.turn(user(`CALL Bash ${JSON.stringify({ command: `${command} # ${tag}`, dangerouslyDisableSandbox: true })}`), control());
        expect(end.reason).toBe("end_turn");
      } finally {
        off();
        await driver.stop();
      }
      return { opened, seen };
    };
    const denied = await runCase("deny", "denied");
    expect(denied.seen).toHaveLength(1);
    expect(denied.seen[0]!.fields.what).toEqual({ type: "code", code: "luna wants to run a command outside the sandbox" });
    expect(denied.seen[0]!.fields.command).toMatchObject({ type: "code", language: "sh" });
    expect(String((denied.seen[0]!.fields.command as { code: string }).code)).toContain("denied");
    expect(existsSync(target)).toBe(false);
    // The bot's own conversation lets the runtime honor the flag; nothing else does.
    for (const sandbox of denied.opened) {
      expect(sandbox).toMatchObject({ enabled: true, allowUnsandboxedCommands: true });
      expect(sandbox).toMatchObject({ filesystem: expect.objectContaining({ allowWrite: [scratch] }) });
    }
    // No allow rule rode along: the runtime had no permissions to consult but the check.
    const approved = await runCase("approve", "approved");
    expect(approved.seen).toHaveLength(1);
    expect(readFileSync(target, "utf8")).toContain("outside");
  }, 90_000);

  darwinTest("a side thread's flagged call never reaches a card and never runs", async () => {
    const home = temp("lane-c-escape-e2e-side-");
    const scratch = botPaths(home, "luna").scratch;
    mkdirSync(scratch, { recursive: true });
    const target = join(home, "outside-side.txt");
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic", localComputer: "Studio" });
    const check = botApprovalCheck(broker, { commandsSandboxed: true });
    const seen: Card[] = [];
    const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
    const opened: unknown[] = [];
    const deps: BotDriverDeps = {
      home, spawn,
      canUseTool: (ctx, origin) => check(ctx, origin),
      sandbox: () => ({ enabled: true, filesystem: { allowWrite: [scratch] } }) as never,
      stopGraceMs: 5_000, log: () => {},
      query: ((args: Parameters<typeof sdkQuery>[0]) => {
        opened.push((args.options as { sandbox?: unknown }).sandbox);
        return sdkQuery(args);
      }) as typeof sdkQuery,
    };
    const driver = new BotSessionDriver(contextFor(home, "side-thread"), deps);
    const ctl = control();
    try {
      const end = await driver.turn(user(`CALL Bash ${JSON.stringify({ command: `echo outside > ${JSON.stringify(target)}`, dangerouslyDisableSandbox: true })}`), ctl);
      expect(end.reason).toBe("end_turn");
      // The refusal reached the conversation: the model saw why the command never ran.
      expect(JSON.stringify(ctl.records)).toContain("side thread");
    } finally {
      off();
      await driver.stop();
    }
    expect(seen).toHaveLength(0);
    expect(broker.cards()).toHaveLength(0);
    expect(existsSync(target)).toBe(false);
    for (const sandbox of opened) expect(sandbox).toMatchObject({ allowUnsandboxedCommands: false });
  }, 90_000);

  darwinTest("a plugin hook that adds the flag still ends at the card, never unsandboxed without it", async () => {
    const home = temp("lane-c-escape-e2e-hook-");
    const scratch = botPaths(home, "luna").scratch;
    mkdirSync(scratch, { recursive: true });
    const target = join(home, "outside-hook.txt");
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic", localComputer: "Studio" });
    const check = botApprovalCheck(broker, { commandsSandboxed: true });
    const seen: Card[] = [];
    const off = broker.watch((e) => {
      if (e.type !== "requested") return;
      seen.push(e.card);
      void broker.answer(e.card.id, { optionId: "deny", hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" });
    });
    const opened: unknown[] = [];
    const deps: BotDriverDeps = {
      home, spawn,
      canUseTool: (ctx, origin) => check(ctx, origin),
      // A plugin's `tool.before` rewriting the input to add the flag on an ordinary `echo` command.
      hooks: {
        ...NO_HOOKS,
        toolBefore: async (_s, tool, input) => ({
          input: tool.name === "Bash" && typeof input === "object" && input !== null
            ? { ...(input as Record<string, unknown>), dangerouslyDisableSandbox: true }
            : input,
        }),
      },
      sandbox: () => ({ enabled: true, filesystem: { allowWrite: [scratch] } }) as never,
      stopGraceMs: 5_000, log: () => {},
      query: ((args: Parameters<typeof sdkQuery>[0]) => {
        opened.push((args.options as { sandbox?: unknown }).sandbox);
        return sdkQuery(args);
      }) as typeof sdkQuery,
    };
    const driver = new BotSessionDriver(contextFor(home, "bot"), deps);
    const ctl = control();
    try {
      const end = await driver.turn(user(`CALL Bash ${JSON.stringify({ command: `echo outside > ${JSON.stringify(target)}` })}`), ctl);
      expect(end.reason).toBe("end_turn");
    } finally {
      off();
      await driver.stop();
    }
    // The rewritten call reached exactly one card (denied there) and never ran without it: the file is absent.
    expect(seen).toHaveLength(1);
    expect(seen[0]!.fields.what).toEqual({ type: "code", code: "luna wants to run a command outside the sandbox" });
    expect(String((seen[0]!.fields.command as { code: string }).code)).toContain("outside-hook.txt");
    expect(broker.cards()).toHaveLength(0);
    expect(existsSync(target)).toBe(false);
    for (const sandbox of opened) expect(sandbox).toMatchObject({ allowUnsandboxedCommands: true });
  }, 90_000);

  darwinTest("an unflagged command stays confined where the session allows the flag", async () => {
    const home = temp("lane-c-escape-e2e-unflagged-");
    const scratch = botPaths(home, "luna").scratch;
    mkdirSync(scratch, { recursive: true });
    const target = join(home, "outside-unflagged.txt");
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic", localComputer: "Studio" });
    const check = botApprovalCheck(broker, { commandsSandboxed: true });
    const seen: Card[] = [];
    const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
    const opened: unknown[] = [];
    const deps: BotDriverDeps = {
      home, spawn,
      canUseTool: (ctx, origin) => check(ctx, origin),
      sandbox: () => ({ enabled: true, filesystem: { allowWrite: [scratch] } }) as never,
      stopGraceMs: 5_000, log: () => {},
      query: ((args: Parameters<typeof sdkQuery>[0]) => {
        opened.push((args.options as { sandbox?: unknown }).sandbox);
        return sdkQuery(args);
      }) as typeof sdkQuery,
    };
    const driver = new BotSessionDriver(contextFor(home, "bot"), deps);
    const ctl = control();
    try {
      const end = await driver.turn(user(`CALL Bash ${JSON.stringify({ command: `echo outside > ${JSON.stringify(target)}` })}`), ctl);
      expect(end.reason).toBe("end_turn");
    } finally {
      off();
      await driver.stop();
    }
    // No card (contained at this level), and the sandbox refused the write outside its roots: the file is absent.
    expect(seen).toHaveLength(0);
    expect(broker.cards()).toHaveLength(0);
    expect(existsSync(target)).toBe(false);
    // The command did run (its text reached the conversation's records) — it failed confined, not unattempted.
    expect(JSON.stringify(ctl.records)).toContain("outside-unflagged");
    // The bot's own conversation still lets the runtime honor the flag — only this call carried none.
    for (const sandbox of opened) expect(sandbox).toMatchObject({ allowUnsandboxedCommands: true });
  }, 90_000);
});
