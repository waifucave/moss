// The bundled plugins' staged folders for a run from source (the dev daemon, the dev copy, the live preview): what each plugin's
// build file (`moss.build.json`) pins, put where a release puts it (scripts/release/plugin-staging.ts), so a dev run has the editor
// server, the Sheets web build and the web plugin's programs as a release has them, and its build is handed them as `staged`.
//
// The pinned fetches and the helper builds: each fetch is checked against its SHA-256 before it is unpacked
// (`downloadPinned`, `unpackFetched`), from a cache of checked downloads keyed by that hash (`<cacheDir>/<sha256>`), and a
// folder that already holds that fetch (its `.moss-fetch.json` names the same url and hash) is left as it is. A helper build
// (a plugin's app: its build file's command, run in the plugin's folder as a release runs it, and the app checked as a
// release checks it) is made here too, and signed by the caller when it brings a signer (the dev copy's identity,
// dev-engine.ts) as a bundle under the manifest's identifier, before the folder is handed to the build as `staged`, so the
// build measures the signed bytes. A helper that can't be built (its runtime fetch missing, no swiftc) leaves the folder
// out, said in one line, as a fetch that couldn't be downloaded does. A plugin's own program (one Swift file: the Mac's voice) is
// compiled as a release compiles it, once per change of its source, and kept in the same cache. A CI artifact (a program moss-craft hasn't
// released yet) is fetched as a release's dry run fetches it, with the person's GitHub sign-in, once per run it names; without it the folder is
// left out and said in one line.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ShipTarget, StagedFolder } from "../packages/core/src/registry/ship";
import { BUILD_FILE, type CiArtifactDecl, type CiArtifactDownload, declaredFor, downloadCiArtifact, downloadPinned, FETCH_STAMP, fetchCiArtifact, firstSymlink, githubToken, readManifest, type FetchDecl, programCommand, type ProgramDecl, repositoryOf, unpackFetched } from "./release/plugin-staging";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Runs a build's command in a folder, without a shell (`bun` is the Bun running this script); throws when it fails. */
function runHelperCommand(command: readonly string[], cwd: string): void {
  const program = command[0] === "bun" ? process.execPath : command[0]!;
  const r = spawnSync(program, command.slice(1), { cwd, stdio: ["ignore", "inherit", "inherit"] });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${command.join(" ")} failed (${r.status ?? r.signal})`);
}

/** The plugin ids under `sources` (each folder with a moss.json), sorted. */
export function bundledPluginIds(sources: string): string[] {
  return readdirSync(sources).filter((id) => existsSync(join(sources, id, "moss.json"))).sort();
}

/** Whether `dest` already holds this fetch: its stamp names the same url and SHA-256. */
export function fetchInPlace(dest: string, decl: Pick<FetchDecl, "url" | "sha256">): boolean {
  try {
    const stamp = JSON.parse(readFileSync(join(dest, FETCH_STAMP), "utf8")) as { url?: unknown; sha256?: unknown };
    return stamp.url === decl.url && stamp.sha256 === decl.sha256;
  } catch {
    return false;
  }
}

/** Whether `dest` already holds this CI artifact's files (its own stamp says so). */
function ciInPlace(dest: string, decl: CiArtifactDecl): boolean {
  try {
    const stamp = JSON.parse(readFileSync(join(dest, FETCH_STAMP), "utf8")) as { run?: unknown; artifact?: unknown; files?: unknown };
    return stamp.run === decl.run && stamp.artifact === decl.artifact && Bun.deepEquals(stamp.files, decl.files);
  } catch {
    return false;
  }
}

export interface DevStageResult {
  /** The folders each plugin's build declares and now holds, by plugin id (`buildDevBundledPlugins`' `staged`). */
  staged: Record<string, StagedFolder[]>;
  /** The downloads this run made (not from the cache), with their sizes. */
  downloaded: { url: string; bytes: number }[];
  /** Fetches already in place, and fetches unpacked from the cache. */
  inPlace: number;
  fromCache: number;
  /** What isn't made here, one line each. */
  notMade: string[];
}

/** Stages the pinned fetches, the programs and the helper builds of every plugin under `sources` that has a build file, for `target`. A helper
 *  build runs through `run` (default: its command, no shell) and is signed through `signHelper` when one is given (the app's
 *  path and its manifest's identifier), as a bundle, before it is named as staged. */
export async function stageDevPluginFetches(o: { sources: string; target: ShipTarget; cacheDir: string; get?: typeof fetch; /** Fetches a CI artifact (a test's stand-in). */ ci?: (decl: CiArtifactDecl) => Promise<CiArtifactDownload>; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void; run?: (command: readonly string[], cwd: string) => void; signHelper?: (app: string, identifier: string, entitlements: readonly string[]) => void }): Promise<DevStageResult> {
  const out: DevStageResult = { staged: {}, downloaded: [], inPlace: 0, fromCache: 0, notMade: [] };
  for (const id of bundledPluginIds(o.sources)) {
    const dir = join(o.sources, id);
    const units = declaredFor(dir, o.target);
    for (const unit of units) {
      const unitDir = join(dir, ...unit.base.split("/").filter(Boolean));
      for (const decl of unit.fetches) {
        const dest = join(unitDir, ...decl.into.split("/"));
        const folder = `${unit.base}${decl.into}`;
        if (fetchInPlace(dest, decl)) {
          (out.staged[id] ??= []).push({ folder, kind: "fetch" });
          out.inPlace++;
          continue;
        }
        let bytes: Buffer;
        try {
          bytes = await cachedPinned(decl, o.cacheDir, o.get, out, o.sleep, o.log);
        } catch (err) {
          // Bytes that arrived and don't match the pin are refused outright; a download that didn't arrive (offline, the host
          // down) leaves the folder out, so the run goes on without it, as a run from source did before it staged any.
          const message = (err as Error).message;
          if (message.startsWith(`${decl.url}: SHA-256`)) throw err;
          out.notMade.push(`${id}: ${folder} (couldn't download it: ${message}); the plugin runs without it`);
          continue;
        }
        (out.staged[id] ??= []).push({ folder, kind: "fetch" });
        unpackFetched(bytes, decl, dest, { stamp: { url: decl.url, sha256: decl.sha256 } });
        o.log?.(`${id}: ${folder} staged (SHA-256 ${decl.sha256.slice(0, 12)}…)`);
      }
      for (const c of unit.ciArtifacts) {
        const folder = `${unit.base}${c.into}`;
        if (!ciInPlace(join(unitDir, ...c.into.split("/")), c)) {
          try {
            await fetchCiArtifact(unitDir, c, o.ci ?? ((d) => downloadCiArtifact(d, { repo: repositoryOf(o.sources), token: githubToken(), ...(o.get ? { get: o.get } : {}) })));
            o.log?.(`${id}: ${folder} staged (run ${c.run} of ${c.workflow})`);
          } catch (err) {
            out.notMade.push(`${id}: ${folder} (couldn't fetch the CI build it is pinned to: ${(err as Error).message}); the plugin runs without it`);
            continue;
          }
        } else out.inPlace++;
        (out.staged[id] ??= []).push({ folder, kind: "fetch" });
      }
      for (const p of unit.programs ?? []) {
        const folder = `${unit.base}${dirname(p.out)}`;
        const place = join(unitDir, ...dirname(p.out).split("/"));
        try {
          const built = cachedProgram(p, unitDir, o.cacheDir, o.run ?? runHelperCommand, () => o.log?.(`${id}: ${unit.base}${p.out} build from ${p.source}`));
          // The folder holds nothing else (plugin-staging.ts), so it is made again whole.
          rmSync(place, { recursive: true, force: true });
          mkdirSync(place, { recursive: true });
          copyFileSync(built, join(unitDir, ...p.out.split("/")));
          chmodSync(join(unitDir, ...p.out.split("/")), 0o755);
        } catch (err) {
          rmSync(place, { recursive: true, force: true });
          out.notMade.push(`${id}: ${unit.base}${p.out} (couldn't build it: ${(err as Error).message}); the plugin runs without it`);
          continue;
        }
        if (!(out.staged[id] ??= []).some((s) => s.folder === folder)) out.staged[id].push({ folder, kind: "build" });
        o.log?.(`${id}: ${unit.base}${p.out} staged`);
      }
      if (unit.helper !== undefined) {
        const folder = `${unit.base}${unit.helper.app}`;
        const app = join(unitDir, ...unit.helper.app.split("/"));
        // As the release checks a helper build (plugin-staging.ts `stagePluginArtifacts`): the app is the manifest's
        // `helper.bin` for this target, and the manifest names its bundle identifier. A mismatch is a committed
        // inconsistency, refused outright, not left out.
        const m = readManifest(join(unitDir, "moss.json"));
        const helper = isObject(m.helper) ? m.helper : {};
        const bin = isObject(helper.bin) ? helper.bin[o.target] : undefined;
        const identifier = isObject(helper.identifier) ? helper.identifier[o.target] : undefined;
        if (bin !== unit.helper.app) throw new Error(`${unit.base}${BUILD_FILE}: helper.${o.target}.app is ${unit.helper.app}, but moss.json's helper.bin names ${String(bin)}`);
        if (typeof identifier !== "string") throw new Error(`${unit.base}moss.json: a helper the build stages names its bundle identifier, helper.identifier["${o.target}"]`);
        try {
          o.log?.(`${id}: ${folder} build: ${unit.helper.command.join(" ")}`);
          (o.run ?? runHelperCommand)(unit.helper.command, unitDir);
          if (!existsSync(join(app, "Contents", "Info.plist"))) throw new Error(`the helper build made no app at ${folder}`);
          const link = firstSymlink(app);
          if (link !== undefined) throw new Error(`${folder} holds a symlink, ${link}: a shipped plugin has none`);
        } catch (err) {
          // Nothing partial is left for the build to copy as ordinary files (an unbuilt app is not staged, and at
          // least its folder goes): the plugin runs without its helper, said in one line.
          rmSync(app, { recursive: true, force: true });
          out.notMade.push(`${id}: ${folder} (couldn't build it: ${(err as Error).message}); the plugin runs without it`);
          continue;
        }
        if (o.signHelper !== undefined) {
          try {
            o.signHelper(app, identifier, unit.helper.entitlements ?? []);
          } catch (err) {
            rmSync(app, { recursive: true, force: true });
            throw err;
          }
        }
        (out.staged[id] ??= []).push({ folder, kind: "build" });
        o.log?.(`${id}: ${folder} staged (helper built${o.signHelper !== undefined ? ", signed" : ""})`);
      }
    }
  }
  return out;
}

