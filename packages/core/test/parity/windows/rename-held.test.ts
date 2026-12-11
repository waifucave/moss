// A small file the core rewrites whole lands even while another program (an antivirus scan, an indexer) briefly holds
// the file being replaced open without sharing delete.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileRuleStore, savedRulesPath } from "../../../src/approvals/rule-store";
import { readJson, writeJsonAtomic } from "../../../src/sessions/atomic-file";

const dir = mkdtempSync(join(tmpdir(), "moss-parity-held-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** PowerShell opens `file` for reading with FileShare.Read (so nobody can rename or delete it) for `ms`; resolves once held. */
async function holdOpen(file: string, ms: number): Promise<{ done: Promise<number> }> {
  const script = `$f = [IO.File]::Open('${file}', 'Open', 'Read', 'Read'); [Console]::Out.WriteLine('held'); [Console]::Out.Flush(); Start-Sleep -Milliseconds ${ms}; $f.Close()`;
  const p = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], { stdout: "pipe", stderr: "ignore", windowsHide: true });
  const reader = p.stdout.getReader();
  let seen = "";
  while (!seen.includes("held")) {
    const { value, done } = await reader.read();
    if (done) throw new Error("PowerShell did not hold the file");
    seen += new TextDecoder().decode(value);
  }
  return { done: p.exited };
}

describe.skipIf(process.platform !== "win32")("a rewrite while another program holds the file", () => {
  test("a session file's write lands while another program briefly holds the file", async () => {
    const file = join(dir, "meta.json");
    writeFileSync(file, '{"v":1}\n');
    const held = await holdOpen(file, 500);
    const t0 = Date.now();
    writeJsonAtomic(file, { v: 2 });
    const waited = Date.now() - t0;
    await held.done;
    console.log(`parity: session file replaced after ${waited} ms while held; v = ${(readJson(file) as { v: number }).v}`);
    expect(readJson(file)).toEqual({ v: 2 });
  });

  test("the saved rules' write lands while another program briefly holds the file", async () => {
    const home = join(dir, "home");
    const store = fileRuleStore(home);
    store.save([]);
    const file = savedRulesPath(home);
    const held = await holdOpen(file, 500);
    const t0 = Date.now();
    store.save([]);
    const waited = Date.now() - t0;
    await held.done;
    console.log(`parity: saved rules replaced after ${waited} ms while held; ${readFileSync(file, "utf8").includes('"rules": []')}`);
    expect(readFileSync(file, "utf8")).toContain('"rules": []');
  });
});
