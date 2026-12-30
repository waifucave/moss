// What MOSS Code's log FILE may hold (`<home>/logs/app.log`). Bots can read the home's logs, so the file is for explaining what the app
// did (a refused press, a plugin's part that would not load, a connection that dropped) and nothing a message, a card, a page or an
// error could carry: it holds the check that refused, the numbers, the app's lifecycle lines and error KINDS (a code, a class, an
// outcome), never an error's message text or stack, a card's id or text, a page's address, a key that was pressed, or a word of a
// plugin's own besides its id.
//
// `log()` in index.ts still prints every line to the process's output as it always did (the acceptance run reads its card ids and
// timings there); only what is written to the file goes through `fileLine`. It is DEFAULT-DENY, as MOSS's own file is
// (`apps/moss/src/main/file-log.ts`): a line is written as it is when it matches a pattern in KEEP, whose variable parts are only
// numbers, versions, one word from a closed set, or ONE token of a plugin's, mount's or surface's id (no spaces, at most 100
// characters: the plugin list in the home's files names them anyway); a line that carries text of someone else's (an error's message, a
// card's id, a page's address, a plugin's words) is rewritten to its fixed part by a rule in REDUCE; any other line is reduced to its
// source word and "text not kept". A new log line is therefore never in the file until it is added here: the test in
// test/file-log.test.ts counts the literal logging call sites in every file of the app and fails on a new one.

import { isKnownTreeMethod } from "./ui/tree-calls";
import { REPLY_FAILURE } from "../../../../packages/app-release/src/reply-log";

const V = "[\\w.+-]{1,40}";
/** An Electron process type as the metrics name it ("Browser", "Tab", "GPU", "Sandbox helper", "Pepper Plugin Broker"): one to three words. */
const PROC = "[A-Za-z.-]{1,24}(?: [A-Za-z]{1,12}){0,2}";
const N = "\\d{1,9}";
const SN = "-?\\d{1,6}";
const DEC = "[\\d.]{1,10}";
/** One plugin's, mount's or surface's id (or ref) as one token: letters, digits and the id grammar's punctuation, no spaces. */
const REF = "[\\w.:/#@+-]{1,100}";
/** A word from a closed set the app's own code spells out (a kind, an outcome, a phase). */
const W = "[a-z-]{1,24}";
/** What the app calls a window or a surface (`surfaceName` in index.ts): its fixed phrases, a window number, or a surface's ref. */
const SURF = `(?:a frame with no window|the main window|the session window session\\.\\d{1,6}|the window's strip \\(window \\d{1,6}\\)|the fallback card \\(window \\d{1,6}\\)|window \\d{1,6}|${REF})`;
/** The ipc counters' pairs: `name count`, comma-separated, none to eight; a name has no space, quote, slash or sentence in it. */
// The calls part of a counters line: at most four method names or event types (letters, digits and . _ : -; the app's own fixed names, the SDK catalog's camelCase call paths, or `other`), each with a count.
const IPC_CALLS = "(?:[A-Za-z][A-Za-z0-9._:-]{0,47} \\d{1,9}(?:, [A-Za-z][A-Za-z0-9._:-]{0,47} \\d{1,9}){0,3})";
const IPC_PAIRS = "(?:[\\w:.-]{1,60} \\d{1,9}(?:, [\\w:.-]{1,60} \\d{1,9}){0,7})?";
/** A card's id, which the file never keeps. */
const CARD = "\\S{1,100}";
const OKFAIL = "(?:ok|failed, \\S{1,8}(?:, (?:the OS refused|no answer in time|no login unit|other))?)";

const kp = (source: string): RegExp => new RegExp(`^(?:${source})$`);

