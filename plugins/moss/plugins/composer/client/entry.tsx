import { copyText, notCopied, errorWords, saidWords, windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
// The composer on the runtime: the `composer` entry, for a session's live tab (MOSS Code's window has no bot's tab, spec
// §9.4: the session is a code session, read with `sessions.read`). It sends the user's
// message through `useUserSend` (the app counts it as the user's only from a real key press or click, §5.5),
// stops the turn, switches the model (the `composer` spot's host callbacks, `useComposerHost`: what any entry in the
// spot gets), and shows the level of the computer it runs on
// (the computer's level shows as a label: a change is a sealed card, which the core can't raise for the app yet).
// Each button draws through `composer.action`, keyed by action id, falling back to its own.
//
// A plugin's own button (a `composer.action` entry under a key that isn't one of the composer's, hold-to-talk among them) is
// drawn among the buttons plugins add, before stop and send, in the spot's order: the composer looks for no key of theirs. A
// voice plugin's button is the exception: it is handed to the composer as its microphone, before Stop and Send whatever is
// in the box. Each button also gets `insert`, which puts words where the cursor is.
//
// Attachments: the + button picks through the page's `files` door, and pictures dropped or pasted into the box are taken
// the same way (a drop also arrives as grants, beside the composer's own files — one picture, once). PNG, JPEG and WebP
// pictures ride a message to a session (`user.send`'s images), at most eight; in a coding session any other file goes too
// (its files, at most eight). Their bytes are read when attached, the chips clear only when the send lands, and anything
// else (a folder, a file over the bounds) is refused in a line by the box.
//
// The model list comes from the core's `models.list` (the models a session can switch to).
//
// The slash menu lists the running plugins' commands (the host's `commands`, the bundled composer's only) for this kind
// of session, and runs one as the user (`runCommand`) inside the key press or click that picked it. The rest of the line
// goes to that plugin alone, as the command's args (`argsFor`); the line never goes to the bot. The result, or why it
// didn't run, shows as a row above the box, here only: it isn't added to the conversation, so neither the bot nor any
// other plugin reads it.
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { CHAT_LEVEL_WORDS, effortName, LEVEL_WORDS, modelName, type WindowAction } from "@waifucave/moss-plugin-sdk/choice-menu";
import { MoveHere, useMoveSession } from "@waifucave/moss-plugin-sdk/move";
import { useCarried } from "@waifucave/moss-plugin-sdk/carried";
import { Spot, useApprovals, useComposerHost, useDrawing, useKept, useKeptHere, usePluginApi, useSpotEntries, useTokens, useUserSend, useFill, useLayerMessage, useWordsAtCursor, useCore, useOpenLink, placeWords } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Composer } from "./Composer";
import { FULL, percent } from "./ContextCard";
import { argsFor, inScope, reasonOr, refusalText, resultText, type SlashCommand } from "./slash";
import type { SlashEntry } from "./slash-rows";
import { ACTION_TITLES, COMMAND_TITLES, COMMAND_WORDS, keyRows, TAKES } from "./slash-words";
import { chatLevels, levelsOf, PLAN_LEVEL } from "./levels";
import { isAway, planNote, type PlanReading, putAway, readAway } from "./plan-note";
import { useHint, type HintId } from "./hints";
import { S } from "./strings";
import { useOwn } from "./own";
import { useTalkHere } from "./talk-now";
import { bringBack, bringFiles, carryUnsent, keepUnsent, nextFileId, takeUnsent, tellTaken, unsentOf, whenTaken, wroteBox, type CarriedUnsent, type HeldFile } from "./unsent";
import type { ComposerActionId, ComposerBranches, ComposerFolders, ComposerGoBack, ComposerModel, ComposerModelChoice, ComposerProps, ComposerSlash, ComposerWaiting, ContextFill } from "./types";

/** An environment's folders as one-use tokens and names (`agent.folders`): inside one, or its home with the ones used last. */
interface FolderList {
  more?: boolean;
  folder?: { token: string; name: string };
  up?: string;
  folders: { token: string; name: string }[];
  recent?: { token: string; name: string; branch?: string }[];
}

type SessionKind = "bot" | "side-thread" | "agent" | "coding";

export interface ComposerEntryProps {
  bot: { id: string; name: string };
  session: string;
  sessionKind?: SessionKind;
  /** Opens the coding agent's instructions and memory in Settings (the shell's). */
  onOpenMemory?: () => void;
  /** Opens Usage in Settings (the shell's). */
  onOpenUsage?: () => void;
  /** Opens the plugins' page, at one of them when it is named (the shell's). */
  onOpenPlugins?: (id?: string) => void;
  /** Over a background agent's transcript, in the tasks: the box alone, without what it runs in under it. */
  task?: true;
  /** Words to begin with, in a box that is empty: a new number is a new ask. */
  fill?: { text: string; n: number };
  /** Opens the level's menu (the session's own menu asked for it): a new number is a new ask. */
  openLevel?: number;
  /** To the page that starts a session, on this environment and in the folder of this name (the shell's). */
  onNewSession?: (at: { computer: string; folder: string }) => void;
  /** Goes to a session (the shell's). */
  onOpenSession?: (session: string) => void;
  /** Opens a panel beside the conversation (the shell's). */
  onOpenPanel?: (id: string) => void;
  /** Asks something in a side chat, and goes on from here in a session of its own (the shell's); `…Off` says why this agent can't. With
   *  neither, the command isn't listed. */
  onSideChat?: (question: string) => void;
  /** Takes what another part of the window hands over for this session's message: `take` is called with each, and says whether it is in the
   *  box now. Returns the way to stop. Nothing is ever sent by it. */
  onHanded?: (take: (part: HandedPart) => boolean) => () => void;
  /** Hands the window this box's own Stop for as long as a turn can be stopped, whatever is written in the box: the small window shows it at its top. */
  onStop?: (stop: (() => void) | undefined) => void;
  sideChatOff?: string;
  /** The main conversation of a project: asked for work, and its folder and environment are the project's, shown beside it. */
  lead?: boolean;
  onFork?: () => void;
  forkOff?: string;
  /** What the window can do now, as its search lists it: those with a `name` are commands here. */
  actions?: () => readonly WindowAction[];
  /** Hands the window what this session's box can do, for its search; undefined when the box goes. */
  onActions?: (actions: readonly WindowAction[] | undefined) => void;
}

/** A failed read is tried again after these waits (ms), then left: a read that fails while the window's document reloads, or
 *  while the core is busy, must not leave the picker on what it had when it mounted. */
/** The plans are read this often, as the sidebar's ring is. */
const PLAN_MS = 5 * 60_000;

export const LOAD_RETRY_MS: readonly number[] = [300, 900, 2700];

/** Reads something the composer shows, again whenever `deps` change.
 *  - The value already held stays while the next read runs (no blank between two reads).
 *  - A read that finishes after `deps` changed again is still used while nothing is held yet: the models list takes about
 *    a second on a busy core, and the session's status changes in that second, so throwing the first answer away doubled
 *    the wait (and kept doing so for as long as the status kept changing). Once a value is held, only the newest read counts.
 *  - A read that fails is tried again (LOAD_RETRY_MS), not swallowed into a picker that stays empty.
 *  - `of`: the session it is read for. Another one's is never shown in its place; its own, read before, is, until it is read again. */
function useLoad<T>(load: () => Promise<T> | undefined, deps: readonly unknown[], /** The box has nothing in its place until it is read. */ inSight = false, of?: string): T | undefined {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const held = useRef(new Map<string | undefined, T>());
  const [first, setFirst] = useState<"asked" | "over" | undefined>(undefined);
  useDrawing(inSight && first === "asked");
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (n: number): void => {
      const read = load();
      if (read !== undefined) setFirst((f) => f ?? "asked");
      read?.then(
        (v) => {
          setFirst("over");
          if (!live && held.current.has(of)) return;
          held.current.set(of, v);
          redraw();
        },
        () => {
          setFirst("over");
          const wait = LOAD_RETRY_MS[n];
          if (live && wait !== undefined) timer = setTimeout(() => attempt(n + 1), wait);
        },
      );
    };
    attempt(0);
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return held.current.get(of);
}

/** A faster mode's base model and the provider's word for it (`models.list`'s `variantOf`), read defensively. */
function variantOfListing(v: unknown): { variantOf?: { model: string; label: string } } {
  const o = v as { model?: unknown; label?: unknown } | undefined;
  return typeof o?.model === "string" && o.model.length > 0 && typeof o.label === "string" && o.label.length > 0 ? { variantOf: { model: o.model, label: o.label } } : {};
}

/** The catalog's models, read defensively: a qualified id, a label, the provider, the efforts. */
function modelsOf(catalog: unknown): ComposerModel[] {
  const list = (catalog as { models?: unknown[] } | undefined)?.models;
  if (!Array.isArray(list)) return [];
  return list.flatMap((m) => {
    const o = m as { id?: unknown; label?: unknown; name?: unknown; provider?: unknown; providerName?: unknown; plugin?: unknown; signedIn?: unknown; efforts?: unknown; defaultEffort?: unknown; variantOf?: unknown; endsOn?: unknown };
    if (typeof o.id !== "string") return [];
    const label = typeof o.label === "string" ? o.label : typeof o.name === "string" ? o.name : modelName(o.id);
    const provider = typeof o.providerName === "string" ? o.providerName : typeof o.provider === "string" ? o.provider : undefined;
    // A model a third-party plugin brings says which plugin it comes from; MOSS's own (the `moss` tree) don't.
    const from = typeof o.plugin === "string" && o.plugin.split("/")[0] !== "moss" ? o.plugin : undefined;
    const detail = from === undefined ? provider : provider === undefined ? S.modelFrom(from) : `${provider} · ${S.modelFrom(from)}`;
    const efforts = Array.isArray(o.efforts) ? o.efforts.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
    return [{
      id: o.id, label, ...(detail !== undefined ? { detail } : {}), ...(typeof o.signedIn === "boolean" ? { signedIn: o.signedIn } : {}),
      ...(efforts.length > 0 ? { efforts } : {}),
      ...(typeof o.defaultEffort === "string" && efforts.includes(o.defaultEffort) ? { defaultEffort: o.defaultEffort } : {}),
      ...variantOfListing(o.variantOf),
      ...(typeof o.endsOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.endsOn) ? { endsOn: o.endsOn } : {}),
    }];
  });
}

