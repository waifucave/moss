// The dev engine's build steps, shared by `bun run dev:daemon` (scripts/dev-daemon.ts, which documents them) and `bun run dev:copy`
// (scripts/dev-copy.ts): compile, seal and sign `moss-core`, the sidecars beside it (the link, MOSS Screen, the process holder), the
// plugin Bun in the dev home, and the bundled plugins with their staged folders. Every step takes the checkout it builds (`root`), so
// the dev copy builds its own worktree's commit with the same steps. Impure: it runs compilers and `codesign`; the pure halves are
// in dev-daemon-lib.ts.
import { spawnSync } from "node:child_process";
import { entitlementsPlist } from "./release/plugin-signing";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { MOSS_TEAM_ID } from "../packages/core/src/auth/app-token-acl";
import { pluginBunDigest } from "../packages/core/src/registry/plugin-run";
import { hostShipTarget } from "../packages/core/src/registry/ship";
import { hostTarget, runScriptLine } from "./build-daemon";
import { screenParts } from "./screen-parts";
import { BUNDLED_IDENTIFIERS, buildHolder, buildScreenApp, guideDevSignArgs, HOLDER_FILE, holderSource, PLUGIN_BUN_ENTITLEMENTS, RESTRICTED_SIGN_OPTIONS, SCREEN_APP_FILE, SCREEN_IDENTIFIER, screenDevSignArgs } from "./bundled-binaries";
import { LINK_BUILD, LINK_OUTPUT } from "./build-packages";
import { DYLD_ENTITLEMENT, sealFile } from "./seal-bun-doors";
import { designatedRequirementOf, DEV_DAEMON_IDENTIFIER, DEV_LINK_IDENTIFIER, DEV_PLUGIN_BUN_IDENTIFIER, devDaemonRequirement, devHelperSignArgs, devLinkSidecarPlan, devPluginBunPath, devPluginBunSignArgs, devPluginBunStale, resolveDevSigningIdentity, signedFacts, type SigningIdentity } from "./dev-daemon-lib";
import { NOT_STAGED } from "./dev-local-model";
import { LOCAL_MODEL_IDENTIFIER, localModelNativeFiles } from "./local-model";
import { localModelWithin } from "../packages/core/src/local-model/where";
import { devBundledBuildSource, stageDevPluginFetches, type DevStageResult } from "./dev-plugin-stage";

/** Thrown for a step that can't go on; the script prints it with its own prefix and exits. */
export class DevBuildError extends Error {}

function fail(message: string): never {
  throw new DevBuildError(message);
}

