// MossExecTools (`src/exec-tools/`): exec_command, write_stdin and apply_patch, here (real shell processes through a test starter; the
// real runtime patch writer) and on another computer (through a fake door that implements `ExecSession.attached`).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import type { ExecSession } from "../../src/contracts/exec-tools";
import { createMossExecTools, fencedLocalStarter, GIT_BASH_MISSING, type LocalRun, type LocalStarter, POWERSHELL_REFUSED, TTY_NOTE } from "../../src/exec-tools";
import type { CommandHandle } from "../../src/exec-tools/table";
import { mossExecToolsFor } from "../../src/exec-tools/wire";
import { openSandbox } from "../../src/fence/open-level";
import { TOOL_INPUT_CLOSED } from "../../src/tree/tool-input";
import type { RoutedCall, RoutedFiles, RoutedOutcome, RoutedStart } from "../../src/tree/door";
import type { TreeFiles } from "../../src/tree/tools";

const dirs: string[] = [];
const dir = (): string => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "exec-tools-")));
  dirs.push(d);
  return d;
};
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A real shell process, with no sandbox: the table and the tools are what these rows are about. */
const shStarter: LocalStarter = (run) => async (ctx) => {
  const proc = Bun.spawn(["/bin/sh", "-c", run.command], { cwd: run.cwd, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } });
  const pump = async (s: ReadableStream<Uint8Array>, stream: "stdout" | "stderr") => {
    const reader = s.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      ctx.onOutput(value, stream);
    }
  };
  const reading = Promise.all([pump(proc.stdout, "stdout"), pump(proc.stderr, "stderr")]);
  let stopped = false;
  ctx.signal.addEventListener("abort", () => { stopped = true; proc.kill(); }, { once: true });
  const handle: CommandHandle = {
    input: async (data, eof) => { if (data.length > 0) { proc.stdin.write(data); await proc.stdin.flush(); } if (eof) await proc.stdin.end(); },
    stop: () => { stopped = true; proc.kill(); },
    done: proc.exited.then(async (code) => { await reading; return stopped ? { code: null, why: "stopped" as const } : { code, why: "exited" as const }; }),
  };
  return handle;
};

function tools(extra: { sandbox?: (s: ExecSession) => { filesystem?: { allowWrite?: string[] } } | undefined; checkPath?: (session: string, path: string, access: "read" | "write") => string | undefined } = {}) {
  return createMossExecTools({
    local: shStarter, engineStartId: "e1",
    patch: { tempDir: () => dir(), home: dir(), ...extra },
  });
}
const signal = () => new AbortController().signal;
const here = (folder: string): ExecSession => ({ id: "s1", folder });

