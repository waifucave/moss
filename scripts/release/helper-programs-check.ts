// What a built tree carries of the web plugin's media helpers (yt-dlp, deno, ffmpeg and ffprobe, staged once at the top of
// MOSS's tree, `plugins/moss/bin/`; plugins/moss/moss.build.json), read on CI's built apps and packages:
//
//   bun scripts/release/helper-programs-check.ts <the built app's plugins folder>
//
// yt-dlp is not in any installer yet (the owner has not ruled on how its source is made available): its pins wait in
// scripts/release/yt-dlp-pending.json, which the release's staging never reads. So the built tree is checked to carry deno and
// ffmpeg and NOT yt-dlp, and every row that needs yt-dlp runs on a COPY of the built tree into which this script fetches yt-dlp
// from those pins (checked against their SHA-256, unpacked as the staging would), so the whole proof stands without it shipping.
//
//   - every helper is there where `programs()` looks for it (plugins/moss/plugins/web/src/extract/programs.ts), and each
//     starts: `yt-dlp --version` prints the pinned release, `deno --version` the pinned one, `ffmpeg -version` and
//     `ffprobe -version` run;
//   - the size each helper's folder adds to the tree;
//   - macOS: deno keeps its publisher's signature, so it is held to what notarization asks (a Developer ID Application
//     authority, a timestamp, the hardened runtime, the declared team) with `codesign --verify --strict` (no dump is printed:
//     the packaged apps' line below is what the log shows); every other Mach-O is signed again on a COPY of the tree, ad hoc, as the release signs the
//     tree (plugin-signing.ts's signPluginTree: the hardened runtime, each file's own identifier and the entitlements
//     moss.build.json declares: yt-dlp's single file unpacks PyInstaller's own libraries into the temp folder at start, so
//     it carries disable-library-validation), and must carry the runtime flag, exactly its declared entitlements and pass
//     `codesign --verify --strict`; the copy's programs are then started (held) from the copy, and again under the fence
//     the web plugin's host process runs in (hostProcessFence: the real fence, as the engine builds it, on a throwaway
//     home), and yt-dlp's start cost is measured (median of five `--version` runs, with and without the fence). The fence
//     rows build a real fence: CI only, never on a developer's Mac.
//   The CI builds are unsigned, so this is the only place the signing of these files is exercised before a release.
//
//   bun scripts/release/helper-programs-check.ts --packaged <a packaged .app> [<another .app> ...]     (macOS, after the build)
//
// prints one line per packaged app and nothing else of deno's signature: `packaged <app name>: deno team=<id> verify-strict=<bool>
// version-exit0=<bool>`, and fails when the team is not the one moss.build.json declares or either value is false: MOSS's own
// packaging and signing pass must have left the nested publisher-signed deno alone (electron-builder.yml's signIgnore and
// build.ts's publisherSigned filter are what leave it alone). It reads the packaged app, never a copy.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { helperPaths, type Programs } from "../../plugins/moss/plugins/web/src/extract/programs";
import { walkTree } from "./bundled-plugins";
import { machOFiles, nativeIdentifier } from "./build";
import { codesignArgs, parseCodesignDisplay, parseEntitlementKeys } from "./lib";
import { declaredExecutable, declaredFor, fetchDeclared, parseBuildFile, type DeclaredExecutable, type FetchDecl } from "./plugin-staging";
import { declaredExecutables, executableEntitlementProblems, publisherDisplayProblems, publisherSigned, signPluginTree } from "./plugin-signing";
import type { ShipTarget } from "../../packages/core/src/registry/ship";

export type Run = (cmd: readonly string[], env?: Record<string, string>) => { status: number; out: string };

/** The releases the build file pins, read from its URLs: yt-dlp's tag and deno's version. */
export function pinnedVersions(urls: readonly string[]): { ytDlp?: string; deno?: string } {
  const out: { ytDlp?: string; deno?: string } = {};
  for (const u of urls) {
    const yt = /^https:\/\/github\.com\/yt-dlp\/yt-dlp\/releases\/download\/([^/]+)\//.exec(u)?.[1];
    const dn = /^https:\/\/github\.com\/denoland\/deno\/releases\/download\/v([^/]+)\//.exec(u)?.[1];
    if (yt !== undefined) out.ytDlp = yt;
    if (dn !== undefined) out.deno = dn;
  }
  return out;
}

