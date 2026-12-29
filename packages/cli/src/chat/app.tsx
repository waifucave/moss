// The chat's screen (model.ts says what it shows). What is whole is printed once, above, and stays in the terminal's own
// scrollback; only the answer being written, what waits for the person and the message box are drawn again. No line's meaning
// hangs on a colour: `style` is off in a terminal without any.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Box, Static, Text, useInput, useStdout } from "ink";
import { backspace, del, end, home, insert, isMouseArtifact, left, right, wordLeft, wordRight, deleteWordLeft, renderWithCursor, type InputState } from "../tui/input-model";
import { renderMarkdown } from "../tui/markdown";
import { stripVTControlCharacters } from "node:util";
import { answerOf, ctrlC, emptyChat, heard, lastRows, plain, type CardShown, type Chat, type Event, type Line } from "./model";

export interface Bot { id: string; name: string; session: string }

/** What the chat asks of the engine (run.ts); each rejects with a sentence for the person. */
export interface Door {
  bots: Bot[];
  open(bot: Bot, heard: (e: Event) => void): Promise<Chat>;
  send(bot: Bot, text: string): Promise<void>;
  answer(bot: Bot, callId: string, answers: Record<string, string> | undefined): Promise<void>;
  stop(bot: Bot): Promise<void>;
  /** The cards that wait in this conversation; `changed` when they may be others. */
  cards(bot: Bot): Promise<CardShown[]>;
  onCards(changed: () => void): void;
  onLost(lost: () => void): void;
}

export const HELP = "/bots  another bot     /skip  skip a question     /quit  leave     Ctrl+C  stop, twice to leave";
const STOPPING = "Stopping. Ctrl+C again leaves.";
const why = (err: unknown): string => plain(err instanceof Error ? err.message : String(err));

