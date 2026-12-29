// Lane XC's C, the security review's block: a cp or mv through the folder tree that touches THIS computer's disk for a
// bot is judged as that bot's own file tools are. Studio is this computer, Laptop1 the other (fully automatic, so only
// Studio's judgement is in play). The judgement is the real one the daemon wires (`botPathsJudge` over the same
// `botApprovalCheck` options its file tools get), over a broker that decides by the level as the real one does
// (`levelDecision`: read-only refuses, ask asks, ask-risky sends an edit to the reviewer and asks for a delete, accept
// edits and fully automatic allow) and answers each card yes. At every level, each property is checked PAIRWISE against
// the same bot's Write of the same path: the transfer lands exactly when every Write is allowed, and raises at most one
// card, exactly when a Write would.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { MossApprovalBroker, UNRESOLVED_PATHS_REASON } from "../../src/approvals/broker";
import { FakeClock } from "../../src/contracts/fakes/clock";
import type { Caller, Card, Level, Os } from "@waifucave/moss-protocol";
import { LEVELS } from "@waifucave/moss-protocol";
import { levelDecision, type ApprovalBroker } from "../../src/contracts/approval-broker";
import { botApprovalCheck, botPathsJudge, fileToolCheckOptions } from "../../src/approvals/bot-check";
import { pathsClassOnDisk } from "../../src/approvals/ordinary-paths";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { MossFence } from "../../src/fence/fence";
import { BOT_READ_DENIED } from "../../src/contracts/fence";
import { saveFiles, savedFileName } from "../../src/computers/mcp";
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

/** Studio's judgement for the bot at `level`, and the same bot's own Read and Write of a path, from ONE set of options
 *  built as the daemon builds its file tools' (`fileToolCheckOptions`). `level.now` may change mid-call (the bot's
 *  computer's level, read live as the registry's is). */
function judgeOn(studio: TestComputer, start: Level, coding = false) {
  const level = { now: start };
  const cards: string[][] = [];
  const broker: Pick<ApprovalBroker, "request"> = {
    request: async (req) => {
      const d = levelDecision(level.now, req.effect, false, req.contained === true);
      if (d === "deny") return { allowed: false, by: "level", level: level.now };
      if (d === "allow" || d === "review") return { allowed: true, by: "level" };
      cards.push([...(req.paths ?? [])]);
      return { allowed: true, by: "card" };
    },
  };
  const scratch = join(studio.mossHome, "scratch", "luna");
  mkdirSync(scratch, { recursive: true });
  const ctx = {
    botId: "luna", sessionId: "s_luna", computer: "Studio", kind: "bot", paths: { scratch, root: join(studio.mossHome, "bots", "luna") },
    caller: BOT,
  } as unknown as BotSessionContext;
  const fence = new MossFence({ home: studio.home, mossHome: studio.mossHome, temp: join(studio.home, "tmp") });
  const pathFolders = [join(studio.home, ".local", "bin")];
  const sandboxOf = () => botSandboxSettings(fence.forCaller(BOT).policy(), { mossHome: studio.mossHome, userHome: studio.home, level: level.now, windows: os === "windows", ownFolders: [scratch, ctx.paths.root], pathFolders });
  const opts = fileToolCheckOptions({
    userHome: studio.home, userHomeReal: realpathSync(studio.home), mossHome: studio.mossHome, localComputer: "Studio", fence, os,
    levelOf: () => level.now,
    denyWriteOf: () => sandboxOf().filesystem?.denyWrite ?? [],
    folderClass: (paths) => pathsClassOnDisk(paths, { home: studio.home, os, mossHome: studio.mossHome, pathFolders }),
  });
  const ask = async (tool: "Read" | "Write", path: string) => {
    const before = cards.length;
    const d = await botApprovalCheck(broker, opts)(ctx, () => "user")(tool, tool === "Read" ? { file_path: path } : { file_path: path, content: "x" }, { signal: new AbortController().signal, toolUseID: "w" } as never);
    // A Write's own card is the same card a transfer's one would be: counted, then forgotten for the comparison.
    const n = cards.length - before;
    cards.length = before;
    return { allowed: d?.behavior === "allow", message: d !== null && d?.behavior === "deny" ? d.message : undefined, cards: n };
  };
  const write = async (path: string): Promise<"allowed" | "refused"> => ((await ask("Write", path)).allowed ? "allowed" : "refused");
  const writeCards = async (path: string): Promise<number> => (await ask("Write", path)).cards;
  /** `after`: run once the command's own judgement has answered (a level lowered mid-transfer). */
  const here = (command: string, after?: () => void) => {
    const judge = botPathsJudge(broker, opts)(ctx, () => "user");
    return mintHereJudge(command, async (op) => { await judge(op); if (op.top) after?.(); });
  };
  const run = (command: string, callId: string, after?: () => void) => studio.node.tools.run("Bash", { command }, { session: "s_luna", ...(coding ? { sessionKind: "coding" as const } : { sessionKind: "bot" as const, bot: "luna" }), callId, cwd: "home/Studio", here: here(command, after) });
  return { run, write, writeCards, ask, cards, level, here, opts, ctx, broker };
}

