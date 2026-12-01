// The packaged host, started the way the unit or task starts it (`<installed executable> --moss-program=host`): the process that comes up
// must have the installed file's identity, with no launcher, stub or re-launch in between, or a release engine would refuse its host.ready
// (packages/core/src/host/host-image.ts). It needs no engine: only the pid, read with the engine's own identity code
// (packages/core/src/platform/image-identity.ts: /proc/<pid>/exe on Linux, QueryFullProcessImageNameW and the final-path rule on Windows).
//
//   bun scripts/release/host-identity-check.ts <label> <executable>...    prints `<label>: …: yes|no (…)` per executable; exit 1 on any no.
import { mkdtempSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { killTree } from "../acceptance/win";
import { fileIdentity, peerImageIdentity } from "../../packages/core/src/platform/image-identity";

const os = process.platform === "win32" ? "win32" : process.platform === "linux" ? "linux" : null;

const yesSoFar = (seen: string | null, want: string | null): boolean => want !== null && seen === want;

export async function hostIdentityLine(label: string, exe: string): Promise<{ yes: boolean; line: string }> {
  if (os === null) return { yes: true, line: `${label}: not checked on this system` };
  const home = mkdtempSync(join(tmpdir(), "moss-host-identity-"));
  const want = fileIdentity(exe);
  const child = Bun.spawn([exe, "--moss-program=host", "--moss-headless", "--use-mock-keychain", "--no-sandbox"], {
    env: { ...process.env, MOSS_HOME: join(home, "moss"), ...(os === "linux" ? { HOME: home } : {}) }, stdout: "ignore", stderr: "ignore", stdin: "ignore",
  });
  let seen: string | null = null;
  let how = "";
  try {
    // Polled fast and read before the exit is looked at: the identity is the file's from the exec on, for as long as the process lives (a
    // host with no display or no engine may end a second later, which is not what is asked here).
    for (let i = 0; i < 400; i++) {
      seen = peerImageIdentity(child.pid, os);
      if (seen !== null && seen === want) break;
      if (child.exitCode !== null) { how = `exited with ${child.exitCode} before its image was the installed file`; break; }
      await Bun.sleep(50);
    }
    if (how === "" && seen !== want) how = `identity ${seen ?? "unreadable"} against the installed file's ${want ?? "unreadable"}`;
    let exeNow = "";
    if (os === "linux") { try { exeNow = readlinkSync(`/proc/${child.pid}/exe`); } catch { exeNow = yesSoFar(seen, want) ? exe : "(gone)"; } }
    const yes = want !== null && seen === want;
    return { yes, line: `${label}: the process started from the installed executable has the installed file's identity: ${yes ? "yes" : "no"} (${os === "linux" ? `exe → ${exeNow}` : exe}${yes ? "" : `; ${how}`})` };
  } finally {
    try { if (os === "win32") killTree(child.pid); else child.kill(); } catch { /* gone */ }
    await Promise.race([child.exited, Bun.sleep(5_000)]);
    try { rmSync(home, { recursive: true, force: true }); } catch { /* a locked image on Windows: left */ }
  }
}

if (import.meta.main) {
  const [label, ...exes] = process.argv.slice(2);
  let bad = false;
  for (const exe of exes) {
    const r = await hostIdentityLine(label ?? "host", exe);
    console.log(r.line);
    if (!r.yes) bad = true;
  }
  if (exes.length === 0) { console.error("host-identity-check: no executable given"); process.exitCode = 2; }
  else process.exitCode = bad ? 1 : 0;
}
