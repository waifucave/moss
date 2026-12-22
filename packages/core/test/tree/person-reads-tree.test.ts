// The person's read rules protect the files of the computer whose settings hold them, WHOEVER asks: a bot on this
// computer through the folder tree, a bot on another of the person's computers, a copy's source, a search's hits
// (fence/person-reads.ts `personReadDenied`, called by the tree holder). The user's own surfaces and the core are never held.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { judgeStats, personReadRules } from "../../src/fence/person-reads";
import { Cluster } from "./cluster-support";
import { JUDGED } from "./here-support";

const SECRET = "RULEDOUT-TREE-9921";
const OPEN = "OPEN-TREE-3310";
const BOT = { kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "alpha" } as const;
const rejection = async (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { code?: string; message?: string });
const evidence = (what: string, got: string) => console.log(`evidence: ${what} -> ${JSON.stringify(got.replace(/\s+/g, " ").slice(0, 200))}`);

let cluster: Cluster;
afterEach(() => cluster?.close());

/** Two computers; each holds the rules written for its own files (the cluster gives a computer its home's path). */
async function two(rulesFor: (name: string, home: string) => string[]) {
  cluster = new Cluster();
  const studio = await cluster.add("Studio", { personReads: (name, home) => { const r = personReadRules({ user: rulesFor(name, home), userHome: home, sdkHome: join(home, ".moss", "sdk") }); return () => r; } });
  const laptop = await cluster.add("Laptop", { personReads: (name, home) => { const r = personReadRules({ user: rulesFor(name, home), userHome: home, sdkHome: join(home, ".moss", "sdk") }); return () => r; } });
  studio.bots.push("alpha");
  await studio.node.registry.setLevel("Studio", "automatic", { via: "terminal" });
  await laptop.node.registry.setLevel("Laptop", "automatic", { via: "terminal" });
  await cluster.join();
  for (const c of [studio, laptop]) {
    mkdirSync(join(c.home, "notes"), { recursive: true });
    mkdirSync(join(c.home, "open"), { recursive: true });
    writeFileSync(join(c.home, "notes", "diary.txt"), SECRET);
    writeFileSync(join(c.home, "open", "b.txt"), OPEN);
    writeFileSync(join(c.home, "open", ".env"), SECRET);
    // Fixed-prefix patterns (a folder before the wildcard): their prefix is the folder as the disk spells it, on Windows with backslashes.
    for (const [rel, text] of [["notes2/a.txt", SECRET], ["notes2/b.md", OPEN], ["proj/deep/.env", SECRET], ["proj/deep/ok.txt", OPEN], ["keys/id_rsa", SECRET], ["keys/known_hosts", OPEN]] as const) {
      mkdirSync(join(c.home, rel, ".."), { recursive: true });
      writeFileSync(join(c.home, rel), text);
    }
  }
  return { studio, laptop };
}
// Spelled as a person writes them (`~/…`), so the rule mapper is exercised on every system, a Windows home included.
const rules = (_name: string, _home: string) => ["Read(~/notes/**)", "Read(**/.env)"];

