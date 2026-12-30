// MOSS's coding agent attached to a computer (`agents/moss-code/routing.ts`): a coding session recorded as attached gets the
// same door a bot's calls go through: a call that goes to another computer runs there and is ANSWERED by the last
// PreToolUse hook (the runtime's own tool never runs), the session's own tools (`list_environments`, `attach_environment`,
// `transfer_files`) are served beside the runtime's, and a session that is by-folder (every one made before) is what it was.
// Three computers on the fake link in one process; the runtime is a scripted query that only keeps the options it was opened with.
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallbackMatcher, Options } from "@waifucave/clover-agent-sdk";
import { FakeFence } from "../../contracts/fakes/fence";
import { MossCodeBackend, type MossCodeDeps } from "../moss-code/backend";
import { agentRouting } from "../moss-code/routing";
import { hostOs } from "../../tree/names";
import { answersFor, makePhone } from "../../../test/tree/answer-support";
import { Cluster, shellExecutor, until, type TestComputer } from "../../../test/tree/cluster-support";

const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-code-attached-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });
const MODEL = "winter-test/calls";

async function computers() {
  const ran: string[] = [];
  cluster = new Cluster();
  const executor = (name: string) => ({ run: (tool: string, input: unknown, ctx: Parameters<typeof shellExecutor.run>[2]) => { ran.push(`${name}: ${(input as { command: string }).command}`); return shellExecutor.run(tool, input, ctx); } });
  const alpha = await cluster.add("Alpha", { executor });
  const beta = await cluster.add("Beta", { executor });
  const gamma = await cluster.add("Gamma", { executor });
  await cluster.join();
  for (const c of [alpha, beta, gamma]) await c.node.registry.setLevel(c.name, "automatic", { via: "terminal" });
  await until(() => ["Beta", "Gamma"].every((n) => alpha.node.registry.get(n)?.level === "automatic"), 5000, "levels on Alpha");
  for (const c of [beta, gamma]) {
    mkdirSync(join(c.home, "proj"), { recursive: true });
    writeFileSync(join(c.home, "proj", "who"), `${c.name}\n`);
  }
  return { alpha, beta, gamma, ran };
}

function tree(a: TestComputer) {
  const n = a.node;
  return {
    directory: n.peers.directory(), resolve: (p: string, as: Parameters<typeof n.tree.resolve>[1]) => n.tree.resolve(p, as), toTreePath: (computer: string, path: string) => n.tree.toTreePath(computer, path), names: () => n.registry.list().map((c) => c.name),
    tools: { run: (tool: string, input: unknown, rc: Parameters<typeof n.tools.run>[2]) => n.tools.run(tool, input, rc), transferFiles: (i: Parameters<typeof n.tools.transferFiles>[0], c: Parameters<typeof n.tools.transferFiles>[1]) => n.tools.transferFiles(i, c), checkFolder: (f: string, c: Parameters<typeof n.tools.checkFolder>[1]) => n.tools.checkFolder(f, c), files: (c: Parameters<typeof n.tools.files>[0]) => n.tools.files(c) },
    deviceOf: (name: string) => n.registry.get(name)?.device, nameOfDevice: (device: string) => n.registry.byDevice(device)?.name,
  };
}

