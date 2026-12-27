// What a bundled plugin ships that isn't committed: the artifacts its build file (`moss.build.json`, beside its
// moss.json) declares, made by the release before the plugins are built, signed and measured. The build file is read
// ONLY here, by the release and build scripts: the engine never reads it, so an installed engine never gains a field
// that makes it fetch or run anything. What the engine and the OK card need stays in moss.json (`botCode`,
// `helper.bin`, `helper.identifier`).
//
// Four kinds of declaration, each keyed by the target it is for (`darwin-arm64`, `linux-x64`, `linux-arm64`,
// `windows-x64`; a fetch may also be keyed `all`):
//   - a pinned fetch (`fetch`): a public URL, its SHA-256, the folder it goes into (`into`), and for an archive which of
//     its paths to keep (`include`, `exclude`). The download is checked against the hash before anything is unpacked; an
//     archive has exactly one top folder (a GitHub source archive's), which is dropped, and a symlink anywhere in what
//     is kept refuses the fetch. A zip (`format: "zip"`) is unpacked the same way; `strip: 0` keeps an archive's own
//     layout instead of requiring and dropping one top folder. A single file (`format: "file"`, a pinned program) is
//     saved as `name`. `executables` names the programs in it (a file, or for a publisher's signature a folder): on
//     macOS each is signed again under MOSS's identity with the entitlements it declares (`sign: "resign"`, the
//     default), or keeps its publisher's signature (`sign: "publisher"`, with the publisher's `team`), which the
//     release's checks hold it to;
//   - a CI artifact (a `fetch` entry with `"source": "ci-artifact"`): the files a workflow run uploaded, named by
//     `workflow` (its file name), `run` (the run id) and `artifact`, with `files` (each path in the artifact and its
//     SHA-256) and `into` as for a fetch, and `executables` as for a fetch. The artifact is downloaded with the
//     caller's own GitHub token (GITHUB_TOKEN, else `gh auth token`); the run must belong to `workflow`; every listed
//     file must be there and match, and no other file may be, before anything is placed. An artifact expires, so a
//     release (`release/build --sign`) refuses one before any download; dry runs, test builds, sign-only and dev-signed
//     builds and CI's packaged stages (`allowCiArtifacts`) accept it;
//   - a helper build (`helper`): a command run in the plugin's folder (no shell) and the app it makes (`app`, the
//     manifest's `helper.bin` for that target), which the release signs as a bundle under `helper.identifier`;
//   - a part of MOSS's own app (`part`): its name (the manifest's `helper.part`) and the one Swift file it is, a file of the
//     plugin's or of its fetch, which the build of MOSS Screen compiles into that app (scripts/screen-parts.ts);
//   - a program (`program`, macOS): one Swift file of the plugin's (`source`) compiled into a program of its own (`out`), which its host half runs
//     (`host.programs`); the release signs it like every program of the tree, with no entitlement.
//
// `buildBundledPlugins` (bundled-plugins.ts) runs them all for its target, so every caller of it stages the same way:
// the release's build (release/build.ts, which the try and the quick install run), the package builds and CI's
// packaged stages. The plugins' own scripts call the same fetch (a plugin's `scripts/` is never shipped).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { parseJsonc } from "../../packages/plugin-sdk/src/jsonc";
import { HELPER_PART_RE } from "../../packages/plugin-sdk/src/manifest/validate";
import { stageEditorIcons } from "./editor-icons";
import type { ShipTarget, StagedFolder } from "../../packages/core/src/registry/ship";

/** The build file's name, beside a plugin's moss.json. */
export const BUILD_FILE = "moss.build.json";
/** What a fetched folder records about where it came from (shipped with it). */
export const FETCH_STAMP = ".moss-fetch.json";
/** The targets a declaration may be keyed by (the release's targets). */
export const STAGE_TARGETS = ["darwin-arm64", "linux-x64", "linux-arm64", "windows-x64"] as const;
/** The one target a helper app is for (spec §5.2). */
export const HELPER_TARGET = "darwin-arm64";

export interface FetchDecl {
  url: string;
  sha256: string;
  /** The folder it goes into, relative to the plugin's folder. */
  into: string;
  format: "tar.gz" | "zip" | "file";
  /** How many top folders an archive's paths drop: 1 (the default: exactly one top folder, dropped) or 0 (its own
   *  layout). */
  strip?: 0 | 1;
  /** An archive's paths to keep, relative to its top folder; default all. */
  include?: string[];
  /** Paths to leave out of what `include` keeps; each must be there. */
  exclude?: string[];
  /** A single file's name in `into`. */
  name?: string;
  /** Programs in it (relative to `into`), each with the entitlement keys its macOS signature carries. */
  executables?: Record<string, ExecutableDecl>;
}

/** The files a CI workflow run uploaded as an artifact, staged like a fetch (`source: "ci-artifact"` in the build file). */
export interface CiArtifactDecl {
  source: "ci-artifact";
  /** The workflow's file name (`<name>.yml`, in .github/workflows). */
  workflow: string;
  /** The run's id. */
  run: number;
  /** The artifact's name in that run. */
  artifact: string;
  /** Every file the artifact holds (path in it -> SHA-256); a file not listed refuses the artifact. */
  files: Record<string, string>;
  /** The folder they go into, relative to the plugin's folder. */
  into: string;
  /** Programs among them (relative to `into`), as for a fetch. */
  executables?: Record<string, ExecutableDecl>;
}

/** A program a fetch brings, as macOS signs it: again under MOSS's identity with these entitlements, or as its
 *  publisher signed it (a file, or a folder of them), by the publisher's team. */
export type ExecutableDecl = { sign?: "resign"; entitlements?: string[] } | { sign: "publisher"; team: string };

export interface HelperBuildDecl {
  /** Run in the plugin's folder, without a shell; `bun` is the Bun running the release. */
  command: string[];
  /** The app it makes, relative to the plugin's folder: the manifest's `helper.bin` for the target. */
  app: string;
  /** What it is signed with under the hardened runtime (macOS asks for the person's calendar, contacts and other apps only for a program that says so). */
  entitlements?: string[];
}

