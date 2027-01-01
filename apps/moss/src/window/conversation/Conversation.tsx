// The middle column (spec §6.10): the selected bot's ONE conversation (item 106), its latest page first; scrolling up
// reads the pages before it from the engine (`bot.conversation`'s `before`), keeping the message under the eye in place. The person's bubbles on the right,
// the bot's on the left, a card per attached file, the cards the router placed in this conversation, and the composer
// ("Message <bot>") with attach and the microphone. The header has the bot's face, its name and the
// button that opens the side panel.
//
// What the person typed, and every note, is plain text drawn as React text nodes (line breaks kept by CSS). The bot's reply is
// Markdown, drawn by the same renderer MOSS Code's conversation uses (bold, italics, lists, inline code, code blocks, links):
// raw HTML in it stays the text it is, links open only as http, https or mailto in the person's browser, and an image is a link
// that never loads. No `dangerouslySetInnerHTML`, no HTML from a message reaches the page.
//
// A bot's question (`AskUserQuestion`) is drawn in the conversation where it was asked, by MOSS Code's own question card
// (`QuestionMessage`): the header, the text, each option with its description, single or several choices, a box for the
// person's own words. It is answered right after the person's own press; once answered, expired or withdrawn it reads so.
import { createContext, Component, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { CodeBlock, OWN } from "./CodeBlock";
import { MarkdownText } from "../../../../../plugins/moss/plugins/conversation/client/Markdown";
import { Link } from "../../../../../plugins/moss/plugins/conversation/client/Link";
import { galleryFiles } from "../../shared/basic-reply";
import { BasicReply } from "./BasicReply";
import { MessageMenu, Reactions, useHeld } from "./MessageMenu";
import { ThreadMotion } from "./threadMotion";
import { inALine, rootOf, threadOf } from "./threads";
import { draws, rowBlocks, type RowBlock } from "./rowBlocks";
import { knownSite, knownSites } from "./knownSites";
import { replyPieces } from "./replyPieces";
import { followCorners } from "./corners";
import { followTables, wholeTable } from "./replyTables";
import { openUIFence } from "../../../../../plugins/moss/plugins/conversation/client/openui/Block";
import { AccentContext } from "../../../../../plugins/moss/plugins/conversation/client/openui/block-context";
import { faceAccent, type ReplyAccent } from "../../../../../plugins/moss/plugins/conversation/client/openui/palette";
import { KeyCap, ReturnSign } from "../ReturnSign";
import { fileSign } from "../fileSign";
import { dragOf, FILE, FilesOf } from "../drags";
import { FilePreview } from "../SideStrip";
import { bubbleFill } from "./bubble";
import { calm, JumpToEnd } from "./JumpToEnd";
import { conversationChrome, ConversationEdge, MossIcon, UltraThinMaterial, useConversationDock } from "@waifucave/moss-plugin-sdk/ui";
import { makeBot } from "@waifucave/moss-plugin-sdk/ui/faces";
import { DeliveryMark } from "../../../../../plugins/moss/plugins/conversation/client/messages/DeliveryMark";
import { answersWith, BotQuestionCard, optionsIn } from "./BotQuestionCard";
import { QuestionMessage } from "../../../../../plugins/moss/plugins/conversation/client/messages/QuestionMessage";
import type { MessageContext } from "../../../../../plugins/moss/plugins/conversation/client/context";
import type { QuestionItem } from "../../../../../plugins/moss/plugins/conversation/client/types";
import { ACTIVE_FPS, Face, faceMotion } from "../faces/Face";
import { bridge, dividerTime, shortTime } from "../bridge";
import { MAC } from "../keys";
import { PairDevice } from "../settings/PairDevice";
import { CardFrame } from "../cards/CardFrame";
import type { SecretPrompt } from "@waifucave/moss-protocol";
import { SavedSecret, SecretEntry } from "./SecretEntry";
import { shortName } from "../fileName";
import type { Attached, Attachment, ShownFile, BotRow, CardRow, Message, PictureRow, QuestionState, MossView } from "../../shared/view";
import { MOOD_WORDS } from "../../shared/view";
import { statusPhrase } from "@waifucave/moss-protocol/status-line";
import { lineChanged, play, shoot, type Shot } from "./motion";
import { ThinkingLine } from "./thinkingLine";
import { ScreenInBubble, computerWords, useComputer, useFrame } from "./ComputerCard";
import { BubblePace } from "./bubblePace";
import { CHANGE, shine } from "./writtenStep";

/** How close to the top (in pixels) a scroll starts reading the page before. */
const OLDER_AT = 600;
/** Pages read in a row for one bubble at most, when the engine's pages hold no bubble (only tool events). */
const EMPTY_PAGES_MAX = 20;
/** A stretch of messages begins with its time after this long a pause, as on the iPhone and the iPad. */
const PAUSE = 30 * 60_000;
/** This far from the end the button to it shows. */
const JUMP_AT = 24;

/** A message as this window shows it. `key`: the row it keeps when the answer takes the place of its first bubbles; `live`: it came
 *  while the person was here, so it moves in (motion.ts), and only then; `sent`: out of this window's text field. */
type Shown = Message & { key?: string; live?: boolean; sent?: boolean; /** The message it answers, in a line, over its first bubble. */ quotes?: string };
/** What only the bot is told (an agent's end or message, another bot's, session's or plugin's words, the engine's notes to it) isn't in its chat; a started agent is there as its session's card. */
const isShown = (m: Message): boolean => m.from !== "report" && m.forBot !== true;

/** Takes what the page looks like right before it changes. */
class Before extends Component<{ take: () => void; children: ReactNode }> {
  override getSnapshotBeforeUpdate(): null { this.props.take(); return null; }
  override componentDidUpdate(): void { /* the snapshot is the point */ }
  override render(): ReactNode { return this.props.children; }
}

// Keep full blur only where there is transcript content behind the glass.
// CSS changes only at an edge, without scheduling a React render per scroll.
function updateGlass(el: HTMLDivElement) {
  el.toggleAttribute("data-at-start", el.scrollTop <= 0);
  el.toggleAttribute("data-at-end", el.scrollHeight - el.clientHeight - el.scrollTop <= 1);
}

export function Conversation(props: { /** Opens the bot's screen beside the chat: a press on the card that shows it. */ onScreen?: () => void; /** Opens the page with the bot's look and its name. */ onCustomize?: () => void; /** What stands at the top right: the bell. */ corner?: ReactNode; /** A file is in front of it (its tab): only its message box shows, small. */ away?: boolean; /** That file. */ about?: ShownFile; /** Files dropped for this bot, on their way into the message box. */ brought?: readonly Attached[]; onBrought?: () => void; pairing?: MossView["pairing"]; onFiles?: (value: { bot: string; files: NonNullable<Message["files"]> }) => void; /** The model MOSS runs itself, when it answers for want of a provider. */ localModel?: string; onNeedModel?: () => void; /** A message to stand at, found by the search; a new object asks again. */ seek?: { message: string }; compact?: boolean; bot: BotRow; cards: CardRow[]; /** The bot asks for a secret: its card stands at the end of the chat. */ secret?: SecretPrompt; strip?: ReactNode; panelOpen: boolean; onPanel: () => void; talk?: MossView["talk"]; /** Opens the bot's own settings (its panel). */ onSettings?: () => void; /** Opens Settings at who writes down what is said. */ onVoiceSettings?: () => void; /** Called when the person starts or stops typing or speaking to this bot. */ onListening?: (listening: boolean) => void }) {
  const [messages, setMessages] = useState<Shown[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "waiting">("loading");
  const [older, setOlder] = useState<"idle" | "loading" | "start">("idle");
  /** How many times the engine said this conversation must be read again whole (its log was set back on this computer). */
  const [rereads, setRereads] = useState(0);
  // A scroll event records the reader's position before a later render changes scrollHeight.
  const following = useRef(true);
  const lastTop = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  /** Where paging back goes on from (the engine's `before`), and whether anything is older. */
  const more = useRef<{ before?: number; hasMore: boolean; loading: boolean; gen: number }>({ hasMore: false, loading: false, gen: 0 });
  /** The scroll height and position before something came or went above the reader (older messages, the line that says they are
   *  being read): the same message stays under the eye. */
  const anchor = useRef<{ height: number; top: number } | undefined>(undefined);
  const followEnd = useCallback(() => {
    const el = scroller.current;
    if (el && following.current) {
      el.scrollTop = el.scrollHeight;
      lastTop.current = el.scrollTop;
    }
    if (el) { updateGlass(el); look.current(el); }
  }, []);
  /** The person reads further up: the button that brings them to the end stands over the message box; whether an answer came meanwhile. */
  const [far, setFar] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const look = useRef((el: HTMLElement): void => {
    const away = el.clientHeight > 0 && el.scrollHeight - el.clientHeight - el.scrollTop > JUMP_AT;
    setFar(away);
    if (!away) setUnseen(false);
  });
  const toEnd = (): void => {
    const el = scroller.current;
    if (el === null) return;
    setUnseen(false);
    el.scrollTo({ top: el.scrollHeight, behavior: calm() ? "instant" : "smooth" });
  };
  const dock = useConversationDock(!props.compact, followEnd);
  useLayoutEffect(() => {
    following.current = true;
    setUnseen(false);
    const el = scroller.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(followEnd);
    observer.observe(el);
    return () => observer.disconnect();
  }, [props.bot.id, followEnd]);
  const id = props.bot.id;
  /** The bubbles before a change, taken while the end is followed, and whether something came that they make room for (motion.ts). */
  const shot = useRef<Shot | undefined>(undefined);
  const moved = useRef(false);
  /** From when on what comes moves in: the conversation was opened and drawn. */
  const settled = useRef(Infinity);
  /** Shows at once what still waits for its turn (bubblePace.ts). */
  const showAll = useRef<() => void>(() => undefined);
  /** Messages on their way out of the text field. */
  const leaving = useRef(0);
  const take = useCallback(() => {
    const el = scroller.current;
    shot.current = el !== null && following.current && performance.now() >= settled.current && typeof el.animate === "function"
      && document.visibilityState !== "hidden" && !(faceMotion.calm ?? matchMedia("(prefers-reduced-motion: reduce)").matches) ? shoot(el) : undefined;
  }, []);
  const known = useRef(new Set<string>());
  known.current = new Set(messages.map((m) => m.id));
  /** Why a press in a reply's interface did not go (the send's own refusal), told under the messages. */
  const [pressWhy, setPressWhy] = useState<string | undefined>(undefined);
  /** A press in a bot's reply (OpenUI Lang) is the person's next message, through the same door as the composer's Send
   *  (`bridge().send`: main's press check judges it); the block calls it only for the person's own press. */
  const pressing = useRef(false);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pressSend = useCallback((text: string): void => {
    // One send per press: until the turn starts (or a moment passes, or the send fails) a second press is the same press.
    if (pressing.current) return;
    pressing.current = true;
    void bridge().send(id, text, [], [])
      .catch((): { ok: false; why: string } => ({ ok: false, why: "MOSS couldn't send just now." }))
      .then((r) => {
        setPressWhy(r.ok ? undefined : r.why);
        if (r.ok) { clearTimeout(pressTimer.current); pressTimer.current = setTimeout(() => { pressing.current = false; }, 3_000); } else pressing.current = false;
      });
  }, [id]);
  useEffect(() => bridge().onConversationReset?.((bot) => { if (bot === id) setRereads((n) => n + 1); }), [id]);
  const readFor = useRef<{ id: string; rereads: number } | undefined>(undefined);
  useEffect(() => {
    let live = true;
    // Read again (the same bot, its log set back): what is shown stays until the new read replaces it whole, so nothing
    // leaves the person's view meanwhile.
    const again = readFor.current?.id === id && readFor.current.rereads !== rereads;
    readFor.current = { id, rereads };
    const gen = more.current.gen + 1;
    more.current = { hasMore: false, loading: false, gen };
    anchor.current = undefined;
    if (!again) {
      setState("loading");
      setOlder("idle");
      setMessages([]);
      setPressWhy(undefined);
    }
    // The bot record can arrive before its conversation is served. Keep the
    // subscription live while waiting for the first page, even across a reconnect.
    let wake: ReturnType<typeof setTimeout> | undefined;
    let delay = 250;
    const readPage = async () => {
      const page = await bridge().conversation(id);
      if (!live) return;
      if ("waiting" in page) {
        setState("waiting");
        wake = setTimeout(readPage, delay);
        delay = Math.min(delay * 2, 10_000);
        return;
      }
      more.current = { ...(page.before !== undefined ? { before: page.before } : {}), hasMore: page.hasMore && page.before !== undefined, loading: false, gen };
      setOlder(more.current.hasMore ? "idle" : "start");
      const got = page.messages.filter(isShown);
      setMessages((now) => (again ? got : merge(got, now)));
      setState("ready");
      settled.current = performance.now() + 400;
    };
    settled.current = Infinity;
    void readPage();
    const take = (m: Message): void => {
      if (!known.current.has(m.id)) {
        if (m.from === "user") {
          // The person reading further up is taken to the end; nothing makes room on that way.
          if (!following.current) shot.current = undefined; else moved.current = true;
          following.current = true;
        }
      }
      if (m.from === "bot" && !following.current) setUnseen(true);
      if (m.from === "bot" && m.stood !== true) { moved.current = true; think.current((line, now) => line.said(now)); }
      const sent = m.from === "user" && leaving.current > 0;
      if (sent) leaving.current--;
      // A question comes again with the same id when it is answered (here or elsewhere), runs out or is withdrawn, and a message when a
      // turn takes it or it is dropped (its Queued or Not delivered mark changes): it changes in place.
      setMessages((now) => {
        // The bubbles of an answer being written, and the answer they begin: one message, whose bubbles stay as they stand.
        const written = m.coming === true || m.came === true ? now.findIndex((x) => x.coming === true) : -1;
        if (written >= 0) return now.map((x, i) => i === written ? { ...m, key: x.key ?? x.id, live: x.live } : x);
        const old = now.find((x) => x.id === m.id);
        if (old === undefined) return [...now, (m.from === "bot" || m.from === "user") && m.stood !== true ? { ...m, live: true, ...(sent ? { sent } : {}) } : m];
        return m.from === "question" || JSON.stringify(old.delivery) !== JSON.stringify(m.delivery) ? now.map((x) => x.id === m.id ? m : x) : now;
      });
    };
    // A bot's bubbles are shown one after the other (bubblePace.ts). The person's own message, and one who reads further up, waits for none.
    const pace = new BubblePace<Message>();
    let next: ReturnType<typeof setTimeout> | undefined, said = "";
    const look = (): void => {
      clearTimeout(next);
      const { show, next: due } = pace.look(performance.now());
      for (const m of show) take(m);
      if (due !== undefined) next = setTimeout(look, due);
    };
    showAll.current = () => { clearTimeout(next); for (const m of pace.all()) take(m); };
    const off = bridge().onMessage((bot, m) => {
      if (bot !== id || !isShown(m)) return;
      const text = m.from === "bot" && m.stood !== true ? m.text.trim() : "", more = text !== said;
      pace.come(m, text === "" || !more ? 0 : Math.max(1, text.startsWith(said) ? text.length - said.length : text.length), performance.now());
      if (text !== "") said = text;
      if (m.from === "user" || !following.current || document.visibilityState === "hidden") showAll.current(); else look();
    });
    bridge().markRead(id);
    return () => { live = false; clearTimeout(wake); clearTimeout(next); showAll.current = () => undefined; off(); };
  }, [id, rereads]);
  /** Said just before a change above the reader is drawn; `stayInPlace` puts the scroll right once it is. */
  const keepPlace = (): void => {
    const el = scroller.current;
    anchor.current = el !== null ? { height: el.scrollHeight, top: el.scrollTop } : undefined;
  };
  /** The message that was under the eye stays there (the browser's own anchoring is off here: the end is followed by hand). False when there was no place to keep. */
  const stayInPlace = (): boolean => {
    const el = scroller.current, a = anchor.current;
    anchor.current = undefined;
    if (el === null || a === undefined || following.current) return false;
    el.scrollTop = el.scrollHeight - a.height + a.top;
    return true;
  };
  /** Reads the page before the oldest message shown and puts it in above, keeping the scroll where it was. */
  const loadOlder = async (): Promise<void> => {
    const m = more.current;
    if (props.compact || m.loading || !m.hasMore || m.before === undefined) return;
    const gen = m.gen;
    m.loading = true;
    keepPlace();
    setOlder("loading");
    let before: number | undefined = m.before;
    let hasMore = true;
    let got: Shown[] = [];
    for (let i = 0; i < EMPTY_PAGES_MAX && got.length === 0 && hasMore && before !== undefined; i++) {
      const page = await bridge().conversation(id, before);
      if (more.current.gen !== gen) return;
      if ("waiting" in page) break;
      got = [...page.messages.filter(isShown), ...got];
      hasMore = page.hasMore && page.before !== undefined && page.before < before;
      before = page.before;
    }
    if (more.current.gen !== gen) return;
    keepPlace();
    more.current = { ...(before !== undefined ? { before } : {}), hasMore, loading: false, gen };
    setOlder(hasMore ? "idle" : "start");
    if (got.length > 0) setMessages((now) => merge(got, now));
  };
  const onScroll = (): void => {
    const el = scroller.current;
    if (!el) return;
    updateGlass(el);
    look.current(el);
    // A card can grow between a programmatic scroll and its event. Only an
    // actual move up leaves the end, not content growing under a stationary reader.
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop <= 12;
    if (bottom) following.current = true;
    else if (el.scrollTop < lastTop.current) { following.current = false; showAll.current(); }
    lastTop.current = el.scrollTop;
    if (el.scrollTop < OLDER_AT) void loadOlder();
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!stayInPlace()) followEnd();
    // A first page too short to scroll can't be scrolled up: the next one is read at once.
    if (el !== null && el.clientHeight > 0 && el.scrollHeight <= el.clientHeight + OLDER_AT && more.current.hasMore) void loadOlder();
  }, [messages, followEnd]);
  // The line above the messages comes, goes or changes with no message beside it.
  useLayoutEffect(() => { stayInPlace(); }, [older]);
  useLayoutEffect(followEnd, [props.cards.length, followEnd]);
  // A message the search found: older pages are read until it is here, then it stands under the bot's name.
  const sought = useRef<unknown>(undefined);
  useLayoutEffect(() => {
    const seek = props.seek, el = scroller.current;
    // Right after another bot was opened the messages are still the last one's: it isn't looked for among those.
    if (seek === undefined || seek === sought.current || el === null || messages.length === 0 || readFor.current?.id !== id) return;
    const row = el.querySelector(`[data-message="${CSS.escape(seek.message)}"]`);
    if (row === null) { if (more.current.hasMore) void loadOlder(); else sought.current = seek; return; }
    sought.current = seek;
    // Pictures over it take their height a moment later: it is held where it stands until the page has settled, or the person moves it.
    const until = performance.now() + 1_500;
    let held = true;
    const letGo = (): void => { held = false; };
    const stand = (): void => {
      const now = el.querySelector(`[data-message="${CSS.escape(seek.message)}"]`);
      if (!held || now === null || performance.now() > until) { el.removeEventListener("wheel", letGo); el.removeEventListener("pointerdown", letGo); return; }
      const off = now.getBoundingClientRect().top - el.getBoundingClientRect().top - 156;
      following.current = false;
      if (Math.abs(off) > 1) { el.scrollTop += off; lastTop.current = el.scrollTop; updateGlass(el); }
      requestAnimationFrame(stand);
    };
    el.addEventListener("wheel", letGo, { passive: true });
    el.addEventListener("pointerdown", letGo);
    stand();
  }, [messages, props.seek, id]);
  // A card in this conversation grows to its own height once its frame has drawn: keep the end, with the card's
  // buttons, in view.
  // The status line: what the bot is doing while its turn runs. It goes when the turn ends (the feed leaves thinking and
  // working) or when a reply of the bot's is complete (its bubbles come one by one above the line, which stands below the last
  // while more is coming), and comes back the next time the feed's state, tool or call changes.
  const bot = props.bot;
  const runKey = `${id}|${bot.mood}|${bot.tool ?? ""}|${bot.step ?? ""}`;
  const runKeyRef = useRef(runKey);
  runKeyRef.current = runKey;
  const [replied, setReplied] = useState<string | undefined>(undefined);
  useEffect(() => {
    setReplied(undefined);
    // Only a message the conversation did not hold yet is a reply (a replayed one is not).
    return bridge().onMessage((b, m) => { if (b === id && m.from === "bot" && m.coming !== true && !known.current.has(m.id)) setReplied(runKeyRef.current); });
  }, [id]);
  // A reply hides the line only for the state it came in: once the feed moves on, the next turn shows its line again.
  useEffect(() => { if (replied !== undefined && replied !== runKey) setReplied(undefined); }, [runKey, replied]);
  // The engine says the step in words (`null`: the bot answered). None heard yet, or an older engine: the tool's own words.
  const newest = bot.mood === "asking" ? (replied === runKey ? undefined : MOOD_WORDS.asking)
    : replied === runKey || bot.step === null || (bot.mood !== "thinking" && bot.mood !== "working") ? undefined
      : bot.step ?? statusPhrase({ state: bot.mood, ...(bot.tool !== undefined ? { tool: bot.tool } : {}) });
  // What its bubble says of it, and when (thinkingLine.ts).
  const [words, setWords] = useState<string | undefined>(undefined);
  const think = useRef<(change: (line: ThinkingLine, now: number) => number | undefined) => void>(() => undefined);
  useLayoutEffect(() => {
    const line = new ThinkingLine();
    let timer: ReturnType<typeof setTimeout> | undefined;
    think.current = (change) => {
      clearTimeout(timer);
      const next = change(line, performance.now());
      setWords(line.shown);
      if (next !== undefined) timer = setTimeout(() => think.current((l, now) => l.look(now)), next);
    };
    return () => clearTimeout(timer);
  }, [id]);
  useLayoutEffect(() => { think.current((line, now) => line.step(bot.mood === "asking" ? undefined : newest, now)); }, [id, newest, bot.mood === "asking"]);
  const phrase = bot.mood === "asking" ? newest : words;
  const showing = phrase !== undefined;
  useLayoutEffect(followEnd, [showing, followEnd]);
  const cardIds = props.cards.map((c) => c.id).join(",");
  useLayoutEffect(() => {
    if (cardIds === "") return;
    // The initial frame replaces a short loading line. A card that fits its default
    // height never sends a growth event, so follow the rendered box as it mounts too.
    const follow = followEnd;
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(follow) : undefined;
    scroller.current?.querySelectorAll(":scope > [data-card], :scope > [data-chat-pair]").forEach((card) => observer?.observe(card));
    const off = bridge().onCardHeight((id) => {
      if (cardIds.split(",").includes(id)) requestAnimationFrame(follow);
    });
    return () => { observer?.disconnect(); off(); };
  }, [cardIds, followEnd]);
  // The settled card of a question is not drawn once the person's answer bubble (Q and A) is there.
  useEffect(() => {
    if (state !== "ready") return;
    props.onFiles?.({ bot: id, files: messages.flatMap(m => m.from === "bot" ? (m.files ?? []).filter(f => f.seq !== undefined && f.n !== undefined) : []) });
  }, [messages, state, props.onFiles]);
  const all = withReplies(withAnswers(messages));
  const [thread, setThread] = useState<string>();
  // The message that is being answered: the held one, else the open thread's last.
  const [answering, setAnswering] = useState<string>();
  useEffect(() => { setThread(undefined); setAnswering(undefined); }, [id]);
  const right = useHeld(), [reactions, setReactions] = useState<Readonly<Record<string, string>>>({});
  const react = useCallback((key: string, emoji?: string) => setReactions((now) => { const { [key]: was, ...rest } = now; return emoji === undefined || emoji === was ? rest : { ...rest, [key]: emoji }; }), []);
  const [, redraw] = useReducer((n: number) => n + 1, 0), resizes = useCallback(() => { if (following.current) moved.current = true; redraw(); }, []);
  const own = useMemo(() => ({ all: reactions, remove: (key: string) => react(key) }), [reactions, react]);
  const [threadGoes, setThreadGoes] = useState(false), lift = useRef<{ id: string; by: number }>(undefined), heardBefore = useRef<Set<string>>(undefined);
  const openThread = useCallback((message: string) => { heardBefore.current = undefined; setThreadGoes(false); setThread(message); }, []);
  const inThread = thread === undefined || props.compact === true || props.away === true ? undefined : threadOf(rootOf(thread, all), all);
  // A message of the bot's that isn't in the open thread closes it: the chat goes on.
  const inIt = inThread?.map((m) => m.id).join();
  useEffect(() => {
    if (inIt === undefined) { heardBefore.current = undefined; return; }
    const was = heardBefore.current, ids = new Set(inIt.split(","));
    heardBefore.current = new Set(all.map((m) => m.id));
    if (was !== undefined && all.some((m) => !was.has(m.id) && !ids.has(m.id) && m.coming !== true && (m.from === "bot" || m.from === "question"))) setThreadGoes(true);
  }, [all, inIt]);
  // The menu bar panel is a place to SEND from: the face, the name and the composer, no messages (the owner, 12-20).
  // An answer lights the menu bar dot; the panel's own button opens the conversation.
  const shown = props.compact ? [] : withNewestError(all);
  const asking = messages.findLast((m) => m.from === "question" && m.question?.state === "pending")?.question;
  const turnLive = turnLiveOf(props.bot, props.cards.length > 0);
  // A card in this bot's reply wears the bot's face colour: the faces kit's own bot for its name and pinned traits (the
  // colour the face shows), including a custom pin.
  const face = props.bot.face;
  // The person's own bubbles wear the bot's colour, as on the iPhone and the iPad; a black bot's flip with the look.
  const appearance = useMemo(() => makeBot(props.bot.name, (face ?? {}) as Parameters<typeof makeBot>[1]), [props.bot.name, face?.shape, face?.color, face?.eyes, face?.temper, face?.seed]);
  const accent = faceAccent(appearance);
  const computer = useComputer(bot, turnLive && props.compact !== true);
  const frame = useFrame(props.onScreen !== undefined ? computer : undefined);
  /** The screen the thinking bubble closes round; before the bot has looked there is none. */
  const screen = computer !== undefined && frame !== undefined && props.onScreen !== undefined ? { picture: computer, frame, open: props.onScreen } : undefined;
  const pairing = props.compact ? undefined : props.pairing;
  // The host's comparison is the next stage of this turn, not an additional
  // request. Keep the same transcript slot and let CardFrame own every action.
  const comparison = pairing && !pairing.ended ? props.cards.find(card => card.own) : undefined;
  useLayoutEffect(followEnd, [pairing?.startedAt, pairing?.checking, pairing?.ended, comparison?.id, followEnd]);
  // Keep the pairing's result with the turn that requested it as later turns arrive.
  const pairAt = pairing ? shown.findIndex(m => m.from === "user" && m.at > (pairing.startedAt ?? Infinity)) : -1;
  // A secret just given has its card in the chat, where it was given: what comes later stands under it.
  const [given, setGiven] = useState<Record<string, { name: string; after?: string }>>({});
  const saved = props.compact ? undefined : given[id], savedAt = saved === undefined ? -1 : shown.findIndex((m) => m.id === saved.after) + 1 || shown.length;
  useLayoutEffect(followEnd, [saved, props.secret?.request, followEnd]);
  const blocks = useRef<readonly RowBlock<Shown>[]>([]);
  blocks.current = rowBlocks(shown, blocks.current, pairAt >= 0 ? pairAt : savedAt >= 0 ? savedAt : undefined);
  const timeline: ReactNode[] = blocks.current.map((block, i) => <Rows key={block.key} block={block} asker={props.bot.id} askerName={props.bot.name} live={turnLive && block.draws} accent={accent} onAction={pressSend} last={i === blocks.current.length - 1} />);
  if (pairing) {
    timeline.splice(pairAt < 0 ? timeline.length : blocks.current.findIndex((b) => b.at === pairAt), 0,
      <section key={`pair-${id}-${pairing.startedAt}`} data-chat-pair
        className={comparison ? "chat-pair" : "chat-pair cl-conv-question"}
        data-state={comparison ? "comparison" : pairing.ended ? "ended" : "pending"}
        style={{ "--pair-accent": appearance.color } as CSSProperties}>
        {comparison ? <CardFrame key={comparison.id} card={comparison} /> : <PairDevice pairing={pairing} chat />}
      </section>);
  } else if (saved !== undefined) {
    const next = blocks.current.findIndex((b) => b.at >= savedAt);
    timeline.splice(next < 0 ? timeline.length : next, 0, <SavedSecret key={`secret-${id}`} name={saved.name} />);
  }
  // After the end is followed: every bubble is drawn from where it was.
  useLayoutEffect(() => {
    const el = scroller.current, before = shot.current;
    shot.current = undefined;
    if (el !== null && before !== undefined && (moved.current || lineChanged(el, before))) play(el, before, dock.current?.querySelector("textarea")?.getBoundingClientRect());
    moved.current = false;
  });
  useEffect(() => { if (turnLive) { clearTimeout(pressTimer.current); pressing.current = false; } }, [turnLive]);
  useEffect(() => () => clearTimeout(pressTimer.current), []);
  useEffect(followTables, []);
  useEffect(() => (scroller.current === null || props.compact ? undefined : followCorners(scroller.current)), [props.compact]);
  // In the menu bar panel no messages are drawn; a card waiting on the person is a request, not a message, and still shows.
  /** The permission card in the message box: one at a time, the oldest first. */
  const waitingCard = props.cards.find((c) => c !== comparison);
  const quiet = props.compact === true && props.cards.length === 0 && pressWhy === undefined && state !== "waiting";
  return (
    <main className="conversation" hidden={props.away} style={props.compact ? undefined : { ...conversationChrome(), /* The bubbles and the message box share their edges, as on the iPad. */ "--cl-transcript-inset": "0px", ...(accent !== undefined && accent !== "ink" ? { "--user-bg": bubbleFill(accent) ?? appearance.color, "--user-text": "#FFFFFF" } : {}) } as CSSProperties} data-floating={props.compact ? undefined : ""} data-col="conversation" aria-label={`${props.bot.name}'s conversation`} {...(props.compact ? {} : right.on)}>
      <OwnReactions.Provider value={own}>
      <Resizes.Provider value={resizes}>
      {!props.compact && <UltraThinMaterial as="header" surface="bar" className="conversation__head">
        <div className="conversation__who">
          <Face name={bot.name} {...(bot.face !== undefined ? { face: bot.face } : {})} mood={bot.mood} size={64} surface="header" />
          <button type="button" className="conversation__capsule" aria-label={`Customize ${bot.name}`} title={`Customize ${bot.name}`} onClick={props.onCustomize}>
            <h1>{bot.name}</h1><MossIcon name="chevron-right" size={14} />
          </button>
        </div>
        <div className="conversation__actions">
          {props.corner}
        </div>
      </UltraThinMaterial>}
      {props.strip}
      <div className="messages" data-moss-transcript={props.compact ? undefined : ""} role="log" aria-live="polite" ref={scroller} onScroll={onScroll} onLoadCapture={followEnd} data-older={older} data-count={messages.length} {...(quiet ? { style: { display: "none" }, "aria-hidden": true } : {})}>
        {older === "loading" ? <p className="messages__note" data-older-loading>Reading earlier messages…</p> : null}
        {older === "start" && messages.length > 0 ? <p className="messages__note" data-conversation-start>The start of your conversation with {props.bot.name}.</p> : null}
        {state === "waiting" ? <p role="status" className="messages__note">Waiting for the engine to serve {props.bot.name}'s conversation.</p> : null}
        {state === "ready" && props.onNeedModel && props.localModel !== undefined ? (messages.length === 0 ? <p className="messages__note" data-setup-local>
          {props.localModel} on this environment answers until you <button className="text-button" type="button" onClick={props.onNeedModel}>choose a provider</button>
        </p> : null) : state === "ready" && props.onNeedModel ? <p className="messages__note" data-setup-recovery>
          I need a model to reply. <button className="text-button" type="button" onClick={props.onNeedModel}>Choose a provider</button>
        </p> : state === "ready" && messages.length === 0 ? <p className="messages__note">Say hello to {props.bot.name}.</p> : null}
        <OpenThread.Provider value={openThread}><Before take={take}>{timeline}</Before></OpenThread.Provider>
        {props.secret !== undefined && !props.compact ? <SecretEntry key={props.secret.request} prompt={props.secret} {...(accent !== undefined ? { accent } : {})}
          onSaved={() => { const name = props.secret!.name, after = shown.at(-1)?.id; setGiven((all) => ({ ...all, [id]: { name, ...(after !== undefined ? { after } : {}) } })); }} /> : null}
        {pressWhy !== undefined ? <p className="composer__why" role="status" data-press-said>{pressWhy}</p> : null}
        {props.compact ? props.cards.map(c => c === comparison ? null : <CardFrame key={c.id} card={c} />) : null}
        {/* The last thing in the chat. While the computer is used it stays and closes round the screen: what is said meanwhile comes in over it. */}
        {phrase !== undefined || (screen !== undefined && !props.compact) ? props.compact ? <div role="status" className="menu-thinking" aria-label={phrase}><MossIcon name="more" size={22} /></div> : <StatusLine key={id} bot={bot} phrase={phrase} {...(screen !== undefined ? { screen } : {})} onGrow={followEnd} /> : null}
        <div />
      </div>
      {!props.compact && <><SoftEdge at="top" /><SoftEdge at="foot" /><ConversationEdge /></>}
      {/* As on the iPad and the iPhone (the owner, 2026-12-23; it was gone since 2026-12-20). */}
      {!props.compact && <JumpToEnd key={`jump-${id}`} shown={far && !quiet && state === "ready"} kind={phrase !== undefined ? "thinking" : unseen ? "answer" : "arrow"} onPress={toEnd} />}
      {props.away === true ? <Beside since={props.about?.name} messages={shown} asker={props.bot.id} askerName={props.bot.name} accent={accent} line={phrase !== undefined ? <StatusLine key={id} bot={bot} phrase={phrase} /> : null} /> : null}
      {inThread !== undefined ? <ThreadOver messages={inThread} asker={props.bot.id} askerName={props.bot.name} accent={accent} line={phrase !== undefined && inThread.at(-1)?.from === "user" ? <StatusLine key={id} bot={bot} phrase={phrase} /> : null} {...(lift.current !== undefined ? { lift: lift.current } : {})} leave={threadGoes}
        onClose={() => { lift.current = undefined; setThread(undefined); setAnswering(undefined); setThreadGoes(false); }} /> : null}
      {right.held !== undefined ? <MessageMenu key={right.held.key} held={right.held} bot={props.bot.id} {...(reactions[right.held.key] !== undefined ? { chosen: reactions[right.held.key]! } : {})} onReact={(e) => react(right.held!.key, e)}
        onReply={(by) => { const { message } = right.held!; lift.current = { id: message, by }; openThread(message); setAnswering(message); requestAnimationFrame(() => dock.current?.querySelector("textarea")?.focus({ preventScroll: true })); }} onClose={right.let} /> : null}
      <Composer {...(waitingCard !== undefined && !props.compact ? { card: waitingCard } : {})} small={props.away === true} {...(inThread !== undefined ? { answers: answering ?? inThread.at(-1)!.id, onAnswered: () => setAnswering(undefined) } : {})} {...(props.about !== undefined ? { about: props.about } : {})} {...(props.brought !== undefined ? { brought: props.brought } : {})} {...(props.onBrought !== undefined ? { onBrought: props.onBrought } : {})} dock={dock} leaving={leaving} {...(asking !== undefined ? { asking } : {})} compact={props.compact} bot={props.bot} waitsOnCard={props.cards.length > 0} {...(props.talk !== undefined ? { talk: props.talk } : {})} {...(props.onVoiceSettings !== undefined ? { onVoiceSettings: props.onVoiceSettings } : {})} {...(props.onListening !== undefined ? { onListening: props.onListening } : {})} />
      </Resizes.Provider>
      </OwnReactions.Provider>
    </main>
  );
}

/** Over the small message box on a file's page: what was said since the person wrote there, his words and the bot's. A press on the file
 *  puts it away. */
function Beside({ since, messages, asker, askerName, accent, line }: { since: string | undefined; messages: readonly Shown[]; asker: string; askerName: string; accent: ReplyAccent | undefined; line: ReactNode }) {
  const [from, setFrom] = useState(() => Date.now()), box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { setFrom(Date.now()); }, [since, asker]);
  useEffect(() => {
    const away = (e: PointerEvent): void => { if (e.target instanceof Element && e.target.closest(".file-page .side__file, .file-page__text") !== null) setFrom(Date.now()); };
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
  }, []);
  const at = messages.findIndex((m) => m.from === "user" && m.at >= from), fresh = at < 0 ? [] : messages.slice(at);
  useLayoutEffect(() => { const el = box.current; if (el !== null) el.scrollTop = el.scrollHeight; });
  if (fresh.length === 0) return null;
  return <div ref={box} className="file-talk" role="log" aria-live="polite">{rowBlocks(fresh, []).map((block) => <Rows key={block.key} block={block} asker={asker} askerName={askerName} live={false} accent={accent} onAction={() => {}} last={false} />)}{line}</div>;
}

