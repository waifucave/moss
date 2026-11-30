// `moss-core sandbox status [--run "<command>"]` on Linux (lane MQ, mq-15): runs one command the way a bot's Bash does, through the
// engine's own fence (bubblewrap), in a throwaway home, and says whether it ran or why it was refused, in the engine's own words
// (the cause and the way out where Ubuntu's restriction is on and no profile for bubblewrap attaches). It is what a package install
// is proven with: the installed, compiled binary, as an ordinary user. Nothing of the user's is read or written: the fence's home,
// MOSS home and temp folder are made in a new temp folder and removed after.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const SANDBOX_STATUS_USAGE = 'usage: moss-core sandbox status [--run "<command>"]';

/** Exit code: 0 the command ran (its own exit status is printed), 1 the sandbox refused it, 2 a bad argument. */
export async function runLinuxSandboxStatus(rest: readonly string[]): Promise<number> {
  let command = "echo moss-sandbox-ran";
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--run" && rest[i + 1] !== undefined) { command = rest[i + 1]!; i++; }
    else { console.error(SANDBOX_STATUS_USAGE); return 2; }
  }
  const { MossFence, fencedSpawner, resolveMossHome } = await import("@waifucave/moss-core");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-sandbox-status-")));
  try {
    const home = join(root, "home");
    const project = join(home, "project");
    for (const d of [join(home, ".moss"), project, join(root, "tmp")]) mkdirSync(d, { recursive: true });
    // The install marker (what installed this: a package, an app) is read from the real MOSS home, never written there, and copied into the
    // throwaway one, because the refusal's words depend on it (it names the .deb only for an AppImage).
    try {
      const marker = join(resolveMossHome(), "install.json");
      if (existsSync(marker)) writeFileSync(join(home, ".moss", "install.json"), readFileSync(marker, "utf8"));
    } catch { /* no marker: the refusal says what applies to any install */ }
    const fence = new MossFence({ os: "linux", home, mossHome: join(home, ".moss"), temp: join(root, "tmp") });
    const r = await fencedSpawner({ fence }).run({
      command, cwd: project, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home }, timeoutMs: 60_000,
      who: { caller: { kind: "session", sessionId: "sandbox-status", sessionKind: "coding" } },
    });
    if (r.kind === "refused") { console.log(`sandbox: refused: ${r.reason}`); return 1; }
    if (r.kind === "timeout") { console.log("sandbox: the command timed out"); return 1; }
    console.log(`sandbox: ran (exit ${r.code}): ${`${r.stdout}${r.stderr}`.trim().slice(0, 400)}`);
    return 0;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
