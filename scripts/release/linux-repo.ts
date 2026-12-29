// MOSS's Linux package repositories (plan §4 M-M2): an apt repository for the deb and a dnf repository for the rpm,
// both signed with an OpenPGP Ed25519 key that exists only in the owner's login Keychain. Where they are hosted is
// the owner's decision (REPO_BASE_URL is the one place that names it); nothing here creates or uploads anything
// unless the owner runs the upload by hand.
//
//   bun scripts/release/linux-repo.ts metadata --from <dir>[,…] --channel latest|beta --out <dir>   (Linux, CI)
//       the repositories' unsigned layout and metadata from the release's debs and rpms: apt's pool and
//       dists/<suite> (apt-ftparchive), dnf's packages and repodata (createrepo_c)
//   bun scripts/release/linux-repo.ts promote --from <the version's beta tree> --out <dir> --version <x.y.z>   (the owner's Mac, `publish.ts --promote`'s next step)
//       the `stable` suite and `rpm/stable` from that version's own beta tree (the run's `moss-linux-repo-beta`), refused unless every package is
//       the version; the tree is unsigned: sign and upload it
//   bun scripts/release/linux-repo.ts sign --dir <dir>                                            (the owner's Mac)
//       signs apt's Release (InRelease, Release.gpg) and dnf's repomd.xml (repomd.xml.asc) with the Keychain's key,
//       after checking it is the one committed in packaging/linux/moss-archive-keyring.asc
//   bun scripts/release/linux-repo.ts refresh --dir <dir>                                         (the owner's Mac)
//       the 30-day keep-alive with no CI run: rewrites only Date and Valid-Until in each suite's Release (nothing else
//       changes, so every hash it lists still holds) and signs the tree again, as `sign` does
//   bun scripts/release/linux-repo.ts upload --dir <dir> [--yes]                                  (the owner's Mac)
//       prints the upload of the signed tree (R2 multipart for large trees); runs it only with --yes, and
//       only when every signature verifies and each Release is current (dated by now, at least MIN_DAYS_LEFT days
//       left, no more than RELEASE_VALID_DAYS ahead)
//   bun scripts/release/linux-repo.ts key --generate | --check                                    (the owner's Mac)
//       makes the key (the private half to the Keychain, the public half into the keyring file) or checks it
//
// Suites: `stable` holds latest releases, `beta` beta ones AND latest ones (a full release fills both, `suitesServed`: a beta user takes
// the newer full release; `publish.ts --promote` fills `stable` from a beta, `promote`). The rpm repository's metadata is signed and lists each
// package's SHA-256 (dnf's repo_gpgcheck), so the packages need no signature of their own.
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as openpgp from "openpgp";
import type { Channel } from "./lib";
import { parseChannel } from "./lib";
import { linuxPackageOf } from "./artifacts";

/** Where the repositories are served: the owner's choice, pending (the controller's ruling). */
export const REPO_BASE_URL = "https://packages.waifucave.com";
/** The bucket the owner's upload writes to (R2), with the same caveat. */
export const REPO_BUCKET = "moss-packages";
export const KEYRING_FILE = "packaging/linux/moss-archive-keyring.asc";
export const REPO_KEY_ITEM = { service: "com.waifucave.moss.core.release", name: "linux-repo-openpgp" } as const;

/**
 * What is wrong with the committed public key of the repositories, or undefined: the file `packaging/linux/moss-archive-keyring.asc`
 * cannot exist until the owner makes the key (`linux-repo.ts key --generate` on their Mac, which writes it: commit it). Without it a
 * person has nothing to verify the apt and dnf repositories against, and the owner's `sign` and `upload` refuse. The message says that.
 */
export function keyringProblem(root: string): string | undefined {
  const file = join(root, KEYRING_FILE);
  if (!existsSync(file)) return `${KEYRING_FILE} does not exist: the Linux repositories' public key has not been made. The owner makes it once, on their Mac: \`bun scripts/release/linux-repo.ts key --generate\` (the private half goes to the login Keychain, the public half to this file), then commits the file. Until then no Linux package may be released: nothing could verify the repositories they update from`;
  if (!readFileSync(file, "utf8").includes("-----BEGIN PGP PUBLIC KEY BLOCK-----")) return `${KEYRING_FILE} is not an armored OpenPGP public key: remake it with \`linux-repo.ts key --generate\` (a rotation) or restore the committed file`;
  return undefined;
}

export function suiteFor(channel: Channel): "stable" | "beta" {
  return channel === "latest" ? "stable" : "beta";
}

/** The suites a run of `channel` writes: a full release fills `stable` AND `beta` (a beta user takes the newer full release too,
 *  through the apt and dnf `beta` suite); a beta run fills `beta` alone. */
