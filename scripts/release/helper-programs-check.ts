// What a built tree carries of the web plugin's media helpers (yt-dlp, deno, ffmpeg and ffprobe, staged once at the top of
// MOSS's tree, `plugins/moss/bin/`; plugins/moss/moss.build.json), read on CI's built apps and packages:
//
//   bun scripts/release/helper-programs-check.ts <the built app's plugins folder>
//
// yt-dlp is staged with the others (plugins/moss/moss.build.json pins it, with its licence texts): the built tree is checked to
// carry it, byte for byte the pinned file (its SHA-256), with the licence texts that travel with it, and every row that needs
// a program runs on the built tree itself (the signing rows on a COPY of its bin/, as they sign it again).
//
//   - every helper is there where `programs()` looks for it (plugins/moss/plugins/web/src/extract/programs.ts), and each
//     starts: `yt-dlp --version` prints the pinned release, `deno --version` the pinned one, `ffmpeg -version` and
//     `ffprobe -version` run;
//   - the size each helper's folder adds to the tree;
//   - yt-dlp resolves a fake: the staged yt-dlp is run against a tiny media file this script serves on 127.0.0.1 (the generic
//     extractor; `--simulate --print` of the title, the extension and the size, no network beyond the loopback), once from the
//     built tree and, on macOS, again under the fence the web plugin's host process runs in; one `ROW` line each;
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
//   bun scripts/release/helper-programs-check.ts --packaged-yt-dlp <a packaged .app> [...]   (macOS: each app's yt-dlp is signed by MOSS's team, hardened, `--verify --strict` passes)
//
// prints one line per packaged app and nothing else of deno's signature: `packaged <app name>: deno team=<id> verify-strict=<bool>
// version-exit0=<bool>`, and fails when the team is not the one moss.build.json declares or either value is false: MOSS's own
// packaging and signing pass must have left the nested publisher-signed deno alone (electron-builder.yml's signIgnore and
// build.ts's publisherSigned filter are what leave it alone). It reads the packaged app, never a copy.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { helperPaths, type Programs } from "../../plugins/moss/plugins/web/src/extract/programs";
import { walkTree } from "./bundled-plugins";
import { machOFiles, nativeIdentifier } from "./build";
import { codesignArgs, parseCodesignDisplay, parseEntitlementKeys } from "./lib";
import { declaredFor, fetchDeclared, type DeclaredExecutable, type FetchDecl } from "./plugin-staging";
import { declaredExecutables, executableEntitlementProblems, publisherDisplayProblems, publisherSigned, signPluginTree } from "./plugin-signing";
import { MOSS_TEAM_ID } from "../../packages/core/src/bundled-identities";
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

/** The staged yt-dlp's pinned file for `target` (the build file's fetch that puts it at bin/yt-dlp), and the licence texts that travel with it. */
export function ytDlpPins(repoRoot: string, target: ShipTarget): { program: FetchDecl | undefined; licences: FetchDecl[] } {
  const all = declaredFor(join(repoRoot, "plugins", "moss"), target).filter((u) => u.base === "").flatMap((u) => u.fetches);
  return { program: all.find((f) => f.into === "bin/yt-dlp"), licences: all.filter((f) => f.into.startsWith("licenses/")) };
}

/** The SHA-256 of a file, hex. */
export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** The problems with the staged yt-dlp file and the licence texts that travel with it, in a built tree: the file there, its bytes the pinned
 *  ones (a `format: "file"` fetch is stored as downloaded), each licence text there with its pinned bytes. */
export function stagedYtDlpProblems(treeRoot: string, pins: { program: FetchDecl | undefined; licences: readonly FetchDecl[] }, ytDlp: string, log: (line: string) => void): string[] {
  const problems: string[] = [];
  const check = (label: string, path: string, want: string | undefined) => {
    if (!existsSync(path)) { problems.push(`the built tree carries no ${label}`); return; }
    const got = sha256File(path);
    log(`${label}: present, ${statSync(path).size} bytes, sha256 ${got}${want === undefined ? " (no pin found)" : got === want ? " = the pinned one" : ` (pinned ${want})`}`);
    if (want === undefined) problems.push(`moss.build.json pins nothing for ${label}`);
    else if (got !== want) problems.push(`${label} has sha256 ${got}, not the pinned ${want}`);
  };
  check(`bin/yt-dlp/${basename(ytDlp)}`, ytDlp, pins.program?.sha256);
  for (const l of pins.licences) {
    const name = l.name ?? basename(l.url);
    check(`${l.into}/${name}`, join(treeRoot, ...l.into.split("/"), name), l.sha256);
  }
  for (const rel of ["licenses/GPL-3.0.txt"]) if (!existsSync(join(treeRoot, ...rel.split("/")))) problems.push(`the built tree carries no ${rel}`);
  return problems;
}

