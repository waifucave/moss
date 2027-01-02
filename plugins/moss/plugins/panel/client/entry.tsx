// The column beside the conversation, on the runtime:
// - `SessionColumn` fills the shell's `panel` keyed `session`, for a coding session or an agent: its agents, where it
//   runs (the computer, the root folder, the repositories), connectors, outputs, and a coding session's changes
//   with the pull requests they became. Clicking an agent opens its live tab in the panel.
// The session, its agents and the computers come through the plugin API. Its changes and pull requests, its tasks, its
// branches, outputs and connectors are the core's own calls (`session.changes` and the rest), each read from
// the computer that runs the session, and read again when its row says something moved. What the person presses (another
// branch, a pull request, a stop) is theirs alone (`sessions.work`).
import type { ComputerView, PluginApi, SessionView as Session } from "@waifucave/moss-plugin-sdk";
import { copyText, notCopied, errorWords, AppView, type CoreClient, useBackendNames, useCore, useOpenLink, usePluginApi, windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import { useWorkLabels } from "@waifucave/moss-plugin-sdk/work-labels";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconClose } from "./icons";
import { keptOf, orderOf } from "./order";
import { FEW_TASKS, SessionView } from "./SessionView";
import { S } from "./strings";
import { TasksPanel } from "./TasksPanel";
import { GATHER, isOver, rawOnes, readInside, rowsOf, useTasks, withLabels } from "./tasks";
import type { SessionKind, SessionTaskRow, SessionViewProps, TasksPanelProps } from "./types";

/** `session.changes`, as the core answers it. */
interface Changes { label: string; repository?: string; added: number; removed: number; files: number; canCreatePr?: boolean; prs: { number: number; repo: string; title: string; url: string; state: "open" | "draft" | "merged" | "closed"; checks?: "running" | "passed" | "failed"; counts?: { total: number; done: number; failed: number }; added?: number; removed?: number; linked?: true }[] }

/** MOSS's own coding agent, as a session's backend names it. */
const MOSS_CODE = "moss-code";

/** The folder a tree path names (`home/Studio/projects/moss` → `moss`), with where it sits. */
function folder(path: string): { name: string; path: string; at?: string } {
  const parts = path.split("/").filter(Boolean);
  const name = parts.pop() ?? path;
  const at = parts.length > 2 ? `~/${parts.slice(2).join("/")}` : undefined;
  return { name, path, ...(at ? { at } : {}) };
}

interface Loaded {
  session?: Session;
  computers: ComputerView[];
  changes?: Changes;
  outputs?: { items: { id: string; name: string; kind: "page" | "file" | "image" }[]; more: number; /** The environment that has them, off now. */ away?: string };
  connectors?: { total: number; needSignIn: number; items?: { plugin: string; name: string; needSignIn: boolean; canSignIn?: true; icon?: true; off?: boolean; pages?: { id: string; name: string }[] }[] };
}

/** What of the session's row tells that its changes moved. */
const workKey = (v: Session) => JSON.stringify([v.branch, v.changes, v.added, v.removed, v.prs]);

