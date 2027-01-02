// The app's door for its parts' calls to the core (spec §5.5, F2 of the general-capabilities contract: "no door checks a
// plugin's id"). A part reaches the daemon on its plugin's `layer` connection, which refuses the core's settings, the
// user layers and the user-only methods; the calls in this table go on the app's own connection instead, each allowed by
// a capability the CALLING PART'S PLUGIN holds (`runtime.capabilitiesOf`, from the main process's own record of the
// mount, never from the page), whichever plugin it is: the bundled tree's parts hold theirs because their manifests list
// them and the build grants them, and a third party's because the user said yes on its OK card. No part id, plugin id or
// child id decides a call here.
//
// A part whose plugin lacks the capability is not let through: a method the `layer` role has (`bot.setUserLayer`,
// `plugin.install`, `session.diff`…) goes to the layer door as before, where the core applies its own rules (and raises
// a card where it does); any other is refused with the capability it needs. A method the table doesn't name isn't its
// business: the layer door, as for any part.
//
// Dispositions:
//   read      a read.
//   gesture   a call that counts only inside the user's own key press or click in that frame (the SendGate), for every
//             holder, one call per press.
//   card      trust-changing (levels, devices, the main computer): never on this route, whoever asks.
//   unserved  the daemon has no such method.
// `card.answer` and `card.confirm` are on no list: a card is answered only on the sealed path. A part's OWN plugin's
// settings are not here: every part reads and writes them through the plugin API (`settings.get`/`set`, the core's
// `plugin.layer.call`), at every scope, as its host half does.
import { LEVELS, NOT_A_SETTING, PLAN_KEEP, PLAN_QUESTION, PLAN_START, RECENT_FOLDERS_MAX, SessionId, TopPluginId, allowedMethods, dataKindOfSession, kindCapability, type ChatReach, type SessionKind } from "@waifucave/moss-protocol";
import { withImplied } from "@waifucave/moss-plugin-sdk";
import { displayText } from "@waifucave/moss-plugin-sdk/plain";
import type { UpdateView } from "../update-row";
import { resend } from "./resend";
import { messageAction } from "./message-action";
import { startCall, START_CALLS } from "./start-calls";
import { sessionExport } from "./session-export";
import { startOver } from "./start-over";
import { BESIDE_CALLS, besideCall } from "./beside-calls";
import { MOVE_CALLS, moveCall } from "./move-calls";
import { PROJECT_CALLS, projectCall } from "./project-calls";
import { ROUTINE_CALLS, routineCall } from "./routine-calls";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve as resolvePath, sep } from "node:path";
/** The bundled tree whose notices are the app's own: never muted. */
const MOSS_TREE = "moss";
/** The bundled MOSS Settings part: the one part the settings list's calls are served to (below). The one bundled id this
 *  door names: `app.settings` is a capability any plugin may hold behind its OK card, and the list reaches every setting
 *  (the level, keys, tools, the relay), so the list is the app's own Settings page's alone. */
export const SETTINGS_PART = "moss/settings";
/** A computer in use by a bot or a session: MOSS's own parts' alone, as the pictures are of the person's screen. */
const WORK_CALLS: ReadonlySet<string> = new Set(["screen.works", "screen.work", "screen.take", "screen.giveBack"]);
/** The one settings list's calls (G1): served to the settings part only. */
export const SETTINGS_LIST_CALLS: ReadonlySet<string> = new Set(["settings.list", "settings.choices", "settings.icon", "settings.set", "settings.openFile", "reads.list", "reads.deny", "reads.remove", "coding.list", "coding.get", "coding.set", "others.look", "others.take"]);

export type Disposition = "read" | "gesture" | "card" | "unserved";

/** The capabilities that gate this door (catalog: `packages/plugin-sdk/src/catalogs/capabilities.ts`). */
export const APP_SETTINGS = "app.settings";
export const BOTS_EDIT = "bots.edit";
export const PLUGINS_READ = "plugins.read";
export const PLUGINS_MANAGE = "plugins.manage";
export const TOOLS_PERMISSIONS = "tools.permissions";
export const ACCOUNT_READ = "account.read";
export const DEVICES_MANAGE = "devices.manage";
export const DEVICES_RELAY = "devices.relay";
export const COMMANDS_RUN = "commands.run";
export const USER_SEND = "user.send";
export const SESSIONS_START = "sessions.start";
export const SESSIONS_READ = "sessions.read";
export const SESSIONS_DELETE = "sessions.delete";
export const SESSIONS_WORK = "sessions.work";
export const DATA_DELETE = "data.delete";
export const SCREEN_REMOTE = "screen.remote";

export interface TreeCall {
  disposition: Disposition;
  /** The capability the caller's plugin must hold: one name, or a function of the params that names the one the call's
   *  shape needs, or a list of which any one will do (the call itself then holds each to its own reach). Absent on a
   *  `read`/`gesture` call: no capability (each such call says why). */
  needs?: string | readonly string[] | ((params: unknown) => string | readonly string[]);
  /** Every one of these, as well as `needs` (an archived session, whose kind the previous app didn't keep, is read
   *  with both kinds' capabilities). */
  needsAll?: readonly string[];
  /** Reads by kind (spec revision 19, §3.6): the session the params name (`id` or `session`) decides the capability,
   *  `kindCapability("conversation.*", <its kind>)`: `sessions.read` for a code session, `conversation.read` for a bot's
   *  conversation. Main asks the core for the session on its own connection; `needs` lists both, so only a holder of
   *  one of them gets that far. */
  byKind?: true;
  /** How MOSS's own agent does the same when asked in a chat: for a call this app answers itself. One of the engine's says it in the protocol
   *  (`defineMethod`'s `chat`). A change with neither fails packages/core/test/settings-list/chat-reach.test.ts. */
  chat?: ChatReach;
}

const READ: Disposition = "read";
const GESTURE: Disposition = "gesture";
const read = (needs: TreeCall["needs"]): TreeCall => ({ disposition: READ, needs });
const press = (needs: TreeCall["needs"]): TreeCall => ({ disposition: GESTURE, needs });

/** The two capabilities a session's reads are by kind (`kindCapability`'s for `conversation.*`). */
const KIND_READS = [kindCapability("conversation.*", "sessions"), kindCapability("conversation.*", "bots")] as const;
const SESSION_READ: TreeCall = { disposition: READ, needs: KIND_READS, byKind: true };
const ARCHIVE_READ: TreeCall = { disposition: READ, needsAll: KIND_READS };

export const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Which of `ui.set`'s shapes a call is: a bot's tab lists (`editorListParams`) or the look (`settingsParams`). Decided
 *  from the params alone; each shape is checked again whole. */
export function uiSetShape(params: unknown): "lists" | "look" {
  const keys = Object.keys(obj(obj(params).patch));
  return keys.length === 1 && keys[0] === "lists" ? "lists" : "look";
}

/** The pick uses each capability gives. */
export type PickUse = "plugin.install" | "plugin.dev.add" | "agent.start" | "session.addFolder";
const PICK_USES: Readonly<Record<string, readonly PickUse[]>> = {
  [PLUGINS_MANAGE]: ["plugin.install", "plugin.dev.add"],
  // A new session's folder (spec §9.4): the person picks it in main's own dialog; the page holds only the token.
  [SESSIONS_START]: ["agent.start"],
};

/** A `plugin.settings.*` call that names a bot, from a holder of `bots.edit`, is a bot's Edit page's (its own bot's
 *  plugin only, the bot named to the core for a per-bot value); any other is a plugin's page in Settings › Plugins (any
 *  plugin's, with `plugins.read` / `plugins.manage`; a bot the page names is dropped there). */
const namesBot = (params: unknown): boolean => obj(params).bot !== undefined;

/** What the Plugins page's calls need: reads `plugins.read`, acts `plugins.manage` (which carries `plugins.read`). */
const PLUGINS_READS = ["plugin.list", "plugin.get", "plugin.ui", "plugin.index.list", "plugin.index.search", "plugin.connector.list", "plugin.auth.list", "plugin.dev.list", "plugin.grant.list", "command.list", "notify.mutes"] as const;
const PLUGINS_ACTS = [
  "plugin.install", "plugin.remove", "plugin.update", "plugin.pin", "plugin.restart", "plugin.index.add", "plugin.index.remove", "plugin.auth.signIn", "plugin.auth.signOut",
  "plugin.dev.add", "plugin.dev.remove", "plugin.dev.renew", "plugin.grant.remove", "plugin.setScope", "plugin.setPlace", "plugin.setComputers", "plugin.confirmAdult", "notify.setMuted", "plugin.setEnabled",
] as const;
/** The methods whose params are shaped as the Plugins page's (`pageParams`). */
const PAGE_METHODS: ReadonlySet<string> = new Set<string>([...PLUGINS_READS, ...PLUGINS_ACTS, "plugin.settings.get", "plugin.settings.set"]);

