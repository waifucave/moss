// The acceptance run in shards (`run.ts --shards N`): the table's rows grouped into units that can run apart, each in a
// temp home, daemon and app of its own, N at a time, then the units that MEASURE (idle CPU, a card's timing and a
// stream's cost, the tab flash, the cold start's deadline) one after another, alone on the machine, so their numbers
// mean something. Kept apart from run.ts (which starts a run when loaded) so the split and the merge can be tested.
//
// What a unit is, from the step tables and the run's order (run.ts `main`):
// * `main` names the whole of what used to be one chain sharing one home, and is now four units (`expandUnitIds`):
//   - `chain`: the first start, the key, the turns, the plugin installed and called, the fenced write, the restart, the reopened
//     app pressing the plugin's card, and the web, hook, stdio, network, shell and outside turns and the agent: everything
//     that reads step 4's plugin or the first daemon's state, in order. Every row no other unit names is the chain's.
//   - `window-1`, `window-2`, `window-3`: the window's steps (UI_STEPS 0-11, 12-22, 23-32), each from a fresh home, a keyed daemon
//     with step 4's plugin installed (the slash menu step runs its command) and an app over it, as `--only-ui` runs steps
//     alone. They were one app and one conversation; the cut is by time (about 3, 5 and 4 minutes of steps), at 12 (the
//     Plugins page, which opens its own folder) and 23 (the bot editor). A step that needs an earlier one's state is
//     moved to that one's unit, not patched.
//   `--units main` runs all four in one process, in one home, as before (the Mac's merge check and the try build use it).
// * The rows that need only a keyed daemon, Alpha's conversation and an app over it (each proved alone by an
//   `--only-*` run, or by its own setup in the step): the SDK's two examples (one unit: notes then weather, in the
//   order the full run gives them), the bundled tools, the cards, the workshop, the ways a plugin arrives besides the
//   Plugins page (a hand copy, a wrapped skill folder and agent file), a plugin's add-ons of its own (its question card,
//   the Plugins page's Restart), the previous app's session on the Archive page (seeded before the shard's daemon), the
//   Browser tool on the run's fixture site
//   (its names given to the shard's app); `models`, the appless rows over the app's methods (each proved alone by its
//   `--only-*`: a plugin's code adapter, a third party's model, the oauth-pkce sign-in, a scheduled routine), on the
//   shard's keyed daemon with no app; and the reopen steps, which start
//   their own daemons and apps on the home in order, with step 4's fixture plugin installed and OK'd first in their
//   shard (the mid-tool-call step calls its Echo tool: a first sharded run without it found no Echo tool).
//   `moss`: MOSS, the bots app (apps/moss), from source over a keyed engine with the bots as engine data, its rows in its
//   own window (moss-step.ts); alone in its run its home is fresh, beside other units it runs last, on a daemon restarted
//   with the records as the bots' source.
//   Everything else stays in `main`: what reads step 4's plugin or the first daemon's state (the API areas row, the
//   host API, plugin CLI and index/npm rows, the agent row and its plugin-tool probes), and the workshop's own steps.
// * Measuring units, serial after the parallel phase: the stage row (its narrow-window readings: a card's timing and
//   a streamed reply's cost; its default-level turn runs with it), the tab flash, the cold start, the idle row.
import { UI_STEPS } from "./ui-steps";
import { COLD_START_STEP, FULL_STEPS, IDLE_STEP, REOPEN_STEPS, finishTable, type Row } from "./steps";
import { EXAMPLE_NOTES_STEP, EXAMPLE_WEATHER_STEP } from "./example-steps";
import { BUNDLED_TOOLS_STEP } from "./bundled-tools-step";
import { TOOL_SETTING_STEP } from "./tool-setting-step";
import { CODE_TOOLS_STEP } from "./code-tools-step";
import { FAILED_TURN_STEP } from "./failed-turn-step";
import { CARDS_STEP } from "./cards-step";
import { ROUTER_STEP } from "./router-step";
import { CODE_WALK_STEP } from "./code-walk-step";
import { CODE_TURNS_STEP } from "./code-turns-step";
import { WORKSHOP_STEP } from "./workshop-step";
import { ARRIVALS_STEP } from "./arrivals-step";
import { CHILD_STEP, NOTIFY_STEP } from "./child-notify-step";
import { LISTEN_STEP } from "./listen-step";
import { WEB_STEP } from "./web-step";
import { DRAG_STEP } from "./drag-step";
import { REVIEW_STEP } from "./review-step";
import { SURFACE_COPY_STEP } from "./surface-copy-step";
import { MOCHI_MAKER_STEP } from "./mochi-maker-step";
import { MOCHI_FOLDER_STEP } from "./mochi-folder-step";
import { OUTSIDE_SERVERS_STEP } from "./outside-servers-step";
import { OUTSIDE_SPAWNS_STEP } from "./outside-spawns-step";
import { CODE_VOICE_STEP } from "./code-voice-step";
import { SESSION_FILES_STEP } from "./session-files-step";
import { AGENT_TERMINAL_STEP } from "./agent-terminal-step";
import { CARD_WHILE_HELD_STEP } from "./card-while-held-step";
import { RUN_LINE_STEP } from "./run-line-step";
import { QUESTION_KEPT_STEP } from "./question-kept-step";
import { CHAT_STEP } from "./chat-step";
import { CODE_SETTINGS_STEP } from "./code-settings-step";
import { TEXT_SIZE_STEP } from "./text-size-step";
import { SESSION_LEVEL_STEP } from "./session-level-step";
import { CARD_ANSWERS_STEP } from "./card-answers-step";
import { CONTEXT_CARD_STEP } from "./context-card-step";
import { TALK_STEP } from "./talk-step";
import { CONVERSATION_COPY_STEP } from "./conversation-copy-step";
import { STAGE_COPY_STEP } from "./stage-copy-step";
import { ADDONS_STEP } from "./addons-step";
import { ARCHIVE_STEP } from "./archive-step";
import { ACP_BACKEND_STEP } from "./acp-backend-step";
import { BUILDER_EXAMPLES_STEP } from "./builder-examples-step";
import { WORKSHOP_POINTS_STEP } from "./workshop-points-step";
import { APP_ACCESS_STEP } from "./app-access-step";
import { SMALL_WINDOW_STEP } from "./small-window-step";
import { STOP_CLICK_STEP } from "./stop-click-step";
import { BROWSER_STEP, DEVICE_STEP } from "./browser-step";
import { CODE_ADAPTER_STEP, OAUTH_SIGN_IN_STEP, THIRD_PARTY_MODEL_STEP } from "./code-adapter-step";
import { SCHEDULED_ROUTINE_STEP } from "./routine-schedule-step";
import { UPDATE_ROW_STEP } from "./update-row-step";
import { RELEASE_AHEAD_STEP, RELEASE_BEHIND_STEP, RELEASE_INSTALL_STEP } from "./release-step";
import { MOSS_STEPS } from "./moss-step";
import { OFFICE_STEPS } from "./office-step";
import { CREATIVE_STEPS } from "./creative-step";
import { MEDIA_STEPS } from "./media-step";
import { EDITOR_STEPS } from "./editor-step";
import { PREVIEW_DEVICE_STEPS } from "./preview-device-step";
import { SETUP_STEPS } from "./setup-step";
import { SCROLL_BARS_STEP } from "./scroll-bars-step";
import { CANVAS_STEPS } from "./canvas-step";
import { MCP_APPS_STEPS } from "./mcp-apps-step";
import { CANVAS_APP_STEPS } from "./canvas-app-step";
import { COMPUTERS_LAST_STEPS, COMPUTERS_STEPS } from "./computers-step";
import { KEYS_SYNC_STEPS } from "./keys-sync-step";
import { ENV_SHELL_STEPS } from "./env-shell-step";
import { MOVE_SESSION_STEPS } from "./move-session-step";
import { MOUNT_STEPS } from "./mount-step";
import { BOT_HOLD_STEP } from "./bot-hold-step";
import { NOTIFICATION_CLICK_STEP } from "./notification-click-step";
import { CHARACTER_SCREEN_STEP } from "./character-screen-step";
import { BROWSER_HOST_STEP, HOST_GAVE_UP_STEP, HOST_IDLE_STEP, HOST_STEP, SURFACE_COPY_HOST_STEP } from "./host-step";
import { ROWS_ELSEWHERE } from "./elsewhere";

