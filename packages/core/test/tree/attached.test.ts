// A session attached to one computer, at the router (`tree/route.ts` `ShellMode`), and what is taught of it: where each call
// goes, the call's own computer, what stays by-folder, the prompt's two texts and the per-call `computer` field.
import { describe, expect, test } from "bun:test";
import type { Caller } from "@waifucave/moss-protocol";
import { otherComputersLine } from "../../src/bots/prompt";
import { computerField } from "../../src/tree/computer-tools";
import { DEFAULT_SHELL_MODE, TreeRouter, elsewhereHint, shellModeOf, type ShellMode, type TreeRoute } from "../../src/tree/route";

const LUNA: Caller = { kind: "session", sessionId: "s_luna", sessionKind: "bot", bot: "luna" };
const NAMES = ["Alpha", "Beta", "Gamma"];

function router(shell: ShellMode | undefined, off: string[] = []): TreeRouter {
  return new TreeRouter({
    directory: { self: () => "Alpha", get: (n) => (NAMES.includes(n) ? { name: n, aliases: [], online: !off.includes(n), level: "ask-risky" as never } : undefined) },
    resolve: (p) => ({ computer: p.split("/")[1]!, path: `/${p}` }),
    names: () => NAMES,
  }, LUNA, shell === undefined ? {} : { shell });
}

describe("the mode", () => {
  test("the product's default and what a stored value reads as", () => {
    expect(DEFAULT_SHELL_MODE).toBe("by-folder");
    expect(shellModeOf("attached")).toBe("attached");
    for (const v of ["by-folder", "any-command", "", undefined, 5, null, "Attached"]) expect([v, shellModeOf(v)]).toEqual([v, "by-folder"]);
    expect(router(undefined).shell).toBe(DEFAULT_SHELL_MODE);
  });
});

describe("attached: where each call goes", () => {
  test("it starts on this computer, whose own shell and tools run everything; a cd into another computer's folder moves nothing", () => {
    const r = router("attached");
    expect(r.attachedTo).toBe("Alpha");
    expect(r.attachedFolder).toBeUndefined();
    for (const command of ["ls", "cd home/Beta/proj && ls", "cd home/Gamma/proj\nls", "cp home/Beta/a home/Gamma/b"]) expect([command, r.route("Bash", { command })]).toEqual([command, { kind: "local" }]);
    expect(r.route("Read", { file_path: "notes.md" })).toEqual({ kind: "local" });
    expect(r.route("Glob", { pattern: "*.ts" })).toEqual({ kind: "local" });
    // A tree path names its computer as always.
    expect(r.route("Read", { file_path: "home/Beta/x" })).toEqual({ kind: "other", computer: "Beta", online: true });
    expect(r.route("Read", { file_path: "home/Alpha/x" })).toEqual({ kind: "here", input: { file_path: "/home/Alpha/x" } });
  });

  test("attached to Beta: Bash is Beta's whatever it starts with, a relative path is Beta's, a tree path still names its own computer", () => {
    const r = router("attached");
    r.attach("Beta");
    expect(r.attachedTo).toBe("Beta");
    expect(r.attachedFolder).toBe("home/Beta");
    const beta: TreeRoute = { kind: "other", computer: "Beta", online: true, cwd: "home/Beta" };
    for (const command of ["ls", "cd home/Gamma/proj && ls", "cd home/Alpha/proj; ls", "cd home/Gamma/proj\nls", "cd /tmp", "mv home/Beta/a home/Gamma/b"]) expect([command, r.route("Bash", { command })]).toEqual([command, beta]);
    expect(r.route("Read", { file_path: "proj/who" })).toEqual(beta);
    expect(r.route("Write", { file_path: "./out.txt", content: "x" })).toEqual(beta);
    expect(r.route("Glob", { pattern: "*.ts" })).toEqual(beta);
    expect(r.route("Grep", { pattern: "x" })).toEqual(beta);
    // This computer's own absolute paths stay this computer's (its scratch folder, its real files).
    expect(r.route("Read", { file_path: "/etc/hosts" })).toEqual({ kind: "local" });
    expect(r.route("Read", { file_path: "~/x" })).toEqual({ kind: "local" });
    // A tree path or a search rooted in one names its computer.
    expect(r.route("Read", { file_path: "home/Gamma/proj/who" })).toEqual({ kind: "other", computer: "Gamma", online: true });
    expect(r.route("Grep", { pattern: "x", glob: "home/Gamma/src/*.ts" })).toEqual({ kind: "other", computer: "Gamma", online: true });
    expect(r.route("Read", { file_path: "home/Alpha/x" })).toEqual({ kind: "here", input: { file_path: "/home/Alpha/x" } });
    expect(r.route("Read", { file_path: "home/Nobody/x" }).kind).toBe("refused");
    // A tool that isn't a tree tool is untouched.
    expect(r.route("TaskList", {})).toEqual({ kind: "local" });
    // Nothing a call does moves it: only `attach`.
    r.settled({ kind: "other", computer: "Beta", online: true, cwd: "home/Beta" }, "home/Gamma/x", "cd home/Gamma/x");
    r.settled({ kind: "local" }, undefined, "cd /tmp");
    expect(r.attachedTo).toBe("Beta");
    expect(r.treeCwd).toBeUndefined();
    r.attach("Gamma");
    expect(r.route("Bash", { command: "ls" })).toEqual({ kind: "other", computer: "Gamma", online: true, cwd: "home/Gamma" });
    r.attach("Alpha");
    expect(r.route("Bash", { command: "ls" })).toEqual({ kind: "local" });
  });

  test("an attached computer that is off is `other` and offline (the driver answers computer offline); it is never swapped for another", () => {
    const r = router("attached", ["Beta"]);
    r.attach("Beta");
    expect(r.route("Bash", { command: "ls" })).toEqual({ kind: "other", computer: "Beta", online: false, cwd: "home/Beta" });
    expect(r.route("Read", { file_path: "x" })).toEqual({ kind: "other", computer: "Beta", online: false, cwd: "home/Beta" });
    expect(r.attachedTo).toBe("Beta");
  });

  test("a call's own computer wins for that call alone; an unknown one is refused; by-folder has none", () => {
    const r = router("attached");
    r.attach("Beta");
    expect(r.route("Bash", { command: "ls" }, { computer: "Gamma" })).toEqual({ kind: "other", computer: "Gamma", online: true, cwd: "home/Gamma" });
    expect(r.route("Read", { file_path: "x" }, { computer: "Gamma" })).toEqual({ kind: "other", computer: "Gamma", online: true, cwd: "home/Gamma" });
    expect(r.route("Bash", { command: "ls" }, { computer: "Alpha" })).toEqual({ kind: "local" });
    const unknown = r.route("Bash", { command: "ls" }, { computer: "Nowhere" });
    expect(unknown).toMatchObject({ kind: "refused", reason: expect.stringContaining("no computer is called Nowhere (the computers: Alpha, Beta, Gamma)") });
    expect(r.attachedTo).toBe("Beta");
    expect(router("by-folder").route("Bash", { command: "ls" }, { computer: "Beta" }).kind).toBe("refused");
  });

  test("by-folder is what it was: a leading cd picks the computer", () => {
    const r = router("by-folder");
    expect(r.route("Bash", { command: "cd home/Beta/proj && ls" })).toEqual({ kind: "other", computer: "Beta", online: true });
    expect(r.route("Bash", { command: "ls" })).toEqual({ kind: "local" });
    expect(r.attachedTo).toBe("Alpha");
  });

  test("a session made from another starts on the computer it is given", () => {
    const r = new TreeRouter({
      directory: { self: () => "Alpha", get: (n) => (NAMES.includes(n) ? { name: n, aliases: [], online: true, level: "ask-risky" as never } : undefined) },
      resolve: (p) => ({ computer: p.split("/")[1]!, path: `/${p}` }), names: () => NAMES,
    }, LUNA, { shell: "attached", attached: "Gamma" });
    expect(r.route("Bash", { command: "ls" })).toEqual({ kind: "other", computer: "Gamma", online: true, cwd: "home/Gamma" });
  });
});

