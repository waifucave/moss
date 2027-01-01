import { windowText } from "./window-text";
// The conversation part on the runtime: the `conversation` entry. It reads the session through the plugin API
// (`conversation.history`, then `conversation.follow` for what comes next), projects the core's events into the view's
// items (`project.ts`), and points the spots it declares at <Spot>s: each message through `conversation.message`
// keyed by kind (the `approval` key can't be hidden), each tool result through `tool.result` keyed by tool name, and
// the add-ons under each message through `conversation.message.extra`. Where no plugin fills a key, the view draws it
// itself. Plugins' small buttons in a message's row of actions are `conversation.message.action` entries: data this part
// draws itself, never a component (an add-on from a plugin outside MOSS's tree is a frame under every message), and a
// press goes to the app's own door (`conversation.messageAction`), which finds the entry and runs its plugin's handler.
//
// A card is a core event, never a session record, so `conversation.follow` doesn't carry it: the part hears its bot's
// pending cards through the card door every plugin with `approvals` gets (`useApprovals`: ids, kinds, options, the
// session; never a word), and draws this session's in place as `card_pending` at the end of what it projects, the sealed
// frames placed by the approval cell. A card answered anywhere leaves the list and its cell goes; the turn that waited
// on it carries on in the transcript. Questions are ordinary cells, from the session's own records.
//
// The archive draws an old session (from the app MOSS replaces) through this spot too, with `archived`: then the part reads the session
// from the core's `archive.history` (the `moss` layer's call), follows nothing and answers nothing. That history runs
// forward from the session's start, a page at a time by its `cursor`, so an old session opens at its start and the
// next page comes as the reader nears the end (the view's `onLoadLater`), until the whole session is shown.
import { S } from "./strings";
import { useLeftNote } from "./card-notes";
import { WHOLE_MS } from "./card-whole";
import { isConnectorTool, type ManyAtWork } from "./tool-phrases";
import { plain } from "./local";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { followTerminal } from "@waifucave/moss-plugin-sdk/terminal-screen";
import type { MessageVersions } from "@waifucave/moss-plugin-sdk/chat-versions";
import { failureEndWhenIdle, privateHelp, privateLine } from "@waifucave/moss-plugin-sdk/session-words";
import { copyText, saidWords, botFaceLook, HelpMark, Spot, SpotHints, useApprovals, useBackendNames, useCore, useDrawing, useKept, useOpenLink, usePluginApi, useSpotEntries, useTokens, useUserSend } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type ReactNode } from "react";
import type { AgentStatus } from "./agents";
import { ConversationView, DEFAULT_RENDERERS, type MessageRenderers } from "./ConversationView";
import { faceAccent, type ReplyAccent } from "./openui/palette";
import { ReplyLibrary } from "./openui/Block";
import { library } from "./openui/library";
import { codeLibrary } from "./openui/code/library";
import { TurnLiveContext } from "./openui/press";
import { SpeechTurns } from "./openui/block-context";
import { SettingsFeed, type Feed, type LiveLookup, type Snapshot } from "./openui/code/connected";
import { liveKindOfSecret } from "../src/live";
import type { MemberLive, MessageSpotProps } from "./context";
import { firstOf, keptAtEnd, readBack, reaches } from "./earlier";
import { project, type CoreEvent } from "./project";
import { useStepLabels } from "./work-labels";
import { commandMoves, useLiveCommands } from "./live-output";
import type { Fresh } from "./fresh";
import type { ActionOutcome, ConversationItem, MadeEdit, MessageAction, QuestionAnswer, RanLine, SharedTime, TranscriptView } from "./types";

export interface ConversationEntryProps {
  waitingStatus?: boolean;
  bot: { id: string; name: string; face?: Parameters<typeof botFaceLook>[1] };
  session: string;
  sessionKind?: string;
  /** Opens an agent's live tab: a bot's tab opens it in the panel (the owner's item 90). */
  onOpenAgent?: (agentId: string) => void;
  /** This conversation leads a project; `opening`: what stands at its very beginning (the shell's welcome), once it is known. */
  leads?: boolean;
  opening?: () => ReactNode;
  /** Opens the panel of background tasks (the shell's, in a coding session). */
  onOpenTasks?: () => void;
  /** It stands in front now. */
  tasksShown?: boolean;
  /** Opens it with one of them unfolded. */
  onOpenTask?: (task: string) => void;
  /** A reply's own ways on (the shell's, in a coding session): a side chat about it, and a new session from it; `branchFrom` says from which. */
  onSideChat?: (about: string) => void;
  onBranch?: (seq: number) => void;
  branchFrom?: "answer" | "end";
  /** Goes back to before a message of a chat, with its words in the box of a chat of its own (the shell's). */
  onEditMessage?: (at: { seq: number; text: string }) => Promise<unknown>;
  versions?: readonly MessageVersions[];
  onVersion?: (session: string, at: number) => void;
  /** This is a side chat: the session it stands beside, which the person may send words of it to. */
  sendOnTo?: string;
  onOpenFile?: (path: string) => void;
  onOpenOutput?: (seq: number, name: string) => void;
  /** Open the session's changes at files its steps changed, or at one of them. */
  onOpenChanges?: (files: readonly string[], file?: string, made?: readonly MadeEdit[]) => void;
  /** The terminals the agent opened that are still there, and what brings one to the front. */
  terminals?: readonly string[];
  onOpenTerminal?: (tab: string, type?: true) => void;
  /** The session's environment is a Windows one: its own shells' marks count too on a command of a reply. */
  windowsThere?: boolean;
  /** A file a reply listed, by its entry: the host's own door when given; otherwise the part calls the engine's
   *  (`session.replyFileOpen`), which checks the entry again and opens or reveals it on this computer. */
  onReplyFile?: (seq: number, n: number, action: "open" | "reveal" | "stat") => Promise<{ exists?: boolean; size?: number } | void>;
  /** The shared clock's now, for deadlines and day labels; the device's clock when absent. */
  now?: SharedTime;
  /** Open at a message: its event's `seq`, read back to when it lies further back. `ask` is a new number each time it is asked for, so the same message can be gone
   *  to again. A message that isn't found leaves the conversation where it opened. */
  at?: { seq: number; ask: number; later?: true };
  /** An old session from the archive: read from `archive.history`, page by page from its start, read only. */
  archived?: boolean;
}

/** A plugin's picture for a message action, as the app serves a plugin's own image (`/_t/<plugin>/<path>`): only a
 *  relative image path inside its folder. */
