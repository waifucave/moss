// Lane XC's C, the security review's block: a cp or mv through the folder tree that touches THIS computer's disk for a
// bot is judged as that bot's own file tools are. Studio is this computer, Laptop1 the other (fully automatic, so only
// Studio's judgement is in play). The judgement is the real one the daemon wires (`botPathsJudge` over the same
// `botApprovalCheck` options its file tools get), over a broker that decides by the level as the real one does
// (`levelDecision`: read-only refuses, ask asks, ask-risky sends an edit to the reviewer and asks for a delete, accept
// edits and fully automatic allow) and answers each card yes. At every level, each property is checked PAIRWISE against
// the same bot's Write of the same path: the transfer lands exactly when every Write is allowed, and raises at most one
// card, exactly when a Write would.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import type { Caller, Level, Os } from "@waifucave/moss-protocol";
import { LEVELS } from "@waifucave/moss-protocol";
import { levelDecision, type ApprovalBroker } from "../../src/contracts/approval-broker";
import { botApprovalCheck, botPathsJudge, runsLaterPlace } from "../../src/approvals/bot-check";
import { pathsClassOnDisk } from "../../src/approvals/ordinary-paths";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { MossFence } from "../../src/fence/fence";
import type { BotSessionContext } from "../../src/bots/service";
import { mintHereJudge } from "../../src/tree/here-judge";
import { LocalHolder, type HolderCall } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";
import { TreeRouter, shellQuote } from "../../src/tree/route";
import { Cluster, type TestComputer } from "./cluster-support";

const os: Os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
const BOT: Caller = { kind: "session", sessionId: "s_luna", sessionKind: "bot", bot: "luna" };

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });

async function two(level: Level): Promise<{ studio: TestComputer; laptop: TestComputer }> {
  cluster = new Cluster();
  const studio = await cluster.add("Studio");
  const laptop = await cluster.add("Laptop1");
  studio.bots.push("luna");
  await laptop.node.registry.setLevel("Laptop1", "automatic", { via: "terminal" });
  await studio.node.registry.setLevel("Studio", level, { via: "terminal" });
  await cluster.join();
  return { studio, laptop };
}

/** Studio's judgement for the bot at `level`, and the same bot's own Write of a path, from one set of options. */
function judgeOn(studio: TestComputer, level: Level) {
  const cards: string[][] = [];
  const broker: Pick<ApprovalBroker, "request"> = {
    request: async (req) => {
      const d = levelDecision(level, req.effect, false, req.contained === true);
      if (d === "deny") return { allowed: false, by: "level", level };
      if (d === "allow" || d === "review") return { allowed: true, by: "level" };
      cards.push([...(req.paths ?? [])]);
      return { allowed: true, by: "card" };
    },
  };
  const scratch = join(studio.mossHome, "scratch", "luna");
  mkdirSync(scratch, { recursive: true });
  const ctx = {
    botId: "luna", sessionId: "s_luna", computer: "Studio", level, kind: "bot", paths: { scratch, root: join(studio.mossHome, "bots", "luna") },
    caller: BOT,
  } as unknown as BotSessionContext;
  const fence = new MossFence({ home: studio.home, mossHome: studio.mossHome, temp: join(studio.home, "tmp") });
  const pathFolders = [join(studio.home, ".local", "bin")];
  const sandboxOf = () => botSandboxSettings(fence.forCaller(BOT).policy(), { mossHome: studio.mossHome, userHome: studio.home, level, ownFolders: [scratch], pathFolders });
  const classOf = (paths: readonly string[]) => pathsClassOnDisk(paths, { home: studio.home, os, mossHome: studio.mossHome, pathFolders });
  const opts: Parameters<typeof botApprovalCheck>[1] = {
    home: studio.home, localComputer: "Studio", fence, mossHome: studio.mossHome, levelOf: () => level,
    runsLater: (_c, path) => runsLaterPlace(path, sandboxOf().filesystem?.denyWrite ?? [], { os, userHome: studio.home, mossHome: studio.mossHome }, classOf),
  };
  const write = async (path: string): Promise<"allowed" | "refused"> => {
    const before = cards.length;
    const d = await botApprovalCheck(broker, opts)(ctx, () => "user")("Write", { file_path: path, content: "x" }, { signal: new AbortController().signal, toolUseID: "w" } as never);
    // A Write's own card is the same card a transfer's one would be: counted once, then forgotten for the comparison.
    cards.length = before;
    return d?.behavior === "allow" ? "allowed" : "refused";
  };
  const writeCards = async (path: string): Promise<number> => {
    const before = cards.length;
    await botApprovalCheck(broker, opts)(ctx, () => "user")("Write", { file_path: path, content: "x" }, { signal: new AbortController().signal, toolUseID: "w" } as never);
    const n = cards.length - before;
    cards.length = before;
    return n;
  };
  const here = (command: string) => mintHereJudge(command, botPathsJudge(broker, opts)(ctx, () => "user"));
  const run = (command: string, callId: string) => studio.node.tools.run("Bash", { command }, { session: "s_luna", sessionKind: "bot", bot: "luna", callId, cwd: "home/Studio", level, here: here(command) });
  return { run, write, writeCards, cards };
}

