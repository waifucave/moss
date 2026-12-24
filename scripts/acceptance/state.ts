// The state one acceptance run leaves for the next (`--keep-state <dir>` → `--upgrade-from <dir>`): the home, the
// user's home and the throwaway keychain FILE the first run made, at fixed places under the dir, and state.json with
// what the second run needs to find them again (the keychain service its items are under, the dummy key, the
// conversation, the plugin and the setting the first run left). The second run starts on the same paths, so nothing
// that names a path in the home moves. The dir holds no real key: the only key is the run's random dummy, for the fake
// provider, and state.json is the run's own (0600).
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { OLD_INSTALL_HOME_DIR, OLD_INSTALL_LOGIN_LABEL } from "../../packages/core/src/other-installs";
import { KEEP_STEPS, UPGRADE_KEPT_STEPS as UPGRADE_KEPT_NAMES } from "./upgrade-kept-step";

export const STATE_FILE = "state.json";

export interface KeptState {
  v: 1;
  /** The tree (commit) or app that made the state, for the tables. */
  made: string;
  target: "source" | "packaged";
  /** The keychain service the run's items are under (`MOSS_KEYCHAIN_SERVICE`). */
  service: string;
  /** The run's dummy model key (for the fake provider; never a real key). */
  key: string;
  /** The bot's main conversation the run talked in. */
  session?: string;
  /** The plugin the run installed from a folder and approved. */
  pluginId?: string;
  /** `notifications.needsYou` as the run left it (its Settings step flips it, and records what it set). */
  needsYou?: boolean;
  /** Why there is no `needsYou`: the old build's own Settings step didn't pass (its status and detail). Absent with
   *  no `needsYou`, the record is missing on the harness's side, and the upgrade step fails. */
  needsYouMissing?: string;
  /** Whether the run's app kept its answer key in the run's file (`MOSS_TEST_ANSWER_KEY`; a build before it keeps
   *  it in memory only): an upgrade's app then registers the same key, and its cards are pressed for real. */
  answerKeyKept?: boolean;
  /** The "Always allow" the run gave on its plugin tool call's card (the Echo call): the tool it named. The upgrade
   *  asks the same call again and says what the user sees (no card, a card again, or an error). */
  always?: { tool: string };
  /** Why there is no `always`: the run's Echo call raised no card, or its card offered no "Always allow". */
  alwaysMissing?: string;
  /** The note the default bot wrote into its memory (upgrade-kept-step.ts): the bot, the file's name in its memory
   *  folder, and the exact text. */
  memory?: { bot: string; file: string; text: string };
  /** The routine the run left on a schedule: its id, bot, name, its schedule's summary as routine.list read it, and the
   *  tag its instructions carry (only its own side thread's turn can make the fake answer with it). */
  routine?: { id: string; bot: string; name: string; schedule: string; tag: string };
  /** The second engine the run paired with (the old build's own engine, on its own home under the state dir): how to
   *  start it again (its daemon script and the tree it is in), each engine's loopback link port, and the file on its disk
   *  the bot read through the link, with its text. */
  peer?: { user: string; home: string; daemon: string; cwd: string; alphaPort: string; betaPort: string; file: string; text: string; self?: string;
    /** The link program the old build's engines ran on: the peer, still on the old build, runs on it again. */ link?: string };
  /** The person's own chat in MOSS Code, and the tag its reply carries. */
  chat?: { id: string; tag: string };
  /** The tools OpenSky's server listed on the old build. */
  opensky?: string[];
  /** Why the run left no memory note, routine or pairing (the old half's row's own words). */
  memoryMissing?: string;
  routineMissing?: string;
  peerMissing?: string;
  chatMissing?: string;
  openskyMissing?: string;
}

/** Where the kept things live under the state dir. A state the old install's own run left (the build before the
 *  rename: its home is the old install's folder in the user home, `oldHome`) is the one-time copy's upgrade: this
 *  build's home is a fresh `.moss` beside it, and the old run's keychain file is never this build's (its keys don't
 *  come over). */