/** The backend, opened as the manager opens a session, with the options its runtime was opened with. */
async function started(a: TestComputer, routing: { shellMode?: string; attachedComputer?: string } | undefined, opts: { recorded?: string[]; root?: string; during?: () => AsyncIterable<unknown>; script?: true; cards?: [string, boolean][] } = {}) {
  const opened: { options: Options }[] = [];
  let turns = 0;
  const query = ((args: { prompt: AsyncIterable<string>; options: Options }) => {
    opened.push({ options: args.options });
    async function* run() {
      yield { type: "system", subtype: "init", model: MODEL, permissionMode: "default" };
      for await (const _ of args.prompt) {
        if (opened.length === 1 && turns++ === 1 && opts.during !== undefined) yield* opts.during();
        yield { type: "assistant", message: { content: [{ type: "text", text: "ok" }] } };
        yield { type: "result", subtype: "success", is_error: false, result: "ok", usage: { input_tokens: 1, output_tokens: 1 } };
      }
    }
    return Object.assign(run(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [], setExecCard: async (id: string, open: boolean) => { opts.cards?.push([id, open]); } });
  }) as unknown as MossCodeDeps["query"];
  const fence = new FakeFence({ home: root, mossHome: join(root, ".moss") });
  const backend = new MossCodeBackend({
    home: join(root, ".moss"), clock: { now: () => Date.now() } as never, defaultModel: () => MODEL, sandboxReady: () => true, pause: { mayAct: () => true },
    baseOptions: (o) => ({ model: o.model, cwd: o.cwd, env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" }, settingSources: [] }) as Options,
    ...(opts.script === undefined ? {} : { execTool: () => true }),
    query, routing: agentRouting({ tree: tree(a), home: join(root, ".moss"), os: hostOs() }),
  });
  const s = await backend.start({
    sessionId: `s_code_${opened.length}`, root: opts.root ?? root, bridge: { name: "moss_testbridge", command: "x", args: [], env: {}, tools: [] }, fence: fence.policy(),
    inProcessBridge: { type: "sdk", name: "moss_testbridge", instance: {} } as never,
    ...(routing === undefined ? {} : { sessionRouting: { computer: "Alpha", kind: "coding" as const, ...routing, attachedChanged: (d: string) => { opts.recorded?.push(d); } } }),
  });
  expect((await s.prompt({ text: "go" })).stopReason).toBe("end_turn");
  return { s, options: opened[0]!.options };
}

/** What the runtime does with a call's PreToolUse hooks: each in order, until one decides. */
async function preTool(options: Options, tool: string, input: Record<string, unknown>, id: string): Promise<Record<string, unknown>> {
  const matchers = (options.hooks as { PreToolUse?: HookCallbackMatcher[] } | undefined)?.PreToolUse ?? [];
  const raw = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: id };
  let current = raw;
  for (const m of matchers) {
    if (m.matcher !== undefined && !new RegExp(`^(${m.matcher})$`).test(tool)) continue;
    for (const hook of m.hooks) {
      const out = (await hook(current as never, id, { signal: new AbortController().signal } as never)) as { hookSpecificOutput?: { permissionDecision?: string; toolResult?: unknown; updatedInput?: Record<string, unknown> } };
      const h = out.hookSpecificOutput;
      if (h?.permissionDecision !== undefined || h?.toolResult !== undefined) return out as Record<string, unknown>;
      if (h?.updatedInput !== undefined) current = { ...current, tool_input: h.updatedInput };
    }
  }
  return {};
}
const toolResult = (out: Record<string, unknown>) => (out.hookSpecificOutput as { toolResult?: { content: string; isError?: boolean } } | undefined)?.toolResult;
const served = async (options: Options) => {
  const server = (options.mcpServers as Record<string, { instance?: { listTools(): { name: string }[] } }> | undefined)?.moss_core;
  return server?.instance?.listTools().map((t) => t.name) ?? [];
};

test("a coding session recorded as attached: its calls go to the attached environment through the door and are answered there; its tools are served", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, gamma, ran } = await computers();
  const recorded: string[] = [];
  const { s, options } = await started(alpha, { shellMode: "attached", attachedComputer: beta.node.registry.self().device }, { recorded });
  try {
    expect(await served(options)).toEqual(["list_environments", "attach_environment", "transfer_files"]);
    // Attached to Beta (recorded): a command runs there and the answer is the hook's, never the runtime's own Bash.
    const out = await preTool(options, "Bash", { command: "cat proj/who" }, "t1");
    expect(toolResult(out)?.content).toBe("Beta");
    expect(ran).toEqual(["Beta: cat proj/who"]);
    expect(toolResult(await preTool(options, "Read", { file_path: "proj/who" }, "t2"))?.content).toContain("Beta");
    for (const [id, name, input] of [
      ["t3", "Read", { file_path: "home/Gamma/proj/who" }],
      ["t4", "Read", { file_path: "home/Alpha/x" }],
      ["t5", "Bash", { command: "cd home/Gamma/proj && cat who" }],
      ["t8", "Write", { file_path: "home/Gamma/no.txt", content: "no" }],
    ] as const) expect(await preTool(options, name, input, id)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("attach_environment") } });
    expect(ran).toEqual(["Beta: cat proj/who"]);
    expect(await Bun.file(join(gamma.home, "no.txt")).exists()).toBe(false);
    expect(toolResult(await preTool(options, "Write", { file_path: "home/Beta/yes.txt", content: "yes" }, "t9"))?.isError).toBeFalsy();
    expect(await Bun.file(join(beta.home, "yes.txt")).text()).toBe("yes");
    // The call the door answered is let through the permission check once; its own tools need no card; another call is asked as before.
    const canUse = (options as unknown as { canUseTool: (n: string, i: Record<string, unknown>, o: { signal: AbortSignal; toolUseID: string }) => Promise<{ behavior: string }> }).canUseTool;
    const sig = new AbortController().signal;
    expect((await canUse("Bash", { command: "cat proj/who" }, { signal: sig, toolUseID: "t1" })).behavior).toBe("allow");
    expect((await canUse("list_environments", {}, { signal: sig, toolUseID: "t6" })).behavior).toBe("allow");
    // The session's own tools: attach moves it, and records the device.
    const server = (options.mcpServers as Record<string, { instance: { callTool(n: string, a: unknown, e?: unknown): Promise<{ content: { text: string }[]; isError?: boolean }> } }>).moss_core!.instance;
    const attach = await server.callTool("attach_environment", { environment_id: "Gamma" });
    expect(attach.isError).toBeFalsy();
    expect(recorded).toEqual([gamma.node.registry.self().device]);
    expect(toolResult(await preTool(options, "Bash", { command: "cat proj/who" }, "t7"))?.content).toBe("Gamma");
    const moved = await server.callTool("transfer_files", { from: "home/Gamma/proj/who", to: "home/Beta/from-gamma" });
    expect(moved.isError).toBeFalsy();
    expect(readFileSync(join(beta.home, "from-gamma"), "utf8")).toBe("Gamma\n");
  } finally {
    await s.stop();
  }
}, 60_000);

