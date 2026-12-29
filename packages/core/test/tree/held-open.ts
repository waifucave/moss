// A file held open by another program on Windows, for the rows about replacing it.
/** What holds the file: its pid, `letGo` (it closes the file and ends) and `kill`. */
export interface HeldOpen { pid: number; exited: Promise<number>; letGo(): void; kill(): void }

/** A PowerShell that opens `file` for reading, sharing Read only (no rename over it), and holds it until told. Resolves once it is held. */
export async function holdOpen(file: string): Promise<HeldOpen> {
  const script = "$f=[IO.File]::Open($env:HELD_FILE,'Open','Read','Read'); [Console]::Out.WriteLine('READY'); [Console]::Out.Flush(); [void][Console]::In.ReadLine(); $f.Close()";
  const proc = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], { stdout: "pipe", stderr: "ignore", stdin: "pipe", env: { ...process.env, HELD_FILE: file } });
  const reader = proc.stdout.getReader();
  let seen = "";
  const deadline = Date.now() + 60_000;
  while (!seen.includes("READY")) {
    if (Date.now() > deadline) { proc.kill(); throw new Error("the PowerShell that holds the file never said READY"); }
    const { value, done } = await reader.read();
    if (done) throw new Error("the PowerShell that holds the file ended before READY");
    seen += Buffer.from(value).toString("utf8");
  }
  reader.releaseLock();
  return { pid: proc.pid, exited: proc.exited, letGo: () => { proc.stdin.write("\n"); void proc.stdin.end(); }, kill: () => proc.kill() };
}

/** Runs `write` and lets the file go when the write says Windows refused it once: a moment's hold by what the write does, never by a clock.
 *  Gives the lines it logged. */
export async function letGoOnceRefused(held: HeldOpen, write: () => Promise<unknown>): Promise<{ lines: string[]; error?: { code?: string; message?: string } }> {
  const lines: string[] = [], was = console.error;
  console.error = (...a: unknown[]) => { const line = a.map(String).join(" "); lines.push(line); if (line.includes("at the first try")) held.letGo(); };
  try { await write(); return { lines }; } catch (e) { return { lines, error: e as { code?: string; message?: string } }; } finally { console.error = was; }
}
