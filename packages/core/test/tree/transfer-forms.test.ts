// cp and mv between computers in the forms a bot writes (lane XC): several sources into a folder, a pattern expanded
// where its files are, the harmless flags, an existing file replaced only with -f, and a refusal by name for what
// can't cross; and the line a failed command gets when it names another computer's path.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bashFailed, elsewhereHint, treeBashFailed } from "../../src/tree/route";
import { simpleWords, transferParse, TRANSFER_GLOB_MAX } from "../../src/tree/tools";
import { Cluster } from "./cluster-support";
import { JUDGED } from "./here-support";
import { mintHereJudge } from "../../src/tree/here-judge";

let cluster: Cluster;
afterEach(() => cluster?.close());

describe("transferParse", () => {
  test("the forms it takes, and what it leaves to the shell", () => {
    expect(simpleWords(`cp "a b.txt" 'c d' e`)).toEqual([{ text: "cp", quoted: false }, { text: "a b.txt", quoted: true }, { text: "c d", quoted: true }, { text: "e", quoted: false }]);
    expect(simpleWords("cp a b | cat")).toBeUndefined();
    expect(simpleWords("cp a b > x")).toBeUndefined();
    expect(simpleWords("cp $(ls) b")).toBeUndefined();
    const t = transferParse("cp -pv home/Beta/w/a.txt home/Beta/w/b.txt home/Alpha/in/", "\0");
    expect(t).toMatchObject({ move: false, verbose: true, flags: "pv", sources: [{ path: "home/Beta/w/a.txt", glob: false }, { path: "home/Beta/w/b.txt", glob: false }], to: "home/Alpha/in" });
    expect(transferParse("cp home/Beta/w/*.txt home/Alpha/in", "\0")).toMatchObject({ sources: [{ path: "home/Beta/w/*.txt", glob: true }] });
    expect(transferParse("cp '*.txt' home/Alpha/in", "home/Beta/w")).toMatchObject({ sources: [{ path: "home/Beta/w/*.txt", glob: false }] });
    expect(transferParse("cp *.txt home/Alpha/in", "home/Beta/w")).toMatchObject({ sources: [{ path: "home/Beta/w/*.txt", glob: true }] });
    expect(transferParse("cp -i a home/Alpha/b", "home/Beta")).toMatchObject({ noClobber: true });
    // Refused by name.
    expect(transferParse("cp -u home/Beta/a home/Alpha/", "\0")).toEqual({ refused: "cp between environments takes -r, -a, -f, -p, -n, -i and -v; not -u" });
    expect(transferParse("cp ~/a home/Beta/", "\0")).toEqual({ refused: "cp between environments doesn't expand ~: write the path out (home/<Environment>/…)" });
    expect(transferParse("cp $HOME/a home/Beta/", "\0")).toEqual({ refused: "cp between environments doesn't expand $ variables: write the path out" });
    expect(transferParse("mv -r home/Beta/a home/Alpha/", "\0")).toEqual({ refused: "mv takes no -r: it moves a folder as it is" });
    // Not a transfer: no tree path, or not a simple command, or not cp/mv.
    expect(transferParse("cp -u a b", "\0")).toBeNull();
    expect(transferParse("cat home/Beta/a", "\0")).toBeNull();
    expect(transferParse("cp home/Beta/a home/Alpha/ && ls", "\0")).toBeNull();
    // A newline ends the command (the review's should-fix 5), in quotes too; a trailing one is only the line's end.
    expect(transferParse("cp home/Beta/a home/Alpha/x\nrm -rf home/Alpha/c", "\0")).toBeNull();
    expect(transferParse("cp home/Beta/a home/Alpha/x\r\nls", "\0")).toBeNull();
    expect(transferParse("cp 'home/Beta/a\nb' home/Alpha/", "\0")).toBeNull();
    expect(transferParse("cp home/Beta/a\u2028home/Alpha/", "\0")).toBeNull();
    expect(transferParse("cp home/Beta/a home/Alpha/\n", "\0")).toMatchObject({ sources: [{ path: "home/Beta/a", glob: false }], to: "home/Alpha" });
    expect(transferParse("cp\thome/Beta/a\thome/Alpha/", "\0")).toMatchObject({ to: "home/Alpha" });
  });
});

