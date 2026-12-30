// The acceptance run's result table: its steps, in order, and how a run's recorded results become one row per step.
// Kept apart from run.ts (which starts a run when loaded) so the table can be unit-tested (steps.test.ts).
import { SETUP_STEPS } from "./setup-step";
import { SCROLL_BARS_STEP } from "./scroll-bars-step";
import { CANVAS_STEPS } from "./canvas-step";
import { MCP_APPS_STEPS } from "./mcp-apps-step";
import { CANVAS_APP_STEPS } from "./canvas-app-step";
import { COMPUTERS_LAST_STEPS, COMPUTERS_STEPS } from "./computers-step";
import { MOUNT_BASE_STEPS, MOUNT_WRITES_STEPS } from "./mount-step";
import { KEYS_SYNC_STEPS } from "./keys-sync-step";
import { ENV_SHELL_STEPS } from "./env-shell-step";
import { MOVE_SESSION_STEPS } from "./move-session-step";
import { UI_STEPS } from "./ui-steps";
import { EXAMPLE_NOTES_STEP, EXAMPLE_WEATHER_STEP } from "./example-steps";
import { BUNDLED_TOOLS_STEP } from "./bundled-tools-step";
import { TOOL_SETTING_STEP } from "./tool-setting-step";
import { CODE_TOOLS_STEP } from "./code-tools-step";
import { FAILED_TURN_STEP } from "./failed-turn-step";
import { CARDS_STEP } from "./cards-step";
import { ROUTER_STEP } from "./router-step";
import { CODE_WALK_STEP } from "./code-walk-step";
import { CODE_TURNS_STEP } from "./code-turns-step";
import { ARRIVALS_STEP } from "./arrivals-step";
import { ADDONS_STEP } from "./addons-step";
import { ARCHIVE_STEP } from "./archive-step";
import { BOT_MOVE_UPGRADE_STEP } from "./bot-move-upgrade-step";
import { ACP_BACKEND_STEP } from "./acp-backend-step";
import { BUILDER_EXAMPLES_STEP } from "./builder-examples-step";
import { WORKSHOP_POINTS_STEP } from "./workshop-points-step";
import { RELEASE_AHEAD_STEP, RELEASE_BEHIND_STEP, RELEASE_INSTALL_STEP } from "./release-step";
import { UPDATE_ROW_STEP } from "./update-row-step";
import { WORKSHOP_STEP } from "./workshop-step";
import { TAB_FLASH_STEP } from "./tab-flash-step";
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
import { API_AREAS_STEP } from "./api-areas-step";
import { FEED_STEP } from "./feed-step";
import { MANIFEST_FIELDS_STEP } from "./manifest-fields-step";
import { CODE_ADAPTER_STEP, OAUTH_SIGN_IN_STEP, THIRD_PARTY_MODEL_STEP } from "./code-adapter-step";
import { APP_ACCESS_STEP } from "./app-access-step";
import { SMALL_WINDOW_STEP } from "./small-window-step";
import { STOP_CLICK_STEP } from "./stop-click-step";
import { BROWSER_STEP, DEVICE_STEP, OPENsky_BROWSER_STEP } from "./browser-step";
import { SCHEDULED_ROUTINE_STEP } from "./routine-schedule-step";
import { KEEP_STEPS, UPGRADE_KEPT_STEPS } from "./upgrade-kept-step";
import { BOT_RECORDS_STEP } from "./bot-records-step";
import { MOSS_STEPS } from "./moss-step";
import { OFFICE_STEPS } from "./office-step";
import { CREATIVE_STEPS } from "./creative-step";
import { MEDIA_STEPS } from "./media-step";
import { EDITOR_STEPS } from "./editor-step";
import { PREVIEW_DEVICE_STEPS } from "./preview-device-step";
import { BOT_HOLD_STEP } from "./bot-hold-step";
import { NOTIFICATION_CLICK_STEP } from "./notification-click-step";
import { CHARACTER_SCREEN_STEP } from "./character-screen-step";
import { BROWSER_HOST_STEP, HOST_GAVE_UP_STEP, HOST_IDLE_STEP, HOST_STEP, SURFACE_COPY_HOST_STEP } from "./host-step";

