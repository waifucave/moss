// The door's open commands and a patch's files against a REAL tree: two nodes on the fake link, the holder's executor a shell that
// keeps its stdin for the call's port and records the cancel it receives.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { NO_HOOKS } from "../../src/runtime-sdk/turn-loop/hooks";
import { TreeDoor, type DoorHost, type DoorTreeDeps } from "../../src/tree/door";
import { TreeRouter } from "../../src/tree/route";
import { createMossExecTools } from "../../src/exec-tools";
import { Cluster, until, type TestComputer } from "../tree/cluster-support";
import { stdinExecutor } from "./stdin-executor";

const posix = process.platform !== "win32";
const test_ = posix ? test : test.skip;

let cluster: Cluster;
afterEach(() => cluster?.close());

async function setup() {
  const seen = { aborted: [] as string[] };
  cluster = new Cluster();
  const studio = await cluster.add("Studio");
  const laptop = await cluster.add("Laptop1", { executor: () => stdinExecutor(seen) });
  for (const n of ["Studio", "Laptop1"]) await cluster.get(n).node.registry.setLevel(n, "automatic", { via: "terminal" });
  await cluster.join();
  mkdirSync(join(laptop.home, "proj"), { recursive: true });
  return { studio, laptop, seen, door: doorOn(studio) };
}

function doorOn(studio: TestComputer) {
  const n = studio.node;
  const caller = { kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "luna" } as const;
  const tree: DoorTreeDeps = {
    directory: n.peers.directory(), resolve: (p, as) => n.tree.resolve(p, as), names: () => n.registry.list().map((c) => c.name),
    tools: {
      run: (tool, input, rc) => n.tools.run(tool, input, rc), input: (s, c, d, e) => n.tools.input(s, c, d, e), files: (c) => n.tools.files(c),
    },
    deviceOf: (name) => n.registry.get(name)?.device, nameOfDevice: (device) => n.registry.byDevice(device)?.name,
    toTreePath: (computer, real) => n.tree.toTreePath(computer, real),
    toDiskPath: (computer, real) => n.tree.toDiskPath(computer, real),
  };
  const router = new TreeRouter(tree, caller, { shell: "attached", attached: "Laptop1" });
  const host: DoorHost = {
    sessionId: "s_alpha", sessionKind: "bot", computer: "Studio", gate: async () => undefined, here: () => undefined, origin: () => undefined, log: () => {},
    hooks: NO_HOOKS, hookSession: { id: "s_alpha", kind: "bot", caller, computer: "Studio" },
  };
  return new TreeDoor(host, router, tree);
}

