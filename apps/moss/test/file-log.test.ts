// What MOSS's log FILE may hold (src/main/file-log.ts): every log line MOSS's main process writes, and the ones its release code
// writes through `log`, is listed here with what the file gets. Bots can read the home's logs, so the file never holds an error's
// message text, a card's id or text, a bot's name or a page's word; the process's output keeps its lines as before.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileLine } from "../src/main/file-log";

const SECRET = "SECRETWORDS";
const CARD = "card_juniper_book";
const BOT = "Juniper";

/** [the line as MOSS logs it, what the file gets]; the same text means it is kept as it is. */
const KEPT: string[] = [
  "reply: Markdown failed (RangeError)",
  "reply: pictures failed (TypeError)",
  "start-time: ready at 812 ms",
  "start-time: engine install took 2345 ms (done at 7012 ms)",
  "start-time: connection starting-engine at 7480 ms",
  "start-time: connection hello took 3800 ms (done at 24012 ms)",
  "start-time: engine prepare took 2100 ms (done at 2900 ms)",
  "answer key: the kept key couldn't be read; a new one is made",
  "answer key: MOSS's key is registered for this device",
  "answer key: the engine holds another key for MOSS on this device",
  "connection: connecting",
  "connection: connected as surface moss (mount: 7 points)",
  "connection: MOSS is ahead of the engine (0.125.0); only the release door is open",
  "connection: the engine went away without saying so",
  "host: the engine gave up starting the host (MOSS says so in its window)",
  "host: the host is back",
  "send: refused by the press check (the write came too late, 151 ms past its bound; the process itself was not running for 3000 ms)",
  "send: the engine took nothing (no answer in time, 30001 ms after the call)",
  "send: the engine took nothing (the connection closed, 12 ms after the call)",
  "send: the engine took nothing (the engine refused (code -32000), 40 ms after the call)",
  "send: the engine took nothing (failed, 9 ms after the call)",
  "answer key: the kept key couldn't be read this start; it is kept as it is, and this start's key is in memory only",
  "answer key: the engine holds another key for MOSS on this device, and this one can't replace it",
  "answer key: MOSS's new key waits on the engine's card (its earlier key was lost)",
  "send: refused by the engine connection (MOSS isn't connected to its engine)",
  "press: send taken; the process itself was not running for 4200 ms of the press's age",
  "a write: refused by the press check (no press seen)",
  "voice: refused by the press check (the press landed in another frame) (3 like it left out)",
  "voice: talk held (button)",
  "voice: talk held (key) while the last words are written: it begins after",
  "voice: the talk command didn't run (no voice plugin's talk command, or the engine didn't take it)",
  "updater: the engine was still answering after 15 s; update deferred",
  "updater: the engine was still closing after 15 s; update deferred",
  "window: shown while headless",
  "window: small while a bot works with the screen",
  "window: at its own size again",
  "window: visible-on-xvfb: :99 is served by Xvfb; the windows are real visible ones",
  "window: visible-on-xvfb asked for but not taken (CI is not true); the windows stay as a headless run has them",
  "window: the test seam says MOSS's window is in front",
  "window: refused a request off MOSS's own schemes (https)",
  "sealed: refusing a sealed load (no channel)",
  "picture: input refused (watch only): a click on the bot's screen reaches nothing",
  "overlap: the OS window list wasn't read for a press (no window id); the in-page check stands alone",
  "overlap: the OS window list read for a press (2 above, 1 of MOSS's own; headless: its own only; no point: a keyboard press)",
  "audio: muted (headless: every page muted)",
  "quit: not connected; nothing to tell",
  "leaving: 3 answer(s) to the app's pages were still going out; stopped after 52 ms",
  "quit: the system ends MOSS (the engine is not told to quit)",
  "quit: told the engine (pair.quit, no hand-over)",
  "release: this copy of MOSS is recorded",
  "release: the engine starts from the home's copy (release 0.125.0, the login item re-registered from it)",
  "release: no notice",
  "release: notice behind (installing)",
  "release: asked the OS to start the new engine (failed, 3)",
  "release: asked the OS to start the new engine (failed, 1, the OS refused)",
  "updater: an install of 0.125.0 came to nothing; it isn't tried again by itself yet",
  "updater: no engine runs, so nothing can be cut off",
  "updater: the try can't be noted; nothing installs by itself until it can",
  "release: the new engine has no room: 1.7 GB more is needed",
  "release: the try can't be noted; nothing is installed until it can",
  "updater: the person went back from 0.125.0; it waits for their press",
  "release: the person went back from 0.126.0; 0.125.0 waits for their press",
  "updater: 0.126.0 takes the place of 0.125.0",
  "updater: 0.125.0 is installed",
  "updater: 0.125.0 can't be taken: this copy runs from a disk image",
  "updater: 0.125.0 can't be taken: the disk is full",
  "updater: the download stopped moving; the next check starts it anew",
  "updater: the update server can't be reached",
  "release: 0.125.0 was installed and isn't here: the person is told, and it is tried again later",
  "release: the update downloaded but the app still runs; checking again later",
  "updater: installing 0.125.0 now the daemon is idle",
  "updater: the daemon can't be asked whether it is idle; the update waits",
  "sealed: answer refused (no such sealed button)",
  "sealed: answer refused (no visibility reading came with the press (already used))",
  "sealed: answer refused (no visibility reading came with the press)",
  "sealed: answer refused (the card is placed on the island)",
  "sealed: answer refused (MOSS saw no press of its own land in this button (the answer came 200 ms past the bound of 1500))",
  "sealed: answer refused (MOSS's answer key isn't registered (waiting))",
];

