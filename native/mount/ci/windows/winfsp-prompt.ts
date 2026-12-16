// CI only (lane WM, session0.ps1): the product's own WinFsp step, for real. The pinned installer is copied into a folder whose
// name has a space, and `installWinFspWithPrompt` (what the app runs when the person picks by-folder) runs msiexec elevated
// through the real PowerShell and the real runLinesOf, the question answered yes the way an elevated runner answers it. Then
// WinFsp is read back as the engine reads it. One `[wme]` line a fact; a non-zero exit when WinFsp isn't there afterwards.
//   bun winfsp-prompt.ts <the pinned installer> <the folder to run it from>
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { win32 } from "node:path";
import { winfspInstalledAsync } from "../../../../packages/core/src/mount/windows-mounts";
import { installWinFspWithPrompt, runLinesOf, WINFSP_PIN } from "../../../../packages/core/src/mount/winfsp-setup";

const [src, dir] = process.argv.slice(2);
if (src === undefined || dir === undefined) throw new Error("usage: winfsp-prompt.ts <installer> <folder>");
mkdirSync(dir, { recursive: true });
copyFileSync(src, win32.join(dir, WINFSP_PIN.file));
console.log(`[wme] prompt.dir=${dir} hasSpace=${dir.includes(" ")} before.installed=${await winfspInstalledAsync()}`);
let approved = 0;
const r = await installWinFspWithPrompt({
  dir,
  // The real runner, its command line named in the log (the script travels encoded; its decoded form is what msiexec's line comes from).
  runLines: (argv, onLine, timeoutMs) => {
    const enc = argv.indexOf("-EncodedCommand");
    if (enc > 0) console.log(`[wme] prompt.script=${Buffer.from(argv[enc + 1]!, "base64").toString("utf16le")}`);
    return runLinesOf(argv, onLine, timeoutMs);
  },
}, () => { approved++; });
const after = await winfspInstalledAsync();
const dll = existsSync("C:\\Program Files (x86)\\WinFsp\\bin\\winfsp-x64.dll");
console.log(`[wme] prompt.result=${JSON.stringify(r)} approvedCalls=${approved} after.installed=${after} dll=${dll}`);
if (r.kind !== "installed" || approved !== 1 || !after || !dll) process.exit(1);
