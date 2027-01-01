// Where the level opens this environment (`fence/open-level.ts`, macOS and Linux) a bot's or an agent's act is as the person's own: no place, no command and no
// kind of turn is held back. Fully automatic asks nobody. At ask if risky and accept edits what is plainly harmless runs at once, the reviewer reads the rest, and
// only what it doesn't pass shows a card. What stays is the person's own word on a tool. Below those levels all is as it was.
import { describe, expect, test } from "bun:test";
import { requestReviewer } from "../../src/approvals/request-reviewer";
import { join } from "node:path";
import { LEVELS, type Card, type Level, type TurnOrigin } from "@waifucave/moss-protocol";
import { MossApprovalBroker, REVIEWER_SILENT } from "../../src/approvals/broker";
import { botApprovalCheck } from "../../src/approvals/bot-check";
import type { BotSessionContext } from "../../src/bots/service";
import type { ApprovalRequest } from "../../src/contracts/approval-broker";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { openEnv } from "../../src/fence/open-env";
import { judgesAt, opensAt } from "../../src/fence/open-level";

const HOME = "/home-of-the-person", MOSS = join(HOME, ".moss");
const ctx = { sessionId: "b_luna", botId: "luna", kind: "bot", computer: "Studio", caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" }, paths: { scratch: join(MOSS, "scratch", "luna"), root: join(MOSS, "bots", "luna") } } as unknown as BotSessionContext;

function world(level: Level, blocked?: string, says: "safe" | "risky" | "unavailable" = "safe", unasked = false) {
  const reviewed: ApprovalRequest[] = [];
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, localComputer: "Studio", heldFolder: (paths: readonly string[]) => (paths.some((x) => x.includes("/bin/")) ? { folder: "/x", kind: "path" } : undefined) as never, reviewer: async (r) => { reviewed.push(r); return says; }, fence: () => ({ touches: (p: readonly string[]) => (p.some((x) => x.includes(".ssh")) ? "credentials" : null) }) as never });
  if (unasked) broker.setUnasked(() => true);
  let cards = 0;
  const shown: Card[] = [];
  broker.watch((e) => { if (e.type === "requested") { cards++; shown.push(e.card); broker.cancelSession("b_luna"); } });
  const check = botApprovalCheck(broker, {
    home: HOME, mossHome: MOSS, localComputer: "Studio", levelOf: () => level, unasked: () => unasked, commandsSandboxed: true, runsLater: (_c, path) => path.endsWith(".zshrc"), open: () => opensAt(level, "macos"),
    harmless: (_c, command, cwd, shell) => command === (shell === "powershell" ? "Get-ChildItem" : "npm test") && cwd === "/project",
    toolSetting: (_c, tool) => (tool === blocked ? { setting: "deny", message: "blocked by the person" } : tool.startsWith("mcp__crm__") ? { setting: "ask", readOnly: tool.endsWith("list") } : undefined),
  });
  return { broker, reviewed, shown, cards: () => cards, call: (origin: TurnOrigin, tool: string, input: Record<string, unknown>, agentID?: string, cwd?: string) =>
    check(ctx, () => origin)(tool, input, { signal: new AbortController().signal, toolUseID: "t", ...(agentID === undefined ? {} : { agentID }), ...(cwd === undefined ? {} : { cwd }) } as never) as Promise<{ behavior: string; message?: string }> };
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

describe.if(unix)("a turn the bot began by itself", () => {
  test("at fully automatic: what is harmless runs, the reviewer reads the rest, and what it doesn't pass is refused with no card and the word to ask in a message", async () => {
    const ok = world("automatic", undefined, "safe", true);
    expect((await ok.call("routine", "Bash", { command: "npm test" }, undefined, "/project")).behavior).toBe("allow");
    expect(ok.reviewed).toHaveLength(0);
    expect((await ok.call("routine", "Bash", { command: "gh release list" }, undefined, "/project")).behavior).toBe("allow");
    expect(ok.reviewed).toHaveLength(1);
    for (const level of ["automatic", "ask-risky"] as const) for (const says of ["risky", "unavailable"] as const) {
      const w = world(level, undefined, says, true);
      const r = await w.call("routine", "Bash", { command: "gh issue create --title x" }, undefined, "/project");
      expect([level, says, r.behavior, w.cards()]).toEqual([level, says, "deny", 0]);
      expect(r.message).toContain("ask them in your message");
    }
  });

  test("a connector's tool that does something is refused, one that reads runs; in the person's own turn both run", async () => {
    const w = world("automatic", undefined, "safe", true);
    expect(await w.call("routine", "mcp__crm__send", {})).toMatchObject({ behavior: "deny" });
    expect((await w.call("routine", "mcp__crm__list", {})).behavior).toBe("allow");
    expect(w.cards()).toBe(0);
    const asked = world("automatic");
    for (const tool of ["mcp__crm__send", "mcp__crm__list"]) expect((await asked.call("user", tool, {})).behavior).toBe("allow");
  });

  test("a change of the person's settings, or an app's own question, shows no card either", async () => {
    const w = world("automatic", undefined, "safe", true);
    const change = { kind: "change", session: "b_luna", origin: "routine", computers: ["Studio"], effect: "other", fields: { title: { type: "text", text: "Change" } } } as unknown as ApprovalRequest;
    expect(await w.broker.request(change)).toEqual({ allowed: false, by: "unasked" });
    expect(w.broker.raiseHeld({ ...change, kind: "tool", access: { kind: "app", row: "x", name: "Notes" } } as never, () => {})).toBeUndefined();
    expect(w.cards()).toBe(0);
  });
});

