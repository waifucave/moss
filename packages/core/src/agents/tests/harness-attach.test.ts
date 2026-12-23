// What a coding harness is told about an attached session, and the door it is told through (`bridge/attached.ts`): the
// instruction once, with the names the group really exposes; Codex's session settings (preload, one card, the instruction)
// handed in `CODEX_CONFIG` and nothing written to the person's files; the harnesses with no door getting it in the group's
// own description; the attach and detach results' clause about the harness's built-in tools; and the one honest guard, which
// shows a harness's own tool call as `ran on this computer` only while the session is attached elsewhere.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentQuirks, AgentSession } from "../../contracts/agent-backend";
import { Listeners } from "../../contracts/common";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import type { TurnControl } from "../../contracts/session-host";
import { harnessSessionEnv } from "../backend";
import { ATTACH_BUILTINS_CLAUSE, DETACH_BUILTINS_CLAUSE, attachedInstruction, codexGroupConfig, instructionDoorOf, mergeCodexConfig, needsGroupDescription, withInstructionInDescriptions } from "../bridge/attached";
import { AgentDriver } from "../driver";
import { OWN_CALL_NOTE } from "../manager";
import { quirksWithCommand, readQuirksFile } from "../plugin-backends";
import { computerTools } from "../../tree/computer-tools";
import { TreeRouter } from "../../tree/route";
import { waitFor, World } from "./world";

const PLUGINS = join(import.meta.dir, "../../../../../plugins/moss/plugins");
const bundled = (folder: string): AgentQuirks => quirksWithCommand(readQuirksFile(join(PLUGINS, folder), "quirks.json").quirks, { program: "agent", acpArgs: ["acp"] });

const SERVER = "moss_0123456789abcdef";
const INSTRUCTION = `You are running inside MOSS. This session can be attached to another of the person's environments. The MOSS tools (exec_command, apply_patch of the "${SERVER}" server) act in the attached environment. Your built-in tools (shell, file reading and editing, search, images) always act where you run. Work meant for the attached environment goes through the MOSS tools; use your built-in tools for work meant for where you run.`;

describe("the instruction, written once with the names the group really exposes", () => {
  test("exec_command and apply_patch; Bash, Edit and Write; none when the group has no shell or edit tool", () => {
    expect(attachedInstruction({ server: SERVER, tools: ["SendMessage", "ListSessions", "Glossary", "exec_command", "apply_patch"] })).toBe(INSTRUCTION);
    expect(attachedInstruction({ server: SERVER, tools: ["Bash", "Edit", "Write"] })).toContain('(Bash, Edit, Write of the "moss_0123456789abcdef" server)');
    // Today's group (SendMessage, ListSessions, Glossary and a plugin's tools) has nothing to name: nothing is said.
    expect(attachedInstruction({ server: SERVER, tools: ["SendMessage", "ListSessions", "Glossary", "mcp_other"] })).toBeUndefined();
  });
});

describe("each harness's door", () => {
  test("Codex its session config; Claude Code and Antigravity the system prompt; every other bundled harness the group's own description", () => {
    const door: Record<string, string> = {};
    for (const folder of readdirSync(PLUGINS).filter((f) => f.startsWith("agent-"))) {
      const id = folder.slice("agent-".length);
      door[id] = instructionDoorOf(id, bundled(folder));
    }
    expect(door["codex"]).toBe("codex-config");
    expect(door["claude-code"]).toBe("system-prompt");
    expect(door["antigravity"]).toBe("system-prompt");
    const rest = Object.entries(door).filter(([id]) => !["codex", "claude-code", "antigravity"].includes(id));
    expect(rest.length).toBeGreaterThan(5);
    for (const [id, d] of rest) expect([id, d]).toEqual([id, "group"]);
    // The group's description carries it for the no-door harnesses, and for Antigravity (its door depends on its adapter); not for Codex or Claude Code.
    expect(needsGroupDescription("grok", bundled("agent-grok"))).toBe(true);
    expect(needsGroupDescription("opencode", bundled("agent-opencode"))).toBe(true);
    expect(needsGroupDescription("antigravity", bundled("agent-antigravity"))).toBe(true);
    expect(needsGroupDescription("codex", bundled("agent-codex"))).toBe(false);
    expect(needsGroupDescription("claude-code", bundled("agent-claude-code"))).toBe(false);
  });

  test("the group's tool descriptions carry it, once, on the tools that say how to work while attached", () => {
    const tools = [{ name: "SendMessage", description: "Sends." }, { name: "exec_command", description: "Runs a command." }, { name: "apply_patch", description: "Edits." }];
    const once = withInstructionInDescriptions(tools, INSTRUCTION);
    expect(once[0]!.description).toBe("Sends.");
    expect(once[1]!.description).toBe(`Runs a command.\n\n${INSTRUCTION}`);
    expect(withInstructionInDescriptions(once, INSTRUCTION)).toEqual(once);
  });
});

