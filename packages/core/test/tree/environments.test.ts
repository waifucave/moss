// The person's computers as ENVIRONMENTS for an agent (`tree/computer-tools.ts`): `list_environments`' fields, `attach_environment` by
// id, by list_index, strictly or not, its three answers, the refusal of an id or name that fits two, a rename between two turns, an
// older saved record that holds a name, and each computer's kind (`computers/environment-kind.ts`). Three computers on the fake link
// (Alpha runs the session; Beta and Gamma hold `proj/who` with their own name), through the driver; no runtime is started.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import { botPaths } from "../../src/bots/paths";
import { BotSessionDriver, type BotDriverDeps } from "../../src/runtime-sdk/turn-loop/driver";
import { botPathsJudge } from "../../src/approvals/bot-check";
import { AttachmentBook, computerTools, environmentsOf, WINDOWS_SHELL_ATTACHED, type EnvironmentEntry } from "../../src/tree/computer-tools";
import { callShell } from "../../src/tree/tools";
import { TreeRouter } from "../../src/tree/route";
import type { TreeComputer } from "../../src/tree/tree";
import { installedAppsKind } from "../../src/computers/environment-kind";
import { ComputerPeers } from "../../src/computers/peers";
import { CoreComputerRegistry } from "../../src/computers/registry";
import { FakeDeviceRegistry } from "../../src/contracts/fakes/device-registry";
import { FakeLinkNetwork } from "../../src/contracts/fakes/link-transport";
import { hostOs } from "../../src/tree/names";
import { FileDeviceRegistry } from "../../src/devices/registry";
import { DeviceKey } from "../../src/identity/device-key";
import { generateEd25519 } from "../../src/identity/keys";
import { MemorySecretStore } from "../../src/contracts/fakes/secret-store";
import { Cluster, ClusterDevices, shellExecutor, type TestComputer, until } from "./cluster-support";

let cluster: Cluster | undefined;
const offs: (() => void)[] = [];
afterEach(() => {
  cluster?.close();
  cluster = undefined;
  for (const off of offs.splice(0)) off();
});

const sig = new AbortController().signal;

async function threeComputers() {
  cluster = new Cluster();
  const alpha = await cluster.add("Alpha");
  const beta = await cluster.add("Beta");
  const gamma = await cluster.add("Gamma");
  alpha.bots.push("luna");
  await cluster.join();
  for (const c of [alpha, beta, gamma]) await c.node.registry.setLevel(c.name, "automatic", { via: "terminal" });
  await until(() => ["Beta", "Gamma"].every((n) => alpha.node.registry.get(n)?.level === "automatic"), 5000, "the levels on Alpha");
  for (const c of [alpha, beta, gamma]) {
    mkdirSync(join(c.home, "proj"), { recursive: true });
    writeFileSync(join(c.home, "proj", "who"), `${c.name}\n`);
  }
  return { alpha, beta, gamma };
}

function driverOn(c: TestComputer, o: { attachedComputer?: string; recorded?: string[]; sessionId?: string } = {}) {
  const sessionId = o.sessionId ?? "b_luna";
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx: BotSessionContext & { bot: EffectiveBot } = {
    bot, botId: "luna", sessionId, kind: "bot", computer: c.name, paths: botPaths(c.mossHome, "luna"),
    ...(o.attachedComputer === undefined ? {} : { attachedComputer: o.attachedComputer }),
    attachedChanged: (device) => { o.recorded?.push(device); },
    caller: { kind: "session", sessionId, sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  };
  mkdirSync(ctx.paths.scratch, { recursive: true });
  const allow: BotDriverDeps["canUseTool"] = () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> });
  const n = c.node;
  return new BotSessionDriver(ctx, {
    home: c.mossHome, spawn: (() => { throw new Error("no runtime in this test"); }) as never, canUseTool: allow, sandbox: () => ({}), stopGraceMs: 5_000, log: () => {}, toolHoldMs: 200,
    tree: {
      shell: "attached", attachments: new AttachmentBook(),
      directory: n.peers.directory(), resolve: (p, as) => n.tree.resolve(p, as), names: () => n.registry.list().map((x) => x.name),
      tools: { run: (tool, input, rc) => n.tools.run(tool, input, rc), transferFiles: (input, rc) => n.tools.transferFiles(input, rc), checkFolder: (f, rc) => n.tools.checkFolder(f, rc) },
      deviceOf: (name) => n.registry.get(name)?.device, nameOfDevice: (device) => n.registry.byDevice(device)?.name,
      toTreePath: (computer, real) => n.tree.toTreePath(computer, real),
      toDiskPath: (computer, real) => n.tree.toDiskPath(computer, real),
      judgeHere: (jctx, origin, signal) => botPathsJudge({ request: async () => ({ allowed: true, by: "level" as const }) })(jctx, origin, signal),
    },
  });
}