/** The agent's other selectable options (`models.list {session}`'s `options`), read defensively: a fixed list of values each. */
function optionsOf(catalog: unknown): { id: string; name: string; current?: string; values: { value: string; label: string }[] }[] {
  const list = (catalog as { options?: unknown[] } | undefined)?.options;
  if (!Array.isArray(list)) return [];
  return list.flatMap((o) => {
    const x = o as { id?: unknown; name?: unknown; current?: unknown; values?: unknown };
    if (typeof x.id !== "string" || !Array.isArray(x.values)) return [];
    const values = x.values.flatMap((v) => {
      const y = v as { value?: unknown; name?: unknown };
      return typeof y.value === "string" ? [{ value: y.value, label: typeof y.name === "string" && y.name !== "" ? y.name : y.value }] : [];
    });
    return values.length === 0 ? [] : [{ id: x.id, name: typeof x.name === "string" && x.name !== "" ? x.name : S.optionFallback(x.id), ...(typeof x.current === "string" ? { current: x.current } : {}), values }];
  });
}

/** A message carries at most this many pictures (the desktop app's own check): a coding session's, and any other. */
export const SESSION_PICTURES = 8;
export const MAX_PICTURES = SESSION_PICTURES;
/** One picture is at most this many bytes: what the engine takes in one request (the protocol's `STAGE_IMAGE_MAX_BYTES`, and the desktop
 *  app's `sendImages` bound). A larger one goes to a coding session as a file. */
export const MAX_PICTURE_BYTES = 6_094_848;

/** A message to a coding session carries at most this many files beside its pictures, each at most this big (the protocol's
 *  `PUT_FILES_MAX` and `PUT_FILE_MAX_BYTES`). */
export const MAX_FILES = 8;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

export type PictureMediaType = "image/png" | "image/jpeg" | "image/webp";

/** Whether these bytes begin as such a picture does. A name can say otherwise (a HEIC or a text called .jpg), and the engine refuses one
 *  named as another kind: such a file is no picture, whatever it is called. */
const beginsAsPicture = (b: Uint8Array): boolean =>
  (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) || (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) ||
  String.fromCharCode(...b.subarray(0, 4), ...b.subarray(8, 12)) === "RIFFWEBP";

/** The picture type a name (and, when the picker or clipboard gives one, a MIME type) is, or undefined when it is not a
 *  PNG, JPEG or WebP picture — the only kinds a message to a session can carry. */
export function pictureMediaType(name: string, type?: string): PictureMediaType | undefined {
  if (type === "image/png" || type === "image/jpeg" || type === "image/webp") return type;
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase();
  return ext === "png" ? "image/png" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : undefined;
}


/** A part of a page the person pointed at in the browser panel (that panel's `PointedPart`). */
export interface HandedPart { name: string; place: string; picture: Blob; words: { name: string; text: string } }

/** A session's folder as the person writes it: `~/projects/moss` for one in its computer's home. */
export const writtenPath = (root: string): string => (root.startsWith("home/") ? `~/${root.split("/").slice(2).join("/")}`.replace(/\/$/, "") : root);

/** What counts as full, and the room under it where the conversation is made short, in tokens. */
interface Place { limit: number; room: number }

/** `session.context`. */
type ContextRead = { used: number; tokens: number; window: number; place?: Place; at?: number; measured?: boolean; fill?: ContextFill; compacting?: "now" | "waits"; compactedAt?: number } | { reported: false } | null;
/** How often a conversation being made short is looked at. */
const COMPACTING_MS = 2_000;

/** What a coding session's box can do now (`session.offers`), read defensively. */
interface Offers {
  joins: boolean;
  compacts: boolean;
  /** The size it may reach before its agent makes it short; absent where nobody can say so. */
  compactAt?: { size: number | null; auto: Place; sizes: Place[] };
  /** Its folders beside its own; absent where it can't be given any. */
  folders?: string[];
  /** `session.changeFolder` works on it. */
  changesFolder?: true;
  /** Its agent has a plan mode. */
  plans?: true;
  /** One line for a level that means something else for its agent, in place of the level's own. */
  levelNotes?: Partial<Record<string, string>>;
  /** It can split a big task among many agents at once. */
  manyAgents?: { on: boolean; atOnce: number; helpers?: true };
  style?: { now: string; list: { name: string; description: string }[] };
  commands: { name: string; description: string; hint?: string; kind: "command" | "skill" }[];
  waiting: { seq: number; text: string; images: number; files: number }[];
}

