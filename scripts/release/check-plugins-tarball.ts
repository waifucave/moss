// A built daemon and its release's bundled-plugins tarball belong together (#244): the tarball, read as a server
// reads it (packages/update-feed's `readTarball`, streamed from the file), measures to exactly the manifest the daemon embeds, which the
// daemon itself reports (`__bundled-manifest`, run as a server's self-update runs it: self-update.ts's
// `runBundledManifest`, PATH alone).
//
//   bun scripts/release/check-plugins-tarball.ts <moss-core-…> <moss-plugins-…tar.gz>
import { createHash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { formatBundledManifest } from "../../packages/core/src/bundled-plugins-dir";
import { MAX_TARBALL_BYTES, readTarball } from "../../packages/update-feed/src/index";
import { runBundledManifest } from "../../packages/cli/src/self-update";

/** The SHA-256 of the manifest text the tarball's files measure to, read a piece at a time (`gz`: its bytes, or the
 *  pieces of a file as it streams). */
export async function tarballManifestSha256(gz: Uint8Array | AsyncIterable<Uint8Array>): Promise<{ sha256: string; files: number; unpacked: number }> {
  const m: Record<string, { sha256: string; size: number }> = {};
  let unpacked = 0, path = "", size = 0, hash = createHash("sha256");
  const r = await readTarball(gz instanceof Uint8Array ? [gz] : gz, {
    file: (e) => { path = e.path; size = 0; hash = createHash("sha256"); },
    data: (b) => { hash.update(b); size += b.length; },
    end: () => { m[path] = { sha256: hash.digest("hex"), size }; unpacked += size; },
  });
  return { sha256: createHash("sha256").update(formatBundledManifest({ files: m })).digest("hex"), files: r.files, unpacked };
}

/** One plain line: the tarball's packed size, its files' unpacked total, their count, and what is left under the bound
 *  (MAX_TARBALL_BYTES, a disk sanity bound that also counts the tar's own headers and padding, so the room left is a
 *  little less). */
export function sizeLine(packed: number, unpacked: number, files: number): string {
  const mib = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MiB`;
  return `check-plugins-tarball: size: packed ${mib(packed)} (${packed} bytes), unpacked ${mib(unpacked)} (${unpacked} bytes) in ${files} files; ${mib(MAX_TARBALL_BYTES - unpacked)} left under the ${mib(MAX_TARBALL_BYTES)} bound`;
}

export async function main(argv: readonly string[]): Promise<number> {
  const [binary, tarball] = argv;
  if (binary === undefined || tarball === undefined || argv.length !== 2) {
    console.error("usage: check-plugins-tarball <moss-core binary> <moss-plugins tarball>");
    return 2;
  }
  const said = await runBundledManifest(binary);
  if (said === undefined || said === "none") {
    console.error(`check-plugins-tarball: ${binary} ${said === "none" ? "carries no bundled-plugins manifest" : "didn't say which manifest it carries"}`);
    return 1;
  }
  const t = await tarballManifestSha256(createReadStream(tarball, { highWaterMark: 1024 * 1024 }) as AsyncIterable<Uint8Array>);
  console.log(sizeLine(statSync(tarball).size, t.unpacked, t.files));
  if (t.sha256 !== said) {
    console.error(`check-plugins-tarball: ${tarball} (${t.files} files) measures to ${t.sha256}, not the ${said} ${binary} embeds`);
    return 1;
  }
  console.log(`check-plugins-tarball: ${tarball} is the tree ${binary} embeds the manifest of (${t.files} files, sha256 ${said})`);
  return 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
