// OpenSky's runtime for this plugin: the files MOSS mode needs, unpacked into `runtime/` (gitignored) from the commit
// `opensky.pin.json` pins. Nothing of OpenSky's source is committed here: the pin says which commit, and this script
// fetches it.
//
//   bun scripts/fetch-runtime.ts                    the pinned commit's GitHub source archive, checked against its SHA-256
//   bun scripts/fetch-runtime.ts --from <checkout>  the pinned commit from a local OpenSky checkout (development)
//
// The download fetches only from a PUBLIC repository: it sends no token and no credentials of any kind, and it refuses
// to run while the pin has no archive hash. `--from` reads the checkout with `git archive <commit>`, so the checkout's
// working tree and branch are left as they are.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const PLUGIN_ROOT = resolve(import.meta.dir, "..");
export const RUNTIME_DIR = join(PLUGIN_ROOT, "runtime");
export const PIN_FILE = join(PLUGIN_ROOT, "opensky.pin.json");
/** What the runtime folder records about where it came from. */
export const RUNTIME_STAMP = ".opensky-runtime.json";

/** The paths of OpenSky's tree MOSS mode needs: its code, its package file, its licence and notice, and what builds
 *  its helper app. */
export const RUNTIME_PATHS = ["src", "package.json", "LICENSE", "NOTICE", "drivers/macos/SkyDriver.swift", "scripts/build-helper.mjs"] as const;

export interface Pin {
  repo: string;
  commit: string;
  archiveSha256: string;
}

const COMMIT_RE = /^[0-9a-f]{40}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function readPin(file: string = PIN_FILE): Pin {
  const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<Pin>;
  if (typeof raw.repo !== "string" || !REPO_RE.test(raw.repo)) throw new Error(`${file}: repo is "<owner>/<name>"`);
  if (typeof raw.commit !== "string" || !COMMIT_RE.test(raw.commit)) throw new Error(`${file}: commit is a full 40-digit commit id`);
  if (typeof raw.archiveSha256 !== "string") throw new Error(`${file}: archiveSha256 is missing`);
  return { repo: raw.repo, commit: raw.commit, archiveSha256: raw.archiveSha256 };
}

/** Whether the pin carries a real archive hash (it doesn't until OpenSky is published). */
export function pinHasArchiveHash(pin: Pin): boolean {
  return SHA256_RE.test(pin.archiveSha256);
}

export function archiveUrl(pin: Pin): string {
  return `https://github.com/${pin.repo}/archive/${pin.commit}.tar.gz`;
}

function run(cmd: string, args: string[], o: { input?: Uint8Array; cwd?: string } = {}): Buffer {
  const r = spawnSync(cmd, args, { cwd: o.cwd, input: o.input, maxBuffer: 512 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.status}): ${String(r.stderr).trim()}`);
  return r.stdout;
}

/** The pinned commit's tree as a tar archive (uncompressed), from a local checkout. */
function archiveFromCheckout(checkout: string, pin: Pin): Buffer {
  if (!existsSync(checkout)) throw new Error(`${checkout} doesn't exist`);
  const found = spawnSync("git", ["-C", checkout, "cat-file", "-e", `${pin.commit}^{commit}`]);
  if (found.status !== 0) throw new Error(`${checkout} doesn't have the pinned commit ${pin.commit}; fetch it there first`);
  return run("git", ["-C", checkout, "archive", "--format=tar", `--prefix=opensky-${pin.commit}/`, pin.commit, ...RUNTIME_PATHS]);
}

/** The pinned commit's GitHub source archive (gzip), checked against the pin's SHA-256. Public repositories only: no
 *  token, no credentials. */
async function archiveFromGitHub(pin: Pin, get: typeof fetch = fetch): Promise<Buffer> {
  if (!pinHasArchiveHash(pin)) {
    throw new Error("the pin has no archive hash, so there is nothing checked to fetch. Use --from <a local OpenSky checkout>.");
  }
  const url = archiveUrl(pin);
  const res = await get(url, { redirect: "follow", headers: { "user-agent": "moss-opensky-fetch" } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const got = createHash("sha256").update(bytes).digest("hex");
  if (got !== pin.archiveSha256) throw new Error(`${url}: SHA-256 ${got}, but the pin says ${pin.archiveSha256}`);
  return bytes;
}

/** The first symlink under `dir` (its path relative to `dir`), or undefined: the runtime holds regular files and
 *  folders only, as the bundled tree does. */
export function firstSymlink(dir: string, rel = ""): string | undefined {
  for (const name of readdirSync(rel === "" ? dir : join(dir, rel)).sort()) {
    const r = rel === "" ? name : `${rel}/${name}`;
    const st = lstatSync(join(dir, r));
    if (st.isSymbolicLink()) return r;
    if (st.isDirectory()) {
      const found = firstSymlink(dir, r);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** Unpacks only `RUNTIME_PATHS` of the archive's one top folder into `dest`, replacing what was there. */
function unpack(archive: Buffer, gzip: boolean, dest: string, stamp: Record<string, string>, workRoot: string = PLUGIN_ROOT): void {
  const work = mkdtempSync(join(workRoot, ".runtime-unpack-"));
  try {
    const raw = join(work, "raw");
    mkdirSync(raw);
    run("tar", [gzip ? "-xzf" : "-xf", "-", "-C", raw], { input: archive });
    const tops = readdirSync(raw);
    if (tops.length !== 1) throw new Error(`the archive has ${tops.length} top folders, not one`);
    const top = join(raw, tops[0]!);
    const next = join(work, "runtime");
    mkdirSync(next);
    for (const rel of RUNTIME_PATHS) {
      const from = join(top, rel);
      if (!existsSync(from)) throw new Error(`the archive has no ${rel}`);
      cpSync(from, join(next, rel), { recursive: true, verbatimSymlinks: true });
    }
    const link = firstSymlink(next);
    if (link !== undefined) throw new Error(`the runtime holds a symlink, ${link}: it is refused, and nothing was unpacked`);
    writeFileSync(join(next, RUNTIME_STAMP), `${JSON.stringify(stamp, null, 2)}\n`);
    rmSync(dest, { recursive: true, force: true });
    renameSync(next, dest);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function fetchRuntime(o: { from?: string; pin?: Pin; dest?: string; work?: string; fetch?: typeof fetch } = {}): Promise<string> {
  const pin = o.pin ?? readPin();
  const dest = o.dest ?? RUNTIME_DIR;
  if (o.from !== undefined) {
    unpack(archiveFromCheckout(resolve(o.from), pin), false, dest, { repo: pin.repo, commit: pin.commit, source: "checkout" }, o.work);
  } else {
    unpack(await archiveFromGitHub(pin, o.fetch), true, dest, { repo: pin.repo, commit: pin.commit, source: archiveUrl(pin) }, o.work);
  }
  return dest;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let from: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--from" && args[i + 1] !== undefined) from = args[++i];
    else {
      console.error("usage: bun scripts/fetch-runtime.ts [--from <local OpenSky checkout>]");
      process.exit(64);
    }
  }
  try {
    const dest = await fetchRuntime(from !== undefined ? { from } : {});
    const pin = readPin();
    console.log(`OpenSky ${pin.commit.slice(0, 12)} unpacked into ${dest}`);
  } catch (err) {
    console.error(`fetch-runtime: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
