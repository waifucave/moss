// The two unpackaged Electron apps, MOSS Code Dev and MOSS Dev. Each has its own identity and user data.
// Both use the development engine's home and service, separate from the installed apps.
//
//   bun run dev:app                    build apps/desktop, then run it
//   bun run dev:moss                   build apps/moss and run it, starting the dev engine if needed
//   bun run dev:app --no-build         run the last build as it is
//   bun run dev:app --dry-run [...]    print what the other flags would do, and stop: nothing built or opened
//   bun run dev:app -- <electron args> pass the rest to Electron after the app's folder
//
// It sets both MOSS_HOME and MOSS_PROFILE=dev, since the two are independent; the dist home and every other
// install's are refused (`devDaemonHome`). It opens a window: run it on your own screen, never from an agent on a
// screen someone else is using (plan §8).
//
// macOS: the daemon takes an `app` hello only from a process signed as the profile's MOSS app (the caller check's
// peer-image check, packages/core/src/platform/peer-signature.ts), and Electron from npm is signed ad hoc. So the dev
// app runs a COPY, `dist/dev/app/MOSS Code Dev.app`: Electron.app with the bundle identifier com.waifucave.moss.code.dev,
// every nested framework and helper and then the app signed with the dev identity (the one dev:daemon uses: MOSS's
// team, `MOSS_DEV_SIGN_IDENTITY` to choose another) under the hardened runtime, with the packaged app's entitlements
// (no get-task-allow), checked against the daemon's requirement. It is made again when
// Electron's version or the identity changes.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appRequirement, MOSS_PROGRAM_IDENTIFIERS, MOSS_TEAM_ID } from "../packages/core/src/bundled-identities";
import { OPENING_ENTITLEMENTS } from "../packages/core/src/platform/peer-signature";
import { devDaemonHome, devOs, resolveDevSigningIdentity, type DevOs, type SigningIdentity } from "./dev-daemon-lib";
import { codesignDevArgs } from "./release/lib";
import { PROGRAM_IDENTIFIERS } from "../packages/protocol/src/index";
import { hostRequirement } from "../packages/core/src/host/world";
import { endpointAnswers, resolveEndpoint } from "../packages/core/src/platform/transport";
import { STRIPPED_ENV } from "./dev-copy-lib";

export interface DevAppPlan {
  program: DevAppProgram;
  os: DevOs;
  home: string;
  /** `bun run build` in the program's folder, unless `--no-build`. */
  build: boolean;
  /** What Electron is given: the app's folder (relative to the repo root), then the pass-through. */
  args: string[];
  env: { MOSS_HOME: string; MOSS_PROFILE: "dev" };
  dryRun: boolean;
}

const DEV_APP_FLAGS: readonly string[] = ["--no-build", "--dry-run"];

export function devAppPlan(input: { argv: readonly string[]; env: NodeJS.ProcessEnv; platform: NodeJS.Platform; userHome?: string }): DevAppPlan {
  const flags = new Set<string>();
  const program = input.argv[0] === "--moss" ? "moss" : "code";
  let i = program === "moss" ? 1 : 0;
  for (; i < input.argv.length && DEV_APP_FLAGS.includes(input.argv[i]!); i++) flags.add(input.argv[i]!);
  if (input.argv[i] === "--") i++;
  const passthrough = input.argv.slice(i);
  const home = devDaemonHome(input.env, input.userHome);
  if (program === "moss" && home !== devDaemonHome({}, input.userHome)) throw new Error("dev:moss uses ~/.moss-dev. Unset MOSS_HOME to start it.");
  return {
    program,
    os: devOs(input.platform),
    home,
    build: !flags.has("--no-build"),
    args: [program === "moss" ? "apps/moss" : "apps/desktop", ...passthrough],
    env: { MOSS_HOME: home, MOSS_PROFILE: "dev" },
    dryRun: flags.has("--dry-run"),
  };
}

