// A bot's memory in the tree (the owner's ruling for J-M3): `home/memory/` beside the computers, that bot's
// `<MOSS home>/bots/<bot>/memory/` on every computer that runs the core, kept in sync by lane H. Only that bot's own
// sessions reach it as `home/memory`; it never goes over the link; a write lands here even while another computer is
// off, and lane H's sync is told of every change. For anyone else `home/memory` is no folder (not found), and the
// memory's real path is fenced (`bot-memory`, as lane B's fence says it) for every caller that isn't a bot. Another
// bot's reach is the fence's to judge (the owner's ruling of November 9 and its amendment: every bot reads and writes
// every bot's memory; lane C's `homeAllows`): here it gets exactly the fence's verdict, and `bot-reads.test.ts` pins
// that the tree adds no deny of its own.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { fenceContextFor } from "../../src/contracts/fence";
import { LocalHolder } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";
import { computerNameProblem } from "../../src/computers/registry";
import { Cluster, type TestComputer } from "./cluster-support";
import { JUDGED } from "./here-support";

const ALPHA = { kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "alpha" } as const;
const ALPHA_SIDE = { kind: "session", sessionId: "s_alpha2", sessionKind: "side-thread", bot: "alpha" } as const;
const LUNA = { kind: "session", sessionId: "s_luna", sessionKind: "bot", bot: "luna" } as const;
const CODING = { kind: "session", sessionId: "s_code", sessionKind: "coding" } as const;
const AGENT = { kind: "session", sessionId: "s_agent", sessionKind: "agent", bot: "alpha" } as const;
const PLUGIN = { kind: "plugin", pluginId: "moss/fish-audio" } as const;
const USER = { kind: "user", client: "app" } as const;
const utf8 = (text: string) => ({ encoding: "utf8" as const, text });
const code = async (p: Promise<unknown>) => ((await p.then(() => undefined, (e: unknown) => e)) as { code?: string } | undefined)?.code ?? "ok";

/** What an op on `real` (inside a bot's memory) gives `as` through the tree: a bot's is the fence's verdict (C's
 *  `homeAllows`); anyone else's is fenced. */
function verdict(c: TestComputer, as: Caller, real: string, op: "read" | "write" | "delete" = "read"): "ok" | "fenced" {
  const bot = as.kind === "session" && (as.sessionKind === "bot" || as.sessionKind === "side-thread") && as.bot !== undefined;
  if (!bot) return "fenced";
  return c.fence.check({ op, path: realOrNearest(real) }, fenceContextFor(as)).allowed ? "ok" : "fenced";
}
const readVerdict = (c: TestComputer, as: Caller, real: string) => verdict(c, as, real);
/** The real path, or its folder's real path and its name when it doesn't exist yet. */
function realOrNearest(p: string): string {
  return existsSync(p) ? realpathSync(p) : join(realpathSync(dirname(p)), basename(p));
}

let cluster: Cluster;
afterEach(() => cluster?.close());

async function two() {
  cluster = new Cluster();
  const changed: string[] = [];
  const opts = { memoryChanged: (name: string) => (bot: string, rel: string) => { changed.push(`${name} ${bot} ${rel}`); } };
  const studio = await cluster.add("Studio", opts);
  const laptop = await cluster.add("Laptop1", opts);
  studio.bots.push("alpha", "luna");
  for (const c of [studio, laptop]) await c.node.registry.setLevel(c.name, "automatic", { via: "terminal" });
  await cluster.join();
  return { studio, laptop, changed };
}

