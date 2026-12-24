// The tabs an agent opens: what runs in one, what the person types there, how it ends, and which are whose. The program
// "inside" runs on pipes as the sandboxed runner gives it; "outside" on a real terminal.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_TABS_MAX, AgentTerminals, loginLine, PipeKeys, type AgentTab } from "../../computers/agent-terminals";
import { TerminalTabs } from "../../computers/terminal-tabs";
import type { LocalStarter } from "../../exec-tools/local";
import type { CommandEnd } from "../../exec-tools/table";
import { terminalCall } from "../bridge/terminal";
import { waitFor } from "./world";

setDefaultTimeout(30_000);
const posix = process.platform !== "win32";
let made: AgentTerminals | undefined;
afterEach(() => { made?.closeAll(); made = undefined; });

/** Pipes, as the sandboxed runner gives them. */
const pipes: LocalStarter = (run) => async (ctx) => {
  const p = spawn("/bin/sh", ["-c", run.command], { cwd: run.cwd, stdio: "pipe", detached: true });
  p.stdout.on("data", (c: Buffer) => ctx.onOutput(c, "stdout"));
  p.stderr.on("data", (c: Buffer) => ctx.onOutput(c, "stderr"));
  const kill = () => { try { process.kill(-p.pid!, "SIGTERM"); } catch { /* gone */ } };
  ctx.signal.addEventListener("abort", kill);
  return {
    input: async (d, eof) => { if (d.length > 0) p.stdin.write(d); if (eof) p.stdin.end(); }, stop: kill,
    done: new Promise<CommandEnd>((r) => p.on("close", (code) => r({ code, why: code === null ? "stopped" : "exited" }))),
  };
};

function world() {
  const book = new TerminalTabs();
  const views: AgentTab[][] = [];
  const t = made = new AgentTerminals({ book, inside: pipes, changed: (_s, tabs) => views.push(tabs), shell: (_cwd, command) => ({ cmd: ["/bin/sh", "-c", command], env: { PATH: "/usr/bin:/bin", TERM: "xterm-256color" } }) });
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "moss-tabs-")));
  /** What stands below the line that runs. */
  const text = async (id: string) => (await book.read("s1", id)).text.split("\n$ ").at(-1)!.split("\n").slice(1).join("\n");
  const has = (id: string, words: string) => waitFor(async () => ((await text(id)).includes(words) ? true : undefined), words);
  return { book, views, t, cwd, text, has, open: (command: string, o: { outside?: boolean; tab?: string; session?: string } = {}) => t.open({ session: o.session ?? "s1", title: "A tab", command, cwd, folder: "home/Studio/shop", outside: o.outside ?? false, ...(o.tab === undefined ? {} : { tab: o.tab }) }) };
}

test("a folder its sandbox keeps read-only is said as it starts; what the sandbox says at its end goes to the agent alone, until the tab's next command", async () => {
  const book = new TerminalTabs();
  let end!: (e: CommandEnd) => void;
  const shown: string[] = [];
  const t = made = new AgentTerminals({ book, changed: () => {}, inside: () => async () => ({ input: async () => {}, stop: () => {}, done: new Promise((r) => { end = r; }), readOnlyFolder: "This folder is read-only to this command." }) });
  t.onOutput((o) => shown.push(o.data));
  const id = await t.open({ session: "s1", title: "A tab", command: "make", cwd: "/w", outside: false });
  expect((await book.read("s1", id)).text).toBe("$ make\nThis folder is read-only to this command.");
  end({ code: 0, why: "exited", note: "one line\nanother" });
  await waitFor(() => (book.list("s1")[0]!.running ? undefined : true), "its end");
  const read = await book.read("s1", id);
  expect([read.text, read.note]).toEqual(["$ make\nThis folder is read-only to this command.", "one line\nanother"]);
  expect(`${shown.join("")}${book.kept("s1", id)!.data}`).not.toContain("one line");
  const said = await terminalCall(book, "s1", { do: "read", tab: id }, { mayRead: async () => ({ allowed: true }) });
  expect(said.text).toBe('"A tab", ended with code 0\none line\nanother\n\n$ make\nThis folder is read-only to this command.');
  await t.open({ session: "s1", title: "A tab", command: "make again", cwd: "/w", outside: false, tab: id });
  expect((await book.read("s1", id)).note).toBeUndefined();
  // One that couldn't run at all says why on the tab: there the person looks for it.
  end({ code: null, why: "refused", note: "the command couldn't start" });
  await waitFor(() => (book.list("s1")[0]!.running ? undefined : true), "its end");
  const refused = await book.read("s1", id);
  expect([refused.text.split("\n").at(-1), refused.note]).toEqual(["the command couldn't start", undefined]);
});