export function suitesServed(channel: Channel): Array<"stable" | "beta"> {
  return channel === "latest" ? ["stable", "beta"] : ["beta"];
}

/** How long a signed Release stays valid (30 days, the controller's ruling, pending the owner): apt refuses it after, so the owner re-signs and
 *  uploads the repository within that window. */
export const RELEASE_VALID_DAYS = 30;

/** apt-ftparchive's Release settings for a suite; `now` sets Date (stampRelease sets Valid-Until after it). */
export function releaseConfig(suite: string, now: Date = new Date()): string[] {
  return [
    "-o", `APT::FTPArchive::Release::Date=${aptDate(now)}`,
    "-o", "APT::FTPArchive::Release::Origin=MOSS",
    "-o", "APT::FTPArchive::Release::Label=MOSS",
    "-o", `APT::FTPArchive::Release::Suite=${suite}`,
    "-o", `APT::FTPArchive::Release::Codename=${suite}`,
    "-o", "APT::FTPArchive::Release::Architectures=amd64 arm64",
    "-o", "APT::FTPArchive::Release::Components=main",
  ];
}

/** apt's date form, as apt-ftparchive writes it (RFC 1123, in UTC). */
const aptDate = (d: Date): string => d.toUTCString().replace("GMT", "UTC");

/**
 * A Release's fields, as apt reads them: the first paragraph's `Name: value` lines (names compared without case,
 * continuation lines skipped), each name's values in order.
 */
export function releaseFields(text: string): Map<string, string[]> {
  const fields = new Map<string, string[]>();
  for (const line of text.split("\n")) {
    if (line.trim() === "") break;
    if (line.startsWith(" ") || line.startsWith("\t")) continue;
    const m = /^([^:\s][^:]*):[ \t]*(.*)$/.exec(line);
    if (m === null) continue;
    const name = m[1]!.toLowerCase();
    fields.set(name, [...(fields.get(name) ?? []), m[2]!.trimEnd()]);
  }
  return fields;
}

const fieldCount = (text: string, field: string): number => releaseFields(text).get(field.toLowerCase())?.length ?? 0;

/** An apt date (aptDate's form exactly: RFC 1123 in UTC), or undefined for anything else. */
export function parseAptDate(value: string): Date | undefined {
  if (!/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} UTC$/.test(value)) return undefined;
  const d = new Date(value.replace(/ UTC$/, " GMT"));
  return Number.isNaN(d.getTime()) || aptDate(d) !== value ? undefined : d;
}

/** The fewest days a Release may have left when it is uploaded: a tree near its Valid-Until is refreshed first. */
export const MIN_DAYS_LEFT = 7;

/**
 * A Release's dates, checked as the upload gate needs them: one Date and one Valid-Until, each a real apt date, with
 * Date ≤ now < Valid-Until, at least MIN_DAYS_LEFT days left, and Valid-Until no further than RELEASE_VALID_DAYS
 * (and a day's grace) from now. The problems, none when all hold.
 */
export function releaseDateProblems(text: string, now: Date = new Date()): string[] {
  const fields = releaseFields(text);
  const problems: string[] = [];
  const dates: Partial<Record<"Date" | "Valid-Until", Date>> = {};
  for (const field of ["Date", "Valid-Until"] as const) {
    const values = fields.get(field.toLowerCase()) ?? [];
    if (values.length !== 1) { problems.push(`has ${values.length} ${field} fields, not one`); continue; }
    const d = parseAptDate(values[0]!);
    if (d === undefined) problems.push(`has a ${field} that isn't an apt date (${JSON.stringify(values[0]!.slice(0, 40))})`);
    else dates[field] = d;
  }
  const { Date: date, "Valid-Until": until } = dates;
  if (date !== undefined && date.getTime() > now.getTime()) problems.push(`is dated ${aptDate(date)}, after now`);
  if (until !== undefined) {
    const left = (until.getTime() - now.getTime()) / 86_400_000;
    if (left <= 0) problems.push(`expired at ${aptDate(until)}`);
    else if (left < MIN_DAYS_LEFT) problems.push(`has ${left.toFixed(1)} days left (under ${MIN_DAYS_LEFT}): refresh it first`);
    if (left > RELEASE_VALID_DAYS + 1) problems.push(`is valid until ${aptDate(until)}, more than ${RELEASE_VALID_DAYS} days from now`);
  }
  if (date !== undefined && until !== undefined && until.getTime() <= date.getTime()) problems.push("has a Valid-Until that isn't after its Date");
  return problems;
}

/**
 * Release dated `now`, valid until `now` + RELEASE_VALID_DAYS: Date replaced, and Valid-Until replaced or, when
 * apt-ftparchive wrote none (it takes no fixed Valid-Until from its settings), put right after Date. Every other
 * byte as it was.
 */