/** The problems with what the four helpers answer to their version flags (`want`: the pinned releases). */
export function versionProblems(p: Programs, platform: NodeJS.Platform, run: Run, want: { ytDlp?: string; deno?: string }, log: (line: string) => void = () => {}): string[] {
  const exe = platform === "win32" ? ".exe" : "";
  const problems: string[] = [];
  const first = (cmd: readonly string[]): string | undefined => {
    const r = run(cmd);
    const line = r.out.split(/\r?\n/).find((l) => l.trim() !== "")?.trim();
    log(`${cmd.map((c) => c.split(/[\\/]/).slice(-2).join("/")).join(" ")} -> exit ${r.status}: ${line ?? "(no output)"}`);
    return r.status === 0 ? line : undefined;
  };
  const yt = first([p.ytDlp, "--version"]);
  if (yt === undefined) problems.push("yt-dlp --version did not run");
  else if (want.ytDlp !== undefined && yt !== want.ytDlp) problems.push(`yt-dlp --version prints ${yt}, not ${want.ytDlp}`);
  const dn = first([p.jsRuntime.path, "--version"]);
  if (dn === undefined) problems.push("deno --version did not run");
  else if (want.deno !== undefined && !dn.startsWith(`deno ${want.deno}`)) problems.push(`deno --version prints ${dn}, not deno ${want.deno}`);
  for (const tool of ["ffmpeg", "ffprobe"]) {
    const v = first([join(p.ffmpegDir, `${tool}${exe}`), "-version"]);
    if (v === undefined) problems.push(`${tool} -version did not run`);
    else if (!v.startsWith(`${tool} version`)) problems.push(`${tool} -version prints ${v}`);
  }
  return problems;
}

/** The bytes under a folder (files only, symlinks not followed). */
export function folderBytes(dir: string): number {
  return walkTree(dir).filter((e) => !e.link).reduce((n, e) => n + statSync(join(dir, e.rel)).size, 0);
}

const mib = (n: number): string => `${(n / 1048576).toFixed(1)} MiB`;
const display = (run: Run, path: string): string => run(["codesign", "-dvvv", path]).out;

/** macOS: deno as its publisher signed it, held to what notarization asks of it. */
export function denoProblems(treeRoot: string, run: Run, team: string | undefined, log: (line: string) => void): string[] {
  const deno = join(treeRoot, "bin", "deno", "deno");
  const shown = display(run, deno);
  const problems: string[] = [];
  if (team === undefined) problems.push("moss.build.json declares no publisher signature for bin/deno/deno");
  else problems.push(...publisherDisplayProblems("bin/deno/deno", shown, team));
  const strict = run(["codesign", "--verify", "--strict", "--verbose=2", deno]);
  if (strict.status !== 0) problems.push(`codesign --verify --strict refuses bin/deno/deno: ${strict.out.trim().slice(0, 300)}`);
  return problems;
}