/** The soft edge of a conversation: what scrolls under it blurs a little more with each step (window.css). */
export const SoftEdge = ({ at }: { at: "top" | "foot" }) => <div className={`soft-edge soft-edge--${at}`} aria-hidden="true"><i /><i /><i /></div>;

/** Older messages before the ones shown, each once (a message that came live while a page was read is not doubled). */
/** A warning stays only while nothing was said after it, by the person or the bot; of each kind only the newest. */
function withStandingWarnings(all: Shown[]): Shown[] {
  if (!all.some((m) => m.warning !== undefined)) return all;
  return all.filter((m, i) => m.warning === undefined || !all.slice(i + 1).some((n) => n.warning === m.warning || n.from === "user" || n.from === "bot"));
}

/** An error stays only while nothing was said after it, and only the newest: the engine's own words before the plain "ended with an error". */
export function withNewestError(messages: Shown[]): Shown[] {
  const all = withStandingWarnings(messages);
  if (!all.some((m) => m.failed === true)) return all;
  const said = all.findLastIndex((m) => m.from === "user" || m.from === "bot"), open = all.filter((m, i) => m.failed === true && i > said);
  const keep = open.findLast((m) => !m.id.endsWith(":failed")) ?? open.at(-1);
  return all.filter((m) => m.failed !== true || m === keep);
}