export type UnitId = "computers" | "main" | "chain" | "setup" | "window-1" | "window-2" | "window-3" | "examples" | "bundled-tools" | "cards" | "workshop" | "reopen" | "arrivals" | "addons" | "archive" | "acp" | "builder-examples" | "workshop-points" | "release" | "browser" | "plugin-app" | "models" | "moss" | "cold" | "idle" | "host" | "browser-host" | "surface-copy-host" | "canvas" | "canvas-app" | "office" | "creative" | "media" | "editor" | "preview-device";

export interface Unit {
  id: UnitId;
  /** Its rows, by name, in the order it runs them. `main`'s are every row no other unit names. */
  rows: readonly string[];
  /** `serial`: run alone after the parallel phase (it measures). */
  phase: "parallel" | "serial";
  /** About how long it takes on the source target, in seconds, as a sharded run measured it (the split's weights). */
  estimate: number;
  /** Its rows need a home no other unit has used (MOSS's "only MOSS has ever run here" rows): beside other units it runs
   *  as a run of its own (`--units <it>`, its own temp home, keychain file, fake provider and daemon), as a shard does. */
  ownHome?: true;
}

/** The window's steps, in three units: the places in UI_STEPS where each starts (the last ends at its length). */
const WINDOW_STARTS: readonly (readonly [UnitId, number])[] = [["window-1", 0], ["window-2", 12], ["window-3", 23]];