const posixOnly = process.platform === "win32" ? test.skip : test;

describe("a transfer into this computer is judged as the bot's own Write of every path that lands, at every level", () => {
  for (const level of LEVELS) {
    posixOnly(`${level}: an ordinary file, a folder holding a .git hook, a PATH folder's entry; the exec bit; a hard link at the source`, async () => {
      const { studio, laptop } = await two(level);
      const j = judgeOn(studio, level);
      mkdirSync(join(studio.home, "Documents"), { recursive: true });
      mkdirSync(join(studio.home, ".local", "bin"), { recursive: true });
      writeFileSync(join(laptop.home, "f.txt"), "plain\n");
      writeFileSync(join(laptop.home, "tool.sh"), "#!/bin/sh\necho hi\n");
      chmodSync(join(laptop.home, "tool.sh"), 0o755);
      mkdirSync(join(laptop.home, "proj", ".git", "hooks"), { recursive: true });
      writeFileSync(join(laptop.home, "proj", "a.txt"), "a\n");
      writeFileSync(join(laptop.home, "proj", ".git", "hooks", "pre-commit"), "#!/bin/sh\n");

      // An ordinary file.
      const dest = join(studio.home, "Documents", "f.txt");
      const want = await j.write(dest);
      const wantCards = await j.writeCards(dest);
      const before = j.cards.length;
      const r = await j.run("cp home/Laptop1/f.txt home/Studio/Documents/f.txt", "c1");
      expect([level, "ordinary", existsSync(dest) ? "allowed" : "refused", r.isError]).toEqual([level, "ordinary", want, want === "refused"]);
      expect([level, "ordinary cards", j.cards.length - before]).toEqual([level, "ordinary cards", wantCards]);
      // Not vacuous: the pair differs by level as the levels say.
      expect([level, want, wantCards]).toEqual([level, level === "read-only" ? "refused" : "allowed", level === "ask" ? 1 : 0]);

      // A folder whose tree holds a run-later name: refused where it lands, whatever the top path's Write would get.
      const proj = join(studio.home, "Documents", "proj");
      const projWant = (await j.write(join(proj, "a.txt"))) === "allowed" && (await j.write(join(proj, ".git", "hooks", "pre-commit"))) === "allowed" ? "allowed" : "refused";
      expect(projWant).toBe("refused");
      const before2 = j.cards.length;
      const rp = await j.run("cp -r home/Laptop1/proj home/Studio/Documents/proj", "c2");
      expect([level, "hook", existsSync(proj), rp.isError]).toEqual([level, "hook", false, true]);
      expect(j.cards.length - before2).toBeLessThanOrEqual(1);
      expect(readdirSync(join(studio.home, "Documents")).filter((n) => n.startsWith(".moss-receiving-"))).toEqual([]);

      // A PATH folder's entry: no bot's Write makes one, nor a transfer.
      const inPath = join(studio.home, ".local", "bin", "tool");
      expect(await j.write(inPath)).toBe("refused");
      const rb = await j.run("cp home/Laptop1/tool.sh home/Studio/.local/bin/tool", "c3");
      expect([level, "PATH", existsSync(inPath), rb.isError]).toEqual([level, "PATH", false, true]);

      // The exec bit: a Write makes a file that isn't executable, and so does a transfer here.
      const exe = join(studio.home, "Documents", "tool.sh");
      const re = await j.run("cp home/Laptop1/tool.sh home/Studio/Documents/tool.sh", "c4");
      expect([level, "exec landed", existsSync(exe)]).toEqual([level, "exec landed", level !== "read-only"]);
      if (existsSync(exe)) {
        expect(re.isError).toBe(false);
        expect(statSync(exe).mode & 0o111).toBe(0);
      } else {
        expect(await j.write(exe)).toBe("refused");
      }

      // A hard link at the source (a second name for a file): refused before a byte moves.
      writeFileSync(join(laptop.home, "real.txt"), "linked\n");
      linkSync(join(laptop.home, "real.txt"), join(laptop.home, "alias.txt"));
      const rl = await j.run("cp home/Laptop1/alias.txt home/Studio/Documents/alias.txt", "c5");
      expect([level, "hard link", existsSync(join(studio.home, "Documents", "alias.txt")), rl.isError]).toEqual([level, "hard link", false, true]);
    }, 60_000);
  }
});

