// A session attached to one computer, at the router (`tree/route.ts` `ShellMode`), and what is taught of it: where each call
// goes, the call's own computer, what stays by-folder, the prompt's two texts and the per-call `computer` field.
import { describe, expect, test } from "bun:test";
import type { Caller } from "@waifucave/moss-protocol";
import { toDiskTreePath } from "../../src/tree/tree";
import { otherComputersLine } from "../../src/bots/prompt";
import { computerTools } from "../../src/tree/computer-tools";
import { devicesBlock } from "../../src/runtime-sdk/turn-loop/prompt";
import { DEFAULT_SHELL_MODE, TreeRouter, elsewhereHint, newSessionShellMode, shellModeOf, type ShellMode, type TreeRoute } from "../../src/tree/route";

/** What no text of a top-level attached session may teach: a call that names its own computer (no such field is offered there). */
const PER_CALL_COMPUTER = /name (the|that|a|its) computer|for (that|this) call|call alone|per-call|call's own computer/i;

const LUNA: Caller = { kind: "session", sessionId: "s_luna", sessionKind: "bot", bot: "luna" };
const NAMES = ["Alpha", "Beta", "Gamma"];

/** Each computer's home as this fake knows it: `/Users/<name>`; `toTreePath` is the tree's own rule, over those. */
const homeOf = (n: string) => `/Users/${n.toLowerCase()}`;
const toTreePath = (c: string, real: string): string | null => (real === homeOf(c) ? `home/${c}` : real.startsWith(`${homeOf(c)}/`) ? `home/${c}/${real.slice(homeOf(c).length + 1)}` : null);

function router(shell: ShellMode | undefined, off: string[] = []): TreeRouter {
  return new TreeRouter({
    directory: { self: () => "Alpha", get: (n) => (NAMES.includes(n) ? { name: n, aliases: [], online: !off.includes(n), level: "ask-risky" as never, home: homeOf(n), os: "macos" as never } : undefined) },
    resolve: (p) => ({ computer: p.split("/")[1]!, path: `/${p}` }),
    names: () => NAMES,
    toTreePath,
    // Any absolute path on a computer as its `disk/<Computer>/…` tree path (`CoreTree.toDiskPath`).
    toDiskPath: (c: string, real: string) => (real.startsWith("/") ? `disk/${c}${real === "/" ? "" : real}` : null),
    // The places this computer's engine named to the session: its scratch folder and its saved tool output.
    here: (p) => p.startsWith("/home/Alpha/received/") || p.startsWith("/engine/scratch/") || p.startsWith("/engine/sdk/projects/"),
  }, LUNA, shell === undefined ? {} : { shell });
}

describe("the mode", () => {
  test("the product's default and what a stored value reads as", () => {
    expect(DEFAULT_SHELL_MODE).toBe("attached");
    expect(shellModeOf("attached")).toBe("attached");
    // A session that starts now: nothing stored is attached; what is stored is itself; an unknown value is by-folder. A session recorded
    // before (no mode, or by-folder) keeps what it has: `shellModeOf` of its record, whatever the default is.
    expect([undefined, "attached", "by-folder", "any-command"].map((v) => newSessionShellMode(v))).toEqual(["attached", "attached", "by-folder", "by-folder"]);
    for (const v of ["by-folder", "any-command", "", undefined, 5, null, "Attached"]) expect([v, shellModeOf(v)]).toEqual([v, "by-folder"]);
    expect(router(undefined).shell).toBe(DEFAULT_SHELL_MODE);
  });
});

