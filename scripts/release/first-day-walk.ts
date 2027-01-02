// A person's first day on an INSTALLED engine, on a GitHub-hosted Windows or Linux runner (installer-smoke.yml's `first-day` jobs). It runs
// as an ordinary user whose name is not in Latin letters, on that user's DEFAULT home: a model key added with the CLI, a bot made, and the
// bot working the way people ask it to, with names and words in other alphabets, long paths, a file another program holds, Windows line
// endings, no git, and the engine started again. The model is the acceptance run's pretend one (fake-anthropic.ts): no provider is called.
//
//   bun scripts/release/first-day-walk.ts --engine <installed moss-core> [--stage first|one|again|nogit] [--app <installed app>]...
//
// `one` is the same home with one of the two apps removed; `again` after both were removed and installed again: what was there the first day
// must still be there. `nogit` is the
// same home on a computer with no git at all (the wrapper takes git off the runner first).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { MOSS_PROTOCOL_VERSION } from "../../packages/protocol/src/index";
import { KeychainSecretStore } from "../../packages/core/src/auth/secret-store";
import { TOKEN_NAMES } from "../../packages/core/src/auth/tokens";
import { USAGE_INERT_ENV } from "../../packages/core/src/usage/wiring";
import { hello, type MossClient } from "../acceptance/client";
import { mossCall } from "../../packages/core/src/ipc/moss-client";
import { coreEndpoint } from "../acceptance/win";
import { startFakeAnthropic } from "../acceptance/fake-anthropic";

if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") {
  console.log("first-day: refusing to run: it uses this account's own MOSS home, and runs only on a GitHub-hosted runner");
  process.exit(2);
}

const arg = (name: string): string | undefined => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
const engine = arg("--engine")!;
const stage = arg("--stage") ?? "first";
const win = process.platform === "win32";
/** The installed apps to start as this person, without a window (`--app <program>`, once for each). */
const apps = process.argv.flatMap((a, i) => (a === "--app" ? [process.argv[i + 1]!] : []));
const home = join(homedir(), ".moss");
let fails = 0;
const ok = (what: string) => console.log(`first-day: ok: ${what}`);
const bad = (what: string) => { fails++; console.log(`first-day: FAILED: ${what}`); };
const check = (what: string, cond: boolean, said = "") => (cond ? ok(what) : bad(`${what}${said === "" ? "" : `: ${said}`}`));
const clip = (s: string, n = 600) => (s.length > n ? `${s.slice(0, n)} [${s.length} characters]` : s).replace(/\r/g, "\\r");

// One made-up key for every stage: the stored one must still be the one the pretend model takes after a new install.
const key = "sk-ant-first-day-walk-not-a-real-key";
mkdirSync(join(home, "logs"), { recursive: true });
const fake = startFakeAnthropic({ key, writePath: join(homedir(), "unused.txt"), writeContent: "x" });
const settingsFile = join(home, "settings.json");
const settings = existsSync(settingsFile) ? (JSON.parse(readFileSync(settingsFile, "utf8")) as Record<string, any>) : { schemaVersion: 1 };
settings.providers = { ...settings.providers, anthropic: { ...settings.providers?.anthropic, baseUrl: fake.url } };
writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
console.log(`first-day: user ${process.env.USERNAME ?? process.env.USER}, home ${homedir()}, engine ${engine}, stage ${stage}`);
console.log(`first-day: time zone ${Intl.DateTimeFormat().resolvedOptions().timeZone}, locale ${Intl.DateTimeFormat().resolvedOptions().locale}`);