const ACTION_ICON = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\.(?:png|jpe?g|webp|gif|avif|svg)$/i;
function actionIcon(pluginId: string, path: unknown): string | undefined {
  if (typeof path !== "string" || !ACTION_ICON.test(path)) return undefined;
  return `/_t/${encodeURIComponent(pluginId)}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** The `conversation.message.action` entries as the view draws them: data, a ref to name on a press, nothing else. */
function messageActionsOf(entries: readonly unknown[]): MessageAction[] {
  const out: MessageAction[] = [];
  for (const raw of entries) {
    const e = raw as { ref?: unknown; pluginId?: unknown; id?: unknown; fields?: Record<string, unknown> };
    if (typeof e.pluginId !== "string") continue;
    const ref = typeof e.ref === "string" ? e.ref : typeof e.id === "string" ? `${e.pluginId}#${e.id}` : undefined;
    const f = e.fields ?? {};
    const title = typeof f.title === "string" ? plain(f.title) : "";
    if (ref === undefined || title === "" || typeof f.call !== "string") continue;
    const on = f.on === "user" || f.on === "both" ? f.on : "assistant";
    const icon = actionIcon(e.pluginId, f.icon);
    out.push({ ref, title, on, ...(icon !== undefined ? { icon } : {}) });
  }
  return out;
}

/** A spot inside the transcript (a message, its add-ons, a tool's result): drawn only once this part knows the kind of the
 *  session it shows, which it tells the core (`SpotHints`) so that what a plugin needs to read it (`sessions.read` for a code
 *  session, `conversation.read` for a bot's conversation) is the data's own, never the placing part's say. Until then it draws
 *  its fallback, and no plugin's entry is asked. */
function Inner(p: ComponentProps<typeof Spot>) {
  const known = useContext(SpotHints).session !== undefined;
  return known ? <Spot {...p} /> : <>{p.fallback ?? null}</>;
}

/** How many past events a tab reads before following live. */
const HISTORY_PAGE = 500;

/** Where following goes on from a page of history: its last event of the session's own log (-1: none, so from the log's start). What an
 *  environment set aside until it is copied back is shown with numbers far past any log's (from 2^50), which are no place in it. */
export function followedFrom(events: readonly { seq?: unknown }[]): number {
  let last = -1;
  for (const { seq } of events) if (typeof seq === "number" && Number.isInteger(seq) && seq < 2 ** 50 && seq > last) last = seq;
  return last;
}

/** Each `conversation.message` key drawn through its spot, falling back to the view's own renderer. */
function spotRenderers(): Partial<MessageRenderers> {
  const out: Partial<Record<keyof MessageRenderers, ComponentType<any>>> = {};
  for (const kind of Object.keys(DEFAULT_RENDERERS) as (keyof MessageRenderers)[]) {
    const Standard = DEFAULT_RENDERERS[kind] as ComponentType<any>;
    const Through = (p: MessageSpotProps<unknown> & Record<string, unknown>) => (
      <Inner name="conversation.message" spotKey={kind} props={{ bot: p.bot, session: p.session, item: p.item, ctx: p.ctx }} fallback={<Standard {...p} />} />
    );
    Through.displayName = `Spot(conversation.message:${kind})`;
    out[kind] = Through;
  }
  return out as Partial<MessageRenderers>;
}

const RENDERERS = spotRenderers();

/** The view a press of the key goes on to. */
const NEXT_VIEW: Record<TranscriptView, TranscriptView> = { standard: "all", all: "short", short: "standard" };
/** A chat is short unless every step was asked for: one line for a turn's work, then the answer. (The engine keeps the usual view as none.) */
/** The agents of its own a session has at work: how many, and the calls that sent them off. */
const atWorkOf = (s: Pick<SessionView, "subagents" | "manyAgents">): { agents: number; atWork?: string; many?: string } => {
  const m = s.manyAgents;
  const own = (s.subagents ?? []).filter((a) => a.state === "running").map((a) => a.id);
  const on = [...own, ...(m === undefined ? [] : [m.call])];
  return { agents: own.length + (m?.running ?? 0), ...(on.length > 0 ? { atWork: on.join(" ") } : {}), ...(m === undefined ? {} : { many: JSON.stringify(m) }) };
};
const viewOf = (v: Pick<SessionView, "transcript" | "chat">): TranscriptView => v.transcript ?? (v.chat !== undefined ? "short" : "standard");
const nextView = (view: TranscriptView, chat: boolean): TranscriptView => (chat && view === "short" ? "all" : NEXT_VIEW[view]);

/** What runs beside the conversation: the agents its agent reported, and its commands. An agent sent into the background is among the tasks too, and counts once. */
export function besideIt(s: Pick<SessionView, "waiting" | "subagents" | "manyAgents">): { commands: number; agents: number } {
  const agents = (s.subagents ?? []).filter((a) => a.state === "running").length;
  // A task of many agents is one of the tasks, and its agents count as agents.
  return { agents: agents + (s.manyAgents?.running ?? 0), commands: Math.max(0, (s.waiting?.tasks ?? 0) - agents - (s.manyAgents === undefined ? 0 : 1)) };
}

/** An agent session's statuses while it works. */
const AGENT_AT_WORK: ReadonlySet<string> = new Set(["starting", "prompting", "working", "cancelling"]);

/** Why a press in a reply's interface did not send, in a few words, the way the composer says a refused send. */
const PRESS_REFUSED = {
  get stopped() { return windowText("moss.conversation.dynamic.stopped"); },
  get gesture() { return windowText("moss.conversation.dynamic.gesture"); },
  get other() { return windowText("moss.conversation.dynamic.other"); },
  /** After the engine's own sentence: the choice stays on the screen. */
  get again() { return windowText("moss.conversation.dynamic.again"); },
};
/** What the app puts in front of the sentence the engine gave for a refused send. A literal here: a plugin imports from neither the app
 *  (apps/desktop/src/main/ui/engine-send.ts) nor the composer (its client/strings.ts `engineSaid`), which both say the same text. */
const ENGINE_SAID = "the engine said: ";
export function pressRefusal(err: unknown): string {
  const text = err instanceof Error ? err.message : "";
  const at = text.indexOf(ENGINE_SAID);
  const said = at < 0 ? "" : text.slice(at + ENGINE_SAID.length).trim();
  if (said !== "") return `${saidWords(/[.!?…]$/.test(said) ? said : `${said}.`)} ${PRESS_REFUSED.again}`;
  return /isn't running/.test(text) ? PRESS_REFUSED.stopped : /key press or click/.test(text) ? PRESS_REFUSED.gesture : PRESS_REFUSED.other;
}

/** Why words didn't go to the main conversation: the engine's own sentence, else a plain one. */
export function sendOnRefusal(err: unknown): string {
  const text = err instanceof Error ? err.message : "";
  const at = text.indexOf(ENGINE_SAID);
  const said = at < 0 ? "" : text.slice(at + ENGINE_SAID.length).trim();
  return said !== "" ? saidWords(said) : windowText("moss.conversation.dynamic.repeat");
}

/** The commands of replies the person ran, whose terminals are there. */
const ranOf = (s: Pick<SessionView, "terminals">): RanLine[] => (s.terminals ?? []).flatMap(({ id, running, line, code, away }) => (line === undefined ? [] : [{ id, running, line, ...(code === undefined ? {} : { code }), ...(away === undefined ? {} : { away }) }]));