describe("attached: where each call goes", () => {
  test("it starts on this environment, whose own shell and tools run everything; a cd into another environment's folder moves nothing", () => {
    const r = router("attached");
    expect(r.attachedTo).toBe("Alpha");
    expect(r.attachedFolder).toBeUndefined();
    expect(r.route("Bash", { command: "ls" })).toEqual({ kind: "local" });
    for (const command of ["cd home/Beta/proj && ls", "cd home/Gamma/proj\nls", "cp home/Beta/a home/Gamma/b"]) expect([command, r.route("Bash", { command })]).toEqual([command, { kind: "refused", reason: expect.stringContaining("attach_environment") }]);
    expect(r.route("Read", { file_path: "notes.md" })).toEqual({ kind: "local" });
    expect(r.route("Glob", { pattern: "*.ts" })).toEqual({ kind: "local" });
    // A tree path names its computer as always.
    expect(r.route("Read", { file_path: "home/Beta/x" })).toMatchObject({ kind: "refused", reason: expect.stringContaining("on Beta") });
    expect(r.route("Read", { file_path: "home/Alpha/x" })).toEqual({ kind: "here", input: { file_path: "/home/Alpha/x" } });
  });

  test("a local Windows share stays local and an attached Windows drive names its environment", () => {
    const r = new TreeRouter({
      directory: { self: () => "Alpha", get: (name) => ({ name, aliases: [], online: true, level: "ask-risky", home: "C:\\Users\\Me", os: "windows" }) },
      resolve: (p) => ({ computer: p.split("/")[1]!, path: p }),
      names: () => NAMES, toTreePath: () => null, toDiskPath: (name, p) => toDiskTreePath(name, "windows", p),
    }, LUNA, { shell: "attached" });
    const share = "\\\\storage\\team\\notes.md";
    for (const file_path of [share, "Z:\\notes.md"]) expect(r.route("Read", { file_path })).toEqual({ kind: "local" });
    r.attach("Beta");
    expect(r.route("Read", { file_path: "Z:\\notes.md" })).toMatchObject({ kind: "other", computer: "Beta", input: { file_path: "disk/Beta/Z/notes.md" } });
    expect(r.route("Read", { file_path: share })).toMatchObject({ kind: "refused", reason: expect.stringContaining("File Explorer on Beta") });
  });

  test("blanks around a file tool's path are no part of it: it goes where the same path without them goes, and on without them", () => {
    const r = router("attached");
    r.attach("Beta");
    for (const [tool, field] of [["Read", "file_path"], ["Write", "file_path"], ["Edit", "file_path"], ["NotebookEdit", "notebook_path"], ["Glob", "path"], ["Grep", "path"]] as const) {
      const rest = tool === "Glob" ? { pattern: "*" } : {};
      expect([tool, r.route(tool, { ...rest, [field]: " home/Gamma/n.ipynb" })]).toEqual([tool, { kind: "refused", reason: expect.stringContaining("attach_environment with Gamma") }]);
      expect([tool, r.route(tool, { ...rest, [field]: "\thome/Beta/n.ipynb " })]).toMatchObject([tool, { kind: "other", computer: "Beta", input: { ...rest, [field]: "home/Beta/n.ipynb" } }]);
      expect([tool, r.route(tool, { ...rest, [field]: " n.ipynb" })]).toMatchObject([tool, { kind: "other", computer: "Beta", input: { ...rest, [field]: "n.ipynb" } }]);
    }
    // A command is its own text.
    expect(r.route("Bash", { command: " ls" })).not.toHaveProperty("input");
  });

  test("attached to Beta: commands and paths require Beta", () => {
    const r = router("attached");
    r.attach("Beta");
    expect(r.attachedTo).toBe("Beta");
    expect(r.attachedFolder).toBe("home/Beta");
    const beta: TreeRoute = { kind: "other", computer: "Beta", online: true, cwd: "home/Beta" };
    const betaIn = (input: Record<string, unknown>): TreeRoute => ({ kind: "other", computer: "Beta", online: true, cwd: "home/Beta", input });
    const betaAt = (cwd: string): TreeRoute => ({ kind: "other", computer: "Beta", online: true, cwd });
    for (const command of ["ls", "cd /tmp"]) expect(r.route("Bash", { command })).toEqual(beta);
    for (const command of ["cd home/Gamma/proj && ls", "cd home/Alpha/proj; ls", "cd home/Gamma/proj\nls", "mv home/Beta/a home/Gamma/b"]) expect([command, r.route("Bash", { command })]).toEqual([command, { kind: "refused", reason: expect.stringContaining("attach_environment") }]);
    expect(r.route("Read", { file_path: "proj/who" })).toEqual(beta);
    expect(r.route("Write", { file_path: "./out.txt", content: "x" })).toEqual(beta);
    expect(r.route("Glob", { pattern: "*.ts" })).toEqual(beta);
    expect(r.route("Grep", { pattern: "x" })).toEqual(beta);
    // An absolute path or `~` means the attached computer's too, as its tree path; one outside its home folder is its disk's (`disk/Beta/…`),
    // served as a command there reads it, and never run here.
    expect(r.route("Read", { file_path: "/Users/beta/proj/who" })).toEqual(betaIn({ file_path: "home/Beta/proj/who" }));
    expect(r.route("Read", { file_path: "~/proj/who" })).toEqual(betaIn({ file_path: "home/Beta/proj/who" }));
    expect(r.route("Write", { file_path: "/Users/beta/out.txt", content: "x" })).toEqual(betaIn({ file_path: "home/Beta/out.txt", content: "x" }));
    expect(r.route("Read", { file_path: "/etc/hosts" })).toEqual(betaIn({ file_path: "disk/Beta/etc/hosts" }));
    expect(r.route("Write", { file_path: "/etc/hosts", content: "x" })).toEqual(betaIn({ file_path: "disk/Beta/etc/hosts", content: "x" }));
    expect(r.route("Edit", { file_path: "/var/log/app.log", old_string: "a", new_string: "b" })).toEqual(betaIn({ file_path: "disk/Beta/var/log/app.log", old_string: "a", new_string: "b" }));
    // Another computer's home is not this path's on Beta: it is just a path on Beta's disk.
    expect(r.route("Read", { file_path: "/Users/alpha/x" })).toEqual(betaIn({ file_path: "disk/Beta/Users/alpha/x" }));
    // A search outside the home folder searches Beta's disk there.
    expect(r.route("Glob", { pattern: "/etc/*.conf" })).toEqual(betaIn({ pattern: "*.conf", path: "disk/Beta/etc" }));
    expect(r.route("Grep", { pattern: "x", path: "/var/log" })).toEqual(betaIn({ pattern: "x", path: "disk/Beta/var/log" }));
    // A search pattern or glob written as a disk path names Beta's disk (not home): its fixed folder is the tree path.
    expect(r.route("Glob", { pattern: "disk/Beta/etc/*.conf" })).toEqual({ kind: "other", computer: "Beta", online: true });
    expect(router("by-folder").route("Glob", { pattern: "disk/Beta/etc/*.conf" })).toEqual({ kind: "local" });
    // A `disk/…` path the model wrote itself is the same thing (and only in an attached session).
    expect(r.route("Read", { file_path: "disk/Beta/etc/hosts" })).toEqual({ kind: "other", computer: "Beta", online: true });
    expect(router("by-folder").route("Read", { file_path: "disk/Beta/etc/hosts" })).toEqual({ kind: "local" });
    expect(router(undefined).route("Read", { file_path: "/etc/hosts" })).toEqual({ kind: "local" });
    // The places MOSS named to the session open here, though the same path may exist on Beta; this computer is also home/Alpha/….
    expect(r.route("Read", { file_path: "home/Alpha/received/file.txt" })).toEqual({ kind: "here", input: { file_path: "/home/Alpha/received/file.txt" } });
    expect(r.route("Read", { file_path: "/engine/scratch/luna/out.txt" })).toEqual({ kind: "local" });
    expect(r.route("Read", { file_path: "/engine/sdk/projects/k/s_1/tool-results/a.txt" })).toEqual({ kind: "local" });
    expect(r.route("Write", { file_path: "/engine/scratch/luna/note.md", content: "x" })).toEqual({ kind: "local" });
    // A search's absolute folder or pattern is Beta's: its fixed folder becomes the tree path.
    expect(r.route("Glob", { pattern: "/Users/beta/proj/*.ts" })).toEqual(betaIn({ pattern: "*.ts", path: "home/Beta/proj" }));
    expect(r.route("Grep", { pattern: "x", path: "/Users/beta/proj" })).toEqual(betaIn({ pattern: "x", path: "home/Beta/proj" }));
    expect(r.route("Glob", { pattern: "/engine/scratch/luna/*.md" })).toEqual({ kind: "local" });
    // A workdir: absolute or `~` is Beta's folder; one outside its home is refused in the runtime's words.
    expect(r.route("Bash", { command: "ls", workdir: "/Users/beta/proj" })).toEqual(betaAt("home/Beta/proj"));
    expect(r.route("Bash", { command: "ls", workdir: "~" })).toEqual(betaAt("home/Beta"));
    expect(r.route("Bash", { command: "ls", workdir: "/etc" })).toMatchObject({ kind: "refused", reason: expect.stringMatching(/^cd to '\/etc' was refused: /) });
    for (const [tool, input] of [
      ["Read", { file_path: "home/Gamma/proj/who" }], ["Edit", { file_path: "home/Gamma/x" }],
      ["Grep", { pattern: "x", glob: "home/Gamma/src/*.ts" }], ["Glob", { pattern: "home/Gamma/*.md" }],
      ["Write", { file_path: "disk/Gamma/tmp/out", content: "x" }],
    ] as const) expect(r.route(tool, input)).toEqual({ kind: "refused", reason: "That is on Gamma. Call attach_environment with Gamma first." });
    expect(r.route("Read", { file_path: "home/Alpha/x" })).toMatchObject({ kind: "refused", reason: expect.stringContaining("on Alpha") });
    expect(r.route("Read", { file_path: "home/Nobody/x" }).kind).toBe("refused");
    for (const local of ["Monitor", "PowerShell", "AppScreenshot", "PluginInstall", "PluginStatus"]) {
      expect(r.route(local, {})).toMatchObject({ kind: "refused", reason: expect.stringContaining("attach_environment with Alpha") });
    }
    // With the engine keeping such commands (`far-commands.ts`), a watch runs where the session is attached.
    const watches = new TreeRouter({
      directory: { self: () => "Alpha", get: (n) => (NAMES.includes(n) ? { name: n, aliases: [], online: true, level: "ask-risky" as never, home: homeOf(n), os: "macos" as never } : undefined) },
      resolve: (path) => ({ computer: path.split("/")[1]!, path: `/${path}` }), names: () => NAMES, toTreePath, far: () => ({}) as never,
    }, LUNA, { shell: "attached", attached: "Beta" });
    expect(watches.route("Monitor", { command: "tail -f log" })).toMatchObject({ kind: "other", computer: "Beta", cwd: "home/Beta" });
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

  test("an attached environment that is off is `other` and offline (the driver answers environment offline); it is never swapped for another", () => {
    const r = router("attached", ["Beta"]);
    r.attach("Beta");
    expect(r.route("Bash", { command: "ls" })).toEqual({ kind: "other", computer: "Beta", online: false, cwd: "home/Beta" });
    expect(r.route("Read", { file_path: "x" })).toEqual({ kind: "other", computer: "Beta", online: false, cwd: "home/Beta" });
    expect(r.attachedTo).toBe("Beta");
  });

  test("a call naming another environment needs attachment; an unknown one is refused; by-folder has none", () => {
    const r = router("attached");
    r.attach("Beta");
    for (const computer of ["Gamma", "Alpha"]) {
      for (const tool of ["Bash", "Read"]) expect(r.route(tool, { command: "ls", file_path: "x" }, { computer })).toEqual({ kind: "refused", reason: `That is on ${computer}. Call attach_environment with ${computer} first.` });
    }
    const unknown = r.route("Bash", { command: "ls" }, { computer: "Nowhere" });
    expect(unknown).toMatchObject({ kind: "refused", reason: expect.stringContaining("no environment is called Nowhere (the environments: Alpha, Beta, Gamma)") });
    expect(r.attachedTo).toBe("Beta");
    expect(router("by-folder").route("Bash", { command: "ls" }, { computer: "Beta" }).kind).toBe("refused");
  });

  test("by-folder is what it was: a leading cd picks the environment", () => {
    const r = router("by-folder");
    expect(r.route("Bash", { command: "cd home/Beta/proj && ls" })).toEqual({ kind: "other", computer: "Beta", online: true });
    expect(r.route("Bash", { command: "ls" })).toEqual({ kind: "local" });
    expect(r.attachedTo).toBe("Alpha");
  });

  test("a session made from another starts on the environment it is given", () => {
    const r = new TreeRouter({
      directory: { self: () => "Alpha", get: (n) => (NAMES.includes(n) ? { name: n, aliases: [], online: true, level: "ask-risky" as never } : undefined) },
      resolve: (p) => ({ computer: p.split("/")[1]!, path: `/${p}` }), names: () => NAMES,
    }, LUNA, { shell: "attached", attached: "Gamma" });
    expect(r.route("Bash", { command: "ls" })).toEqual({ kind: "other", computer: "Gamma", online: true, cwd: "home/Gamma" });
  });
});

describe("what a session is taught", () => {
  test("attached mode leaves routing out of memory and by-folder keeps its own words", () => {
    const base = { computer: "Alpha", scratch: "/s" };
    const attached = otherComputersLine({ ...base, shell: "attached" });
    expect(attached).toBe("");
    // Attached mode never speaks of a live folder, whether or not this computer can make one: nothing is mounted for it.
    const mounted = otherComputersLine({ ...base, shell: "attached", mount: { writeNote: "the project's folder" } });
    expect(mounted).toBe(attached);
    expect(mounted).not.toMatch(/live folder|\/s\/home\/<Computer>\//);
    expect(mounted).not.toContain("start the command with");
    // By-folder, and nothing said: the same text, still teaching `cd home/<Computer>/…` and not the attach tools.
    expect(otherComputersLine({ ...base, shell: "by-folder" })).toBe(otherComputersLine(base));
    expect(otherComputersLine(base)).toContain("A shell command that starts with `cd home/…` into another environment runs in that environment");
    expect(otherComputersLine(base)).not.toContain("attach_environment");
    expect(otherComputersLine({ ...base, mount: {} })).toContain("start the command with `cd home/<Environment>/…`");
  });

  test("a failed command that names another environment's path says how to reach it in each mode", () => {
    const by = elsewhereHint("cat home/Beta/work/a.txt", "Alpha", NAMES);
    expect(by).toContain("Run it there (`cd home/Beta/work && <command>`)");
    const attached = elsewhereHint("cat home/Beta/work/a.txt", "Alpha", NAMES, "attached");
    expect(attached).toContain("attach_environment");
    expect(attached).toContain("transfer_files");
    expect(attached).toContain("Attach to Beta (attach_environment) to run it there, or use transfer_files.");
    expect(attached).not.toMatch(PER_CALL_COMPUTER);
    expect(attached).not.toMatch(/live folder|in your shell/);
    expect(attached).not.toContain("cd home/Beta/work");
  });

  test("no text of an attached session teaches naming an environment for a call: only attach_environment and transfer_files", async () => {
    // The hint after a failed command that names another computer's path.
    const hint = elsewhereHint("cat home/Beta/work/a.txt", "Alpha", NAMES, "attached")!;
    expect(hint).toContain("attach_environment");
    expect(hint).toContain("transfer_files");
    expect(hint).not.toMatch(PER_CALL_COMPUTER);
    // The refusal of a workdir that is another computer's folder.
    // (attached to another computer: on this one a call is the runtime's own and has no such refusal)
    const onBeta = router("attached");
    onBeta.attach("Beta");
    const refused = onBeta.route("Bash", { command: "ls", workdir: "home/Gamma/proj" });
    expect(refused.kind).toBe("refused");
    const reason = (refused as { reason: string }).reason;
    expect(reason).toContain("on Gamma");
    expect(reason).toContain("attach_environment");
    expect(reason).not.toContain("\n");
    expect(reason).not.toMatch(PER_CALL_COMPUTER);
    // The devices block owns the rule. Only the tool describes how to switch.
    const devices = devicesBlock("Alpha", undefined, false, true);
    expect(devices).toContain("session host, online, attached");
    expect(devices).toContain("plugin tools and browser tabs only on the attached environment");
    expect(devices).not.toContain("attach_environment");
    expect(devicesBlock("Alpha", undefined, false, false)).toContain("A plugin tool that takes a `computer` field says where it runs.");
    expect(devices).not.toContain("Where a tool takes");
    expect(devices).not.toMatch(PER_CALL_COMPUTER);
    // The tools' own texts: descriptions, parameter texts and every answer.
    const here = router("attached");
    const tools = computerTools({
      router: here,
      directory: { self: () => "Alpha", get: (n: string) => (NAMES.includes(n) ? { name: n, aliases: [], online: n !== "Gamma", level: "ask-risky", home: homeOf(n), os: "macos" } : undefined) } as never,
      names: () => NAMES,
      transfer: async () => ({ text: "Copied.", isError: false }),
    });
    const said: string[] = [];
    for (const t of tools) said.push(t.name, t.description, JSON.stringify(t.inputSchema));
    const by = (name: string) => tools.find((t) => t.name === name)!;
    for (const answer of [
      await by("list_environments").run({}),
      await by("attach_environment").run({ environment_id: "Beta" }),
      await by("attach_environment").run({ environment_id: "Alpha" }),
      await by("attach_environment").run({ environment_id: "Gamma" }),
      await by("attach_environment").run({ environment_id: "Nowhere" }),
      await by("attach_environment").run({}),
      await by("attach_environment").run({ environment_id: "Alpha", folder: "proj" }),
      await by("transfer_files").run({}),
      await by("transfer_files").run({ from: "a", to: "b" }),
    ]) said.push(answer.text);
    for (const text of said) expect([text, PER_CALL_COMPUTER.test(text)]).toEqual([text, false]);
    expect(by("attach_environment").description).toContain("across turns until you switch again");
    expect(by("transfer_files").description).toContain("between environments");
    expect(said.join("\n")).toContain("Call attach_environment with Alpha to work there again.");
  });
  test("no text an attached agent reads says environment for an environment (computer use, the computer_offline code and a plugin's `computer` field aside)", async () => {
    /** The word, once what is not about an environment is taken out. */
    const COMPUTER_WORD = /\bcomputers?\b/i;
    const strip = (t: string) => t.replace(/computer use/gi, "").replace(/computer_offline/g, "").replace(/a `computer` field/g, "");
    const said: string[] = [];
    said.push(otherComputersLine({ computer: "Alpha", scratch: "/s", shell: "attached" }));
    said.push(devicesBlock("Alpha", [{ name: "Alpha", online: true, os: "macos", main: true }, { name: "Beta", online: false }], false, true));
    said.push(elsewhereHint("cat home/Beta/work/a.txt", "Alpha", NAMES, "attached")!);
    const onBeta = router("attached");
    onBeta.attach("Beta");
    said.push((onBeta.route("Bash", { command: "ls", workdir: "home/Gamma/proj" }) as { reason: string }).reason);
    said.push((onBeta.route("Bash", { command: "ls" }, { computer: "Nowhere" }) as { reason: string }).reason);
    said.push((onBeta.route("Read", { file_path: "home/Nowhere/x" }) as { reason: string }).reason);
    const here = router("attached");
    const tools = computerTools({
      router: here,
      directory: { self: () => "Alpha", get: (n: string) => (NAMES.includes(n) ? { name: n, aliases: [], online: n !== "Gamma", level: "ask-risky", home: homeOf(n), os: "macos" } : undefined) } as never,
      names: () => NAMES,
      transfer: async () => ({ text: "Copied.", isError: false }),
      checkFolder: async () => "home/Beta/nope isn't a folder there.",
    });
    for (const t of tools) said.push(t.description, JSON.stringify(t.inputSchema));
    const by = (name: string) => tools.find((t) => t.name === name)!;
    for (const input of [{ environment_id: "Beta" }, { environment_id: "Beta", folder: "nope" }, { environment_id: "Alpha" }, { environment_id: "Gamma" }, { environment_id: "Nowhere" }, { environment_id: "Beta", strict_match: true }, { list_index: 7 }, {}, { environment_id: "Alpha", folder: "proj" }, { environment_id: "Beta", list_index: 0 }]) {
      said.push((await by("attach_environment").run(input)).text);
    }
    said.push((await by("list_environments").run({})).text);
    said.push((await by("transfer_files").run({})).text);
    for (const text of said) expect([text, COMPUTER_WORD.test(strip(text))]).toEqual([text, false]);
  });

  test("legacy targets may confirm the current attachment including its folder", () => {
    const r = router("attached");
    r.attach("Beta", "home/Beta/src");
    expect(r.route("Write", { file_path: "file" }, { computer: "Beta" })).toMatchObject({ kind: "other", computer: "Beta", cwd: "home/Beta/src" });
  });
});