/** Lines that carry someone else's text: [as logged (with the planted words), what the file gets]. */
const REDUCED: [string, string][] = [
  [`reply: Markdown failed (RangeError) ${SECRET}`, "reply: (text not kept in the file)"],
  ["render: missing file page heading", "render: (text not kept in the file)"],
  ["render: file-views-gif first frame true, second frame true", "render: (text not kept in the file)"],
  ["render: PRIVATE dark narrow: only 20 of 300 background samples are dark", "render: (text not kept in the file)"],
  ["render: pair-card-long: nothing to press at PRIVATE", "render: (text not kept in the file)"],
  ["render: pair-card-long script failed: PRIVATE", "render: (text not kept in the file)"],
  // A kept source word is not a kept line: only the whole fixed line is, never one that carries someone's text after the prefix.
  [`send: the engine took nothing (${SECRET}, 12 ms after the call)`, "send: (text not kept in the file)"],
  [`send: ${SECRET} for ${BOT}`, "send: (text not kept in the file)"],
  [`send: refused by the engine connection (${SECRET})`, "send: (text not kept in the file)"],
  [`answer key: ${SECRET}`, "answer key: (text not kept in the file)"],
  [`answer key: MOSS's key is registered for this device (${CARD})`, "answer key: (text not kept in the file)"],
  [`answer key: the engine holds another key for MOSS on this device ${BOT}`, "answer key: (text not kept in the file)"],
  [`connection: a listener for ${CARD} failed: ${SECRET}`, "connection: a listener failed"],
  [`connection: the engine refused the hello (${SECRET})`, "connection: the engine refused the hello"],
  ["connection: the engine refused the hello (behind, needs 0.125.0)", "connection: the engine refused the hello (behind, needs 0.125.0)"],
  [`connection: the release door failed: ${SECRET}`, "connection: the release door failed"],
  [`connection: setting up failed: ${SECRET}`, "connection: setting up failed"],
  [`connection: started the engine through the OS (${SECRET}): failed, 3`, "connection: started the engine through the OS: failed, 3"],
  [`connection: started the engine through the OS (${SECRET}): failed, 1, no answer in time`, "connection: started the engine through the OS: failed, 1, no answer in time"],
  [`connection: the endpoint isn't this user's engine (${SECRET}); MOSS sent it nothing`, "connection: the endpoint isn't this user's engine; MOSS sent it nothing"],
  [`engine: user.send failed (${SECRET} for ${BOT})`, "engine: user.send failed (error)"],
  [`engine: session.interrupt failed (${SECRET})`, "engine: session.interrupt failed (error)"],
  [`engine: events.subscribe failed (${SECRET})`, "engine: events.subscribe failed (error)"],
  [`voice: the talk command is ${SECRET} (${BOT})`, "voice: a talk command is set"],
  [`voice: no talk command (${SECRET})`, "voice: no talk command"],
  [`updater: ${SECRET}; quitting`, "updater: recovering (reason not kept); quitting"],
  [`the engine asked MOSS to leave (${SECRET})`, "the engine asked MOSS to leave"],
  [`release: not recorded (${SECRET})`, "release: not recorded"],
  [`release: this app's record was not written: ${SECRET}`, "release: this copy of MOSS was not recorded"],
  [`release: looking for release 0.125.0: failed (${SECRET})`, "release: looking for release 0.125.0: failed"],
  [`release: the engine did not take release.bring: ${SECRET}`, "release: the engine did not take release.bring"],
  [`release: starting the new engine failed: ${SECRET}`, "release: starting the engine failed"],
  [`quit: the engine didn't take pair.quit (${SECRET})`, "quit: the engine didn't take pair.quit"],
  [`presence: not taken (${SECRET})`, "presence: not taken"],
  [`overlap: no window list (${SECRET}); the in-page check stands alone`, "overlap: no window list; the in-page check stands alone"],
  [`overlap: the OS window list couldn't be read for a press (${SECRET}); the in-page check stands alone`, "overlap: the OS window list couldn't be read for a press; the in-page check stands alone"],
  [`updater: pair.exiting{update} refused or not answered: ${SECRET}`, "updater: pair.exiting{update} refused or not answered"],
  [`updater: the attempt wasn't noted: ${SECRET}`, "updater: the attempt wasn't noted"],
  [`updater: this version wasn't noted: ${SECRET}`, "updater: this version wasn't noted"],
  [`updater: the install threw: ${SECRET}`, "updater: the install threw"],
  [`updater: ${SECRET}`, "updater: (text not kept in the file)"],
  [`card: ${CARD} is drawn nowhere now; the notification "${BOT} needs you" shown`, "card: a card is drawn nowhere now; the notification shown"],
  [`card: ${CARD} is drawn nowhere now; the notification "${BOT} needs you" (not shown: headless)`, "card: a card is drawn nowhere now; the notification (not shown: headless)"],
  [`card: ${CARD} is drawn nowhere now; the notification "${BOT} needs you" (not shown: off)`, "card: a card is drawn nowhere now; the notification (not shown: off)"],
  [`card: ${CARD} (a change the person made) left the window as it was; notification shown`, "card: a card (a change the person made) left the window as it was; notification shown"],
  [`card: ${CARD} (a change the person made) left the window as it was; notification not shown (switched off)`, "card: a card (a change the person made) left the window as it was; notification not shown (switched off)"],
  [`card: ${CARD} (a change the person made) left the window as it was; notification not shown (headless)`, "card: a card (a change the person made) left the window as it was; notification not shown (headless)"],
  [`card: ${CARD} (a change the person made) left the window as it was; notification not shown (no notifications)`, "card: a card (a change the person made) left the window as it was; notification not shown (no notifications)"],
  [`sealed: a press over ${CARD} button:allow_once reached no sealed page; it says press again`, "sealed: a press reached no sealed page; it says press again"],
  [`sealed: press on ${CARD}: fresh report uncovered after 120 ms`, "sealed: a press: fresh report uncovered after 120 ms"],
  [`sealed: press on ${CARD}: ${SECRET}`, "sealed: a press: (the page's word not kept)"],
  [`sealed: ${CARD} button:allow_once in MOSS's window said nothing visible 900 ms after it loaded: its frame wasn't found in its embedder`, "sealed: a card in MOSS's window said nothing visible 900 ms after it loaded: its frame wasn't found in its embedder"],
  [`sealed: answer accepted for ${CARD} (click)`, "sealed: an answer was accepted (click)"],
  [`sealed: answer refused (the engine refused the answer (${SECRET}))`, "sealed: answer refused (the engine refused the answer)"],
  [`sealed: answer refused (a window lies over the button: ${BOT}'s window)`, "sealed: answer refused (a window lies over the button)"],
  [`sealed: answer refused (${SECRET})`, "sealed: (text not kept in the file)"],
  [`something new: ${SECRET} ${CARD}`, "something new: (text not kept in the file)"],
  [`${SECRET} without a source word`, "log: (text not kept in the file)"],
];

