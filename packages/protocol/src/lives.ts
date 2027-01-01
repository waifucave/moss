// Where the thing a call is about lives (the owner's ruling of 2026-12-24: one engine for all environments, no second way beside it). Every call a
// person can make, from an app, a phone or a plugin's page, is declared here once: a session, a project, a routine, a bot or an environment, or it is
// this device's own. The engine's one door (packages/core/src/links/one-door.ts) looks it up and carries the call to where the thing is, so a new call
// works from every environment by its line here. A call without a line fails the tests, on every door (test/lives.test.ts, and the plugins' API in
// packages/plugin-sdk/src/catalogs/api-lives.ts).
//
// Every call goes through the door, or `by` says why it needs none (`ON_EVERY_ONE`, `BY_ITS_PLACE`: these stay). A way beside the door is left only for an
// environment whose MOSS is older (`older`, `OTHER_WAYS`, docs/moss-spec.md §6.4: that list only gets shorter), and no new call can name one.

/** What a call may be about. `library`: the files the library keeps, on the main environment. `here`: this device alone. */
export type LivesWhere = "session" | "project" | "routine" | "bot" | "environment" | "card" | "library" | "here";

/** What every environment has itself, and is meant to: it works the same while the others are off. No call is carried for these; what keeps them alike is the
 *  sync of the records and of the sessions' copies. */
export const ON_EVERY_ONE = {
  copy: "Read from the copy kept here, which follows where it lives; a session that is only listed gets its conversation when it is opened.",
  told: "Changed on whichever environment the person is at and told to the others: the newest change wins, also when one was off.",
} as const;

/** What is found by the place it lies at, whoever asks for it. This is the one way to a file, to a terminal and to an agent's page, and stays: the bytes come as a
 *  stream, or in pieces, from where they are. */
export const BY_ITS_PLACE = {
  tree: "Files and terminals by their place in the tree, home/<Environment>/…: a stream of its own.",
  page: "A page an agent works in, in the browser of the environment the session is attached to (core browser/peers.ts), as its commands run there. The person's look at a page elsewhere, and their hand on it, go through the door.",
  files: "A file of a conversation or of the library: here, on the main environment (link.library), or where its session is or was (session.file).",
} as const;

/** The ways beside the door, for an environment whose MOSS is older: each with what it is, and what else still goes by it. */
export const OTHER_WAYS = {
  message: "The person's message, peer.session.send: only to a MOSS that is older.",
  end: "The session store's own way, link.session.stop: only to a MOSS that is older, and for what an agent ends (TaskStop).",
  work: "The folder and the tasks of a session, link.session.work: only to a MOSS that is older, and for an agent that runs there for a session kept here (step 8).",
  put: "A picture or a file taken to the session first, picture.put and file.put: only to a MOSS that is older.",
  gone: "A session deleted where it is kept, session.delete of link.agent.place: only at a MOSS that is older.",
  start: "What a start needs from an environment and the start itself, step by step, link.agent.place: only to a MOSS that is older.",
  cards: "Cards of the other environments, session.cards and peer.call: only to a MOSS that is older.",
  settings: "A setting, a level, a name and the choice of the main one, each by a link request of its own: only to a MOSS that is older.",
  live: "The press that starts, takes or ends a live page or screen, peer.call: only to a MOSS that is older.",
} as const;
export type OtherWay = keyof typeof OTHER_WAYS;
export type Stays = keyof typeof ON_EVERY_ONE | keyof typeof BY_ITS_PLACE;