export function statePaths(dir: string): { home: string; user: string; keychain: string; oldHome?: string } {
  // The MOSS home inside the user home (`<user>/.moss`), as on the owner's Mac; a state dir an older harness made
  // keeps its sibling `home` (the upgrade pair's old half may be an older tree's run).
  const user = join(dir, "user");
  const sibling = join(dir, "home");
  const old = join(user, OLD_INSTALL_HOME_DIR);
  if (existsSync(old) && !existsSync(sibling)) return { home: join(user, ".moss"), user, keychain: join(dir, "kc", "acceptance.keychain-db"), oldHome: old };
  const home = existsSync(sibling) && !existsSync(join(user, ".moss")) ? sibling : join(user, ".moss");
  return { home, user, keychain: join(dir, "kc", "acceptance.keychain-db") };
}

/** The old install's run's keychain service prefix (its test services were named after its engine's label). */
export const OLD_TEST_SERVICE_PREFIX = `${OLD_INSTALL_LOGIN_LABEL}.test.`;

/** Every entry of a folder with its kind, mode and content (a link: its text), as one hash: the old home's, before and
 *  after the copy's upgrade run, equal when it is byte for byte as it was. */
export function treeDigest(root: string): { hash: string; files: number } {
  const h = createHash("sha256");
  let files = 0;
  const walk = (rel: string) => {
    for (const name of readdirSync(rel === "" ? root : join(root, rel)).sort()) {
      const r = rel === "" ? name : `${rel}/${name}`;
      const st = lstatSync(join(root, r));
      h.update(`${r}\0${st.mode}\0`);
      if (st.isSymbolicLink()) h.update(`link:${readlinkSync(join(root, r))}\0`);
      else if (st.isDirectory()) walk(r);
      else if (st.isFile()) { files++; h.update(`file:${st.size}\0`); h.update(readFileSync(join(root, r))); }
    }
  };
  walk("");
  return { hash: h.digest("hex"), files };
}

/** The test app's kept answer key (`MOSS_TEST_ANSWER_KEY`): a file beside the run's throwaway keychain file. */
export function answerKeyFileFor(keychain: string): string {
  return join(dirname(keychain), "answer-key");
}

/** The daemon's socket must fit a Unix socket path (104 bytes on macOS, with its NUL). */
export const SOCKET_PATH_MAX = 103;
export function socketPathProblem(home: string): string | undefined {
  const sock = join(home, "run", "core.sock");
  const len = Buffer.byteLength(sock);
  return len > SOCKET_PATH_MAX ? `the daemon's socket ${sock} would be ${len} bytes, more than a Unix socket path takes (${SOCKET_PATH_MAX}): use a shorter state dir (the wrapper makes one under the temp folder)` : undefined;
}

/** A dir `--keep-state` may fill: absent or empty. */
export function keepStateProblem(dir: string): string | undefined {
  if (!existsSync(dir)) return undefined;
  return readdirSync(dir).length > 0 ? `${dir} isn't empty: --keep-state fills a new or empty dir` : undefined;
}

