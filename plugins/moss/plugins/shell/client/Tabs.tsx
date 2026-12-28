// The tab the shell ships: a session's live tab (`main` keyed `agent`, and `panel` keyed `agent` for a coding agent
// opened in the panel): the conversation over the composer. MOSS Code's window has no bot's tab (spec §9.4, G8).
import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { takesHanded } from "./handed";
import type { BotRef } from "./local";
import type { EntryProps, SessionView } from "@waifucave/moss-plugin-sdk";
import type { MessageVersions } from "@waifucave/moss-plugin-sdk/chat-versions";
import { failureEndWhenIdle, END_LABEL } from "@waifucave/moss-plugin-sdk/session-words";
import { Spot, useApprovals, useBackendNames, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import type { WindowAction } from "@waifucave/moss-plugin-sdk/choice-menu";
import { KnownSessions, useLoad } from "./data";
import { S } from "./strings";
import { ProjectOpening, RunWaits, useOpening } from "./ProjectHeader";
import { BotTab } from "./Window";

/** Who speaks in an agent's transcript: its backend, or its bot for a side thread. */
const speaker = (s: SessionView, nameOf: (backend: string | undefined) => string | undefined): BotRef => ({ id: s.bot && s.kind === "side-thread" ? s.bot : (s.backend ?? s.id), name: nameOf(s.backend) ?? s.title ?? s.id });

/** A session's state: over the composer, in the panel and in `main` alike. In the panel it also says where the session runs (its backend on
 *  its computer). In `main` (`quiet`) it is one quiet line at the bottom of the transcript, a dot and the state word only: the composer
 *  below it names the agent (its placeholder) and the computer (its approval-level pill), and the title bar holds none of it. */
export function AgentStatus({ session, quiet = false }: { session: SessionView; quiet?: boolean }) {
  const nameOf = useBackendNames();
  // A failure is named before the live word when no turn runs (the engine keeps it while the next turn runs): a crashed session that sits idle is not "Waiting for you".
  const named = failureEndWhenIdle(session);
  // The engine keeps a turn that is blocked on a card at "prompting"; to the person it is waiting for them: a card or a question open in this session (its own count, or a card the window
  // hears of) reads "Waiting for you" with the waiting dot. A failure's name still comes first, and after the answer the engine's own word returns.
  const { cards } = useApprovals();
  const waiting = named === undefined && ((session.needsYou !== undefined && session.needsYou.cards + session.needsYou.questions > 0) || cards.some((c) => c.session === session.id));
  const status = waiting ? "idle" : session.status;
  return (
    <div className="cl-agent-tab__status" data-quiet={quiet || undefined}>
      <span className="cl-agent-tab__dot" data-status={status} aria-hidden="true" />
      <span className="cl-agent-tab__state">{named ? END_LABEL[named] : !waiting && status === "idle" && session.waiting?.app !== undefined ? S.waitsForApp(session.waiting.app, session.waiting.locked) : (S.agentStatus[status] ?? status)}</span>
      {!quiet && session.backend && <span className="cl-agent-tab__where" title={S.agentOn(nameOf(session.backend) ?? session.backend, session.computer)}>{S.agentOn(nameOf(session.backend) ?? session.backend, session.computer)}</span>}
    </div>
  );
}

/** What a coding session's tab offers beside it (the shell's: beside.ts), and, in a side chat, the session its words may go to. */
export interface BesideProps {
  /** A background agent's transcript in the tasks: its head names it and stops it, so nothing but its box stands under the words. */
  task?: true;
  onSideChat?: (ask: { about?: string; question?: string }) => void;
  sideChatOff?: string;
  /** From the answer at `seq`, else from the last one. */
  onBranch?: (seq?: number) => void;
  /** In a chat: a message written anew, its versions, and the way to another one; and words that didn't go, for the box. */
  onEditMessage?: (at: { seq: number; text: string }) => Promise<unknown>;
  versions?: readonly MessageVersions[];
  onVersion?: (session: string, at: number) => void;
  fill?: { text: string; n: number };
  forkOff?: string;
  branchFrom?: "answer" | "end";
  /** The session's level menu opens under its box: a new number is a new ask. */
  openLevel?: number;
  sendOnTo?: string;
}

/** An agent's live tab: watch it, type to it (spec §9.3). Its interrupt and stop buttons are hidden until the host callbacks cover them (backlog: agent-tab controls). In `main` for an agent or a coding
 *  session; in the panel for a bot's coding agent, without a column or code panels of its own (item 90). */
export function AgentTab({ props }: Pick<EntryProps<{ route?: string; params?: { session?: string }; app?: string; session?: string; navigate?: (route: { route: string; params: Record<string, string> }) => void; onOpenPanel?: (id: string) => void; onOpenTask?: (task: string) => void; tasksShown?: boolean; found?: { seq: number; ask: number }; actions?: () => readonly WindowAction[]; onActions?: (actions: readonly WindowAction[] | undefined) => void; onStop?: (stop: (() => void) | undefined) => void; tasksPanel?: boolean; terminalPanel?: boolean; onOpenOutput?: (seq: number, name: string) => void; onOpenChanges?: (files: readonly string[], file?: string, made?: readonly { call: string; path: string }[]) => void; terminals?: readonly string[]; onOpenTerminal?: (id: string, type?: true) => void } & BesideProps>, "props">) {
  const id = props.params?.session ?? props.session;
  const inPanel = props.app === "agent";
  const api = usePluginApi();
  const nameOf = useBackendNames();
  const initial = useLoad(() => (id && api.sessions?.get ? api.sessions.get(id) : Promise.reject(new Error("no session"))), [api, id]);
  const [latest, setLatest] = useState<SessionView>();
  /** Words for the composer: a suggestion the person took. */
  const [fill, setFill] = useState<{ text: string; n: number } | undefined>();
  const take = useCallback((text: string) => setFill((was) => ({ text, n: Math.max(Date.now(), (was?.n ?? 0) + 1) })), []);
  const words = fill !== undefined && fill.n > (props.fill?.n ?? 0) ? fill : props.fill;
  /** The person's Windows environments: a command an agent wrote for their own shells can be run there. */
  const [windows, setWindows] = useState<readonly string[]>([]);
  const terminals = props.onOpenTerminal !== undefined;
  useEffect(() => {
    if (!terminals) return;
    let live = true;
    void api.computers?.list?.().then((all) => { if (live) setWindows(all.filter((c) => c.os === "windows").map((c) => c.name)); }, () => undefined);
    return () => { live = false; };
  }, [api, terminals]);
  const [lead, setLead] = useState<string | undefined>();
  const opened = useOpening(lead);
  const opening = useMemo(() => (opened === undefined ? undefined : () => <ProjectOpening opened={opened} onTake={take} />), [opened, take]);
  useEffect(() => {
    if (!initial?.project || initial.id !== id) return;
    return api.sessions?.watch?.((s) => { if (s.id === id) setLatest(s); });
  }, [api, id, initial]);
  // What the person points at in this session's browser panel lands in this message box (handed.ts).
  const takeHanded = useCallback((take: (part: unknown) => boolean) => (id === undefined ? () => undefined : takesHanded(id, take)), [id]);
  const known = useContext(KnownSessions);
  // Of the session asked for, never the last one's: its own read, and until then what the window's list says of it.
  const session = latest?.id === id ? latest : initial?.id === id ? initial : known?.find((s) => s.id === id) ?? initial;
  const leadId = !inPanel && session !== undefined && session.id === id && session.project?.id === id ? id : undefined;
  useEffect(() => setLead(leadId), [leadId]);
  if (!id || !session) return <div className="cl-shell-empty" role="status">{S.loading}</div>;
  const leads = !inPanel && session.project?.id === session.id;
  const at = { bot: speaker(session, nameOf), session: id, sessionKind: session.kind };
  // The status sits over the composer in the panel only (where it also says where the session runs). In `main` there is no status line
  // (the owner, 2026-12-20: "remove this"): the tab's mark and the session's row already show the state.
  const status = inPanel && props.sendOnTo === undefined && props.task !== true ? <AgentStatus session={session} quiet={false} /> : null;
  return (
    <div className="cl-agent-tab" data-place={inPanel ? "panel" : "main"} data-status={session.status}>
      {/* The tab's top corner (spec revision 20, §9.5): small controls plugins add (the canvas's switch back to the start page), given the session, its kind and `navigate`. In `main` only. */}
      {!inPanel && <div className="cl-agent-tab__corner"><Spot name="session.corner" props={{ session: id, kind: session.kind, sessionKind: session.kind, ...(props.navigate !== undefined ? { navigate: props.navigate } : {}) }} /></div>}
      <BotTab
        header={!inPanel && session.kind === "coding" && session.startedBy?.kind === "routine" && <RunWaits session={session} />}
        conversation={<Spot name="conversation" props={{ ...at, ...(leads ? { leads: true, ...(opening !== undefined ? { opening } : {}) } : {}), ...(props.sendOnTo === undefined ? { waitingStatus: true } : { sendOnTo: props.sendOnTo }), ...(props.found !== undefined ? { at: props.found } : {}), ...(props.onSideChat !== undefined ? { onSideChat: (about: string) => props.onSideChat!({ about }) } : {}), ...(props.onBranch !== undefined ? { onBranch: props.onBranch, branchFrom: props.branchFrom } : {}), ...(props.onEditMessage !== undefined ? { onEditMessage: props.onEditMessage } : {}), ...(props.versions !== undefined ? { versions: props.versions, onVersion: props.onVersion } : {}), ...(props.onOpenPanel !== undefined && props.tasksPanel === true ? { onOpenTasks: () => props.onOpenPanel!("tasks"), ...(props.tasksShown === true ? { tasksShown: true } : {}), ...(props.onOpenTask !== undefined ? { onOpenTask: props.onOpenTask } : {}) } : {}), ...(props.onOpenOutput !== undefined ? { onOpenOutput: props.onOpenOutput } : {}), ...(props.onOpenChanges !== undefined ? { onOpenChanges: props.onOpenChanges } : {}), ...(props.onOpenTerminal !== undefined ? { terminals: props.terminals, onOpenTerminal: props.onOpenTerminal, ...(windows.includes(session.computer) ? { windowsThere: true } : {}) } : {}), ...(props.navigate !== undefined ? { onOpenAgent: (agent: string) => props.navigate?.({ route: "agent", params: { session: agent } }) } : {}) }} />}
        composer={
          <>
            {status}
            <Spot name="composer" props={{ ...at, ...(!inPanel ? { onHanded: takeHanded } : {}), ...(props.task === true ? { task: true } : {}), ...(leads ? { lead: true } : {}), ...(words !== undefined ? { fill: words } : {}), ...(!inPanel && props.navigate !== undefined ? { ...(props.openLevel !== undefined ? { openLevel: props.openLevel } : {}), onOpenSession: (session: string) => props.navigate!({ route: "agent", params: { session } }), onNewSession: (at: { computer: string; folder: string }) => props.navigate!({ route: "new", params: at }) } : {}), ...(props.actions !== undefined ? { actions: props.actions, onActions: props.onActions } : {}), ...(props.onStop !== undefined ? { onStop: props.onStop } : {}), ...(props.onSideChat !== undefined ? { onSideChat: (question: string) => props.onSideChat!(question.trim() === "" ? {} : { question }) } : {}), ...(props.sideChatOff !== undefined ? { sideChatOff: props.sideChatOff } : {}), ...(props.onBranch !== undefined ? { onFork: () => props.onBranch!() } : {}), ...(props.forkOff !== undefined ? { forkOff: props.forkOff } : {}), ...(props.onOpenPanel !== undefined && props.terminalPanel === true ? { onOpenPanel: props.onOpenPanel } : {}), ...(session.kind === "coding" && props.navigate !== undefined ? { onOpenPlugins: (plugin?: string) => props.navigate?.({ route: "plugins", params: plugin === undefined ? {} : { id: plugin } }), onOpenUsage: () => props.navigate?.({ route: "settings", params: { section: "moss/usage#settings" } }), onOpenMemory: () => props.navigate?.({ route: "settings", params: { section: "coding" } }) } : {}) }} />
          </>
        }
      />
    </div>
  );
}
