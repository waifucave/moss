// The feed guard: what a REAL build's app must not carry from the test twin's update path (scripts/try/run.sh's feed step).
// The seam (packages/app-release/src/test-feed.ts) is compiled out of a real build by the test-build define; this reads the
// built app itself and refuses it when anything of the seam reached it anyway:
//
//   * the seam's names and marker in the app's code (app.asar, the files that run: scripts/test-build.ts FEED_SEAM_STRINGS);
//   * a feed key other than the production one: the app's code must carry the release's key (packages/update-feed's
//     UPDATE_FEED_PUBLIC_KEY), and no key the caller names as a test key (the try's own, scripts/try/test-feed-key.ts) may be
//     anywhere in the app's code or its core;
//   * a local feed address: the feed the app is built with (resources/app-update.yml, the one electron-updater reads) must be
//     the release's GitHub feed and name no other server, no 127.0.0.1, localhost or [::1];
//   * the test twin's bundle ids (scripts/test-build.ts TEST_TWIN_IDENTIFIERS) in the app's code, its core, or as its own
//     bundle id (Info.plist, macOS).
//
// release/build.ts runs it on every build but the test twin, for both apps, and scripts/try/verify.sh on the try's real build
// (with the try's own public key named, MOSS_FEED_GUARD_REFUSE_KEYS). Read-only; it prints nothing of its own.
//
//   bun scripts/release/feed-guard.ts <app bundle or resources folder> [--program code|moss] [--refuse-key <base64>]...
// Exit 0 and one line `feed guard: clean` when nothing is found; exit 1 with each problem on its own line otherwise.
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { UPDATE_FEED_PUBLIC_KEY } from "../../packages/update-feed/src/key";
import { asarFiles, FEED_SEAM_STRINGS, TEST_TWIN_IDENTIFIERS } from "../test-build";
import { ENGINE_NAME } from "./lib";

/** The release's GitHub feed (apps/desktop/electron-builder.yml's and apps/moss's `publish`). */
export const RELEASE_FEED = { provider: "github", owner: "waifucave", repo: "moss" } as const;