/** A part of MOSS Screen: the manifest's `helper.part`, and its one Swift file, relative to the plugin's folder. */
export interface PartDecl { name: string; source: string }

/** A program of the plugin's own, compiled from one Swift file; both relative to the plugin's folder, `out` in a folder that holds nothing else. */
export interface ProgramDecl { source: string; out: string }

/** Its build: for Apple silicon, from the oldest macOS MOSS runs on. */
export const programCommand = (p: ProgramDecl): string[] =>
  ["xcrun", "swiftc", "-O", "-gnone", "-swift-version", "5", "-target", "arm64-apple-macosx26.0", "-o", p.out, p.source];

export interface BuildFile {
  fetch: Partial<Record<ShipTarget | "all", FetchDecl[]>>;
  /** The `fetch` entries whose source is a CI artifact, by the same keys. */
  ci: Partial<Record<ShipTarget | "all", CiArtifactDecl[]>>;
  helper: Partial<Record<ShipTarget, HelperBuildDecl>>;
  part: Partial<Record<ShipTarget, PartDecl>>;
  program: Partial<Record<ShipTarget, ProgramDecl[]>>;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** A plain relative path: `/`-separated, no empty, `.` or `..` segment, no backslash, colon or NUL. */
export function plainRel(p: unknown): p is string {
  return typeof p === "string" && p !== "" && !/[\\:\0]/.test(p) && !p.startsWith("/") && p.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

const within = (rel: string, folder: string) => rel === folder || rel.startsWith(`${folder}/`);
const overlaps = (a: string, b: string) => within(a, b) || within(b, a);

/** A build file's declarations, checked; throws naming `where` and each problem. */
export function parseBuildFile(text: string, where: string): BuildFile {
  const problems: string[] = [];
  const bad = (why: string) => problems.push(`${where}: ${why}`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${where}: not JSON`);
  }
  if (!isObject(raw)) throw new Error(`${where}: not a JSON object`);
  for (const k of Object.keys(raw)) if (!["$comment", "build", "fetch", "helper", "part", "program"].includes(k)) bad(`unknown field ${k}`);
  if (raw.build !== 1) bad("`build` is 1");
  const out: BuildFile = { fetch: {}, ci: {}, helper: {}, part: {}, program: {} };
  const fetches = raw.fetch === undefined ? {} : raw.fetch;
  if (!isObject(fetches)) bad("`fetch` is an object keyed by target");
  else {
    for (const [key, list] of Object.entries(fetches)) {
      if (key !== "all" && !(STAGE_TARGETS as readonly string[]).includes(key)) { bad(`fetch.${key}: not a target (${STAGE_TARGETS.join(", ")}, or all)`); continue; }
      if (!Array.isArray(list) || list.length === 0 || list.length > 16) { bad(`fetch.${key}: a list of 1 to 16 fetches`); continue; }
      const decls: FetchDecl[] = [];
      const cis: CiArtifactDecl[] = [];
      list.forEach((d, i) => {
        const at = `fetch.${key}[${i}]`;
        if (!isObject(d)) return bad(`${at}: not an object`);
        if (d.source !== undefined && d.source !== "url" && d.source !== "ci-artifact") return bad(`${at}.source: url (the default) or ci-artifact`);
        if (d.source === "ci-artifact") {
          const ci = parseCiArtifact(d, at, bad);
          if (ci !== undefined) cis.push(ci);
          return;
        }
        if (d.source === "url" && Object.keys(d).length === 1) return bad(`${at}: a url fetch names its url and sha256`);
        for (const k of Object.keys(d)) if (!["source", "url", "sha256", "into", "format", "strip", "include", "exclude", "name", "executables"].includes(k)) bad(`${at}: unknown field ${k}`);
        if (typeof d.url !== "string" || !d.url.startsWith("https://")) bad(`${at}.url: an https URL`);
        if (typeof d.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(d.sha256)) bad(`${at}.sha256: 64 lower-case hex digits, the download's SHA-256`);
        if (!plainRel(d.into)) bad(`${at}.into: a folder of the plugin's, a plain relative path`);
        const format = d.format ?? "tar.gz";
        if (format !== "tar.gz" && format !== "zip" && format !== "file") bad(`${at}.format: tar.gz, zip or file`);
        if (d.strip !== undefined && (format === "file" || (d.strip !== 0 && d.strip !== 1))) bad(`${at}.strip: 0 or 1, for an archive`);
        for (const k of ["include", "exclude"] as const) {
          if (d[k] === undefined) continue;
          if (format === "file") bad(`${at}.${k}: a single file keeps no paths`);
          else if (!Array.isArray(d[k]) || (d[k] as unknown[]).length === 0 || !(d[k] as unknown[]).every(plainRel)) bad(`${at}.${k}: a list of plain relative paths`);
        }
        if (format === "file" && (!plainRel(d.name) || (d.name as string).includes("/"))) bad(`${at}.name: the file's name, one segment`);
        if (format !== "file" && d.name !== undefined) bad(`${at}.name: only a single file has one`);
        const executables: Record<string, ExecutableDecl> = {};
        if (d.executables !== undefined) {
          if (!isObject(d.executables)) bad(`${at}.executables: an object keyed by the program's path in \`into\``);
          else for (const [p, e] of Object.entries(d.executables)) {
            const parsed = isObject(e) && plainRel(p) ? executableDecl(e) : undefined;
            if (parsed === undefined) bad(`${at}.executables.${p}: { "entitlements": [<entitlement keys>] } to sign it again, or { "sign": "publisher", "team": "<team id>" } to keep its publisher's signature`);
            else executables[p] = parsed;
          }
        }
        decls.push({
          url: d.url as string, sha256: d.sha256 as string, into: d.into as string, format: format as FetchDecl["format"], ...(d.strip !== undefined ? { strip: d.strip as 0 | 1 } : {}),
          ...(d.include !== undefined ? { include: d.include as string[] } : {}), ...(d.exclude !== undefined ? { exclude: d.exclude as string[] } : {}),
          ...(d.name !== undefined ? { name: d.name as string } : {}), ...(Object.keys(executables).length > 0 ? { executables } : {}),
        });
      });
      if (decls.length > 0) out.fetch[key as ShipTarget | "all"] = decls;
      if (cis.length > 0) out.ci[key as ShipTarget | "all"] = cis;
    }
  }
  const helpers = raw.helper === undefined ? {} : raw.helper;
  if (!isObject(helpers)) bad("`helper` is an object keyed by target");
  else for (const [key, h] of Object.entries(helpers)) {
    if (key !== HELPER_TARGET) { bad(`helper.${key}: a helper app is built for ${HELPER_TARGET} only`); continue; }
    if (!isObject(h) || Object.keys(h).some((k) => k !== "command" && k !== "app" && k !== "entitlements")) { bad(`helper.${key}: { "command": [...], "app": "<folder>/<Name>.app", "entitlements"?: [...] }`); continue; }
    if (!Array.isArray(h.command) || h.command.length === 0 || !h.command.every((c) => typeof c === "string" && c !== "")) bad(`helper.${key}.command: a program and its arguments, as a list`);
    if (!plainRel(h.app) || !h.app.endsWith(".app")) bad(`helper.${key}.app: the app it makes, a path in the plugin's folder ending in .app`);
    if (h.entitlements !== undefined && (!Array.isArray(h.entitlements) || !h.entitlements.every((e) => typeof e === "string" && /^com\.apple\.security\.[a-z.-]+$/.test(e)))) bad(`helper.${key}.entitlements: Apple's entitlement keys, as a list`);
    out.helper[key] = { command: h.command as string[], app: h.app as string, ...(h.entitlements === undefined ? {} : { entitlements: h.entitlements as string[] }) };
  }
  const parts = raw.part === undefined ? {} : raw.part;
  if (!isObject(parts)) bad("`part` is an object keyed by target");
  else for (const [key, p] of Object.entries(parts)) {
    if (key !== HELPER_TARGET || !isObject(p) || Object.keys(p).some((k) => k !== "name" && k !== "source")
      || typeof p.name !== "string" || !HELPER_PART_RE.test(p.name) || !plainRel(p.source) || !p.source.endsWith(".swift")) { bad(`part.${key}: { "name": "<its name>", "source": "<file>.swift" }, for ${HELPER_TARGET} only`); continue; }
    out.part[key] = { name: p.name, source: p.source };
  }
  const programs = raw.program === undefined ? {} : raw.program;
  if (!isObject(programs)) bad("`program` is an object keyed by target");
  else for (const [key, list] of Object.entries(programs)) {
    const ok = (p: unknown): p is ProgramDecl => isObject(p) && Object.keys(p).every((k) => k === "source" || k === "out") && plainRel(p.source) && p.source.endsWith(".swift") && plainRel(p.out) && p.out.includes("/");
    if (key !== HELPER_TARGET || !Array.isArray(list) || list.length === 0 || !list.every(ok)) { bad(`program.${key}: [{ "source": "<file>.swift", "out": "<folder>/<name>" }], for ${HELPER_TARGET} only`); continue; }
    out.program[key] = list.map((p) => ({ source: p.source, out: p.out }));
  }
  // One target's fetches, helper and programs never write over one another.
  for (const t of STAGE_TARGETS) {
    const folders = [...(out.fetch.all ?? []), ...(out.fetch[t] ?? []), ...(out.ci.all ?? []), ...(out.ci[t] ?? [])].map((d) => d.into).concat(out.helper[t]?.app ?? [], [...new Set((out.program[t] ?? []).map((p) => dirname(p.out)))]);
    for (let i = 0; i < folders.length; i++) for (let j = i + 1; j < folders.length; j++) {
      if (plainRel(folders[i]) && plainRel(folders[j]) && overlaps(folders[i]!, folders[j]!)) bad(`${folders[i]} and ${folders[j]} overlap for ${t}`);
    }
  }
  if (problems.length > 0) throw new Error(problems.join("; "));
  return out;
}