export function merge(older: readonly Shown[], now: readonly Shown[]): Shown[] {
  if (older.length === 0) return now as Shown[];
  const seen = new Set(now.map((m) => m.id));
  const add = older.filter((m) => !seen.has(m.id));
  return add.length === 0 ? (now as Shown[]) : [...add, ...now];
}

/** A turn is running, or waits on a card of this conversation (an open question alone waits for no turn). */
export function turnLiveOf(bot: BotRow, waitsOnCard: boolean): boolean {
  return bot.mood === "thinking" || bot.mood === "working" || (bot.mood === "asking" && waitsOnCard);
}

/** A bot's reply to what the person picked in its question, with that over it (`quotes`): the same reply is the same object each time. */
const quoting = new WeakMap<Shown, Shown>();
/** Questions keep their card, which shows what was picked: that needs no bubble of the person's, and the bot's next message is a reply to it. Own
 *  words are a bubble like any other. */
export function withAnswers(messages: readonly Shown[]): Shown[] {
  const asked = new Map(messages.flatMap((m) => (m.from === "question" && m.question !== undefined ? [[m.question.callId, m.question] as const] : [])));
  if (asked.size === 0) return messages as Shown[];
  const out: Shown[] = [];
  const cards = new Map(messages.flatMap((m) => (m.from === "question" && m.question !== undefined ? [[m.question.callId, m.id] as const] : [])));
  let pick: string | undefined;
  for (const m of messages) {
    const q = m.from === "user" && m.answers !== undefined ? asked.get(m.answers) : undefined;
    if (q !== undefined) {
      const said = (m.answered ?? []).map((a) => { const of = q.questions.find((x) => x.question === a.question); return { ...a, labels: of === undefined ? [] : optionsIn(of, a.answer) }; });
      const own = said.find((a) => a.labels.length === 0 && a.answer !== "Skipped");
      const labels = said.flatMap((a) => a.labels);
      pick = own !== undefined || labels.length === 0 ? undefined : cards.get(q.callId);
      if (own !== undefined) { const { answered: _a, quoted: _q, answers: _c, ...rest } = m; out.push(sameAs(m, { ...rest, text: own.answer })); }
      continue;
    }
    if (m.from === "user") pick = undefined;
    if (m.from === "bot" && pick !== undefined) { out.push(sameAs(m, { replyTo: pick, ...m })); pick = undefined; continue; }
    out.push(m);
  }
  return out;
}
function sameAs(m: Shown, now: Shown): Shown {
  const was = quoting.get(m);
  if (was !== undefined && was.text === now.text && was.quotes === now.quotes && was.replyTo === now.replyTo) return was;
  quoting.set(m, now);
  return now;
}