export function stampRelease(text: string, now: Date = new Date()): string {
  const until = new Date(now.getTime() + RELEASE_VALID_DAYS * 86_400_000);
  const dates = fieldCount(text, "Date");
  const valid = fieldCount(text, "Valid-Until");
  if (dates !== 1) throw new Error(`Release has ${dates} Date fields, not one`);
  if (valid > 1) throw new Error(`Release has ${valid} Valid-Until fields`);
  const dated = text.replace(/^Date:.*$/im, `Date: ${aptDate(now)}`);
  return valid === 1
    ? dated.replace(/^Valid-Until:.*$/im, `Valid-Until: ${aptDate(until)}`)
    : dated.replace(/^Date:.*$/im, (line) => `${line}\nValid-Until: ${aptDate(until)}`);
}

/**
 * The keep-alive: Release with a new Date and Valid-Until (stampRelease), every other byte as it was. Fails unless
 * each field is there exactly once: a Release without them isn't one this repository wrote.
 */
export function refreshRelease(text: string, now: Date = new Date()): string {
  for (const field of ["Date", "Valid-Until"]) {
    const n = fieldCount(text, field);
    if (n !== 1) throw new Error(`Release has ${n} ${field} fields, not one`);
  }
  return stampRelease(text, now);
}

/** The lines a user adds, for the docs and the repository's own index page. */
export function installLines(suite: "stable" | "beta"): { apt: string[]; dnf: string[] } {
  return {
    apt: [
      `curl -fsSL ${REPO_BASE_URL}/moss-archive-keyring.asc | sudo tee /etc/apt/keyrings/moss.asc > /dev/null`,
      `echo "deb [signed-by=/etc/apt/keyrings/moss.asc] ${REPO_BASE_URL}/apt ${suite} main" | sudo tee /etc/apt/sources.list.d/moss.list`,
      "sudo apt update && sudo apt install moss",
    ],
    dnf: [
      `sudo tee /etc/yum.repos.d/moss.repo <<'EOF'`,
      "[moss]",
      `name=MOSS (${suite})`,
      `baseurl=${REPO_BASE_URL}/rpm/${suite}/$basearch`,
      "enabled=1",
      "repo_gpgcheck=1",
      "gpgcheck=0",
      `gpgkey=${REPO_BASE_URL}/moss-archive-keyring.asc`,
      "EOF",
      "sudo dnf install moss",
    ],
  };
}

const run = (cmd: string[], cwd: string): string => {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if ((r.status ?? 1) !== 0) throw new Error(`${cmd[0]} ${cmd[1] ?? ""} failed: ${(r.stderr ?? "").slice(-1000)}`);
  return r.stdout ?? "";
};

/** The deb's and rpm's architecture, from their file names: the artifact table's packages of BOTH apps (MOSS's `moss`, MOSS Code's
 *  `moss-code`; scripts/release/artifacts.ts), so the repositories carry both, and nothing the table doesn't name. */
export function archOf(name: string): { kind: "deb" | "rpm"; arch: string } | undefined {
  const pkg = linuxPackageOf(name);
  if (pkg === undefined) return undefined;
  const arch = pkg.os === "linux-x64" ? { deb: "amd64", rpm: "x86_64" } : { deb: "arm64", rpm: "aarch64" };
  return { kind: pkg.kind, arch: arch[pkg.kind] };
}

/** The unsigned layout and metadata (Linux: apt-ftparchive, createrepo_c); `now` dates the Release. The apt pool is shared by the suites. */
export function metadata(from: string[], channel: Channel, out: string, now: Date = new Date()): void {
  // The tools below run with another working folder: a relative --out (the release workflow's `linux-repo`) must not follow them there.
  out = resolve(out);
  const suites = suitesServed(channel);
  for (const dir of from) {
    for (const name of readdirSync(dir)) {
      const k = archOf(name);
      if (k === undefined) continue;
      const to = k.kind === "deb" ? [join(out, "apt", "pool", "main", "c", "moss")] : suites.map((suite) => join(out, "rpm", suite, k.arch, "packages"));
      for (const t of to) {
        mkdirSync(t, { recursive: true });
        copyFileSync(join(dir, name), join(t, name));
      }
    }
  }
  const apt = join(out, "apt");
  // Packages lists pool/ paths, which every suite shares: written once, to each suite's folder.
  for (const arch of ["amd64", "arm64"]) {
    const packages = run(["apt-ftparchive", "--arch", arch, "packages", "pool"], apt);
    for (const suite of suites) {
      const bin = join(apt, "dists", suite, "main", `binary-${arch}`);
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "Packages"), packages);
      writeFileSync(join(bin, "Packages.gz"), Bun.gzipSync(new TextEncoder().encode(packages)));
    }
  }
  for (const suite of suites) {
    writeFileSync(join(apt, "dists", suite, "Release"), stampRelease(run(["apt-ftparchive", ...releaseConfig(suite, now), "release", join("dists", suite)], apt), now));
    for (const arch of ["x86_64", "aarch64"]) {
      const repo = join(out, "rpm", suite, arch);
      if (existsSync(repo)) run(["createrepo_c", "--quiet", repo], out);
    }
  }
}

