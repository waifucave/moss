import { stepWords, toldWords, turnFailureText, windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import { windowText } from "../window-text";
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
import { createContext, Component, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { BesideEditor } from "../editor/layout";
import { oneFailureLine, standingCards } from "./failureLine";
import { CodeBlock, OWN } from "./CodeBlock";
import { MarkdownText } from "../../../../../plugins/moss/plugins/conversation/client/Markdown";
import { PlainReply, ReplyBoundary } from "../../../../../plugins/moss/plugins/conversation/client/ReplyBoundary";
import { Link } from "../../../../../plugins/moss/plugins/conversation/client/Link";
import { BasicReply, RepeatedSessions, repeatedSessions } from "./BasicReply";
import { BotReplyFiles } from "./BotReplyFiles";
import { TranscriptLanguage } from "./language";
import { photoBlocks, withPhotoRows, type InRows } from "./photoRows";
import { MessageMenu, piecesOf, Reactions, useHeld } from "./MessageMenu";
import { McpPage, PageGrew } from "./McpPage";
import { ThreadMotion } from "./threadMotion";
import { answeredIn, beginsWith, bubbleLine, inALine, isKept, rootOf, threadOf, wholeThread } from "./threads";
import { draws, rowBlocks, type RowBlock } from "./rowBlocks";
import { knownSite, knownSites } from "./knownSites";
import { plainParagraph, replyPieces } from "./replyPieces";
import { followCorners } from "./corners";
import { followTables, wholeTable } from "./replyTables";
import { openUIFence } from "../../../../../plugins/moss/plugins/conversation/client/openui/Block";
import { AccentContext } from "../../../../../plugins/moss/plugins/conversation/client/openui/block-context";
import { faceAccent, type ReplyAccent } from "../../../../../plugins/moss/plugins/conversation/client/openui/palette";
import { KeyCap, ReturnSign } from "../ReturnSign";
import { fileSign } from "../fileSign";
import { dragOf, FILE, FilePreview, FilesOf } from "../drags";
import { bubbleFill } from "./bubble";
import { calm, JumpToEnd } from "./JumpToEnd";
import { conversationChrome, ConversationEdge, MossIcon, UltraThinMaterial, useConversationDock } from "@waifucave/moss-plugin-sdk/ui";
import { makeBot } from "@waifucave/moss-plugin-sdk/ui/faces";
import { DeliveryMark } from "../../../../../plugins/moss/plugins/conversation/client/messages/DeliveryMark";
import { answersWith, BotQuestionCard, optionsIn } from "./BotQuestionCard";
import { useCardHold } from "../../../../../plugins/moss/plugins/conversation/client/card-hold";
import { faceMotion, STEADY_FPS } from "../faces/Face";
import { BotIcon } from "../faces/BotIcon";
import { BotHead } from "./BotHead";
import { bridge, dividerTime, receiveFiles, workPort } from "../bridge";
import { MAC } from "../keys";
import { PairDevice } from "../settings/PairDevice";
import { CardFrame, roomForCard } from "../cards/CardFrame";
import type { SecretPrompt } from "@waifucave/moss-protocol";
import { SavedSecret, SecretEntry } from "./SecretEntry";
import type { Attached, Attachment, ShownFile, BotRow, CardRow, HeldBubble, Message, QuestionState, MossView } from "../../shared/view";
import { MESSAGE_MAX, MOOD_WORDS } from "../../shared/view";
import { statusPhrase } from "@waifucave/moss-protocol/status-line";
import { USER_SEND_PICTURES_MAX } from "@waifucave/moss-protocol/raster-picture";
import { lineChanged, play, shoot, type Shot } from "./motion";
import { ThinkingLine } from "./thinkingLine";
import { ScreenInBubble } from "../../../../../plugins/moss/plugins/screen-view/client/work/ComputerCard";
import { useWork, useWorkPicture, workWords, type Work, type WorkPicture } from "../../../../../plugins/moss/plugins/screen-view/client/work/work";
import { BubblePace } from "./bubblePace";
import { CHANGE, shine } from "./writtenStep";

/** What stays where it is while someone is at it: an open question, and a card that waits for them. */
const spoken = (phrase: string | undefined): string | undefined => (phrase === undefined ? undefined : stepWords(phrase));
const HELD = '[data-question-state="pending"], [data-card]';
/** How close to the top (in pixels) a scroll starts reading the page before. */
const OLDER_AT = 600;
/** A stretch of messages begins with its time after this long a pause, as on the iPhone and the iPad. */
const PAUSE = 30 * 60_000;
/** This far from the end the button to it shows. */
const JUMP_AT = 24;

/** A message as this window shows it. `key`: the row it keeps when the answer takes the place of its first bubbles; `live`: it came
 *  while the person was here, so it moves in (motion.ts), and only then; `sent`: out of this window's text field. */
type Shown = InRows & { key?: string; live?: boolean; sent?: boolean; /** The message it answers, in a line, over its first bubble. */ quotes?: string };
/** What only the bot is told (an agent's end or message, another bot's, session's or plugin's words) isn't in its chat; a started agent is there as its session's card. */
const isShown = (m: Message): boolean => m.from !== "report";

/** A page of the conversation, and the ones before it as long as none holds a bubble: a turn that works long writes hundreds of events that are
 *  none, and the page is so many events. To the start at last; `undefined` once nobody wants it any more. */
async function onToABubble<P extends { messages: Message[]; hasMore: boolean; before?: number | undefined }>(bot: string, page: P, wanted: () => boolean): Promise<P | undefined> {
  let got = page;
  while (!got.messages.some(isShown) && got.hasMore && got.before !== undefined) {
    const older = await bridge().conversation(bot, got.before);
    if (!wanted()) return undefined;
    if ("waiting" in older) break;
    const further = older.before !== undefined && older.before < got.before;
    got = { ...got, messages: [...older.messages, ...got.messages], hasMore: older.hasMore && further, before: older.before };
  }
  return got;
}

/** Takes what the page looks like right before it changes. */
class Before extends Component<{ take: () => void; children: ReactNode }> {
  override getSnapshotBeforeUpdate(): null { this.props.take(); return null; }
  override componentDidUpdate(): void { /* the snapshot is the point */ }
  override render(): ReactNode { return this.props.children; }
}

// Keep full blur only where there is transcript content behind the glass.
// CSS changes only at an edge, without scheduling a React render per scroll.
function updateGlass(el: HTMLDivElement) {
  // The empty frame between bots isn't a short conversation. Keep the current
  // edges until the new page has something to lay out, or answers empty.
  if (el.hasAttribute("data-reading-page") && el.hasAttribute("data-at-end")) return;
  el.toggleAttribute("data-at-start", el.scrollTop <= 0);
  el.toggleAttribute("data-at-end", el.scrollHeight - el.clientHeight - el.scrollTop <= 1);
}

export function Conversation(props: { /** Counts the changes of settings: what stands at the top reads the bot's character again. */ settingsRev?: number; /** Opens the bot's screen beside the chat: a press on the card that shows it. */ onScreen?: () => void; /** While the window is small: where the message box puts its Stop, for the button at the window's top. */ secret?: SecretPrompt; smallStop?: { current: (() => void) | undefined }; /** Opens the page with the bot's look and its name. */ onCustomize?: () => void; /** What stands at the top right: the bell. */ corner?: ReactNode; /** A file is in front of it (its tab): only its message box shows, small. */ away?: boolean; /** That file. */ about?: ShownFile; /** Files dropped for this bot, on their way into the message box. */ brought?: { items: readonly Attached[]; why?: string }; onBrought?: () => void; pairing?: MossView["pairing"]; onFiles?: (value: { bot: string; files: NonNullable<Message["files"]> }) => void; /** The model MOSS runs itself, when it answers for want of a provider. */ localModel?: string; /** Why it doesn't answer yet: its files are still to come. */ localNotHere?: string; onNeedModel?: () => void; /** A message to stand at, found by the search; a new object asks again. */ seek?: { message: string }; compact?: boolean; bot: BotRow; cards: CardRow[]; strip?: ReactNode; panelOpen: boolean; onPanel: () => void; talk?: MossView["talk"]; /** Opens the bot's own settings (its panel). */ onSettings?: () => void; /** Opens Settings at who writes down what is said. */ onVoiceSettings?: () => void; /** Called when the person starts or stops typing or speaking to this bot. */ onListening?: (listening: boolean) => void }) {
  const beside = useContext(BesideEditor);
  const away = props.away && !beside;
  const [pageBot, setPageBot] = useState(props.bot.id);
  const [pageMessages, setMessages] = useState<Shown[]>([]);
  const [pageState, setState] = useState<"loading" | "ready" | "waiting">("loading");
  const [olderState, setOlder] = useState<"idle" | "loading" | "start">("idle");
  // The composer stays mounted when the person switches bots. The old page's
  // rows must never be rendered again with the new bot's name and callbacks.
  const switching = pageBot !== props.bot.id;
  const messages = switching ? [] : pageMessages;
  const state = switching ? "loading" : pageState;
  const older = switching ? "idle" : olderState;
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
  /** Such a change is on its way: its place is taken right before it is drawn (`take`), so a scroll made until then isn't undone by it. */
  const keeps = useRef(false);
  /** A question or a card someone is at stays where it is (card-hold.ts); the end is followed again once they left or answered it. */
  const hold = useCardHold(scroller, HELD, () => followEnd());
  const followEnd = useCallback(() => {
    const el = scroller.current;
    if (el && hold.keep()) lastTop.current = el.scrollTop;
    else if (el && following.current) {
      el.scrollTop = el.scrollHeight;
      lastTop.current = el.scrollTop;
    }
    if (el) { updateGlass(el); look.current(el); }
  }, []);
  /** A connector’s page got its height, or a line stands in its place: the end is followed, and over somebody who reads further down their place stays. */
  const pageGrew = useCallback((place: HTMLElement, by: number) => {
    const el = scroller.current;
    if (el !== null && !following.current && place.getBoundingClientRect().bottom - by <= el.getBoundingClientRect().top) { el.scrollTop += by; lastTop.current = el.scrollTop; }
    else followEnd();
  }, [followEnd]);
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
    if (keeps.current && el !== null) anchor.current = { height: el.scrollHeight, top: el.scrollTop };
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
      .catch((): { ok: false; why: string } => ({ ok: false, why: windowText("moss.bots.dynamic.unsent") }))
      .then((r) => {
        setPressWhy(r.ok ? undefined : r.why);
        if (r.ok) { clearTimeout(pressTimer.current); pressTimer.current = setTimeout(() => { pressing.current = false; }, 3_000); } else pressing.current = false;
      });
  }, [id]);
  useEffect(() => bridge().onConversationReset?.((bot) => { if (bot === id) setRereads((n) => n + 1); }), [id]);
  const readFor = useRef<{ id: string; rereads: number } | undefined>(undefined);
  // Start the read and follow the live replies in the same commit, before paint.
  useLayoutEffect(() => {
    let live = true;
    // Read again (the same bot, its log set back): what is shown stays until the new read replaces it whole, so nothing
    // leaves the person's view meanwhile.
    const again = readFor.current?.id === id && readFor.current.rereads !== rereads;
    // The old transcript stays on screen during a reset. Keep only changes heard
    // during the new read when replacing that transcript, including removals.
    let arrivals: Map<string, Message> | undefined = again ? new Map() : undefined;
    readFor.current = { id, rereads };
    const gen = more.current.gen + 1;
    more.current = { hasMore: false, loading: false, gen };
    anchor.current = undefined;
    if (!again) {
      setPageBot(id);
      setState("loading");
      setOlder("idle");
      setMessages(was => was.length ? [] : was);
      setPressWhy(undefined);
    }
    // The bot record can arrive before its conversation is served. Keep the
    // subscription live while waiting for the first page, even across a reconnect.
    let wake: ReturnType<typeof setTimeout> | undefined;
    let delay = 250;
    const readPage = async () => {
      // The menu composer needs the pending question, but must not take the main window's live subscription.
      const newest = await bridge().conversation(id, props.compact ? Number.MAX_SAFE_INTEGER : undefined);
      if (!live) return;
      const page = "waiting" in newest ? newest : await onToABubble(id, newest, () => live);
      if (page === undefined) return;
      if ("waiting" in page) {
        setState("waiting");
        wake = setTimeout(readPage, delay);
        delay = Math.min(delay * 2, 10_000);
        return;
      }
      more.current = { ...(page.before !== undefined ? { before: page.before } : {}), hasMore: page.hasMore && page.before !== undefined, loading: false, gen };
      setOlder(more.current.hasMore ? "idle" : "start");
      const got = page.messages.filter(isShown);
      const heard = arrivals;
      arrivals = undefined;
      setMessages((now) => {
        if (!heard) return merge(got, now);
        const fresh = new Map(now.filter(m => heard.has(m.id)).map(m => [m.id, m]));
        const page = got.filter(m => !heard.get(m.id)?.gone).map(m => {
          const current = fresh.get(m.id);
          fresh.delete(m.id);
          return current ?? m;
        });
        return [...page, ...fresh.values()];
      });
      setState("ready");
      settled.current = performance.now() + 400;
    };
    settled.current = Infinity;
    void readPage();
    const take = (m: Message): void => {
      arrivals?.set(m.id, m);
      if (!known.current.has(m.id)) {
        if (m.from === "user") {
          // The person reading further up is taken to the end; nothing makes room on that way.
          if (!following.current) shot.current = undefined; else moved.current = true;
          following.current = true;
        }
      }
      if (m.from === "bot" && !following.current) setUnseen(true);
      if (m.from === "bot" && m.stood !== true) { moved.current = true; think.current((line, now) => line.said(now)); }
      // A failed turn's note takes the thinking bubble's place in the same drawing. With the bubble still under it for a moment, the
      // note would slide down once the bubble goes, and a press on its Try again would land where the button had just been.
      else if (m.failed === true) think.current((line, now) => line.said(now));
      const sent = m.from === "user" && leaving.current > 0;
      if (sent) { leaving.current--; hold.drop(); }
      // A question comes again with the same id when it is answered (here or elsewhere), runs out or is withdrawn, and a message when a
      // turn takes it or it is dropped (its Queued or Not delivered mark changes): it changes in place.
      setMessages((now) => {
        // The bubbles of an answer being written, and the answer they begin: one message, whose bubbles stay as they stand.
        const written = m.coming === true || m.came === true ? now.findIndex((x) => x.coming === true) : -1;
        if (written >= 0) return now.map((x, i) => i === written ? { ...m, key: x.key ?? x.id, live: x.live } : x);
        if (m.gone === true) return now.filter((x) => x.id !== m.id);
        const old = now.find((x) => x.id === m.id);
        if (old === undefined) return [...now, (m.from === "bot" || m.from === "user") && m.stood !== true ? { ...m, live: true, ...(sent ? { sent } : {}) } : m];
        // (Corrected, reacted to and taken back as well: the row stays the one it is.)
        // A preview can arrive by itself, after the words and delivery mark. Replace the row's data
        // without serializing image bytes or replaying its entrance animation.
        return now.map((x) => x.id === m.id ? { ...m, key: x.key, live: x.live, sent: x.sent } : x);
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
      // (One that changed is no new bubble: it waits for none.)
      const text = m.from === "bot" && m.stood !== true && m.edited !== true && m.gone !== true && (m.coming === true || !known.current.has(m.id)) ? m.text.trim() : "", more = text !== said;
      pace.come(m, text === "" || !more ? 0 : Math.max(1, text.startsWith(said) ? text.length - said.length : text.length), performance.now());
      if (text !== "") said = text;
      if (m.from === "user" || !following.current || document.visibilityState === "hidden") showAll.current(); else look();
    });
    bridge().markRead(id);
    return () => { live = false; clearTimeout(wake); clearTimeout(next); showAll.current = () => undefined; off(); };
  }, [id, rereads, props.compact]);
  /** Said when a change above the reader is asked for; `stayInPlace` puts the scroll right once it is drawn. */
  const keepPlace = (): void => { keeps.current = true; };
  /** The message that was under the eye stays there (the browser's own anchoring is off here: the end is followed by hand). False when there was no place to keep. */
  const stayInPlace = (): boolean => {
    const el = scroller.current, a = anchor.current;
    anchor.current = undefined;
    keeps.current = false;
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
    const page = await onToABubble(id, { messages: [], hasMore: true, before: m.before }, () => more.current.gen === gen);
    if (page === undefined || more.current.gen !== gen) return;
    const { hasMore, before } = page, got: Shown[] = page.messages.filter(isShown);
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
    // Beside a held card nothing but the reader scrolls: down is theirs as well.
    else if (el.scrollTop < lastTop.current || (el.scrollTop !== lastTop.current && hold.holds())) { following.current = false; showAll.current(); }
    hold.scrolled();
    lastTop.current = el.scrollTop;
    if (el.scrollTop < OLDER_AT) void loadOlder();
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!stayInPlace()) followEnd();
    // A first page too short to scroll can't be scrolled up: the next one is read at once.
    if (more.current.hasMore && el !== null && el.clientHeight > 0 && el.scrollHeight <= el.clientHeight + OLDER_AT) void loadOlder();
  }, [messages, state, followEnd]);
  // The line above the messages comes, goes or changes with no message beside it.
  useLayoutEffect(() => { stayInPlace(); }, [older]);
  useLayoutEffect(followEnd, [props.cards.length, followEnd]);
  // A message the search found: older pages are read until it is here, then it stands under the bot's name.
  const sought = useRef<unknown>(undefined);
  useLayoutEffect(() => {
    const seek = props.seek, el = scroller.current;
    // Find only in the page belonging to the selected bot.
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
    // Only a message the conversation did not hold yet is a reply (a replayed one is not). The note of a failed turn ends it as well.
    return bridge().onMessage((b, m) => { if (b === id && (m.from === "bot" || m.failed === true) && m.coming !== true && !known.current.has(m.id)) setReplied(runKeyRef.current); });
  }, [id]);
  // A reply hides the line only for the state it came in: once the feed moves on, the next turn shows its line again.
  useEffect(() => { if (replied !== undefined && replied !== runKey) setReplied(undefined); }, [runKey, replied]);
  // The engine says the step in words (`null`: the bot answered). None heard yet, or an older engine: the tool's own words.
  const newest = bot.mood === "asking" ? (replied === runKey ? undefined : MOOD_WORDS.asking)
    : replied === runKey || bot.step === null || (bot.mood !== "thinking" && bot.mood !== "working") ? undefined
      : bot.step ?? spoken(statusPhrase({ state: bot.mood, ...(bot.tool !== undefined ? { tool: bot.tool } : {}) }));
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
  const all = withReplies(withAnswers(withPhotoRows(oneFailureLine(messages))));
  const [thread, setThread] = useState<string>();
  // The message that is being answered: the held one, else the open thread's last.
  const [answering, setAnswering] = useState<{ id: string; on?: HeldBubble }>();
  useEffect(() => { setThread(undefined); setAnswering(undefined); }, [id]);
  const right = useHeld();
  // The person's reactions as the messages have them, and over them what was pressed and isn't in its message yet.
  const [asked, setAsked] = useState<Readonly<Record<string, string | null>>>({});
  const [whole, setWhole] = useState<{ of: string; messages: readonly Shown[]; before?: number; reading?: boolean; failed?: boolean }>();
  // Thread history can be much older than the main process's last 1,000 rows.
  // Keep the row ids for layout and use each message's permanent id for actions.
  const threadHistory = whole?.of === thread ? whole?.messages : undefined;
  const byRow = useMemo(() => new Map([...(threadHistory ?? []), ...messages].map(m => [m.id, m])), [messages, threadHistory]);
  const rowsById = useRef(byRow);
  rowsById.current = byRow;
  const permanent = useCallback((row: string) => rowsById.current.get(row)?.message ?? row, []);
  const stood = useMemo(() => Object.fromEntries([...byRow.values()].flatMap((m) => Object.entries(m.ownReactions ?? {}).map(([piece, emoji]) => [`${m.id}/${piece}`, emoji]))), [byRow]);
  useEffect(() => { setAsked((now) => { const left = Object.entries(now).filter(([key, emoji]) => (stood[key] ?? null) !== emoji); return left.length === Object.keys(now).length ? now : Object.fromEntries(left); }); }, [stood]);
  useEffect(() => { setAsked({}); }, [id]);
  // The same object while none changed: every bubble reads it, and a message that comes would have each of them drawn again.
  const reacted = useRef<Readonly<Record<string, string>>>({});
  const reactions = useMemo(() => {
    const now = Object.fromEntries(Object.entries({ ...stood, ...asked }).filter((e): e is [string, string] => e[1] !== null)), was = reacted.current;
    const same = Object.keys(now).length === Object.keys(was).length && Object.entries(now).every(([key, emoji]) => was[key] === emoji);
    return same ? was : (reacted.current = now);
  }, [stood, asked]);
  const react = useCallback((key: string, emoji: string | null, says?: string) => {
    const cut = key.lastIndexOf("/"), drop = (): void => setAsked(({ [key]: _gone, ...rest }) => rest);
    setAsked((now) => ({ ...now, [key]: emoji }));
    void bridge().react?.(id, permanent(key.slice(0, cut)), emoji, key.slice(cut + 1), says).then((r) => { setPressWhy(r.ok ? undefined : r.why); if (!r.ok) drop(); }, drop);
  }, [id]);
  /** Where a session the bot started isn't drawn a second time. */
  const repeated = useMemo(() => repeatedSessions(messages), [messages]);
  const own = useMemo(() => ({ all: reactions, remove: (key: string) => react(key, null) }), [reactions, react]);
  const [, redraw] = useReducer((n: number) => n + 1, 0), resizes = useCallback(() => { if (following.current) moved.current = true; redraw(); }, []);
  const [threadGoes, setThreadGoes] = useState(false), lift = useRef<{ id: string; by: number }>(undefined), heardBefore = useRef<Set<string>>(undefined);
  const openThread = useCallback((message: string) => { heardBefore.current = undefined; setThreadGoes(false); setThread(message); }, []);
  // What of it isn't loaded here is read from the environment.

  useEffect(() => {
    let live = true;
    setWhole(undefined);
    if (thread !== undefined) void bridge().replyThread?.(id, permanent(thread)).then((r) => {
      if (live && r !== undefined) setWhole({ of: thread, messages: r.messages.filter(isShown), before: r.more ? r.messages[1]?.seq : undefined });
    }, () => undefined);
    return () => { live = false; };
  }, [id, thread]);
  const loaded = thread === undefined || props.compact === true || away === true ? [] : threadOf(rootOf(thread, all), all);
  // session.thread returns the root and newest replies. Fill its gap from ordinary history on demand.
  const earlier = async () => {
    if (!whole || whole.reading || whole.before === undefined || whole.of !== thread) return;
    const before = whole.before, request = { ...whole, reading: true };
    setWhole(request);
    const page = await bridge().conversation(id, before).catch(() => undefined);
    setWhole(now => {
      if (now !== request) return now;
      if (!page || "waiting" in page) return { ...whole, failed: true };
      const root = whole.messages[0]!;
      const found = threadOf(root.id, page.messages.filter(isShown));
      const more = page.hasMore && page.before !== undefined && page.before < before && page.before > (root.seq ?? 0);
      return { of: whole.of, messages: wholeThread(whole.messages, found), before: more ? page.before : undefined };
    });
  };
  const inThread = loaded.length === 0 ? undefined : withPhotoRows(wholeThread(loaded, whole?.of === thread ? whole!.messages : []));
  const held = answering?.on === undefined ? undefined : { message: byRow.get(answering.id)?.message ?? "", piece: answering.on.piece };
  /** The environment keeps what answers what (an older one doesn't). */
  const inThreads = bridge().react !== undefined && messages.some(isKept);
  // A message of the bot's that isn't in the open thread closes it: the chat goes on.
  const inIt = inThread?.map((m) => m.id).join();
  useEffect(() => {
    if (inIt === undefined) { heardBefore.current = undefined; return; }
    const was = heardBefore.current, ids = new Set(inIt.split(","));
    heardBefore.current = new Set(all.map((m) => m.id));
    // Paging backwards adds old rows before the ones we already heard.
    const lastKnown = was === undefined ? -1 : all.findLastIndex(m => was.has(m.id));
    if (lastKnown >= 0 && all.slice(lastKnown + 1).some((m) => !ids.has(m.id) && m.coming !== true && (m.from === "bot" || m.from === "question"))) setThreadGoes(true);
  }, [all, inIt]);
  // The menu bar panel is a place to SEND from: the face, the name and the composer, no messages (the owner, 12-20).
  // An answer lights the menu bar dot; the panel's own button opens the conversation.
  const shown = props.compact ? [] : standingCards(all);
  const asking = messages.findLast((m) => m.from === "question" && m.question?.state === "pending")?.question;
  const turnLive = turnLiveOf(props.bot, props.cards.length > 0);
  // A card in this bot's reply wears the bot's face colour: the faces kit's own bot for its name and pinned traits (the
  // colour the face shows), including a custom pin.
  const face = props.bot.face;
  // The person's own bubbles wear the bot's colour, as on the iPhone and the iPad; a black bot's flip with the look.
  const appearance = useMemo(() => makeBot(props.bot.name, (face ?? {}) as Parameters<typeof makeBot>[1]), [props.bot.name, face?.shape, face?.color, face?.eyes, face?.temper, face?.seed]);
  const accent = faceAccent(appearance);
  const shows = props.compact !== true && props.onScreen !== undefined, worker = useMemo(() => (shows ? { bot: bot.id } : undefined), [shows, bot.id]);
  const workDoor = shows ? workPort() : undefined, work = useWork(workDoor, worker), still = useWorkPicture(workDoor, work);
  /** The computer it uses, for the thinking bubble to close round. The bubble stays while there is a picture, or somebody has control. */
  const screen = work !== undefined && props.onScreen !== undefined ? { work, picture: still, open: props.onScreen } : undefined;
  const stays = screen !== undefined && (still !== undefined || work!.taken !== undefined);
  // (It is as tall as its picture.)
  useLayoutEffect(followEnd, [stays, still && still.height / still.width, followEnd]);
  const pairing = props.compact ? undefined : props.pairing;
  // The host's comparison is the next stage of this turn, not an additional
  // request. Keep the same transcript slot and let CardFrame own every action.
  const comparison = pairing && !pairing.ended ? props.cards.find(card => card.own) : undefined;
  useLayoutEffect(followEnd, [pairing?.startedAt, pairing?.checking, pairing?.ended, comparison?.id, followEnd]);
  // Keep the pairing's result with the turn that requested it as later turns arrive.
  const pairAt = pairing ? shown.findIndex(m => m.from === "user" && m.at > (pairing.startedAt ?? Infinity)) : -1;
  useLayoutEffect(followEnd, [props.secret?.request, followEnd]);
  const blocks = useRef<readonly RowBlock<Shown>[]>([]);
  blocks.current = rowBlocks(shown, blocks.current, pairAt >= 0 ? pairAt : undefined);
  const timeline: ReactNode[] = blocks.current.map((block, i) => <Rows key={block.key} block={block} asker={props.bot.id} askerName={props.bot.name} live={turnLive && block.draws} accent={accent} onAction={pressSend} last={i === blocks.current.length - 1} />);
  if (pairing) {
    timeline.splice(pairAt < 0 ? timeline.length : blocks.current.findIndex((b) => b.at === pairAt), 0,
      <section key={`pair-${id}-${pairing.startedAt}`} data-chat-pair
        className={comparison ? "chat-pair" : "chat-pair cl-conv-question"}
        data-state={comparison ? "comparison" : pairing.ended ? "ended" : "pending"}
        style={{ "--pair-accent": appearance.color } as CSSProperties}>
        {comparison ? <CardFrame key={comparison.id} card={comparison} /> : <PairDevice pairing={pairing} chat />}
      </section>);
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
    <main className="conversation" hidden={away} style={props.compact ? undefined : { ...conversationChrome(), /* The bubbles and the message box share their edges, as on the iPad. */ "--cl-transcript-inset": "0px", ...(accent !== undefined && accent !== "ink" ? { "--user-bg": bubbleFill(accent) ?? appearance.color, "--user-text": "#FFFFFF" } : {}) } as CSSProperties} data-floating={props.compact ? undefined : ""} data-col="conversation" aria-label={windowText("moss.bots.named.conversationWith", { name: props.bot.name })} {...(props.compact ? {} : right.on)}>
      <TranscriptLanguage.Provider value={windowLanguage()}>
      <OwnReactions.Provider value={own}>
      <Resizes.Provider value={resizes}>
      {!props.compact && <UltraThinMaterial as="header" surface="bar" className="conversation__head">
        <div className="conversation__who">
          <BotHead bot={bot} rev={props.settingsRev ?? 0} />
          <button type="button" className="conversation__capsule" aria-label={windowText("moss.bots.named.customizeBot", { name: bot.name })} title={windowText("moss.bots.named.customizeBot", { name: bot.name })} onClick={props.onCustomize}>
            <h1>{bot.name}</h1><MossIcon name="chevron-right" size={14} />
          </button>
        </div>
        {props.corner !== undefined && <div className="conversation__actions">{props.corner}</div>}
      </UltraThinMaterial>}
      {props.strip}
      <div className="messages" inert={inThread !== undefined} data-moss-transcript={props.compact ? undefined : ""} role="log" aria-live="polite" ref={scroller} onScroll={onScroll} onLoadCapture={followEnd} data-older={older} data-count={messages.length} data-reading-page={state === "loading" && !messages.length && !props.cards.length || undefined} {...(quiet ? { style: { display: "none" }, "aria-hidden": true } : {})}>
        {older === "loading" ? <p className="messages__note" data-older-loading>{windowText("moss.bots.readingEarlierMessages")}</p> : null}
        {older === "start" && messages.length > 0 ? <p className="messages__note" data-conversation-start>{windowText("moss.bots.firstMessage", { name: props.bot.name })}</p> : null}
        {state === "waiting" ? <p role="status" className="messages__note">{windowText("moss.bots.waitingConversation", { name: props.bot.name })}</p> : null}
        {state === "ready" && props.onNeedModel && props.localModel !== undefined ? (messages.length === 0 ? <p className="messages__note" data-setup-local>
          {props.localModel} {windowText("moss.bots.onThisEnvironmentAnswersUntilYou")} <button className="text-button" type="button" onClick={props.onNeedModel}>{windowText("moss.bots.chooseAProvider")}</button>
        </p> : null) : state === "ready" && props.onNeedModel ? <p className="messages__note" data-setup-recovery>
          {windowText("moss.bots.iNeedAModelToReply")} <button className="text-button" type="button" onClick={props.onNeedModel}>{windowText("moss.bots.chooseAProviderOther")}</button>
          {props.localNotHere !== undefined ? <> <span data-setup-local-coming>{props.localNotHere}</span></> : null}
        </p> : state === "ready" && messages.length === 0 ? <p className="messages__note">{windowText("moss.bots.pages.hello", { name: props.bot.name })}</p> : null}
        <OpenThread.Provider value={inThreads ? openThread : undefined}><RepeatedSessions.Provider value={repeated}><PageGrew.Provider value={pageGrew}><Before take={take}>{timeline}</Before></PageGrew.Provider></RepeatedSessions.Provider></OpenThread.Provider>
        {props.secret !== undefined && !props.compact && !away ? <SecretEntry key={props.secret.request} prompt={props.secret} {...(accent !== undefined ? { accent } : {})} /> : null}
        {pressWhy !== undefined ? <p className="composer__why" role="status" data-press-said>{pressWhy}</p> : null}
        {props.compact ? props.cards.map(c => c === comparison ? null : <CardFrame key={c.id} card={c} />) : null}
        {/* The last thing in the chat. While the computer is used it stays and closes round the screen: what is said meanwhile comes in over it. */}
        {phrase !== undefined || stays ? props.compact ? <div role="status" className="menu-thinking" aria-label={phrase}><MossIcon name="more" size={22} /></div> : <StatusLine key={id} bot={bot} phrase={phrase} {...(screen !== undefined ? { screen } : {})} onGrow={followEnd} /> : null}
        <div />
      </div>
      {!props.compact && <><SoftEdge at="top" /><SoftEdge at="foot" /><ConversationEdge /></>}
      {/* As on the iPad and the iPhone (the owner, 2026-12-23; it was gone since 2026-12-20). */}
      {!props.compact && <JumpToEnd key={`jump-${id}`} shown={far && !quiet && state === "ready"} kind={phrase !== undefined ? "thinking" : unseen ? "answer" : "arrow"} onPress={toEnd} />}
      {away === true ? <Beside since={props.about?.name} messages={shown} asker={props.bot.id} askerName={props.bot.name} accent={accent} line={phrase !== undefined ? <StatusLine key={id} bot={bot} phrase={phrase} /> : null} /> : null}
      {inThread !== undefined ? <ThreadOver messages={inThread} {...(held !== undefined ? { held } : {})} asker={props.bot.id} askerName={props.bot.name} accent={accent} line={phrase !== undefined && inThread.at(-1)?.from === "user" ? <StatusLine key={id} bot={bot} phrase={phrase} /> : null} {...(lift.current !== undefined ? { lift: lift.current } : {})} leave={threadGoes}
        earlier={whole?.of === thread && whole?.before !== undefined ? <button type="button" className="text-button" disabled={whole.reading} onClick={() => void earlier()}>{whole.reading ? windowText("moss.bots.pages.loadingReplies") : whole.failed ? windowText("moss.bots.pages.repliesFailed") : windowText("moss.bots.pages.earlierReplies")}</button> : null}
        onClose={() => { lift.current = undefined; setThread(undefined); setAnswering(undefined); setThreadGoes(false); dock.current?.querySelector("textarea")?.focus({ preventScroll: true }); }} /> : null}
      {right.held !== undefined ? <MessageMenu key={right.held.key} held={right.held} bot={props.bot.id} kept={bridge().react !== undefined && byRow.get(right.held.message)?.message !== undefined} {...(reactions[right.held.key] !== undefined ? { chosen: reactions[right.held.key]! } : {})} onReact={(e) => react(right.held!.key, reactions[right.held!.key] === e ? null : e, right.held!.says)}
        onReply={(by) => { const { message, on } = right.held!; if (!inThread) { lift.current = { id: message, by }; openThread(message); } setAnswering({ id: message, ...(on !== undefined ? { on } : {}) }); requestAnimationFrame(() => dock.current?.querySelector("textarea")?.focus({ preventScroll: true })); }} onCopied={setPressWhy}
        onClose={right.let} /> : null}
      <Composer {...(props.smallStop !== undefined ? { smallStop: props.smallStop } : {})} {...(waitingCard !== undefined && !props.compact ? { card: waitingCard } : {})} small={away === true} {...(inThread !== undefined ? { answers: permanent(answering?.id ?? (inThread.findLast((m) => isKept(m) && m.takenBack !== true) ?? inThread.at(-1)!).id), ...(answering?.on !== undefined ? { on: answering.on } : {}), onAnswered: () => setAnswering(undefined) } : {})} {...(props.about !== undefined ? { about: props.about } : {})} {...(props.brought !== undefined ? { brought: props.brought } : {})} {...(props.onBrought !== undefined ? { onBrought: props.onBrought } : {})} dock={dock} leaving={leaving} {...(asking !== undefined ? { asking } : {})} compact={props.compact} bot={props.bot} waitsOnCard={props.cards.length > 0} {...(props.talk !== undefined ? { talk: props.talk } : {})} {...(props.onVoiceSettings !== undefined ? { onVoiceSettings: props.onVoiceSettings } : {})} {...(props.onListening !== undefined ? { onListening: props.onListening } : {})} />
      </Resizes.Provider>
      </OwnReactions.Provider>
      </TranscriptLanguage.Provider>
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
export const SoftEdge = ({ at }: { at: "top" | "foot" }) => <div className={`soft-edge soft-edge--${at}`} aria-hidden="true"><i /><i /></div>;

/** Older messages before the ones shown, each once (a message that came live while a page was read is not doubled). */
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
  return messages.map((m) => { const to = m.replyTo === undefined ? undefined : by.get(m.replyTo); const held = to?.takenBack === true || m.replyOn?.words === undefined ? undefined : bubbleLine(m.replyOn.words); const quotes = held ?? (to !== undefined ? inALine(to) : m.replied !== undefined ? beginsWith(m.replied) : undefined); return quotes === undefined ? m : sameAs(m, { ...m, quotes }); });
}
/** The person's own reactions, by piece (`<message>/<piece>`). */
const OwnReactions = createContext<{ all: Readonly<Record<string, string>>; remove: (key: string) => void }>({ all: {}, remove: () => {} });
/** Said with a change that makes something in the chat higher or lower: the bubbles go along as they do for a message. */
const Resizes = createContext<() => void>(() => undefined);
/** Opens the thread a message is in; none where the environment keeps no threads. */
const OpenThread = createContext<((message: string) => void) | undefined>(undefined);
/** The message a reply answers, small and grey over it, with an arrow to it. A press opens their thread. */
function ReplyLine({ of, children }: { of: string; children: string }) {
  const open = useContext(OpenThread);
  return <button type="button" className="said-quote" title={open === undefined ? undefined : windowText("moss.bots.showTheThread")} aria-label={(open === undefined ? windowText("moss.bots.named.reply", { text: children }) : windowText("moss.bots.named.openThread", { text: children }))} disabled={open === undefined} onClick={() => open?.(of)}><span>{children}</span></button>;
}