/** Each reply with the message it answers, in a line. */
function withReplies(messages: Shown[]): Shown[] {
  if (!messages.some((m) => m.replyTo !== undefined)) return messages;
  const by = new Map(messages.map((m) => [m.id, m]));
  return messages.map((m) => { const to = m.replyTo === undefined ? undefined : by.get(m.replyTo); return to === undefined ? m : sameAs(m, { ...m, quotes: inALine(to) }); });
}
/** Opens the thread a message is in. */
/** The person's own reactions, by piece. The design only: no engine keeps them yet. */
const OwnReactions = createContext<{ all: Readonly<Record<string, string>>; remove: (key: string) => void }>({ all: {}, remove: () => {} });
const OpenThread = createContext<((message: string) => void) | undefined>(undefined);
/** Said with a change that makes something in the chat higher or lower: the bubbles go along as they do for a message. */
const Resizes = createContext<() => void>(() => undefined);
/** The message a reply answers, small and grey over it, with an arrow to it. A press opens their thread. */
function ReplyLine({ of, children }: { of: string; children: string }) {
  const open = useContext(OpenThread);
  return <button type="button" className="said-quote" title="Show the thread" aria-label={`Reply to: ${children}. Show the thread`} disabled={open === undefined} onClick={() => open?.(of)}><span>{children}</span></button>;
}