export function describeDevAppPlan(plan: DevAppPlan, electron: string): string[] {
  const moss = plan.program === "moss", folder = plan.args[0]!;
  const { bundle } = devAppPaths(plan.program);
  const id = PROGRAM_IDENTIFIERS[plan.program].dev;
  return [
    `dev:${moss ? "moss" : "app"}: the plan on ${plan.os} (dry run: nothing is built or opened)`,
    `  home     ${plan.home}`,
    `  build    ${plan.build ? `(in ${folder}) bun run build` : `none (--no-build): ${folder}/out as it is`}`,
    ...(plan.os === "macos" ? [`  sign     ${bundle} (a copy of Electron.app as ${id}, signed with the dev identity of team ${MOSS_TEAM_ID}), unless it is already`] : []),
    ...(moss ? [`  engine   reuse the dev engine or run dev:daemon${plan.build ? "" : " --no-build"} (Keychain service com.waifucave.moss.core.dev)`] : []),
    `  run      ${plan.os === "macos" ? join(bundle, DEV_APP_EXECUTABLE) : electron} ${plan.args.join(" ")}`,
    `  as       ${DEV_APP_NAMES[plan.program]} (${id}), MOSS_HOME=${plan.env.MOSS_HOME} MOSS_PROFILE=${plan.env.MOSS_PROFILE}`,
  ];
}

/** macOS: the dev app's signed copy of Electron.app (relative to the repo root), and its executable inside it. */
export const DEV_APP_BUNDLE = join("dist", "dev", "app", "MOSS Code Dev.app");
export const DEV_APP_EXECUTABLE = join("Contents", "MacOS", "Electron");
/** What the copy was made from, beside it (never inside the bundle, which the signature seals). */
export const DEV_APP_STAMP = join("dist", "dev", "app", "signed.json");

/** The two window programs a dev copy of Electron.app is made for: MOSS Code (apps/desktop) and MOSS (apps/moss, the dev copy's). */
export type DevAppProgram = "code" | "moss";
/** Each program's dev name: its bundle's name and its user-data folder's, never the release app's. */
export const DEV_APP_NAMES: Readonly<Record<DevAppProgram, string>> = { code: "MOSS Code Dev", moss: "MOSS Dev" };
/** Where each program's signed copy and its stamp go (relative to the checkout); MOSS Code's are `DEV_APP_BUNDLE` and `DEV_APP_STAMP`. */
export function devAppPaths(program: DevAppProgram): { bundle: string; stamp: string } {
  return program === "code" ? { bundle: DEV_APP_BUNDLE, stamp: DEV_APP_STAMP } : { bundle: join("dist", "dev", "app", `${DEV_APP_NAMES[program]}.app`), stamp: join("dist", "dev", "app", `signed-${program}.json`) };
}

export interface DevAppSignInput {
  /** Electron.app from the electron package. */
  source: string;
  /** Where the signed copy goes (`DEV_APP_BUNDLE` under the repo root). */
  target: string;
  /** The names in Electron.app's `Contents/Frameworks` (its frameworks and helper apps). */
  nested: readonly string[];
  identityHash: string;
  teamId: string;
  entitlements: string;
  keychain?: string;
  /** The background host's dev helper (`MOSS Host Dev.app`, lane HS): made inside the copy by the packaging hook's own
   *  code (`apps/desktop/scripts/host-helper.mjs make-dev`), then signed inside out as `com.waifucave.moss.host.dev`
   *  and checked against the engine's requirement for it, before the app that seals it. */
  host?: { script: string; desktop: string };
  /** Which program the copy is (default MOSS Code): its identifier, its name, and the requirement it is checked against. */
  program?: DevAppProgram;
}

/** What macOS shows when it asks for the microphone: the packaged app's own words (apps/desktop/electron-builder.yml). */
export const MICROPHONE_USAGE = "Writes down what you say when you use the microphone button.";