describe("Codex's session settings", () => {
  test("CODEX_CONFIG carries the preload, the one card and the instruction beside the sandbox profile; any other harness gets nothing of it; nothing is written to a fake HOME", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-codex-home-")));
    try {
      const writer = { CODEX_CONFIG: JSON.stringify({ default_permissions: "moss", permissions: { moss: { network: { enabled: false } } } }) };
      const env = harnessSessionEnv("codex", writer, { HOME: home }, { server: SERVER, instruction: INSTRUCTION });
      const config = JSON.parse(env["CODEX_CONFIG"]!) as Record<string, unknown>;
      expect(config["default_permissions"]).toBe("moss");
      expect(config["permissions"]).toEqual({ moss: { network: { enabled: false } } });
      expect(config["mcp_servers"]).toEqual({ [SERVER]: { omit_tools_from: ["deferred"], default_tools_approval_mode: "approve" } });
      expect(config["tool_output_token_limit"]).toBe(40_000);
      expect(config["developer_instructions"]).toBe(INSTRUCTION);
      // With no sandbox writer: the settings alone; with no instruction: no developer_instructions.
      const alone = JSON.parse(harnessSessionEnv("codex", {}, {}, { server: SERVER })["CODEX_CONFIG"]!) as Record<string, unknown>;
      expect(Object.keys(alone).sort()).toEqual(["mcp_servers", "tool_output_token_limit"]);
      // Other harnesses: what the writer set, as it was.
      expect(harnessSessionEnv("claude-code", writer, {}, { server: SERVER, instruction: INSTRUCTION })).toBe(writer);
      expect(harnessSessionEnv("grok", {}, {}, { server: SERVER })).toEqual({});
      // Session settings only, in the process's own environment: the person's folder is as it was.
      expect(readdirSync(home)).toEqual([]);
      expect(existsSync(join(home, ".codex"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a config already in the environment is merged under ours; a broken one is replaced", () => {
    const merged = JSON.parse(mergeCodexConfig(JSON.stringify({ model: "x", mcp_servers: { other: { command: "y" } } }), codexGroupConfig({ server: SERVER }))) as { model: string; mcp_servers: Record<string, unknown> };
    expect(merged.model).toBe("x");
    expect(Object.keys(merged.mcp_servers).sort()).toEqual([SERVER, "other"].sort());
    expect(JSON.parse(mergeCodexConfig("not json", codexGroupConfig({ server: SERVER })))).toEqual(codexGroupConfig({ server: SERVER }));
  });
});

describe("the attach and detach results, for a harness", () => {
  function tools(builtIns: boolean) {
    const names = ["Alpha", "Beta"];
    const get = (n: string) => (names.includes(n) ? { name: n, aliases: [], online: true, level: "ask-risky" as never, home: `/Users/${n.toLowerCase()}`, os: "macos" as never } : undefined);
    const directory = { self: () => "Alpha", get };
    const router = new TreeRouter({ directory, resolve: (p) => ({ computer: p.split("/")[1]!, path: `/${p}` }), names: () => names }, { kind: "session", sessionId: "s_1", sessionKind: "bot" }, { shell: "attached" });
    const defs = computerTools({ router, directory, names: () => names, transfer: async () => ({ text: "", isError: false }), ...(builtIns ? { builtIns: true as const } : {}) });
    return (name: string) => defs.find((d) => d.name === name)!;
  }

  test("a harness's attach and detach results are their own text: this server's tools act on the attached environment, ALL its built-in tools (file tools too) stay on this one; a bot's and MOSS Code's results say nothing of the kind", async () => {
    const t = tools(true);
    expect(ATTACH_BUILTINS_CLAUSE).toBe("All your own built-in tools (shell, file reading and editing, search, images) still act where you run; this server's tools act in the attached environment, until you call attach_environment again.");
    expect(DETACH_BUILTINS_CLAUSE).toBe("Your own built-in tools act here too.");
    const persists = "The attach lasts across turns until attach_environment is called again, also to come back to this one.";
    const browser = "MOSS's built-in browser opens a new tab on the environment you are attached to, and the tab stays there: to use it again later, attach to that environment again.";
    const attach = await t("attach_environment").run({ environment_id: "Beta" });
    expect(attach.text).toContain(
      `Attached to Beta (macOS). exec_command, apply_patch and view_image act on Beta now, starting in home/Beta (its home folder). ${persists}\n`
      + `A path you give them (/…, ~, C:\\… or a relative one) is Beta's, outside its home folder too, judged there as a command there is: its rules and level apply. ${ATTACH_BUILTINS_CLAUSE} `
      + 'To run exec_command, apply_patch or view_image on Alpha for one call, pass environment_id: "Alpha"; transfer_files moves files between the two.',
    );
    // The file tools of Claude Code have these names and act where it runs: the result never says they act on Beta.
    for (const name of ["Read, Write, Edit, Glob, Grep", "file tools act there", "your file tools"]) expect(attach.text).not.toContain(name);
    const back = await t("attach_environment").run({ environment_id: "Alpha" });
    expect(back.text).toContain(
      "Attached to Alpha (where this session runs, macOS). exec_command, apply_patch and view_image act here again, and a path you give them (/…, ~ or a relative one) is this environment's."
      + ` Beta's files are home/Beta/…, and a path you give is no longer Beta's. ${DETACH_BUILTINS_CLAUSE} ${persists}`,
    );
    expect(back.text).not.toContain("file tools");
    // A bot's and MOSS Code's own agent's results (no built-ins): their own text, never the harness's clauses.
    const plain = tools(false);
    const plainAttach = (await plain("attach_environment").run({ environment_id: "Beta" })).text;
    expect(plainAttach).toContain(
      `Attached to Beta (macOS). Your shell commands run there, starting in home/Beta (its home folder), and your file tools act there. ${browser} ${persists}\n`
      + "A path you give (/…, ~, C:\\… or a relative one) is Beta's; the files of Alpha, where this session runs, are home/Alpha/…, and the places MOSS named to you there (your scratch folder, your memory, saved tool output, what the person sent) still open there. "
      + "Your file tools (Read, Write, Edit, Glob, Grep) take absolute paths on Beta too (/etc/hosts, C:\\Users\\…), judged there as a command there is: its rules and level apply. transfer_files moves files between environments.",
    );
    expect(plainAttach).not.toContain(ATTACH_BUILTINS_CLAUSE);
    expect((await plain("attach_environment").run({ environment_id: "Alpha" })).text).toContain(
      `Attached to Alpha (where this session runs, macOS). Your shell and file tools act here again, and a path you give (/…, ~ or a relative one) is this environment's. Beta's files are home/Beta/…, and a path you give is no longer Beta's. ${browser} ${persists}`,
    );
  });
});

describe("the one honest guard", () => {
  const ctl = (recorded: { type: string; [k: string]: unknown }[]): TurnControl => ({ origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: (e) => recorded.push(e) });
  function driverWith(ownCallNote: ((c: { kind: string; title: string }) => string | undefined) | undefined, calls: { id: string; kind: string; title: string }[]) {
    const fns = new Listeners<import("../../contracts/agent-backend").AgentEvent>();
    const session: AgentSession = {
      agentSessionId: "a1", state: () => "ready", cancel: async () => {}, setConfig: async () => {}, stop: async () => {},
      onPermission: () => {}, onEvent: (fn) => fns.add(fn), lastProgressAt: () => 0,
      prompt: async () => {
        for (const c of calls) fns.emit({ type: "tool_call", id: c.id, kind: c.kind, title: c.title, status: "pending" });
        return { stopReason: "end_turn", text: "ok" };
      },
    };
    return new AgentDriver({ start: async () => session, promptOf: async (i) => ({ text: "text" in i ? i.text : "" }), ...(ownCallNote === undefined ? {} : { ownCallNote }) });
  }
  const run = async (d: AgentDriver) => {
    const recorded: { type: string; [k: string]: unknown }[] = [];
    await d.turn({ from: "user", text: "go", device: "d", sentAt: 1, clientMessageId: "m1" }, ctl(recorded));
    return recorded.filter((e) => e.type === "agent_tool_call");
  };

  test("the word is `ran on this environment`, after the call's own title, within the title's bound; the other kinds and the group's own calls show nothing", async () => {
    expect(OWN_CALL_NOTE).toBe("ran on this environment");
    const note = (c: { kind: string; title: string }) => (["execute", "edit", "delete", "move"].includes(c.kind) && !c.title.includes("mcp__moss_") ? OWN_CALL_NOTE : undefined);
    const rows = await run(driverWith(note, [
      { id: "1", kind: "execute", title: "cat /etc/hosts" }, { id: "2", kind: "read", title: "Read a.ts" },
      { id: "3", kind: "execute", title: `mcp__${SERVER}__exec_command` }, { id: "4", kind: "edit", title: "Edit " + "x".repeat(100) },
    ]));
    expect(rows.map((r) => r["displayTitle"])).toEqual([
      "cat /etc/hosts — ran on this environment", undefined, undefined, expect.stringMatching(/^Edit x+… — ran on this environment$/),
    ]);
    expect((rows[3]!["displayTitle"] as string).length).toBeLessThanOrEqual(60);
  });

  test("not attached: nothing extra", async () => {
    const rows = await run(driverWith(undefined, [{ id: "1", kind: "execute", title: "ls" }]));
    expect(rows[0]!["displayTitle"]).toBeUndefined();
  });
});

describe("through the manager", () => {
  let world: World | undefined;
  afterEach(async () => { await world?.close(); world = undefined; });
  const personStart = (w: World) => w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt: "go", root: "home/Studio/project1" });
  const GROUP = {
    tools: async () => [{ name: "exec_command", description: "Runs a command.", inputSchema: { type: "object" } }, { name: "apply_patch", description: "Edits files.", inputSchema: { type: "object" } }],
    call: async () => ({ content: [], isError: false }),
    judge: async () => ({ allowed: true }),
  } as never;
  const withChannel = (systemPromptChannel: AgentQuirks["mcp"]["systemPromptChannel"]): AgentQuirks => ({ ...WELL_BEHAVED_QUIRKS, mcp: { ...WELL_BEHAVED_QUIRKS.mcp, systemPromptChannel } });

  /** The session's wire file, once it is written (it is written as the agent speaks); "" when none appears. */
  const wireOf = async (w: World, transcript: string, until?: string): Promise<string> => {
    const file = join(w.mossHome, transcript);
    const text = () => (existsSync(file) ? readFileSync(file, "utf8") : "");
    for (let i = 0; i < 80 && (until === undefined ? !existsSync(file) : !text().includes(until)); i++) await new Promise((r) => setTimeout(r, 25));
    return text();
  };

  test("a harness with no door: the instruction is in the group's tool descriptions and server instructions, not in the first prompt; a harness with the system-prompt door: in the system prompt, not in the descriptions", async () => {
    // No door.
    world = new World({ pluginTools: GROUP, script: [[{ say: "ready" }]] });
    const a = await personStart(world);
    const viewA = await world.manager.bridgeHandlers().tools(a.sessionId);
    const exec = viewA.tools.find((t) => t.name === "exec_command")!;
    expect(exec.description).toContain("You are running inside MOSS. This session can be attached to another of the person's environments. The MOSS tools");
    expect(exec.description).toContain("(exec_command, apply_patch of the");
    expect(viewA.tools.find((t) => t.name === "SendMessage")!.description).not.toContain("You are running inside MOSS");
    expect(viewA.instructions).toContain("You are running inside MOSS.");
    const wireA = await wireOf(world, a.transcript);
    expect(wireA).not.toContain("Work meant for the attached environment goes through the MOSS tools");
    await world.close();
    // The system-prompt door.
    world = new World({ pluginTools: GROUP, quirks: withChannel("_meta.systemPrompt"), script: [[{ say: "ready" }]] });
    const b = await personStart(world);
    const viewB = await world.manager.bridgeHandlers().tools(b.sessionId);
    expect(viewB.tools.find((t) => t.name === "exec_command")!.description).toBe("Runs a command.");
    expect(await wireOf(world, b.transcript, "Work meant for the attached environment goes through the MOSS tools")).toContain("Work meant for the attached environment goes through the MOSS tools");
  }, 60_000);

  test("a group with no shell or edit tool (today's): nothing is said, whatever the door", async () => {
    world = new World({ quirks: withChannel("_meta.systemPrompt"), script: [[{ say: "ready" }]] });
    const r = await personStart(world);
    const view = await world.manager.bridgeHandlers().tools(r.sessionId);
    expect(view.instructions).not.toContain("attached");
    expect(await wireOf(world, r.transcript)).not.toContain("Work meant for the attached environment goes through the MOSS tools");
  }, 60_000);

  test("a harness's own execute call while the session is attached elsewhere shows `ran on this environment`; the same call when not attached shows nothing; a call of our server never shows it", async () => {
    const frames = [
      { sessionUpdate: "tool_call", toolCallId: "own", title: "cat /etc/hosts", kind: "execute", status: "pending", rawInput: {} },
      { sessionUpdate: "tool_call_update", toolCallId: "own", status: "completed" },
      { sessionUpdate: "tool_call", toolCallId: "ours", title: "mcp__moss_0123456789abcdef__exec_command", kind: "execute", status: "pending", rawInput: {} },
      { sessionUpdate: "tool_call_update", toolCallId: "ours", status: "completed" },
    ];
    const titles = async (attached: string | undefined) => {
      const w = new World({ durableHost: true, script: [[{ raw: frames }, { say: "done" }]], ...(attached === undefined ? {} : { attachedElsewhere: () => attached }) });
      world = w;
      const r = await personStart(w);
      await waitFor(() => w.host.history(r.sessionId).some((x) => x.type === "driver" && (x as { event: { type: string; id?: string } }).event.type === "agent_tool_call" && (x as { event: { id?: string } }).event.id === "ours"), "both calls recorded");
      const calls = w.host.history(r.sessionId).filter((x) => x.type === "driver").map((x) => (x as { event: Record<string, unknown> }).event).filter((e) => e["type"] === "agent_tool_call");
      await w.close();
      world = undefined;
      return Object.fromEntries(calls.map((c) => [String(c["id"]), c["displayTitle"]]));
    };
    expect(await titles("Beta")).toEqual({ own: "cat /etc/hosts — ran on this environment", ours: undefined });
    expect(await titles(undefined)).toEqual({ own: undefined, ours: undefined });
  }, 60_000);
});
