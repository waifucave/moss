// The one MOSS tool group every coding harness is fed (`bridge/group.ts`): list_environments, attach_environment, exec_command,
// write_stdin, apply_patch, view_image and transfer_files, beside SendMessage, ListSessions and Glossary, for a session recorded as
// attached. The manager is the real one over a fake ACP agent (so the group's wiring is real); the computers are three on the fake
// link (the same door MOSS Code and the bots have). THE EXEC TOOLS ARE A FAKE: G4's `MossExecTools` isn't built (E1d); the fake
// records each call and, for an attached session, runs it through the door as `ExecSession.attached.run` says.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ApplyPatchInput, ExecCommandInput, ExecSession, ExecToolResult, MossExecTools, WriteStdinInput } from "../../contracts/exec-tools";
import { hostOs } from "../../tree/names";
import { Cluster, until, type TestComputer } from "../../../test/tree/cluster-support";
import { agentRouting } from "../moss-code/routing";
import { ALLOWS_SENDS, World } from "./world";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

let cluster: Cluster | undefined;
let world: World | undefined;
afterEach(async () => { cluster?.close(); cluster = undefined; await world?.close(); world = undefined; });

/** The recording fake: what each call was given, and for an attached session the same call run on its computer through the door. */
class FakeExec implements MossExecTools {
  readonly calls: { tool: string; folder: string; computer?: string; input: unknown }[] = [];
  async #door(s: ExecSession, name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<ExecToolResult> {
    if (s.attached === undefined) return { text: `ran here: ${JSON.stringify(input)}`, isError: false };
    const out = await s.attached.run({ name, input, callId: `fake-${this.calls.length}` }, signal);
    return out.kind === "answered" ? { text: out.text, isError: out.isError } : { text: out.kind === "denied" ? out.reason : out.kind, isError: out.kind !== "local" };
  }
  #record(tool: string, s: ExecSession, input: unknown): void {
    this.calls.push({ tool, folder: s.folder, ...(s.attached === undefined ? {} : { computer: s.attached.computer }), input });
  }
  async exec_command(s: ExecSession, input: ExecCommandInput, signal: AbortSignal): Promise<ExecToolResult> {
    this.#record("exec_command", s, input);
    return this.#door(s, "Bash", { command: input.cmd, ...(input.workdir === undefined ? {} : { workdir: input.workdir }) }, signal);
  }
  async write_stdin(s: ExecSession, input: WriteStdinInput): Promise<ExecToolResult> {
    this.#record("write_stdin", s, input);
    return { text: "", isError: false };
  }
  async close(): Promise<void> {}
  /** A stand-in patch: `WRITE <path>\n<text>`. */
  async apply_patch(s: ExecSession, input: ApplyPatchInput, signal: AbortSignal): Promise<ExecToolResult> {
    this.#record("apply_patch", s, input);
    const [head, ...rest] = input.input.split("\n");
    return this.#door(s, "Write", { file_path: head!.replace(/^WRITE /, ""), content: rest.join("\n") }, signal);
  }
}

async function computers() {
  cluster = new Cluster();
  const studio = await cluster.add("Studio");
  const beta = await cluster.add("Beta");
  const gamma = await cluster.add("Gamma");
  await cluster.join();
  for (const c of [studio, beta, gamma]) await c.node.registry.setLevel(c.name, "automatic", { via: "terminal" });
  await until(() => ["Beta", "Gamma"].every((n) => studio.node.registry.get(n)?.level === "automatic"), 5000, "levels on Studio");
  for (const c of [beta, gamma]) {
    mkdirSync(join(c.home, "proj"), { recursive: true });
    writeFileSync(join(c.home, "proj", "who"), `${c.name}\n`);
  }
  writeFileSync(join(beta.home, "proj", "pic.png"), PNG);
  mkdirSync(join(studio.home, "proj"), { recursive: true });
  writeFileSync(join(studio.home, "proj", "here.png"), PNG);
  return { studio, beta, gamma };
}

