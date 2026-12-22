// What the acceptance run measures about its own machine, on a CI runner only (GITHUB_ACTIONS, or MOSS_ACCEPT_DIAGNOSE=1):
//
//   - `watchAppStall`: a headless app's main process, asked every second for its DevTools target list (answered by the
//     browser process's UI thread, which is the thread the app's JavaScript runs on and the one that answers the daemon's
//     `app.ping`). An app whose list does not come back within 2.5 s for two seconds running is STALLED: the run says so
//     on its progress (GitHub stamps each line), writes `stall-<app>-<pid>-<n>.txt` in the kept logs with the machine's
//     state and the app's processes (state, CPU), and takes a `sample` of the app's main process, which shows what its
//     main thread is doing. The same loop times the harness's own timer: a harness that wakes late says "the harness ran
//     late", which means the whole runner was held up, not only the app.
//   - `runnerState`: load, memory pressure, swap and the busiest processes, one block of text.
//
// It exists because a run on a 3-core runner lost its app (the daemon ends an app that doesn't answer `app.ping` for 15 s)
// about one run in three, and nothing kept said whether the app or the runner stopped. Nothing here changes what a row
// does; every command it runs reads state (`ps` names, never arguments or environments).
import { execFile, spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cpus, freemem, loadavg, totalmem } from "node:os";
import { appendFile } from "node:fs/promises";

export const diagnosing = (): boolean => process.env.GITHUB_ACTIONS === "true" || process.env.MOSS_ACCEPT_DIAGNOSE === "1";

/** When this process said each STALL (not its "STALL over"): a row that fails under load says how many fell inside its own window. */
const stallTimes: number[] = [];
function noteStall(): void {
  stallTimes.push(Date.now());
}
/** How many STALLs this process has said since `t` (a time from Date.now()). */
export function stallsSince(t: number): number {
  return stallTimes.filter((x) => x >= t).length;
}

const run = (cmd: string, args: string[], timeoutMs = 4_000): string => {
  try {
    const r = spawnSync(cmd, args, { encoding: "utf8", timeout: timeoutMs });
    return `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  } catch (err) {
    return `(${cmd} failed: ${err instanceof Error ? err.message : String(err)})`;
  }
};

/** The machine's state now: the time, the load, the memory and swap, and the ten busiest processes (names only). */
export function runnerState(): string {
  const lines = [`time ${new Date().toISOString()}`, `loadavg ${loadavg().map((x) => x.toFixed(2)).join(" ")}`];
  if (process.platform === "darwin") {
    lines.push(`cpus ${run("sysctl", ["-n", "hw.ncpu"])}  memory ${Math.round(Number(run("sysctl", ["-n", "hw.memsize"])) / 2 ** 30)} GiB`);
    lines.push(`swap ${run("sysctl", ["-n", "vm.swapusage"])}`);
    lines.push(`memory pressure level ${run("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"])} (1 normal, 2 warning, 4 critical)`);
    lines.push(run("vm_stat", []).split("\n").slice(0, 12).join("\n"));
    lines.push("busiest processes (pid, %cpu, %mem, rss KiB, state, command name):");
    lines.push(run("ps", ["-A", "-r", "-o", "pid=,pcpu=,pmem=,rss=,state=,comm="]).split("\n").slice(0, 10).map((l) => l.trim().replace(/\/[^\s]*\//g, "")).join("\n"));
  }
  if (process.platform === "linux") {
    const read = (f: string): string[] => { try { return readFileSync(f, "utf8").split("\n"); } catch { return []; } };
    lines.push(`memory ${read("/proc/meminfo").filter((l) => /^(MemTotal|MemAvailable|SwapTotal|SwapFree):/.test(l)).map((l) => l.replace(/\s+/g, " ")).join(", ")}`);
    for (const what of ["memory", "cpu"]) lines.push(`${what} pressure ${read(`/proc/pressure/${what}`).join(" ").trim()}`);
    const busiest = (by: string) => run("ps", ["-A", `--sort=-${by}`, "-o", "pid=,pcpu=,rss=,state=,comm="]).split("\n").slice(0, 8).map((l) => l.trim()).join("\n");
    lines.push(`most CPU (pid, %cpu, rss KiB, state, command name):\n${busiest("pcpu")}`, `most memory:\n${busiest("rss")}`);
  }
  return lines.join("\n");
}

/** The process `pid` and everything under it: pid, parent, %cpu, rss, state, elapsed, CPU time, command name. */
export function processTree(pid: number): string {
  const rows = run("ps", ["-A", "-o", "pid=,ppid=,pcpu=,rss=,state=,etime=,time=,comm="]).split("\n").map((l) => l.trim().split(/\s+/)).filter((c) => c.length >= 8);
  const under = new Set<number>([pid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const c of rows) if (!under.has(Number(c[0])) && under.has(Number(c[1]))) { under.add(Number(c[0])); grew = true; }
  }
  return rows.filter((c) => under.has(Number(c[0]))).map((c) => `${c.slice(0, 7).join(" ")} ${c.slice(7).join(" ").replace(/\/[^\s]*\//g, "")}`).join("\n");
}

/** A Linux process's threads now: per thread its name, state (R running, S sleeping, D waiting on the disk), kernel wait channel and
 *  the CPU ticks it used over `ms` (a busy thread spins; a blocked one does not move). Read from /proc, names only. */
export function linuxThreads(pid: number, ms = 1_000): string {
  const tasks = (() => { try { return readdirSync(`/proc/${pid}/task`); } catch { return [] as string[]; } })();
  const ticks = (tid: string): number => { try { const f = readFileSync(`/proc/${pid}/task/${tid}/stat`, "utf8").replace(/^.*\) /, "").split(" "); return Number(f[11]) + Number(f[12]); } catch { return -1; } };
  const before = new Map(tasks.map((t) => [t, ticks(t)]));
  spawnSync("sleep", [String(ms / 1000)]);
  const rows = tasks.map((t) => {
    const read = (f: string): string => { try { return readFileSync(`/proc/${pid}/task/${t}/${f}`, "utf8").trim(); } catch { return "?"; } };
    const state = read("stat").replace(/^.*\) /, "").split(" ")[0] ?? "?";
    const used = ticks(t) - (before.get(t) ?? 0);
    return { t, line: `${t}${t === String(pid) ? " (main)" : ""} ${read("comm")} state=${state} wchan=${read("wchan") || "0"} ticks_in_${ms}ms=${used}`, used };
  });
  return rows.sort((a, b) => b.used - a.used).map((r) => r.line).join("\n");
}