/** The session's own tools and its Bash, as the runtime calls them. */
function session(driver: BotSessionDriver) {
  const h = driver.treeHooksForTest();
  const tools = new Map(h.computerTools().map((t) => [t.name, t]));
  let n = 0;
  return {
    tool: (name: string, input: Record<string, unknown> = {}) => tools.get(name)!.run(input, { signal: sig }),
    async list(): Promise<EnvironmentEntry[]> {
      return (await tools.get("list_environments")!.run({}, { signal: sig })).fields!.environments as EnvironmentEntry[];
    },
    /** A command as the runtime runs it: its text when it ran on another computer, "local" when it is this one's. */
    async bash(command: string): Promise<string> {
      const id = `env-${++n}`;
      const raw = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: id };
      const pre = (await h.preTool(raw, id, sig)) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
      if (pre.hookSpecificOutput?.permissionDecision === "deny") return `refused: ${pre.hookSpecificOutput.permissionDecisionReason}`;
      const out = (await h.handOff(raw, id, sig)) as { hookSpecificOutput?: { toolResult?: { content: string } } };
      return out.hookSpecificOutput?.toolResult?.content ?? "local";
    },
  };
}

const idOf = (c: TestComputer) => c.device.slice(0, 8);

describe("list_environments", () => {
  test("the list's fields: each environment's 8-character id, name, description, kind, os, list_index, status, selected_for_turn and session_start", async () => {
    if (process.platform === "win32") return;
    const { alpha, beta, gamma } = await threeComputers();
    const driver = driverOn(alpha);
    try {
      const s = session(driver);
      const os = hostOs();
      const label = { macos: "macOS", linux: "Linux", windows: "Windows" }[os];
      const listed = await s.list();
      expect(listed).toEqual([
        { environment_id: idOf(alpha), name: "Alpha", description: `Alpha · ${label} · headless`, kind: "headless", os, list_index: 0, status: "attached", selected_for_turn: true, session_start: true },
        { environment_id: idOf(beta), name: "Beta", description: `Beta · ${label} · headless`, kind: "headless", os, list_index: 1, status: "online", selected_for_turn: false, session_start: false },
        { environment_id: idOf(gamma), name: "Gamma", description: `Gamma · ${label} · headless`, kind: "headless", os, list_index: 2, status: "online", selected_for_turn: false, session_start: false },
      ]);
      expect(idOf(beta)).toHaveLength(8);
      // The same fields as plain text for the model.
      const text = (await s.tool("list_environments")).text;
      expect(text.split("\n").slice(0, 3)).toEqual(["environments:",
        `- environment_id: ${idOf(alpha)} · name: Alpha · kind: headless · os: ${os} · list_index: 0 · status: attached · selected_for_turn: true · session_start: true`,
        `- environment_id: ${idOf(beta)} · name: Beta · kind: headless · os: ${os} · list_index: 1 · status: online`]);
    } finally {
      await driver.stop();
    }
  }, 60_000);
});