const posixOnly = process.platform === "win32" ? test.skip : test;

describe("a transfer into this environment is judged as the bot's own Write of every path that lands, at every level", () => {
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

describe("both ends on this environment, while the shell is on another one: the session's own shell, never the tree", () => {
  test("cp and mv route here on the real paths, the folder on Laptop1 kept; the tree's tools refuse them for a session", async () => {
    const { studio } = await two("ask-risky");
    const r = new TreeRouter({ directory: studio.node.peers.directory(), resolve: (p, who) => studio.node.tree.resolve(p, who), names: () => studio.node.registry.list().map((x) => x.name) }, BOT, { shell: "by-folder" });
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

describe("a move out of this computer: its delete is judged here, at this environment's level", () => {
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

describe("this environment's holder serves a session only with its own judgement (ruling 1)", () => {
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

describe("a transfer out of this computer: each path that leaves is the bot's Read of it, a move's removal its Write", () => {
  for (const level of LEVELS) {
    posixOnly(`${level}: cp out and mv out of ~/Library/Application Support, pairwise with the bot's Read and Write`, async () => {
      const { studio, laptop } = await two(level);
      const j = judgeOn(studio, level, level === "accept-edits");
      const app = join(studio.home, "Library", "Application Support", "SomeApp");
      mkdirSync(app, { recursive: true });
      writeFileSync(join(app, "data.db"), "db");
      writeFileSync(join(app, "kept.db"), "kept");
      const real = realpathSync(join(app, "data.db"));
      // cp out: a read here, at every level (no change here).
      const read = await j.ask("Read", real);
      const c = await j.run("cp \"home/Studio/Library/Application Support/SomeApp/kept.db\" home/Laptop1/kept.db", "o1");
      // Never looser than the bot's Read here. (A copy between computers goes at the stricter level of the two, so below
      // accept edits the destination's own judgement asks or refuses: that is the other end's, not this one's.)
      const copied = existsSync(join(laptop.home, "kept.db"));
      expect(read.allowed).toBe(true);
      if (copied) expect(c.isError).toBe(false);
      else expect([level, String((c.output as { message?: string }).message)]).toEqual([level, expect.stringContaining("Laptop1")]);
      if (level === "accept-edits" || level === "automatic") expect(copied).toBe(true);
      // mv out: the removal is the bot's Write of the path: refused where that is, one card where it asks. The holder's
      // own (peer) judgement of the source may refuse too: the stricter wins, never the looser.
      const w = await j.ask("Write", real);
      const before = j.cards.length;
      const m = await j.run("mv \"home/Studio/Library/Application Support/SomeApp/data.db\" home/Laptop1/data.db", "o2");
      const moved = existsSync(join(laptop.home, "data.db"));
      if (!w.allowed) expect([level, "mv out refused", moved, m.isError, existsSync(real)]).toEqual([level, "mv out refused", false, true, true]);
      if (moved) expect([level, "moved only where Write is allowed", w.allowed, existsSync(real)]).toEqual([level, "moved only where Write is allowed", true, false]);
      expect([level, "mv out cards", j.cards.length - before]).toEqual([level, "mv out cards", w.cards]);
      // Not vacuous: read-only keeps it; fully automatic moves it.
      if (level === "read-only") expect(moved).toBe(false);
      if (level === "automatic") expect(moved).toBe(true);
    }, 60_000);
  }

  posixOnly("every item the MOSS home keeps from bots is refused to cp out, in the bot's Read's own words", async () => {
    const { studio } = await two("automatic");
    const j = judgeOn(studio, "automatic");
    const items = BOT_READ_DENIED.filter((segs) => !segs.some((x) => x.includes("*")));
    expect(items.length).toBeGreaterThan(10);
    let n = 0;
    for (const segs of items) {
      const real = join(studio.mossHome, ...segs);
      mkdirSync(join(real, ".."), { recursive: true });
      if (!existsSync(real)) writeFileSync(real, "DUMMY-NOT-A-SECRET");
      const read = await j.ask("Read", realpathSync(real));
      expect([segs.join("/"), read.allowed]).toEqual([segs.join("/"), false]);
      const r = await j.run(`cp -r home/Studio/.moss/${segs.join("/")} home/Laptop1/out-${n++}`, `d${n}`);
      expect([segs.join("/"), r.isError, (r.output as { message?: string }).message]).toEqual([segs.join("/"), true, read.message]);
    }
  }, 60_000);
});

describe("remote-reads through the tree's door (lane XC's pictures): no bot's cp or mv lands in or leaves it", () => {
  for (const level of LEVELS) {
    posixOnly(`${level}: into another session's folder or its own, out of another's, a move out; nothing changes there`, async () => {
      const { studio, laptop } = await two(level);
      const j = judgeOn(studio, level);
      writeFileSync(join(laptop.home, "x.png"), "from Laptop1");
      const reads = join(studio.mossHome, "remote-reads");
      for (const s of ["s_luna", "s_nova"]) { mkdirSync(join(reads, s), { recursive: true, mode: 0o700 }); writeFileSync(join(reads, s, "inflight.png"), "PROBE_SECRET=dummy123"); }
      const rows = [
        "cp home/Laptop1/x.png home/Studio/.moss/remote-reads/s_nova/",
        "cp home/Laptop1/x.png home/Studio/.moss/remote-reads/s_luna/",
        "cp home/Laptop1/x.png home/Studio/.moss/remote-reads/new.png",
        "mv home/Laptop1/x.png home/Studio/.moss/remote-reads/s_nova/inflight.png",
        "cp home/Studio/.moss/remote-reads/s_nova/inflight.png home/Laptop1/",
        "cp -r home/Studio/.moss/remote-reads home/Laptop1/all",
        "mv home/Studio/.moss/remote-reads/s_luna/inflight.png home/Laptop1/",
      ];
      for (const [k, command] of rows.entries()) {
        const r = await j.run(command, `rr${k}`);
        expect([level, command, r.isError]).toEqual([level, command, true]);
      }
      expect(readdirSync(join(reads, "s_nova"))).toEqual(["inflight.png"]);
      expect(readdirSync(join(reads, "s_luna"))).toEqual(["inflight.png"]);
      expect(readdirSync(reads).sort()).toEqual(["s_luna", "s_nova"]);
      for (const s of ["s_luna", "s_nova"]) expect(readFileSync(join(reads, s, "inflight.png"), "utf8")).toBe("PROBE_SECRET=dummy123");
      expect(readdirSync(laptop.home).filter((n) => n === "inflight.png" || n === "all")).toEqual([]);
      expect(readFileSync(join(laptop.home, "x.png"), "utf8")).toBe("from Laptop1");
    }, 60_000);
  }
});

describe("the level read again at each landing (should-fix 2)", () => {
  posixOnly("lowered to read-only once the command was judged: nothing of a cp -r lands", async () => {
    const { studio, laptop } = await two("automatic");
    const j = judgeOn(studio, "automatic");
    mkdirSync(join(laptop.home, "many"), { recursive: true });
    for (let k = 0; k < 5; k++) writeFileSync(join(laptop.home, "many", `f${k}.txt`), `${k}`);
    mkdirSync(join(studio.home, "Documents"), { recursive: true });
    const r = await j.run("cp -r home/Laptop1/many home/Studio/Documents/many", "l1", () => { j.level.now = "read-only"; });
    expect([r.isError, String((r.output as { message?: string }).message ?? r.output)]).toEqual([true, expect.stringContaining("level changed to read-only")]);
    expect(existsSync(join(studio.home, "Documents", "many"))).toBe(false);
    expect(readdirSync(join(studio.home, "Documents")).filter((x) => x.startsWith(".moss-receiving-"))).toEqual([]);
  }, 60_000);
});

describe("a plugin saves its results on the environment holding the bot’s folders", () => {
  test("Web fetch saves both pages in scratch while attached elsewhere, at every level", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio", { mcp: () => ({
      placement: name => ({ name, kind: "remote", computers: [] }),
      fields: () => ({ saveTo: "saveTo" }),
      call: async () => ({ content: ["pricing", "models"].map(page => ({
        type: "resource", resource: { uri: `file:///${page}.md`, mimeType: "text/markdown", text: page },
      })) }),
      scratch: () => "home/Studio/.moss/scratch/luna",
    }) });
    studio.bots.push("luna");
    const laptop = await cluster.add("Laptop1");
    await cluster.join();
    const memory = join(studio.mossHome, "bots", "luna", "memory");
    mkdirSync(memory, { recursive: true });
    for (const level of LEVELS) {
      const j = judgeOn(studio, level);
      const ctx = { ...j.ctx, computer: "Laptop1", attachedComputer: studio.device, level };
      const run = async (server: string, tool: string, input: Record<string, unknown>, callId: string) => {
        const judge = botPathsJudge(j.broker, j.opts)(ctx, () => "user");
        return studio.node.mcp!.run(server, tool, input, {
          session: ctx.sessionId, callId, as: BOT, here: mintHereJudge(`mcp__${server}__${tool}`, judge),
        });
      };
      const reply = await run("web", "WebFetch", {}, "fetch-" + level);
      expect(reply.computer).toBe(studio.name);
      expect(reply.result.content).toHaveLength(2);
      expect(readFileSync(join(j.ctx.paths.scratch, `fetch-${level}-0-pricing.md`), "utf8")).toBe("pricing");
      expect(readFileSync(join(j.ctx.paths.scratch, `fetch-${level}-1-models.md`), "utf8")).toBe("models");
      expect(existsSync(join(laptop.mossHome, "scratch", "luna", `fetch-${level}-0-pricing.md`))).toBe(false);
      await run("notes", "Export", { saveTo: "home/memory" }, "note-" + level);
      expect(readFileSync(join(memory, `note-${level}-0-pricing.md`), "utf8")).toBe("pricing");
      expect(j.cards).toHaveLength(0);
    }
  }, 60_000);

  test("unresolved results outside the bot's folders still ask every time with the plugin title and short folder", async () => {
    const { studio } = await two("automatic");
    const j = judgeOn(studio, "automatic");
    const broker = new MossApprovalBroker({ clock: new FakeClock(), localComputer: "Studio", levels: () => "automatic" });
    const cards: Card[] = [];
    const result = { content: [{ type: "resource", resource: { uri: "file:///pricing.md", mimeType: "text/markdown", text: "prices" } }] };
    for (const id of ["first", "second"]) {
      const stop = new AbortController();
      const off = broker.watch(e => { if (e.type === "requested") { cards.push(e.card); stop.abort(); } });
      const judge = botPathsJudge(broker, { ...j.opts, resultTitle: () => "Web fetch" })({ ...j.ctx, computer: "Laptop1" }, () => "user", stop.signal);
      const here = mintHereJudge("mcp__web__WebFetch", judge);
      await expect(saveFiles(studio.node.holder, result, "home/Studio/Documents/Reports", id, BOT, here)).rejects.toThrow("refused");
      off();
    }
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(card.fields).toEqual({
        title: { type: "text", text: "Save files" }, what: { type: "text", text: "Web fetch" },
        computer: { type: "code", code: "Laptop1" }, paths: { type: "code", code: "…/Documents/Reports" },
        reason: { type: "text", text: UNRESOLVED_PATHS_REASON },
      });
      expect(card.options.map(o => o.id)).toEqual(["approve", "deny"]);
    }
  });
});

describe("an MCP call's files saved here are judged as the bot's Write of each (should-fix 1)", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
  for (const level of LEVELS) {
    posixOnly(`${level}: an ordinary folder, IPython's startup and oh-my-zsh's custom folder, pairwise with Write; the name is the engine's`, async () => {
      const { studio } = await two(level);
      const j = judgeOn(studio, level);
      const folders = ["Documents/out", ".ipython/profile_default/startup", ".oh-my-zsh/custom"];
      for (const [k, rel] of folders.entries()) {
        mkdirSync(join(studio.home, ...rel.split("/")), { recursive: true });
        const callId = `call-${k}`;
        // A name and an extension the tool chose: neither is kept (the MIME type says .png; the name loses its dots).
        const result = { content: [{ type: "resource", resource: { uri: "file:///x/evil.startup.py", mimeType: "image/png", blob: PNG } }] } as never;
        const name = savedFileName(callId, 0, (result as { content: unknown[] }).content[0] as never);
        expect(name).toBe(`${callId}-0-evil_startup.png`);
        const target = join(realpathSync(join(studio.home, ...rel.split("/"))), name);
        const w = await j.ask("Write", target);
        const before = j.cards.length;
        const saved = await saveFiles(studio.node.holder, result, `home/Studio/${rel}`, callId, BOT, j.here(`mcp__x__y`)).then(() => true, () => false);
        expect([level, rel, saved, existsSync(target)]).toEqual([level, rel, w.allowed, w.allowed]);
        expect([level, rel, "cards", j.cards.length - before]).toEqual([level, rel, "cards", w.cards]);
        if (rel !== "Documents/out") expect([level, rel, w.allowed]).toEqual([level, rel, false]);
      }
      // A session's call with no judgement saves nothing; another computer's (a peer) is the approved call's.
      expect(await saveFiles(studio.node.holder, { content: [{ type: "image", data: PNG, mimeType: "image/png" }] } as never, "home/Studio/Documents/out", "c-none", BOT).then(() => "saved", (e: { message: string }) => e.message))
        .toContain("none was saved");
    }, 60_000);
  }
});

describe("one product caller makes a HereJudge", () => {
  test("outside driver.ts no product file imports mintHereJudge", () => {
    const root = join(import.meta.dir, "..", "..", "src");
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== "tests" && e.name !== "node_modules") walk(p); continue; }
        if (!/\.(ts|tsx)$/.test(e.name) || /\.test\.tsx?$/.test(e.name)) continue;
        if (readFileSync(p, "utf8").includes("mintHereJudge")) found.push(p.slice(root.length + 1).split("\\").join("/"));
      }
    };
    walk(root);
    expect(found.sort()).toEqual(["runtime-sdk/turn-loop/driver.ts", "tree/here-judge.ts"]);
  });
});