function adHoc(path: string, identifier: string, entitlements: string | undefined): void {
  const args = codesignArgs(path, "-", identifier, entitlements);
  const r = spawnSync(args[0]!, args.slice(1), { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${args.join(" ")}: ${r.stderr}`);
}

/** yt-dlp's pinned fetches for `target` (and the licence texts that go with it), from scripts/release/yt-dlp-pending.json. */
export function pendingFetches(repoRoot: string, target: ShipTarget): FetchDecl[] {
  const bf = parseBuildFile(readFileSync(join(repoRoot, "scripts", "release", "yt-dlp-pending.json"), "utf8"), "yt-dlp-pending.json");
  return [...(bf.fetch.all ?? []), ...(bf.fetch[target] ?? [])];
}

/** The programs those fetches declare, as the tree's signing plan names them (`moss/<into>/<path>`). */
export function pendingExecutables(decls: readonly FetchDecl[]): DeclaredExecutable[] {
  return decls.flatMap((d) => Object.entries(d.executables ?? {}).map(([p, e]) => declaredExecutable(`moss/${d.into}/${p}`, e)));
}

/** A copy of the built tree's `bin/` in a throwaway folder (`<work>/moss/bin`), with `decls` fetched into it as the staging would
 *  fetch them (`fetchDeclared`: the download checked against its SHA-256, the programs made runnable). */
export async function composeTree(builtTree: string, decls: readonly FetchDecl[], get?: typeof fetch): Promise<{ work: string; tree: string; done: () => void }> {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "moss-helper-check-")));
  try {
    cpSync(join(builtTree, "bin"), join(work, "moss", "bin"), { recursive: true, verbatimSymlinks: true });
    for (const d of decls) await fetchDeclared(join(work, "moss"), d, get);
  } catch (err) {
    rmSync(work, { recursive: true, force: true });
    throw err;
  }
  return { work, tree: join(work, "moss"), done: () => rmSync(work, { recursive: true, force: true }) };
}

/** The median of numbers (the middle one; the mean of the two middle ones for an even count). */
export function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length === 0 ? NaN : s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** How long a command takes to start and finish: `n` runs after one that is not counted (the first start of a file), in ms. */
export function startCost(cmd: readonly string[], run: Run, n = 5, now: () => number = () => performance.now()): { first: number; median: number; runs: number[]; status: number } {
  const time = () => { const t = now(); const r = run(cmd); return { ms: now() - t, status: r.status }; };
  const first = time();
  const runs: number[] = [];
  let status = first.status;
  for (let i = 0; i < n; i++) { const t = time(); runs.push(t.ms); if (t.status !== 0) status = t.status; }
  return { first: first.ms, median: median(runs), runs, status };
}

const oneLine = (out: string): string => out.split("\n").find((l) => l.trim() !== "")?.trim().slice(0, 200) ?? "(no output)";

/** macOS: every Mach-O under bin/ of the composed copy but the ones that keep their publisher's signature, signed again as the release
 *  signs the tree (ad hoc here), then checked. `executables` is what the build file and the pending file declare. */
export function resignedProblems(work: string, executables: readonly DeclaredExecutable[], run: Run, log: (line: string) => void): string[] {
  const problems: string[] = [];
  const all = machOFiles(work);
  const steps = signPluginTree(work, all, executables, nativeIdentifier, (path, identifier, entitlements) => adHoc(path, identifier, entitlements));
  log(`Mach-O files under bin/: ${all.length}; signed again on a copy: ${steps.length}; left as their publisher signed them: ${all.filter((r) => publisherSigned(r, executables)).join(", ") || "none"}`);
  for (const step of steps) {
    const sig = parseCodesignDisplay(display(run, join(work, step.path)));
    if (!sig.runtime) problems.push(`${step.path} has no hardened runtime`);
    if (sig.identifier !== step.identifier) problems.push(`${step.path}'s identifier is ${sig.identifier ?? "(none)"}, not ${step.identifier}`);
    const strict = run(["codesign", "--verify", "--strict", join(work, step.path)]);
    if (strict.status !== 0) problems.push(`codesign --verify --strict refuses ${step.path}: ${strict.out.trim().slice(0, 200)}`);
  }
  problems.push(...executableEntitlementProblems("the re-signed copy", executables, (rel) => parseEntitlementKeys(run(["codesign", "-d", "--entitlements", "-", "--xml", join(work, rel)]).out)));
  for (const e of executables.filter((x) => x.publisher === undefined && x.entitlements.length > 0)) log(`entitlements of ${e.file}: ${parseEntitlementKeys(run(["codesign", "-d", "--entitlements", "-", "--xml", join(work, e.file)]).out).join(", ")}`);
  log(`hardened runtime, the declared entitlements and codesign --verify --strict checked on ${steps.length} file(s)`);
  return problems;
}

/** The copy's programs, started and held to their versions, unfenced and then under the fence of the web plugin's host process;
 *  yt-dlp's start cost in each. `makeFence` builds the fence (the real one, on CI). */
export function startedProblems(tree: string, platform: NodeJS.Platform, run: Run, want: { ytDlp?: string; deno?: string }, fence: ((cmd: readonly string[]) => { cmd: string[]; env: Record<string, string> }) | undefined, log: (line: string) => void): string[] {
  const p = helperPaths(tree, platform);
  const prog = { ytDlp: p.ytDlp, jsRuntime: p.jsRuntime, ffmpegDir: p.ffmpegDir };
  const problems = versionProblems(prog, platform, (cmd) => run(cmd), want, (l) => log(`(re-signed copy) ${l}`));
  const cost = startCost([p.ytDlp, "--version"], run);
  log(`start cost of yt-dlp --version, unfenced: first ${cost.first.toFixed(0)} ms, median of ${cost.runs.length} ${cost.median.toFixed(0)} ms (${cost.runs.map((r) => r.toFixed(0)).join(", ")})`);
  if (fence === undefined) return problems;
  const fenced = (cmd: readonly string[]) => { const f = fence(cmd); return run([...f.cmd], f.env); };
  const underFence: Run = (cmd) => fenced(cmd);
  for (const [name, cmd] of [["yt-dlp", [p.ytDlp, "--version"]], ["deno", [p.jsRuntime.path, "--version"]], ["ffmpeg", [join(p.ffmpegDir, "ffmpeg"), "-version"]], ["ffprobe", [join(p.ffmpegDir, "ffprobe"), "-version"]]] as const) {
    const r = underFence(cmd);
    log(`(under the web plugin's fence) ${name} ${cmd[1]} -> exit ${r.status}: ${oneLine(r.out)}`);
    if (r.status !== 0) problems.push(`${name} ${cmd[1]} under the web plugin's fence exits ${r.status}; its output, verbatim: ${r.out.trim().slice(0, 3000)}`);
    else if (name === "yt-dlp" && want.ytDlp !== undefined && oneLine(r.out) !== want.ytDlp) problems.push(`yt-dlp --version under the fence prints ${oneLine(r.out)}, not ${want.ytDlp}`);
  }
  const fcost = startCost([p.ytDlp, "--version"], underFence);
  log(`start cost of yt-dlp --version, under the fence: first ${fcost.first.toFixed(0)} ms, median of ${fcost.runs.length} ${fcost.median.toFixed(0)} ms (${fcost.runs.map((r) => r.toFixed(0)).join(", ")})`);
  return problems;
}

/** The fence the web plugin's host process runs in, as the engine builds it for a process of its own that runs programs
 *  (daemon-host.ts's hostProcessFence), over throwaway folders; answers how to run a command under it. macOS, CI only. */
export async function webPluginFence(tree: string): Promise<{ run: (cmd: readonly string[]) => { cmd: string[]; env: Record<string, string> }; done: () => void }> {
  const { hostProcessFence } = await import("../../packages/core/src/plugin-host/daemon-host");
  const { fencedCommand, toolCacheEnv } = await import("../../packages/core/src/registry/plugin-fence");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-helper-fence-")));
  const mossHome = join(root, "moss-home"), userHome = join(root, "user-home"), tmp = join(mossHome, "run", "plugin-tmp", "own_moss_web"), data = join(mossHome, "plugin-data", "moss");
  for (const d of [mossHome, userHome, tmp, data]) mkdirSync(d, { recursive: true, mode: 0o700 });
  const fence = hostProcessFence({ mossHome, userHome, tree, tmp, data, key: "own:moss/web", reads: [], outsideReads: [], helperReads: [], network: { proxyPort: 9 }, execBun: "/nonexistent/bun", programs: { read: [], write: [] }, downloadReads: [] });
  const env = { PATH: "/usr/bin:/bin", HOME: userHome, ...toolCacheEnv(tmp), TMPDIR: tmp };
  return { run: (cmd) => ({ cmd: fencedCommand(cmd, fence), env }), done: () => rmSync(root, { recursive: true, force: true }) };
}

/** One packaged macOS app's deno, as MOSS's packaging left it: its team, whether `codesign --verify --strict` passes, whether `deno --version` exits 0. */
export function packagedDeno(appPath: string, run: Run, team: string | undefined): { line: string; problems: string[] } {
  const appName = basename(appPath).replace(/\.app$/, "");
  const deno = join(appPath, "Contents", "Resources", "plugins", "moss", "bin", "deno", "deno");
  if (!existsSync(deno)) return { line: `packaged ${appName}: deno is not in the app`, problems: [`${appName}.app carries no bin/deno/deno`] };
  const seen = parseCodesignDisplay(display(run, deno)).teamId;
  const strict = run(["codesign", "--verify", "--strict", deno]).status === 0;
  const version = run([deno, "--version"]).status === 0;
  const problems: string[] = [];
  if (team === undefined) problems.push("moss.build.json declares no publisher signature for bin/deno/deno");
  else if (seen !== team) problems.push(`${appName}.app's bin/deno/deno is signed by team ${seen ?? "(none)"}, not ${team}`);
  if (!strict) problems.push(`codesign --verify --strict refuses ${appName}.app's bin/deno/deno`);
  if (!version) problems.push(`${appName}.app's bin/deno/deno --version did not exit 0`);
  return { line: `packaged ${appName}: deno team=${seen ?? "none"} verify-strict=${strict} version-exit0=${version}`, problems };
}

const run: Run = (cmd, env) => {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024, ...(env !== undefined ? { env } : {}) });
  return { status: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};