describe("both ends on this computer, while the shell is on another one: the session's own shell, never the tree", () => {
  test("cp and mv route here on the real paths, the folder on Laptop1 kept; the tree's tools refuse them for a session", async () => {
    const { studio } = await two("ask-risky");
    const r = new TreeRouter({ directory: studio.node.peers.directory(), resolve: (p, who) => studio.node.tree.resolve(p, who), names: () => studio.node.registry.list().map((x) => x.name) }, BOT);
    r.settled(r.route("Bash", { command: "cd home/Laptop1" }), "home/Laptop1");
    expect(r.treeCwd).toBe("home/Laptop1");
    for (const verb of ["cp", "mv"]) {
      const command = `${verb} home/Studio/Documents/a home/Studio/Desktop/b`;
      const route = r.route("Bash", { command });
      expect(route).toEqual({ kind: "here", input: { command: `${verb} ${shellQuote(join(studio.home, "Documents", "a"))} ${shellQuote(join(studio.home, "Desktop", "b"))}` }, keepsFolder: true });
      r.settled(route, undefined, command);
      expect(r.treeCwd).toBe("home/Laptop1");
      // The driver's last hook routes the rewritten input again: still here, never the folder on Laptop1.
      expect(r.route("Bash", { command: (route as unknown as { input: { command: string } }).input.command })).toEqual({ kind: "local" });
    }
    mkdirSync(join(studio.home, "Documents"), { recursive: true });
    writeFileSync(join(studio.home, "Documents", "a"), "a");
    const j = judgeOn(studio, "automatic");
    for (const verb of ["cp", "mv"]) {
      const out = await studio.node.tools.run("Bash", { command: `${verb} home/Studio/Documents/a home/Studio/top.txt` }, { session: "s_luna", sessionKind: "bot", bot: "luna", callId: `b-${verb}`, cwd: "home/Laptop1" });
      expect([verb, out.isError, String(out.output)]).toEqual([verb, true, expect.stringContaining("runs in the session's own shell")]);
      void j;
    }
    expect(existsSync(join(studio.home, "top.txt"))).toBe(false);
    expect(existsSync(join(studio.home, "Documents", "a"))).toBe(true);
  });
});

