// The pure halves of `bun run dev:copy` (scripts/dev-copy.ts, which says what the command does), unit-tested in dev-copy.test.ts.
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DEV_COPY_ENV, DEV_COPY_MARK_ENV } from "../packages/app-release/src/dev-copy";
import { DEV_COPY_HOST_ENV } from "../packages/core/src/dev-copy";
import { sameProcessStart } from "../packages/core/src/platform/process-start";
import { devDaemonHome } from "./dev-daemon-lib";

/** The one condition the command runs on (the controller's ruling, 12-18): it is started by the controller, who sets this. */
export const DEV_COPY_GATE_ENV = "MOSS_DEV_COPY_BY_CONTROLLER";

/** Why the command won't run in this environment, or undefined. */
export function devCopyRefusal(env: Record<string, string | undefined>): string | undefined {
  const v = env[DEV_COPY_GATE_ENV];
  return v === undefined || v === "" ? `dev:copy: refused: only the controller runs the dev copy (${DEV_COPY_GATE_ENV} isn't set)` : undefined;
}

export interface DevCopyArgs {
  ref: string;
  dryRun: boolean;
}

export const DEV_COPY_USAGE = "usage: bun run dev:copy [--dry-run] <ref>   (a pushed branch, origin/<branch>, or a commit)";

export function parseDevCopyArgs(argv: readonly string[]): DevCopyArgs {
  const dryRun = argv.includes("--dry-run");
  const rest = argv.filter((a) => a !== "--dry-run" && a !== "--");
  if (rest.length !== 1 || rest[0]!.startsWith("-")) throw new Error(DEV_COPY_USAGE);
  return { ref: rest[0]!, dryRun };
}

/** What a ref names: a commit (hex, 7 to 40), or a pushed branch, built from `origin/<branch>` so only what was pushed is built. */
export function refPlan(ref: string): { rev: string; branch?: string } {
  if (/^[0-9a-f]{7,40}$/i.test(ref)) return { rev: ref };
  const branch = ref.startsWith("origin/") ? ref.slice("origin/".length) : ref;
  if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes("..")) throw new Error(`not a branch name: ${ref}`);
  return { rev: `origin/${branch}`, branch };
}

/** The window mark: "lane/x · abc1234" for a branch, "abc1234" for a commit. */
export function devCopyMark(sha: string, branch?: string): string {
  const short = sha.slice(0, 7);
  return branch !== undefined ? `${branch} · ${short}` : short;
}

export interface DevCopyLayout {
  /** The main checkout (where `git worktree add` runs, once). */
  mainCheckout: string;
  /** The dev copy's own build worktree: `dev-copy` beside the main checkout. */
  buildTree: string;
  /** The dev profile's home: `~/.moss-dev` (a dry run may name a throwaway one through MOSS_HOME). */
  home: string;
  stamps: string;
  pids: string;
  logs: string;
}

/**
 * Where everything goes. `commonDir` is the repository's common git folder (`git rev-parse --git-common-dir`, absolute): the main
 * checkout is its parent, and the build worktree its sibling `dev-copy`. A real run takes only the dev profile's own home,
 * `~/.moss-dev` (its Keychain service and launch label are the dev profile's there alone); a dry run may name a throwaway one.
 */
export function devCopyLayout(o: { commonDir: string; env: Record<string, string | undefined>; userHome?: string; dryRun: boolean }): DevCopyLayout {
  const userHome = o.userHome ?? homedir();
  const mainCheckout = dirname(resolve(o.commonDir));
  const fixed = join(userHome, ".moss-dev");
  const asked = o.env.MOSS_HOME;
  if (!o.dryRun && asked !== undefined && asked !== "" && resolve(asked) !== fixed) throw new Error(`dev:copy runs on the dev profile's home, ${fixed}, only (MOSS_HOME names ${asked})`);
  const home = o.dryRun ? devDaemonHome(o.env as NodeJS.ProcessEnv, userHome) : devDaemonHome({ MOSS_HOME: fixed }, userHome);
  return {
    mainCheckout,
    buildTree: join(dirname(mainCheckout), "dev-copy"),
    home,
    stamps: join(home, "dev-copy", "stamps.json"),
    pids: join(home, "run", "dev-copy.pids"),
    logs: join(home, "logs"),
  };
}