/** What the fake's title, extension and size are, read from the line yt-dlp printed (`MOSSFAKE:<title>|<ext>|<filesize>`). */
export function parseFakeLine(out: string): { title: string; ext: string; filesize: string } | undefined {
  const line = out.split(/\r?\n/).find((l) => l.startsWith("MOSSFAKE:"));
  if (line === undefined) return undefined;
  const [title = "", ext = "", filesize = ""] = line.slice("MOSSFAKE:".length).split("|");
  return { title, ext, filesize };
}

/** The arguments that make yt-dlp resolve one address through its generic extractor and print the fields, with no config, no cache, no proxy. */
export function fakeArgs(url: string): string[] {
  return ["--ignore-config", "--no-cache-dir", "--no-update", "--no-warnings", "--proxy", "", "--simulate", "--print", "MOSSFAKE:%(title)s|%(ext)s|%(filesize)s", url];
}

export type RunAsync = (cmd: readonly string[], env?: Record<string, string>) => Promise<{ status: number; out: string }>;

/** A tiny media file served on 127.0.0.1 (a random port) by this process: the fake yt-dlp resolves. */
export function serveFake(): { url: string; bytes: number; stop: () => void } {
  const body = new Uint8Array(2048);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => {
      const headers = { "content-type": "video/mp4", "content-length": String(body.length), "accept-ranges": "bytes" };
      return new Response(req.method === "HEAD" ? null : body, { headers });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/clip.mp4`, bytes: body.length, stop: () => void server.stop(true) };
}

/** The row "yt-dlp resolves a fake": the program started with `fakeArgs`, its printed fields and the time it took. `where` names the leg
 *  (the built tree, or under the web plugin's fence). A refusal is returned as it came, with the program's own output: a problem, or, with `reportRefusal`, only the ROW line when the output shows the fence's refusal (errno 1, \"Operation not permitted\"); any other failure is still a problem. */
export async function fakeRow(where: string, platform: string, ytDlp: string, fake: { url: string; bytes: number }, run: RunAsync, now: () => number = () => performance.now(), reportRefusal = false): Promise<{ line: string; problems: string[] }> {
  const t = now();
  const r = await run([ytDlp, ...fakeArgs(fake.url)]);
  const ms = Math.round(now() - t);
  const got = parseFakeLine(r.out);
  if (r.status !== 0 || got === undefined) {
    // Under the fence a refusal is a finding to report as it is (the fence is not changed here), not a failed build.
    if (reportRefusal && /Operation not permitted|\[Errno 1\]/.test(r.out)) return { line: `ROW yt-dlp resolves a fake (${platform}, ${where}): REFUSED, exit ${r.status} in ${ms} ms; its output, verbatim: ${r.out.trim().slice(0, 1500)}`, problems: [] };
    return { line: `ROW yt-dlp resolves a fake (${platform}, ${where}): exit ${r.status} in ${ms} ms, no fields`, problems: [`yt-dlp resolves a fake (${where}) exits ${r.status} without the fields; its output, verbatim: ${r.out.trim().slice(0, 3000)}`] };
  }
  const problems: string[] = [];
  if (got.title !== "clip") problems.push(`yt-dlp resolves a fake (${where}): the title is ${JSON.stringify(got.title)}, not "clip"`);
  if (got.ext !== "mp4") problems.push(`yt-dlp resolves a fake (${where}): the extension is ${JSON.stringify(got.ext)}, not "mp4"`);
  return { line: `ROW yt-dlp resolves a fake (${platform}, ${where}): title=${got.title} ext=${got.ext} filesize=${got.filesize} (served ${fake.bytes}) in ${ms} ms`, problems };
}

/** A copy of the built tree's `bin/` in a throwaway folder (`<work>/moss/bin`), with `decls` (none, for the signing rows) fetched into it as the
 *  staging would fetch them (`fetchDeclared`: the download checked against its SHA-256, the programs made runnable). */
export async function composeTree(builtTree: string, decls: readonly FetchDecl[] = [], get?: typeof fetch): Promise<{ work: string; tree: string; done: () => void }> {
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
 *  signs the tree (ad hoc here), then checked. `executables` is what the build file declares. */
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

/** One packaged macOS app's yt-dlp, as MOSS's packaging left it: signed by MOSS's own team (the pinned file is re-signed with MOSS's identity, not
 *  its publisher's), the hardened runtime on, and `codesign --verify --strict` passing. */
export function packagedYtDlp(appPath: string, run: Run, team: string = MOSS_TEAM_ID): { line: string; problems: string[] } {
  const appName = basename(appPath).replace(/\.app$/, "");
  const ytDlp = helperPaths(join(appPath, "Contents", "Resources", "plugins", "moss"), "darwin").ytDlp;
  if (!existsSync(ytDlp)) return { line: `packaged ${appName}: yt-dlp is not in the app`, problems: [`${appName}.app carries no bin/yt-dlp`] };
  const sig = parseCodesignDisplay(display(run, ytDlp));
  const strict = run(["codesign", "--verify", "--strict", ytDlp]).status === 0;
  const problems: string[] = [];
  if (sig.teamId !== team) problems.push(`${appName}.app's bin/yt-dlp is signed by team ${sig.teamId ?? "(none)"}, not MOSS's ${team}`);
  if (!sig.runtime) problems.push(`${appName}.app's bin/yt-dlp has no hardened runtime`);
  if (!strict) problems.push(`codesign --verify --strict refuses ${appName}.app's bin/yt-dlp`);
  return { line: `packaged ${appName}: yt-dlp team=${sig.teamId ?? "none"} hardened=${sig.runtime} verify-strict=${strict}`, problems };
}

const run: Run = (cmd, env) => {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024, ...(env !== undefined ? { env } : {}) });
  return { status: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};