describe("exec_command here", () => {
  test("a command's output, its exit code and its wall time", async () => {
    const t = tools();
    const r = await t.exec_command(here(dir()), { cmd: "echo hello; echo oops >&2; exit 3" }, signal());
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/^Wall time: \d+\.\d\d seconds\nProcess exited with code 3\nOutput:\n/);
    expect(r.text).toContain("hello");
    expect(r.text).toContain("oops");
  });

  test("workdir runs it there; a folder that isn't there is refused with the runtime's own words", async () => {
    const t = tools();
    const folder = dir();
    mkdirSync(join(folder, "sub"));
    const ok = await t.exec_command(here(folder), { cmd: "pwd", workdir: "sub" }, signal());
    expect(ok.text).toContain(join(folder, "sub"));
    const bad = await t.exec_command(here(folder), { cmd: "pwd", workdir: "nope" }, signal());
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("failed: no such folder");
  });

  test("a long-running command is continued by write_stdin with its session ID, and ended commands are told once", async () => {
    const t = tools();
    const s = here(dir());
    const first = await t.exec_command(s, { cmd: "echo one; sleep 0.6; echo two", yield_time_ms: 150 }, signal());
    const id = /Process running with session ID (\d+)/.exec(first.text)?.[1];
    expect(id).toBeDefined();
    expect(first.text).toContain("one");
    expect(first.text).not.toContain("two");
    const next = await t.write_stdin(s, { session_id: Number(id), chars: "", yield_time_ms: 3000 }, signal());
    expect(next.text).toContain("Process exited with code 0");
    expect(next.text).toContain("two");
    expect(next.text).not.toContain("one");
    const again = await t.write_stdin(s, { session_id: Number(id) }, signal());
    expect(again.isError).toBe(true);
    expect(again.text).toBe(`no command with session ID ${id} is running (it ended); nothing is running`);
  });

  test("a command that reads its input answers, and eof lets one that reads to the end finish", async () => {
    const t = tools();
    const s = here(dir());
    const ask = await t.exec_command(s, { cmd: `read name; echo "hello $name"; exec sleep 5`, yield_time_ms: 100 }, signal());
    const id = Number(/session ID (\d+)/.exec(ask.text)![1]);
    const reply = await t.write_stdin(s, { session_id: id, chars: "moss\n", yield_time_ms: 1000 }, signal());
    expect(reply.text).toContain("hello moss");
    expect(reply.text).toContain(`Process running with session ID ${id}`);
    const sorter = await t.exec_command(s, { cmd: "sort", yield_time_ms: 50 }, signal());
    const sid = Number(/session ID (\d+)/.exec(sorter.text)![1]);
    const done = await t.write_stdin(s, { session_id: sid, chars: "b\na\n", eof: true, yield_time_ms: 3000 }, signal());
    expect(done.text).toContain("Process exited with code 0");
    expect(done.text).toMatch(/Output:\na\nb/);
    await t.close("s1");
  });

  test("max_output_tokens cuts a long output from the middle and says so", async () => {
    const t = tools();
    const r = await t.exec_command(here(dir()), { cmd: "yes x | head -c 100000", max_output_tokens: 100 }, signal());
    expect(r.text).toContain("characters cut from the middle (max_output_tokens is 100)");
    expect(r.text.length).toBeLessThan(1000);
  });

  test("an unknown id gets one line naming what is running", async () => {
    const t = tools();
    const s = here(dir());
    expect((await t.write_stdin(s, { session_id: 9 }, signal())).text).toBe("no command with session ID 9 is running; nothing is running");
    const run = await t.exec_command(s, { cmd: "exec sleep 5", yield_time_ms: 50 }, signal());
    const id = /session ID (\d+)/.exec(run.text)![1];
    expect((await t.write_stdin(s, { session_id: 99 }, signal())).text).toBe(`no command with session ID 99 is running; running now: ${id} (exec sleep 5)`);
    // Another session's id is unknown to this one.
    expect((await t.write_stdin({ id: "other", folder: s.folder }, { session_id: Number(id) }, signal())).isError).toBe(true);
    await t.close("s1");
  });

  test("tty and login are said not to be available, never silently ignored", async () => {
    const t = tools();
    const r = await t.exec_command(here(dir()), { cmd: "true", tty: true }, signal());
    expect(r.text).toContain(TTY_NOTE);
  });

  test("shell \"powershell\" on macOS and Linux is refused in one line, and nothing runs", async () => {
    const ran: LocalRun[] = [];
    for (const platform of ["linux", "darwin"] as const) {
      const t = createMossExecTools({ local: (run) => { ran.push(run); return shStarter(run); }, platform, patch: { tempDir: () => dir(), home: dir() } });
      const r = await t.exec_command(here(dir()), { cmd: "Get-ChildItem", shell: "powershell" }, signal());
      expect(r).toEqual({ text: POWERSHELL_REFUSED, isError: true });
      expect(r.text.includes("\n")).toBe(false);
    }
    expect(ran).toEqual([]);
  });

  test("shell \"bash\" on macOS and Linux runs as with none, with no note; a shell that is neither is refused", async () => {
    const t = tools();
    const r = await t.exec_command(here(dir()), { cmd: "echo ok", shell: "bash", yield_time_ms: 2_000 }, signal());
    expect(r.text).toContain("Process exited with code 0");
    expect(r.text).not.toContain("(shell");
    const bad = await t.exec_command(here(dir()), { cmd: "echo ok", shell: "zsh" }, signal());
    expect(bad).toEqual({ text: 'exec_command: shell is "bash" or "powershell", not "zsh".', isError: true });
  });

  test("on Windows: Windows PowerShell by default and when asked; Git Bash only when bash is named; with no Git Bash, bash named is one line and nothing runs", async () => {
    const asked: Array<LocalRun["shell"]> = [];
    const make = (gitBash: boolean) => createMossExecTools({
      local: (run) => async (ctx) => { asked.push(run.shell); ctx.onOutput("ran\n", "stdout"); return { input: async () => {}, stop: () => {}, done: Promise.resolve({ code: 0, why: "exited" as const }) }; },
      platform: "win32", gitBash: () => gitBash, patch: { tempDir: () => dir(), home: dir() },
    });
    const withBash = make(true);
    // No shell named: the fenced run is asked for PowerShell, and the answer carries no note about it.
    const plain = await withBash.exec_command(here(dir()), { cmd: "Get-ChildItem" }, signal());
    expect(plain.text).toContain("Process exited with code 0");
    expect(plain.text).not.toContain("Git Bash");
    expect((await withBash.exec_command(here(dir()), { cmd: "Get-Date", shell: "PowerShell" }, signal())).text).toContain("Process exited with code 0");
    expect((await withBash.exec_command(here(dir()), { cmd: "ls -la", shell: "bash" }, signal())).text).toContain("Process exited with code 0");
    expect(asked).toEqual(["powershell", "powershell", "bash"]);
    const noBash = make(false);
    // No Git Bash: no shell named still runs (PowerShell); bash named is answered in one line, and nothing runs.
    expect((await noBash.exec_command(here(dir()), { cmd: "dir" }, signal())).text).toContain("Process exited with code 0");
    const named = await noBash.exec_command(here(dir()), { cmd: "ls", shell: "bash" }, signal());
    expect(named).toEqual({ text: GIT_BASH_MISSING, isError: true });
    expect(named.text.includes("\n")).toBe(false);
    expect(asked).toEqual(["powershell", "powershell", "bash", "powershell"]);
  });

  test("close ends every command of the session", async () => {
    const t = tools();
    const s = here(dir());
    const run = await t.exec_command(s, { cmd: "exec sleep 30", yield_time_ms: 50 }, signal());
    const id = Number(/session ID (\d+)/.exec(run.text)![1]);
    await t.close("s1");
    expect((await t.write_stdin(s, { session_id: id }, signal())).isError).toBe(true);
  });
});

