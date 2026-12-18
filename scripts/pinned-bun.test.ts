// scripts/pinned-bun: the pinned Bun beside any other one. Every test runs in a throwaway git checkout that pins a
// made-up version, against a throwaway cache folder and a local stand-in for Bun's release downloads, so nothing
// reaches the network or the real cache.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PINNED_BUN = join(import.meta.dir, "pinned-bun");
const posix = process.platform !== "win32";
const VERSION = "9.8.7";
// Every asset name the script can pick, so the stand-in serves whichever this machine asks for.
const ASSETS = ["darwin-aarch64", "darwin-x64", "darwin-x64-baseline", "linux-aarch64", "linux-aarch64-musl", "linux-x64", "linux-x64-baseline", "linux-x64-musl", "linux-x64-musl-baseline"].map((a) => `bun-${a}`);

/** The stand-in binary inside every zip. */
const standIn = (prints: string): string => `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${prints}; else command -v bun; echo "args: $*"; fi\n`;

/** A checkout pinning `version`, so the script reads its `.bun-version` and not this repo's, and the binary's SHA-256
 *  in `.bun-sha256` (by default the stand-in's that prints the version; `null` pins nothing). */
function checkout(version = VERSION, pinned: string | null = createHash("sha256").update(standIn(version)).digest("hex")): string {
  const dir = mkdtempSync(join(tmpdir(), "moss-pinned-bun-checkout-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(join(dir, ".bun-version"), `${version}\n`);
  writeFileSync(join(dir, ".bun-sha256"), `# test pins\n${pinned === null ? "" : ASSETS.map((a) => `${version} ${a} ${pinned}`).join("\n")}\n`);
  return dir;
}

/** A zip per asset holding `<asset>/bun`, a stand-in that prints `prints` for --version and else the `bun` PATH finds. */
function zips(prints: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const asset of ASSETS) {
    const dir = mkdtempSync(join(tmpdir(), "moss-pinned-bun-zip-"));
    mkdirSync(join(dir, asset));
    writeFileSync(join(dir, asset, "bun"), standIn(prints), { mode: 0o755 });
    const r = spawnSync("zip", ["-qr", `${asset}.zip`, asset], { cwd: dir });
    if (r.status !== 0) throw new Error(`zip failed: ${r.stderr}`);
    out.set(`${asset}.zip`, readFileSync(join(dir, `${asset}.zip`)));
  }
  return out;
}

const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

let server: ReturnType<typeof Bun.serve> | undefined;
// What the stand-in release serves, per test: its zips and its SHASUMS256.txt.
let release: { files: Map<string, Buffer>; shasums: string } = { files: new Map(), shasums: "" };
let requests: string[] = [];

function serve(files: Map<string, Buffer>, shasums = [...files].map(([name, b]) => `${sha(b)}  ${name}`).join("\n") + "\n"): void {
  release = { files, shasums };
  requests = [];
}

/** Async, never spawnSync: the stand-in release is served by this process, which must keep running meanwhile. */
async function run(args: string[], cwd: string, cache: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const proc = Bun.spawn([PINNED_BUN, ...args], {
    cwd,
    env: { ...process.env, MOSS_BUN_CACHE: cache, MOSS_BUN_RELEASES: `http://127.0.0.1:${server!.port}/download` },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, status] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { status, stdout, stderr };
}

/** Like `run`, but with the cache variables DELETED and HOME (and optionally more) set: how a throwaway HOME reaches the script. */
async function runHome(args: string[], cwd: string, home: string, extra: Record<string, string> = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, MOSS_BUN_RELEASES: `http://127.0.0.1:${server!.port}/download`, ...extra };
  for (const k of ["MOSS_BUN_CACHE", "MOSS_BUN_DOWNLOAD", "XDG_CACHE_HOME"]) if (!(k in extra)) delete env[k];
  const proc = Bun.spawn([PINNED_BUN, ...args], { cwd, env: env as Record<string, string>, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, status] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { status, stdout, stderr };
}

/** Like `runHome`, but nothing in the env can allow a download or reach a server: CI, MOSS_BUN_RELEASES, MOSS_BUN_DOWNLOAD,
 *  MOSS_BUN_CACHE and XDG_CACHE_HOME are deleted unless `extra` sets them, and every proxy variable points at a port nothing
 *  listens on, so a script that did fetch would fail at once instead of reaching the network. */
async function runOffline(args: string[], cwd: string, home: string, extra: Record<string, string> = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, ...extra };
  for (const k of ["CI", "MOSS_BUN_RELEASES", "MOSS_BUN_DOWNLOAD", "MOSS_BUN_CACHE", "XDG_CACHE_HOME"]) if (!(k in extra)) delete env[k];
  for (const k of ["ALL_PROXY", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) env[k] = "http://127.0.0.1:9";
  for (const k of ["NO_PROXY", "no_proxy"]) delete env[k];
  const proc = Bun.spawn([PINNED_BUN, ...args], { cwd, env: env as Record<string, string>, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, status] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { status, stdout, stderr };
}

/** The account's home from the passwd entry (the shell's `~name` goes through getpwnam). Not `os.userInfo().homedir`:
 *  under Bun that follows $HOME, which a throwaway-HOME run sets. */
const accountHome = (): string => {
  const r = spawnSync("sh", ["-c", 'eval "echo ~$(id -un)"'], { encoding: "utf8", env: { ...process.env, HOME: "/nonexistent" } });
  return r.stdout.trim();
};

/** Where the script keeps its cache under `home` when no variable names one. */
const cacheUnder = (home: string): string => join(home, process.platform === "linux" ? ".cache/moss-bun" : "Library/Caches/moss-bun");
const throwawayHome = (): string => mkdtempSync(join(tmpdir(), "moss-pinned-bun-home-"));
/** The refusal, with the account's own cache folder (the passwd entry, never $HOME) in it. */
const refusal = (): string => `pinned-bun: HOME is a throwaway folder and MOSS_BUN_CACHE is not set: set MOSS_BUN_CACHE to your existing cache folder (${cacheUnder(accountHome())}), or MOSS_BUN_DOWNLOAD=1 to download on purpose\n`;
/** The refusal for a MOSS_BUN_CACHE that does not hold the version, with the account's own cache folder in it. */
const cacheRefusal = (named: string): string => `pinned-bun: MOSS_BUN_CACHE (${named}) does not hold Bun ${VERSION}: set MOSS_BUN_CACHE to your existing cache folder (${cacheUnder(accountHome())}), or MOSS_BUN_DOWNLOAD=1 to download on purpose\n`;
const emptyCache = (): string => mkdtempSync(join(tmpdir(), "moss-pinned-bun-cache-"));
const zipRequests = (): number => requests.filter((p) => p.endsWith(".zip")).length;

describe.if(posix)("scripts/pinned-bun", () => {
  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const path = new URL(req.url).pathname;
        requests.push(path);
        const m = /^\/download\/bun-v([^/]+)\/(.+)$/.exec(path);
        if (m === null || m[1] !== VERSION) return new Response("not found", { status: 404 });
        if (m[2] === "SHASUMS256.txt") return new Response(release.shasums);
        const body = release.files.get(m[2]!);
        return body === undefined ? new Response("not found", { status: 404 }) : new Response(new Uint8Array(body));
      },
    });
  });
  afterAll(() => server?.stop(true));

  test("first use fetches the pinned version, checks its SHA-256 against the release, and runs it with its folder first on PATH", async () => {
    serve(zips(VERSION));
    const cwd = checkout();
    const cache = mkdtempSync(join(tmpdir(), "moss-pinned-bun-cache-"));
    const r = await run(["test", "x"], cwd, cache);
    expect(r.stderr).toContain(`fetching Bun ${VERSION}`);
    expect(r.stderr).toContain("matches the release");
    expect(r.status).toBe(0);
    const bin = join(cache, VERSION, "bun");
    // A `bun` the pinned one runs (a package script's) is the pinned one too.
    expect(r.stdout).toBe(`${bin}\nargs: test x\n`);
    expect(readdirSync(join(cache, VERSION))).toEqual(["bun"]);
    // Later runs use the cache; --dir prints the folder.
    const again = await run(["--dir"], cwd, cache);
    expect(again.status).toBe(0);
    expect(again.stdout).toBe(`${join(cache, VERSION)}\n`);
    expect(requests.filter((p) => p.endsWith(".zip"))).toHaveLength(1);
  });

  test("a zip whose SHA-256 is not the release's installs nothing", async () => {
    const files = zips(VERSION);
    serve(files, [...files].map(([name]) => `${"0".repeat(64)}  ${name}`).join("\n") + "\n");
    const cache = mkdtempSync(join(tmpdir(), "moss-pinned-bun-cache-"));
    const r = await run(["--dir"], checkout(), cache);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("but the release lists");
    expect(r.stderr).toContain("nothing installed");
    expect(existsSync(join(cache, VERSION, "bun"))).toBe(false);
    expect(readdirSync(join(cache, VERSION))).toEqual([]);
  });

  test("a binary that prints another version installs nothing", async () => {
    serve(zips("1.0.0"));
    const cache = mkdtempSync(join(tmpdir(), "moss-pinned-bun-cache-"));
    // Pinned to exactly that binary, so the version answer is what refuses it.
    const r = await run(["--dir"], checkout(VERSION, createHash("sha256").update(standIn("1.0.0")).digest("hex")), cache);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`prints "1.0.0", not ${VERSION}`);
    expect(existsSync(join(cache, VERSION, "bun"))).toBe(false);
  });

  test("a version the release does not have fails without installing", async () => {
    serve(zips(VERSION));
    const cache = mkdtempSync(join(tmpdir(), "moss-pinned-bun-cache-"));
    const r = await run(["--dir"], checkout("9.9.9"), cache);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("could not download");
    expect(existsSync(join(cache, "9.9.9", "bun"))).toBe(false);
  });

  test("every run checks the cached binary against .bun-sha256: a replaced one is fetched again", async () => {
    serve(zips(VERSION));
    const cwd = checkout();
    const cache = mkdtempSync(join(tmpdir(), "moss-pinned-bun-cache-"));
    expect((await run(["--dir"], cwd, cache)).status).toBe(0);
    const bin = join(cache, VERSION, "bun");
    // Something that can write the user's cache swaps the binary (same version answer, other code).
    writeFileSync(bin, `#!/bin/sh\necho ${VERSION}\necho swapped >&2\n`, { mode: 0o755 });
    const r = await run(["x"], cwd, cache);
    expect(r.stderr).toContain("not the pinned");
    expect(r.stderr).toContain("fetching it again");
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${bin}\nargs: x\n`);
    expect(readFileSync(bin, "utf8")).toBe(standIn(VERSION));
    expect(requests.filter((p) => p.endsWith(".zip"))).toHaveLength(2);
    // An unchanged cache is not fetched again.
    expect((await run(["--dir"], cwd, cache)).status).toBe(0);
    expect(requests.filter((p) => p.endsWith(".zip"))).toHaveLength(2);
  });

  test("a downloaded binary whose SHA-256 is not the pinned one installs nothing, even when the release agrees", async () => {
    serve(zips(VERSION));
    const cache = mkdtempSync(join(tmpdir(), "moss-pinned-bun-cache-"));
    const r = await run(["--dir"], checkout(VERSION, "1".repeat(64)), cache);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("but");
    expect(r.stderr).toContain(".bun-sha256 pins");
    expect(r.stderr).toContain("nothing installed");
    expect(existsSync(join(cache, VERSION, "bun"))).toBe(false);
  });

  test("a .bun-sha256 with no line for this version and asset is refused before anything runs", async () => {
    serve(zips(VERSION));
    const cache = mkdtempSync(join(tmpdir(), "moss-pinned-bun-cache-"));
    const r = await run(["--dir"], checkout(VERSION, null), cache);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("pins no SHA-256");
    expect(requests).toEqual([]);
  });

  test("a .bun-version that holds no version is refused", async () => {
    const cache = mkdtempSync(join(tmpdir(), "moss-pinned-bun-cache-"));
    const r = await run(["--dir"], checkout("latest"), cache);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("does not hold a version");
  });

  test("a throwaway HOME with no MOSS_BUN_CACHE and the version not cached is refused with one line, before any request", async () => {
    serve(zips(VERSION));
    const home = throwawayHome();
    const r = await runOffline(["--dir"], checkout(), home);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toBe(refusal());
    expect(requests).toEqual([]);
    expect(existsSync(cacheUnder(home))).toBe(false);
  });

  test("a throwaway HOME whose own cache already holds the version runs it, with no download", async () => {
    serve(zips(VERSION));
    const cwd = checkout();
    const home = throwawayHome();
    expect((await run(["--dir"], cwd, cacheUnder(home))).status).toBe(0);
    expect(zipRequests()).toBe(1);
    const r = await runHome(["--dir"], cwd, home);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${join(cacheUnder(home), VERSION)}\n`);
    expect(zipRequests()).toBe(1);
  });

  test("a MOSS_BUN_CACHE naming an empty folder is refused with one line, before any request", async () => {
    serve(zips(VERSION));
    const cache = emptyCache();
    const r = await runOffline(["--dir"], checkout(), throwawayHome(), { MOSS_BUN_CACHE: cache });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toBe(cacheRefusal(cache));
    expect(requests).toEqual([]);
    expect(readdirSync(cache)).toEqual([]);
  });

  test("a MOSS_BUN_CACHE naming a folder that does not exist is refused, and the folder is not made", async () => {
    serve(zips(VERSION));
    const missing = join(emptyCache(), "typo");
    for (const home of [throwawayHome(), accountHome()]) {
      const r = await runOffline(["--dir"], checkout(), home, { MOSS_BUN_CACHE: missing });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toBe(cacheRefusal(missing));
      expect(existsSync(missing)).toBe(false);
    }
    expect(requests).toEqual([]);
  });

  test("MOSS_BUN_DOWNLOAD=1 downloads from a local MOSS_BUN_RELEASES into an empty MOSS_BUN_CACHE", async () => {
    serve(zips(VERSION));
    const cache = emptyCache();
    const r = await runHome(["--dir"], checkout(), throwawayHome(), { MOSS_BUN_CACHE: cache, MOSS_BUN_DOWNLOAD: "1" });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain(`fetching Bun ${VERSION}`);
    expect(existsSync(join(cache, VERSION, "bun"))).toBe(true);
    expect(zipRequests()).toBe(1);
  });

  test("a set MOSS_BUN_CACHE that holds the version runs it, with no download", async () => {
    serve(zips(VERSION));
    const cwd = checkout();
    const cache = emptyCache();
    expect((await run(["--dir"], cwd, cache)).status).toBe(0);
    expect(zipRequests()).toBe(1);
    const r = await runOffline(["--dir"], cwd, throwawayHome(), { MOSS_BUN_CACHE: cache });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${join(cache, VERSION)}\n`);
    expect(zipRequests()).toBe(1);
  });

  test("CI set goes to the download, into the MOSS_BUN_CACHE it was given", async () => {
    serve(zips(VERSION));
    const cache = emptyCache();
    const r = await runOffline(["--dir"], checkout(), throwawayHome(), { MOSS_BUN_CACHE: cache, CI: "true" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(`fetching Bun ${VERSION} (`);
    expect(r.stderr).toContain(`) into ${join(cache, VERSION)}`);
    expect(r.stderr).toContain("could not download");
    expect(requests).toEqual([]);
  });

  test("a throwaway HOME with MOSS_BUN_DOWNLOAD=1 fetches into that HOME's cache", async () => {
    serve(zips(VERSION));
    const home = throwawayHome();
    const r = await runHome(["--dir"], checkout(), home, { MOSS_BUN_DOWNLOAD: "1" });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain(`fetching Bun ${VERSION}`);
    expect(existsSync(join(cacheUnder(home), VERSION, "bun"))).toBe(true);
    expect(zipRequests()).toBe(1);
  });

  test("a throwaway HOME whose cached binary fails the pin: it is removed and the run is refused, not fetched", async () => {
    serve(zips(VERSION));
    const cwd = checkout();
    const home = throwawayHome();
    expect((await run(["--dir"], cwd, cacheUnder(home))).status).toBe(0);
    const bin = join(cacheUnder(home), VERSION, "bun");
    writeFileSync(bin, `#!/bin/sh\necho ${VERSION}\n`, { mode: 0o755 });
    const r = await runOffline(["x"], cwd, home);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("not the pinned");
    expect(r.stderr.endsWith(refusal())).toBe(true);
    expect(existsSync(bin)).toBe(false);
    expect(zipRequests()).toBe(1);
  });

  // Linux only: these rows use the account's real home as HOME, so the cache must land in a temp folder (XDG_CACHE_HOME,
  // which Linux honours); on macOS the cache would be the real ~/Library/Caches/moss-bun, which no test may write.
  // CI's `scripts · linux` runs them.
  test.if(process.platform === "linux")("HOME is the account's own home and MOSS_BUN_RELEASES is set: a missing version is fetched", async () => {
    serve(zips(VERSION));
    const xdg = mkdtempSync(join(tmpdir(), "moss-pinned-bun-xdg-"));
    const r = await runHome(["--dir"], checkout(), accountHome(), { XDG_CACHE_HOME: xdg });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain(`fetching Bun ${VERSION}`);
    expect(existsSync(join(xdg, "moss-bun", VERSION, "bun"))).toBe(true);
    expect(zipRequests()).toBe(1);
  });

  test.if(process.platform === "linux")("HOME is the account's own home with a cold default cache: it goes to the download", async () => {
    serve(zips(VERSION));
    const xdg = mkdtempSync(join(tmpdir(), "moss-pinned-bun-xdg-"));
    const r = await runOffline(["--dir"], checkout(), accountHome(), { XDG_CACHE_HOME: xdg });
    expect(r.stderr).toContain(`fetching Bun ${VERSION} (`);
    expect(r.stderr).toContain(`) into ${join(xdg, "moss-bun", VERSION)}`);
    expect(r.stderr).toContain("could not download");
    expect(requests).toEqual([]);
  });

  test.if(process.platform === "linux")("HOME is the account's own home and MOSS_BUN_CACHE names that default cache: it goes to the download too", async () => {
    serve(zips(VERSION));
    const xdg = mkdtempSync(join(tmpdir(), "moss-pinned-bun-xdg-"));
    const r = await runOffline(["--dir"], checkout(), accountHome(), { XDG_CACHE_HOME: xdg, MOSS_BUN_CACHE: join(xdg, "moss-bun") });
    expect(r.stderr).toContain(`fetching Bun ${VERSION} (`);
    expect(r.stderr).toContain("could not download");
    expect(requests).toEqual([]);
  });
});