export const TREE_CALLS: Readonly<Record<string, TreeCall>> = {
  // MOSS's own settings: the look, the theme, the language; the layout lists, read (by `bots.edit` too: a bot's tab
  // lists are merged into them); which filler of each one-at-a-time point is active (§5.4: only the user's press in a
  // picker changes it).
  "ui.settings": read([APP_SETTINGS, BOTS_EDIT]),
  // Two shapes, each by its own capability and each the user's press: the look's keys (`settingsParams`, `app.settings`),
  // one bot's tab lists (`editorListParams`, `bots.edit`).
  "ui.set": press((p) => (uiSetShape(p) === "lists" ? BOTS_EDIT : APP_SETTINGS)),
  "point.active.list": read(APP_SETTINGS),
  "point.active.set": press(APP_SETTINGS),
  // Another plugin's settings (Settings › Plugins: `plugins.read` reads, `plugins.manage` writes; a secret never through
  // a page), or the edited bot's own plugin's at bot scope (`bots.edit`: main checks the id is a bot's).
  "plugin.settings.get": read((p) => (namesBot(p) ? [BOTS_EDIT, PLUGINS_READ] : PLUGINS_READ)),
  "plugin.settings.set": press((p) => (namesBot(p) ? [BOTS_EDIT, PLUGINS_MANAGE] : PLUGINS_MANAGE)),
  // A bot's user layer, with `bots.edit` (`userLayerWhy`).
  "bot.setUserLayer": press(BOTS_EDIT),
  // "Try again" on a turn that ended in an error: main reads that session's log and sends the user's own message that
  // began the failed turn again, as the user (`resend.ts`): less than `user.send` (no words of the part's).
  "session.resend": press("user.send"),
  // A plugin's small button in a message's row: no capability. Main finds the entry among the active entries of the
  // `conversation.message.action` spot THE CALLING PART DECLARES (none: refused) and runs that plugin's own handler, which
  // chose to contribute it, with `{ session, seq }` only (`message-action.ts`).
  "conversation.messageAction": { disposition: GESTURE, chat: NOT_A_SETTING.talk },
  // A session's reads, by the kind of the session named (`byKind`): its changes, outputs, context use and connectors.
  // The archive (the previous app's sessions, whose kind isn't kept): both kinds' capabilities.
  // The person's coding sessions by words said in them (MOSS Code's search window).
  "session.search": read(SESSIONS_READ),
  "session.diff": SESSION_READ,
  "session.outputs": SESSION_READ,
  "session.context": SESSION_READ,
  // Made for the person by the light model, nothing sent and nothing changed; it costs a little, so only a part that works on sessions asks.
  "session.pins": SESSION_READ,
  "session.nextMessages": { disposition: READ, needs: SESSIONS_WORK },
  "session.labels": { disposition: READ, needs: SESSIONS_WORK },
  // Which plugins' panels the window shows: nothing comes back and nothing starts; those still waiting come up in that order.
  "plugin.shown": { disposition: READ, needs: SESSIONS_WORK },
  "session.connectors": SESSION_READ,
  // What the session's message box can do: its agent's commands, whether a message joins the running turn, what still waits.
  "session.offers": SESSION_READ,
  // And its folder's and its tasks': what it changed, its branches, the lines between the changes, what runs beside it.
  "session.changes": SESSION_READ,
  "session.diffLines": SESSION_READ,
  "session.turnChanges": SESSION_READ,
  "session.branches": SESSION_READ,
  "session.tasks": SESSION_READ,
  "session.taskSteps": SESSION_READ,
  "session.taskOutput": SESSION_READ,
  // The messages its files can go back to, and what one does to each file, before the person says yes.
  "session.points": SESSION_READ,
  "session.pointLook": SESSION_READ,
  "session.servers": SESSION_READ,
  // What the person does with them, each their own press: another branch, a pull request with their own GitHub sign-in, a task
  // stopped or cleared (`sessions.work`). A file marked as seen is only the person's place: a reader of the session may.
  "session.switchBranch": press(SESSIONS_WORK),
  "session.createPr": press(SESSIONS_WORK),
  "session.unlinkPr": press(SESSIONS_WORK),
  // "Sign in" on a connector of the session: the engine starts it and has main open the page; the part never sees the address.
  "session.connectorSignIn": press(SESSIONS_WORK),
  "session.stopTask": press(SESSIONS_WORK),
  // The conversation made short, a waiting message of theirs taken back or sent now: each their own press.
  "session.compact": press(SESSIONS_WORK),
  "session.takeBack": press(SESSIONS_WORK),
  "session.sendWaiting": press(SESSIONS_WORK),
  // The talk that is open (the person speaks with a session aloud): the box and the session's row show it, and a press there ends it.
  "talk.list": read(SESSIONS_READ),
  "talk.end": press(SESSIONS_WORK),
  // The switch, from the page of the plugin that listens: a plugin that may send as the person is one that can open a talk.
  "talk.allow": press(USER_SEND),
  // Another folder for the session to work in, picked in main's own dialog (`addFolder`); and one of those taken back.
  "session.addFolder": press(SESSIONS_WORK),
  // How its agent answers, by the name of a style there is.
  "session.setStyle": press(SESSIONS_WORK),
  "session.setCompactAt": press(SESSIONS_WORK),
  "session.setManyAgents": press(SESSIONS_WORK),
  // The folder's files back to before one of their messages, after the box showed what that does.
  "session.goBack": press(SESSIONS_WORK),
  // And the one it goes on in instead of its own.
  "session.changeFolder": press(SESSIONS_WORK),
  "session.removeFolder": press(SESSIONS_WORK),
  "session.clearTasks": press(SESSIONS_WORK),
  // The person's own list: a session renamed, pinned, archived or taken back.
  "session.organize": press(SESSIONS_WORK),
  // Closing a private chat deletes it: the window asked, and the press is the person's answer.
  "session.closePrivate": press(SESSIONS_WORK),
  // An answer pinned under it, or taken off.
  "session.pin": press(SESSIONS_WORK),
  // The card an agent left as its turn ended, put away.
  "session.putAway": press(SESSIONS_WORK),
  // The session the person has open is read; it changes nothing but its mark in the list, and comes without a press.
  "session.read": read(SESSIONS_READ),
  // One session's own switches: its environment stays awake for it, a plugin off for it.
  "session.keepAwake": press(SESSIONS_WORK),
  "session.setPlugin": press(SESSIONS_WORK),
  "session.markSeen": press(SESSIONS_READ),
  // A file the session delivered, opened in its usual app or shown in its folder: the person's own press.
  "session.outputOpen": press(SESSIONS_WORK),
  // A file a reply listed: opened or shown in its folder at the press; whether it is still there is a read (`listing` below).
  "session.replyFileOpen": press(SESSIONS_WORK),
  "session.folderOpen": press(SESSIONS_WORK),
  // The library, over every coding session: its list, a small preview and one file to show are reads (what is in a file asks for
  // `files` too); a file is opened at the press.
  "library.list": { ...read(SESSIONS_READ), chat: NOT_A_SETTING.session },
  "library.preview": { ...read(SESSIONS_READ), needsAll: ["files"], chat: NOT_A_SETTING.session },
  "library.read": { ...read(SESSIONS_READ), needsAll: ["files"], chat: NOT_A_SETTING.session },
  "library.own": { ...read(SESSIONS_READ), chat: NOT_A_SETTING.session },
  "library.place": { ...read(SESSIONS_WORK), needsAll: ["files"], chat: NOT_A_SETTING.session },
  "library.open": { ...press(SESSIONS_WORK), chat: NOT_A_SETTING.session },
  // The space the kept files take, and how many are still being copied: the library page and the devices' settings show it.
  "library.space": { ...read([SESSIONS_READ, "devices.read"]), chat: NOT_A_SETTING.session },
  "library.remove": { ...press(SESSIONS_WORK), chat: NOT_A_SETTING.session },
  "session.programs": read(SESSIONS_WORK),
  // The session as a file, where the person puts it in main's own save dialog (`session-export.ts`): what a reader of it sees.
  "session.export": { ...press(SESSIONS_READ), chat: NOT_A_SETTING.session },
  // A fresh session beside this one, with its agent, model and folder (`start-over.ts`).
  "session.startOver": { ...press(SESSIONS_WORK), chat: NOT_A_SETTING.session },
  // A session moved to another of the person's environments (`move-calls.ts`): begun, chosen for and given up by the person's own
  // press; what may go along comes as names and ids of this door's, never paths. MOSS's own parts' only.
  "session.move": press(SESSIONS_WORK),
  "session.moveStatus": read(SESSIONS_READ),
  "session.moveGo": press(SESSIONS_WORK),
  "session.moveStop": press(SESSIONS_WORK),
  "session.moveCopy": press(SESSIONS_WORK),
  // A side chat beside a session, and a new session that goes on from one of its answers (`beside-calls.ts`): each the person's press.
  "session.sideChat": press(SESSIONS_WORK),
  "session.branch": press(SESSIONS_WORK),
  // The question a session's agent waits on, skipped by the person's own press (the engine's `session.answer` with `skipped`, which takes it from the
  // person alone). MOSS's own parts' only.
  "session.skipQuestion": { ...press(SESSIONS_WORK), chat: NOT_A_SETTING.talk },
  // A finished plan started or sent back with words, and the level it goes on with: the person's own press, on MOSS Code's own card.
  "session.answerPlan": { ...press(SESSIONS_WORK), chat: NOT_A_SETTING.talk },
  "session.planThen": { ...press(SESSIONS_WORK), chat: NOT_A_SETTING.session },
  "session.answerProposal": press(SESSIONS_WORK),
  // A command an agent wrote in its reply, run in a terminal of its session: the person's own press on that block, and the engine runs what stands
  // there. MOSS's own parts' only.
  "terminal.runLine": press(SESSIONS_WORK),
  "archive.history": ARCHIVE_READ,
  "archive.list": ARCHIVE_READ,
  // The account MOSS is signed in with: its name and email.
  "account.status": read(ACCOUNT_READ),
  // The models a session or a bot can be set to, with whether each provider is signed in (the catalog, no session's data).
  "models.list": read(["sessions.read", "bots.read"]),
  "computer.list": read("computers.read"),
  // A new session (spec §9.4): the coding agents plugins bring, with what this computer has; and starting one, the
  // person's own press, in a folder they picked in main's dialog (a pick token, `agentStart`), with no prompt.
  "agent.backends": read(SESSIONS_READ),
  "agent.start": press(SESSIONS_START),
  // Where it starts (`start-calls.ts`): the folders of an environment and the person's GitHub repositories, as tokens and
  // names, never paths; a clone begun or stopped by the person's own press, and how it goes.
  "agent.folders": read((p) => (obj(p).for === "session.addFolder" ? SESSIONS_WORK : SESSIONS_START)),
  "agent.repositories": read(SESSIONS_START),
  "agent.clone": press(SESSIONS_START),
  "agent.cloneStatus": read(SESSIONS_START),
  "agent.cloneStop": press(SESSIONS_START),
  "agent.listOutside": { ...press(SESSIONS_START), needsAll: [SESSIONS_READ] },
  "agent.adoptOutside": { ...press(SESSIONS_START), needsAll: [SESSIONS_READ] },
  "agent.finishProject": { ...press(SESSIONS_START), needsAll: [SESSIONS_READ] },
  // The person's coding projects (`project-calls.ts`): made and changed by their own press; a folder comes as a pick token.
  "projects.list": read(SESSIONS_READ),
  "projects.get": read(SESSIONS_READ),
  "projects.openSession": read(SESSIONS_READ),
  "projects.create": { ...press(SESSIONS_START), needsAll: [SESSIONS_READ] },
  "projects.edit": { ...press(SESSIONS_START), needsAll: [SESSIONS_READ] },
  "projects.tell": { ...press(SESSIONS_START), needsAll: [SESSIONS_READ] },
  "projects.moveSession": { ...press(SESSIONS_START), needsAll: [SESSIONS_READ] },
  // Their coding routines (`routine-calls.ts`), the same way.
  "coderoutines.list": read(SESSIONS_READ),
  "coderoutines.get": read(SESSIONS_READ),
  "coderoutines.openRun": read(SESSIONS_READ),
  "coderoutines.create": { ...press(SESSIONS_START), needsAll: [SESSIONS_READ] },
  "coderoutines.edit": { ...press(SESSIONS_START), needsAll: [SESSIONS_READ] },
  "coderoutines.delete": { ...press(SESSIONS_START), needsAll: [SESSIONS_READ] },
  "coderoutines.runNow": { ...press(SESSIONS_START), needsAll: [SESSIONS_READ] },
  "coderoutines.stop": { ...press(SESSIONS_START), needsAll: [SESSIONS_READ] },
  // What a start page offers before a session exists (spec revision 20, §9.5): the models and efforts of an agent, and what
  // the person started last (the folders never reach the page: `ui.pick {recent}` gives them as tokens).
  // "Open in MOSS" (spec revision 20, §9.5): the person's press opens a place in the other program (this app is MOSS Code; the
  // other is MOSS: a bot's conversation or its window), started by the engine when it isn't running. `shell.control`, and the
  // read of what it names (a bot: `bots.read`, checked in `openIn`).
  "app.openIn": press("shell.control"),
  // The setup guide again, from Settings (MOSS Code has no other door on Windows and Linux): the person's press, from a holder of
  // `app.settings`. It opens the app's own core page; the part is told nothing.
  "app.openSetup": { ...press(APP_SETTINGS), chat: NOT_A_SETTING.opens },
  // "What's new" after an update (`news.ts`): whether there is any, and its release's page opened in the person's browser on their press.
  "app.news": read("shell.control"),
  "app.openNews": { ...press("shell.control"), chat: NOT_A_SETTING.opens },
  // The sidebar's "Relaunch to update" (`update-row.ts`): where a downloaded update stands, and the person's own press that installs it.
  "app.update": read("shell.control"),
  "app.installUpdate": { ...press("shell.control"), chat: NOT_A_SETTING.opens },
  "agent.options": read(SESSIONS_START),
  "agent.recent": read(SESSIONS_START),
  "plugin.logs": read("logs.read"),
  // Settings' Tools tab: what each plugin tool may do and the card rules saved for one bot. A value decides whether a
  // card is raised at all, so setting one or taking one back is the user's own press.
  "tool.permissions": read(TOOLS_PERMISSIONS),
  "tool.setPermission": press(TOOLS_PERMISSIONS),
  // Off, on demand or always on (lane TS): what a model is offered is the user's own press, the same capability and gesture.
  "tool.setAvailability": press(TOOLS_PERMISSIONS),
  "tool.takeBackRule": press(TOOLS_PERMISSIONS),
  // Main's own dialog, for the use the page names: `plugins.manage`'s folders (an install, a development folder). The token is redeemable by that one use only.
  "ui.pick": { ...press((p) => PICK_USES_FOR(obj(p).use)), chat: { hand: "pluginFromFile" } },
  // The app's own key dialog for one plugin's one secret setting or `api-key` sign-in: any plugin's with
  // `plugins.manage`, the edited bot's own plugin's settings with `bots.edit` (`secret`). The key never passes the part.
  "ui.secret": { ...press([PLUGINS_MANAGE, BOTS_EDIT]), chat: { tool: "Secrets" } },
  ...Object.fromEntries(PLUGINS_READS.map((m) => [m, read(PLUGINS_READ)])),
  // What the user does to plugins, each by their own press; a removal, an update, a sign-out and a renewal stay on a
  // sealed card for every holder (`pageParams` sets `card`), and an install lands behind the installed plugin's own OK card.
  ...Object.fromEntries(PLUGINS_ACTS.map((m) => [m, press(PLUGINS_MANAGE)])),
  // Needs a card (spec §5.5: sensitive changes are a sealed card from every layer).
  "computer.setLevel": { disposition: "card" },
  // The devices page: showing or entering a pairing code, cancelling and removing a device are the user's own
  // press in the page's frame (`devices.manage`). Adding a device is the engine's sealed card, raised by the engine itself the moment a
  // pairing reaches its four words (the host draws them), and removing one is the card `device.revoke` raises: nothing
  // here applies either. `device.pair.confirm` is not this door's at all (`NEVER`): there is nothing for a page to confirm. Settings stays
  // open while a card raised from it waits.
  "device.pair.begin": press(DEVICES_MANAGE),
  "device.pair.join": press(DEVICES_MANAGE),
  "device.pair.cancel": press(DEVICES_MANAGE),
  "device.revoke": press(DEVICES_MANAGE),
  // This environment leaving, and a device it alone had removed coming back: each on the engine's own card, as a removal is.
  "device.leave": press(DEVICES_MANAGE),
  "device.addBack": press(DEVICES_MANAGE),
  // A device's name, by the person's own press: a name is no grant, so no card (protocol/src/devices.ts, `change: "core"`).
  "device.rename": press(DEVICES_MANAGE),
  // Making a computer the main one (lane XC 5c): the person's own press asks, and the engine decides on its own sealed
  // card ("Make this computer the main computer?", raised by that computer itself: `main.set` answers `applied: false`
  // with its card, here or on the other computer). As with removing a device, nothing here applies it.
  "main.set": press(DEVICES_MANAGE),
  // Which relay the links use (spec §8.3): reading it, and the person's own choice of n0's relays, none, or a server of their own.
  // Its own capability, apart from `devices.manage`: a relay of someone's choosing learns which devices are online and from where, and can
  // drop traffic, and the plugin's OK card says so (`devices.relay`). Nothing in the engine can tell a plugin's frame from the user's own
  // (main's connection calls as the user), so this door is the gate.
  "device.relay.get": read(DEVICES_RELAY),
  "device.relay.set": press(DEVICES_RELAY),
  // The deletion lane: asking to delete is the person's own press in the frame; the deletion itself is the engine's
  // sealed card (it names what goes and what stays), which no part can answer. A code session (`sessions.delete`); the
  // account and everything MOSS keeps here (`data.delete`); a bot (`bots.edit`, as its other changes).
  "session.delete": press(SESSIONS_DELETE),
  "account.delete": press(DATA_DELETE),
  // The waifucave account's sign-in and sign-out, through the same door for the same parts (the settings part's `data.delete`),
  // each the person's own press. A sign-in's page is opened by main in the person's browser (https only; the part is told only
  // that it opened); signing out raises no card, as the engine takes it from the app's own connection.
  "account.signIn": press(DATA_DELETE),
  "account.signOut": press(DATA_DELETE),
  "home.erase": press(DATA_DELETE),
  "bot.delete": press(BOTS_EDIT),
  // Another of the person's own computers' screen (the Screen panel): role app and userOnly (protocol/src/screen.ts), so the core carries
  // them only to the person's own paired computer over the link; the watched computer's own consent is unchanged. The list of displays and
  // the stop are reads; starting to watch is the person's own press on a display's Watch (the panel starts one nowhere else).
  "screen.remote.displays": read(SCREEN_REMOTE),
  "screen.remote.watch": press(SCREEN_REMOTE),
  "screen.remote.stop": read(SCREEN_REMOTE),
  // Who uses a computer now, with the newest picture they took there, and that screen taken over through this window's own watch and given back: MOSS's own
  // parts' alone (`WORK_CALLS`, routeCall). Taking is no second press: it goes through a watch, which only the person's own press
  // began. Giving back is none either: the page going away does it too.
  "screen.works": read(SCREEN_REMOTE),
  "screen.work": read(SCREEN_REMOTE),
  "screen.take": read(SCREEN_REMOTE),
  "screen.giveBack": read(SCREEN_REMOTE),
  // The Settings row for the two macOS grants of MOSS Screen, the program that shares this computer's screen (role app and userOnly,
  // protocol/src/screen.ts): the state is a read that never raises a macOS prompt, and `screen.ask` is the person's own press on Allow…,
  // the one call that does. The settings part holds `app.settings`; no other capability opens either.
  "screen.permissions": read(APP_SETTINGS),
  "screen.ask": press(APP_SETTINGS),
  // The one settings list (G1, protocol/src/settings-list.ts; role app and userOnly): the settings part reads every environment's
  // entries and a long choice list, and changes one entry on the person's own press. The engine holds each entry to its owner's
  // rule. Served to the bundled settings part alone (`SETTINGS_PART`, routeCall), never to another holder of `app.settings`;
  // a page's `confirmed` is never taken for a level: a raise to Fully automatic is confirmed by main's own dialog (`confirmFullyAutomatic`).
  // Only the local model's fresh download takes the answer given in its row (`settingsSet`).
  "settings.list": read(APP_SETTINGS),
  "settings.choices": read(APP_SETTINGS),
  "settings.icon": read(APP_SETTINGS),
  "settings.set": press(APP_SETTINGS),
  // The files bots and coding sessions may not read (Settings, Private files; role app, userOnly and windowOnly): the settings part's alone too.
  "reads.list": read(APP_SETTINGS),
  "reads.deny": press(APP_SETTINGS),
  "reads.remove": press(APP_SETTINGS),
  // The settings file in the person's own editor (Settings, Account): their press.
  "settings.openFile": press(APP_SETTINGS),
  // What MOSS's coding agent is told of each project, and what it noted (Settings, Coding): the settings part's alone too.
  "coding.list": read(APP_SETTINGS),
  "coding.get": read(APP_SETTINGS),
  "coding.set": press(APP_SETTINGS),
  // Nothing of another agent is read before the person's own press.
  "others.look": press(APP_SETTINGS),
  "others.take": press(APP_SETTINGS),
  // "Use moss in the terminal" (protocol/src/sessions.ts; the set is role app, userOnly and windowOnly): the state is a read of a few files,
  // and the switch, which writes a line in the person's shell startup file (Windows: their Path), is the person's own press in Settings.
  "cli.path.get": read(APP_SETTINGS),
  // Which MOSS this is, for Settings' version line.
  "release.status": read(APP_SETTINGS),
  "cli.path.set": press(APP_SETTINGS),
  // Not served by the daemon.
  "models.catalog": { disposition: "unserved", chat: { not: "The engine serves no such call." } },
  // Session control isn't this door's: it goes through the composer spot's callbacks (composer-calls.ts).
  "session.setModel": { disposition: "unserved" },
  "session.setConfig": { disposition: "unserved" },
  "session.interrupt": { disposition: "unserved" },
  "session.stop": { disposition: "unserved" },
};

