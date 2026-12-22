// The one reading of a Bash command's leading `cd` (`tree/leading-cd.ts`) that the router and the dispatch both use, and
// what rides on it: the shell's folder marked as moved only by a command that can move it, and a `cp` with a trailing
// comment.
import { describe, expect, test } from "bun:test";
import type { Caller } from "@waifucave/moss-protocol";
import { movesFolder, parseLeadingCd } from "../../src/tree/leading-cd";
import { TreeRouter, type TreeRoute } from "../../src/tree/route";
import { bashTarget, simpleWords, transferParse } from "../../src/tree/tools";

const LUNA: Caller = { kind: "session", sessionId: "s_luna", sessionKind: "bot", bot: "luna" };

describe("parseLeadingCd", () => {
  test("the accepted forms: alone, then &&, ; or a new line; a quoted folder", () => {
    expect(parseLeadingCd("cd home/Beta/proj")).toEqual({ folder: "home/Beta/proj", incomplete: false });
    expect(parseLeadingCd("cd home/Beta/proj && cat who")).toEqual({ folder: "home/Beta/proj", separator: "&&", rest: "cat who", incomplete: false });
    expect(parseLeadingCd("cd home/Beta/proj; npm run build")).toEqual({ folder: "home/Beta/proj", separator: ";", rest: "npm run build", incomplete: false });
    expect(parseLeadingCd("cd home/Gamma/proj\ncat who")).toEqual({ folder: "home/Gamma/proj", separator: "\n", rest: "cat who", incomplete: false });
    expect(parseLeadingCd("cd home/Gamma/proj\r\ncat who")).toEqual({ folder: "home/Gamma/proj", separator: "\n", rest: "cat who", incomplete: false });
    expect(bashTarget("cd home/Gamma/proj\r\ncat who", "home/Beta/proj")).toEqual({ cwd: "home/Gamma/proj", command: "cat who" });
    expect(parseLeadingCd("cd 'home/Beta/my proj' && ls")).toMatchObject({ folder: "home/Beta/my proj", rest: "ls" });
    expect(parseLeadingCd('cd "home/Beta/my proj"')).toMatchObject({ folder: "home/Beta/my proj" });
    expect(parseLeadingCd("cd home/Beta/proj\n  npm run build\n")).toMatchObject({ separator: "\n", rest: "npm run build" });
  });

  test("`&&` with nothing after it is an incomplete list; a trailing `;` or new line is only the line's end", () => {
    expect(parseLeadingCd("cd home/Beta/proj &&")).toMatchObject({ folder: "home/Beta/proj", separator: "&&", rest: "", incomplete: true });
    expect(parseLeadingCd("cd home/Beta/proj &&  \n")).toMatchObject({ incomplete: true });
    expect(parseLeadingCd("cd home/Beta/proj ;")).toMatchObject({ rest: "", incomplete: false });
    expect(parseLeadingCd("cd home/Beta/proj\n")).toMatchObject({ rest: "", incomplete: false });
  });

  test("not a leading cd in the accepted syntax", () => {
    for (const command of [
      "cd -- home/Beta/proj && pwd", "pushd home/Beta/proj && pwd", "(cd home/Beta/proj && pwd)", "cd home/Beta/proj || echo fallback",
      "cd home/Beta/proj | cat", "cd home/Beta/my\\ folder && pwd", "echo cd home/Beta/proj", "git status && cd x", "cd",
    ]) expect([command, parseLeadingCd(command)]).toEqual([command, null]);
  });

  test("the dispatch's folder is the router's: a new line after the cd names the new folder, and the incomplete list is an error", () => {
    expect(bashTarget("cd home/Gamma/proj\ncat who", "home/Beta/proj")).toEqual({ cwd: "home/Gamma/proj", command: "cat who" });
    expect(bashTarget("cd home/Beta/proj ; cat who", "home/Gamma/x")).toEqual({ cwd: "home/Beta/proj", command: "cat who" });
    expect(() => bashTarget("cd home/Beta/proj &&", "home/Gamma/x")).toThrow("nothing follows the \"&&\"");
  });
});

describe("movesFolder", () => {
  test("a word that can move the shell, where a command starts", () => {
    for (const command of [
      "cd /tmp", "ls && cd x", "FOO=1 cd x", "if true; then cd x; fi", "pushd x", "popd", "echo hi\ncd x", "(cd x; ls)", "ls | cd x",
      'eval "cd x"', "ls && \\\ncd x", "cd home/Beta/x && cd sub",
    ]) expect([command, movesFolder(command)]).toEqual([command, true]);
  });

  test("the same word as data, in a quote, in a comment, or as another command's argument, moves nothing", () => {
    for (const command of [
      "", "cat who", "git status", "printf '%s' cd", "echo cd", "echo 'cd x'", 'echo "a; cd b"', "ls # cd x", "bash -c 'cd x'", "grep -r cd .",
      "cp home/Beta/a home/Gamma/b", "for d in cd pushd; do echo $d; done", "source venv/bin/activate && pytest", ". ./env.sh",
    ]) expect([command, movesFolder(command)]).toEqual([command, false]);
  });
});

