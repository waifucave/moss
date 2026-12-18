// The bundled plugins' staged folders for a run from source (the dev daemon, the dev copy, the live preview): what each plugin's
// build file (`moss.build.json`) pins, put where a release puts it (scripts/release/plugin-staging.ts), so a dev run has the editor
// server, the Sheets web build and the web plugin's programs as a release has them, and its build is handed them as `staged`.
//
// Only the pinned fetches: each is checked against its SHA-256 before it is unpacked (`downloadPinned`, `unpackFetched`), from a
// cache of checked downloads keyed by that hash (`<cacheDir>/<sha256>`), and a folder that already holds that fetch (its
// `.moss-fetch.json` names the same url and hash) is left as it is. A CI artifact (none is left in a bundled plugin) and a helper
// build (OpenSky's app, which a release builds and signs) are not made here: each is said in one line.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ShipTarget, StagedFolder } from "../packages/core/src/registry/ship";
import { BUILD_FILE, declaredFor, downloadPinned, FETCH_STAMP, type FetchDecl, unpackFetched } from "./release/plugin-staging";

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

/** Stages the pinned fetches of every plugin under `sources` that has a build file, for `target`. */
export async function stageDevPluginFetches(o: { sources: string; target: ShipTarget; cacheDir: string; get?: typeof fetch; log?: (line: string) => void }): Promise<DevStageResult> {
  const out: DevStageResult = { staged: {}, downloaded: [], inPlace: 0, fromCache: 0, notMade: [] };
  for (const id of bundledPluginIds(o.sources)) {
    const dir = join(o.sources, id);
    const units = declaredFor(dir, o.target);
    for (const unit of units) {
      const unitDir = join(dir, ...unit.base.split("/").filter(Boolean));
      for (const decl of unit.fetches) {
        const dest = join(unitDir, ...decl.into.split("/"));
        const folder = `${unit.base}${decl.into}`;
        (out.staged[id] ??= []).push({ folder, kind: "fetch" });
        if (fetchInPlace(dest, decl)) {
          out.inPlace++;
          continue;
        }
        const bytes = await cachedPinned(decl, o.cacheDir, o.get, out, o.log);
        unpackFetched(bytes, decl, dest, { stamp: { url: decl.url, sha256: decl.sha256 } });
        o.log?.(`${id}: ${folder} staged (SHA-256 ${decl.sha256.slice(0, 12)}…)`);
      }
      for (const c of unit.ciArtifacts) out.notMade.push(`${id}: ${unit.base}${c.into} (a CI artifact, which a run from source doesn't fetch)`);
      if (unit.helper !== undefined) out.notMade.push(`${id}: ${unit.base}${unit.helper.app} (a helper app a release builds and signs; a run from source has none)`);
    }
  }
  return out;
}

async function cachedPinned(decl: FetchDecl, cacheDir: string, get: typeof fetch | undefined, out: DevStageResult, log?: (line: string) => void): Promise<Buffer> {
  const file = join(cacheDir, decl.sha256);
  if (existsSync(file)) {
    const bytes = readFileSync(file);
    if (createHash("sha256").update(bytes).digest("hex") === decl.sha256) {
      out.fromCache++;
      return bytes;
    }
  }
  log?.(`downloading ${decl.url}`);
  const bytes = await downloadPinned(decl, get, log !== undefined ? { log } : {});
  out.downloaded.push({ url: decl.url, bytes: bytes.length });
  mkdirSync(cacheDir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, file);
  return bytes;
}

/** The build files under `sources` (top folders and their children), each with its SHA-256: what the stage depends on. */
export function buildFileHashes(sources: string): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const id of bundledPluginIds(sources)) {
    const dirs = [id, ...(existsSync(join(sources, id, "plugins")) ? readdirSync(join(sources, id, "plugins")).map((c) => `${id}/plugins/${c}`) : [])];
    for (const d of dirs) {
      const file = join(sources, ...d.split("/"), BUILD_FILE);
      if (existsSync(file)) hashes[`${d}/${BUILD_FILE}`] = createHash("sha256").update(readFileSync(file)).digest("hex");
    }
  }
  return hashes;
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