for (const outside of [false, true]) {
  test.skipIf(!posix)(`${outside ? "outside" : "inside"} the sandbox: a program asks, the person answers in the tab, the agent reads what came out`, async () => {
    const w = world();
    const id = await w.open('printf "Your name? "; read n; echo "hello $n, the sum is $((40+2))"; exit 3', { outside });
    await w.has(id, "Your name?");
    expect(w.views.at(-1)).toEqual([{ id, title: "A tab", running: true }]);
    // The same tab isn't taken while its program waits: that answer is the person's.
    await expect(w.open("echo no", { outside, tab: id })).rejects.toThrow("still runs in that tab");
    for (const c of "Adx\u007fa\r") await w.t.write(id, c);
    await w.has(id, "hello Ada, the sum is 42");
    expect(await w.text(id)).toContain("Your name? Ada");
    await waitFor(() => (w.views.at(-1)![0]!.running ? undefined : true), "its end");
    expect(w.book.list("s1")[0]).toMatchObject({ yours: true, running: false, exitCode: 3 });
    // Ended: the agent's next command may stand in it.
    expect(await w.open("echo again", { outside, tab: id })).toBe(id);
    await w.has(id, "again");
  });

  test.skipIf(!posix)(`${outside ? "outside" : "inside"}: a program that goes on is stopped by the person's Ctrl+C, by the agent, or with its tab`, async () => {
    const w = world();
    const running = (id: string) => w.t.of("s1").find((t) => t.id === id)?.running;
    const a = await w.open("echo up; sleep 30", { outside });
    await w.has(a, "up");
    await w.t.write(a, "\u0003");
    await waitFor(() => (running(a) === false ? true : undefined), "the end by Ctrl+C");
    const b = await w.open("echo up; sleep 30", { outside });
    await w.has(b, "up");
    w.t.stop(b);
    await waitFor(() => (running(b) === false ? true : undefined), "the end by stop");
    w.t.close(b);
    expect(w.t.of("s1").map((t) => t.id)).toEqual([a]);
    expect(w.book.list("s1").map((t) => t.id)).toEqual([a]);
  });
}

test.skipIf(!posix)("each session's are its own, and end with it; an ended one makes room for a new one", async () => {
  const w = world();
  const other = await w.open("sleep 30", { session: "s2" });
  await expect(w.open("echo x", { tab: other })).rejects.toThrow("isn't one you opened");
  const first = await w.open("true");
  await waitFor(() => (w.t.of("s1")[0]!.running ? undefined : true), "the first to end");
  for (let i = 1; i < AGENT_TABS_MAX; i++) await w.open("sleep 30");
  await w.open("sleep 30");
  expect(w.t.has(first)).toBe(false);
  await expect(w.open("sleep 30")).rejects.toThrow("stop or close one first");
  w.t.closeSession("s1");
  expect([w.t.of("s1").length, w.t.of("s2").length, w.book.list("s1").length]).toEqual([0, 1, 0]);
});

