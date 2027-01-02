// The new session page (`main` keyed `new`): a greeting, the box for the first message, and a row under it that says where the session works:
// the folder, the folder itself or a worktree of its own, the environment, and at the end the agent and its model. Sending starts the
// session with those words and goes to it. Every choice comes preselected from the person's last start, so writing and Enter is enough.
//
// The start runs inside the key press or click that sends (`agent.start` is the person's press). What a choice was refused for shows in one
// line under the row, and the words stay in the box.
import { has } from "./has-word";
import { CHAT_LEVEL_WORDS, ChoiceMenu, effortName, modelSections, type MenuItem, type MenuModel, type MenuSection } from "@waifucave/moss-plugin-sdk/choice-menu";
import { useCarried } from "@waifucave/moss-plugin-sdk/carried";
import { usePreviewUrls } from "@waifucave/moss-plugin-sdk/preview-urls";
import { privateHelp, privateLine } from "@waifucave/moss-plugin-sdk/session-words";
import { saidWords, AgentMark, HelpMark, MossIcon, SessionShard, useDrawing, useWordsAtCursor } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject, type SyntheticEvent } from "react";
import { byPerson } from "./Block";
import { MOSS_CODE } from "./look";
import { agentChoices, effortsFor, modelName, pickAgent, pickModel, type AgentChoice, type AgentOptions, type BackendRow, type ModelPick, type RecentStart } from "./preselect";
import { notPressed, plainReason, Refused, RENEW_MS, repositoryOf, type FolderBranches, type FolderList, type Refusal, type Repository, type StartEnvironment, type StartFile, type StartFolder, type StartImage, type StartSource } from "./start";
import { S } from "./strings";

/** What a message can carry, as the engine takes it. */
const MAX_PICTURES = 8;
const MAX_PICTURE_BYTES = 5.8 * 1024 * 1024;
const MAX_FILES = 8;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const PICTURE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const SLOW_START_MS = 700;
/** A picture's type by its name; undefined for any other file. */
const pictureOf = (name: string): string | undefined => { const end = /\.(png|jpe?g|webp)$/i.exec(name)?.[1]?.toLowerCase(); return end === undefined ? undefined : `image/${end === "jpg" ? "jpeg" : end}`; };
/** The type a picture's name says; a file that comes by its bytes alone has no other. */
const typeOf = (name: string): string => pictureOf(name) ?? "";
const MAX_FIELD_HEIGHT = 240;
/** The most rows a searched list shows at once. */
const FOUND = 60;

export type StartMenu = "add" | "folder" | "where" | "environment" | "agent" | "model";

export interface NewSessionPageProps {
  source: StartSource;
  /** The words in the box: the window's to keep, so they are there after a look elsewhere. */
  draft: string;
  onDraft: (text: string) => void;
  files?: StartFiles;
  /** The session is about a file of the person's library: it starts in the folder that file lies in. */
  library?: boolean;
  /** A folder given to the app from outside (dropped on its icon), by the app's name for it: it starts there, on this environment. */
  handed?: string | undefined;
  /** Counts the times the app said it has files for this box (`source.handedFiles`); absent, it isn't asked. */
  filesTold?: number | undefined;
  /** The microphone (a voice plugin's button), given what puts its words where the cursor is; it takes no room while there is none. */
  mic?: (insert: (words: string) => void) => ReactNode;
  /** The model and effort just picked in setup, for the first session. */
  firstChoice?: { model?: string; effort?: string } | undefined;
  /** Where a session's own menu wants the new one: an environment, and a folder there by its name. */
  at?: { computer?: string; folder?: string };
  /** What the person had chosen here before the window loaded anew, and where each choice is told so that it can be. */
  chosen?: StartChosen | undefined;
  onChosen?: ((chosen: StartChosen) => void) | undefined;
  /** A paired environment may still be connecting when the window opens. */
  whenOnline?: (computer: string, ready: (token?: string) => void) => (() => void) | undefined;
  onStarted: (session: string) => void;
  /** Sends the box to a session that started without its first message. Inside the press. */
  onSend: (session: string, text: string, images: readonly StartImage[], files: readonly StartFile[]) => Promise<unknown>;
  /** Makes a project of it instead, with the words written so far. */
  onProject?: ((words: string) => void) | undefined;
  /** Where another environment is added. */
  onAddEnvironment?: (() => void) | undefined;
  greeting?: string;
  /** MOSS was updated since the person last looked: opens what changed. */
  onNews?: (() => void | Promise<void>) | undefined;
  /** An empty place under the row of choices, for what the window itself says there (sessions that wait for the person). */
  belowRef?: (el: HTMLElement | null) => void;
  /** Only the box, for the window's search (129): no greeting and no row of choices under it. It starts where the page would, and says where that is;
   *  `onPage` goes to the page, where all of it can be chosen. */
  compose?: { onPage(): void } | undefined;
  /** A menu open at first (the gallery's pictures). */
  initialMenu?: StartMenu;
  /** Whether the page is to start a chat: at first, and as the window's own switch changes it. */
  initialChat?: boolean;
  /** It is to be a private one (the gallery's). */
  initialPrivate?: boolean;
  /** Whether Private is on, kept with the words: they are as private after a look elsewhere, and on the page for a coding session. */
  privacy?: readonly [boolean, (on: boolean) => void];
  /** The person's name, for a chat's greeting. */
  personName?: string;
  /** The hour it is (the gallery's and the tests' own). */
  hour?: number;
  /** This environment is a Windows one: chats have no commands there yet. Left out: what the window says of itself. */
  windows?: boolean;
}

/** What is chosen on the page beside the words in the box. */
export interface StartChosen {
  computer?: string; folder?: StartFolder; agent?: string; pick?: ModelPick; worktree?: { base?: string };
  /** A fresh token from main for the exact folder in the unsent draft, or null for a deliberately empty choice. */
  restored?: string | null;
}

/** A picture (it has a media type and is drawn as itself) or any other file (by its name). */
interface Attached { id: string; name: string; data: Uint8Array; mediaType?: string; preview?: string; /** The app's word for where it lies. */ at?: string }
/** The files that stood in the box and were not sent, kept on this computer for the next window. */
export interface StartFiles {
  /** Those of the last time, each with the word for where it lies; the ones that are gone aren't among them. */
  came(): Promise<readonly { id: string; file: { name: string; data: Uint8Array } }[]>;
  /** The word for one just attached; none for a pasted picture. */
  lies(file: File): Promise<string | undefined>;
  /** Those that stand there now. */
  now(at: readonly string[]): void;
  /** What stands in the box is on its way (nothing is kept of it), went, or didn't go and stands there still. */
  sent(how: "going" | "gone" | "refused"): void;
}