/** One thread over the conversation, its messages back to back over the message box, which answers in it. They come from where they stand in the
 *  chat and go back there (threadMotion.ts). A press beside them, Escape, or a message of the bot's outside the thread closes it. */
function ThreadOver({ messages, asker, askerName, accent, line, lift, leave, onClose }: { messages: readonly Shown[]; asker: string; askerName: string; accent: ReplyAccent | undefined; /** What the bot does now, under them. */ line: ReactNode; /** The held message, and how far it was moved. */ lift?: { id: string; by: number }; leave: boolean; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null), ground = useRef<HTMLDivElement>(null), motion = useRef<ThreadMotion>(undefined), done = useRef(onClose);
  done.current = onClose;
  const ids = messages.map((m) => m.id);
  useLayoutEffect(() => {
    const el = box.current!, chat = el.closest(".conversation")!.querySelector<HTMLElement>(":scope > .messages")!;
    el.scrollTop = el.scrollHeight;
    motion.current = new ThreadMotion(chat, el, ground.current!);
    motion.current.open(ids, lift);
    return () => motion.current?.end();
  }, []);
  // Whatever it holds now: what was there moves up, what is new comes in.
  useLayoutEffect(() => { const el = box.current!; el.scrollTop = el.scrollHeight; motion.current?.settle(ids); });
  const close = useCallback(() => motion.current?.close(() => done.current()), []);
  useEffect(() => { if (leave) close(); }, [leave, close]);
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent): void => { if (e.key === "Escape" && !e.isComposing && document.querySelector(".held") === null) { e.preventDefault(); e.stopPropagation(); close(); } };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [close]);
  return (
    <div className="thread" role="dialog" aria-label="Thread" onClick={(e) => { if (e.target instanceof Element && e.target.closest(".bubble, .bubble-gone, .ask, .attachment, .basic-reply, .held, button, a") === null) close(); }}>
      <div className="thread__ground" ref={ground} />
      <div className="messages thread__messages" ref={box}>
        <div className="messages__block">
          <p className="messages__time">{dividerTime(messages[0]!.at)}</p>
          {messages.map((m) => { const { quotes: _q, ...plain } = m; return <Bubble key={m.id} m={plain} asker={asker} askerName={askerName} live={false} onAction={() => {}} {...(accent !== undefined ? { accent } : {})} />; })}
          {line}
        </div>
      </div>
    </div>
  );
}
/** The files a bot's reply showed (`send_file`, or its Markdown pictures): a picture with its preview inline, any
 *  other file as a chip. A click opens the real file through the engine's door (by entry); a secondary click
 *  offers "Show in folder". A file that is gone — the door's `stat` says so, or an open found it gone — shows its
 *  name greyed with "not found". */