export function writeState(dir: string, s: KeptState): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, STATE_FILE), `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
  chmodSync(join(dir, STATE_FILE), 0o600);
}

/** The state a `--keep-state` run left, checked; throws with what is wrong. */
export function readState(dir: string): KeptState {
  const file = join(dir, STATE_FILE);
  if (!existsSync(file)) throw new Error(`${file} isn't there: --upgrade-from takes a dir a --keep-state run left`);
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, "utf8")); } catch (err) { throw new Error(`${file} isn't JSON (${err instanceof Error ? err.message : String(err)})`); }
  const s = raw as Partial<KeptState> | null;
  if (s === null || typeof s !== "object" || s.v !== 1) throw new Error(`${file} isn't a v1 state file`);
  if (s.target !== "source" && s.target !== "packaged") throw new Error(`${file} names no target`);
  if (typeof s.service !== "string" || !(/^com\.waifucave\.moss\.core\.test\./.test(s.service) || s.service.startsWith(OLD_TEST_SERVICE_PREFIX))) throw new Error(`${file}'s keychain service isn't a test service`);
  if (typeof s.key !== "string" || !s.key.startsWith("sk-ant-acceptance-dummy-")) throw new Error(`${file}'s key isn't the run's dummy`);
  if (typeof s.made !== "string") throw new Error(`${file} doesn't say what made it`);
  for (const k of ["session", "pluginId"] as const) if (s[k] !== undefined && typeof s[k] !== "string") throw new Error(`${file}'s ${k} isn't a string`);
  if (s.needsYou !== undefined && typeof s.needsYou !== "boolean") throw new Error(`${file}'s needsYou isn't a boolean`);
  if (s.needsYouMissing !== undefined && typeof s.needsYouMissing !== "string") throw new Error(`${file}'s needsYouMissing isn't a string`);
  if (s.answerKeyKept !== undefined && typeof s.answerKeyKept !== "boolean") throw new Error(`${file}'s answerKeyKept isn't a boolean`);
  if (s.always !== undefined && (typeof s.always !== "object" || s.always === null || typeof s.always.tool !== "string")) throw new Error(`${file}'s always isn't { tool }`);
  if (s.alwaysMissing !== undefined && typeof s.alwaysMissing !== "string") throw new Error(`${file}'s alwaysMissing isn't a string`);
  const strings = (v: unknown, keys: readonly string[]): boolean => typeof v === "object" && v !== null && keys.every((k) => typeof (v as Record<string, unknown>)[k] === "string");
  if (s.memory !== undefined && !strings(s.memory, ["bot", "file", "text"])) throw new Error(`${file}'s memory isn't { bot, file, text }`);
  if (s.routine !== undefined && !strings(s.routine, ["id", "bot", "name", "schedule", "tag"])) throw new Error(`${file}'s routine isn't { id, bot, name, schedule, tag }`);
  if (s.peer !== undefined && !strings(s.peer, ["user", "home", "daemon", "cwd", "alphaPort", "betaPort", "file", "text"])) throw new Error(`${file}'s peer isn't { user, home, daemon, cwd, alphaPort, betaPort, file, text }`);
  if (s.chat !== undefined && !strings(s.chat, ["id", "tag"])) throw new Error(`${file}'s chat isn't { id, tag }`);
  if (s.opensky !== undefined && !(Array.isArray(s.opensky) && s.opensky.every((t) => typeof t === "string"))) throw new Error(`${file}'s opensky isn't a list of names`);
  for (const k of ["memoryMissing", "routineMissing", "peerMissing", "chatMissing", "openskyMissing"] as const) if (s[k] !== undefined && typeof s[k] !== "string") throw new Error(`${file}'s ${k} isn't a string`);
  // An old install's state: its home and keychain file are there; this build's home is made fresh.
  const paths = statePaths(dir);
  const missing = (paths.oldHome === undefined ? [paths.home, paths.user, paths.keychain] : [paths.oldHome, paths.user, paths.keychain]).filter((p) => !existsSync(p));
  if (missing.length > 0) throw new Error(`the state dir lacks ${missing.join(", ")}`);
  return s as KeptState;
}

/** The home's settings with Anthropic's endpoint set to this run's fake, everything else as the earlier build left it
 *  (an upgrade keeps the user's settings). A missing file starts empty; one that isn't a JSON object throws. */
export function settingsWithFake(existing: string | undefined, fakeUrl: string, others: Readonly<Record<string, string>> = {}): string {
  let s: Record<string, unknown> = { schemaVersion: 1 };
  if (existing !== undefined && existing.trim() !== "") {
    const parsed = JSON.parse(existing) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("settings.json isn't a JSON object");
    s = parsed as Record<string, unknown>;
  }
  const providers = (typeof s.providers === "object" && s.providers !== null && !Array.isArray(s.providers) ? s.providers : {}) as Record<string, unknown>;
  const anthropic = (typeof providers.anthropic === "object" && providers.anthropic !== null && !Array.isArray(providers.anthropic) ? providers.anthropic : {}) as Record<string, unknown>;
  // Other providers' endpoints are the run's fakes too (the code-adapter clause: google, openai, groq), when it has them.
  const more: Record<string, unknown> = {};
  for (const [id, url] of Object.entries(others)) {
    const p = (typeof providers[id] === "object" && providers[id] !== null && !Array.isArray(providers[id]) ? providers[id] : {}) as Record<string, unknown>;
    more[id] = { ...p, baseUrl: url };
  }
  return `${JSON.stringify({ ...s, providers: { ...providers, anthropic: { ...anthropic, baseUrl: fakeUrl }, ...more } }, null, 2)}\n`;
}

