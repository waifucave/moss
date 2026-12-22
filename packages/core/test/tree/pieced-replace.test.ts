// A pieced write over a file that was read first (the way the Files preview and an editor panel read a document), and
// over a file another program holds open (Windows: the rename that replaces it is tried again for a moment, then says
// the file is open in another program). The rows that hold a file open run on Windows only (the `tree · windows-latest`
// job runs this folder); the read-then-write row runs everywhere.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { filesApiRoutes } from "../../src/computers/api";
import { holdersOfFile } from "../../src/tree/holders-of";
import { PiecedWrites } from "../../src/files-pieced/pieced";
import { Cluster } from "./cluster-support";

const win = process.platform === "win32";
const winTest = win ? test : test.skip;
const who = { pluginId: "office", caller: { kind: "plugin" as const, pluginId: "office" } };
const rejection = async (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { code?: string; message?: string });
const temps = (dir: string) => readdirSync(dir).filter((n) => n.includes(".moss-write-"));
const OLD = Buffer.from("OLD-WORKBOOK-".repeat(200));
const NEW = Buffer.from("NEW-WORKBOOK-".repeat(300));
const PATH = "home/Studio/work/Budget.xlsx";

let cluster: Cluster | undefined;
const holders: { kill(): void }[] = [];
afterEach(() => {
  for (const h of holders.splice(0)) { try { h.kill(); } catch { /* gone */ } }
  cluster?.close();
  cluster = undefined;
});

async function setup() {
  cluster = new Cluster();
  const studio = await cluster.add("Studio");
  await cluster.join();
  const dir = join(studio.home, "work");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "Budget.xlsx"), OLD);
  const files = filesApiRoutes(studio.node.tree, undefined, new PiecedWrites({ timer: false }));
  return { files, dir, file: join(dir, "Budget.xlsx") };
}

type Routes = ReturnType<typeof filesApiRoutes>;
async function begin(files: Routes, bytes: Uint8Array): Promise<string> {
  const { handle } = (await files["files.writeBegin"]!([PATH], who)) as { handle: string };
  await files["files.writePiece"]!([handle, bytes, 0], who);
  return handle;
}
const commit = (files: Routes, handle: string) => files["files.writeEnd"]!([handle, { commit: true }], who);

/** A PowerShell that opens `file` for reading with sharing Read only (no delete), says READY, holds it `holdMs` (0: until killed). */
async function holdOpen(file: string, holdMs: number): Promise<{ kill(): void; pid: number }> {
  const script = `$f=[IO.File]::Open($env:HELD_FILE,'Open','Read','Read'); [Console]::Out.WriteLine('READY'); [Console]::Out.Flush(); ` +
    (holdMs > 0 ? `Start-Sleep -Milliseconds ${holdMs}; $f.Close()` : "Start-Sleep -Seconds 120");
  const proc = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], { stdout: "pipe", stderr: "ignore", stdin: "ignore", env: { ...process.env, HELD_FILE: file } });
  holders.push(proc);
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

describe("a pieced write over a file", () => {
  test("the holder line says 'holder unknown' where Windows can't be asked", () => {
    expect(holdersOfFile("/no/such/file", "linux")).toBe("holder unknown");
  });

  test("a file read as the Files preview and an editor panel read it (stat, list, whole read in pieces, a text read) is replaced by a pieced write, and no temp is left", async () => {
    const { files, dir, file } = await setup();
    await files["files.stat"]!([PATH], who);
    await files["files.list"]!(["home/Studio/work"], who);
    for (let at = 0; at < OLD.length; at += 1000) await files["files.readBytes"]!([PATH, { offset: at, length: 1000 }], who);
    await files["files.readBytes"]!([PATH], who);
    await files["files.readBytes"]!([PATH, { noFollow: true }], who);
    await files["files.readText"]!([PATH], who).catch(() => undefined);
    await commit(files, await begin(files, NEW));
    console.log(`read first, then pieced write: ${readFileSync(file).length} bytes on disk, temps left ${temps(dir).length}`);
    expect(Buffer.compare(readFileSync(file), NEW)).toBe(0);
    expect(temps(dir)).toEqual([]);
  });

  test("a file another program of this process holds open with a Node handle: the write lands whole or says it is open elsewhere, never half", async () => {
    const { files, dir, file } = await setup();
    const fh = await open(file, "r");
    let outcome: { code?: string; message?: string } | undefined;
    try {
      outcome = await rejection(commit(files, await begin(files, NEW)));
    } finally {
      await fh.close();
    }
    console.log(`Node handle held on the target during the commit (${process.platform}): ${outcome === undefined ? "the write landed" : `refused: ${outcome.message}`}`);
    if (outcome === undefined) expect(Buffer.compare(readFileSync(file), NEW)).toBe(0);
    else expect(Buffer.compare(readFileSync(file), OLD)).toBe(0);
    expect(temps(dir)).toEqual([]);
  });

  winTest("a target another program holds open without sharing delete: the write fails saying so, the target is unchanged and no temp is left", async () => {
    const { files, dir, file } = await setup();
    const handle = await begin(files, NEW);
    const held = await holdOpen(file, 0);
    const started = Date.now();
    const lines: string[] = [];
    const was = console.error;
    console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
    let e: { code?: string; message?: string } | undefined;
    try { e = await rejection(commit(files, handle)); } finally { console.error = was; }
    const took = Date.now() - started;
    held.kill();
    const line = lines.find((l) => l.startsWith("tree: replacing ")) ?? "(no holder line)";
    console.log(`the engine log line: ${line}`);
    expect(line).toMatch(/held by .*(powershell|pwsh)/i);
    expect(line).toContain(`(pid ${held.pid})`);
    console.log(`held open elsewhere: refused after ${took} ms with ${JSON.stringify(e?.message)} (code ${e?.code})`);
    expect(e?.code).toBe("refused");
    expect(e?.message).toMatch(/^home\/Studio\/work\/Budget\.xlsx is open in another program in this environment \(.*(powershell|pwsh).*\)/i);
    expect(took).toBeGreaterThan(1000);
    expect(Buffer.compare(readFileSync(file), OLD)).toBe(0);
    expect(temps(dir)).toEqual([]);
  }, 60_000);

  winTest("a read-only target that no program holds: the write fails with the plain refusal (no 'open in another program'), the target is unchanged and no temp is left", async () => {
    const { files, dir, file } = await setup();
    chmodSync(file, 0o444);
    try {
      const handle = await begin(files, NEW);
      const e = await rejection(commit(files, handle));
      console.log(`read-only target: ${JSON.stringify(e?.message)} (code ${e?.code})`);
      expect(e?.code).toBe("refused");
      expect(e?.message).toBe("this environment refused home/Studio/work/Budget.xlsx");
      expect(Buffer.compare(readFileSync(file), OLD)).toBe(0);
      expect(temps(dir)).toEqual([]);
    } finally {
      chmodSync(file, 0o666);
    }
  }, 60_000);

  winTest("the same handle released within the retry window: the write lands whole and no temp is left", async () => {
    const { files, dir, file } = await setup();
    const handle = await begin(files, NEW);
    await holdOpen(file, 600);
    const started = Date.now();
    await commit(files, handle);
    console.log(`held 600 ms elsewhere: the write landed after ${Date.now() - started} ms`);
    expect(Buffer.compare(readFileSync(file), NEW)).toBe(0);
    expect(temps(dir)).toEqual([]);
  }, 60_000);
});
