// A harness session's `transfer_files` from THIS computer's disk is judged as the same session's own Read of that path: the daemon gives the
// agent manager the bots' `botPathsJudge` (its `agentReach.judgeHere`, wired late as the rest of the agents' plugin reach is), built here over
// the agent's own check context, with this computer's fence, the level and the person's key files. An ordinary file goes through to Beta; a
// secret place is refused with its reason and nothing reaches Beta; with no judge at all, or before the approvals run, it is refused, never
// let through unjudged. Three computers of the tree tests' cluster, the real manager, the real door.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TurnOrigin } from "@waifucave/moss-protocol";
import { botPathsJudge } from "../../approvals/bot-check";
import type { BotSessionContext } from "../../bots/service";
import { MossFence } from "../../fence/fence";
import { secretPlaceOf, secretReadRefusal } from "../../fence/secret-reads";
import { hostOs } from "../../tree/names";
import { Cluster, until, type TestComputer } from "../../../test/tree/cluster-support";
import { agentRouting } from "../moss-code/routing";
import { lateAgentPlugins } from "../plugin-reach";
import { World } from "./world";

let cluster: Cluster | undefined;
let world: World | undefined;
afterEach(async () => { cluster?.close(); cluster = undefined; await world?.close(); world = undefined; });

async function computers() {
  cluster = new Cluster();
  const studio = await cluster.add("Studio");
  const beta = await cluster.add("Beta");
  await cluster.join();
  for (const c of [studio, beta]) await c.node.registry.setLevel(c.name, "automatic", { via: "terminal" });
  await until(() => studio.node.registry.get("Beta")?.level === "automatic", 5000, "Beta's level on Studio");
  for (const c of [studio, beta]) mkdirSync(join(c.home, "proj"), { recursive: true });
  writeFileSync(join(studio.home, "proj", "note.txt"), "an ordinary file\n");
  mkdirSync(join(studio.home, ".aws"), { recursive: true });
  writeFileSync(join(studio.home, ".aws", "credentials"), "[default]\naws_secret_access_key = DUMMY-NOT-A-KEY\n");
  return { studio, beta };
}

function treeOf(a: TestComputer) {
  const n = a.node;
  return {
    directory: n.peers.directory(), resolve: (p: string, as: Parameters<typeof n.tree.resolve>[1]) => n.tree.resolve(p, as), names: () => n.registry.list().map((c) => c.name),
    tools: {
      run: (tool: string, input: unknown, rc: Parameters<typeof n.tools.run>[2]) => n.tools.run(tool, input, rc),
      transferFiles: (i: Parameters<typeof n.tools.transferFiles>[0], c: Parameters<typeof n.tools.transferFiles>[1]) => n.tools.transferFiles(i, c),
      checkFolder: (f: string, c: Parameters<typeof n.tools.checkFolder>[1]) => n.tools.checkFolder(f, c),
    },
    deviceOf: (name: string) => n.registry.get(name)?.device, nameOfDevice: (device: string) => n.registry.byDevice(device)?.name,
  };
}

async function started(judged: boolean) {
  const { studio, beta } = await computers();
  const fence = new MossFence({ os: hostOs(), home: studio.home, mossHome: join(studio.home, ".moss"), temp: join(studio.home, "tmp") });
  mkdirSync(join(studio.home, ".moss"), { recursive: true });
  mkdirSync(join(studio.home, "tmp"), { recursive: true });
  // As the daemon builds it (daemon.ts `agentReach.judgeHere`), through the late wrapper the manager is given.
  const broker = { request: async () => ({ allowed: true as const, by: "level" as const }) };
  const late = lateAgentPlugins(() => (judged ? ({ judgeHere: (ctx: BotSessionContext, origin: () => TurnOrigin | undefined, signal?: AbortSignal) => botPathsJudge(broker, { fence, home: studio.home, mossHome: join(studio.home, ".moss"), levelOf: () => "automatic", localComputer: "Studio" })(ctx, origin, signal) } as never) : undefined));
  world = new World({
    durableHost: true, shellMode: () => "attached",
    // The agent says one word, then holds its turn open until the world is closed at the end of the row (`afterEach` stops the session, which wakes the wait): no
    // timing in it. A session whose turn has ended answers "Not run: this agent's session has ended" to the bridge, and a turn with no word is stopped as never begun.
    script: [[{ say: "ready" }, { wait: true }]],
    group: { routing: agentRouting({ tree: treeOf(studio), home: join(studio.home, ".moss"), os: hostOs() }) },
    ...(judged ? { judgeHere: late.judgeHere } : {}),
  });
  const r = await world.delegate();
  const h = world.manager.bridgeHandlers();
  const call = async (tool: string, input: Record<string, unknown>) => (await h.call(r.sessionId, { callId: `c-${Math.random()}`, tool, input })) as { content: { text?: string }[]; isError: boolean };
  return { studio, beta, call, textOf: (x: { content: { text?: string }[] }) => x.content.map((c) => c.text ?? "").join("\n") };
}

describe("a harness's transfer from this environment's disk is judged as its own Read of that path", () => {
  test("an ordinary file here goes to Beta; a secret place here is refused with its reason and nothing reaches Beta", async () => {
    const t = await started(true);
    await t.call("attach_environment", { environment_id: "Beta" });
    const ok = await t.call("transfer_files", { from: "home/Studio/proj/note.txt", to: "home/Beta/proj/note.txt" });
    expect([ok.isError, t.textOf(ok)]).toEqual([false, expect.any(String)]);
    expect(existsSync(join(t.beta.home, "proj", "note.txt"))).toBe(true);
    const secret = await t.call("transfer_files", { from: "home/Studio/.aws/credentials", to: "home/Beta/proj/credentials" });
    expect(secret.isError).toBe(true);
    // The bots' own refusal of a secret place, as the product words it (`secretReadRefusal`, for a Read of that path): named place, no card, no copy.
    const credentials = join(t.studio.home, ".aws", "credentials");
    const cls = secretPlaceOf(credentials, { userHome: t.studio.home, os: hostOs(), cwd: t.studio.home });
    expect(cls).toBeDefined();
    expect(t.textOf(secret)).toContain(secretReadRefusal("Read", credentials, cls!));
    expect(t.textOf(secret)).toContain(`Read was not run: ${credentials} is in a place that holds ${cls}, which bots never read or change on this computer.`);
    expect(existsSync(join(t.beta.home, "proj", "credentials"))).toBe(false);
  }, 60_000);

  test("no judge given: a transfer that reads this disk is refused (the door's guard), whatever the path", async () => {
    const t = await started(false);
    await t.call("attach_environment", { environment_id: "Beta" });
    const r = await t.call("transfer_files", { from: "home/Studio/proj/note.txt", to: "home/Beta/proj/note.txt" });
    expect(r.isError).toBe(true);
    expect(existsSync(join(t.beta.home, "proj", "note.txt"))).toBe(false);
  }, 60_000);

  test("before the approvals run (the late wrapper with nothing behind it) the judgement refuses, never allows", async () => {
    const late = lateAgentPlugins(() => undefined);
    const ctx = { sessionId: "s", computer: "Studio" } as never;
    await expect(late.judgeHere(ctx, () => undefined)({ effect: "read", paths: ["/x"], command: "cp", top: true })).rejects.toThrow(/approvals aren't running/);
  });
});
