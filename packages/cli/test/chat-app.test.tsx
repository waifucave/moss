// The chat's screen (src/chat/app.tsx) over a pretend engine: who is chosen, what a message, an answer and Ctrl+C do, and that
// nothing needs a colour or more than 80 columns.
import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { stripVTControlCharacters } from "node:util";
import React from "react";
import { render as inkRender } from "ink";
import { render } from "ink-testing-library";
import { ChatApp, type Bot, type Door } from "../src/chat/app";
import { opened, type CardShown, type Event } from "../src/chat/model";

const rest = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const ALPHA: Bot = { id: "alpha", name: "Alpha", session: "s_alpha" }, BETA: Bot = { id: "beta", name: "Beta", session: "s_beta" };

function world(bots = [ALPHA], past: Event[] = [], style = false) {
  const did: string[] = [];
  let hear: (e: Event) => void = () => {}, changed: () => void = () => {}, cards: CardShown[] = [], left: number | undefined, seq = 100;
  const door: Door = {
    bots,
    open: async (bot, heard) => { did.push(`open ${bot.id}`); hear = heard; return opened(past, false); },
    send: async (bot, text) => { did.push(`send ${bot.id}: ${text}`); },
    answer: async (_bot, callId, answers) => { did.push(`answer ${callId}: ${JSON.stringify(answers ?? "skipped")}`); },
    stop: async (bot) => { did.push(`stop ${bot.id}`); },
    cards: async () => cards, onCards: (fn) => { changed = fn; }, onLost: () => {},
  };
  const ui = render(<ChatApp door={door} style={style} leave={(n) => { left = n; }} />);
  return {
    did, ui, left: () => left, all: () => ui.frames.join("\n"), now: () => ui.lastFrame() ?? "",
    type: async (text: string) => { ui.stdin.write(text); await rest(); },
    event: async (type: string, more: Event = {}) => { hear({ seq: type === "assistant_delta" ? seq : ++seq, type, sessionId: "s_alpha", threadId: "main", ...more }); await rest(); },
    card: async (c: CardShown[]) => { cards = c; changed(); await rest(); },
  };
}

test("one bot: its chat is open at once with the earlier messages on top, and a message goes to it", async () => {
  const w = world([ALPHA], [{ seq: 1, type: "user_message", text: "Hello", sessionId: "s_alpha" }, { seq: 2, type: "assistant_message", text: "Hi there.", sessionId: "s_alpha", threadId: "main" }]);
  await rest();
  expect(w.now()).toContain("You:\nHello");
  expect(w.now()).toContain("Alpha:\nHi there.");
  await w.type("What now?");
  await w.type("\r");
  expect(w.did).toEqual(["open alpha", "send alpha: What now?"]);
  w.ui.unmount();
});

test("what is typed stands in the message box, with the cursor where it is, with colour and without", async () => {
  for (const style of [false, true]) {
    const w = world([ALPHA], [], style), box = () => stripVTControlCharacters(w.now()).split("\n").find((l) => l.startsWith("> "))?.trimEnd();
    await rest();
    await w.type("Good morn"); await w.type("ing");
    expect(box()).toBe(style ? "> Good morning" : "> Good morning_");
    if (style) expect(w.now()).toContain("Good morning\u001b[7m \u001b[27m");
    await w.type("\u001b[D");
    expect(box()).toBe(style ? "> Good morning" : "> Good mornin_g");
    await w.type("\r");
    expect(w.did.at(-1)).toBe("send alpha: Good morning");
    w.ui.unmount();
  }
});

test("several bots: the first is marked, the arrows and a number choose, and typing at once goes to the marked one", async () => {
  const w = world([ALPHA, BETA]);
  await rest();
  expect(w.now()).toContain("> 1  Alpha  alpha"); // its id, which moss bot delete takes
  await w.type("\u001b[B");
  expect(w.now()).toContain("> 2  Beta");
  await w.type("\r");
  expect(w.did).toEqual(["open beta"]);
  w.ui.unmount();
  const at = world([ALPHA, BETA]);
  await rest();
  await at.type("Good morning");
  await at.type("\r");
  expect(at.did).toEqual(["open alpha", "send alpha: Good morning"]);
  at.ui.unmount();
});

test("the answer shows as it is written, its steps in a line each", async () => {
  const w = world();
  await rest();
  await w.event("turn_started");
  expect(w.now()).toContain("Alpha is working...");
  await w.event("tool_call", { callId: "c", name: "Bash", argsJson: "{}" });
  expect(w.now()).toContain("  - Running commands");
  await w.event("assistant_delta", { delta: "Ten min" });
  expect(w.now()).toContain("Alpha:\nTen min");
  await w.event("assistant_message", { text: "Ten minutes." });
  await w.event("turn_completed", { stopReason: "end_turn" });
  expect(w.now()).toContain("Alpha:\nTen minutes.");
  expect(w.now()).not.toContain("working");
  w.ui.unmount();
});