describe("what MOSS writes to its log file", () => {
  test("lines of fixed words, numbers, versions and kinds are kept as they are", () => {
    for (const l of KEPT) expect([l, fileLine(l)]).toEqual([l, l]);
  });

  test("a line that carries an error's text, a card's id, a bot's name or a page's word is reduced to its fixed part", () => {
    for (const [from, to] of REDUCED) {
      const got = fileLine(from);
      expect([from, got]).toEqual([from, to]);
      for (const word of [SECRET, CARD, BOT]) expect([from, got.includes(word)]).toEqual([from, false]);
    }
  });

  test("a line break never splits a line, and a new kind of line is not in the file until it is added", () => {
    expect(fileLine("voice: talk held (button)\nsecond: line")).toBe("voice: (text not kept in the file)");
    expect(fileLine("brand new: " + SECRET)).not.toContain(SECRET);
  });

  // The tripwire: a log line added to MOSS's main process is not in the file (it is reduced to "text not kept") until someone has
  // classed it here and in file-log.ts, so the count of literal call sites per file is pinned.
  test("MOSS's literal log call sites are the ones classed above (a new one fails here: class it in file-log.ts and the lists, then change the count)", () => {
    const dir = join(import.meta.dir, "..", "src", "main");
    const counts: Record<string, number> = {};
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts")).sort()) {
      const n = [...readFileSync(join(dir, f), "utf8").matchAll(/(^|[^A-Za-z0-9_.])(?:this\.|d\.|o\.|deps\.)?log\(\s*[`"]/gm)].length;
      if (n > 0) counts[f] = n;
    }
    expect(counts).toEqual({ "answer-key.ts": 6, "connection.ts": 9, "engine.ts": 7, "index.ts": 24, "needs-you.ts": 3, "overlap.ts": 3, "presence.ts": 1, "press.ts": 2, "quit.ts": 4, "release.ts": 1, "sealed-redraw.ts": 1, "test-runs.ts": 16, "voice.ts": 3 });
  });

  test("the file's writer in index.ts is fed through fileLine, never the raw line", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "main", "index.ts"), "utf8");
    expect(src).toContain("appLog.write(fileLine(line));");
    expect(src).not.toMatch(/appLog\.write\(line\)/);
  });
});