describe("attach_environment", () => {
  test("attach by id: the 8-character environment_id moves the shell there", async () => {
    if (process.platform === "win32") return;
    const { alpha, beta } = await threeComputers();
    const driver = driverOn(alpha);
    try {
      const s = session(driver);
      const r = await s.tool("attach_environment", { environment_id: idOf(beta) });
      expect(r.isError).toBe(false);
      expect(await s.bash("cat proj/who")).toBe("Beta");
      expect((await s.list()).find((e) => e.selected_for_turn)?.name).toBe("Beta");
    } finally {
      await driver.stop();
    }
  }, 60_000);

  test("attach by list_index: the entry at that place in the list", async () => {
    if (process.platform === "win32") return;
    const { alpha } = await threeComputers();
    const driver = driverOn(alpha);
    try {
      const s = session(driver);
      const gamma = (await s.list()).find((e) => e.name === "Gamma")!;
      const r = await s.tool("attach_environment", { list_index: gamma.list_index });
      expect(r.fields).toMatchObject({ environment_id: gamma.environment_id, status: "attached" });
      expect(await s.bash("cat proj/who")).toBe("Gamma");
    } finally {
      await driver.stop();
    }
  }, 60_000);

  test("the attached answer: environment_id, status attached, workspace_roots, persists_across_turns", async () => {
    if (process.platform === "win32") return;
    const { alpha, beta } = await threeComputers();
    const driver = driverOn(alpha);
    try {
      const r = await session(driver).tool("attach_environment", { environment_id: "Beta", folder: "proj" });
      expect(r.isError).toBe(false);
      expect(r.fields).toEqual({ environment_id: idOf(beta), status: "attached", workspace_roots: ["home/Beta/proj"], persists_across_turns: true });
      expect(r.text).toEndWith("starting in home/Beta/proj. Call attach_environment with Alpha to work there again.");
    } finally {
      await driver.stop();
    }
  }, 60_000);

  test("the unavailable answer: an offline environment, reason offline, nothing changed", async () => {
    if (process.platform === "win32") return;
    const { alpha, gamma } = await threeComputers();
    cluster!.net.partition(gamma.device);
    await until(() => alpha.node.registry.get("Gamma")?.state !== "online", 5000, "Gamma offline on Alpha");
    const driver = driverOn(alpha);
    try {
      const s = session(driver);
      const r = await s.tool("attach_environment", { environment_id: idOf(gamma) });
      expect(r.isError).toBe(true);
      expect(r.fields).toEqual({ environment_id: idOf(gamma), status: "unavailable", reason: "offline", message: "Gamma is offline, so it can't be attached. Nothing changed: you are still attached to Alpha." });
      expect((await s.list()).find((e) => e.selected_for_turn)?.name).toBe("Alpha");
    } finally {
      await driver.stop();
    }
  }, 60_000);

  test("the not_found answer: an id no environment has, status not_found with a message, nothing changed", async () => {
    if (process.platform === "win32") return;
    const { alpha } = await threeComputers();
    const driver = driverOn(alpha);
    try {
      const s = session(driver);
      const r = await s.tool("attach_environment", { environment_id: "zzzzzzzz" });
      expect(r.isError).toBe(true);
      expect(Object.keys(r.fields!)).toEqual(["status", "message"]);
      expect(r.fields!.status).toBe("not_found");
      expect(String(r.fields!.message)).toContain("Nothing changed: you are still attached to Alpha.");
      expect((await s.tool("attach_environment", { list_index: 9 })).fields!.status).toBe("not_found");
      expect(await s.bash("cat proj/who")).toBe("local");
    } finally {
      await driver.stop();
    }
  }, 60_000);

  test("strict_match: a name is not found, a longer start of an id is not found, the 8-character and the full id are", async () => {
    if (process.platform === "win32") return;
    const { alpha, beta } = await threeComputers();
    const driver = driverOn(alpha);
    try {
      const s = session(driver);
      const byName = await s.tool("attach_environment", { environment_id: "Beta", strict_match: true });
      expect(byName.fields!.status).toBe("not_found");
      expect(String(byName.fields!.message)).toContain("With strict_match only an environment_id counts, never a name.");
      expect((await s.tool("attach_environment", { environment_id: beta.device.slice(0, 12), strict_match: true })).fields!.status).toBe("not_found");
      expect(await s.bash("cat proj/who")).toBe("local");
      // Not strict, the same name and the same longer start are Beta.
      expect((await s.tool("attach_environment", { environment_id: beta.device.slice(0, 12) })).fields!.status).toBe("attached");
      expect((await s.tool("attach_environment", { environment_id: "Alpha" })).fields!.status).toBe("attached");
      expect((await s.tool("attach_environment", { environment_id: beta.device, strict_match: true })).fields!.status).toBe("attached");
      expect(await s.bash("cat proj/who")).toBe("Beta");
    } finally {
      await driver.stop();
    }
  }, 60_000);

  test("an id or a name that fits two is refused, naming both with their ids, and nothing changes", async () => {
    // Two devices whose ids start alike (their 8 characters too), and an old name of one that is the other's name.
    const computers: Record<string, TreeComputer> = {
      Alpha: { name: "Alpha", aliases: [], online: true, level: "automatic", device: "a".repeat(32) },
      Beta: { name: "Beta", aliases: [], online: true, level: "automatic", device: `${"b".repeat(10)}${"1".repeat(22)}` },
      Gamma: { name: "Gamma", aliases: ["Beta"], online: true, level: "automatic", device: `${"b".repeat(10)}${"2".repeat(22)}` },
    };
    const directory = {
      self: () => "Alpha",
      get: (n: string) => computers[n] ?? Object.values(computers).find((c) => c.aliases.includes(n)),
      byDevice: (d: string) => Object.values(computers).find((c) => c.device === d),
    };
    const router = new TreeRouter({ directory, resolve: (p) => ({ computer: p.split("/")[1]!, path: `/${p}` }), names: () => Object.keys(computers) }, { kind: "session", sessionId: "s", sessionKind: "bot", bot: "luna" }, { shell: "attached" });
    const tools = computerTools({ router, directory, names: () => Object.keys(computers), transfer: async () => ({ text: "", isError: false }) });
    const attach = tools.find((t) => t.name === "attach_environment")!;
    for (const id of ["bbbbbbbb", "bbbbbbbbbb", "beta"]) {
      const r = await attach.run({ environment_id: id });
      expect([id, r.fields!.status]).toEqual([id, "not_found"]);
      expect(String(r.fields!.message)).toContain(`fits 2 environments: Beta (environment_id bbbbbbbb, full id ${computers.Beta!.device}, list_index 1), Gamma (environment_id bbbbbbbb, full id ${computers.Gamma!.device}, list_index 2). Name one by its full id or its list_index.`);
      expect(String(r.fields!.message)).toContain("Nothing changed: you are still attached to Alpha.");
      expect(router.attachedTo).toBe("Alpha");
    }
    // A start long enough to fit one is that one.
    expect((await attach.run({ environment_id: "bbbbbbbbbb1" })).fields).toMatchObject({ status: "attached" });
    expect(router.attachedTo).toBe("Beta");
  });
});

