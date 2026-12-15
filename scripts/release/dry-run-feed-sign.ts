// The release's update-file signing, proven on the real files with a throwaway key (the release dry run's job on a
// GitHub-hosted runner). It makes an Ed25519 pair in memory, signs every update file of the release plan the way
// `publish.ts --create-draft` does (`signFeeds`), and checks each signature: it verifies against the throwaway public
// key, fails for a changed file, and fails against the key the apps carry (which is the owner's, so the throwaway
// proves the code path and the file set, never the real signature).
//
//   bun scripts/release/dry-run-feed-sign.ts --from <dir>[,<dir>…] [--channel latest|beta]
//
// It reads the folders and prints; it writes nothing, reads no Keychain, and never prints a key. The owner's own
// signing is `publish.ts --create-draft` on their Mac.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateFeedKey, UPDATE_FEED_PUBLIC_KEY, verifyFeed } from "../../packages/update-feed/src/index";
import { parseChannel, type Channel } from "./lib";
import { planRelease, signFeeds } from "./publish";

/** The lines it prints on success; throws with what is wrong otherwise. */
export function dryRunFeedSign(version: string, channel: Channel, dirs: readonly string[], list = (d: string): string[] => readdirSync(d), read = (d: string, n: string): Uint8Array => new Uint8Array(readFileSync(join(d, n)))): string[] {
  const plan = planRelease(version, channel, dirs, list, read);
  if (plan.problems.length > 0) throw new Error(`the release plan has problems: ${plan.problems.join("; ")}`);
  if (plan.feeds.length === 0) throw new Error("the plan has no update files to sign");
  const pair = generateFeedKey();
  const sigs = signFeeds(plan, read, pair.privateKey, pair.publicKey);
  if (sigs.length !== plan.feeds.length) throw new Error(`${sigs.length} signatures for ${plan.feeds.length} update files`);
  const lines: string[] = [];
  const bytesOf = (name: string): Uint8Array => { const a = plan.assets.find((x) => x.name === name); if (a === undefined) throw new Error(`${name} is not in the plan`); return read(a.dir, name); };
  for (const name of plan.feeds) {
    const sig = sigs.find((s) => s.name === `${name}.sig`);
    if (sig === undefined) throw new Error(`no signature made for ${name}`);
    const bytes = bytesOf(name);
    if (!verifyFeed(name, bytes, sig.signature, pair.publicKey).ok) throw new Error(`${name}'s signature doesn't verify against the throwaway public key`);
    const changed = new Uint8Array(bytes.length + 1);
    changed.set(bytes);
    if (verifyFeed(name, changed, sig.signature, pair.publicKey).ok) throw new Error(`${name}'s signature accepted a changed file`);
    if (verifyFeed(`other-${name}`, bytes, sig.signature, pair.publicKey).ok) throw new Error(`${name}'s signature accepted another file name`);
    if (UPDATE_FEED_PUBLIC_KEY !== null && verifyFeed(name, bytes, sig.signature).ok) throw new Error(`${name}'s throwaway signature verifies against the key the apps carry`);
  }
  lines.push(`dry-run-feed-sign: ok: ${plan.feeds.length} update files of v${version} (${channel}) signed with a throwaway key made in memory`);
  lines.push("dry-run-feed-sign: ok: each signature verifies against the throwaway public key, and fails for a changed file and for another file name");
  lines.push(UPDATE_FEED_PUBLIC_KEY === null
    ? "dry-run-feed-sign: note: the app carries no update key in this tree"
    : "dry-run-feed-sign: ok: none verifies against the key the apps carry: the real signature is the owner's step (publish.ts --create-draft, on their Mac)");
  return lines;
}

export function main(argv: readonly string[], root: string): number {
  const flag = (n: string): string | undefined => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  try {
    const from = (flag("--from") ?? "").split(",").filter(Boolean);
    if (from.length === 0) throw new Error("usage: dry-run-feed-sign --from <dir>[,<dir>…] [--channel latest|beta]");
    const version = (JSON.parse(readFileSync(join(root, "apps", "desktop", "package.json"), "utf8")) as { version: string }).version;
    for (const l of dryRunFeedSign(version, parseChannel(flag("--channel") ?? "latest"), from)) console.log(l);
    return 0;
  } catch (err) {
    console.error(`dry-run-feed-sign: ${(err as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2), join(dirname(fileURLToPath(import.meta.url)), "..", "..")));