export type Status = "PASS" | "FAIL" | "BLOCKED";
/** Stage 2 of "bots ask less": its name, which its number is looked up by (it sits before the three web steps, whose
 *  numbers count back from the cold start). */
export const SHELL_STEP = "the bot's shell: a command in its own folder runs with no card; one writing elsewhere is stopped by the sandbox, the folder is asked for (on a Mac by MOSS itself, elsewhere with RequestAccess), the card is pressed and the retry lands; elsewhere than a Mac a network request is refused with no card";
/** Stage 3: a command outside the sandbox, only behind its own card, only in a bot's own conversation. */
export const OUTSIDE_STEP = "a command that needs the network: in the sandbox it can't reach it, with no card; flagged to run outside the sandbox it raises one card (the headline, the exact command, the plain sentence, no Always): denied it doesn't run, approved it runs; the same flagged call from a side thread or a child agent is refused with no card";
export interface Row { n: number; name: string; status: Status; detail: string }
/** The reopen steps (try 9's blocker: quit, reopen a few seconds later, stuck on "Starting MOSS…"): the app quits the
 *  way the owner's does while a turn runs, and opens again. Each fails on a window that never fills. */
export const REOPEN_STEPS = [
  { name: "reopen 0 s after quitting mid-turn: the window fills, and the interrupted turn shows as such", delayMs: 0 },
  { name: "reopen 2 s after quitting mid-turn: the window fills, and the interrupted turn shows as such", delayMs: 2_000 },
  { name: "reopen 5 s after quitting mid-turn: the window fills, and the interrupted turn shows as such", delayMs: 5_000 },
  { name: "reopen while the old daemon is still going (held until the app has dialled it): the window fills once it has gone", delayMs: 0, held: true },
  { name: "reopen after a stop cut off at its bound mid-turn: the turn shows stopped, not thinking, and the next message is answered", delayMs: 0, capped: true },
  { name: "reopen after quitting mid tool call: the call reads interrupted, nothing spins, and the next turn doesn't run it again", delayMs: 0, toolCall: true },
  { name: "a stale socket and core.lock with no daemon: the app has one started, and the window fills", stale: true },
] as const;

/** Alpha's stage tools are display-only (`contained`, her own tree's rule, no special case): the step proves the three
 *  levels on the real path. */
export const AGENT_STEP = "MOSS starts her study-buddy on MOSS's own coding agent with no card; the agent's row names the definition and the backend, and its report comes back to her conversation; her agent and the user's own coding session each call a plugin's tool through their bridge and get its answer";
export const STAGE_STEP = "MOSS's stage tool runs with no card at the default level and changes her stage; it asks at \"ask\" and is refused at read-only, where her read-only stage_status still answers with no card";
/** The cold-start step's name (`coldStartStep`). Its number is its own place in the table: rows after it (the idle
 *  step) must never take it. */
export const COLD_START_STEP = "cold start: the app opens first, the daemon after, and the shell fills the window";
/** The idle step's name (`idleStep`). */
export const IDLE_STEP = "idle: with the app up and quiet for 15 s, the supervisor and the daemon each use under 2% of a core";

/** A plugin's Review on its OK card, a row of its own after the install (the controller's ruling, 2026-11-13: a red
 *  Review never again stops the install row and the rows that read its plugin). */
export const PLUGIN_REVIEW_STEP = "a plugin's Review on its OK card: with the reviewer role set, the report comes back from the internal job for that plugin, with its disclaimer, the card unchanged; the card then answered";