/** A CI artifact declaration, checked (each problem reported through `bad`), or undefined. */
function parseCiArtifact(d: Json, at: string, bad: (why: string) => void): CiArtifactDecl | undefined {
  let failed = false;
  const fail = (why: string) => { failed = true; bad(why); };
  for (const k of Object.keys(d)) if (!["source", "workflow", "run", "artifact", "files", "into", "executables"].includes(k)) fail(`${at}: unknown field ${k}`);
  if (typeof d.workflow !== "string" || !/^[A-Za-z0-9._-]+\.ya?ml$/.test(d.workflow)) fail(`${at}.workflow: a workflow file name ending in .yml`);
  if (typeof d.run !== "number" || !Number.isSafeInteger(d.run) || d.run <= 0) fail(`${at}.run: a positive integer, the workflow run's id`);
  if (typeof d.artifact !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(d.artifact)) fail(`${at}.artifact: the artifact's name (letters, digits, . _ -)`);
  if (!plainRel(d.into)) fail(`${at}.into: a folder of the plugin's, a plain relative path`);
  const files: Record<string, string> = {};
  if (!isObject(d.files) || Object.keys(d.files).length === 0) fail(`${at}.files: a non-empty object of each path in the artifact and its SHA-256`);
  else for (const [p, h] of Object.entries(d.files)) {
    if (!plainRel(p)) fail(`${at}.files.${p}: a plain relative path`);
    else if (typeof h !== "string" || !/^[0-9a-f]{64}$/.test(h)) fail(`${at}.files.${p}: 64 lower-case hex digits, the file's SHA-256`);
    else files[p] = h;
  }
  const paths = Object.keys(files);
  for (let i = 0; i < paths.length; i++) for (let j = i + 1; j < paths.length; j++) if (overlaps(paths[i]!, paths[j]!)) fail(`${at}.files: ${paths[i]} and ${paths[j]} overlap`);
  const executables: Record<string, ExecutableDecl> = {};
  if (d.executables !== undefined) {
    if (!isObject(d.executables)) fail(`${at}.executables: an object keyed by the program's path in \`into\``);
    else for (const [p, e] of Object.entries(d.executables)) {
      const parsed = isObject(e) && plainRel(p) ? executableDecl(e) : undefined;
      if (parsed === undefined) fail(`${at}.executables.${p}: { "entitlements": [<entitlement keys>] } to sign it again, or { "sign": "publisher", "team": "<team id>" } to keep its publisher's signature`);
      else if (!paths.some((f) => within(f, p))) fail(`${at}.executables.${p}: not among the files`);
      else executables[p] = parsed;
    }
  }
  if (failed) return undefined;
  return { source: "ci-artifact", workflow: d.workflow as string, run: d.run as number, artifact: d.artifact as string, files, into: d.into as string, ...(Object.keys(executables).length > 0 ? { executables } : {}) };
}
/** An `executables` entry, checked, or undefined. */
function executableDecl(e: Json): ExecutableDecl | undefined {
  if (e.sign === "publisher") {
    if (Object.keys(e).some((k) => k !== "sign" && k !== "team") || typeof e.team !== "string" || !/^[A-Z0-9]{10}$/.test(e.team)) return undefined;
    return { sign: "publisher", team: e.team };
  }
  if (Object.keys(e).some((k) => k !== "sign" && k !== "entitlements") || (e.sign !== undefined && e.sign !== "resign")) return undefined;
  const ents = e.entitlements;
  if (ents !== undefined && (!Array.isArray(ents) || !ents.every((x) => typeof x === "string" && /^[A-Za-z0-9._-]+$/.test(x)))) return undefined;
  return ents === undefined ? {} : { entitlements: [...(ents as string[])].sort() };
}