/** The daemon's lines that say it distrusts state an earlier build signed (the registry's MAC, the device key). */
export const DISTRUST = /[^\n]*(?:was changed outside MOSS|belongs to another device key|isn't trusted)[^\n]*/;

/** What the old half leaves on the home that the new half reads. */
export type KeptThing =
  | "home" // the home the first start made: its settings, its bots, the app's pairing with the engine
  | "answerKey" // the app's answer key in the run's file (MOSS_TEST_ANSWER_KEY), so the new app presses its cards for real
  | "deviceKey" // the device key the engine signs with, made at its first start
  | "key" // the run's dummy model key in the run's keychain file
  | "session" // the conversation the first turns ran in
  | "botReply" // a reply in the default bot's own conversation
  | "plugin" // the folder-installed plugin, approved: its registry entry (signed) and its server
  | "always" // the "Always allow" rule saved on the plugin tool call's card
  | "setting" // notifications.needsYou as the Settings page flipped it
  | "memory" // a bot's memory note (upgrade-kept-step.ts)
  | "routine" // a routine on a schedule
  | "peer" // a pairing with a second engine
  | "chat" // a chat of the person's own
  | "opensky"; // computer use's tools, as listed

/** THE list of what the upgrade pair's old half (`--keep-state`) runs: only the rows that make state the new half reads,
 *  in the full run's order, each with what it makes and why it is here. Nothing else runs in the old half (run.ts): a
 *  row of these that doesn't make its state fails the pair by its name (upgrade.ts). `restart` makes nothing new but is
 *  the boot the window's Settings row and the kept-state rows run on, as a person's engine restarts between builds. */
export const OLD_HALF_PLAN: readonly { step: string; makes: readonly KeptThing[]; why: string }[] = [
  { step: "first start: the app pairs and finishes setup", makes: ["home", "answerKey", "deviceKey"], why: "the home, the app's pairing and answer key and the engine's device key: every upgrade row starts on them" },
  { step: "a model key added through the app's methods", makes: ["key"], why: "the key the new build must use with no re-entry, and every turn of both halves" },
  { step: "a bot turn gets the fake provider's reply", makes: ["session", "botReply"], why: "the conversation the new build lists and opens, a reply in the default bot's own conversation (the old half adds that turn: the window's composer is MOSS Code's, not the bot's), and the bot session the kept-state rows write through" },
  { step: "a plugin installs from a folder, its OK card approved; a plugin whose host.start says each starts at once with no call; a plugin trigger arms a routine and fires it", makes: ["plugin"], why: "the approved plugin the new build must keep with no new OK card, whose signed registry entry it must trust" },
  { step: "the bot calls the plugin's MCP tool", makes: ["always"], why: "its card answered \"Always allow\": the rule the new build is asked about" },
  { step: "the daemon restarts on the same home and boots", makes: [], why: "the restarted engine the window's rows run on (as in the full run)" },
  { step: "window: Settings opens with no part stopped", makes: [], why: "it opens the Settings page the next row's switch is on" },
  { step: "window: a setting changed in Settings is still there when it is opened again", makes: ["setting"], why: "the setting the new build must still hold" },
  // The old half's parts of the memory, schedule and pairing rows (upgrade-kept-step.ts).
  { step: KEEP_STEPS[0]!, makes: ["memory"], why: "the memory note the new build must keep byte for byte" },
  { step: KEEP_STEPS[1]!, makes: ["routine"], why: "the scheduled routine the new build must list and fire" },
  { step: KEEP_STEPS[2]!, makes: ["peer"], why: "the pairing the new build must keep with no new card" },
  { step: KEEP_STEPS[3]!, makes: ["chat"], why: "the chat the new build must list and go on with" },
  { step: KEEP_STEPS[4]!, makes: ["opensky"], why: "computer use, which must still be there after the update" },
];

/** What each row of the upgrade's new half (steps.ts UPGRADE_STEPS, by name) reads of the old half's state. A unit row
 *  holds every name to UPGRADE_STEPS and every thing to a step of OLD_HALF_PLAN that makes it. */
export const UPGRADE_READS: Readonly<Record<string, readonly KeptThing[]>> = {
  "upgrade cold start: the app opens first on the old home, the daemon after, and the shell fills the window": ["home", "answerKey"],
  "the old run's model key works with no re-entry": ["key"],
  "the old conversation is listed and opens in MOSS: the default bot's record is on the old conversation, the engine's page of it holds the old turns, and MOSS (the bots app, beside MOSS Code) draws them in her conversation; the old run's code sessions, if any, are listed for MOSS Code": ["session", "botReply"],
  "a new turn runs on the upgraded home": ["key", "session"],
  "the old run's plugin is still installed and its tool answers, with no new OK card": ["plugin", "session"],
  "a fenced write still raises an approval card, then lands": ["session"],
  "the bundled web tools and the old plugin's server list within 5 s, and the first turn offers them": ["plugin", "session"],
  "a setting the old run changed is still set": ["setting"],
  "an \"Always allow\" the old build saved still answers the same call (asking again is acceptable; an error is not)": ["always", "plugin"],
  // the web companion is on by default: the first start's home has it on
  "a bundled plugin this build parks (the web companion, on in the old run) is listed as not available, its switch kept on, with no card": ["home"],
  "the daemon trusts the state the old build signed (plugin registry, device key)": ["plugin", "deviceKey"],
  [UPGRADE_KEPT_NAMES[0]!]: ["memory", "session"],
  [UPGRADE_KEPT_NAMES[1]!]: ["routine"],
  [UPGRADE_KEPT_NAMES[2]!]: ["peer"],
  [UPGRADE_KEPT_NAMES[3]!]: ["chat"],
  [UPGRADE_KEPT_NAMES[4]!]: ["opensky"],
};

/** The full run's steps the upgrade's old half must pass: OLD_HALF_PLAN's, whose state the new half reads. */
export const OLD_HALF_STATE_STEPS: readonly string[] = OLD_HALF_PLAN.map((p) => p.step);

/** The old half's rows that didn't make their state (upgrade.ts fails the pair on each, by name): a state step's row that
 *  isn't PASS, or that the old run left out. A BLOCKED "not run: ..." is the old build lacking the part (the new half's
 *  row then says "not run" too), not a failure. */
export function oldHalfMissed(rows: readonly { name: string; status: string; detail: string }[]): { step: string; status: string; detail: string }[] {
  return OLD_HALF_STATE_STEPS.flatMap((step) => {
    const row = rows.find((r) => r.name.startsWith(step));
    if (row === undefined) return [{ step, status: "MISSING", detail: "the old run's table has no row for it" }];
    if (row.status === "PASS" || (row.status === "BLOCKED" && row.detail.startsWith("not run:"))) return [];
    return [{ step, status: row.status, detail: row.detail }];
  });
}

export const NOT_ASSERTED_ON_OLD = "not asserted on the old build (a feature of a newer build)";

/** A row as the old half reports it: a FAIL in any step but the state steps is not asserted on the old build (BLOCKED,
 *  saying so; the try table shows NOT ASSERTED ON OLD BUILD), never a failure of the upgrade. Other rows are unchanged. */
export function oldHalfRow<R extends { name: string; status: string; detail: string }>(row: R): R {
  if (row.status !== "FAIL" || OLD_HALF_STATE_STEPS.some((p) => row.name.startsWith(p))) return row;
  return { ...row, status: "BLOCKED", detail: `${NOT_ASSERTED_ON_OLD}: ${row.detail}`.slice(0, 600) };
}