test("what an edit of an attached session did is counted: on this environment by the file, under its place in the folder; on another by the edit's own words", async () => {
  if (process.platform === "win32") return;
  const { alpha } = await computers();
  const folder = join(alpha.home, "shop");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "cart.ts");
  writeFileSync(file, "one\ntwo\n");
  let options: Options | undefined;
  const use = (id: string, input: Record<string, unknown>) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Edit", input }] } });
  const did = (id: string) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "Edited." }] } });
  const { s, options: opened } = await started(alpha, { shellMode: "attached" }, {
    root: folder,
    during: async function* () {
      // Here, by its tree path: the runtime's own tool runs, between the hooks before and after it.
      const here = { file_path: "home/Alpha/shop/cart.ts", old_string: "two", new_string: "2\n3" };
      yield use("e1", here);
      expect(await preTool(options!, "Edit", here, "e1")).toEqual({});
      writeFileSync(file, "one\n2\n3\n");
      for (const m of (options!.hooks as { PostToolUse: HookCallbackMatcher[] }).PostToolUse) for (const h of m.hooks) await h({ hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { ...here, file_path: file }, tool_use_id: "e1", tool_response: "Edited." } as never, "e1", { signal: new AbortController().signal } as never);
      yield did("e1");
      const server = (options!.mcpServers as Record<string, { instance: { callTool(n: string, a: unknown): Promise<unknown> } }>).moss_core!.instance;
      await server.callTool("attach_environment", { environment_id: "Beta" });
      // On Beta: the call is answered there, and no file of this environment is read for it.
      const there = { file_path: "home/Beta/proj/who", old_string: "Beta", new_string: "Gamma\nDelta" };
      yield use("e2", there);
      expect(toolResult(await preTool(options!, "Edit", there, "e2"))?.isError).toBeFalsy();
      yield did("e2");
    },
  });
  options = opened;
  const edits: unknown[] = [];
  s.onEvent((e) => { if (e.type === "tool_call_update" && e.status === "completed") edits.push(e.edits); });
  try {
    await s.prompt({ text: "edit" });
    expect(edits).toEqual([[{ path: "cart.ts", added: 2, removed: 1 }], [{ path: "home/Beta/proj/who", added: 2, removed: 1 }]]);
  } finally {
    await s.stop();
  }
}, 60_000);