test("a question takes the next line typed as its answer, and /skip skips it", async () => {
  const w = world();
  await rest();
  const ask = (callId: string) => w.event("question_asked", { callId, questions: [{ question: "Which one?", options: [{ label: "Red" }, { label: "Blue" }] }] });
  await ask("q1");
  expect(w.now()).toContain("Which one?\n  1  Red\n  2  Blue");
  expect(w.now()).toContain("Your answer >");
  await w.type("7"); await w.type("\r");
  expect(w.now()).toContain("Choose 1 to 2");
  await w.type("2"); await w.type("\r");
  await w.event("question_resolved", { callId: "q1", answers: {}, by: "user" });
  expect(w.now()).not.toContain("Your answer >");
  await ask("q2");
  await w.type("/skip"); await w.type("\r");
  expect(w.did.slice(1)).toEqual(['answer q1: {"Which one?":"Blue"}', 'answer q2: "skipped"']);
  w.ui.unmount();
});

test("a card is read here and answered elsewhere, and goes when it is", async () => {
  const w = world();
  await rest();
  await w.card([{ id: "card_1", title: "Run a command?", line: "Alpha wants to delete the old build folder.", acts: ["rm -rf build"] }]);
  expect(w.now()).toContain("Run a command?\nAlpha wants to delete the old build folder.\n    rm -rf build\nAnswer in MOSS or on your phone.");
  await w.card([]);
  expect(w.now()).not.toContain("Run a command?");
  w.ui.unmount();
});

test("Ctrl+C stops a turn, and twice leaves; with nothing running the first one only says so", async () => {
  const w = world();
  await rest();
  await w.event("turn_started");
  await w.type("\u0003");
  expect([w.did.at(-1), w.left()]).toEqual(["stop alpha", undefined]);
  await w.event("turn_completed", { stopReason: "aborted" });
  expect(w.now()).toContain("Stopped.");
  expect(w.now()).not.toContain("Stopping.");
  await w.type("\u0003");
  expect(w.left()).toBe(0);
  w.ui.unmount();
  const idle = world();
  await rest();
  await idle.type("\u0003");
  expect(idle.now()).toContain("Ctrl+C again leaves.");
  expect(idle.did).toEqual(["open alpha"]);
  idle.ui.unmount();
  const list = world([ALPHA, BETA]);
  await rest();
  await list.type("\u0003");
  expect(list.now()).toContain("Ctrl+C again leaves.");
  list.ui.unmount();
});

/** A keyboard nobody types on. */
class Keys extends EventEmitter { isTTY = true; setRawMode() {} setEncoding() {} resume() {} pause() {} ref() {} unref() {} read() { return null; } }

/** A terminal of 80 columns; what was written to it. */
class Terminal extends EventEmitter {
  columns = 80; rows = 24; text = "";
  write = (s: string) => { this.text += s; return true; };
}

test("without colour, in 80 columns: no escape sequence colours a line, and none is wider than the terminal", async () => {
  const past = [{ seq: 1, type: "assistant_message", text: `# Title\n\n**Bold** and ${"long ".repeat(60)}`, sessionId: "s_alpha", threadId: "main" }];
  let hear: (e: Event) => void = () => {};
  const door: Door = {
    bots: [ALPHA], open: async (_b, heard) => { hear = heard; return opened(past, false); }, send: async () => {}, answer: async () => {}, stop: async () => {},
    cards: async () => [{ id: "c", title: "Run a command?", line: "Alpha wants to run a command.", acts: ["y".repeat(200)] }], onCards: () => {}, onLost: () => {},
  };
  const terminal = new Terminal();
  const ui = inkRender(<ChatApp door={door} style={false} leave={() => {}} />, { stdout: terminal as never, stdin: new Keys() as never, debug: true, patchConsole: false, exitOnCtrlC: false });
  await rest();
  hear({ seq: 1, type: "assistant_delta", delta: "x".repeat(500), sessionId: "s_alpha", threadId: "main" });
  await rest();
  ui.unmount();
  expect(terminal.text).toContain("Run a command?");
  expect(terminal.text).not.toMatch(/\u001b\[[0-9;]*m/);
  expect(Math.max(...terminal.text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").split("\n").map((l) => l.length))).toBeLessThanOrEqual(80);
});
