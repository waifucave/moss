// The terminal on the runtime: the `panel` entry keyed `terminal`, for coding sessions only (`when.session: "coding"`).
// It opens a shell on the computer that holds the session's folder, in that folder, through the plugin API's
// `terminal` (lane J's PTY; B's `TerminalApi`), shows each terminal's output, and hands each key press and paste to
// `input` as the trusted event itself: the app's runtime derives the bytes, brackets a paste and asks before one of
// several lines runs. Its tabs sit in the panel's header row.
// A tab the session's agent opened (`agentTab`) is joined instead of opened: what it said so far, then the same as any other.
import type { TerminalInputEvent } from "@waifucave/moss-plugin-sdk";
import { errorWords, usePluginApi, useTabTitle } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { TerminalAway, TerminalPanel, TerminalTabs } from "./TerminalPanel";
import { folderName, oscTitle } from "./title";
import { kept, screenOf } from "./screen";
import { S } from "./strings";
import type { TerminalTab } from "./types";

export interface TerminalEntryProps {
  session?: string;
  /** The panel's header row, for the tabs (the moss layer's header slot). */
  header?: HTMLElement | null;
  /** The host draws each terminal as a tab of its own (the shell's side panel): this view then holds ONE terminal and draws no strip of its own.
   *  The host's handle for closing it (its shell ends) is set while this view is mounted. */
  single?: { control: { current: { close(): void | Promise<void> } | null } };
  /** The terminal the session's agent opened that this view shows, by the name the agent gave it. */
  agentTab?: { id: string; title: string; /** Its environment, while that can't be reached. */ away?: string };
  /** When the person came to type in it (ms): the cursor goes there. */
  typeAsk?: number;
}

/** The terminal's size on open; the view resizes it once it is laid out. */
const COLS = 100;
const ROWS = 30;

function Header({ slot, children }: { slot: HTMLElement | null | undefined; children: ReactNode }) {
  return slot ? createPortal(<div className="cl-panel__head-own">{children}</div>, slot) : null;
}

export function TerminalEntry({ props }: { props: TerminalEntryProps }) {
  return <SessionTerminal key={JSON.stringify([props.session, props.agentTab?.id])} props={props} />;
}