test("a coding session that is by-folder, or has no record, is what it was: no hook of the door, no environment tools", async () => {
  if (process.platform === "win32") return;
  const { alpha } = await computers();
  const baseline = await started(alpha, undefined);
  const byFolder = await started(alpha, { shellMode: "by-folder" });
  const unknown = await started(alpha, { shellMode: "any-command" });
  try {
    for (const x of [byFolder, unknown]) {
      expect(await served(x.options)).toEqual([]);
      expect(((x.options.hooks as { PreToolUse?: unknown[] }).PreToolUse ?? []).length).toBe(((baseline.options.hooks as { PreToolUse?: unknown[] }).PreToolUse ?? []).length);
      expect(await preTool(x.options, "Bash", { command: "cd home/Beta/proj && ls" }, "t1")).toEqual({});
    }
    expect(await served(baseline.options)).toEqual([]);
  } finally {
    await baseline.s.stop();
    await byFolder.s.stop();
    await unknown.s.stop();
  }
}, 60_000);

test("a recorded environment that is paired but off fails the call and stays; one that is no longer paired starts on its own environment and is told so", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, ran } = await computers();
  const factory = agentRouting({ tree: tree(alpha), home: join(root, ".moss"), os: hostOs() });
  const session = (attachedComputer: string) => factory({ sessionId: "s_x", kind: "coding", computer: "Alpha", shellMode: "attached", attachedComputer, gate: { mayAct: () => true }, hold: async () => true })!;
  const off = session(beta.node.registry.self().device);
  cluster!.net.partition(beta.device);
  await until(() => alpha.node.registry.get("Beta")?.state !== "online", 5000, "Beta offline on Alpha");
  const raw = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "cat proj/who" }, tool_use_id: "o1" };
  const sig = { signal: new AbortController().signal } as never;
  for (const m of off.hooks.route) for (const h of m.hooks) await h(raw as never, "o1", sig);
  const failed = (await off.hooks.handOff[0]!.hooks[0]!(raw as never, "o1", sig)) as { hookSpecificOutput: { toolResult: { content: string; isError: boolean } } };
  expect(failed.hookSpecificOutput.toolResult).toEqual({ content: "Error: environment offline: Beta is offline", isError: true });
  expect(ran).toEqual([]);
  expect(off.instructions).not.toContain("no longer paired");
  const lost = session("dev_not_paired_0000");
  expect(lost.instructions).toContain("Your previous environment is no longer paired.");
  expect(lost.instructions).toContain("session host, online, attached");
  expect(lost.tools.find(t => t.name === "attach_environment")!.description).toContain("Switch to an online environment");
  expect(lost.door.computerFor({ name: "Bash", input: { command: "ls" } })).toBe(alpha.node.registry.self().device);
}, 60_000);

test("scripts in an attached coding session: told MOSS's own tools; a call that names an environment in a field is refused, and a patch is made on the attached one", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, ran } = await computers();
  const { s, options } = await started(alpha, { shellMode: "attached", attachedComputer: beta.node.registry.self().device }, { script: true });
  try {
    expect(options.execManualNote).toContain("attach_environment({environment_id})");
    const why = async (tool: string, input: Record<string, unknown>, id: string) => ((await preTool(options, tool, input, id)).hookSpecificOutput as { permissionDecision?: string; permissionDecisionReason?: string });
    expect(await why("Bash", { command: "cat proj/who", computer: "gamma" }, "f1")).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: "Nothing ran: no call names an environment in a field. Call attach_environment with Gamma first. Make the call without computer." });
    expect((await why("Read", { file_path: "proj/who", environment_id: "Beta" }, "f2")).permissionDecisionReason).toContain("You are attached to Beta already.");
    expect(toolResult(await preTool(options, "apply_patch", { patch: "*** Begin Patch\n*** Update File: proj/who\n@@\n-Beta\n+patched\n*** End Patch" }, "f3"))).toEqual({ content: "Success. Updated the following files:\nM proj/who", isError: false });
    expect(readFileSync(join(beta.home, "proj", "who"), "utf8")).toBe("patched\n");
    expect(ran).toEqual([]);
  } finally { await s.stop(); }
  // A session with no other environment to go to: refused as well, with nothing to attach to.
  const alone = await started(alpha, undefined, { script: true });
  expect(alone.options.execManualNote).toStartWith("Environments: No call names an environment in a field.");
  expect(alone.options.execManualNote).not.toContain("attach_environment");
  expect(await preTool(alone.options, "Bash", { command: "ls", computer: "Beta" }, "f4")).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "Nothing ran: no call names an environment in a field. Make the call without computer." } });
  await alone.s.stop();
});