/** The `Version:` of every stanza of a Packages file. */
function packageVersions(text: string): string[] {
  return text.split(/\n\n+/).filter((st) => /^Package:/m.test(st)).map((st) => /^Version:[ \t]*(.*?)\s*$/m.exec(st)?.[1] ?? "(none)");
}

/**
 * `--promote`'s Linux half: the `stable` suite of apt and dnf from the version's OWN beta repository tree (the release run's
 * `moss-linux-repo-beta`; nothing is downloaded here). `betaTree`'s `apt/dists/beta/main/binary-<arch>/Packages and Packages.gz` go to `dists/stable`,
 * its Release is rewritten (Suite, Codename) and given a new Date and Valid-Until (refreshRelease; every hash in it still holds: the
 * files are the same bytes), and `rpm/beta/<arch>/{packages,repodata}` go to `rpm/stable/<arch>` (repodata's hrefs are relative to
 * the repository, so they hold at the new place). The apt pool is copied beside it. Refuses unless every package of the beta tree is
 * `version` (a Debian revision after it, `1.2.3-1`, is the same version), and does every check before the first write. Pure TypeScript; unsigned: the owner signs `out` next. Returns what it wrote.
 */
export function promoteSuite(betaTree: string, out: string, version: string, now: Date = new Date()): { debs: number; rpms: number } {
  betaTree = resolve(betaTree);
  out = resolve(out);
  const betaDists = join(betaTree, "apt", "dists", "beta");
  if (!existsSync(join(betaDists, "Release"))) throw new Error(`${betaTree} holds no apt/dists/beta/Release: it is not a beta repository tree`);
  const archs = readdirSync(join(betaDists, "main")).filter((n) => /^binary-[a-z0-9]+$/.test(n)).sort();
  if (archs.length === 0) throw new Error(`${betaDists} holds no main/binary-<arch>`);
  // Every package is checked before anything is written.
  const problems: string[] = [];
  let debs = 0;
  for (const bin of archs) {
    const text = readFileSync(join(betaDists, "main", bin, "Packages"), "utf8");
    const gz = join(betaDists, "main", bin, "Packages.gz");
    if (!existsSync(gz)) problems.push(`${bin}/Packages.gz is missing`);
    else if (new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(readFileSync(gz)))) !== text) problems.push(`${bin}/Packages.gz is not Packages`);
    for (const v of packageVersions(text)) { debs++; if (v !== version && !v.startsWith(`${version}-`)) problems.push(`a package in ${bin}/Packages is ${v}, not ${version}`); }
  }
  const rpmRoot = join(betaTree, "rpm", "beta");
  const rpmArchs = existsSync(rpmRoot) ? readdirSync(rpmRoot).sort() : [];
  let rpms = 0;
  const versioned = new RegExp(`[-_]${version.replace(/[.*+?^$|()[\]\\{}]/g, "\\$&")}[-_.]`);
  for (const arch of rpmArchs) {
    if (!existsSync(join(rpmRoot, arch, "repodata", "repomd.xml"))) problems.push(`rpm/beta/${arch} has no repodata/repomd.xml`);
    const dir = join(rpmRoot, arch, "packages");
    for (const n of existsSync(dir) ? readdirSync(dir) : []) { rpms++; if (!versioned.test(n)) problems.push(`rpm/beta/${arch}/packages/${n} is not ${version}`); }
    // The repodata's package locations are relative to the repository (`packages/<file>`), so they hold in a copy.
    for (const f of existsSync(join(rpmRoot, arch, "repodata")) ? readdirSync(join(rpmRoot, arch, "repodata")).filter((n) => /primary\.xml(\.gz)?$/.test(n)) : []) {
      const raw = new Uint8Array(readFileSync(join(rpmRoot, arch, "repodata", f)));
      const xml = new TextDecoder().decode(f.endsWith(".gz") ? Bun.gunzipSync(raw) : raw);
      for (const m of xml.matchAll(/<location\b[^>]*\bhref="([^"]*)"/g)) {
        if (/^([a-z]+:|\/)/i.test(m[1]!) || m[1]!.split("/").includes("..")) problems.push(`rpm/beta/${arch}'s ${f} has the location ${m[1]}, not a path inside the repository`);
      }
    }
  }
  if (debs + rpms === 0) problems.push("the beta tree holds no package");
  const release = readFileSync(join(betaDists, "Release"), "utf8");
  if (!/^Suite:.*$/m.test(release) || !/^Codename:.*$/m.test(release)) problems.push("the beta Release has no Suite and Codename to rewrite");
  if (problems.length > 0) throw new Error(`not promoting ${betaTree}: ${problems.join("; ")}`);
  // The new Release is made (it can still throw on its dates) before anything is written.
  const stableRelease = refreshRelease(release.replace(/^Suite:.*$/m, "Suite: stable").replace(/^Codename:.*$/m, "Codename: stable"), now);
  if (out !== betaTree) {
    cpSync(join(betaTree, "apt", "pool"), join(out, "apt", "pool"), { recursive: true });
  }
  const stable = join(out, "apt", "dists", "stable");
  for (const bin of archs) {
    mkdirSync(join(stable, "main", bin), { recursive: true });
    for (const f of ["Packages", "Packages.gz"]) copyFileSync(join(betaDists, "main", bin, f), join(stable, "main", bin, f));
  }
  writeFileSync(join(stable, "Release"), stableRelease);
  for (const arch of rpmArchs) {
    for (const part of ["packages", "repodata"]) {
      if (existsSync(join(rpmRoot, arch, part))) cpSync(join(rpmRoot, arch, part), join(out, "rpm", "stable", arch, part), { recursive: true });
    }
  }
  return { debs, rpms };
}