const wrap = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");

test("on Windows a command and an agent's terminal run as the person where the session has no sandbox, set up or not; in the sandbox at the other levels", async () => {
  const seen: Array<boolean | undefined> = [];
  const at = (available: boolean, sandbox: ReturnType<typeof openSandbox>) => fencedLocalStarter({
    spawner: { available, run: async (r) => { seen.push(r.network); return { kind: "exited", code: 0, stdout: "", stderr: "" } as never; } },
    caller: (session) => ({ kind: "session", sessionId: session, sessionKind: "agent" }) as never, env: () => ({}), sandbox: () => sandbox,
  })({ session: "s1", command: "Set-Content a.txt x", cwd: tmpdir(), shell: "powershell" })({ signal: signal(), onOutput: () => {} } as never);
  for (const available of [true, false]) expect(await (await at(available, openSandbox())).done).toEqual({ code: 0, why: "exited" });
  expect(await (await at(true, { enabled: true })).done).toEqual({ code: 0, why: "exited" });
  await expect(at(false, { enabled: true })).rejects.toThrow("can't be started");
  expect(seen).toEqual([true, true, undefined]);
});

describe.skipIf(process.platform === "win32")("a session with no sandbox at its level", () => {
  test("exec_command's explicit timeout ends the command independently of the wait for output", async () => {
    const folder = dir(), home = dir();
    const t = mossExecToolsFor({ mossHome: home, userHome: home, sandboxOf: () => openSandbox(), rootsOf: () => [folder] });
    try {
      const r = await t.exec_command(here(folder), { cmd: "sleep 3", timeout: 50, yield_time_ms: 2000 }, signal());
      expect(r.text).toContain("ran past its time limit");
    } finally { await t.close("s1"); }
  });

  test("its command's TMPDIR leaves room for a Unix socket: a program listens on one with a 40-character name, under a temp folder as long as macOS's own", async () => {
    const folder = dir(), home = dir(), was = process.env.TMPDIR;
    // 49 characters, like `/var/folders/<2>/<30>/T/`. A folder of this row alone.
    const short = mkdtempSync("/tmp/mx-row-"); dirs.push(short);
    const long = join(short, "t".repeat(49 - short.length - 2)); mkdirSync(long);
    process.env.TMPDIR = long;
    const t = mossExecToolsFor({ mossHome: home, userHome: home, sandboxOf: () => openSandbox(), rootsOf: () => [folder] });
    try {
      // perl hands the path to the system as it is (Bun finds a way round a long one).
      const script = 'use Socket; my $p = "$ENV{TMPDIR}/$ARGV[0]"; socket(my $s, PF_UNIX, SOCK_STREAM, 0) or die; bind($s, sockaddr_un($p)) or die "bind: $!"; listen($s, 1) or die; -S $p or die "no socket at $p"; print "listening\\n";';
      const name = `${"s".repeat(35)}.sock`;
      const r = await t.exec_command(here(folder), { cmd: `perl -e '${script}' ${name}`, yield_time_ms: 5000 }, signal());
      expect(name).toHaveLength(40);
      expect(r.text).toContain("listening");
    } finally {
      if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was;
      await t.close("s1");
    }
  });

  test("its command runs in any folder and takes input, and its patch lands there too", async () => {
    const folder = dir(), elsewhere = dir(), home = dir();
    const t = mossExecToolsFor({ mossHome: home, userHome: home, sandboxOf: () => openSandbox(), rootsOf: () => [folder] });
    try {
      const out = join(elsewhere, "written.txt");
      const r = await t.exec_command(here(folder), { cmd: `read x; echo "$x" > '${out}'; cat '${out}'`, yield_time_ms: 250 }, signal());
      const id = /session ID (\d+)/.exec(r.text)?.[1];
      expect([r.isError, id !== undefined]).toEqual([false, true]);
      const end = await t.write_stdin(here(folder), { session_id: Number(id), chars: "hello\n" }, signal());
      expect([end.isError, end.text.includes("hello"), readFileSync(out, "utf8")]).toEqual([false, true, "hello\n"]);
      const p = await t.apply_patch(here(folder), { input: wrap(`*** Add File: ${join(elsewhere, "patched.txt")}`, "+new") }, signal());
      expect([p.isError, readFileSync(join(elsewhere, "patched.txt"), "utf8")]).toEqual([false, "new\n"]);
    } finally { await t.close("s1"); }
  });
});