describe("a trailing comment is not a word of a cp or mv", () => {
  test("simpleWords and transferParse stop at an unquoted # that starts a word", () => {
    expect(simpleWords("cp a b # keep it")).toEqual([{ text: "cp", quoted: false }, { text: "a", quoted: false }, { text: "b", quoted: false }]);
    expect(simpleWords("cp a b #x;y&z")).toHaveLength(3);
    expect(simpleWords("cp a#b c")?.map((w) => w.text)).toEqual(["cp", "a#b", "c"]);
    expect(simpleWords("cp 'a #b' c")?.map((w) => w.text)).toEqual(["cp", "a #b", "c"]);
    expect(simpleWords("  # nothing")).toEqual([]);
    expect(transferParse("cp home/Beta/a home/Gamma/b # note", "\0")).toMatchObject({ sources: [{ path: "home/Beta/a", glob: false }], to: "home/Gamma/b" });
    expect(transferParse("cp who home/Gamma/c # keep a copy", "home/Beta/proj")).toMatchObject({ sources: [{ path: "home/Beta/proj/who", glob: false }], to: "home/Gamma/c" });
    // A newline still ends the command, comment or not.
    expect(transferParse("cp home/Beta/a home/Gamma/b # note\nrm -rf x", "\0")).toBeNull();
  });
});

describe("the router, on the shared reading", () => {
  function router(): TreeRouter {
    const names = ["Alpha", "Beta", "Gamma"];
    return new TreeRouter({
      directory: { self: () => "Alpha", get: (n) => (names.includes(n) ? { name: n, aliases: [], online: true, level: "ask-risky" as never } : undefined) },
      resolve: (p) => ({ computer: p.split("/")[1]!, path: `/${p}` }),
      names: () => names,
    }, LUNA, { shell: "by-folder" });
  }

  test("an incomplete list after a cd into the tree is refused; one to a folder outside it is the shell's", () => {
    const r = router();
    for (const command of ["cd home/Beta/proj &&", "cd home/Alpha/proj &&", "cd home/Beta/proj &&   "]) {
      const got = r.route("Bash", { command });
      expect([command, got.kind]).toEqual([command, "refused"]);
      expect((got as { reason: string }).reason).toContain("nothing follows the \"&&\"");
    }
    expect(r.route("Bash", { command: "cd /tmp &&" })).toEqual({ kind: "local" });
  });

  test("after a call on Beta, a new line after a cd into Gamma goes to Gamma", () => {
    const r = router();
    r.settled(r.route("Bash", { command: "cd home/Beta/proj && cat who" }), "home/Beta/proj");
    const got = r.route("Bash", { command: "cd home/Gamma/proj\ncat who" });
    expect([got.kind, (got as { computer?: string }).computer]).toEqual(["other", "Gamma"]);
  });

  test("a CRLF after a cd into this environment's own folder gives a command with no \\r in it", () => {
    const got = router().route("Bash", { command: "cd home/Alpha/proj\r\ncat who" });
    if (got.kind !== "here") throw new Error(`expected a here route, got ${got.kind}`);
    const command = String(got.input.command);
    expect(command).toBe("cd '/home/Alpha/proj' \n cat who");
    expect(command).not.toContain("\r");
  });

  test("a cd that is only data marks nothing: the next cross-computer cp goes by the direct path; a real cd does mark it", () => {
    const direct: TreeRoute = { kind: "other", computer: "Beta", online: true, cwd: "home/Alpha" };
    const r = router();
    r.settled({ kind: "local" }, undefined, "printf '%s' cd");
    expect(r.route("Bash", { command: "cp home/Beta/a home/Gamma/b" })).toEqual(direct);
    r.settled({ kind: "local" }, undefined, "echo done; cd /tmp");
    expect(r.route("Bash", { command: "cp home/Beta/a home/Gamma/b" })).toEqual({ kind: "local" });
  });

  test("a trailing comment on a cp: the same direct path", () => {
    const got = router().route("Bash", { command: "cp home/Beta/a home/Gamma/b # keep a copy" });
    expect(got).toEqual({ kind: "other", computer: "Beta", online: true, cwd: "home/Alpha" });
  });
});