export function run(cmd: string, args: string[], opts: { cwd?: string; input?: string; env?: NodeJS.ProcessEnv } = {}): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(cmd, args, { cwd: opts.cwd, encoding: "utf8", ...(opts.env !== undefined ? { env: opts.env } : {}), ...(opts.input !== undefined ? { input: opts.input } : {}) });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** The dev signing identity (dev-daemon-lib.ts's `resolveDevSigningIdentity`), looked up once, and only when a step signs:
 *  `MOSS_DEV_SIGN_IDENTITY` wins before anything is asked of `security`. */
export function devSigningIdentity(env: NodeJS.ProcessEnv = process.env): () => SigningIdentity {
  let found: SigningIdentity | undefined;
  return () => {
    if (found !== undefined) return found;
    const override = env.MOSS_DEV_SIGN_IDENTITY;
    if (override !== undefined && override.trim() !== "") return (found = { hash: override.trim(), name: "(MOSS_DEV_SIGN_IDENTITY)" });
    found = resolveDevSigningIdentity({
      identitiesOutput: run("security", ["find-identity", "-v", "-p", "codesigning"]).stdout,
      teamId: MOSS_TEAM_ID,
      subjectOf: (name) => {
        const pem = run("security", ["find-certificate", "-c", name, "-p"]).stdout;
        if (pem === "") return undefined;
        const r = run("openssl", ["x509", "-noout", "-subject"], { input: pem });
        return r.status === 0 ? r.stdout : undefined;
      },
    });
    return found;
  };
}

export interface DevBuildContext {
  /** The checkout built. */
  root: string;
  /** The signing identity (asked only by a step that signs). */
  identity: () => SigningIdentity;
  log: (line: string) => void;
}

/** macOS: sign the freshly compiled `tmp` as the dev daemon, and check it before it is moved into place. */
function signForKeychain(c: DevBuildContext, tmp: string): void {
  const identity = c.identity();
  c.log(`signing identity ${identity.name}`);
  const requirement = devDaemonRequirement(MOSS_TEAM_ID);
  const signed = run("codesign", ["--force", "--sign", identity.hash, "--identifier", DEV_DAEMON_IDENTIFIER, "--options", RESTRICTED_SIGN_OPTIONS, "--timestamp=none", "--entitlements", join(c.root, "scripts", "moss-core.entitlements"), `-r=designated => ${requirement}`, tmp]);
  if (signed.status !== 0) fail(`codesign failed: ${signed.stderr.trim()}`);
  // The stated requirement is the one recorded, and the signature satisfies it.
  const shown = run("codesign", ["-d", "-r-", tmp]);
  const recorded = designatedRequirementOf(`${shown.stdout}\n${shown.stderr}`);
  if (recorded !== requirement) fail(`the designated requirement did not take (recorded: ${recorded ?? "none"})`);
  const satisfied = run("codesign", ["--verify", "--strict", `-R=${requirement}`, tmp]);
  if (satisfied.status !== 0) fail(`the signature does not satisfy ${requirement}: ${satisfied.stderr.trim()}`);
  const facts = signedFacts(run("codesign", ["-dv", tmp]).stderr);
  if (facts.teamId !== MOSS_TEAM_ID || facts.identifier !== DEV_DAEMON_IDENTIFIER || !facts.runtime) {
    fail(`the signature is not what the Keychain needs (team ${facts.teamId ?? "none"}, identifier ${facts.identifier ?? "none"}, hardened runtime ${facts.runtime}) — expected team ${MOSS_TEAM_ID}, ${DEV_DAEMON_IDENTIFIER}`);
  }
  // The macOS seal (`DYLD_*` names, seal-bun-doors.ts) holds only under the hardened runtime (checked above) and with
  // no allow-dyld-environment-variables entitlement.
  const ents = run("codesign", ["-d", "--entitlements", "-", "--xml", tmp]);
  if (`${ents.stdout}${ents.stderr}`.includes(DYLD_ENTITLEMENT)) fail(`the signed dev daemon carries ${DYLD_ENTITLEMENT}, which would open its seal`);
  // The 0.120.0 regression class: bun:ffi under the hardened runtime. Loads the libraries, reads no item.
  const probe = run(tmp, ["__keychain-ffi-probe"]);
  if (probe.status !== 0) fail(`the signed binary cannot run bun:ffi (__keychain-ffi-probe exit ${probe.status}): ${probe.stderr.trim().slice(0, 300)}`);
  c.log(`signed (team ${facts.teamId}, ${facts.identifier}) — ${probe.stdout.trim()}`);
}

/** Compiles `compile:core` (redirected to `build.tmp`, relative to `packages/cli`), seals it, signs it when asked, and renames it
 *  to `binary`: never over the running dev daemon's file in place. */
export function buildDevEngine(c: DevBuildContext, build: { command: string; tmp: string; sign: boolean }, binary: string): void {
  const cliDir = join(c.root, "packages", "cli");
  const tmp = join(cliDir, build.tmp);
  mkdirSync(dirname(binary), { recursive: true });
  try {
    c.log(`compiling (compile:core → ${binary})…`);
    const status = runScriptLine(build.command, cliDir);
    if (status !== 0 || !existsSync(tmp)) fail(`compile failed (exit ${status})`);
    // The same seal as a release (seal-bun-doors.ts), before the signature the dev Keychain items trust.
    try {
      sealFile(tmp);
    } catch (err) {
      fail((err as Error).message);
    }
    if (build.sign) signForKeychain(c, tmp);
    renameSync(tmp, binary);
    c.log(`${binary}${build.sign ? "" : " (unsigned)"}`);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** The plugin Bun the dev daemon runs plugin code on (scripts/dev-daemon.ts's header): `<dev home>/bin/moss-plugin-bun`, a copy of
 *  the Bun running this script, ad-hoc signed on macOS under its own identifier, its digest recorded beside it. Made again only when
 *  missing, made from another Bun, or swapped. */
export function stageDevPluginBun(c: Pick<DevBuildContext, "root" | "log">, home: string): void {
  const target = devPluginBunPath(home);
  const stampFile = `${target}.source-sha256`;
  const digestFile = `${target}.digest`;
  const source = realpathSync(process.execPath);
  const sourceHash = createHash("sha256").update(readFileSync(source)).digest("hex");
  const read = (path: string) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  };
  const exists = existsSync(target);
  if (!devPluginBunStale({ exists, stamp: read(stampFile), sourceHash, recordedDigest: read(digestFile), actualDigest: exists ? pluginBunDigest(target) : undefined })) return;
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.tmp-${process.pid}`;
  try {
    copyFileSync(source, tmp);
    chmodSync(tmp, 0o755);
    if (process.platform === "darwin") {
      const signed = run("codesign", devPluginBunSignArgs(tmp, join(c.root, PLUGIN_BUN_ENTITLEMENTS)));
      if (signed.status !== 0) fail(`codesign of the plugin Bun failed: ${signed.stderr.trim()}`);
      const facts = signedFacts(run("codesign", ["-dv", tmp]).stderr);
      if (facts.identifier !== DEV_PLUGIN_BUN_IDENTIFIER || !facts.runtime) fail(`the plugin Bun's signature is not ${DEV_PLUGIN_BUN_IDENTIFIER} with the hardened runtime`);
    }
    const ran = run(tmp, ["--version"]);
    if (ran.status !== 0) fail(`the plugin Bun doesn't run: ${ran.stderr.trim().slice(0, 300)}`);
    renameSync(tmp, target);
    const digest = pluginBunDigest(target);
    if (digest === undefined) fail(`the plugin Bun at ${target} has no digest to record (its signature doesn't verify)`);
    writeFileSync(digestFile, `${digest}\n`, { mode: 0o600 });
    writeFileSync(stampFile, `${sourceHash}\n`, { mode: 0o600 });
    c.log(`${target} (Bun ${ran.stdout.trim()}, ${digest}${process.platform === "darwin" ? `, ${DEV_PLUGIN_BUN_IDENTIFIER}` : ""})`);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Lane A's process holder beside the dev core (macOS), under its own `.dev` identifier; without its source a bot's commands fall
 *  back to process-group tracking, said in one line. */
export function stageHolder(c: DevBuildContext, dir: string, sign: boolean): void {
  if (hostTarget() !== "darwin-arm64") return;
  if (holderSource(c.root) === undefined) {
    c.log(`no ${HOLDER_FILE} (the installed agent runtime has no native/process-holder.c before SDK 0.0.70): a bot's commands fall back to process-group tracking`);
    return;
  }
  const holder = join(dir, HOLDER_FILE);
  buildHolder(c.root, holder);
  if (sign) {
    const r = run("codesign", ["--force", "--sign", c.identity().hash, "--identifier", BUNDLED_IDENTIFIERS[HOLDER_FILE].dev, "--options", "runtime", "--timestamp=none", holder]);
    if (r.status !== 0) fail(`codesign of ${holder} failed: ${r.stderr.trim()}`);
  }
  c.log(`beside it ${holder}${sign ? ` (${BUNDLED_IDENTIFIERS[HOLDER_FILE].dev})` : ""}`);
}

/** The screen helper's app beside the dev core (macOS): `MOSS Screen.app`, built with swift under the dev identifier and name, signed
 *  with the dev identity when the dev core is. Without swift it says so and goes on (screen control is then unavailable). */
export async function stageScreenApp(c: DevBuildContext, dir: string, sign: boolean): Promise<void> {
  if (hostTarget() !== "darwin-arm64") return;
  const app = join(dir, SCREEN_APP_FILE);
  c.log("building the screen helper's app (swift)…");
  const version = readFileSync(join(c.root, "VERSION"), "utf8").trim();
  const parts = await screenParts(c.root, { log: c.log }).catch((err: unknown) => {
    c.log(`${SCREEN_APP_FILE} is built without its parts (${(err as Error).message}): the plugins that work through them have no helper`);
    return [];
  });
  const built = buildScreenApp({ root: c.root, out: app, version, kind: "dev", parts });
  if (!built.ok) {
    c.log(`no ${SCREEN_APP_FILE} beside the dev core (${built.reason}): screen control is unavailable in the dev daemon`);
    return;
  }
  if (sign) {
    for (const args of [guideDevSignArgs(app, c.identity().hash), screenDevSignArgs(app, c.identity().hash)]) {
      const r = run("codesign", args.slice(1));
      if (r.status !== 0) fail(`codesign of ${app} failed: ${r.stderr.trim()}`);
    }
  }
  c.log(`beside it ${app}${sign ? ` (${SCREEN_IDENTIFIER.dev})` : ""}`);
}

/** Lane H's link sidecar beside the dev core: built with cargo (`build`) or the last build copied, signed (macOS) under its own `.dev`
 *  identifier, renamed into place. Without cargo, or with no build, it says so and goes on: the dev daemon then runs local-only. */
export function stageLinkSidecar(c: DevBuildContext, binary: string, sign: boolean, build: boolean): void {
  const plan = devLinkSidecarPlan({ repoRoot: c.root, binary, linkBuild: LINK_BUILD, linkOutput: LINK_OUTPUT });
  if (build) {
    const cargo = Bun.which("cargo") ?? (existsSync(join(homedir(), ".cargo", "bin", "cargo")) ? join(homedir(), ".cargo", "bin", "cargo") : null);
    if (cargo === null) {
      c.log("no cargo, so no moss-link beside the dev core: it runs local-only, without links to other devices");
      return;
    }
    c.log("building the link sidecar (moss-link)…");
    const built = run(cargo, plan.cargoArgs, { cwd: c.root });
    if (built.status !== 0 || !existsSync(plan.from)) fail(`the link sidecar didn't build (exit ${built.status}): ${built.stderr.trim().split("\n").slice(-3).join(" ")}`);
  } else if (!existsSync(plan.from)) {
    c.log(`no built moss-link at ${plan.from} (--no-build builds none), so ${existsSync(plan.to) ? `the one already beside the dev core stays` : "the dev core runs local-only, without links to other devices"}`);
    return;
  }
  // Beside the dev core, by a rename, so a running dev daemon's sidecar is never written in place.
  const tmp = `${plan.to}.tmp-${process.pid}`;
  copyFileSync(plan.from, tmp);
  chmodSync(tmp, 0o755);
  if (sign && plan.sign) {
    const r = run("codesign", ["--force", "--sign", c.identity().hash, "--identifier", DEV_LINK_IDENTIFIER, "--options", "runtime", "--timestamp=none", tmp]);
    if (r.status !== 0) {
      rmSync(tmp, { force: true });
      fail(`codesign of moss-link failed: ${r.stderr.trim()}`);
    }
  }
  renameSync(tmp, plan.to);
  c.log(`beside it ${plan.to}${sign && plan.sign ? ` (${DEV_LINK_IDENTIFIER})` : ""}`);
}

/** Signs a helper with the dev identity under its own identifier (`entitlements`: the file of those it may have), and checks that the signature took. */
function signDevHelper(c: Pick<DevBuildContext, "identity">, path: string, identifier: string, entitlements?: string): void {
  const signed = run("codesign", devHelperSignArgs(path, c.identity().hash, identifier, entitlements));
  if (signed.status !== 0) fail(`codesign of ${path} failed: ${signed.stderr.trim()}`);
  const facts = signedFacts(run("codesign", ["-dv", path]).stderr);
  if (facts.teamId !== MOSS_TEAM_ID || facts.identifier !== identifier || !facts.runtime) {
    fail(`the signature on ${path} is not ${identifier} by MOSS's team with the hardened runtime (team ${facts.teamId ?? "none"}, identifier ${facts.identifier ?? "none"}, hardened runtime ${facts.runtime}) — expected team ${MOSS_TEAM_ID}, ${identifier}`);
  }
}

/** The local model's engine beside the dev core, in a folder of its own: the file the release carries, staged by `root`'s own scripts (dev-local-model.ts), its
 *  download kept in `cacheDir`, its programs and libraries signed with the dev identity. Without a network it says so and goes on: the copy then has no local
 *  model. A file that isn't the pinned one stops the build. */
export function stageDevLocalEngine(c: DevBuildContext, binary: string, cacheDir: string, sign: (path: string, identifier: string) => void = (path, identifier) => signDevHelper(c, path, identifier)): void {
  const dir = localModelWithin(binary), fresh = `${dir}.new`;
  const without = (why: string): void => {
    rmSync(dir, { recursive: true, force: true });
    c.log(`the local model isn't in this copy: ${why}`);
  };
  const script = join(c.root, "scripts", "dev-local-model.ts");
  if (!existsSync(script)) return without("the commit is older than it");
  const r = run(process.execPath, [script, fresh, cacheDir], { cwd: c.root });
  const said = r.stdout.trim().split("\n").filter(Boolean);
  if (r.status === NOT_STAGED) return without(said.at(-1) ?? "it was left out");
  if (r.status !== 0) {
    rmSync(fresh, { recursive: true, force: true });
    fail(`the local model's engine: ${r.stderr.split("\n").find((l) => /error:/i.test(l))?.replace(/^\s*error:\s*/i, "") ?? `exit ${r.status}`}`);
  }
  for (const line of said) c.log(line);
  for (const rel of localModelNativeFiles(fresh)) sign(join(fresh, rel), `${LOCAL_MODEL_IDENTIFIER}.dev`);
  rmSync(dir, { recursive: true, force: true });
  renameSync(fresh, dir);
  c.log(`beside it ${dir} (${LOCAL_MODEL_IDENTIFIER}.dev)`);
}

/**
 * The bundled plugins, built from `root`'s plugins/ for this computer into the home's dev stage, WITH their staged folders: each
 * plugin's pinned fetches staged first (scripts/dev-plugin-stage.ts, from `cacheDir`'s checked downloads) and each helper app
 * built as a release builds it and signed here with the dev identity as a bundle under its manifest's identifier (before the
 * build measures it, so the manifest names the signed bytes), then handed to the build as `staged`. The build runs as a child
 * on `root`'s own core, so the checkout's builder builds its plugins.
 */
export async function buildDevPlugins(c: Pick<DevBuildContext, "root" | "log" | "identity">, home: string, cacheDir: string): Promise<DevStageResult> {
  const target = hostShipTarget();
  if (target === undefined) fail(`no release target builds for ${process.platform}-${process.arch}`);
  const fetched = await stageDevPluginFetches({
    sources: join(c.root, "plugins"), target, cacheDir, log: (l) => c.log(`plugins: ${l}`),
    signHelper: (app, identifier, entitlements) => {
      const keys = join(cacheDir, `${identifier}.entitlements`);
      if (entitlements.length > 0) { mkdirSync(cacheDir, { recursive: true }); writeFileSync(keys, entitlementsPlist(entitlements)); }
      signDevHelper(c, app, identifier, entitlements.length > 0 ? keys : undefined);
      c.log(`plugins: signed ${app} (${identifier})`);
    },
  });
  for (const line of fetched.notMade) c.log(`plugins: not made: ${line}`);
  const r = spawnSync(process.execPath, ["-e", devBundledBuildSource({ root: c.root, mossHome: home, staged: fetched.staged })], { cwd: c.root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.status !== 0) fail(`building the bundled plugins failed (exit ${r.status ?? r.signal}): ${(r.stderr ?? "").trim().split("\n").slice(-4).join(" | ").slice(0, 600)}`);
  c.log(`bundled plugins ${(r.stdout ?? "").trim()} (staged: ${Object.entries(fetched.staged).map(([id, f]) => `${id} ${f.map((x) => x.folder).join(", ")}`).join("; ") || "none"})`);
  return fetched;
}

/** The environment the dev daemon runs with: the plan's, without a test preload's Keychain override, with the runtime executables
 *  resolved here under bun (a compiled binary can't). */
export function devEngineEnv(root: string, base: NodeJS.ProcessEnv, planEnv: Record<string, string>, log: (line: string) => void): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ...planEnv };
  // A test preload's override has no business here (and a default home ignores it anyway).
  delete env.MOSS_KEYCHAIN_SERVICE;
  if (!env.MOSS_RUNTIME_EXECUTABLE) {
    // Resolved by `root`'s own core in a child, so the checkout built runs the runtime its own pin names.
    const r = spawnSync(process.execPath, ["-e", `const { resolvePlatformPackageWinter } = await import(${JSON.stringify(join(root, "packages", "core", "src", "runtime-sdk", "executable.ts"))}); console.log(resolvePlatformPackageWinter() ?? "");`], { cwd: root, encoding: "utf8" });
    if (r.status !== 0) log(`the runtime package: ${(r.stderr ?? "").trim().split("\n").slice(-1)[0] ?? ""}`);
    const moss = r.status === 0 && (r.stdout ?? "").trim() !== "" ? (r.stdout ?? "").trim() : undefined;
    if (moss !== undefined) env.MOSS_RUNTIME_EXECUTABLE = moss;
    else log("no `moss` runtime found (npm platform package) — code sessions will refuse until MOSS_RUNTIME_EXECUTABLE is set");
  }
  if (!env.MOSS_ANT_EXECUTABLE) {
    const ant = Bun.which("ant");
    if (ant !== null) env.MOSS_ANT_EXECUTABLE = ant;
  }
  return env;
}