const BotReplyFiles = memo(function BotReplyFiles(props: { files: Message["files"]; bot: string; seq?: number; caption?: string }) {
  const files = props.files ?? [];
  const drag = (f: Attachment) => dragOf({ ...f, bot: props.bot, ...(props.seq !== undefined ? { seq: props.seq } : {}) });
  const open = bridge().openReplyFile;
  const preview = useContext(FilePreview);
  const [gone, setGone] = useState<ReadonlySet<number>>(() => new Set());
  const [menu, setMenu] = useState<{ x: number; y: number; n: number } | undefined>(undefined);
  const key = files.map((f) => `${f.n ?? ""}:${f.name}`).join("|");
  useEffect(() => {
    if (open === undefined || props.seq === undefined) return;
    let live = true;
    for (const f of files) {
      if (f.n === undefined) continue;
      void open(props.bot, props.seq, f.n, "stat").then((r) => {
        if (live && r.ok && r.exists === false) setGone((was) => new Set(was).add(f.n!));
      }).catch(() => undefined);
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, props.bot, props.seq]);
  const act = (n: number | undefined, action: "open" | "reveal") => {
    if (open === undefined || props.seq === undefined || n === undefined) return;
    void open(props.bot, props.seq, n, action).then((r) => {
      if (!r.ok) setGone((was) => new Set(was).add(n));
    }).catch(() => setGone((was) => new Set(was).add(n)));
  };
  return (
    <div className="reply-files" data-reply-files>
      {props.caption !== undefined && <div className="reply-files__caption">{props.caption}</div>}
      <div className="reply-files__row">
        {files.map((f) => {
          const isGone = (f.n !== undefined && gone.has(f.n)) || f.state === "missing" || f.state === "refused";
          const label = (
            <>
              <span className="attachment__icon" aria-hidden="true">
                <MossIcon name="file" size={20} />
              </span>
              <span className="attachment__text">
                <span className="attachment__name">{isGone ? f.name : shortName(f.name)}</span>
                <span className="attachment__kind">{isGone ? "not found" : kindOf(f.name)}</span>
              </span>
            </>
          );
          const common = {
            // Beside the conversation where there is room for it; its own app is one press further.
            onClick: () => (preview !== undefined ? preview({ ...f, ...(props.seq !== undefined ? { seq: props.seq } : {}) }) : act(f.n, "open" as const)),
            onContextMenu: (e: MouseEvent) => {
              e.preventDefault();
              if (f.n !== undefined && !isGone) setMenu({ x: e.clientX, y: e.clientY, n: f.n });
            },
          };
          return f.preview !== undefined && f.kind === "image" && !isGone ? (
            <button key={`${f.name}-${f.n}`} type="button" className="reply-files__picture" title={f.name} aria-label={`Open ${f.name}`} {...common} {...drag(f)}>
              <img className="reply-files__img" src={f.preview} alt={f.name} draggable={false} />
            </button>
          ) : (
            <button key={`${f.name}-${f.n}`} type="button" className="reply-files__chip attachment" data-attachment={f.kind} data-n={isGone ? undefined : f.n} data-seq={props.seq} data-gone={isGone || undefined} title={f.name} aria-label={`Open ${f.name}`} disabled={isGone} {...common} {...drag(f)}>
              {label}
            </button>
          );
        })}
      </div>
      {menu !== undefined && (
        <>
          <div className="reply-files__backdrop" onClick={() => setMenu(undefined)} />
          <div className="reply-files__menu" style={{ left: menu.x, top: menu.y }} role="menu">
            <button type="button" onClick={() => { act(menu.n, "reveal"); setMenu(undefined); }}>Show in folder</button>
          </div>
        </>
      )}
    </div>
  );
});

/** What the person sent with a message: pictures as pictures, files as cards, over the words. One with a picture of it opens (its tab). */
function SentFiles({ files }: { files: readonly Attachment[] }) {
  const of = useContext(FilesOf), drag = (f: Attachment) => dragOf(of === undefined ? undefined : { ...f, bot: of });
  const open = useContext(FilePreview);
  return (
    <div className="sent-files">
      {files.map((f, i) => {
        const picture = f.kind === "image" && f.preview !== undefined;
        const inside = picture ? <img className="reply-files__img" src={f.preview} alt={f.name} draggable={false} /> : <span className="reply-files__img file-tile" aria-hidden="true">{fileSign(f.name, 40)}</span>;
        return f.preview !== undefined && open !== undefined
          ? <button key={`${f.name}-${i}`} type="button" className="reply-files__picture" data-attachment={f.kind} title={f.name} aria-label={`Open ${f.name}`} {...drag(f)} onClick={() => open(f)}>{inside}</button>
          : <div key={`${f.name}-${i}`} className="reply-files__picture" data-attachment={f.kind} title={f.name} role="img" aria-label={f.name} {...drag(f)}>{inside}</div>;
      })}
    </div>
  );
}

/** Something attached to the message that is being written: a small square each, a picture or a file's sign (its name on hover), and the cross that takes it out. A press shows it as a sent one is shown. */
function Staged({ item, onRemove }: { item: Attached; onRemove: () => void }) {
  const picture = item.kind === "image" && item.preview !== undefined, open = useContext(FilePreview);
  return (
    <span className="staged__item" role="listitem" data-kind={picture ? "picture" : "file"} title={item.name} {...(item.kind === "file" ? { "data-attached-file": "" } : {})}>
      <button type="button" className="staged__open" aria-label={`Show ${item.name}`} disabled={open === undefined} onClick={() => open?.({ name: item.name, kind: item.kind, ...(item.preview !== undefined ? { preview: item.preview } : {}) })}>
        {picture ? <img src={item.preview} alt="" draggable={false} /> : <span className="file-tile" aria-hidden="true">{fileSign(item.name, 26)}</span>}
      </button>
      <button type="button" className="staged__remove" aria-label={`Remove ${item.name}`} title="Remove" onClick={onRemove}><MossIcon name="close" size={14} /></button>
    </span>
  );
}

/** A bot's reply in its bubbles, one for each paragraph, its components between them. */
const PIECES = [knownSites, replyPieces];

/** The person's own words: the web addresses in them open, those of known sites under the site's sign and name. */
function OwnWords({ text }: { text: string }) {
  return <>{text.split(/(https?:\/\/[^\s<>"]*[^\s<>"'.,;:!?)\]])/).map((part, i) => {
    if (i % 2 === 0) return part;
    const known = knownSite(part);
    return <Link key={i} className="bubble__link" href={part} onOpenLink={openLink}>{known !== undefined ? <><span className="site-mark" data-site={known.site} aria-hidden="true" />{known.name}</> : part}</Link>;
  })}</>;
}

/** One message; drawn again only when it or its neighbours' grouping changes, so a page put in above costs only its own. */
const Bubble = memo(function Bubble(props: { m: Shown; /** The time over it, when a stretch of messages begins here. */ begins?: string; /** A turn is running: a reply's controls wait. */ live: boolean; /** A press in a reply's interface: the person's next message. */ onAction: (text: string) => void; /** The bot whose conversation this is, for a question it asked. */ asker: string; /** The colour a card in a reply wears: the bot's own. */ accent?: ReplyAccent; askerName: string; /** The failed turn's note while it is the last thing: Try again. */ bot?: string }) {
  const m = props.m, row = useRef<HTMLDivElement>(null), own = useContext(OwnReactions);
  const claimed = m.from === "bot" && m.files?.length ? galleryFiles(m.text) : undefined;
  const files = claimed?.size ? m.files?.filter(f => !(f.preview && f.kind === "image" && f.n && claimed.has(f.n))) : m.files;
  if (m.takenBack === true) return <div className={`bubble-row bubble-row--${m.from}`} data-message={m.id}><div className="bubble-gone">{m.from === "user" ? "You" : props.askerName} took this message back</div></div>;
  if (m.from === "question" && m.question !== undefined) return <BotQuestion m={m} bot={props.asker} name={props.askerName} />;
  if (m.from === "report" && m.report !== undefined) return <ReportCard m={m} />;
  if (m.from === "note" && props.bot !== undefined) return <FailedNote text={m.text} />;
  if (m.warning !== undefined) return <FailedNote text={m.text} {...(m.warning === "model_ended" ? {} : { orange: true })} />;
  if (m.from === "note") return <p className={`note${m.routineFailed === true ? " note--failed" : ""}`} data-bubble="note" {...(m.routineFailed === true ? { "data-routine-failed": "" } : {})}>{m.text}{m.command !== undefined ? <> <code className="note__command" data-note-command style={{ fontFamily: "ui-monospace, Menlo, Consolas, monospace", wordBreak: "break-all" }}>{m.command}</code></> : null}<DeliveryMark delivery={m.delivery} /></p>;
  return (<>
    {props.begins !== undefined ? <p className="messages__time">{props.begins}</p> : null}
    <div ref={row} className={`bubble-row bubble-row--${m.from}`} data-message={m.id} data-live={m.live || undefined} data-sent={m.sent || undefined}>
      {m.quotes !== undefined ? <ReplyLine of={m.id}>{m.quotes}</ReplyLine> : null}
      {m.from !== "bot" && m.files !== undefined && m.files.length > 0 ? <SentFiles files={m.files} /> : null}
      {m.text !== "" && m.from === "bot"
        ? <AccentContext.Provider value={props.accent}><MarkdownText text={wholeTable(m.text)} rehypePlugins={PIECES} onOpenLink={openLink} renderFence={fence => fence.language === "moss-bot" ? <BasicReply fence={fence} message={m} bot={props.asker} /> : fence.language?.startsWith(OWN) ? <CodeBlock fence={fence} /> : openUIFence(fence)} onAction={props.onAction} streaming={props.live} /></AccentContext.Provider>
        : m.text !== "" && m.from === "user" && m.quoted !== undefined ? <PersonAnswer m={m} />
        : m.text !== "" ? <div className={`bubble bubble--${m.from}`} data-bubble={m.from} data-reaction={m.reaction}>{m.from === "user" ? <OwnWords text={m.text} /> : m.text}{m.reaction !== undefined ? <span className="reaction" role="img" aria-label={`${props.askerName} reacted with ${m.reaction}`}>{m.reaction}</span> : null}</div> : null}
      {m.edited === true ? <small className="bubble-edited">Edited</small> : null}
      {m.from === "bot" && files !== undefined && files.length > 0 && <BotReplyFiles files={files} bot={props.asker} seq={m.seq} caption={m.replyCaption} />}
      <DeliveryMark delivery={m.delivery} />
      <Reactions row={row} message={m.id} all={own.all} onRemove={own.remove} />
    </div>
  </>);
});

/** The rows of one block, rendered again only when something of it changed. A turn that starts or ends reaches only the messages that
 *  hold something to press or to draw: the words of the others are not read again. */
const Rows = memo(function Rows({ block, asker, askerName, live, accent, onAction, last }: { block: RowBlock<Shown>; asker: string; askerName: string; live: boolean; accent: ReplyAccent | undefined; onAction: (text: string) => void; last: boolean }) {
  const { rows, before, after } = block;
  const out: ReactNode[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const m = rows[i]!, next = rows[i + 1] ?? after, prev = rows[i - 1] ?? before;
    out.push(<Bubble key={m.key ?? m.id} m={m} {...(prev === undefined || m.at - prev.at > PAUSE ? { begins: dividerTime(m.at) } : {})} asker={asker} askerName={askerName} live={live && draws(m)} onAction={onAction}
      {...(accent !== undefined ? { accent } : {})} {...(m.failed === true && last && next === undefined ? { bot: asker } : {})} />);
  }
  return <div className="messages__block" data-rows>{out.reverse()}</div>;
});

/** The person's answer to a bot's question (questions.ts `bubbleOf`): the answer alone as their own message, its question named small
 *  above it; several stand one after the other in the bubble, each under its question. */
function PersonAnswer({ m }: { m: Message }) {
  const several = m.answered !== undefined && m.answered.length > 1 ? m.answered : undefined;
  return <>
    {several === undefined ? <small className="bubble__names" data-quoted>{m.quoted}</small> : null}
    <div className="bubble bubble--user" data-bubble="user" data-answer>
      {several === undefined ? m.text : several.map((a, i) => <span key={i} className="bubble__pair"><small className="bubble__quoted" data-quoted>{a.question}</small>{a.answer}</span>)}
    </div>
  </>;
}

/** Text past this many characters or lines starts folded to a few lines, with "Show all" under it. */
const FOLD_CHARS = 600;
const FOLD_LINES = 8;

/** A report or message from someone else (a coding agent, another bot, a session, a plugin): a small card with its title, and its
 *  words under it, folded when long. Never a tool call, never the person's bubble. MOSS Code's event look, as its styles give it. */
function ReportCard(props: { m: Message }) {
  const { m } = props;
  const r = m.report!;
  const [open, setOpen] = useState(false);
  const long = m.text.length > FOLD_CHARS || m.text.split("\n").length > FOLD_LINES;
  const body = r.markdown ? <div className="cl-conv-md"><MarkdownText text={m.text} onOpenLink={openLink} /></div> : <div className="cl-conv-event__plain">{m.text}</div>;
  return (
    <section className="cl-conv-event report" style={{ alignSelf: "flex-start", maxWidth: "min(620px, 78%)", margin: "6px 0" }} data-kind="agent-report" data-bubble="report" data-tone={r.tone} {...(r.tone === "bad" ? { "data-status": "failed" } : {})}>
      <header className="cl-conv-event__head">
        <span className="cl-conv-event__title" data-report-title>{r.title}</span>
        <span className="cl-conv-event__facts">{shortTime(m.at)}</span>
      </header>
      {m.text.trim() === "" ? null : long ? (
        <div className="cl-conv-fold cl-conv-event__body" data-report-body {...(open ? { "data-open": "" } : {})}>
          <div className="cl-conv-fold__body">{body}</div>
          <button type="button" className="cl-conv-fold__toggle" aria-expanded={open} data-report-toggle onClick={() => setOpen((o) => !o)}>{open ? "Show less" : "Show all"}</button>
        </div>
      ) : <div className="cl-conv-event__body" data-report-body>{body}</div>}
      <DeliveryMark delivery={m.delivery} />
    </section>
  );
}

/** A link of a bot's reply: main opens it in the person's browser after their click (http, https or mailto only). */
const openLink = (url: string): void => { void bridge().openLink(url); };

/** A bot's question on the engine's data, answered through MOSS's main process; it stands as it was answered. */
function BotQuestion(props: { m: Message; bot: string; name: string }) {
  const q = props.m.question!;
  const [why, setWhy] = useState<string | undefined>(undefined), resizes = useContext(Resizes);
  return (
    <div className="question" data-question={q.callId} data-question-state={q.state}>
      <BotQuestionCard question={q} name={props.name} onResize={resizes} answer={async (answers) => {
        const r = await bridge().answer(props.bot, q.callId, answers);
        setWhy(r.ok ? undefined : r.why);
        // The card takes answers again when the answer did not go in (it says so beside the engine's own words).
        if (!r.ok) throw new Error(r.why);
      }} />
      {why !== undefined ? <p className="composer__why" role="status" data-question-said>{why}</p> : null}
    </div>
  );
}

/** The step's words. New ones take the place of the ones before in a blur, and the bubble's edge goes with them (writtenStep.ts); then a
 *  light runs through them. The light, and the words that go, are drawn over them in boxes of their own, so nothing is laid out for
 *  either. Out of sight, and with less motion, they simply stand. */
function WrittenStep({ words }: { words: string }) {
  const bubble = useRef<HTMLDivElement>(null), over = useRef<HTMLSpanElement>(null), gone = useRef<HTMLSpanElement>(null);
  const seen = useRef(true), stood = useRef<{ words: string; wide: number }>({ words: "", wide: 0 });
  const run = useRef<() => void>(() => undefined);
  useLayoutEffect(() => {
    const el = bubble.current, box = over.current, old = gone.current;
    if (el === null || box === null || old === null || typeof IntersectionObserver !== "function") return;
    let timer: ReturnType<typeof setTimeout> | undefined, frame = 0, moves: Animation[] = [];
    const stop = (): void => { clearTimeout(timer); cancelAnimationFrame(frame); for (const m of moves) m.cancel(); moves = []; };
    const stand = (): void => {
      el.removeAttribute("data-written");
      el.style.minWidth = old.textContent = "";
      stood.current = { words, wide: el.offsetWidth };
    };
    const calm = (): boolean => (faceMotion.calm ?? matchMedia("(prefers-reduced-motion: reduce)").matches) || !seen.current || document.visibilityState === "hidden" || typeof el.animate !== "function";
    /** The light is drawn in the frames the faces draw in, and there is none while it is away: it costs no picture of its own. */
    const light = (): void => {
      const since = performance.now(), stands = (at: number): void => box.style.setProperty("--shine", `${(at * 100).toFixed(1)}%`);
      let slot = -1;
      const next = (t: number): void => {
        const { at, rest } = shine(t - since);
        if (at === undefined) { stands(0); timer = setTimeout(() => { frame = requestAnimationFrame(next); }, rest); return; }
        const s = Math.ceil(t * ACTIVE_FPS / 1000);
        if (s !== slot) { slot = s; stands(at); }
        frame = requestAnimationFrame(next);
      };
      stands(0);
      el.setAttribute("data-shines", "");
      frame = requestAnimationFrame(next);
    };
    const change = (was: { words: string; wide: number }): void => {
      const round = getComputedStyle(el).borderRadius, wide = el.offsetWidth, room = Math.max(wide, was.wide);
      // Wide enough for the old words while they go; it stands at the conversation's edge, so nothing else moves.
      if (room > wide) el.style.minWidth = `${room}px`;
      old.textContent = was.words;
      el.setAttribute("data-written", "");
      const how = { duration: CHANGE.ms, easing: CHANGE.curve, fill: "both" as const }, edge = (at: number): string => `inset(0px ${room - at}px 0px 0px round ${round})`;
      const away = { opacity: 0, filter: `blur(${CHANGE.blur}px)` }, there = { opacity: 1, filter: "blur(0px)" };
      moves = [el.animate([{ clipPath: edge(was.wide) }, { clipPath: edge(wide) }], how), old.animate([there, away], how), el.querySelector("[data-step]")!.animate([away, there], how)];
      stood.current = { words, wide };
      timer = setTimeout(() => { stop(); stand(); light(); }, CHANGE.ms);
    };
    run.current = () => {
      stop();
      el.removeAttribute("data-shines");
      const was = stood.current;
      if (calm()) { stand(); return; }
      if (was.words === words || was.words === "") { stand(); light(); } else change(was);
    };
    run.current();
    return () => { stop(); el.removeAttribute("data-shines"); el.style.minWidth = ""; };
  }, [words]);
  useEffect(() => {
    const el = bubble.current;
    if (el === null || typeof IntersectionObserver !== "function") return;
    const again = (): void => run.current();
    const watch = new IntersectionObserver((at) => { const now = at.at(-1)!.isIntersecting; if (now !== seen.current) { seen.current = now; again(); } });
    const less = matchMedia("(prefers-reduced-motion: reduce)");
    watch.observe(el);
    document.addEventListener("visibilitychange", again);
    less.addEventListener("change", again);
    return () => { watch.disconnect(); document.removeEventListener("visibilitychange", again); less.removeEventListener("change", again); };
  }, []);
  return (
    <div className="bubble bubble--bot" ref={bubble}>
      <span className="step" aria-hidden="true" data-step>{words}</span>
      <span className="step step__gone" aria-hidden="true" ref={gone} />
      <span className="step step__letters" aria-hidden="true" ref={over}>{words}</span>
    </div>
  );
}

/** The spoken description is throttled independently of the animation. */
function StatusLine(props: { bot: BotRow; /** None: the bot is saying something while it uses the computer, and the words before stay. */ phrase: string | undefined; screen?: { picture: PictureRow; frame: string; open: () => void }; onGrow?: () => void }) {
  const said = useRef("Using the computer"), line = useRef<HTMLDivElement>(null), { screen, onGrow } = props;
  if (props.phrase !== undefined) said.current = props.phrase;
  const phrase = screen?.picture.held !== undefined ? computerWords(props.bot.name, screen.picture) : said.current;
  const [told, setTold] = useState(phrase);
  // The bubble grows round the screen from where it stood, and the chat's end goes along.
  const on = screen !== undefined, small = useRef<{ w: number; h: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const el = line.current;
    if (el === null) return;
    if (!on) { small.current = { w: el.offsetWidth, h: el.offsetHeight }; return; }
    const from = small.current;
    if (from === undefined || typeof el.animate !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches) { onGrow?.(); return; }
    const grow = el.animate([{ width: `${from.w}px`, height: `${from.h}px` }, { width: `${el.offsetWidth}px`, height: `${el.offsetHeight}px` }], { duration: 400, easing: "cubic-bezier(0.4, 0, 0.2, 1)" });
    let frame = 0;
    const follow = (): void => { onGrow?.(); if (grow.playState === "running") frame = requestAnimationFrame(follow); };
    follow();
    return () => { cancelAnimationFrame(frame); grow.cancel(); };
  }, [on]);
  const last = useRef(0);
  useEffect(() => {
    const t = setTimeout(() => { last.current = Date.now(); setTold(phrase); }, Math.max(0, last.current + 4_000 - Date.now()));
    return () => clearTimeout(t);
  }, [phrase]);
  return (
    <div className="status-line" data-status-line ref={line} {...(on ? { "data-screen": "" } : {})}>
      {props.bot.mood === "asking"
        ? <Face name={props.bot.name} {...(props.bot.face !== undefined ? { face: props.bot.face } : {})} mood="asking" size={32} surface="page" />
        : <WrittenStep words={phrase} />}
      {screen !== undefined ? <ScreenInBubble name={props.bot.name} picture={screen.picture} frame={screen.frame} onOpen={screen.open} /> : null}
      <span className="visually-hidden" role="status" aria-live="polite" data-status-text data-status-told>{told}</span>
    </div>
  );
}

/** A file's kind from its name, in a word ("PDF", "Image", "File"). */
/** A failed turn's red card, or in orange a warning. Nothing to press: the person writes a new message, and the card is gone. */
function FailedNote(props: { text: string; orange?: true }) {
  return (
    <div className={`error-card${props.orange === true ? " error-card--orange" : ""}`} role="alert" data-bubble="note" {...(props.orange === true ? { "data-warning": "" } : { "data-failed": "" })}>
      <MossIcon name="alert" size={18} />
      <span className="error-card__words">{props.text}</span>
    </div>
  );
}

export function kindOf(name: string): string {
  const ext = /\.([A-Za-z0-9]{1,6})$/.exec(name)?.[1]?.toLowerCase();
  if (ext === undefined) return "File";
  if (["png", "jpg", "jpeg", "gif", "webp", "heic"].includes(ext)) return "Image";
  return ext.toUpperCase();
}

/** The field grows with its text up to this height, then scrolls — the same bound MOSS Code's composer uses. */
export const COMPOSER_MAX_HEIGHT = 240;

function Composer(props: { /** A permission card that waits: the box becomes it, and is the message box again once it is answered. */ card?: CardRow; dock: React.RefObject<HTMLDivElement | null>; /** Counts the messages on their way out of the text field. */ leaving: React.RefObject<number>; /** The question that waits: what is written now is its answer. */ asking?: QuestionState; /** On a file's page: smaller, at its foot. */ small?: boolean; /** A thread is open: the message what is written now answers. */ answers?: string; onAnswered?: () => void; about?: ShownFile; brought?: readonly Attached[]; onBrought?: () => void; compact?: boolean; bot: BotRow; waitsOnCard: boolean; talk?: MossView["talk"]; /** Opens Settings at who writes down what is said. */ onVoiceSettings?: () => void; onListening?: (listening: boolean) => void }) {
  const [text, setText] = useState("");
  const typed = useRef(false);
  const draftBot = useRef(props.bot.id);
  const field = useRef<HTMLTextAreaElement>(null);
  /** How high the box stands: what a card in it grows from, and what the box goes back from. */
  const boxHigh = useRef(46), asked = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const box = props.dock.current?.querySelector<HTMLElement>(".composer__box"), was = asked.current;
    asked.current = props.card?.id;
    if (!box) return;
    if (was !== undefined && props.card === undefined) {
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) box.animate([{ height: `${boxHigh.current}px` }, { height: `${box.offsetHeight}px` }], { duration: 350, easing: "cubic-bezier(0.2, 0, 0, 1)" });
      field.current?.focus({ preventScroll: true });
    }
    const watch = new ResizeObserver(() => { boxHigh.current = box.offsetHeight; });
    watch.observe(box);
    return () => watch.disconnect();
  }, [props.card?.id]);
  // The draft is kept per bot in main (the same store the menu-bar panel uses): it outlives a reload of this
  // window's document, and switching bots puts that bot's own draft in the box, never another's words.
  useEffect(() => {
    if (draftBot.current !== props.bot.id) {
      draftBot.current = props.bot.id;
      typed.current = false;
      setText("");
    }
    let live = true;
    void bridge().menuDraft?.(props.bot.id).then(value => { if (live && !typed.current && draftBot.current === props.bot.id) setText(value); });
    return () => { live = false; };
  }, [props.bot.id]);
  const edit = (value: string) => {
    typed.current = true;
    setText(value);
    bridge().menuAction?.({ bot: props.bot.id, draft: value });
  };
  // What he said and MOSS couldn't send goes into the box, once.
  const said = props.talk?.ready === true && props.talk.said?.bot === props.bot.id ? props.talk.said : undefined;
  const taken = useRef(0);
  useEffect(() => {
    if (said?.words === undefined || taken.current === said.n) return;
    taken.current = said.n;
    edit(text.trim() === "" ? said.words : `${text.trimEnd()} ${said.words}`);
  }, [said?.n]);
  // Grow with the text, up to COMPOSER_MAX_HEIGHT, then scroll inside the box.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT)}px`;
  }, [text, props.small, props.card?.id]);
  const [images, setImages] = useState<Attached[]>([]);
  const [files, setFiles] = useState<Attached[]>([]);
  const [why, setWhy] = useState<string | undefined>(undefined);
  const [holding, setHolding] = useState(false);
  /** The dimmed microphone was pressed: why it is dimmed stands above the box. */
  const [dimmed, setDimmed] = useState(false);
  const listening = text.trim().length > 0 || holding || (props.talk?.ready === true && props.talk.speaking === true);
  const onListening = props.onListening;
  useEffect(() => {
    onListening?.(listening);
  }, [listening, onListening]);
  useEffect(() => () => onListening?.(false), [props.bot.id, onListening]);
  // A turn is running, or waits on a card of this conversation: the person may stop it from here (a new message would only fold in
  // behind the tool call it waits on). An open question waits for no turn, so "asking" alone (a question left open while the bot is idle)
  // is no turn to stop.
  const turnLive = turnLiveOf(props.bot, props.waitsOnCard);
  const stop = async (): Promise<void> => {
    const r = await bridge().stop(props.bot.id);
    setWhy(r.ok ? undefined : r.why);
  };
  const send = async (): Promise<void> => {
    const t = text.trim();
    if (t === "" && images.length === 0 && files.length === 0) return;
    // A refusal (the press check's, the engine's) keeps the words and the pictures here and says why; a call that fails outright says
    // so the same way, and pressing Send again is a new press.
    props.leaving.current++;
    // The first message written on a file's page takes the file along, so the bot knows which one is meant.
    const about = props.about !== undefined && told.current !== props.about.name && ![...images, ...files].some((a) => a.name === props.about!.name) ? props.about : undefined;
    const plain = images.length === 0 && files.length === 0 && about === undefined && props.answers === undefined;
    const r = await (props.asking !== undefined && plain ? bridge().answer(props.bot.id, props.asking.callId, answersWith(props.asking, t)) : bridge().send(props.bot.id, t, images.map((i) => i.id), files.map((f) => f.id), ...((props.answers !== undefined ? [about, props.answers] : about !== undefined ? [about] : []) as [ShownFile?, string?])))
      .catch((): { ok: false; why: string } => ({ ok: false, why: "MOSS couldn't send just now. Your message is still here: press Send again." }));
    if (r.ok) { props.onAnswered?.(); told.current = props.about?.name; setText(""); setImages([]); setFiles([]); setWhy(undefined); bridge().menuAction?.({ bot: props.bot.id, draft: "" }); } else { props.leaving.current--; setWhy(r.why); }
  };
  // What the window keeps (names and ids): a message carries at most 8 pictures and 10 files. What won't fit is let go of in main
  // and said, never silently cut. A chip's x, and this composer going away (another bot shown), tell main to drop the id.
  const held = useRef({ images, files });
  held.current = { images, files };
  useEffect(() => () => {
    const ids = [...held.current.images, ...held.current.files].map((x) => x.id);
    if (ids.length > 0) bridge().releaseAttachments(ids);
    setImages([]); setFiles([]);
  }, [props.bot.id]);
  const told = useRef<string | undefined>(undefined);
  useEffect(() => { told.current = undefined; }, [props.about?.name, props.bot.id]);
  const drop = (id: string): void => bridge().releaseAttachments([id]);
  const take = (got: Attached[]): void => {
    if (got.length === 0) return;
    const now = held.current;
    const pics = got.filter((g) => g.kind === "image");
    const docs = got.filter((g) => g.kind === "file");
    const keepPics = pics.slice(0, Math.max(0, 8 - now.images.length));
    const keepDocs = docs.slice(0, Math.max(0, 10 - now.files.length));
    const extra = [...pics.slice(keepPics.length), ...docs.slice(keepDocs.length)];
    if (extra.length > 0) bridge().releaseAttachments(extra.map((x) => x.id));
    setImages((was) => [...was, ...keepPics]);
    setFiles((was) => [...was, ...keepDocs]);
    const said: string[] = [];
    if (docs.length > keepDocs.length) said.push(`A message can carry at most 10 files: ${docs.length - keepDocs.length} not attached.`);
    if (pics.length > keepPics.length) said.push(`A message can carry at most 8 pictures: ${pics.length - keepPics.length} not attached.`);
    for (const g of got) if (g.note !== undefined) said.push(g.note);
    setWhy(said.length > 0 ? said.join(" ") : undefined);
  };
  const { brought, onBrought } = props;
  useEffect(() => {
    if (brought === undefined) return;
    onBrought?.();
    take([...brought]);
    field.current?.focus({ preventScroll: true });
  }, [brought]);
  const attach = async (): Promise<void> => take(await bridge().pickAttachments());
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    // Escape stops a running turn (MOSS Code's rule); otherwise it does nothing here.
    if (e.key === "Escape" && turnLive && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      void stop();
      return;
    }
    // Cmd+Enter (Ctrl elsewhere) starts a new line where the cursor stands; put in as typing, so it can be undone.
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      document.execCommand("insertText", false, "\n");
      return;
    }
    // Enter sends; Shift+Enter and Alt+Enter start a new line; an input method's Enter picks a candidate.
    if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      void send();
    }
  };
  const release = (): void => {
    if (!holding) return;
    setHolding(false);
    bridge().talk("up", props.bot.id);
  };
  // Something dropped on the composer: the preload reads each file's path, main keeps it (the window holds names only), and the
  // engine carries the file to the bot (a picture goes as a picture). A refusal is the engine's own sentence, shown as it is.
  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    // One of the window's own files is taken by the window, which knows whose it is (drags.ts).
    if (e.dataTransfer.types.includes(FILE)) return;
    e.preventDefault();
    e.stopPropagation();
    const dropped = [...e.dataTransfer.files];
    if (dropped.length === 0) return;
    void bridge().dropAttachments(dropped).then(take);
  };
  return (
    <div ref={props.dock} className="composer" data-composer data-answers={props.answers} data-small={props.small || undefined} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      {why !== undefined ? <p className="composer__why" role="status">{why}</p> : null}
      {why === undefined && said !== undefined ? (
        <p className="composer__why" role="status">
          {said.why}
          {said.settings === "microphone" ? <>{" "}<button type="button" className="composer__why-open" onClick={() => void bridge().openMicrophoneSettings?.()}>{navigator.platform.startsWith("Mac") ? "Open System Settings" : "Open Windows Settings"}</button></> : null}
          {said.settings === "voice" && props.onVoiceSettings !== undefined ? <>{" "}<button type="button" className="composer__why-open" onClick={props.onVoiceSettings}>Open Settings</button></> : null}
        </p>
      ) : why === undefined && dimmed && props.talk?.ready === false ? <p className="composer__why" role="status">{props.talk.why}</p> : null}
      {props.compact && (images.length > 0 || files.length > 0) ? (
        <div className="composer__files">
          {images.map((i) => (
            <span key={i.id} className="file-chip">
              {i.name}
              <button type="button" aria-label={`Remove ${i.name}`} onClick={() => { drop(i.id); setImages((now) => now.filter((x) => x.id !== i.id)); }}><MossIcon name="close" size={12} /></button>
            </span>
          ))}
          {files.map((f) => (
            <span key={f.id} className="file-chip" data-attached-file>
              {f.name}
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => { drop(f.id); setFiles((now) => now.filter((x) => x.id !== f.id)); }}><MossIcon name="close" size={12} /></button>
            </span>
          ))}
        </div>
      ) : null}
      <UltraThinMaterial surface="composer" className="composer__box" {...(props.card !== undefined ? { "data-asking": "" } : {})}>
        {props.card !== undefined ? <CardFrame key={props.card.id} card={props.card} boxed height={Math.max(14, boxHigh.current - 32)} room={Math.round((Number(document.documentElement.dataset.room) || window.innerHeight) * 0.62)} /> : <>
        {!props.compact && (images.length > 0 || files.length > 0) ? (
          <div className="staged" role="list" aria-label="Attached">
            {images.map((i) => <Staged key={i.id} item={i} onRemove={() => { drop(i.id); setImages((now) => now.filter((x) => x.id !== i.id)); }} />)}
            {files.map((f) => <Staged key={f.id} item={f} onRemove={() => { drop(f.id); setFiles((now) => now.filter((x) => x.id !== f.id)); }} />)}
          </div>
        ) : null}
        <button type="button" className="icon-button" aria-label="Attach files" title="Attach files" onClick={() => void attach()}>
          <MossIcon name="plus" size={props.compact ? 17 : 24} />
        </button>
        {/* While the box is empty and has the keyboard, its hint says how a new line is made. */}
        {props.compact || text !== "" ? null : <span className="composer__line" aria-hidden="true">{MAC ? "⌘" : "Ctrl"}<ReturnSign size={18} />for new line</span>}
        <textarea ref={field} autoFocus={props.compact} rows={1} placeholder={props.answers !== undefined ? "Reply" : `Message ${props.bot.name}`} value={text} onChange={(e) => edit(e.target.value)} onKeyDown={onKey} onPaste={(e) => {
          // Files pasted into the box attach like dropped ones; text pasted with them still lands in the field.
          const pasted = [...(e.clipboardData?.files ?? [])];
          if (pasted.length === 0) return;
          const data = e.clipboardData;
          const pastedText = typeof data?.getData === "function" ? data.getData("text/plain") : "";
          if (pastedText.length === 0) e.preventDefault();
          void bridge().dropAttachments(pasted).then(take);
        }} aria-label={`Message ${props.bot.name}`} />
        {/* One of the two: with something to send it is Send, and Escape still stops. */}
        {turnLive && (props.compact || (text.trim() === "" && images.length === 0 && files.length === 0)) ? (
          <button type="button" className="icon-button stop" aria-label="Stop" title={`Stop ${props.bot.name}'s turn`} data-stop onClick={() => void stop()}>
            <MossIcon name="stop" size={props.compact ? 17 : 21} selected />{props.compact ? null : <KeyCap>esc</KeyCap>}
          </button>
        ) : null}
        {/* One round black button at the right: the mic while there is nothing to send, Send once there is (a held mic stays). */}
        {(props.compact || (text.trim() === "" && images.length === 0 && files.length === 0) || holding) && (
        <button
          type="button" className={`icon-button mic${holding ? " is-on" : ""}`} aria-label="Hold to talk" aria-pressed={holding}
          // Without a voice plugin's talk command the button stays, dimmed, and a press says why (voice.ts talkCommandOf).
          title={props.talk?.ready === false ? props.talk.why : "Hold to talk (Ctrl+Shift+Space)"} data-talk={props.talk?.ready === false ? "none" : "ready"}
          onClick={() => { if (props.talk?.ready === false) setDimmed((d) => !d); }}
          onPointerDown={() => { if (props.talk?.ready === false) return; setHolding(true); bridge().talk("down", props.bot.id); }} onPointerUp={release} onPointerLeave={release}
        >
          <MossIcon name="microphone" size={props.compact ? 17 : 24} />
        </button>
        )}
        {(props.compact || (!holding && (text.trim() !== "" || images.length > 0 || files.length > 0))) && (
        <button type="button" disabled={holding || (!text.trim() && !images.length && !files.length)} className="send" aria-label="Send" onClick={() => void send()}>
          {/* Return sends, and the button wears its sign. */}
          {props.compact ? <MossIcon name="arrow-up" size={16} /> : <ReturnSign size={22} />}
        </button>
        )}
        </>}
      </UltraThinMaterial>
    </div>
  );
}
