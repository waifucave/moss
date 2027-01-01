// A paired phone may start a coding session on the computer it is linked to (the owner's decision of 2026-11-24), read what its
// new-session sheet offers (`agent.backends`, `agent.options`, `agent.recent`, the three the desktop's own start panel reads), make a
// bot (`bot.create`: a name, a model and what it should do, five a day), change a bot's instructions (`bot.instructions.set`), send a file (`session.stageFile`) or a picture (`session.stagePicture`) to a bot or a coding session and read what a conversation's composer offers
// (`session.composerOffers`), and may do nothing more than before. The remote role's calls are pinned: the 47 it had before (the frozen
// list below), the four of the start (PH2), the four of PH3 and `browser.watchable` (the viewer's read of the tabs it may watch), exactly. A call that is added or taken away breaks this until its
// author says so here and in the report.
import { describe, expect, test } from "bun:test";
import { AGENTS_METHODS } from "../src/agents";
import { BOT_FILE_MAX_BYTES, BOT_FILES_MAX } from "../src/app";
import { BOTS_METHODS, PHONE_BOT_CREATES_PER_DAY } from "../src/bots";
import { IROH_MAX_FRAME_BYTES, STAGE_IMAGE_B64_MAX_LENGTH, STAGE_IMAGE_MAX_BYTES } from "../src/methods";
import { SESSION_SAVE_FILE_B64_MAX_LENGTH, SESSIONS_METHODS, STAGE_FILE_CHUNK_B64_MAX_LENGTH, STAGE_FILE_MAX_BYTES, STAGE_FILE_PENDING_MAX_BYTES, STAGE_FILE_DAY_MAX_BYTES, STAGE_FILES_PER_MESSAGE_MAX } from "../src/sessions";
import { MOSS_METHODS, allowedEvents, allowedMethods, peerCallVerdict } from "../src/moss";
import { paramsFor } from "../src/rpc";
import { BROWSER_INPUT_LABEL, BROWSER_INPUT_LINE_MAX, BROWSER_METHODS, BrowserInputReply } from "../src/browser";

const BEFORE = [
  "account.status", "activity.list", "bot.conversation", "bot.get", "bot.instructions.get", "bot.list", "bot.markRead", "bot.records",
  "bot.summaries", "bots.pause", "browser.stream", "card.answer", "card.get", "card.list", "command.list", "command.run", "computer.get",
  "computer.setLevel", "computer.list", "device.list", "device.rename", "device.revoke", "events.subscribe", "events.unsubscribe", "main.get",
  "main.set", "models.list", "protocol.hello", "routine.list", "routine.runs", "session.answer", "session.attach", "session.connectors",
  "session.context", "session.detach", "session.diff", "session.get", "session.history", "session.interrupt", "session.links", "session.list",
  "session.outputs", "session.send", "session.setModel", "session.stageImage", "session.stop", "usage.summary",
];

/** What Settings does beside the settings list, on a paired phone too: plugins, one tool at a time, private files, saved secrets and
 *  a provider's first key. Renaming a device and choosing the main environment were on the list before. */
const SETTINGS_BY_HAND = [
  "plugin.list", "plugin.setEnabled", "plugin.settings.set", "plugin.remove", "notify.mutes", "notify.setMuted",
  "tool.permissions", "tool.setPermission", "tool.setAvailability", "tool.takeBackRule",
  "reads.list", "reads.deny", "reads.remove", "coding.list", "coding.get", "coding.set", "secret.saved", "secret.save", "secret.remove", "plugin.auth.list", "plugin.auth.signIn",
];

/** What a paired phone reads and presses about a coding session's work, beside `session.diff`: the reads as that one, each act the person's own. */
const SESSION_WORK = [
  "session.diffLines", "session.markSeen", "session.changes", "session.branches", "session.switchBranch", "session.createPr", "session.unlinkPr",
  "session.tasks", "session.taskSteps", "session.taskOutput", "session.stopTask", "session.clearTasks",
];

/** What a coding session's message box needs on a paired phone, as on the desktop (2026-12-23): what the agent takes, a waiting message taken
 *  back or sent now, the conversation made short, and a side chat begun. */
/** Starting a session an agent proposed, or setting it aside. */
const PROPOSED = ["session.answerProposal"];
/** The card an agent left as its turn ended is put away on a phone too; an answer on it is the person's message (`session.send`). */
const CLOSING_CARD = ["session.putAway"];
const MESSAGE_BOX = ["session.offers", "session.takeBack", "session.sendWaiting", "session.compact", "session.sideChat"];

/** What else a paired phone does as the apps at a computer do (2026-12-24, src/abilities.ts has what it can't and why): where a session starts, projects,
 *  coding routines, a session's folders, its points, its web servers, its pins, words searched for. */