/** Linux: the main process's threads (`linuxThreads`), its main thread's kernel stack, what it holds open (its fds' kinds and the unix
 *  sockets it is connected to: names, never contents), and native backtraces by gdb: every thread of the main process, and the main
 *  thread of each process under it. The runner's passwordless sudo is used (a runner forbids attaching to another process as the same
 *  user); a runner with no gdb gets it from its own package source first (CI only: this runs only where `diagnosing()`). Into `file`;
 *  resolves when done or after 4 minutes. */
function linuxStacksTo(pid: number, file: string): Promise<void> {
  // The target may have exited between the missed heartbeat and sampling.
  // Keep the report, but never start a debugger or a package install for a
  // vanished PID. Permission errors still take the normal diagnostic path.
  try { statSync(`/proc/${pid}`); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      try { writeFileSync(file, `Process ${pid} was gone before its threads could be sampled.\n`); } catch { /* the folder is gone */ }
      return Promise.resolve();
    }
  }
  return new Promise((done) => {
    const fds = (() => {
      try {
        const kinds = new Map<string, number>();
        for (const fd of readdirSync(`/proc/${pid}/fd`)) {
          let to = "?";
          try { to = readlinkSync(`/proc/${pid}/fd/${fd}`).replace(/\[\d+\]$/, "").replace(/^\/.*\//, "file:"); } catch { /* gone */ }
          kinds.set(to, (kinds.get(to) ?? 0) + 1);
        }
        return [...kinds].map(([k, n]) => `${k} x${n}`).join(", ");
      } catch { return "(unread)"; }
    })();
    const sockets = run("sudo", ["-n", "ss", "-xp"], 5_000).split("\n").filter((l) => l.includes(`pid=${pid},`)).map((l) => l.replace(/\s+/g, " ").replace(/users:\(.*$/, "").trim()).slice(0, 60).join("\n");
    const parts = [`threads of ${pid} (busiest first):`, linuxThreads(pid), "", `kernel stack of the main thread (${pid}):`, run("sudo", ["-n", "cat", `/proc/${pid}/stack`], 4_000) || "(none read)", "", `its syscall now (number and arguments): ${run("sudo", ["-n", "cat", `/proc/${pid}/syscall`], 2_000)}`, "", `its open fds by kind: ${fds}`, "", `its unix sockets (ss -xp):`, sockets || "(none listed)"];
    const children = processTree(pid).split("\n").map((l) => Number(l.trim().split(/\s+/)[0])).filter((p) => Number.isSafeInteger(p) && p > 0 && p !== pid).slice(0, 10);
    const write = (gdb: string): void => { try { writeFileSync(file, `${parts.join("\n")}\n\nnative backtraces (gdb):\n${gdb}\n`); } catch { /* the folder is gone */ } done(); };
    const gdbPath = (): string => run("sh", ["-c", "command -v gdb || true"], 2_000);
    let gdb = gdbPath();
    if (gdb === "") {
      // CI's own runner, which has none: its package source, a few seconds to a minute. The hung app waits meanwhile; nothing else does.
      run("sudo", ["-n", "sh", "-c", "DEBIAN_FRONTEND=noninteractive apt-get install -y -q gdb >/dev/null 2>&1 || (apt-get update -q >/dev/null 2>&1 && DEBIAN_FRONTEND=noninteractive apt-get install -y -q gdb >/dev/null 2>&1)"], 180_000);
      gdb = gdbPath();
      if (gdb === "") return write("(no gdb on this runner, and it couldn't be installed)");
      parts.push("", "(gdb was installed for this report)");
    }
    const args = ["-n", gdb, "-p", String(pid), "-batch", "-nx", "-ex", "set pagination off", "-ex", "thread apply all bt 40"];
    execFile("sudo", args, { timeout: 60_000, maxBuffer: 32 * 1024 * 1024 }, (err, outText, errOut) => {
      const main = `${String(outText)}${err !== null ? `\n(gdb: ${err.message.slice(0, 200)}) ${String(errOut).slice(0, 400)}` : ""}`;
      const kids = children.map((c) => `--- process ${c} (${run("cat", [`/proc/${c}/comm`], 1_000)}), its main thread:\n${run("sudo", ["-n", gdb, "-p", String(c), "-batch", "-nx", "-ex", "set pagination off", "-ex", "bt 30"], 30_000)}`).join("\n");
      write(`${main}\n\n${kids}`);
    });
  });
}

/** `sample <pid> <seconds>` into `file` (what the main thread is doing); resolves when it has finished or after 60 s. On Linux, the
 *  threads and the native backtraces instead (`linuxStacksTo`). */
function sampleTo(pid: number, seconds: number, file: string): Promise<void> {
  if (process.platform === "linux") return linuxStacksTo(pid, file);
  return new Promise((done) => {
    const finish = (): void => done();
    const first = execFile("/usr/bin/sample", [String(pid), String(seconds), "-file", file], { timeout: 60_000 }, (err) => {
      if (err === null) return finish();
      // Not allowed to look at that process as this user: the runner's own passwordless sudo, if it has one.
      execFile("sudo", ["-n", "/usr/bin/sample", String(pid), String(seconds), "-file", file], { timeout: 60_000 }, () => finish());
    });
    first.on("error", finish);
  });
}

export interface StallOptions {
  /** The app's name in the run (`app`, `ui-app`, ...), its main process and its DevTools port. */
  name: string;
  pid: number;
  port: number;
  /** The kept logs' folder. */
  logs: string;
  /** One progress line. */
  say(line: string): void;
  /** Whether the app's process is still there. */
  alive(): boolean;
  /** How the list is asked for (the real one is a `fetch`); tests give their own. */
  ask?(port: number, timeoutMs: number): Promise<void>;
}

const STALL_AFTER_MS = 2_000;
const ASK_TIMEOUT_MS = 2_500;
const MAX_REPORTS = 4;
/** Reports in flight (a sample takes a few seconds): the run waits for them before it ends. */
const pending = new Set<Promise<void>>();
export const stallReportsDone = async (): Promise<void> => { await Promise.race([Promise.allSettled([...pending]), new Promise((r) => setTimeout(r, process.platform === "linux" ? 300_000 : 70_000))]); };

const defaultAsk = async (port: number, timeoutMs: number): Promise<void> => {
  const r = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
  await r.text();
};

/** Watches one app until its process goes. Returns a function that stops the watch. */
export function watchAppStall(o: StallOptions): () => void {
  const ask = o.ask ?? defaultAsk;
  let stopped = false;
  let stalledSince: number | undefined;
  let reports = 0;
  let reported = false;
  // An app still starting (its first target list not yet answered) is not stalled: it is a process the machine is still loading.
  let answered = false;
  let lastTick = Date.now();
  const timer = setInterval(() => {
    if (stopped) return;
    if (!o.alive()) { stop(); return; }
    const t0 = Date.now();
    // The harness's own timer: a tick far later than a second means this process was not run for that long.
    if (t0 - lastTick > 2_500) { noteStall(); o.say(`STALL: the harness itself ran ${((t0 - lastTick) / 1000).toFixed(1)} s late (its 1 s timer): the whole runner was held up. ${runnerState().split("\n").slice(0, 4).join("; ")}`); }
    lastTick = t0;
    void Promise.race([ask(o.port, ASK_TIMEOUT_MS), new Promise<void>((_, no) => setTimeout(() => no(new Error("no answer")), ASK_TIMEOUT_MS + 200).unref?.())]).then(
      () => {
        const took = Date.now() - t0;
        if (took < ASK_TIMEOUT_MS && took < STALL_AFTER_MS) {
          answered = true;
          if (stalledSince !== undefined && reported) o.say(`STALL over: ${o.name} (pid ${o.pid}) answered its target list again, ${((Date.now() - stalledSince) / 1000).toFixed(1)} s after it stopped`);
          stalledSince = undefined;
          reported = false;
          return;
        }
        begin(t0);
      },
      () => begin(t0),
    );
  }, 1_000);
  const stop = (): void => { stopped = true; clearInterval(timer); };
  const begin = (t0: number): void => {
    if (stopped || !o.alive() || !answered) return;
    stalledSince ??= t0;
    if (reported || Date.now() - stalledSince < STALL_AFTER_MS || reports >= MAX_REPORTS) return;
    reported = true;
    reports++;
    const n = reports;
    const base = join(o.logs, `stall-${o.name}-${o.pid}-${n}`);
    const state = runnerState();
    noteStall();
    o.say(`STALL: ${o.name} (pid ${o.pid}) has not answered its DevTools target list for ${((Date.now() - stalledSince) / 1000).toFixed(1)} s (report ${base}.txt). ${state.split("\n").slice(0, 4).join("; ")}`);
    mkdirSync(o.logs, { recursive: true });
    writeFileSync(`${base}.txt`, `${state}\n\nthe app's processes (pid ppid %cpu rss state elapsed cputime command):\n${processTree(o.pid)}\n`);
    const job = sampleTo(o.pid, 3, `${base}.sample.txt`).then(() => {
      try { writeFileSync(`${base}.after.txt`, `${runnerState()}\n\nthe app's processes:\n${processTree(o.pid)}\nalive: ${o.alive()}\n`); } catch { /* the folder is gone */ }
    });
    pending.add(job);
    void job.finally(() => pending.delete(job));
  };
  return stop;
}

/** One observer for the whole Windows pair. Starting another PowerShell
 * process at every engine restart both competed with the engine and missed
 * startup holds. Only PIDs registered by this harness are sampled. */
export function windowsThreadWatch(logs: string): (pid: number, name: string) => void {
  if (process.platform !== "win32") return () => {};
  const registrations = join(logs, "watched-engines.txt");
  const script = `
    $parent = [Diagnostics.Process]::GetProcessById(${process.pid})
    $memoryFile = Join-Path $env:MOSS_WATCH_DIR 'memory.csv'
    $columns = 'utc,physical_mib,available_mib,committed_mib,limit_mib,peak_mib'
    foreach ($group in 'harness','engine','app','helper','observer','other') {
      $columns += ",$($group)_count,$($group)_ws_kib,$($group)_private_kib"
    }
    $columns += ',missed,reads_sec,pages_in_sec,disk_ms,disk_ops_sec,disk_queue,io_missed,bun_helpers,bun_ws_kib,bun_private_kib'
    foreach ($group in 'harness','engine','app','helper','observer') {
      $columns += ",$($group)_io_ops,$($group)_io_kib"
    }
    $columns += ',other_io_ops,other_io_kib,pages_out_sec,c_ms,c_write_bytes_sec,d_ms,d_write_bytes_sec,busiest_io_kib'
    [IO.File]::WriteAllText($memoryFile, $columns + [Environment]::NewLine)
    try { Add-Type -TypeDefinition ([IO.File]::ReadAllText($env:MOSS_WATCH_MEMORY)) -ErrorAction Stop; $measure = $true }
    catch { [IO.File]::AppendAllText($memoryFile, 'load error: ' + $_.Exception.GetType().Name + [Environment]::NewLine); $measure = $false }
    $nextMemory = [DateTime]::MinValue
    $watch = @{}
    $seen = @{}
    while (!$parent.HasExited) {
      foreach ($line in (Get-Content -LiteralPath $env:MOSS_WATCH_FILE -ErrorAction SilentlyContinue)) {
        if ($seen[$line] -or $line -notmatch '^(daemon-[a-z0-9-]+) ([0-9]+)$') { continue }
        $name = $Matches[1]
        try {
          $p = [Diagnostics.Process]::GetProcessById([int]$Matches[2])
          $t = $p.Threads | Sort-Object StartTime | Select-Object -First 1
          if ($t) { $watch[$name] = @($p, $t.Id); $seen[$line] = $true }
        } catch { $seen[$line] = $true }
      }
      foreach ($name in @($watch.Keys)) {
        try {
          $p, $tid = $watch[$name]
          if ($p.HasExited) { $watch.Remove($name); continue }
          $p.Refresh()
          $t = $p.Threads | Where-Object Id -eq $tid | Select-Object -First 1
          if (!$t) { continue }
          $state = [string]$t.ThreadState
          if ($state -eq 'Wait') { $state += '/' + [string]$t.WaitReason }
          $sample = '{0:o} {1} cpu_ms={2} rss_mib={3}' -f [DateTime]::UtcNow,$state,$t.TotalProcessorTime.TotalMilliseconds,[int]($p.WorkingSet64 / 1MB)
          [IO.File]::AppendAllText((Join-Path $env:MOSS_WATCH_DIR ("thread-" + $name + ".txt")), $sample + [Environment]::NewLine)
        } catch { if ($p.HasExited) { $watch.Remove($name) } }
      }
      if ($measure -and [DateTime]::UtcNow -ge $nextMemory) {
        $nextMemory = [DateTime]::UtcNow.AddSeconds(2)
        try {
          $engineIds = [int[]]@($watch.Values | ForEach-Object { $_[0].Id })
          $row = [PairMemory]::Read($parent.Id, $PID, $engineIds)
          [IO.File]::AppendAllText($memoryFile, $row + [Environment]::NewLine)
        } catch { [IO.File]::AppendAllText($memoryFile, 'sample error: ' + $_.Exception.GetType().Name + [Environment]::NewLine) }
      }
      Start-Sleep -Milliseconds 500
    }`;
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true, stdio: "ignore", env: { ...process.env, MOSS_WATCH_FILE: registrations, MOSS_WATCH_DIR: logs, MOSS_WATCH_MEMORY: join(import.meta.dir, "windows-memory.cs") },
  });
  child.on("error", () => { /* diagnostics only */ });
  child.unref();
  return (pid, name) => {
    if (!Number.isSafeInteger(pid) || pid <= 0 || !/^daemon-[a-z0-9-]+$/.test(name)) return;
    void appendFile(registrations, `${name} ${pid}\n`).catch(() => undefined);
  };
}