export const FULL_STEPS = [
  "first start: the app pairs and finishes setup",
  "a model key added through the app's methods",
  "a bot turn gets the fake provider's reply",
  "a plugin installs from a folder, its OK card approved; a plugin whose host.start says each starts at once with no call; a plugin trigger arms a routine and fires it",
  PLUGIN_REVIEW_STEP,
  "the bot calls the plugin's MCP tool",
  "a write to an ordinary folder lands with no card; one to a sensitive place raises a card, pressed, then lands; a Read of ~/.aws/credentials is refused with no card, an ordinary file reads",
  "the daemon restarts on the same home and boots",
  ...UI_STEPS.map((s) => `window: ${s}`),
  "after quit and reopen: the app registers the same answer key, and a card's Approve is pressed in the window",
  ...REOPEN_STEPS.map((s) => s.name),
  SHELL_STEP,
  OUTSIDE_STEP,
  STAGE_STEP,
  AGENT_STEP,
  EXAMPLE_NOTES_STEP,
  EXAMPLE_WEATHER_STEP,
  BUNDLED_TOOLS_STEP,
  TOOL_SETTING_STEP,
  CODE_TOOLS_STEP,
  FAILED_TURN_STEP,
  CARDS_STEP,
  WORKSHOP_STEP,
  TAB_FLASH_STEP,
  CHILD_STEP,
  NOTIFY_STEP,
  LISTEN_STEP,
  WEB_STEP,
  DRAG_STEP,
  REVIEW_STEP,
  SURFACE_COPY_STEP,
  CONVERSATION_COPY_STEP,
  STAGE_COPY_STEP,
  MOCHI_MAKER_STEP,
  MOCHI_FOLDER_STEP,
  BROWSER_STEP,
  OPENsky_BROWSER_STEP,
  APP_ACCESS_STEP,
  SMALL_WINDOW_STEP,
  STOP_CLICK_STEP,
  DEVICE_STEP,
  "each boot lists the bundled web tools within 5 s and offers them; an installed plugin's server lists too",
  "the bot's WebSearch reaches the fake search backend; nothing leaves the machine",
  "the bot's WebFetch reads a page the user gave or a search hit with no card, asks for an address it made up or a link it found on a page, and is refused a private address",
  "a folder-installed plugin's command hook fires on its event, fenced: no write outside its folders, no undeclared host",
  "a plugin's own API in its host half: a point's entries, call and watch; its synced store's keys, delete and watch; settings.watch; a note and a message into Alpha's conversation; its hooks on all eight events; removed with its data; turns: two plugins take one offered turn, never at once, and the holder's host process killed hands it on; streams: a host half and its page stream megabytes to each other, and a second plugin's point handler answers a caller with a stream",
  "the moss plugin CLI against the run's daemon: list, info, logs, pin refused for a folder plugin, restart, index list; install, disable, enable, update, remove, wrap skill-folder, dev add, list and remove; new and validate",
  "plugins from an index the user added and from npm: installed behind their OK cards; an update offered and applied on the user's click with no card; a pinned plugin offered none; an update that adds a trigger asks again on a card that says what changed",
  "a folder-installed plugin's stdio MCP server lists and answers, fenced: no write outside its folders, no undeclared host",
  "a plugin's own network: its granted host through its proxy and nothing else, no direct socket, no borrowed proxy; a pasted MCP config reaches the network, as its card says; a pasted MCP URL's tools list to the bot and answer it",
  API_AREAS_STEP,
  FEED_STEP,
  MANIFEST_FIELDS_STEP,
  CODE_ADAPTER_STEP,
  THIRD_PARTY_MODEL_STEP,
  OAUTH_SIGN_IN_STEP,
  SCHEDULED_ROUTINE_STEP,
  ARRIVALS_STEP,
  ADDONS_STEP,
  ARCHIVE_STEP,
  ACP_BACKEND_STEP,
  BUILDER_EXAMPLES_STEP,
  WORKSHOP_POINTS_STEP,
  BOT_RECORDS_STEP,
  // Lane RT's row: after every row it could renumber but the cold start and the idle row, which stays last.
  ROUTER_STEP,
  CODE_WALK_STEP,
  CODE_TURNS_STEP,
  RELEASE_INSTALL_STEP,
  RELEASE_BEHIND_STEP,
  RELEASE_AHEAD_STEP,
  // Lane MA's rows: MOSS, the bots app, on the real engine (the `moss` unit).
  ...MOSS_STEPS,
  // Lane HS's row, after RT's for the same reason.
  HOST_STEP,
  HOST_GAVE_UP_STEP,
  HOST_IDLE_STEP,
  CHARACTER_SCREEN_STEP,
  BOT_HOLD_STEP,
  NOTIFICATION_CLICK_STEP,
  BROWSER_HOST_STEP,
  SURFACE_COPY_HOST_STEP,
  // Lane SG's rows: the setup guide in both apps on a fresh home (the `setup` unit, setup-step.ts).
  ...SETUP_STEPS,
  // The session canvas's rows (spec revision 20, §9.5; the `canvas` unit, canvas-step.ts), before the two that stay last.
  ...CANVAS_STEPS,
  // Lane MA's MCP Apps rows (mcp-apps-step.ts; the `canvas` unit's shared home).
  ...MCP_APPS_STEPS,
  // Lane CA's rows: the start page, a start through the door, the corner control, "Open in MOSS" (the `canvas-app` unit, canvas-app-step.ts).
  ...CANVAS_APP_STEPS,
  // Lane XC's rows: two engines over the real link, a bot on one working on the other's files (the `computers` unit, computers-step.ts).
  ...COMPUTERS_STEPS,
  // Lanes MNL and MNM: the other computer's folder mounted in the bot's environment (the same unit, mount-step.ts).
  ...MOUNT_BASE_STEPS,
  // The unit's last rows, which restart both engines (computers-step.ts), after the mount rows so none of theirs changes its number.
  ...COMPUTERS_LAST_STEPS,
  // The key sync's rows (keys-sync-step.ts): after the unit's other rows, the last of them unpairs Beta.
  ...KEYS_SYNC_STEPS,
  // The Office plugin (office-step.ts; the `office` unit): its Sheets panel, a save from the Files preview, an export, a bot's tool call.
  ...OFFICE_STEPS,
  // The Media plugin (media-step.ts; the `media` unit): the Video panel.
  ...MEDIA_STEPS,
  // MOSS Editor (editor-step.ts; the `editor` unit): its panel opens with no fetch, a file edited and saved, the server's folder unchanged.
  ...EDITOR_STEPS,
  // A plugin's own server shown in its panel (outside-servers-step.ts; the `plugin-app` unit): after every row it could renumber but the cold start and the idle row.
  OUTSIDE_SERVERS_STEP,
  // A plugin's own spawned program (outside-spawns-step.ts; the `plugin-app` unit), right after it.
  OUTSIDE_SPAWNS_STEP,
  // The Creative plugin (creative-step.ts; the `creative` unit): the Vector, PDF and Design panels.
  ...CREATIVE_STEPS,
  // The device preview plugin against the real tool (preview-device-step.ts; the `preview-device` unit): a CI runner's own job.
  ...PREVIEW_DEVICE_STEPS,
  COLD_START_STEP,
  // Lane MR1's live-folder write rows (the `computers` unit, mount-step.ts): here so no row before them changes its number.
  ...MOUNT_WRITES_STEPS,
  // The microphone in MOSS Code (code-voice-step.ts; the `plugin-app` unit): here so no row before it changes its number.
  CODE_VOICE_STEP,
  // Both apps' own scroll bars (scroll-bars-step.ts; the `setup` unit's last row): here so no row before it changes its number.
  SCROLL_BARS_STEP,
  // The shell-choice rows (env-shell-step.ts; the `computers` unit, run after its restart row): here so no row before them changes its number.
  ...ENV_SHELL_STEPS,
  // A coding session moved between the two engines (move-session-step.ts; the `computers` unit, before its key rows): here for the same reason.
  ...MOVE_SESSION_STEPS,
  // A coding session's own approval level (session-level-step.ts; the `plugin-app` unit): here for the same reason.
  SESSION_LEVEL_STEP,
  // Files with a message (session-files-step.ts; the `plugin-app` unit): likewise.
  SESSION_FILES_STEP,
  // The answers of its permission card (card-answers-step.ts; the `plugin-app` unit): here for the same reason.
  CARD_ANSWERS_STEP,
  // MOSS Code's Settings window (code-settings-step.ts; the `plugin-app` unit): here for the same reason.
  CODE_SETTINGS_STEP,
  // Its context card (context-card-step.ts; the `plugin-app` unit): likewise.
  CONTEXT_CARD_STEP,
  // A chat (chat-step.ts; the `plugin-app` unit): likewise.
  CHAT_STEP,
  // A talk with a session, aloud (talk-step.ts; the `plugin-app` unit): likewise.
  TALK_STEP,
  // A terminal its agent opened (agent-terminal-step.ts; the `plugin-app` unit): likewise.
  AGENT_TERMINAL_STEP,
  // A card that comes while they hold something in a full panel (card-while-held-step.ts; the `plugin-app` unit): likewise.
  CARD_WHILE_HELD_STEP,
  // A command of a reply the person runs (run-line-step.ts; the `plugin-app` unit): likewise.
  RUN_LINE_STEP,
  // A question half answered while they look at another session (question-kept-step.ts; the `plugin-app` unit): likewise.
  QUESTION_KEPT_STEP,
  // Its text size, kept by the app opened again (text-size-step.ts; the `plugin-app` unit): likewise.
  TEXT_SIZE_STEP,
  // "Relaunch to update" in the sidebar (update-row-step.ts; the `reopen` unit): likewise.
  UPDATE_ROW_STEP,
  // The upgrade pair's old half leaves a bot's memory note, a routine on a schedule and a pairing (upgrade-kept-step.ts; the
  // chain's, recorded "not run" in any run but --keep-state): just before the idle row, which stays last.
  ...KEEP_STEPS,
  IDLE_STEP,
] as const;