describe("an environment_id beside the name", () => {
  test("transfer_files takes home/<environment_id>/… as it takes the name; a script tool's call needs attachment", async () => {
    if (process.platform === "win32") return;
    const { alpha, beta, gamma } = await threeComputers();
    const driver = driverOn(alpha);
    try {
      const s = session(driver);
      const r = await s.tool("transfer_files", { from: `home/${idOf(beta)}/proj/who`, to: `home/${idOf(gamma)}/from-beta` });
      expect(r.isError).toBe(false);
      expect(await Bun.file(join(gamma.home, "from-beta")).text()).toBe("Beta\n");
      const own = await driver.dispatchRoutedCall({ name: "Bash", input: { command: "cat proj/who" }, callId: "own-1", environment_id: idOf(gamma) }, sig);
      expect(own).toEqual({ kind: "denied", reason: "That is on Gamma. Call attach_environment with Gamma first." });
      expect(driver.computerFor({ name: "Bash", input: { command: "ls" }, environment_id: idOf(gamma) })).toBe(alpha.device);
      // The lock key of a transfer by id is its destination's, as by name.
      expect(driver.computerFor({ name: "transfer_files", input: { from: "proj/who", to: `home/${idOf(gamma)}/x` } })).toBe(gamma.device);
      expect(await s.bash("cat proj/who")).toBe("local");
    } finally {
      await driver.stop();
    }
  }, 60_000);
});