export interface Lives {
  of: LivesWhere;
  /** The param that names it. */
  key?: string;
  by?: Stays;
  /** The way of its own that an environment whose MOSS is older still answers, until two released versions know the door: the handler here takes it then. */
  older?: OtherWay;
  /** Changes or starts something there: not from another environment while that one is set to read only. */
  writes?: true;
  /** It makes something each time: it goes with an id of its own, so asked once more after a lost answer it is done once. */
  once?: true;
  /** A list: every environment that can be asked now is asked, and their answers are one list (`links/one-door.ts` joins them). */
  all?: true;
  /** What a phone must be paired with an answer key for, in words: held to before the call goes anywhere. */
  paired?: string;
  /** A read that is answered from what is known here while that environment is away or its MOSS too old. */
  elseHere?: true;
  /** Of a bot's conversation: done on the environment that runs the bots now. */
  bot?: true;
  /** It may be asked of an environment that keeps the session no longer. */
  left?: true;
  /** A bot's own conversation too, on the environment that runs it. */
  chats?: true;
  /** Its handler here comes first, and goes through the door by itself. `copy`: it shows what that environment listed last, which the engine reads there as it
   *  changes. `press`: a press is held here to the window and the program it was made in, and what they signed goes there as it is. */
  first?: "copy" | "press";
}