// ---- the key and the signatures (openpgp.js, in memory: the private key never touches the disk) ----

export interface RepoKeyStore {
  get(item: typeof REPO_KEY_ITEM): Promise<string | null>;
  set(item: typeof REPO_KEY_ITEM & { value: string }): Promise<void>;
}
export const repoKeychain: RepoKeyStore = { get: (i) => Bun.secrets.get(i), set: (i) => Bun.secrets.set(i) };

/**
 * A v4 key with Ed25519 as EdDSA (algorithm 22, `ed25519Legacy` in openpgp.js), the form gpgv and sqv on today's
 * Debian and Ubuntu verify. openpgp.js's `curve25519` is RFC 9580's Ed25519 (algorithm 27), which Ubuntu 24.04's
 * gpgv can't check (apt reports the signature as invalid, ERRSIG). A signing key alone: no encryption subkey, since
 * nothing is ever encrypted to it.
 */
export async function generateRepoKey(): Promise<{ privateKey: string; publicKey: string; fingerprint: string }> {
  const { privateKey, publicKey } = await openpgp.generateKey({ type: "ecc", curve: "ed25519Legacy", subkeys: [], userIDs: [{ name: "MOSS packages", email: "w@waifucave.com" }], format: "armored" });
  const fingerprint = (await openpgp.readKey({ armoredKey: publicKey })).getFingerprint();
  return { privateKey, publicKey, fingerprint };
}

/** The Keychain's private key, checked against the committed public key (never signs with one users can't check). */
export async function repoSigningKey(store: RepoKeyStore, committedPublic: string | undefined): Promise<openpgp.PrivateKey> {
  if (committedPublic === undefined) throw new Error(`there is no ${KEYRING_FILE} yet: the owner runs \`linux-repo.ts key --generate\` and commits it`);
  const armored = await store.get(REPO_KEY_ITEM);
  if (armored === null) throw new Error(`the login Keychain has no ${REPO_KEY_ITEM.service} / ${REPO_KEY_ITEM.name}`);
  const key = await openpgp.readPrivateKey({ armoredKey: armored });
  const pub = await openpgp.readKey({ armoredKey: committedPublic });
  if (key.getFingerprint() !== pub.getFingerprint()) throw new Error(`the Keychain's repository key is not the one in ${KEYRING_FILE}`);
  return key;
}

/**
 * apt's two signatures over Release: the clearsigned InRelease (text, as apt reads it) and Release.gpg, detached over
 * the file's exact bytes (a binary signature, not text mode); dnf's repomd.xml.asc is detached over its bytes too.
 */
export async function signRelease(bytes: Uint8Array, key: openpgp.PrivateKey): Promise<{ inRelease: string; detached: string }> {
  const inRelease = await openpgp.sign({ message: await openpgp.createCleartextMessage({ text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) }), signingKeys: key });
  const detached = await openpgp.sign({ message: await openpgp.createMessage({ binary: bytes }), signingKeys: key, detached: true, format: "armored" });
  return { inRelease: inRelease as string, detached: detached as string };
}

export async function verifyDetached(bytes: Uint8Array, signature: string, publicKey: string): Promise<boolean> {
  try {
    const r = await openpgp.verify({ message: await openpgp.createMessage({ binary: bytes }), signature: await openpgp.readSignature({ armoredSignature: signature }), verificationKeys: await openpgp.readKey({ armoredKey: publicKey }) });
    await r.signatures[0]!.verified;
    return true;
  } catch {
    return false;
  }
}