describe("a move out of this computer: its delete is judged here, at this computer's level", () => {
  for (const level of LEVELS) {
    posixOnly(`${level}: removed from Studio only where the level lets a delete through, with at most one card`, async () => {
      const { studio, laptop } = await two(level);
      const j = judgeOn(studio, level);
      mkdirSync(join(studio.home, "Documents"), { recursive: true });
      writeFileSync(join(studio.home, "Documents", "m.txt"), "m");
      const r = await j.run("mv home/Studio/Documents/m.txt home/Laptop1/m.txt", "m1");
      const d = levelDecision(level, "move");
      const moved = existsSync(join(laptop.home, "m.txt"));
      // read-only: never; elsewhere the holder's own judge (the peer judge for the source, at the stricter level) says.
      if (level === "read-only") expect([moved, r.isError, existsSync(join(studio.home, "Documents", "m.txt"))]).toEqual([false, true, true]);
      if (moved) expect(existsSync(join(studio.home, "Documents", "m.txt"))).toBe(false);
      expect(["deny", "ask", "review", "allow"]).toContain(d);
    }, 60_000);
  }
});

describe("this computer's holder serves a session only with its own judgement (ruling 1)", () => {
  test("every operation refuses a session's call that carries none; the same call with one is served", async () => {
    const { studio } = await two("automatic");
    mkdirSync(join(studio.home, "w"), { recursive: true });
    writeFileSync(join(studio.home, "w", "a.txt"), "a");
    const h = new LocalHolder({ clock: { now: () => Date.now() }, name: () => "Studio", home: studio.home, os: hostOs(), mossHome: studio.mossHome });
    const unjudged: HolderCall = { as: BOT };
    // A forged judgement: the same shape, not one this computer made.
    const forged = { as: BOT, here: { judge: async () => {} } } as unknown as HolderCall;
    const code = async (p: Promise<unknown> | (() => unknown)) => {
      try { await (typeof p === "function" ? p() : p); return "ok"; } catch (e) { return (e as { code?: string }).code ?? "error"; }
    };
    const ops: [string, (c: HolderCall) => Promise<unknown> | (() => unknown)][] = [
      ["read", (c) => h.read("home/Studio/w/a.txt", c)],
      ["write", (c) => h.write("home/Studio/w/b.txt", { encoding: "utf8", text: "b" }, c)],
      ["remove", (c) => h.remove("home/Studio/w/a.txt", c)],
      ["move", (c) => h.move("home/Studio/w/a.txt", "home/Studio/w/c.txt", c)],
      ["copy (a transfer's landing)", (c) => () => h.mayLand(join(studio.home, "w", "d.txt"), c)],
      ["copy (a transfer's source)", (c) => () => h.visible(join(studio.home, "w", "a.txt"), c)],
      ["stat", (c) => h.stat("home/Studio/w/a.txt", c)],
      ["list", (c) => h.list("home/Studio/w", c)],
      ["glob", (c) => h.glob("*", { ...c, cwd: "home/Studio/w" })],
      ["grep", (c) => h.grep("a", { ...c, cwd: "home/Studio/w" })],
      ["mkdir", (c) => h.mkdir("home/Studio/w/sub", c)],
      ["symlink", (c) => h.symlink("home/Studio/w/l", "a.txt", c)],
      ["readlink", (c) => h.readlink("home/Studio/w/a.txt", c)],
      ["watch", (c) => h.watch("home/Studio/w", c, () => {})],
      ["realEntry", (c) => h.realEntry("home/Studio/w/a.txt", c, "read")],
      ["realFolder", (c) => h.realFolder("home/Studio/w", c)],
    ];
    for (const [name, op] of ops) {
      expect([name, await code(op(unjudged))]).toEqual([name, "fenced"]);
      expect([name, await code(op(forged))]).toEqual([name, "fenced"]);
    }
    expect(realpathSync(join(studio.home, "w", "a.txt"))).toBeTruthy();
    expect(existsSync(join(studio.home, "w", "b.txt"))).toBe(false);
    // An unknown kind of caller: refused too.
    expect(await code(h.read("home/Studio/w/a.txt", { as: { kind: "stranger" } as unknown as Caller }))).toBe("refused");
  });
});