describe("home/memory", () => {
  test("a bot's own sessions read and write its memory, on this environment, with their normal tools", async () => {
    const { studio, changed } = await two();
    const t = studio.node.tree;
    await t.write("home/memory/MEMORY.md", utf8("# Alpha\n"), { as: ALPHA, here: JUDGED });
    expect(readFileSync(join(studio.mossHome, "bots", "alpha", "memory", "MEMORY.md"), "utf8")).toBe("# Alpha\n");
    expect(await t.read("home/memory/MEMORY.md", { as: ALPHA_SIDE, here: JUDGED })).toEqual(utf8("# Alpha\n"));
    expect((await t.list("home/memory", { as: ALPHA, here: JUDGED })).map((s) => s.path)).toEqual(["home/memory/MEMORY.md"]);
    expect(t.computersFor(["home/memory/MEMORY.md"])).toEqual(["Studio"]);
    // The tools: Write, Read and Bash with the memory as the working folder.
    const ctx = { session: "s_alpha", sessionKind: "bot" as const, bot: "alpha", callId: "c1", cwd: "home/memory", here: JUDGED };
    expect((await studio.node.tools.run("Write", { file_path: "notes/today.md", content: "tea\n" }, ctx)).isError).toBe(false);
    expect((await studio.node.tools.run("Read", { file_path: "notes/today.md" }, ctx)).output).toBe("     1\ttea");
    // Lane XC's C: a command in this computer's folders runs in the session's own shell, never through the tree.
    const bash = await studio.node.tools.run("Bash", { command: process.platform === "win32" ? "type MEMORY.md" : "cat MEMORY.md" }, { ...ctx, callId: "c2" });
    expect([bash.isError, JSON.stringify(bash.output).includes("runs in the session's own shell")]).toEqual([true, true]);
    await t.move("home/memory/notes/today.md", "home/memory/notes/yesterday.md", { as: ALPHA, here: JUDGED });
    await t.remove("home/memory/notes/yesterday.md", { as: ALPHA, here: JUDGED });
    // Lane H's sync was told of each change, by the path in the memory folder.
    expect(changed).toEqual(expect.arrayContaining([
      "Studio alpha MEMORY.md", "Studio alpha notes/today.md", "Studio alpha notes/yesterday.md",
    ]));
    expect(changed.every((c) => c.startsWith("Studio alpha "))).toBe(true);
  });

  test("only bots reach it (another bot as the fence says): not coding sessions, agents, plugins or another environment, by any path", async () => {
    const { studio, laptop } = await two();
    const t = studio.node.tree;
    await t.write("home/memory/secret.md", utf8("alpha's"), { as: ALPHA, here: JUDGED });
    // Another bot's `home/memory` is its own.
    await t.write("home/memory/secret.md", utf8("luna's"), { as: LUNA, here: JUDGED });
    expect(await t.read("home/memory/secret.md", { as: ALPHA, here: JUDGED })).toEqual(utf8("alpha's"));
    expect(readFileSync(join(studio.mossHome, "bots", "luna", "memory", "secret.md"), "utf8")).toBe("luna's");
    // For a coding session, an agent, a plugin or the user, `home/memory` is no folder at all.
    for (const as of [CODING, AGENT, PLUGIN, USER]) {
      expect(await code(t.read("home/memory/secret.md", { as, here: JUDGED }))).toBe("not_found");
      expect(await code(t.write("home/memory/x.md", utf8("x"), { as, here: JUDGED }))).toBe("not_found");
    }
    // Nor by alpha's folder, or the home folder's own path to it, for anyone but a bot; another bot, as the fence says.
    const secret = join(studio.mossHome, "bots", "alpha", "memory", "secret.md");
    for (const as of [LUNA, CODING, AGENT]) {
      expect(await code(t.read("bots/alpha/memory/secret.md", { as, here: JUDGED }))).toBe(readVerdict(studio, as, secret));
      const planted = join(studio.mossHome, "bots", "alpha", "memory", `from-${as.sessionId}.md`);
      expect(await code(t.write(`bots/alpha/memory/from-${as.sessionId}.md`, utf8("x"), { as, here: JUDGED }))).toBe(verdict(studio, as, planted, "write"));
      expect(await code(t.read("home/Studio/.moss/bots/alpha/memory/secret.md", { as, here: JUDGED }))).toBe(readVerdict(studio, as, secret));
    }
    // The MOSS home is default-deny (#234): another bot's whole folder is out of reach, not just its memory.
    for (const as of [CODING, AGENT]) {
      expect(await code(t.list("bots/alpha", { as, here: JUDGED }))).toBe("fenced");
      expect(await code(t.glob("**/*", { as, here: JUDGED, cwd: "bots/alpha" }))).toBe("fenced");
      expect(await code(t.grep("alpha", { as, here: JUDGED, path: "bots/alpha" }))).toBe("fenced");
    }
    // The memory folder itself is never removed, whoever asks (the fence's own `bot-memory` rule).
    expect(await code(t.remove("bots/alpha/memory", { as: LUNA, here: JUDGED, recursive: true }))).toBe(verdict(studio, LUNA, join(studio.mossHome, "bots", "alpha", "memory"), "delete"));
    // The real path is no way around it for any model-driven caller (the user's own coding sessions included): only the
    // user's own surfaces and the core reach it there.
    for (const as of [CODING, AGENT, LUNA, PLUGIN] as Caller[]) {
      const real = "home/Studio/.moss/bots/alpha/memory";
      const reads = readVerdict(studio, as, secret);
      expect(await code(t.read(`${real}/secret.md`, { as, here: JUDGED }))).toBe(reads);
      expect(await code(t.stat(`${real}/secret.md`, { as, here: JUDGED }))).toBe(reads);
      if (reads === "fenced") expect(await code(t.list(real, { as, here: JUDGED }))).toBe("fenced");
      expect(await code(t.write(`${real}/planted.md`, utf8("x"), { as, here: JUDGED }))).toBe(verdict(studio, as, join(studio.mossHome, "bots", "alpha", "memory", "planted.md"), "write"));
      const ctx = { session: "s_x", sessionKind: "coding" as const, callId: `c-${as.kind}`, cwd: "home/Studio", here: JUDGED };
      expect((await studio.node.tools.run("Read", { file_path: ".moss/bots/alpha/memory/secret.md" }, ctx)).isError).toBe(true);
      if (reads === "fenced") expect(await t.glob("**/*", { as, here: JUDGED, cwd: "home/Studio" })).not.toContain(`${real}/secret.md`);
    }
    expect(existsSync(join(studio.mossHome, "bots", "alpha", "memory", "planted.md"))).toBe(verdict(studio, LUNA, join(studio.mossHome, "bots", "alpha", "memory", "planted.md"), "write") === "ok");
    // The bot itself, from another computer: memory never goes over the link.
    expect(await code(laptop.node.tree.read("bots/alpha/memory/secret.md", { as: ALPHA, here: JUDGED }))).toBe("fenced");
    // The user on this computer still has their own files.
    expect(await t.read("home/Studio/.moss/bots/alpha/memory/secret.md", { as: USER, here: JUDGED })).toEqual(utf8("alpha's"));
    expect(readFileSync(join(studio.mossHome, "bots", "alpha", "memory", "secret.md"), "utf8")).toBe("alpha's");
  });

  test("each environment keeps its own copy: a write lands while the other environment is off, and the sync is told", async () => {
    const { studio, laptop, changed } = await two();
    cluster.net.partition(studio.device);
    expect(laptop.node.registry.get("Studio")!.state).toBe("offline");
    await laptop.node.tree.write("home/memory/MEMORY.md", utf8("# From Laptop1\n"), { as: ALPHA, here: JUDGED });
    expect(readFileSync(join(laptop.mossHome, "bots", "alpha", "memory", "MEMORY.md"), "utf8")).toBe("# From Laptop1\n");
    expect(existsSync(join(studio.mossHome, "bots", "alpha", "memory", "MEMORY.md"))).toBe(false);
    expect(changed).toContain("Laptop1 alpha MEMORY.md");
  });

  test("files leave memory for another environment only by Read and Write; they come in from one by copy", async () => {
    const { studio, laptop } = await two();
    const t = studio.node.tree;
    await t.write("home/memory/a.md", utf8("a"), { as: ALPHA, here: JUDGED });
    expect(await code(t.copy("home/memory/a.md", "home/Laptop1/a.md", { as: ALPHA, here: JUDGED }))).toBe("invalid");
    mkdirSync(laptop.home, { recursive: true });
    writeFileSync(join(laptop.home, "b.md"), "b");
    await t.copy("home/Laptop1/b.md", "home/memory/b.md", { as: ALPHA, here: JUDGED });
    expect(readFileSync(join(studio.mossHome, "bots", "alpha", "memory", "b.md"), "utf8")).toBe("b");
    await t.copy("home/memory/a.md", "home/Studio/a.md", { as: ALPHA, here: JUDGED });
    expect(readFileSync(join(studio.home, "a.md"), "utf8")).toBe("a");
  });

  test("the check goes by the folder's name, not the bot list: a bot not made yet, synced early, or removed", async () => {
    const { studio } = await two();
    const t = studio.node.tree;
    // `ghost` isn't in this computer's list (not made yet, synced before the list caught up, or removed and left
    // behind): its memory folder is still only ghost's.
    const dir = join(studio.mossHome, "bots", "ghost", "memory");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "MEMORY.md"), "ghost's");
    const GHOST = { kind: "session", sessionId: "s_ghost", sessionKind: "bot", bot: "ghost" } as const;
    const real = "home/Studio/.moss/bots/ghost/memory";
    // A write lands in a file of its own (a bot may write another bot's memory, as the fence says), so ghost's
    // MEMORY.md stays as it was.
    const callers = [ALPHA, LUNA, CODING, AGENT, PLUGIN] as Caller[];
    for (const [i, as] of callers.entries()) {
      const reads = readVerdict(studio, as, join(dir, "MEMORY.md"));
      expect(await code(t.read(`${real}/MEMORY.md`, { as, here: JUDGED }))).toBe(reads);
      expect(await code(t.write(`${real}/from-${i}.md`, utf8("x"), { as, here: JUDGED }))).toBe(verdict(studio, as, join(dir, `from-${i}.md`), "write"));
      expect(await code(t.remove("home/Studio/.moss/bots/ghost", { as, here: JUDGED, recursive: true }))).not.toBe("ok");
      if (reads === "fenced") expect(await t.glob("**/*", { as, here: JUDGED, cwd: "home/Studio" })).not.toContain(`${real}/MEMORY.md`);
    }
    // Only a valid bot id reaches a memory folder (#197's check 5, kept by #234): `GHOST` isn't one, so it doesn't land
    // on ghost's folder on a folding disk; and a valid id that doesn't fold equal, however close, doesn't either.
    const GHOST_UPPER = { kind: "session", sessionId: "s_GHOST", sessionKind: "bot", bot: "GHOST" } as const;
    const GHOSTS = { kind: "session", sessionId: "s_ghosts", sessionKind: "bot", bot: "ghosts" } as const;
    expect(await code(t.read(`${real}/MEMORY.md`, { as: GHOST_UPPER, here: JUDGED }))).toBe(readVerdict(studio, GHOST_UPPER, join(dir, "MEMORY.md")));
    expect(await code(t.read(`${real}/MEMORY.md`, { as: GHOSTS, here: JUDGED }))).toBe(readVerdict(studio, GHOSTS, join(dir, "MEMORY.md")));
    for (const as of [GHOST_UPPER, GHOSTS]) expect(await code(t.write(`${real}/${as.sessionId}.md`, utf8("x"), { as, here: JUDGED }))).toBe(verdict(studio, as, join(dir, `${as.sessionId}.md`), "write"));
    // ghost itself, through its own `home/memory`, and the user's own surfaces at the real path.
    expect(await t.read("home/memory/MEMORY.md", { as: GHOST, here: JUDGED })).toEqual(utf8("ghost's"));
    expect(await t.read(`${real}/MEMORY.md`, { as: USER, here: JUDGED })).toEqual(utf8("ghost's"));
    expect(readFileSync(join(dir, "MEMORY.md"), "utf8")).toBe("ghost's");
  });

  test("no environment can be called memory", () => {
    expect(computerNameProblem("memory")).toContain("home/memory");
    expect(computerNameProblem("Memory")).not.toBeNull();
    expect(computerNameProblem("Memory2")).toBeNull();
  });
});