/** The steps the command rebuilds only when their inputs changed. */
export const DEV_COPY_STEPS = ["install", "engine", "link", "screen", "model engine", "plugins", "desktop", "moss"] as const;
export type DevCopyStep = (typeof DEV_COPY_STEPS)[number];

/** Each step's inputs in the commit: the paths whose git object ids (a folder's tree, a file's blob) key it. */
export const STEP_INPUTS: Readonly<Record<DevCopyStep, readonly string[]>> = {
  install: ["bun.lock", "package.json"],
  // The build steps themselves too: a change to one of them alone rebuilds the engine.
  engine: ["packages", "bun.lock", ".bun-version", "VERSION", "scripts/seal-bun-doors.ts", "scripts/moss-core.entitlements", "scripts/bundled-binaries.ts", "scripts/build-daemon.ts", "scripts/dev-engine.ts", "scripts/dev-daemon-lib.ts", "scripts/dev-copy-lib.ts", "scripts/bun-pin.ts"],
  link: ["native/link", "scripts/build-packages.ts", "scripts/dev-engine.ts", "scripts/dev-daemon-lib.ts"],
  screen: ["native/screen", "VERSION", "scripts/bundled-binaries.ts", "scripts/dev-engine.ts", "scripts/screen-parts.ts", "plugins/moss/plugins/opensky/moss.build.json"],
  // The engine that runs the local model; bun.lock names the agent SDK, which pins it.
  "model engine": ["bun.lock", "packages/core/src/local-model", "packaging/local-model", "scripts/local-model.ts", "scripts/dev-local-model.ts", "scripts/dev-engine.ts"],
  plugins: ["plugins", "packages", "bun.lock", "scripts/dev-engine.ts", "scripts/dev-plugin-stage.ts", "scripts/release/plugin-staging.ts"],
  // The apps' builds also read the bundled plugins' styles, the native input helpers and the build marks (apps/*/scripts/build.ts).
  desktop: ["apps/desktop", "packages", "bun.lock", "plugins", "native/input", "scripts/test-build.ts"],
  moss: ["apps/moss", "packages", "bun.lock", "plugins", "native/input", "scripts/test-build.ts"],
};