describe("another environment's bot", () => {
  test("cannot Read, Grep, Glob or copy this environment's ruled-out files; what no rule names reads", async () => {
    const { studio, laptop } = await two(rules);
    const tree = studio.node.tree;
    const read = await rejection(tree.read("home/Laptop/notes/diary.txt", { as: BOT, here: JUDGED }));
    evidence("Studio's bot Reads Laptop's ruled-out file", `${read?.code}: ${read?.message}`);
    expect(read?.code).toBe("fenced");
    expect(read?.message).toContain("ruled out by a read rule the person set on Laptop");
    expect(read?.message).not.toContain(SECRET);
    const env = await rejection(tree.read("home/Laptop/open/.env", { as: BOT, here: JUDGED }));
    expect(env?.message).toContain("ruled out by a read rule");
    expect(await tree.read("home/Laptop/open/b.txt", { as: BOT, here: JUDGED })).toEqual({ encoding: "utf8", text: OPEN });
    // Hits of a search are left out, with the open file's present.
    const grep = await tree.grep("(RULEDOUT|OPEN)-", { path: "home/Laptop", as: BOT, here: JUDGED });
    evidence("Grep over Laptop's home", JSON.stringify(grep));
    const gp = grep.map((h) => h.path);
    expect(gp).toContain("home/Laptop/open/b.txt");
    expect(gp.some((p) => p.endsWith("diary.txt") || p.endsWith("/.env"))).toBe(false);
    const glob = await tree.glob("**/*", { cwd: "home/Laptop", as: BOT, here: JUDGED });
    expect(glob).toContain("home/Laptop/open/b.txt");
    expect(glob.some((p) => p.endsWith("diary.txt") || p.endsWith(".env"))).toBe(false);
    // A copy's source.
    const cp = await studio.node.tools.run("Bash", { command: "cp home/Laptop/notes/diary.txt home/Studio/x.txt" }, { session: "s_alpha", sessionKind: "bot", bot: "alpha", callId: "cp1", cwd: "home/Studio", here: JUDGED });
    evidence("cp of Laptop's ruled-out file to Studio", JSON.stringify(cp.output));
    expect(cp.isError).toBe(true);
    expect(JSON.stringify(cp.output)).toContain("ruled out by a read rule");
    expect(existsSync(join(studio.home, "x.txt"))).toBe(false);
    const mv = await studio.node.tools.run("Bash", { command: "mv home/Laptop/notes/diary.txt home/Studio/y.txt" }, { session: "s_alpha", sessionKind: "bot", bot: "alpha", callId: "mv1", cwd: "home/Studio", here: JUDGED });
    expect(mv.isError).toBe(true);
    expect(existsSync(join(laptop.home, "notes", "diary.txt"))).toBe(true);
    // A folder holding one: the whole copy is refused, never half done.
    const dir = await studio.node.tools.run("Bash", { command: "cp -r home/Laptop/notes home/Studio/notes-copy" }, { session: "s_alpha", sessionKind: "bot", bot: "alpha", callId: "cp2", cwd: "home/Studio", here: JUDGED });
    expect(dir.isError).toBe(true);
    expect(existsSync(join(studio.home, "notes-copy", "diary.txt"))).toBe(false);
    // A folder holding a file a PATTERN rule names (`.env` under `**/.env`): refused whole, on every system (the pattern is tested
    // against the paths the walk finds, whatever their separators).
    const pat = await studio.node.tools.run("Bash", { command: "cp -r home/Laptop/open home/Studio/open-copy" }, { session: "s_alpha", sessionKind: "bot", bot: "alpha", callId: "cp2b", cwd: "home/Studio", here: JUDGED });
    evidence("cp -r of a folder holding a file a pattern rule names", JSON.stringify(pat.output));
    expect(pat.isError).toBe(true);
    expect(existsSync(join(studio.home, "open-copy", ".env"))).toBe(false);
    // The control: an open file copies.
    const ok = await studio.node.tools.run("Bash", { command: "cp home/Laptop/open/b.txt home/Studio/b.txt" }, { session: "s_alpha", sessionKind: "bot", bot: "alpha", callId: "cp3", cwd: "home/Studio", here: JUDGED });
    expect(ok.isError).toBe(false);
    expect(existsSync(join(studio.home, "b.txt"))).toBe(true);
  });

  test("a hard link or a symbolic link to a ruled-out file, made on that environment, reads as the file does: refused", async () => {
    const { studio, laptop } = await two(() => ["Read(~/notes/diary.txt)"]);
    mkdirSync(join(laptop.home, "other"), { recursive: true });
    linkSync(join(laptop.home, "notes", "diary.txt"), join(laptop.home, "other", "hard.txt"));
    symlinkSync(join(laptop.home, "notes", "diary.txt"), join(laptop.home, "other", "sym.txt"));
    for (const name of ["hard.txt", "sym.txt"]) {
      const e = await rejection(studio.node.tree.read(`home/Laptop/other/${name}`, { as: BOT, here: JUDGED }));
      evidence(`Studio's bot Reads a ${name} to Laptop's ruled-out file`, `${e?.code}: ${e?.message}`);
      expect(e?.code === "fenced" || e?.code === "refused").toBe(true);
      expect(`${e?.message}`).not.toContain(SECRET);
    }
  });

  test("the user's own surfaces and the core are not held to the person's rules (they are the person's)", async () => {
    const { laptop } = await two(rules);
    const tree = laptop.node.tree;
    expect(await tree.read("home/Laptop/notes/diary.txt", { as: { kind: "user", client: "app" } })).toEqual({ encoding: "utf8", text: SECRET });
    expect(await tree.read("home/Laptop/notes/diary.txt", { as: { kind: "core" } })).toEqual({ encoding: "utf8", text: SECRET });
  });
});