/** Whether a clearsigned InRelease verifies and says exactly Release's text. */
export async function verifyInRelease(inRelease: string, release: Uint8Array, publicKey: string): Promise<boolean> {
  try {
    const message = await openpgp.readCleartextMessage({ cleartextMessage: inRelease });
    const r = await openpgp.verify({ message, verificationKeys: await openpgp.readKey({ armoredKey: publicKey }) });
    await r.signatures[0]!.verified;
    return r.data === new TextDecoder().decode(release);
  } catch {
    return false;
  }
}

/**
 * Every signature in a signed tree, checked against the committed key, and each Release's dates
 * (releaseDateProblems, against `now`; `dates: false` checks only that each has one Date and one Valid-Until, for
 * signing a tree whose dates a test sets in the past). A suite folder that exists must hold Release, InRelease and
 * Release.gpg. The problems (none means all good).
 */
export async function verifyTree(dir: string, publicKey: string, o: { now?: Date; dates?: boolean } = {}): Promise<string[]> {
  const problems: string[] = [];
  let checked = 0;
  for (const suite of ["stable", "beta"]) {
    const folder = join(dir, "apt", "dists", suite);
    const release = join(folder, "Release");
    if (existsSync(folder)) {
      for (const name of ["Release", "InRelease", "Release.gpg"]) {
        if (!existsSync(join(folder, name))) problems.push(`${relative(dir, join(folder, name))} is missing`);
      }
    }
    if (existsSync(release)) {
      const bytes = new Uint8Array(readFileSync(release));
      // A Release this repository wrote carries one Date and one Valid-Until (stampRelease), and an upload needs
      // them current: apt refuses a Release dated in the future or past its Valid-Until.
      const text = new TextDecoder().decode(bytes);
      const dated = o.dates === false
        ? (["Date", "Valid-Until"] as const).flatMap((field) => { const n = fieldCount(text, field); return n === 1 ? [] : [`has ${n} ${field} fields, not one`]; })
        : releaseDateProblems(text, o.now ?? new Date());
      problems.push(...dated.map((p) => `${relative(dir, release)} ${p}`));
      const inRelease = join(folder, "InRelease");
      const gpg = join(folder, "Release.gpg");
      if (existsSync(inRelease) && !(await verifyInRelease(readFileSync(inRelease, "utf8"), bytes, publicKey))) problems.push(`${relative(dir, inRelease)} doesn't verify`);
      if (existsSync(gpg) && !(await verifyDetached(bytes, readFileSync(gpg, "utf8"), publicKey))) problems.push(`${relative(dir, gpg)} doesn't verify`);
      checked++;
    }
    for (const arch of ["x86_64", "aarch64"]) {
      const repomd = join(dir, "rpm", suite, arch, "repodata", "repomd.xml");
      if (!existsSync(repomd)) continue;
      const asc = `${repomd}.asc`;
      if (!existsSync(asc) || !(await verifyDetached(new Uint8Array(readFileSync(repomd)), readFileSync(asc, "utf8"), publicKey))) problems.push(`${relative(dir, asc)} doesn't verify`);
      checked++;
    }
  }
  if (checked === 0) problems.push("the tree holds no repository metadata");
  return problems;
}

/** The owner's steps (sign, upload, key) run on their Mac alone: never in CI, never elsewhere. */
export function ownerOnly(env: Record<string, string | undefined>, platform: string): string | undefined {
  if (env.CI || env.GITHUB_ACTIONS) return "this is the owner's step, and it never runs in CI";
  if (platform !== "darwin") return "this is the owner's step, on their Mac (the key is in its login Keychain)";
  return undefined;
}

async function sign(dir: string, root: string): Promise<void> {
  const committed = existsSync(join(root, KEYRING_FILE)) ? readFileSync(join(root, KEYRING_FILE), "utf8") : undefined;
  const key = await repoSigningKey(repoKeychain, committed);
  await signTree(dir, key, committed!);
}

/** Every Release in a tree, refreshed (refreshRelease); how many. Fails when there is none. */
export function refreshTree(dir: string, now: Date = new Date()): number {
  let n = 0;
  for (const suite of ["stable", "beta"]) {
    const release = join(dir, "apt", "dists", suite, "Release");
    if (!existsSync(release)) continue;
    writeFileSync(release, refreshRelease(readFileSync(release, "utf8"), now));
    n++;
  }
  if (n === 0) throw new Error(`${dir} holds no apt Release to refresh`);
  return n;
}