/** The dev helper inside the dev app, and the names of what it holds (its frameworks, its renamed helpers). */
export const DEV_HOST_HELPER = "MOSS Host Dev";

/**
 * The commands that make the dev app's signed copy, in order: copy Electron.app, give it the dev app's identifier and
 * name, sign each nested framework and helper app (helpers with the app's entitlements, as a release does), then the
 * app itself as `com.waifucave.moss.code.dev` with the team's designated requirement, and check the result against the
 * daemon's own requirement for the dev app.
 */
export function devAppSignSteps(input: DevAppSignInput): string[][] {
  const program = input.program ?? "code";
  const identifier = MOSS_PROGRAM_IDENTIFIERS[program].dev;
  const name = DEV_APP_NAMES[program];
  const plist = join(input.target, "Contents", "Info.plist");
  const keychain = input.keychain === undefined ? [] : ["--keychain", input.keychain];
  const nested = [...input.nested].filter((n) => n.endsWith(".framework") || n.endsWith(".app"))
    .sort((a, b) => Number(a.endsWith(".app")) - Number(b.endsWith(".app")) || a.localeCompare(b));
  return [
    ["rm", "-rf", input.target],
    ["mkdir", "-p", dirname(input.target)],
    ["ditto", input.source, input.target],
    ["plutil", "-replace", "CFBundleIdentifier", "-string", identifier, plist],
    ["plutil", "-replace", "CFBundleName", "-string", name, plist],
    ["plutil", "-replace", "CFBundleDisplayName", "-string", name, plist],
    ["plutil", "-replace", "NSMicrophoneUsageDescription", "-string", MICROPHONE_USAGE, plist],
    looseLibraries(join(input.target, "Contents", "Frameworks"), input.identityHash, keychain),
    ...nested.map((n) => ["codesign", "--force", "--deep", "--sign", input.identityHash, "--options", "runtime", "--timestamp=none",
      ...(n.endsWith(".app") ? ["--entitlements", input.entitlements] : []), ...keychain, join(input.target, "Contents", "Frameworks", n)]),
    ...(input.host === undefined ? [] : devHostSteps(input, nested, keychain)),
    codesignDevArgs(input.target, input.identityHash, identifier, input.teamId, input.entitlements, input.keychain),
    ["codesign", "--verify", "--deep", "--strict", `-R=${appRequirement("dev", input.teamId, false, program)}`, input.target],
  ];
}

/**
 * Signs every loose library under a Frameworks folder (Electron Framework's `Libraries/libffmpeg.dylib` and its like) before
 * the frameworks that hold them: `codesign --deep` leaves a library in a folder of its own with Electron's ad hoc signature,
 * and the hardened runtime then refuses to load it into a process of the dev team ("different Team IDs").
 */
function looseLibraries(frameworks: string, identityHash: string, keychain: readonly string[]): string[] {
  return ["find", frameworks, "-name", "*.dylib", "-type", "f", "-exec", "codesign", "--force", "--sign", identityHash, "--options", "runtime",
    "--timestamp=none", ...keychain, "{}", "+"];
}

function devHostSteps(input: DevAppSignInput, nested: readonly string[], keychain: readonly string[]): string[][] {
  const helper = join(input.target, "Contents", "Frameworks", `${DEV_HOST_HELPER}.app`);
  const inside = nested.map((n) => (n.startsWith("Electron Helper") ? `${DEV_HOST_HELPER} Helper${n.slice("Electron Helper".length)}` : n));
  return [
    ["bun", input.host!.script, "make-dev", input.target, input.host!.desktop],
    looseLibraries(join(helper, "Contents", "Frameworks"), input.identityHash, keychain),
    ...inside.map((n) => ["codesign", "--force", "--deep", "--sign", input.identityHash, "--options", "runtime", "--timestamp=none",
      ...(n.endsWith(".app") ? ["--entitlements", input.entitlements] : []), ...keychain, join(helper, "Contents", "Frameworks", n)]),
    codesignDevArgs(helper, input.identityHash, PROGRAM_IDENTIFIERS.host.dev, input.teamId, input.entitlements, input.keychain),
    ["codesign", "--verify", "--deep", "--strict", `-R=${hostRequirement("dev", input.teamId)}`, helper],
  ];
}