describe("apply_patch here", () => {
  test("a local patch resolves the whole patch first, including a move to another environment", async () => {
    const folder = dir();
    const t = tools({ sandbox: () => ({ filesystem: { allowWrite: [folder] } }) });
    const target = join(folder, "file.txt");
    const s = { ...here(folder), localPatchPath(path: string) {
      if (path.startsWith("home/Studio/")) throw new Error("That is on Studio. Call attach_environment with Studio first.");
      return path === "home/Laptop/file.txt" ? target : path;
    } };
    expect((await t.apply_patch(s, { input: wrap("*** Add File: home/Laptop/file.txt", "+original") }, signal())).isError).toBe(false);
    const bad = await t.apply_patch(s, { input: wrap("*** Add File: first.txt", "+one", "*** Update File: home/Laptop/file.txt", "*** Move to: home/Studio/new.txt", "-original", "+changed") }, signal());
    expect(bad).toMatchObject({ isError: true, text: expect.stringContaining("attach_environment with Studio") });
    expect(existsSync(join(folder, "first.txt"))).toBe(false);
    expect(readFileSync(target, "utf8")).toBe("original\n");
  });

  test("add, update, move and delete in one patch, answered in Codex's words", async () => {
    const folder = dir();
    writeFileSync(join(folder, "u.txt"), "one\ntwo\n");
    writeFileSync(join(folder, "m.txt"), "x\ny\n");
    writeFileSync(join(folder, "d.txt"), "gone\n");
    const t = tools({ sandbox: () => ({ filesystem: { allowWrite: [folder] } }) });
    const r = await t.apply_patch(here(folder), { input: wrap("*** Add File: sub/a.txt", "+new", "*** Update File: u.txt", "-two", "+TWO", "*** Update File: m.txt", "*** Move to: moved.txt", " x", "-y", "+Y", "*** Delete File: d.txt") }, signal());
    expect(r).toEqual({ text: "Success. Updated the following files:\nA sub/a.txt\nM u.txt\nM moved.txt\nD d.txt", isError: false });
    expect(readFileSync(join(folder, "sub/a.txt"), "utf8")).toBe("new\n");
    expect(readFileSync(join(folder, "u.txt"), "utf8")).toBe("one\nTWO\n");
    expect(readFileSync(join(folder, "moved.txt"), "utf8")).toBe("x\nY\n");
    expect([existsSync(join(folder, "m.txt")), existsSync(join(folder, "d.txt"))]).toEqual([false, false]);
  });

  test("a patch whose context no longer matches writes nothing and names the hunk", async () => {
    const folder = dir();
    writeFileSync(join(folder, "a.txt"), "a\n");
    writeFileSync(join(folder, "b.txt"), "x\n");
    const t = tools({ sandbox: () => ({ filesystem: { allowWrite: [folder] } }) });
    const r = await t.apply_patch(here(folder), { input: wrap("*** Update File: a.txt", "-a", "+A", "*** Update File: b.txt", "-nope", "+z") }, signal());
    expect(r.isError).toBe(true);
    expect(r.text).toContain("chunk 1");
    expect(r.text).toContain("b.txt");
    expect(r.text).toContain("Nothing was changed");
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("a\n");
  });

  test("a file's CRLF, byte-order mark and missing final newline stay", async () => {
    const folder = dir();
    writeFileSync(join(folder, "w.txt"), "﻿a\r\nb");
    const t = tools({ sandbox: () => ({ filesystem: { allowWrite: [folder] } }) });
    await t.apply_patch(here(folder), { input: wrap("*** Update File: w.txt", "-a", "+A", " b") }, signal());
    expect(readFileSync(join(folder, "w.txt"), "utf8")).toBe("﻿A\r\nb");
  });

  test("a path outside the write roots is refused and nothing is written", async () => {
    const folder = dir();
    const outside = dir();
    const t = tools({ sandbox: () => ({ filesystem: { allowWrite: [folder] } }) });
    const r = await t.apply_patch(here(folder), { input: wrap("*** Add File: ok.txt", "+x", `*** Add File: ${join(outside, "no.txt")}`, "+y") }, signal());
    expect(r.isError).toBe(true);
    expect(existsSync(join(folder, "ok.txt"))).toBe(false);
    expect(existsSync(join(outside, "no.txt"))).toBe(false);
  });

  test("MOSS's own look at a path can refuse it", async () => {
    const folder = dir();
    const t = tools({ sandbox: () => ({ filesystem: { allowWrite: [folder] } }), checkPath: (_s, p) => (p.endsWith("secret.txt") ? "that's a key file" : undefined) });
    const r = await t.apply_patch(here(folder), { input: wrap("*** Add File: secret.txt", "+x") }, signal());
    expect(r).toMatchObject({ isError: true });
    expect(r.text).toContain("that's a key file");
    expect(existsSync(join(folder, "secret.txt"))).toBe(false);
  });

  test("text that isn't a patch is refused plainly", async () => {
    const r = await tools().apply_patch(here(dir()), { input: "just words" }, signal());
    expect(r.isError).toBe(true);
    expect(r.text).toContain("apply_patch format");
  });
});