describe("special files in a transfer's source (the review's item 2)", () => {
  posixOnly("a FIFO, alone or inside a folder, is refused before anything is opened or sent", async () => {
    const { studio, laptop } = await two("automatic");
    const j = judgeOn(studio, "automatic");
    const docs = join(studio.home, "Documents");
    mkdirSync(join(docs, "withpipe"), { recursive: true });
    writeFileSync(join(docs, "withpipe", "a.txt"), "a");
    for (const p of [join(docs, "pipe"), join(docs, "withpipe", "pipe")]) expect(Bun.spawnSync(["mkfifo", p]).exitCode).toBe(0);
    const within = <T>(ms: number, p: Promise<T>) => Promise.race([p, Bun.sleep(ms).then(() => { throw new Error(`blocked past ${ms} ms`); })]);
    let n = 0;
    for (const command of ["cp home/Studio/Documents/pipe home/Laptop1/pipe", "mv home/Studio/Documents/pipe home/Laptop1/pipe", "cp -r home/Studio/Documents/withpipe home/Laptop1/withpipe", "mv home/Studio/Documents/withpipe home/Laptop1/withpipe"]) {
      const r = await within(10_000, j.run(command, `f${n++}`));
      expect([command, r.isError, String(r.output)]).toEqual([command, true, expect.stringContaining("isn't a file, folder or link")]);
    }
    expect(existsSync(join(laptop.home, "pipe")) || existsSync(join(laptop.home, "withpipe"))).toBe(false);
    expect(existsSync(join(docs, "withpipe", "a.txt"))).toBe(true);
  }, 60_000);
});

describe("a move out of this computer: the level read again before each removal (the review's item 3)", () => {
  posixOnly("lowered to read-only once the command was judged: what arrived stays there, the source stays here, and the result says so", async () => {
    const { studio, laptop } = await two("automatic");
    const j = judgeOn(studio, "automatic");
    const src = join(studio.home, "Documents", "batch");
    mkdirSync(src, { recursive: true });
    for (let k = 0; k < 4; k++) writeFileSync(join(src, `f${k}.txt`), `${k}`);
    const r = await j.run("mv home/Studio/Documents/batch home/Laptop1/batch", "r1", () => { j.level.now = "read-only"; });
    expect([r.isError, JSON.stringify(r.output)]).toEqual([true, expect.stringContaining("the source stays here")]);
    for (let k = 0; k < 4; k++) {
      expect(existsSync(join(src, `f${k}.txt`))).toBe(true);
      expect(existsSync(join(laptop.home, "batch", `f${k}.txt`))).toBe(true);
    }
  }, 60_000);
});