/** The capability a pick's use needs; an unknown use: either (the pick then refuses it). */
function PICK_USES_FOR(use: unknown): string | readonly string[] {
  for (const [cap, uses] of Object.entries(PICK_USES)) if (uses.some((u) => u === use)) return cap;
  return Object.keys(PICK_USES);
}

/** Sent only by the user's gesture, through `useUserSend`'s door (`user.send`); never a bare call. */
export const SEND_ONLY = new Set(["session.send"]);

/** Never on this route, whoever asks. */
export const NEVER = new Set(["card.answer", "card.confirm", "device.pair.confirm"]);

/** The methods the `layer` role has: one a part without the table's capability falls to the layer door for. */
const LAYER_METHODS = allowedMethods("layer");

/** Whether `method` is one main knows: the table's, the layer door's, or one it never takes. A page can send any string as a method; a line
 *  of the log (which bots can read) names only a known one (`loggedMethod`), never a page's own text. */
export const isKnownTreeMethod = (method: string): boolean => Object.hasOwn(TREE_CALLS, method) || LAYER_METHODS.has(method) || NEVER.has(method) || SEND_ONLY.has(method);
/** The method as a log line may say it. */
export const loggedMethod = (method: string): string => (isKnownTreeMethod(method) ? method : "an unknown method");

export type TreeVerdict =
  | { ok: true; call: TreeCall; /** The capability that let it through, if any. */ by?: string }
  | { ok: false; why: string; /** The method is the table's to refuse (not a fall-through to the layer door). */ owned: boolean };

/** Whether a set of granted capabilities holds `cap` (with what each implies: `plugins.manage` carries `plugins.read`). */
export function holds(capabilities: ReadonlySet<string> | readonly string[], cap: string): boolean {
  return withImplied([...capabilities]).includes(cap);
}

/** The capabilities a call needs, as alternatives (empty: none). */
export function needsOf(call: TreeCall, params: unknown): readonly string[] {
  const n = typeof call.needs === "function" ? call.needs(params) : call.needs;
  return n === undefined ? [] : typeof n === "string" ? [n] : n;
}

/** What the table says to a call from a part whose plugin holds `capabilities`. Methods the table doesn't name aren't its
 *  business (`owned: false`): they go to the layer door, as for any part. */
export function treeVerdict(capabilities: ReadonlySet<string> | readonly string[], method: string, params?: unknown): TreeVerdict {
  if (NEVER.has(method)) return { ok: false, owned: true, why: `${method} is answered only on the sealed path` };
  if (SEND_ONLY.has(method)) return { ok: false, owned: true, why: "the user's words go only through the user's own send" };
  const call = Object.hasOwn(TREE_CALLS, method) ? TREE_CALLS[method] : undefined;
  if (call === undefined) return { ok: false, owned: false, why: `${method} isn't one of this door's` };
  switch (call.disposition) {
    case "card": return { ok: false, owned: true, why: `${method} changes what the app may do: it needs a card` };
    case "unserved": return { ok: false, owned: true, why: `${method} isn't served by the core` };
    default: {
      const all = call.needsAll ?? [];
      const lacking = all.filter((c) => !holds(capabilities, c));
      if (lacking.length > 0) return { ok: false, owned: !LAYER_METHODS.has(method), why: `${method} needs the ${all.map((c) => `${c} capability`).join(" and the ")}` };
      const needs = needsOf(call, params);
      if (needs.length === 0) return { ok: true, call, ...(all.length > 0 ? { by: all.join("+") } : {}) };
      const by = needs.find((c) => holds(capabilities, c));
      if (by !== undefined) return { ok: true, call, by };
      // Without it, as any plugin's part: the layer door for a method it has (the core's own rules), refused otherwise.
      return { ok: false, owned: !LAYER_METHODS.has(method), why: `${method} needs the ${needs.join(" or ")} capability` };
    }
  }
}