describe("what a session is taught", () => {
  test("attached teaches attach, list and transfer, and not cd into a computer; by-folder is as it was", () => {
    const base = { computer: "Alpha", scratch: "/s" };
    const attached = otherComputersLine({ ...base, shell: "attached" });
    for (const word of ["list_computers", "attach_computer", "transfer_files", "does not move you", "computer offline"]) expect(attached).toContain(word);
    expect(attached).not.toContain("start the command with");
    expect(attached).not.toContain("only `cp` and `mv`");
    const mounted = otherComputersLine({ ...base, shell: "attached", mount: { writeNote: "the project's folder" } });
    expect(mounted).toContain("/s/home/<Computer>/");
    expect(mounted).toContain("the project's folder");
    expect(mounted).not.toContain("start the command with");
    // By-folder, and nothing said: the same text, still teaching `cd home/<Computer>/…` and not the attach tools.
    expect(otherComputersLine({ ...base, shell: "by-folder" })).toBe(otherComputersLine(base));
    expect(otherComputersLine(base)).toContain("A shell command that starts with `cd home/…` into another computer runs on that computer");
    expect(otherComputersLine(base)).not.toContain("attach_computer");
    expect(otherComputersLine({ ...base, mount: {} })).toContain("start the command with `cd home/<Computer>/…`");
  });

  test("a failed command that names another computer's path says how to reach it in each mode", () => {
    const by = elsewhereHint("cat home/Beta/work/a.txt", "Alpha", NAMES);
    expect(by).toContain("Run it there (`cd home/Beta/work && <command>`)");
    const attached = elsewhereHint("cat home/Beta/work/a.txt", "Alpha", NAMES, "attached");
    expect(attached).toContain("attach_computer");
    expect(attached).toContain("transfer_files");
    expect(attached).not.toContain("cd home/Beta/work");
  });

  test("the per-call computer field is offered only with two or more computers", () => {
    expect(computerField(["Alpha"])).toEqual({});
    expect(computerField([])).toEqual({});
    expect(Object.keys(computerField(["Alpha", "Beta"]))).toEqual(["computer"]);
    expect(JSON.stringify(computerField(["Alpha", "Beta"]))).toContain("Alpha, Beta");
  });
});
