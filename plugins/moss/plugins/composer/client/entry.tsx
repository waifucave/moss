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
// pictures ride a message to a session (`user.send`'s images), at most four; in a coding session any other file goes too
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
import { modelName } from "@waifucave/moss-plugin-sdk/choice-menu";
import { useMoveSession } from "@waifucave/moss-plugin-sdk/move";
import { usePreviewUrls } from "@waifucave/moss-plugin-sdk/preview-urls";
import { Spot, useApprovals, useComposerHost, useKept, usePluginApi, useSpotEntries, useTokens, useUserSend, useWordsAtCursor, useCore, useOpenLink } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Composer } from "./Composer";
import { argsFor, inScope, refusalText, resultText, type SlashCommand } from "./slash";
import { MOSS_LEVELS } from "./levels";
import { S } from "./strings";
import type { ComposerActionId, ComposerBranches, ComposerModel, ComposerModelChoice, ComposerProps, ComposerSlash } from "./types";

type SessionKind = "bot" | "side-thread" | "agent" | "coding";

export interface ComposerEntryProps {
  /** Words to put in the box, each `n` once. */
  fill?: { text: string; n: number };
  bot: { id: string; name: string };
  session: string;
  sessionKind?: SessionKind;
  /** Opens the plugins' page, at one of them when it is named (the shell's). */
  onOpenPlugins?: (id?: string) => void;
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
  sideChatOff?: string;
  /** The main conversation of a project: asked for work, and its folder and environment are the project's, shown beside it. */
  lead?: boolean;
  onFork?: () => void;
  forkOff?: string;
}

/** A failed read is tried again after these waits (ms), then left: a read that fails while the window's document reloads, or
 *  while the core is busy, must not leave the picker on what it had when it mounted. */
export const LOAD_RETRY_MS: readonly number[] = [300, 900, 2700];

/** Reads something the composer shows, again whenever `deps` change.
 *  - The value already held stays while the next read runs (no blank between two reads).
 *  - A read that finishes after `deps` changed again is still used while nothing is held yet: the models list takes about
 *    a second on a busy core, and the session's status changes in that second, so throwing the first answer away doubled
 *    the wait (and kept doing so for as long as the status kept changing). Once a value is held, only the newest read counts.
 *  - A read that fails is tried again (LOAD_RETRY_MS), not swallowed into a picker that stays empty. */
