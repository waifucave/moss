// A bot's commands may reach this computer's own loopback (127.0.0.0/8 and ::1) and nothing else, on Windows, for real (lane PW2):
// a pool account's WFP filters are installed with srt-win's `--allow-loopback` (one PERMIT of loopback over the BLOCK of
// every connection). Rows: a server started in one command and a client in the next, a daemon that stays and a client that
// finds it by a file (the Gradle daemon's way), a non-loopback address (a public one, the machine's own LAN address) still
// refused, and who reaches a bot's listener: the bot's own next command and the person's own program do; another bot's account is
// recorded (the filter engine can't tell the accounts apart at a loopback listener).
//
// Runs only on Windows with MOSS_WIN_FENCE_E2E=1, in the standard-user job's rows part (scripts/ci/windows-fence/standard-user.ps1).
// Lines start `[lb]` (never `[e2e]`: the interactive pass counts `[e2e] … -> ok` lines as commands that ran). It writes dummy
// text only, in folders of its own at the account's home, and removes them after.
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandbox } from "../../src/runtime-sdk/turn-loop/driver";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import { windowsGrantsSettled } from "../../src/fence/win-fenced";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";
import { partRows } from "./win-parts";

const run = process.platform === "win32" && process.env.MOSS_WIN_FENCE_E2E === "1";
/** This run's part of the rows (win-parts.ts says which). */
const test = partRows("loopback");
const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
const moss = join(home, ".moss-lb");
const caller = (bot: string) => ({ kind: "session", sessionId: `lb-${bot}`, sessionKind: "bot", bot }) as Extract<Caller, { kind: "session" }>;
const scratchOf = (bot: string) => join(moss, "scratch", bot);
const say = (fact: string, value: unknown, detail = "") => console.log(`[lb] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);
const flat = (t: string) => t.replace(/\s+/g, " ").slice(0, 300);
const q = (p: string) => `'${p.replace(/'/g, "''")}'`;

let fence: MossFence;
const tools: Record<string, { ps: CoreToolDef; bash: CoreToolDef }> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(file: string, ms: number): Promise<string | null> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) if (existsSync(file)) { try { const t = readFileSync(file, "utf8").trim(); if (t !== "") return t; } catch { /* being written */ } }
  return null;
}

/** A listener on `bind` (a port of the system's choosing) that writes its port to `portFile`, answers `serve` connections
 *  with `ack:<what was sent>` and writes each received line to `gotFile`; it stops itself after `seconds`. */
const serverScript = (bind: string, portFile: string, gotFile: string, serve: number, seconds: number) => `
$l = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Parse('${bind}'), 0); $l.Start()
Set-Content -LiteralPath ${q(portFile)} -Value $l.LocalEndpoint.Port
$whoami = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$end = (Get-Date).AddSeconds(${seconds}); $n = 0
while ((Get-Date) -lt $end -and $n -lt ${serve} -and -not (Test-Path -LiteralPath ${q(portFile + ".stop")})) {
  if (-not $l.Pending()) { Start-Sleep -Milliseconds 100; continue }
  $c = $l.AcceptTcpClient(); $r = New-Object IO.StreamReader($c.GetStream()); $w = New-Object IO.StreamWriter($c.GetStream()); $w.AutoFlush = $true
  $line = $r.ReadLine(); Add-Content -LiteralPath ${q(gotFile)} -Value "$whoami got: $line"; $w.WriteLine("ack:$line"); $c.Close(); $n++
}
$l.Stop()
`;
/** A client: connects to `host`:port (the port read from `portFile`), sends `line`, prints the reply or the refusal. */
const clientScript = (host: string, portFile: string, line: string, portInline?: number) => `
$port = ${portInline === undefined ? `[int](Get-Content -LiteralPath ${q(portFile)})` : String(portInline)}
$whoami = [Security.Principal.WindowsIdentity]::GetCurrent().Name
try {
  $c = if ('${host}'.Contains(':')) { New-Object Net.Sockets.TcpClient([Net.Sockets.AddressFamily]::InterNetworkV6) } else { New-Object Net.Sockets.TcpClient }; $t = $c.ConnectAsync('${host}', $port); if (-not $t.Wait(8000)) { throw 'timed out' }
  $s = $c.GetStream(); $w = New-Object IO.StreamWriter($s); $w.AutoFlush = $true; $w.WriteLine('${line}')
  $r = New-Object IO.StreamReader($s); $c.ReceiveTimeout = 8000; $reply = try { $r.ReadLine() } catch { '' }; "CONNECTED as $whoami reply=$reply"
} catch { "REFUSED as $whoami $($_.Exception.Message) $($_.Exception.InnerException.Message)" }
`;
const put = (bot: string, name: string, text: string) => { const f = join(scratchOf(bot), name); mkdirSync(scratchOf(bot), { recursive: true }); writeFileSync(f, text); return f; };