function useColumn(api: PluginApi, core: CoreClient | undefined, id: string | undefined, withChanges: boolean): [Loaded, () => Promise<void>, (limit: number) => void, () => Promise<void>] {
  const [loaded, setLoaded] = useState<Loaded>({ computers: [] });
  const reader = useRef<() => Promise<void>>(async () => {});
  const outputs = useRef<(limit: number) => void>(() => {});
  const connected = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (!id) return;
    let live = true;
    const quiet = <T,>(p: Promise<T> | undefined) => (p ? p.catch(() => undefined) : Promise.resolve(undefined));
    const put = (next: Partial<Loaded>) => { if (live) setLoaded((l) => ({ ...l, ...next })); };
    const changes = async () => { if (withChanges) put({ changes: (await quiet(core?.call("session.changes", { id }))) ?? undefined }); };
    reader.current = changes;
    outputs.current = (limit) => { void quiet(core?.call("session.outputs", { id, limit })).then((o) => { if (o) put({ outputs: o }); }); };
    connected.current = async () => { const c = await quiet(core?.call("session.connectors", { id })); if (c) put({ connectors: c }); };
    void Promise.all([
      quiet(api.sessions?.get?.(id)),
      quiet(api.computers?.list?.()),
      withChanges ? quiet(core?.call("session.changes", { id })) : Promise.resolve(undefined),
      quiet(core?.call("session.outputs", { id, limit: 5 })),
      quiet(core?.call("session.connectors", { id })),
    ]).then(([session, computers, first, outputs, connectors]) => {
      if (!live) return;
      setLoaded({
        ...(session ? { session } : {}),
        computers: computers ?? [],
        ...(first ? { changes: first } : {}),
        ...(outputs ? { outputs } : {}),
        ...(connectors ? { connectors } : {}),
      });
    });
    // The session's own row tells when to read its changes again.
    let was: string | undefined, wait: ReturnType<typeof setTimeout> | undefined;
    const stop = api.sessions?.watch?.((v: Session) => {
      if (!live || v.id !== id) return;
      put({ session: v });
      if (was !== workKey(v)) wait ??= setTimeout(() => { wait = undefined; void changes(); }, GATHER.ms);
      was = workKey(v);
    });
    // A connector's sign-in was made or ended.
    const off = core?.on("moss.settings.invalidate", () => void quiet(core.call("session.connectors", { id })).then((c) => { if (c) put({ connectors: c }); }));
    return () => { live = false; clearTimeout(wait); stop?.(); off?.(); };
  }, [api, core, id, withChanges]);
  const again = useCallback(() => reader.current(), []);
  const more = useCallback((limit: number) => outputs.current(limit), []);
  const reconnect = useCallback(() => connected.current(), []);
  return [loaded, again, more, reconnect];
}

export interface ColumnProps {
  session?: string;
  sessionKind?: SessionKind;
  /** The agent open in the panel now, and a way to open one there. */
  openAgent?: string;
  onOpenAgent?: (session: string) => void;
  /** Opens another panel of the session's (`diff`: its changes). */
  onOpenPanel?: (key: string) => void;
  /** Opens an address in the panel's browser. */
  onOpenAddress?: (url: string) => void;
  /** Goes to a message of the conversation, by its event's number. */
  onShowMessage?: (seq: number) => void;
  /** Where `main` goes: the shell's (a question for B, as for the sidebar). */
  navigate?: (route: { route: string; params: Record<string, string> }) => void;
}

/** The session's pinned answers, read again when its view says they changed; a side chat has none. */
function usePins(core: CoreClient | undefined, s: Session | undefined): { seq: number; text: string }[] {
  const [pins, setPins] = useState<{ of: string; pins: { seq: number; text: string }[] } | undefined>(undefined);
  const id = s?.sideOf === undefined ? s?.id : undefined, changed = s?.pins;
  useEffect(() => {
    if (core === undefined || id === undefined || changed === undefined) return setPins(undefined);
    let live = true;
    core.call("session.pins", { id }).then((r) => { if (live) setPins({ of: id, pins: r.pins }); }, () => undefined);
    return () => { live = false; };
  }, [core, id, changed]);
  return pins !== undefined && pins.of === id ? pins.pins : [];
}

/** The plugin's own account setting that keeps the sections' order: account settings go to the person's other environments. */
const ORDER_KEY = "sections";

/** Moves that follow each other this closely (an arrow key held down) are written once, with where they end: a page's writes are counted. */
export const KEEP_AFTER = { ms: 300 };

/** The sections' order, the same in every session, and what keeps a new one. Until the engine has it nothing older is read over it. */
function useOrder(api: PluginApi): [string[], (order: string[]) => void, string | undefined] {
  const [why, setWhy] = useState<string>();
  const change = useRef(0);
  const [kept, setKept] = useState<unknown>(undefined);
  const turn = useRef(0), writing = useRef(0);
  const waits = useRef<{ timer: ReturnType<typeof setTimeout>; write: () => void } | undefined>(undefined);
  const read = useCallback(() => {
    const mine = ++turn.current;
    void Promise.resolve().then(() => api.settings.get(ORDER_KEY)).then((v) => { if (mine === turn.current && writing.current === 0 && waits.current === undefined) setKept(v); }, () => undefined);
  }, [api]);
  useEffect(() => {
    let stop: (() => void) | undefined;
    try { stop = api.settings.watch(ORDER_KEY, read); } catch { /* no watch: the start's read is enough */ }
    read();
    return () => {
      turn.current++;
      stop?.();
      // The overview was closed right after a move: it is kept all the same.
      const w = waits.current;
      if (w !== undefined) { clearTimeout(w.timer); w.write(); }
    };
  }, [api, read]);
  const keep = useCallback((order: string[]) => {
    const mine = ++change.current;
    setWhy(undefined);
    const value = keptOf(order);
    setKept(value);
    clearTimeout(waits.current?.timer);
    const write = () => {
      waits.current = undefined;
      writing.current++;
      // Kept or refused: what the engine has then is what shows.
      void Promise.resolve().then(() => api.settings.set(ORDER_KEY, value ?? null)).catch(e => { if (mine === change.current) setWhy(errorWords(e) || S.orderFailed); }).then(() => { if (--writing.current === 0) read(); });
    };
    waits.current = { write, timer: setTimeout(write, KEEP_AFTER.ms) };
  }, [api, read]);
  return [useMemo(() => orderOf(kept), [kept]), keep, why];
}