/** Whether the signed copy must be made again: none yet, or made from another Electron or with another identity. */
export function devAppStale(stamp: string | null, want: { electron: string; identity: string; host?: number; version?: string; libs?: number; mic?: number }): boolean {
  if (stamp === null) return true;
  try {
    const got = JSON.parse(stamp) as { electron?: unknown; identity?: unknown; host?: unknown; version?: unknown; libs?: unknown; mic?: unknown };
    return got.electron !== want.electron || got.identity !== want.identity || got.host !== want.host || got.version !== want.version || got.libs !== want.libs || got.mic !== want.mic;
  } catch { return true; }
}

/** Electron's own install step fetches its binary (`install.js`, a postinstall); bun doesn't run postinstalls of
 *  dependencies it isn't told to trust, so after `bun install` the package is there with no binary. True when the
 *  binary is missing (no `path.txt` beside the package's index), so the caller runs `install.js` once. */
export function electronBinaryMissing(electronPackageDir: string): boolean {
  return !existsSync(join(electronPackageDir, "path.txt"));
}

/** The unpackaged bots app must never adopt an installed engine, token, user-data folder or service.
 *  The engine chooses its own dev Keychain service from the profile. */
export function devAppEnv(plan: DevAppPlan, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...base, ...plan.env } as NodeJS.ProcessEnv;
  delete env.MOSS_KEYCHAIN_SERVICE;
  delete env.ELECTRON_RUN_AS_NODE;
  if (plan.program === "moss") {
    for (const key of STRIPPED_ENV) delete env[key];
    delete env.MOSS_DEV_COPY;
    delete env.MOSS_DEV_COPY_MARK;
    env.MOSS_USER_DATA = join(plan.home, "moss-user-data");
  }
  return env;
}

/** The identity `dev:app` signs with (dev-daemon-lib.ts's `resolveDevSigningIdentity`, `MOSS_DEV_SIGN_IDENTITY` first). */
function devAppIdentity(): SigningIdentity {
  const run = (args: string[], input?: string) => spawnSync(args[0]!, args.slice(1), { encoding: "utf8", ...(input !== undefined ? { input } : {}) });
  return resolveDevSigningIdentity({
    identitiesOutput: run(["security", "find-identity", "-v", "-p", "codesigning"]).stdout ?? "",
    teamId: MOSS_TEAM_ID,
    override: process.env.MOSS_DEV_SIGN_IDENTITY,
    subjectOf: (name) => {
      const pem = run(["security", "find-certificate", "-c", name, "-p"]).stdout ?? "";
      if (pem === "") return undefined;
      const r = run(["openssl", "x509", "-noout", "-subject"], pem);
      return r.status === 0 ? r.stdout : undefined;
    },
  });
}

/**
 * macOS: the signed copy of Electron.app a dev app runs as (see the head of this file), made again only when its stamp says another
 * Electron, identity or layout; its executable. `program` picks MOSS Code (with the host's dev helper inside when `host`) or MOSS.
 * Throws when a step fails.
 */