test.skipIf(!posix)("a command the person runs from a reply: in a tab of its own, named after it; pressed again it runs there; the agent reads it and leaves it be", async () => {
  const w = world();
  const run = (command: string, at = 4) => w.t.run({ session: "s1", command, cwd: w.cwd, folder: "home/Studio/shop", line: { seq: 7, at } });
  const ask = (input: object) => terminalCall(w.book, "s1", input, {
    mayRead: async (folder) => (folder === "home/Studio/shop" ? { allowed: true } : { allowed: false, message: "no" }),
    own: { terminals: w.t, cwd: w.cwd, mayRun: async () => ({ allowed: true }), opened: () => {} },
  });
  const line = '[ -t 0 ] && printf "Sure? "; read a; echo "said $a"; exit 3';
  const id = await run(line);
  await w.has(id, "Sure?");
  expect(w.views.at(-1)).toEqual([{ id, title: line, running: true, line: { seq: 7, at: 4 } }]);
  // Pressed again while it runs, it is the same one.
  expect(await run(line)).toBe(id);
  await w.t.write(id, "yes\r");
  await waitFor(() => (w.t.of("s1")[0]!.running ? undefined : true), "its end");
  expect(w.t.of("s1")[0]).toEqual({ id, title: line, running: false, line: { seq: 7, at: 4 }, code: 3 });
  // The agent sees it among the person's terminals.
  expect((await ask({ do: "list" })).text).toBe(`- ${id}: ${JSON.stringify(line)}, a command from your reply, run by the user, ended with code 3, opened in "home/Studio/shop"`);
  expect((await ask({ do: "read", tab: id })).text).toContain("said yes");
  for (const act of ["stop", "close"]) expect((await ask({ do: act, tab: id })).text).toBe(`${act} is for a tab you opened; name it in tab.`);
  await expect(ask({ do: "open", title: "Mine", command: "echo mine", tab: id })).rejects.toThrow("isn't one you opened");
  // Again: in the same tab, cleared for the person. Another block's is another tab.
  expect(await run(line)).toBe(id);
  expect(w.book.kept("s1", id)!.data).toContain(`\u001b[H\u001b[2J$ ${line}`);
  expect(await run("true", 40)).not.toBe(id);
  // Stopped by the person: ended, with no code.
  await w.t.write(id, "\u0003");
  await waitFor(() => (w.t.of("s1")[0]!.running ? undefined : true), "its end");
  expect(w.t.of("s1")[0]!.code).not.toBe(0);
});

test.skipIf(posix)("a command the person runs on Windows, with a console or without one: what they type stands there, a letter taken back too, and reaches the program whole at Enter", async () => {
  const w = world();
  made!.closeAll();
  const book = new TerminalTabs();
  const t = made = new AgentTerminals({ book, inside: pipes, changed: () => {} });
  const id = await t.run({ session: "s1", command: "[Console]::Out.Write('Go on? '); $a = [Console]::In.ReadLine(); Write-Output \"got <$a>\"", cwd: w.cwd, line: { seq: 7, at: 0 } });
  const text = async () => (await book.read("s1", id)).text.split("\n").slice(1).join("\n");
  const has = (words: string) => waitFor(async () => ((await text()).includes(words) ? true : undefined), words);
  await has("Go on?");
  await t.write(id, "n");
  await has("Go on? n");
  await t.write(id, "\u007f");
  await t.write(id, "y");
  await has("Go on? y");
  expect(t.of("s1")[0]!.running).toBe(true);
  await t.write(id, "\r");
  await has("got <y>");
});

test.skipIf(!existsSync("/bin/bash"))("a line that ends the shell itself says only its own words: bash's \"logout\" stands nowhere, and what the person's shell sets up is there", async () => {
  const book = new TerminalTabs(), home = realpathSync(mkdtempSync(join(tmpdir(), "moss-bash-")));
  writeFileSync(join(home, ".bash_profile"), "alias hi='echo the alias'\n");
  const t = made = new AgentTerminals({ book, inside: pipes, changed: () => {}, shell: (_cwd, command) => ({ cmd: loginLine("/bin/bash", command), env: { HOME: home, PATH: "/usr/bin:/bin", TERM: "xterm-256color" } }) });
  const line = 'hi; trap "echo cleared up" EXIT; exit 3';
  const id = await t.run({ session: "s1", command: line, cwd: home, line: { seq: 7, at: 0 } });
  await waitFor(() => (t.of("s1")[0]!.running ? undefined : true), "its end");
  expect(t.of("s1")[0]!.code).toBe(3);
  expect((await book.read("s1", id)).text).toBe(`$ ${line}\nthe alias\ncleared up`);
  // Any other shell gets the line as it is.
  expect(loginLine("/bin/zsh", line)).toEqual(["/bin/zsh", "-l", "-i", "-c", line]);
});

test("a line typed to a program on pipes: echoed, corrected, sent at Enter; Ctrl+D ends its input, an arrow key does nothing", () => {
  const said: string[] = [], sent: string[] = [];
  let ended = 0, stopped = 0;
  const k = new PipeKeys({ echo: (t) => said.push(t), send: (t) => sent.push(t), end: () => ended++, interrupt: () => stopped++ });
  k.type("ab\u007f");
  k.type("\u001b[A");
  k.type("c\r");
  k.type("\u0004");
  k.type("x\u0003");
  expect([sent, said.join(""), ended, stopped]).toEqual([["ac\n"], "ab\b \bc\r\nx^C\r\n", 1, 1]);
});