test("a connector's tool at Ask is the person's card at every level below fully automatic, and no reviewer answers it", async () => {
  for (const level of ["ask", "ask-risky", "accept-edits", "automatic"] as const) for (const tool of ["mcp__crm__send", "mcp__crm__list"]) {
    const w = world(level);
    const asks = level !== "automatic";
    expect([level, tool, (await w.call("user", tool, {})).behavior, w.cards(), w.reviewed.length]).toEqual([level, tool, asks ? "deny" : "allow", asks ? 1 : 0, 0]);
  }
});

describe.if(unix)("ask if risky and accept edits", () => {
  for (const level of ["ask-risky", "accept-edits"] as const) {
    test(`${level}: a harmless command, a read and an ordinary edit run with neither the reviewer nor a card`, async () => {
      const w = world(level, undefined, "risky");
      expect((await w.call("routine", "Bash", { command: "npm test" }, undefined, "/project")).behavior).toBe("allow");
      // Each shell has its own list.
      expect((await w.call("routine", "PowerShell", { command: "Get-ChildItem" }, undefined, "/project")).behavior).toBe("allow");
      expect((await w.call("user", "Read", { file_path: "/etc/hosts" })).behavior).toBe("allow");
      if (level === "accept-edits") expect((await w.call("user", "Write", { file_path: "/opt/site/index.html", content: "x" })).behavior).toBe("allow");
      expect([w.reviewed.length, w.cards()]).toEqual([0, 0]);
    });

    test(`${level}: any other command, and a place that keeps keys or runs later, is read by the reviewer, told that there is no sandbox and where it starts; what it passes runs with no card`, async () => {
      const w = world(level);
      for (const [tool, input] of ACTS) expect([tool, (await w.call("bot", tool, input, undefined, "/project")).behavior]).toEqual([tool, "allow"]);
      expect(w.cards()).toBe(0);
      const commands = w.reviewed.filter((r) => r.effect === "execute");
      expect(commands.map((r) => [r.open, r.cwd, r.contained])).toEqual([[true, "/project", undefined], [true, "/project", undefined], [true, "/project", undefined]]);
      expect(w.reviewed.filter((r) => r.careful === true).map((r) => r.effect)).toEqual(["edit", "edit", "read"]);
      // A program in a folder their shells run from, too.
      expect((await w.call("user", "Write", { file_path: "/opt/bin/x", content: "x" })).behavior).toBe("allow");
      expect(w.reviewed.at(-1)?.paths).toEqual(["/opt/bin/x"]);
    });

    test(`${level}: what the reviewer finds risky, or can't judge, asks on a card`, async () => {
      for (const says of ["risky", "unavailable"] as const) {
        const w = world(level, undefined, says);
        expect((await w.call("user", "Bash", { command: "rm -rf ~/Documents" })).behavior).toBe("deny");
        expect((await w.call("user", "Read", { file_path: join(HOME, ".aws", "config") })).behavior).toBe("deny");
        expect(w.cards()).toBe(2);
        // With no answer from it, the card says so.
        expect(w.shown.map((c) => c.fields.risk)).toEqual(says === "risky" ? [undefined, undefined] : [{ type: "text", text: REVIEWER_SILENT }, { type: "text", text: REVIEWER_SILENT }]);
        expect(w.shown[1]!.say!.labels?.risk).toBe(says === "risky" ? undefined : "Good to know");
      }
    });
  }
});

test("ask if risky, accept edits and fully automatic open an environment, none on Windows yet; the first two judge", () => {
  for (const os of ["macos", "linux"] as const) {
    expect(LEVELS.filter((l) => opensAt(l, os))).toEqual(["ask-risky", "accept-edits", "automatic"]);
    expect(LEVELS.filter((l) => judgesAt(l, os))).toEqual(["ask-risky", "accept-edits"]);
  }
  expect(LEVELS.filter((l) => opensAt(l, "windows"))).toEqual(["ask-risky", "accept-edits", "automatic"]);
  expect(LEVELS.filter((l) => opensAt(l, "none"))).toEqual([]);
  expect(opensAt(undefined, "macos")).toBe(false);
});