// ------------------------------------------------------------------------------------------------------------------------------
// Another computer, through a fake door that implements `ExecSession.attached` as `TreeDoor.startRoutedCall` / `patchFiles` do.
// ------------------------------------------------------------------------------------------------------------------------------

class FakeRun {
  calls: RoutedCall[] = [];
  inputs: Array<{ data: string; eof: boolean }> = [];
  signal: AbortSignal | undefined;
  emit: ((chunk: string, stream?: "stdout" | "stderr") => void) | undefined;
  end: ((o: RoutedOutcome) => void) | undefined;
  closed = false;
}

function door(computer: string, folder: string, run: FakeRun, files?: TreeFiles): NonNullable<ExecSession["attached"]> {
  return {
    computer, folder,
    run: async () => ({ kind: "answered", text: "", isError: false }),
    start: async (call, opts): Promise<RoutedStart> => {
      run.calls.push(call);
      run.signal = opts.signal;
      const enc = new TextEncoder();
      run.emit = (chunk, stream = "stdout") => opts.onOutput(enc.encode(chunk), stream);
      const done = new Promise<RoutedOutcome>((resolve) => { run.end = resolve; });
      void done.then(() => { run.closed = true; });
      opts.signal.addEventListener("abort", () => run.end?.({ kind: "answered", text: "", isError: false, raw: { code: null, aborted: true } }), { once: true });
      return {
        done,
        input: async (data, eof = false) => {
          if (run.closed) throw new Error(TOOL_INPUT_CLOSED);
          run.inputs.push({ data: typeof data === "string" ? data : new TextDecoder().decode(data), eof });
        },
      };
    },
    files: async (): Promise<RoutedFiles> => (files === undefined ? { kind: "denied", reason: "no files here" } : { kind: "files", computer, folder, files, resolve: (cwd, p) => posix.normalize(/^home\//.test(p) ? p : posix.join(cwd, p)) }),
  };
}

function memoryFiles(initial: Record<string, string>, failWriteTo?: string): { files: TreeFiles; map: Map<string, string> } {
  const map = new Map(Object.entries(initial));
  const stat = async (path: string) => (map.has(path) ? { path, type: "file" as const, size: map.get(path)!.length, modifiedAt: 0, executable: false } : null);
  const files: TreeFiles = {
    computerOf: () => "Beta",
    stat: stat as TreeFiles["stat"],
    statNoFollow: stat as TreeFiles["statNoFollow"],
    readText: async (p) => { const t = map.get(p); if (t === undefined) throw new Error(`${p} doesn't exist`); return t; },
    writeText: async (p, t) => { if (p === failWriteTo) throw new Error("the holder refused it"); map.set(p, t); },
    remove: async (p) => { map.delete(p); },
  };
  return { files, map };
}

describe("on another environment, through the door", () => {
  test("the command goes to the attached environment as a Bash call with a call id of this engine, its output comes live, and its end is its code", async () => {
    const run = new FakeRun();
    const t = tools();
    const s: ExecSession = { id: "s1", folder: dir(), attached: door("Beta", "home/Beta/proj", run) };
    const pending = t.exec_command(s, { cmd: "make test", workdir: "sub", yield_time_ms: 300, timeout: 9_000_000 }, signal());
    await Bun.sleep(30);
    run.emit?.("building\n");
    const first = await pending;
    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]).toMatchObject({ name: "Bash", input: { command: "make test", workdir: "sub", timeout: 7_200_000 } });
    expect(run.calls[0]!.callId).toMatch(/^exec-s1-e1-\d+$/);
    expect(first.text).toContain("Process running with session ID");
    expect(first.text).toContain("building");
    const id = Number(/session ID (\d+)/.exec(first.text)![1]);
    run.emit?.("ok\n");
    run.end?.({ kind: "answered", text: "ok", isError: true, raw: { stdout: "building\nok\n", stderr: "", code: 2 } });
    const end = await t.write_stdin(s, { session_id: id, yield_time_ms: 500 }, signal());
    expect(end.text).toContain("Process exited with code 2");
    expect(end.text).toContain("ok");
    expect(end.text).not.toContain("building");
  });

  test("a shell named for a command on another environment goes with it (that environment's holder runs or refuses it); with none, none is sent", async () => {
    const run = new FakeRun();
    const t = createMossExecTools({ local: shStarter, engineStartId: "e1", platform: "linux", patch: { tempDir: () => dir(), home: dir() } });
    const s: ExecSession = { id: "s1", folder: dir(), attached: door("Beta", "home/Beta/proj", run) };
    const pending = t.exec_command(s, { cmd: "Get-Date", shell: "PowerShell", yield_time_ms: 300 }, signal());
    await Bun.sleep(30);
    run.end?.({ kind: "answered", text: "", isError: false, raw: { code: 0 } });
    const r = await pending;
    // Not refused here, though this computer is Linux: the shell is the other computer's.
    expect(r.text).not.toContain(POWERSHELL_REFUSED);
    expect(run.calls[0]).toMatchObject({ name: "Bash", input: { command: "Get-Date", shell: "powershell" } });
    const plain = t.exec_command(s, { cmd: "ls", yield_time_ms: 300 }, signal());
    await Bun.sleep(30);
    run.end?.({ kind: "answered", text: "", isError: false, raw: { code: 0 } });
    await plain;
    expect((run.calls.at(-1)!.input as Record<string, unknown>)["shell"]).toBeUndefined();
  });

  test("write_stdin goes to the environment the command started on, after the attachment has changed", async () => {
    const beta = new FakeRun();
    const t = tools();
    const onBeta: ExecSession = { id: "s1", folder: dir(), attached: door("Beta", "home/Beta/p", beta) };
    const started = await t.exec_command(onBeta, { cmd: "cat", yield_time_ms: 60 }, signal());
    const id = Number(/session ID (\d+)/.exec(started.text)![1]);
    // The person attached somewhere else since: the session now says another computer (and a later call here).
    const gamma = new FakeRun();
    const moved: ExecSession = { id: "s1", folder: dir(), attached: door("Gamma", "home/Gamma/p", gamma) };
    const w = t.write_stdin(moved, { session_id: id, chars: "typed\n", eof: true, yield_time_ms: 80 }, signal());
    await Bun.sleep(20);
    beta.emit?.("typed\n");
    await w;
    expect(beta.inputs).toEqual([{ data: "typed\n", eof: true }]);
    expect(gamma.calls).toEqual([]);
  });

  test("close cancels a command there, and nothing is left in the table", async () => {
    const run = new FakeRun();
    const t = tools();
    const s: ExecSession = { id: "s1", folder: dir(), attached: door("Beta", "home/Beta/p", run) };
    const started = await t.exec_command(s, { cmd: "sleep 99", yield_time_ms: 50 }, signal());
    const id = Number(/session ID (\d+)/.exec(started.text)![1]);
    expect(run.signal?.aborted).toBe(false);
    await t.close("s1");
    expect(run.signal?.aborted).toBe(true);
    expect((await t.write_stdin(s, { session_id: id }, signal())).isError).toBe(true);
  });

  test("a link that dropped is said in the holder's plain line, and input after the end is refused", async () => {
    const run = new FakeRun();
    const t = tools();
    const s: ExecSession = { id: "s1", folder: dir(), attached: door("Beta", "home/Beta/p", run) };
    const started = await t.exec_command(s, { cmd: "tail -f log", yield_time_ms: 50 }, signal());
    const id = Number(/session ID (\d+)/.exec(started.text)![1]);
    run.end?.({ kind: "answered", text: "the link to Beta was lost; its command was stopped there", isError: true });
    await Bun.sleep(10);
    const r = await t.write_stdin(s, { session_id: id, chars: "x", yield_time_ms: 100 }, signal());
    expect(r.isError).toBe(true);
    expect(r.text).toContain("the link to Beta was lost; its command was stopped there");
  });

  test("a call the holder or this environment refused says why, and the command isn't left in the table", async () => {
    const t = tools();
    const s: ExecSession = {
      id: "s1", folder: dir(),
      attached: { computer: "Beta", folder: "home/Beta/p", run: async () => ({ kind: "denied", reason: "" }), start: async () => ({ input: async () => {}, done: Promise.resolve({ kind: "denied", reason: "Beta's level is read-only" } as RoutedOutcome) }), files: async () => ({ kind: "denied", reason: "no" }) },
    };
    const r = await t.exec_command(s, { cmd: "rm -rf x", yield_time_ms: 100 }, signal());
    expect(r.isError).toBe(true);
    expect(r.text).toContain("The command could not run: Beta's level is read-only");
    expect((await t.write_stdin(s, { session_id: 1 }, signal())).text).toContain("no command with session ID 1");
  });

  test("a patch goes to that environment's files through the tree, and a half-applied one names what it wrote and what failed", async () => {
    const { files, map } = memoryFiles({ "home/Beta/p/a.txt": "a\n", "home/Beta/p/b.txt": "b\n" }, "home/Beta/p/b.txt");
    const t = tools();
    const s: ExecSession = { id: "s1", folder: dir(), attached: door("Beta", "home/Beta/p", new FakeRun(), files) };
    const ok = await t.apply_patch(s, { input: wrap("*** Add File: n.txt", "+n", "*** Update File: a.txt", "-a", "+A") }, signal());
    expect(ok).toEqual({ text: "Success. Updated the following files:\nA n.txt\nM a.txt", isError: false });
    expect(map.get("home/Beta/p/a.txt")).toBe("A\n");
    const half = await t.apply_patch(s, { input: wrap("*** Update File: a.txt", "-A", "+AA", "*** Update File: b.txt", "-b", "+B") }, signal());
    expect(half.isError).toBe(true);
    expect(half.text).toContain('Already changed: "home/Beta/p/a.txt"');
    expect(half.text).toContain('"home/Beta/p/b.txt" failed (the holder refused it)');
    expect(map.get("home/Beta/p/a.txt")).toBe("AA\n");
    expect(map.get("home/Beta/p/b.txt")).toBe("b\n");
  });

  test("a patch that no longer matches there writes nothing", async () => {
    const { files, map } = memoryFiles({ "home/Beta/p/a.txt": "a\n" });
    const s: ExecSession = { id: "s1", folder: dir(), attached: door("Beta", "home/Beta/p", new FakeRun(), files) };
    const r = await tools().apply_patch(s, { input: wrap("*** Update File: a.txt", "-zzz", "+y") }, signal());
    expect(r.isError).toBe(true);
    expect(r.text).toContain("chunk 1");
    expect(map.get("home/Beta/p/a.txt")).toBe("a\n");
  });
});
