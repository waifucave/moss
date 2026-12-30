// What MOSS's log FILE may hold (`<home>/logs/moss-app.log`). Bots can read the home's logs, so the file is for explaining a dead
// button and nothing a message, a card or an error could carry: the check that refused and the milliseconds, the app's lifecycle
// lines (connect, disconnect, versions) and error KINDS (a code, a class, an outcome), never an error's message text, a card's id
// or text, or a bot's name.
//
// `log()` in index.ts still prints every line to the process's output and keeps it in memory as it always did (the acceptance
// reads card ids there); only what is written to the file goes through `fileLine`. It is DEFAULT-DENY: a line is written as it is
// when it matches a pattern below whose variable parts are only numbers, versions and fixed words; a line that carries text of
// someone else's (an error's message, a card id, a name, a page's word) is rewritten to its fixed part; any other line is reduced
// to its source word and "text not kept". A new log line is therefore never in the file until it is added here (the test in
// test/moss-app-log.test.ts counts MOSS's log call sites and fails on a new one).

import { REPLY_FAILURE } from "../../../../packages/app-release/src/reply-log";

const V = "[\\w.+-]{1,40}";

/** Lines written as they are: fixed words, numbers, versions, kinds. */
const KEEP: RegExp[] = [
  REPLY_FAILURE,
  // The start's timing lines (packages/app-release/src/start-time.ts): a step's fixed words and milliseconds, nothing else.
  /^start-time: (?:(?:main process running|ready|session hardened|window loaded|window ready to show|first dial|connected|engine attached|layers listed|(?:connection|pair) [a-z-]{1,24}) at \d{1,9} ms|(?:engine (?:install|prepare)|autostart (?:status|enable|start)|answer key read and signed|(?:connection|pair) (?:dial|prove|hello)) took \d{1,9} ms \(done at \d{1,9} ms\))$/,
  /^answer key: (?:the kept key couldn't be read(?: this start; it is kept as it is, and this start's key is in memory only|; a new one is made)|MOSS's key is registered for this device|the engine holds another key for MOSS on this device(?:, and this one can't replace it)?|MOSS's new key waits on the engine's card \(its earlier key was lost\))$/,
  new RegExp(`^connection: (?:connected as surface [\\w.-]{1,40} \\(mount: [\\d?]+ points\\)|the engine went away without saying so|MOSS is ahead of the engine \\(${V}\\); only the release door is open|[a-z-]{1,24})$`),
  /^host: (?:the engine gave up starting the host \(MOSS says so in its window\)|the host is back)$/,
  /^send: (?:refused by the engine connection \(MOSS isn't connected to its engine\)|the engine took nothing \((?:no answer in time|the connection closed|the engine refused \(code -?\d{1,6}\)|failed), \d{1,9} ms after the call\))$/,
  /^press: [a-z ]{1,20} taken; the process itself was not running for \d+ ms of the press's age$/,
  /^[a-z ]{1,20}: refused by the press check \([a-z' ]{1,80}(?:, \d+ ms past its bound)?(?:; the process itself was not running for \d+ ms)?\)(?: \(\d+ like it left out\))?$/,
  /^voice: (?:talk held \(\w{1,12}\)(?: while the last words are written: it begins after)?|the talk command didn't run \(no voice plugin's talk command, or the engine didn't take it\))$/,
  /^updater: the engine was still (?:answering|closing) after 15 s; update deferred$/,
  // CI's acceptance only (xvfb-visible.ts, folded out of a release build): which display the window is shown on, or why it isn't.
  /^window: visible-on-xvfb(?:: :\d{1,9} is served by Xvfb; the windows are real visible ones| asked for but not taken \((?:not Linux|CI is not true|no DISPLAY|the server on \S+ is (?:not known|\S+), not Xvfb)\); the windows stay as a headless run has them)$/,
  /^window: (?:shown while headless|small while a bot works with the screen|at its own size again|the test seam says MOSS's window is (?:in front|not in front))$/,
  /^window: refused a request off MOSS's own schemes \([a-z][a-z0-9+.-]{0,20}\)$/,
  /^sealed: refusing a sealed load \(no channel\)$/,
  /^picture: input refused \(watch only\): a [a-z]{1,12} on the bot's screen reaches nothing$/,
  /^overlap: (?:the OS window list wasn't read for a press \((?:no window list here|no window id)\); the in-page check stands alone|the OS window list read for a press \(\d+ above, \d+ of MOSS's own(?:; headless: its own only)?(?:; no point: a keyboard press)?\))$/,
  /^audio: muted \(headless: every page muted\)$/,
  // MOSS's end waited for answers to its own pages (leaving.ts).
  /^leaving: \d{1,6} answer\(s\) to the app's pages were still going out; (?:stopped|\d{1,6} still are) after \d{1,9} ms$/,
  /^quit: (?:the system ends MOSS \(the engine is not told to quit\)|the engine asked for it; nothing to tell|not connected; nothing to tell|told the engine \(pair\.quit, no hand-over\))$/,
  /^release: the new engine has no room: \d{1,6}(?:\.\d)? [MG]B more is needed$/,
  new RegExp(`^release: (?:this copy of MOSS is recorded|the engine wasn't put under the home; MOSS starts its own copy|the engine starts from the home's copy \\(release ${V}(?:, the login item re-registered from it)?\\)|the update downloaded but did not start installing; checking again later|${V} was installed and isn't here: the person is told, and it is tried again later|the update downloaded but the app still runs; checking again later|the try can't be noted; nothing is installed until it can|the person went back from ${V}; ${V} waits for their press|no engine answers after the switch; starting it through the OS|no notice|notice [a-z-]{1,30}(?: \\([a-z-]{1,30}\\))?|a test build's stand-in update installs here \\(nothing is installed\\)|the login item was not re-registered from the home's engine \\(exit \\S{1,8}\\)|asked the OS to start the new engine \\((?:ok|failed, \\S{1,8}(?:, (?:the OS refused|no answer in time|no login unit|other))?)\\)|the engine has no login item; registered it so the new engine starts under supervise \\((?:ok|failed, \\S{1,8}(?:, (?:the OS refused|no answer in time|no login unit|other))?)\\))$`),
  new RegExp(`^updater: (?:installing ${V}(?: now the daemon is idle| at the user's Quit)?|the daemon can't be asked whether it is idle; the update waits|the daemon refused the update's exit; ${V} waits for the next idle moment|no GitHub publish settings in app-update\\.yml; this build doesn't update itself)$`),
  // An update that didn't work (updater.ts, install-attempts.ts).
  new RegExp(`^updater: (?:an install of ${V} came to nothing; it isn't tried again by itself yet|no engine runs, so nothing can be cut off|the try can't be noted; nothing installs by itself until it can|the person went back from ${V}; it waits for their press|${V} takes the place of ${V}|${V} is installed|${V} can't be taken: (?:this copy runs from a disk image|the disk is full)|the download stopped moving; the next check starts it anew|the update server can't be reached)$`),
  /^sealed: answer refused \((?:no such sealed button|the password wasn't taken|MOSS didn't learn where the press landed|the button was covered or not shown at the press|no visibility reading came with the press(?: \((?:no press|another press|another page load|already used|over the bound|no report)\))?|the router hasn't placed this card|the card is placed (?:on the island|elsewhere|in another window)|MOSS's window isn't showing|MOSS's window isn't in front|not MOSS's window|no device|no option named|MOSS saw no press of its own land in this button \([^()]{1,200}\))\)$/,
  /^sealed: answer refused \(MOSS's answer key isn't registered \((?:refused|waiting|[a-z-]{1,24})\)\)$/,
];

/** Lines that carry someone else's text, rewritten to their fixed part. */
const REDUCE: [RegExp, string][] = [
  [/^connection: the endpoint isn't this user's engine\b.*/, "connection: the endpoint isn't this user's engine; MOSS sent it nothing"],
  [/^connection: a listener for .*/, "connection: a listener failed"],
  [new RegExp(`^connection: the engine refused the hello \\(behind, needs (${V})\\)$`), "connection: the engine refused the hello (behind, needs $1)"],
  [/^connection: the engine refused the hello\b.*/, "connection: the engine refused the hello"],
  [/^connection: the release door failed\b.*/, "connection: the release door failed"],
  [/^connection: setting up failed\b.*/, "connection: setting up failed"],
  [/^connection: started the engine through the OS \(.*\): (ok|failed, \S{1,8}(?:, (?:the OS refused|no answer in time|no login unit|other))?)$/, "connection: started the engine through the OS: $1"],
  [/^engine: ([\w.]{1,60}) failed\b.*/, "engine: $1 failed (error)"],
  [/^voice: the talk command is .*/, "voice: a talk command is set"],
  [/^voice: no talk command\b.*/, "voice: no talk command"],
  [/^updater: the attempt wasn't noted\b.*/, "updater: the attempt wasn't noted"],
  [/^updater: this version wasn't noted\b.*/, "updater: this version wasn't noted"],
  [/^updater: .*; (starting again|quitting)$/, "updater: recovering (reason not kept); $1"],
  [/^the engine asked MOSS to leave\b.*/, "the engine asked MOSS to leave"],
  [/^release: (?:this copy of MOSS|this app's record) was not (?:recorded|written)\b.*/, "release: this copy of MOSS was not recorded"],
  [/^release: not recorded\b.*/, "release: not recorded"],
  [new RegExp(`^release: looking for release (${V}): (\\w{1,16})\\b.*`), "release: looking for release $1: $2"],
  [/^release: the engine did not take release\.bring\b.*/, "release: the engine did not take release.bring"],
  [/^release: starting the (?:new )?engine failed\b.*/, "release: starting the engine failed"],
  [/^release: the login item was not re-registered from the home's engine: .*/, "release: the login item was not re-registered from the home's engine"],
  [/^quit: the engine didn't take pair\.quit\b.*/, "quit: the engine didn't take pair.quit"],
  [/^presence: not taken\b.*/, "presence: not taken"],
  [/^overlap: no window list\b.*/, "overlap: no window list; the in-page check stands alone"],
  [/^overlap: the OS window list couldn't be read for a press\b.*/, "overlap: the OS window list couldn't be read for a press; the in-page check stands alone"],
  [/^updater: pair\.exiting\{update\} refused or not answered\b.*/, "updater: pair.exiting{update} refused or not answered"],
  [/^updater: the install threw\b.*/, "updater: the install threw"],
  [/^updater: install\.json not written\b.*/, "updater: install.json not written"],
  [/^card: \S+ is drawn nowhere now; the notification ".*" (shown|\(not shown: (?:off|headless|no notifications)\))$/, "card: a card is drawn nowhere now; the notification $1"],
  [/^card: \S+ \(a change the person made\) left the window as it was; notification (shown|not shown \((?:switched off|headless|no notifications)\))$/, "card: a card (a change the person made) left the window as it was; notification $1"],
  [/^sealed: a press over .* reached no sealed page; it says press again$/, "sealed: a press reached no sealed page; it says press again"],
  [/^sealed: press on \S+: fresh report (uncovered|none in time|covered) after (\d+) ms$/, "sealed: a press: fresh report $1 after $2 ms"],
  [/^sealed: press on \S+: .*/, "sealed: a press: (the page's word not kept)"],
  [/^sealed: \S+ \S+ in MOSS's window said nothing visible (\d+) ms after it loaded: its frame (was hidden and shown again so its page reads itself again|wasn't found in its embedder)$/, "sealed: a card in MOSS's window said nothing visible $1 ms after it loaded: its frame $2"],
  [/^sealed: answer accepted for \S+ \((click|key)\)$/, "sealed: an answer was accepted ($1)"],
  [/^sealed: answer refused \(the engine refused the answer\b.*/, "sealed: answer refused (the engine refused the answer)"],
  [/^sealed: answer refused \(a window lies over the button\b.*/, "sealed: answer refused (a window lies over the button)"],
  [/^sealed: answer refused \(MOSS's answer key isn't registered\b.*/, "sealed: answer refused (MOSS's answer key isn't registered)"],
];

/** The line as the file may hold it. */
export function fileLine(line: string): string {
  const one = line.replace(/[\r\n]+/g, " ");
  if (KEEP.some((r) => r.test(one))) return one;
  for (const [r, to] of REDUCE) {
    const m = r.exec(one);
    // Only the fixed text and the pieces the pattern names: nothing of the line outside them is carried over.
    if (m !== null) return to.replace(/\$(\d)/g, (_, n: string) => m[Number(n)] ?? "");
  }
  const source = /^([A-Za-z][A-Za-z ]{0,24}):/.exec(one)?.[1];
  return `${source ?? "log"}: (text not kept in the file)`;
}