/** Why an answer wasn't pinned, or a command not run: the engine's own sentence. */
function pinRefusal(err: unknown): string {
  const text = err instanceof Error ? err.message : "";
  const at = text.indexOf(ENGINE_SAID);
  const said = (at < 0 ? text.replace(/^Error invoking remote method '[^']*':\s*/, "").replace(/^(?:Error|LayerError|ContractError):\s*/, "") : text.slice(at + ENGINE_SAID.length)).trim();
  return said === "" ? S.actionFailed : saidWords(said);
}

interface NamedFile { exists?: boolean; size?: number; why?: string; on?: string; state?: "away" | "deleted" }

export function ConversationEntry({ props }: { props: ConversationEntryProps }) {
  // The viewport, pending jumps and event stream belong to the same session. Never draw the old rows under the new session's name.
  return <SessionConversation key={props.session} props={props} />;
}

function SessionConversation({ props }: { props: ConversationEntryProps }) {
  const api = usePluginApi();
  const openLink = useOpenLink();
  const core = useCore();
  // A press in a reply's interface sends the person's words the way the composer does (`useUserSend` to this session,
  // inside the press: the app counts it as theirs only there).
  const send = useUserSend();
  // A refused press says why, under the conversation, until the next press or another session.
  const [pressNotice, setPressNotice] = useState<string | undefined>(undefined);
  useEffect(() => setPressNotice(undefined), [props.session]);
  /** A file the conversation names, opened by the engine's own door wherever it lies; why it can't be now is said under the
   *  conversation. The same functions from one drawing to the next: a chip asks after its file again when they change. */
  const openNamed = useCallback(async (name: { seq: number; n: number } | { path: string }, action: "open" | "reveal" | "stat"): Promise<NamedFile> => {
    if (action === "stat") return (await core!.call("session.replyFileOpen", { id: props.session, ...name, action })) as NamedFile;
    setPressNotice(undefined);
    const got = await (core!.call("session.replyFileOpen", { id: props.session, ...name, action }) as Promise<NamedFile>).catch((err: unknown): NamedFile => {
      if ("path" in name) return { exists: false };
      throw err;
    });
    if (got.why !== undefined) setPressNotice(saidWords(got.why));
    else if ("path" in name && got.exists === false) setPressNotice(S.fileGone);
    return got;
  }, [core, props.session]);
  const openReplyFile = useCallback((seq: number, n: number, action: "open" | "reveal" | "stat") => openNamed({ seq, n }, action), [openNamed]);
  const openPath = useCallback((path: string) => void openNamed({ path }, "open"), [openNamed]);
  // MOSS Code's window shows code sessions only (spec §9.4): read through `sessions.*` (`sessions.read`); the user's
  // answer to a question card goes through `conversation.answer` (`conversation.post`). An archived session (the
  // previous app's, whose kind isn't kept) is read with both reads (`archive.history`), so the part keeps
  // `conversation.read` for the archive alone.
  const conv = api.sessions;
  const [events, setEvents] = useState<CoreEvent[]>([]);
  const [hasEarlier, setHasEarlier] = useState(false);
  const [earlierFailed, setEarlierFailed] = useState(false);
  /** The session whose first page has answered (or failed): until then the view draws no empty state. */
  const [loadedFor, setLoadedFor] = useState<string | undefined>(undefined);
  useDrawing(loadedFor !== props.session);
  /** An archived session's next page: the cursor `archive.history` gave, while there is more. */
  const [later, setLater] = useState<string | undefined>(undefined);
  /** Which read is current (a new session starts another), and whether a next page is on its way. */
  const reading = useRef<{ session: string; loading: boolean; /** The cursor read last: not drawn yet, it isn't read again. */ last?: string }>({ session: "", loading: false });
  const archived = props.archived === true;
  // The kind of the session shown, from the session itself (never from what the placing part says): a live session's own
  // view says it; an archived one's can't be told, so its spots need both reads.
  /** The level the session goes on with once its plan is started; undefined: it doesn't plan. */
  const [planThen, setPlanThen] = useState<string | undefined>(undefined);
  const [input, setInput] = useState<Pick<SessionView, "id" | "inputQuestion" | "needsYou" | "closing">>();
  const [kindOf, setKindOf] = useState<{ session: string; kind: string; backend?: string; computer?: string; /** Only listed here (`SessionView.listed`). */ listed?: boolean } | undefined>(undefined);
  useEffect(() => {
    if (archived) return;
    let live = true;
    conv?.get?.(props.session).then((v) => {
      if (!live) return;
      setKindOf({ session: props.session, kind: String(v.kind), ...(typeof v.backend === "string" ? { backend: v.backend } : {}), ...(v.computer === undefined ? {} : { computer: v.computer }), listed: v.listed === true });
      setPlanThen(v.planning?.then);
      setInput(v);
      setChosen({ session: props.session, view: viewOf(v), ...(v.chat !== undefined ? { chat: true } : {}), ...(v.private === true ? { private: true } : {}) });
      setSeen({ session: props.session, upTo: v.seen });
      setRan({ session: props.session, lines: ranOf(v) });
    }, () => undefined);
    return () => {
      live = false;
    };
  }, [conv, archived, props.session]);
  const shownKind = archived ? "archived" : kindOf?.session === props.session ? kindOf.kind : undefined;
  const hints = useMemo(() => (shownKind === undefined ? {} : { session: shownKind }), [shownKind]);
  // Use only the face already supplied by the host. Agents stay neutral.
  const botName = props.bot.name;
  const accent = useMemo<ReplyAccent | undefined>(() => (shownKind === "bot" || shownKind === "side-thread" ? faceAccent(botFaceLook(botName, props.bot.face)) : undefined), [shownKind, botName, props.bot.face]);

  useEffect(() => {
    let live = true;
    setEvents([]);
    setHasEarlier(false);
    setEarlierFailed(false);
    setLater(undefined);
    if (archived) {
      const read = { session: props.session, loading: true };
      reading.current = read;
      core?.call("archive.history", { id: props.session, limit: HISTORY_PAGE }).then(
        (page) => {
          if (!live) return;
          // Read before it is drawn: the drawing asks for the next page at once when this one doesn't fill the view, and asks only once.
          read.loading = false;
          setEvents(page.events as CoreEvent[]);
          setHasEarlier(false);
          setLater(page.cursor);
        },
        () => { read.loading = false; },
      ).finally(() => {
        if (live) setLoadedFor(props.session);
      });
      return () => {
        live = false;
      };
    }
    // What the followed stream brings comes in at most once a frame, however many events (a streamed reply's words) came
    // in it: one projection of the transcript and one draw per frame, not one per word.
    let queued: CoreEvent[] = [];
    let frame: ReturnType<typeof setTimeout> | number | undefined;
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (fn: FrameRequestCallback) => setTimeout(() => fn(0), 16);
    const cancel = (id: ReturnType<typeof setTimeout> | number) => (typeof cancelAnimationFrame === "function" && typeof id === "number" ? cancelAnimationFrame(id) : clearTimeout(id as ReturnType<typeof setTimeout>));
    const flush = () => {
      frame = undefined;
      if (!live || queued.length === 0) return;
      const add = queued;
      queued = [];
      setEvents((list) => [...list, ...add]);
    };
    // Followed from the last event the page held, once it is here. Asked for beside it, what was written after the read and before the stream was
    // open came in neither (it is opened again a second later when the page's calls are at their cap): a reply that was done read "thinking" for good.
    let stop: (() => void) | undefined;
    const follow = (since?: number) => {
      if (!live) return;
      stop = conv?.follow?.(props.session, (e) => {
        if (!live) return;
        queued.push(e);
        if (frame === undefined) frame = raf(flush);
      }, ...(since === undefined ? [] : [{ since }]));
    };
    const read = conv?.history?.(props.session, { limit: HISTORY_PAGE, opened: true });
    if (read === undefined) {
      setLoadedFor(props.session);
      follow();
    }
    read?.then(
      (page) => {
        if (!live) return;
        setEvents(page.events);
        setHasEarlier(page.hasMore);
        follow(followedFrom(page.events));
      },
      () => follow(),
    ).finally(() => {
      if (live) setLoadedFor(props.session);
    });
    return () => {
      live = false;
      if (frame !== undefined) cancel(frame);
      stop?.();
    };
  }, [conv, core, archived, props.session]);

  // The pages before (earlier.tsx): one at a time, each put in above what is there.
  const held = useRef({ events, hasEarlier });
  held.current = { events, hasEarlier };
  /** The page read last, by the event it stands before. It has come a moment before it is drawn, and a reader who scrolls in that moment still stands over the
   *  old first event: the same page isn't asked for again, or it would be there twice. */
  const back = useRef<{ session: string; before: number; reading: boolean } | undefined>(undefined);
  const loadEarlier = useCallback(async (until?: number): Promise<void> => {
    const before = firstOf(held.current.events);
    if (archived || !conv?.history || !held.current.hasEarlier || before === undefined) return;
    if (back.current?.session === props.session && (back.current.reading || back.current.before === before)) return;
    const read = { session: props.session, before, reading: true };
    back.current = read;
    try {
      const got = await readBack((page) => conv.history(props.session, page), before, until);
      if (back.current !== read) return;
      // Read before it is drawn: the drawing may ask for the page before it at once.
      read.reading = false;
      setEvents((list) => [...got.events, ...list]);
      setHasEarlier(got.hasMore);
      setEarlierFailed(false);
    } catch {
      if (back.current !== read) return;
      back.current = undefined;
      setEarlierFailed(true);
    }
  }, [archived, conv, props.session]);
  useEffect(() => () => { back.current = undefined; }, [conv, props.session]);
  // The message it is opened at lies before what was read: read back to it first (the view goes to it once it is there).
  // The window's document loaded anew (a plugin was installed) while the reader was up in it: they are put back where they were.
  const [place, setPlace] = useKept<{ seq: number; top: number } | undefined>(`place:${props.session}`, undefined);
  const returning = useRef<{ session: string; at?: { seq: number; top: number; ask: number } } | undefined>(undefined);
  if (returning.current?.session !== props.session) returning.current = { session: props.session, ...(place === undefined ? {} : { at: { ...place, ask: -1 } }) };
  // Use the same read-back and unfold path as a search result. A new search takes over again.
  const [jump, setJump] = useState<{ session: string; from: number | undefined; ask: number; seq: number; question: NonNullable<SessionView["inputQuestion"]> }>();
  const question = input?.id === props.session ? input.inputQuestion : undefined;
  const goTo = jump?.session === props.session && jump.from === props.at?.ask ? jump : props.at ?? returning.current.at;
  const ready = loadedFor === props.session;
  // A card that waits is known before the conversation is read: it comes with it, never alone at the top of an empty page (unless the reading takes long).
  const [waited, setWaited] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (ready) return;
    const t = setTimeout(() => setWaited(props.session), WHOLE_MS);
    return () => clearTimeout(t);
  }, [ready, props.session]);
  const reached = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!ready || goTo === undefined || reached.current === goTo.ask) return;
    // Asked again when a page comes in: one that was on its way already keeps the next from starting.
    if (reaches(events, goTo.seq) || !hasEarlier) reached.current = goTo.ask;
    else if (!earlierFailed) void loadEarlier(goTo.seq);
  }, [ready, goTo, events, hasEarlier, earlierFailed, loadEarlier]);
  const backAtEnd = useCallback(() => {
    const kept = archived ? undefined : keptAtEnd(held.current.events);
    if (kept === undefined || back.current?.reading === true) return;
    back.current = undefined;
    // From the same event on, whatever has come since.
    setEvents((list) => list.slice(Math.max(0, list.indexOf(kept[0]!))));
    setHasEarlier(true);
  }, [archived]);

  const loadLater = useCallback(() => {
    const read = reading.current;
    if (!archived || !core || later === undefined || read.loading || read.last === later) return;
    read.loading = true;
    const session = props.session;
    core.call("archive.history", { id: session, cursor: later, limit: HISTORY_PAGE }).then(
      (page) => {
        if (reading.current !== read) return;
        read.loading = false;
        read.last = later;
        setEvents((list) => [...list, ...(page.events as CoreEvent[])]);
        setLater(page.cursor);
      },
      () => { read.loading = false; },
    );
  }, [archived, core, later, props.session]);

  // The answers the person pinned here (`session.pins`), read again when the session's view says they changed, in whichever window or environment. A
  // side chat has none, and an engine that doesn't know the call leaves the pins out.
  const follow = useMemo(() => (api.terminal?.join === undefined ? undefined : (tab: string, on: (raw: string) => void) => followTerminal(api.terminal!, props.session, tab, on)), [api, props.session]);
  const [pins, setPins] = useState<{ session: string; seqs: ReadonlySet<number> } | undefined>(undefined);
  const pinnable = core !== undefined && !archived && props.sendOnTo === undefined && kindOf?.session === props.session && kindOf.kind === "coding";
  useEffect(() => {
    if (!pinnable) return;
    let live = true;
    let told: number | undefined, first = true;
    const read = () => void core.call("session.pins", { id: props.session }).then((r) => { if (live) setPins({ session: props.session, seqs: new Set(r.pins.map((p: { seq: number }) => p.seq)) }); }, () => undefined);
    read();
    const stop = core.on("session_changed", (e) => {
      const me = (e as { session?: SessionView }).session;
      if (me?.id !== props.session) return;
      if (first ? me.pins !== undefined : me.pins !== told) read();
      told = me.pins; first = false;
    });
    return () => { live = false; stop?.(); };
  }, [pinnable, core, props.session]);

  // What this session waits on, as its own view counts it: its commands in the background, and the agents its agent reported itself.
  const [own, setOwn] = useState<{ session: string; commands: number; agents: number; /** The calls that sent off the agents at work, joined. */ atWork?: string; /** The task of many agents, as text. */ many?: string; app?: string; locked?: true; tokens?: number } | undefined>(undefined);
  // Agents this session started: the sessions area's `session_changed`, kept by session id (the agent cards' live status).
  const [agentStatus, setAgentStatus] = useState<Record<string, AgentStatus>>({});
  useEffect(() => {
    setAgentStatus({});
    if (!core || archived) return;
    let live = true;
    const count = (s: Pick<SessionView, "waiting" | "subagents" | "manyAgents" | "turnTokens">) => setOwn((was) => {
      const next = { session: props.session, ...besideIt(s), ...atWorkOf(s), ...(s.waiting?.app === undefined ? {} : { app: s.waiting.app, ...(s.waiting.locked === true ? { locked: true as const } : {}) }), ...(s.turnTokens === undefined ? {} : { tokens: s.turnTokens }) };
      return was?.session === next.session && was.commands === next.commands && was.agents === next.agents && was.atWork === next.atWork && was.many === next.many && was.app === next.app && was.locked === next.locked && was.tokens === next.tokens ? was : next;
    });
    // Those already at work when the tab opens: listed once, then followed. What was heard meanwhile is newer, so it stays.
    void Promise.resolve(conv?.list?.()).then((list) => {
      if (!live || !Array.isArray(list)) return;
      const self = list.find((s) => s.id === props.session);
      if (self) setOwn((was) => was?.session === props.session ? was : { session: props.session, ...besideIt(self), ...atWorkOf(self), ...(self.waiting?.app === undefined ? {} : { app: self.waiting.app, ...(self.waiting.locked === true ? { locked: true as const } : {}) }) });
      const mine = list.filter((s) => s.kind === "agent" && s.parent === props.session);
      if (mine.length > 0) setAgentStatus((m) => ({ ...Object.fromEntries(mine.map((s) => [s.id, { status: failureEndWhenIdle({ status: s.status, failure: s.failure }) ?? s.status, ...(s.backend ? { backend: s.backend } : {}), ...(s.definition ? { definition: s.definition } : {}) }])), ...m }));
    }, () => undefined);
    const stop = core.on("session_changed", (e) => {
      const me = (e as { session?: SessionView }).session;
      if (me?.id === props.session) return count(me);
      const s = (e as { session?: { id?: string; kind?: string; parent?: string; status?: string; failure?: SessionView["failure"]; backend?: string; definition?: string } }).session;
      if (!s || s.kind !== "agent" || s.parent !== props.session || typeof s.id !== "string") return;
      const next: AgentStatus = { status: failureEndWhenIdle({ status: String(s.status ?? "working"), failure: s.failure }) ?? String(s.status ?? "working"), ...(s.backend ? { backend: s.backend } : {}), ...(s.definition ? { definition: s.definition } : {}) };
      setAgentStatus((m) => ({ ...m, [s.id as string]: next }));
    });
    return () => { live = false; stop?.(); };
  }, [conv, core, archived, props.session]);
  const background = useMemo(() => ({
    agents: Object.values(agentStatus).filter((a) => AGENT_AT_WORK.has(a.status)).length + (own?.session === props.session ? own.agents : 0),
    commands: own?.session === props.session ? own.commands : 0,
    ...(own?.session === props.session && own.atWork !== undefined ? { atWork: new Set(own.atWork.split(" ")) } : {}),
    ...(own?.session === props.session && own.many !== undefined ? { many: JSON.parse(own.many) as ManyAtWork } : {}),
    ...(own?.session === props.session && own.app !== undefined ? { app: own.app } : {}),
  }), [agentStatus, own, props.session]);

  // How much of the work it shows: the person's choice for this session, kept with it (`session.organize`); the archive's is this look's own.
  const [chosen, setChosen] = useState<{ session: string; view: TranscriptView; chat?: boolean; private?: boolean } | undefined>(undefined);
  const code = shownKind === "coding" || shownKind === "agent" || archived;
  // A press shows at once and stands until the engine has answered: what a working session says of itself meanwhile still has the old view.
  const [seen, setSeen] = useState<{ session: string; upTo: number | undefined } | undefined>(undefined);
  /** The commands of its replies the person ran, each in a terminal beside it. */
  const [ran, setRan] = useState<{ session: string; lines: readonly RanLine[] } | undefined>(undefined);
  const [asked, setAsked] = useState<{ session: string; view: TranscriptView } | undefined>(undefined);
  const said = asked?.session === props.session ? asked : chosen?.session === props.session ? chosen : undefined;
  const isChat = chosen?.session === props.session && chosen.chat === true;
  const isPrivate = chosen?.session === props.session && chosen.private === true;
  const show: TranscriptView = code && said !== undefined ? said.view : "standard";
  useEffect(() => {
    if (!core || archived) return;
    return core.on("session_changed", (e) => {
      const me = (e as { session?: SessionView }).session;
      if (me?.id !== props.session) return;
      setInput(me);
      setChosen({ session: me.id, view: viewOf(me), ...(me.chat !== undefined ? { chat: true } : {}), ...(me.private === true ? { private: true } : {}) });
      setKindOf((k) => (k?.session !== me.id || k.listed === (me.listed === true) ? k : { ...k, listed: me.listed === true }));
      setPlanThen(me.planning?.then);
      setSeen({ session: me.id, upTo: me.seen });
      setRan((was) => { const lines = ranOf(me); return was?.session === me.id && JSON.stringify(was.lines) === JSON.stringify(lines) ? was : { session: me.id, lines }; });
    });
  }, [core, archived, props.session]);
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!code) return;
    // Ctrl+O, on every system: the next view. A terminal keeps the key, and of two conversations in a window it is the one with the focus, else the window's own.
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== "o" || e.defaultPrevented || e.isComposing || e.repeat) return;
      const at = e.target instanceof Element ? e.target : null;
      const mine = frame.current?.closest(".cl-agent-tab") ?? frame.current;
      if (at?.closest('[data-view="terminal"]') || frame.current?.checkVisibility?.() === false || (mine?.getAttribute("data-place") === "panel" && !mine.contains(at))) return;
      if (mine?.getAttribute("data-place") !== "panel" && at?.closest('.cl-agent-tab[data-place="panel"]')) return;
      e.preventDefault();
      const next = { session: props.session, view: nextView(show, isChat), ...(isChat ? { chat: true } : {}) };
      if (archived || !core) return setChosen(next);
      setAsked(next);
      // Of several presses only the last one's answer counts; a refused one leaves the view the session has.
      const answered = () => setAsked((now) => (now === next ? undefined : now));
      core.call("session.organize", { id: next.session, edit: { transcript: next.view } }).then(() => { setChosen(next); answered(); }, answered);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [code, show, isChat, core, archived, props.session]);

  const nameOf = useBackendNames();
  const { names, here } = useNames(api, nameOf, props.session);
  const shownStatus = useMemo(() => Object.fromEntries(Object.entries(agentStatus).map(([id, s]) => [id, s.backend === undefined ? s : { ...s, backend: nameOf(s.backend) ?? s.backend }])), [agentStatus, nameOf]);
  // This session's pending cards, as the card door says (never in the followed stream): drawn in place, after what the
  // session's own records project. Kept while the list says the same, so the transcript isn't projected again per render.
  const approvals = useApprovals();
  const cardsKey = archived ? "" : JSON.stringify(approvals.cards.filter((c) => c.session === props.session));
  const cardEvents = useMemo<CoreEvent[]>(
    () => (cardsKey === "" ? [] : (JSON.parse(cardsKey) as { issuedAt?: number }[]).map((card) => ({ type: "card_pending", card, ...(typeof card.issuedAt === "number" ? { ts: card.issuedAt } : {}) }))),
    [cardsKey],
  );
  const { items, turn, came, sent } = useMemo(() => project([...events, ...cardEvents], {
    name: (kind, id) => names[`${kind}:${id}`], backend: (id) => nameOf(id), nested: (id) => names[`nested:${id}`] === props.session,
    waitingAbove: props.sessionKind === "coding", coding: shownKind === "coding" || archived,
  }), [events, cardEvents, names, nameOf, props.sessionKind, shownKind, archived]);
  // An open plan or question can predate the first page. Only a press reads further back for it.
  const [seeking, setSeeking] = useState<string>();
  const missingCard = input?.id === props.session && (input.needsYou?.questions ?? 0) > (input.closing?.ask === undefined ? 0 : 1) && !items.some((i) => i.kind === "question" && i.state === "pending");
  useEffect(() => {
    if (!seeking) return;
    if (seeking === props.session && missingCard && hasEarlier && !earlierFailed) { void loadEarlier(); return; }
    if (seeking === props.session && !missingCard) frame.current?.querySelector<HTMLElement>('[data-kind="question"][data-state="pending"]')?.scrollIntoView({ block: "center" });
    setSeeking(undefined);
  }, [seeking, props.session, missingCard, hasEarlier, earlierFailed, events, loadEarlier]);
  const leftNote = useLeftNote(props.session, archived || send === undefined || loadedFor !== props.session ? undefined : (items as ConversationItem[]));
  // The sessions it leads or began: a project's own, when this conversation leads one, and those its agent started or proposed.
  const leads = props.leads === true;
  const began = useMemo(() => (items as ConversationItem[]).flatMap((i) => (i.kind === "tool" ? i.call.started?.session ?? [] : i.kind === "proposal" ? i.session ?? [] : [])).join(" "), [items]);
  const [members, setMembers] = useState<Readonly<Record<string, MemberLive>>>({});
  useEffect(() => setMembers({}), [props.session]);
  useEffect(() => {
    if (!core || archived || (!leads && began === "")) return;
    let live = true;
    const own = new Set(began.split(" "));
    const mine = (s: SessionView | undefined): s is SessionView => s?.kind === "coding" && s.id !== props.session && (own.has(s.id) || (leads && s.project?.id === props.session));
    const of = (s: SessionView): MemberLive => ({ ...(s.title ? { title: s.title } : {}), state: (s.needsYou?.cards ?? 0) + (s.needsYou?.questions ?? 0) > 0 ? "needs" : s.status === "prompting" || s.status === "starting" ? "working" : "still" });
    const stop = core.on("session_changed", (e) => { const s = (e as { session?: SessionView }).session; if (mine(s)) setMembers((m) => ({ ...m, [s.id]: of(s) })); });
    void Promise.resolve(conv?.list?.()).then((list) => { if (live && Array.isArray(list)) setMembers((m) => ({ ...Object.fromEntries(list.filter(mine).map((s) => [s.id, of(s)])), ...m })); }, () => undefined);
    return () => { live = false; stop?.(); };
  }, [conv, core, archived, leads, began, props.session]);
  // The connectors' own pictures, for their steps: asked once the session has a step of one, and again when the connectors changed.
  const usesConnector = !archived && code && items.some((i) => i.kind === "tool" && isConnectorTool(i.call.name));
  const [connectors, setConnectors] = useState<{ session: string; pictures: Readonly<Record<string, string>> } | undefined>(undefined);
  useEffect(() => {
    if (core === undefined || !usesConnector) return;
    let live = true;
    const read = () => void core.call("session.connectors", { id: props.session }).then((r) => {
      if (!live) return;
      const pictures = Object.fromEntries(((r as { items?: { plugin: string; icon?: true; servers?: string[] }[] }).items ?? []).flatMap((c) => (c.icon === true ? (c.servers ?? []).map((s) => [s, `/_icon/${encodeURIComponent(c.plugin)}`] as const) : [])));
      setConnectors((was) => (was?.session === props.session && JSON.stringify(was.pictures) === JSON.stringify(pictures) ? was : { session: props.session, pictures }));
    }, () => undefined);
    read();
    const off = core.on("moss.settings.invalidate", read);
    return () => { live = false; off(); };
  }, [core, usesConnector, props.session]);
  // How far the person has seen this session, on any device (`SessionView.seen`): once both it and the session's end are here. The bots' conversations have a look of their own.
  const onSeen = useCallback((upTo: number) => void core?.call("session.read", { id: props.session, upTo }).catch(() => undefined), [core, props.session]);
  const fresh = useMemo<Fresh | undefined>(
    () => (archived || !code || core === undefined || loadedFor !== props.session || seen?.session !== props.session ? undefined : { came, seen: seen.upTo, onSeen }),
    [archived, code, core, loadedFor, seen, came, onSeen, props.session],
  );
  // The steps whose commands still run lead to what they print.
  const remote = kindOf?.session === props.session && kindOf.computer !== undefined && here !== undefined && kindOf.computer !== here.name;
  const live = useLiveCommands(archived || props.onOpenTask === undefined ? undefined : core, props.session, background.commands, useMemo(() => commandMoves(items as ConversationItem[]), [items]), remote);
  // A step whose agent gave it no words gets a few of a light model's, while its row is in sight.
  const stepLabels = useStepLabels(archived ? undefined : core, props.session);
  // The view's clock (day labels, deadlines): read again when the transcript changed or the shared clock moved, never at every
  // render of this entry. A `Date.now()` in the props would be new each render, and the view would build its timeline and
  // draw every message again for it (the cost grows with the conversation: an owner's has hundreds).
  const sharedNow = props.now;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  // A new message, not a streamed word: a new clock for every word would draw every row again.
  const now = useMemo(() => sharedNow ?? Date.now(), [sharedNow, items.length]);
  const at = { bot: props.bot, session: props.session };
  // The theme can set a finished reply's add-ons in its actions row (`conversation.extra.inline`): only where the view's
  // own reply renderer draws the reply, since a plugin's renderer has no such row.
  const tokens = useTokens();
  const ownReply = useSpotEntries("conversation.message", "bot").entries.length === 0;
  const extraInline = Number(tokens["conversation.extra.inline"] ?? 0) === 1 && ownReply;
  // Plugins' small buttons for a message's row (data the view draws; no frame per message). A press names the entry, the
  // session and the message's seq on the app's own door; main finds the entry and runs its handler.
  const actionEntries = useSpotEntries("conversation.message.action").entries;
  // Kept while the entries say the same, so the view's messages don't redraw on every render.
  const actionsKey = archived ? "" : JSON.stringify(messageActionsOf(actionEntries));
  const messageActions = useMemo<MessageAction[]>(() => (actionsKey === "" ? [] : (JSON.parse(actionsKey) as MessageAction[])), [actionsKey]);
  const runAction = useCallback(
    (action: MessageAction, item: { seq?: number }): Promise<ActionOutcome> =>
      core!.call("conversation.messageAction", { entry: action.ref, session: props.session, seq: item.seq! }) as Promise<ActionOutcome>,
    [core, props.session],
  );

  // Live refresh for the coding widgets whose source the person has given a key for in Settings
  // (this plugin's `auth` entries): read once which keys are saved here, and only those kinds get a
  // lookup, which calls the host half (`liveFeed`); the key itself never enters this window. A kind
  // with no key saved keeps the agent refresh ("Ask for update") it has today.
  const [liveFeeds, setLiveFeeds] = useState<Partial<Record<Feed, LiveLookup>> | undefined>(undefined);
  useEffect(() => {
    if (core === undefined || archived || api.host === undefined) return;
    let live = true;
    void (core.call as (m: string, p: unknown) => Promise<{ auth?: { secret?: string; state: string }[] }>)("plugin.auth.list", { id: api.plugin.id }).then((r) => {
      if (!live) return;
      const feeds: Partial<Record<Feed, LiveLookup>> = {};
      for (const a of r.auth ?? []) {
        if (a.state !== "signed-in" || a.secret === undefined) continue;
        const kind = liveKindOfSecret(a.secret);
        if (kind === undefined) continue;
        feeds[kind as Feed] = (subject, widgetProps) =>
          api.host.call<Snapshot>("liveFeed", { kind, subject, props: widgetProps }, { timeoutMs: 30_000 });
      }
      setLiveFeeds(feeds);
    }, () => undefined);
    return () => { live = false; };
  }, [api, core, archived]);

  // The voice plugin's button beside the person's own answer, as in the box (the composer's `voice` key).
  const mics = useSpotEntries("composer.action", "*", {}).entries.filter((e) => e.key === "voice").map((e) => `${e.pluginId}#${e.id}`).join(" ");
  const micBot = props.bot;
  const mic = useMemo(() => (archived || mics === "" ? undefined : (insert: (words: string) => void) => mics.split(" ").map((entry) => (
    <Spot key={entry} name="composer.action" spotKey="voice" entry={entry} props={{ bot: micBot, session: props.session, insert }} />
  ))), [archived, mics, micBot?.id, props.session]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => (ready || waited === props.session ? items as ConversationItem[] : (items as ConversationItem[]).filter((i) => i.kind !== "approval" || i.state !== "pending")), [items, ready, waited, props.session]);

  return (
    <SpotHints.Provider value={hints}>
     <ReplyLibrary.Provider value={shownKind === "coding" ? codeLibrary : library}>
     <SpeechTurns.Provider value={api.turns}>
     <SettingsFeed.Provider value={liveFeeds}>
     <TurnLiveContext.Provider value={turn?.running === true}>
      <div ref={frame} style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      {isPrivate && <div className="cl-conv__notice cl-conv__private"><p>{privateLine()}<HelpMark text={privateHelp()} /></p></div>}
      <ConversationView
        bot={props.bot}
        waitingStatus={props.waitingStatus === true}
        {...(leftNote === undefined ? {} : { leftNote: { text: leftNote.text, onLeave: leftNote.done, onSend: () => {
          setPressNotice(undefined);
          void send?.({ session: props.session }, { text: leftNote.text }).then(leftNote.done, (err: unknown) => setPressNotice(pressRefusal(err)));
        } } })}
        session={props.session}
        navigateTurns={shownKind === "coding" || shownKind === "agent"}
        {...(accent !== undefined ? { accent } : {})}
        items={shown}
        turn={turn}
        {...(own?.session === props.session && own.tokens !== undefined ? { turnTokens: own.tokens } : {})}
        {...(fresh !== undefined ? { fresh } : {})}
        now={now}
        hasEarlier={hasEarlier}
        earlierFailed={earlierFailed}
        onLoadEarlier={() => void loadEarlier()}
        onBackAtEnd={backAtEnd}
        onPlace={setPlace}
        // (Once its own events are there: another version of a chat has a message of the same number, and going to that one would be the end of it.)
        {...(goTo !== undefined && ready ? { goTo } : {})}
        {...(ready && shownKind === "coding" && input?.id === props.session && core ? { input: {
          question, cards: input.needsYou?.cards ?? 0, missingCard: missingCard && hasEarlier,
          onGo: () => {
            if (missingCard && hasEarlier) { setEarlierFailed(false); setSeeking(props.session); }
            else if (question) setJump((was) => ({ session: props.session, from: props.at?.ask, seq: question.seq, question, ask: (was?.ask ?? -1) - 1 }));
          },
          onDismiss: () => { if (question) void core.call("session.read", { id: props.session, dismissQuestion: question.seq }).catch((err: unknown) => setPressNotice(pressRefusal(err))); },
        } } : {})}
        {...(kindOf?.session === props.session && kindOf.computer !== undefined ? { environment: kindOf.computer, notHere: kindOf.listed === true } : {})}
        {...(connectors?.session === props.session ? { connectors: connectors.pictures } : {})}
        loaded={loadedFor === props.session}
        {...(archived ? {} : { sent, coding: (shownKind ?? props.sessionKind) === "coding" })}
        {...(leads || began !== "" ? { members } : {})}
        {...(props.opening !== undefined ? { opening: props.opening } : {})}
        onOpenLink={(url) => void openLink(url)}
        {...(archived ? { initialFollow: false, hasLater: later !== undefined, onLoadLater: loadLater } : {})}
        {...(here ? { device: here } : {})}
        renderers={RENDERERS}
        agentStatus={shownStatus}
        background={live === undefined ? background : { ...background, commands: Math.max(live.size, background.commands), live }}
        {...(props.onOpenTasks !== undefined ? { onOpenTasks: props.onOpenTasks } : {})}
        {...(props.onOpenTask !== undefined ? { onOpenTask: props.onOpenTask } : {})}
        {...(props.tasksShown === true ? { tasksShown: true } : {})}
        renderToolResult={(call, standard): ReactNode => (
          <Inner name="tool.result" spotKey={call.name} props={{ ...at, tool: call.name, item: call, ctx: {} }} fallback={standard} />
        )}
        {...(archived ? {} : { end: <Inner name="conversation.end" props={{ session: props.session, ...(kindOf?.session === props.session && nameOf(kindOf.backend) !== undefined ? { agent: nameOf(kindOf.backend)! } : {}) }} /> })}
        renderMessageExtra={(item) => <Inner name="conversation.message.extra" props={{ ...at, item, ctx: {} }} />}
        extraInline={extraInline}
        onAnswerQuestion={archived ? undefined : (callId: string, answer: QuestionAnswer) => api.conversation?.answer?.(props.session, callId, answer.answers)}
        onOpenAgent={props.onOpenAgent}
        {...(archived || !core || shownKind !== "coding" ? {} : { onSkipQuestion: (callId: string) => core.call("session.skipQuestion", { id: props.session, callId }) })}
        {...(archived || !core || shownKind !== "coding" ? {} : {
          onAnswerPlan: (callId: string, start: boolean, words?: string) => core.call("session.answerPlan", { id: props.session, callId, start, ...(words === undefined ? {} : { words }) }),
          ...(planThen === undefined ? {} : { planThen, onPlanLevel: (level: string) => core.call("session.planThen", { id: props.session, level }) }),
        })}
        {...(archived || !core || shownKind !== "coding" ? {} : { onAnswerProposal: (proposal: string, start: boolean) => core.call("session.answerProposal", { id: props.session, proposal, start }) })}
        {...(mic === undefined ? {} : { mic })}
        {...(archived || props.onSideChat === undefined ? {} : { onSideChat: props.onSideChat })}
        {...(archived || props.onBranch === undefined ? {} : { onBranch: props.onBranch, ...(props.branchFrom === undefined ? {} : { branchFrom: props.branchFrom }) })}
        {...(pinnable && pins?.session === props.session ? {
          pinned: pins.seqs,
          onPin: (which: number | readonly number[], on: boolean) => core.call("session.pin", { id: props.session, ...(typeof which === "number" ? { seq: which } : { seqs: which }), on } as never).then(() => setPins((was) => {
            if (was?.session !== props.session) return was;
            const seqs = new Set(was.seqs);
            for (const seq of typeof which === "number" ? [which] : which) if (on) seqs.add(seq); else seqs.delete(seq);
            return { session: was.session, seqs };
          }), (err: unknown) => { throw new Error(pinRefusal(err)); }),
        } : {})}
        {...(archived || !isChat || props.onEditMessage === undefined || send === undefined || core === undefined ? {} : {
          onEditMessage: props.onEditMessage,
          onAgain: (text: string, failed: boolean) => (failed ? core.call("session.resend", { session: props.session }) : send({ session: props.session }, { text })),
        })}
        {...(archived || props.onVersion === undefined || props.versions === undefined ? {} : { versions: props.versions, onVersion: props.onVersion })}
        {...(archived || props.sendOnTo === undefined || send === undefined ? {} : {
          // The person's own words now: their press, through the one door for them.
          onSendOn: (text: string) => send({ session: props.sendOnTo! }, { text }).catch((err: unknown) => { throw new Error(sendOnRefusal(err)); }),
        })}
        onOpenFile={props.onOpenFile ?? (shownKind === "coding" && !archived && core !== undefined ? openPath : undefined)}
        {...(props.onOpenOutput !== undefined ? { onOpenOutput: props.onOpenOutput } : {})}
        show={show}
        {...(archived || shownKind !== "coding" && shownKind !== "agent" ? {} : { stepLabels })}
        showEdits={shownKind === "coding" || shownKind === "agent"}
        {...(props.onOpenChanges !== undefined ? { onOpenChanges: props.onOpenChanges } : {})}
        {...(props.onOpenTerminal !== undefined ? { terminals: props.terminals ?? [], onOpenTerminal: props.onOpenTerminal } : {})}
        // A command of a reply runs in a terminal beside the session, so only where there is one.
        {...(props.onOpenTerminal === undefined || archived || !core || follow === undefined || shownKind !== "coding" || isChat || props.sendOnTo !== undefined ? {} : {
          ...(ran?.session === props.session ? { ran: ran.lines } : {}),
          ...(props.windowsThere === true ? { windowsThere: true } : {}),
          followTerminal: follow,
          onRunLine: (at: { seq: number; at: number }, line: string) => core.call("terminal.runLine", { session: props.session, ...at, line }).catch((err: unknown) => { throw new Error(pinRefusal(err)); }),
        })}
        {...(props.onReplyFile !== undefined || archived || core === undefined
          ? (props.onReplyFile !== undefined ? { onReplyFile: props.onReplyFile } : {})
          : { onReplyFile: openReplyFile })}
        onCopy={copyText}
        {...(messageActions.length > 0 && core !== undefined ? { messageActions, onMessageAction: runAction } : {})}
        // Try again on a failed turn: the app's own door checks the session's log and sends the user's own words again.
        onTryAgain={archived || !core ? undefined : (action) => action === "shorten"
          ? core.call("session.compact", { id: props.session })
          : core.call("session.resend", { session: props.session })}
        {...(archived || send === undefined
          ? {}
          : {
              // Returns whether the send went, so the block lets the person press again when it did not.
              onVisualPress: (text: string) => {
                setPressNotice(undefined);
                return send({ session: props.session }, { text }).then(
                  () => true,
                  (err: unknown) => {
                    setPressNotice(pressRefusal(err));
                    return false;
                  },
                ) as unknown as void;
              },
            })}
      />
      {pressNotice !== undefined && (
        // In the reading column, in the words' colour the composer gives a refused send (styles.css `.cl-conv__notice`).
        <div className="cl-conv__notice">
          <p role="status">{pressNotice}</p>
        </div>
      )}
      </div>
     </TurnLiveContext.Provider>
     </SettingsFeed.Provider>
     </SpeechTurns.Provider>
     </ReplyLibrary.Provider>
    </SpotHints.Provider>
  );
}

