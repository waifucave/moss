# What a paired phone can do, and what a lost one can

The facts here come from the remote role's list
(`packages/protocol/generated/moss/allowlists.json`, pinned by `packages/protocol/test/remote-start.test.ts`: 265 calls, among them `bot.figure` and `bot.figureRead` (a bot's character, below), `library.list`, `library.read`, `library.files`, `library.space` and `library.remove` (the library: its list and its files' bytes, and of the files it keeps whether they can be opened now, the space they take and what is still being copied, and deleting them, from a paired phone only), `device.samePhone` (the phone says that two of its paired keys are one phone), `device.replacesPhone` (a phone paired anew says which key it had before: that entry goes), `device.leave` (the phone leaves the person's devices) and `device.environments` (each environment it may link with: its key and where it is reached),  `routine.get`, `routine.create`, `routine.edit`, `routine.remove` and `routine.runNow` (a bot's routines, from a paired phone only), `settings.list`, `settings.choices` and `settings.set` (the one settings list, below), and before them `screen.displays`, `screen.watch` and `screen.stop` (watching and driving a display of the computer over the link), `notices.list`, `notices.seen` and `notices.dismiss`, and `session.setIcon`) and from the
doors named below.

A phone is the role `remote`. Every call it makes arrives as the person's own (`{ kind: "user", client: "ios" | "android", device }`, the
client taken from the device registry, never from what the phone says). The doors added for phones in November 2026 also ask the registry, at
each call, whether this device is still paired, not revoked and holding an answer key (`mayStartSessions`), so a revocation that races a
call ends it.

## What a computer may ask of a phone

The other way round there are two streams, both opened by a paired computer of the person's and by nobody else: `browser.phone` (the phone's
own browser) and `files.phone` (the MOSS folder, `packages/protocol/src/phone-files.ts`). `files.phone` takes eight calls, `files.list`, `stat`,
`read`, `upload`, `commit`, `mkdir`, `move` and `remove`, and refuses every other. The phone itself refuses a path that leaves the folder or goes
through a link. Only the MOSS app serves it, and says so with `phone-files` in its hello.

## What a phone could do from the start (its 47 oldest calls)

These are open to a paired phone today and were not changed by the later doors:

- Answer every card (`card.answer`), including the cards a start from that same phone raises (a start in a new folder, an unsandboxed agent,
  a tool's OK). A card a phone answers is answered with that phone's own answer key, so a stolen phone holds the key that answers it.
- Message every bot and every session on the computer (`session.send`, `session.answer`, `session.interrupt`, `session.stop`,
  `bots.pause`, `bot.markRead`), put the bots in the person's own order (`bot.setOrder`), and read every bot's conversation, every session's history, diffs, outputs and context
  (`bot.conversation`, `session.history`, `session.diff`, `session.outputs`, `session.context`, …).
- Run any plugin's command (`command.run`).
- Watch the person's browser: `browser.picture` gives the newest picture of a tab (an agent's own, or a frame that is there anyway; one is taken where there is
  none, and every few seconds while a device asks and none came by itself; `loading` where the page the tab went to has none yet), which is all a phone asks for while it only watches; `browser.stream` has the computer send the tab live, as video, from the moment the person takes it
  over. Both name the tab by its id, and who may ask for one may ask for the other. The call does not ask whose tab it is (the protocol's definition, `packages/protocol/src/browser.ts`; what the
  desktop app does with the request is the app's side, which this page does not vouch for).
- Switch the model of a session or a bot (`session.setModel`) to any model the environment offers. Choosing an expensive model can increase the person’s provider bill.
- Have a bot read a file and relay it. A phone can message any bot (`session.send`) and read the bot's conversation (`bot.conversation`); a
  bot's file reads have no path limits by design, so it can open every file in the person's home but MOSS's secrets
  and the files the engine guards. "Read ~/Documents/taxes.pdf and tell me what is in it" therefore moves a file's contents to the phone by messaging alone, with no
  card, no file transfer and nothing the file limits below bound.
- Lower a computer's level, which decides what a session may do without a card (`computer.setLevel`). A raise is refused to every caller but
  the user's own terminal (`computers/rpc.ts`), so a phone can only make a computer stricter.
- Change the main computer (`main.set`): a call from outside the terminal raises a card for it, which the same phone can answer.
- Rename devices (`device.rename`) and revoke them (`device.revoke`), its own and any other paired device's but this computer's own: a revoke
  from outside the terminal raises a card for it, applied when the card is approved (`devices/rpc.ts`), which the same phone (never another phone), or a computer, can answer.
- Bring in the phone's other app, and pair it again in place of the key it has: the paired app signs for it and nobody is asked. A lost phone could hold both apps anyway, and
  removing the phone ends both, with every introduction either of them signed. `device.environments` tells each app the other one's id (`otherApp`), which the second form names
  ([a phone's two apps](claude/devices-and-environments.md)).

## What was added for phones

- Start a coding session in any folder under this computer's home, with any installed backend (`agent.start`, and the three reads of the
  start sheet). The start raises the same cards the desktop's does, answered on the phone.
- Make a bot (`bot.create`): a name, a model and what it should do (its instructions, optional). A call that also carries an effort or a face is refused (not
  dropped), so the app learns. At most 5 bots per device in any 24 hours (`PHONE_BOT_CREATES_PER_DAY`): a person makes a few bots a day at
  most, and five leaves room for a bad afternoon of trying names while bounding what a lost phone can fill the list with. The count is kept
  in `transcripts/.phone-bot-creates.json`, so a restart does not forget it. The desktop's own create has no cap.
- Choose a bot’s effort and speed in its conversation settings (`settings.set`). The choices come from its model. A speed selects a model variant.
- Archive a bot after confirming its name (`bot.remove`), list archived bots (`bot.archived`) and bring one back (`bot.restore`). These calls require a paired phone with an answer key. Permanent deletion stays on the desktop.
- Change what a bot should do afterwards (`bot.instructions.set`): the bot's instructions, whole, and nothing else of the bot.
- Send a file (`session.stageFile`) or a picture (`session.stagePicture`) to a bot's conversation or a coding session on this computer, in
  chunks of 512 KiB (the phone link ends a stream at 1 MiB a frame). One file is at most 50 MiB and 10 go in a message; one picture at most
  5.8 MiB (the desktop's own cap). A device has at most 4 uploads open, 100 MiB or 40 files staged and unsent, and sends at most 500 MiB and
  200 files a day, counted on the bytes received and kept across a restart. A half-sent upload is removed after 15 minutes, a finished file
  no message named after 24 hours; both on a timer, not only at the next call. A phone may name in `session.send` only files and pictures
  that same device staged for that same session.
- Read what a conversation's composer offers (`session.composerOffers`): changes nothing.
- Read a conversation's open question (`session.openQuestions`): for a session or a bot's conversation, the `AskUserQuestion`s it has asked
  and not had answered, in the order asked, each with its call id, its questions and their options and when it was asked, or nothing.
  Before, only a count was on the session (`needsYou.questions`), so a phone had to scan the newest events of the log, and a busy session
  hid its question. Text is bounded (a question 2,000 UTF-16 units, an option's label 200, its description 1,000, its preview 4,000; cut
  with an ellipsis), at most the newest 4 open questions are given, and a question whose call id `session.answer` can't take is left out.
  `canSkip` says that this engine takes a skip of the question (`session.answer`'s `skipped`): the phone shows Skip for an agent's question
  only then, so with an older engine it shows none. It changes nothing, is the phone's alone (role `remote`), and reads the conversation the phone could already read with `session.history`.
  `session.answer` keys each answer by the question's text, and a phone only has the text it was given, so for each of the call's questions
  `session.answer` accepts its exact text or the exact cut form this read gives for it (one function, `cutQuestion`, makes both) and
  gives the model its own text; if two questions of one call are cut to the same text, that key is refused (`invalid`, "more than one
  question") and each one's full text still answers; a key that is one question's exact text and another's cut form (a question of exactly
  2,000 units ending in "…" beside a longer one cut to it) is refused the same way, and the two forms of one question in one answer are
  refused. The answer's VALUE is never matched against a label: it goes to the model as the phone sent it (a cut label, over 200 units, is
  passed on as sent).

- Draw a bot's character where its face stands (`bot.figure {bot}`, `bot.figureRead {bot, sha256, offset?}`). A plugin says which character a bot has
  (its `figures` entry); the first call lists what it is made of, each file with its size and SHA-256: the one page that draws it, and the files of that
  character's own folder, inside its plugin's or, for one the person brought in, inside what the plugin that draws it shares with its own pages. The
  second answers at most 512 KiB of a file on the list last given for that bot, by its hash. The phone names no path; a hash that isn't on the list is
  refused, and so is a file that changed since, a link, and everything once the plugin is off. Both are the person's own from a phone still paired with an
  answer key at the call, and nobody else's: no other role has them, and another computer can't make them for a phone. An engine without them has no such
  call, and the app shows the face.

- Choose a session's icon (`session.setIcon`: a short name, `^[a-z][a-z0-9-]{0,31}$`, or `null` to clear it): the person's own call (never a bot, a plugin or
  another session). The icon is one record on the signed icons stream, so it shows the same on every computer and phone, and a copy of a
  session another computer runs can carry one too; every `SessionView` has it as `icon`, and `session_changed` follows a change. The phone owns
  its drawings: a name it doesn't have draws as its default. Changes nothing but that one record.

- Say a coding session is read (`session.read {id}`), as opening it on a computer does. With `upTo` (the last event's
  `seq` the person has seen) the session's `seen` moves there, never back, on every device; what came after `seen` is new.
- Keep a coding session's environment awake for it (`session.keepAwake {id, on}`), and turn a plugin off for one coding session or on again (`session.setPlugin {id, plugin, on}`): the person's own calls, done on the environment that keeps the session.
- Read a coding session's side chats and write in them, with the calls it has for any session (`session.history`, `session.attach`,
  `session.send`). They are told (`session.list`, `session_changed`, each with `sideOf`) only to an app whose hello names the feature
  `side-chats`: the app shows them under their session, and that session's row says when one needs the person. An app that doesn't name it is told
  of none; a card one raises reaches it as any card does, a question does not. A side chat only reads, so it has no level and no mode to
  choose. Beginning one is a phone's too, from the
  session's menu, about an answer that is held (its words quoted over the question) or with `/btw`: the chat is made as the first question is sent
  (`session.sideChat {id}`), held to what `agent.start` holds a phone to (the registry's record of it at the call). Renaming one and, after "Delete?", deleting it are a phone's too;
  sending an answer on to the session stays on the person's computers.
- Go on from an answer in a new session, as the desktop does with "Branch off" (`session.branch {id, place, seq?}`): in the session's own folder or in a
  worktree of its own, held to what `agent.start` holds a phone to, and made on the environment that keeps the session. What an agent can do is read from
  `agent.backends` (`branches`: any finished answer, or the last one only; absent: it can't copy its conversation). The new session names the one it goes on
  from (`branchOf`), and stands under it in the list. An engine from before this refuses it, and the app shows its words.
- Read the card an agent left as it ended its turn (`closing` in the session's view: where things stand and, with a question, up to four short answers),
  and put it away (`session.putAway {id, card}`), done on the environment that keeps the session. An answer on it is no call of its own: the phone sends its
  words as the person's message (`session.send`, signed as any). With a question it counts in `needsYou.questions`, and `session.openQuestions` doesn't
  have it. An engine without it sends no `closing`.
- What a coding session's message box does on the desktop, by the same calls: read what its agent takes after a `/`, whether a message joins the
  running turn, and the person's own messages still waiting (`session.offers {id}`, which changes nothing); take one of those back
  (`session.takeBack {id, seq}`) or send it now (`session.sendWaiting {id, seq}`); and make the conversation short (`session.compact {id}`). Each is done
  on the environment that keeps the session. A message told to wait is `session.send` with `wait`. An engine that doesn't offer `session.offers` to a
  phone gets none of it: the app shows no commands and no hint of them.
- Give a chat or coding session another folder to work in beside its own, and take one back (`session.addFolder {id, folder}`,
  `session.removeFolder`), as the desktop does with the same press: a folder in the home of the environment the session runs on
  (`home/<Environment>/…`), held there to what a session's own folder is, and the phone to what `agent.start` holds it to. `session.offers`
  lists them (`folders`).
- Choose a coding session's approval level (`session.setLevel {id, level, confirmed?}`), or `level: null` to follow its environment's again: the person's own call; a bot, its side threads and its agents keep
  their computer's level from Settings and are refused. `automatic` needs `confirmed: true`, and so does following an environment that is at `automatic`. Lowering applies at once, raising when the running turn ends (the
  answer's `applies` says which). The session's view carries `level`; absent, it follows its computer's level, and a later change of that reaches it.
- Read, mark seen and dismiss the engine's notices (`notices.list`, `notices.seen`, `notices.dismiss`), and hear `notice_changed`. A phone gets a
  notice exactly as the desktop window does, its text and its `where` names (computer, folder, file, bot) included. Seen and dismissed are the
  engine's one list, shared with the window. The web companion and another computer have none of the four.

Where a phone's file goes: for a bot, the bot's own scratch folder (`<home>/scratch/<bot>/attachments/`, where a file dropped on the
desktop is copied; it is the bot's, moves with the bot into the archive and comes back with it). For a coding session, a folder of its own
BESIDE the MOSS home, named after it: **`~/.moss-received/<session>/`** (for the dev app `~/.moss-dev-received/`; for any other home, `<that
home>-received`). It is not inside the MOSS home because a coding agent's sandbox denies the whole home, and the manager refuses any request
into it, so `outputs/<session>/received/` (the first version's place) could not be read by any agent; and it is not a carve-out of that
deny, because several separate sandboxes apply it and one hole per session would be fragile. It is derived from the MOSS home setting, never
from `homedir()`: a dev, preview or test daemon on a throwaway home writes only beside that home. Where that home is not in the person's
home folder the folder tree cannot name the file, so a coding session's file is refused with a plain message. The test preload sets
`MOSS_TEST_WRITE_ROOT` to the run's own temp root, and with it set the stager refuses any received folder outside it, so a test cannot
reach the real `~/.moss-received` by this path.

The person can open that folder: it is an ordinary folder in the home, one folder per session, then one per file (`phone-<id>/<name>`), each
file mode 0600, the folders 0700. It is hidden only by the leading dot (macOS and Linux). On Linux it is the same as on macOS: made 0700,
refused unless it is a plain folder owned by this user and the real path of what was made is the expected sibling. On Windows a leading dot
does not hide a folder, and the folder is not hidden: the person should find it. There the mode bits mean nothing and there is no owner id to
compare, so the folder takes the ACL its parent hands down when it is made (the profile's: the user, SYSTEM and administrators), set from
the first byte it exists and not tightened by the engine, and a link or junction in its place fails the same real-path check. That is the
state of the code, not something run on Windows from here. A coding session's file is refused unless the folder lies inside the person's
home folder (the folder tree must be able to name it), so on Windows that parent is always the profile folder, never a drive's root.

The message names the file by its folder-tree path and the agent is told the real path (`promptOf`; every message's files now, the
desktop's included). A file is written mode 0600 in a folder the engine makes, never overwriting and never through a link; what launches by
being opened (an app, a script a system opens, an installer, a Windows program) and the bytes of an executable are refused.

How long a file stays, and what removes it (`packages/core/src/bots/staged-files.ts`, on a timer every 5 minutes while anything is held and
at every call):

- An upload nobody finished is removed after 15 minutes; a finished file no message named, after 24 hours.
- **A file a message named stays 14 days after that message** (`namedKeepMs`): the agent reads it in the turn that names it, a later turn
  may still say "the file I sent", and two weeks outlasts a long task and still gives the person's home back what a session no longer
  needs. And **a session keeps at most 500 MiB of named files** (`sessionKeepBytes`); over it, the oldest go first. The day's cap alone
  (500 MiB) would let 14 days of it pile up. A named file in a bot's scratch is the bot's, and stays with it.
- A coding session the computer's host no longer holds (the host's `forget`, which today only a bot's archive reaches, for the sessions that
  bot owned) has its folder deleted by the next sweep, within 5 minutes. (The reaper, the cleaner and a dispatch rollback delete sessions
  of the older session store in `daemon.ts`, which is a different store from the host's: a session the phone's doors can stage a file for
  is never one of those, so they need no call here.) A session that has ended but is still held keeps its files under the
  two bounds above, because its conversation can still be read and names them. There is no other way to remove a coding session in this
  engine today; if one is added, the same sweep covers it. What an archive does to a bot's files: they go into the archive with the bot and
  come back with it (scratch); nothing of it is in `~/.moss-received`.
- Empty `phone-<id>` and session folders are removed, and the received folder itself once nothing is in it.
- Cleanup never deletes by a name an agent can aim elsewhere. An agent that may write the session's folder can swap `phone-<id>` for a link
  between a check and a delete; so the folder is first renamed into the engine's own spool (`transcripts/.staged-files/drop-<random>`; a
  rename moves the link itself, never what it leads to), and the delete is done there. If the rename cannot be done (the folder is gone, or
  the spool is on another volume) nothing is deleted. The same holds in the bot's scratch folder and on the placing's error path.

## A page a connector's tool draws (MCP Apps)

- `mcpApp.open` and `mcpApp.request` (the owner, 2026-12-26): a phone shows the same isolated page a desktop window shows, of a coding
  session's tool or, since then, of a bot's message. Same bridge, same press rule, same card before a page's own tool runs; nothing the
  page writes touches the phone's storage, and it is dropped with the screen that shows it.

## The one settings list (G1)

A paired phone reads and changes the entries of the Settings pages through three calls: `settings.list` (every environment's entries, a
key only as "set"), `settings.choices` (a choice list kept out of the record: the models, and a plugin's own field, whose plugin names the choices when asked) and `settings.set` (one entry). The engine that runs the setting
holds each change to the entry's own rule (`packages/core/src/settings-list/who.ts`): an entry that can only be changed on its own
environment (the macOS grants of MOSS Screen, the Windows sandbox) is refused from the phone with "Do this on <Name>"; raising an
environment's level to Fully automatic needs `confirmed: true`, which the phone's Settings sends after its own confirmation; lowering it
needs nothing. A change for another environment goes to that environment over the link, live, and is refused at once when it is offline.
An entry that is a key (a provider's, or a field a plugin's own settings declare as one) goes with `secretOnly: true`: the engine puts the value into that
field's place in its key store or refuses, and never gives it back. An engine that knows this names `settings.secret` in its hello; to one that doesn't,
the phone sends no key and says that MOSS has to be updated there. The fields of the connectors a person sets up by hand (`SET_UP` in
`registry/connector-list.ts`) are listed while they are off too, since they can't be switched on before; any other plugin's only while it is on.
An environment whose settings don't fit its record (60 KB) shows first as its copy, with the entry `settings.partial`. The engine the phone is linked to asks that
environment for the whole list (`settings-list/whole.ts`) and says `settings_changed` when it is in: read `settings.list` again on that event. Away or older, the copy stays.
Only a page of settings is given whole lists, at most 2 MiB of them in one answer: both apps read the list with `look: true` while one is open (`settingsLook`), a
bot's settings and a connector's page too. An app from before that doesn't say so. The engine knows its Settings by `reads.list`, which they read after the list, and
nothing else on a phone reads. Its page for a connector on another environment, and a bot's settings on Android, don't read it: those keep the copy until the app is updated.
An environment with more than 512 entries gives them all to a page that says `whole: true` beside `look`, as both apps do from the version that reads them; any other reader gets
512 with the entry `settings.partial`. Where a whole list would be too much for one answer, the page gets those 512, and the copy where not even they fit.
What needs the phone's own environment alone asks for it by name (`ownSettings`).

The phone reaches nothing else of Settings through these three; what Settings does beside the list is the next section.
A fourth call only shows: `settings.icon` gives the own icon (a PNG of at most 48 KB) of an app that stands in the list under OpenSky, or whose
card is open. It takes that entry's id and nothing else, so a phone learns of no other app.

## Settings' own pages

Every setting is reachable from the phone. What the desktop's Settings does beside the list, a paired phone
does too, always on the environment it is linked to (none of these names another one):

- Plugins: `plugin.list` (with the steps of a connector set up by hand); `plugin.setEnabled` with the id and on or off only (these two and `plugin.auth.list` may name another
  of the person's environments, `computer`: the one door takes them there, and `plugin.list` says whose list it is); `plugin.settings.set` for a plain field that asks on a card
  (never a key: a key goes through the list's own entry); `plugin.remove`, which from a phone always carries `card: true` and so always asks
  on the engine's card; `notify.mutes` and `notify.setMuted`.
- What a connector's or a plugin's tools may do: `tool.permissions`, `tool.setPermission` (one tool, several at once, or all),
  `tool.setAvailability`, `tool.takeBackRule`.
- Private files: `reads.list`, `reads.deny`, `reads.remove`.
- What MOSS's coding agent is told and noted: `coding.list`, `coding.get`, `coding.set`.
- Unlocking an environment's screen: `unlock.about` (whether its card has a field for the password, whether "Always allow" can go without one, and the key it
  is sealed to) and `unlock.enter`, sent once on the live link before the card's own answer; the phone core seals the password to the environment it opens.
  Whether it is kept is the answer's to say, so the switch an older phone still shows keeps nothing. An older phone draws the three answers it is sent and asks
  for the password with both yeses; with an older engine a phone draws that engine's two.
- A bot at work on an environment's screen: `screen.bot` (what it does there, in which app, and the newest picture it took itself, made smaller; nothing is
  captured for it), `screen.take` (through the phone's own `screen.watch`: the bot's acts on that screen and its apps are refused and it is told) and
  `screen.giveBack`. The phone gone, or its watch ended, gives the screen back too. `screen_bot_changed` says what changed, without the picture.
- A computer in use, by a bot or by a coding session (the screen its thinking bubble closes round): `screen.works` (all of them, on every environment, without pictures), `screen.work` (one, with
  `computer`, and its newest picture) and `screen_work_changed`, which tells of the other environments too. `screen.take` and `screen.giveBack` take a `session` in place of
  a `bot`. The phone gets no text of the session with it, and a bot, an agent or a plugin is refused the picture.
- Saved secrets: `secret.saved` (names, purposes and last use), `secret.save`, `secret.remove`. No answer holds a value.
- A provider's first key and browser sign-in use separate typed calls to `plugin.auth.signIn`. The browser request carries
  `browser: true` and no key. The environment still finishes the callback. A service whose callback needs its local browser must finish there.

The forms that are shorter from a phone are the methods' `roleParams.remote`. `device.rename` and `main.set` (its card included) were open
before and are unchanged. A key or a secret travels once, over the link, and is never repeated: the phone core sends it on the live link only,
with no retry, and gives the app a fixed sentence when it fails.

## A bot's routines

A paired phone reads, makes, runs, pauses, resumes, edits and removes a routine as the bot's own window does: `routine.get` (its words as its file has them now), `routine.starts` (what can start one beside a time, and which service has to be connected first; read, as `routine.list` is),
`routine.edit` (its name, schedule, instructions and whether it is paused), `routine.create` (one the person makes by hand), `routine.remove` and `routine.runNow`. The phone has an answer key and
isn't revoked. No plugin, bot, web page or other environment reads, makes or edits one this way, and the terminal only runs one. A webhook's key is never told to a phone.

## MOSS Code session controls

The engine answers `session.phoneFeatures` on a paired phone. Read it again on reconnect. An older engine that does not answer
gets no new controls. This describes the engine, independently of which phone build has a screen for a call.

With `deleteSession`, the phone asks “Delete?” and names the session, what goes with it and what stays. Only a yes sends
`session.delete` with that ID and `confirm: true`. The current pairing is checked again. Only a listed coding session of the
person is eligible and, with `deleteSideChats`, a side chat of one, after the same question. A private chat, a bot’s conversation or an unlisted child cannot be selected. If another
environment keeps the session it must confirm deletion first. The desktop’s stop and cleanup run there and the usual
`session_removed` events drop the affected rows. Nothing runs later simply because an offline environment came back.

With `talk`, check `talk.phoneReady` before offering a conversation. A press on an available session opens it with `talk.phoneOpen`.
Only the opening connection may use `talk.phoneWrite`, `talk.phoneRead` and `talk.phoneEnd` with that ID. Each direction carries at
most half a second of 24 kHz mono signed 16-bit little-endian PCM per call. Reads may wait two seconds for sound. A cut tells the
phone to clear waiting playback before playing the next samples. Closing the view, backgrounding the phone or losing the connection
ends the conversation. The ordinary plugin stream and send-as-user calls remain unavailable to the phone.

With `simulator`, `session.simulators` lists the already running devices that Device Preview can show on the linked Mac running
the coding session. `session.watchSimulator` takes the session ID and device UDID. Only its connection reads the bounded AVCC
pieces from `session.simulatorFrames` or ends the watch with `session.stopSimulator`. There is no remote input or installation
operation. The phone releases the watch when it leaves the picture.

- A press on Try again calls `session.resend` with the session ID alone. The environment checks that the latest turn failed,
  that it began with the person's own message and that no new message or turn followed. The original turn can be retried once.
- `agent.startPrivate` starts a private chat on the linked environment. Never substitute an ordinary start. Only that phone's private IDs
  come back with its features. `session.closePrivate` names one of them. The last connection holding those chats may be away for one minute.
- `terminal.open` takes the session, its environment and the size. The engine supplies the working folder. `terminal.join` follows an agent tab.
  Leave the screen with `terminal.join` and `watch: false` to stop output without ending the shell. Join again for the latest bounded output.
  `terminal.write`, `terminal.resize` and `terminal.close` name the session and the terminal. Only that connection receives `terminal_output`.
  A paste keeps the normal paste handling. `terminal.runLine` checks the line at its place in the saved reply.
- `session.toolPreview` returns up to eight already recorded JPEG previews for a call after its step. The ordinary stream still omits pictures.
  Read session outputs through `library.read` using `o.<session>.<name>`, `whole: true` and bounded pieces. Messages use `session.replyFile`.
- With `fileSearch`, `session.findFiles` takes the session ID, literal query and mode `name`, `content` or `both`. It searches the
  session folder through the same protected reads as browsing. Lines are one-based. Pass `next` back as `cursor` on the same connection.
  The search skips binary content and marks a partial search when text exceeds 8 MiB or a folder could not be read.
- With `saveFile`, `session.saveFile` writes back a file read through `session.files`: the session ID, the path under its folder, the whole
  file (at most 512 KiB) and the size and time it had when it was opened (`was`). A file that changed since is not written over and the answer
  says `changed`, or `gone` when it isn't there; without `was` what is there now is replaced, which the phone sends only after the person chose
  it. The access is that of `session.files`: no link, no private file, nothing outside the session's folder.
- With `browserPoint`, `browser.point` reads the parts of a page the phone watches, with a picture of it, and then the words of the part or area the
  person chose. With `browserDevice`, `browser.device` shows the tab they watch as a phone's or a tablet's page of a chosen size, until they choose
  none, stop watching, or a window of that environment shows the tab. Neither runs a script of the phone's.
- With `settingsFile`, `settings.file` reads an environment's settings file and `settings.saveFile` writes it back, whole, with the size and time it had
  when it was opened (`was`), as `session.saveFile` does: `changed` is said and nothing is written, until the person chose to replace it. What reads as a
  key in the file is never sent. A sign stands in its place, and left as it is, the value stays. A text the environment couldn't read as its settings is
  not written (`invalid`, with where). A saved change counts at once, as one made in the person's editor at the computer.
- With `account`, `account.status` says who an environment is signed in as, `account.signOut` signs it out and `account.signIn` opens the sign-in page in
  that environment's own browser: the page comes back there, so the phone is told no address. Each takes an environment's name. The account is never deleted
  from a phone.
- With `otherAgents`, `others.look` lists what Claude Code, Codex and OpenCode have set up on the linked environment and `others.take` takes over what the
  person ticked, by the ids of that list. What runs or connects waits for its own card, as at the computer.
- With `onePicks`, `point.active.list` and `point.active.set` read and pick which of several plugins fills a place only one can.
- With `pluginPanels`, `session.pluginPanels` lists the panels plugins add beside a coding session, and `session.openPluginPanel` draws one on the
  environment that runs the session, out of sight and in the size the phone gives. The phone watches and takes it as a browser tab. No agent sees it.
- `plugin.grant.list` lists the files and folders the person picked for a plugin, and `plugin.grant.remove` takes one back. Picking one stays with the
  computer, whose file chooser it is.
- With `libraryCreate`, `library.create` takes a name and a format (`docx`, `xlsx`, `pptx`, `whiteboard`, `datapage` or `svg`).
  Only the environment supplies the bytes. A new name in its Library prevents replacement. Open the returned ID with `library.read`.
- `archive.list` and `archive.history` page over older conversations. The phone receives only message words and pagination, never raw model
  reasoning. Restore current archived sessions through `session.organize`. `agent.listOutside` and `agent.adoptOutside` use the linked
  environment's agent and its opaque choice.
- `plugin.get` omits manifest contents, findings and log lines. `plugin.settings.get` returns the visible plain fields and the panel's
  non-secret section order. Preserve unknown names when writing the order through `plugin.settings.set` with `noSecret: true`.
  `plugin.connector.list` and `plugin.index.list/search/add/remove` provide the catalogue. Adding an index from a paired phone asks the
  person to approve its HTTPS address before the environment saves it or contacts it. Removal asks when installed plugins rely on it.
  `plugin.install` takes an index, package,
  built-in part or connector URL. The existing installation card still decides. `plugin.update` lists or asks on a card. Removing an index
  and `plugin.auth.signOut` use the card form. `plugin.pin`, `plugin.setScope`, `plugin.setPlace`, `plugin.setComputers` and `plugin.setOptedOut`
  are named changes. `session.connectorSignIn` starts the environment's own connector flow.

## What a phone still cannot do

Remove, restore or move a bot, or edit more of it than its instructions and its entries of the settings list (above: name, model, visual answers, whether it sets routines by itself, its local network); set more of a bot's user layer than that;
pair another device or read and write the general folder tree. It can read a session's folder through `session.files`.
Bot and account deletion, erasing an environment, the full plugin logs, key renewal, main handover and the desktop browser's internal controls stay off the phone list.
The remote role's list is the whole of it, and a test fails if a call is added to or taken from it.

## A lost phone

A phone that is lost or stolen and still paired is, to the engine, its owner at the keyboard. Everything above is open to whoever holds it
and can unlock it, until the phone is removed. The engine does not and cannot tell the owner from a thief by what is asked. In plain words,
a person holding a paired, unlocked phone can:

- read every bot's conversation, every session's history, diffs and files it names, and message any of them;
- have any bot read any file in the home it can open and relay what is in it into the conversation the phone reads (exfiltration by
  messaging alone, bound by nothing below);
- watch the person's browser, in pictures or live, tab by tab (`browser.picture`, `browser.stream`);
- run up the person's provider cost: change the model of a session or a bot to the dearest one (`session.setModel`), start coding sessions
  (`agent.start`) and send to bots, with no limit on how many messages;
- start coding sessions in any folder of the home, make up to five bots a day, and send files and pictures within the limits below;
- change any entry of the settings list the person could change in Settings at a computer, among them an environment's level, raised to
  Fully automatic after the phone's own confirmation, and the keys of the person's providers (a key is written, never read back); switch plugins and tools, change the private files and the
  saved secrets (written, never read back);
- remove the person's other devices (`device.revoke`) and move the main computer (`main.set`). Each raises a card, and a phone answers
  cards with its own answer key, so **the card stops nobody who holds the unlocked phone** (a phone moving the main computer, or removing
  a device it asked to remove, answers its own card): it is a mis-tap check, and a notice on the person's other devices. The owner decided
  on 2026-11-24 to keep that so (a paired phone is a full remote, its own cards included). What a phone can no longer do is answer the
  card of a removal the PERSON started at a computer, nor another phone's: see the next section.

What the person does about a lost phone: **remove the phone, both of its apps, in a computer's Settings, and answer the card at that
computer. A phone cannot block it.** A phone with MOSS and MOSS Code both paired is TWO devices (one for each app), each in the devices list
of Settings as its own entry, and both must be removed, one after the other: take out only one and the other still holds the phone's
doors. The list shows each entry by the name the phone gave it and "Phone · MOSS" or "Phone · MOSS Code" (the app it paired as, from the
registry's record; a phone that recorded none shows "Phone" alone), and the "Remove this device?" card has the same app as its own row,
"The app", built by the engine from the registry and never from the device's own text. So the person recognises the two as the entries
that carry the lost phone's name, one of each app, and removes both. Settings' devices list calls
`device.revoke`; Settings closes while the card waits. Removing raises the engine's "Remove this device?" card, which the person answers at
that computer, in the app's own window.

**The card is answered at a computer, never on a phone** (`packages/core/src/approvals/broker.ts`, `ApprovalRequest.computersOnly` and
`aboutDevice`):

- A revoke the person starts at a computer is answered at a computer (any of their computers), and no phone, of any app, sees it or may
  answer it. That includes the phone's OTHER app: it is a device of its own, but whoever holds the phone holds both, so it could otherwise
  deny the card that removes the first.
- A revoke a phone itself asked for (`device.revoke` from the phone's own link) can still be answered by that same phone (the owner's
  decision, untouched) and at a computer. No OTHER phone may answer it, and the device it names never may.
- The device the card names never gets it and never answers it, in every case.
- Leaving is not a removal: when a phone itself asks to leave (`device.leave` over its own link), that phone may answer the card, and so may a
  computer; no other phone sees it.
- "A computer" is decided from the engine's own device registry, the kind recorded when the device paired (`desktop`, or `server`), and never
  from anything the answering device says about itself. A device the registry doesn't know, a phone, a browser and a cloud folder are not
  computers. The refusal is by the id of the answering device and by the id in a signed proof, so it holds whether the answer comes over
  the phone's own link or as a signed answer another computer relays (the proof names the device), and before any signature is checked.
- Phones that may not answer are not sent the card and it is not in their lists: not in `card.list`, not read by `card.get`, not sent as
  an event (nor when the answer comes: not `card_resolved` either), not replayed when the phone subscribes late. They do not get a notice
  that the owner is trying, either.
- The two cards the devices' group raises for the same removal (the cosign card another computer's removal request raises, and the "which
  keys to keep" card) carry the same rule: a computer's alone. Another computer, the app at the computer, answers as before, and the
  first answer wins.

The rule is on cards about a device's removal only: the other device cards were checked and need none (see below).

Once the card is answered yes, that computer cuts the phone's links at once (the registry's change reaches the transport in the same
process, `links/transport.ts` `#revoked`, which shuts the link with `CLOSE_REVOKED`; a later connection from its key is closed as revoked;
and the phone doors read the registry at every call, so a call racing the removal is refused). Then the removal is told to the account
service, the push and hooks services and the devices' group, each step kept and retried until the service confirms it
(`devices/account-devices.ts`). So the speed is: this computer at once, after the yes; each other environment that is on, at once too, by the devices' one group (spec §8.1);
one that is off, when it is next linked with any of them, and until then that computer still lets the phone in. Removing does not undo
anything: what the phone started, made, sent or relayed stays, and the person is told what that device held;
keys it already holds cannot be taken back.

In Settings, confirm removal on the card in the app. In your own terminal, run `moss device list` and then
`moss device revoke <name>`. The CLI asks for confirmation and calls `device.revoke` as the user over v1.
The engine needs no second card for that terminal request. A bot, plugin or phone cannot use that path.
Use `moss device rename <name> <new-name>` to change a name. Check this computer's relay with `moss device relay get`
or choose one with `moss device relay set n0`, `moss device relay set off` or `moss device relay set custom <https-url>`.

Other cards that name a device's standing, checked: a rename raises no card (it applies at once); a main-computer change names a
computer, and a phone is never one; a computer's level raise is refused to every caller but the terminal and a lowering does not cut a
device off; the answer-key hand-over already refuses an answer from the key it replaces (`own-key-answered`); an add card is about a
device that is not yet paired and holds no link to receive it.

What bounds a lost phone before then, in order:

1. The phone's own lock and the app's lock, which are outside the engine.
2. The removal above, from any computer's Settings or from another paired phone.
3. The limits on the added doors: five bots a day, 500 MiB and 200 files a day, four uploads open, nothing executable, no file
   outside a folder the engine picks, a name and a model for a bot and never its instructions. A picture, once whole, leaves the sweep's
   ledger (like a picture the desktop stages, it stays in the session's temp folder); only the daily cap bounds the pictures a phone sends
   and no message names. None of these limits bounds messaging, model choice, browser watching or what a bot relays.
4. The cards for a start in a folder this computer has never run a session in, a backend with no sandbox the engine counts on, and the
   tools a session asks to use. They are no barrier to a thief holding the phone, for the reason above, and a barrier only for what is not
   answered from that phone. (Lowering a computer's level makes it stricter, and a raise is refused to a phone, so the level is not a way in.)