function treeOf(a: TestComputer) {
  const n = a.node;
  return {
    directory: n.peers.directory(), resolve: (p: string, as: Parameters<typeof n.tree.resolve>[1]) => n.tree.resolve(p, as), names: () => n.registry.list().map((c) => c.name),
    tools: { run: (tool: string, input: unknown, rc: Parameters<typeof n.tools.run>[2]) => n.tools.run(tool, input, rc), transferFiles: (i: Parameters<typeof n.tools.transferFiles>[0], c: Parameters<typeof n.tools.transferFiles>[1]) => n.tools.transferFiles(i, c), checkFolder: (f: string, c: Parameters<typeof n.tools.checkFolder>[1]) => n.tools.checkFolder(f, c), fetchShownLocally: (i: unknown, c: Parameters<typeof n.tools.run>[2], max: number, sink: Parameters<typeof n.tools.fetchShownLocally>[3]) => n.tools.fetchShownLocally(i, c, max, sink) },
    deviceOf: (name: string) => n.registry.get(name)?.device, nameOfDevice: (device: string) => n.registry.byDevice(device)?.name,
  };
}

type Content = { type: string; text?: string; data?: string; mimeType?: string };

async function started(opts: { mode?: string; judged?: { served: string; input: Record<string, unknown> }[]; deny?: (served: string, input: Record<string, unknown>) => boolean } = {}) {
  const { studio, beta, gamma } = await computers();
  const exec = new FakeExec();
  const judged = opts.judged ?? [];
  world = new World({
    durableHost: true, shellMode: () => opts.mode ?? "attached",
    // The agent says one word in its turn: a turn with no word, no event and no tokens counts as never having reached the model, and the driver then stops the agent (driver.ts), which would end the session under the calls below.
    script: [[{ say: "ready" }, { wait: true }]],
    pluginTools: { ...ALLOWS_SENDS, judge: async (_s, _c, call) => { judged.push({ served: call.served, input: call.input }); return opts.deny?.(call.served, call.input) === true ? { allowed: false as const, message: `${call.served} was refused.` } : { allowed: true as const }; } },
    group: { routing: agentRouting({ tree: treeOf(studio), home: "", os: hostOs() }), exec },
  });
  const r = await world.delegate();
  const h = world.manager.bridgeHandlers();
  const call = async (tool: string, input: Record<string, unknown> = {}) => (await h.call(r.sessionId, { callId: `c-${Math.random()}`, tool, input })) as { content: Content[]; isError: boolean };
  const textOf = (x: { content: Content[] }) => x.content.map((c) => c.text ?? "").join("\n");
  return { studio, beta, gamma, exec, w: world, r, h, call, textOf, judged };
}