/** What `main` names: the chain and the window's steps. */
export const MAIN_PARTS: readonly UnitId[] = ["chain", ...WINDOW_STARTS.map(([id]) => id)];

/** The unit ids a `--units` list names, with `main` as the parts it stands for. */
export function expandUnitIds(ids: readonly UnitId[]): UnitId[] {
  return [...new Set(ids.flatMap((id) => (id === "main" ? MAIN_PARTS : [id])))];
}

/** The window steps (by their place in UI_STEPS) a window unit runs, or undefined for any other unit. */
export function windowIndexes(id: UnitId): number[] | undefined {
  const at = WINDOW_STARTS.findIndex(([w]) => w === id);
  if (at < 0) return undefined;
  const from = WINDOW_STARTS[at]![1];
  const to = WINDOW_STARTS[at + 1]?.[1] ?? UI_STEPS.length;
  return Array.from({ length: to - from }, (_, i) => from + i);
}

/** The window steps a run really runs: of `asked` (a unit's steps, or every step when undefined), only those whose row is in a
 *  unit's table. A step whose row runs elsewhere (elsewhere.ts, retired included) or is in no unit is never run here: its body
 *  would print a FAIL that counts nowhere, spend its waits and leave state for the rows after it. `undefined` when all run. */
export function windowStepsToRun(asked?: ReadonlySet<number>, all: readonly Unit[] = units()): Set<number> | undefined {
  const live = new Set(UI_STEPS.map((_, i) => i).filter((i) => (asked === undefined || asked.has(i)) && unitOf(`window: ${UI_STEPS[i]}`, all) !== undefined));
  return live.size === UI_STEPS.length ? undefined : live;
}

const WINDOW_ESTIMATES: Readonly<Record<string, number>> = { "window-1": 120, "window-2": 200, "window-3": 210 };