/** The upgrade run's steps (--upgrade-from), in the order they run. */
export const UPGRADE_STEPS = [
  "upgrade cold start: the app opens first on the old home, the daemon after, and the shell fills the window",
  "the old run's model key works with no re-entry",
  "the old conversation is listed and opens in MOSS: the default bot's record is on the old conversation, the engine's page of it holds the old turns, and MOSS (the bots app, beside MOSS Code) draws them in her conversation; the old run's code sessions, if any, are listed for MOSS Code",
  "a new turn runs on the upgraded home",
  "the old run's plugin is still installed and its tool answers, with no new OK card",
  "a fenced write still raises an approval card, then lands",
  "the bundled web tools and the old plugin's server list within 5 s, and the first turn offers them",
  "a setting the old run changed is still set",
  "an \"Always allow\" the old build saved still answers the same call (asking again is acceptable; an error is not)",
  "a bundled plugin this build parks (the web companion, on in the old run) is listed as not available, its switch kept on, with no card",
  "the daemon trusts the state the old build signed (plugin registry, device key)",
  // After the rows above, so none of theirs changes its number: a bot's memory, its schedule and a pairing (upgrade-kept-step.ts).
  ...UPGRADE_KEPT_STEPS,
] as const;

/** The upgrade run's steps over a state the old install's own run left (the build before the rename): the one-time
 *  copy (spec §12, item 125). This build starts on a fresh home beside the old one, offers the copy on the core's own
 *  card, takes the press and restarts into the copy; the keys don't come over (they stay in the old install's
 *  Keychain service, which MOSS never reads), and the old home is left byte for byte as it was. */