/** One thread over the conversation, its messages back to back over the message box, which answers in it. They come from where they stand in the
 *  chat and go back there (threadMotion.ts). A press beside them, Escape, or a message of the bot's outside the thread closes it. */
function ThreadOver({ messages, held, asker, askerName, accent, line, earlier, lift, leave, onClose }: { messages: readonly Shown[]; /** The bubble that is being answered. */ held?: { message: string; piece: string }; asker: string; askerName: string; accent: ReplyAccent | undefined; /** What the bot does now, under them. */ line: ReactNode; earlier: ReactNode; /** The held message, and how far it was moved. */ lift?: { id: string; by: number }; leave: boolean; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null), ground = useRef<HTMLDivElement>(null), motion = useRef<ThreadMotion>(undefined), done = useRef(onClose);
  done.current = onClose;
  const ids = messages.map((m) => m.id);
  /** Every bubble of a message, by its name, with the engine's id of the message. */
  const pieces = () => {
    const of = new Map(messages.map((m) => [m.id, m.message ?? ""]));
    return [...box.current!.querySelectorAll<HTMLElement>("[data-message]")].flatMap((row) => piecesOf(row).map(([name, piece]) => ({ message: of.get(row.dataset.message!) ?? "", name, piece, row })));
  };
  /** At its end; a bubble that is held to be answered stays in sight, however long its message is. */
  const rest = (): void => {
    const el = box.current!;
    el.scrollTop = el.scrollHeight;
    const on = held === undefined ? undefined : pieces().find((p) => p.message === held.message && p.name === held.piece)?.piece;
    if (on !== undefined) el.scrollTop -= Math.max(0, el.getBoundingClientRect().top + 24 - on.getBoundingClientRect().top);
  };
  useLayoutEffect(() => {
    const el = box.current!, chat = el.closest(".conversation")!.querySelector<HTMLElement>(":scope > .messages")!;
    rest();
    motion.current = new ThreadMotion(chat, el, ground.current!);
    motion.current.open(ids, lift);
    return () => motion.current?.end();
  }, []);
  const following = useRef(true);
  useLayoutEffect(() => { if (following.current || held) rest(); motion.current?.settle(ids); });
  // The bubble that is answered stands as it is, the others of its message pale. (Their words are laid out a moment after they are drawn.)
  useLayoutEffect(() => {
    const el = box.current!, answered = answeredIn(messages, held);
    const mark = (): void => {
      const all = pieces(), there = new Set(all.flatMap((p) => (answered.get(p.message)?.has(p.name) === true ? [p.message] : [])));
      for (const p of all) {
        const beside = there.has(p.message) && answered.get(p.message)?.has(p.name) !== true;
        // Its reaction goes with it.
        for (const e of [p.piece, p.row.querySelector(`[data-of="${p.name}"]`)]) e?.toggleAttribute("data-beside", beside);
      }
    };
    mark();
    const watch = new MutationObserver(mark);
    watch.observe(el, { childList: true, subtree: true });
    return () => watch.disconnect();
  });
  const close = useCallback(() => { box.current?.closest(".thread")?.setAttribute("data-closing", ""); motion.current?.close(() => done.current()); }, []);
  useEffect(() => { if (leave) close(); }, [leave, close]);
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent): void => { if (e.key === "Escape" && !e.isComposing && document.querySelector(".held") === null) { e.preventDefault(); e.stopPropagation(); close(); } };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [close]);
  return (
    <div className="thread" role="dialog" aria-label={windowText("moss.bots.thread")} onClick={(e) => { if (e.target instanceof Element && e.target.closest(".bubble, .bubble-gone, .ask, .attachment, .basic-reply, .held, button, a") === null) close(); }}>
      <div className="thread__ground" ref={ground} />
      <div className="messages thread__messages" ref={box} role="log" aria-label={windowText("moss.bots.pages.replies")} tabIndex={0} onScroll={e => {
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 12;
      }}>
        <div className="messages__block">
          <p className="messages__time">{dividerTime(messages[0]!.at)}</p>
          <PageGrew.Provider value={() => { if (following.current || held) rest(); }}>
            {messages.map((m, i) => <ThreadRow key={m.id} message={m} asker={asker} askerName={askerName} accent={accent} after={i === 0 ? earlier : null} />)}
          </PageGrew.Provider>
          {line}
        </div>
      </div>
    </div>
  );
}