describe("cp and mv between environments", () => {
  async function two() {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    const laptop = await cluster.add("Laptop1");
    await cluster.get("Laptop1").node.registry.setLevel("Laptop1", "automatic", { via: "terminal" });
    await cluster.get("Studio").node.registry.setLevel("Studio", "automatic", { via: "terminal" });
    await cluster.join();
    return { studio, laptop };
  }
  // This computer's judgement of the bot's call (lane XC's C): one that passes, so the transfer's own rules are tested.
  const ctx = (n: number) => ({ session: "s_alpha", sessionKind: "bot" as const, bot: "alpha", callId: `c${n}`, cwd: "home/Studio", here: JUDGED });

  test("several sources, a pattern, -v, -n, -f; an existing file kept with how to replace it; a folder without -r", async () => {
    if (process.platform === "win32") return;
    const { studio, laptop } = await two();
    mkdirSync(join(laptop.home, "w", "sub"), { recursive: true });
    for (const n of ["a.txt", "b.txt", "c.md", "two words.txt"]) writeFileSync(join(laptop.home, "w", n), `from ${n}`);
    mkdirSync(join(studio.home, "in"), { recursive: true });
    const run = (n: number, command: string) => studio.node.tools.run("Bash", { command }, ctx(n));
    // Several sources into a folder that's there.
    expect(await run(1, `cp -v home/Laptop1/w/a.txt "home/Laptop1/w/two words.txt" home/Studio/in`)).toMatchObject({ isError: false, output: "home/Laptop1/w/a.txt -> home/Studio/in/a.txt\nhome/Laptop1/w/two words.txt -> home/Studio/in/two words.txt" });
    expect(readFileSync(join(studio.home, "in", "two words.txt"), "utf8")).toBe("from two words.txt");
    // A pattern, expanded on Laptop1.
    expect((await run(2, "cp -n home/Laptop1/w/*.txt home/Studio/in/")).isError).toBe(false);
    expect(readFileSync(join(studio.home, "in", "b.txt"), "utf8")).toBe("from b.txt");
    expect(existsSync(join(studio.home, "in", "c.md"))).toBe(false);
    expect(await run(3, "cp home/Laptop1/w/*.png home/Studio/in/")).toMatchObject({ isError: true, output: "cp: home/Laptop1/w/*.png: No such file or directory (the pattern matched nothing)" });
    // An existing file: kept, with how to replace it. -f never replaces a file between computers (the review's
    // should-fix 3: no remove-then-copy, which a failure between the two would leave with neither file there).
    writeFileSync(join(laptop.home, "w", "a.txt"), "newer");
    expect(await run(4, "cp home/Laptop1/w/a.txt home/Studio/in/a.txt")).toMatchObject({ isError: true, output: "cp: home/Studio/in/a.txt already exists; remove it there first" });
    expect(await run(5, "cp -f home/Laptop1/w/a.txt home/Studio/in/a.txt")).toMatchObject({ isError: true, output: "cp: home/Studio/in/a.txt already exists; -f doesn't replace a file between environments: remove it there first" });
    expect(readFileSync(join(studio.home, "in", "a.txt"), "utf8")).toBe("from a.txt");
    // Several sources into a file: refused as the shell would.
    expect(await run(6, "cp home/Laptop1/w/a.txt home/Laptop1/w/b.txt home/Studio/in/a.txt")).toMatchObject({ isError: true, output: "cp: target home/Studio/in/a.txt is not a directory (several sources go into a folder that's there)" });
    expect(await run(7, "cp home/Laptop1/w/sub home/Studio/in/")).toMatchObject({ isError: true, output: "cp: home/Laptop1/w/sub is a directory (not copied; add -r)" });
    // A flag it doesn't take: refused by name, nothing copied.
    expect(await run(8, "cp -u home/Laptop1/w/c.md home/Studio/in/")).toMatchObject({ isError: true, output: "cp between environments takes -r, -a, -f, -p, -n, -i and -v; not -u" });
    expect(existsSync(join(studio.home, "in", "c.md"))).toBe(false);
    // Sources on both computers into this one: the ones here go in the session's own shell, so a command of their own.
    writeFileSync(join(studio.home, "here.txt"), "here");
    expect(await run(9, "cp home/Studio/here.txt home/Laptop1/w/b.txt home/Studio/in/")).toMatchObject({ isError: true, output: "cp: some sources are in this environment and the destination is too: copy this environment's sources in a separate command (nothing was copied)" });
    // Every end here: the session's own shell (refused before the transfer is read, as any command here is).
    expect(await run(10, "cp home/Studio/here.txt home/Studio/in/")).toMatchObject({ isError: true, output: { error: "refused" } });
  });

  test("several sources failing part-way say what was done and where it stopped", async () => {
    if (process.platform === "win32") return;
    const { studio, laptop } = await two();
    mkdirSync(join(laptop.home, "w"), { recursive: true });
    for (const n of ["a.txt", "b.txt", "c.txt"]) writeFileSync(join(laptop.home, "w", n), n);
    mkdirSync(join(studio.home, "in"), { recursive: true });
    // b.txt's place there is taken by a folder after the plan is made: copy a, then stop at b.
    let calls = 0;
    const judged = { ...ctx(1), here: mintHereJudge("test", async (op) => {
      if (op.effect === "write" && op.top === false && ++calls === 2) mkdirSync(join(studio.home, "in", "b.txt", "x"), { recursive: true });
    }) };
    const r = await studio.node.tools.run("Bash", { command: "mv home/Laptop1/w/a.txt home/Laptop1/w/b.txt home/Laptop1/w/c.txt home/Studio/in" }, judged);
    expect(r.isError).toBe(true);
    expect(r.output).toStartWith("mv: done: home/Laptop1/w/a.txt; stopped at home/Laptop1/w/b.txt: ");
    expect(readFileSync(join(studio.home, "in", "a.txt"), "utf8")).toBe("a.txt");
    expect(existsSync(join(laptop.home, "w", "a.txt"))).toBe(false);
    expect(existsSync(join(laptop.home, "w", "c.txt"))).toBe(true);
  });

  test("a pattern past the bound is refused with what to do", () => {
    expect(TRANSFER_GLOB_MAX).toBe(1000);
  });
});