describe("the attachment is by device id", () => {
  test("a rename between two turns of an attached session: the next call still lands there, the list shows the new name with the same id", async () => {
    if (process.platform === "win32") return;
    const { alpha, beta } = await threeComputers();
    const driver = driverOn(alpha);
    try {
      const s = session(driver);
      await s.tool("attach_environment", { environment_id: idOf(beta) });
      expect(await s.bash("cat proj/who")).toBe("Beta");
      // Between the turns, Beta is renamed Bravo: on Beta itself, and on every device list.
      await beta.node.registry.rename("Beta", "Bravo");
      cluster!.renameComputer(beta.device, "Bravo");
      await until(() => alpha.node.registry.byDevice(beta.device)?.name === "Bravo", 5000, "Bravo on Alpha");
      expect(await s.bash("cat proj/who")).toBe("Beta");
      const bravo = (await s.list()).find((e) => e.selected_for_turn)!;
      expect([bravo.name, bravo.environment_id, bravo.status]).toEqual(["Bravo", idOf(beta), "attached"]);
      // A refused attach names where it still is, in the new name.
      expect((await s.tool("attach_environment", { environment_id: "zzzzzzzz" })).text).toContain("you are still attached to Bravo.");
    } finally {
      await driver.stop();
    }
  }, 60_000);

  test("a saved record from an older build that holds a name resumes there, and is recorded by device from then on", async () => {
    if (process.platform === "win32") return;
    const { alpha, beta } = await threeComputers();
    const recorded: string[] = [];
    const driver = driverOn(alpha, { attachedComputer: "Beta", recorded });
    try {
      const s = session(driver);
      expect(await s.bash("cat proj/who")).toBe("Beta");
      expect((await s.list()).find((e) => e.selected_for_turn)?.name).toBe("Beta");
      expect(driver.treeHooksForTest().attachedNote()).toBeUndefined();
      await until(() => recorded.length > 0, 2000, "the record by device");
      expect(recorded).toEqual([beta.device]);
    } finally {
      await driver.stop();
    }
  }, 60_000);
});

describe("old names", () => {
  test("an environment paired under another's old name is listed (suffixed), and a rename onto an old name is suffixed too", async () => {
    if (process.platform === "win32") return;
    const clock = { now: () => Date.now() };
    const devices = await FileDeviceRegistry.open({
      home: realpathSync.native(mkdtempSync(join(tmpdir(), "env-old-names-"))), key: await DeviceKey.loadOrCreate(new MemorySecretStore()), clock, self: { name: "Alpha", os: "macos" },
    });
    const peer = async (name: string) => {
      const key = await DeviceKey.fromKey(generateEd25519());
      return { id: key.id, name, kind: "desktop" as const, runsCore: true, computer: name, publicKey: key.publicKeyBase64 };
    };
    cluster = new Cluster();
    const alpha = await cluster.add("Alpha", { devices: () => devices });
    // Beta was paired as Studio and renamed Beta: Studio stays its old name here.
    const beta = await peer("Studio");
    await devices.add(beta, { via: "terminal" });
    await devices.rename(beta.id, "Beta");
    await until(() => alpha.node.registry.byDevice(beta.id)?.name === "Beta", 5000, "Beta renamed on Alpha");
    expect(alpha.node.registry.byDevice(beta.id)?.aliases).toContain("Studio");
    // A new computer called Studio is paired: it takes Studio-2 and is listed, beside Beta.
    const fresh = await peer("Studio");
    await devices.add(fresh, { via: "terminal" });
    expect(devices.get(fresh.id)?.computer).toBe("Studio-2");
    await until(() => alpha.node.registry.byDevice(fresh.id)?.name === "Studio-2", 5000, "Studio-2 on Alpha");
    const dir = alpha.node.peers.directory();
    const names = () => alpha.node.registry.list().map((c) => c.name);
    const router = new TreeRouter({ directory: dir, resolve: () => { throw new Error("no tree"); }, names }, { kind: "session", sessionId: "s", sessionKind: "bot", bot: "luna" }, { shell: "attached" });
    const list = computerTools({ router, directory: dir, names, transfer: async () => ({ text: "", isError: false }) }).find((t) => t.name === "list_environments")!;
    const listed = ((await list.run({})).fields!.environments as EnvironmentEntry[]).map((e) => e.name);
    expect(listed.sort()).toEqual(["Alpha", "Beta", "Studio-2"]);
    // Another computer renamed onto Beta's old name takes the suffix as well.
    const gamma = await peer("Gamma");
    await devices.add(gamma, { via: "terminal" });
    await devices.rename(gamma.id, "studio");
    expect(devices.get(gamma.id)?.computer).toBe("studio-3");
    await until(() => alpha.node.registry.byDevice(gamma.id)?.name === "studio-3", 5000, "studio-3 on Alpha");
    // Beta itself may take its own old name back.
    await devices.rename(beta.id, "Studio");
    expect(devices.get(beta.id)?.computer).toBe("Studio");
  }, 60_000);
});