test("a script in an attached coding session: its runtime hears when the attached environment's card for a call opens and closes", async () => {
  if (process.platform === "win32") return;
  const phone = await makePhone();
  cluster = new Cluster();
  const alpha = await cluster.add("Alpha", { answers: () => answersFor(phone), askUser: () => phone.ask });
  const beta = await cluster.add("Beta", { answers: () => answersFor(phone), askUser: () => phone.ask });
  await cluster.join();
  const routing = { shellMode: "attached", attachedComputer: beta.node.registry.self().device };
  for (const script of [true, undefined] as const) {
    const cards: [string, boolean][] = [];
    const { s, options } = await started(alpha, routing, { cards, ...(script === undefined ? {} : { script }) });
    expect(toolResult(await preTool(options, "Write", { file_path: "asked.txt", content: "yes" }, "w1"))?.isError).toBeFalsy();
    expect(cards).toEqual(script === undefined ? [] : [["w1", true], ["w1", false]]);
    await s.stop();
  }
  expect(await Bun.file(join(beta.home, "asked.txt")).text()).toBe("yes");
});

test("NotebookEdit in an attached coding session changes the notebook of the attached environment, as Edit does its file: there alone, with that environment's card, and refused by a path elsewhere", async () => {
  if (process.platform === "win32") return;
  const phone = await makePhone();
  cluster = new Cluster();
  const alpha = await cluster.add("Alpha", { answers: () => answersFor(phone), askUser: () => phone.ask });
  const beta = await cluster.add("Beta", { answers: () => answersFor(phone), askUser: () => phone.ask });
  await cluster.join();
  const cells = [{ id: "a", cell_type: "markdown", metadata: {}, source: ["# One\n", "two"] }, { id: "b", cell_type: "code", metadata: { x: 1 }, source: "1", execution_count: 3, outputs: [{ y: 2 }] }];
  const notebook = { cells, metadata: { kernelspec: { language: "python" } }, nbformat: 4, nbformat_minor: 5 };
  for (const c of [alpha, beta]) writeFileSync(join(c.home, "n.ipynb"), JSON.stringify(notebook));
  const of = async (c: TestComputer) => JSON.parse(await Bun.file(join(c.home, "n.ipynb")).text()) as typeof notebook;
  const { s, options } = await started(alpha, { shellMode: "attached", attachedComputer: beta.node.registry.self().device }, { root: alpha.home });
  try {
    const edit = async (id: string, input: Record<string, unknown>) => preTool(options, "NotebookEdit", { new_source: "", ...input }, id);
    expect(toolResult(await edit("n1", { notebook_path: "n.ipynb", cell_id: "b", new_source: "print(2)" }))).toMatchObject({ isError: false, content: "Edited home/Beta/n.ipynb (cell b replaced)" });
    expect(phone.shown.map((n) => [n.computer, n.method])).toEqual([["Beta", "tree.write"]]);
    expect(await of(beta)).toEqual({ ...notebook, cells: [cells[0]!, { ...cells[1]!, source: "print(2)" }] } as never);
    // The path as that environment spells it, a new cell after the first, one deleted.
    expect(toolResult(await edit("n2", { notebook_path: join(beta.home, "n.ipynb"), edit_mode: "insert", cell_type: "code", cell_id: "a", new_source: "new" }))?.isError).toBe(false);
    expect(toolResult(await edit("n3", { notebook_path: "home/Beta/n.ipynb", edit_mode: "delete", cell_id: "b" }))?.isError).toBe(false);
    expect((await of(beta)).cells.map((c) => c.source)).toEqual([cells[0]!.source, "new"]);
    // What it can't do is an error in words, a no on the card a refusal, and neither changes anything.
    expect(toolResult(await edit("n4", { notebook_path: "n.ipynb", cell_id: "gone" }))).toMatchObject({ isError: true, content: expect.stringContaining("no cell with the id gone") });
    expect((await edit("n5", { notebook_path: "home/Alpha/n.ipynb", cell_id: "a" })).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("attach_environment with Alpha") });
    phone.deny = true;
    expect((await edit("n6", { notebook_path: "n.ipynb", cell_id: "a", new_source: "no" })).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    expect((await of(beta)).cells.map((c) => c.source)).toEqual([cells[0]!.source, "new"]);
    expect(await of(alpha)).toEqual(notebook);
  } finally { await s.stop(); }
});