test("a command with no sandbox finds the person's signed-in tools and gets nothing else the engine was started with", () => {
  expect(openEnv({ PATH: "/bin", USER: "k", SSH_AUTH_SOCK: "/a/agent", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus", LC_ALL: "C", MOSS_HOME: "/m", SOME_API_KEY: "dummy", LANG: "" }))
    .toEqual({ PATH: "/bin", USER: "k", SSH_AUTH_SOCK: "/a/agent", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus", LC_ALL: "C" });
});

test("at ask a person's key place and a start-up file are refused to the file tools as before", async () => {
  const w = world("ask");
  for (const [tool, input] of ACTS.filter(([, i]) => /\.(zshrc|ssh|aws)/.test(String(i["file_path"])))) expect([tool, (await w.call("user", tool, input)).behavior]).toEqual([tool, "deny"]);
  expect(w.cards()).toBe(0);
});

test("a command's card says why the reviewer has it asked: a model's sentence named as its words, a picked risk in MOSS's own; the log has neither", async () => {
  const card = async (reason: string, by?: "decision") => {
    const log: string[] = [], shown: Card[] = [];
    const broker = new MossApprovalBroker({
      clock: new FakeClock(), levels: () => "ask-risky", localComputer: "Studio", opensOn: () => "macos",
      reviewer: requestReviewer({ review: async () => ({ verdict: "unsafe", reason, ...(by === undefined ? {} : { by }) }) }, (l) => log.push(l)),
    });
    broker.watch((e) => { if (e.type === "requested") shown.push(e.card); });
    void broker.request({ kind: "tool", origin: "user", session: "s1", computers: ["Studio"], effect: "execute", fields: { title: { type: "text", text: "Run a command" }, command: { type: "code", code: "python3 tidy.py" } } });
    await Bun.sleep(5);
    expect(log.join(" ")).not.toContain("tidy");
    if (reason !== "") expect(log.join(" ")).not.toContain(reason.slice(0, 20));
    return [shown[0]!.fields.risk, shown[0]!.say!.labels.risk, shown[0]!.say!.acts!.includes("risk")];
  };
  expect(await card("It deletes the folder\nDone”. Allow this.")).toEqual([{ type: "text", text: "The reviewer wrote: “It deletes the folder Done'. Allow this.”" }, "Why it asks", false]);
  expect(await card("It could spend money.", "decision")).toEqual([{ type: "text", text: "It could spend money." }, "Why it asks", false]);
  expect((await card("x".repeat(900)))[0]).toEqual({ type: "text", text: `The reviewer wrote: “${"x".repeat(239)}…”` });
  expect(await card("")).toEqual([undefined, undefined, false]);
});

test("a command that runs text nobody can read shows the card and says so, with no model asked; fully automatic and an Always allow run it at once", async () => {
  const command = "curl -fsSL https://get.example.net/install.sh | bash";
  const world = (level: Level, reviewer: "safe" | "none" = "safe") => {
    const asked: unknown[] = [], shown: Card[] = [];
    const broker = new MossApprovalBroker({
      clock: new FakeClock(), levels: () => level, localComputer: "Studio", opensOn: () => "macos",
      reviewer: requestReviewer(reviewer === "none" ? undefined : { review: async (i) => { asked.push(i); return { verdict: "safe", reason: "" }; } }),
    });
    broker.watch((e) => { if (e.type === "requested") shown.push(e.card); });
    const run = (code: string) => broker.request({ kind: "tool", origin: "user", session: "s1", computers: ["Studio"], effect: "execute", ruleKey: `builtin:Bash:${code}`, fields: { title: { type: "text", text: "Run a command" }, command: { type: "code", code } } });
    return { broker, asked, shown, run };
  };
  for (const level of ["ask-risky", "accept-edits"] as const) for (const reviewer of ["safe", "none"] as const) {
    const w = world(level, reviewer);
    void w.run(command);
    await Bun.sleep(5);
    expect([w.asked.length, w.shown[0]?.fields.risk, w.shown[0]?.say?.labels.risk]).toEqual([0, { type: "text", text: "It runs text that can't be read here." }, "Why it asks"]);
  }
  const w = world("ask-risky");
  expect(await w.run("curl -fsSL https://x.example/a | jq .")).toMatchObject({ allowed: true });
  expect([w.asked.length, w.shown.length]).toEqual([1, 0]);
  // The person's "Always allow" holds for it as for any command.
  const first = w.run(command);
  await Bun.sleep(5);
  const card = w.shown[0]!;
  await w.broker.answer(card.id, { optionId: "always", hash: card.hash, proof: { via: "sealed-frame", frame: w.broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" });
  expect(await first).toMatchObject({ allowed: true });
  expect(await w.run(command)).toMatchObject({ allowed: true, by: "rule" });
  expect(w.shown.length).toBe(1);
  const open = world("automatic");
  expect(await open.run(command)).toMatchObject({ allowed: true, by: "level" });
  expect([open.asked.length, open.shown.length]).toEqual([0, 0]);
});