/** A coding session's or an agent's column: `panel` keyed `session`. */
export function SessionColumn({ props }: { props: ColumnProps }) {
  const api = usePluginApi();
  const core = useCore();
  const nameOf = useBackendNames();
  const kind = props.sessionKind ?? "coding";
  const [data, again, moreOutputs, reconnect] = useColumn(api, core, props.session, kind === "coding");
  const beside = useTasks(api, core, props.session, kind === "coding" || kind === "bot", kind === "bot");
  const [order, setOrder, orderFailure] = useOrder(api);
  const pins = usePins(core, kind === "coding" ? data.session : undefined);
  const openLink = useOpenLink();
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [unopened, setUnopened] = useState<string | undefined>(undefined);
  const [pageId, setPageId] = useState<string>();
  useEffect(() => setPageId(undefined), [props.session]);
  const [signingIn, setSigningIn] = useState<string | undefined>(undefined);
  const waiting = data.connectors?.items?.filter((c) => c.canSignIn).map((c) => c.plugin).join(" ");
  useEffect(() => setSigningIn(undefined), [props.session, waiting]);
  useEffect(() => { setCreating(false); setProblem(undefined); setUnopened(undefined); }, [props.session, data.changes?.label]);
  const refused = useRefused(props.session);
  const plain = rowsOf(beside, nameOf);
  const rows = withLabels(plain, useWorkLabels(core, props.session, kind === "coding" ? rawOnes(plain.filter((t) => !isOver(t)).slice(0, FEW_TASKS)) : []));
  const s = data.session;
  if (!s || s.id !== props.session) return null;
  const page = pageId && kind === "coding" ? data.connectors?.items?.flatMap((c) => c.off || c.needSignIn ? [] : c.pages ?? []).find((p) => p.id === pageId) : undefined;
  if (page) return (
    <section className="cl-session cl-session--page" aria-label={page.name}>
      <button type="button" className="cl-session__row" aria-label={S.close(page.name)} onClick={() => setPageId(undefined)}>
        <IconClose /><span className="cl-session__name">{page.name}</span>
      </button>
      <div className="cl-session__page">
        <AppView key={page.id} call={{ session: s.id, callId: page.id }} fill fallback={<p role="status">{S.pageUnavailable}</p>} />
      </div>
    </section>
  );
  const computer = data.computers.find((c) => c.name === s.computer);
  // Its folder's repository, and the others it has pull requests in.
  const repositories = [...new Set([...(s.repository ? [s.repository] : []), ...(data.changes?.prs ?? []).map((p) => p.repo)])];
  // What MOSS's own agent is told and remembers is this environment's; another agent has files of its own for both.
  const own = kind === "coding" && s.backend === MOSS_CODE && computer?.link === "self";
  const codingAt = (item: string) => props.navigate!({ route: "settings", params: { section: "coding", item } });
  const environment: SessionViewProps["environment"] = {
    computer: s.computer,
    here: computer?.link === "self",
    ...(core && kind === "coding" ? { awake: { on: s.awake === true, onSwitch: (on: boolean) => void refused.watch("awake", core.call("session.keepAwake", { id: s.id, on })), ...refused.line("awake") } } : {}),
    // A chat's own folder is MOSS's, under a name that says nothing.
    folders: s.root && s.chat === undefined ? [folder(s.root)] : [],
    ...(repositories.length > 0 ? { repositories } : {}),
    ...(own && props.navigate ? { onInstructions: () => codingAt("coding.instructions"), onMemory: () => codingAt("coding.memory") } : {}),
    ...(s.branch ? { branch: s.branch } : {}),
    // (A row with a repository and no branch stands on a commit alone: a branch is made from there.)
    ...((s.branch || s.repository) && core && kind === "coding"
      ? {
          branches: {
            read: () => core.call("session.branches", { id: s.id }).then((b: { branches: { name: string; remote?: boolean; elsewhere?: boolean }[] }) => b.branches),
            onSwitch: (branch: string, create: boolean) => core.call("session.switchBranch", { id: s.id, branch, ...(create ? { create } : {}) }),
            onCopy: () => copyText(s.branch!),
          },
        }
      : {}),
  };
  const createPr = (draft: boolean) => {
    setCreating(true);
    setProblem(undefined);
    core!.call("session.createPr", { id: s.id, ...(draft ? { draft } : {}) }).then(() => again(), (err: unknown) => setProblem(errorWords(err))).finally(() => setCreating(false));
  };
  // A coding session's tasks have a panel of their own: the overview shows the first few that run, and the way there.
  const panel = kind === "coding" && props.onOpenPanel !== undefined;
  const changes = data.changes;
  return (
    <>
    {orderFailure && <p className="cl-session__note" role="status">{orderFailure}</p>}
    <SessionView
      kind={kind}
      order={order} onOrder={setOrder}
      agents={panel ? rows.filter((t) => !isOver(t)) : rows}
      {...(core && (panel || kind === "bot") ? { onStopTask: (t: SessionTaskRow) => void refused.watch("stop", core.call("session.stopTask", { id: s.id, task: t.task ?? t.id }), t.task ?? t.id).then(beside.again) } : {})}
      {...(refused.line("stop", rows).problem !== undefined ? { stopProblem: refused.line("stop", rows).problem } : {})}
      {...(panel ? { finishedTasks: Math.max(beside.tasks?.finished ?? 0, rows.filter(isOver).length), failedTasks: rows.filter((t) => isOver(t) && t.status !== "completed").length, onOpenTasks: () => props.onOpenPanel!("tasks") } : {})}
      {...(props.onOpenAddress ? { onOpenAddress: props.onOpenAddress } : {})}
      {...(props.onOpenAgent ? { onOpenAgent: props.onOpenAgent } : {})}
      environment={environment}
      {...(core && pins.length > 0 ? { pins: { items: pins, ...(props.onShowMessage ? { onShow: props.onShowMessage } : {}), onUnpin: (seq: number) => void refused.watch("pins", core.call("session.pin", { id: s.id, seq, on: false })), ...refused.line("pins") } } : {})}
      {...(data.connectors ? { connectors: { ...data.connectors, onPage: setPageId, ...(core && kind === "coding" ? { onSwitch: (plugin: string, on: boolean) => void refused.watch("connectors", core.call("session.setPlugin", { id: s.id, plugin, on })).then(reconnect), ...refused.line("connectors") } : {}), ...(props.navigate ? { onOpen: (id?: string) => props.navigate!({ route: "plugins", params: id === undefined ? {} : { id } }) } : {}),
        ...(core ? { onSignIn: (plugin: string) => { setSigningIn(S.signInRuns); core.call("session.connectorSignIn", { id: s.id, plugin }).catch((err: unknown) => setSigningIn(errorWords(err))); } } : {}),
        ...(signingIn !== undefined ? { note: signingIn } : {}) } } : {})}
      {...(data.outputs && data.outputs.items.length > 0 ? {
        outputs: {
          items: data.outputs.items,
          onOpen: (output: string) => void core?.call("session.outputOpen", { id: s.id, output, action: "open" }).then(() => setUnopened(undefined), (err: unknown) => setUnopened(errorWords(err))),
          ...(unopened !== undefined ? { problem: unopened } : data.outputs.away !== undefined ? { problem: S.outputsAway(data.outputs.away) } : {}),
          ...(data.outputs.more ? { more: data.outputs.more, onShowMore: () => moreOutputs(100) } : {}),
        },
      } : {})}
      {...(changes
        ? {
            changes: {
              label: changes.label, ...(s.root ? { name: folder(s.root).name } : {}), added: changes.added, removed: changes.removed, files: changes.files, creating,
              ...(problem === undefined ? {} : { problem }),
              ...(props.onOpenPanel ? { onOpenDiff: () => props.onOpenPanel!("diff") } : {}),
              ...(core && (changes.canCreatePr || creating) ? { onCreatePr: createPr } : {}),
              prs: changes.prs.map((p) => ({ id: p.url, title: p.title, repo: p.repo, number: p.number, state: p.state, ...(p.checks ? { checks: p.checks } : {}), ...(p.counts ? { counts: p.counts } : {}), ...(p.added !== undefined ? { added: p.added } : {}), ...(p.removed !== undefined ? { removed: p.removed } : {}), ...(p.linked ? { linkedBy: s.backend === undefined || s.backend === MOSS_CODE ? S.ownAgent : nameOf(s.backend) } : {}) })),
              ...(core ? { onUnlinkPr: (url: string) => void core.call("session.unlinkPr", { id: s.id, url }).then(() => again(), (err: unknown) => setProblem(errorWords(err))) } : {}),
              onOpenPr: (url: string) => {
                setProblem(undefined);
                void openLink(url).then(ok => { if (!ok) setProblem(S.linkFailed); }, e => setProblem(errorWords(e) || S.linkFailed));
              },
              onCopyPr: (url: string) => void copyText(url).then((ok) => setProblem(ok ? undefined : notCopied())),
            },
          }
        : {})}
    />
    </>
  );
}

