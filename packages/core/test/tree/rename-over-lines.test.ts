// The Windows replacing move (`#renameOver`), what it leaves behind: a line in the engine log at the first refusal (so a
// rename a retry then got through still shows), and the person's sentence when the one holding the file is this engine
// itself (no other program to close). The target is held open by a PowerShell that shares only Read (a replacing rename
// is refused while it holds it); Windows only, in the `tree · windows-latest` job, which runs this folder.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalHolder } from "../../src/tree/holder";
import type { FileHolder } from "../../src/tree/holders-of";

const winTest = process.platform === "win32" ? test : test.skip;
const user = { as: { kind: "user", client: "app" } } as const;
const procs: { kill(): void }[] = [];
const roots: string[] = [];
afterEach(async () => {
  for (const p of procs.splice(0)) { try { p.kill(); } catch { /* gone */ } }
  await new Promise((r) => setTimeout(r, 300));
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function setup(holdersOf?: (file: string) => FileHolder[] | null) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "moss-rename-over-")));
  roots.push(home);
  mkdirSync(join(home, "work"));
  writeFileSync(join(home, "work", "doc.txt"), "OLD");
  writeFileSync(join(home, "work", "doc.new"), "NEW");
  const h = new LocalHolder({ clock: { now: () => Date.now() }, name: () => "Studio", home, renameWaits: [50, 100, 200], ...(holdersOf ? { holdersOf } : {}) });
  return { h, file: join(home, "work", "doc.txt") };
}

/** A PowerShell that opens `file` sharing Read only, says READY, and holds it `holdMs` (0: until killed). */
async function holdOpen(file: string, holdMs: number): Promise<{ pid: number }> {
  const script = `$f=[IO.File]::Open($env:HELD_FILE,'Open','Read','Read'); [Console]::Out.WriteLine('READY'); [Console]::Out.Flush(); ` +
    (holdMs > 0 ? `Start-Sleep -Milliseconds ${holdMs}; $f.Close()` : "Start-Sleep -Seconds 120");
  const proc = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], { stdout: "pipe", stderr: "ignore", stdin: "ignore", env: { ...process.env, HELD_FILE: file } });
  procs.push(proc);
  const reader = proc.stdout.getReader();
  let seen = "";
  const deadline = Date.now() + 60_000;
  while (!seen.includes("READY")) {
    if (Date.now() > deadline) throw new Error("the PowerShell that holds the file never said READY");
    const { value, done } = await reader.read();
    if (done) throw new Error("the PowerShell that holds the file ended before READY");
    seen += Buffer.from(value).toString("utf8");
  }
  reader.releaseLock();
  return proc;
}

async function withErrors<T>(fn: () => Promise<T>): Promise<{ lines: string[]; out: T | { code?: string; message?: string } }> {
  const lines: string[] = [];
  const was = console.error;
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try {
    return { lines, out: await fn().catch((e: unknown) => e as { code?: string; message?: string }) };
  } finally {
    console.error = was;
  }
}

describe("a replacing move on Windows, what it says", () => {
  winTest("a rename refused at first and got through by a retry leaves one engine line from the first refusal", async () => {
    const { h, file } = setup();
    const held = await holdOpen(file, 150);
    const { lines, out } = await withErrors(() => h.move("home/Studio/work/doc.new", "home/Studio/work/doc.txt", { ...user, replace: true }));
    console.log(`refused once, then through: ${JSON.stringify(lines)}; result ${JSON.stringify(out)}`);
    expect(out).toBeUndefined();
    expect(readFileSync(file, "utf8")).toBe("NEW");
    const first = lines.filter((l) => l.includes("at the first try"));
    expect(first.length).toBe(1);
    expect(first[0]).toContain(`(pid ${held.pid})`);
    expect(lines.some((l) => l.includes("after 3 retries"))).toBe(false);
  }, 60_000);

  winTest("when the only holder Windows names is this engine's own process, the sentence says MOSS is still reading it (no 'close it there'), after the same retries", async () => {
    const { h, file } = setup(() => [{ pid: process.pid, text: `bun.exe (pid ${process.pid})` }]);
    await holdOpen(file, 0);
    const started = Date.now();
    const { lines, out } = await withErrors(() => h.move("home/Studio/work/doc.new", "home/Studio/work/doc.txt", { ...user, replace: true }));
    const e = out as { code?: string; message?: string };
    console.log(`held by this engine: ${JSON.stringify(e?.message)} (code ${e?.code}) after ${Date.now() - started} ms; lines ${JSON.stringify(lines)}`);
    expect(e?.code).toBe("refused");
    expect(e?.message).toBe("home/Studio/work/doc.txt is still being read by MOSS in this environment, so it can't be replaced yet; try again in a moment");
    expect(e?.message).not.toContain("close it there");
    expect(lines.some((l) => l.includes("at the first try"))).toBe(true);
    expect(lines.some((l) => l.includes("after 3 retries"))).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(300);
    expect(readFileSync(file, "utf8")).toBe("OLD");
  }, 60_000);

  winTest("when another program holds it beside this engine, the sentence names only the other program and says to close it there", async () => {
    const { h, file } = setup(() => [{ pid: process.pid, text: `bun.exe (pid ${process.pid})` }, { pid: 4242, text: "EXCEL.EXE (pid 4242)" }]);
    await holdOpen(file, 0);
    const { out } = await withErrors(() => h.move("home/Studio/work/doc.new", "home/Studio/work/doc.txt", { ...user, replace: true }));
    const e = out as { code?: string; message?: string };
    console.log(`held by this engine and another: ${JSON.stringify(e?.message)}`);
    expect(e?.message).toBe("home/Studio/work/doc.txt is open in another program in this environment (EXCEL.EXE (pid 4242)), so it can't be replaced now; close it there and try again");
  }, 60_000);
});