/** A step's key: the SHA-256 of its inputs' ids and anything else it depends on (the signing identity, the Bun), in a stable order. */
export function stepKey(parts: Readonly<Record<string, string>>): string {
  const entries = Object.entries(parts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

export interface Stamps {
  version: 1;
  steps: Partial<Record<DevCopyStep, string>>;
}

export function parseStamps(text: string | undefined): Stamps {
  try {
    const s = JSON.parse(text ?? "") as { version?: unknown; steps?: unknown };
    if (s.version === 1 && typeof s.steps === "object" && s.steps !== null) {
      const steps: Stamps["steps"] = {};
      for (const k of DEV_COPY_STEPS) {
        const v = (s.steps as Record<string, unknown>)[k];
        if (typeof v === "string") steps[k] = v;
      }
      return { version: 1, steps };
    }
  } catch { /* none, or not ours: every step runs */ }
  return { version: 1, steps: {} };
}

/** Whether a step runs: its key changed since its last good run, or what it makes isn't there. */
export function stepRuns(stamps: Stamps, step: DevCopyStep, key: string, outputPresent: boolean): boolean {
  return !outputPresent || stamps.steps[step] !== key;
}

/** A process the command started, as it recorded it: its pid, its executable, and its start time as `ps -o lstart=` said it. */
export interface PidRecord {
  name: string;
  pid: number;
  exe: string;
  started: string;
}

export function parsePidRecords(text: string | undefined): PidRecord[] {
  try {
    const list = JSON.parse(text ?? "") as unknown;
    if (!Array.isArray(list)) return [];
    return list.filter((r): r is PidRecord => typeof r === "object" && r !== null && typeof r.name === "string" && Number.isInteger(r.pid) && r.pid > 1
      && typeof r.exe === "string" && r.exe.startsWith("/") && typeof r.started === "string" && r.started.trim() !== "");
  } catch {
    return [];
  }
}

/** What `ps` says of a pid now: its start time (`lstart`) and its command line, or nothing when no such process runs. */
export interface PsFacts {
  started?: string;
  command?: string;
}

/**
 * The recorded processes still running as the program the command started: the same start time (in whichever region's order it was written) and a command line that runs the
 * recorded executable. Only these are signalled; a pid now held by another program (reused) or gone is left alone. Never by name.
 */
export function pidsToStop(records: readonly PidRecord[], ps: (pid: number) => PsFacts): { stop: PidRecord[]; leave: { record: PidRecord; why: string }[] } {
  const stop: PidRecord[] = [];
  const leave: { record: PidRecord; why: string }[] = [];
  for (const r of records) {
    const now = ps(r.pid);
    if (now.started === undefined || now.command === undefined) leave.push({ record: r, why: "no longer running" });
    else if (!sameProcessStart(now.started, r.started)) leave.push({ record: r, why: "its pid now belongs to another process (another start time)" });
    else if (now.command !== r.exe && !now.command.startsWith(`${r.exe} `)) leave.push({ record: r, why: "its pid now runs another program" });
    else stop.push(r);
  }
  return { stop, leave };
}

/** Variables an app or the engine of the dev copy must not inherit: each would start an engine or a host through another door, put
 *  user data or a token elsewhere, or point the Keychain at another service. */
export const STRIPPED_ENV = ["MOSS_DAEMON_BIN", "MOSS_HOST_COMMAND", "MOSS_USER_DATA", "MOSS_APP_TOKEN", "MOSS_KEYCHAIN_SERVICE", "MOSS_TEST_KEYCHAIN", "ELECTRON_RUN_AS_NODE", DEV_COPY_GATE_ENV, DEV_COPY_HOST_ENV] as const;

/** The dev copy's background host: its helper's program, inside the signed MOSS Code Dev.app of the build tree (scripts/dev-app.ts, `host: true`). */
export function devCopyHostExe(codeApp: string): string {
  return join(codeApp, "Contents", "Frameworks", "MOSS Host Dev.app", "Contents", "MacOS", "MOSS Host Dev");
}

/** The dev copy's host still running, to end with it: the pid it wrote in the dev home's lock (`run/host.lock`), only while that process runs the very
 *  helper this command made. The installed MOSS's host is another program under another home, so never one of these. */
export function devCopyHostToStop(lock: string | undefined, exe: string, ps: (pid: number) => PsFacts): PidRecord | undefined {
  const pid = Number((lock ?? "").trim().split(/\s+/)[0]);
  if (!Number.isInteger(pid) || pid <= 1) return undefined;
  const now = ps(pid);
  if (now.started === undefined || now.command === undefined || (now.command !== exe && !now.command.startsWith(`${exe} `))) return undefined;
  return { name: "MOSS Host Dev", pid, exe, started: now.started };
}

/** The commands that sign the apps' own add-ons with the dev identity. */
export function devNativeSignSteps(files: readonly string[], identityHash: string): string[][] {
  return files.map((f) => ["codesign", "--force", "--sign", identityHash, "--options", "runtime", "--timestamp=none", f]);
}

/** The engine's environment: the caller's, less `STRIPPED_ENV`, on the dev home and profile, as the dev copy, with the mark it says in
 *  Settings and (`hostApp`) the app whose helper it starts as its background host. */
export function devCopyEngineEnv(base: Record<string, string | undefined>, home: string, mark: string, hostApp?: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base };
  for (const k of STRIPPED_ENV) delete env[k];
  return { ...env, MOSS_HOME: home, MOSS_PROFILE: "dev", [DEV_COPY_ENV]: "1", [DEV_COPY_MARK_ENV]: mark, ...(hostApp !== undefined ? { [DEV_COPY_HOST_ENV]: hostApp } : {}) };
}

/** An app's environment: the same (its mark is the window's). No `MOSS_DAEMON_BIN`: an app that has no engine to start registers no
 *  login item and starts none through the OS (`locateDaemonBinary`); the command starts the engine itself. */
export function devCopyAppEnv(base: Record<string, string | undefined>, home: string, mark: string): Record<string, string | undefined> {
  return devCopyEngineEnv(base, home, mark);
}

/** The one line the command stops with when the dev Keychain items still belong to bun: the transition is the owner's to run. */
export const TRANSITION_LINE = "dev:copy: stopped: the dev Keychain items still belong to bun; run `bun run dev:daemon --transition` once yourself, then dev:copy again";

/** Whether to stop for the transition: macOS, the default dev home, an unlocked keychain, and items bun created there. The keychain
 *  checks are asked only when the others hold. */
export function transitionNeeded(o: { macos: boolean; defaultHome: boolean; unlocked: () => boolean; bunOwnsItems: () => boolean }): boolean {
  return o.macos && o.defaultHome && o.unlocked() && o.bunOwnsItems();
}

/** What the dev copy leaves out, said in every run's output. */
export const LEFT_OUT: readonly string[] = [
  "no message pill while the installed MOSS runs (its own is there); alone the dev copy has its own",
  "no login item: the command never runs autostart, and neither the apps nor the background host get an engine binary to register one with",
  "no update check (an unpackaged app never checks) and no engine self-update (no install record)",
  "no browser native host is registered",
  "no global shortcut or URL handler is registered; the four-finger tap is its own only while the installed MOSS doesn't run",
  "the link is on with the dev home's own key, unpaired until you pair it",
];

/** Said when the commit predates the dev copy (no packages/core/src/dev-copy.ts in it): its apps carry no mark and draw their own parts on the screen. */
export const OLDER_COMMIT_LINE = "this commit predates the dev copy: its windows carry no commit mark and MOSS Code Dev draws its own message pill (it may sit beside the installed app's)";

/** The first line: the identity the command signs with, by name and hash as `security find-identity` prints it. */
export function identityLine(identity: { name: string; hash: string } | undefined): string {
  return identity === undefined ? "dev:copy: signing identity: not looked up (dry run)" : `dev:copy: signing with ${identity.name} (${identity.hash})`;
}

/** The dry run's plan. */
export function describeDevCopyPlan(o: { args: DevCopyArgs; layout: DevCopyLayout; ref: { rev: string; branch?: string } }): string[] {
  return [
    `dev:copy: the plan (dry run: nothing is fetched, built, signed, stopped or started)`,
    `  ref      ${o.args.ref} → ${o.ref.rev}${o.ref.branch !== undefined ? ` (branch ${o.ref.branch})` : ""}, after git fetch origin`,
    `  tree     ${o.layout.buildTree} (its own worktree, detached at the commit; made once from ${o.layout.mainCheckout})`,
    `  home     ${o.layout.home} (MOSS_PROFILE=dev, Keychain service com.waifucave.moss.core.dev)`,
    `  stop     the previous dev copy, by the pids in ${o.layout.pids} that still run what it started`,
    `  build    only what changed since ${o.layout.stamps}: ${DEV_COPY_STEPS.join(", ")}; the plugins with their pinned fetches`,
    `  sign     the engine, its sidecars, MOSS Code Dev.app (with its background host, MOSS Host Dev.app) and MOSS Dev.app with the dev identity`,
    `  start    the engine (daemon run, logs in ${o.layout.logs}), which starts the background host, then MOSS Dev and MOSS Code Dev; the host goes when both are quit`,
    ...LEFT_OUT.map((l) => `  ${l}`),
  ];
}

export function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

export function humanSize(kib: number): string {
  return kib >= 1024 * 1024 ? `${(kib / 1024 / 1024).toFixed(1)} GiB` : `${(kib / 1024).toFixed(0)} MiB`;
}