/** Signs every Release and repomd.xml in a tree with `key`, puts the keyring beside them, and checks it all. */
export async function signTree(dir: string, key: openpgp.PrivateKey, keyring: string): Promise<void> {
  for (const suite of ["stable", "beta"]) {
    const release = join(dir, "apt", "dists", suite, "Release");
    if (existsSync(release)) {
      const s = await signRelease(new Uint8Array(readFileSync(release)), key);
      writeFileSync(join(dirname(release), "InRelease"), s.inRelease);
      writeFileSync(join(dirname(release), "Release.gpg"), s.detached);
    }
    for (const arch of ["x86_64", "aarch64"]) {
      const repomd = join(dir, "rpm", suite, arch, "repodata", "repomd.xml");
      if (existsSync(repomd)) writeFileSync(`${repomd}.asc`, (await signRelease(new Uint8Array(readFileSync(repomd)), key)).detached);
    }
  }
  writeFileSync(join(dir, "moss-archive-keyring.asc"), keyring);
  // The signatures only: the upload gate checks the dates (a test signs a tree dated in the past on purpose).
  const problems = await verifyTree(dir, keyring, { dates: false });
  if (problems.length > 0) throw new Error(`the signatures don't verify: ${problems.join("; ")}`);
}

/** Every file of the signed tree, with its object key, for the upload. */
export function uploadPlan(dir: string): Array<{ file: string; key: string }> {
  const out: Array<{ file: string; key: string }> = [];
  const walk = (p: string): void => {
    if (statSync(p).isDirectory()) { for (const n of readdirSync(p).sort()) walk(join(p, n)); return; }
    out.push({ file: p, key: relative(dir, p).split("\\").join("/") });
  };
  walk(dir);
  // An interrupted transfer of a large package must leave the previous
  // indexes usable. Publish the entry points only after their dependencies.
  const phase = (key: string) => {
    if (/\.(deb|rpm)$/.test(key)) return 0;
    if (/\/(InRelease|repomd\.xml\.asc)$/.test(key)) return 3;
    if (/\/(Release(\.gpg)?|repomd\.xml)$/.test(key)) return 2;
    return 1;
  };
  return out.sort((a, b) => phase(a.key) - phase(b.key));
}

export function uploadTransport(sizes: readonly number[]): "multipart" | "wrangler" {
  return sizes.some(size => size > 300 * 1024 ** 2) ? "multipart" : "wrangler";
}

// Use one account for the entire tree. No credentials are needed to print the plan.
async function uploadMultipart(plan: ReturnType<typeof uploadPlan>): Promise<void> {
  const { MOSS_R2_ACCOUNT_ID: account, MOSS_R2_ACCESS_KEY_ID: accessKeyId, MOSS_R2_SECRET_ACCESS_KEY: secretAccessKey } = process.env;
  if (!account || !/^[a-f0-9]{32}$/i.test(account) || !accessKeyId || !secretAccessKey) {
    throw new Error("large packages require MOSS_R2_ACCOUNT_ID, MOSS_R2_ACCESS_KEY_ID and MOSS_R2_SECRET_ACCESS_KEY on the release Mac");
  }
  const bucket = new Bun.S3Client({ bucket: REPO_BUCKET, region: "auto", endpoint: `https://${account}.r2.cloudflarestorage.com`, accessKeyId, secretAccessKey });
  for (const { file, key } of plan) {
    try {
      const source = Bun.file(file);
      await bucket.write(key, new Response(source), { partSize: 16 * 1024 ** 2, queueSize: 3 });
      if ((await bucket.stat(key)).size !== source.size) throw new Error("wrong size");
    } catch {
      throw new Error(`R2 upload or size check failed for ${key}. Check the bucket and access before continuing.`);
    }
  }
}

/** The upload of one file, with the wrangler the repo pins (the root devDependency, as the services pin it): never
 *  whatever bunx would fetch. */
export function uploadArgs(file: string, key: string, root: string): string[] {
  return [join(root, "node_modules", ".bin", "wrangler"), "r2", "object", "put", `${REPO_BUCKET}/${key}`, "--file", file, "--remote"];
}