/** As `run`, without blocking this process (the fake's server runs in it). */
const runAsync: RunAsync = (cmd, env) => new Promise((resolveRun) => {
  const child = spawn(cmd[0]!, cmd.slice(1), { ...(env !== undefined ? { env } : {}), stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });
  let out = "";
  child.stdout.on("data", (d) => { if (out.length < 16 * 1024 * 1024) out += d; });
  child.stderr.on("data", (d) => { if (out.length < 16 * 1024 * 1024) out += d; });
  child.on("error", (e) => resolveRun({ status: 1, out: `${out}${e.message}` }));
  child.on("close", (code) => resolveRun({ status: code ?? 1, out }));
});

function packagedYtDlpMain(apps: string[]): number {
  if (process.platform !== "darwin") { console.error("helper-check: --packaged-yt-dlp is for macOS apps"); return 2; }
  let failed = 0;
  for (const app of apps) {
    const r = packagedYtDlp(resolve(app), run);
    console.log(r.line);
    for (const problem of r.problems) { console.error(`helper-check: FAIL: ${problem}`); failed++; }
  }
  return failed === 0 && apps.length > 0 ? 0 : 1;
}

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

/** The checking mode (a plugins folder as the argument) starts the staged programs, builds the web plugin's real fence and installs PyInstaller from PyPI to read yt-dlp's archive, so it runs on a CI runner only. */
export function fetchModeRefusal(env: Record<string, string | undefined>): string | undefined {
  return env.GITHUB_ACTIONS === undefined || env.GITHUB_ACTIONS === ""
    ? "refused: this mode installs PyInstaller from PyPI and builds the real fence, so it runs on a CI runner only (GITHUB_ACTIONS is not set); --packaged fetches nothing and runs anywhere"
    : undefined;
}