/** A program's build, from the cache when its source and its command are the ones it was built from; else built into the cache. */
function cachedProgram(p: ProgramDecl, unitDir: string, cacheDir: string, run: (command: readonly string[], cwd: string) => void, building: () => void): string {
  const source = readFileSync(join(unitDir, ...p.source.split("/")));
  const file = join(cacheDir, `program-${createHash("sha256").update(JSON.stringify(programCommand(p))).update(source).digest("hex")}`);
  if (existsSync(file)) return file;
  building();
  mkdirSync(cacheDir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    run(programCommand({ ...p, out: tmp }), unitDir);
    if (!existsSync(tmp)) throw new Error("the build made no program");
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
  return file;
}

async function cachedPinned(decl: FetchDecl, cacheDir: string, get: typeof fetch | undefined, out: DevStageResult, sleep?: (ms: number) => Promise<void>, log?: (line: string) => void): Promise<Buffer> {
  const file = join(cacheDir, decl.sha256);
  if (existsSync(file)) {
    const bytes = readFileSync(file);
    if (createHash("sha256").update(bytes).digest("hex") === decl.sha256) {
      out.fromCache++;
      return bytes;
    }
  }
  log?.(`downloading ${decl.url}`);
  const bytes = await downloadPinned(decl, get, { ...(log !== undefined ? { log } : {}), ...(sleep !== undefined ? { sleep } : {}) });
  out.downloaded.push({ url: decl.url, bytes: bytes.length });
  mkdirSync(cacheDir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, file);
  return bytes;
}

/**
 * The `bun -e` source that builds the dev bundled plugins into `mossHome`'s dev stage, with the core of `root` (the checkout whose
 * plugins they are, so its builder builds them) and the staged folders handed to it as `staged`.
 */
export function devBundledBuildSource(o: { root: string; mossHome: string; staged: Record<string, StagedFolder[]> }): string {
  return `
    const { buildDevBundledPlugins } = await import(${JSON.stringify(join(o.root, "packages/core/src/registry/bundled-stage.ts"))});
    const { readdirSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sources = ${JSON.stringify(join(o.root, "plugins"))};
    const ids = readdirSync(sources).filter((id) => existsSync(join(sources, id, "moss.json"))).sort();
    const built = await buildDevBundledPlugins({ sources, ids, mossHome: ${JSON.stringify(o.mossHome)}, staged: ${JSON.stringify(o.staged)} });
    console.log("built " + built.built.join(",") + " in " + built.ms + " ms");
  `;
}