type Refusal = "stop" | "clear" | "awake" | "connectors" | "pins";

/** A press the engine refused: why, under the rows it was made in, until the next press there or anywhere in this session's panel. The engine
 *  speaks English alone, so a window in another language says what didn't happen in its own words. A stop's line stands only while what it was
 *  asked to stop still can be: a second press on its way as the first stops it is refused, and says nothing wrong happened. */
function useRefused(session: string | undefined) {
  const [last, setLast] = useState<{ of: string | undefined; at: Refusal; task?: string; why: string }>();
  return {
    watch: (at: Refusal, call: Promise<unknown>, task?: string): Promise<void> => {
      setLast(undefined);
      return call.then(() => undefined, (err: unknown) => setLast({ of: session, at, ...(task === undefined ? {} : { task }),
        why: /^en\b/i.test(windowLanguage()) && err instanceof Error ? err.message : S.refused[at] }));
    },
    line: (at: Refusal, rows: readonly SessionTaskRow[] = []): { problem?: string } => {
      if (last === undefined || last.of !== session || last.at !== at) return {};
      if (at === "stop" && (last.task === undefined ? rows.length > 0 && !rows.some((t) => t.canStop) : rows.some((t) => (t.task ?? t.id) === last.task && !t.canStop))) return {};
      return { problem: last.why };
    },
  };
}