/** Lines written as they are: fixed words, numbers, versions, kinds, one id token. */
export const KEEP: RegExp[] = [
  REPLY_FAILURE,
  // The start's timing lines (packages/app-release/src/start-time.ts): a step's fixed words and milliseconds, nothing else.
  /^start-time: (?:(?:main process running|ready|session hardened|window loaded|window ready to show|first dial|connected|engine attached|layers listed|(?:connection|pair) [a-z-]{1,24}) at \d{1,9} ms|(?:engine (?:install|prepare)|autostart (?:status|enable|start)|answer key read and signed|(?:connection|pair) (?:dial|prove|hello)) took \d{1,9} ms \(done at \d{1,9} ms\))$/,
  // answer-key.ts
  kp(String.raw`answer key: (?:the kept key couldn't be read; a new one is made|the core didn't say which card; the new key stays staged|replacing it waits on its card|kept \(the replacement's card is over\)|the core doesn't hold the new key yet; it stays staged|replaced|the new key stays staged in this environment's store until the next start|this environment's secret store is plain text \(no Secret Service\); the key stays in memory|the new key waits on the engine's card \(an earlier key of this program was lost\))`),
  kp(String.raw`answer key: (?:kept \(the replacement was ${W}\)|registered \(${W}\)|registered after ${N} tries|trying again \(in ${DEC} s, and on a growing wait while the core can't take it\))`),
  // host-runtime.ts and the host's lines in index.ts
  kp(String.raw`host: (?:the installed MOSS runs: this one keeps its pill away|the installed MOSS doesn't run: this one shows its pill|MOSS or MOSS Code runs|neither MOSS nor MOSS Code runs|safe mode ends at its next start|stop everything: kept working|stop everything: (?:stopped|kept|no-engine)|ready(?: \(safe mode\))?|a window (?:is|is no longer) in front|the engine gave up starting the host \(the notice (?:not shown: (?:headless|no notifications)|shown)\))`),
  // pair: the app's connection to the engine
  kp(String.raw`pair: (?:main\.handOver at suspend: (?:ok|no)|ignored a (?:ui_settings_changed|card_requested|card_placed) event that isn't one|the daemon's UI settings aren't valid; the defaults apply|an empty UI list while a shell is showing; keeping it until it lasts|no plugin has UI yet; asking again in ${N} ms|connected after the window said MOSS can't start|the daemon went away without saying so|no daemon for ${N} s: the window says MOSS can't start; still trying|registered the daemon's login item: ${OKFAIL}|this app \(release ${V}\) is behind the engine \(${V}\); it updates to ${V} before it connects|this app is ahead of the engine \(${V}\); only the release door is open|the daemon doesn't serve [\w.]{1,60} yet; the app runs without it and asks again)`),
  kp(String.raw`updater: the engine was still (?:answering|closing) after ${N} s; update deferred`),
  // The app's end waited for answers to its own pages (leaving.ts).
  kp(String.raw`leaving: ${N} answer\(s\) to the app's pages were still going out; (?:stopped|${N} still are) after ${N} ms`),
  // The shared release code (packages/app-release: release.ts, updater.ts, engine-launch.ts) logs through the same `log`.
  kp(String.raw`updater: (?:installing ${V}(?: now the daemon is idle| at the user's Quit)?|the daemon can't be asked whether it is idle; the update waits|the daemon refused the update's exit; ${V} waits for the next idle moment|no GitHub publish settings in app-update\.yml; this build doesn't update itself)`),
  kp(String.raw`updater: (?:${V} waits for the person: this computer is in use|the person pressed to install ${V}|the person kept the app open; the update waits)`),
  // An update that didn't work (updater.ts, install-attempts.ts).
  kp(String.raw`updater: (?:an install of ${V} came to nothing; it isn't tried again by itself yet|no engine runs, so nothing can be cut off|the try can't be noted; nothing installs by itself until it can|the person went back from ${V}; it waits for their press|${V} takes the place of ${V}|${V} is installed|${V} can't be taken: (?:this copy runs from a disk image|the disk is full)|the download stopped moving; the next check starts it anew|the update server can't be reached)`),
  // The test twin's feed seam (packages/app-release/src/test-feed.ts and its call in index.ts; a test-marked build's only, folded out of a
  // real one): the seam's marker as one word (not spelled out here: a real build carries none of the seam, scripts/release/feed-guard.ts),
  // the try's loopback feed, a version, a fixed reason.
  kp(String.raw`updater: moss-test-${W}: (?:the try's feed http://127\.0\.0\.1:${N}/(?:[\w-]{1,40}/){0,3}, checked with the try's key|${V} downloaded and checked|nothing is installed; the app ends here|not taken \(the (?:feed address isn't http://127\.0\.0\.1:<port>/|key isn't an Ed25519 public key in base64)\))`),
  kp(String.raw`release: the new engine has no room: \d{1,6}(?:\.\d)? [MG]B more is needed`),
  kp(String.raw`release: (?:the engine wasn't put under the home; this app starts its own copy|the engine starts from the home's copy \(release ${V}(?:, the login item re-registered from it)?\)|the update downloaded but did not start installing; checking again later|${V} was installed and isn't here: the person is told, and it is tried again later|the update downloaded but the app still runs; checking again later|the try can't be noted; nothing is installed until it can|the person went back from ${V}; ${V} waits for their press|the update waits: a panel holds work that isn't saved and the person kept the app open|no engine answers after the switch; starting it through the OS|no notice|notice [a-z-]{1,30}(?: \([a-z-]{1,30}\))?|a test build's stand-in update installs here \(nothing is installed\)|the login item was not re-registered from the home's engine \(exit \S{1,8}\)|asked the OS to start the new engine \(${OKFAIL}\)|the engine has no login item; registered it so the new engine starts under supervise \(${OKFAIL}\))`),
  // windows, audio, the test seams
  kp(String.raw`window: (?:the test's size ${N}x${N}|the test's size let go|the test seam (?:says the main window is (?:in front|not in front)|closes the main window|opens the main window)|a drag began \(window at ${SN}, ${SN}; cursor at (?:${SN}|\?), (?:${SN}|\?)\)|a drag ended with the window where it began \(${SN}, ${SN}\)|the test seam moves the main window to \(${SN}, ${SN}\)|moved by its title area, from \(${SN}, ${SN}\) to \(${SN}, ${SN}\)|shown invisible while headless \(the sealed smoke's input routing: opacity 0, ignores the mouse\))`),
  // A session's own window (session-windows.ts): its opening, the bound, a tab's drop, a move back, the kept windows at a start.
  kp(String.raw`window: (?:a session window was not opened \(${N} are open\)|session window session\.${N} opened(?: \(kept from the last run\))?|a session window moved back to the main window|small while an agent works with the screen|at its own size again|the text size is (?:small|default|large)|a tab's drop (?:opens its session in a window of its own|moves its session back to the main window|changes nothing)|the kept session windows wait \(the session list could not be read\)|${N} kept session window\(s\) not opened again \(their sessions are gone\))`),
  // The window seam's `state` read (a test-marked build only): yes/no flags, numbers, a scale.
  kp(String.raw`window: the test seam reads the main window: (?:none|shown (?:yes|no), minimized (?:yes|no), focused (?:yes|no), offscreen (?:yes|no), painting (?:yes|no|n/a), frame rate (?:${N}|n/a), throttled (?:yes|no), bounds ${SN},${SN} ${N}x${N}, display ${N}x${N} at ${SN},${SN} scale ${DEC})`),
  kp(String.raw`surface: the test seam reads a window: (?:none|shown (?:yes|no), held back (?:yes|no), can take the keyboard (?:yes|no), has it (?:yes|no), a window of this program has it (?:yes|no))`),
  // xvfb-visible.ts (CI's acceptance host only: the call is folded out of a release build): which display served it, or why the host's surfaces stay offscreen. A display name and one tool's name: nothing personal.
  kp(String.raw`window: visible-on-xvfb: :${N} is served by Xvfb; the windows are real visible ones`),
  kp(String.raw`window: visible-on-xvfb asked for but not taken \((?:not Linux|CI is not true|no DISPLAY|the server on \S+ is (?:not known|\S+), not Xvfb)\); the windows stay as a headless run has them`),
  kp(String.raw`window ${N} (?:stayed unresponsive: restarting in safe mode|went unresponsive; not answering: (?:none|${REF}(?:, ${REF})*))`),
  kp(String.raw`window ${N}: every document answers; it has ${N} s to come back`),
  kp(String.raw`layers: (?:MOSS's parts answered nothing after a page ended: their process is ended and they are loaded again|could not look at MOSS's parts)`),
  kp(String.raw`audio: (?:muted \(a headless run or a test build\)|NOT muted in a headless run or a test build|all plugin sound (?:muted|unmuted) from the tray)`),
  kp(String.raw`smoke: the restart is left out`),
  kp(String.raw`smoke click: sent to a surface window \(visible=(?:true|false)\)`),
  kp(String.raw`smoke drop: sent to a surface window`),
  kp(String.raw`render: a render window ${N}x${N} opened \(hidden, offscreen\) as window ${N}`),
  kp(String.raw`terminal: a paste of several lines was turned down`),
  kp(String.raw`welcome: this home isn't set up for a first reply; the setup guide opens`),
  kp(String.raw`ipc: counters on \(every 5 s: messages by channel, CPU by process; no payloads\)`),
  // The counters (ui/ipc-stats.ts `ipcLine`): rates, then the most-sent channels and message types as NAME COUNT pairs (a name is the app's own
  // channel or message type: letters, digits, `-`, `.`, `:`, at most 60 characters; at most 8 pairs a side), then each process type's CPU share.
  kp(String.raw`ipc: ${DEC} s in ${DEC}/s \(${IPC_PAIRS}\) out ${DEC}/s \(${IPC_PAIRS}\) cpu(?: ${PROC} ${DEC}%){0,24}(?: calls \(${IPC_CALLS}\))?`),
  kp(String.raw`diag: cpu over ${DEC} s(?: ${PROC}:\d{1,9} -?${DEC}%){1,40}`),
  // the press check and the refusals
  kp(String.raw`press: a mouse down was recorded in window ${N} at -?${N},-?${N}`),
  kp(String.raw`press: a pointerdown was reported in window ${N} with no press to take it`),
  kp(String.raw`talk: refused \((?:not a session|MOSS Code isn't running|the frame reported no user activation)\)(?: \(\d{1,6} like it left out\))?`),
  kp(String.raw`send: refused \((?:not a place the user's words go|MOSS Code isn't running|the frame reported no user activation)\)(?: \(\d{1,6} like it left out\))?`),
  kp(String.raw`overlap: (?:the OS window list wasn't read for a press \((?:no window list here|no window id)\); the in-page check stands alone|the OS window list read for a press \(${N} above, ${N} of this program's own(?:; headless: its own only)?(?:; no point: a keyboard press)?\))`),
  // sealed pages and cards
  kp(String.raw`sealed: answer refused \((?:the button was covered or not shown at the press|the press's pointer point wasn't known|the page's visibility report didn't come in time|no visibility report came with the press(?: \((?:no press|another press|another page load|already used|over the bound|no report)\))?|a press from a window that has closed|a press from (?:MOSS Code's window|MOSS Code's own card) for a card the router (?:has not placed yet|placed (?:nowhere on this environment \(no window of MOSS's is open\)|in (?:MOSS Code|MOSS)'s window, its (?:conversation|own card)))|no answer key|no client|no option|computer use acting)\)`),
  kp(String.raw`sealed: refusing a sealed load \((?:bad host|bad token|no channel)\)`),
  kp(String.raw`card: ${N} card\(s\) resolved while the connection was down, dropped`),
  // layers and plugins' parts (a plugin or mount is named by its id, one token)
  kp(String.raw`layers: (?:${N} plugin\(s\) with UI|a plugin server's page asked for its first files before its frame's address was known here \(they load\)|stopping a hung layer's process \(${N}\)|window ${N}'s page was loaded anew|command ${REF} to window ${N}: ${N} document\(s\) told, ${N} not bound yet|refused a document load \(an address no mount holds\))`),
  // A part whose page is gone (ui/runtime.ts `comesBack`): which one, why (Electron's own word and code for a window's page, the memory a process last had), and what comes of it.
  kp(String.raw`layers: ${REF} \(${REF}\) in window ${N} stopped \((?:it answered nothing, so its process was ended|it never answered after its start|its page went, its process runs|its process ended(?:; [a-z-]{1,24}, exit code -?\d{1,10})?(?:; ${N} MB a moment before)?)\): (?:it is loaded again, \d of \d|it stopped ${N} times, its place says so|its place says so)`),
  kp(String.raw`layers: unsaved work went with ${REF} \(${REF}\): ${N} part\(s\)`),
  kp(String.raw`surface: ${REF} keeps stopping; it is opened again in ${N} minutes, or when it is asked for`),
  kp(String.raw`layers: cancelled (?:a request for another layer's own data from|${REF}'s icon for) (?:a frame main doesn't know|the ${REF} layer's frame)`),
  kp(String.raw`layers: props for ${REF} were too large and were dropped`),
  // A layer's own connection to the core (the acceptance run reads these two as evidence: scripts/acceptance/evidence-lines.ts).
  kp(String.raw`layers: ${REF}'s layer (?:connected to the core|connection closed \(it no longer shows UI\))`),
  kp(String.raw`layers: ${REF}'s layer couldn't connect \([\w .,:'/()-]{1,120}\)`),
  kp(String.raw`files: ${REF}: the core keeps no grants yet; the page's token works for the media URL only`),
  // A surface put away, summoned or shown again, and how (the tray, or the four-finger tap).
  kp(String.raw`surface: ${REF} (?:put away|summoned(?: over the main window)?|shown|back to its usual place(?: \(not shown: the main window is in front\))?) (?:from the tray|by the four-finger tap|by itself|by its setting|by the person, (?:on it|in its settings))`),
  kp(String.raw`files: ${REF}: (?:a drop gave ${N} grant\(s\)(?:, some refused)?|files\.pick(?:Open|Folder|Save) refused \(no key press or click of the user's just before\))`),
  kp(String.raw`layers: ${REF} \(${REF}\): refused a load of an address it replaced \(its frame has the newer one\)`),
  // a plugin's client changed while its frame holds unsaved work (it keeps its document); the quit seam and the unsaved-work question's answer: ids, a count and fixed words only (no panel title, no path)
  kp(String.raw`layers: ${REF} \(${REF}\): its client changed, but it holds unsaved work; it keeps its document until it lets go`),
  kp(String.raw`layers: ${REF} (?:holds unsaved work or an open dialog|is being typed in): ${REF} is placed once it lets go`),
  kp(String.raw`layers: ${REF} loaded again, but hasn't drawn all it shows after ${N} s: it takes the window all the same`),
  kp(String.raw`notify: a click goes to MOSS(?: Code)?(?:, what it was about is gone)?`),
  kp(String.raw`test: quit seam asks for a Quit \((?:cancel|quit)\)`),
  // main's own question before "Fully automatic", answered by a test's file: a session's only (an environment's names it)
  kp(String.raw`test: main asked Set this session to Fully automatic\?`),
  kp(String.raw`quit \([a-z-]{1,16}\): unsaved work in ${N} panel\(s\), (?:kept open|quit anyway)`),
  // The unsaved-work report to the engine (unsaved-report.ts): fixed words, never a count of files or a name.
  kp(String.raw`unsaved: (?:the engine does not take the report; not sent on this connection|the report did not reach the engine; trying again|the engine could not be told (?:nothing is held|that the private chats are closed))`),
  kp(String.raw`layers: ${REF} \(${REF}\) reported a height of -?${N}`),
  kp(String.raw`layers: ${REF} \(${REF}\) already holds ${N} parts, the most it may: a [a-z-]{1,24} instance of it gets no part placed and shows its fallback`),
  kp(String.raw`layers: refused ${REF}: its layer is ${REF}, not ${REF}`),
  kp(String.raw`layers: ${REF} may not place (?:the [a-z-]{1,24} view \(it needs the browser capability\)|an app view \(it needs a conversation or session read capability\))`),
  kp(String.raw`session: the spellchecker began a dictionary download \([A-Za-z-]{1,12}\); it should be off`),
  kp(String.raw`strings: ${REF}/[\w.-]{1,60} is not a valid locale`),
  kp(String.raw`theme: ${REF}/[\w.-]{1,60} is not a valid theme`),
  // The shell's open panels (ui/shell-trail.ts): a window number, one session kind or "no session", panel ids (a stock name or `<plugin id>#<key>`), and one reason from a closed set.
  kp(String.raw`shell: w${N} (?:no session|bot|side-thread|agent|coding) panels open: (?:none|${REF}(?:, ${REF}){0,15})(?: \((?:closed by the person's press|closed: its filler is missing|closed: a third panel pushed it out|closed by a plugin's request|the tab changed)\))?`),
  kp(String.raw`shell: w${N} press on the bar: ${REF} -> (?:open|closed)`),
  // surfaces, background parts, keys, tray
  kp(String.raw`surface: ${REF} wasn't moved \((?:no primary-button press of the user's just before|a sealed card is pending in this window|the press's place on the screen is unknown)\)`),
  kp(String.raw`surface: ${REF} (?:closed|opened|bounds ${N}x${N}|sized to ${N}x${N}|(?:put away|summoned(?: over the main window)?|back to its usual place \(not shown: the main window is in front\)|shown) [a-z' -]{1,40}|hidden while a card is pending \(a plugin's on-screen part\)|back \(no card pending here\))`),
  kp(String.raw`background: ${REF} (?:stopped|started(?: \(may play sound\))?)`),
  kp(String.raw`focus: ${REF} folded while key: key back to the window it took it from`),
  kp(String.raw`tray: ${REF} names a command ${REF} doesn't have`),
  kp(String.raw`keys: (?:${N} command key\(s\) bound|${REF} (?:down|up|repeat) from its key|${REF} ran from its key)`),
  kp(String.raw`touches: four-finger tap (?:turned (?:on|off)|listening|found no trackpad)`),
  kp(String.raw`touches: (?:the trackpad is heard|a tap of four fingers: (?:${N} surface\(s\) put away or shown|the window of the card that waits comes to the front \((?:MOSS|MOSS Code)\)|nothing here answers it)|four fingers, no tap: ${N} ms, moved ${N}\.${N})`),
  kp(String.raw`menu: ${N} item\(s\) at ${SN},${SN} \(not shown: headless\)`),
  kp(String.raw`open: (?:a bot's conversation|[a-z-]{1,24}(?: [\w-]{1,40})?) for ${REF}`),
  kp(String.raw`quit \(${W}\): (?:MOSS Code only \(the engine and the host keep working\)|the system ends the app \(the engine is not told to quit\)|[a-z-]{1,24})`),
  kp(String.raw`panel: ${REF} drawn for another device, ${N}x${N}`),
  kp(String.raw`float: nothing to show \((?:page|screen)\)`),
  kp(String.raw`browser: (?:the engine (?:starts|stops) a tab's stream [\w-]{1,40} \([\w.,-]{1,60}\)|the test seam pressed the panel at ${SN},${SN} \(${N} view\(s\)\)|a tab's stream [\w-]{1,40} started \([\w.-]{1,40}\))`),
  // The network filter's word on a connection: a port, a count and why, never a page or a host. Without it a page that didn't load can't be explained.
  kp(String.raw`browser network filter: (?:a connection from another process \(port ${N}\) was closed|the browser's own connection from port ${N} was seen only in reading ${N}|the connection from port ${N} isn't the browser's own after ${N} reading\(s\): (?:it isn't in the socket table|its other end is closed already|another process holds it) \(${N} process\(es\) asked for\))`),
  kp(String.raw`browser: (?:view [\w-]{1,40} has (?:(?:a|no) place in the window(?: now)?|its first picture)|the panel drew the host's tab \(${N}x${N}\))`),
  kp(String.raw`web: ${REF}'s page(?: isn't one the app shows \(a URL or a page in its folder, and a partition\)| failed to load \([A-Z_0-9]{1,50}, -?\d{1,6}\)(?:; asking once more)?|'s process went \([a-z-]{1,30}\))`),
  kp(String.raw`mcp-apps: (?:a page asked to open a link with no press just before; it didn't|a page tried to navigate away; it stays|a page's process went \([a-z-]{1,30}\))`),
  // the sealed-click smoke (a test-marked build only)
  kp(String.raw`sealed-click: (?:main window shown invisible for input routing|classic scroll bars on the sealed page \(client ${N}\)|cover put over the button: (?:true|false)|dimmed the button to opacity ${DEC} \(read back; try ${N}\)|dim verdict (?:never flipped|not visible) after -?${N} ms \(was visible before the dim\)|cover verdict (?:never flipped|not visible) after -?${N} ms \(was visible before the cover\)|cover verdict never visible \(not reported visible before the cover\)|button visibility seen=\w{1,10}|button has no size yet, retrying|button rect=${SN},${SN} ${SN}x${SN} offset=${SN},${SN}|press sent at ${SN},${SN}|the button's opacity at the press: [\w.]{1,10}(?: \(another frame than the one dimmed\))?|moss iframe pointer-events: [\w-]{1,20}|input via (?:refused|cdp|sendInputEvent)|missed press set up [\w-]{1,20}|after the missed press state=[\w-]{0,24}|press -?${N} ms into the pulse|press -?${N} ms after the (?:parent )?cover|no button rect \(button=(?:null|ok) chain=(?:ok|null)\)|no sealed frame|fallback input via (?:refused|cdp|sendInputEvent)|fallback press sent at ${SN},${SN})`),
  // pair.ts's remaining fixed lines, and the retry's numbers
  kp(String.raw`pair: setting up the connection failed; (?:given up after ${N} tries|asking again in ${N} ms)`),
];

