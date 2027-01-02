// What a session of one of the person's environments does on another (tree/peer-open.ts): at the stricter of the two levels, and where that level has no
// sandbox its command runs there as the person's own. Two environments over the in-memory link; the command really runs, in a throwaway home.
import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ASKED_MAX, TREE_TRANSFER, type Level, type Os } from "@waifucave/moss-protocol";
import { personReadRules } from "../../src/fence/person-reads";
import { askedParam, viaPeer } from "../../src/tree/remote";
import { TREE_PEER_PARAMS } from "../../src/tree/service";
import { fencedExecutor } from "../../src/computers/fenced-executor";
import { peerOpenLevel } from "../../src/tree/peer-open";
import { peerReviewer, reviewInputFor } from "../../src/computers/node-parts";
import { REVIEWER_SILENT } from "../../src/contracts/approval-broker";
import { answerNeeded, judgePeer, type NeedsAnswer, type PeerReviewer } from "../../src/tree/judge";
import { Cluster } from "../tree/cluster-support";
import { answersFor, makePhone } from "../tree/answer-support";

const posixTest = test.skipIf(process.platform === "win32");
const os: Os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });

async function pair(o: { studio?: Level; beta: Level; verdict?: "safe" | "risky" | "unavailable"; deny?: boolean; asked?: (session: string) => string | undefined; rules?: string[] }) {
  const phone = await makePhone();
  if (o.deny) phone.deny = true;
  cluster = new Cluster();
  const read: Parameters<PeerReviewer>[0][] = [];
  const studio = await cluster.add("Studio", { answers: () => answersFor(phone), askUser: () => phone.ask, ...(o.asked === undefined ? {} : { asked: o.asked }) });
  const beta = await cluster.add("Beta", {
    answers: () => answersFor(phone), askUser: () => phone.ask, personReads: (_n, home) => (o.rules === undefined ? undefined : () => personReadRules({ user: o.rules!, userHome: home, sdkHome: join(home, ".moss", "sdk"), os })), reviewer: () => async (c) => { read.push(c); return o.verdict ?? "risky"; },
    executor: (_n, home) => {
      const moss = join(home, ".moss"), temp = join(home, "tmp");
      mkdirSync(temp, { recursive: true });
      // A held call would say so. Windows uses the real spawner to run open commands in the person's shell.
      const held = { available: true, run: async () => ({ kind: "refused" as const, reason: "held to its folder" }) };
      const spawner = os === "windows" ? fencedSpawner({ fence: new MossFence({ os, home, mossHome: moss, temp }) }) : held;
      return fencedExecutor({ spawner, home, temp, mossHome: moss, os, peerSpawner: () => held, peerFloor: { userHome: home, mossHome: moss, os, pathFolders: () => [] } });
    },
  });
  await studio.node.registry.setLevel("Studio", o.studio ?? "automatic", { via: "terminal" });
  await beta.node.registry.setLevel("Beta", o.beta, { via: "terminal" });
  await cluster.join();
  const project = join(beta.home, "Projects", "app");
  mkdirSync(join(project, ".git"), { recursive: true });
  let n = 0;
  const run = async (command: string, level: Level = o.studio ?? "automatic", sessionKind: "bot" | "coding" = "bot") => {
    const r = await studio.node.tools.run("Bash", { command: `cd home/Beta/Projects/app && ${command}` }, { session: "s_alpha", sessionKind, cwd: "home/Studio", callId: `c${++n}`, level });
    return { isError: r.isError, text: JSON.stringify(r.output) };
  };
  const BOT = { kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "alpha" } as const;
  return { phone, read, run, project, home: realpathSync.native(beta.home), studio, tree: studio.node.tree, BOT };
}