/** Every 10 s, one line in `<logs>/runner.log`: the time, the load, the memory pressure and the three busiest processes (names only),
 *  so a row that failed at a moment can be read against how busy the machine was then. Returns a function that stops it. */
export function startRunnerLog(logs: string): () => void {
  mkdirSync(logs, { recursive: true });
  const file = join(logs, "runner.log");
  if (process.platform === "win32") {
    // Git Bash's ps rejects procps flags. Launching it synchronously also
    // blocks the acceptance app's heartbeat while Windows starts a process.
    // Read system counters in place, and keep disk writes off the event loop.
    let stopped = false;
    const sample = async () => {
      const busy = await cpuBusy();
      if (stopped) return;
      const mib = (bytes: number) => Math.round(bytes / 2 ** 20);
      await appendFile(file, `${new Date().toISOString()} CPU ${Math.round(busy * 100)}% free ${mib(freemem())} of ${mib(totalmem())} MiB harness RSS ${mib(process.memoryUsage().rss)} MiB\n`);
    };
    const tick = () => { void sample().catch(() => { /* the run folder may already be gone */ }); };
    tick();
    const timer = setInterval(tick, 10_000);
    timer.unref?.();
    return () => { stopped = true; clearInterval(timer); };
  }
  const line = (): void => {
    // macOS's ps sorts with -r; procps (Linux) with --sort.
    const busiest = run("ps", process.platform === "darwin" ? ["-A", "-r", "-o", "pcpu=,comm="] : ["-A", "--sort=-pcpu", "-o", "pcpu=,comm="], 3_000).split("\n").slice(0, 3).map((l) => l.trim().replace(/\/[^\s]*\//g, "")).join(" | ");
    // Free memory and the pages read from disk since boot (a jump in it between two lines: the machine was paging programs in).
    const vm = process.platform === "darwin" ? run("vm_stat", [], 2_000) : "";
    const free = /Pages free:\s+(\d+)/.exec(vm)?.[1];
    const pageSize = Number(/page size of (\d+) bytes/.exec(vm)?.[1] ?? 16384);
    const pageins = /Pageins:\s+(\d+)/.exec(vm)?.[1];
    const memory = free === undefined ? "" : ` free ${Math.round((Number(free) * pageSize) / 2 ** 20)} MiB pageins ${pageins ?? "?"}`;
    const pressure = process.platform === "darwin" ? ` pressure ${run("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], 2_000)} swap ${run("sysctl", ["-n", "vm.swapusage"], 2_000).split("  ")[1] ?? "?"}` : "";
    try { appendFileSync(file, `${new Date().toISOString()} load ${loadavg().map((x) => x.toFixed(1)).join(" ")}${memory}${pressure} busiest ${busiest}\n`); } catch { /* the folder is gone */ }
  };
  line();
  const t = setInterval(line, 10_000);
  t.unref?.();
  return () => clearInterval(t);
}

/** The daemon's own word that an app has not answered `app.ping` for a while (packages/core/src/ipc/moss.ts, half of the way to the 15 s
 *  after which it ends the app): read from the run's daemon logs, and at that moment each running app is looked at (its machine state, its
 *  processes, a `sample` of its main thread), because the app is ended 10 s later. This is the signal the engine itself acts on, so it
 *  catches the stall that the DevTools list (`watchAppStall`) did not (run 44851355486: the daemon ended the app, the list had answered). */
export function watchPingLines(o: { logs: string; apps(): { name: string; pid: number; alive(): boolean }[]; say(line: string): void }): () => void {
  const offsets = new Map<string, number>();
  let n = 0;
  const timer = setInterval(() => {
    let files: string[] = [];
    try { files = readdirSync(o.logs).filter((f) => /^daemon-\d+\.log$/.test(f)); } catch { return; }
    for (const f of files) {
      const file = join(o.logs, f);
      let size = 0;
      try { size = statSync(file).size; } catch { continue; }
      const from = offsets.get(f) ?? 0;
      if (size <= from) { offsets.set(f, size); continue; }
      offsets.set(f, size);
      let text = "";
      try { text = readFileSync(file, "utf8").slice(from); } catch { continue; }
      for (const m of text.matchAll(/the app \(connection (\d+)\) has not answered app\.ping for (\d+) ms/g)) {
        if (n >= MAX_REPORTS) return;
        n++;
        const apps = o.apps().filter((a) => a.alive());
        noteStall();
        o.say(`STALL: the daemon (${f}) says the app (connection ${m[1]}) has not answered app.ping for ${m[2]} ms; looking at ${apps.map((a) => `${a.name} (pid ${a.pid})`).join(", ") || "no running app"}. ${runnerState().split("\n").slice(0, 4).join("; ")}`);
        for (const a of apps) {
          const base = join(o.logs, `stall-ping-${n}-${a.name}-${a.pid}`);
          writeFileSync(`${base}.txt`, `${runnerState()}\n\nthe app's processes (pid ppid %cpu rss state elapsed cputime command):\n${processTree(a.pid)}\n`);
          const job = sampleTo(a.pid, 3, `${base}.sample.txt`).then(() => {
            try { writeFileSync(`${base}.after.txt`, `${runnerState()}\n\nthe app's processes:\n${processTree(a.pid)}\nalive: ${a.alive()}\n`); } catch { /* the folder is gone */ }
          });
          pending.add(job);
          void job.finally(() => pending.delete(job));
        }
      }
    }
  }, 500);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** How busy the CPUs were over `windowMs` right now, 0 to 1 (the share of CPU time not idle, from `os.cpus()` twice). Not the load average:
 *  that is a one-minute decay and reads 60 for minutes after a build that has long ended (every macOS job of run 46660209081 waited the whole
 *  240 s at "load 65" and started the rows at 8 to 15). */
export async function cpuBusy(windowMs = 1_000): Promise<number> {
  const total = (): { idle: number; all: number } => cpus().reduce((a, c) => ({ idle: a.idle + c.times.idle, all: a.all + c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq }), { idle: 0, all: 0 });
  const a = total();
  await new Promise<void>((r) => setTimeout(r, windowMs));
  const b = total();
  const all = b.all - a.all;
  return all <= 0 ? 0 : Math.max(0, Math.min(1, 1 - (b.idle - a.idle) / all));
}

/** Before the first row: wait until the machine is quiet, at most `maxMs` (`MOSS_ACCEPT_SETTLE_MS`, default 240 s), and say how long it
 *  waited and where the rows start. Quiet is BOTH halves, three samples running: the CPUs under half busy over a second AND the one-minute
 *  load under two per CPU. Either half alone lies: an idle second on a runner whose load is 41 on 3 CPUs is a gap between the background
 *  services' bursts (the rows then starve in them and a daemon's main thread is held seconds at a time), and the load alone is a lagging
 *  decay that reads high for a minute after the burst that made it ended — so the load half is a gate on top of the measured CPU, never the
 *  only reading, and the bound ends the wait either way. Never fails: a machine that stays busy is run on, with the wait on record (row 70
 *  once failed on a start at load 71 with 3 CPUs). Seams: `busy`, `sleep`, `now`, `load`, `cpus`. */
export async function settleLoad(say: (line: string) => void, o: { maxMs?: number; busy?: () => Promise<number>; load?: () => number; cpus?: () => number; sleep?: (ms: number) => Promise<void>; now?: () => number } = {}): Promise<{ waitedMs: number; busy: number; load: number }> {
  const envMs = Number(process.env.MOSS_ACCEPT_SETTLE_MS);
  const maxMs = o.maxMs ?? (Number.isFinite(envMs) && envMs >= 0 && process.env.MOSS_ACCEPT_SETTLE_MS !== undefined ? envMs : 240_000);
  const busy = o.busy ?? (() => cpuBusy()), load = o.load ?? (() => loadavg()[0]!), now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const loadBound = 2 * Math.max(1, o.cpus?.() ?? cpus().length);
  const isQuiet = (busyShare: number, loadNow: number): boolean => busyShare < 0.5 && loadNow < loadBound;
  const start = now();
  let current = await busy(), currentLoad = load(), quiet = isQuiet(current, currentLoad) ? 1 : 0, said = false;
  while (quiet < 3 && now() - start < maxMs) {
    if (!said) { said = true; say(`the CPUs are ${(current * 100).toFixed(0)}% busy (load ${currentLoad.toFixed(1)}): waiting up to ${Math.round(maxMs / 1000)} s before the first row`); }
    await sleep(2_000);
    current = await busy();
    currentLoad = load();
    quiet = isQuiet(current, currentLoad) ? quiet + 1 : 0;
  }
  const waitedMs = now() - start;
  say(`the rows start after ${(waitedMs / 1000).toFixed(0)} s of waiting, the CPUs ${(current * 100).toFixed(0)}% busy, load ${currentLoad.toFixed(1)}${quiet < 3 ? ": still busy, run on" : ""}`);
  return { waitedMs, busy: current, load: currentLoad };
}