const ThreadRow = memo(function ThreadRow({ message, asker, askerName, accent, after }: { message: Shown; asker: string; askerName: string; accent: ReplyAccent | undefined; after: ReactNode }) {
  const { quotes: _q, ...plain } = message;
  return <><Bubble m={plain} original={message} asker={asker} askerName={askerName} live={false} onAction={() => {}} accent={accent} />{after}</>;
});

/** What the person sent with a message: pictures as pictures, files as cards, over the words. One with a picture of it opens (its tab). */
function SentFiles({ files, reaction }: { files: readonly Attachment[]; /** The bot's, on a message without words. */ reaction?: ReactNode }) {
  const of = useContext(FilesOf), drag = (f: Attachment) => dragOf(of === undefined ? undefined : { ...f, bot: of });
  const open = useContext(FilePreview);
  return (
    <div className="sent-files" data-reaction={reaction !== undefined || undefined}>
      {files.map((f, i) => {
        const picture = f.kind === "image" && f.preview !== undefined;
        const inside = picture ? <img className="reply-files__img" src={f.preview} alt={f.name} draggable={false} /> : <span className="reply-files__img file-tile" aria-hidden="true">{fileSign(f.name, 40)}</span>;
        return (f.preview !== undefined || f.library !== undefined) && open !== undefined
          ? <button key={`${f.name}-${i}`} type="button" className="reply-files__picture" data-attachment={f.kind} title={f.name} aria-label={windowText("moss.bots.named.openNamed", { name: f.name })} {...drag(f)} onClick={() => open(f)}>{inside}</button>
          : <div key={`${f.name}-${i}`} className="reply-files__picture" data-attachment={f.kind} title={f.name} role="img" aria-label={f.name} {...drag(f)}>{inside}</div>;
      })}
      {reaction}
    </div>
  );
}