/** How long a picked folder's token may be redeemed. */
export const PICK_TOKEN_MS = 5 * 60_000;

/** A folder or file the user chose in main's native dialog, as a token the page holds: one use, bound to the part that
 *  asked and to the calls that may redeem it, gone after `PICK_TOKEN_MS`. The path never reaches a page. */
export class PickTokens {
  readonly #held = new Map<string, { part: string; path: string; use: PickUse; until: number }>();
  // A folder being opened has spent its token and the next one may still be on its way from another
  // environment when the window quits. Only the local draft can refer to this choice. Nothing redeems it.
  readonly #opening = new Map<string, { part: string; path: string; until: number }>();

  constructor(private readonly now: () => number = Date.now, private readonly makeId: () => string = () => crypto.randomUUID()) {}

  issue(part: string, path: string, use: PickUse): string {
    for (const [t, h] of this.#held) if (h.until <= this.now()) this.#held.delete(t);
    for (const [t, h] of this.#opening) if (h.until <= this.now()) this.#opening.delete(t);
    const token = `pick-${this.makeId()}`;
    this.#held.set(token, { part, path, use, until: this.now() + PICK_TOKEN_MS });
    return token;
  }

  /** Main's own choice beside an unsent first message. This only copies a current start folder's tree
   *  location into the local draft. The page still needs its one-use token to start a session. */
  draftRoot(token: unknown, part: string): string | undefined {
    if (typeof token !== "string") return undefined;
    const held = this.#held.get(token);
    const h = held?.use === "agent.start" ? held : this.#opening.get(token);
    return h && h.part === part && h.until > this.now() && h.path.startsWith("home/") ? h.path : undefined;
  }

  /** After redeemFolder has checked both the token and its environment, before asking for the branches. */
  opening(token: unknown, part: string, root: string): void {
    if (typeof token === "string") this.#opening.set(token, { part, path: root, until: this.now() + PICK_TOKEN_MS });
  }

  /** The path for a token this part holds, for this use, once; undefined otherwise (and a token used wrongly is spent). */
  redeem(token: unknown, part: string, use: PickUse): string | undefined {
    if (typeof token !== "string") return undefined;
    const h = this.#held.get(token);
    this.#held.delete(token);
    if (h === undefined || h.part !== part || h.use !== use || h.until <= this.now()) return undefined;
    return h.path;
  }
}

/** The `ui.set` keys the Settings page's controls write, each with the check on its value: nothing else of the core's
 *  UiSettings (picks, lists, the base theme, overrides with their CSS, the text size, packs) comes from this page. `setting`: the entry of the
 *  settings list with the same value, so a chat changes it too. */
export const SETTINGS_PATCH: Readonly<Record<string, { setting: string; ok: (v: unknown) => boolean }>> = {
  appearance: { setting: "ui.appearance", ok: (v) => v === "light" || v === "dark" || v === "system" },
  globalTheme: { setting: "ui.theme", ok: (v) => typeof v === "string" && v.length <= 200 && /^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*)?#[A-Za-z0-9._-]+$/.test(v) },
  language: { setting: "ui.language", ok: (v) => typeof v === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/.test(v) },
};

/** The Settings page's `ui.set` as main sends it, or a refusal: only `patch`, only the keys above (any other key is
 *  dropped), a bad value refused, and at least one key left. */
export function settingsParams(params: unknown): { params: { patch: Record<string, unknown> } } | { why: string } {
  const patch = params !== null && typeof params === "object" && !Array.isArray(params) ? (params as { patch?: unknown }).patch : undefined;
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return { why: "what should change?" };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    const check = Object.hasOwn(SETTINGS_PATCH, k) ? SETTINGS_PATCH[k]!.ok : undefined;
    if (check === undefined) continue;
    if (!check(v)) return { why: `${k} isn't a value the Settings page sets` };
    out[k] = v;
  }
  return Object.keys(out).length > 0 ? { params: { patch: out } } : { why: "nothing here is a choice the Settings page makes" };
}

const BOT_ID = /^[a-z][a-z0-9-]{0,80}$/;
const ENTRY_REF = /^[a-z][a-z0-9/-]*(#[A-Za-z0-9._-]+)?$/;

const SPOT_NAME = /^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)*$/;

/** The bot editor's `ui.set`, one shape and nothing else, for one bot: the plugins' hides it switched off in one spot (its
 *  "Hidden by plugins"), `{ patch: { lists: [{ spot, bot, order: [], hidden: [], shown }] } }`: main sets only that list's
 *  `shown`, keeping the user's order and hidden, merged into the stored lists (`mergeShownList`). A tab's layout patches
 *  are retired with the bot tab (G8): a list that switches them off is refused, and one stored before is kept as it is. */
export function editorListParams(params: unknown): { bot: string; spot: string; shown: string[] } | { why: string } {
  const no = { why: "the bot editor sets only which plugins' hides are off in one bot's spot" };
  const patch = params !== null && typeof params === "object" ? (params as { patch?: unknown }).patch : undefined;
  if (patch === null || typeof patch !== "object" || Object.keys(patch).length !== 1) return no;
  const lists = (patch as { lists?: unknown }).lists;
  if (!Array.isArray(lists) || lists.length !== 1 || lists[0] === null || typeof lists[0] !== "object") return no;
  const l = lists[0] as Record<string, unknown>;
  if (l.spot === "bot.tab") return { why: "a bot tab's layout patches are retired with the bot tab" };
  if (Object.keys(l).some((k) => !["spot", "bot", "order", "hidden", "shown"].includes(k))) return no;
  if (typeof l.spot !== "string" || l.spot.length > 128 || !SPOT_NAME.test(l.spot)) return no;
  if (typeof l.bot !== "string" || !BOT_ID.test(l.bot)) return { why: "which bot?" };
  if (l.order !== undefined && !(Array.isArray(l.order) && l.order.length === 0)) return no;
  if (l.hidden !== undefined && !(Array.isArray(l.hidden) && l.hidden.length === 0)) return no;
  if (!Array.isArray(l.shown) || l.shown.length > 256 || !l.shown.every((h) => typeof h === "string" && h.length <= 300 && ENTRY_REF.test(h))) return no;
  return { bot: l.bot, spot: l.spot, shown: [...new Set(l.shown as string[])] };
}

/** The stored lists with one bot's list for a spot keeping its order and hidden, its `shown` replaced (the entry goes when
 *  nothing is left in it); every other list kept. */
export function mergeShownList(lists: unknown, spot: string, bot: string, shown: readonly string[]): unknown[] {
  const all = Array.isArray(lists) ? lists : [];
  const mine = (l: unknown) => l !== null && typeof l === "object" && (l as { spot?: unknown }).spot === spot && (l as { bot?: unknown }).bot === bot;
  const was = all.find(mine) as { order?: string[]; hidden?: string[] } | undefined;
  const kept = all.filter((l) => !mine(l));
  const order = was?.order ?? [];
  const hidden = was?.hidden ?? [];
  return order.length === 0 && hidden.length === 0 && shown.length === 0 ? kept : [...kept, { spot, bot, order, hidden, ...(shown.length > 0 ? { shown: [...shown] } : {}) }];
}

/** The wrap kinds whose value is a folder or file (a token from `ui.pick`); the others' value is the pasted text. */
const PATH_WRAPS = new Set(["claude-plugin", "skill-folder", "agent-file"]);
const TEXT_WRAPS = new Set(["mcp-config", "mcp-url"]);

/** A top-level plugin's id (no `/`: a part of a plugin isn't muted on its own). */

/** Keys a page never sets on a call: who is calling is the connection's (main's own app connection), never the page's. */
const CALLER_KEYS = new Set(["client", "caller", "role", "origin", "by"]);

/** The Plugins page's params as main sends them, or a refusal: a picked path swapped in for its token (an install's
 *  folder, a development folder); `card` on a removal, a sign-out, an index's removal and an update (the core asks on a
 *  sealed card where it must); `noSecret` on a setting (a key is entered only in the app's own key dialog); an update
 *  applied only by id; and nothing that names the caller. */
export function pageParams(method: string, params: unknown, part: string, tokens: PickTokens, forBot = false): { params: unknown } | { why: string } {
  const raw = (params !== null && typeof params === "object" && !Array.isArray(params) ? params : {}) as Record<string, unknown>;
  const p = Object.fromEntries(Object.entries(raw).filter(([k]) => !CALLER_KEYS.has(k)));
  if (method === "plugin.remove") return typeof p.id === "string" ? { params: { id: p.id, card: true, ...(p.deleteData === true ? { deleteData: true } : {}) } } : { why: "which plugin?" };
  if (method === "plugin.update") {
    if (p.list === true) return { params: { ...(typeof p.id === "string" ? { id: p.id } : {}), list: true } };
    return typeof p.id === "string" ? { params: { id: p.id, card: true } } : { why: "an update is applied one plugin at a time, the one the user picked" };
  }
  // A plugin's notifications muted or not: a top-level plugin, any but MOSS's own tree (the app's notices; its parts
  // aren't top-level, so they're refused too). A bundled bot (`alpha`) is muted like any plugin. A boolean; nothing else.
  if (method === "notify.setMuted") {
    const id = p.pluginId;
    if (typeof id !== "string" || !TopPluginId.safeParse(id).success) return { why: "which plugin?" };
    if (id === MOSS_TREE) return { why: "MOSS's own notices aren't muted here" };
    if (typeof p.muted !== "boolean") return { why: "mute it or not?" };
    return { params: { pluginId: id, muted: p.muted } };
  }
  // A sign-in's key never comes from the page: an `api-key` entry is signed into in MOSS's own key dialog (`ui.secret`).
  if (method === "plugin.auth.signIn") {
    if (p.key !== undefined) return { why: "a key is entered only in MOSS's own key dialog" };
    return typeof p.id === "string" && typeof p.index === "number" ? { params: { id: p.id, index: p.index } } : { why: "which sign-in?" };
  }
  if (method === "plugin.auth.signOut") return typeof p.id === "string" && typeof p.index === "number" ? { params: { id: p.id, index: p.index, card: true } } : { why: "which sign-in?" };
  if (method === "plugin.index.remove") return typeof p.url === "string" ? { params: { url: p.url, card: true } } : { why: "which index?" };
  // A setting: which plugin, which key, the value (null: back to its default); never a bot (the page edits a plugin's
  // own values), never the page's `card` or `noSecret` (main sets `noSecret`; the core cards what feeds a host).
  if (method === "plugin.settings.set") {
    if (typeof p.id !== "string" || typeof p.key !== "string") return { why: "which setting?" };
    if (!Object.hasOwn(p, "value")) return { why: "set it to what?" };
    // A bot's Edit page (`bots.edit`, `editorSetting`) sets a setting kept per bot for that bot (its plugin's id is the
    // bot's): the one `bot` a page may name.
    const bot = forBot && typeof p.bot === "string" && p.bot === p.id ? { bot: p.bot } : {};
    return { params: { id: p.id, key: p.key, value: p.value, ...bot, noSecret: true } };
  }
  // Another 24 hours of code that reloads asks on the same card as adding it.
  if (method === "plugin.dev.renew") return typeof p.path === "string" ? { params: { path: p.path, card: true } } : { why: "which development folder?" };
  // The user's age, from a page: always on a sealed card (F2: one press in a plugin's frame never declares it).
  if (method === "plugin.confirmAdult") return { params: { card: true } };
  if (method === "plugin.dev.add") {
    const path = tokens.redeem(p.path, part, "plugin.dev.add");
    return path === undefined ? { why: "a folder comes from the folder picker (ui.pick), not from the page" } : { params: { path } };
  }
  if (method !== "plugin.install") return { params: p };
  const src = (p.source ?? {}) as Record<string, unknown>;
  switch (src.from) {
    case "index":
    case "npm":
      return { params: { source: src } };
    case "folder": {
      const path = tokens.redeem(src.path, part, "plugin.install");
      return path === undefined ? { why: "a folder comes from the folder picker (ui.pick), not from the page" } : { params: { source: { from: "folder", path } } };
    }
    case "wrap": {
      if (typeof src.kind === "string" && TEXT_WRAPS.has(src.kind)) return { params: { source: src, ...(p.connect === true ? { connect: true } : {}) } };
      if (typeof src.kind === "string" && PATH_WRAPS.has(src.kind)) {
        const path = tokens.redeem(src.value, part, "plugin.install");
        return path === undefined ? { why: "a folder comes from the folder picker (ui.pick), not from the page" } : { params: { source: { from: "wrap", kind: src.kind, value: path } } };
      }
      return { why: "not a kind of item MOSS wraps" };
    }
    default:
      return { why: "a plugin installs from an index, npm, a picked folder or a pasted MCP config" };
  }
}

/** The calling part as the main process holds it (`runtime.partCaller`): its window, its plugin and that plugin's
 *  granted capabilities. Never anything the page says. */
export interface TreeCaller {
  windowId: number;
  pluginId: string;
  capabilities: ReadonlySet<string>;
}

export interface TreeRoute {
  /** The calling part; undefined for a mount that acts in no plugin's name (it gets only the layer door). */
  caller: TreeCaller | undefined;
  method: string;
  params: unknown;
  /** One key press or click the main process saw come to the window, spent (the SendGate). */
  takeGesture(windowId: number): boolean;
  /** The call on the app's own connection. */
  request(method: string, params: unknown): Promise<unknown>;
  /** What every part gets, the tree's included, for a method the table doesn't name: the `layer` door. */
  layer(): Promise<unknown>;
  log(line: string): void;
  /** How a refusal is thrown. */
  refuse(why: string): Error;
  /** Shows a session's tab in the window (a part started it on the person's press; one press is spent by the start, so the
   *  window itself takes the new session's tab). */
  openSession?(windowId: number, session: string): void;
  /** Brings MOSS Code forward at a session, from wherever the part is drawn (`app.openIn`). */
  showSession?(session: string): Promise<void>;
  /** Whether the engine has private chats (`PRIVATE_CHATS_FEATURE`). */
  privateChats?(): boolean;
  /** The picked folders' tokens (the Plugins page's); absent, `ui.pick` and a picked install are refused. */
  tokens?: PickTokens;
  /** The folder the person gave the app from outside (dropped on its icon), by the name main gave the page for it. */
  handedFolder?(name: string): string | undefined;
  /** Main's native folder or file dialog over the window: the path chosen, or undefined when the user cancels. */
  pick?(windowId: number, kind: "folder" | "file", filters: readonly { name: string; extensions: string[] }[] | undefined, use: PickUse): Promise<string | undefined>;
  /** Main's native save dialog over the window: the path chosen, or undefined when the user cancels. */
  exportFallback?(): string;
  saveAs?(windowId: number, suggestedName: string, filters: readonly { name: string; extensions: string[] }[]): Promise<string | undefined>;
  /** Opens the app's own key dialog (the core page "key") for a plugin's secret setting or `api-key` sign-in, checked
   *  as one here. */
  openKey?(target: KeyTarget): Promise<boolean>;
  /** Opens the setup guide (the core page "welcome") over the window: `app.openSetup`, the person's press in Settings. */
  openGuide?(): Promise<void>;
  /** What the last update changed (`app.news`, `app.openNews`): the release's page, and that the person has looked. */
  news?: { page(): string | undefined; looked(): void };
  /** The downloaded update (`app.update`, `app.installUpdate`). */
  appUpdate?: { read(pluginId: string): UpdateView; press(): UpdateView };
  /** Main's own question before a raise to Fully automatic from Settings (`settings.set`): a native dialog the page can't draw
   *  or answer. True on the person's yes. Absent: such a raise is refused. */
  confirmFullyAutomatic?(windowId: number, q: { environment: string; self: boolean; choice: string; codingStart?: string }): Promise<boolean>;
  /** Opens an address in the person's own browser (the app's link opener, the same the part's links go through): the page the
   *  engine answers to `account.signIn`, on the press that made the call. */
  openLink?(url: string): void;
  /** The active entries of a spot the calling part declares, as its own `useSpotEntries` resolves them (main's runtime):
   *  where a message action's handler is found. */
  entries?(spot: string): readonly { ref: string; pluginId: string; fields: Readonly<Record<string, unknown>> }[];
}

/** The two calls of a plan's card. A plan that is to go on fully automatic is confirmed in main's own dialog, as that level is anywhere. */
async function planCall(r: TreeRoute, windowId: number): Promise<unknown> {
  const p = obj(r.params);
  if (typeof p.id !== "string" || p.id === "") throw r.refuse("which session?");
  if (r.method === "session.answerPlan") {
    if (typeof p.callId !== "string" || p.callId === "" || typeof p.start !== "boolean") throw r.refuse("which plan?");
    const words = typeof p.words === "string" ? p.words.trim().slice(0, 10_000) : "";
    return r.request("session.answer", { id: p.id, callId: p.callId, answers: { [PLAN_QUESTION]: p.start ? PLAN_START : words === "" ? PLAN_KEEP : words } });
  }
  if (!(LEVELS as readonly unknown[]).includes(p.level)) throw r.refuse("not an approval level");
  const params = { id: p.id, level: "read-only", planning: { then: p.level } };
  if (p.level !== "automatic") return r.request("session.setLevel", params);
  const session = obj(obj(await r.request("session.get", { id: p.id })).session);
  const computers = obj(await r.request("computer.list", {})).computers;
  const at = (Array.isArray(computers) ? computers : []).map(obj).find((x) => x.name === session.computer);
  const yes = r.confirmFullyAutomatic === undefined ? false : await r.confirmFullyAutomatic(windowId, { environment: typeof at?.name === "string" ? at.name : "this environment", self: at?.link === "self", choice: "Fully automatic" });
  if (!yes) throw r.refuse("Fully automatic wasn't confirmed: nothing changed");
  return r.request("session.setLevel", { ...params, confirmed: true });
}

/** What the app's key dialog is for: one plugin's secret setting, or one of its `api-key` sign-ins. */
export type KeyTarget = { id: string; key: string } | { id: string; index: number };

const PLUGIN_ID_RE = /^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*)?$/;
const SETTING_KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