/** Whether `session` started this one. */
const startedBy = (s: SessionView, session: string): boolean => s.parent === session || (s.startedBy?.kind === "session" && s.startedBy.session === session);

/** Display names for the agents and devices a transcript mentions, by `<kind>:<id>` (a bot's is its id: bots are MOSS's to show). */
function useNames(api: ReturnType<typeof usePluginApi>, backendName: (backend: string | undefined) => string | undefined, session: string): { names: Record<string, string>; here?: { id: string; name: string } } {
  const [names, setNames] = useState<{ names: Record<string, string>; here?: { id: string; name: string } }>({ names: {} });
  useEffect(() => {
    let live = true;
    void Promise.all([
      api.sessions?.list?.().catch(() => []) ?? [],
      api.devices?.list().catch(() => []) ?? [],
    ]).then(([sessions, devices]) => {
      if (!live) return;
      const out: Record<string, string> = {};
      // A bot's agent reads by what it is; a coding session's by what it works on, as in the sidebar (many of one kind work at once).
      const own = sessions.find((s) => s.id === session), ofBot = own?.kind === "bot" || own?.bot !== undefined;
      for (const s of sessions) {
        out[`agent:${s.id}`] = (ofBot ? backendName(s.backend) ?? s.title : s.title ?? backendName(s.backend)) ?? s.id;
        // A sending session reads by its title, its agent's name when it has none.
        out[`session:${s.id}`] = s.title ?? backendName(s.backend) ?? s.id;
        if (startedBy(s, session)) out[`nested:${s.id}`] = session;
      }
      for (const d of devices) out[`device:${d.id}`] = d.name;
      const here = devices.find((d) => d.isThis);
      setNames((was) => ({ names: { ...was.names, ...out }, ...(here ? { here: { id: here.id, name: here.name } } : {}) }));
    });
    // A session started or named later: its title as it comes (a message from it is headed by it).
    const stop = api.sessions?.watch?.((s) => {
      if (!live || !s.title) return;
      const key = `session:${s.id}`;
      setNames((was) => (was.names[key] === s.title ? was : { ...was, names: { ...was.names, [key]: s.title!, ...(startedBy(s, session) ? { [`nested:${s.id}`]: session } : {}) } }));
    });
    return () => {
      live = false;
      stop?.();
    };
  }, [api, backendName, session]);
  return names;
}