/** A message's own words, without the marks that name what goes with it. */
const wordsOf = (text: string): string => text.replace(/(\s*\[(?:Image|File) #\d+\])+\s*$/, "").trim();

/** The last thing the agent said, out of a page of the session's record. */
export function lastAnswer(events: readonly Record<string, unknown>[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "assistant_message" && typeof e.text === "string" && e.text.trim() !== "") return e.text;
  }
  return undefined;
}

/** Tool events may fill whole pages after the last answer. Keep only one
 * page in memory and distinguish an incomplete look from no answer. */
export async function readLastAnswer(read: (page: { before?: number; limit: number }) => Promise<{ events: Record<string, unknown>[]; hasMore: boolean }>): Promise<string | undefined> {
  let before: number | undefined;
  for (let i = 0; i < 10; i++) {
    const page = await read({ ...(before === undefined ? {} : { before }), limit: 200 });
    const answer = lastAnswer(page.events);
    if (answer !== undefined || !page.hasMore) return answer;
    const first = page.events[0]?.seq;
    if (typeof first !== "number" || (before !== undefined && first >= before)) break;
    before = first;
  }
  throw new Error(S.copyLimited);
}

/** When a message was said, short: the time today, else the day. */
const shortTime = (at: number): string => {
  const d = new Date(at);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(windowLanguage(), { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(windowLanguage(), { day: "numeric", month: "short" });
};

/** Why a send didn't go, for the person: the engine's own sentence when the app marked one (a computer that is off, an older MOSS…), else
 *  the composer's line for the app's reason. */
function sendRefusal(err: unknown): string {
  const text = err instanceof Error ? err.message : "";
  // The desktop bridge adds a fixed prefix even when the window is in Japanese.
  if (text.endsWith("the engine said: This session is archived. Restore it first.")) return S.sendRefusedArchived;
  const at = text.indexOf(S.engineSaid);
  const said = at < 0 ? "" : text.slice(at + S.engineSaid.length).trim();
  return said !== "" ? S.sendRefusedBecause(saidWords(said)) : /isn't running/.test(text) ? S.sendRefusedStopped : /key press or click/.test(text) ? S.sendRefusedGesture : S.sendRefused;
}

/** How many of the skills used last are remembered. */
const RECENT_MAX = 12;
const RECENT = "moss.composer.skills";
/** The skills used last, by name, kept on this computer; a store that can't be read has none. */
const recentSkills = (): string[] => {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(RECENT) ?? "[]");
    return Array.isArray(kept) ? kept.filter((n): n is string => typeof n === "string").slice(0, RECENT_MAX) : [];
  } catch { return []; }
};
const usedSkill = (name: string): string[] => {
  const next = [name, ...recentSkills().filter((n) => n !== name)].slice(0, RECENT_MAX);
  try { localStorage.setItem(RECENT, JSON.stringify(next)); } catch { /* the menu keeps its own order for now */ }
  return next;
};

const NONE_TURNED: Readonly<Record<string, boolean>> = {};

export function ComposerEntry({ props }: { props: ComposerEntryProps }) {
  const api = usePluginApi();
  const host = useComposerHost();
  const core = useCore();
  const send = useUserSend();
  const { cards } = useApprovals();
  // The buttons plugins add under keys of their own (the spot's `*`), in its order. A voice plugin's own button
  // (its `voice` key, or a key naming talk) is the microphone: it stands before Stop and Send
  // whatever is in the box; every other added button keeps its place before it.
  const added = useSpotEntries("composer.action", "*", { bot: props.bot }).entries.filter((e) => e.key !== undefined);
  const isMicKey = (key: string): boolean => key === "voice" || key.includes("talk");
  const micEntries = added.filter((e) => e.key !== undefined && isMicKey(e.key));
  // And its `conversation` key is the wave that opens a talk, beside the microphone.
  const waveEntry = added.find((e) => e.key === "conversation");
  const addedEntries = added.filter((e) => e.key === undefined || (!isMicKey(e.key) && e.key !== "conversation"));
  // A pick changes the session's own model: the session is read again after it, so the label says what the next turn runs on.
  const [rev, setRev] = useState(0);
  const id = props.session;
  const shown = useRef(id);
  shown.current = id;
  const loadedSession = useLoad(() => api.sessions?.get?.(id), [api, id, rev], true, id);
  // Every session as the list has it, and its own changes as they come (`sessions.watch`): the box has the next one's from its first drawing, and an attach
  // mid-conversation moves the pill at once.
  const [, seen] = useReducer((n: number) => n + 1, 0);
  const views = useRef({ listed: new Map<string, SessionView>(), live: new Map<string, SessionView>() });
  useEffect(() => {
    let on = true;
    void Promise.resolve(api.sessions?.list?.()).then((all) => { if (!on || !Array.isArray(all)) return; for (const v of all) views.current.listed.set(v.id, v); seen(); }, () => undefined);
    const heard = (v: SessionView) => { views.current.live.set(v.id, v); if (v.id === shown.current) seen(); };
    const stop = api.sessions?.watch?.(heard);
    // A private chat is in no list and no watch: the app tells the window's own parts of it alone.
    const own = core?.on("session_changed", (e) => { const v = (e as { session?: SessionView }).session; if (v?.private === true) heard(v); });
    return () => { on = false; stop?.(); own?.(); };
  }, [api, core]);
  const session = views.current.live.get(id) ?? loadedSession ?? views.current.listed.get(id);
  const kind = session?.kind ?? props.sessionKind;
  // Read again as one of them comes, goes or changes.
  const [computersRev, setComputersRev] = useState(0);
  useEffect(() => api.computers?.watch?.(() => setComputersRev((n) => n + 1)), [api]);
  const computers = useLoad(() => api.computers?.list?.(), [api, computersRev], true);
  // Read again after a pick and when the session's state changes: its agent reports its options once it has started.
  const itsCatalog = useLoad(() => host?.models(), [host, id, rev, session?.status], true, id);
  // Until this session's is read: the models its agent offers there, as another session on it had them. Its options are its own.
  const shelf = useRef(new Map<string, unknown>());
  const agentAt = `${session?.computer}|${session?.backend}`;
  if (itsCatalog !== undefined && session !== undefined) shelf.current.set(agentAt, itsCatalog);
  const catalog: unknown = itsCatalog ?? shelf.current.get(agentAt);
  // The draft and what is attached are the person's, and stay with their session (unsent.ts). The draft outlives a reload of the window's document too
  // (installing or turning on a plugin with its own layer loads it again).
  const came = useCarried<CarriedUnsent>(`composer.unsent:${id}`, carryUnsent);
  useState(() => { if (came !== undefined) takeUnsent(came); });
  // A window that opens later has them too: from what the app kept on this computer, there before the box is first drawn.
  const stands = useKeptHere();
  const broughtTo = useRef<{ id: string; files: number; fileIds?: readonly string[] } | undefined>(undefined);
  if (broughtTo.current?.id !== id) {
    const here = stands.read(), box = here.boxes[id];
    bringBack(id, box, here.kept === true);
    broughtTo.current = { id, ...(box?.fileIds ? { fileIds: box.fileIds } : {}), files: unsentOf(id).files.some((f) => f.at !== undefined) ? 0 : box?.files ?? 0 };
  }
  const [draft, keepDraft] = useKept<string>(`composer.draft:${id}`, () => unsentOf(id).draft);
  const drawnFor = useRef<string | undefined>(undefined);
  if (drawnFor.current !== id) { drawnFor.current = id; if (unsentOf(id).draft !== draft) keepUnsent(id, { draft }); }
  const setDraft = useCallback((next: string | ((was: string) => string)): void => {
    const is = typeof next === "function" ? next(unsentOf(id).draft) : next;
    keepUnsent(id, { draft: is });
    if (shown.current === id) keepDraft(is);
  }, [id, keepDraft]);
  useFill(props.fill, setDraft);
  const [notice, setNotice] = useOwn<string | undefined>(id, undefined, { keep: true });
  // What each button gets: words of a plugin's (a dictation's) land where the cursor is.
  const field = useRef<HTMLTextAreaElement>(null);
  const insertHere = useWordsAtCursor(field, draft, setDraft);
  // Words said for this session are this session's, also when they come after the window went to another.
  const insert = useCallback((words: string): void => (shown.current === id ? insertHere(words) : setDraft((was) => placeWords(was, was.length, words).value)), [id, insertHere, setDraft]);
  // Words that come while the box is there (a project's suggestion) are gone on with at once.
  const begun = useRef(props.fill?.n);
  useEffect(() => { if (props.fill !== undefined && props.fill.n !== begun.current) field.current?.focus(); }, [props.fill?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  // What is attached with +, dropped or pasted: held here (bytes read at attach time, so the send stays inside its
  // own press), shown as chips by the composer, and sent with the words. Outside a coding session anything that is not a
  // PNG, JPEG or WebP picture is refused with a line; what is over the size or count bounds always is.
  // They are there again when the window loads anew.
  const [, drawFiles] = useReducer((n: number) => n + 1, 0);
  const held = useMemo(() => ({
    get current(): readonly HeldFile[] { return unsentOf(id).files; },
    set current(files: readonly HeldFile[]) { keepUnsent(id, { files }); drawFiles(); },
  }), [id]);
  const heldFiles = held.current;
  // A box that has gone (another page is shown) can still hear that its message was taken; the one drawn since then shows what is held now.
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);
  // Main clears only the saved draft that was sent. An unconditional blank save here could
  // erase a newer draft already written by the other window.
  const cleared = useRef<string | undefined>(undefined);
  useEffect(() => whenTaken((session) => { if (session === id) {
    if (unsentOf(id).draft === "" && !held.current.length) cleared.current = id;
    setDraft((d) => d); drawFiles();
  } }), [id, setDraft, held]);
  useEffect(() => { for (const f of heldFiles) if (f.data === undefined) void f.bytes.then((b) => { f.data = b; }, () => undefined); }, [heldFiles]);
  const takesFiles = kind === "coding";
  // The files that stood there come a moment after the words; until they are here nothing is said of the box, or they would be forgotten.
  // From the first draw, including when a previously seen session is already loaded. A send or a save of just the words would leave its files behind.
  const bringing = broughtTo.current;
  const coming = bringing.files > 0;
  useEffect(() => {
    if (!coming) return;
    let on = true;
    void stands.files(id).then((came) => {
      if (!on || bringing.files === 0) return;
      // One too large to go as a picture stood as a file (`take`), and stands as one again.
      bringFiles(id, came, (name, data) => (data.length > MAX_PICTURE_BYTES || !beginsAsPicture(data) ? undefined : pictureMediaType(name)));
      bringing.files = 0;
      drawFiles();
    });
    return () => { on = false; };
  }, [id, stands, bringing, coming]);
  // What stands in the box, for the next window: gone once it is sent or emptied, and never a private chat's.
  const leavesNothing = session === undefined || (session as { private?: boolean }).private === true;
  useLayerMessage((m) => {
    if (m.type !== "draft-sent" || m.session !== id || leavesNothing) return;
    const here = unsentOf(id);
    const ids = coming && !here.files.length ? bringing.fileIds : here.files.map((f) => f.at);
    if (here.draft !== m.words || !ids || ids.length !== m.files.length || !ids.every((at, i) => at === m.files[i])) return;
    bringing.files = 0;
    stands.cancelBox(id);
    cleared.current = id;
    wroteBox(id, "", []);
    setDraft("");
    held.current = [];
  });
  useEffect(() => {
    if (leavesNothing || coming) return;
    const retired = cleared.current === id;
    cleared.current = undefined;
    if (retired && draft === "" && !heldFiles.length) return;
    let on = true;
    const say = () => {
      if (!on) return;
      const at = heldFiles.flatMap((f) => f.at ?? []);
      stands.box(id, draft, at);
      wroteBox(id, draft, at);
    };
    say();
    const later = heldFiles.filter((f) => f.lies !== undefined && f.at === undefined);
    if (later.length > 0) void Promise.all(later.map((f) => f.lies!.then((at) => { if (at !== undefined) f.at = at; }))).then(say);
    return () => { on = false; };
  }, [id, draft, heldFiles, leavesNothing, coming, stands]);
  const [sending, setSending] = useOwn(id, false, { keep: true });
  const drop = useCallback((gone: (f: HeldFile) => boolean): void => {
    held.current = held.current.filter((f) => !gone(f));
  }, [held]);
  // A real drop reaches this page twice: once as `File`s (the composer's own drop) and once as grants (the preload
  // reads the dropped files' paths in main and tells the page). The same picture arriving by both doors within a
  // moment is one picture.
  const handedOver = useRef(new Map<string, number>());
  const most = takesFiles ? SESSION_PICTURES : MAX_PICTURES;
  const take = useCallback((items: { name: string; mediaType?: string; size?: number; previewUrl?: string; bytes: Promise<Uint8Array>; lies?: Promise<string | undefined> }[]): void => {
    const said: string[] = [];
    const say = (line: string): void => { if (!said.includes(line)) said.push(line); };
    const pictures = held.current.filter((f) => f.mediaType !== undefined).length;
    let room = most - pictures;
    let fileRoom = MAX_FILES - (held.current.length - pictures) - held.current.filter((f) => f.words !== undefined).length;
    const keep: HeldFile[] = [];
    for (const item of items) {
      let mediaType = pictureMediaType(item.name, item.mediaType);
      if (mediaType === undefined && !takesFiles) { say(S.attachPicturesOnly); continue; }
      if (mediaType !== undefined && takesFiles && item.size !== undefined && item.size > MAX_PICTURE_BYTES && item.size <= MAX_FILE_BYTES) {
        mediaType = undefined;
        say(S.attachPictureAsFile(item.name));
      }
      if (mediaType === undefined) {
        if (item.size === 0) { say(S.attachUnread(item.name)); continue; }
        if (item.size !== undefined && item.size > MAX_FILE_BYTES) { say(S.attachFileTooBig); continue; }
        if (fileRoom <= 0) { say(S.attachTooManyFiles); continue; }
        fileRoom--;
        const id = nextFileId();
        keep.push({ id, name: item.name, bytes: item.bytes, ...(item.lies !== undefined ? { lies: item.lies } : {}) });
        // A folder dropped on the box looks like a file until it is read.
        item.bytes.then((b) => b.length > 0, () => false).then((ok) => {
          if (ok || !held.current.some((f) => f.id === id)) return;
          drop((f) => f.id === id);
          setNotice(S.attachUnread(item.name));
        });
        continue;
      }
      if (item.size !== undefined && item.size > MAX_PICTURE_BYTES) { say(S.attachPictureTooBig); continue; }
      if (room <= 0) { say(S.attachTooManyPictures(most)); continue; }
      room--;
      const id = nextFileId();
      keep.push({ id, name: item.name, mediaType, ...(item.previewUrl !== undefined ? { previewUrl: item.previewUrl } : {}), bytes: item.bytes, ...(item.lies !== undefined ? { lies: item.lies } : {}) });
      item.bytes.then((b) => {
        if (beginsAsPicture(b) || !held.current.some((f) => f.id === id)) return;
        const files = held.current.filter((f) => f.mediaType === undefined || f.words !== undefined).length;
        if (b.length > 0 && takesFiles && files < MAX_FILES) held.current = held.current.map((f) => { if (f.id !== id) return f; const { mediaType: _, previewUrl: __, ...file } = f; return file; });
        else {
          drop((f) => f.id === id);
          setNotice(b.length === 0 ? S.attachUnread(item.name) : takesFiles ? S.attachTooManyFiles : S.attachPicturesOnly);
        }
      }, () => undefined);
    }
    if (keep.length > 0) held.current = [...held.current, ...keep];
    if (said.length > 0) setNotice(said.join(" "));
  }, [drop, held, setNotice, takesFiles]);
  const addFiles = useCallback((files: File[]): void => {
    const now = Date.now();
    for (const f of files) handedOver.current.set(`${f.name}:${f.size}`, now + 2_000);
    take(files.map((f) => {
      let previewUrl: string | undefined;
      if (pictureMediaType(f.name, f.type) !== undefined && f.size <= MAX_PICTURE_BYTES) try { previewUrl = URL.createObjectURL(f); } catch { previewUrl = undefined; }
      return { name: f.name, mediaType: f.type, size: f.size, ...(previewUrl !== undefined ? { previewUrl } : {}), bytes: f.arrayBuffer().then((b) => new Uint8Array(b)), lies: stands.file(f) };
    }));
  }, [stands, take]);
  // A part of a page: one picture in the box, its words beside it as a file. It waits for the person's own Send.
  const takePart = useCallback((part: HandedPart): boolean => {
    const pictures = held.current.filter((f) => f.mediaType !== undefined).length;
    const files = held.current.length - pictures + held.current.filter((f) => f.words !== undefined).length;
    if (!takesFiles) return false;
    if (pictures >= most || files >= MAX_FILES) { setNotice(pictures >= most ? S.attachTooManyPictures(most) : S.attachTooManyFiles); return true; }
    let previewUrl: string | undefined;
    try { previewUrl = URL.createObjectURL(part.picture); } catch { previewUrl = undefined; }
    held.current = [...held.current, {
      id: nextFileId(), name: part.name, place: part.place, mediaType: "image/png", ...(previewUrl !== undefined ? { previewUrl } : {}),
      bytes: part.picture.arrayBuffer().then((b) => new Uint8Array(b)), words: { name: S.numbered(part.words.name, held.current.filter((f) => f.words !== undefined).length), data: new TextEncoder().encode(part.words.text) },
    }];
    setNotice(undefined);
    field.current?.focus();
    return true;
  }, [held, setNotice, takesFiles]);
  const { onHanded } = props;
  useEffect(() => onHanded?.(takePart), [onHanded, takePart]);
  const addGrants = useCallback((grants: readonly unknown[]): void => {
    const now = Date.now();
    const items: { name: string; size?: number; previewUrl?: string; bytes: Promise<Uint8Array>; lies: Promise<string | undefined> }[] = [];
    for (const g of grants) {
      const grant = g as { token?: unknown; name?: unknown; kind?: unknown; size?: unknown };
      if (typeof grant.token !== "string" || typeof grant.name !== "string") continue;
      if (grant.kind !== "file") { if (takesFiles) setNotice(S.attachNoFolders); continue; }
      const size = typeof grant.size === "number" ? grant.size : undefined;
      const key = `${grant.name}:${size ?? ""}`;
      const until = handedOver.current.get(key);
      if (until !== undefined && until > now) { handedOver.current.delete(key); continue; }
      handedOver.current.set(key, now + 2_000);
      let url: string | undefined;
      try { url = api.files?.url?.(grant.token); } catch { url = undefined; }
      if (url === undefined) continue;
      items.push({ name: grant.name, ...(size !== undefined ? { size } : {}), previewUrl: url, lies: stands.file(grant.token), bytes: fetch(url).then((r) => { if (!r.ok) throw new Error("the file couldn't be read"); return r.arrayBuffer(); }).then((b) => new Uint8Array(b)) });
    }
    if (items.length > 0) take(items);
  }, [api, stands, setNotice, take, takesFiles]);
  // Files dropped on the page arrive as grants too (above): take those the composer's own drop didn't already bring.
  useEffect(() => api.files?.onDrop?.((grants) => addGrants(grants)), [api, addGrants]);
  // Files dropped on the app's icon or opened with it, for this session: asked for as the box opens, and when the app says there are some.
  const takeHanded = useCallback((): void => {
    const files = api.files as { handed?: (session: string) => Promise<unknown> } | undefined;
    if (id === undefined) return;
    void Promise.resolve(files?.handed?.(id)).then((r) => {
      const got = r as { grants?: unknown[]; refused?: string } | undefined;
      if (got?.grants !== undefined && got.grants.length > 0) { addGrants(got.grants); field.current?.focus(); }
      if (got?.refused !== undefined) setNotice(got.refused);
    }, () => undefined);
  }, [api, addGrants, id, setNotice]);
  useEffect(() => takeHanded(), [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayerMessage((m) => { if (m.type === "command" && m.name === "files-handed" && m.args?.session === id) takeHanded(); });
  const attach = useCallback((): void => {
    void Promise.resolve(api.files?.pickOpen?.({ multiple: true })).then(
      (r) => { if (r !== undefined && "grants" in r) addGrants(r.grants as unknown[]); },
      () => { if (!takesFiles) setNotice(S.attachPicturesOnly); },
    );
  }, [api, addGrants, setNotice, takesFiles]);
  const removeAttached = useCallback((id: string): void => drop((f) => f.id === id), [drop]);
  const where = session?.computer;
  const computer = computers?.find((c) => c.name === where);
  // Resolve the session's attachment by device, including a local attachment when there is a choice.
  const attachedComputer = session?.shellMode === "attached" && (kind === "coding" || kind === "agent")
    ? session.attachedComputer === undefined ? computer : computers?.find((c) => c.device === session.attachedComputer)
    : undefined;
  const attached = attachedComputer !== undefined && (computers?.length ?? 0) > 1
    ? {
        name: attachedComputer.name,
        kind: attachedComputer.kind,
        os: attachedComputer.os,
        hasDisplay: attachedComputer.hasDisplay,
        computers: (computers ?? []).map((c) => ({
          name: c.name,
          kind: c.kind,
          os: c.os,
          hasDisplay: c.hasDisplay,
          state: c.state,
          ...(c.device === attachedComputer.device ? { attached: true as const } : {}),
          ...(c.link === "self" || c.name === where ? { here: true as const } : {}),
        })),
      }
    : undefined;
  // A chat's folder is MOSS's own, under a name that says nothing: it isn't shown.
  const root = session?.chat === undefined ? session?.root : undefined;
  const place = root !== undefined || where !== undefined
    ? {
        ...(root !== undefined ? { folder: { name: root.split("/").filter(Boolean).pop() ?? root, path: root } } : {}),
        ...(session?.branch !== undefined ? { branch: session.branch } : {}),
        ...(where !== undefined ? { computer: { name: where, ...(computer?.kind !== undefined ? { kind: computer.kind } : {}), ...(computer?.hasDisplay !== undefined ? { hasDisplay: computer.hasDisplay } : {}) } } : {}),
      }
    : undefined;
  // A side chat only reads, where its session works: the session's composer has the level and the place.
  const beside = session?.sideOf !== undefined;
  const lead = props.lead === true;
  // The person speaks with a session aloud: this one or, said here too, another.
  const titleOf = useCallback(async (id: string) => (await api.sessions?.get?.(id))?.title, [api]);
  const talk = useTalkHere({
    core, session: props.session, can: kind === "coding" && !beside && waveEntry !== undefined, titleOf,
    ...(where !== undefined ? { environment: where } : {}), ...(props.onOpenSession !== undefined ? { onOpenSession: props.onOpenSession } : {}),
  });
  const running = session?.status === "prompting" || session?.status === "starting" || session?.status === "cancelling";
  // The person's Stop, in the box and at the top of the small window: when it wasn't taken, the box says so at once.
  const stop = useCallback(() => { setNotice(undefined); void host?.interrupt().catch(() => setNotice(S.stopFailed)); }, [host, setNotice]);
  const { onStop } = props;
  const canStop = running && host !== undefined;
  useEffect(() => {
    if (onStop === undefined || !canStop) return;
    onStop(stop);
    return () => onStop(undefined);
  }, [onStop, canStop, stop]);
  const cardPending = cards.some((c) => c.session === props.session);
  // Where the session can go on: the engine moves a coding session of the person's own that works here (no bot's task, no project's session without its project; a chat goes from its menu), so only that one's
  // environment name opens a menu. The page itself is the one the sidebar's menu opens.
  const call = useCallback((method: string, params: unknown) => (core!.call as (m: string, p: unknown) => Promise<unknown>)(method, params), [core]);
  const goTo = props.onOpenSession;
  const move = useMoveSession({ call: core ? call : undefined, aside: cardPending, onOpen: (id) => { if (id !== props.session) goTo?.(id); } });
  const own = core && goTo !== undefined && kind === "coding" && session !== undefined && session.bot === undefined && (session.project === undefined || session.project.id === session.id) && session.chat === undefined && session.archived !== true && computer?.link === "self";
  // A chat another environment runs says so over its box, with the button that brings it here.
  const self = computers?.find((c) => c.link === "self")?.name;
  const runsThere = core && goTo !== undefined && session?.chat !== undefined && !beside && session.archived !== true && self !== undefined && where !== undefined && where !== self;
  const [copying, setCopying] = useOwn<{ busy: boolean; refused?: string }>(id, { busy: false });
  const copyWords = () => {
    setCopying({ busy: true });
    call("session.moveCopy", { id: props.session }).then((r) => { setCopying({ busy: false }); const id = (r as { id?: unknown }).id; if (typeof id === "string") goTo?.(id); },
      (err: unknown) => setCopying({ busy: false, refused: err instanceof Error && err.message !== "" ? errorWords(err) : "" }));
  };
  const folderName = root?.split("/").filter(Boolean).pop();
  const begin = kind === "coding" && props.onNewSession !== undefined && where !== undefined && folderName !== undefined
    ? (name?: string) => props.onNewSession!({ computer: name ?? where, folder: folderName }) : undefined;
  const others = (computers ?? []).filter((c) => c.name !== where && c.kind !== "phone")
    .map((c) => ({ name: c.name, ...(c.kind !== undefined ? { kind: c.kind } : {}), ...(c.hasDisplay !== undefined ? { hasDisplay: c.hasDisplay } : {}), ...(c.state === "online" || c.link === "self" ? {} : { off: S.environmentOff }) }));
  const moves = own === true && others.length > 0;
  const environments: ComposerProps["environments"] = !moves && begin === undefined ? undefined : {
    others,
    ...(moves ? { onContinue: (name: string) => move.open(props.session, session?.title?.trim() || S.thisSession, name, session?.project !== undefined ? "project" : false) } : {}),
    ...(begin !== undefined ? { onNew: begin } : {}),
  };
  const current = session?.model;
  const effort = session?.effort;
  const models = modelsOf(catalog);
  const currentModel = models.find((m) => m.id === current);
  const options = host === undefined ? [] : optionsOf(catalog);
  // What its agent takes and which messages wait: read again as a turn begins and ends, as a message starts or stops waiting, and with the menu.
  const [asked, setAsked] = useState(0);
  const again = useCallback(() => setAsked((n) => n + 1), []);
  const offers = useLoad<Offers>(() => (host && kind === "coding" ? core?.call("session.offers", { id: props.session }) as Promise<Offers> | undefined : undefined), [core, props.session, kind, session?.status, (session as { queued?: number } | undefined)?.queued, asked], false, props.session);
  // The agent's own name, for what waits for it and what is its own.
  const backends = useLoad(() => (kind === "coding" ? core?.call("agent.backends", {}) : undefined), [core, kind]);
  const agentName = session?.backend === undefined || session.backend === "moss-code" ? undefined : backends?.backends?.find((b: { id: string }) => b.id === session.backend)?.name;
  // What went with a message that waits, while this window is open: it comes back with the words.
  const went = useRef<{ session: string; seq: number; words: string; files: readonly HeldFile[] }[]>([]);
  const [recent, setRecent] = useState(recentSkills);
  /** The person's words to the session, as they are (an agent's own command, a skill): a no puts them back in the box. */
  const say = (text: string, wait?: true): void => {
    setNotice(undefined);
    send?.({ session: props.session }, { text, ...(wait ? { wait } : {}) }).catch((err: unknown) => { setDraft((d) => (d === "" ? text : d)); setNotice(sendRefusal(err)); });
  };
  const waiting: ComposerWaiting[] = (offers?.waiting ?? []).map((w) => {
    const attachments = w.images + w.files;
    const kept = went.current.find((x) => x.session === id && x.seq === w.seq);
    const words = kept?.words ?? (attachments === 0 ? w.text : wordsOf(w.text));
    const act = (method: "session.takeBack" | "session.sendWaiting", then?: () => void) => (): Promise<boolean> | undefined => {
      setNotice(undefined);
      return core?.call(method, { id: props.session, seq: w.seq }).then(() => {
        if (kept) went.current = went.current.filter((x) => x !== kept);
        then?.();
        return true;
      }, (err: unknown) => { setNotice(/isn't waiting/.test(refusalText(err)) ? S.waitingGone : refusalText(err)); return false; }).finally(again);
    };
    return {
      id: String(w.seq), text: words === "" ? w.text : words, attachments,
      onSendNow: act("session.sendWaiting"),
      onTakeBack: act("session.takeBack"),
      ...(attachments === 0 || kept !== undefined ? { onEdit: act("session.takeBack", () => {
        setDraft((d) => (d.trim() === "" ? words : `${words}\n\n${d}`));
        // Sending released the old previews. Give each picture back its own live address.
        if (kept !== undefined && kept.files.length > 0) held.current = [...kept.files.map((f) =>
          f.mediaType === undefined || f.data === undefined ? f : { ...f, previewUrl: URL.createObjectURL(new Blob([f.data as Uint8Array<ArrayBuffer>], { type: f.mediaType })) }
        ), ...held.current];
        if (shown.current === id) requestAnimationFrame(() => field.current?.focus());
      }) } : {}),
    };
  });
  const [commands, setCommands] = useState<SlashCommand[] | undefined>(undefined);
  const [slashAsked, setSlashAsked] = useState(0);
  const [slashResult, setSlashResult] = useOwn<ComposerSlash["result"]>(id, undefined, { keep: true });

  // A composer whose command list the app refuses (its plugin holds no `commands.run`) has no slash menu: a `/` line is
  // plain text it sends like any other.
  const [noCommands, setNoCommands] = useState(false);
  const said = (name: string, text: string, refused = false): void => setSlashResult({ name, text, refused });
  const does = (name: string, call: () => Promise<unknown> | undefined, done?: string | ((answer: unknown) => string | undefined)): void => {
    setSlashResult(undefined);
    call()?.then((answer) => { const words = typeof done === "function" ? done(answer) : done; if (words !== undefined) said(name, words); }, (err: unknown) => said(name, refusalText(err, Infinity), true));
  };
  const mod = /mac/i.test(globalThis.navigator?.platform ?? "") ? "\u2318" : "Ctrl+";
  const itsCompact = offers?.commands.find((c) => c.name === "compact" && c.kind === "command");
  const windowDoes = props.actions?.() ?? [];
  // Another folder, chosen in the app's own dialog; for a session that runs on another environment, among that one's folders, in a menu here. The
  // ones it has are taken back in the same menu.
  const folders = offers?.folders;
  const runsHere = computer?.link === "self";
  const [looking, setLooking] = useOwn<{ list?: FolderList; word: string; /** The one it goes on in, not one more. */ change?: true } | undefined>(id, undefined);
  const adds = (p: Promise<unknown> | undefined, change?: true): void => {
    p?.then((got) => { const name = (got as { name?: string } | undefined)?.name; if (name !== undefined) said("add-dir", change ? S.folderChanged(name) : S.folderAdded(name)); }, (err: unknown) => said("add-dir", refusalText(err), true)).finally(again);
  };
  const look = (at?: string, change?: true): void => {
    setLooking({ word: "", ...(change ? { change } : {}) });
    core?.call("agent.folders", { computer: where!, for: "session.addFolder", ...(at !== undefined ? { at } : {}) }).then((r: FolderList & { refused?: { why: string } }) => {
      if (r.refused !== undefined) throw new Error(saidWords(r.refused.why));
      setLooking((was) => (was === undefined ? was : { ...was, list: r }));
    }).catch((err: unknown) => { setLooking(undefined); said("add-dir", refusalText(err), true); });
  };
  const addFolder = () => {
    setSlashResult(undefined);
    if (runsHere) adds(core?.call("session.addFolder", { id: props.session }));
    else look();
  };
  const changeFolder = () => {
    setSlashResult(undefined);
    if (runsHere) adds(core?.call("session.changeFolder", { id: props.session }), true);
    else look(undefined, true);
  };
  const give = (f: { token: string }) => () => { setLooking(undefined); adds(core?.call(looking?.change ? "session.changeFolder" : "session.addFolder", { id: props.session, folder: f.token }), looking?.change); };
  const list = looking?.list;
  const folderMenu: ComposerFolders | undefined = looking && {
    environment: where!, ...(looking.change ? { change: true } : {}), word: looking.word, onWord: (word) => setLooking({ ...looking, word }), onClose: () => setLooking(undefined),
    ...(list?.folder !== undefined ? { name: list.folder.name, onAdd: give(list.folder), onUp: () => look(list.up, looking.change) } : {}),
    ...(list?.more ? { more: true } : {}),
    inside: list?.folders.map((f) => ({ name: f.name, onOpen: () => look(f.token, looking.change) })),
    recent: (list?.recent ?? []).map((f) => ({ name: f.name, ...(f.branch !== undefined ? { branch: f.branch } : {}), onAdd: give(f) })),
  };
  // The files before an earlier message: which there are is read as a turn begins and ends and as the menu opens, what one does before the person says yes.
  const points = useLoad<{ git: boolean; points: { id: string; at: number; text: string }[] }>(() => (kind === "coding" ? core?.call("session.points", { id: props.session }) as Promise<never> | undefined : undefined), [core, props.session, kind, session?.status, slashAsked], false, id);
  const [goingBack, setGoingBack] = useOwn<{ point: string; to: string; now?: string; files?: ComposerGoBack["files"]; total: number; after: number; large: readonly string[]; largeTotal: number; busy: boolean } | undefined>(id, undefined);
  const notBack = (err: unknown): void => { setGoingBack(undefined); said("rewind", refusalText(err), true); };
  const lookBack = (point: string, to: string): void => {
    setSlashResult(undefined);
    setGoingBack({ point, to, total: 0, after: 0, large: [], largeTotal: 0, busy: false });
    core?.call("session.pointLook", { id: props.session, point }).then((l: { now: string; files: ComposerGoBack["files"]; total: number; after: number; large: readonly string[]; largeTotal: number }) => setGoingBack((g) => (g?.point === point ? { ...g, ...l } : g)), notBack);
  };
  const goBack: ComposerGoBack | undefined = goingBack && {
    to: goingBack.to, files: goingBack.files, total: goingBack.total, after: goingBack.after, large: goingBack.large, largeTotal: goingBack.largeTotal, busy: goingBack.busy,
    onLeave: () => { setGoingBack(undefined); requestAnimationFrame(() => field.current?.focus()); },
    onGo: () => {
      setGoingBack({ ...goingBack, busy: true });
      core?.call("session.goBack", { id: props.session, point: goingBack.point, now: goingBack.now! }).then(() => { setGoingBack(undefined); said("rewind", S.wentBack); }, notBack);
    },
  };
  const whyNoBack = points === undefined ? undefined : !points.git ? S.goBackNoGit : points.points.length === 0 ? S.goBackEmpty : running ? S.goBackWorking : undefined;
  const entries: SlashEntry[] = kind !== "coding" || core === undefined ? [] : [
    ...(offers?.compacts || itsCompact ? [{ id: "compact", name: "compact", title: COMMAND_TITLES.compact, about: COMMAND_WORDS.compact, setting: true, words: ["summarize"], ...(offers?.compacts ? {} : { reads: true as const }), run: (rest: string) => {
      if (!offers?.compacts) return say(rest === "" ? "/compact" : `/compact ${rest}`, true);
      said("compact", S.compacting);
      core.call("session.compact", { id: props.session }).then(() => said("compact", S.compacted), (err: unknown) => said("compact", refusalText(err), true));
    } }] : []),
    // What the agent started runs beside the session, in the window's own list of tasks.
    ...(windowDoes.flatMap((a) => (a.name === "tasks" ? [{ id: "agents", name: "agents", about: COMMAND_WORDS.agents, words: ["subagents"], run: () => a.run() }] : []))),
    ...(props.onSideChat !== undefined || props.sideChatOff !== undefined ? [{ id: "btw", name: "btw", about: COMMAND_WORDS.btw, words: ["side chat"], takes: TAKES.btw, ...(props.onSideChat === undefined ? { unavailable: props.sideChatOff } : { run: (rest: string) => props.onSideChat!(rest) }) }] : []),
    ...(props.onFork !== undefined || props.forkOff !== undefined ? [{ id: "fork", name: "fork", about: COMMAND_WORDS.fork, words: ["branch off"], ...(props.onFork === undefined ? { unavailable: props.forkOff } : { run: () => props.onFork!() }) }] : []),
    ...(offers?.style !== undefined ? [{ id: "output-style", name: "output-style", about: COMMAND_WORDS["output-style"], words: ["answer style", "tone"], choices: () => [{ rows: offers.style!.list.map((s) => ({
      key: s.name, label: s.name, about: s.description, checked: s.name === offers.style!.now,
      pick: () => does("output-style", () => core.call("session.setStyle", { id: props.session, style: s.name }).finally(again), S.styleSet(s.name)),
    })) }] }] : []),
    // A side chat only reads: nothing of its own to take back, and no folders to give it.
    ...(points !== undefined && !beside ? [{ id: "rewind", name: "rewind", about: COMMAND_WORDS.rewind, words: ["undo", "checkpoint"], ...(whyNoBack !== undefined ? { unavailable: whyNoBack } : {
      choices: () => [{ rows: points.points.map((p) => ({ key: p.id, label: p.text === "" ? S.goBackPicture : p.text, value: shortTime(p.at), ...(p.text.length > 22 ? { about: p.text } : {}), pick: () => lookBack(p.id, p.text) })) }],
    }) }] : []),
    ...(folders !== undefined && !beside ? [{ id: "add-dir", name: "add-dir", about: COMMAND_WORDS["add-dir"], words: ["folder", "directory"], ...(folders.length === 0 ? { run: addFolder } : {
      choices: () => [
        { rows: [{ key: "add", label: S.addFolder, pick: addFolder }] },
        { title: S.moreFolders, rows: folders.map((f) => ({ key: f, label: writtenPath(f), value: S.takeFolder, pick: () => { does("add-dir", () => core.call("session.removeFolder", { id: props.session, folder: f }).finally(again), S.folderTaken(f.slice(f.lastIndexOf("/") + 1))); } })) },
      ],
    }) }] : []),
    // The page is about MOSS's own agent; another has a memory of its own, and its own command for it.
    ...(props.onOpenMemory !== undefined && session?.backend === "moss-code" ? [{ id: "memory", name: "memory", about: COMMAND_WORDS.memory, words: ["instructions", "notes"], run: () => props.onOpenMemory!() }] : []),
    { id: "clear", name: "clear", about: COMMAND_WORDS.clear, words: ["new", "reset"], run: () => does("clear", () => core.call("session.startOver", { id: props.session }), (r) => (r as { note?: string } | undefined)?.note) },
    { id: "copy", name: "copy", about: COMMAND_WORDS.copy, run: () => does("copy", async () => {
      const sessions = api.sessions;
      if (!sessions?.history) throw new Error(S.copyLimited);
      const text = await readLastAnswer(page => sessions.history(props.session, page));
      if (text === undefined) throw new Error(S.nothingToCopy);
      if (!(await copyText(text))) throw new Error(notCopied());
    }, S.copied) },
    { id: "export", name: "export", about: COMMAND_WORDS.export, words: ["save"], run: () => does("export", () => core.call("session.export", { id: props.session })) },
    { id: "rename", name: "rename", about: COMMAND_WORDS.rename, words: ["title"], takes: TAKES.rename, run: (rest) => {
      // With no name yet the line stays, waiting for one.
      if (rest === "") { setDraft("/rename "); said("rename", S.renameNeeds, true); return; }
      if (rest.length > 200) { setDraft("/rename " + rest); said("rename", S.renameLong, true); return; }
      does("rename", () => core.call("session.organize", { id: props.session, edit: { title: rest } }));
    } },
    // The window's own, but for those the box has itself.
    ...windowDoes.flatMap((a): SlashEntry[] => (a.name === undefined || a.name === "plugins" ? [] : [{
      id: `window:${a.id}`, name: a.name, about: a.about, words: a.words ?? [], ...(a.takes !== undefined ? { takes: a.takes } : {}), ...(a.unavailable !== undefined ? { unavailable: a.unavailable } : {}), run: a.run,
    }])),
    { id: "help", name: "help", about: COMMAND_WORDS.help, words: ["keys", "shortcuts"], choices: () => [{ rows: keyRows(mod, offers === undefined ? undefined : offers.joins ? "joins" : "waits").map(([label, value]) => ({ key: label, label, value })) }] },
    ...(offers?.commands ?? []).filter((c) => c !== itsCompact).map((c): SlashEntry => ({
      id: `${c.kind}:${c.name}`, name: c.name, about: c.description,
      ...(c.kind === "skill" ? { skill: true, takes: c.hint ?? TAKES.skill } : { agent: true, ...(agentName !== undefined ? { whose: agentName } : {}), ...(c.hint !== undefined ? { takes: c.hint } : {}) }),
      run: (rest) => {
        if (c.kind === "skill") setRecent(usedSkill(c.name));
        // Its own command is the agent's only as a message of its own, never inside a running turn.
        say(rest === "" ? `/${c.name}` : `/${c.name} ${rest}`, c.kind === "command" ? true : undefined);
      },
    })),
  ];
  const slash: ComposerSlash | undefined =
    host !== undefined && !noCommands
      ? {
          commands,
          entries,
          recent,
          ...(goBack !== undefined ? { goBack } : {}),
          ...(folderMenu !== undefined ? { folders: folderMenu } : {}),
          onOpen: () => {
            again();
            setSlashAsked((n) => n + 1);
            setCommands(undefined);
            void Promise.resolve().then(() => host.commands!()).then(
              (r) => setCommands((Array.isArray(r?.commands) ? r.commands : []).filter((c) => inScope(c, kind))),
              () => {
                setCommands([]);
                // A coding session's menu has the session's own commands all the same.
                if (kind !== "coding") setNoCommands(true);
              },
            );
          },
          onRun: (command, rest, display) => {
            const args = argsFor(command.args, rest, display);
            if (!args.ok) {
              setSlashResult({ name: display, text: args.why, refused: true });
              return;
            }
            setSlashResult(undefined);
            const ran = draft;
            // Called inside the key press or click: the host counts it as the user's only then.
            host.runCommand!(command.name, args.args).then(
              (r) => {
                setSlashResult({ name: display, text: resultText(r?.result, Infinity), refused: false });
                // The line went to the plugin; anything typed since stays.
                setDraft((d) => (d === ran ? "" : d));
              },
              (err: unknown) => setSlashResult({ name: display, text: refusalText(err, Infinity), refused: true }),
            );
          },
          ...(slashResult ? { result: slashResult } : {}),
          onDismissResult: () => setSlashResult(undefined),
        }
      : undefined;

  // A coding session on an agent that was started on its own default has no model of its own yet: the picker still lists
  // what the agent offers (`models.list {session}`: the models its agent reported, or its list as known), and the pill
  // says so. A pick takes through `session.setModel`, and a refusal shows as it does for any model.
  const model: ComposerModelChoice | undefined =
    host && (current || (kind === "coding" && models.length > 0))
      ? {
          model: current ?? "",
          ...(effort ? { effort } : {}),
          models: current === undefined || models.some((m) => m.id === current) ? models : [{ id: current, label: modelName(current) }, ...models],
          ...(currentModel?.efforts ? { efforts: currentModel.efforts } : {}),
          ...(currentModel?.defaultEffort ? { defaultEffort: currentModel.defaultEffort } : {}),
          onChange: ({ model: next, effort: asked }) => {
            // The core's composer spot decides what a switch is (a bot's user layer, or the session's own model).
            setNotice(undefined);
            // A level goes with the model only when that model takes it; one that doesn't gets its own default.
            const to = models.find((m) => m.id === next);
            const nextEffort = to?.efforts !== undefined && asked !== undefined && !to.efforts.includes(asked) ? to.defaultEffort : asked;
            host.setModel(next, nextEffort).then(() => setRev((n) => n + 1), (err: unknown) => setNotice(reasonOr(err, S.modelRefused)));
          },
        }
      : undefined;

  // How full the context is, read again as a turn begins and ends; an agent that reports none has no meter. What fills it only once the card was
  // opened. While the conversation is made short it is looked at again until that is done.
  const [filling, setFilling] = useOwn(id, 0);
  const [looked, setLooked] = useState(0);
  const context = useLoad<ContextRead>(() => (host && kind === "coding" ? core?.call("session.context", { id: props.session, ...(filling > 0 ? { parts: true } : {}) }) as Promise<ContextRead> | undefined : undefined), [core, props.session, kind, session?.status, filling, looked], true, props.session);
  const full = context && "used" in context ? context : undefined;
  const [pressed, setPressed] = useOwn<"now" | "waits" | undefined>(id, undefined, { keep: true });
  const compacting = full?.compacting ?? pressed;
  useEffect(() => {
    if (compacting === undefined) return;
    const t = setInterval(() => setLooked((n) => n + 1), COMPACTING_MS);
    return () => clearInterval(t);
  }, [compacting === undefined]); // eslint-disable-line react-hooks/exhaustive-deps
  // The size chosen counts at once in the card; the turn that runs goes on as it began.
  const [chosen, setChosen] = useOwn<{ size: number | null } | undefined>(id, undefined);
  const [chosenLate, setChosenLate] = useOwn(id, false);
  useEffect(() => { if (!running) setChosenLate(false); }, [running]);
  const sizes = beside ? undefined : offers?.compactAt;
  const size = chosen !== undefined ? chosen.size : sizes?.size ?? null;
  const reach = sizes === undefined ? full?.place : size === null ? sizes.auto : sizes.sizes.find((p) => p.limit === size) ?? full?.place;
  const limit = reach?.limit ?? full?.window ?? 0;
  const used = full === undefined || limit <= 0 ? undefined : Math.min(1, full.tokens / limit);
  // Many agents at once: a switch in the model's menu. The switch moves at the press; what the engine says after it holds. Not while it plans: a plan
  // is one agent's work.
  const [manyOn, setManyOn] = useOwn<boolean | undefined>(id, undefined);
  useEffect(() => { setManyOn(undefined); }, [offers]);
  const many = beside || session?.planning !== undefined || offers?.manyAgents === undefined ? undefined : {
    on: manyOn ?? offers.manyAgents.on, atOnce: offers.manyAgents.atOnce, ...(offers.manyAgents.helpers === true ? { helpers: true } : {}),
    ...((session?.level ?? computer?.level) === "ask" ? { asks: true } : {}),
    onSwitch: (on: boolean) => {
      setManyOn(on);
      setNotice(undefined);
      core?.call("session.setManyAgents", { id: props.session, on }).catch((err: unknown) => { setManyOn(undefined); setNotice(refusalText(err)); }).finally(again);
    },
  };
  const choose = (next: number | null): void => {
    setChosen({ size: next });
    setChosenLate(running);
    setSlashResult(undefined);
    core?.call("session.setCompactAt", { id: props.session, size: next }).catch((err: unknown) => said("context", refusalText(err), true)).finally(() => { again(); setLooked((n) => n + 1); });
  };
  // What the engine says after it holds.
  useEffect(() => { setChosen(undefined); }, [offers]);
  const compactHere = (): void => {
    setPressed(running ? "waits" : "now");
    setSlashResult(undefined);
    core?.call("session.compact", { id: props.session }).catch((err: unknown) => said("compact", refusalText(err), true)).finally(() => { setPressed(undefined); setLooked((n) => n + 1); });
  };
  const branches: ComposerBranches | undefined = core && kind === "coding" && (session?.branch !== undefined || session?.repository !== undefined) ? {
    read: () => core.call("session.branches", { id: props.session }).then((b) => b.branches),
    onSwitch: (branch, create) => { setNotice(undefined); core.call("session.switchBranch", { id: props.session, branch, ...(create ? { create } : {}) }).catch((err: unknown) => setNotice(refusalText(err))); },
    onCopy: (branch) => void copyText(branch).then((ok) => { if (!ok) said("copy", notCopied(), true); }),
  } : undefined;

  // Read again as its menu opens: a plugin may have come, gone or been turned off elsewhere.
  const [switched, setSwitched] = useState(0);
  const connectors = useLoad(() => (kind === "coding" && props.onOpenPlugins !== undefined ? core?.call("session.connectors", { id: props.session }) : undefined), [core, props.session, kind, switched, asked], false, id);
  // A press shows at once; what the engine says after it holds.
  const [turned, setTurned] = useOwn<Readonly<Record<string, boolean>>>(id, NONE_TURNED);
  useEffect(() => { setTurned(NONE_TURNED); }, [connectors]); // eslint-disable-line react-hooks/exhaustive-deps
  const plugins: ComposerProps["plugins"] = kind === "coding" && props.onOpenPlugins !== undefined ? {
    list: (connectors?.items ?? []).map((c: { plugin: string; name: string; needSignIn: boolean; off?: boolean }) => ({ id: c.plugin, name: c.name, needSignIn: c.needSignIn, off: turned[c.plugin] === undefined ? c.off === true : !turned[c.plugin] })),
    onOpen: props.onOpenPlugins,
    onSwitch: (id, on) => {
      setNotice(undefined);
      setTurned((t) => ({ ...t, [id]: on }));
      core?.call("session.setPlugin", { id: props.session, plugin: id, on }).catch((err: unknown) => setNotice(refusalText(err))).finally(() => setSwitched((n) => n + 1));
    },
  } : undefined;

  // The folder's menu: on this computer it opens in the file manager; its repository is what the session's changes name.
  const openLink = useOpenLink();
  const here = computer?.link === "self";
  const repository = useLoad(() => (kind === "coding" && root !== undefined ? core?.call("session.changes", { id: props.session }).then((c) => c?.repository) : undefined), [core, props.session, kind, root], false, id);
  const folder: ComposerProps["folder"] = core && kind === "coding" && root !== undefined ? {
    ...(here ? { onShow: () => { setNotice(undefined); core.call("session.folderOpen", { id: props.session }).catch((err: unknown) => setNotice(refusalText(err))); } } : {}),
    ...(repository !== undefined && /^[\w.-]+\/[\w.-]+$/.test(repository) ? { repository: { name: repository, onOpen: () => void openLink(`https://github.com/${repository}`).catch(() => false) } } : {}),
    onCopyPath: () => void copyText(writtenPath(root)).then((ok) => { if (!ok) said("copy", notCopied(), true); }),
    ...(props.onOpenPanel !== undefined ? { onTerminal: () => props.onOpenPanel!("terminal") } : {}),
  } : undefined;

  // The window's search lists this session's own too. One with choices opens the menu here, at them.
  const levelNow = session?.planning !== undefined ? PLAN_LEVEL.id : session?.level ?? computer?.level;
  const [openSetting, setOpenSetting] = useOwn<ComposerProps["openSetting"]>(id, undefined);
  const openAt = (name: "model" | "effort" | "permissions") => () => {
    if (unsentOf(id).draft !== "") return setOpenSetting({ menu: name === "permissions" ? "level" : name });
    setDraft(`/${name} `);
    requestAnimationFrame(() => { const el = field.current; el?.focus(); el?.setSelectionRange(el.value.length, el.value.length); });
  };
  const handed: WindowAction[] = [
    ...(model ? [{ id: "model", value: modelName(current ?? "") || S.defaultModel, setting: true as const, run: openAt("model") }] : []),
    ...(model?.efforts?.length ? [{ id: "effort", ...((effort ?? model.defaultEffort) !== undefined ? { value: effortName((effort ?? model.defaultEffort)!) } : {}), setting: true as const, run: openAt("effort") }] : []),
    ...(kind === "coding" && host !== undefined && levelNow !== undefined ? [{ id: "permissions", value: (session?.chat !== undefined ? CHAT_LEVEL_WORDS : LEVEL_WORDS)[levelNow]?.short ?? levelNow, setting: true as const, run: openAt("permissions") }] : []),
    ...entries.filter((e) => ["compact", "clear", "copy", "export", "fork"].includes(e.id) && e.unavailable === undefined && e.run !== undefined).map((e) => ({ id: e.id, words: e.words, run: () => e.run!("") })),
  ].map((a) => ({ about: COMMAND_WORDS[a.id as keyof typeof COMMAND_WORDS], title: ACTION_TITLES[a.id]!, name: a.id, ...a }));
  const latest = useRef(handed);
  latest.current = handed;
  const { onActions } = props;
  const handedKey = JSON.stringify(handed.map((a) => [a.id, "value" in a ? a.value : ""]));
  useEffect(() => {
    onActions?.(latest.current.map((a) => ({ ...a, run: (rest?: string) => latest.current.find((x) => x.id === a.id)?.run(rest) })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onActions, handedKey]);
  useEffect(() => () => onActions?.(undefined), [onActions]);

  const compactNow = (() => { const e = entries.find((x) => x.id === "compact" && x.unavailable === undefined); return e?.run === undefined ? undefined : () => e.run!(""); })();

  // The plan of the agent the session runs on, as the person's own app here told MOSS; another environment's agent has its plan there.
  const [plans, setPlans] = useState<readonly PlanReading[]>([]);
  const [away, setAway] = useState(readAway);
  const planOf = kind === "coding" && computer?.link === "self" ? session?.backend : undefined;
  useEffect(() => {
    if (core === undefined || planOf === undefined || planOf === "moss-code") return setPlans([]);
    let live = true;
    const read = () => void core.call("usage.plans", {}).then((r) => { if (live) setPlans(r.readings); }, () => undefined);
    read();
    const again = setInterval(read, PLAN_MS);
    return () => { live = false; clearInterval(again); };
  }, [core, planOf, running]);
  const note = planOf === undefined || where === undefined ? undefined : planNote(plans, { source: planOf, computer: where, now: Date.now() });

  // The box's hint: what this session, its agent and this window can do now, in the order a new session sees them.
  const joining = useRef(0);
  const has = (id: string) => entries.some((e) => e.id === id && e.unavailable === undefined);
  const cramped = used !== undefined && percent(used) >= FULL && has("compact");
  // While a card waits the box says so.
  const can: HintId[] = kind !== "coding" || host === undefined ? [] : cardPending ? ["card"] : [
    ...(cramped ? ["compact" as const] : []),
    ...(!running ? [
      ...(slash ? ["commands" as const] : []), ...(takesFiles ? ["attach" as const] : []), ...(has("rewind") ? ["rewind" as const] : []),
      ...(has("window:panel-diff") && !beside ? ["diff" as const] : []), ...(has("add-dir") ? ["add-dir" as const] : []),
    ] : offers === undefined ? [] : [offers.joins ? "queue" as const : "queue-only" as const, ...(has("btw") ? ["btw" as const] : []), "stop" as const]),
  ];
  // (A chat's box just says Reply, but for a context that is nearly full.)
  const hint = useHint(props.session, `${running ? "works" : "rests"} ${joining.current}`, can);
  // What the person might write next, once the agent has answered (`session.nextMessages`): asked for the conversation on screen alone,
  // with an empty box, never in a side chat, and never while the switch in Settings is off. A press puts one into the box; it sends nothing.
  const [suggests, setSuggests] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const read = () => void Promise.resolve(api.settings?.get?.<boolean>("nextMessages")).then((v) => live && setSuggests(v !== false), () => live && setSuggests(false));
    read();
    const stop = api.settings?.watch?.("nextMessages", read);
    return () => { live = false; stop?.(); };
  }, [api]);
  const [inSight, setInSight] = useState(() => document.visibilityState !== "hidden");
  useEffect(() => {
    const look = () => setInSight(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  const [next, setNext] = useState<{ session: string; messages: string[] } | undefined>(undefined);
  // The card its agent left as it ended its turn. An answer on it goes as the person's own words do, from inside the press.
  const closing = kind === "coding" && !beside && props.task !== true ? session?.closing : undefined;
  const [answering, setAnswering] = useOwn<string | undefined>(id, undefined);
  const answerClosing = (card: string, words: string): void => {
    if (!send) return;
    setNotice(undefined);
    setAnswering(card);
    send({ session: id }, { text: words }).then(() => { if (shown.current === id) field.current?.focus(); }, (err: unknown) => { setAnswering(undefined); setNotice(sendRefusal(err)); });
  };
  const rests = kind === "coding" && !beside && session?.status === "idle" && !cardPending;
  const asks = suggests === true && rests && closing?.actions === undefined && draft === "" && heldFiles.length === 0;
  useEffect(() => {
    if (!rests || suggests !== true) setNext(undefined);
  }, [rests, suggests, props.session]);
  useEffect(() => {
    if (!asks || !inSight || core === undefined) return;
    let live = true;
    core.call("session.nextMessages", { id: props.session }).then((r) => { if (live) setNext({ session: props.session, messages: r.messages }); }, () => undefined);
    return () => { live = false; };
  }, [asks, inSight, core, props.session, session?.updatedAt]);

  // The theme can set the row under the text inside the box (`composer.controls.inside`).
  const tokens = useTokens();
  const controlsInside = Number(tokens["composer.controls.inside"] ?? 0) === 1;

  return (
    <>
    {move.page !== null && createPortal(move.page, document.querySelector<HTMLElement>(".cl-window") ?? document.body)}
    {runsThere && <MoveHere from={where} to={self} off={computer?.state !== "online"} busy={copying.busy} {...(copying.refused !== undefined ? { refused: copying.refused } : {})}
      onPress={(to) => move.open(props.session, session.title?.trim() || S.thisSession, to, true)} {...(session.listed === true ? {} : { onCopy: copyWords })} />}
    <Composer
      {...(environments ? { environments } : {})}
      {...(props.openLevel !== undefined ? { openLevel: props.openLevel } : {})}
      controlsInside={controlsInside}
      openSetting={openSetting}
      botName={props.bot.name}
      value={draft}
      fieldRef={field}
      of={id}
      typesOn={`message:${props.session}`}
      onChange={(v) => { setNotice(undefined); setDraft(v); }}
      onSend={(message, o) => {
        // The user's own words, from inside this key press or click: the app's one door for them (`pill.send`).
        if (!send || sending || coming) return;
        // Settle the typing batch before the send. Its receipt must not leave the previous
        // prefix on disk if the engine answers faster than the next save.
        if (!leavesNothing) stands.flushBox(id);
        setNotice(undefined);
        // The bytes were read when they were attached: this await is already settled by send time, so the send still rides
        // this press. A refused send keeps the words and what is attached here.
        const going = held.current.filter((f) => message.attachments.some((a) => a.id === f.id));
        const along = (async () => {
          const images: { mediaType: PictureMediaType; data: Uint8Array }[] = [];
          const files: { name: string; data: Uint8Array }[] = [];
          for (const f of going) {
            const data = await f.bytes;
            // (A part of a page is a picture the app made itself.)
            const picture = f.mediaType !== undefined && (!takesFiles || f.place !== undefined || beginsAsPicture(data));
            if (picture) images.push({ mediaType: f.mediaType!, data });
            if (f.words !== undefined) files.push(f.words);
            if (!picture) files.push({ name: f.name, data });
          }
          return { ...(images.length > 0 ? { images } : {}), ...(files.length > 0 ? { files } : {}) };
        })();
        // A text send can take time too. Only the acknowledged send owns these files, never a refusal or another window's words.
        setSending(true);
        const recorded = (seq: number) => {
          if (running && going.length > 0) went.current = [...went.current, { session: id, seq, words: message.text, files: going }].slice(-20);
        };
        void along.then((with_) => send({ session: props.session }, { text: message.text, ...(o?.wait ? { wait: true as const } : {}), ...with_ }, recorded)).finally(() => setSending(false)).then(() => {
          if (running) joining.current++;
          const sent = going.flatMap((f) => f.at ?? []);
          const retired = !leavesNothing && stands.sent(id, message.text, sent);
          if (retired && unsentOf(id).draft === message.text && held.current.length === going.length && going.every((f) => held.current.includes(f))) {
            stands.cancelBox(id);
            cleared.current = id;
            wroteBox(id, "", []);
          }
          // Returning to this session can already have loaded another window's replacement.
          // Identical words alone do not make that replacement part of the acknowledged send.
          if (going.every((f) => held.current.includes(f))) setDraft((d) => (d === message.text ? "" : d));
          drop((f) => going.includes(f));
          // A different session's box is drawn now, or none, so its saving effect cannot retire this one.
          if (!leavesNothing && !retired && (shown.current !== id || gone.current)) {
            const left = unsentOf(id);
            const saved = stands.read().boxes[id];
            if (saved?.words === message.text && saved.files === sent.length && sent.every((token, i) => saved.fileIds?.[i] === token)) {
              const at = left.files.flatMap((f) => f.at ?? []);
              stands.box(id, left.draft, at);
              wroteBox(id, left.draft, at);
            }
          }
          if (gone.current) tellTaken(id);
        }, (err: unknown) => {
          // The draft stays, and the person is told why in a few words (the reason is in the app's log).
          setNotice(sendRefusal(err));
        });
      }}
      {...(asks && next?.session === props.session && next.messages.length > 0 ? { next: { messages: next.messages, onPick: (text: string) => { setNotice(undefined); setDraft(text); field.current?.focus(); } } } : {})}
      notice={notice}
      running={running}
      whileRunning={kind === "coding" ? (offers === undefined ? null : offers.joins ? "joins" : "waits") : kind === "agent" ? null : "interrupts"}
      waiting={waiting}
      waitingOf={id}
      {...(note !== undefined && !isAway(note, planOf!, away) ? { planNote: { note, onAway: () => setAway(putAway(note, planOf!)), ...(props.onOpenUsage !== undefined ? { onOpen: props.onOpenUsage } : {}) } } : {})}
      {...(closing !== undefined && core !== undefined ? { closing: {
        card: closing, busy: answering === closing.id, onAnswer: (words: string) => answerClosing(closing.id, words),
        onAway: () => { core.call("session.putAway", { id, card: closing.id }).catch((err: unknown) => setNotice(errorWords(err))); field.current?.focus(); },
      } } : {})}
      {...(props.task === true ? { task: true as const } : {})}
      onStop={host ? stop : undefined}
      {...(slash ? { slash } : {})}
      {...(model && props.task !== true ? { model } : {})}
      {...(many === undefined || props.task === true ? {} : { many })}
      {...(options.length > 0 && host !== undefined && props.task !== true
        ? {
            options: options.map((o) => ({
              // As another session on this agent has them: their room alone, until this one's are read.
              ...(itsCatalog === undefined ? { later: true as const } : {}),
              id: o.id, name: o.name, ...(o.current !== undefined ? { value: o.current } : {}), values: o.values,
              // The person's pick, through the engine; the agent may refuse it, which is said as a refused model is.
              onChange: (value: string) => {
                setNotice(undefined);
                host.setOption(o.id, value).then(() => setRev((n) => n + 1), (err: unknown) => setNotice(reasonOr(err, S.optionRefused)));
              },
            })),
          }
        : {})}
      {...(computer && !beside && props.task !== true
        ? {
            level: {
              computer: computer.name,
              // A coding session's own level; without one it follows its computer's.
              level: session?.planning !== undefined ? PLAN_LEVEL.id : session?.level ?? computer.level,
              ...(session?.chat !== undefined ? { levels: chatLevels(session.level ?? computer.level), words: CHAT_LEVEL_WORDS } : { levels: levelsOf(offers?.plans === true || session?.planning !== undefined, offers?.levelNotes) }),
              ...(kind === "coding" && host !== undefined ? {
                follows: computer.level,
                // The session's view brings the new level; a no in MOSS's own question changes nothing and needs no words.
                onRequest: (level: string | null) => { setNotice(undefined); (level === PLAN_LEVEL.id ? host.setLevel("read-only", true) : host.setLevel(level)).catch((err: unknown) => { if (!/wasn't confirmed/.test(refusalText(err))) setNotice(reasonOr(err, S.levelRefused)); }); },
              } : {}),
            },
          }
        : {})}
      {...(attached && props.task !== true ? { attached } : {})}
      {...(place && !beside && !lead && props.task !== true ? { place } : {})}
      // Whatever the meter shows as it is pressed: a card opened before the number is there shows its parts with it.
      onContextOpen={() => setFilling((n) => n + 1)}
      {...(props.task === true ? {} : full !== undefined && used !== undefined ? { context: {
        used, tokens: full.tokens, limit, ...(reach !== undefined ? { room: reach.room } : {}), ...(full.measured !== undefined ? { measured: full.measured } : {}), ...(full.at !== undefined ? { at: full.at } : {}),
        running: running && compacting !== "now", ...(full.fill !== undefined ? { fill: full.fill } : {}),
        ...(sizes !== undefined ? { compactAt: { size, sizes: sizes.sizes, later: chosenLate, onChange: choose } } : {}),
        ...(compactNow !== undefined ? { onCompact: offers?.compacts ? compactHere : compactNow } : {}),
        ...(compacting !== undefined ? { compacting } : {}), ...(full.compactedAt !== undefined ? { compactedAt: full.compactedAt } : {}),
        leads: { ...(props.onOpenMemory !== undefined ? { memoryFiles: props.onOpenMemory } : {}), ...(props.onOpenPlugins !== undefined ? { skills: () => props.onOpenPlugins!(), agents: () => props.onOpenPlugins!() } : {}) },
      } } : sizes !== undefined && context && host ? { context: { used: 0, limit, compactAt: { size, sizes: sizes.sizes, later: chosenLate, onChange: choose } } } : kind === "coding" && host ? { contextLater: true } : {})}
      {...(session === undefined && api.sessions !== undefined && props.task !== true ? { rowLater: true } : {})}
      {...(branches && !beside && !lead ? { branches } : {})}
      {...(folder && !beside && !lead ? { folder } : {})}
      {...(plugins ? { plugins } : {})}
      {...(folders !== undefined && !beside ? { onAddFolder: addFolder } : {})}
      {...(offers?.changesFolder === true && !beside ? { onChangeFolder: changeFolder } : {})}
      {...(props.task === true ? { placeholder: S.placeholderAgent } : lead ? { placeholder: S.placeholderLead(props.bot.name) } : session?.chat !== undefined ? { placeholder: S.placeholderChat } : slash ? { placeholder: S.placeholderCommands } : {})}
      {...(kind === "coding" && !lead && props.task !== true && hint !== undefined && (session?.chat === undefined || hint === "compact") ? { hint } : {})}
      renderAction={(id: ComposerActionId, standard: ReactNode) => (
        <Spot name="composer.action" spotKey={id} props={{ bot: props.bot, session: props.session, insert }} fallback={standard} />
      )}
      attachments={heldFiles.map((p) => ({ id: p.id, kind: p.mediaType !== undefined ? "image" as const : "file" as const, name: p.name, ...(p.previewUrl !== undefined ? { previewUrl: p.previewUrl } : {}), ...(p.place !== undefined ? { place: p.place } : {}) }))}
      maxAttachments={takesFiles ? SESSION_PICTURES + MAX_FILES : MAX_PICTURES}
      takesFiles={takesFiles}
      sending={sending || coming}
      onAttach={props.task === true ? undefined : attach}
      onAddFiles={addFiles}
      onRemoveAttachment={removeAttached}
      {...(talk.wave !== undefined && waveEntry !== undefined
        ? { wave: <Spot name="composer.action" spotKey="conversation" entry={`${waveEntry.pluginId}#${waveEntry.id}`} props={{ bot: props.bot, session: props.session, talk: talk.wave }} /> }
        : {})}
      {...(talk.now !== undefined ? { talk: talk.now } : {})}
      {...(micEntries.length > 0
        ? {
            mic: micEntries.map((e) => (
              <Spot key={`${e.pluginId}#${e.id}`} name="composer.action" spotKey={e.key} entry={`${e.pluginId}#${e.id}`} props={{ bot: props.bot, session: props.session, insert }} />
            )),
          }
        : {})}
      added={addedEntries.map((e) => (
        <Spot key={`${e.pluginId}#${e.id}`} name="composer.action" spotKey={e.key} entry={`${e.pluginId}#${e.id}`} props={{ bot: props.bot, session: props.session, insert }} />
      ))}
    />
    </>
  );
}