/** A coding session's background tasks: `panel` keyed `tasks`. */
export function SessionTasks({ props }: { props: { session?: string; away?: string; tools?: HTMLElement | null; onTranscript?: TasksPanelProps["onTranscript"]; onOpenAddress?: (url: string) => void; openTask?: TasksPanelProps["openTask"] } }) {
  const api = usePluginApi();
  const core = useCore();
  const nameOf = useBackendNames();
  const id = props.session;
  const beside = useTasks(api, core, id, !props.away);
  const plain = rowsOf(beside, nameOf);
  const rows = withLabels(plain, useWorkLabels(core, id, rawOnes(plain)));
  const refused = useRefused(id);
  if (id === undefined || core === undefined || (beside.turn === 0 && !props.away)) return null;
  const act = (at: "stop" | "clear", call: Promise<unknown>, task?: string) => void refused.watch(at, call, task).then(beside.again);
  return (
    <TasksPanel
      key={id} tasks={rows} turn={beside.turn} away={props.away}
      {...(beside.tasks ? { running: beside.tasks.running, finished: beside.tasks.finished } : {})}
      read={(t: SessionTaskRow) => readInside(core, id, t)}
      {...(refused.line("clear").problem !== undefined ? refused.line("clear") : refused.line("stop", rows))}
      onStop={(t, session) => act("stop", core.call("session.stopTask", { id: session ?? id, task: t.task ?? t.id }), t.task ?? t.id)}
      {...(rows.filter((t) => t.canStop).length > 1 ? { onStopAll: () => act("stop", core.call("session.stopTask", { id })) } : {})}
      {...((beside.tasks?.finished ?? 0) > 0 ? { onClear: () => act("clear", core.call("session.clearTasks", { id })) } : {})}
      {...(props.onTranscript ? { onTranscript: props.onTranscript } : {})}
      {...(props.tools !== undefined ? { tools: props.tools } : {})}
      {...(props.openTask ? { openTask: props.openTask } : {})}
      {...(props.onOpenAddress ? { onOpenAddress: props.onOpenAddress } : {})}
    />
  );
}