export function ChatApp({ door, style, leave, now = Date.now }: { door: Door; style: boolean; leave: (code: number) => void; now?: () => number }) {
  const { stdout } = useStdout();
  const columns = Math.max(20, stdout?.columns ?? 80), rows = stdout?.rows ?? 24;
  const [bot, setBot] = useState<Bot>(door.bots[0]!);
  const [choosing, setChoosing] = useState(door.bots.length > 1);
  const [at, setAt] = useState(0);
  const [printed, setPrinted] = useState<Line[]>([]);
  const [chat, setChat] = useState<Chat>(emptyChat);
  const [cards, setCards] = useState<CardShown[]>([]);
  const [input, setInput] = useState<InputState>({ text: "", cursor: 0 });
  const [said, setSaid] = useState<string>();
  const [answers, setAnswers] = useState<{ callId: string; given: Record<string, string> }>();
  const [ready, setReady] = useState(false);
  const shown = useRef(0), pressed = useRef<number>(), opening = useRef(0), count = useRef(0), waiting = useRef<string[]>([]);
  const note = useCallback((text: string) => setPrinted((p) => [...p, { id: `n${count.current++}`, kind: "note", text }]), []);

  // What the chat has beyond what is printed goes above, once.
  useEffect(() => {
    const more = chat.lines.slice(shown.current);
    if (more.length === 0) return;
    shown.current = chat.lines.length;
    setPrinted((p) => [...p, ...more.map((l) => ({ ...l, id: `${bot.id}:${count.current++}` }))]);
  }, [chat.lines, bot.id]);

  const readCards = useCallback((of: Bot, turn: number) => { void door.cards(of).then((c) => { if (opening.current === turn) setCards(c); }, () => {}); }, [door]);
  const send = useCallback((of: Bot, text: string) => {
    void door.send(of, text).catch((err: unknown) => { note(`Not sent: ${why(err)}`); setInput((i) => (i.text === "" ? { text, cursor: text.length } : i)); });
  }, [door, note]);
  const open = useCallback((next: Bot) => {
    const turn = ++opening.current;
    setBot(next); setChoosing(false); setReady(false); setCards([]); setAnswers(undefined); setSaid(undefined);
    shown.current = 0;
    setChat(emptyChat());
    note(`Your chat with ${plain(next.name)}. ${HELP.split("     ").slice(0, 1).join("")}, /help for more.`);
    const early: Event[] = [];
    let is: boolean = false;
    door.open(next, (e) => { if (opening.current !== turn) return; if (is) setChat((c) => heard(c, e)); else early.push(e); }).then((c) => {
      if (opening.current !== turn) return;
      is = true;
      setChat(early.reduce((all, e) => heard(all, e), c));
      setReady(true);
      readCards(next, turn);
      for (const text of waiting.current.splice(0)) send(next, text);
    }, (err: unknown) => { if (opening.current === turn) note(`This chat can't be opened: ${why(err)}`); });
  }, [door, note, readCards, send]);

  useEffect(() => { if (!chat.running) setSaid((s) => (s === STOPPING ? undefined : s)); }, [chat.running]);
  useEffect(() => { if (!choosing) open(door.bots[0]!); }, []);
  useEffect(() => { door.onCards(() => readCards(bot, opening.current)); }, [door, bot, readCards]);
  useEffect(() => { door.onLost(() => { note("The connection to MOSS ended. Run moss again to go on."); setTimeout(() => leave(1), 50); }); }, [door, leave, note]);

  const asked = chat.questions[0];
  const given = asked !== undefined && answers?.callId === asked.callId ? answers.given : {};
  const question = asked?.questions.find((q) => given[q.question] === undefined);

  const submit = (): void => {
    const text = input.text.trim();
    if (text === "") return;
    setInput({ text: "", cursor: 0 });
    setSaid(undefined);
    if (text === "/quit" || text === "/exit") return leave(0);
    if (text === "/help") return note(HELP);
    if (text === "/bots") { setAt(Math.max(0, door.bots.findIndex((b) => b.id === bot.id))); setChoosing(true); return; }
    const failed = (err: unknown) => note(`Not answered: ${why(err)}`);
    if (text === "/skip") { if (asked === undefined) return setSaid("No question is waiting."); void door.answer(bot, asked.callId, undefined).catch(failed); return; }
    if (asked === undefined || question === undefined) { if (ready) send(bot, text); else waiting.current.push(text); return; }
    const answer = answerOf(question, text);
    if (answer === undefined) return setSaid(`Choose 1 to ${question.options.length}, or write your own answer.`);
    const all = { ...given, [question.question]: answer };
    if (asked.questions.every((q) => all[q.question] !== undefined)) { void door.answer(bot, asked.callId, all).then(() => setAnswers(undefined), (err: unknown) => { setAnswers(undefined); failed(err); }); }
    setAnswers({ callId: asked.callId, given: all });
  };

  useInput((typed, key) => {
    if (key.ctrl && typed === "c") {
      const what = ctrlC(chat.running, pressed.current, now());
      pressed.current = now();
      if (what === "leave") return leave(0);
      if (what === "stop") { setSaid(STOPPING); void door.stop(bot).catch((err: unknown) => note(`Not stopped: ${why(err)}`)); return; }
      setInput({ text: "", cursor: 0 });
      return setSaid("Ctrl+C again leaves.");
    }
    if (key.ctrl && typed === "d" && input.text === "") return leave(0);
    if (choosing) {
      if (key.upArrow) return setAt((n) => Math.max(0, n - 1));
      if (key.downArrow) return setAt((n) => Math.min(door.bots.length - 1, n + 1));
      if (key.return) return open(door.bots[at]!);
      if (key.escape) return open(bot);
      const n = /^[1-9]$/.test(typed) ? Number(typed) - 1 : -1;
      if (n >= 0 && door.bots[n] !== undefined) return open(door.bots[n]!);
      // Typing at once goes to the bot that is marked.
      if (typed !== "" && !key.ctrl && !key.meta && !key.tab && !isMouseArtifact(typed)) { open(door.bots[at]!); setInput((i) => insert(i, plain(typed))); }
      return;
    }
    // Enter sends; a line of its own after a backslash, or with Option.
    if (key.return) { if (key.meta || input.text.slice(0, input.cursor).endsWith("\\")) return setInput((i) => insert(key.meta ? i : backspace(i), "\n")); return submit(); }
    if (key.leftArrow) return setInput(key.meta || key.ctrl ? wordLeft : left);
    if (key.rightArrow) return setInput(key.meta || key.ctrl ? wordRight : right);
    if (key.ctrl) { if (typed === "a") setInput(home); if (typed === "e") setInput(end); if (typed === "w") setInput(deleteWordLeft); if (typed === "u") setInput({ text: "", cursor: 0 }); return; }
    // (Ink names both the Backspace and the Delete key `delete`; the first is the one people press here.)
    if (key.backspace || key.delete) return setInput(input.cursor === 0 ? del : backspace);
    if (typed !== "" && !key.meta && !key.escape && !key.tab && !key.upArrow && !key.downArrow && !isMouseArtifact(typed)) setInput((i) => insert(i, plain(typed.replace(/\r\n?/g, "\n"))));
  });

  const words = (text: string) => { const out = renderMarkdown(text); return style ? out : stripVTControlCharacters(out); };
  const draw = (l: Line) => l.kind === "step" ? <Text key={l.id} dimColor={style}>{`  - ${l.text}`}</Text>
    : l.kind === "note" ? <Text key={l.id} dimColor={style}>{l.text}</Text>
    : <Box key={l.id} flexDirection="column" marginTop={1}><Text bold={style}>{l.kind === "you" ? "You:" : `${plain(bot.name)}:`}</Text><Text>{l.kind === "you" ? l.text : words(l.text)}</Text></Box>;
  const cursor = renderWithCursor(input), long = lastRows(cursor.before, columns - 3, Math.max(3, Math.floor(rows / 3)));
  const label = question !== undefined && !choosing ? "Your answer" : undefined;

  return <Box flexDirection="column">
    <Static items={printed}>{draw}</Static>
    {choosing ? <Box flexDirection="column" marginTop={1}>
      <Text bold={style}>Who do you want to talk with?</Text>
      {door.bots.map((b, i) => <Text key={b.id} wrap="truncate-end">{`${i === at ? ">" : " "} ${i + 1}  ${plain(b.name)}`}<Text dimColor={style}>{`  ${b.id}`}</Text></Text>)}
      <Text dimColor={style}>Arrows and Enter, or just type your message.</Text>
    </Box> : <>
      {chat.live !== "" && <Box flexDirection="column" marginTop={1}><Text bold={style}>{`${plain(bot.name)}:`}</Text><Text>{lastRows(plain(chat.live), columns, Math.max(4, rows - 12))}</Text></Box>}
      {chat.running && chat.live === "" && <Text dimColor={style}>{`${plain(bot.name)} is working...`}</Text>}
      {cards.map((c) => <Box key={c.id} flexDirection="column" marginTop={1}>
        <Text bold={style}>{c.title}</Text><Text>{c.line}</Text>
        <Box flexDirection="column" marginLeft={4}>{c.acts.map((a, i) => <Text key={i}>{a}</Text>)}</Box>
        <Text dimColor={style}>Answer in MOSS or on your phone.</Text>
      </Box>)}
      {question !== undefined && <Box flexDirection="column" marginTop={1}>
        <Text bold={style}>{plain(question.question)}</Text>
        {question.options.map((o, i) => <Text key={i}>{`  ${i + 1}  ${plain(o.label)}${o.description === undefined ? "" : `: ${plain(o.description)}`}`}</Text>)}
        <Text dimColor={style}>{question.options.length === 0 ? plain(question.placeholder ?? "Write your answer, or /skip.") : question.multiSelect ? "Numbers with commas, or your own words, or /skip." : "A number, or your own words, or /skip."}</Text>
      </Box>}
      <Box marginTop={1}><Text>{`${label === undefined ? "" : `${label} `}> ${long}`}{style ? <Text inverse>{cursor.at === "" || cursor.at === "\n" ? " " : cursor.at}</Text> : `_${cursor.at}`}{style && cursor.at === "\n" ? "\n" : ""}{cursor.after}</Text></Box>
    </>}
    {said !== undefined && <Text dimColor={style}>{said}</Text>}
  </Box>;
}