const FIXED = ["Read(~/notes2/*.txt)", "Read(~/proj/**/.env)", "Read(~/keys/id_*)"];

describe("a pattern rule with a fixed folder before its wildcard (`~/notes2/*.txt`, `~/proj/**/.env`, `~/keys/id_*`)", () => {
  const run = (studio: { node: { tools: { run: (...a: never[]) => Promise<{ isError: boolean; output: unknown }> } } }, command: string, callId: string) =>
    (studio.node.tools.run as unknown as (n: string, i: unknown, c: unknown) => Promise<{ isError: boolean; output: unknown }>)("Bash", { command }, { session: "s_alpha", sessionKind: "bot", bot: "alpha", callId, cwd: "home/Studio", here: JUDGED });

  test("another environment's bot cannot Read, Grep, Glob, copy or rename what they name (a file, or a folder holding one); the files they do not name read", async () => {
    const { studio, laptop } = await two(() => FIXED);
    const tree = studio.node.tree;
    for (const secret of ["notes2/a.txt", "proj/deep/.env", "keys/id_rsa"]) {
      const e = await rejection(tree.read(`home/Laptop/${secret}`, { as: BOT, here: JUDGED }));
      evidence(`Read of ${secret} under a fixed-prefix pattern`, `${e?.code}: ${e?.message}`);
      expect(e?.code).toBe("fenced");
      expect(e?.message).toContain("ruled out by a read rule");
    }
    for (const open of [["notes2/b.md", OPEN], ["proj/deep/ok.txt", OPEN], ["keys/known_hosts", OPEN]] as const) {
      expect(await tree.read(`home/Laptop/${open[0]}`, { as: BOT, here: JUDGED })).toEqual({ encoding: "utf8", text: open[1] });
    }
    // Hits and names of a search from above leave them out.
    const hits = await tree.grep("(RULEDOUT|OPEN)-", { path: "home/Laptop", as: BOT, here: JUDGED });
    evidence("Grep over Laptop's home, fixed-prefix patterns", JSON.stringify(hits.map((h) => h.path).sort()));
    const paths = hits.map((h) => h.path);
    expect(paths).toContain("home/Laptop/notes2/b.md");
    expect(paths).toContain("home/Laptop/keys/known_hosts");
    for (const gone of ["notes2/a.txt", "proj/deep/.env", "keys/id_rsa"]) expect(paths).not.toContain(`home/Laptop/${gone}`);
    const names = await tree.glob("**/*", { cwd: "home/Laptop", as: BOT, here: JUDGED });
    for (const gone of ["notes2/a.txt", "proj/deep/.env", "keys/id_rsa"]) expect(names).not.toContain(`home/Laptop/${gone}`);
    expect(names).toContain("home/Laptop/notes2/b.md");
    // A copy: the file, and a folder holding one.
    for (const [i, cmd] of ["cp home/Laptop/notes2/a.txt home/Studio/c1.txt", "cp home/Laptop/keys/id_rsa home/Studio/c2", "cp -r home/Laptop/proj home/Studio/c3", "cp -r home/Laptop/notes2 home/Studio/c4"].entries()) {
      const r = await run(studio as never, cmd, `fx${i}`);
      evidence(cmd, JSON.stringify(r.output));
      expect(r.isError).toBe(true);
    }
    for (const gone of ["c1.txt", "c2", join("c3", "deep", ".env"), join("c4", "a.txt")]) expect(existsSync(join(studio.home, gone))).toBe(false);
    // A rename: the file, and a folder holding one. Nothing moves.
    for (const [from, to] of [["notes2/a.txt", "open/m1.txt"], ["keys/id_rsa", "open/m2"], ["proj", "open/proj2"], ["notes2", "open/notes3"]] as const) {
      const e = await rejection(tree.move(`home/Laptop/${from}`, `home/Laptop/${to}`, { as: BOT, here: JUDGED }));
      evidence(`rename of ${from}`, `${e?.code}: ${e?.message}`);
      expect(e?.code).toBe("fenced");
      expect(existsSync(join(laptop.home, to))).toBe(false);
    }
    expect(existsSync(join(laptop.home, "notes2", "a.txt"))).toBe(true);
  }, 60_000);
});