/** The plugins of a top-level plugin folder that may have a build file: itself (`""`) and each child (`plugins/<name>/`). */
export function unitsOf(dir: string): string[] {
  const out = [""];
  const children = join(dir, "plugins");
  if (existsSync(children) && statSync(children).isDirectory()) {
    for (const name of readdirSync(children).sort()) if (existsSync(join(children, name, "moss.json"))) out.push(`plugins/${name}/`);
  }
  return out;
}

export function readManifest(file: string): Json {
  const parsed = parseJsonc(readFileSync(file, "utf8"));
  if (!parsed.ok || !isObject(parsed.value)) throw new Error(`${file}: not a JSON object`);
  return parsed.value;
}

function readBuildFileAt(dir: string, base: string): BuildFile | undefined {
  const file = join(dir, ...base.split("/").filter(Boolean), BUILD_FILE);
  return existsSync(file) ? parseBuildFile(readFileSync(file, "utf8"), `${base}${BUILD_FILE}`) : undefined;
}

/** The first `.app` or `.framework` folder under `dir` (relative to it), or undefined. */
export function firstBundle(dir: string, rel = ""): string | undefined {
  for (const name of readdirSync(join(dir, ...rel.split("/").filter(Boolean))).sort()) {
    const r = rel === "" ? name : `${rel}/${name}`;
    const st = lstatSync(join(dir, ...r.split("/")));
    if (!st.isDirectory()) continue;
    if (/\.(app|framework)$/i.test(name)) return r;
    const found = firstBundle(dir, r);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The first symlink under `dir` (relative to it), or undefined. */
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

/** The pauses between a download's tries (milliseconds): under a minute in all, as `fetchWithRetry`, so that a host unwell for a moment ends no build. */
export const DOWNLOAD_PAUSES_MS: readonly number[] = [2000, 5000, 15_000, 30_000];

export interface DownloadOptions {
  /** The pause between tries (default: a real wait). */
  sleep?: (ms: number) => Promise<void>;
  /** One line for a failed try that will be tried again. */
  log?: (line: string) => void;
}

/** A pinned download, checked against its SHA-256 before anything uses it. Public URLs only: no token, no
 *  credentials of any kind. Five tries at most, with a longer pause after each: a response that is not ok and a request that
 *  throws are tried again. Bytes that arrive ok are checked once: a wrong SHA-256 is refused at once, never fetched again. */
export async function downloadPinned(decl: Pick<FetchDecl, "url" | "sha256">, get: typeof fetch = fetch, o: DownloadOptions = {}): Promise<Buffer> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const tries = DOWNLOAD_PAUSES_MS.length + 1;
  let last = "";
  for (let n = 1; n <= tries; n++) {
    try {
      const res = await get(decl.url, { redirect: "follow", headers: { "user-agent": "moss-release-fetch" } });
      if (res.ok) {
        const bytes = Buffer.from(await res.arrayBuffer());
        const got = createHash("sha256").update(bytes).digest("hex");
        if (got !== decl.sha256) throw new HashRefused(`${decl.url}: SHA-256 ${got}, but the build file says ${decl.sha256}`);
        return bytes;
      }
      last = `HTTP ${res.status}`;
    } catch (e) {
      if (e instanceof HashRefused) throw new Error(e.message);
      last = e instanceof Error ? e.message : String(e);
    }
    if (n < tries) {
      o.log?.(`${decl.url}: ${last} (try ${n} of ${tries}), trying again`);
      await sleep(DOWNLOAD_PAUSES_MS[n - 1]!);
    }
  }
  throw new Error(`${decl.url}: ${last}, after ${tries} tries`);
}

class HashRefused extends Error {}

/**
 * The tar to run. Windows' own bsdtar by full path: under a bash on the PATH (CI's) `tar` is GNU tar, which reads
 * `D:\…` as host:path. bsdtar takes drive-letter paths for the archive and `-C`. Elsewhere it is `tar`.
 */
export function tarProgram(platform: string = process.platform, env: Record<string, string | undefined> = process.env): string {
  if (platform !== "win32") return "tar";
  return win32.join(env.SystemRoot ?? env.windir ?? "C:\\Windows", "System32", "tar.exe");
}

/** Unpacks a zip's bytes into `raw` (the zip itself is written in `work`). */
function unzipInto(bytes: Uint8Array, work: string, raw: string): void {
  const file = join(work, "archive.zip");
  writeFileSync(file, bytes);
  const r = process.platform === "linux" ? spawnSync("unzip", ["-q", file, "-d", raw]) : spawnSync(tarProgram(), ["-xf", file, "-C", raw]);
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`the zip didn't unpack (${r.status}): ${String(r.stderr).trim()}`);
}