/** A field's kind from the plugin's manifest as the registry holds it (`plugin.get` on the app's connection), never
 *  from the page. */
/** A setting's field as the plugin's manifest has it (main reads it from the core's record, never from the page). */
/** Whether a field has one value per bot. */
const botsOwn = (f: { scope?: unknown } | undefined): boolean => f?.scope === "bot" || f?.scope === "bot-device";

interface PageSettingField {
  type?: unknown;
  options?: unknown;
  min?: unknown;
  max?: unknown;
  scope?: unknown;
  userOnly?: unknown;
}

export async function settingField(r: Pick<TreeRoute, "request">, id: string, key: string): Promise<PageSettingField | undefined> {
  const got = (await r.request("plugin.get", { id })) as { plugin?: { manifest?: { settings?: Record<string, PageSettingField> } } };
  const settings = got.plugin?.manifest?.settings;
  const f = settings !== undefined && Object.hasOwn(settings, key) ? settings[key] : undefined;
  return f !== null && typeof f === "object" ? f : undefined;
}

/** Why a value from the Plugins page doesn't fit its field's kind, or undefined: a string for text, a number in its
 *  bounds, true or false for a switch, one of an enum's choices, `#rrggbb` for a color; null puts the default back.
 *  The core checks again (`checkSettingValue`); main refuses first so a wrong value never reaches a card. */
export function pageSettingWhy(key: string, field: PageSettingField, value: unknown, forBot = false): string | undefined {
  if (botsOwn(field) && !forBot) return `${key} has one value per bot: it is set in that bot's settings`;
  if (value === null) return undefined;
  switch (field.type) {
    case "string":
      return typeof value === "string" && value.length <= 8192 ? undefined : `${key} takes text of up to 8,192 characters`;
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return `${key} takes a number`;
      if (typeof field.min === "number" && value < field.min) return `${key} is at least ${field.min}`;
      if (typeof field.max === "number" && value > field.max) return `${key} is at most ${field.max}`;
      return undefined;
    }
    case "boolean":
      return typeof value === "boolean" ? undefined : `${key} is on or off`;
    case "enum": {
      const options = (Array.isArray(field.options) ? field.options : []).map((o) => (typeof o === "string" ? o : (o as { value?: unknown } | null)?.value));
      return typeof value === "string" && options.includes(value) ? undefined : `${key} is one of its choices`;
    }
    case "color":
      return typeof value === "string" && /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value) ? undefined : `${key} takes a color, #rrggbb`;
    default:
      return `${key} isn't a setting the page can change`;
  }
}

/** What a `bot.setUserLayer` patch may hold: some fields, never the retired `avatar` / `avatarCredit` (the figure is the
 *  avatar plugin's own setting now). This refuses an empty one. */
function userLayerWhy(params: unknown): string | undefined {
  const patch = (params as { patch?: unknown } | null | undefined)?.patch;
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return "a change to a bot's layer is an object of fields";
  const keys = Object.keys(patch);
  if (keys.length === 0) return "a change to a bot's layer names a field";
  return keys.some((k) => k === "avatar" || k === "avatarCredit") ? "a bot's figure is the avatar plugin's own setting now, not its layer" : undefined;
}

/** Why a read by kind (`byKind`) isn't the calling part's, or undefined: the session the params name, as the core holds
 *  it (asked on the app's own connection, never the page's word for its kind), must be of a kind whose capability the
 *  part's plugin holds. A session the core doesn't know is refused. */
async function byKindWhy(r: TreeRoute, has: (cap: string) => boolean): Promise<string | undefined> {
  const p = obj(r.params);
  const id = typeof p.id === "string" ? p.id : typeof p.session === "string" ? p.session : undefined;
  if (id === undefined) return `${r.method} names a session`;
  let kind: SessionKind | undefined;
  try {
    const got = obj(await r.request("session.get", { id }));
    const k = obj(got.session).kind;
    kind = k === "bot" || k === "side-thread" || k === "agent" || k === "coding" ? k : undefined;
  } catch {
    kind = undefined;
  }
  if (kind === undefined) return `no session ${id.slice(0, 80)}`;
  const cap = kindCapability("conversation.*", dataKindOfSession({ kind }));
  return has(cap) ? undefined : `${r.method} on this session needs the ${cap} capability`;
}

/** One call from a part, routed: a call this table names by the capability the part's plugin holds (on the app's own
 *  connection), anything else through the layer door. */
