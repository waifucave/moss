// How the live folders' setup saves its record, by PowerShell itself: a file of its own, since only Windows runs it (the windows-fence unit job).
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { winfspEditScript } from "../../src/fence/win-winfsp";

const add = winfspEditScript({ mode: "add", groupSid: "S-1-5-21-1-2-3-1006", ownerSid: "S-1-5-21-1-2-3-1001", dir: "C:\\p", nonce: "ab".repeat(8) });

test.skipIf(process.platform !== "win32")("a save that meets another reader of the file waits for it and is saved; another kind of failure is said at once", () => {
  const put = add.slice(add.indexOf("function Put("), add.indexOf("function Save("));
  const dir = mkdtempSync(join(tmpdir(), "winfsp-put-"));
  try {
    const file = join(dir, "record.json");
    writeFileSync(file, "old");
    const script = `$ErrorActionPreference = 'Stop'\n${put}
$held = [IO.File]::Open('${file}', 'Open', 'Read', 'None')
$later = [PowerShell]::Create().AddScript({ param($h) Start-Sleep -Milliseconds 900; $h.Dispose() }).AddArgument($held)
$null = $later.BeginInvoke()
Put '${file}' 'new'
try { Put 'nosuchdrive:\\x' 'new'; 'saved' } catch { 'refused' }`;
    const t0 = Date.now();
    const r = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], { stdout: "pipe", stderr: "pipe" });
    expect(r.stderr.toString()).toBe("");
    expect(r.stdout.toString().trim()).toBe("refused");
    expect(readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim()).toBe("new");
    expect(Date.now() - t0).toBeGreaterThan(800);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);