/** A file's text, or undefined when it isn't there. */
export function readIfThere(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function contains(bytes: Uint8Array, text: string): boolean {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(Buffer.from(text, "utf8"));
}

/** What app-update.yml says that isn't the release's GitHub feed. */
export function feedConfigProblems(what: string, yml: string | undefined): string[] {
  if (yml === undefined) return [`${what} has no app-update.yml (the release's feed isn't baked in)`];
  const out: string[] = [];
  const fields = new Map<string, string>();
  for (const line of yml.split(/\r?\n/)) {
    const m = /^([A-Za-z]+):\s*(.*?)\s*$/.exec(line);
    if (m) fields.set(m[1]!, m[2]!.replace(/^(['"])(.*)\1$/, "$2"));
  }
  for (const [k, v] of Object.entries(RELEASE_FEED)) if (fields.get(k) !== v) out.push(`${what}'s app-update.yml has ${k} ${fields.get(k) ?? "(none)"}, not the release's ${v}`);
  if (fields.has("url")) out.push(`${what}'s app-update.yml names a feed address (url: ${fields.get("url")}): a real build reads the release's GitHub feed only`);
  if (/127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0/i.test(yml)) out.push(`${what}'s app-update.yml names a local address: a real build has no local feed`);
  return out;
}

export interface FeedGuardInput {
  /** What the problems call the app ("the built app", "MOSS Code.app"). */
  label: string;
  /** Its app.asar's bytes. */
  asar: Uint8Array;
  /** Its moss-core's bytes. */
  core: Uint8Array;
  /** resources/app-update.yml's text (undefined when there is none). */
  appUpdateYml: string | undefined;
  /** Contents/Info.plist's text on macOS (undefined elsewhere). */
  infoPlist?: string | undefined;
  /** Which app: MOSS Code's real id is `com.waifucave.moss.code`, MOSS's `com.waifucave.moss`. */
  program: "code" | "moss";
  /** Keys that must be nowhere in the app (the try's own test key). */
  refusedKeys?: readonly string[];
  /** The release's key (packages/update-feed); a test passes its own. Null: the release has none yet, so nothing is required. */
  productionKey?: string | null;
}

/** The guard over one real build's app: an empty list when it is clean. */
export function feedGuardProblems(o: FeedGuardInput): string[] {
  const out: string[] = [];
  const files = asarFiles(o.asar);
  const code = [...files].filter(([path]) => !path.endsWith(".map"));
  const inCode = (t: string) => code.some(([, b]) => contains(b, t));
  for (const t of FEED_SEAM_STRINGS) if (inCode(t)) out.push(`${o.label}'s code carries the test feed seam (${t}): a real build's must be compiled out`);
  const production = o.productionKey === undefined ? UPDATE_FEED_PUBLIC_KEY : o.productionKey;
  if (production !== null) {
    const main = files.get("out/main/index.js");
    if (main === undefined) out.push(`${o.label} has no out/main/index.js to read the feed key in`);
    else if (!contains(main, production)) out.push(`${o.label}'s main process doesn't carry the release's feed key: its updater would check the feed with another key, or none`);
  }
  for (const k of o.refusedKeys ?? []) {
    if (k === "") continue;
    if (k === production) { out.push("the key named as a test key is the release's own"); continue; }
    if (contains(o.asar, k)) out.push(`${o.label}'s app.asar carries a test feed key: a real build carries the release's key alone`);
    if (contains(o.core, k)) out.push(`${o.label}'s engine carries a test feed key`);
  }
  out.push(...feedConfigProblems(o.label, o.appUpdateYml));
  for (const id of Object.values(TEST_TWIN_IDENTIFIERS)) {
    if (contains(o.asar, id)) out.push(`${o.label}'s app.asar carries the test twin's bundle id ${id}`);
    if (contains(o.core, id)) out.push(`${o.label}'s engine carries the test twin's bundle id ${id}`);
  }
  if (o.infoPlist !== undefined) {
    const id = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(o.infoPlist)?.[1];
    const want = o.program === "moss" ? "com.waifucave.moss" : "com.waifucave.moss.code";
    if (id !== want) out.push(`${o.label}'s bundle id is ${id ?? "(none)"}, not ${want}`);
  }
  return out;
}

/** The guard over an app bundle (macOS) or a resources folder (`resources`, Windows and Linux) on disk. */
export function feedGuardOnDisk(path: string, program: "code" | "moss", refusedKeys: readonly string[] = []): string[] {
  const bundle = path.endsWith(".app");
  const resources = bundle ? join(path, "Contents", "Resources") : path;
  const asarPath = join(resources, "app.asar");
  const core = [ENGINE_NAME, `${ENGINE_NAME}.exe`].map((f) => join(resources, "daemon", f)).find((f) => existsSync(f));
  if (!existsSync(asarPath) || core === undefined) return [`${basename(path)} has no app.asar or no engine (daemon/${ENGINE_NAME}) to read`];
  return feedGuardProblems({
    label: basename(path), program, refusedKeys,
    asar: new Uint8Array(readFileSync(asarPath)), core: new Uint8Array(readFileSync(core)),
    appUpdateYml: readIfThere(join(resources, "app-update.yml")),
    ...(bundle ? { infoPlist: readIfThere(join(path, "Contents", "Info.plist")) } : {}),
  });
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const path = argv[0];
  if (path === undefined || path.startsWith("--")) { console.error("usage: feed-guard.ts <app bundle or resources folder> [--program code|moss] [--refuse-key <base64>]..."); process.exit(2); }
  const program = argv[argv.indexOf("--program") + 1] === "moss" && argv.includes("--program") ? "moss" : "code";
  const keys = argv.flatMap((a, i) => (a === "--refuse-key" && argv[i + 1] !== undefined ? [argv[i + 1]!] : []));
  for (const k of (process.env.MOSS_FEED_GUARD_REFUSE_KEYS ?? "").split(",")) if (k.trim() !== "") keys.push(k.trim());
  const problems = feedGuardOnDisk(path, program, keys);
  for (const p of problems) console.log(`feed guard: ${p}`);
  if (problems.length === 0) console.log("feed guard: clean");
  process.exit(problems.length === 0 ? 0 : 1);
}