// A restarted engine no longer owns the old terminal. The bridge can carry either
// the error code or just the engine's words (including a method prefix).
function terminalGone(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return /^(not_found|offline|closed|computer_offline|timeout|no_computer|not_yet)$/i.test(String(code))
    || /\b(no (?:such )?terminal|unknown terminal|terminal (?:is )?(?:gone|not found|already closed))\b/i.test(String(e))
    || /\b(shows no UI now|not connected|disconnected|offline|unreachable|out of reach|can['’]t be reached|connection (?:is )?closed|timed out|took longer than)\b/i.test(String(e))
    || /\b(?:MOSS Code|engine|environment|node) (?:is away|went away|isn['’]t running|is not running|didn['’]t come up)\b/i.test(String(e));
}

function SessionTerminal({ props }: { props: TerminalEntryProps }) {
  const api = usePluginApi();
  const term = api.terminal;
  const [tabs, setTabs] = useState<TerminalTab[]>([]);
  const [active, setActive] = useState<string | undefined>(undefined);
  /** Each terminal's output as it came, its end kept. */
  const [said, setSaid] = useState<Record<string, string>>({});
  const stops = useRef(new Map<string, () => void>());
  const counter = useRef(0);
  const generation = useRef(0);
  const [failed, setFailed] = useState(false);
  /** The terminal that what was typed last didn't reach: its engine started anew, or it is gone. */
  const [unheard, setUnheard] = useState<string | undefined>(undefined);
  /** What each terminal shows, for the host's tab: the title its program set, else its folder's name. */
  const [shows, setShows] = useState<Record<string, string>>({});

  const open = async () => {
    if (!term || !props.session || !api.sessions?.get) return;
    const mine = generation.current;
    const session = await api.sessions.get(props.session);
    if (generation.current !== mine) return;
    const { terminalId } = await term.open({ computer: session.computer, ...(session.root ? { cwd: session.root } : {}), session: props.session, cols: COLS, rows: ROWS });
    if (generation.current !== mine) { await term.close(terminalId); return; }
    counter.current += 1;
    const where = (session.chat === undefined ? folderName(session.root) : undefined) ?? session.computer;
    setShows((w) => ({ ...w, [terminalId]: where }));
    setTabs((t) => [...t, { id: terminalId, title: `${session.computer} ${counter.current}` }]);
    setActive(terminalId);
    follow(terminalId, where);
  };

  const follow = (terminalId: string, where: string, fixed = false) => {
    if (!term) return;
    stops.current.set(
      terminalId,
      term.onData(terminalId, (data, exited, pipes) => {
        if (pipes) setTabs((t) => t.map((x) => (x.id === terminalId ? { ...x, pipes: true } : x)));
        if (data) setSaid((c) => ({ ...c, [terminalId]: kept(c[terminalId] ?? "", data) }));
        // An ended tab of the agent's that speaks again runs its next command.
        if (data && !exited) setTabs((t) => (t.some((x) => x.id === terminalId && x.exited) ? t.map((x) => { if (x.id !== terminalId) return x; const { exited: _e, ...rest } = x; return rest; }) : t));
        const titled = data && !fixed ? oscTitle(data) : undefined;
        if (titled !== undefined) setShows((w) => ({ ...w, [terminalId]: titled.trim() !== "" ? titled : where }));
        if (exited) setTabs((t) => t.map((x) => (x.id === terminalId ? { ...x, exited: { code: exited.code ?? 0 } } : x)));
      }),
    );
  };

  /** The agent's tab: heard first, so nothing it says while it is asked for is missed or shown twice. */
  const join = async ({ id, title }: { id: string; title: string }) => {
    if (!term?.join || !props.session) return;
    let early = "";
    let over: { code: number | null } | undefined;
    stops.current.get(id)?.();
    const stop = term.onData(id, (data, exited) => { early = kept(early, data); if (exited) over = exited; });
    stops.current.set(id, stop);
    const was = await term.join(props.session, id).catch(() => undefined);
    if (stops.current.get(id) !== stop) return;
    stops.current.delete(id);
    stop();
    if (was === undefined) { setFailed(true); return; }
    // What came while it answered may stand in the answer already.
    const data = early !== "" && !was.data.endsWith(early) ? kept(was.data, early) : was.data;
    const exited = over ?? was.exited;
    setSaid((c) => ({ ...c, [id]: data }));
    setShows((w) => ({ ...w, [id]: title }));
    setTabs([{ id, title, ...(exited !== undefined ? { exited: { code: exited.code ?? 0 } } : {}) }]);
    setActive(id);
    follow(id, title, true);
  };

  // Another terminal beside those that run: one that can't be opened is said under them.
  const another = () => {
    setFailed(false);
    const mine = generation.current;
    void open().catch(() => {
      if (mine === generation.current) setFailed(true);
    });
  };

  const start = () => {
    setFailed(false);
    const mine = generation.current;
    void (props.agentTab === undefined ? open() : join(props.agentTab)).catch(() => {
      if (mine === generation.current) setFailed(true);
    });
  };
  useEffect(() => {
    start();
    const current = stops.current;
    return () => {
      generation.current++;
      for (const stop of current.values()) stop();
      current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, props.session, props.agentTab?.id]);

  // Its environment is back, and it wasn't there to be joined before.
  const away = props.agentTab?.away, wasAway = useRef(away);
  useEffect(() => {
    if (wasAway.current !== undefined && away === undefined && active === undefined && props.agentTab !== undefined) start();
    wasAway.current = away;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [away]);

  // The name the agent gives it with its next command.
  const agentTitle = props.agentTab?.title;
  useEffect(() => {
    if (agentTitle !== undefined && active !== undefined) setShows((w) => (w[active] === agentTitle ? w : { ...w, [active]: agentTitle }));
  }, [agentTitle, active]);

  const output = active === undefined ? "" : said[active] ?? "";
  const chunks = useMemo(() => screenOf(output), [output]);

  // As a host's tab: closing the tab ends this view's shell.
  const control = props.single?.control;
  const [closeFailure, setCloseFailure] = useState<string>();
  const refused = useRef(new Set<string>());
  const end = async (id: string) => {
    const again = refused.current.delete(id);
    try { if (!away) await term?.close(id); }
    catch (e) {
      if (!again && !terminalGone(e) && !tabs.find(t => t.id === id)?.exited) {
        refused.current.add(id);
        throw e;
      }
    }
    stops.current.get(id)?.();
    stops.current.delete(id);
  };
  const closeAll = useRef<() => Promise<void>>(async () => {});
  closeAll.current = async () => {
    const results = await Promise.allSettled(tabs.map(t => end(t.id)));
    const failure = results.find(r => r.status === "rejected");
    if (failure) {
      const left = tabs.filter((_, i) => results[i]?.status === "rejected");
      setTabs(left);
      setActive(left[0]?.id);
      throw failure.reason;
    }
  };
  useEffect(() => {
    if (control === undefined) return;
    control.current = { close: () => closeAll.current() };
    return () => { control.current = null; };
  }, [control]);

  const close = async (id: string) => {
    setCloseFailure(undefined);
    try { await end(id); }
    catch (e) { setCloseFailure(errorWords(e) || S.closeFailed); return; }
    setTabs((t) => {
      const rest = t.filter((x) => x.id !== id);
      if (active === id) setActive(rest[rest.length - 1]?.id);
      return rest;
    });
  };

  // As a host's tab, the tab is titled with what this terminal shows.
  useTabTitle(props.single !== undefined && active !== undefined ? shows[active] : undefined);

  const notOpened = (again: () => void) => <div className="cl-term__hint" data-about="failed" role="status">{S.failed} <button type="button" onClick={again}>{S.retry}</button></div>;
  if (!active && !away && failed) return notOpened(start);
  if (!active) return away === undefined ? null : <TerminalAway environment={away} />;
  return (
    <>
      {props.single === undefined && (
        <Header slot={props.header}>
          <TerminalTabs tabs={tabs} active={active} onSelect={setActive} onNew={another} onClose={close} />
        </Header>
      )}
      <TerminalPanel
        tabs={tabs}
        active={active}
        chunks={chunks}
        {...(away === undefined ? {} : { away })}
        {...(props.typeAsk === undefined ? {} : { typeAsk: props.typeAsk })}
        {...(closeFailure ? { note: <div className="cl-term__hint" role="status">{closeFailure}</div> } : failed ? { note: notOpened(another) } : unheard === active && !away && tabs.some((t) => t.id === active && t.exited === undefined)
          ? { note: <div className="cl-term__hint" data-about="failed" role="status">{S.unheard} <button type="button" onClick={() => { setUnheard(undefined); if (props.agentTab === undefined) another(); else start(); }}>{props.agentTab === undefined ? S.newTerminal : S.retry}</button></div> }
          : {})}
        onEvent={(event) => void term?.input(active, event as unknown as TerminalInputEvent)?.then(() => setUnheard(undefined), (err: unknown) => {
          // (A key the app itself doesn't hand on, as one it didn't see pressed, says nothing of the terminal.)
          if (!(err instanceof Error && /only (?:a key press|a paste|the user's own)/.test(err.message))) setUnheard(active);
        })}
      />
    </>
  );
}
