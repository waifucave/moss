// What a built tree carries of the web plugin's media helpers (yt-dlp, deno, ffmpeg and ffprobe, staged once at the top of
// MOSS's tree, `plugins/moss/bin/`; plugins/moss/moss.build.json), read on CI's built apps and packages:
//
//   bun scripts/release/helper-programs-check.ts <the built app's plugins folder>
//
//   - every helper is there where `programs()` looks for it (plugins/moss/plugins/web/src/extract/programs.ts), and each
//     starts: `yt-dlp --version` prints the pinned release, `deno --version` the pinned one, `ffmpeg -version` and
//     `ffprobe -version` run;
//   - the size each helper's folder adds to the tree;
//   - macOS: deno keeps its publisher's signature, so its `codesign -dvvv` is printed and held to what notarization asks
//     (a Developer ID Application authority, a timestamp, the hardened runtime, the declared team) with `codesign
//     --verify --strict`; every other Mach-O is signed again on a COPY of the tree, ad hoc, as the release signs the
//     tree (plugin-signing.ts's signPluginTree: the hardened runtime and each file's own identifier), and must carry the
//     runtime flag and pass `codesign --verify --strict`; the copy's yt-dlp and ffmpeg are started once more (printed,
//     not held: an ad hoc signature has no team, so library validation under the real identity is not shown here).
//   The CI builds are unsigned, so this is the only place the signing of these files is exercised before a release.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { helperPaths, type Programs } from "../../plugins/moss/plugins/web/src/extract/programs";
import { walkTree } from "./bundled-plugins";
import { machOFiles, nativeIdentifier } from "./build";
import { codesignArgs, parseCodesignDisplay } from "./lib";
import { declaredFor } from "./plugin-staging";
import { declaredExecutables, publisherDisplayProblems, publisherSigned, signPluginTree } from "./plugin-signing";
import type { ShipTarget } from "../../packages/core/src/registry/ship";

export type Run = (cmd: readonly string[]) => { status: number; out: string };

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

/** The signing lines a person reads in `codesign -dvvv`'s report. */
const signingLines = (out: string): string[] => out.split("\n").filter((l) => /^(Authority|Timestamp|TeamIdentifier|Identifier|CodeDirectory|Signature)/.test(l)).map((l) => `    ${l.trim()}`);

/** macOS: deno as its publisher signed it, held to what notarization asks of it. */
export function denoProblems(treeRoot: string, run: Run, team: string | undefined, log: (line: string) => void): string[] {
  const deno = join(treeRoot, "bin", "deno", "deno");
  const shown = display(run, deno);
  log(`codesign -dvvv bin/deno/deno:\n${signingLines(shown).join("\n")}`);
  const problems: string[] = [];
  if (team === undefined) problems.push("moss.build.json declares no publisher signature for bin/deno/deno");
  else problems.push(...publisherDisplayProblems("bin/deno/deno", shown, team));
  const strict = run(["codesign", "--verify", "--strict", "--verbose=2", deno]);
  log(`codesign --verify --strict bin/deno/deno -> exit ${strict.status}`);
  if (strict.status !== 0) problems.push(`codesign --verify --strict refuses bin/deno/deno: ${strict.out.trim().slice(0, 300)}`);
  return problems;
}

function adHoc(path: string, identifier: string, entitlements: string | undefined): void {
  const args = codesignArgs(path, "-", identifier, entitlements);
  const r = spawnSync(args[0]!, args.slice(1), { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${args.join(" ")}: ${r.stderr}`);
}

/** macOS: every other Mach-O under bin/, signed again on a copy as the release signs the tree, then checked. */
export function resignedProblems(pluginsDir: string, repoRoot: string, run: Run, platform: NodeJS.Platform, log: (line: string) => void): string[] {
  const work = mkdtempSync(join(tmpdir(), "moss-helper-check-"));
  const problems: string[] = [];
  try {
    cpSync(join(pluginsDir, "moss", "bin"), join(work, "moss", "bin"), { recursive: true, verbatimSymlinks: true });
    const executables = declaredExecutables(join(repoRoot, "plugins"), "darwin-arm64");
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
    log(`hardened runtime and codesign --verify --strict checked on ${steps.length} file(s)`);
    // Printed, not held: started once more from the signed copy.
    const again = helperPaths(join(work, "moss"), platform);
    for (const cmd of [[again.ytDlp, "--version"], [join(again.ffmpegDir, "ffmpeg"), "-version"], [join(again.ffmpegDir, "ffprobe"), "-version"]]) {
      const r = run(cmd);
      log(`(not held) the re-signed copy's ${cmd[0]!.split("/").slice(-2).join("/")} ${cmd[1]} -> exit ${r.status}: ${r.out.split("\n").find((l) => l.trim() !== "")?.trim().slice(0, 160) ?? "(no output)"}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return problems;
}

const run: Run = (cmd) => {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
  return { status: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};

function main(argv: string[]): number {
  if (argv.length !== 1) { console.error("usage: bun scripts/release/helper-programs-check.ts <the built app's plugins folder>"); return 2; }
  const repoRoot = resolve(import.meta.dir, "..", "..");
  const pluginsDir = resolve(argv[0]!);
  const treeRoot = join(pluginsDir, "moss");
  const platform = process.platform;
  const say = (line: string) => console.log(`helper-check: ${line}`);
  const target: ShipTarget = platform === "darwin" ? "darwin-arm64" : platform === "win32" ? "windows-x64" : process.arch === "arm64" ? "linux-arm64" : "linux-x64";
  const p = helperPaths(treeRoot, platform);
  const missing = p.files.filter((f) => !existsSync(f));
  if (missing.length > 0) { console.error(`helper-check: missing from ${treeRoot}: ${missing.map((f) => f.slice(treeRoot.length + 1)).join(", ")}`); return 1; }
  say(`${p.files.length} programs found under ${join(treeRoot, "bin")} (${target})`);
  const fetches = declaredFor(join(repoRoot, "plugins", "moss"), target).filter((u) => u.base === "").flatMap((u) => u.fetches);
  const want = pinnedVersions(fetches.map((f) => f.url));
  say(`pinned: yt-dlp ${want.ytDlp ?? "?"}, deno ${want.deno ?? "?"}`);
  let total = 0;
  for (const folder of ["yt-dlp", "deno", "ffmpeg"]) {
    const n = folderBytes(join(treeRoot, "bin", folder));
    total += n;
    say(`size bin/${folder}: ${n} bytes (${mib(n)}) unpacked`);
  }
  say(`size bin/: ${total} bytes (${mib(total)}) unpacked`);
  const problems = versionProblems({ ytDlp: p.ytDlp, jsRuntime: p.jsRuntime, ffmpegDir: p.ffmpegDir }, platform, run, want, (l) => say(l));
  if (platform === "darwin") {
    const team = declaredExecutables(join(repoRoot, "plugins"), "darwin-arm64").find((e) => e.file === "moss/bin/deno/deno")?.publisher;
    problems.push(...denoProblems(treeRoot, run, team, (l) => say(l)));
    problems.push(...resignedProblems(pluginsDir, repoRoot, run, platform, (l) => say(l)));
  }
  for (const problem of problems) console.error(`helper-check: FAIL: ${problem}`);
  say(problems.length === 0 ? "all rows passed" : `${problems.length} row(s) failed`);
  return problems.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