describe("a rename is judged as a read of its source", () => {
  test("another environment's bot cannot rename a ruled-out file (or a folder holding one) to an open name and read it there; an open one moves", async () => {
    const { studio, laptop } = await two(rules);
    const tree = studio.node.tree;
    const file = await rejection(tree.move("home/Laptop/notes/diary.txt", "home/Laptop/open/moved.txt", { as: BOT, here: JUDGED }));
    evidence("Studio's bot renames Laptop's ruled-out file to an open name", `${file?.code}: ${file?.message}`);
    expect(file?.code).toBe("fenced");
    expect(file?.message).toContain("ruled out by a read rule");
    // A folder with a pattern rule's file inside (`.env` under `**/.env`): refused whole.
    const dir = await rejection(tree.move("home/Laptop/open", "home/Laptop/open2", { as: BOT, here: JUDGED }));
    evidence("a rename of a folder holding a file a pattern rule names", `${dir?.code}: ${dir?.message}`);
    expect(dir?.code).toBe("fenced");
    // Nothing moved: the file is where it was, and the read from the other computer is refused as before.
    expect(existsSync(join(laptop.home, "notes", "diary.txt"))).toBe(true);
    expect(existsSync(join(laptop.home, "open", "moved.txt"))).toBe(false);
    expect(existsSync(join(laptop.home, "open2"))).toBe(false);
    expect((await rejection(tree.read("home/Laptop/notes/diary.txt", { as: BOT, here: JUDGED })))?.code).toBe("fenced");
    // A folder no rule reaches renames.
    mkdirSync(join(laptop.home, "plain"), { recursive: true });
    writeFileSync(join(laptop.home, "plain", "x.txt"), OPEN);
    await tree.move("home/Laptop/plain", "home/Laptop/plain2", { as: BOT, here: JUDGED });
    expect(existsSync(join(laptop.home, "plain2", "x.txt"))).toBe(true);
    // The user's own surface renames what is theirs.
    await laptop.node.tree.move("home/Laptop/notes/diary.txt", "home/Laptop/notes/diary2.txt", { as: { kind: "user", client: "app" } });
    expect(existsSync(join(laptop.home, "notes", "diary2.txt"))).toBe(true);
  });
});

describe("a search over many files reads the rules once and looks at a rule's file once", () => {
  test("the rule's own file is looked at a fixed number of times for a request, however many files the search sees", async () => {
    const { studio, laptop } = await two(() => ["Read(~/notes/diary.txt)"]);
    for (const [dir, n] of [["few", 20], ["many", 500]] as const) {
      mkdirSync(join(laptop.home, dir), { recursive: true });
      for (let i = 0; i < n; i++) writeFileSync(join(laptop.home, dir, `f${i}.txt`), "needle\n");
    }
    const count = async (dir: string) => {
      const before = judgeStats.stats;
      const hits = await studio.node.tree.grep("needle", { path: `home/Laptop/${dir}`, as: BOT, here: JUDGED });
      return { hits: hits.length, looked: judgeStats.stats - before };
    };
    const few = await count("few");
    const many = await count("many");
    evidence("rule's file looked at: 20 files, 500 files", `${few.looked}, ${many.looked}`);
    expect(few.hits).toBe(20);
    expect(many.hits).toBe(500);
    // A property of the request, not of the number of files or the runner's speed: the same for both, and at most the rule
    // place's spellings (as written, and as it really is).
    expect(many.looked).toBe(few.looked);
    expect(many.looked).toBeLessThanOrEqual(2);
  }, 60_000);
});

describe("this environment's own bot through the tree", () => {
  test("is held to the rules too: Read, copy source", async () => {
    const { studio } = await two(rules);
    const read = await rejection(studio.node.tree.read("home/Studio/notes/diary.txt", { as: BOT, here: JUDGED }));
    expect(read?.message).toContain("ruled out by a read rule the person set on Studio");
    const cp = await studio.node.tools.run("Bash", { command: "cp home/Studio/notes/diary.txt home/Laptop/z.txt" }, { session: "s_alpha", sessionKind: "bot", bot: "alpha", callId: "cp9", cwd: "home/Studio", here: JUDGED });
    evidence("cp of Studio's own ruled-out file to Laptop", JSON.stringify(cp.output));
    expect(cp.isError).toBe(true);
    expect(JSON.stringify(cp.output)).toContain("ruled out by a read rule");
  });
});