describe("the group a harness is fed", () => {
  test("seven tools with the same names beside the bridge's own; one explanation of the attachment; all preloaded; none when the session is by folder", async () => {
    const t = await started();
    const view = await t.h.tools(t.r.sessionId);
    expect(view.tools.map((x) => x.name)).toEqual(["SendMessage", "ListSessions", "Glossary", "list_environments", "attach_environment", "exec_command", "write_stdin", "apply_patch", "view_image", "transfer_files"]);
    const group = view.tools.filter((x) => !["SendMessage", "ListSessions", "Glossary"].includes(x.name));
    for (const d of group) {
      // The description's own words (the attached instruction may follow them, for a harness with no door of its own).
      expect(d.description.split("\n\n")[0]!.length).toBeLessThan(260);
      expect(d.preload).toBe(true);
    }
    const descriptions = group.map(t => t.description.split("\n\n")[0]!);
    for (const text of descriptions) expect(text).not.toContain("Call attach_environment");
    expect(group.find(t => t.name === "write_stdin")!.description).toContain("where the command started");
    expect(group.find(t => t.name === "list_environments")!.description).toContain("current attachment");
    expect(group.find(t => t.name === "attach_environment")!.description).toContain("by name, ID or list index");
    // exec_command's shell: bash or powershell, nothing else.
    expect((group.find((x) => x.name === "exec_command")!.inputSchema as { properties: Record<string, { enum?: string[] }> }).properties["shell"]?.enum).toEqual(["bash", "powershell"]);
    await t.w.close();
    world = undefined;
    cluster?.close();
    cluster = undefined;
    const by = await started({ mode: "by-folder" });
    expect((await by.h.tools(by.r.sessionId)).tools.map((x) => x.name)).toEqual(["SendMessage", "ListSessions", "Glossary"]);
  }, 60_000);

  test("not attached: every tool acts on this environment, in the session's folder; attaching moves them all; attaching back moves them back", async () => {
    const t = await started();
    expect(statusOf(t.textOf(await t.call("list_environments")), "Studio")).toEqual({ status: "attached", session_start: true });
    const before = await t.h.tools(t.r.sessionId);
    const here = await t.call("exec_command", { cmd: "ls" });
    expect(here.isError).toBe(false);
    expect(t.exec.calls.at(-1)).toMatchObject({ tool: "exec_command", folder: expect.stringContaining("project1") });
    expect(t.exec.calls.at(-1)!.computer).toBeUndefined();

    const attach = await t.call("attach_environment", { environment_id: "Beta" });
    expect(attach.isError).toBe(false);
    expect(t.textOf(attach)).toContain("Attached to Beta");
    expect(await t.h.tools(t.r.sessionId)).toEqual(before);
    expect(t.textOf(attach)).toContain("All your own built-in tools (shell, file reading and editing, search, images) still act where you run");
    // ONE attachment: the host's record of the session is the same state, and the guard's source.
    expect(t.w.host.get(t.r.sessionId)!.attachedComputer).toBe(t.beta.node.registry.self().device);

    const onBeta = await t.call("exec_command", { cmd: "cat proj/who" });
    expect(t.textOf(onBeta)).toBe("Beta");
    expect(t.exec.calls.at(-1)).toMatchObject({ computer: "Beta" });
    // A patch changes Beta's disk and no other.
    const patch = await t.call("apply_patch", { input: `WRITE proj/patched.txt\nfrom a harness` });
    expect(patch.isError).toBe(false);
    expect(readFileSync(join(t.beta.home, "proj", "patched.txt"), "utf8")).toBe("from a harness");
    expect(existsSync(join(t.studio.home, "proj", "patched.txt"))).toBe(false);
    expect(existsSync(join(t.gamma.home, "proj", "patched.txt"))).toBe(false);
    // A picture on Beta, through the door.
    const pic = await t.call("view_image", { path: "proj/pic.png" });
    expect(pic.isError).toBe(false);
    expect(pic.content.find((c) => c.type === "image")).toEqual({ type: "image", data: PNG.toString("base64"), mimeType: "image/png" });
    expect(pic.content[0]!.text).toContain("on Beta");
    // A model that calls from inside its own script gets text only: the picture is also copied to this computer's folder of copies,
    // its path said with one line, and the image still goes in the result.
    const copy = /A copy is at (\S+): open it with your own image tool\./.exec(pic.content[0]!.text ?? "")?.[1];
    expect(copy).toBeDefined();
    expect(copy!).toContain("remote-reads");
    expect(readFileSync(copy!).equals(PNG)).toBe(true);
    // Files between computers.
    expect((await t.call("transfer_files", { from: "home/Beta/proj/who", to: "home/Gamma/proj/from-beta" })).isError).toBe(false);
    expect(readFileSync(join(t.gamma.home, "proj", "from-beta"), "utf8")).toBe("Beta\n");

    // Attached elsewhere, a second attach moves everything.
    await t.call("attach_environment", { environment_id: "Gamma" });
    expect(t.textOf(await t.call("exec_command", { cmd: "cat proj/who" }))).toBe("Gamma");
    // Detach: attaching back to this computer; the tools act here again, and say the reverse.
    const back = await t.call("attach_environment", { environment_id: "Studio" });
    expect(t.textOf(back)).toContain("Attached to Studio (where this session runs");
    expect(t.textOf(back)).toContain("Your own built-in tools act here too.");
    await t.call("exec_command", { cmd: "ls" });
    expect(t.exec.calls.at(-1)!.computer).toBeUndefined();
    // A picture of this computer's.
    const local = await t.call("view_image", { path: join(t.studio.home, "proj", "here.png") });
    expect(local.isError).toBe(false);
    expect(local.content.find((c) => c.type === "image")!.mimeType).toBe("image/png");
  }, 60_000);

  test("a command, patch or picture on Gamma needs an attach first", async () => {
    const t = await started();
    await t.call("attach_environment", { environment_id: "Beta" });
    for (const [name, input] of [
      ["exec_command", { cmd: "cat proj/who", environment_id: "Gamma" }],
      ["exec_command", { cmd: "cd home/Gamma/proj && ls" }],
      ["apply_patch", { input: "WRITE proj/new.txt\nno", environment_id: "Gamma" }],
      ["apply_patch", { input: "WRITE home/Gamma/proj/new.txt\nno" }],
      ["view_image", { path: "pic.png", environment_id: "Gamma" }],
      ["view_image", { path: "home/Gamma/pic.png" }],
    ] as const) {
      const result = await t.call(name, input);
      expect(result.isError).toBe(true);
      expect(t.textOf(result)).toContain("That is on Gamma. Call attach_environment with Gamma first.");
    }
    expect(existsSync(join(t.gamma.home, "proj", "new.txt"))).toBe(false);
    expect(existsSync(join(t.beta.home, "proj", "new.txt"))).toBe(false);
    expect(t.textOf(await t.call("exec_command", { cmd: "cat proj/who", environment_id: "Beta" }))).toBe("Beta");
    expect(t.textOf(await t.call("exec_command", { cmd: "ls", environment_id: "Studio" }))).toContain("attach_environment with Studio");
    expect(statusOf(t.textOf(await t.call("list_environments")), "Beta")).toEqual({ status: "attached", session_start: false });
    const defs = (await t.h.tools(t.r.sessionId)).tools;
    for (const n of ["exec_command", "apply_patch", "view_image"]) expect(defs.find((d) => d.name === n)!.inputSchema).not.toHaveProperty("properties.environment_id");
    expect(defs.find((d) => d.name === "attach_environment")!.description).toContain("across turns until you switch again");
  }, 60_000);

  test("what the conversation shows beside a call is found by tool and arguments, whichever way the adapter wraps them", async () => {
    // The agent's own record takes it by tool and arguments, whichever way the adapter wraps them (codex-acp: {server, tool, arguments}).
    const { AgentToolDisplays } = await import("../tool-shows");
    const d = new AgentToolDisplays();
    d.put("exec_command", { cmd: "ls" }, { kind: "command", label: "Beta", value: "ls" });
    expect(d.take("mcp.moss_0123456789abcdef.exec_command", { server: "moss_0123456789abcdef", tool: "exec_command", arguments: { cmd: "ls" } })).toEqual({ kind: "command", label: "Beta", value: "ls" });
  }, 60_000);

  test("a long result is cut at the limit, saved whole, and the file named; Codex's own limit sits above it", async () => {
    const { OUTPUT_LIMIT } = await import("../bridge/group");
    const { CODEX_OUTPUT_TOKEN_LIMIT } = await import("../bridge/attached");
    const t = await started();
    t.exec.exec_command = async () => ({ text: "x".repeat(OUTPUT_LIMIT + 500), isError: false });
    const r = await t.call("exec_command", { cmd: "yes" });
    const out = t.textOf(r);
    expect(out.length).toBeLessThan(OUTPUT_LIMIT + 400);
    const file = /the whole output is saved at (\S+)\)/.exec(out)?.[1];
    expect(file).toBeDefined();
    expect(readFileSync(file!, "utf8")).toHaveLength(OUTPUT_LIMIT + 500);
    // At the densest (2.5 characters a token), the cut text still fits under Codex's own.
    expect(OUTPUT_LIMIT / 2.5).toBeLessThanOrEqual(CODEX_OUTPUT_TOKEN_LIMIT);
  }, 60_000);

  test("the person's choice and the model's attach are one state: setAttached moves the group, and the record follows", async () => {
    const t = await started();
    t.w.manager.setAttached(t.r.sessionId, "Gamma");
    expect(t.textOf(await t.call("exec_command", { cmd: "cat proj/who" }))).toBe("Gamma");
    expect(t.w.host.get(t.r.sessionId)!.attachedComputer).toBe(t.gamma.node.registry.self().device);
    expect(statusOf(t.textOf(await t.call("list_environments")), "Gamma")).toEqual({ status: "attached", session_start: false });
  }, 60_000);

  test("judged like any MOSS tool in the session: exec_command as the command, view_image of this environment's file as a Read, the others by name; a refusal runs nothing", async () => {
    const judged: { served: string; input: Record<string, unknown> }[] = [];
    // A command here is judged as the shell it runs in: on Windows PowerShell unless bash is named (exec-tools' default), else Bash.
    const here = process.platform === "win32" ? "PowerShell" : "Bash";
    const t = await started({ judged, deny: (served, input) => (served === "Bash" || served === "PowerShell") && input["command"] === "rm -rf x" });
    await t.call("exec_command", { cmd: "ls -la" });
    await t.call("apply_patch", { input: "WRITE proj/a.txt\nx" });
    await t.call("view_image", { path: join(t.studio.home, "proj", "here.png") });
    await t.call("transfer_files", { from: "home/Studio/proj/here.png", to: "home/Gamma/proj/x.png" });
    await t.call("exec_command", { cmd: "ls", shell: "bash" });
    expect(judged).toEqual([
      { served: here, input: { command: "ls -la" } }, { served: "apply_patch", input: { input: "WRITE proj/a.txt\nx" } },
      { served: "Read", input: { file_path: join(t.studio.home, "proj", "here.png") } }, { served: "transfer_files", input: { from: "home/Studio/proj/here.png", to: "home/Gamma/proj/x.png" } },
      { served: "Bash", input: { command: "ls" } },
    ]);
    const before = t.exec.calls.length;
    const refused = await t.call("exec_command", { cmd: "rm -rf x" });
    expect(refused).toMatchObject({ isError: true });
    expect(t.textOf(refused)).toBe(`${here} was refused.`);
    expect(t.exec.calls).toHaveLength(before);
  }, 60_000);

  test("the harness is not asked a second time: its permission request for a call of the group is answered by MOSS without a card", async () => {
    const t = await started();
    const view = await t.h.tools(t.r.sessionId);
    // The broker's rule 2 reads the session's bridge list (`agent.bridge.tools`): every group tool is in it.
    const names = view.tools.map((x) => x.name);
    for (const n of ["list_environments", "attach_environment", "exec_command", "write_stdin", "apply_patch", "view_image", "transfer_files"]) expect(names).toContain(n);
  }, 60_000);
});

/** One environment's status in list_environments' text, and whether the session started there. */
function statusOf(text: string, name: string): { status?: string; session_start?: boolean } {
  const fields = text.split("\n").filter((l) => l.startsWith("- ")).map((l) => Object.fromEntries(l.slice(2).split(" · ").map((f) => [f.slice(0, f.indexOf(": ")), f.slice(f.indexOf(": ") + 2)]))).find((f) => f["name"] === name);
  return fields === undefined ? {} : { status: fields["status"], session_start: fields["session_start"] === "true" };
}