describe("a MOSS home behind a link (#254's review, should-fix 7)", () => {
  test("the bots' folder made after the first check is still fenced, by the link's path and the real one", async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "lane-j-linked-home-")));
    try {
      const home = join(root, "home");
      const elsewhere = join(root, "disk2", "moss");
      mkdirSync(home, { recursive: true });
      mkdirSync(elsewhere, { recursive: true });
      const mossHome = join(home, ".moss");
      symlinkSync(elsewhere, mossHome, process.platform === "win32" ? "junction" : "dir");
      const h = new LocalHolder({ clock: { now: () => Date.now() }, name: () => "Studio", home, mossHome, botsRoot: join(mossHome, "bots"), os: hostOs() });
      // The first check, while `bots/` isn't there yet.
      await h.write("home/Studio/.moss/notes.md", utf8("x"), { as: CODING, here: JUDGED });
      expect(await code(h.read("home/Studio/.moss/bots/alpha/memory/secret.md", { as: CODING, here: JUDGED }))).toBe("fenced");
      // Then the bot's memory is made.
      mkdirSync(join(elsewhere, "bots", "alpha", "memory"), { recursive: true });
      writeFileSync(join(elsewhere, "bots", "alpha", "memory", "secret.md"), "alpha's");
      for (const as of [CODING, LUNA, AGENT]) {
        // No fence here: another bot's reach is the fence's to judge, so it goes through; nobody else's does.
        expect(await code(h.read("home/Studio/.moss/bots/alpha/memory/secret.md", { as, here: JUDGED }))).toBe(as === LUNA ? "ok" : "fenced");
        if (as !== LUNA) expect(await code(h.write("home/Studio/.moss/bots/alpha/memory/secret.md", utf8("x"), { as, here: JUDGED }))).toBe("fenced");
      }
      expect(await h.read("home/memory/secret.md", { as: ALPHA, here: JUDGED })).toEqual(utf8("alpha's"));
      expect(readFileSync(join(elsewhere, "bots", "alpha", "memory", "secret.md"), "utf8")).toBe("alpha's");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