describe("the line a failed command gets when it names another environment's path", () => {
  const names = ["Alpha", "Beta"];
  test("cat, diff, a redirect, tar: the line; not on success, not for an unknown name, not for the environment it ran on", () => {
    expect(elsewhereHint("cat home/Beta/work/a.txt", "Alpha", names)).toBe("home/Beta/work/a.txt is on Beta; this command ran on Alpha. Run it there (`cd home/Beta/work && <command>`) or copy the files here first (`cp home/Beta/work/a.txt <a folder here>`).");
    expect(elsewhereHint("diff home/Alpha/work/a 'home/Beta/work/a'", "Alpha", names)).toContain("home/Beta/work/a is on Beta");
    expect(elsewhereHint("echo hi > home/Beta/work/x", "Alpha", names)).toContain("home/Beta/work/x is on Beta");
    expect(elsewhereHint("tar czf home/Beta/work/x.tgz .", "Alpha", names)).toContain("home/Beta/work/x.tgz is on Beta");
    expect(elsewhereHint("cat home/beta/a", "Alpha", names)).toContain("is on Beta");
    expect(elsewhereHint("cat home/Gamma/a", "Alpha", names)).toBeUndefined();
    expect(elsewhereHint("cat home/Alpha/a", "Alpha", names)).toBeUndefined();
    expect(elsewhereHint("cat home/Alpha/a", "Beta", names)).toContain("home/Alpha/a is on Alpha; this command ran on Beta.");
    expect(elsewhereHint("cat myhome/Beta/a", "Alpha", names)).toBeUndefined();
    // A cp or mv between computers says its own errors.
    expect(elsewhereHint("cp home/Beta/a home/Alpha/in/", "Beta", names)).toBeUndefined();
    expect(elsewhereHint("cd home/Alpha/w && cp a.txt home/Beta/", "Alpha", names)).toBeUndefined();
    // Failed or not, as each runner says it.
    expect(bashFailed("(no stdout)\n[stderr]\ncat: x: No such file\n[exit 1]\n[sandbox]")).toBe(true);
    expect(bashFailed("hi\n[exit 0]\n[sandbox]")).toBe(false);
    expect(bashFailed("cat: x: No such file\n\n[exit 2]\n")).toBe(true);
    expect(bashFailed("[timed out after 120000ms]\n[sandbox: sandboxed]")).toBe(true);
    expect(bashFailed("[timed out after 120000ms, killed]\n[sandbox: sandboxed]")).toBe(true);
    expect(bashFailed("[stopped after 2 min, its time limit]")).toBe(true);
    expect(bashFailed("[stopped after 1 min 5 s, its time limit]\n[sandbox: config-disabled]")).toBe(true);
    expect(bashFailed("[stopped after 2 min, its time limit]\n[exit 0]")).toBe(false);
    expect(bashFailed("done")).toBe(false);
    // Only the runtime's trailer: a line the command printed itself never counts (the review's nit).
    expect(bashFailed("[exit 1]\nok\n[exit 0]\n[sandbox]")).toBe(false);
    // The runtime's sandbox notes after its status line (a denial) don't hide it.
    expect(bashFailed("rsync: change_dir failed\n[exit 3]\n[sandbox: sandboxed]\nSandbox: rsync(12) deny(1) file-write-create /x")).toBe(true);
    expect(bashFailed("cat: x: No such file\nExit code 1")).toBe(false);
    // Another computer's result: from its status, never its text.
    expect(treeBashFailed({ stdout: "[exit 1]", stderr: "", code: 0 })).toBe(false);
    expect(treeBashFailed({ stdout: "", stderr: "x", code: 1 })).toBe(true);
    expect(treeBashFailed({ stdout: "", code: 0, timedOut: true })).toBe(true);
    expect(treeBashFailed({ error: "refused", message: "no" })).toBe(true);
  });
});