describe("words", () => {
  test("the real answers an attached agent reads say environment, never environment (the computer_offline code aside)", async () => {
    if (process.platform === "win32") return;
    const { alpha, beta, gamma } = await threeComputers();
    const driver = driverOn(alpha);
    const said: string[] = [];
    try {
      const s = session(driver);
      said.push((await s.tool("list_environments")).text);
      said.push((await s.tool("attach_environment", { environment_id: idOf(beta), folder: "proj" })).text);
      said.push((await s.tool("attach_environment", { environment_id: "zzzzzzzz" })).text);
      said.push((await s.tool("attach_environment", { environment_id: "Beta", folder: "nowhere" })).text);
      said.push((await s.tool("transfer_files", { from: "home/Beta/proj/who", to: "home/Gamma/w1" })).text);
      said.push((await s.tool("transfer_files", { from: "home/Beta/proj/who", to: "home/Gamma/w1" })).text);
      said.push((await s.tool("transfer_files", { from: "home/Beta/proj/who", to: "home/Beta/w2" })).text);
      said.push(await s.bash("cat home/Gamma/proj/who"));
      said.push((await s.tool("attach_environment", { environment_id: "Alpha" })).text);
      cluster!.net.partition(gamma.device);
      await until(() => alpha.node.registry.get("Gamma")?.state !== "online", 5000, "Gamma offline on Alpha");
      said.push((await s.tool("attach_environment", { environment_id: "Gamma" })).text);
      await s.tool("attach_environment", { environment_id: "Beta" });
      cluster!.net.partition(beta.device);
      await until(() => alpha.node.registry.get("Beta")?.state !== "online", 5000, "Beta offline on Alpha");
      said.push(await s.bash("cat proj/who"));
    } finally {
      await driver.stop();
    }
    for (const text of said) expect([text, /\bcomputers?\b/i.test(text.replace(/computer_offline/g, ""))]).toEqual([text, false]);
  }, 60_000);
});

