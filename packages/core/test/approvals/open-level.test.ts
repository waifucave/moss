// Where the level opens this environment (`fence/open-level.ts`: fully automatic on macOS and Linux) a bot's or an agent's act is as the person's own: no
// place, no command and no kind of turn is held back, and no card is raised. What stays is the person's own word on a tool. Below that level all is as it was.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { LEVELS, type Level, type TurnOrigin } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { botApprovalCheck } from "../../src/approvals/bot-check";
import type { BotSessionContext } from "../../src/bots/service";
import type { ApprovalRequest } from "../../src/contracts/approval-broker";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { openEnv } from "../../src/fence/open-env";
import { opensAt } from "../../src/fence/open-level";

const HOME = "/home-of-the-person", MOSS = join(HOME, ".moss");
const ctx = { sessionId: "b_luna", botId: "luna", kind: "bot", computer: "Studio", caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" }, paths: { scratch: join(MOSS, "scratch", "luna"), root: join(MOSS, "bots", "luna") } } as unknown as BotSessionContext;

function world(level: Level, blocked?: string) {
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, localComputer: "Studio", heldFolder: () => ({ folder: "/x" }) as never, fence: () => ({ touches: (p: readonly string[]) => (p.some((x) => x.includes(".ssh")) ? "credentials" : null) }) as never });
  let cards = 0;
  broker.watch((e) => { if (e.type === "requested") { cards++; broker.cancelSession("b_luna"); } });
  const check = botApprovalCheck(broker, {
    home: HOME, mossHome: MOSS, localComputer: "Studio", levelOf: () => level, commandsSandboxed: true, runsLater: () => true, open: () => opensAt(level, "macos"),
    toolSetting: (_c, tool) => (tool === blocked ? { setting: "deny", message: "blocked by the person" } : undefined),
  });
  return { broker, cards: () => cards, call: (origin: TurnOrigin, tool: string, input: Record<string, unknown>, agentID?: string) =>
    check(ctx, () => origin)(tool, input, { signal: new AbortController().signal, toolUseID: "t", ...(agentID === undefined ? {} : { agentID }) } as never) as Promise<{ behavior: string; message?: string }> };
}
const ACTS: readonly [string, Record<string, unknown>][] = [
  ["Bash", { command: "gh release list && npm install -g x" }],
  ["Bash", { command: "ssh server uptime", dangerouslyDisableSandbox: true }],
  ["Monitor", { command: "tail -f /var/log/system.log" }],
  ["Write", { file_path: join(HOME, ".zshrc"), content: "x" }],
  ["Edit", { file_path: join(HOME, ".ssh", "config"), old_string: "a", new_string: "b" }],
  ["Read", { file_path: join(HOME, ".aws", "config") }],
  ["Write", { file_path: "/opt/site/index.html", content: "x" }],
];
const unix = process.platform !== "win32";

describe.if(unix)("fully automatic", () => {
  test("every act runs with no card, whoever started the turn, a subagent's too", async () => {
    for (const origin of ["user", "routine", "plugin", "bot", "agent"] as TurnOrigin[]) {
      const w = world("automatic");
      for (const agent of [undefined, "agent_1"]) for (const [tool, input] of ACTS) expect([origin, tool, (await w.call(origin, tool, input, agent)).behavior]).toEqual([origin, tool, "allow"]);
      expect(w.cards()).toBe(0);
    }
  });

  test("an agent's own request runs the same way; one that touches another environment goes by the rules there", async () => {
    const w = world("automatic");
    const ask = (computers: string[]): ApprovalRequest => ({ kind: "agent-permission", session: "b_luna", origin: "agent", computers, effect: "edit", paths: [join(HOME, ".ssh", "config")], fields: { title: { type: "text", text: "Edit" } } }) as unknown as ApprovalRequest;
    expect(await w.broker.request(ask(["Studio"]))).toMatchObject({ allowed: true, by: "level" });
    expect((await w.broker.request(ask(["Studio", "Laptop"]))).by).not.toBe("level");
  });

  test("a tool the person set to Always block stays blocked", async () => {
    const w = world("automatic", "mcp__mail__send");
    expect(await w.call("user", "mcp__mail__send", {})).toEqual({ behavior: "deny", message: "blocked by the person" });
    expect((await w.call("user", "mcp__mail__list", {})).behavior).toBe("allow");
  });
});

test("only fully automatic opens an environment, and none on Windows yet", () => {
  expect(LEVELS.filter((l) => opensAt(l, "macos"))).toEqual(["automatic"]);
  expect(LEVELS.filter((l) => opensAt(l, "linux"))).toEqual(["automatic"]);
  expect(LEVELS.filter((l) => opensAt(l, "windows"))).toEqual([]);
  expect(opensAt(undefined, "macos")).toBe(false);
});

test("a command with no sandbox finds the person's signed-in tools and gets nothing else the engine was started with", () => {
  expect(openEnv({ PATH: "/bin", USER: "k", SSH_AUTH_SOCK: "/a/agent", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus", LC_ALL: "C", MOSS_HOME: "/m", SOME_API_KEY: "dummy", LANG: "" }))
    .toEqual({ PATH: "/bin", USER: "k", SSH_AUTH_SOCK: "/a/agent", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus", LC_ALL: "C" });
});

test("below it a person's key place and a start-up file are refused to the file tools as before", async () => {
  for (const level of ["ask", "ask-risky", "accept-edits"] as const) {
    const w = world(level);
    for (const [tool, input] of ACTS.filter(([, i]) => /\.(zshrc|ssh|aws)/.test(String(i["file_path"])))) expect([level, tool, (await w.call("user", tool, input)).behavior]).toEqual([level, tool, "deny"]);
  }
});