export async function routeCall(r: TreeRoute): Promise<unknown> {
  if (r.caller === undefined) return r.layer();
  const c = r.caller;
  const part = c.pluginId;
  const verdict = treeVerdict(c.capabilities, r.method, r.params);
  // Its own plugin's sign-ins, and no other's, need no capability: whether a key it asked for is saved is what its own
  // keyed request already tells it (`no_credential`). Main names the plugin, never the page, and no key is in the answer.
  if (!verdict.ok && r.method === "plugin.auth.list" && obj(r.params).id === part) return r.request(r.method, { id: part });
  if (!verdict.ok) {
    if (!verdict.owned) return r.layer();
    r.log(`tree: ${part}: ${loggedMethod(r.method)} refused (${verdict.why})`);
    throw r.refuse(verdict.why);
  }
  if (WORK_CALLS.has(r.method) && !part.startsWith(MOSS_TREE + "/")) {
    const why = "What bots and sessions do at a computer is shown by MOSS's own parts.";
    r.log(`tree: ${part}: ${loggedMethod(r.method)} refused (${why})`);
    throw r.refuse(why);
  }
  // The settings list is the app's own Settings page's: another holder of `app.settings` is refused, as before the list.
  // Entering the code now authorizes this end. Another plugin cannot supply a code of its own.
  if ((SETTINGS_LIST_CALLS.has(r.method) || r.method === "device.pair.join") && part !== SETTINGS_PART) {
    const why = `${r.method} is MOSS's own Settings page's`;
    r.log(`tree: ${part}: ${loggedMethod(r.method)} refused (${why})`);
    throw r.refuse(why);
  }
  // An installed part's sessions.start covers picks and recent folders only.
  // Never send another application's saved titles or adoption handles to it.
  if ((r.method === "agent.listOutside" || r.method === "agent.adoptOutside") && !part.startsWith(MOSS_TREE + "/")) {
    throw r.refuse("Saved agent sessions are available in MOSS Code's own session picker.");
  }
  const has = (cap: string) => holds(c.capabilities, cap);
  if (verdict.call.byKind === true) {
    const why = await byKindWhy(r, has);
    if (why !== undefined) {
      r.log(`tree: ${part}: ${loggedMethod(r.method)} refused (${why})`);
      throw r.refuse(why);
    }
  }
  // Only listing what is newer is a read; applying one is the user's press.
  // The recent folders as tokens, with no dialog, is a read too: it opens nothing and only offers what the person already picked.
  const recentOnly = r.method === "ui.pick" && obj(r.params).recent === true && obj(r.params).dialog === false;
  // Whether a file a reply listed is still there opens nothing: a read as well.
  const stillThere = r.method === "session.replyFileOpen" && obj(r.params).action === "stat";
  const listing = recentOnly || stillThere || (r.method === "plugin.update" && (r.params as { list?: unknown } | null | undefined)?.list === true);
  // A call refused for what it says spends nobody's press: the shapes that can be checked without the core first.
  if (r.method === "bot.setUserLayer") {
    const why = userLayerWhy(r.params);
    if (why !== undefined) {
      r.log(`tree: ${part}: bot.setUserLayer refused (${why})`);
      throw r.refuse(why);
    }
  }
  if (verdict.call.disposition === "gesture" && !listing && !r.takeGesture(c.windowId)) {
    r.log(`tree: ${part}: ${loggedMethod(r.method)} refused (no key press or click of the user's just before)`);
    throw r.refuse(`${r.method} goes only right after the user's own key press or click`);
  }
  // Every pin of one turn, taken off by its one press.
  if (r.method === "session.pin" && Array.isArray(obj(r.params).seqs)) {
    const { id, seqs, on } = obj(r.params) as { id?: unknown; seqs: unknown[]; on?: unknown };
    for (const seq of seqs.slice(0, 100)) await r.request("session.pin", { id, seq, on });
    return { ok: true };
  }
  if (r.method === "ui.set") {
    const shape = uiSetShape(r.params);
    if (shape === "lists") {
      const shaped = editorListParams(r.params);
      if ("why" in shaped) {
        r.log(`tree: ${part}: ui.set refused (${shaped.why})`);
        throw r.refuse(shaped.why);
      }
      const now = (await r.request("ui.settings", {})) as { lists?: unknown } | undefined;
      const lists = mergeShownList(now?.lists, shaped.spot, shaped.bot, shaped.shown);
      return r.request("ui.set", { patch: { lists } });
    }
    const shaped = settingsParams(r.params);
    if ("why" in shaped) {
      r.log(`tree: ${part}: ui.set refused (${shaped.why})`);
      throw r.refuse(shaped.why);
    }
    return r.request("ui.set", shaped.params);
  }
  // A bot's own plugin's settings, from its Edit page (`bots.edit`): the plugin is the bot's own, from main's bot listing.
  if ((r.method === "plugin.settings.get" || r.method === "plugin.settings.set") && namesBot(r.params) && verdict.by === BOTS_EDIT) return editorSetting(r, part);
  if (r.method === "ui.pick") return pick(r, part, c);
  if (r.method === "session.resend") return resend(r, part);
  // Naming the environment, its folders and the person's repositories are the new session page's: MOSS's own parts'. An
  // installed part's sessions.start covers picks and recent folders of this environment only. Such a call answers what was
  // refused, and why, instead of throwing.
  if (START_CALLS.has(r.method) && obj(r.params).computer !== undefined && part.startsWith(MOSS_TREE + "/")) return startCall(r, part, c, has);
  if (START_CALLS.has(r.method) && !["agent.start", "agent.backends", "agent.options"].includes(r.method)) throw r.refuse(part.startsWith(MOSS_TREE + "/") ? "which environment?" : "Choosing an environment's folders is MOSS Code's own new session page's.");
  if (r.method === "agent.start") return agentStart(r, part, c);
  if (PROJECT_CALLS.has(r.method)) {
    if (!part.startsWith(MOSS_TREE + "/")) throw r.refuse("Projects are MOSS Code's own.");
    return projectCall(r, part, c);
  }
  if (ROUTINE_CALLS.has(r.method)) {
    if (!part.startsWith(MOSS_TREE + "/")) throw r.refuse("Coding routines are MOSS Code's own.");
    return routineCall(r, part, c);
  }
  if (BESIDE_CALLS.has(r.method)) {
    if (!part.startsWith(MOSS_TREE + "/")) throw r.refuse("Side chats and branches are MOSS Code's own.");
    return besideCall(r, has);
  }
  if (r.method === "session.answerProposal" && !part.startsWith(MOSS_TREE + "/")) throw r.refuse("Starting a proposed session is MOSS Code's own.");
  if (r.method === "terminal.runLine" && !part.startsWith(MOSS_TREE + "/")) throw r.refuse("Running a command of a reply is MOSS Code's own.");
  if (r.method === "session.skipQuestion") {
    if (!part.startsWith(MOSS_TREE + "/")) throw r.refuse("Skipping a question is MOSS Code's own.");
    const { id, callId } = obj(r.params);
    if (typeof id !== "string" || id === "" || typeof callId !== "string" || callId === "") throw r.refuse("which question?");
    return r.request("session.answer", { id, callId, answers: {}, skipped: true });
  }
  if (r.method === "session.answerPlan" || r.method === "session.planThen") {
    if (!part.startsWith(MOSS_TREE + "/")) throw r.refuse("Answering a plan is MOSS Code's own.");
    return planCall(r, c.windowId);
  }
  if (MOVE_CALLS.has(r.method)) {
    if (!part.startsWith(MOSS_TREE + "/")) throw r.refuse("Moving a session is MOSS Code's own.");
    return moveCall(r);
  }
  if (r.method === "session.export") return sessionExport(r, c.windowId);
  if (r.method === "session.startOver") return startOver(r, c.windowId);
  if (r.method === "session.addFolder" || r.method === "session.changeFolder") return folderFor(r, part, c.windowId);
  if (r.method === "agent.recent") return agentRecent(r);
  if (r.method === "app.openIn") return openIn(r, part, has);
  if (r.method === "app.openSetup") {
    if (r.openGuide === undefined) throw r.refuse("this app has no setup guide to open");
    await r.openGuide();
    return { opened: true };
  }
  if (r.method === "app.news") return { any: r.news?.page() !== undefined };
  if (r.method === "app.openNews") {
    const page = r.news?.page();
    if (page === undefined || r.openLink === undefined) throw r.refuse("there is nothing new to show");
    r.openLink(page);
    r.news!.looked();
    return { opened: true };
  }
  if (r.method === "app.update") return r.appUpdate?.read(part) ?? { state: "none" };
  if (r.method === "app.installUpdate") {
    if (!part.startsWith(MOSS_TREE + "/")) throw r.refuse("Updating MOSS Code is its own window's.");
    if (r.appUpdate === undefined) throw r.refuse("there is no update to install");
    return r.appUpdate.press();
  }
  if (r.method === "account.signIn") return accountSignIn(r, part, c.capabilities);
  if (r.method === "settings.set") return settingsSet(r, part, c);
  if (r.method === "conversation.messageAction") return messageAction(r, part);
  if (r.method === "ui.secret") return secret(r, part, has(PLUGINS_MANAGE));
  if (PAGE_METHODS.has(r.method)) {
    const shaped = pageParams(r.method, r.params, part, r.tokens ?? new PickTokens());
    if ("why" in shaped) {
      r.log(`tree: ${part}: ${loggedMethod(r.method)} refused (${shaped.why})`);
      throw r.refuse(shaped.why);
    }
    // A key never passes through a page: main looks the field's kind up itself (the core refuses it too, `noSecret`).
    // Its value must fit the field's kind, as the manifest has it (main looks it up; the core checks again).
    if (r.method === "plugin.settings.set") {
      const s = shaped.params as { id: string; key: string; value: unknown };
      const field = await settingField(r, s.id, s.key);
      if (field?.type === "secret") {
        r.log(`tree: ${part}: plugin.settings.set refused (a key, from a page)`);
        throw r.refuse(`${s.key} is a key: it is entered, replaced or removed only in MOSS's own key dialog`);
      }
      const why = field === undefined ? `${s.key} isn't one of that plugin's settings` : pageSettingWhy(s.key, field, s.value);
      if (why !== undefined) {
        r.log(`tree: ${part}: plugin.settings.set refused (${why})`);
        throw r.refuse(why);
      }
      // The press this call was let through with is the person's own: a switch only they turn on takes it.
      if (field?.userOnly === true) return r.request(r.method, { ...(shaped.params as object), byHand: true });
    }
    if (r.method === "plugin.auth.signIn") return pluginSignIn(r, part, shaped.params);
    return r.request(r.method, logsCapped(r.method, shaped.params));
  }
  // Who calls is the connection's, never a part's word for it.
  const params = r.params !== null && typeof r.params === "object" && !Array.isArray(r.params) && Object.keys(r.params).some((k) => CALLER_KEYS.has(k))
    ? Object.fromEntries(Object.entries(r.params).filter(([k]) => !CALLER_KEYS.has(k)))
    : r.params;
  const got = await r.request(r.method, logsCapped(r.method, params));
  // Only the bundled Settings page that took the Join press displays the joiner's comparison.
  // The host's words stay in its sealed card. No page can call device.pair.confirm.
  if (r.method === "device.pair.join" && part === SETTINGS_PART) return got;
  if (r.method.startsWith("device.pair.") && got !== null && typeof got === "object" && !Array.isArray(got)) {
    const { words: _words, ...rest } = got as Record<string, unknown>;
    return rest;
  }
  return got;
}

/** `settings.set` from the settings part: its environment, entry and value only (a page's `confirmed` is dropped, but for the local model's fresh download). A raise to
 *  Fully automatic (the entry's choice marked `confirm`, not its value now, as the engine lists it) goes only after main's own
 *  question and the person's yes, which alone sends `confirmed: true`; a no sends nothing. */