async function main(argv: string[]): Promise<number> {
  if (argv[0] === "--packaged") return packagedMain(argv.slice(1));
  if (argv[0] === "--packaged-yt-dlp") return packagedYtDlpMain(argv.slice(1));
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
  // What the built tree carries: yt-dlp (the pinned file), deno, ffmpeg and ffprobe, and the licence texts that travel with yt-dlp.
  const missing = built.files.filter((f) => !existsSync(f));
  if (missing.length > 0) { console.error(`helper-check: missing from ${treeRoot}: ${missing.map((f) => f.slice(treeRoot.length + 1)).join(", ")}`); return 1; }
  say(`${built.files.length} programs found under ${join(treeRoot, "bin")} (${target})`);
  const pins = ytDlpPins(repoRoot, target);
  const fetches = declaredFor(join(repoRoot, "plugins", "moss"), target).filter((u) => u.base === "").flatMap((u) => u.fetches);
  const want = pinnedVersions(fetches.map((f) => f.url));
  say(`pinned: yt-dlp ${want.ytDlp ?? "?"}, deno ${want.deno ?? "?"}`);
  problems.push(...stagedYtDlpProblems(treeRoot, pins, built.ytDlp, (l) => say(l)));
  let total = 0;
  for (const folder of ["yt-dlp", "deno", "ffmpeg"]) {
    const n = folderBytes(join(treeRoot, "bin", folder));
    total += n;
    say(`size bin/${folder}: ${n} bytes (${mib(n)}) unpacked, in the built tree`);
  }
  say(`size of what the installer carries under bin/: ${total} bytes (${mib(total)}) unpacked, with yt-dlp in it`);
  problems.push(...versionProblems({ ytDlp: built.ytDlp, jsRuntime: built.jsRuntime, ffmpegDir: built.ffmpegDir }, platform, run, want, (l) => say(l)));
  // For the licence review: what yt-dlp's single file bundles, beside what its licence text covers (information; not on Windows).
  const lic = join(treeRoot, "licenses", "yt-dlp", "THIRD_PARTY_LICENSES.txt");
  if (platform !== "win32" && existsSync(lic)) {
    const r = spawnSync("bash", [join(repoRoot, "scripts", "release", "yt-dlp-contents.sh"), built.ytDlp, lic], { encoding: "utf8", timeout: 600_000, maxBuffer: 64 * 1024 * 1024 });
    console.log(`${r.stdout ?? ""}${r.stderr ?? ""}`);
  }
  // yt-dlp resolves a fake: the built tree's own file, against a tiny media file served here on 127.0.0.1.
  const fake = serveFake();
  try {
    const row = await fakeRow("the built tree", platform, built.ytDlp, fake, runAsync);
    console.log(`helper-check: ${row.line}`);
    problems.push(...row.problems);
    if (platform === "darwin") {
      // The signing rows and the fence rows run on a copy of the built tree's bin/ (signed again, ad hoc, as the release signs it).
      let copy: Awaited<ReturnType<typeof composeTree>>;
      try {
        copy = await composeTree(treeRoot);
      } catch (e) {
        console.error(`helper-check: FAIL: the built tree could not be copied: ${e instanceof Error ? e.message : String(e)}`);
        return 1;
      }
      try {
        const p = helperPaths(copy.tree, platform);
        const team = declaredExecutables(join(repoRoot, "plugins"), "darwin-arm64").find((e) => e.file === "moss/bin/deno/deno")?.publisher;
        problems.push(...denoProblems(treeRoot, run, team, (l) => say(l)));
        const executables = declaredExecutables(join(repoRoot, "plugins"), "darwin-arm64").filter((e) => e.file.startsWith("moss/bin/"));
        problems.push(...resignedProblems(copy.work, executables, run, (l) => say(l)));
        const fence = await webPluginFence(copy.tree);
        try {
          problems.push(...startedProblems(copy.tree, platform, run, want, fence.run, (l) => say(l)));
          const fenced = await fakeRow("under the web plugin's fence", platform, p.ytDlp, fake, (cmd) => { const f = fence.run(cmd); return runAsync(f.cmd, f.env); }, undefined, true);
          console.log(`helper-check: ${fenced.line}`);
          problems.push(...fenced.problems);
        } finally {
          fence.done();
        }
      } finally {
        copy.done();
      }
    }
  } finally {
    fake.stop();
  }
  for (const problem of problems) console.error(`helper-check: FAIL: ${problem}`);
  say(problems.length === 0 ? "all rows passed" : `${problems.length} row(s) failed`);
  return problems.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