export async function main(argv: readonly string[], root: string): Promise<number> {
  const [cmd, ...rest] = argv;
  const value = (flag: string): string | undefined => { const i = rest.indexOf(flag); return i >= 0 ? rest[i + 1] : undefined; };
  try {
    if (cmd === "metadata") {
      if (process.platform !== "linux") throw new Error("the metadata is made on Linux (apt-ftparchive, createrepo_c): CI's job");
      const from = (value("--from") ?? "").split(",").filter(Boolean);
      const out = value("--out");
      if (from.length === 0 || out === undefined) throw new Error("metadata takes --from <dir>[,…] and --out <dir>");
      metadata(from, parseChannel(value("--channel")), out);
      console.log(`linux-repo: the ${suitesServed(parseChannel(value("--channel"))).join(" and ")} repositories' metadata is in ${out} (unsigned)`);
      return 0;
    }
    if (cmd === "promote") {
      const beta = value("--from"), out = value("--out"), version = value("--version");
      if (beta === undefined || out === undefined || version === undefined) throw new Error("promote takes --from <the version's beta repository tree> --out <dir> --version <x.y.z>");
      const n = promoteSuite(beta, out, version);
      console.log(`linux-repo: the stable suite (${n.debs} deb entries, ${n.rpms} rpms) of ${version} is in ${out} (unsigned): sign --dir ${out}, then upload --dir ${out}`);
      return 0;
    }
    if (cmd === "sign" || cmd === "refresh" || cmd === "upload" || cmd === "key") {
      const refused = ownerOnly(process.env, process.platform);
      if (refused !== undefined) throw new Error(refused);
    }
    if (cmd === "sign") {
      const dir = value("--dir");
      if (dir === undefined) throw new Error("sign takes --dir <dir>");
      await sign(dir, root);
      console.log(`linux-repo: signed ${dir}`);
      return 0;
    }
    if (cmd === "refresh") {
      const dir = value("--dir");
      if (dir === undefined) throw new Error("refresh takes --dir <dir> (the signed tree that is served)");
      // The key is checked before anything in the tree changes.
      const committed = existsSync(join(root, KEYRING_FILE)) ? readFileSync(join(root, KEYRING_FILE), "utf8") : undefined;
      const key = await repoSigningKey(repoKeychain, committed);
      const n = refreshTree(dir);
      await signTree(dir, key, committed!);
      console.log(`linux-repo: refreshed and signed ${n} Release file(s) in ${dir}, valid ${RELEASE_VALID_DAYS} days; upload it next`);
      return 0;
    }
    if (cmd === "upload") {
      const dir = value("--dir");
      if (dir === undefined) throw new Error("upload takes --dir <dir>");
      if (!existsSync(join(dir, "moss-archive-keyring.asc"))) throw new Error("the tree isn't signed: run sign first");
      // Every signature checks against the committed key before anything leaves this Mac.
      const committed = readFileSync(join(root, KEYRING_FILE), "utf8");
      const bad = await verifyTree(dir, committed);
      if (bad.length > 0) throw new Error(`not uploading: ${bad.join("; ")}`);
      if (readFileSync(join(dir, "moss-archive-keyring.asc"), "utf8") !== committed) throw new Error("the tree's keyring is not the committed one");
      const plan = uploadPlan(dir);
      const multipart = uploadTransport(plan.map(p => statSync(p.file).size)) === "multipart";
      for (const p of plan) console.log(multipart ? `  R2 multipart: ${p.file} -> ${REPO_BUCKET}/${p.key}` : `  ${uploadArgs(p.file, p.key, root).join(" ")}`);
      if (!rest.includes("--yes")) { console.log(`linux-repo: ${plan.length} files to ${REPO_BUCKET}, nothing uploaded (add --yes)`); return 0; }
      if (multipart) await uploadMultipart(plan);
      else for (const p of plan) run(uploadArgs(p.file, p.key, root), root);
      console.log(`linux-repo: uploaded ${plan.length} files to ${REPO_BUCKET}`);
      return 0;
    }
    if (cmd === "key") {
      if (rest[0] === "--generate") {
        if (existsSync(join(root, KEYRING_FILE))) throw new Error(`${KEYRING_FILE} exists: replacing it is a key rotation`);
        if ((await repoKeychain.get(REPO_KEY_ITEM)) !== null) throw new Error("the login Keychain already holds a repository key");
        const k = await generateRepoKey();
        await repoKeychain.set({ ...REPO_KEY_ITEM, value: k.privateKey });
        writeFileSync(join(root, KEYRING_FILE), k.publicKey);
        console.log(`linux-repo: made the repository key ${k.fingerprint}; its public half is ${KEYRING_FILE}: commit it`);
        return 0;
      }
      if (rest[0] === "--check") {
        await repoSigningKey(repoKeychain, existsSync(join(root, KEYRING_FILE)) ? readFileSync(join(root, KEYRING_FILE), "utf8") : undefined);
        console.log("linux-repo: the Keychain's repository key matches the committed one");
        return 0;
      }
    }
    console.error("usage: linux-repo promote --from <beta tree> --out <dir> --version <x.y.z> | metadata --from <dirs> --channel latest|beta --out <dir> | sign --dir <dir> | refresh --dir <dir> | upload --dir <dir> [--yes] | key --generate|--check");
    return 2;
  } catch (err) {
    console.error(`linux-repo: ${(err as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2), join(dirname(fileURLToPath(import.meta.url)), "..", "..")));