async function settingsSet(r: TreeRoute, part: string, c: TreeCaller): Promise<unknown> {
  const p = obj(r.params);
  const value = p.value;
  if (typeof p.computer !== "string" || typeof p.id !== "string" || !(value === null || ["string", "number", "boolean"].includes(typeof value))) {
    throw r.refuse("settings.set takes an environment, a setting and a value");
  }
  const params = { computer: p.computer, id: p.id, value };
  // Whether the local model that is here may go before the new one comes is asked in its own row; the press on that answer made this call.
  if (p.id === "model.localFiles") return r.request("settings.set", p.confirmed === true ? { ...params, confirmed: true } : params);
  const listed = obj(await r.request("settings.list", { computer: p.computer }));
  const env = (Array.isArray(listed.computers) ? listed.computers : []).map(obj)[0];
  const entry = (env !== undefined && Array.isArray(env.entries) ? env.entries : []).map(obj).find((e) => e.id === p.id);
  const choice = (entry !== undefined && Array.isArray(entry.choices) ? entry.choices : []).map(obj).find((x) => x.value === value);
  if (entry !== undefined && choice?.confirm === true && (entry.value !== value || (p.id === "computer.level" && value === "ask-risky"))) {
    const ask = r.confirmFullyAutomatic;
    const yes = ask === undefined ? false : await ask(c.windowId, { environment: typeof env?.computer === "string" ? env.computer : p.computer, self: env?.self === true, choice: typeof choice.title === "string" ? choice.title : String(value), ...(p.id === "coding.startLevel" && typeof value === "string" ? { codingStart: value } : {}) });
    if (!yes) {
      r.log(`tree: ${part}: settings.set ${p.id.slice(0, 80)}: not confirmed, nothing sent`);
      throw r.refuse(`${typeof choice.title === "string" ? choice.title : "That level"} wasn't confirmed: nothing changed`);
    }
    return r.request("settings.set", { ...params, confirmed: true });
  }
  return r.request("settings.set", params);
}

/** `account.signIn`: Discord or Google only (the email door is not offered here). The engine answers the page to open; main opens
 *  it in the person's browser when it is an https address, and the part is told only that it opened. `use`: a provider's sign-in reached with
 *  the account (Settings' key rows), turned on first by the same press. */
async function accountSignIn(r: TreeRoute, part: string, capabilities: ReadonlySet<string>): Promise<{ opened: true }> {
  const { provider, use } = obj(r.params);
  if (provider !== "discord" && provider !== "google") throw r.refuse("sign in with Discord or Google");
  if (r.openLink === undefined) throw r.refuse("this app can't open a sign-in page in your browser");
  if (use !== undefined) {
    const may = treeVerdict(capabilities, "plugin.auth.signIn");
    const on = obj(use);
    if (!may.ok) throw r.refuse(may.why);
    if (typeof on.id !== "string" || typeof on.index !== "number") throw r.refuse("which sign-in?");
    await r.request("plugin.auth.signIn", { id: on.id, index: on.index });
  }
  const got = obj(await r.request("account.signIn", { provider }));
  let page: string | undefined;
  try {
    const u = new URL(String(got.url));
    page = u.protocol === "https:" ? u.toString() : undefined;
  } catch { /* not an address */ }
  if (page === undefined) {
    r.log(`tree: ${part}: account.signIn: the engine's page isn't an https address, not opened`);
    throw r.refuse("The engine gave a sign-in page MOSS won't open, because it isn't a secure web address.");
  }
  r.openLink(page);
  return { opened: true };
}

/** `plugin.auth.signIn` from a part: a sign-in that goes on in the browser answers the page to open, and main opens it on the press that made
 *  the call (the call used that press, so the part's own link would find none). A page that isn't opened is said, never passed over; the part
 *  hears the state alone, not the address. */
async function pluginSignIn(r: TreeRoute, part: string, params: unknown): Promise<unknown> {
  const got = await r.request("plugin.auth.signIn", params);
  const { authorizeUrl, ...rest } = obj(got);
  if (authorizeUrl === undefined) return got;
  let page: string | undefined;
  try {
    const u = new URL(String(authorizeUrl));
    page = u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) ? u.toString() : undefined;
  } catch { /* not an address */ }
  if (page === undefined || r.openLink === undefined) {
    r.log(`tree: ${part}: plugin.auth.signIn: ${page === undefined ? "the sign-in page isn't a secure web address" : "this app opens no pages"}, not opened`);
    throw r.refuse(page === undefined ? "The sign-in page wasn't opened, because its address isn't a secure web address." : "This app can't open a sign-in page in your browser.");
  }
  r.openLink(page);
  return rest;
}

/** The most log lines a part asks for at once. */
export const PART_LOG_LINES_MAX = 2_000;

function logsCapped(method: string, params: unknown): unknown {
  if (method !== "plugin.logs" || params === null || typeof params !== "object") return params;
  const p = params as { lines?: unknown };
  if (p.lines === undefined) return params;
  const n = typeof p.lines === "number" && Number.isFinite(p.lines) ? Math.max(1, Math.min(PART_LOG_LINES_MAX, Math.floor(p.lines))) : 200;
  return { ...p, lines: n };
}


/** A bot's settings from its Edit page: the plugin is the bot's own (a bot's id is its plugin's id, from main's own bot listing),
 *  never the page's word; a call naming any other plugin is refused. A write is shaped as the Plugins page's is (kind, bounds,
 *  choices, a key refused, `noSecret`), with a per-bot setting allowed for that bot; the core cards what moves a host the same. */
async function editorSetting(r: TreeRoute, part: string): Promise<unknown> {
  const raw = (r.params !== null && typeof r.params === "object" && !Array.isArray(r.params) ? r.params : {}) as Record<string, unknown>;
  const listed = (await r.request("bot.list", {})) as { bots?: { id?: unknown }[] } | undefined;
  const bot = typeof raw.bot === "string" ? (listed?.bots ?? []).find((b) => b.id === raw.bot)?.id : undefined;
  if (typeof bot !== "string" || raw.id !== bot) {
    r.log(`tree: ${part}: ${loggedMethod(r.method)} refused (not the edited bot's own plugin)`);
    throw r.refuse("the Edit page reads and writes its own bot's settings only");
  }
  if (r.method === "plugin.settings.get") return r.request("plugin.settings.get", { id: bot, bot });
  const shaped = pageParams(r.method, { ...raw, id: bot, bot }, part, r.tokens ?? new PickTokens(), true);
  if ("why" in shaped) {
    r.log(`tree: ${part}: ${loggedMethod(r.method)} refused (${shaped.why})`);
    throw r.refuse(shaped.why);
  }
  const s = shaped.params as { key: string; value: unknown };
  const field = await settingField(r, bot, s.key);
  if (field?.type === "secret") {
    r.log(`tree: ${part}: plugin.settings.set refused (a key, from a page)`);
    throw r.refuse(`${s.key} is a key: it is entered, replaced or removed only in MOSS's own key dialog`);
  }
  const why = field === undefined ? `${s.key} isn't one of that plugin's settings` : pageSettingWhy(s.key, field, s.value, true);
  if (why !== undefined) {
    r.log(`tree: ${part}: plugin.settings.set refused (${why})`);
    throw r.refuse(why);
  }
  // The bot is named to the core only for a setting kept per bot.
  const { bot: _named, ...said } = shaped.params as { bot?: unknown }, rest = field?.userOnly === true ? { ...said, byHand: true } : said;
  return r.request("plugin.settings.set", botsOwn(field) ? { ...rest, bot } : rest);
}

/** `ui.secret`: the app's own key dialog for one plugin's secret setting (`{id, key}`) or `api-key` sign-in
 *  (`{id, index}`); the page gets only that it opened (it reads the settings or sign-ins again for whether a key is set). */
async function secret(r: TreeRoute, part: string, anyPlugin: boolean): Promise<{ opened: true }> {
  if (r.openKey === undefined) throw r.refuse("this app has no key dialog for a part");
  const p = (r.params ?? {}) as { id?: unknown; key?: unknown; index?: unknown };
  if (typeof p.id !== "string" || !PLUGIN_ID_RE.test(p.id)) throw r.refuse("which plugin's key?");
  // Without `plugins.manage` (so with `bots.edit`): a bot's own keys only (a bot's id is its plugin's, from main's own
  // bot listing), and a setting's key only.
  if (!anyPlugin) {
    const listed = (await r.request("bot.list", {})) as { bots?: { id?: unknown }[] } | undefined;
    if (!(listed?.bots ?? []).some((b) => b.id === p.id) || typeof p.key !== "string") {
      r.log(`tree: ${part}: ui.secret refused (not the edited bot's own key)`);
      throw r.refuse("the Edit page asks for its own bot's keys only");
    }
  }
  let target: KeyTarget;
  if (typeof p.key === "string" && SETTING_KEY_RE.test(p.key) && p.index === undefined) {
    if ((await settingField(r, p.id, p.key))?.type !== "secret") {
      r.log(`tree: ${part}: ui.secret refused (not a key)`);
      throw r.refuse("that isn't one of the plugin's keys");
    }
    target = { id: p.id, key: p.key };
  } else if (typeof p.index === "number" && Number.isInteger(p.index) && p.index >= 0 && p.index < 32 && p.key === undefined) {
    const { auth } = (await r.request("plugin.auth.list", { id: p.id })) as { auth?: { index: number; method: string }[] };
    if (auth?.find((a) => a.index === p.index)?.method !== "api-key") {
      r.log(`tree: ${part}: ui.secret refused (not a key sign-in)`);
      throw r.refuse("that sign-in doesn't take a key");
    }
    target = { id: p.id, index: p.index };
  } else {
    throw r.refuse("which plugin's key?");
  }
  // One key dialog at a time: while one is open, another is refused (the user closes it first), so what it shows and
  // what it saves are always the same plugin's.
  if (!(await r.openKey(target))) {
    r.log(`tree: ${part}: ui.secret refused (a key dialog is open)`);
    throw r.refuse("MOSS's key dialog is open already: close it first");
  }
  return { opened: true };
}

/** `ui.pick`: main's own dialog; the page gets a token and the chosen item's name, never its path. */
async function pick(r: TreeRoute, part: string, c: TreeCaller): Promise<{ token: string; name: string; picked?: { token: string; name: string }; recent?: { token: string; name: string }[] } | { cancelled: true; recent?: { token: string; name: string }[] }> {
  if (r.pick === undefined || r.tokens === undefined) throw r.refuse("this app has no picker for a part");
  const p = (r.params ?? {}) as { kind?: unknown; filters?: unknown; use?: unknown; recent?: unknown; dialog?: unknown };
  const kind = p.kind === "file" ? "file" : p.kind === "folder" ? "folder" : undefined;
  if (kind === undefined) throw r.refuse("pick a folder or a file");
  // The uses the part's plugin's capabilities give (`PICK_USES`), never its id.
  const allowed = Object.entries(PICK_USES).flatMap(([cap, uses]) => (holds(c.capabilities, cap) ? uses : []));
  const use = allowed.find((u) => u === p.use);
  if (use === undefined) throw r.refuse(allowed.length === 0 ? "a pick takes the plugins.manage or sessions.start capability" : `a pick is for ${allowed.join(" or ")}, and says which`);
  const filters = Array.isArray(p.filters)
    ? p.filters.slice(0, 8).flatMap((f: unknown) => {
      const x = (f ?? {}) as { name?: unknown; extensions?: unknown };
      const ext = Array.isArray(x.extensions) ? x.extensions.filter((e): e is string => typeof e === "string" && /^[A-Za-z0-9]{1,10}$/.test(e)).slice(0, 16) : [];
      return typeof x.name === "string" && x.name.length <= 64 && ext.length > 0 ? [{ name: x.name, extensions: ext }] : [];
    })
    : undefined;
  // The folders the person started in last (the engine's `agent.recent`), as tokens for this use: only for a session's
  // folder, only the ones still there, each a one-use token and its name; the path never goes on.
  let recent: { token: string; name: string }[] | undefined;
  if (p.recent === true) {
    if (use !== "agent.start" || kind !== "folder") throw r.refuse("recent folders are offered for a new session's folder only");
    recent = await recentFolders(r, part, r.tokens);
  }
  if (p.dialog === false) return { cancelled: true, ...(recent === undefined ? {} : { recent }) };
  const path = await r.pick(c.windowId, kind, filters, use);
  if (path === undefined) return { cancelled: true, ...(recent === undefined ? {} : { recent }) };
  const picked = { token: r.tokens.issue(part, path, use), name: pickedName(path) };
  return { ...picked, picked, ...(recent === undefined ? {} : { recent }) };
}