function tar(args: string[], input: Uint8Array): void {
  const r = spawnSync(tarProgram(), args, { input, maxBuffer: 512 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`tar ${args.join(" ")} failed (${r.status}): ${String(r.stderr).trim()}`);
}

/**
 * Puts a checked download into `dest`, replacing what was there: an archive's one top folder, less what `include` and
 * `exclude` leave out (`tar: true` for an uncompressed archive, `--from`'s), or a single file as `name`. A symlink in
 * what is kept, a path `include` or `exclude` names that isn't there, or a declared program that isn't, refuses it with
 * nothing written. `work` is where it unpacks first (beside `dest`, so the last step is a rename).
 */
export function unpackFetched(bytes: Uint8Array, decl: FetchDecl, dest: string, o: { stamp: Record<string, string>; tar?: boolean; work?: string }): void {
  mkdirSync(o.work ?? dirname(dest), { recursive: true });
  const work = mkdtempSync(join(o.work ?? dirname(dest), ".moss-fetch-"));
  try {
    const next = join(work, "out");
    mkdirSync(next);
    if (decl.format === "file") {
      writeFileSync(join(next, decl.name!), bytes);
    } else {
      const raw = join(work, "raw");
      mkdirSync(raw);
      if (decl.format === "zip") {
        // bsdtar reads a zip (macOS, Windows); GNU tar doesn't, so Linux uses unzip.
        unzipInto(bytes, work, raw);
      } else tar([o.tar === true ? "-xf" : "-xzf", "-", "-C", raw], bytes);
      let top = raw;
      if ((decl.strip ?? 1) === 1) {
        const tops = readdirSync(raw);
        if (tops.length !== 1 || !statSync(join(raw, tops[0]!)).isDirectory()) throw new Error(`the archive has ${tops.length} top entries, not one folder`);
        top = join(raw, tops[0]!);
      }
      for (const rel of decl.include ?? readdirSync(top)) {
        const from = join(top, ...rel.split("/"));
        if (!existsSync(from) && lstatSync(from, { throwIfNoEntry: false }) === undefined) throw new Error(`the archive has no ${rel}`);
        mkdirSync(dirname(join(next, ...rel.split("/"))), { recursive: true });
        cpSync(from, join(next, ...rel.split("/")), { recursive: true, verbatimSymlinks: true });
      }
      for (const rel of decl.exclude ?? []) {
        const at = join(next, ...rel.split("/"));
        if (lstatSync(at, { throwIfNoEntry: false }) === undefined) throw new Error(`exclude names ${rel}, which isn't in what is kept`);
        rmSync(at, { recursive: true, force: true });
      }
    }
    const link = firstSymlink(next);
    if (link !== undefined) throw new Error(`what it unpacks holds a symlink, ${link}: it is refused, and nothing was unpacked`);
    // A bundle is signed as one; the plugins tree signs a fetch's files one by one, so a fetch brings none.
    const bundle = firstBundle(next);
    if (bundle !== undefined) throw new Error(`what it unpacks holds a bundle, ${bundle}: a fetch brings loose files only (a helper app is built, and named in helper.bin), so it is refused, and nothing was unpacked`);
    for (const [p, e] of Object.entries(decl.executables ?? {})) {
      const at = join(next, ...p.split("/"));
      const st = lstatSync(at, { throwIfNoEntry: false });
      // A publisher's signed folder (an app, a onedir program) keeps its files' modes; a program file is made runnable.
      if (st?.isDirectory() === true && e.sign === "publisher") continue;
      if (st?.isFile() !== true) throw new Error(`executables names ${p}, which isn't a file in what is kept`);
      chmodSync(at, 0o755);
    }
    writeFileSync(join(next, FETCH_STAMP), `${JSON.stringify(o.stamp, null, 2)}\n`);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dirname(dest), { recursive: true });
    renameSync(next, dest);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Downloads a declared fetch, checks it, and puts it into its folder of `unitDir`. */
export async function fetchDeclared(unitDir: string, decl: FetchDecl, get?: typeof fetch, download: DownloadOptions = {}): Promise<string> {
  const bytes = await downloadPinned(decl, get, download);
  const dest = join(unitDir, ...decl.into.split("/"));
  unpackFetched(bytes, decl, dest, { stamp: { url: decl.url, sha256: decl.sha256 } });
  return dest;
}

/** A CI artifact as the API gives it: the zip, and the path of the workflow file the run belongs to
 *  (`.github/workflows/<name>.yml`, as the run reports it). Throws `CiArtifactGone` for an artifact that expired or was removed. */
export interface CiArtifactDownload { workflowPath: string; /** Fetches the zip; called only once the run is known to belong to the workflow. */ zip: () => Promise<Uint8Array> }
export class CiArtifactGone extends Error {}

/** The message for an artifact that is no longer there. */
export const ciArtifactGone = (d: Pick<CiArtifactDecl, "artifact" | "run" | "workflow">): string =>
  `the artifact ${d.artifact} of run ${d.run} (${d.workflow}) is expired or gone: dispatch ${d.workflow} again and pin the new run`;

/** The `owner/name` of the repository: GITHUB_REPOSITORY, else the `origin` remote of the checkout at `cwd`. */
export function repositoryOf(cwd: string, env: Record<string, string | undefined> = process.env): string {
  if (env.GITHUB_REPOSITORY !== undefined && /^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY)) return env.GITHUB_REPOSITORY;
  const r = spawnSync("git", ["remote", "get-url", "origin"], { cwd, encoding: "utf8" });
  const m = r.status === 0 ? /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\s*$/.exec(r.stdout) : null;
  if (m === null) throw new Error("a CI artifact is read from the repository on GitHub: set GITHUB_REPOSITORY, or run in a checkout whose origin is on GitHub");
  return m[1]!;
}

/** The caller's GitHub token: GITHUB_TOKEN (CI), else `gh auth token` (a Mac with gh signed in). */
export function githubToken(env: Record<string, string | undefined> = process.env): string {
  if (env.GITHUB_TOKEN) return env.GITHUB_TOKEN;
  const r = spawnSync("gh", ["auth", "token"], { encoding: "utf8" });
  const t = r.status === 0 ? r.stdout.trim() : "";
  if (t === "") throw new Error("a CI artifact needs your GitHub token: set GITHUB_TOKEN, or sign in with `gh auth login`");
  return t;
}

/** Downloads a run's artifact through the GitHub API with the caller's token: the run (its workflow's path), the run's
 *  artifact of that name, then its zip (the redirect to the storage is followed without the token). */
export async function downloadCiArtifact(decl: CiArtifactDecl, o: { repo: string; token: string; get?: typeof fetch }): Promise<CiArtifactDownload> {
  const get = o.get ?? fetch;
  const api = `https://api.github.com/repos/${o.repo}/actions`;
  const headers = { authorization: `Bearer ${o.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "moss-release-fetch" };
  const json = async (url: string): Promise<Json> => {
    const res = await get(url, { headers });
    if (res.status === 404 || res.status === 410) throw new CiArtifactGone(ciArtifactGone(decl));
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const body: unknown = await res.json();
    if (!isObject(body)) throw new Error(`${url}: not a JSON object`);
    return body;
  };
  const run = await json(`${api}/runs/${decl.run}`);
  const workflowPath = typeof run.path === "string" ? run.path : "";
  // The run's artifacts, 100 to a page, at most 10 pages.
  let found: Json | undefined;
  for (let page = 1; page <= 10 && found === undefined; page++) {
    const list = await json(`${api}/runs/${decl.run}/artifacts?per_page=100&page=${page}`);
    const items = Array.isArray(list.artifacts) ? list.artifacts : [];
    found = items.find((a): a is Json => isObject(a) && a.name === decl.artifact && a.expired !== true);
    if (items.length < 100) break;
  }
  if (found === undefined || typeof found.archive_download_url !== "string") throw new CiArtifactGone(ciArtifactGone(decl));
  const url = found.archive_download_url;
  const zip = async (): Promise<Uint8Array> => {
    let res = await get(url, { headers, redirect: "manual" });
    const next = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && next !== null) res = await get(next, { headers: { "user-agent": "moss-release-fetch" } });
    if (res.status === 404 || res.status === 410) throw new CiArtifactGone(ciArtifactGone(decl));
    if (!res.ok) throw new Error(`the artifact ${decl.artifact}: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };
  return { workflowPath, zip };
}

/** The file name of the workflow a run's `path` names (`.github/workflows/ci.yml`, or `….yml@refs/heads/x`). */
const workflowFileOf = (path: string): string | undefined => {
  const m = /^\.github\/workflows\/([^/@]+)(?:@.*)?$/.exec(path);
  return m?.[1];
};

/**
 * Puts a CI artifact into `dest`, replacing what was there: the run must belong to the declared workflow, every listed
 * file must be in the artifact and match its SHA-256, and no other file may be there (a symlink or a bundle refuses
 * it too); all of that is read from a temporary folder first, and `dest` is not touched until it all holds.
 */
export async function fetchCiArtifact(unitDir: string, decl: CiArtifactDecl, download: (decl: CiArtifactDecl) => Promise<CiArtifactDownload>): Promise<string> {
  const dest = join(unitDir, ...decl.into.split("/"));
  const got = await download(decl);
  if (workflowFileOf(got.workflowPath) !== decl.workflow) throw new Error(`run ${decl.run} is not a run of ${decl.workflow} (it is ${got.workflowPath === "" ? "unknown" : got.workflowPath}): pin a run of ${decl.workflow}`);
  const zipBytes = await got.zip();
  mkdirSync(dirname(dest), { recursive: true });
  const work = mkdtempSync(join(dirname(dest), ".moss-fetch-"));
  try {
    const raw = join(work, "raw");
    mkdirSync(raw);
    unzipInto(zipBytes, work, raw);
    const link = firstSymlink(raw);
    if (link !== undefined) throw new Error(`the artifact ${decl.artifact} holds a symlink, ${link}: it is refused, and nothing was unpacked`);
    const present = new Set<string>();
    const walk = (rel: string): void => {
      for (const name of readdirSync(rel === "" ? raw : join(raw, ...rel.split("/")))) {
        const r = rel === "" ? name : `${rel}/${name}`;
        if (lstatSync(join(raw, ...r.split("/"))).isDirectory()) walk(r);
        else present.add(r);
      }
    };
    walk("");
    for (const f of [...present].sort()) if (decl.files[f] === undefined) throw new Error(`the artifact ${decl.artifact} holds ${f}, which the build file does not list: it is refused, and nothing was placed`);
    for (const [f, want] of Object.entries(decl.files)) {
      if (!present.has(f)) throw new Error(`the artifact ${decl.artifact} has no ${f}, which the build file lists: nothing was placed`);
      const have = createHash("sha256").update(readFileSync(join(raw, ...f.split("/")))).digest("hex");
      if (have !== want) throw new Error(`${f} of the artifact ${decl.artifact}: SHA-256 ${have}, but the build file says ${want}: nothing was placed`);
    }
    const bundle = firstBundle(raw);
    if (bundle !== undefined) throw new Error(`the artifact ${decl.artifact} holds a bundle, ${bundle}: a fetch brings loose files only, so it is refused, and nothing was placed`);
    for (const [p, e] of Object.entries(decl.executables ?? {})) {
      const at = join(raw, ...p.split("/"));
      if (lstatSync(at).isDirectory() && e.sign === "publisher") continue;
      chmodSync(at, 0o755);
    }
    const stamp = { source: "ci-artifact", workflow: decl.workflow, run: decl.run, artifact: decl.artifact, files: decl.files };
    writeFileSync(join(raw, FETCH_STAMP), `${JSON.stringify(stamp, null, 2)}\n`);
    // The old folder moves aside, the new one in, then the old one goes; a failed move puts the old one back.
    const aside = join(work, "old");
    const had = lstatSync(dest, { throwIfNoEntry: false }) !== undefined;
    if (had) renameSync(dest, aside);
    try {
      renameSync(raw, dest);
    } catch (e) {
      if (had) renameSync(aside, dest);
      throw e;
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return dest;
}

/** A program a fetch declares, by its path in the plugin folder (`<base><into>/<path>`): its entitlements when the
 *  release signs it again, or its publisher's team when it keeps the publisher's signature (a file or a folder). */
export interface DeclaredExecutable { file: string; entitlements: string[]; publisher?: string }

/** A declared program as the release signs and checks it. */
export const declaredExecutable = (file: string, e: ExecutableDecl): DeclaredExecutable =>
  e.sign === "publisher" ? { file, entitlements: [], publisher: e.team } : { file, entitlements: e.entitlements ?? [] };

export interface StagedPlugin {
  /** The folders staged, relative to the top-level plugin's folder (`ShipOptions.staged`). */
  staged: StagedFolder[];
  executables: DeclaredExecutable[];
}

export interface StageOptions {
  /** The download (default `fetch`). */
  get?: typeof fetch;
  /** The pause between a download's tries (default: a real wait). */
  sleep?: (ms: number) => Promise<void>;
  /** Runs a helper build's command in a folder; throws when it fails. */
  run?: (command: readonly string[], cwd: string) => void;
  log?: (line: string) => void;
  /** Whether a declaration from a CI artifact may be staged (default false: it refuses one). A real release
   *  (release/build --sign, which publish takes) leaves it off; dry runs, test builds, sign-only and dev-signed builds
   *  and CI's packaged stages set it. */
  allowCiArtifacts?: boolean;
  /** Reads a CI artifact (default: the GitHub API with the caller's token, `downloadCiArtifact`). */
  ciArtifact?: (decl: CiArtifactDecl) => Promise<CiArtifactDownload>;
}

function runCommand(command: readonly string[], cwd: string): void {
  const program = command[0] === "bun" ? process.execPath : command[0]!;
  const r = spawnSync(program, command.slice(1), { cwd, stdio: ["ignore", "inherit", "inherit"] });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${command.join(" ")} failed (${r.status ?? r.signal})`);
}

/** Builds a program of the plugin's own into its folder, which holds nothing else and is made again whole; returns the folder. */
export function buildProgram(unitDir: string, p: ProgramDecl, run: (command: readonly string[], cwd: string) => void = runCommand): string {
  const folder = dirname(p.out);
  rmSync(join(unitDir, ...folder.split("/")), { recursive: true, force: true });
  mkdirSync(join(unitDir, ...folder.split("/")), { recursive: true });
  run(programCommand(p), unitDir);
  if (!existsSync(join(unitDir, ...p.out.split("/")))) throw new Error(`${p.out}: the build made no program there`);
  return folder;
}

/** What a top-level plugin folder's build files declare for `target`, without making anything. */
export function declaredFor(dir: string, target: ShipTarget): { base: string; fetches: FetchDecl[]; ciArtifacts: CiArtifactDecl[]; helper?: HelperBuildDecl; part?: PartDecl; programs?: ProgramDecl[] }[] {
  const out: { base: string; fetches: FetchDecl[]; ciArtifacts: CiArtifactDecl[]; helper?: HelperBuildDecl; part?: PartDecl; programs?: ProgramDecl[] }[] = [];
  for (const base of unitsOf(dir)) {
    const bf = readBuildFileAt(dir, base);
    if (bf === undefined) continue;
    const helper = bf.helper[target], part = bf.part[target], programs = bf.program[target];
    out.push({ base, fetches: [...(bf.fetch.all ?? []), ...(bf.fetch[target] ?? [])], ciArtifacts: [...(bf.ci.all ?? []), ...(bf.ci[target] ?? [])], ...(helper !== undefined ? { helper } : {}), ...(part !== undefined ? { part } : {}), ...(programs !== undefined ? { programs } : {}) });
  }
  return out;
}

/**
 * Makes what a top-level plugin folder's build files declare for `target`, in the folder (each output's folder is
 * one the plugin's .gitignore keeps out): every pinned fetch, then every helper build, whose app must be the
 * manifest's `helper.bin` for the target, with a `helper.identifier` beside it. Answers the staged folders and the
 * declared programs, relative to `dir`.
 */
export async function stagePluginArtifacts(dir: string, target: ShipTarget, o: StageOptions = {}): Promise<StagedPlugin> {
  const staged: StagedFolder[] = [];
  const executables: DeclaredExecutable[] = [];
  const units = declaredFor(dir, target);
  // A release ships nothing from a CI artifact: refused before anything is fetched.
  if (o.allowCiArtifacts !== true) {
    const first = units.flatMap((u) => u.ciArtifacts.map((c) => `${u.base}${c.into}`))[0];
    if (first !== undefined) throw new Error(`${first}: a release ships nothing from a CI artifact (it expires): host it and pin a url + sha256`);
  }
  for (const unit of units) {
    const unitDir = join(dir, ...unit.base.split("/").filter(Boolean));
    for (const decl of unit.fetches) {
      o.log?.(`fetch ${decl.url} into ${unit.base}${decl.into} (SHA-256 ${decl.sha256.slice(0, 12)}…)`);
      await fetchDeclared(unitDir, decl, o.get, { ...(o.sleep !== undefined ? { sleep: o.sleep } : {}), ...(o.log !== undefined ? { log: o.log } : {}) });
      // Include both built-ins before signing and measuring the server.
      if (decl.into === "server" && unitDir === join(import.meta.dir, "../../plugins/vscode")) {
        cpSync(join(import.meta.dir, "editor-tab-title"), join(unitDir, "server/extensions/moss-tab-title"), { recursive: true });
        stageEditorIcons(join(unitDir, "server"));
      }
      staged.push({ folder: `${unit.base}${decl.into}`, kind: "fetch" });
      for (const [p, e] of Object.entries(decl.executables ?? {})) executables.push(declaredExecutable(`${unit.base}${decl.into}/${p}`, e));
    }
    for (const decl of unit.ciArtifacts) {
      o.log?.(`fetch the artifact ${decl.artifact} of run ${decl.run} (${decl.workflow}) into ${unit.base}${decl.into}`);
      const download = o.ciArtifact ?? ((d: CiArtifactDecl) => downloadCiArtifact(d, { repo: repositoryOf(dir), token: githubToken(), ...(o.get !== undefined ? { get: o.get } : {}) }));
      await fetchCiArtifact(unitDir, decl, download);
      staged.push({ folder: `${unit.base}${decl.into}`, kind: "fetch" });
      for (const [p, e] of Object.entries(decl.executables ?? {})) executables.push(declaredExecutable(`${unit.base}${decl.into}/${p}`, e));
    }
    if (unit.part !== undefined) {
      const m = readManifest(join(unitDir, "moss.json"));
      const named = isObject(m.helper) ? m.helper.part : undefined;
      if (named !== unit.part.name) throw new Error(`${unit.base}${BUILD_FILE}: part.${target}.name is ${unit.part.name}, but moss.json's helper.part names ${String(named)}`);
      if (!existsSync(join(unitDir, ...unit.part.source.split("/")))) throw new Error(`${unit.base}${BUILD_FILE}: part.${target}.source, ${unit.part.source}, isn't there`);
    }
    for (const p of unit.programs ?? []) {
      o.log?.(`build ${unit.base}${p.out} from ${p.source}`);
      const folder = buildProgram(unitDir, p, o.run);
      if (!staged.some((s) => s.folder === `${unit.base}${folder}`)) staged.push({ folder: `${unit.base}${folder}`, kind: "build" });
      executables.push(declaredExecutable(`${unit.base}${p.out}`, {}));
    }
    if (unit.helper !== undefined) {
      const m = readManifest(join(unitDir, "moss.json"));
      const helper = isObject(m.helper) ? m.helper : {};
      const bin = isObject(helper.bin) ? helper.bin[target] : undefined;
      const identifier = isObject(helper.identifier) ? helper.identifier[target] : undefined;
      if (bin !== unit.helper.app) throw new Error(`${unit.base}${BUILD_FILE}: helper.${target}.app is ${unit.helper.app}, but moss.json's helper.bin names ${String(bin)}`);
      if (typeof identifier !== "string") throw new Error(`${unit.base}moss.json: a helper the release builds names its bundle identifier, helper.identifier["${target}"]`);
      o.log?.(`build ${unit.base}${unit.helper.app}: ${unit.helper.command.join(" ")}`);
      (o.run ?? runCommand)(unit.helper.command, unitDir);
      const app = join(unitDir, ...unit.helper.app.split("/"));
      if (!existsSync(join(app, "Contents", "Info.plist"))) throw new Error(`${unit.base}${unit.helper.app}: the helper build made no app there`);
      const link = firstSymlink(app);
      if (link !== undefined) throw new Error(`${unit.base}${unit.helper.app} holds a symlink, ${link}: a shipped plugin has none`);
      staged.push({ folder: `${unit.base}${unit.helper.app}`, kind: "build" });
      executables.push(declaredExecutable(`${unit.base}${unit.helper.app}`, { entitlements: unit.helper.entitlements ?? [] }));
    }
  }
  return { staged, executables };
}

/**
 * Where a top-level plugin's `botCode` folders come from (relative to plugins/: `committed` holds `<id>/<path>`): each
 * must be committed files or a pinned fetch's `into` (for any target); a folder a helper build writes, or one that is
 * neither, is refused. A fetch's `into` that holds committed files is refused too: the fetch would replace them.
 */
export function botCodeSourceProblems(dir: string, id: string, committed: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const committedUnder = (rel: string) => [...committed].some((c) => c.startsWith(`${id}/${rel}/`));
  for (const base of unitsOf(dir)) {
    // A folder without a manifest has no botCode; the build refuses it on its own terms.
    const file = join(dir, ...base.split("/").filter(Boolean), "moss.json");
    const m = existsSync(file) ? readManifest(file) : {};
    const bf = readBuildFileAt(dir, base);
    const intos = [...Object.values(bf?.fetch ?? {}), ...Object.values(bf?.ci ?? {})].flatMap((l) => (l ?? []).map((d) => d.into));
    const apps = Object.values(bf?.helper ?? {}).map((h) => h!.app);
    for (const into of new Set(intos)) if (committedUnder(`${base}${into}`)) problems.push(`${id}/${base}${into}: a fetch goes into a folder that holds committed files`);
    for (const raw of Array.isArray(m.botCode) ? (m.botCode as unknown[]) : []) {
      if (typeof raw !== "string") continue;
      const f = raw.replace(/^\.\//, "").replace(/\/+$/, "");
      if (apps.some((a) => overlaps(f, a))) problems.push(`${id}/${base}${f}: botCode names a folder a helper build writes`);
      else if (!intos.includes(f) && !committedUnder(`${base}${f}`)) problems.push(`${id}/${base}${f}: botCode names a folder that is neither committed files nor a pinned fetch's output (${BUILD_FILE})`);
    }
  }
  return problems;
}