export const COPY_UPGRADE_STEPS = [
  "upgrade cold start: the app opens first on a fresh home beside the old install's, the daemon after, and the shell fills the window",
  "the copy from the old install's home is offered on the core's own card, taken on the press, and swapped in at the restart",
  "the old run's model key does not come over: the notice names it, it isn't signed in, and it works once entered again",
  // Lane SG: an existing home that works is set up (the engine's setup.state), and the setup guide doesn't open over it.
  "the upgraded home is set up once its key is in again: the engine's setup.state is ready, its default model the key's provider's (the old home's named default kept when that provider is had, else the provider's recommended model), and the app doesn't open the setup guide over it",
  "the old conversation is listed and opens in MOSS: the default bot's record is on the old conversation, the engine's page of it holds the old turns, and MOSS (the bots app, beside MOSS Code) draws them in her conversation; the old run's code sessions, if any, are listed for MOSS Code",
  // Lane BT's: the bots the old home recorded, after the move (bot-move-upgrade-step.ts).
  BOT_MOVE_UPGRADE_STEP,
  "a new turn runs on the upgraded home",
  "the old run's plugin is still installed, asks for its OK again once (its files were updated), and its tool answers",
  "a fenced write still raises an approval card, then lands",
  "the bundled web tools and the old plugin's server list within 5 s, and the first turn offers them",
  "a setting the old run changed is still set",
  "an \"Always allow\" the old build saved still answers the same call (asking again is acceptable; an error is not)",
  "a bundled plugin this build parks (the web companion, on in the old run) is listed as not available, its switch kept on, with no card",
  "the daemon trusts the state the old build signed (plugin registry, device key)",
  "the old install's home is byte for byte what it was",
] as const;