describe("a command on another environment", () => {
  posixTest("a bot commits in the other environment's repository after its reviewer passes the command", async () => {
    const w = await pair({ beta: "ask-risky", verdict: "safe" });
    writeFileSync(join(w.project, "note.txt"), "ready\n");
    const r = await w.run("git init -q && git add note.txt && git -c user.name=Tester -c user.email=test@example.invalid commit -qm ready && git show HEAD:note.txt");
    expect(r.isError).toBe(false);
    expect(r.text).toContain("ready");
    expect(w.read.map((c) => c.open?.cwd)).toEqual([realpathSync.native(w.project)]);
    expect(w.phone.shown).toHaveLength(0);
  });

  test("an attached bot commits a change in an existing repository on the other environment", async () => {
    const w = await pair({ beta: "ask-risky", verdict: "safe" });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: w.project, encoding: "utf8", windowsHide: true }).trim();
    git("init", "-q");
    git("config", "user.name", "Tester");
    git("config", "user.email", "test@example.invalid");
    const note = join(w.project, "note.txt");
    writeFileSync(note, "first\n");
    git("add", "note.txt");
    git("commit", "-qm", "first");
    const first = git("rev-parse", "HEAD");
    writeFileSync(note, "second\n");
    const result = await w.studio.node.tools.run("Bash", { command: "git commit -qm second -- note.txt" }, {
      session: "s_alpha", sessionKind: "bot", attached: true, cwd: "home/Beta/Projects/app", callId: "commit", level: "automatic",
    });
    expect(result.isError, JSON.stringify(result.output)).toBe(false);
    expect(result.computer).toBe("Beta");
    expect(git("rev-parse", "HEAD^")).toBe(first);
    expect(git("show", "HEAD:note.txt")).toBe("second");
    // A project commit is ordinary in Bash. PowerShell sends a commit to the holder’s reviewer.
    expect(w.read.map(c => c.open?.cwd)).toEqual(os === "windows" ? [realpathSync.native(w.project)] : []);
    expect(w.phone.shown).toHaveLength(0);
  }, 60_000);

  posixTest("fully automatic on both: it runs as the person's own, writes outside its folder, and nobody is asked", async () => {
    const w = await pair({ beta: "automatic" });
    const r = await w.run('printf made > ../../elsewhere.txt && printf "%s" "$HOME" > home.txt');
    expect([r.isError, readFileSync(join(w.home, "elsewhere.txt"), "utf8"), readFileSync(join(w.project, "home.txt"), "utf8").endsWith("/Beta/home")]).toEqual([false, "made", true]);
    expect([w.read.length, w.phone.shown.length]).toEqual([0, 0]);
  });

  posixTest("ask if risky: a harmless command at once; the reviewer reads another with its folder, and what it passes runs with no card", async () => {
    const w = await pair({ beta: "ask-risky", verdict: "safe" });
    expect((await w.run("ls && git log -1; printf a > a.txt")).text).not.toContain("held to its folder");
    expect([existsSync(join(w.project, "a.txt")), w.read.length]).toEqual([true, 0]);
    await w.run("sh -c 'printf b > ../../b.txt'");
    expect([existsSync(join(w.home, "b.txt")), w.read.map((c) => [c.method, c.open?.cwd]), w.phone.shown.length]).toEqual([true, [["tool.run", realpathSync.native(w.project)]], 0]);
  });

  posixTest("accept edits: what the reviewer finds risky asks on the holder's card; a no runs nothing, a yes runs it", async () => {
    for (const deny of [true, false]) {
      const w = await pair({ beta: "accept-edits", verdict: "risky", deny });
      await w.run("sh -c 'printf b > ../../b.txt'").catch(() => undefined);
      expect([deny, w.phone.shown.map((s) => [s.computer, s.method]), existsSync(join(w.home, "b.txt"))]).toEqual([deny, [["Beta", "tool.run"]], !deny]);
      cluster?.close();
      cluster = undefined;
    }
  });

  posixTest("with no answer from the reviewer there its card says so, and the yes on it holds; one it found risky has no such line, nor has a copy between the two", async () => {
    for (const verdict of ["unavailable", "risky"] as const) {
      const w = await pair({ beta: "ask-risky", verdict });
      const r = await w.run("sh -c 'printf b > ../../b.txt'");
      expect([verdict, r.isError, existsSync(join(w.home, "b.txt"))]).toEqual([verdict, false, true]);
      expect(w.phone.shown.map((s) => s.card!.fields.reason)).toEqual([verdict === "unavailable" ? { type: "text", text: REVIEWER_SILENT } : undefined]);
      cluster?.close();
      cluster = undefined;
    }
    const answers = answersFor(await makePhone()), as = { kind: "peer", device: "desk0000000000000001", sessionId: "s_1" } as const;
    const params = { operation: "copy", from: "home/Studio/a", to: "home/Beta/a", source: "Studio", destination: "Beta" };
    const no = await judgePeer({ computer: "Beta", ownLevel: "ask-risky", callLevel: "ask-risky", effect: "execute", method: TREE_TRANSFER, params, as, now: Date.now(), answers, reviewer: async () => "unavailable" }).catch((e: unknown) => answerNeeded(e));
    expect((no as NeedsAnswer).card!.fields.reason).toBeUndefined();
  });

  for (const beta of ["read-only", "ask", "accept-edits"] as const) {
    posixTest(`a bot on a second environment saved at ${beta} uses its reviewer`, async () => {
      const w = await pair({ beta, verdict: "safe" });
      const result = await w.run("sh -c 'printf checked > reviewed.txt'");
      expect(result.isError).toBe(false);
      expect(readFileSync(join(w.project, "reviewed.txt"), "utf8")).toBe("checked");
      expect(w.read).toHaveLength(1);
      expect(w.phone.shown).toHaveLength(0);
    });
  }

  test("the engine names the kind of session, and an older sender retains the original level", () => {
    const peer = { kind: "peer", device: "desk0000000000000001", sessionId: "s_1" } as const;
    expect(viaPeer({ as: { kind: "session", sessionId: "s_1", sessionKind: "bot" } }).actor).toBe("bot");
    expect(viaPeer({ as: { kind: "session", sessionId: "s_1", sessionKind: "coding" } }).actor).toBe("coding");
    expect(viaPeer({ as: peer }).actor).toBeUndefined();
    for (const saved of ["ask", "read-only"] as const) {
      expect(peerOpenLevel(peer, saved, "automatic", "linux", "bot")).toBe("ask-risky");
      expect(peerOpenLevel(peer, saved, "automatic", "linux", "coding")).toBeUndefined();
      expect(peerOpenLevel(peer, saved, "automatic", "linux")).toBeUndefined();
      expect(peerOpenLevel(peer, undefined, "automatic", "linux", "bot")).toBeUndefined();
    }
  });

  posixTest("a coding session keeps the stricter level: ask on either side asks and stays held, read only refuses", async () => {
    const strict = await pair({ beta: "ask" });
    expect((await strict.run("printf x > x.txt", undefined, "coding")).text).toContain("held to its folder");
    expect(strict.phone.shown.length).toBe(1);
    const caller = await pair({ studio: "ask", beta: "automatic" });
    expect((await caller.run("printf x > x.txt", undefined, "coding")).text).toContain("held to its folder");
    expect(caller.phone.shown.length).toBe(1);
    const looks = await pair({ beta: "read-only" });
    const r = await looks.run("printf x > x.txt", undefined, "coding").then((x) => x.text, (e: Error) => e.message);
    expect([existsSync(join(looks.project, "x.txt")), looks.phone.shown.length]).toEqual([false, 0]);
    expect(r).toContain("level");
  });

  posixTest("a place its person's own read rules name is its reviewer's to read; without the rule it is looked at at once", async () => {
    for (const ruled of [false, true]) {
      const w = await pair({ beta: "ask-risky", verdict: "safe", ...(ruled ? { rules: ["Read(~/private/**)"] } : {}) });
      mkdirSync(join(w.home, "private"));
      writeFileSync(join(w.home, "private", "a.txt"), "letters");
      expect((await w.run("cat ../../private/a.txt")).text).toContain("letters");
      expect([ruled, w.read.length]).toEqual([ruled, ruled ? 1 : 0]);
      cluster?.close();
      cluster = undefined;
    }
  });

  posixTest("a shell this environment hasn't is refused before anybody is asked", async () => {
    const w = await pair({ beta: "ask-risky", verdict: "risky" });
    const r = await w.studio.node.tools.run("Bash", { command: "cd home/Beta/Projects/app && Get-Date", shell: "powershell" }, { session: "s_alpha", sessionKind: "bot", cwd: "home/Studio", callId: "c_ps", level: "automatic" });
    expect([r.isError, JSON.stringify(r.output).includes("PowerShell runs only on a Windows environment"), w.read.length, w.phone.shown.length]).toEqual([true, true, 0, 0]);
  });

  test("only a session's call is opened, on every system", () => {
    const device = "desk0000000000000001";
    expect([
      peerOpenLevel({ kind: "peer", device, sessionId: "s_1" }, "automatic", "ask-risky", "macos"),
      peerOpenLevel({ kind: "peer", device, sessionId: "s_1" }, "ask", "automatic", "macos"),
      peerOpenLevel({ kind: "peer", device, sessionId: "s_1" }, "automatic", undefined, "linux"),
      peerOpenLevel({ kind: "peer", device }, "automatic", "automatic", "macos"),
      peerOpenLevel({ kind: "plugin", pluginId: "tarot" }, "automatic", "automatic", "macos"),
      peerOpenLevel({ kind: "peer", device, sessionId: "s_1" }, "automatic", "automatic", "windows"),
    ]).toEqual(["ask-risky", undefined, undefined, undefined, undefined, "automatic"]);
  });

  test("the reviewer is told there is no sandbox, the folder and the person's rules", () => {
    const as = { kind: "peer", device: "desk0000000000000001", sessionId: "s_1" } as const;
    expect(reviewInputFor({ computer: "Beta", method: "tool.run", params: { tool: "Bash", input: { command: "make" } }, as, open: { cwd: "/w" } }, ["~/private"]))
      .toMatchObject({ class: "bash", command: "make", open: true, cwd: "/w", rules: ["~/private"] });
    expect(reviewInputFor({ computer: "Beta", method: "tree.write", params: { path: "home/Beta/.zshrc" }, as, open: {} })).toMatchObject({ class: "fs", open: true });
  });

  test("the reviewer is shown every file of a patch and what happens to it, never its text; a patch of more than it can be shown is the person's", async () => {
    const as = { kind: "peer", device: "desk0000000000000001", sessionId: "s_1" } as const;
    const call = (changes: unknown[]) => ({ computer: "Beta", method: "tree.patch", params: { changes }, as, effect: "delete" as const });
    const shown = reviewInputFor(call([{ path: "home/Beta/a", was: "x", now: "abc" }, { path: "home/Beta/b", was: null, now: "n", from: { path: "home/Beta/c", was: "n" } }, { path: "home/Beta/d", was: "gone", now: null }])) as { class: string; precis: string };
    expect(shown.class).toBe("fs");
    expect(shown.precis).toStartWith("tree.patch, all or none: change home/Beta/a (3 characters); move home/Beta/c to home/Beta/b (1 characters); remove home/Beta/d (Asked of Beta");
    let read = 0;
    const review = peerReviewer({ review: async () => { read++; return { verdict: "safe" } as never; } } as never);
    const files = (n: number) => call(Array.from({ length: n }, (_, i) => ({ path: `home/Beta/${"long/".repeat(20)}${i}`, was: null, now: "x" })));
    expect([await review(files(10)), read, await review(files(100)), read]).toEqual(["safe", 1, "unavailable", 1]);
  });
});