export function ensureDevSignedApp(o: { root: string; electron: string; program: DevAppProgram; host: boolean; identity: SigningIdentity; log: (line: string) => void }): string {
  const source = dirname(dirname(dirname(o.electron)));
  if (!source.endsWith("Electron.app")) throw new Error(`Electron's binary isn't inside an Electron.app (${o.electron})`);
  const paths = devAppPaths(o.program);
  const target = join(o.root, paths.bundle);
  const stampPath = join(o.root, paths.stamp);
  const run = (args: string[]) => spawnSync(args[0]!, args.slice(1), { encoding: "utf8" });
  const version = (JSON.parse(readFileSync(join(dirname(dirname(source)), "package.json"), "utf8")) as { version: string }).version;
  // `host`: the layout's version with the background host's dev helper inside (lane HS); a copy made before it is made again. `version`: the release that
  // helper says it is; one of another release would be turned away by the engine as an older copy.
  // `libs`: the loose libraries are signed too; a copy made before that starts and ends at once, so it is made again.
  // `mic`: signed with the microphone entitlement and its usage line; a copy made before can't open the microphone, so it is made again.
  const want = { electron: version, identity: o.identity.hash, libs: 1, mic: 1, ...(o.host ? { host: 1, version: (JSON.parse(readFileSync(join(o.root, "apps", "desktop", "package.json"), "utf8")) as { version: string }).version } : {}) };
  const stamp = existsSync(stampPath) ? readFileSync(stampPath, "utf8") : null;
  const executable = join(target, DEV_APP_EXECUTABLE);
  if (!devAppStale(stamp, want) && existsSync(executable)
    && run(["codesign", "--verify", "--strict", `-R=${appRequirement("dev", MOSS_TEAM_ID, false, o.program)}`, target]).status === 0) return executable;
  o.log(`signing ${paths.bundle} (Electron ${version}) with ${o.identity.name}`);
  const steps = devAppSignSteps({
    source, target, nested: readdirSync(join(source, "Contents", "Frameworks")), identityHash: o.identity.hash, teamId: MOSS_TEAM_ID,
    entitlements: join(o.root, "packaging", "macos", "entitlements.mac.plist"), program: o.program,
    ...(o.host ? { host: { script: join(o.root, "apps", "desktop", "scripts", "host-helper.mjs"), desktop: join(o.root, "apps", "desktop") } } : {}),
    ...(process.env.MOSS_MAC_DEV_KEYCHAIN ? { keychain: process.env.MOSS_MAC_DEV_KEYCHAIN } : {}),
  });
  for (const step of steps) {
    // (The helper's own step runs on this Bun: a pinned one is not always the `bun` on the path.)
    const r = run(step[0] === "bun" ? [process.execPath, ...step.slice(1)] : step);
    if (r.status !== 0) throw new Error(`${step[0]} failed (exit ${r.status ?? r.signal}): ${(r.stderr ?? "").trim().slice(0, 400)}`);
  }
  // The daemon's check also wants the hardened runtime (every step signs with it) and none of the entitlements that
  // open it; the app's own entitlements have none, and this says so if that ever changes.
  const ents = run(["codesign", "-d", "--entitlements", "-", "--xml", target]);
  const opened = OPENING_ENTITLEMENTS.filter((e) => `${ents.stdout ?? ""}${ents.stderr ?? ""}`.includes(e));
  if (opened.length > 0) throw new Error(`the signed copy carries ${opened.join(", ")}, which the daemon's app check refuses`);
  writeFileSync(stampPath, `${JSON.stringify(want)}\n`);
  return executable;
}

/** Fetches Electron's binary for the app at `appDir` when the install left it out; its path (`electron`'s main export). */
export function electronFor(appDir: string, log: (line: string) => void): string {
  const dir = dirname(createRequire(join(appDir, "package.json")).resolve("electron/package.json"));
  if (electronBinaryMissing(dir)) {
    log("Electron's binary isn't installed (bun skips its postinstall); fetching it once");
    const r = spawnSync("node", [join(dir, "install.js")], { cwd: dir, stdio: "inherit" });
    if (r.status !== 0) throw new Error(`fetching Electron's binary failed (exit ${r.status ?? r.signal}); run node ${join(dir, "install.js")} to see why`);
  }
  return createRequire(join(appDir, "package.json"))("electron") as string;
}