const OTHERS: readonly Unit[] = [
  { id: "examples", rows: [EXAMPLE_NOTES_STEP, EXAMPLE_WEATHER_STEP], phase: "parallel", estimate: 90 },
  { id: "bundled-tools", rows: [BUNDLED_TOOLS_STEP, TOOL_SETTING_STEP, CODE_TOOLS_STEP, FAILED_TURN_STEP], phase: "parallel", estimate: 130 },
  { id: "cards", rows: [CARDS_STEP, ROUTER_STEP, CODE_WALK_STEP, CODE_TURNS_STEP], phase: "parallel", estimate: 340 },
  { id: "workshop", rows: [WORKSHOP_STEP], phase: "parallel", estimate: 60 },
  { id: "reopen", rows: [...REOPEN_STEPS.map((s) => s.name), UPDATE_ROW_STEP], phase: "parallel", estimate: 170 },
  { id: "arrivals", rows: [ARRIVALS_STEP], phase: "parallel", estimate: 45 },
  { id: "addons", rows: [ADDONS_STEP], phase: "parallel", estimate: 60 },
  { id: "archive", rows: [ARCHIVE_STEP], phase: "parallel", estimate: 30 },
  { id: "acp", rows: [ACP_BACKEND_STEP], phase: "parallel", estimate: 40 },
  { id: "builder-examples", rows: [BUILDER_EXAMPLES_STEP], phase: "parallel", estimate: 150 },
  { id: "workshop-points", rows: [WORKSHOP_POINTS_STEP], phase: "parallel", estimate: 60 },
  { id: "release", rows: [RELEASE_INSTALL_STEP, RELEASE_BEHIND_STEP, RELEASE_AHEAD_STEP], phase: "parallel", estimate: 150 },
  { id: "plugin-app", rows: [CHILD_STEP, NOTIFY_STEP, LISTEN_STEP, WEB_STEP, DRAG_STEP, REVIEW_STEP, SURFACE_COPY_STEP, CONVERSATION_COPY_STEP, STAGE_COPY_STEP, MOCHI_MAKER_STEP, MOCHI_FOLDER_STEP, OUTSIDE_SERVERS_STEP, OUTSIDE_SPAWNS_STEP, CODE_VOICE_STEP, SESSION_LEVEL_STEP, SESSION_FILES_STEP, CARD_ANSWERS_STEP, CODE_SETTINGS_STEP, CONTEXT_CARD_STEP, CHAT_STEP, TALK_STEP, AGENT_TERMINAL_STEP, CARD_WHILE_HELD_STEP, RUN_LINE_STEP, QUESTION_KEPT_STEP, TEXT_SIZE_STEP], phase: "parallel", estimate: 1020 },
  { id: "browser", rows: [BROWSER_STEP, APP_ACCESS_STEP, SMALL_WINDOW_STEP, STOP_CLICK_STEP, DEVICE_STEP], phase: "parallel", estimate: 240 },
  { id: "models", rows: [CODE_ADAPTER_STEP, THIRD_PARTY_MODEL_STEP, OAUTH_SIGN_IN_STEP, SCHEDULED_ROUTINE_STEP], phase: "parallel", estimate: 90 },
  // MOSS, the bots app (moss-step.ts): its own app from source over the shard's engine, the bots as engine data.
  { id: "moss", rows: MOSS_STEPS, phase: "parallel", estimate: 240, ownHome: true },
  // Lane SG: the setup guide in MOSS Code and MOSS on a home no other unit has used (no provider, no default model).
  // Its last row: both apps' own scroll bars on that home (scroll-bars-step.ts: twelve sessions, two long conversations, four pictures each).
  { id: "setup", rows: [...SETUP_STEPS, SCROLL_BARS_STEP], phase: "parallel", estimate: 270, ownHome: true },
  // The session canvas (spec revision 20, §9.5; canvas-step.ts): the rows that run in the shared home (lane CM's), left out of `units()` while empty.
  { id: "canvas", rows: [...CANVAS_STEPS, ...MCP_APPS_STEPS], phase: "parallel", estimate: 120 },
  // Lane CA's canvas rows (canvas-app-step.ts): MOSS Code from source with a plugin's start page, and a MOSS it starts when a part asks "Open in MOSS"; a home of its own.
  { id: "canvas-app", rows: CANVAS_APP_STEPS, phase: "parallel", estimate: 180, ownHome: true },
  // Lane XC: two engines of their own (Alpha on the unit's home, Beta beside it), each with its link sidecar.
  { id: "computers", rows: [...COMPUTERS_STEPS, ...MOUNT_STEPS, ...COMPUTERS_LAST_STEPS, ...ENV_SHELL_STEPS, ...MOVE_SESSION_STEPS, ...KEYS_SYNC_STEPS], phase: "parallel", estimate: 150, ownHome: true },
  // The Office plugin (office-step.ts): its three editors are staged by the job, and it keeps to a unit of its own.
  // Measured at 520 s over rows 177 to 184 (run 48898670614, the second-open and picture rows failing early), and the row for a
  // second file over an edited one and the two for a panel opened again add to it: 650. The two rows of the save guard (a file
  // the editor can't keep refused in four editors' fixtures, and Save as) add about 60 s each, not yet measured: 770.
  { id: "office", rows: OFFICE_STEPS, phase: "parallel", estimate: 1120 },
  // The Creative plugin (creative-step.ts): its Vector, PDF and Design panels, each editor staged by the job
  // (the five Design rows add about 350 s to the seven before them, not yet measured).
  // The Photo library's seven rows (a fourth editor fetched, and two app restarts) add about 600 s, not yet measured.
  // The three rows with a large file add about 150 s, not yet measured.
  { id: "creative", rows: CREATIVE_STEPS, phase: "parallel", estimate: 2370 },
  // The Media plugin (media-step.ts): its Video panel and its Motion panel, each editor staged by the job (the three Motion
  // rows add two editor starts of about 2 s and two renders of a few seconds each, not yet measured: 900).
  { id: "media", rows: MEDIA_STEPS, phase: "parallel", estimate: 1020 },
  // MOSS Editor (editor-step.ts): its panel opens with the server the build ships (no fetch), a file is edited and saved, and the server's folder is unchanged. The server's
  // start is the long part (a cold open is printed; the limit is 120 s), the rest about a minute. The panel-close row (panel-close-hang-step.ts)
  // runs about four minutes; the three state rows (editor-state-step.ts) add an app restart, a second folder's editor and the trust page read
  // twice: about three minutes, not yet measured.
  { id: "editor", rows: EDITOR_STEPS, phase: "parallel", estimate: 840 },
  // The device preview plugin against the real tool (preview-device-step.ts): its OK card and the engine's fetch of the tool, on a runner's macOS only (its own CI job).
  { id: "preview-device", rows: PREVIEW_DEVICE_STEPS, phase: "parallel", estimate: 240 },
  { id: "cold", rows: [COLD_START_STEP], phase: "serial", estimate: 16 },
  { id: "idle", rows: [IDLE_STEP], phase: "serial", estimate: 45 },
  // lane HS: the background host's rows start their own daemon (and the host) on a home no other unit has used: beside other
  // units each is a run of its own (`ownHome`), so a set that names them with others runs every unit, not just the first of them.
  // lane HS: the background host's row, alone (its own daemon starts the host, host-step.ts).
  { id: "host", rows: [HOST_STEP, HOST_GAVE_UP_STEP, HOST_IDLE_STEP, CHARACTER_SCREEN_STEP, BOT_HOLD_STEP, NOTIFICATION_CLICK_STEP], phase: "serial", estimate: 620, ownHome: true },
  // …and the Browser rows with that host running (the controller's ruling: every browser row passes with a host too).
  { id: "browser-host", rows: [BROWSER_HOST_STEP], phase: "serial", estimate: 90, ownHome: true },
  // lane HS: row 65 (the island and pill copies) with the background host drawing the screen (the controller's R12 ruling).
  { id: "surface-copy-host", rows: [SURFACE_COPY_HOST_STEP], phase: "serial", estimate: 120, ownHome: true },
];