const AS_AT_A_COMPUTER = ["usage.rows", "usage.plans", "routine.starts",
  "agent.folders", "agent.repositories", "agent.clone", "agent.cloneStatus", "agent.cloneStop",
  "projects.list", "projects.get", "projects.create", "projects.edit", "projects.tell", "projects.moveSession", "projects.openSession",
  "coderoutines.list", "coderoutines.get", "coderoutines.create", "coderoutines.edit", "coderoutines.delete", "coderoutines.runNow", "coderoutines.stop", "coderoutines.openRun",
  "session.addFolder", "session.removeFolder", "session.changeFolder", "session.setStyle", "session.setManyAgents", "session.setCompactAt", "session.resend", "session.turnChanges", "session.points", "session.pointLook", "session.goBack",
  "session.servers", "session.openPage", "session.search", "session.pin", "session.pins", "session.nextMessages", "session.labels",
];
/** The files the library keeps (2026-12-24): whether a conversation's can be opened now, asked before a card's button gets one; what they take and what
 *  is still being copied; deleting them. */
const KEPT_FILES = ["library.files", "library.space", "library.remove", "library.list", "library.read", "library.preview"];
/** The environment's settings file, read and saved from a paired phone; the keys in it stay there. */
const SETTINGS_FILE = ["settings.file", "settings.saveFile"];
/** The last of what MOSS Code's window has (2026-12-30): the environment's waifucave account, signed in on its own browser (never deleted from a phone); what
 *  other coding agents have set up on it; which of several plugins fills a place only one can; and the panels plugins add beside a session, drawn on its
 *  environment and watched as a tab; and the files the person picked for a plugin, taken back (never picked) from a phone. */
const LAST_OF_CODE = ["account.signIn", "account.signOut", "others.look", "others.take", "point.active.list", "point.active.set", "session.pluginPanels", "session.openPluginPanel", "plugin.grant.list", "plugin.grant.remove"];
/** The person's devices as one group: a paired phone leaves it, reads the environments it may link with (each checks its key itself), and says which of its keys are one phone and which it had before it was paired anew. */
const CODE_CONTROLS = [
  "agent.listOutside", "agent.adoptOutside", "archive.list", "archive.history", "session.closePrivate", "session.connectorSignIn",
  "terminal.open", "terminal.join", "terminal.write", "terminal.resize", "terminal.close", "terminal.runLine",
  "plugin.get", "plugin.settings.get", "plugin.connector.list", "plugin.auth.signOut", "plugin.install", "plugin.update",
  "plugin.pin", "plugin.setScope", "plugin.setPlace", "plugin.setComputers", "plugin.setOptedOut", "plugin.index.search", "plugin.index.list",
  "plugin.index.add", "plugin.index.remove", "agent.startPrivate", "session.phoneFeatures", "session.toolPreview",
  "session.findFiles", "library.create", "session.delete", "session.programs", "session.folderOpen",
  "talk.phoneReady", "talk.phoneOpen", "talk.phoneWrite", "talk.phoneRead", "talk.phoneEnd",
  "session.simulators", "session.watchSimulator", "session.simulatorFrames", "session.simulatorInput", "session.stopSimulator",
  // A file the person changed on the phone, saved over the one they opened (2026-12-29); and the computer's browser as they see it there: a part of the
  // page they point at, and the page shown as a phone's or a tablet's.
  "session.saveFile", "browser.point", "browser.device",
];
// A tab they watch, as its newest picture; its stream starts when they take it over (2026-12-29). A computer may ask for it too.
const WATCHED = ["browser.picture"];
const ONE_GROUP = ["device.leave", "device.environments", "device.samePhone", "device.replacesPhone"];
/** The person's reaction to a message of a bot's, and a thread of replies. */
const BOT_ARCHIVE = ["bot.remove", "bot.archived", "bot.restore"];
const BOT_MESSAGES = ["session.react", "session.thread"];
/** What a phone does with a chat or session besides talking to it: bringing it to another environment, and writing a chat's message anew. */
const MOVE_AND_ANEW = ["session.move", "session.moveStatus", "session.moveGo", "session.moveStop", "session.moveCopy", "session.branch"];

// What a bot remembers, read and never changed (2026-12-24).
const MEMORY = ["memory.list", "memory.read"];
/** A bot's character drawn where its face stands (2026-12-29): what it is made of, and one of those files by its hash; the phone names no path. */
const CHARACTER = ["bot.figure", "bot.figureRead"];

