// Only the elevated reap row uses this. Each successful .used write names the exclusive
// lease for its command. Keep the generation for the verdict, never for the log.
import { join } from "node:path";
import { processStartTime } from "../../src/platform/win-acl";
import { stopStandingStamps, type WinFencedDeps } from "../../src/fence/win-fenced";
import { accountPids, isFreshGeneration, poolStateFiles, runResetTaskArgs, sandboxPool } from "../../src/fence/win-sandbox";

type Instance = { pid: number; start: string };

export function reapFixture(deps: WinFencedDeps) {
  const owner = deps.ownerSid!;
  const pool = sandboxPool(owner);
  const started = deps.processStart ?? processStartTime;
  let lease: { principal: string; generation: string; since: number } | undefined;
  const write = deps.writeFile;
  deps.writeFile = async (path, text, flush) => {
    const ok = await write(path, text, flush);
    if (ok && flush) {
      const member = pool.find((m) => path === poolStateFiles(deps.leasesDir, m.principal).used);
      if (member) lease = { principal: member.principal, generation: text.trim(), since: Date.now() };
    }
    return ok;
  };

  const listed = async (principal: string) => {
    const r = await deps.exec([join(deps.systemRoot, "System32", "tasklist.exe"), "/v", "/fo", "csv", "/nh", "/fi", "IMAGENAME eq mmc.exe"], { timeoutMs: 10_000 });
    if (r.code !== 0) throw new Error("could not list the fixture's MMC processes");
    return accountPids(r.stdout, principal);
  };
  // Capture before the assertions, without holding handles open across the product's reset.
  // Keep FILETIME as decimal text (100 ns ticks since 1601 do not fit a JS number).
  const snapshot = async (until: number): Promise<Instance[]> => {
    if (!lease) return [];
    const { principal, since } = lease;
    const found: Instance[] = [];
    for (const pid of await listed(principal)) {
      const start = started(pid);
      if (!start) continue;
      const ms = Number(BigInt(start) / 10_000n - 11_644_473_600_000n);
      if (ms >= since && ms <= until) found.push({ pid, start });
    }
    return found;
  };
  let captured: Promise<Instance[] | null> = Promise.resolve(null);
  let returned = 0;
  return {
    capture() {
      returned = Date.now();
      captured = snapshot(returned).catch(() => null);
    },
    async clean(): Promise<void> {
      const began = Date.now();
      let seen = await captured;
      let left: Instance[] = [];
      let reset = "unknown";
      let result = "inspection failed";
      try {
        if (!lease) { result = "no lease"; throw new Error("reap fixture did not observe a pool lease"); }
        // A failed observation can only be recovered inside the same, already closed launch interval.
        if (seen === null) seen = await snapshot(returned);
        const instances = seen;
        const { principal, generation } = lease;
        const files = poolStateFiles(deps.leasesDir, principal);
        const fresh = isFreshGeneration(deps.readFile(files.gen), generation);
        reset = fresh ? "new generation" : "not confirmed";
        const remaining = async () => {
          const ids = await listed(principal);
          return instances.filter(({ pid, start }) => {
            if (!ids.includes(pid)) return false;
            const now = started(pid);
            // An exited process can still be listed. Wait for disappearance or definite PID reuse.
            return now == null || now === start;
          });
        };
        left = await remaining();
        if (!left.length) { result = "none left by product"; return; }
        if (fresh && left.some(({ pid, start }) => started(pid) === start)) {
          reset = "FAULT: reset published a new generation while the original MMC was still running";
        }
        const survivors = left.map((p) => p.pid);
        // Pin the process handle before checking its exact creation time and keep it through
        // Kill. No tree kill or name-based termination, even if the PID has been reused.
        const script = left.map(({ pid, start }) => `
          $p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue
          if ($p) {
            try {
              $null = $p.Handle
              if ($p.ProcessName -eq 'mmc' -and $p.StartTime.ToFileTimeUtc() -eq [long]'${start}') { $p.Kill() }
            } catch { $failed = $true } finally { $p.Dispose() }
          }`).join("\n") + "\nif ($failed) { exit 1 }";
        const kill = await deps.exec([join(deps.systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile", "-NonInteractive", "-Command", script], { timeoutMs: 10_000 });
        for (const end = Date.now() + 15_000; (left = await remaining()).length && Date.now() < end;) await Bun.sleep(250);
        result = `product left PID(s) ${survivors.join(",")}, cleanup exit ${kill.code}, still listed: ${left.length}`;
        if (!left.length && !fresh) {
          // Ask for the normal reset. Only its confirmation may take off the stamps.
          await deps.exec(runResetTaskArgs(owner), { timeoutMs: 10_000 });
          await stopStandingStamps(30_000);
        }
        throw new Error(`Product cleanup left the row's MMC listed (reset: ${reset})`);
      } finally {
        console.log(`[suite-b] reap fixture MMC: captured ${seen?.length ?? "unknown"}, ${result}, reset before cleanup: ${reset}, ${Date.now() - began} ms`);
      }
    },
  };
}