/** Every unit, the `chain` first, its rows every row of `steps` the others don't name; then the window's three. */
export function units(steps: readonly string[] = FULL_STEPS): Unit[] {
  // A row another lane runs (elsewhere.ts) is in no unit: MOSS Code's run never reaches it, and a full table says who does.
  const here = (r: string) => !ROWS_ELSEWHERE.has(r);
  const windows: Unit[] = WINDOW_STARTS.map(([id]) => ({
    id,
    rows: windowIndexes(id)!.map((i) => `window: ${UI_STEPS[i]}`).filter((r) => steps.includes(r) && here(r)),
    phase: "parallel" as const,
    estimate: WINDOW_ESTIMATES[id]!,
  }));
  const others = OTHERS.map((u) => ({ ...u, rows: u.rows.filter(here) }));
  const taken = new Set([...OTHERS, ...windows].flatMap((u) => u.rows));
  // A unit all of whose rows run elsewhere is left out (a unit whose rows all went elsewhere is removed from the table).
  // 270 s measured, and 270 for the upgrade pair's kept-state rows (upgrade-kept-step.ts; about 2 min in the old half and 2 in
  // the new, not yet measured, with margin).
  return [{ id: "chain", rows: steps.filter((s) => !taken.has(s) && here(s)), phase: "parallel", estimate: 540 }, ...windows, ...others.filter((u) => u.rows.length > 0)];
}

/** Which unit runs a row (by name). */
export function unitOf(name: string, all: readonly Unit[] = units()): UnitId | undefined {
  return all.find((u) => u.rows.includes(name))?.id;
}

/** The parallel phase's units in `n` shards: the `chain`, the long pole, alone in the first (from 2 shards: anything added
 *  to it lengthens the whole run, and each shard pays its own start-up, so the others' estimates run high); the rest
 *  the longest first, each to the shard with the least so far (a unit is never split: its rows share a home and run in
 *  order). Shards with nothing are left out. */
export function planShards(n: number, all: readonly Unit[] = units()): UnitId[][] {
  if (!Number.isInteger(n) || n < 1) throw new Error("--shards takes a whole number from 1");
  const parallel = all.filter((u) => u.phase === "parallel").sort((a, b) => b.estimate - a.estimate);
  const shards: { ids: UnitId[]; load: number }[] = Array.from({ length: n }, () => ({ ids: [], load: 0 }));
  const main = parallel.find((u) => u.id === "chain");
  if (n > 1 && main !== undefined) {
    shards[0] = { ids: ["chain"], load: Number.POSITIVE_INFINITY };
    parallel.splice(parallel.indexOf(main), 1);
  }
  for (const u of parallel) {
    const to = shards.reduce((a, b) => (b.load < a.load ? b : a));
    to.ids.push(u.id);
    to.load += u.estimate;
  }
  // Within a shard, its units in the table's order (main's chain first).
  const order = all.map((u) => u.id);
  return shards.filter((s) => s.ids.length > 0).map((s) => s.ids.sort((a, b) => order.indexOf(a) - order.indexOf(b)));
}