/** What a row another lane runs says when nothing recorded it (elsewhere.ts fills it: kept apart so the table's names import
 *  nothing of who runs them). */
export const ELSEWHERE_NOTES = new Map<string, string>();

/** A step's number (1-based) in `steps` by its exact name; throws for a name the table doesn't have. */
export function stepNumber(steps: readonly string[], name: string): number {
  const i = steps.indexOf(name);
  if (i < 0) throw new Error(`no step named "${name.slice(0, 60)}…"`);
  return i + 1;
}

/** The table a run prints: exactly one row per step of `steps` (or only step `only`, for a cold-start-only run), in
 *  order. A step nothing recorded reads BLOCKED "not reached"; a step recorded more than once (two steps took the same
 *  number: a harness bug) reads FAIL and names every result, so the clash shows instead of one row silently replacing
 *  another; a result for a number outside the table is dropped. */
export function finishTable(recorded: readonly Row[], steps: readonly string[], only?: number | readonly number[]): Row[] {
  const keep = only === undefined ? undefined : new Set(typeof only === "number" ? [only] : only);
  const out: Row[] = [];
  for (let n = 1; n <= steps.length; n++) {
    if (keep !== undefined && !keep.has(n)) continue;
    const mine = recorded.filter((r) => r.n === n);
    const name = steps[n - 1]!;
    if (mine.length === 0) out.push({ n, name, status: "BLOCKED", detail: ELSEWHERE_NOTES.get(name) ?? "not reached" });
    else if (mine.length === 1) out.push(mine[0]!);
    else out.push({ n, name, status: "FAIL", detail: `harness: step ${n} was recorded ${mine.length} times: ${mine.map((r) => `${r.status}: ${r.detail}`).join(" | ")}`.slice(0, 600) });
  }
  return out;
}

/** The first table row of the window steps (UI_STEPS[0]); the full run's UI phase records them from here. */
export const UI_FIRST_ROW: number = FULL_STEPS.findIndex((s) => s === `window: ${UI_STEPS[0]}`) + 1;
/** `--only-ui [indexes]`: which window steps run, by their place in UI_STEPS (comma-separated; default the Plugins page's, 12).
 *  Throws on a number outside the list. */
export function parseOnlyUi(arg: string | undefined): number[] {
  const text = arg === undefined || arg.startsWith("--") ? "12" : arg;
  const out = [...new Set(text.split(",").map((t) => Number(t.trim())))].sort((a, b) => a - b);
  for (const n of out) if (!Number.isInteger(n) || n < 0 || n >= UI_STEPS.length) throw new Error(`--only-ui takes window step numbers 0 to ${UI_STEPS.length - 1}, not "${text}"`);
  return out;
}
/** The table rows of those window steps. */
export const uiRowNumbers = (indexes: readonly number[]): number[] => indexes.map((i) => UI_FIRST_ROW + i);