describe("kind", () => {
  test("an engine with no installed app lists as headless; one whose home records an installed app is a desktop", () => {
    const home = realpathSync.native(mkdtempSync(join(tmpdir(), "env-kind-")));
    expect(installedAppsKind(home)).toBe("headless");
    const bundle = join(home, "MOSS Code.app");
    mkdirSync(bundle);
    mkdirSync(join(home, "apps"));
    writeFileSync(join(home, "apps", "code.json"), JSON.stringify({ record: 1, program: "code", bundlePath: bundle, release: "0.1.0", carries: { engine: true, host: true }, seenAt: 1 }));
    expect(installedAppsKind(home)).toBe("desktop");
  });

  test("a MOSS window connecting to an engine with no app record makes it a desktop, and the others list it so", async () => {
    if (process.platform === "win32") return;
    const { alpha, beta } = await threeComputers();
    expect(alpha.node.peers.directory().get("Beta")?.kind).toBe("headless");
    beta.node.appConnected();
    expect(beta.node.registry.self().kind).toBe("desktop");
    await until(() => alpha.node.peers.directory().get("Beta")?.kind === "desktop", 5000, "Beta a desktop on Alpha");
  }, 60_000);

  test("an older peer that says no kind lists as unknown; one that says its kind lists so, and a window connecting makes it a desktop", async () => {
    const clock = { now: () => Date.now() };
    const net = new FakeLinkNetwork();
    const a = await FakeDeviceRegistry.create({ clock, name: "Alpha", computer: "Alpha", os: hostOs() });
    const b = await FakeDeviceRegistry.create({ clock, name: "Beta", computer: "Beta", os: hostOs() });
    const g = await FakeDeviceRegistry.create({ clock, name: "Gamma", computer: "Gamma", os: hostOs() });
    const lists = { Alpha: new ClusterDevices(a.registry), Beta: new ClusterDevices(b.registry), Gamma: new ClusterDevices(g.registry) };
    const all = { Alpha: a, Beta: b, Gamma: g };
    for (const [me, list] of Object.entries(lists)) {
      for (const [other, x] of Object.entries(all)) if (other !== me) await list.add({ id: x.device.id, name: other, kind: "desktop", runsCore: true, computer: other, publicKey: x.device.publicKey }, { via: "terminal" });
    }
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "env-kind-peers-")));
    for (const x of Object.values(all)) net.endpoint(x.device.id);
    // Beta is an older engine: its own entry carries no kind, so its hello says none. Gamma says it is headless.
    const peersOf = (name: "Alpha" | "Beta" | "Gamma", kind?: "desktop" | "headless") => {
      const registry = new CoreComputerRegistry({ clock, self: { name, device: all[name].device.id, os: hostOs(), hasDisplay: true, agents: [], ...(kind === undefined ? {} : { kind }) } });
      const peers = new ComputerPeers({ registry, transport: net.endpoint(all[name].device.id), roots: () => ({ home: join(root, name), os: hostOs() }), devices: lists[name] });
      offs.push(() => peers.close());
      return { registry, peers };
    };
    const alpha = peersOf("Alpha", "headless");
    peersOf("Beta");
    const gamma = peersOf("Gamma", "headless");
    await net.endpoint(a.device.id).connect(b.device.id);
    await net.endpoint(a.device.id).connect(g.device.id);
    const dir = alpha.peers.directory();
    await until(() => dir.get("Beta")?.home !== undefined && dir.get("Gamma")?.home !== undefined, 3000, "both hellos on Alpha");
    const router = new TreeRouter({ directory: dir, resolve: () => { throw new Error("no tree"); }, names: () => alpha.registry.list().map((c) => c.name) }, { kind: "session", sessionId: "s", sessionKind: "bot", bot: "luna" }, { shell: "attached" });
    const list = computerTools({ router, directory: dir, names: () => alpha.registry.list().map((c) => c.name), transfer: async () => ({ text: "", isError: false }) }).find((t) => t.name === "list_environments")!;
    const kinds = async () => Object.fromEntries(((await list.run({})).fields!.environments as EnvironmentEntry[]).map((e) => [e.name, e.kind]));
    expect(await kinds()).toEqual({ Alpha: "headless", Beta: "unknown", Gamma: "headless" });
    // A MOSS window connects on Gamma: it is a desktop, and its hello says so.
    gamma.registry.updateSelf({ kind: "desktop" });
    await until(() => dir.get("Gamma")?.kind === "desktop", 3000, "Gamma a desktop on Alpha");
    expect(await kinds()).toEqual({ Alpha: "headless", Beta: "unknown", Gamma: "desktop" });
  });
});