describe("the remote role's calls", () => {
  test("a phone opens its session's terminal and uses the existing plugin confirmation cards", () => {
    for (const name of CODE_CONTROLS) expect([name, peerCallVerdict(name, "remote", { kind: "user" })]).toEqual([name, "refused"]);
    const takes = (m: string, p: unknown): boolean => paramsFor(MOSS_METHODS.get(m)!, "remote").safeParse(p).success;
    const size = { session: "s_one", computer: "Studio", rows: 24, cols: 80 };
    expect(takes("terminal.open", size)).toBe(true);
    expect(takes("terminal.open", { computer: "Studio", rows: 24, cols: 80 })).toBe(false);
    expect(takes("terminal.open", { ...size, cwd: "home/Studio/code" })).toBe(false);
    expect(takes("terminal.join", { session: "s_one", terminalId: "tab", watch: false })).toBe(true);
    expect(takes("terminal.join", { terminalId: "tab", watch: false })).toBe(false);
    expect(allowedEvents("remote").has("terminal_output")).toBe(true);
    expect(takes("session.closePrivate", {})).toBe(false);
    expect(takes("session.closePrivate", { id: "s_one" })).toBe(true);
    expect(takes("session.folderOpen", { id: "s_one", program: "zed" })).toBe(true);
    expect(takes("session.folderOpen", { id: "s_one" })).toBe(false);
    const search = { id: "s_one", query: "Report", mode: "both" };
    expect(takes("session.findFiles", search)).toBe(true);
    expect(takes("session.findFiles", { ...search, root: "home/Studio" })).toBe(false);
    expect(takes("session.findFiles", { ...search, limit: 31 })).toBe(false);
    const save = { id: "s_one", path: "src/a.txt", data: "YQ==", was: { size: 1, modified: 5 } };
    expect(takes("session.saveFile", save)).toBe(true);
    expect(takes("session.saveFile", { ...save, was: undefined })).toBe(true);
    expect(takes("session.saveFile", { ...save, computer: "Studio" })).toBe(false);
    expect(takes("session.saveFile", { ...save, data: "A".repeat(SESSION_SAVE_FILE_B64_MAX_LENGTH + 4) })).toBe(false);
    const file = { computer: "Studio", text: "{}", was: { size: 2, modified: 5 } };
    expect(takes("settings.saveFile", file)).toBe(true);
    expect(takes("settings.saveFile", { ...file, path: "/etc/hosts" })).toBe(false);
    expect(takes("settings.file", { computer: "Studio", path: "settings.json" })).toBe(false);
    const look = { id: "tab_1", stream: "bs_1", device: { kind: "phone", width: 390, height: 844 }, computer: "Studio" };
    expect(takes("browser.device", look)).toBe(true);
    expect(takes("browser.device", { id: "tab_1", stream: "bs_1" })).toBe(true);
    expect(takes("browser.device", { ...look, device: { kind: "phone", width: 10, height: 844 } })).toBe(false);
    expect(takes("browser.device", { id: "tab_1", device: look.device })).toBe(false);
    expect(takes("browser.point", { id: "tab_1", of: 3, computer: "Studio" })).toBe(true);
    const blank = { name: "Report", extension: "docx" };
    expect(takes("library.create", blank)).toBe(true);
    expect(takes("library.create", { ...blank, bytes: "AA==" })).toBe(false);
    expect(takes("library.create", { ...blank, extension: "sh" })).toBe(false);
    expect(takes("talk.phoneOpen", { session: "s_one" })).toBe(true);
    expect(takes("talk.phoneOpen", { session: "s_one", plugin: "other" })).toBe(false);
    expect(takes("talk.phoneWrite", { id: "one", pcm: "A".repeat(32_001) })).toBe(false);
    expect(allowedMethods("remote").has("talk.open")).toBe(false);
    const preview = { id: "s_one", udid: "12345678-1234-1234-1234-123456789012" };
    expect(takes("session.watchSimulator", preview)).toBe(true);
    expect(takes("session.watchSimulator", { ...preview, input: "tap" })).toBe(false);
    expect(takes("plugin.auth.signIn", { id: "notes", index: 0, browser: true })).toBe(true);
    for (const [name, params] of [["plugin.auth.signOut", { id: "notes", index: 0 }], ["plugin.update", { id: "notes" }], ["plugin.index.remove", { url: "https://example.com/index" }]] as const) {
      expect(takes(name, params)).toBe(false);
      expect(takes(name, { ...params, card: true })).toBe(true);
    }
    expect(takes("plugin.install", { source: { from: "index", id: "notes" } })).toBe(true);
    expect(takes("plugin.install", { source: { from: "folder", path: "notes" } })).toBe(false);
    for (const name of ["bot.delete", "account.delete", "home.erase", "plugin.logs", "browser.cdp", "main.handOver", "signins.renewHere"]) expect(allowedMethods("remote").has(name)).toBe(false);
  });
  test("only the app, terminal and a paired phone can ask for deletion and a phone must confirm the exact session", () => {
    const spec = MOSS_METHODS.get("session.delete")!;
    expect([spec.roles, spec.userOnly, spec.change]).toEqual([["app", "cli", "remote"], true, "sensitive"]);
    const phone = paramsFor(spec, "remote");
    const id = "s_one";
    expect(phone.safeParse({ id, confirm: true }).success).toBe(true);
    for (const params of [{ id }, { id, confirm: false }, { id, confirm: true, all: true }, { confirm: true }]) expect(phone.safeParse(params).success).toBe(false);
    expect(paramsFor(spec, "app").safeParse({ id }).success).toBe(true);
    expect(paramsFor(spec, "cli").safeParse({ id, confirm: true }).success).toBe(true);
  });
  test("phone.push is a versioned state exchange for a paired phone only", () => {
    const method = MOSS_METHODS.get("phone.push")!;
    expect([...method.roles]).toEqual(["remote"]);
    expect(method.userOnly).toBe(true);
    expect(method.params.safeParse({ v: 1, front: true }).success).toBe(true);
    expect(method.params.safeParse({ v: 2 }).success).toBe(false);
    expect(method.params.safeParse({ v: 1, registration: { app: "code" } }).success).toBe(false);
  });
  test("are the 47 they were, plus agent.start and the three reads of its sheet, bot.create, session.stageFile, session.stagePicture, session.composerOffers, session.openQuestions, session.setIcon (the person picks a session's icon), session.setConfig (a listed mode), session.setLevel (the person picks an agent's or coding session's approval level), browser.watchable (the list of tabs a viewer may watch, beside browser.stream), browser.take and browser.giveBack (the person takes a tab they watch over, and gives it back), and the three of screen control (`screen.displays`, `screen.watch`, `screen.stop`), and the engine's notices (`notices.list`, `notices.seen`, `notices.dismiss`), and `computers.mountStatus` (whether another computer's folder is reached), and the one settings list's four (`settings.list`, `settings.choices`, `settings.icon`, `settings.set`, G1), and `session.replyFile` (fetching a file a reply listed), session.organize and session.files, `session.read` (the person has it open), `session.keepAwake` and `session.setPlugin` (one session's own switches), and `bot.order` and `bot.setOrder` (the person puts their bots in order), and a coding session's work (its branch, changes, pull request and background tasks), and the 21 calls of Settings' own pages, and `bot.instructions.set` (the person changes what a bot should do, the owner, 2026-12-22), and a bot's routine read, changed and run now (`routine.get`, `routine.create`, `routine.edit`, `routine.remove`, `routine.runNow`), and the five of a coding session's message box, and the six of a move and of a chat's message written anew, and the two of a session's further folders (the owner, 2026-12-24), and the three of the devices' one group, and the two of a bot's messages (a reaction, a thread of replies), a bot's memory to read, and archiving, listing and restoring bots", () => {
    expect(BEFORE).toHaveLength(47);
    expect([...allowedMethods("remote")].sort()).toEqual([...BEFORE, ...WATCHED, ...BOT_ARCHIVE, ...CODE_CONTROLS, ...SETTINGS_FILE, ...LAST_OF_CODE, ...BOT_MESSAGES, "mcpApp.open", "mcpApp.request", ...MEMORY, ...CHARACTER, ...KEPT_FILES, ...PROPOSED, ...CLOSING_CARD, ...AS_AT_A_COMPUTER, "agent.finishProject", "unlock.about", "unlock.enter", "agent.backends", "agent.options", "agent.recent", "agent.start", "bot.create", "bot.instructions.set", "session.stageFile", "session.stagePicture", "session.composerOffers", "session.openQuestions", "session.setIcon", "session.setLevel", "session.setConfig", "browser.watchable", "browser.take", "browser.giveBack", "screen.displays", "screen.watch", "screen.stop", "screen.bot", "screen.work", "screen.works", "screen.take", "screen.giveBack", "notices.list", "notices.seen", "notices.dismiss", "computers.mountStatus", "settings.list", "settings.choices", "settings.icon", "settings.set", "session.replyFile", "session.organize", "session.read", "session.keepAwake", "session.setPlugin", "session.files", ...SESSION_WORK, ...MESSAGE_BOX, ...MOVE_AND_ANEW, ...ONE_GROUP, "secret.pending", "secret.submit", "phone.push", "bot.order", "bot.setOrder", ...SETTINGS_BY_HAND, "routine.get", "routine.create", "routine.edit", "routine.remove", "routine.runNow"].sort());
    expect(allowedMethods("remote").size).toBe(267);
  });

  test("bot.instructions.set is the person's own call from a paired phone: one bot's instructions, nothing else, no longer than the desktop's", () => {
    const m = BOTS_METHODS.botInstructionsSet;
    expect([[...m.roles], m.userOnly]).toEqual([["remote"], true]);
    expect(m.params.safeParse({ id: "nova", text: "x".repeat(200_000) }).success).toBe(true);
    expect(m.params.safeParse({ id: "nova", text: "x".repeat(200_001) }).success).toBe(false);
    expect(m.params.safeParse({ id: "nova", text: "x", name: "Other" }).success).toBe(false);
  });

  test("bot.create, session.stageFile, session.stagePicture and session.composerOffers are the person's own calls (userOnly) with no `change` class; the file and picture doors and the offers are the phone's alone", () => {
    for (const spec of [BOTS_METHODS.botCreate, SESSIONS_METHODS.sessionStageFile, SESSIONS_METHODS.sessionStagePicture, SESSIONS_METHODS.sessionComposerOffers, SESSIONS_METHODS.sessionOpenQuestions]) {
      expect([spec.name, spec.userOnly]).toEqual([spec.name, true]);
      expect([spec.name, (spec as { change?: unknown }).change]).toEqual([spec.name, undefined]);
    }
    expect([...BOTS_METHODS.botCreate.roles]).toEqual(["app", "cli", "remote"]);
    expect([...SESSIONS_METHODS.sessionStageFile.roles]).toEqual(["remote"]);
    expect([...SESSIONS_METHODS.sessionStagePicture.roles]).toEqual(["remote"]);
    expect([...SESSIONS_METHODS.sessionComposerOffers.roles]).toEqual(["remote"]);
    expect([...SESSIONS_METHODS.sessionFiles.roles]).toEqual(["remote"]);
    expect([...SESSIONS_METHODS.sessionOrganize.roles]).toEqual(["app", "remote"]);
    expect(SESSIONS_METHODS.sessionFiles.userOnly).toBe(true);
    expect(SESSIONS_METHODS.sessionOrganize.userOnly).toBe(true);
    expect([...SESSIONS_METHODS.sessionOpenQuestions.roles]).toEqual(["remote"]);
    // The desktop's picture door is the one it was.
    expect([...SESSIONS_METHODS.sessionStageImage.roles]).toEqual(["app", "cli", "remote"]);
    for (const role of ["layer", "plugin-host", "bridge", "web", "peer", "app", "cli"] as const) {
      expect([role, allowedMethods(role).has("session.stageFile")]).toEqual([role, false]);
      expect([role, allowedMethods(role).has("session.stagePicture")]).toEqual([role, false]);
      expect([role, allowedMethods(role).has("session.composerOffers")]).toEqual([role, false]);
      expect([role, allowedMethods(role).has("session.openQuestions")]).toEqual([role, false]);
    }
  });

  test("the file door's limits are no looser than the desktop's drop", () => {
    expect(STAGE_FILE_MAX_BYTES).toBe(BOT_FILE_MAX_BYTES);
    expect(STAGE_FILES_PER_MESSAGE_MAX).toBe(BOT_FILES_MAX);
    // A chunk's request fits the phone link's 1 MiB frame with room for the envelope.
    const request = JSON.stringify({ jsonrpc: "2.0", id: 9007199254740991, method: "session.stageFile", params: { id: "s_" + "x".repeat(126), upload: "u".repeat(64), offset: STAGE_FILE_MAX_BYTES, dataBase64: "A".repeat(STAGE_FILE_CHUNK_B64_MAX_LENGTH) } });
    expect(Buffer.byteLength(request)).toBeLessThan(IROH_MAX_FRAME_BYTES - 64 * 1024);
    expect(STAGE_FILE_PENDING_MAX_BYTES).toBeLessThan(STAGE_FILE_DAY_MAX_BYTES);
  });

  test("a picture is sent in frames the phone's link carries: the desktop's single request is far over the 1 MiB frame, a chunk is well under it, and the picture cap is the desktop's", () => {
    // `session.stageImage` is sized to the desktop's 8 MiB line: a 4 MiB photo in one request cannot cross the phone's link.
    expect(STAGE_IMAGE_B64_MAX_LENGTH).toBeGreaterThan(IROH_MAX_FRAME_BYTES);
    const single = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session.stageImage", params: { id: "s_x", mediaType: "image/jpeg", dataBase64: "A".repeat(Math.ceil((4 * 1024 * 1024) / 3) * 4) } });
    expect(Buffer.byteLength(single)).toBeGreaterThan(IROH_MAX_FRAME_BYTES);
    const chunk = JSON.stringify({ jsonrpc: "2.0", id: 9007199254740991, method: "session.stagePicture", params: { id: "s_" + "x".repeat(126), upload: "u".repeat(64), offset: STAGE_IMAGE_MAX_BYTES, dataBase64: "A".repeat(STAGE_FILE_CHUNK_B64_MAX_LENGTH) } });
    expect(Buffer.byteLength(chunk)).toBeLessThan(IROH_MAX_FRAME_BYTES - 64 * 1024);
    const first = JSON.stringify({ jsonrpc: "2.0", id: 9007199254740991, method: "session.stagePicture", params: { id: "s_" + "x".repeat(126), mediaType: "image/heic", size: STAGE_IMAGE_MAX_BYTES, dataBase64: "A".repeat(STAGE_FILE_CHUNK_B64_MAX_LENGTH) } });
    expect(Buffer.byteLength(first)).toBeLessThan(IROH_MAX_FRAME_BYTES - 64 * 1024);
  });

  test("a phone makes at most five bots a day", () => {
    expect(PHONE_BOT_CREATES_PER_DAY).toBe(5);
  });

  test("the three reads change nothing: no `change` class, no userOnly start, and each is the app's and the CLI's too", () => {
    for (const spec of [AGENTS_METHODS.agentBackends, AGENTS_METHODS.agentOptions, AGENTS_METHODS.agentRecent]) {
      expect([spec.name, [...spec.roles]]).toEqual([spec.name, ["app", "cli", "remote"]]);
      expect([spec.name, (spec as { change?: unknown }).change]).toEqual([spec.name, undefined]);
    }
    // The other read of the agents area stays off the phone's list: the sheet doesn't need a plugin's presets.
    expect(allowedMethods("remote").has("agent.definitions")).toBe(false);
  });

  test("agent.start is the person's own call (userOnly) for the app, the CLI and a phone, and no other role", () => {
    const spec = AGENTS_METHODS.agentStart;
    expect(spec.userOnly).toBe(true);
    expect([...spec.roles]).toEqual(["app", "cli", "remote"]);
    for (const role of ["layer", "plugin-host", "bridge", "web", "peer"] as const) expect([role, allowedMethods(role).has("agent.start")]).toEqual([role, false]);
  });

  test("finishing an idle project is the person's call from the app or a paired phone", () => {
    expect(AGENTS_METHODS.agentFinishProject.userOnly).toBe(true);
    expect([...AGENTS_METHODS.agentFinishProject.roles]).toEqual(["app", "remote"]);
  });

  test("the calls of Settings' own pages are the person's own", () => {
    // `plugin.list` and `plugin.auth.list` are reads a bot's own terminal has too; the rest are the person's alone.
    for (const m of SETTINGS_BY_HAND) expect([m, MOSS_METHODS.get(m)!.userOnly]).toEqual([m, !["plugin.list", "plugin.auth.list"].includes(m)]);
  });

  test("a phone sends the short form of a plugin's calls: its own switch, a plain field, a removal that asks on its card, a key", () => {
    const takes = (m: string, p: unknown): boolean => paramsFor(MOSS_METHODS.get(m)!, "remote").safeParse(p).success;
    expect(takes("plugin.setEnabled", { id: "tarot", enabled: false })).toBe(true);
    expect(takes("plugin.setEnabled", { id: "tarot", enabled: false, bots: "all" })).toBe(false);
    expect(takes("plugin.remove", { id: "tarot", card: true })).toBe(true);
    expect(takes("plugin.remove", { id: "tarot" })).toBe(false);
    expect(takes("plugin.remove", { id: "tarot", card: true, deleteData: true })).toBe(false);
    expect(takes("plugin.settings.set", { id: "tarot", key: "deck", value: "x", noSecret: true })).toBe(true);
    expect(takes("plugin.settings.set", { id: "tarot", key: "deck", value: "x" })).toBe(false);
    expect(takes("plugin.auth.signIn", { id: "moss/model-anthropic", index: 0, key: "k" })).toBe(true);
    expect(takes("plugin.auth.signIn", { id: "moss/model-anthropic", index: 0 })).toBe(false);
  });

  // The two exceptions by name: a phone may delete a bot's routine for good, "with a check" (the owner, 2026-12-26), and make one by hand ("routines add a
  // plus on each so user can create new ones manually", 2026-12-25). Nothing else follows from them.
  const ROUTINES_BY_HAND = ["routine.remove", "routine.create"];
  test("only the named code, settings, routine and bot archive controls extend the phone list in these areas", () => {
    const remote = allowedMethods("remote");
    const reach = [...MOSS_METHODS.keys()].filter((m) => /^(bot\.(edit|delete|remove|restore|archived|setModel|rename|archive|setUserLayer|pluginSettings|move)|pair\.|plugin\.|plugins\.|settings\.(?!(list|choices|icon|set|file|saveFile)$)|setting\.|account\.(register|link|delete)|devices?\.(pair|add|code)|agent\.definitions|codeAgent\.|tree\.|routine\.(create|set|remove|run$))/.test(m) && !SETTINGS_BY_HAND.includes(m) && !CODE_CONTROLS.includes(m) && !LAST_OF_CODE.includes(m) && !ROUTINES_BY_HAND.includes(m));
    expect(reach.length).toBeGreaterThan(5);
    for (const m of reach) expect([m, remote.has(m)]).toEqual([m, BOT_ARCHIVE.includes(m)]);
  });
});