/** The engine's last-started folders (tree paths under this computer's home) as pick tokens for `agent.start`: a folder
 *  that is gone, or that isn't inside the home, is left out. */
async function recentFolders(r: TreeRoute, part: string, tokens: PickTokens, home: string = homedir()): Promise<{ token: string; name: string }[]> {
  const got = obj(await r.request("agent.recent", {}));
  const listed = obj(await r.request("computer.list", {}));
  const self = (Array.isArray(listed.computers) ? listed.computers : []).map(obj).find((x) => x.link === "self");
  if (typeof self?.name !== "string" || !Array.isArray(got.roots)) return [];
  const prefix = `home/${self.name}/`;
  const out: { token: string; name: string }[] = [];
  for (const e of got.roots.map(obj)) {
    const root = e.root;
    if (typeof root !== "string" || !root.startsWith(prefix)) continue;
    const rel = root.slice(prefix.length);
    if (rel === "" || rel.split("/").some((x) => x === "" || x === "." || x === "..")) continue;
    const path = resolvePath(home, ...rel.split("/"));
    try {
      if (!statSync(path).isDirectory()) continue;
    } catch { continue; }
    out.push({ token: tokens.issue(part, path, "agent.start"), name: pickedName(path) });
    if (out.length >= RECENT_FOLDERS_MAX) break;
  }
  return out;
}

/** The program this window's "Open in" goes to: this app is MOSS Code's window, so MOSS. */
const OTHER_PROGRAM = "moss";

/** `app.openIn` from a part: `{ what: { kind: "window" } }` or `{ what: { kind: "bot", bot } }` and nothing else; the program is
 *  the other one, never the page's word. A bot needs the read of bots as well (it names one). The engine starts MOSS when it
 *  isn't running and answers `{ opened, started }` or `{ opened: false, refused }`.
 *  `{ what: { kind: "session", session } }` is MOSS Code's own place, for a part that has no tabs around it (a surface on the screen, which the
 *  background host may draw): main brings MOSS Code forward at it. As with `shell.go`, a session takes no read: nothing of it is told. */
async function openIn(r: TreeRoute, part: string, has: (cap: string) => boolean): Promise<unknown> {
  const raw = obj(r.params);
  if (Object.keys(raw).some((k) => k !== "what")) throw r.refuse("Open in names a place only");
  const what = obj(raw.what);
  if (what.kind === "window" && Object.keys(what).length === 1) return r.request("app.openIn", { program: OTHER_PROGRAM, what: { kind: "window" } });
  if (what.kind === "bot" && Object.keys(what).length === 2 && typeof what.bot === "string" && BOT_ID.test(what.bot)) {
    if (!has("bots.read")) throw r.refuse("opening a bot takes the bots.read capability as well as shell.control");
    return r.request("app.openIn", { program: OTHER_PROGRAM, what: { kind: "bot", bot: what.bot } });
  }
  if (what.kind === "session" && Object.keys(what).length === 2 && SessionId.safeParse(what.session).success) {
    if (r.showSession === undefined) throw r.refuse("no window shows a session here");
    try { await r.showSession(what.session as string); return { opened: true, started: false }; } catch (err) {
      r.log(`tree: ${part}: a session wasn't shown: ${err instanceof Error ? err.message : String(err)}`);
      return { opened: false, refused: "MOSS Code didn't open it." };
    }
  }
  throw r.refuse("a window, a bot's conversation or a session");
}

/** `agent.recent` from a part: the person's last agent, model, effort and computer, never a folder (a page gets those as
 *  tokens from `ui.pick {recent}`). */
async function agentRecent(r: TreeRoute): Promise<unknown> {
  const got = obj(await r.request("agent.recent", {}));
  const { roots: _roots, ...rest } = got;
  return { ...rest, folders: Array.isArray(got.roots) ? got.roots.length : 0 };
}

/** Text a page shows that a file, a model or the core wrote: the shared cleaner (`@waifucave/moss-plugin-sdk/plain`),
 *  capped; empty when nothing is left. */
export const neutralised = (text: string, max: number): string => displayText(text, max) ?? "";

/** The last part of a picked path, neutralised and capped: the only thing of it a page ever gets. */
function pickedName(path: string): string {
  return neutralised(path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "", 80);
}

/** A picked folder as a place in the folder tree: `home/<this computer>/<the folder inside the user's home>`, or
 *  undefined for one outside the home (a session works in a folder of this computer's home, §9.3). */
export function homeTreePathOf(path: string, computer: string, home: string = homedir()): string | undefined {
  if (!isAbsolute(path)) return undefined;
  const rel = relative(resolvePath(home), resolvePath(path));
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return `home/${computer}/${rel.split(sep).join("/")}`;
}

/** What a start says beside its place, checked: the agent, a model and effort it offers, a project's name and the first words
 *  (which take the right to send as well). `computer`: the environment whose agent it is, this one when absent. */
export async function startParams(r: TreeRoute, c: TreeCaller, raw: Record<string, unknown>, computer?: string): Promise<Record<string, unknown>> {
  if (raw.projectName !== undefined && (typeof raw.projectName !== "string" || !raw.projectName.trim() || raw.projectName.length > 120 || /[\r\n]/.test(raw.projectName))) throw r.refuse("Give the project a short name.");
  if (raw.model !== undefined && (typeof raw.model !== "string" || raw.model.length === 0 || raw.model.length > 200)) throw r.refuse("which model?");
  if (raw.effort !== undefined && (typeof raw.effort !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(raw.effort))) throw r.refuse("which effort?");
  // A first message is the person's own words to the session: the part needs the right to send one as well as to start.
  if (raw.prompt !== undefined) {
    if (typeof raw.prompt !== "string" || raw.prompt.length === 0 || raw.prompt.length > 1_000_000) throw r.refuse("what should the first message say?");
    if (!holds(c.capabilities, USER_SEND)) throw r.refuse("a first message takes the user.send capability as well as sessions.start");
  }
  if (typeof raw.backend !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(raw.backend)) throw r.refuse("which agent?");
  // What the agent offers, where it says (`agent.options` known): a model or effort it does not list never reaches it. Where its
  // options are unknown until it starts, the shape check above is all there is. Checked before the folder's token is spent.
  if (raw.model !== undefined || raw.effort !== undefined) {
    const offered = obj(await r.request("agent.options", { backend: raw.backend, ...(computer === undefined ? {} : { computer }) }));
    if (offered.known === true && Array.isArray(offered.models)) {
      const models = offered.models.map(obj);
      const dflt = obj(offered.default);
      const model = raw.model === undefined ? models.find((m) => m.id === dflt.model) : models.find((m) => m.id === raw.model);
      if (raw.model !== undefined && model === undefined && models.length > 0) throw r.refuse("that agent doesn't offer that model");
      if (raw.effort !== undefined) {
        const efforts = model !== undefined && Array.isArray(model.efforts) ? model.efforts : Array.isArray(offered.efforts) ? offered.efforts : undefined;
        if (efforts !== undefined && !efforts.includes(raw.effort)) throw r.refuse("that model doesn't offer that effort");
      }
    }
  }
  return {
    backend: raw.backend,
    ...(raw.projectName === undefined ? {} : { projectName: (raw.projectName as string).trim() }),
    ...(raw.model === undefined ? {} : { model: raw.model }), ...(raw.effort === undefined ? {} : { effort: raw.effort }), ...(raw.prompt === undefined ? {} : { prompt: raw.prompt }),
  };
}

/** `session.addFolder` or `session.changeFolder` from a part names its session: the folder is the person's pick in main's own dialog, asked for here inside the one
 *  press, and only its name goes back. It is a folder of this environment's home, as a new session's is. For a session that runs on
 *  another environment it is one of that one's, as the token `agent.folders` gave this part for it. */
async function folderFor(r: TreeRoute, part: string, windowId: number): Promise<{ name: string } | { cancelled: true }> {
  const p = obj(r.params);
  if (typeof p.id !== "string" || p.id === "" || Object.keys(p).some((k) => k !== "id" && k !== "folder")) throw r.refuse("a folder for a session names the session only: the person picks the folder");
  if (p.folder !== undefined) {
    const root = r.tokens?.redeem(p.folder, part, "session.addFolder");
    if (root === undefined) throw r.refuse("the person picks the folder: choose it again");
    await r.request(r.method, { id: p.id, folder: root });
    return { name: pickedName(root) };
  }
  if (r.pick === undefined) throw r.refuse("this app has no picker for a part");
  const path = await r.pick(windowId, "folder", undefined, "session.addFolder");
  if (path === undefined) return { cancelled: true };
  await r.request(r.method, { id: p.id, folder: await folderHere(r, path) });
  return { name: pickedName(path) };
}

/** A picked folder as this environment's tree path. */
async function folderHere(r: TreeRoute, path: string): Promise<string> {
  const listed = obj(await r.request("computer.list", {}));
  const self = (Array.isArray(listed.computers) ? listed.computers : []).map(obj).find((c) => c.link === "self");
  if (typeof self?.name !== "string") throw r.refuse("this environment isn't known yet");
  const root = homeTreePathOf(path, self.name);
  if (root === undefined) throw r.refuse("a session works in a folder of this environment's home: pick one inside it");
  return root;
}

/** `agent.start` from a part: a backend and a folder pick, optionally with a model, effort, prompt or project name.
 *  The token is the one `ui.pick` issued this part for this use, spent here; the folder is the person's pick in
 *  main's dialog, inside their home, never a path from the page; the computer is this one (main's own listing). The
 *  session starts with no prompt (the agent starts with the person's first message). The page gets back the session's
 *  id only. */
async function agentStart(r: TreeRoute, part: string, c: TreeCaller): Promise<{ session: string }> {
  const raw = obj(r.params);
  for (const k of Object.keys(raw)) if (!["backend", "root", "model", "effort", "prompt", "projectName"].includes(k)) throw r.refuse(`a part starts a session with a backend, a folder, a model, an effort, a project name and a first message, not ${k.slice(0, 40)}`);
  const params = await startParams(r, c, raw);
  const path = (r.tokens ?? new PickTokens()).redeem(raw.root, part, "agent.start");
  if (path === undefined) throw r.refuse("pick the session's folder first");
  const root = await folderHere(r, path);
  const got = obj(await r.request("agent.start", { ...params, computer: root.split("/")[1], root }));
  if (typeof got.session !== "string") throw r.refuse("the session didn't start");
  r.openSession?.(c.windowId, got.session);
  return { session: got.session };
}