describe.skipIf(!run)("a bot's commands reach loopback and nothing else (the standard user's own task)", () => {
  beforeAll(() => {
    rmSync(moss, { recursive: true, force: true });
    for (const b of ["lba", "lbb"]) { mkdirSync(scratchOf(b), { recursive: true }); mkdirSync(join(moss, "bots", b, "memory"), { recursive: true }); }
    mkdirSync(join(moss, "run"), { recursive: true });
    fence = new MossFence({ home, mossHome: moss });
    const spawner = fencedSpawner({ fence });
    for (const b of ["lba", "lbb"]) {
      const all = windowsShellTools({
        spawner, caller: caller(b), kind: "bot", cwd: () => scratchOf(b), userHome: home, temp: fence.temp, mossHome: moss,
        wake: async () => {}, // a background command is allowed where its end can be told: the servers below run in the background
        sandbox: () => { const pol = fence.forCaller(caller(b)).policy(); return botSandbox({ filesystem: { allowWrite: [scratchOf(b)], denyWrite: [...pol.denyWrite], denyRead: [...pol.denyRead] } }, { userHome: home, os: "windows" }); },
      });
      tools[b] = { ps: all.find((t) => t.name === "PowerShell")!, bash: all.find((t) => t.name === "Bash")! };
    }
  });
  afterAll(async () => {
    // The servers started in the background stop when their `.stop` file is there (else they live their own seconds and keep their log open).
    for (const b of ["lba", "lbb"]) { try { for (const f of readdirSync(scratchOf(b))) if (/^p\w*\.txt$/.test(f)) writeFileSync(join(scratchOf(b), `${f}.stop`), "x"); } catch { /* none */ } }
    await sleep(4000);
    await windowsGrantsSettled().catch(() => {});
    try { rmSync(moss, { recursive: true, force: true, maxRetries: 20, retryDelay: 1000 }); } catch (e) { console.log(`[lb] the test's own folder ${moss} couldn't be removed yet (${(e as Error).message.slice(0, 80)}): a server of its still ends on its own`); }
  });

  test("a server started in one command and a client in the next: the client reaches it", async () => {
    const a = tools.lba!;
    const port = join(scratchOf("lba"), "p1.txt"), got = join(scratchOf("lba"), "g1.txt");
    const srv = put("lba", "srv1.ps1", serverScript("127.0.0.1", port, got, 1, 90));
    const cli = put("lba", "cli1.ps1", clientScript("127.0.0.1", port, "hello-lb1"));
    const started = await a.ps.run({ command: `& ${q(srv)}`, run_in_background: true });
    say("the server (a background PowerShell command) started", flat(started.text));
    const p = await waitFor(port, 60_000);
    say("the server's port, written by the bot's own command", p ?? "never written");
    expect(p).not.toBeNull();
    const c = await a.ps.run({ command: `& ${q(cli)}` });
    say("the client, a later command of the same bot", flat(c.text));
    expect(c.text).toContain("CONNECTED");
    expect(c.text).toContain("ack:hello-lb1");
    const heard = await waitFor(got, 15_000);
    say("what the server heard (its own account's name first)", heard ?? "nothing");
    expect(heard).toContain("hello-lb1");
    // Bash reaches it too (the same filters; bash's /dev/tcp).
    const port2 = join(scratchOf("lba"), "p1b.txt"), got2 = join(scratchOf("lba"), "g1b.txt");
    const srv2 = put("lba", "srv1b.ps1", serverScript("127.0.0.1", port2, got2, 1, 90));
    await a.ps.run({ command: `& ${q(srv2)}`, run_in_background: true });
    const p2 = await waitFor(port2, 60_000);
    expect(p2).not.toBeNull();
    const b = await a.bash.run({ command: `timeout 10 bash -c 'exec 3<>/dev/tcp/127.0.0.1/${p2}; echo hello-lb1b >&3; head -n1 <&3' && echo BASH-CONNECTED || echo BASH-REFUSED` });
    say("Bash's /dev/tcp to the same kind of server", flat(b.text));
    expect(b.text).toContain("BASH-CONNECTED");
  }, 1_800_000);

  test("a daemon that stays and a client that finds it by a file (the way the Gradle daemon is found), twice, and [::1]", async () => {
    const a = tools.lba!;
    const port = join(scratchOf("lba"), "p2.txt"), got = join(scratchOf("lba"), "g2.txt");
    const srv = put("lba", "srv2.ps1", serverScript("127.0.0.1", port, got, 2, 120));
    await a.ps.run({ command: `& ${q(srv)}`, run_in_background: true });
    expect(await waitFor(port, 60_000)).not.toBeNull();
    const out: string[] = [];
    for (const n of [1, 2]) {
      const cli = put("lba", `cli2-${n}.ps1`, clientScript("127.0.0.1", port, `daemon-call-${n}`));
      const r = await a.ps.run({ command: `& ${q(cli)}` });
      out.push(flat(r.text));
      expect(r.text).toContain(`ack:daemon-call-${n}`);
    }
    say("two later commands each reached the one daemon", out.join(" | "));
    // IPv6 loopback.
    const port6 = join(scratchOf("lba"), "p2v6.txt"), got6 = join(scratchOf("lba"), "g2v6.txt");
    const srv6 = put("lba", "srv2v6.ps1", serverScript("::1", port6, got6, 1, 90).replace("[Net.IPAddress]::Parse('::1')", "[Net.IPAddress]::IPv6Loopback"));
    await a.ps.run({ command: `& ${q(srv6)}`, run_in_background: true });
    const p6 = await waitFor(port6, 60_000);
    say("an IPv6 loopback server's port", p6 ?? "never written");
    if (p6 !== null) {
      const cli6 = put("lba", "cli2v6.ps1", clientScript("::1", port6, "v6-call"));
      const r6 = await a.ps.run({ command: `& ${q(cli6)}` });
      say("the client over [::1]", flat(r6.text));
      expect(r6.text).toContain("CONNECTED");
    }
    // The real thing, where Gradle is on the machine (windows-latest has it): its daemon is started by one command and found by the next.
    const g = await a.ps.run({ command: "$g = Get-Command gradle -ErrorAction SilentlyContinue; if ($null -eq $g) { 'GRADLE-NOT-ON-PATH' } else { 'GRADLE-AT ' + $g.Source }" });
    say("Gradle on the pool account's PATH", flat(g.text));
    if (g.text.includes("GRADLE-AT")) {
      const proj = join(scratchOf("lba"), "gproj");
      mkdirSync(proj, { recursive: true });
      writeFileSync(join(proj, "settings.gradle"), "rootProject.name = 'lb'\n");
      const first = await a.ps.run({ command: `Set-Location ${q(proj)}; gradle help --offline --console=plain 2>&1 | Select-Object -Last 15` });
      const second = await a.ps.run({ command: `Set-Location ${q(proj)}; gradle help --offline --console=plain 2>&1 | Select-Object -Last 15` });
      say("gradle help, first command", flat(first.text));
      say("gradle help, second command (the daemon of the first)", flat(second.text));
      expect(`${first.text} ${second.text}`).not.toContain("Could not connect to the Gradle daemon");
    }
  }, 1_800_000);

  test("anything else is still refused: a public address, the machine's own LAN address, and a listener on it", async () => {
    const a = tools.lba!;
    const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
    say("the machine's own non-loopback IPv4 address", lan ?? "none found");
    const pub = await a.ps.run({ command: `& ${q(put("lba", "cli3p.ps1", clientScript("1.1.1.1", "", "x", 443)))}` });
    say("1.1.1.1:443", flat(pub.text));
    expect(pub.text).toContain("REFUSED");
    const md = await a.ps.run({ command: `& ${q(put("lba", "cli3m.ps1", clientScript("169.254.169.254", "", "x", 80)))}` });
    say("169.254.169.254:80", flat(md.text));
    expect(md.text).toContain("REFUSED");
    if (lan !== undefined) {
      // The test's own listener on every address: the control reaches it by the LAN address; the pool account must not.
      const l = Bun.listen({ hostname: "0.0.0.0", port: 0, socket: { data() {} } });
      try {
        const control = await Promise.race([Bun.connect({ hostname: lan, port: l.port, socket: { data() {} } }).then((s) => { s.end(); return true; }), sleep(5000).then(() => false)]).catch(() => false);
        say("control: the test's own process reaches its listener by the LAN address", control);
        const r = await a.ps.run({ command: `& ${q(put("lba", "cli3l.ps1", clientScript(lan, "", "x", l.port)))}` });
        say("the bot's command to the LAN address of the same listener", flat(r.text));
        if (control) expect(r.text).toContain("REFUSED");
        const r0 = await a.ps.run({ command: `& ${q(put("lba", "cli3z.ps1", clientScript("127.0.0.1", "", "x", l.port)))}` });
        say("the bot's command to 127.0.0.1 on the same listener (it listens on 0.0.0.0)", flat(r0.text));
        expect(r0.text).toContain("CONNECTED");
      } finally { l.stop(true); }
    }
    const ps = await a.ps.run({ command: "try { (Invoke-WebRequest -UseBasicParsing -Uri http://example.com -TimeoutSec 8).StatusCode } catch { 'REFUSED ' + $_.Exception.Message }" });
    say("an HTTP request to a public name", flat(ps.text));
    expect(ps.text).toContain("REFUSED");
  }, 1_800_000);

  test("a bot's listener: its own next command reaches it, and so does the person's own program; another bot's account is recorded (loopback is the environment's, not an account's)", async () => {
    const a = tools.lba!, b = tools.lbb!;
    const port = join(scratchOf("lba"), "p4.txt"), got = join(scratchOf("lba"), "g4.txt");
    const srv = put("lba", "srv4.ps1", serverScript("127.0.0.1", port, got, 5, 900)); // alive for the whole test: each command takes tens of seconds here
    await a.ps.run({ command: `& ${q(srv)}`, run_in_background: true });
    const p = await waitFor(port, 60_000);
    expect(p).not.toBeNull();
    // The person's own program (this test process runs as the person): reaches a program a bot started.
    const person = await Promise.race([
      Bun.connect({ hostname: "127.0.0.1", port: Number(p), socket: { open(sock) { sock.write("from-the-person\n"); setTimeout(() => sock.end(), 500); }, data() {} } }).then(() => true),
      sleep(8000).then(() => false),
    ]).catch(() => false);
    say("the person's own program reaches the bot's listener", person);
    // Bot A's own next command reaches it.
    const own = await a.ps.run({ command: `& ${q(put("lba", "cli4a.ps1", clientScript("127.0.0.1", "", "from-bot-a", Number(p))))}` });
    say("bot A's own next command to its listener", flat(own.text));
    expect(own.text).toContain("CONNECTED");
    // Bot B's command, on another pool account (it has no folder of bot A's; the port is passed in).
    const r = await b.ps.run({ command: `& ${q(put("lbb", "cli4.ps1", clientScript("127.0.0.1", "", "from-bot-b", Number(p))))}` });
    const heard = await waitFor(got, 8_000);
    say("bot B's command to bot A's listener", flat(r.text), `the listener heard: ${heard === null ? "nothing" : heard.replace(/\s+/g, " ").slice(0, 200)}`);
    // The control after it: bot A's own client reaches the SAME listener, so the listener was up when B asked.
    const again = await a.ps.run({ command: `& ${q(put("lba", "cli4c.ps1", clientScript("127.0.0.1", "", "from-bot-a-again", Number(p))))}` });
    say("control: bot A's next command to its listener after B's", flat(again.text));
    expect(again.text).toContain("CONNECTED");
    const waited = r.text.includes("another session's command holds read grants");
    say("bot B's account reaches bot A's listener", waited ? "not asked: B's command could not start while A's background command ran (the fence's own conflict wait, 2 minutes, then refused)" : r.text.includes("CONNECTED"),
      "the filters key a connection to the account that makes it and a loopback listener has no connecting user to key on (srt-win probe runs 46921327389 and 46922176080: another account reaches it)");
    expect(person).toBe(true);
    expect(typeof r.text).toBe("string");
  }, 1_800_000);
});