describe("through the real tree", () => {
  test_("an open command: output as it comes, input, eof, and the holder's end", async () => {
    const { door } = await setup();
    const out: string[] = [];
    const run = await door.startRoutedCall({ name: "Bash", input: { command: "cat" }, callId: "exec-s_alpha-e1-1" }, { onOutput: (c) => out.push(new TextDecoder().decode(c)), signal: new AbortController().signal });
    await run.input("hello\n");
    await until(() => out.join("").includes("hello"), 8000, "the echo");
    await run.input("", true);
    const done = await run.done;
    expect(done).toMatchObject({ kind: "answered", raw: { code: 0 } });
    expect(out.join("")).toBe("hello\n");
  });

  test_("aborting the call sends tool.cancel: the holder's command is cancelled", async () => {
    const { door, seen } = await setup();
    const stop = new AbortController();
    const run = await door.startRoutedCall({ name: "Bash", input: { command: "cat" }, callId: "exec-s_alpha-e1-2" }, { onOutput: () => {}, signal: stop.signal });
    await run.input("x\n");
    stop.abort();
    await run.done;
    // Only a `tool.cancel` that reached the holder aborts its executor's signal for that call.
    await until(() => seen.aborted.includes("exec-s_alpha-e1-2"), 8000, "the holder to see the cancel");
    expect(seen.aborted).toEqual(["exec-s_alpha-e1-2"]);
  });

  test_("MossExecTools over the door: a command and a patch land on the attached environment's disk, and a patch can't reach another environment", async () => {
    const { door, laptop, studio } = await setup();
    writeFileSync(join(laptop.home, "proj", "a.txt"), "one\n");
    const exec = createMossExecTools({ local: () => async () => { throw new Error("nothing runs here"); }, patch: { tempDir: () => studio.home, home: studio.home }, engineStartId: "t1" });
    const session = {
      id: "s_alpha", folder: studio.home,
      attached: {
        computer: "Laptop1", folder: "home/Laptop1/proj",
        run: (call: Parameters<TreeDoor["dispatchRoutedCall"]>[0], signal: AbortSignal) => door.dispatchRoutedCall(call, signal),
        start: (call: Parameters<TreeDoor["startRoutedCall"]>[0], opts: Parameters<TreeDoor["startRoutedCall"]>[1]) => door.startRoutedCall(call, opts),
        files: (callId: string, signal: AbortSignal) => door.patchFiles({ callId, computer: "Laptop1", folder: "home/Laptop1/proj" }, signal),
      },
    };
    const signal = new AbortController().signal;
    const patched = await exec.apply_patch(session, { input: "*** Begin Patch\n*** Update File: a.txt\n-one\n+ONE\n*** Add File: b/new.txt\n+made\n*** End Patch\n" }, signal);
    expect(patched).toEqual({ text: "Success. Updated the following files:\nM a.txt\nA b/new.txt", isError: false });
    expect(readFileSync(join(laptop.home, "proj", "a.txt"), "utf8")).toBe("ONE\n");
    expect(readFileSync(join(laptop.home, "proj", "b", "new.txt"), "utf8")).toBe("made\n");
    const ran = await exec.exec_command(session, { cmd: "cd proj && cat a.txt b/new.txt" }, signal);
    expect(ran.text).toContain("Process exited with code 0");
    expect(ran.text).toContain("ONE\nmade");
    const foreign = await exec.apply_patch(session, { input: `*** Begin Patch\n*** Add File: ../../Studio/x.txt\n+no\n*** End Patch\n` }, signal);
    expect(foreign.isError).toBe(true);
    expect(foreign.text).toContain("this patch is for Laptop1");
    expect(existsSync(join(studio.home, "x.txt"))).toBe(false);
  });

  test_("an absolute path outside the attached environment's home: apply_patch gets the answer Write gets there", async () => {
    const { door, laptop, studio } = await setup();
    const outside = join(dirname(laptop.home), "outside");
    mkdirSync(outside, { recursive: true });
    const exec = createMossExecTools({ local: () => async () => { throw new Error("nothing runs here"); }, patch: { tempDir: () => studio.home, home: studio.home }, engineStartId: "t2" });
    const session = {
      id: "s_alpha", folder: studio.home,
      attached: {
        computer: "Laptop1", folder: "home/Laptop1/proj",
        run: (c: Parameters<TreeDoor["dispatchRoutedCall"]>[0], signal: AbortSignal) => door.dispatchRoutedCall(c, signal),
        start: (c: Parameters<TreeDoor["startRoutedCall"]>[0], opts: Parameters<TreeDoor["startRoutedCall"]>[1]) => door.startRoutedCall(c, opts),
        files: (callId: string, signal: AbortSignal) => door.patchFiles({ callId, computer: "Laptop1", folder: "home/Laptop1/proj" }, signal),
      },
    };
    const signal = new AbortController().signal;
    const written = await door.dispatchRoutedCall({ name: "Write", input: { file_path: join(outside, "w.txt"), content: "same\n" }, callId: "exec-s_alpha-t2-w" }, signal);
    expect(["answered", "denied"]).toContain(written.kind);
    const patched = await exec.apply_patch(session, { input: `*** Begin Patch\n*** Add File: ${join(outside, "p.txt")}\n+same\n*** End Patch\n` }, signal);
    // Both reach that computer's disk at that path, or neither does; and the patch never lands under the folder it started in.
    const writeLanded = existsSync(join(outside, "w.txt"));
    expect(existsSync(join(outside, "p.txt"))).toBe(writeLanded);
    expect(patched.isError).toBe(!writeLanded);
    if (writeLanded) {
      expect(readFileSync(join(outside, "p.txt"), "utf8")).toBe(readFileSync(join(outside, "w.txt"), "utf8"));
      expect(patched.text).toContain("A ");
    }
    expect(patched.text).not.toContain("this patch is for");
    expect(existsSync(join(laptop.home, "proj", outside))).toBe(false);
  });
});