const cli = (args: string[], input?: string) => {
  const r = spawnSync(engine, args, { encoding: "utf8", input, timeout: 120_000, windowsHide: true });
  return { status: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.replace(/\u001b\[[0-9;]*m/g, "").trim() };
};

let daemon: ReturnType<typeof spawn> | undefined;
let client: MossClient;
async function start(): Promise<void> {
  // An engine left running from before is the one that would be spoken to: said, for a row that then fails.
  if (/moss-core v\S+.* up /.test(cli(["status"]).out)) console.log("first-day: note: an engine was already running before this stage started its own");
  const log = openSync(join(home, "logs", "first-day-engine.out"), "a");
  daemon = spawn(engine, ["daemon", "run"], { stdio: ["ignore", log, log], windowsHide: true, env: { ...process.env, MOSS_NO_AUTOLAUNCH: "1", ...USAGE_INERT_ENV } });
  let said = "";
  for (let i = 0; i < 90; i++) {
    said = cli(["status"]).out;
    if (/moss-core v\S+.* up /.test(said)) break;
    await Bun.sleep(1000);
  }
  check("the installed engine starts and `moss status` answers", /moss-core v\S+.* up /.test(said), clip(said));
  const token = await new KeychainSecretStore().get(TOKEN_NAMES.harness);
  if (!token) throw new Error("no harness token in this account's secret store");
  client = (await hello(coreEndpoint(home), "cli", token, "first-day", MOSS_PROTOCOL_VERSION)).client;
}
async function stop(): Promise<void> {
  client.close();
  const pid = daemon?.pid;
  if (pid === undefined) return;
  if (win) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"]); else daemon!.kill("SIGTERM");
  for (let i = 0; i < 100 && daemon!.exitCode === null && daemon!.signalCode === null; i++) await Bun.sleep(100);
}

type Ev = { seq: number; type: string; callId?: string; name?: string; argsJson?: string; output?: string; isError?: boolean; text?: string; message?: string };
const history = async (id: string) => (await client.request<{ events: Ev[] }>("session.history", { id, limit: 200 }, 60_000)).events;

/** One tool call of the bot's (or a session's), as the model would make it; its result as the model reads it. */
async function call(session: string, tool: string, input: Record<string, unknown>, waitMs = stage === "nogit" ? 180_000 : 60_000): Promise<{ output: string; isError: boolean }> {
  const before = Math.max(0, ...(await history(session)).map((e) => e.seq));
  const asked = fake.requests.length;
  await client.request("session.send", { id: session, message: { text: `ACCEPTANCE-CALL ${tool} ${JSON.stringify(input)}`, clientMessageId: crypto.randomUUID() } }, 60_000);
  const began = Date.now(), end = began + waitMs;
  let seen: Ev[] = [];
  /** The call made as asked: the tools' names are written differently by different sessions, its input is not. */
  const same = (e: Ev) => e.name?.toLowerCase() === tool.toLowerCase() || e.name?.endsWith(`__${tool}`) === true || e.argsJson === JSON.stringify(input);
  while (Date.now() < end) {
    seen = (await history(session)).filter((e) => e.seq > before);
    const made = seen.find((e) => e.type === "tool_call" && same(e));
    const got = made && seen.find((e) => e.type === "tool_result" && e.callId === made.callId);
    if (got) {
      // The turn ends on its own words; the next message must not fold into it.
      for (let i = 0; i < 40; i++) {
        if ((await history(session)).some((e) => e.seq > got.seq && e.type === "turn_completed")) break;
        await Bun.sleep(250);
      }
      if (Date.now() - began > 15_000) console.log(`first-day: note: ${tool} took ${Math.round((Date.now() - began) / 1000)} s`);
      return { output: got.output ?? "", isError: got.isError === true };
    }
    // A model that was never offered the tool answers in words: no use waiting.
    const request = fake.requests.slice(asked).find((r) => r.tools.length > 0 && r.lastUserText.includes("ACCEPTANCE-CALL"));
    if (request !== undefined && !request.tools.some((t) => t === tool || t.endsWith(`__${tool}`))) return { output: `the model is offered no ${tool} here; it has: ${request.tools.join(" ")}`, isError: true };
    await Bun.sleep(300);
  }
  const said = seen.map((e) => (e.type === "tool_call" ? `tool_call ${e.name} ${clip(e.argsJson ?? "", 200)}` : e.type === "tool_result" ? `tool_result ${e.isError ? "error " : ""}${clip(e.output ?? "", 200)}` : e.type === "agent_error" ? `agent_error ${clip(JSON.stringify(e), 500)}` : e.type));
  const reached = fake.requests.slice(asked).map((r) => r.answered).join(" ");
  let lines = "";
  try { lines = readFileSync(join(home, "logs", "daemon.log"), "utf8").split("\n").slice(-40).join("\n"); } catch { /* none */ }
  console.log(`first-day: the engine's last lines when ${tool} did not answer:\n${lines}`);
  try { console.log(`first-day: what the runtime wrote of ${session}:\n${readFileSync(join(home, "sessions-runtime", `${session}.stderr.log`), "utf8").split("\n").slice(-20).join("\n")}`); } catch { /* it wrote nothing */ }
  return { output: `no result of ${tool} in ${waitMs / 1000} s; the model was asked: ${reached || "not at all"}; events: ${said.join("; ")}`, isError: true };
}

async function says(session: string, what: string, tool: string, input: Record<string, unknown>, wants: readonly string[]): Promise<string> {
  const r = await call(session, tool, input);
  const missing = wants.filter((w) => !r.output.includes(w));
  check(what, !r.isError && missing.length === 0, `${r.isError ? "an error; " : ""}${missing.length ? `missing ${JSON.stringify(missing)} in ` : ""}${JSON.stringify(clip(r.output))}`);
  return r.output;
}

/** What a person sees when they ask which keys they have, more than once; on a failure, the engine's own answer for each plugin, alone and six at a time. */
async function listsKeys(what: string): Promise<void> {
  for (let i = 1; i <= 3; i++) {
    const listed = cli(["credentials", "list"]);
    // Its state too: a plugin whose key was lost is listed as signed out.
    const good = listed.status === 0 && /model-anthropic\s+\d+\s+\S+\s+signed-in/.test(listed.out);
    check(`${what} (\`moss credentials list\`, time ${i})`, good, clip(listed.out.split("\n").filter((l) => /anthropic/.test(l)).join("; ") || listed.out));
    if (good) continue;
    const token = (await new KeychainSecretStore().get(TOKEN_NAMES.harness))!;
    const asked = async (id: string): Promise<string> => mossCall(coreEndpoint(home), { role: "cli", token, clientName: "first-day-probe" }, "plugin.auth.list", { id }, 30_000).then(() => "", (e: Error & { code?: number }) => `${id}: ${e.code ?? ""} ${e.message}`);
    const ids = (await client.request<{ plugins: { id: string; enabled: boolean }[] }>("plugin.list", {}, 60_000)).plugins.filter((p) => p.enabled).map((p) => p.id);
    const alone: string[] = [];
    for (const id of ids) alone.push(await asked(id));
    const together: string[] = [];
    for (let n = 0; n < ids.length; n += 6) together.push(...(await Promise.all(ids.slice(n, n + 6).map(asked))));
    console.log(`first-day: note: of ${ids.length} plugins, one at a time these failed: ${clip(JSON.stringify(alone.filter(Boolean)), 900)}; six at a time: ${clip(JSON.stringify(together.filter(Boolean)), 900)}`);
    return;
  }
}

/** Each installed app given, started without a window beside the running engine: it stays up, it reaches the engine, and `--quit` ends it. */
async function bothApps(): Promise<void> {
  const logs = join(home, "logs");
  const engineLog = join(logs, "daemon.log");
  const before = existsSync(engineLog) ? readFileSync(engineLog, "utf8").length : 0;
  const open = apps.map((exe) => {
    const out = openSync(join(logs, `first-day-app-${basename(exe)}.out`), "a");
    return { exe, proc: spawn(exe, ["--moss-headless"], { stdio: ["ignore", out, out], windowsHide: true }) };
  });
  await Bun.sleep(30_000);
  for (const { exe, proc } of open) check(`${basename(exe)} starts for this person and is still running after 30 s`, proc.exitCode === null && proc.signalCode === null, `exit ${proc.exitCode} ${proc.signalCode}`);
  const since = existsSync(engineLog) ? readFileSync(engineLog, "utf8").slice(before) : "";
  for (const { exe } of open) {
    const name = /code/i.test(basename(exe)) ? "MOSS Code" : "MOSS";
    check(`${basename(exe)} reaches the engine, which counts it as this person`, new RegExp(`app connection \\d+ \\(${name} \\d[^)]*\\) counts as user`).test(since));
  }
  for (const n of ["app.log", "moss-app.log", "daemon.log"]) {
    const file = join(logs, n);
    if (existsSync(file)) for (const line of readFileSync(file, "utf8").split("\n").filter((l) => l.trim() !== "" && (n !== "daemon.log" || /pair|hello|refus|caller|app/i.test(l))).slice(-20)) console.log(`first-day:   ${n}: ${clip(line, 300)}`);
  }
  for (const { exe, proc } of open) {
    spawnSync(exe, ["--moss-headless", "--quit"], { timeout: 60_000, windowsHide: true });
    for (let i = 0; i < 40 && proc.exitCode === null && proc.signalCode === null; i++) await Bun.sleep(500);
    check(`${basename(exe)} quits when asked`, proc.exitCode !== null || proc.signalCode !== null);
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
  }
}

/** Starting with the system: the login item registered for this person, and (Linux, which has a user manager here) the engine started by it. */
async function startsWithTheSystem(bot: string): Promise<void> {
  const on = cli(["autostart", "enable"]);
  check("`moss autostart enable` registers the login item", on.status === 0, clip(on.out));
  const status = cli(["autostart", "status", "--json"]);
  console.log(`first-day: note: autostart status: ${clip(status.out, 900)}`);
  if (win) {
    const task = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding $false; (Get-ScheduledTask -TaskPath '\\MOSS\\' -TaskName 'moss-core').Actions | ForEach-Object { $_.Execute; $_.Arguments; $_.WorkingDirectory }"], { encoding: "utf8", windowsHide: true });
    const [program = "", args = ""] = (task.stdout ?? "").split(/\r?\n/);
    console.log(`first-day: note: the logon task runs: ${program} ${args}`);
    check("and the logon task names a program that is there, its folder's letters as they are", task.status === 0 && existsSync(program.replace(/^"|"$/g, "")), clip(`${task.stdout} ${task.stderr}`));
  } else {
    await stop();
    const started = spawnSync("systemctl", ["--user", "start", "moss-core.service"], { encoding: "utf8", timeout: 60_000 });
    check("the login item starts", started.status === 0, clip(started.stderr ?? ""));
    let said = "";
    for (let i = 0; i < 90; i++) { said = cli(["status"]).out; if (/moss-core v\S+.* up /.test(said)) break; await Bun.sleep(1000); }
    check("and the engine it started answers", /moss-core v\S+.* up /.test(said), clip(said));
    const token = (await new KeychainSecretStore().get(TOKEN_NAMES.harness))!;
    client = (await hello(coreEndpoint(home), "cli", token, "first-day", MOSS_PROTOCOL_VERSION)).client;
    await client.request("session.attach", { id: bot });
    await says(bot, "and the bot works on it", "Bash", { command: inFolder(work, 'echo from-the-login-item; echo "path=$PATH lang=$LANG"') }, ["from-the-login-item"]);
    client.close();
    spawnSync("systemctl", ["--user", "stop", "moss-core.service"], { timeout: 60_000 });
    await start();
    await client.request("session.attach", { id: bot });
  }
  const off = cli(["autostart", "remove"]);
  check("`moss autostart remove` takes it away again", off.status === 0, clip(off.out));
}

const WORDS = "こんにちは Zoë Юлия Ünal";
/** The shell tool a person's bot uses first here: PowerShell on Windows (Bash there is Git Bash), Bash elsewhere. */
const SHELL = process.platform === "win32" ? "PowerShell" : "Bash";
/** `command` run in `folder`, in either shell. */
const inFolder = (folder: string, command: string, shell = SHELL) => (shell === "PowerShell" ? `Set-Location -LiteralPath '${folder}'; ${command}` : `cd '${folder}' && { ${command}; }`);
const work = join(homedir(), "Документы", "проект 日本");

/** A MOSS Code session on a folder of the person's home. */
async function codingSession(folder: string): Promise<string> {
  const computer = (await client.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]!.name;
  const { session } = await client.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/${folder}` }, 90_000);
  await client.request("session.attach", { id: session });
  // A coding session starts at its own level, not at its environment's; at "Ask if risky" the reviewer would read each call, and the stand-in model gives
  // it no verdict. The rows here are about folders, names and programs, so the session gets the level the environment has in this walk.
  await client.request("session.setLevel", { id: session, level: "automatic", confirmed: true });
  return session;
}

async function main(): Promise<void> {
  await start();
  if (stage === "again" || stage === "one") {
    const after = stage === "one" ? "with one app removed" : "after uninstalling and installing again";
    await listsKeys(`${after}, the key is still listed`);
    const bots = await client.request<{ bots: { name: string; mainSession: string }[] }>("bot.list", {});
    const mine = bots.bots.find((b) => b.name === "Юна");
    check("the bot made on the first day is still there", mine !== undefined, JSON.stringify(bots.bots.map((b) => b.name)));
    if (mine) {
      await client.request("session.attach", { id: mine.mainSession });
      check("its conversation is still there", (await history(mine.mainSession)).some((e) => JSON.stringify(e).includes("こんにちは")));
      await says(mine.mainSession, "and it still runs a command", SHELL, { command: "echo again" }, ["again"]);
    }
    if (apps.length > 0) await bothApps();
    await stop();
    return;
  }

  if (stage === "nogit") {
    check("there is no git on this computer now", spawnSync("git", ["--version"], { encoding: "utf8" }).status !== 0);
    const bots = await client.request<{ bots: { name: string; mainSession: string }[] }>("bot.list", {});
    const mine = bots.bots.find((b) => b.name === "Юна")!.mainSession;
    await client.request("session.attach", { id: mine });
    await says(mine, "without git: a command runs", SHELL, { command: inFolder(work, `echo '${WORDS}'`) }, [WORDS]);
    if (win) {
      const r = await call(mine, "Bash", { command: "ls" });
      check("without git: the Bash tool says in words that Git Bash isn't installed", r.isError && /isn't installed/.test(r.output), JSON.stringify(clip(r.output)));
    }
    const plain = join(homedir(), "Документы", "без git");
    mkdirSync(plain, { recursive: true });
    const coding = await codingSession("Документы/без git");
    await says(coding, "without git: a coding session in a folder writes a file", "Write", { file_path: join(plain, "note.txt"), content: `${WORDS}\n` }, []);
    await says(coding, "and runs a command there", SHELL, { command: inFolder(plain, win ? "Get-Content -Encoding UTF8 note.txt" : "cat note.txt") }, [WORDS]);
    await stop();
    return;
  }

  // The key, as a person adds it in a terminal.
  const set = cli(["credentials", "set", "anthropic"], `${key}\n`);
  check("`moss credentials set anthropic` stores the key", set.status === 0, clip(set.out));
  await listsKeys("and the key is listed");
  const computer = (await client.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]!.name;
  console.log(`first-day: this environment is named ${computer}`);
  await client.request("computer.setLevel", { name: computer, level: "automatic" }, 60_000);

  const bot = (await client.request<{ bot: { mainSession: string } }>("bot.create", { name: "Юна", instructions: `You are a helper. Say ${WORDS}.` }, 60_000)).bot.mainSession;
  await client.request("session.attach", { id: bot });
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "отчёт 報告.txt"), `${WORDS}\n`);
  writeFileSync(join(work, "windows.txt"), "first\r\nsecond\r\nthird\r\n");

  const run = (what: string, cmd: string, wants: readonly string[], shell = SHELL, folder = work) => says(bot, what, shell, { command: inFolder(folder, cmd, shell) }, wants);

  if (win) {
    await run("PowerShell: words in other alphabets come back as written", `Write-Output '${WORDS}'`, [WORDS]);
    await run("PowerShell: a file named in other alphabets is listed by its name", "Get-ChildItem -Name", ["отчёт 報告.txt"]);
    await run("PowerShell: a UTF-8 file's words are read", "Get-Content -Encoding UTF8 'отчёт 報告.txt'", [WORDS]);
    await run("PowerShell: an error names the file as written", "Get-Item 'нет 無い.txt' 2>&1 | Out-String; 'asked'", ["нет 無い.txt", "asked"]);
    // An older batch file in the console's code page (437 here: "é" is the byte 0x82) still finds the folder it names.
    mkdirSync(join(work, "Café"), { recursive: true });
    writeFileSync(join(work, "old.bat"), Buffer.from("@echo off\r\ncd /d \"%~dp0Caf\x82\"\r\necho batch-ran\r\n", "latin1"));
    await run("cmd: a batch file saved in the console's code page runs as before", ".\\old.bat", ["batch-ran"]);
    await run("Git Bash, the Bash tool: words and names come back as written", `echo '${WORDS}'; ls`, [WORDS, "отчёт 報告.txt"], "Bash");
  } else {
    await run("the shell: words in other alphabets come back as written", `echo '${WORDS}'; ls; cat 'отчёт 報告.txt'`, [WORDS, "отчёт 報告.txt"]);
    await run("the shell the bot's commands run in", 'echo "shell=$0 login=$SHELL lang=$LANG path=$PATH"', ["shell="]);
    for (const sh of ["bash", "zsh", "fish"]) await run(`${sh}, run by the bot`, `${sh} -c 'echo ${sh}-says ${WORDS}'`, [`${sh}-says`, "こんにちは"]);
  }

  // A repository with a commit in another language.
  const git = spawnSync("git", ["--version"], { encoding: "utf8" }).status === 0;
  if (git) {
    await run("git: a commit with a message in Japanese", `git init -q; git add -A; git -c user.name=walk -c user.email=walk@example.invalid commit -qm '最初の保存 Zoë'; git log -1 --format=%s`, ["最初の保存 Zoë"]);
    if (win) await run("git's words, through a PowerShell pipe", "git log -1 --format=%s | Select-Object -First 1", ["最初の保存 Zoë"]);
  }

  // Files the bot changes.
  const windowsLines = join(work, "windows.txt");
  await says(bot, "a file with Windows line endings is read", "Read", { file_path: windowsLines }, ["second"]);
  await says(bot, "and a line of it is changed", "Edit", { file_path: windowsLines, old_string: "second", new_string: "changed" }, []);
  check("and its line endings are kept", readFileSync(windowsLines, "utf8") === "first\r\nchanged\r\nthird\r\n", JSON.stringify(readFileSync(windowsLines, "utf8")));
  const deep = join(work, ...Array.from({ length: 6 }, (_, i) => `a-folder-with-a-rather-long-name-number-${i}`), "note.txt");
  console.log(`first-day: the long path is ${deep.length} characters`);
  await says(bot, "a file at a path over 260 characters is written", "Write", { file_path: deep, content: `${WORDS}\n` }, []);
  await says(bot, "and read back", "Read", { file_path: deep }, [WORDS]);
  await run("and a command reads it", win ? `Get-Content -Encoding UTF8 -LiteralPath '${deep}'` : `cat '${deep}'`, [WORDS]);
  await run("a command runs in that long folder", win ? "Get-Content -Encoding UTF8 note.txt" : "cat note.txt", [WORDS], SHELL, join(deep, ".."));

  if (win) {
    // Another program holds a file open and shares it with nobody, as a spreadsheet program does.
    const held = join(work, "figures.csv");
    writeFileSync(held, "one\r\ntwo\r\n");
    await says(bot, "a file another program will hold is read first", "Read", { file_path: held }, ["two"]);
    const holder = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$f=[IO.File]::Open($env:HELD,'Open','ReadWrite','None'); Write-Output held; Start-Sleep 120`], { env: { ...process.env, HELD: held }, stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((r) => holder.stdout!.once("data", r));
    const r = await call(bot, "Edit", { file_path: held, old_string: "two", new_string: "2" });
    console.log(`first-day: note: Edit on the held file: ${JSON.stringify(clip(r.output, 300))}`);
    check("a file another program holds: the change is refused and says why", r.isError && /used by another|busy|in use|EBUSY|EPERM|locked|sharing violation/i.test(r.output), JSON.stringify(clip(r.output)));
    const w = await call(bot, "Write", { file_path: held, content: "over\n" });
    console.log(`first-day: note: Write on the held file: isError ${w.isError}, ${JSON.stringify(clip(w.output, 300))}`);
    holder.kill();
    await new Promise((r2) => setTimeout(r2, 1000));
    check("and the file is as it was, or as the bot was told", w.isError ? readFileSync(held, "utf8") === "one\r\ntwo\r\n" : readFileSync(held, "utf8") === "over\n", JSON.stringify(readFileSync(held, "utf8")));
  }

  const today = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  await run("the command's clock is the environment's", win ? "Get-Date -Format yyyy-MM-dd" : "date +%F", [today]);

  await startsWithTheSystem(bot);
  // `autostart remove` stops the engine with the login item: started again by hand, which is also a restart for the conversation.
  await stop();
  await start();
  await client.request("session.attach", { id: bot });
  check("after the engine starts again the conversation is there", (await history(bot)).some((e) => JSON.stringify(e).includes("こんにちは")));
  await says(bot, "and the bot still runs a command", SHELL, { command: "echo after-restart" }, ["after-restart"]);

  // A coding session in a folder of the person's own.
  const coding = await codingSession("Документы/проект 日本");
  await says(coding, "a coding session in the folder runs a command there", SHELL, { command: inFolder(work, win ? `Write-Output '${WORDS}'; Get-ChildItem -Name` : `echo '${WORDS}'; ls`) }, [WORDS, "отчёт 報告.txt"]);
  // Last: quitting the last app of ours stops the engine, as a person's Quit does.
  if (apps.length > 0) await bothApps();
  await stop();
}

try {
  await main();
} catch (e) {
  bad(`the walk stopped: ${e instanceof Error ? e.stack : String(e)}`);
  try { console.log(readFileSync(join(home, "logs", "first-day-engine.out"), "utf8").split("\n").slice(-30).join("\n")); } catch { /* none */ }
  await stop().catch(() => {});
}
fake.close();
console.log(fails === 0 ? "first-day: all checks passed" : `first-day: ${fails} check(s) failed`);
process.exit(fails === 0 ? 0 : 1);
