// The person's read rules protect the files of the computer whose settings hold them, WHOEVER asks: a bot on this
// computer through the folder tree, a bot on another of the person's computers, a copy's source, a search's hits
// (fence/person-reads.ts `personReadDenied`, called by the tree holder). The user's own surfaces and the core are never held.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { personReadRules } from "../../src/fence/person-reads";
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
  }
  return { studio, laptop };
}
const rules = (_name: string, home: string) => [`Read(//${home}/notes/**)`, "Read(**/.env)"];

describe("another computer's bot", () => {
  test("cannot Read, Grep, Glob or copy this computer's ruled-out files; what no rule names reads", async () => {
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
    expect(grep.map((h) => h.path)).toEqual(["home/Laptop/open/b.txt"]);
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
    // The control: an open file copies.
    const ok = await studio.node.tools.run("Bash", { command: "cp home/Laptop/open/b.txt home/Studio/b.txt" }, { session: "s_alpha", sessionKind: "bot", bot: "alpha", callId: "cp3", cwd: "home/Studio", here: JUDGED });
    expect(ok.isError).toBe(false);
    expect(existsSync(join(studio.home, "b.txt"))).toBe(true);
  });

  test("a hard link or a symbolic link to a ruled-out file, made on that computer, reads as the file does: refused", async () => {
    const { studio, laptop } = await two((_n, home) => [`Read(//${join(home, "notes", "diary.txt")})`]);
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

describe("this computer's own bot through the tree", () => {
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