describe("a Windows environment's shell, in what the agent reads", () => {
  const winDir = {
    self: () => "Alpha",
    get: (name: string): TreeComputer | undefined =>
      name === "Alpha"
        ? { name: "Alpha", aliases: [], online: true, level: "automatic", os: "macos", device: "aaaaaaa1-alpha", kind: "desktop" }
        : name === "Beta"
          ? { name: "Beta", aliases: [], online: true, level: "automatic", os: "windows", device: "bbbbbbb2-beta", kind: "desktop", home: "C:\\Users\\beta" }
          : undefined,
  };

  test("its description says commands run in Windows PowerShell, Git Bash only by name, and the path shape", () => {
    const listed = environmentsOf({ directory: winDir, names: () => ["Alpha", "Beta"] });
    const beta = listed.find((e) => e.entry.name === "Beta")!.entry;
    expect(beta.os).toBe("windows");
    expect(beta.description).toContain("commands run in Windows PowerShell");
    expect(beta.description).toContain('shell "bash" runs Git Bash where it is installed');
    expect(beta.description).toContain("C:\\…");
    const alpha = listed.find((e) => e.entry.name === "Alpha")!.entry;
    expect(alpha.description).not.toContain("PowerShell");
    expect(alpha.description).not.toContain("Git Bash");
  });

  test("the attach answer for a Windows environment says the same", async () => {
    const attached: string[] = [];
    const router = { attachedTo: "Alpha", attach: (name: string) => { attached.push(name); } } as unknown as TreeRouter;
    const tools = computerTools({ router, directory: winDir, names: () => ["Alpha", "Beta"], transfer: async () => ({ text: "", isError: false }) });
    const r = await tools.find((t) => t.name === "attach_environment")!.run({ environment_id: "bbbbbbb2" }, { signal: sig });
    expect(r.isError).toBe(false);
    expect(attached).toEqual(["Beta"]);
    // Before its first command the agent knows: PowerShell 5.1 (no &&), bash only by name, Windows paths.
    expect(r.text).toContain(WINDOWS_SHELL_ATTACHED);
    expect(WINDOWS_SHELL_ATTACHED).toContain("commands run in Windows PowerShell 5.1");
    expect(WINDOWS_SHELL_ATTACHED).toContain('pass shell: "bash" to run one in Git Bash');
    expect(r.text).toContain("C:\\…");
  });

  test("an attached command on a Windows environment with no shell named runs in PowerShell; a named one as named; by folder, or on a Mac or Linux environment, none is sent", () => {
    expect(callShell(undefined, true, "windows")).toBe("powershell");
    expect(callShell("bash", true, "windows")).toBe("bash");
    expect(callShell("powershell", true, "windows")).toBe("powershell");
    expect(callShell(undefined, false, "windows")).toBeUndefined();
    expect(callShell(undefined, true, "macos")).toBeUndefined();
    expect(callShell(undefined, true, "linux")).toBeUndefined();
    expect(callShell(undefined, true, undefined)).toBeUndefined();
    expect(callShell("powershell", true, "linux")).toBe("powershell");
    expect(callShell("zsh", true, "windows")).toBe("powershell");
  });

  test("a Bash call's `shell` choice reaches the executor only after attachment", async () => {
    if (process.platform === "win32") return;
    const seen: unknown[] = [];
    cluster = new Cluster();
    const alpha = await cluster.add("Alpha");
    const beta = await cluster.add("Beta", {
      executor: (name) => name !== "Beta" ? undefined : {
        run: async (tool, input, ctx) => { seen.push(input); return shellExecutor.run(tool, input, ctx); },
      },
    });
    alpha.bots.push("luna");
    await cluster.join();
    for (const c of [alpha, beta]) await c.node.registry.setLevel(c.name, "automatic", { via: "terminal" });
    await until(() => alpha.node.registry.get("Beta")?.level === "automatic", 5000, "Beta's level on Alpha");
    mkdirSync(join(beta.home, "proj"), { recursive: true });
    writeFileSync(join(beta.home, "proj", "who"), "Beta\n");
    const driver = driverOn(alpha);
    try {
      const call = { name: "Bash", input: { command: "cat proj/who", shell: "powershell" }, environment_id: idOf(beta) };
      expect(await driver.dispatchRoutedCall({ ...call, callId: "shell-1" }, sig)).toEqual({ kind: "denied", reason: "That is on Beta. Call attach_environment with Beta first." });
      expect(seen).toEqual([]);
      expect((await session(driver).tool("attach_environment", { environment_id: idOf(beta) })).isError).toBe(false);
      const out = await driver.dispatchRoutedCall({ ...call, callId: "shell-2" }, sig);
      expect(out.kind).toBe("answered");
      expect(seen).toEqual([expect.objectContaining({ command: "cat proj/who", shell: "powershell" })]);
    } finally {
      await driver.stop();
    }
  }, 60_000);
});