/** Something attached to the message that is being written: a small square each, a picture or a file's sign (its name on hover), and the cross that takes it out. A press shows it as a sent one is shown. */
function Staged({ item, onRemove }: { item: Attached; onRemove: () => void }) {
  const picture = item.kind === "image" && item.preview !== undefined, open = useContext(FilePreview);
  return (
    <span className="staged__item" role="listitem" data-kind={picture ? "picture" : "file"} title={item.name} {...(item.kind === "file" ? { "data-attached-file": "" } : {})}>
      <button type="button" className="staged__open" aria-label={windowText("moss.bots.named.showNamed", { name: item.name })} disabled={open === undefined} onClick={() => open?.({ name: item.name, kind: item.kind, ...(item.preview !== undefined ? { preview: item.preview } : {}) })}>
        {picture ? <img src={item.preview} alt="" draggable={false} /> : <span className="file-tile" aria-hidden="true">{fileSign(item.name, 26)}</span>}
      </button>
      <button type="button" className="staged__remove" aria-label={windowText("moss.bots.named.removeItem", { name: item.name })} title={windowText("moss.bots.remove")} onClick={onRemove}><MossIcon name="close" size={14} /></button>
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

const BotReaction = ({ name, emoji }: { name: string; emoji: string }) => <span className="reaction" role="img" aria-label={windowText("moss.bots.named.reacted", { name, emoji })}>{emoji}</span>;

function PlainBubble({ text }: { text: string }) {
  return <div className="bubble bubble--bot cl-conv-md" data-bubble="bot"><PlainReply text={text} /></div>;
}

/** One message; drawn again only when it or its neighbours' grouping changes, so a page put in above costs only its own. */
type BubbleProps = { m: Shown; original?: Shown; /** The time over it, when a stretch of messages begins here. */ begins?: string; /** A turn is running: a reply's controls wait. */ live: boolean; /** A press in a reply's interface: the person's next message. */ onAction: (text: string) => void; /** The bot whose conversation this is, for a question it asked. */ asker: string; /** The colour a card in a reply wears: the bot's own. */ accent?: ReplyAccent; askerName: string; /** The failed turn's note while it is the last thing: Try again. */ bot?: string };
const Bubble = memo(function Bubble(props: BubbleProps) {
  const { m } = props;
  if (m.from !== "bot" || m.takenBack) return <DrawBubble {...props} />;
  return <ReplyBoundary part="reply" text={m.text} owner={props.original ?? m} fallback={<div className="bubble-row bubble-row--bot" data-message={m.id}><PlainBubble text={m.text} /></div>}>
    <DrawBubble {...props} />
  </ReplyBoundary>;
});

function DrawBubble(props: BubbleProps) {
  useContext(TranscriptLanguage);
  const m = props.m, own = useContext(OwnReactions);
  // A `photos` block of its words holds all its pictures: they don't stand under it once more.
  const files = m.from === "bot" && m.files !== undefined && photoBlocks(m.text).length > 0 ? m.files.filter((f) => f.kind !== "image") : m.files;
  if (m.takenBack === true) return <div className={`bubble-row bubble-row--${m.from}`} data-message={m.id}><div className="bubble-gone">{m.from === "user" ? windowText("moss.bots.you") : props.askerName} {windowText("moss.bots.tookThisMessageBack")}</div></div>;
  if (m.from === "question" && m.question !== undefined) return <BotQuestion m={m} bot={props.asker} name={props.askerName} />;
  if (m.from === "note" && m.savedSecret !== undefined) return <SavedSecret name={m.savedSecret} />;
  if (m.from === "note" && (m.failed || m.why)) return <FailedNote text={turnFailureText(m.failureCode, m.text)} detail={m.failureDetail} bot={m.recovery === "none" ? undefined : props.bot} shorten={m.recovery === "shorten"} />;
  if (m.warning !== undefined) return <WarningCard text={toldWords(m.told, m.text, m.warning)} red={m.warning === "model_ended"} />;
  if (m.from === "note") return <p className="note" data-bubble="note">{m.text}<DeliveryMark delivery={m.delivery} /></p>;
  return (<>
    {props.begins !== undefined ? <p className="messages__time">{props.begins}</p> : null}
    <div className={`bubble-row bubble-row--${m.from}`} data-message={m.id} data-live={m.live || undefined} data-sent={m.sent || undefined}>
      {m.quotes !== undefined ? <ReplyLine of={m.id}>{m.quotes}</ReplyLine> : null}
      {m.from !== "bot" && m.files !== undefined && m.files.length > 0 ? <SentFiles files={m.files} {...(m.text === "" && m.reaction !== undefined ? { reaction: <BotReaction name={props.askerName} emoji={m.reaction} /> } : {})} /> : null}
      {m.from === "bot" && plainParagraph(m.text)
        ? <div className="bubble bubble--bot cl-conv-md" data-bubble="bot"><p>{m.text}</p></div>
        : m.text !== "" && m.from === "bot"
        ? <AccentContext.Provider value={props.accent}><MarkdownText text={wholeTable(m.text)} fallback={<PlainBubble text={m.text} />} rehypePlugins={PIECES} onOpenLink={openLink} renderFence={fence => fence.language === "moss-bot" ? <BasicReply fence={fence} message={m} bot={props.asker} /> : fence.language?.startsWith(OWN) ? <CodeBlock fence={fence} /> : openUIFence(fence)} onAction={props.onAction} streaming={props.live} /></AccentContext.Provider>
        : m.text !== "" && m.from === "user" && m.quoted !== undefined ? <PersonAnswer m={m} />
        : m.text !== "" ? <div className={`bubble bubble--${m.from}`} data-bubble={m.from} data-reaction={m.reaction}>{m.from === "user" ? <OwnWords text={m.text} /> : m.text}{m.reaction !== undefined ? <BotReaction name={props.askerName} emoji={m.reaction} /> : null}</div> : null}
      {m.from === "bot" && m.page !== undefined ? <McpPage bot={props.asker} callId={m.page.callId} from={m.page.from} message={m.id} /> : null}
      {m.edited === true ? <small className="bubble-edited">{windowText("moss.bots.edited")}</small> : null}
      {m.from === "bot" && files !== undefined && files.length > 0 && <BotReplyFiles files={files} bot={props.asker} seq={m.seq} caption={m.replyCaption} />}
      <DeliveryMark delivery={m.delivery} />
      <Reactions message={m.id} all={own.all} onRemove={own.remove} />
    </div>
  </>);
}

/** The rows of one block, rendered again only when something of it changed. A turn that starts or ends reaches only the messages that
 *  hold something to press or to draw: the words of the others are not read again. */
const Rows = memo(function Rows({ block, asker, askerName, live, accent, onAction, last }: { block: RowBlock<Shown>; asker: string; askerName: string; live: boolean; accent: ReplyAccent | undefined; onAction: (text: string) => void; last: boolean }) {
  useContext(TranscriptLanguage);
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

/** A link of a bot's reply: main opens it in the person's browser after their click (http, https or mailto only). */
const openLink = (url: string): void => { void bridge().openLink(url); };

/** A bot's question on the engine's data, answered through MOSS's main process; it stands as it was answered. */
function BotQuestion(props: { m: Message; bot: string; name: string }) {
  const q = props.m.question!;
  const [why, setWhy] = useState<string | undefined>(undefined), resizes = useContext(Resizes);
  return (
    <div className="question" data-question={q.callId} data-question-state={q.state}>
      <BotQuestionCard question={q} bot={props.bot} name={props.name} onResize={resizes} answer={async (answers) => {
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
    /** The light is drawn in the pictures a bot at work is drawn in (`faceMotion.steadyFps`, the same display frames), and there is none while it is away:
     *  each picture of its own had the soft edges and the glass drawn once more. */
    const light = (): void => {
      const since = performance.now(), stands = (at: number): void => box.style.setProperty("--shine", `${(at * 100).toFixed(1)}%`);
      let slot = -1;
      const next = (t: number): void => {
        const { at, rest } = shine(t - since);
        if (at === undefined) { stands(0); timer = setTimeout(() => { frame = requestAnimationFrame(next); }, rest); return; }
        const s = Math.ceil(t * STEADY_FPS / 1000);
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
      // (One that is cut short by the next words, or by the answer, is no fault.)
      for (const m of moves) m.finished?.catch(() => undefined);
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
function StatusLine(props: { bot: BotRow; /** None: the bot is saying something while it uses the computer, and the words before stay. */ phrase: string | undefined; /** The computer it uses: the bubble closes round its screen once there is a picture, and can be pressed. */ screen?: { work: Work; picture: WorkPicture | undefined; open: () => void }; onGrow?: () => void }) {
  const { screen, onGrow } = props, said = useRef<string>(undefined), line = useRef<HTMLDivElement>(null);
  if (props.phrase !== undefined) said.current = props.phrase;
  const held = screen?.work.taken !== undefined;
  // While somebody has control the bot waits, and the line says who.
  const phrase = held ? workWords(props.bot.name, screen!.work) : said.current ?? windowText("moss.bots.pages.usingComputer");
  const [told, setTold] = useState(phrase);
  // The bubble grows round the screen from where it stood, and the chat's end goes along.
  const round = screen?.picture !== undefined, small = useRef<{ w: number; h: number } | undefined>(undefined);
  useLayoutEffect(() => { const el = line.current; if (el !== null && !round) small.current = { w: el.offsetWidth, h: el.offsetHeight }; });
  useLayoutEffect(() => {
    const el = line.current, from = small.current;
    if (el === null || !round) return;
    if (from === undefined || typeof el.animate !== "function" || (faceMotion.calm ?? matchMedia("(prefers-reduced-motion: reduce)").matches)) { onGrow?.(); return; }
    const grow = el.animate([{ width: `${from.w}px`, height: `${from.h}px` }, { width: `${el.offsetWidth}px`, height: `${el.offsetHeight}px` }], { duration: CHANGE.ms, easing: CHANGE.curve });
    // (One that is cut short by the next state is no fault.)
    grow.finished?.catch(() => undefined);
    let frame = 0;
    const follow = (): void => { onGrow?.(); if (grow.playState === "running") frame = requestAnimationFrame(follow); };
    follow();
    return () => { cancelAnimationFrame(frame); grow.cancel(); };
  }, [round]);
  const last = useRef(0);
  useEffect(() => {
    const t = setTimeout(() => { last.current = Date.now(); setTold(phrase); }, Math.max(0, last.current + 4_000 - Date.now()));
    return () => clearTimeout(t);
  }, [phrase]);
  return (
    <div className={`status-line${round ? " cl-use-bubble" : ""}`} data-status-line ref={line} {...(screen !== undefined ? { "data-used": "" } : {})} {...(round || held ? { "data-stays": "" } : {})}>
      {props.bot.mood === "asking" && !round && !held
        ? <BotIcon bot={props.bot} mood="asking" size={32} surface="page" />
        : held ? <div className="bubble bubble--bot status-line__held" aria-hidden="true">{phrase}</div> : <WrittenStep words={phrase} />}
      {screen !== undefined ? <ScreenInBubble name={props.bot.name} work={screen.work} picture={screen.picture} onOpen={screen.open} /> : null}
      <span className="visually-hidden" role="status" aria-live="polite" data-status-text data-status-told>{told}</span>
    </div>
  );
}

/** A file's kind from its name, in a word ("PDF", "Image", "File"). */
/** What the bot can't say itself: no internet, an allowance or a plan used up, and in red a model that has ended. */
const WarningCard = ({ text, red }: { text: string; red: boolean }) => (
  <div className={`error-card${red ? "" : " error-card--orange"}`} data-bubble="note" data-warning={red ? "red" : "orange"}>
    <MossIcon name="alert" size={18} />
    <span role="status" className="error-card__words">{text}</span>
  </div>
);

/** A failed turn's note: why it failed. To try again the person writes a message; only a chat that is too long offers a press, which shortens it. */
function FailedNote(props: { text: string; detail: string | undefined; bot: string | undefined; shorten: boolean }) {
  const [state, setState] = useState<"ready" | "sending" | "shortened" | { why: string }>("ready");
  const shorten = async (): Promise<void> => {
    if (state !== "ready" || !props.bot) return;
    setState("sending");
    try {
      const r = await bridge().retry(props.bot, "shorten");
      setState(r.ok ? "shortened" : { why: r.why });
    } catch { setState({ why: windowText("moss.bots.failure.lost") }); }
  };
  return (
    <div className="error-card" data-bubble="note" data-failed>
      <MossIcon name="alert" size={18} />
      <span role="alert" className="error-card__words">{state === "shortened" ? windowText("moss.bots.failure.shortenedChat") : props.text}</span>
      {props.bot && props.shorten && state === "ready" ? <button type="button" className="text-button" data-shorten onClick={() => void shorten()}>{windowText("moss.bots.failure.shortenChat")}</button> : null}
      {props.detail && <details><summary>{windowText("moss.bots.failure.failureDetails")}</summary>{props.detail}</details>}
      {state === "sending" ? <span className="muted">{windowText("moss.bots.failure.shorteningChat")}</span> : null}
      {typeof state === "object" ? <span className="composer__why" role="status">{state.why}</span> : null}
    </div>
  );
}

/** The field grows with its text up to this height, then scrolls — the same bound MOSS Code's composer uses. */
export const COMPOSER_MAX_HEIGHT = 240;

function Composer(props: { /** Conversation's. */ smallStop?: { current: (() => void) | undefined }; /** A permission card that waits: the box becomes it, and is the message box again once it is answered. */ card?: CardRow; dock: React.RefObject<HTMLDivElement | null>; /** Counts the messages on their way out of the text field. */ leaving: React.RefObject<number>; /** The question that waits: what is written now is its answer. */ asking?: QuestionState; /** On a file's page: smaller, at its foot. */ small?: boolean; /** A thread is open: the message what is written now answers. */ answers?: string; /** And which bubble of it was held. */ on?: HeldBubble; onAnswered?: () => void; about?: ShownFile; brought?: { items: readonly Attached[]; why?: string }; onBrought?: () => void; compact?: boolean; bot: BotRow; waitsOnCard: boolean; talk?: MossView["talk"]; /** Opens Settings at who writes down what is said. */ onVoiceSettings?: () => void; onListening?: (listening: boolean) => void }) {
  const [text, setText] = useState("");
  const typed = useRef(false);
  const draftBot = useRef(props.bot.id);
  const [draftReady, setDraftReady] = useState<string>();
  const pending = useRef(new Map<string, { edited: boolean }>());
  const [sending, setSending] = useState(false);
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
  useLayoutEffect(() => {
    if (draftBot.current !== props.bot.id) {
      draftBot.current = props.bot.id;
      setDraftReady(undefined);
      typed.current = false;
      setSending(pending.current.has(props.bot.id));
      setWhy(undefined);
      setDimmed(false);
      props.leaving.current = 0;
      setText("");
    }
    let live = true;
    const bot = props.bot.id;
    void (bridge().menuDraft?.(bot) ?? Promise.resolve("")).catch(() => "").then(value => {
      if (!live || draftBot.current !== bot) return;
      if (!typed.current) setText(value);
      setDraftReady(bot);
    });
    return () => { live = false; };
  }, [props.bot.id]);
  const edit = (value: string) => {
    typed.current = true;
    const receipt = pending.current.get(props.bot.id);
    if (receipt) receipt.edited = true;
    setText(value);
    if (value.length <= MESSAGE_MAX) bridge().menuAction?.({ bot: props.bot.id, draft: value });
  };
  // What he said and MOSS couldn't send goes into the box, once.
  const said = props.talk?.ready === true && props.talk.said?.bot === props.bot.id ? props.talk.said : undefined;
  const taken = useRef(0);
  useEffect(() => {
    // The first render on a bot switch can still carry the previous bot's text.
    if (draftReady !== props.bot.id || said?.words === undefined || taken.current === said.n) return;
    taken.current = said.n;
    edit(text.trim() === "" ? said.words : `${text.trimEnd()} ${said.words}`);
  }, [said?.n, draftReady, props.bot.id]);
  // Grow with the text, up to COMPOSER_MAX_HEIGHT, then scroll inside the box.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT)}px`;
  }, [text, props.small, props.card?.id]);
  const [images, setImages] = useState<Attached[]>([]);
  const [files, setFiles] = useState<Attached[]>([]);
  const receiving = useRef(0);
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
    // Small, the window shows whoever has the screen for this bot, which can be an agent of its: that one's turn ends.
    const there = props.smallStop === undefined ? undefined : bridge().stopScreenWork;
    const r = await (there ?? bridge().stop)(props.bot.id).catch(() => ({ ok: false as const, why: windowText("moss.bots.dynamic.stopFailed") }));
    if (draftBot.current === props.bot.id) setWhy(r.ok ? undefined : r.why);
  };
  // The small window's Stop, at its top, is this one: a refusal shows here all the same.
  const { smallStop } = props;
  useEffect(() => {
    if (smallStop === undefined) return;
    smallStop.current = () => { void stop(); };
    return () => { smallStop.current = undefined; };
  });
  const send = async (): Promise<void> => {
    const bot = props.bot.id;
    if (pending.current.has(bot)) return;
    if (text.length > MESSAGE_MAX) return;
    if (receiving.current > 0) { setWhy(windowText("moss.bots.theAttachmentIsStillLoadingSendAgain")); return; }
    const t = text.trim();
    if (t === "" && images.length === 0 && files.length === 0) return;
    // A refusal (the press check's, the engine's) keeps the words and the pictures here and says why; a call that fails outright says
    // so the same way, and pressing Send again is a new press.
    // This is the receipt for one press, not the bot's turn. A new draft is editable throughout.
    const receipt = { edited: false };
    pending.current.set(bot, receipt);
    setSending(true);
    props.leaving.current++;
    setWhy(undefined);
    // The first message written on a file's page takes the file along, so the bot knows which one is meant.
    // (Only where the app can hand a file of its own on.)
    const about = bridge().handFile !== undefined && props.about !== undefined && (props.about.library !== undefined || props.about.seq !== undefined || props.about.path !== undefined) && told.current !== aboutKey && ![...images, ...files].some((a) => a.name === props.about!.name) ? props.about : undefined;
    const plain = images.length === 0 && files.length === 0 && about === undefined && props.answers === undefined;
    const r = await (props.asking !== undefined && plain ? bridge().answer(props.bot.id, props.asking.callId, answersWith(props.asking, t, bot)) : bridge().send(props.bot.id, t, images.map((i) => i.id), files.map((f) => f.id), ...((props.answers !== undefined ? [about, props.answers, ...(props.on !== undefined ? [props.on] : [])] : about !== undefined ? [about] : []) as [ShownFile?, string?, HeldBubble?])))
      .catch((): { ok: false; why: string } => ({ ok: false, why: windowText("moss.bots.dynamic.retrySend") }));
    pending.current.delete(bot);
    if (r.ok && !receipt.edited) bridge().menuAction?.({ bot, draft: "", sent: text });
    if (draftBot.current !== bot) {
      // Another bot is looked at: what went is no longer held for this one, and why it didn't go is said when they come back.
      const mine = kept.current.get(bot);
      if (!r.ok) kept.current.set(bot, { images: [], files: [], ...mine, why: r.why });
      else if (mine !== undefined) kept.current.set(bot, { images: mine.images.filter((i) => !images.includes(i)), files: mine.files.filter((f) => !files.includes(f)) });
      return;
    }
    setSending(false);
    if (r.ok) {
      props.onAnswered?.();
      told.current = aboutKey;
      if (!receipt.edited) { typed.current = true; setText(""); }
      // Another picture can arrive while this message is on its way.
      setImages((now) => now.filter((i) => !images.includes(i)));
      setFiles((now) => now.filter((f) => !files.includes(f)));
    } else { props.leaving.current = Math.max(0, props.leaving.current - 1); if ("about" in r) told.current = aboutKey; setWhy(r.why); }
  };
  // What the window keeps (names and ids): a message carries at most 8 pictures and 10 files. What won't fit is let go of in main
  // and said, never silently cut. A chip's x, and this composer going away, tell main to drop the id. Each bot's message keeps its own, as it keeps its words.
  const held = useRef({ images, files });
  held.current = { images, files };
  const kept = useRef(new Map<string, { images: Attached[]; files: Attached[]; why?: string }>());
  useEffect(() => {
    const bot = props.bot.id, back = kept.current.get(bot);
    kept.current.delete(bot);
    // Main holds so many at once (attachments.ts): beyond one message's files for the other bots, the longest left gives its own back, and says so there.
    for (const [of, k] of [...kept.current]) {
      const all = [...kept.current.values()];
      if (all.reduce((n, x) => n + x.files.length, 0) <= 10 && all.reduce((n, x) => n + x.images.length, 0) <= 2 * USER_SEND_PICTURES_MAX) break;
      const ids = [...k.images, ...k.files].map((x) => x.id);
      if (ids.length === 0) continue;
      bridge().releaseAttachments(ids);
      kept.current.set(of, { images: [], files: [], why: windowText("moss.bots.engine.attachmentsGone") });
    }
    if (back !== undefined) { held.current = { images: back.images, files: back.files }; setImages(back.images); setFiles(back.files); setWhy(back.why); }
    return () => {
      const { images, files } = held.current;
      if (images.length + files.length > 0) kept.current.set(bot, { images, files });
      held.current = { images: [], files: [] };
      setImages([]); setFiles([]);
    };
  }, [props.bot.id]);
  useEffect(() => () => {
    const ids = [...kept.current.values()].flatMap((k) => [...k.images, ...k.files]).map((x) => x.id);
    if (ids.length > 0) bridge().releaseAttachments(ids);
  }, []);
  const told = useRef<string | undefined>(undefined);
  const file = props.about;
  const aboutKey = file && JSON.stringify([file.bot, file.library, file.path, file.seq, file.n, file.name]);
  useEffect(() => { told.current = undefined; }, [aboutKey, props.bot.id]);
  const drop = (id: string): void => bridge().releaseAttachments([id]);
  const take = (got: Attached[]): void => {
    if (got.length === 0) return;
    const now = held.current;
    const pics = got.filter((g) => g.kind === "image");
    const docs = got.filter((g) => g.kind === "file");
    const keepPics = pics.slice(0, Math.max(0, USER_SEND_PICTURES_MAX - now.images.length));
    const keepDocs = docs.slice(0, Math.max(0, 10 - now.files.length));
    const extra = [...pics.slice(keepPics.length), ...docs.slice(keepDocs.length)];
    if (extra.length > 0) bridge().releaseAttachments(extra.map((x) => x.id));
    // Two drops can finish in one render. Reserve their places before the next answer arrives.
    held.current = { images: [...now.images, ...keepPics], files: [...now.files, ...keepDocs] };
    setImages(held.current.images);
    setFiles(held.current.files);
    const said: string[] = [];
    if (docs.length > keepDocs.length) said.push(windowText("moss.bots.dynamic.tooManyFiles", { count: docs.length - keepDocs.length }));
    if (pics.length > keepPics.length) said.push(windowText("moss.bots.pages.picturesLeft", { limit: USER_SEND_PICTURES_MAX, count: pics.length - keepPics.length }));
    for (const g of got) if (g.note !== undefined) said.push(g.note);
    setWhy(said.length > 0 ? said.join(" ") : undefined);
  };
  const { brought, onBrought } = props;
  const receive = async (files: File[]): Promise<void> => {
    receiving.current++;
    const got = await receiveFiles(files);
    receiving.current--;
    if (draftBot.current !== props.bot.id) { bridge().releaseAttachments(got.items.map((item) => item.id)); return; }
    if (got.why !== undefined) setWhy(got.why);
    else take(got.items);
  };
  const paste = (data: DataTransfer | null): boolean => {
    const files = [...(data?.files ?? [])];
    if (!files.length) {
      const items = [...(data?.items ?? [])].filter((i) => i.kind === "file");
      for (const item of items) {
        const file = item.getAsFile();
        if (!file) { setWhy(windowText("moss.bots.mOSSCouldnTReadThisPasteTry")); return true; }
        files.push(file);
      }
    }
    if (!files.length) {
      if (!data?.types?.some((t) => t === "Files" || t.startsWith("image/"))) return false;
      setWhy(windowText("moss.bots.mOSSCouldnTReadThisPasteTry"));
      return true;
    }
    void receive(files);
    return true;
  };
  useEffect(() => {
    if (brought === undefined) return;
    onBrought?.();
    take([...brought.items]);
    if (brought.why !== undefined) setWhy(brought.why);
    field.current?.focus({ preventScroll: true });
  }, [brought]);
  // While a card stands in the box there is no field to paste into: files pasted then are for the next message too.
  useEffect(() => {
    if (props.card === undefined) return;
    const onPaste = (e: ClipboardEvent): void => {
      if (e.target instanceof Element && e.target.closest("input, textarea, [contenteditable]") !== null) return;
      if (paste(e.clipboardData)) e.preventDefault();
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [props.card === undefined, props.bot.id]);
  const attach = async (): Promise<void> => {
    receiving.current++;
    try {
      const items = await bridge().pickAttachments();
      if (!Array.isArray(items)) { if (draftBot.current === props.bot.id) setWhy(items.why); return; }
      if (draftBot.current !== props.bot.id) bridge().releaseAttachments(items.map(item => item.id));
      else take(items);
    } catch { if (draftBot.current === props.bot.id) setWhy(windowText("moss.bots.pages.attachmentFailed")); }
    finally { receiving.current--; }
  };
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
  const talkHeld = useRef(false);
  const release = (): void => {
    if (!talkHeld.current) return;
    talkHeld.current = false;
    setHolding(false);
    bridge().talk("up", props.bot.id);
  };
  // A hold ends when the person lets go, or the system takes the pointer away for good: heard on the window, so wherever the button and its
  // neighbours are by then (a card may have taken the box's place). The pointer leaving the button lets nothing go.
  const talkEnd = useRef(release);
  talkEnd.current = release;
  // Stop stands after the microphone, so an answer's end would move the microphone from under the pointer, and a press on its way would miss it: while the
  // pointer is over it, or it is held, Stop's room stays, empty, until the pointer has left.
  const [micOver, setMicOver] = useState(false);
  const boxEmpty = text.trim() === "" && images.length === 0 && files.length === 0;
  const micShown = props.card === undefined && (props.compact || boxEmpty || holding);
  const stopShows = turnLive && (props.compact === true || boxEmpty);
  const micTouched = micShown && (micOver || holding);
  const stopStood = useRef(false);
  if (!micTouched) stopStood.current = false;
  else if (turnLive) stopStood.current = stopShows;
  const stopRoom = !turnLive && micTouched && stopStood.current;
  useEffect(() => { if (!micShown) setMicOver(false); }, [micShown]);
  useEffect(() => {
    if (!holding) return;
    const end = (): void => talkEnd.current();
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => { window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", end); };
  }, [holding]);
  // Something dropped on the composer: the preload reads each file's path, main keeps it (the window holds names only), and the
  // engine carries the file to the bot (a picture goes as a picture). A refusal is the engine's own sentence, shown as it is.
  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    // One of the window's own files is taken by the window, which knows whose it is (drags.ts).
    if (e.dataTransfer.types.includes(FILE)) return;
    e.preventDefault();
    e.stopPropagation();
    const dropped = [...e.dataTransfer.files];
    if (dropped.length === 0) return;
    void receive(dropped);
  };
  return (
    <div ref={props.dock} className="composer" data-composer data-answers={props.answers} data-small={props.small || undefined} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      {text.length > MESSAGE_MAX ? <p className="composer__why" role="status">{windowText("moss.bots.dynamic.messageTooLong")}</p>
        : why !== undefined ? <p className="composer__why" role="status">{why}</p> : null}
      {why === undefined && said !== undefined ? (
        <p className="composer__why" role="status">
          {said.why}
          {said.settings === "microphone" ? <>{" "}<button type="button" className="composer__why-open" onClick={() => void bridge().openMicrophoneSettings?.()}>{navigator.platform.startsWith("Mac") ? windowText("moss.bots.openSystemSettings") : windowText("moss.bots.openWindowsSettings")}</button></> : null}
          {said.settings === "voice" && props.onVoiceSettings !== undefined ? <>{" "}<button type="button" className="composer__why-open" onClick={props.onVoiceSettings}>{windowText("moss.bots.openSettings")}</button></> : null}
        </p>
      ) : why === undefined && dimmed && props.talk?.ready === false ? <p className="composer__why" role="status">{props.talk.why}</p> : null}
      {props.compact && (images.length > 0 || files.length > 0) ? (
        <div className="composer__files">
          {images.map((i) => (
            <span key={i.id} className="file-chip">
              {i.name}
              <button type="button" aria-label={windowText("moss.bots.named.removeImage", { name: i.name })} onClick={() => { drop(i.id); setImages((now) => now.filter((x) => x.id !== i.id)); }}><MossIcon name="close" size={12} /></button>
            </span>
          ))}
          {files.map((f) => (
            <span key={f.id} className="file-chip" data-attached-file>
              {f.name}
              <button type="button" aria-label={windowText("moss.bots.named.removeFile", { name: f.name })} onClick={() => { drop(f.id); setFiles((now) => now.filter((x) => x.id !== f.id)); }}><MossIcon name="close" size={12} /></button>
            </span>
          ))}
        </div>
      ) : null}
      {/* The card has the box, and what is attached can't be seen in it until it is answered. */}
      {props.card !== undefined && images.length + files.length > 0 ? (
        <p className="composer__kept" role="status">
          <span className="composer__kept-what">{images.length + files.length === 1 ? (images[0] ?? files[0])!.name : windowText("moss.bots.named.fileCount", { count: images.length + files.length })}</span>
          <span>{images.length + files.length === 1 ? windowText("moss.bots.goesWithYourNextMessage") : windowText("moss.bots.goWithYourNextMessage")}</span>
        </p>
      ) : null}
      <UltraThinMaterial surface="composer" className="composer__box" {...(props.card !== undefined ? { "data-asking": "" } : {})}>
        {props.card !== undefined ? <CardFrame key={props.card.id} card={props.card} boxed height={Math.max(14, boxHigh.current - 32)} room={roomForCard(Number(document.documentElement.dataset.room) || window.innerHeight)} /> : <>
        {!props.compact && (images.length > 0 || files.length > 0) ? (
          <div className="staged" role="list" aria-label={windowText("moss.bots.attached")}>
            {images.map((i) => <Staged key={i.id} item={i} onRemove={() => { drop(i.id); setImages((now) => now.filter((x) => x.id !== i.id)); }} />)}
            {files.map((f) => <Staged key={f.id} item={f} onRemove={() => { drop(f.id); setFiles((now) => now.filter((x) => x.id !== f.id)); }} />)}
          </div>
        ) : null}
        <button type="button" className="icon-button" aria-label={windowText("moss.bots.attachFiles")} title={windowText("moss.bots.attachFiles")} onClick={() => void attach()}>
          <MossIcon name="plus" size={props.compact ? 17 : 24} />
        </button>
        {/* While the box is empty and has the keyboard, its hint says how a new line is made. */}
        {props.compact || text !== "" ? null : <span className="composer__line" aria-hidden="true">{MAC ? "⌘" : "Ctrl"}<ReturnSign size={18} />{windowText("moss.bots.forNewLine")}</span>}
        <textarea ref={field} autoFocus={props.compact} rows={1} placeholder={props.answers !== undefined ? windowText("moss.bots.reply") : windowText("moss.bots.named.sendTo", { name: props.bot.name })} value={text} onChange={(e) => edit(e.target.value)} onKeyDown={onKey} onPaste={(e) => {
          // Files pasted into the box attach like dropped ones; text pasted with them still lands in the field.
          const data = e.clipboardData;
          if (paste(data) && !data?.getData?.("text/plain")) e.preventDefault();
        }} aria-label={windowText("moss.bots.named.sendTo", { name: props.bot.name })} />
        {/* One of the two: with something to send it is Send, and Escape still stops. */}
        {stopShows || stopRoom ? (
          <button type="button" className="icon-button stop" aria-label={windowText("moss.bots.stop")} title={windowText("moss.bots.named.stopTurn", { name: props.bot.name })} data-stop={stopShows || undefined} data-stop-room={stopRoom || undefined} style={stopRoom ? { visibility: "hidden" } : undefined} onClick={() => void stop()}>
            <MossIcon name="stop" size={props.compact ? 17 : 21} selected />{props.compact ? null : <KeyCap>esc</KeyCap>}
          </button>
        ) : null}
        {/* One round black button at the right: the mic while there is nothing to send, Send once there is (a held mic stays). */}
        {(props.compact || (text.trim() === "" && images.length === 0 && files.length === 0) || holding) && (
        <button
          type="button" className={`icon-button mic${holding ? " is-on" : ""}`} aria-label={windowText("moss.bots.holdToTalk")} aria-pressed={holding}
          // Without a voice plugin's talk command the button stays, dimmed, and a press says why (voice.ts talkCommandOf).
          title={props.talk?.ready === false ? props.talk.why : windowText("moss.bots.holdToTalkCtrlShiftSpace")} data-talk={props.talk?.ready === false ? "none" : "ready"}
          onClick={() => { if (props.talk?.ready === false) setDimmed((d) => !d); }}
          onPointerEnter={() => setMicOver(true)} onPointerLeave={() => setMicOver(false)}
          onPointerDown={(e) => { if (props.talk?.ready === false) return; e.currentTarget.setPointerCapture?.(e.pointerId); talkHeld.current = true; setHolding(true); bridge().talk("down", props.bot.id); }}
        >
          <MossIcon name="microphone" size={props.compact ? 17 : 24} />
        </button>
        )}
        {(props.compact || (!holding && (text.trim() !== "" || images.length > 0 || files.length > 0))) && (
        <button type="button" disabled={sending || holding || (!text.trim() && !images.length && !files.length)} className="send" aria-label={windowText("moss.bots.send")} onClick={() => void send()}>
          {/* Return sends, and the button wears its sign. */}
          {props.compact ? <MossIcon name="arrow-up" size={16} /> : <ReturnSign size={22} />}
        </button>
        )}
        </>}
      </UltraThinMaterial>
    </div>
  );
}