function useLoad<T>(load: () => Promise<T> | undefined, deps: readonly unknown[]): T | undefined {
  const [value, setValue] = useState<T | undefined>(undefined);
  const held = useRef(false);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (n: number): void => {
      load()?.then(
        (v) => {
          if (!live && held.current) return;
          held.current = true;
          setValue(v);
        },
        () => {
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
  return value;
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

/** A message carries at most this many pictures (`user.send`'s own bound, the desktop app's check). */
export const MAX_PICTURES = 4;
/** One picture is at most this many bytes (the desktop app's `sendImages` bound). */
export const MAX_PICTURE_BYTES = 7_500_000;

/** A message to a coding session carries at most this many files beside its pictures, each at most this big (the protocol's
 *  `PUT_FILES_MAX` and `PUT_FILE_MAX_BYTES`). */
export const MAX_FILES = 8;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

export type PictureMediaType = "image/png" | "image/jpeg" | "image/webp";

/** The picture type a name (and, when the picker or clipboard gives one, a MIME type) is, or undefined when it is not a
 *  PNG, JPEG or WebP picture — the only kinds a message to a session can carry. */
export function pictureMediaType(name: string, type?: string): PictureMediaType | undefined {
  if (type === "image/png" || type === "image/jpeg" || type === "image/webp") return type;
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase();
  return ext === "png" ? "image/png" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : undefined;
}

interface HeldFile {
  id: string;
  name: string;
  /** A picture's; any other file has none. */
  mediaType?: PictureMediaType;
  previewUrl?: string;
  /** Its bytes, read when it was attached (the send itself stays inside its key press or click). */
  bytes: Promise<Uint8Array>;
}

/** A session's folder as the person writes it: `~/projects/moss` for one in its computer's home. */
export const writtenPath = (root: string): string => (root.startsWith("home/") ? `~/${root.split("/").slice(2).join("/")}`.replace(/\/$/, "") : root);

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
  const addedEntries = added.filter((e) => e.key === undefined || !isMicKey(e.key));
  // A pick changes the session's own model: the session is read again after it, so the label says what the next turn runs on.
  const [rev, setRev] = useState(0);
  const loadedSession = useLoad(() => api.sessions?.get?.(props.session), [api, props.session, rev]);
  // The session's own changes arrive live (`sessions.watch`): an attach mid-conversation moves the pill at once.
  const [liveSession, setLiveSession] = useState<SessionView | undefined>(undefined);
  useEffect(() => {
    setLiveSession(undefined);
    return api.sessions?.watch?.((v: SessionView) => { if (v.id === props.session) setLiveSession(v); });
  }, [api, props.session]);
  const session = liveSession ?? loadedSession;
  const kind = session?.kind ?? props.sessionKind;
  const computers = useLoad(() => api.computers?.list?.(), [api]);
  // Read again after a pick and when the session's state changes: its agent reports its options once it has started.
  const catalog = useLoad(() => host?.models(), [host, rev, session?.status]);
  // The draft is the user's: it outlives a reload of the window's document (installing or turning on a plugin with
  // its own layer loads it again), per conversation.
  const [draft, setDraft] = useKept<string>(`composer.draft:${props.session}`, "");
  const [notice, setNotice] = useState<string | undefined>(undefined);
  // What each button gets: words of a plugin's (a dictation's) land where the cursor is.
  const field = useRef<HTMLTextAreaElement>(null);
  const insert = useWordsAtCursor(field, draft, setDraft);
  // Words the window puts in the box at the person's press elsewhere on the page (a project's suggestion): after what is written there.
  const filled = useRef(0);
  const fill = props.fill;
  useEffect(() => {
    if (fill === undefined || fill.n === filled.current) return;
    filled.current = fill.n;
    setDraft((was) => (was.trim() === "" ? fill.text : `${was.trimEnd()}\n${fill.text}`));
    field.current?.focus();
  }, [fill, setDraft]);
  // What is attached with +, dropped or pasted: held here (bytes read at attach time, so the send stays inside its
  // own press), shown as chips by the composer, and sent with the words. Outside a coding session anything that is not a
  // PNG, JPEG or WebP picture is refused with a line; what is over the size or count bounds always is.
  const [heldFiles, setHeldFiles] = useState<HeldFile[]>([]);
  const held = useRef<HeldFile[]>([]);
  usePreviewUrls(heldFiles.map((f) => f.previewUrl));
  const heldSeq = useRef(0);
  const takesFiles = kind === "coding";
  const [sending, setSending] = useState(false);
  const drop = useCallback((gone: (f: HeldFile) => boolean): void => {
    held.current = held.current.filter((f) => !gone(f));
    setHeldFiles(held.current);
  }, []);
  // A real drop reaches this page twice: once as `File`s (the composer's own drop) and once as grants (the preload
  // reads the dropped files' paths in main and tells the page). The same picture arriving by both doors within a
  // moment is one picture.
  const handedOver = useRef(new Map<string, number>());
  const take = useCallback((items: { name: string; mediaType?: string; size?: number; previewUrl?: string; bytes: Promise<Uint8Array> }[]): void => {
    const said: string[] = [];
    const say = (line: string): void => { if (!said.includes(line)) said.push(line); };
    const pictures = held.current.filter((f) => f.mediaType !== undefined).length;
    let room = MAX_PICTURES - pictures;
    let fileRoom = MAX_FILES - (held.current.length - pictures);
    const keep: HeldFile[] = [];
    for (const item of items) {
      const mediaType = pictureMediaType(item.name, item.mediaType);
      if (mediaType === undefined && !takesFiles) { say(S.attachPicturesOnly); continue; }
      const id = `attached-${heldSeq.current + 1}`;
      if (mediaType === undefined) {
        if (item.size === 0) { say(S.attachUnread(item.name)); continue; }
        if (item.size !== undefined && item.size > MAX_FILE_BYTES) { say(S.attachFileTooBig); continue; }
        if (fileRoom <= 0) { say(S.attachTooManyFiles); continue; }
        fileRoom--;
        heldSeq.current++;
        keep.push({ id, name: item.name, bytes: item.bytes });
        // A folder dropped on the box looks like a file until it is read.
        item.bytes.then((b) => b.length > 0, () => false).then((ok) => {
          if (ok || !held.current.some((f) => f.id === id)) return;
          drop((f) => f.id === id);
          setNotice(S.attachUnread(item.name));
        });
        continue;
      }
      if (item.size !== undefined && item.size > MAX_PICTURE_BYTES) { say(S.attachPictureTooBig); continue; }
      if (room <= 0) { say(S.attachTooManyPictures); continue; }
      room--;
      heldSeq.current++;
      keep.push({ id, name: item.name, mediaType, ...(item.previewUrl !== undefined ? { previewUrl: item.previewUrl } : {}), bytes: item.bytes });
    }
    if (keep.length > 0) {
      held.current = [...held.current, ...keep];
      setHeldFiles(held.current);
    }
    if (said.length > 0) setNotice(said.join(" "));
  }, [drop, takesFiles]);
  const addFiles = useCallback((files: File[]): void => {
    const now = Date.now();
    for (const f of files) handedOver.current.set(`${f.name}:${f.size}`, now + 2_000);
    take(files.map((f) => {
      let previewUrl: string | undefined;
      if (pictureMediaType(f.name, f.type) !== undefined) try { previewUrl = URL.createObjectURL(f); } catch { previewUrl = undefined; }
      return { name: f.name, mediaType: f.type, size: f.size, ...(previewUrl !== undefined ? { previewUrl } : {}), bytes: f.arrayBuffer().then((b) => new Uint8Array(b)) };
    }));
  }, [take]);
  const addGrants = useCallback((grants: readonly unknown[]): void => {
    const now = Date.now();
    const items: { name: string; size?: number; previewUrl?: string; bytes: Promise<Uint8Array> }[] = [];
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
      items.push({ name: grant.name, ...(size !== undefined ? { size } : {}), previewUrl: url, bytes: fetch(url).then((r) => { if (!r.ok) throw new Error("the file couldn't be read"); return r.arrayBuffer(); }).then((b) => new Uint8Array(b)) });
    }
    if (items.length > 0) take(items);
  }, [api, take, takesFiles]);
  // Files dropped on the page arrive as grants too (above): take those the composer's own drop didn't already bring.
  useEffect(() => api.files?.onDrop?.((grants) => addGrants(grants)), [api, addGrants]);
  const attach = useCallback((): void => {
    void Promise.resolve(api.files?.pickOpen?.({ multiple: true })).then(
      (r) => { if (r !== undefined && "grants" in r) addGrants(r.grants as unknown[]); },
      () => { if (!takesFiles) setNotice(S.attachPicturesOnly); },
    );
  }, [api, addGrants, takesFiles]);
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
  const root = session?.root;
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
  const running = session?.status === "prompting" || session?.status === "starting" || session?.status === "cancelling";
  const cardPending = cards.some((c) => c.session === props.session);
  // Where the session can go on: the engine moves a coding session of the person's own that works here (no bot's task, no project's), so only that one's
  // environment name opens a menu. The page itself is the one the sidebar's menu opens.
  const call = useCallback((method: string, params: unknown) => (core!.call as (m: string, p: unknown) => Promise<unknown>)(method, params), [core]);
  const goTo = props.onOpenSession;
  const move = useMoveSession({ call: core ? call : undefined, aside: cardPending, onOpen: (id) => { if (id !== props.session) goTo?.(id); } });
  const own = core && goTo !== undefined && kind === "coding" && session !== undefined && session.bot === undefined && session.project === undefined && session.archived !== true && computer?.link === "self";
  const folderName = root?.split("/").filter(Boolean).pop();
  const begin = kind === "coding" && props.onNewSession !== undefined && where !== undefined && folderName !== undefined
    ? (name?: string) => props.onNewSession!({ computer: name ?? where, folder: folderName }) : undefined;
  const others = (computers ?? []).filter((c) => c.name !== where && c.kind !== "phone")
    .map((c) => ({ name: c.name, ...(c.kind !== undefined ? { kind: c.kind } : {}), ...(c.hasDisplay !== undefined ? { hasDisplay: c.hasDisplay } : {}), ...(c.state === "online" || c.link === "self" ? {} : { off: S.environmentOff }) }));
  const moves = own === true && others.length > 0;
  const environments: ComposerProps["environments"] = !moves && begin === undefined ? undefined : {
    others,
    ...(moves ? { onContinue: (name: string) => move.open(props.session, session?.title?.trim() || S.thisSession, name) } : {}),
    ...(begin !== undefined ? { onNew: begin } : {}),
  };
  const current = session?.model;
  const effort = session?.effort;
  const models = modelsOf(catalog);
  const currentModel = models.find((m) => m.id === current);
  const options = host === undefined ? [] : optionsOf(catalog);
  const [commands, setCommands] = useState<SlashCommand[] | undefined>(undefined);
  const [slashResult, setSlashResult] = useState<ComposerSlash["result"]>(undefined);

  // A composer whose command list the app refuses (its plugin holds no `commands.run`) has no slash menu: a `/` line is
  // plain text it sends like any other.
  const [noCommands, setNoCommands] = useState(false);
  const slash: ComposerSlash | undefined =
    host !== undefined && !noCommands
      ? {
          commands,
          onOpen: () => {
            setCommands(undefined);
            host.commands!().then(
              (r) => setCommands((Array.isArray(r?.commands) ? r.commands : []).filter((c) => inScope(c, kind))),
              () => {
                setCommands([]);
                setNoCommands(true);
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
                setSlashResult({ name: display, text: resultText(r?.result), refused: false });
                // The line went to the plugin; anything typed since stays.
                setDraft((d) => (d === ran ? "" : d));
              },
              (err: unknown) => setSlashResult({ name: display, text: refusalText(err), refused: true }),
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
            host.setModel(next, nextEffort).then(() => setRev((n) => n + 1), () => setNotice(S.modelRefused));
          },
        }
      : undefined;

  // How full the context is, read again as a turn begins and ends; an agent that reports none has no meter.
  const full = useLoad<{ used: number; tokens: number; window: number } | { reported: false } | null>(() => (host && kind === "coding" ? core?.call("session.context", { id: props.session }) : undefined), [core, props.session, kind, session?.status]);
  const branches: ComposerBranches | undefined = core && kind === "coding" && session?.branch !== undefined ? {
    read: () => core.call("session.branches", { id: props.session }).then((b) => b.branches),
    onSwitch: (branch, create) => { setNotice(undefined); core.call("session.switchBranch", { id: props.session, branch, ...(create ? { create } : {}) }).catch((err: unknown) => setNotice(refusalText(err))); },
    onCopy: (branch) => void globalThis.navigator?.clipboard?.writeText(branch).catch(() => undefined),
  } : undefined;

  const connectors = useLoad(() => (kind === "coding" && props.onOpenPlugins !== undefined ? core?.call("session.connectors", { id: props.session }) : undefined), [core, props.session, kind]);
  const plugins: ComposerProps["plugins"] = kind === "coding" && props.onOpenPlugins !== undefined ? { list: (connectors?.items ?? []).map((c: { plugin: string; name: string; needSignIn: boolean }) => ({ id: c.plugin, name: c.name, needSignIn: c.needSignIn })), onOpen: props.onOpenPlugins } : undefined;

  // The folder's menu: on this computer it opens in the file manager; its repository is what the session's changes name.
  const openLink = useOpenLink();
  const here = computer?.link === "self";
  const repository = useLoad(() => (kind === "coding" && root !== undefined ? core?.call("session.changes", { id: props.session }).then((c) => c?.repository) : undefined), [core, props.session, kind, root]);
  const folder: ComposerProps["folder"] = core && kind === "coding" && root !== undefined ? {
    ...(here ? { onShow: () => { setNotice(undefined); core.call("session.folderOpen", { id: props.session }).catch((err: unknown) => setNotice(refusalText(err))); } } : {}),
    ...(repository !== undefined && /^[\w.-]+\/[\w.-]+$/.test(repository) ? { repository: { name: repository, onOpen: () => void openLink(`https://github.com/${repository}`).catch(() => false) } } : {}),
    onCopyPath: () => void globalThis.navigator?.clipboard?.writeText(writtenPath(root)).catch(() => undefined),
    ...(props.onOpenPanel !== undefined ? { onTerminal: () => props.onOpenPanel!("terminal") } : {}),
  } : undefined;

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
  const rests = kind === "coding" && !beside && session?.status === "idle" && !cardPending;
  const asks = suggests === true && rests && draft === "" && heldFiles.length === 0;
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
    <Composer
      {...(environments ? { environments } : {})}
      {...(props.openLevel !== undefined ? { openLevel: props.openLevel } : {})}
      controlsInside={controlsInside}
      botName={props.bot.name}
      value={draft}
      fieldRef={field}
      onChange={(v) => { setNotice(undefined); setDraft(v); }}
      onSend={(message) => {
        // The user's own words, from inside this key press or click: the app's one door for them (`pill.send`).
        if (!send || sending) return;
        setNotice(undefined);
        // The bytes were read when they were attached: this await is already settled by send time, so the send still rides
        // this press. A refused send keeps the words and what is attached here.
        const going = held.current.filter((f) => message.attachments.some((a) => a.id === f.id));
        const along = (async () => {
          const images: { mediaType: PictureMediaType; data: Uint8Array }[] = [];
          const files: { name: string; data: Uint8Array }[] = [];
          for (const f of going) {
            if (f.mediaType !== undefined) images.push({ mediaType: f.mediaType, data: await f.bytes });
            else files.push({ name: f.name, data: await f.bytes });
          }
          return { ...(images.length > 0 ? { images } : {}), ...(files.length > 0 ? { files } : {}) };
        })();
        // Files take a while to another environment: nothing is sent twice meanwhile, and what is typed or attached since stays.
        if (going.length > 0) setSending(true);
        void along.then((with_) => send({ session: props.session }, { text: message.text, ...with_ })).finally(() => setSending(false)).then(() => { setDraft((d) => (d === message.text ? "" : d)); drop((f) => going.includes(f)); }, (err: unknown) => {
          // The send was refused: the draft stays, and the person is told why in a few words (the reason is in the app's log).
          const text = err instanceof Error ? err.message : "";
          // The engine's own sentence, when the app marked one (a computer that is off, an older MOSS…): shown as it is. Anything else is
          // the app's own wording, which keeps its lines below (the stopped one, the gesture one) or the general one.
          const at = text.indexOf(S.engineSaid);
          const said = at < 0 ? "" : text.slice(at + S.engineSaid.length).trim();
          setNotice(said !== "" ? S.sendRefusedBecause(said) : /isn't running/.test(text) ? S.sendRefusedStopped : /key press or click/.test(text) ? S.sendRefusedGesture : S.sendRefused);
        });
      }}
      {...(asks && next?.session === props.session && next.messages.length > 0 ? { next: { messages: next.messages, onPick: (text: string) => { setNotice(undefined); setDraft(text); field.current?.focus(); } } } : {})}
      notice={notice}
      running={running}
      onStop={host ? () => void host.interrupt().catch(() => undefined) : undefined}
      cardPending={cardPending}
      {...(slash ? { slash } : {})}
      {...(model ? { model } : {})}
      {...(options.length > 0 && host !== undefined
        ? {
            options: options.map((o) => ({
              id: o.id, name: o.name, ...(o.current !== undefined ? { value: o.current } : {}), values: o.values,
              // The person's pick, through the engine; the agent may refuse it, which is said as a refused model is.
              onChange: (value: string) => {
                setNotice(undefined);
                host.setOption(o.id, value).then(() => setRev((n) => n + 1), () => setNotice(S.optionRefused));
              },
            })),
          }
        : {})}
      {...(computer && !beside
        ? {
            level: {
              computer: computer.name,
              // A coding session's own level; without one it follows its computer's.
              level: session?.level ?? computer.level,
              levels: MOSS_LEVELS,
              ...(kind === "coding" && host !== undefined ? {
                follows: computer.level,
                // The session's view brings the new level; a no in MOSS's own question changes nothing and needs no words.
                onRequest: (level: string | null) => { setNotice(undefined); host.setLevel(level).catch((err: unknown) => { if (!/wasn't confirmed/.test(refusalText(err))) setNotice(S.levelRefused); }); },
              } : {}),
            },
          }
        : {})}
      {...(attached ? { attached } : {})}
      {...(place && !beside && !lead ? { place } : {})}
      {...(full && "used" in full ? { context: full } : kind === "coding" && host ? { contextLater: true } : {})}
      {...(branches && !beside && !lead ? { branches } : {})}
      {...(folder && !beside && !lead ? { folder } : {})}
      {...(plugins ? { plugins } : {})}
      {...(lead ? { placeholder: S.placeholderLead(props.bot.name) } : slash ? { placeholder: S.placeholderCommands } : {})}
      renderAction={(id: ComposerActionId, standard: ReactNode) => (
        <Spot name="composer.action" spotKey={id} props={{ bot: props.bot, session: props.session, insert }} fallback={standard} />
      )}
      attachments={heldFiles.map((p) => ({ id: p.id, kind: p.mediaType !== undefined ? "image" as const : "file" as const, name: p.name, ...(p.previewUrl !== undefined ? { previewUrl: p.previewUrl } : {}) }))}
      maxAttachments={takesFiles ? MAX_PICTURES + MAX_FILES : MAX_PICTURES}
      takesFiles={takesFiles}
      sending={sending}
      onAttach={attach}
      onAddFiles={addFiles}
      onRemoveAttachment={removeAttached}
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