describe("the one settings list (G1)", () => {
  test("private entry is user only, on a paired phone or app window", () => {
    expect(allowedEvents("remote").has("secret_prompts_changed")).toBe(true);
    for (const id of ["secret.pending", "secret.submit", "unlock.about", "unlock.enter"]) {
      const spec = MOSS_METHODS.get(id)!;
      expect([spec.roles, spec.windowOnly, spec.userOnly]).toEqual([["app", "remote"], true, true]);
    }
  });

  const SETTINGS = ["settings.list", "settings.choices", "settings.icon", "settings.set"];

  test("the phone reaches only settings.list, settings.choices, settings.icon, settings.set and the settings file (read, saved) of the settings calls, and hears settings_changed", () => {
    const remote = [...allowedMethods("remote")].filter((m) => m.startsWith("settings.") || m.startsWith("setting."));
    expect(remote.sort()).toEqual([...SETTINGS, ...SETTINGS_FILE].sort());
    // (Beside the app, whose person has an editor, only a phone has the file.)
    for (const name of SETTINGS_FILE) expect([name, [...MOSS_METHODS.get(name)!.roles], MOSS_METHODS.get(name)!.userOnly]).toEqual([name, ["remote"], true]);
    expect(allowedEvents("remote").has("settings_changed")).toBe(true);
  });

  test("each is the person's own call (userOnly) for the app, the terminal and a phone only: a layer, a plugin host, a bridge and the web companion are refused", () => {
    for (const name of SETTINGS) {
      const spec = MOSS_METHODS.get(name)!;
      expect([name, [...spec.roles], spec.userOnly]).toEqual([name, ["app", "cli", "remote"], true]);
      for (const role of ["layer", "plugin-host", "bridge", "web", "peer"] as const) expect([name, role, allowedMethods(role).has(name)]).toEqual([name, role, false]);
    }
  });

  test("a paired environment reaches them only over its own link method: peer.call without the person's signed answer is refused", () => {
    for (const name of SETTINGS) expect([name, peerCallVerdict(name, "remote", { kind: "user" })]).toEqual([name, "needs-answer"]);
  });
});

