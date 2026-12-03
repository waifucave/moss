// `moss-core sandbox status ["<command>"]` on Linux (lane MQ, mq-15): runs one command the way a bot's Bash does, through the
// engine's own fence (bubblewrap), in a throwaway home, and says whether it ran or why it was refused, in the engine's own words
// (the cause and the way out where Ubuntu's restriction is on and no profile for bubblewrap attaches). It is what a package install
// is proven with: the installed, compiled binary, as an ordinary user. Nothing of the user's is read or written: the fence's home,
// MOSS home and temp folder are made in a new temp folder and removed after.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const SANDBOX_STATUS_USAGE = 'usage: moss-core sandbox status [--grant <attr>=<value>[,<attr>=<value>...]]... ["<command>"]';

/** Exit code: 0 the command ran (its own exit status is printed), 1 the sandbox refused it, 2 a bad argument. */
export async function runLinuxSandboxStatus(rest: readonly string[]): Promise<number> {
  // The command is positional: the top-level parser takes a `--run` flag for itself and prints its help instead. `--grant` (repeatable)
  // grants the run ONE keyring item by its attributes, as the card's Allow does: the proof that the credential broker's relay starts from
  // this install and the command gets the item (a dummy one, in a private keyring).
  const grants: string[] = [];
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--grant") { const v = rest[++i]; if (v === undefined) { console.error(SANDBOX_STATUS_USAGE); return 2; } grants.push(v); } else positional.push(rest[i]!);
  }
  if (positional.length > 1) { console.error(SANDBOX_STATUS_USAGE); return 2; }
  const command = positional[0] ?? "echo moss-sandbox-ran";
  const { MossFence, fencedSpawner, resolveMossHome } = await import("@waifucave/moss-core");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-sandbox-status-")));
  try {
    const home = join(root, "home");
    const project = join(home, "project");
    // A repository's hooks folder, which the fence holds: a command can't write there.
    for (const d of [join(home, ".moss"), project, join(project, ".git", "hooks"), join(root, "tmp")]) mkdirSync(d, { recursive: true });
    // The install marker (what installed this: a package, an app) is read from the real MOSS home, never written there, and copied into the
    // throwaway one, because the refusal's words depend on it (it names the .deb only for an AppImage).
    try {
      const marker = join(resolveMossHome(), "install.json");
      if (existsSync(marker)) writeFileSync(join(home, ".moss", "install.json"), readFileSync(marker, "utf8"));
    } catch { /* no marker: the refusal says what applies to any install */ }
    const fence = new MossFence({ os: "linux", home, mossHome: join(home, ".moss"), temp: join(root, "tmp") });
    const credentials = grants.length === 0 ? undefined : { grants: await grantsFor(grants) };
    if (credentials !== undefined && credentials.grants.length !== grants.length) { console.log("sandbox: no single keyring item matches a --grant"); return 2; }
    const r = await fencedSpawner({ fence }).run({
      command, cwd: project, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home }, timeoutMs: 60_000,
      who: { caller: { kind: "session", sessionId: "sandbox-status", sessionKind: "coding" } },
      ...(credentials === undefined ? {} : { credentials }),
    });
    if (r.kind === "refused") { console.log(`sandbox: refused: ${r.reason}`); return 1; }
    if (r.kind === "timeout") { console.log("sandbox: the command timed out"); return 1; }
    console.log(`sandbox: ran (exit ${r.code}): ${`${r.stdout}${r.stderr}`.trim().slice(0, 400)}`);
    return 0;
  } finally {
    rmSync(root, { recursive: true, force: true });
    // Last, after the command's own line (callers read that one first): whether this engine, run from where it is, can give a bot
    // the folders of the person's other computers (the launcher a deb or rpm installs, found and accepted). The field's name is the
    // same on every OS.
    await sayLiveFolders();
  }
}

/** `sandbox: liveFolders: available`, or `unavailable: <why>`: this computer's mount support as the engine reads it before each command. */
async function sayLiveFolders(): Promise<void> {
  try {
    const { linuxLauncherPair, realLauncherPairDeps, thisComputerMountSupport } = await import("../../core/src/mount/engine-mounts");
    const s = thisComputerMountSupport("linux", { linux: () => linuxLauncherPair(realLauncherPairDeps()) });
    console.log(`sandbox: liveFolders: ${"scope" in s ? "available" : `unavailable: ${s.none}`}`);
  } catch (err) {
    console.log(`sandbox: liveFolders: unavailable: it couldn't be read (${err instanceof Error ? err.message : String(err)})`);
  }
}

/** Each `--grant a=b,c=d` as the one keyring item those attributes name (null items dropped: the caller counts). */
async function grantsFor(specs: readonly string[]): Promise<import("../../core/src/fence/linux-secret-broker").CredentialGrant[]> {
  const { grantForQuery, sessionBusSecrets } = await import("../../core/src/fence/linux-secret-broker");
  const backend = sessionBusSecrets();
  if (backend === null) return [];
  const out: import("../../core/src/fence/linux-secret-broker").CredentialGrant[] = [];
  for (const spec of specs) {
    const ask: Record<string, string> = {};
    for (const pair of spec.split(",")) { const at = pair.indexOf("="); if (at > 0) ask[pair.slice(0, at)] = pair.slice(at + 1); }
    const g = await grantForQuery(backend, ask, spec);
    if (g !== null) out.push(g);
  }
  return out;
}
