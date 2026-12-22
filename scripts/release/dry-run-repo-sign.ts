// The Linux repositories' signing, proven on the release's real metadata with a throwaway key (the release dry run's
// job on a GitHub-hosted runner). It copies the unsigned tree `linux-repo.ts metadata` made into a temp folder, makes an
// OpenPGP Ed25519 key in memory, signs the copy as `linux-repo.ts sign` does (`signTree`), and checks it: every
// signature verifies against the throwaway public key, a changed Release is refused, and the committed public key
// refuses the throwaway signatures (so the throwaway proves the code path and the file set, never the real signature).
// Where gpgv is installed, it also checks the apt signatures with it.
//
//   bun scripts/release/dry-run-repo-sign.ts --repo <dir>
//
// Writes only inside a new temp folder, which it removes; reads no Keychain; never prints a key. The owner's own
// signing is `linux-repo.ts sign` on their Mac.
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as openpgp from "openpgp";
import { generateRepoKey, KEYRING_FILE, signTree, verifyTree } from "./linux-repo";

/** The lines it prints on success; throws with what is wrong otherwise. `committedPublic` is the committed keyring, when there is one. */
export async function dryRunRepoSign(repo: string, committedPublic?: string): Promise<string[]> {
  if (!existsSync(repo)) throw new Error(`${repo} doesn't exist`);
  const work = mkdtempSync(join(tmpdir(), "moss-dry-run-repo-"));
  try {
    const tree = join(work, "tree");
    cpSync(repo, tree, { recursive: true });
    const k = await generateRepoKey();
    const key = await openpgp.readPrivateKey({ armoredKey: k.privateKey });
    await signTree(tree, key, k.publicKey);
    const lines: string[] = [];
    const problems = await verifyTree(tree, k.publicKey);
    if (problems.length > 0) throw new Error(`the throwaway-signed tree doesn't verify: ${problems.join("; ")}`);
    lines.push("dry-run-repo-sign: ok: the repositories' metadata signed with a throwaway key made in memory, and every signature verifies against its public key");
    if (committedPublic !== undefined) {
      const wrong = await verifyTree(tree, committedPublic, { dates: false });
      if (wrong.length === 0) throw new Error("the throwaway signatures verify against the committed public key");
      lines.push("dry-run-repo-sign: ok: the committed public key refuses them: the real signature is the owner's step (linux-repo.ts sign, on their Mac)");
    }
    // A changed Release is refused.
    const release = join(tree, "apt", "dists");
    const suites = ["stable", "beta"].filter((s) => existsSync(join(release, s, "Release")));
    for (const s of suites) {
      const file = join(release, s, "Release");
      const original = readFileSync(file);
      writeFileSync(file, `${original.toString("utf8")}X: changed\n`);
      if (!(await verifyTree(tree, k.publicKey)).some((p) => /doesn't verify/.test(p))) throw new Error(`a changed ${s} Release was accepted`);
      writeFileSync(file, original);
    }
    if (suites.length > 0) lines.push(`dry-run-repo-sign: ok: a changed Release is refused (${suites.join(", ")})`);
    // gpgv, apt's own verifier, where the machine has it.
    const gpgv = spawnSync("gpgv", ["--version"], { encoding: "utf8" });
    if (gpgv.status === 0 && suites.length > 0) {
      writeFileSync(join(work, "key.gpg"), (await openpgp.readKey({ armoredKey: k.publicKey })).write());
      for (const s of suites) {
        const d = join(release, s);
        for (const [sig, file] of [["Release.gpg", "Release"], ["InRelease", ""]] as const) {
          const r = spawnSync("gpgv", ["--keyring", join(work, "key.gpg"), join(d, sig), ...(file === "" ? [] : [join(d, file)])], { encoding: "utf8" });
          if (r.status !== 0) throw new Error(`gpgv refused ${s}/${sig}: ${(r.stderr ?? "").trim()}`);
        }
      }
      lines.push("dry-run-repo-sign: ok: gpgv accepts the apt signatures");
    } else lines.push("dry-run-repo-sign: note: gpgv is not installed here; its check was skipped");
    return lines;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function main(argv: readonly string[], root: string): Promise<number> {
  try {
    const i = argv.indexOf("--repo");
    const repo = i >= 0 ? argv[i + 1] : undefined;
    if (repo === undefined) throw new Error("usage: dry-run-repo-sign --repo <dir>");
    const keyring = join(root, KEYRING_FILE);
    for (const l of await dryRunRepoSign(repo, existsSync(keyring) ? readFileSync(keyring, "utf8") : undefined)) console.log(l);
    return 0;
  } catch (err) {
    console.error(`dry-run-repo-sign: ${(err as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2), join(dirname(fileURLToPath(import.meta.url)), "..", "..")));