describe("watching a computer's browser from another of the person's devices", () => {
  test("browser.watchable, browser.picture and browser.stream are read-only calls of a phone and of another computer; the app's chunks are the app's alone", () => {
    for (const spec of [BROWSER_METHODS.browserWatchable, BROWSER_METHODS.browserPicture, BROWSER_METHODS.browserStream]) {
      expect([spec.name, [...spec.roles]]).toEqual([spec.name, ["remote", "peer"]]);
      expect([spec.name, spec.userOnly === true, (spec as { change?: unknown }).change === undefined]).toEqual([spec.name, false, true]);
      expect([spec.name, allowedMethods("remote").has(spec.name), allowedMethods("peer").has(spec.name)]).toEqual([spec.name, true, true]);
      // The web companion's list stays the shorter one, and the app and layers keep browser.tabs.
      expect([spec.name, allowedMethods("web").has(spec.name)]).toEqual([spec.name, false]);
    }
    // Who may look at a picture is who may watch the stream, by the same marks.
    const marks = (m: object) => { const { capability, noSessions, userOnly, roles } = m as Record<string, unknown>; return { capability, noSessions, userOnly, roles }; };
    expect(marks(BROWSER_METHODS.browserPicture)).toEqual(marks(BROWSER_METHODS.browserStream));
    const picture = BROWSER_METHODS.browserPicture.params;
    expect([{ id: "tab_1" }, { id: "tab_1", after: 3, computer: "Studio" }, { id: "tab_1", after: -1 }, { after: 1 }].map((p) => picture.safeParse(p).success)).toEqual([true, true, false, false]);
    expect([...BROWSER_METHODS.browserStreamData.roles]).toEqual(["app"]);
    for (const role of ["remote", "web", "peer", "layer", "cli"] as const) expect([role, allowedMethods(role).has("browser.stream.data")]).toEqual([role, false]);
    expect([...BROWSER_METHODS.browserTabs.roles]).toEqual(["app", "layer"]);
  });

  test("browser.hold stays the app's and the person's own call; browser.giveBack only releases (a layer's Give back, and a device's that took the tab), is no userOnly call and never takes one; browser.take is the person's own, a device's alone", () => {
    const hold = BROWSER_METHODS.browserHold;
    expect([...hold.roles]).toEqual(["app"]);
    expect([(hold as { capability?: unknown }).capability, hold.userOnly === true]).toEqual([undefined, true]);
    const back = BROWSER_METHODS.browserGiveBack;
    expect([...back.roles]).toEqual(["layer", "remote", "peer"]);
    expect([back.capability, back.userOnly === true, (back as { change?: unknown }).change === undefined]).toEqual(["browser", false, true]);
    expect(BROWSER_METHODS.browserGiveBack.params.safeParse({ id: "tab_1" }).success).toBe(true);
    expect(BROWSER_METHODS.browserGiveBack.params.safeParse({ id: "tab_1", held: true }).success).toBe(true); // an extra field is ignored: it can only release
    const take = BROWSER_METHODS.browserTake;
    expect([...take.roles]).toEqual(["remote", "peer"]);
    expect([take.capability, take.noSessions === true, take.userOnly === true]).toEqual(["browser", true, false]);
    expect(take.params.safeParse({ id: "tab_1", stream: "bs_1" }).success).toBe(true);
    expect(take.params.safeParse({ id: "tab_1" }).success).toBe(false);
    expect(take.params.safeParse({ tab: "tab_1", stream: "bs_1" }).success).toBe(false);
    for (const role of ["layer", "remote", "peer"] as const) expect([role, allowedMethods(role).has("browser.giveBack")]).toEqual([role, true]);
    for (const role of ["remote", "peer"] as const) expect([role, allowedMethods(role).has("browser.take")]).toEqual([role, true]);
    for (const role of ["web", "app", "cli", "layer"] as const) expect([role, allowedMethods(role).has("browser.take")]).toEqual([role, false]);
    for (const role of ["web", "app", "cli"] as const) expect([role, allowedMethods(role).has("browser.giveBack")]).toEqual([role, false]);
    expect(allowedMethods("layer").has("browser.hold")).toBe(false);
    for (const role of ["remote", "web", "peer", "app", "cli"] as const) expect([role, allowedMethods(role).has("browser.hold")]).toEqual([role, role === "app"]);
  });

  test("the one line the engine writes back on a device's browser.input stream is an error and the code input_failed, and nothing else", () => {
    expect(BrowserInputReply.safeParse({ error: "The page isn't taking your input right now.", code: "input_failed" }).success).toBe(true);
    expect(BrowserInputReply.safeParse({ error: "x", code: "other" }).success).toBe(false);
    expect(BrowserInputReply.safeParse({ code: "input_failed" }).success).toBe(false);
    expect(BROWSER_INPUT_LABEL).toBe("browser.input");
    expect(BROWSER_INPUT_LINE_MAX).toBe(4096);
  });

  test("another computer reaches them through peer.call as the person's own call, with no signed answer", () => {
    expect(peerCallVerdict("browser.watchable", "remote", { kind: "user" })).toBe("allowed");
    expect(peerCallVerdict("browser.picture", "remote", { kind: "user" })).toBe("allowed");
    expect(peerCallVerdict("browser.stream", "remote", { kind: "user" })).toBe("allowed");
    expect(peerCallVerdict("browser.stream.data", "remote", { kind: "user" })).toBe("refused");
    // Taking a tab over is the person's own call on the other computer, never a session's, a plugin's or the core's there.
    expect(peerCallVerdict("browser.take", "remote", { kind: "user" })).toBe("allowed");
    expect(peerCallVerdict("browser.giveBack", "remote", { kind: "user" })).toBe("allowed");
    for (const as of [{ kind: "session" }, { kind: "plugin" }, { kind: "core" }] as const) expect([as.kind, peerCallVerdict("browser.take", "remote", as as never)]).toEqual([as.kind, "refused"]);
  });

  test("the window is optional: an older receiver's params are as they were, and the answer's window is optional too", () => {
    const old = { id: "tab_1", on: true, maxKbps: 2000, codecs: ["h264", "vp8"] };
    expect(BROWSER_METHODS.browserStream.params.safeParse(old).success).toBe(true);
    expect(BROWSER_METHODS.browserStream.params.safeParse({ ...old, window: 6 }).success).toBe(true);
    expect(BROWSER_METHODS.browserStream.params.safeParse({ ...old, window: 0 }).success).toBe(false);
    expect(BROWSER_METHODS.browserStream.params.safeParse({ ...old, window: 2.5 }).success).toBe(false);
    expect(BROWSER_METHODS.browserStream.result.safeParse({ stream: "bs_1" }).success).toBe(true);
    expect(BROWSER_METHODS.browserStream.result.safeParse({ stream: "bs_1", window: 6 }).success).toBe(true);
  });

  test("a chunk of the app's stream is one of three kinds, and a frame's bytes are capped at the link format's largest", () => {
    const p = BROWSER_METHODS.browserStreamData.params;
    expect(p.safeParse({ stream: "bs_1", chunk: { kind: "config", codec: "h264", width: 1280, height: 800, codecString: "avc1.42E028" } }).success).toBe(true);
    expect(p.safeParse({ stream: "bs_1", chunk: { kind: "frame", key: true, timestamp: 33_000, data: "AAAA" } }).success).toBe(true);
    expect(p.safeParse({ stream: "bs_1", chunk: { kind: "ended", reason: "stopped" } }).success).toBe(true);
    expect(p.safeParse({ stream: "bs_1", chunk: { kind: "frame", key: true, timestamp: 1, data: "A".repeat(Math.ceil((16 * 1024 * 1024) / 3) * 4 + 4) } }).success).toBe(false);
    expect(p.safeParse({ stream: "bs_1", chunk: { kind: "unknown" } }).success).toBe(false);
  });
});