async function main(): Promise<void> {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const plan = devAppPlan({ argv: process.argv.slice(2), env: process.env, platform: process.platform });
  const moss = plan.program === "moss";
  const log = (line: string) => console.log(`dev:${moss ? "moss" : "app"}: ${line}`);
  const appDir = join(root, plan.args[0]!);
  if (plan.dryRun) {
    // Not resolved here: the first `require("electron")` downloads its binary when the install has not.
    for (const line of describeDevAppPlan(plan, "electron")) console.log(line);
    return;
  }
  // `electron`'s main export is the path of its binary (downloaded on first use when the install did not).
  let electron: string;
  try {
    electron = electronFor(appDir, log);
  } catch (err) {
    throw new Error(`Electron is not installed (bun install at the repo root): ${(err as Error).message}`);
  }
  const env = devAppEnv(plan, process.env);
  if (plan.build) {
    const built = spawnSync(process.execPath, ["run", "build"], { cwd: appDir, stdio: "inherit", env });
    if (built.status !== 0) throw new Error(`the build failed (exit ${built.status ?? built.signal})`);
  }
  if (!existsSync(join(appDir, "out", "main", "index.js"))) throw new Error(`${plan.args[0]}/out/main/index.js does not exist — run without --no-build`);
  // macOS: the dev-signed copy, which the daemon's app check takes (the plain npm Electron is refused).
  let binary = electron;
  if (plan.os === "macos") {
    binary = ensureDevSignedApp({ root, electron, program: plan.program, host: !moss, identity: devAppIdentity(), log });
  }
  let engine: ChildProcess | undefined, app: ChildProcess | undefined;
  const stop = () => { if (app) app.kill(); else engine?.kill(); };
  const signals = process.platform === "win32" ? (["SIGINT", "SIGTERM"] as const) : (["SIGINT", "SIGTERM", "SIGHUP"] as const);
  try {
    if (moss) {
      mkdirSync(env.MOSS_USER_DATA!, { recursive: true, mode: 0o700 });
      const endpoint = resolveEndpoint(join(plan.home, "run")).path;
      if (!await endpointAnswers(endpoint)) {
        const { prepareDevDaemon } = await import("./dev-daemon");
        const prepared = await prepareDevDaemon(plan.build ? [] : ["--no-build"], env);
        // Another terminal may have started it during the build. Only stop a process we started.
        if (!await endpointAnswers(endpoint)) {
          log("starting the development engine");
          engine = spawn(prepared.binary, prepared.args, { cwd: root, stdio: "inherit", env: prepared.env });
          for (const sig of signals) process.once(sig, stop);
          let failed: Error | undefined;
          engine.once("error", (e) => { failed = e; });
          const until = Date.now() + 120_000;
          while (!await endpointAnswers(endpoint)) {
            if (failed) throw failed;
            if (engine.exitCode !== null || engine.signalCode !== null) throw new Error("the development engine stopped before opening its socket");
            if (Date.now() >= until) throw new Error("the development engine didn't open its socket in two minutes");
            await Bun.sleep(100);
          }
        }
      }
    }
    app = spawn(binary, plan.args, { cwd: root, stdio: "inherit", env });
    if (moss) log(`MOSS Dev started (pid ${app.pid})`);
    if (!engine) for (const sig of signals) process.once(sig, stop);
    process.exitCode = await new Promise<number>((resolve, reject) => {
      app!.once("error", reject);
      app!.once("close", (code, signal) => resolve(code ?? (signal !== null ? 1 : 0)));
    });
  } finally {
    for (const sig of signals) process.off(sig, stop);
    if (engine && engine.exitCode === null && engine.signalCode === null && !engine.killed) engine.kill();
  }
}

if (import.meta.main) await main().catch((err: Error) => {
  console.error(`dev:${process.argv[2] === "--moss" ? "moss" : "app"}: ${err.message}`);
  process.exitCode = 1;
});