const plain = (n: unknown): string => (typeof n === "string" ? n : typeof (n as { en?: unknown } | undefined)?.en === "string" ? (n as { en: string }).en : "");
const PROVIDER_NAMES: Readonly<Record<string, string>> = { anthropic: "Anthropic", openai: "OpenAI", google: "Google", xai: "xAI", openrouter: "OpenRouter" };
export const maker = (id: string): string => { const p = id.split("/")[0]!; return PROVIDER_NAMES[p] ?? `${p.charAt(0).toUpperCase()}${p.slice(1)}`; };

/** An agent's mark; MOSS's own agent wears the person's shard, as its sessions do. */
const agentMark = (a: AgentChoice) => (a.id === MOSS_CODE ? <SessionShard size={16} /> : <AgentMark backend={a} size={16} />);

const onWindows = (): boolean => typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent);

/** The day's greeting: one a day, so it doesn't change while one looks. */
export const greetingOf = (day: number): string => S.greetings[Math.abs(day) % S.greetings.length]!;

export function NewSessionPage(p: NewSessionPageProps) {
  const { source, draft, onDraft } = p;
  const compose = p.compose !== undefined;
  const [environments, setEnvironments] = useState<readonly StartEnvironment[]>([]);
  const [environment, setEnvironment] = useState<string | undefined>();
  const [rows, setRows] = useState<readonly BackendRow[] | undefined>();
  const [recent, setRecent] = useState<RecentStart | undefined | null>(null);
  const came = useRef(p.at === undefined ? p.chosen : undefined);
  const [agent, setAgent] = useState<string | undefined>(came.current?.agent);
  const [options, setOptions] = useState<Record<string, AgentOptions | undefined>>({});
  const [made, setMade] = useState<{ for: string; pick: ModelPick } | undefined>(came.current?.agent !== undefined && came.current.pick !== undefined ? { for: came.current.agent, pick: came.current.pick } : undefined);
  const [lists, setLists] = useState<{ home?: FolderList; at?: FolderList }>({});
  const [folder, setFolder] = useState<StartFolder | undefined>();
  const [git, setGit] = useState<FolderBranches | undefined>();
  const [chat, setChat] = useState(p.initialChat === true);
  const ownPrivacy = useState(p.initialPrivate === true);
  const [isPrivate, setPrivate] = p.privacy ?? ownPrivacy;
  const [worktree, setWorktree] = useState<{ base?: string } | undefined>();
  const [repositories, setRepositories] = useState<{ signedIn: boolean; more?: boolean; repositories: readonly Repository[] } | undefined>();
  const [cloning, setCloning] = useState<{ id: string; repo: string; environment: string; step?: string; percent?: number } | undefined>();
  // There again when the window loads anew, each picture drawn from its own bytes.
  const held = useRef<readonly Attached[]>([]);
  const broughtFiles = useCarried<Omit<Attached, "preview">[]>("canvas.new.files", () => (held.current.length === 0 ? undefined : held.current.map(({ preview: _, ...a }) => a)));
  const [attached, setAttached] = useState<readonly Attached[]>(() => (broughtFiles ?? []).map((a) => ({ ...a, ...(a.mediaType !== undefined ? { preview: URL.createObjectURL(new Blob([a.data as Uint8Array<ArrayBuffer>], { type: a.mediaType })) } : {}) })));
  held.current = attached;
  usePreviewUrls(attached.map((a) => a.preview));
  const [refusal, setRefusal] = useState<{ about?: Refusal["about"]; why: string } | undefined>();
  const [unsent, setUnsent] = useState<string | undefined>();
  // What was started where it can't be opened from yet. Its words are gone from the box: they are said there.
  const [started, setStarted] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  // A start that takes its time (a worktree of a large repository) says so; one that is there at once needs no word.
  const [slow, setSlow] = useState<"worktree" | "session" | undefined>();
  const [menu, setMenu] = useState<StartMenu | undefined>(p.initialMenu);
  const [find, setFind] = useState("");
  const [inner, setInner] = useState("");
  const [allModels, setAllModels] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  // Words typed in the search came along: the writing goes on after them.
  useEffect(() => { if (compose) field.current?.setSelectionRange(field.current.value.length, field.current.value.length); }, [compose]);
  const insert = useWordsAtCursor(field, draft, onDraft);
  const files = useRef<HTMLInputElement>(null);
  // Those of the last time first; nothing is said of the box before they are here.
  const [asked, setAsked] = useState(p.files === undefined);
  const { files: keeps } = p;
  useEffect(() => {
    if (keeps === undefined) return;
    let on = true;
    void keeps.came().then((came) => {
      if (!on) return;
      setAttached((was) => [...came.filter((c) => !was.some((a) => a.at === c.id)).map(({ id, file }): Attached => {
        const mediaType = pictureOf(file.name);
        return { id: `kept-${id}`, name: file.name, data: file.data, at: id, ...(mediaType !== undefined ? { mediaType, preview: URL.createObjectURL(new Blob([file.data as Uint8Array<ArrayBuffer>], { type: mediaType })) } : {}) };
      }), ...was]);
    }, () => undefined).finally(() => { if (on) setAsked(true); });
    return () => { on = false; };
  }, [keeps]);
  useEffect(() => { if (asked) keeps?.now(attached.flatMap((a) => a.at ?? [])); }, [asked, attached, keeps]);
  const pills = { add: useRef<HTMLButtonElement>(null), folder: useRef<HTMLButtonElement>(null), where: useRef<HTMLButtonElement>(null), environment: useRef<HTMLButtonElement>(null), agent: useRef<HTMLButtonElement>(null), model: useRef<HTMLButtonElement>(null) } satisfies Record<StartMenu, RefObject<HTMLButtonElement | null>>;
  const wide = source.wide();
  const wanted = useRef(p.at ?? (came.current?.computer !== undefined ? { computer: came.current.computer } : undefined));
  const here = environments.find((e) => e.here)?.name;
  // A chat begins with this environment's level (it is changed in the chat, where the engine asks for it).
  const chatLevel = (CHAT_LEVEL_WORDS as Partial<Record<string, { short: string }>>)[environments.find((e) => e.here)?.level ?? ""]?.short;
  const refuse = useCallback((e: unknown) => {
    if (e instanceof Refused) {
      setRefusal(e.refusal);
      if (e.refusal.folder !== undefined) setFolder(e.refusal.folder);
      else if (e.refusal.about === "folder") { setFolder(undefined); setGit(undefined); }
    } else setRefusal({ why: plainReason(e) });
  }, []);

  // A folder chosen: opened once, for the branches it has and a token that lasts. A slower answer to an older choice is dropped.
  const turn = useRef(0);
  const choose = useCallback((f: StartFolder, on: string | undefined, open = false) => {
    const mine = ++turn.current;
    setFolder(f);
    setGit(undefined);
    setWorktree(undefined);
    // What was said of the message (a file that wasn't added) is not the folder's to take away: the last folder is chosen while the page loads.
    setRefusal((was) => (was?.about === "message" ? was : undefined));
    if (!source.wide() || on === undefined) return;
    void source.folders(on, f.token).then((l) => {
      if (mine !== turn.current) return;
      setFolder(l.folder ?? f);
      setGit(l.git);
      if (open) setLists((was) => ({ ...was, at: l }));
    }, (e: unknown) => { if (mine === turn.current) refuse(e); });
  }, [source, refuse]);

  /** The folder that was chosen before the window loaded anew: opened with the token it had, or, that one spent, looked up by its name. */
  const comeBack = (f: StartFolder, tree: { base?: string } | undefined, home: FolderList) => {
    const on = environment === "" ? undefined : environment;
    const byName = () => { const same = [...(home.recent ?? []), ...home.folders].find((x) => x.name === f.name) ?? home.recent?.[0]; if (same !== undefined) choose(same, on); else setFolder(undefined); };
    if (!source.wide() || on === undefined) return byName();
    const mine = ++turn.current;
    setFolder(f);
    void source.folders(on, f.token).then((l) => {
      if (mine !== turn.current) return;
      if (l.folder === undefined) return byName();
      setFolder(l.folder);
      setGit(l.git);
      if (tree !== undefined && l.git !== undefined) setWorktree(tree);
    }, () => { if (mine === turn.current) byName(); });
  };

  /** The agent and the folder chosen before the chat, for a session again. A chat begins with none: one the person picks is added to its own. */
  const before = useRef<{ agent?: string | undefined; folder?: string | undefined }>({});
  const inChat = useRef(chat);
  const leaveChat = () => {
    if (!inChat.current) return;
    inChat.current = false;
    setChat(false);
    setAgent(before.current.agent);
    if (environment === undefined) return;
    const on = environment === "" ? undefined : environment;
    const mine = ++turn.current;
    void source.folders(on).then((l) => {
      if (mine !== turn.current) return;
      setLists({ home: l });
      const f = [...(l.recent ?? []), ...l.folders].find((x) => x.name === before.current.folder) ?? l.recent?.[0];
      if (f !== undefined) choose(f, on);
      else setFolder(undefined);
    }, (e: unknown) => { if (mine === turn.current) refuse(e); });
  };

  // A folder given from outside: taken with the first lists, or at once on a page that has them.
  const given = useRef(p.handed);
  const heard = useRef(p.handed);
  useEffect(() => {
    if (p.handed === undefined || p.handed === heard.current) return;
    heard.current = p.handed;
    if (here === undefined || environment !== here || !source.wide()) { given.current = p.handed; if (here !== undefined) setEnvironment(here); return; }
    void source.handed(here, p.handed).then((f) => { if (f !== undefined) choose(f, here); }, refuse);
  }, [p.handed]); // eslint-disable-line react-hooks/exhaustive-deps
  // Where the person was last: the environment, then its folders and agents.
  useEffect(() => {
    let live = true;
    void Promise.all([source.environments().catch(() => []), source.recent()]).then(([list, last]) => {
      if (!live) return;
      // On a cold start the first listing may contain only this environment. Keep the saved destination
      // visible as offline until its link reports in, without switching the draft to a different folder.
      const saved = typeof came.current?.restored === "string" ? came.current.computer : undefined;
      const places = saved && !list.some(e => e.name === saved) ? [...list, { name: saved, here: false, online: false }] : list;
      setEnvironments(places);
      setRecent(p.firstChoice?.model ? { backend: MOSS_CODE, ...p.firstChoice } : last);
      const self = list.find((e) => e.here)?.name;
      setEnvironment((p.library === true || given.current !== undefined ? self : undefined) ?? saved ?? list.find((e) => e.online && e.name === wanted.current?.computer)?.name ?? list.find((e) => e.online && e.name === (last as { computer?: string } | undefined)?.computer)?.name ?? self);
      if (places.length === 0) setEnvironment("");
    });
    return () => { live = false; };
  }, [source]); // eslint-disable-line react-hooks/exhaustive-deps
  const waiting = environments.some(e => e.name === environment && !e.online);
  useEffect(() => {
    if (!environment || !waiting || !came.current?.restored) return;
    let live = true;
    const back = (token?: string) => {
      if (!live || !came.current?.restored) return;
      if (token) came.current = { ...came.current, restored: token };
      setEnvironments(was => was.map(e => e.name === environment ? { ...e, online: true } : e));
    };
    const off = p.whenOnline?.(environment, back);
    // Cover a connection that finished between reading the list and observing changes to it.
    void source.environments().then(list => { if (list.some(e => e.name === environment && e.online)) back(); }, () => {});
    return () => { live = false; off?.(); };
  }, [environment, waiting, p.whenOnline, source]);
  useEffect(() => {
    if (environment === undefined) return;
    let live = true;
    const on = environment === "" ? undefined : environment;
    turn.current++;
    setLists({});
    setFolder(undefined);
    setGit(undefined);
    setWorktree(undefined);
    setRepositories(undefined);
    void source.folders(on).then((l) => {
      if (!live) return;
      setLists({ home: l });
      if (waiting && came.current?.restored) return;
      // Without the calls that reach further, a session starts on this computer only.
      if (!source.wide() && here !== undefined && on !== undefined && on !== here) return setEnvironment(here);
      if (p.library === true && on !== undefined && on === here && source.wide()) return source.library(on).then((f) => { if (live && f !== undefined) choose(f, on); }, (e: unknown) => { if (live) refuse(e); });
      const name = given.current;
      if (name !== undefined && on !== undefined && on === here && source.wide()) {
        given.current = undefined;
        came.current = undefined;
        wanted.current = undefined;
        const last = l.recent?.[0];
        return source.handed(on, name).then((f) => { if (!live) return; if (f !== undefined) choose(f, on); else if (last !== undefined) choose(last, on); }, (e: unknown) => { if (live) refuse(e); });
      }
      // The folder asked for, once: its name among the last ones there, then in the home folder. Not there, the person chooses.
      const asked = wanted.current?.computer === on ? wanted.current?.folder : undefined;
      wanted.current = undefined;
      const back = came.current;
      came.current = undefined;
      if (back?.restored !== undefined && !inChat.current) {
        // The folder must still exist on the original environment. Never substitute a recent or same-named folder.
        if (back.restored === null || on === undefined || back.computer !== on || !source.wide()) return;
        const mine = ++turn.current;
        return source.folders(on, back.restored).then((opened) => {
          if (!live || mine !== turn.current || !opened.folder) return;
          setRefusal(undefined);
          setFolder(opened.folder);
          setGit(opened.git);
          if (back.worktree && opened.git) setWorktree(back.worktree);
        }, (e: unknown) => {
          if (!live || mine !== turn.current) return;
          if (!(e instanceof Refused && e.refusal.about === "folder")) refuse(e);
        });
      }
      if (back?.folder !== undefined && back.computer === on) return comeBack(back.folder, back.worktree, l);
      if (inChat.current) return;
      if (asked === undefined) {
        const first = l.recent?.[0];
        if (first !== undefined) choose(first, on);
        return;
      }
      const same = [...(l.recent ?? []), ...l.folders].find((f) => f.name === asked);
      if (same !== undefined) choose(same, on);
      else setRefusal({ about: "folder", why: S.notThere(asked, on ?? "") });
    }, (e: unknown) => { if (live) { if (!waiting) came.current = undefined; setLists({ home: { folders: [] } }); refuse(e); } }).then(() => live ? source.agents(on) : undefined).then((r) => { if (live && r !== undefined) { setRows(r); setOptions({}); } }, () => { if (live) setRows([]); });
    return () => { live = false; };
  }, [source, environment, here, choose, refuse, waiting]);

  // Taken before it was known that files can't go from here: they leave the page with a word, never the message without one.
  const narrow = source.narrow();
  useEffect(() => {
    if (!narrow || attached.length === 0) return;
    setRefusal({ about: "message", why: S.unread(attached[0]!.name) });
    setAttached([]);
  }, [narrow, attached]);

  // The chosen folder's token is good for five minutes: a new one before that, for as long as the page is open.
  useEffect(() => {
    if (folder === undefined || !wide || environment === undefined || environment === "") return;
    const t = setTimeout(() => {
      const mine = turn.current;
      void source.folders(environment, folder.token).then((l) => { if (mine === turn.current && l.folder !== undefined) setFolder(l.folder); }, (e: unknown) => {
        // An environment that doesn't answer hands the folder back with a fresh token; the start itself says what is wrong.
        if (mine === turn.current && e instanceof Refused && e.refusal.folder !== undefined) setFolder(e.refusal.folder);
      });
    }, RENEW_MS);
    return () => clearTimeout(t);
  }, [folder?.token, wide, environment, source]); // eslint-disable-line react-hooks/exhaustive-deps

  // The agent and its model, as the person started last.
  const on = environment === "" ? undefined : environment;
  const choices = rows === undefined ? undefined : agentChoices(rows, on);
  const agentOk = choices?.some((c) => c.id === agent && c.installed) === true;
  useEffect(() => {
    if (choices === undefined || recent === null || agentOk) return;
    setAgent(pickAgent(choices, recent).agent);
  }, [choices, recent, agentOk]);
  useEffect(() => {
    if (agent === undefined || rows === undefined || Object.hasOwn(options, agent)) return;
    let live = true;
    void source.options(agent, on).then((o) => { if (live) setOptions((was) => ({ ...was, [agent]: o })); });
    return () => { live = false; };
  }, [agent, rows, options, source]); // eslint-disable-line react-hooks/exhaustive-deps
  const opts = agent === undefined ? undefined : options[agent];
  useEffect(() => {
    if (agent === undefined || !Object.hasOwn(options, agent) || made?.for === agent) return;
    setMade({ for: agent, pick: pickModel(agent, options[agent], recent ?? undefined) });
  }, [agent, options, recent, made]);
  const pick = made !== undefined && made.for === agent ? made.pick : undefined;
  // A folder the person already chose is kept even while the model choices are still arriving.
  const read = rows !== undefined && recent !== null && (agent === undefined || pick !== undefined);
  useDrawing(!read);
  const tell = useRef(p.onChosen);
  tell.current = p.onChosen;
  useEffect(() => {
    if ((!read && folder === undefined) || came.current !== undefined) return;
    tell.current?.({
      ...(environment !== undefined && environment !== "" ? { computer: environment } : {}), ...(folder !== undefined ? { folder } : {}), ...(agent !== undefined ? { agent } : {}),
      ...(pick !== undefined ? { pick } : {}), ...(worktree !== undefined ? { worktree } : {}),
    });
  }, [read, environment, folder, agent, pick, worktree]);

  // A repository being cloned says how far it is, once a second.
  useEffect(() => {
    if (cloning === undefined) return;
    let live = true;
    const t = setInterval(() => {
      void source.cloneStatus(cloning.environment, cloning.id).then((s) => {
        if (!live) return;
        if (s.state === "running") return setCloning((c) => (c === undefined ? c : { ...c, ...(s.step !== undefined ? { step: s.step } : {}), ...(s.percent !== undefined ? { percent: Math.round(s.percent) } : {}) }));
        setCloning(undefined);
        if (s.state === "done" && environment === cloning.environment) choose(s.folder, cloning.environment);
        else if (s.state === "failed") setRefusal({ about: "clone", why: s.why });
      }, (e: unknown) => { if (live) { setCloning(undefined); refuse(e); } });
    }, 1_000);
    return () => { live = false; clearInterval(t); };
  }, [cloning?.id, cloning?.environment, environment, source, choose, refuse]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const el = field.current;
    if (el === null) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_FIELD_HEIGHT)}px`;
  }, [draft]);

  const something = draft.trim() !== "" || attached.length > 0;
  const ready = something && (chat ? agent === MOSS_CODE && environment === here : folder !== undefined) && agentOk && pick !== undefined && !busy && cloning === undefined;
  const send = (e: SyntheticEvent) => {
    if (!byPerson(e) || busy) return;
    const images = attached.flatMap(({ mediaType, data }) => (mediaType === undefined ? [] : [{ mediaType, data }]));
    const files = attached.flatMap(({ mediaType, name, data }) => (mediaType === undefined ? [{ name, data }] : []));
    const done = (session: string) => { onDraft(""); setAttached([]); setPrivate(false); p.onStarted(session); };
    if (unsent !== undefined) {
      if (!something) return;
      setBusy(true);
      void p.onSend(unsent, draft, images, files).then(() => done(unsent), refuse).finally(() => setBusy(false));
      return;
    }
    if (something && !chat && folder === undefined && cloning === undefined) return setMenu("folder");
    if (!ready) return;
    setBusy(true);
    setRefusal(undefined);
    setStarted(undefined);
    p.files?.sent("going");
    const says = setTimeout(() => setSlow(!chat && worktree !== undefined && git !== undefined ? "worktree" : "session"), SLOW_START_MS);
    // A token is spent by a start, refused or not: without a fresh one in the answer the same folder is looked up again by name.
    const again = () => { if (folder !== undefined) void source.folders(on).then((l) => { const same = l.recent?.find((f) => f.name === folder.name); setLists({ home: l }); if (same !== undefined) setFolder(same); else setFolder(undefined); }, () => undefined); };
    void source.start({
      agent: agent!, ...(chat ? { chat: true as const, ...(isPrivate && !compose ? { private: true as const } : {}) } : {}), ...(folder !== undefined ? { folder } : {}), prompt: draft, images, files,
      ...(on !== undefined ? { computer: on } : {}), ...(!chat && worktree !== undefined && git !== undefined ? { worktree } : {}),
      ...(pick!.model !== undefined ? { model: pick!.model } : {}), ...(pick!.effort !== undefined ? { effort: pick!.effort } : {}),
    }).then((r) => {
      p.files?.sent(r.unsent === undefined ? "gone" : "refused");
      if (r.note !== undefined && r.unsent === undefined) { onDraft(""); setAttached([]); setStarted(r.note); again(); return; }
      if (r.unsent === undefined) return done(r.session);
      setUnsent(r.session);
      setRefusal({ about: "message", why: S.unsent(r.unsent) });
    }, (err: unknown) => {
      p.files?.sent("refused");
      refuse(err);
      if (!(err instanceof Refused) && !notPressed(err)) again();
    }).finally(() => { clearTimeout(says); setSlow(undefined); setBusy(false); });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey || e.altKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (!e.repeat) send(e);
  };
  const addFiles = (list: readonly File[]) => {
    setRefusal(undefined);
    const no = (why: string) => setRefusal({ about: "message", why });
    const held = attached.filter((a) => a.mediaType !== undefined).length;
    let pictures = MAX_PICTURES - held;
    let others = MAX_FILES - (attached.length - held);
    for (const f of list) {
      const picture = PICTURE_TYPES.has(f.type);
      if (f.size === 0) { no(S.unread(f.name)); continue; }
      if (f.size > (picture ? MAX_PICTURE_BYTES : MAX_FILE_BYTES)) { no(picture ? S.pictureTooBig : S.fileTooBig); continue; }
      if ((picture ? pictures-- : others--) <= 0) { no(picture ? S.tooManyPictures : S.tooManyFiles); continue; }
      Promise.all([f.arrayBuffer(), p.files?.lies(f)]).then(([b, at]) => {
        setAttached((was) => [...was, { id: `${Date.now()}-${was.length}-${f.name}`, name: f.name, data: new Uint8Array(b), ...(at !== undefined ? { at } : {}), ...(picture ? { mediaType: f.type, preview: URL.createObjectURL(f) } : {}) }]);
      }).catch(() => no(S.unread(f.name))); // a dropped folder looks like a file until it is read
    }
  };
  const add = useRef(addFiles);
  add.current = addFiles;
  useEffect(() => {
    if (p.filesTold === undefined) return;
    void source.handedFiles().then((got) => {
      if (got.length === 0) return;
      add.current(got.flatMap((f) => (f.data === undefined ? [] : [new File([f.data as Uint8Array<ArrayBuffer>], f.name, { type: typeOf(f.name) })])));
      const not = got.find((f) => f.data === undefined);
      if (not !== undefined) setRefusal({ about: "message", why: not.size === undefined ? S.unread(not.name) : PICTURE_TYPES.has(typeOf(not.name)) ? S.pictureTooBig : S.fileTooBig });
    });
  }, [source, p.filesTold]);
  // Taken from the page's first moment on, before its first folders are read: what was pasted then used to be lost.
  const onPaste = (e: ClipboardEvent) => {
    const list = [...(e.clipboardData?.files ?? [])];
    if (source.narrow() || list.length === 0) return;
    if ((e.clipboardData.getData("text/plain") ?? "") === "") e.preventDefault();
    addFiles(list);
  };
  const onDrop = (e: DragEvent) => {
    const list = [...(e.dataTransfer?.files ?? [])];
    if (source.narrow() || list.length === 0) return;
    e.preventDefault();
    addFiles(list);
  };

  const close = useCallback(() => { setMenu(undefined); setFind(""); setInner(""); setLists((was) => ({ ...(was.home !== undefined ? { home: was.home } : {}) })); }, []);
  const toggle = (which: StartMenu) => () => { setFind(""); setInner(""); setMenu((m) => (m === which ? undefined : which)); };
  const startClone = (repo: string) => {
    if (on === undefined) return;
    setRefusal(undefined);
    void source.clone(on, repo).then((id) => setCloning({ id, repo, environment: on }), refuse);
  };

  // A chat is with MOSS's own agent, on this environment.
  const beChat = () => {
    if (!inChat.current) {
      before.current = { agent, folder: folder?.name };
      inChat.current = true;
      turn.current++;
      setFolder(undefined);
      setGit(undefined);
      setWorktree(undefined);
    }
    setChat(true);
    setRefusal(undefined);
    setAgent(MOSS_CODE);
    if (here !== undefined) setEnvironment(here);
  };
  // The window's switch: to a chat, or back to a session in the folder that was chosen. (A chat runs on this environment, which is known a moment later.)
  // Only a chat is private: with nothing written any more there is nothing left to keep so.
  const nothing = !chat && draft === "" && attached.length === 0;
  useEffect(() => { if (nothing && isPrivate) setPrivate(false); }, [nothing, isPrivate]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (p.initialChat === true) beChat(); else if (p.initialChat === false) leaveChat(); }, [p.initialChat, here]); // eslint-disable-line react-hooks/exhaustive-deps

  // The menus. Each section is there only when it leads somewhere.
  const folderItem = (f: StartFolder, id: string): MenuItem => ({
    id, label: f.name, icon: <MossIcon name="folder" size={16} />, ...(f.branch !== undefined && !chat ? { value: f.branch } : {}), checked: f.name === folder?.name && id.startsWith("recent"), onPick: () => choose(f, on),
  });
  const repositoryItem = (r: Repository): MenuItem => ({
    id: `repo-${r.repo}`, label: r.repo, ...(r.folder !== undefined ? { tag: S.cloned } : r.private ? { tag: S.privateRepository } : {}), action: true,
    onPick: () => (r.folder !== undefined ? choose(r.folder, on) : startClone(r.repo)),
  });
  let folderNote: string | undefined;
  const folderSections = (): MenuSection[] => {
    const home = lists.home;
    const word = find.trim();
    if (word !== "") {
      const typed = wide ? repositoryOf(word) : undefined;
      const matches = [...(home?.recent ?? []).filter(f => has(f.name, word)), ...(home?.folders ?? []).filter(f => has(f.name, word) && !home?.recent?.some(r => r.name === f.name))];
      const repos = (repositories?.repositories ?? []).filter(r => has(r.repo, word));
      folderNote = home?.more ? S.loadedOnly : !chat && repositories?.more ? S.repositoriesLimited :
        matches.length > FOUND || (!chat && repos.length > FOUND) ? S.filterMore : undefined;
      return [
        { items: matches.slice(0, FOUND).map(f => folderItem(f, `${home?.recent?.includes(f) ? "recent" : "folder"}-${f.token}`)) },
        ...(chat ? [] : [{ items: [...repos.slice(0, FOUND).map(repositoryItem), ...(typed !== undefined && !repositories?.repositories.some((r) => r.repo === typed) ? [{ id: "clone-typed", label: S.cloneThis(typed), icon: <MossIcon name="download" size={16} />, action: true, onPick: () => startClone(typed) }] : [])] }]),
      ].filter((s) => s.items.length > 0);
    }
    const at = lists.at ?? home;
    const inside = (at?.folders ?? []).filter((f) => has(f.name, inner));
    const typed = repositoryOf(inner);
    const found = (repositories?.repositories ?? []).filter((r) => has(r.repo, inner));
    return [
      ...(chat && folder !== undefined ? [{ items: [{ id: "without", label: S.withoutFolder, action: true, onPick: () => { turn.current++; setFolder(undefined); } }] }] : []),
      ...((home?.recent?.length ?? 0) > 0 ? [{ title: S.recentFolders, items: home!.recent!.slice(0, 6).map((f) => folderItem(f, `recent-${f.token}`)) }] : []),
      {
        items: [
          ...(wide ? [{
            id: "folders", label: S.folders, icon: <MossIcon name="folder" size={16} />,
            submenu: {
              label: S.folders, ...(at?.more ? { intro: S.loadedOnly } : inside.length > FOUND ? { intro: S.filterMore } : {}), find: { label: S.filterFolders, value: inner, onChange: setInner },
              sections: [
                ...(at?.folder !== undefined && at.home !== true ? [{ items: [
                  { id: "chosen", label: at.folder.name, checked: true, onPick: close },
                  // One level below the home folder there is no token for the one above: the home's own list again.
                  { id: "up", label: S.upOne, icon: <MossIcon name="arrow-up" size={16} />, action: true, stays: true, onPick: () => { setInner(""); void source.folders(on, at.up).then((l) => setLists((was) => (l.home === true ? { home: l } : { ...was, at: l })), refuse); } },
                ] }] : []),
                { items: inside.length > 0 ? inside.slice(0, FOUND).map((f) => ({ id: `in-${f.token}`, label: f.name, action: true, stays: true, onPick: () => { setInner(""); choose(f, on, true); } })) : [{ id: "none", label: S.noFolders, off: true, action: true, stays: true }] },
              ],
            },
          }] : []),
          ...(wide && !chat ? [{
            id: "repositories", label: S.repositories, icon: <MossIcon name="repository" size={16} />,
            submenu: {
              label: S.repositories, ...(repositories?.more ? { intro: S.repositoriesLimited } : found.length > FOUND ? { intro: S.filterMore } : {}), find: { label: S.filterRepositories, value: inner, onChange: setInner },
              sections: [
                { items: [
                  ...found.slice(0, FOUND).map(repositoryItem),
                  ...(typed !== undefined && !found.some((r) => r.repo === typed) ? [{ id: "clone-typed", label: S.cloneThis(typed), icon: <MossIcon name="download" size={16} />, action: true, onPick: () => startClone(typed) }] : []),
                  ...(found.length === 0 && typed === undefined ? [{ id: "none", label: repositories?.signedIn === false ? S.noGitHub : S.noRepositories, off: true, action: true, stays: true }] : []),
                ] },
                ...(repositories?.signedIn ? [{ items: [{ id: "refresh", label: S.refreshList, action: true, stays: true, onPick: () => { if (on !== undefined) void source.repositories(on, true).then(setRepositories, refuse); } }] }] : []),
              ],
            },
          }] : []),
          ...(on === undefined || on === here ? [{ id: "open", label: S.openFolder, icon: <MossIcon name="folder-open" size={16} />, action: true, onPick: () => { void source.dialog().then((f) => { if (f !== undefined) choose(f, on); }, refuse); } }] : []),
        ],
      },
    ].filter((s) => s.items.length > 0);
  };
  useEffect(() => {
    if (menu !== "folder" || !wide || on === undefined || repositories !== undefined) return;
    let live = true;
    void source.repositories(on).then((r) => { if (live) setRepositories(r); }, () => { if (live) setRepositories({ signedIn: false, repositories: [] }); });
    return () => { live = false; };
  }, [menu, wide, on, repositories, source]);

  const chosen = choices?.find((c) => c.id === agent);
  const models: MenuModel[] = (opts?.known ? opts.models : []).map((m) => ({ id: m.id, label: plain(m.name) || m.id, ...(agent === MOSS_CODE ? { detail: maker(m.id) } : {}), ...(m.endsOn !== undefined ? { endsOn: m.endsOn } : {}) }));
  const label = modelName(opts, pick?.model);
  const efforts = effortsFor(opts, pick?.model);
  const setPick = (to: { model?: string; effort?: string }) => {
    const m = opts?.models.find((x) => x.id === to.model);
    const effort = to.effort !== undefined && effortsFor(opts, to.model).includes(to.effort) ? to.effort : m?.defaultEffort;
    setMade({ for: agent!, pick: { ...(to.model !== undefined ? { model: to.model } : {}), ...(effort !== undefined ? { effort } : {}), from: "last" } });
  };
  const branches = (git?.branches ?? []).filter((b) => has(b.name, inner));

  const drawn: Record<StartMenu, { label: string; side: "start" | "end"; sections: MenuSection[]; keys?: boolean; find?: boolean }> = {
    add: { label: S.add, side: "start", sections: [{ items: [
      ...(wide ? [{ id: "files", label: S.addFiles, icon: <MossIcon name="paperclip" size={16} />, action: true, onPick: () => files.current?.click() }] : []),
      ...(p.onProject !== undefined && !chat ? [{ id: "project", label: S.asProject, detail: S.asProjectDetail, icon: <MossIcon name="project" size={16} />, action: true, onPick: () => p.onProject!(draft) }] : []),
    ] }] },
    folder: { label: S.folderMenu, side: "start", sections: menu === "folder" ? folderSections() : [], find: true },
    where: { label: S.whereMenu, side: "start", sections: [
      { items: [
        { id: "in-folder", label: S.inFolder, detail: S.inFolderDetail, checked: worktree === undefined, onPick: () => setWorktree(undefined) },
        { id: "own", label: S.ownWorktree, detail: S.ownWorktreeDetail, checked: worktree !== undefined, onPick: () => setWorktree((w) => w ?? {}) },
      ] },
      ...(worktree !== undefined && (git?.branches.length ?? 0) > 0 ? [{ items: [{ id: "base", label: S.startFrom, value: worktree.base ?? git?.branch ?? "", submenu: {
        label: S.startFrom, ...(branches.length > FOUND ? { intro: S.filterMore } : {}), find: { label: S.filterBranches, value: inner, onChange: setInner },
        sections: [
          { items: [{ id: "base-here", label: S.fromHere(git?.branch), checked: worktree.base === undefined, onPick: () => setWorktree({}) }] },
          ...(branches.length > 0 ? [{ items: branches.slice(0, FOUND).map((b) => ({ id: `base-${b.name}`, label: b.name, ...(b.elsewhere ? { detail: S.branchElsewhere } : {}), checked: worktree.base === b.name, onPick: () => setWorktree({ base: b.name }) })) }] : []),
        ],
      } }] }] : []),
    ] },
    environment: { label: S.runsOn, side: "start", sections: [
      { title: S.runsOn, items: environments.map((e) => ({ id: e.name, label: e.name, icon: <MossIcon name={e.here ? "laptop" : "monitor"} size={16} />, ...(e.here ? { detail: S.thisEnvironment } : e.online ? {} : { detail: S.environmentOff, off: true }), checked: e.name === environment, onPick: () => setEnvironment(e.name) })) },
      ...(p.onAddEnvironment !== undefined ? [{ items: [{ id: "add", label: S.addEnvironment, icon: <MossIcon name="plus" size={16} />, action: true, onPick: p.onAddEnvironment }] }] : []),
    ] },
    agent: { label: S.agent, side: "end", keys: true, sections: [{ items: (choices ?? []).map((c) => ({ id: c.id, label: c.name, icon: agentMark(c), checked: c.id === agent, ...(c.installed ? {} : { off: true, detail: S.notInstalledLabel }), onPick: () => setAgent(c.id) })) }] },
    model: { label: S.modelEffort, side: "end", keys: true, sections: menu !== "model" ? [] : [
      ...(opts?.source !== undefined && opts.source !== "catalog" && chosen !== undefined ? [{ items: [{ id: "own-default", label: S.ownDefault(chosen.name), checked: pick?.model === undefined, onPick: () => setPick({}) }] }] : []),
      ...modelSections({ model: pick?.model ?? "", ...(pick?.effort !== undefined ? { effort: pick.effort } : {}), models, efforts, ...(opts?.models.find((m) => m.id === pick?.model)?.defaultEffort !== undefined ? { defaultEffort: opts!.models.find((m) => m.id === pick!.model)!.defaultEffort! } : {}), onChange: setPick, find: inner, onFind: setInner, all: allModels, onAll: () => setAllModels(true) }),
    ] },
  };
  const menuAt = (which: StartMenu) => {
    if (menu !== which) return null;
    const m = drawn[which];
    return (
      <div className="cv-start__menu" data-side={m.side} data-of={menu}>
        <ChoiceMenu {...(m.find && folderNote ? { note: folderNote } : {})} label={m.label} side={m.side} place="below" sections={m.sections} opener={pills[which]} onClose={close} {...(m.keys ? { keys: true } : {})} {...(m.find ? { find: { label: (chat ? S.findFolderOnly : S.findFolder), value: find, onChange: setFind } } : {})} />
      </div>
    );
  };
  const pill = (which: Exclude<StartMenu, "add">, name: string, body: React.ReactNode, about?: Refusal["about"]) => (
    <span className="cv-start__at">
      <button ref={pills[which]} type="button" className="cv-start__pill" data-start={which} aria-haspopup="menu" aria-expanded={menu === which} aria-label={name} title={name} data-refused={(about !== undefined && refusal?.about === about) || undefined} disabled={busy || unsent !== undefined} onClick={toggle(which)}>
        {body}
        <MossIcon name="chevron-down" size={14} />
      </button>
      {menuAt(which)}
    </span>
  );

  return (
    <section className="cv-start" data-compose={compose || undefined} aria-label={chat ? S.untitledChat : S.newSession} onKeyDown={compose ? (e) => { if (e.key.toLowerCase() === "u" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) { e.preventDefault(); files.current?.click(); } } : undefined} onDragOver={(e) => { if (!source.narrow()) e.preventDefault(); }} onDrop={onDrop}>
      {!compose && p.onNews !== undefined && <button type="button" className="cv-start__news" onClick={() => { setRefusal(undefined); void Promise.resolve(p.onNews?.()).catch(refuse); }}>{S.whatsNew}</button>}
      <div className="cv-start__page">
        {!compose && <div className="cv-start__head" data-chat={chat || undefined}>
          <h1 className="cv-start__title">{chat ? S.chatGreeting(p.hour ?? new Date().getHours(), p.personName?.trim().split(/\s+/)[0] || undefined) : p.greeting ?? greetingOf(new Date().getDate())}</h1>
          <span className="cv-start__shard"><SessionShard size={34} mood={busy ? "working" : "idle"} /></span>
        </div>}
        <div className="cv-start__box">
          {attached.length > 0 && (
            <ul className="cv-start__pictures">
              {attached.map((x) => (
                <li key={x.id} className={x.preview === undefined ? "cv-start__file" : "cv-start__picture"} title={x.name}>
                  {x.preview === undefined ? <><MossIcon name="file" size={16} /><span className="cv-start__word">{x.name}</span></> : <img src={x.preview} alt={x.name} />}
                  <button type="button" className="cv-start__remove" aria-label={S.removeAttached(x.name)} onClick={() => setAttached((was) => was.filter((y) => y.id !== x.id))}><MossIcon name="close" size={12} /></button>
                </li>
              ))}
            </ul>
          )}
          <textarea ref={field} data-moss-types-on="start" className="cv-start__field" rows={2} value={draft} placeholder={chat ? S.chatTask : compose ? S.write : S.task} aria-label={chat ? S.chatTask : compose ? S.write : S.task} autoFocus disabled={busy} onChange={(e) => onDraft(e.target.value)} onKeyDown={onKeyDown} onPaste={onPaste} />
          <div className="cv-start__row">
            {compose ? (
              <>
                <button type="button" className="cv-start__icon" aria-label={S.addFiles} title={S.addFiles} disabled={busy || !wide} onClick={() => files.current?.click()}><MossIcon name="paperclip" size={18} /></button>
                {chat ? <span className="cv-start__in">{S.untitledChat}</span> : folder !== undefined && <span className="cv-start__in">{S.startsIn(folder.name, environment !== here && environment !== "" ? environment : undefined)}</span>}
              </>
            ) : <span className="cv-start__at">
              <button ref={pills.add} type="button" className="cv-start__icon" aria-label={S.add} title={S.add} aria-haspopup="menu" aria-expanded={menu === "add"} disabled={busy} onClick={toggle("add")}><MossIcon name="plus" size={18} /></button>
              {menuAt("add")}
            </span>}
            <input ref={files} type="file" hidden multiple onChange={(e) => { addFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
            {p.mic !== undefined && <span className="cv-start__mic">{p.mic(insert)}</span>}
            {something && <button type="button" className="cv-start__send" aria-label={unsent !== undefined ? S.sendMessage : chat ? S.startChat : S.startSession} title={unsent !== undefined ? S.sendMessage : chat ? S.startChat : S.startSession} disabled={unsent !== undefined ? !something || busy : !ready} onClick={send}><MossIcon name="arrow-up" size={16} /></button>}
          </div>
        </div>
        {compose && !chat && lists.home !== undefined && folder === undefined && refusal === undefined && (
          <p className="cv-start__line" role="status"><span>{S.needsFolder}</span><button type="button" className="cv-start__act" onClick={p.compose!.onPage}>{S.pickFolder}</button></p>
        )}
        {!compose && <div className="cv-start__under">
          {chat ? pill("folder", folder === undefined ? S.addFolder : S.folderPill(folder.name), <><MossIcon name="folder" size={16} /><span className="cv-start__word">{folder?.name ?? S.folder}</span></>, "folder") : pill("folder", folder === undefined ? S.pickFolder : S.folderPill(folder.name), <><MossIcon name="folder" size={16} /><span className="cv-start__word">{folder?.name ?? S.pickFolder}</span></>, "folder")}
          {chat && (
            <button type="button" className="cv-start__pill" aria-pressed={isPrivate} disabled={busy || unsent !== undefined} onClick={() => setPrivate(!isPrivate)}>
              <MossIcon name={isPrivate ? "lock" : "unlock"} size={16} /><span className="cv-start__word">{S.privateChat}</span>
            </button>
          )}
          {!chat && git !== undefined && pill("where", `${S.whereMenu}: ${worktree === undefined ? S.inFolder : S.ownWorktree}`, <><MossIcon name={worktree === undefined ? "branch" : "worktree"} size={16} /><span className="cv-start__word">{worktree === undefined ? git.branch ?? S.inFolder : S.ownWorktree}</span></>, "worktree")}
          {!chat && environments.length > 0 && (wide
            ? pill("environment", S.environmentPill(environment ?? ""), <><MossIcon name={environment === here ? "laptop" : "monitor"} size={16} /><span className="cv-start__word">{environment}</span></>, "environment")
            : <span className="cv-start__pill" data-still="" aria-label={S.environmentPill(here ?? "")}><MossIcon name="laptop" size={16} /><span className="cv-start__word">{here}</span></span>)}
          <span className="cv-start__push" />
          {!chat && chosen !== undefined && (choices?.length ?? 0) > 1 && pill("agent", S.agentPill(chosen.name), agentMark(chosen), "agent")}
          {models.length > 0 && pick !== undefined && pill("model", S.modelPill(label ?? S.ownDefault(chosen?.name ?? "")), <><span className="cv-start__word">{label?.replace(/^Claude (?=\S)/, "") ?? S.defaultEffort}</span>{pick.effort !== undefined && <span className="cv-start__quiet">{effortName(pick.effort)}</span>}</>)}
          {chat && chatLevel !== undefined && <span className="cv-start__pill" data-still="" aria-label={S.levelPill(chatLevel)}><span className="cv-start__word">{chatLevel}</span></span>}
        </div>}
        {choices !== undefined && !choices.some((c) => c.installed) && <p className="cv-start__line" role="status">{S.noAgents}</p>}
        {chat && isPrivate && !compose && <p className="cv-start__line" data-private="" role="status"><span>{privateLine()}<HelpMark text={privateHelp()} /></span></p>}
        {chat && (p.windows ?? onWindows()) && <p className="cv-start__line" role="status">{S.chatNoCommands}</p>}
        {cloning !== undefined && (
          <p className="cv-start__line" role="status">
            <span>{S.cloning(cloning.repo, cloning.step, cloning.percent)}</span>
            <button type="button" className="cv-start__act" onClick={() => { void source.cloneStop(cloning.environment, cloning.id).catch(refuse); setCloning(undefined); }}>{S.stopCloning}</button>
          </p>
        )}
        {slow !== undefined && <p className="cv-start__line" role="status">{slow === "worktree" ? S.makingWorktree : S.startingSession}</p>}
        {started !== undefined && <p className="cv-start__line" role="status">{started}</p>}
        {refusal !== undefined && (
          <p className="cv-start__line" data-bad="" role="alert">
            <span>{saidWords(refusal.why)}</span>
            {unsent !== undefined && <button type="button" className="cv-start__act" onClick={() => p.onStarted(unsent)}>{S.openSession}</button>}
          </p>
        )}
        <div ref={p.belowRef} />
      </div>
    </section>
  );
}