function packagedMain(apps: string[]): number {
  if (process.platform !== "darwin") { console.error("helper-check: --packaged is for macOS apps"); return 2; }
  const repoRoot = resolve(import.meta.dir, "..", "..");
  const team = declaredExecutables(join(repoRoot, "plugins"), "darwin-arm64").find((e) => e.file === "moss/bin/deno/deno")?.publisher;
  let failed = 0;
  for (const app of apps) {
    const r = packagedDeno(resolve(app), run, team);
    console.log(r.line);
    for (const problem of r.problems) { console.error(`helper-check: FAIL: ${problem}`); failed++; }
  }
  return failed === 0 && apps.length > 0 ? 0 : 1;
}

/** The fetching mode (a plugins folder as the argument) downloads yt-dlp from GitHub into a copy, so it runs on a CI runner only. */
export function fetchModeRefusal(env: Record<string, string | undefined>): string | undefined {
  return env.GITHUB_ACTIONS === undefined || env.GITHUB_ACTIONS === ""
    ? "refused: this mode downloads yt-dlp from its pins into a copy of the tree, so it runs on a CI runner only (GITHUB_ACTIONS is not set); --packaged fetches nothing and runs anywhere"
    : undefined;
}

async function main(argv: string[]): Promise<number> {
  if (argv[0] === "--packaged") return packagedMain(argv.slice(1));
  if (argv.length !== 1) { console.error("usage: bun scripts/release/helper-programs-check.ts <the built app's plugins folder>  |  --packaged <a packaged .app>..."); return 2; }
  const refusal = fetchModeRefusal(process.env);
  if (refusal !== undefined) { console.error(`helper-check: ${refusal}`); return 2; }
  const repoRoot = resolve(import.meta.dir, "..", "..");
  const pluginsDir = resolve(argv[0]!);
  const treeRoot = join(pluginsDir, "moss");
  const platform = process.platform;
  const say = (line: string) => console.log(`helper-check: ${line}`);
  const target: ShipTarget = platform === "darwin" ? "darwin-arm64" : platform === "win32" ? "windows-x64" : process.arch === "arm64" ? "linux-arm64" : "linux-x64";
  const built = helperPaths(treeRoot, platform);
  const problems: string[] = [];
  // What the built tree carries: deno and ffmpeg, and no yt-dlp (nor its licence folders) until the owner rules.
  const missing = built.files.filter((f) => f !== built.ytDlp && !existsSync(f));
  if (missing.length > 0) { console.error(`helper-check: missing from ${treeRoot}: ${missing.map((f) => f.slice(treeRoot.length + 1)).join(", ")}`); return 1; }
  for (const rel of ["bin/yt-dlp", "licenses/yt-dlp", "licenses/pyinstaller"]) if (existsSync(join(treeRoot, ...rel.split("/")))) problems.push(`the built tree carries ${rel}, which no installer carries until the owner rules on yt-dlp's source`);
  say(`${built.files.length - 1} programs found under ${join(treeRoot, "bin")} (${target}); yt-dlp is ${existsSync(built.ytDlp) ? "THERE (it should not be)" : "not in the tree, as ruled"}`);
  const fetches = declaredFor(join(repoRoot, "plugins", "moss"), target).filter((u) => u.base === "").flatMap((u) => u.fetches);
  const pending = pendingFetches(repoRoot, target);
  const want = pinnedVersions([...fetches, ...pending].map((f) => f.url));
  say(`pinned: yt-dlp ${want.ytDlp ?? "?"} (pending), deno ${want.deno ?? "?"}`);
  let total = 0;
  for (const folder of ["deno", "ffmpeg"]) {
    const n = folderBytes(join(treeRoot, "bin", folder));
    total += n;
    say(`size bin/${folder}: ${n} bytes (${mib(n)}) unpacked, in the built tree`);
  }
  say(`size of what the installer carries under bin/: ${total} bytes (${mib(total)}) unpacked`);
  // The copy: the built tree's bin/ and yt-dlp fetched into it from the pending pins.
  let copy: Awaited<ReturnType<typeof composeTree>>;
  try {
    copy = await composeTree(treeRoot, pending);
  } catch (e) {
    console.error(`helper-check: FAIL: yt-dlp could not be fetched from its pins into the copy: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  try {
    const ytBytes = folderBytes(join(copy.tree, "bin", "yt-dlp"));
    say(`yt-dlp fetched from its pins into a copy of the built tree: ${ytBytes} bytes (${mib(ytBytes)}) unpacked; it would add that to the installer if staged`);
    const p = helperPaths(copy.tree, platform);
    problems.push(...versionProblems({ ytDlp: p.ytDlp, jsRuntime: p.jsRuntime, ffmpegDir: p.ffmpegDir }, platform, run, want, (l) => say(l)));
    // For the licence review: what yt-dlp's single file bundles, beside what its licence text covers (information; not on Windows; before the copy is signed again, which appends to the file).
    const lic = join(copy.tree, "licenses", "yt-dlp", "THIRD_PARTY_LICENSES.txt");
    if (platform !== "win32" && existsSync(lic)) {
      const r = spawnSync("bash", [join(repoRoot, "scripts", "release", "yt-dlp-contents.sh"), p.ytDlp, lic], { encoding: "utf8", timeout: 600_000, maxBuffer: 64 * 1024 * 1024 });
      console.log(`${r.stdout ?? ""}${r.stderr ?? ""}`);
    }
    if (platform === "darwin") {
      const team = declaredExecutables(join(repoRoot, "plugins"), "darwin-arm64").find((e) => e.file === "moss/bin/deno/deno")?.publisher;
      problems.push(...denoProblems(treeRoot, run, team, (l) => say(l)));
      const executables = [...declaredExecutables(join(repoRoot, "plugins"), "darwin-arm64").filter((e) => e.file.startsWith("moss/bin/")), ...pendingExecutables(pending)];
      problems.push(...resignedProblems(copy.work, executables, run, (l) => say(l)));
      const fence = await webPluginFence(copy.tree);
      try {
        problems.push(...startedProblems(copy.tree, platform, run, want, fence.run, (l) => say(l)));
      } finally {
        fence.done();
      }
    }
  } finally {
    copy.done();
  }
  for (const problem of problems) console.error(`helper-check: FAIL: ${problem}`);
  say(problems.length === 0 ? "all rows passed" : `${problems.length} row(s) failed`);
  return problems.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