/** Lines that carry someone else's text, rewritten to their fixed part (and the id, number or kind the pattern names). */
export const REDUCE: [RegExp, string | ((m: RegExpExecArray) => string)][] = [
  [/^main: (uncaught exception|unhandled rejection):[\s\S]*/, "main: $1 (text not kept in the file)"],
  [/^updater: .*; (starting again|quitting)$/, "updater: recovering (reason not kept); $1"],
  [/^window: shown while headless \(.*/, "window: shown while headless"],
  [/^window: shown invisible while headless \(the sealed smoke's fallback card .*/, "window: shown invisible while headless (the sealed smoke's fallback card)"],
  [/^window: a drag was refused\b.*/, "window: a drag was refused"],
  [/^window: a kept session window did not open\b.*/, "window: a kept session window did not open"],
  [/^audio: played unmuted in a headless run or a test build\b.*/, "audio: played unmuted in a headless run or a test build"],
  [/^pair: ([a-z-]{1,24})(?: \(.*\))?$/, "pair: $1"],
  [/^pair: setting up the connection failed: .*; (given up after \d{1,9} tries|asking again in \d{1,9} ms)$/, "pair: setting up the connection failed; $1"],
  [/^pair: (?:a dial failed|a listener for .* failed|the release door's setup failed|setting up the connection failed): .*/, "pair: a connection step failed (text not kept)"],
  [/^pair: the daemon refused the hello \(behind, needs ([\w.+-]{1,40})\)$/, "pair: the daemon refused the hello (behind, needs $1)"],
  [/^pair: the daemon refused the hello\b.*/, "pair: the daemon refused the hello"],
  [/^pair: not starting the daemon \(.*\): the app is quitting$/, "pair: not starting the daemon: the app is quitting"],
  [/^pair: started the daemon through the OS \(.*\): (ok|failed, \S{1,8}(?:, (?:the OS refused|no answer in time|no login unit|other))?)$/, "pair: started the daemon through the OS: $1"],
  [/^pair: (main\.handOver failed|pair\.exiting\{update\} refused or not answered|pair\.exiting was not answered|pair\.quit failed|reloading the registry failed|the window's mount failed|[\w. -]{1,40} failed): .*/, "pair: $1"],
  [/^updater: the engine was still (?:answering|closing) after \d{1,9} s\b.*/, "updater: the engine was still there; update deferred"],
  [/^release: (?:this app's record|this copy of MOSS Code) was not (?:recorded|written)\b.*/, "release: this copy of MOSS Code was not recorded"],
  [new RegExp(`^release: looking for release (${V}): (\\w{1,16})\\b.*`), "release: looking for release $1: $2"],
  [/^release: the engine did not take release\.bring\b.*/, "release: the engine did not take release.bring"],
  [/^release: starting the (?:new )?engine failed\b.*/, "release: starting the engine failed"],
  [/^release: the login item was not re-registered from the home's engine: .*/, "release: the login item was not re-registered from the home's engine"],
  [/^updater: pair\.exiting\{update\} refused or not answered\b.*/, "updater: pair.exiting{update} refused or not answered"],
  [/^updater: the install threw\b.*/, "updater: the install threw"],
  [/^updater: the attempt wasn't noted\b.*/, "updater: the attempt wasn't noted"],
  [/^updater: this version wasn't noted\b.*/, "updater: this version wasn't noted"],
  [/^updater: install\.json not written\b.*/, "updater: install.json not written"],
  [/^the daemon asked the app to quit\b.*/, "the daemon asked the app to quit"],
  [/^host: (the engine stops it|host\.ready was refused|leaving) \(.*/, "host: $1"],
  [/^host: ([\w. -]{1,40}) failed: .*/, "host: $1 failed"],
  [/^screen: no add-on\b.*/, "screen: no add-on; no housing is known"],
  [/^layers: no icon for .*/, "layers: no icon for a plugin"],
  [/^layer: .*/, "layer: an error in a plugin's layer (text not kept)"],
  [/^press: a call from frame \S+ found no press of its own\b.*/, "press: a call from a frame found no press of its own"],
  [/^talk: refused \(.*/, "talk: refused (the reason isn't kept in the file)"],
  [/^send: refused \(.*/, "send: refused (the reason isn't kept in the file)"],
  [/^send: the core refused user\.send\b.*/, "send: the core refused user.send"],
  [/^send: the core refused talk\.open\b.*/, "send: the core refused talk.open"],
  [/^sealed: answer refused \(a window lies over the button\b.*/, "sealed: answer refused (a window lies over the button)"],
  [/^sealed: answer held back \(this desktop's answer key isn't registered\b.*/, "sealed: answer held back (this desktop's answer key isn't registered)"],
  [/^sealed: answer refused at handler\b.*/, "sealed: answer refused at handler"],
  [/^sealed: answer refused \(.*/, "sealed: answer refused (reason not kept)"],
  [/^sealed: core refused answer\b.*/, "sealed: the core refused an answer"],
  [/^sealed: the password wasn't taken$/, "sealed: the password wasn't taken"],
  [new RegExp(`^sealed: ${CARD} button:\\S{1,40} reads in (${SURF}): (ratio \\d{1,6}\\.\\d{4}, isVisible (?:yes|no), button ${DEC}x${DEC}, seen ${DEC}x${DEC}, frame \\d{1,6}x\\d{1,6}, scale ${DEC})$`), "sealed: a card's button reads in $1: $2"],
  [/^sealed: answer accepted for \S+$/, "sealed: an answer was accepted"],
  [/^sealed: the key for \S+$/, "sealed: the person pressed the key that allows a card"],
  [/^sealed: the key for \S+ did nothing \(.*\)$/s, "sealed: the key that allows a card did nothing"],
  [/^card: the note for \S+ wasn't taken \(.*\)$/s, "card: a note that goes with an answer wasn't taken"],
  [/^card: the note for \S+ went with the answer$/, "card: a note went with its answer"],
  [/^card: a note for \S+ wasn't kept \(the card asks no more, or no session asks it\)$/, "card: a note wasn't kept (the card asks no more, or no session asks it)"],
  [/^card: \S+ is over and its note didn't go$/, "card: a card is over and its note didn't go"],
  [/^card: the session of \S+ is at [a-z-]+$/, "card: an answer raised its session's level"],
  [/^card: the window of \S+ couldn't be brought forward: .*/s, "card: the window of a card that waits couldn't be brought forward"],
  [/^card: the session of \S+ keeps its level \(.*\)$/s, "card: an answer didn't raise its session's level"],
  [/^sealed: review opened for \S+$/, "sealed: a part's approve on a card with boxes opened MOSS Code's own card"],
  [new RegExp(`^sealed: ${CARD} (?:\\S{1,40}) (visible|not visible) in (${SURF})$`), "sealed: a card's button is $1 in $2"],
  [new RegExp(`^sealed: press on ${CARD} \\S{1,40} in (?:${SURF}): fresh report (uncovered|none in time|covered) after (\\d{1,9}) ms$`), "sealed: a press: fresh report $1 after $2 ms"],
  [/^sealed: press on \S+ \S+ in .*/, "sealed: a press: (the page's word not kept)"],
  [/^sealed: a press over .* reached no sealed page; it says press again$/, "sealed: a press reached no sealed page; it says press again"],
  [/^sealed: \S+ \S+ in .* said nothing visible (\d{1,9}) ms after it loaded: its frame (was hidden and shown again so its page reads itself again|was left alone, its page reads itself|wasn't found in its embedder)$/, "sealed: a card said nothing visible $1 ms after it loaded: its frame $2"],
  [new RegExp(`^card: ${CARD} (frames asked|a button visible) in (${SURF}) (\\d{1,9}) ms after it arrived$`), "card: $1 in $2 $3 ms after it arrived"],
  [new RegExp(`^card: ${CARD} first ask in (${SURF}) (before it arrived|\\d{1,9} ms after it arrived) \\(([a-z ]{1,16})\\)$`), "card: first ask in $1 $2 ($3)"],
  [new RegExp(`^card: ${CARD} asks in (${SURF}) before the first made: (\\d{1,9}) not yet, (\\d{1,9}) refused$`), "card: asks in $1 before the first made: $2 not yet, $3 refused"],
  [new RegExp(`^card: ${CARD} its place went away too often: the app's own card draws it$`), "card: its place went away too often: the app's own card draws it"],
  [new RegExp(`^card: ${CARD} its place went away \\((its surface closed|a document loaded again)\\): placed again$`), "card: its place went away ($1): placed again"],
  [new RegExp(`^card: ${CARD} pending told to (${REF})'s layer (before it arrived|\\d{1,9} ms after it arrived)$`), "card: pending told to $1's layer $2"],
  [new RegExp(`^card: ${CARD} both buttons visible in (${SURF}) (\\d{1,9}) ms after it arrived$`), "card: both buttons visible in $1 $2 ms after it arrived"],
  [new RegExp(`^card: ${CARD} fallback timer armed \\(a button stopped showing in (${SURF})\\)$`), "card: fallback timer armed (a button stopped showing in $1)"],
  [/^card: a ([a-z-]{1,24}) card \S+ arrived( \(waiting when the app connected\))?$/, "card: a $1 card arrived$2"],
  [/^card: the fallback card for \S+ was not drawn \(its answer is on its way to the core\)$/, "card: the fallback card was not drawn (its answer is on its way to the core)"],
  [/^card: the (window's strip|fallback card) for \S+ is another program's to draw \(([a-z-]{1,16}|no place)\)$/, "card: the $1 is another program's to draw ($2)"],
  [/^card: the (window's strip|fallback card) for \S+ was put away before it was shown$/, "card: the $1 was put away before it was shown"],
  [/^card: \S+ is the window's own to draw$/, "card: a card is the window's own to draw"],
  [/^card: \S+ waits for the window to draw it$/, "card: a card waits for the window to draw it"],
  [/^card: \S+ waits behind what is open over its window$/, "card: a card waits behind what is open over its window"],
  [/^card: the window's strip for \S+ waits until the window is in front$/, "card: the window's strip waits until the window is in front"],
  [/^card: the (window's strip|fallback card) for \S+ was not shown \(headless\)$/, "card: the $1 was not shown (headless)"],
  [/^card: the (window's strip|fallback card) for \S+ \(([a-z-]{1,24})\) is (drawn offscreen for the test's press \(not shown\)|shown)$/, "card: the $1 ($2) is $3"],
  [/^card: \S+ (shown in the [a-z' ]{1,40} \([a-z ,]{1,60}\)|waits for a window \(none is open\)|moved to (?:the [a-z' ]{1,40}|waiting for a window) from (?:the [a-z' ]{1,40}|waiting for a window))$/, "card: a card $1"],
  [/^card: \S+ left the window as it was; notification (shown|not shown \((?:switched off|headless|no notifications)\))$/, "card: a card left the window as it was; notification $1"],
  [/^card: \S+ .*/, "card: a card (text not kept)"],
  [/^router: \S+ placed ([a-z-]{1,16})\b.*/, "router: a card was placed ($1)"],
  [/^notify: closed\b.*/, "notify: closed"],
  [/^notify: a click opened nothing: .*/, "notify: a click opened nothing"],
  [/^test: notification \S+ (pressed|isn't there)$/, "test: a notification $1"],
  [/^notify: (a headless run shows no notification|this desktop has no notifications) \(.*\)$/, "notify: $1"],
  [/^browser: the tab events refused \(.*\); the host's state only$/, "browser: the tab events refused; the host's state only"],
  [/^browser: (shutdown|start|[\w.-]{1,40}) failed: .*/, "browser: $1 failed"],
  [/^browser: the engine refused a tab's picture\b.*/, "browser: the engine refused a tab's picture"],
  [/^mcp-apps: (a link didn't open|a page wasn't shown|a page's message was refused|a page didn't load)\b.*/, "mcp-apps: $1"],
  [/^open: would open a page in the browser\b.*/, "open: would open a page in the browser"],
  [/^surface: .*'s settings couldn't be read\b.*/, "surface: a plugin's settings couldn't be read; its surfaces that need one stay closed"],
  [/^surface: a request .*/, "surface: a request"],
  [/^tray: \S+'s command didn't run\b.*/, "tray: a command didn't run"],
  [/^tray: a stop wasn't done\b.*/, "tray: a stop wasn't done"],
  [/^tray: none here\b.*/, "tray: none here"],
  [/^touches: four-finger tap off\b.*/, "touches: four-finger tap off"],
  [/^touches: no add-on\b.*/, "touches: no add-on; no four-finger tap"],
  [/^touches: (a frame failed|reattach failed)\b.*/, "touches: $1"],
  [/^keys: (?:pressed|put down|repeated|let go of) .* in the window$/, "keys: a key in the window"],
  [/^keys: an up of .*/, "keys: an up of a key that isn't a plugin's"],
  [/^keys: an unbound .*/, "keys: an unbound key event"],
  [/^keys: \S+ (down|up|repeat) failed\b.*/, "keys: a command's key ($1) failed"],
  [/^keys: reading the commands' keys failed\b.*/, "keys: reading the commands' keys failed"],
  [/^keys: \S+ failed\b.*/, "keys: a command failed"],
  [/^keys: a new session didn't open\b.*/, "keys: a new session didn't open"],
  [/^icon menu: (not set|it didn't open)\b.*/, "icon menu: $1"],
  [/^opened: .*/, "opened: what was dropped on the icon or opened with the app didn't reach a message box"],
  [/^keys: the engine wasn't told about the key\b.*/, "keys: the engine wasn't told about the key"],
  [/^overlap: no window list\b.*/, "overlap: no window list; the in-page check stands alone"],
  [/^overlap: the OS window list couldn't be read for a press\b.*/, "overlap: the OS window list couldn't be read for a press; the in-page check stands alone"],
  [/^prefs: not saved\b.*/, "prefs: not saved"],
  [/^answer key: (not replaced|not registered)\b.*/, "answer key: $1"],
  [/^answer key: the replacement's answer was lost\b.*/, "answer key: the replacement's answer was lost; its key stays staged"],
  [/^answer key: waiting\b.*/, "answer key: waiting"],
  [/^layers: a (?:window|frame) tried to leave for .*/, "layers: a window tried to leave (the address isn't kept)"],
  [/^layers: refused a request to the network from .*/, "layers: refused a request to the network (no layer declares a host yet)"],
  [/^layers: ([\w:.-]{1,60}) failed: .*/, "layers: $1 failed"],
  [/^layers: a call from frame .*/, "layers: a call from a frame bound to no mount"],
  // A page's call through the tree: the part (one id token), the method and the outcome; a reason or a result is the page's or the plugin's.
  // The method is a page's own text unless main knows it: a made-up one is written as "an unknown method" (the source says it so too).
  [/^tree: ([\w.:/#@+-]{1,100}): ([\w.]{1,60}) (refused|went through|ran)\b.*/, (m) => `tree: ${m[1]}: ${isKnownTreeMethod(m[2]!) ? m[2] : "an unknown method"} ${m[3]}`],
  [/^tree: ([\w.:/#@+-]{1,100}): an unknown method (refused|went through|ran)\b.*/, "tree: $1: an unknown method $2"],
  [/^float: MOSS Code didn't come forward: .*/, "float: MOSS Code didn't come forward"],
  [/^browser: view ([\w-]{1,40}) shows the host's tab .*/, "browser: view $1 shows the host's tab"],
  [/^layers: the part ([\w.:/#@+-]{1,100}) of ([\w.:/#@+-]{1,100}) stopped: the app refused it\b.*/, "layers: the part $1 of $2 stopped: the app refused it"],
  [/^layers: a message to \S+ was lost\b.*/, "layers: a message to a mount was lost"],
  [/^layers: \S+ \(\S+\): refused a document load \(.*; a fresh address went less than a second ago\)$/, "layers: a document load was refused (a fresh address went less than a second ago)"],
  [/^layers: \S+(?: \(\S+\))? loads again\b.*/, "layers: a mount loads again"],
  [/^layers: \S+ \(\S+\): not sent another address \(its frame has loaded its address twice three times in 30 s\)$/, "layers: no more addresses sent to a frame that loads its address twice (three times in 30 s)"],
  [/^layers: .* refused \(.*\); frame \d+:\d+, active (true|false)$/, "layers: a plugin's call was refused (reason not kept)"],
  [/^layers: could not stop process \d+\b.*/, "layers: could not stop a process"],
  [/^strings: \S+ could not be read\b.*/, "strings: a plugin's strings could not be read"],
  [/^theme: \S+ could not be read\b.*/, "theme: a plugin's theme could not be read"],
  [/^theme: \S+: dropped .*/, "theme: a plugin's theme had declarations dropped"],
  [/^theme: \S+: the shell's \S+ group is not used\b.*/, "theme: a group of a plugin's theme is not used"],
  [/^web: a page tried to leave .* for another site; it stays$/, "web: a page tried to leave its site for another; it stays"],
  [/^web: \S+'s page didn't load\b.*/, "web: a plugin's page didn't load"],
  [/^sealed-click: (?:frame found|no offset chain for|fallback frame found) .*/, "sealed-click: a sealed frame"],
  [/^sealed-click: .*(?:couldn't be set|couldn't be dimmed|not on the frame that would take the press).*/, "sealed-click: a step failed (reason not kept)"],
];

/** The line as the file may hold it. */
export function fileLine(line: string): string {
  const one = line.replace(/[\r\n]+/g, " ");
  if (KEEP.some((r) => r.test(one))) return one;
  for (const [r, to] of REDUCE) {
    const m = r.exec(one);
    // Only the fixed text and the pieces the pattern names: nothing of the line outside them is carried over.
    if (m !== null) return typeof to === "function" ? to(m) : to.replace(/\$(\d)/g, (_, n: string) => m[Number(n)] ?? "");
  }
  const source = /^([A-Za-z][A-Za-z -]{0,24}):/.exec(one)?.[1];
  return `${source ?? "log"}: (text not kept in the file)`;
}