/** The serial phase: each measuring unit alone, in the table's order. */
/** Where a run's units go: those that share the run's own home, and those run as runs of their own (`ownHome`), each in
 *  a home no other unit uses. A unit that needs its own home and is the run's only unit is that run's home already. */
export function homePlan(ids: readonly UnitId[], all: readonly Unit[] = units()): { shared: UnitId[]; ownRuns: UnitId[] } {
  const own = new Set(all.filter((u) => u.ownHome === true).map((u) => u.id));
  if (ids.length === 1) return { shared: [...ids], ownRuns: [] };
  return { shared: ids.filter((id) => !own.has(id)), ownRuns: ids.filter((id) => own.has(id)) };
}

/** The units a run that includes the main chain runs as runs of their own after it: with `--units`, every `ownHome` unit
 *  asked for (moss first, then the host units, in the table's order); a full run (no `--units`) runs moss alone. */
export function chainOwnRuns(asked: readonly UnitId[] | undefined, all: readonly Unit[] = units()): UnitId[] {
  if (asked === undefined) return ["moss", "setup"];
  const own = all.filter((u) => u.ownHome === true).map((u) => u.id);
  return own.filter((id) => asked.includes(id));
}

/** The units whose rows need the engine's source seam (the host units start their host through MOSS_HOST_COMMAND, which a
 *  packaged core ignores, and a test-marked core never starts a host through the OS; the canvas unit's "Open in MOSS" asks the
 *  acceptance daemon's own `launchProgram`, which only the source daemon has): they stay source-only. */
// `office`, `creative` and `media` have their editors staged by the CI job, so they never run in the packaged try on the owner's Mac: source runs on runners only.
export const SOURCE_ONLY_UNITS: readonly UnitId[] = ["host", "browser-host", "surface-copy-host", "canvas-app", "computers", "office", "creative", "media", "preview-device"];

/** What a packaged run (a try's test twin, scripts/try/run.sh) names with `--units`: every unit there is but the
 *  source-only ones, with `main` for the chain and the window's three. A run with no `--units` is the table from before
 *  the split (it runs the rows that now run elsewhere, elsewhere.ts, and never the release rows), so the try never uses it. */
export function packagedUnitIds(all: readonly Unit[] = units()): UnitId[] {
  const rest = all.map((u) => u.id).filter((id) => !MAIN_PARTS.includes(id) && !SOURCE_ONLY_UNITS.includes(id));
  return ["main", ...rest];
}

export function serialUnits(all: readonly Unit[] = units()): UnitId[] {
  return all.filter((u) => u.phase === "serial").map((u) => u.id);
}

/** A row as a shard reports it: its result, how long it took in that shard (seconds since the shard's previous result,
 *  or its start), and which shard ran it. */
export interface TimedRow extends Row {
  seconds?: number;
  shard?: string;
}

/** One table from the shards' results, in row order: a row no shard reported reads BLOCKED "not reached" (its shard
 *  crashed or never got there), a row two shards reported reads FAIL with both (a harness bug), and one shard's red
 *  never hides another's result. Each row keeps its shard and seconds. */
export function mergeShards(results: readonly { shard: string; rows: readonly TimedRow[] }[], steps: readonly string[] = FULL_STEPS): TimedRow[] {
  const all: TimedRow[] = results.flatMap((r) => r.rows.map((row) => ({ ...row, shard: r.shard })));
  return finishTable(all, steps).map((row) => {
    const mine = all.filter((r) => r.n === row.n);
    if (mine.length !== 1) return { ...row, ...(mine.length > 1 ? { shard: mine.map((m) => m.shard).join("+") } : {}) };
    return { ...row, ...(mine[0]!.seconds !== undefined ? { seconds: mine[0]!.seconds } : {}), shard: mine[0]!.shard! };
  });
}

/** The `k` slowest rows, slowest first. */
export function slowest(rows: readonly TimedRow[], k = 5): TimedRow[] {
  return [...rows].filter((r) => r.seconds !== undefined).sort((a, b) => b.seconds! - a.seconds!).slice(0, k);
}