describe("what was asked goes with the call", () => {
  posixTest("to the reviewer there, with a command, a file and the asking ahead of a copy; never onto the card it shows, nor where nobody is asked", async () => {
    const words = 'The user, in their own last message: "Put it there"';
    const w = await pair({ beta: "ask-risky", verdict: "risky", deny: true, asked: () => words });
    await w.run("sh -c 'printf b > ../../b.txt'").catch(() => undefined);
    await w.tree.write("home/Beta/.zshrc", { encoding: "utf8", text: "new" }, { as: w.BOT, level: "automatic" }).catch(() => undefined);
    expect(w.read.map((c) => [c.method, c.asked, JSON.stringify(c.params).includes("Put it there")])).toEqual([["tool.run", words, false], ["tree.write", words, false]]);
    expect(reviewInputFor(w.read[0]!)).toMatchObject({ class: "bash", open: true, asked: words });
    expect(w.phone.shown.length).toBe(2);
    expect(JSON.stringify(w.phone.shown)).not.toContain("Put it there");
  });

  posixTest("with none to say, or from a MOSS that sends none, it judges as before", async () => {
    const w = await pair({ beta: "ask-risky", verdict: "safe" });
    await w.run("sh -c 'printf b > ../../b.txt'");
    expect(w.read.map((c) => "asked" in c)).toEqual([false]);
  });

  test("a receiver takes a call with the field and one without, and drops what it doesn't know", () => {
    const call = { path: "home/Beta/a.txt", data: { encoding: "utf8", text: "x" }, session: "s_1", level: "ask-risky" };
    const write = TREE_PEER_PARAMS["tree.write"];
    expect(write.parse({ ...call, asked: "The user: x" })).toMatchObject({ asked: "The user: x" });
    expect("asked" in write.parse(call)).toBe(false);
    // (How a receiver from before the field reads it: any key it hasn't named is left out.)
    expect(write.parse({ ...call, later: 1 })).toEqual(write.parse(call));
    expect(write.safeParse({ ...call, asked: "x".repeat(ASKED_MAX + 1) }).success).toBe(false);
    expect(askedParam(() => "x".repeat(ASKED_MAX + 1), { kind: "session", sessionId: "s_1", sessionKind: "bot" }).asked).toHaveLength(ASKED_MAX);
  });
});