test("a file that changes while the environment's card for an Edit, a Write or a NotebookEdit waits keeps that change: the call says it changed since it was read, and the next one goes", async () => {
  if (process.platform === "win32") return;
  const phone = await makePhone();
  /** What another program does while the card is up. */
  let meanwhile: (() => void) | undefined;
  const ask: typeof phone.ask = async (need, ctx) => { meanwhile?.(); return phone.ask(need, ctx); };
  cluster = new Cluster();
  const alpha = await cluster.add("Alpha", { answers: () => answersFor(phone), askUser: () => ask });
  const beta = await cluster.add("Beta", { answers: () => answersFor(phone), askUser: () => ask });
  await cluster.join();
  const at = (name: string) => join(beta.home, name), read = (name: string) => Bun.file(at(name)).text();
  const notebook = (source: string) => JSON.stringify({ cells: [{ id: "a", cell_type: "code", metadata: {}, source, execution_count: null, outputs: [] }], metadata: {}, nbformat: 4, nbformat_minor: 5 });
  const { s, options } = await started(alpha, { shellMode: "attached", attachedComputer: beta.node.registry.self().device }, { root: alpha.home });
  try {
    for (const [id, name, before, theirs, tool, input] of [
      ["c1", "e.txt", "one\ntwo\n", "one\ntwo\nthree\n", "Edit", { file_path: "e.txt", old_string: "one", new_string: "ONE" }],
      ["c2", "w.txt", "old", "theirs", "Write", { file_path: "w.txt", content: "mine" }],
      ["c3", "new.txt", undefined, "theirs", "Write", { file_path: "new.txt", content: "mine" }],
      ["c4", "n.ipynb", notebook("1"), notebook("2"), "NotebookEdit", { notebook_path: "n.ipynb", cell_id: "a", new_source: "mine" }],
    ] as const) {
      if (before !== undefined) writeFileSync(at(name), before);
      meanwhile = () => writeFileSync(at(name), theirs);
      expect([name, toolResult(await preTool(options, tool, input, id))]).toMatchObject([name, { isError: true, content: expect.stringContaining("changed since it was read") }]);
      expect(await read(name)).toBe(theirs);
      meanwhile = undefined;
      expect([name, toolResult(await preTool(options, tool, input, `${id}b`))?.isError]).toEqual([name, false]);
      expect(await read(name)).toContain(tool === "Edit" ? "ONE\ntwo\nthree" : "mine");
    }
    // One that is gone meanwhile stays gone.
    writeFileSync(at("gone.txt"), "one");
    meanwhile = () => rmSync(at("gone.txt"));
    expect(toolResult(await preTool(options, "Edit", { file_path: "gone.txt", old_string: "one", new_string: "ONE" }, "c5"))).toMatchObject({ isError: true, content: expect.stringContaining("changed since it was read") });
    expect(await Bun.file(at("gone.txt")).exists()).toBe(false);
  } finally { await s.stop(); }
});