type Lines = readonly (readonly [Lives, string])[];
const LINES: Lines = [
  // ---- a coding session: done where it is kept, through the one door ----
  [{ of: "session", key: "id", chats: true }, "session.interrupt"],
  [{ of: "session", key: "id" }, "session.setModel session.setLevel session.compact session.answer session.offers session.takeBack session.putAway session.sendWaiting session.unlinkPr session.setStyle session.setManyAgents session.setCompactAt session.keepAwake session.setPlugin"],
  [{ of: "session", key: "id", paired: "change a session's mode" }, "session.setConfig"],
  [{ of: "session", key: "id", paired: "change a session's folders" }, "session.addFolder session.removeFolder session.changeFolder"],
  [{ of: "session", key: "id", paired: "start a session", writes: true }, "session.answerProposal"],
  [{ of: "session", key: "session", paired: "send a message again" }, "session.resend"],
  // (Its terminals that hold a command. The one here that the window looks at comes first: what it says is told to that window, computers/shared-terminals.ts.
  // The shells the person opens themselves are found by their place, and name no session here.)
  [{ of: "session", key: "session", first: "copy", paired: "join a terminal" }, "terminal.join"],
  [{ of: "session", key: "session", first: "press", writes: true, paired: "use a terminal" }, "terminal.write terminal.close"],
  [{ of: "session", key: "session", writes: true, paired: "run a line of a reply" }, "terminal.runLine"],
  [{ of: "session", key: "session", elseHere: true }, "models.list"],
  [{ of: "session", key: "id", elseHere: true }, "session.composerOffers session.connectors session.context session.labels"],
  [{ of: "session", key: "id", by: "copy" }, "session.get session.attach session.detach session.history session.toolPreview session.openQuestions session.nextMessages"],
  [{ of: "session", by: "copy" }, "session.list session.links"],
  [{ of: "session", key: "id", by: "told" }, "session.read session.organize session.pin session.pins session.setIcon"],
  // (What is sent with it is looked at here first; then it goes as its device signed it, within the time a send may take: links/bot-relay.ts.)
  [{ of: "session", key: "id", first: "press", older: "message" }, "session.send"],
  // (A page of this app speaking for the person, which the engine hands to session.send.)
  [{ of: "here" }, "user.send session.ping"],
  // (A bot's conversation alone has reactions; the log is written where the bots run.)
  [{ of: "session", key: "id", bot: true }, "session.react"],
  [{ of: "session", key: "id", bot: true, elseHere: true }, "session.thread"],
  // (A tool's page, shown in the window here: its connector and its approvals are where the session is kept.)
  [{ of: "session", key: "session", chats: true }, "mcpApp.open mcpApp.request"],
  // (The page itself, of a connector that runs on another environment than the session.)
  [{ of: "environment", key: "environment" }, "mcpApp.read"],
  // (A talk: the microphone, the voice and what is open are this device's. The session may be any of the person's: what they say goes there as their message does.)
  [{ of: "here" }, "talk.open talk.end talk.list talk.allow"],
  [{ of: "here", paired: "talk with a session" }, "talk.phoneReady talk.phoneOpen talk.phoneWrite talk.phoneRead talk.phoneEnd"],
  [{ of: "here", paired: "control a watched iOS simulator" }, "session.simulatorInput"],
  [{ of: "here", paired: "watch an iOS simulator" }, "session.simulators session.watchSimulator session.simulatorFrames session.stopSimulator"],
  [{ of: "session", key: "id", older: "end" }, "session.stop"],
  // (A read of one that is away answers from here with why.)
  [{ of: "session", key: "id", older: "work", elseHere: true }, "session.diff session.turnChanges session.changes session.branches session.points session.tasks session.taskSteps session.taskOutput session.servers"],
  [{ of: "session", key: "id", older: "work" }, "session.diffLines session.markSeen session.pointLook session.stopTask session.clearTasks"],
  [{ of: "session", key: "id", older: "work", writes: true }, "session.switchBranch session.createPr"],
  [{ of: "session", key: "id", older: "work", writes: true, paired: "go back in a session" }, "session.goBack"],
  [{ of: "session", key: "id", older: "work", writes: true, paired: "open a page in a session" }, "session.openPage"],
  [{ of: "session", key: "id", paired: "open a panel of a session" }, "session.pluginPanels session.openPluginPanel"],
  [{ of: "session", key: "id", older: "put", writes: true }, "session.putFile"],
  // (Put together here first: which of a phone's pictures a message may name is known where the phone is linked.)
  [{ of: "session", key: "id", first: "press", older: "put", writes: true }, "session.stageImage"],
  [{ of: "session", key: "id", first: "press", older: "put", writes: true, paired: "send a file" }, "session.stageFile"],
  [{ of: "session", key: "id", first: "press", older: "put", writes: true, paired: "send a picture" }, "session.stagePicture"],
  [{ of: "session", key: "id", by: "files" }, "session.replyFile"],
  [{ of: "session", key: "id", by: "files", paired: "look at the library" }, "library.read library.preview"],
  // (The list of what was made is kept here, and so is the last one known of a session whose environment is away.)
  [{ of: "session", by: "copy" }, "session.outputs"],
  [{ of: "session", by: "copy", paired: "look at the library" }, "library.list"],
  // (Opened on this screen, and the person's own folder here.)
  [{ of: "here" }, "session.outputOpen session.replyFileOpen library.open library.place library.own"],
  // (While the main environment is away, what is known here answers, and says that it is.)
  [{ of: "library", elseHere: true }, "library.files"],
  [{ of: "library", elseHere: true, paired: "look at the library" }, "library.space"],
  [{ of: "library", writes: true, paired: "delete a file" }, "library.remove"],
  // (How a move stands is asked of the environment that moves it, which keeps the session no longer once it is done.)
  [{ of: "session", key: "id", paired: "move a session", left: true }, "session.move session.moveGo session.moveStop"],
  [{ of: "session", key: "id", paired: "move a session", left: true, elseHere: true }, "session.moveStatus session.moveCopy"],
  [{ of: "session", key: "id", paired: "begin a side chat", once: true }, "session.sideChat"],
  [{ of: "session", key: "id", paired: "go on in a new session", once: true }, "session.branch"],
  // (Asked of the person here, on the card with what goes.)
  [{ of: "session", key: "id", first: "press", older: "gone", writes: true, paired: "delete a coding session" }, "session.delete"],
  // (Shown where it is pressed: this one's file manager; the page of a sign-in, which every environment then has.)
  [{ of: "here", paired: "open a session folder in an installed program" }, "session.folderOpen session.programs"],
  [{ of: "here" }, "session.connectorSignIn"],
  [{ of: "session", all: true }, "session.search"],
  [{ of: "session", key: "id", by: "tree" }, "session.files"],
  [{ of: "session", key: "id", paired: "change a file", writes: true }, "session.saveFile"],
  [{ of: "session", key: "id", by: "tree", paired: "search a session folder" }, "session.findFiles"],
  [{ of: "here", paired: "create a file in the library" }, "library.create"],
  // ---- starting one ----
  [{ of: "environment", key: "computer", older: "start" }, "agent.backends agent.options agent.folders agent.repositories agent.cloneStatus agent.cloneStop"],
  [{ of: "environment", key: "computer", older: "start", writes: true, paired: "clone a repository" }, "agent.clone"],
  [{ of: "environment", key: "computer", older: "start", paired: "start a session", once: true }, "agent.start"],
  [{ of: "here" }, "agent.definitions agent.recent codeAgent.open codeAgent.send session.post"],
  [{ of: "here", paired: "use a private chat" }, "agent.startPrivate session.closePrivate session.phoneFeatures"],
  [{ of: "here", paired: "read earlier sessions" }, "archive.list archive.history agent.listOutside agent.adoptOutside"],
  // ---- projects and routines ----
  // (One is where its main agent is. What is said about it is a record on every environment, and its sessions are listed on each.)
  [{ of: "project", key: "id", elseHere: true }, "projects.get"],
  [{ of: "project", key: "id", paired: "write to a project" }, "projects.tell"],
  [{ of: "project", key: "session", paired: "finish a project" }, "agent.finishProject"],
  [{ of: "session", key: "session", paired: "move a session to a project" }, "projects.moveSession"],
  [{ of: "project", by: "copy" }, "projects.list"],
  [{ of: "session", key: "session", by: "copy" }, "projects.openSession"],
  [{ of: "project", key: "id", by: "told", paired: "change a project" }, "projects.edit"],
  [{ of: "environment", key: "computer", older: "start", paired: "start a project", once: true }, "projects.create"],
  // (A coding routine is named with the environment its folder is on.)
  [{ of: "environment", key: "computer" }, "coderoutines.get"],
  [{ of: "environment", key: "computer", writes: true, paired: "change a routine" }, "coderoutines.create coderoutines.edit coderoutines.delete coderoutines.runNow coderoutines.stop"],
  [{ of: "routine", all: true }, "coderoutines.list"],
  [{ of: "session", key: "session", by: "copy" }, "coderoutines.openRun"],
  // (A bot's routine: it runs on the environment whose folder holds its file.)
  [{ of: "routine", all: true }, "routine.list"],
  [{ of: "routine", key: "id" }, "routine.runs routine.webhookKey"],
  [{ of: "routine", key: "id", paired: "run a routine now", writes: true }, "routine.runNow"],
  [{ of: "routine", key: "id", paired: "read a routine's instructions" }, "routine.get"],
  [{ of: "routine", key: "id", paired: "edit a routine", writes: true }, "routine.edit"],
  [{ of: "routine", key: "id", paired: "remove a routine", writes: true }, "routine.remove"],
  // (A new one begins where the bots run, with what can start one there.)
  [{ of: "bot", key: "bot" }, "routine.starts"],
  [{ of: "bot", key: "bot", paired: "make a routine", writes: true }, "routine.create"],
  // ---- bots ----
  [{ of: "bot", key: "id", by: "told", paired: "archive a bot", writes: true }, "bot.remove"],
  [{ of: "bot", key: "id", by: "told", paired: "bring a bot back", writes: true }, "bot.restore"],
  [{ of: "bot", by: "told", paired: "list archived bots" }, "bot.archived"],
  [{ of: "bot", key: "id", by: "told" }, "bot.get bot.edit bot.delete bot.instructions.get bot.instructions.set bot.markRead bot.pluginSettings bot.setUserLayer"],
  [{ of: "bot", by: "told" }, "bot.list bot.records bot.create bot.summaries bot.order bot.setOrder bot.home bot.file bot.move.status"],
  [{ of: "bot", key: "bot", by: "told", paired: "read a bot's memory" }, "memory.list memory.read"],
  [{ of: "bot", key: "bot", by: "told", paired: "see a bot's character" }, "bot.figure bot.figureRead"],
  [{ of: "bot", key: "id", by: "copy" }, "bot.conversation"],
  [{ of: "bot", by: "told" }, "bots.pause"],
  // ---- cards ----
  // (Judged where it was raised; shown on the others too, by approvals/cards-there.ts.)
  [{ of: "card", key: "id", first: "press", older: "cards" }, "card.answer"],
  [{ of: "card", key: "id", first: "copy", older: "cards" }, "card.get"],
  [{ of: "card", all: true, first: "copy", older: "cards" }, "card.list"],
  // (A plugin's own part asks what waits of its plugin's calls; and the frame is this app's, which a card of another environment has none of.)
  [{ of: "card", by: "copy" }, "card.pending"],
  [{ of: "here" }, "card.frame reviewer.compare"],
  // ---- an environment ----
  [{ of: "environment", key: "computer", older: "settings" }, "settings.choices settings.set"],
  [{ of: "environment", key: "computer", older: "settings", elseHere: true }, "settings.icon"],
  // (Each environment's list is a record on all of them, so it is read while that one is off; one too long for a record is asked for there.)
  [{ of: "environment", key: "computer", first: "copy" }, "settings.list"],
  [{ of: "environment", by: "copy" }, "computer.list computer.get"],
  // (A raise there takes the person's answer, signed here for that environment's own card.)
  [{ of: "environment", key: "name", first: "press", older: "settings" }, "computer.setLevel"],
  [{ of: "environment", key: "id", older: "settings" }, "device.rename"],
  // (Asked there first whether it can be, confirmed here, then said there.)
  [{ of: "environment", key: "device", first: "press", older: "settings" }, "main.set"],
  // What this environment's own sessions hold there, its own names for the others, and its own plugins' tools.
  [{ of: "here" }, "hold.list computer.rename tool.permissions"],
  // (Each keeps its own; one that isn't named is this one.)
  [{ of: "environment", key: "computer" }, "usage.rows usage.summary usage.plans plugin.logs account.status"],
  [{ of: "environment", key: "computer", writes: true, paired: "sign in or out of the account" }, "account.signIn account.signOut"],
  [{ of: "environment", key: "computer", paired: "read the settings file" }, "settings.file"],
  [{ of: "environment", key: "computer", writes: true, paired: "change the settings file" }, "settings.saveFile"],
  // (Whether an agent moves the pointer of the screen this window is on.)
  [{ of: "here" }, "computer.acting"],
  [{ of: "environment", by: "tree" }, "tree.stat tree.read tree.write tree.list tree.remove tree.move tree.writeAt tree.create tree.walk tree.setattr tree.glob tree.grep tree.mkdir tree.readlink tree.symlink tree.watch tree.unwatch"],
  [{ of: "environment", by: "tree", paired: "use a terminal" }, "terminal.open terminal.resize"],
  // (Each environment answers for its own pages and screens. The engine at the person's place asks the other one for its own window, links/as-person.ts,
  // and carries a phone's call there; the picture and the input are link streams, passed on to the phone by links/through-here.ts.)
  [{ of: "environment", key: "computer", older: "live" }, "browser.take browser.giveBack browser.watchable browser.stream screen.displays screen.watch screen.stop"],
  [{ of: "environment", key: "computer" }, "screen.bot screen.work screen.take screen.giveBack browser.point browser.device browser.picture"],
  // (Each environment tells the others what is at work on it.)
  [{ of: "environment", by: "told" }, "screen.works"],
  // (This app's own view of them, drawn here.)
  [{ of: "here" }, "screen.remote.displays screen.remote.watch screen.remote.stop"],
  [{ of: "environment", by: "page" }, "browser.tabs browser.open browser.close browser.navigate browser.show browser.hide browser.hold browser.screenshot browser.cdp"],
  // (A connector is set up on the environment whose bot asked for it, also from a phone linked to another one. One that isn't named is this one, and what is
  // switched is told to the others as every plugin's switch is.)
  [{ of: "environment", key: "computer" }, "plugin.list plugin.auth.list"],
  [{ of: "environment", key: "computer", writes: true }, "plugin.setEnabled"],
  // ---- the same on every environment, by a copy of it ----
  [{ of: "environment", by: "told" }, "plugin.settings.set plugin.remove plugin.auth.signIn signins.renewHere tool.setPermission tool.setAvailability tool.takeBackRule models.setDefault coding.list coding.get coding.set secret.saved secret.save secret.remove reads.list reads.deny reads.remove device.list device.environments device.revoke main.get main.handOver notify.mutes notify.setMuted"],
  [{ of: "environment", by: "told", paired: "manage plugins" }, "plugin.get plugin.setScope plugin.setPlace plugin.setComputers plugin.setOptedOut plugin.settings.get plugin.install plugin.update plugin.pin plugin.auth.signOut plugin.connector.list"],
  [{ of: "here", paired: "manage plugin indexes" }, "plugin.index.list plugin.index.add plugin.index.remove plugin.index.search"],
  // ---- this device's own: its windows, its programs, its links ----
  [{ of: "here" }, "protocol.hello protocol.prove events.subscribe events.unsubscribe secret.pending secret.submit unlock.about unlock.enter ui.keyTaken computers.atWork computers.screenUse settings.openFile others.look others.take computer.peerFolders computer.peerFolders.clear computer.peerFolders.review computers.mountStatus"],
  [{ of: "here" }, "plugin.restart plugin.grant.add plugin.grant.remove plugin.grant.list plugin.review plugin.renameFolder plugin.confirmAdult plugin.dev.list plugin.dev.add plugin.dev.remove plugin.dev.renew plugin.iconSource plugin.ui plugin.shown plugin.layer.api plugin.layer.call plugin.layer.watch plugin.layer.unwatch point.list point.active.list point.active.set command.list command.run"],
  [{ of: "here" }, "phone.push device.leave device.addBack device.samePhone device.replacesPhone device.pair.begin device.pair.join device.pair.confirm device.pair.cancel device.relay.get device.relay.set account.delete clock.status link.list device.answerKey.set device.programKey.set device.programKey.reset"],
  [{ of: "here" }, "setup.state setup.dismiss sandbox.state sandbox.setup cli.path.get cli.path.set home.erase app.open app.where app.capture pair.status pair.quit pair.exiting app.openIn layer.token ui.settings ui.set notify.send notices.list notices.seen notices.dismiss update.status app.unsavedHold update.apply release.status release.bring release.record"],
  [{ of: "here" }, "card.confirm browser.stream.data browser.report presence.report card.placement host.ready host.exiting host.menu host.surfaces host.screenFilled host.status host.tab.frame browser.view.open browser.view.close browser.view.input activity.list picture.list picture.open picture.close screen.permissions screen.ask stream.open stream.write stream.ack stream.end stream.cancel"],
];

/** Every call's line. A call named twice is a mistake the tests say. */
export const LIVES: ReadonlyMap<string, Lives> = new Map(LINES.flatMap(([lives, names]) => names.split(" ").map((name) => [name, lives] as const)));
/** The names as they stand above, doubles too. */
export const LIVES_NAMES: readonly string[] = LINES.flatMap(([, names]) => names.split(" "));

/** The calls the one door carries: done where their thing is kept, or asked of every environment, by nothing but their line; and those the handler here
 *  brings to it (`first`), which may name the environment beside the call. */
export const carried = (method: string): (Lives & ({ key: string; all?: never } | { all: true; key?: never } | { of: "library"; key?: never; all?: never } | { first: "copy" | "press"; key?: never; all?: never })) | undefined => {
  const l = LIVES.get(method);
  return l === undefined || l.by !== undefined || l.of === "here" || (l.key === undefined && l.all !== true && l.of !== "library" && l.first === undefined) ? undefined : (l as ReturnType<typeof carried>);
};