describe("a file on another environment", () => {
  const write = (w: Awaited<ReturnType<typeof pair>>, path: string, level: Level) =>
    w.tree.write(path, { encoding: "utf8", text: "new" }, { as: w.BOT, level }).then(() => "ok", (e: { code?: string }) => e.code ?? "error");
  const read = (w: Awaited<ReturnType<typeof pair>>, path: string, level: Level) =>
    w.tree.read(path, { as: w.BOT, level, encoding: "utf8" }).then(() => "ok", (e: { code?: string }) => e.code ?? "error");

  posixTest("fully automatic on both: no folder and no key place is refused, and nobody is asked", async () => {
    const w = await pair({ beta: "automatic" });
    mkdirSync(join(w.home, ".ssh"));
    writeFileSync(join(w.home, ".ssh", "id_dummy"), "dummy");
    expect([await write(w, "home/Beta/.zshrc", "automatic"), await write(w, "home/Beta/Projects/app/.git/config", "automatic"), await read(w, "home/Beta/.ssh/id_dummy", "automatic")]).toEqual(["ok", "ok", "ok"]);
    expect([w.read.length, w.phone.shown.length]).toEqual([0, 0]);
  });

  posixTest("ask if risky: a read, a listing and a search of a key place go to the reviewer there; what it doesn't pass asks on the card, and a pass lasts for the next piece", async () => {
    const key = async (w: Awaited<ReturnType<typeof pair>>) => { mkdirSync(join(w.home, ".ssh")); writeFileSync(join(w.home, ".ssh", "id_dummy"), "dummy"); };
    const safe = await pair({ beta: "ask-risky", verdict: "safe" });
    await key(safe);
    expect([await read(safe, "home/Beta/.ssh/id_dummy", "automatic"), await read(safe, "home/Beta/.ssh/id_dummy", "automatic"), safe.read.map((c) => c.method), safe.phone.shown.length]).toEqual(["ok", "ok", ["tree.read"], 0]);
    const listed = await safe.tree.list("home/Beta/.ssh", { as: safe.BOT, level: "automatic" });
    const found = await safe.tree.grep("dumm", { as: safe.BOT, level: "automatic", path: "home/Beta/.ssh" });
    expect([listed.length, found.length, safe.read.length]).toEqual([1, 1, 2]);
    for (const deny of [true, false]) {
      cluster?.close();
      const w = await pair({ beta: "accept-edits", verdict: "risky", deny });
      await key(w);
      expect([deny, await read(w, "home/Beta/.ssh/id_dummy", "automatic") === "ok", w.phone.shown.map((s) => [s.computer, s.method])]).toEqual([deny, !deny, [["Beta", "tree.read"]]]);
    }
  });

  posixTest("the engine's own secrets are read through the tree by nobody, whatever the level, and the person's rules hold", async () => {
    const w = await pair({ beta: "automatic" });
    mkdirSync(join(w.home, ".moss", "run"), { recursive: true });
    writeFileSync(join(w.home, ".moss", "run", "app.token"), "dummy");
    expect(await read(w, "home/Beta/.moss/run/app.token", "automatic")).not.toBe("ok");
    expect([w.read.length, w.phone.shown.length]).toEqual([0, 0]);
  });

  posixTest("a bot uses Ask if risky for files at a former Accept edits level; a place that runs later is read at both, else it asks on a card", async () => {
    for (const [beta, reads] of [["accept-edits", 1], ["ask-risky", 1]] as const) {
      const w = await pair({ beta, verdict: "safe" });
      expect([beta, await write(w, "home/Beta/notes.md", "automatic"), w.read.length]).toEqual([beta, "ok", reads]);
      expect([await write(w, "home/Beta/.zshrc", "automatic"), w.read.length, w.phone.shown.length]).toEqual(["ok", reads + 1, 0]);
      cluster?.close();
    }
    const no = await pair({ beta: "ask-risky", verdict: "risky", deny: true });
    await write(no, "home/Beta/.zshrc", "automatic");
    expect([no.phone.shown.length, existsSync(join(no.home, ".zshrc"))]).toEqual([1, false]);
  });
});
