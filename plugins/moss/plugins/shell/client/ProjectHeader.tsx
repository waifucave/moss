import { useState } from "react";
import type { ComputerView, SessionView } from "@waifucave/moss-plugin-sdk";
import { MossIcon, SessionShard, sessionShardState, useCore, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { endOfSession, END_LABEL } from "@waifucave/moss-plugin-sdk/session-words";
import { useLiveList, useLoad } from "./data";

type Open = (id: string) => void;

function Member({ session: s, open, offline }: { session: SessionView; open: Open; offline: boolean }) {
  const { sessions } = usePluginApi();
  // Only a short visible history page, refreshed on a change of turn. Never the inputs of tool calls.
  const line = useLoad(async () => {
    const page = await sessions?.history?.(s.id, { limit: 16 });
    for (const e of [...(page?.events ?? [])].reverse()) {
      if (e.type === "tool_call") return String(e.displayTitle ?? e.name ?? "");
      if (["session_message", "user_message", "assistant_message"].includes(String(e.type)) && typeof e.text === "string" && e.text.trim()) {
        return e.text.trim().split("\n")[0]?.slice(0, 180);
      }
    }
    return undefined;
  }, [sessions, s.id, s.status, s.updatedAt]);
  const shard = sessionShardState({ ...s, environmentOff: offline });
  const end = endOfSession(s);
  const state = offline ? "Offline" : s.needsYou?.cards ? "Approval needed" : shard.attention === "needs-you" ? "Waiting for you" : end && end !== "finished" ? END_LABEL[end]
    : s.status === "prompting" ? "Working" : s.status === "cancelling" ? "Stopping"
    : s.status === "starting" ? "Starting" : s.waiting && (s.waiting.tasks + s.waiting.children > 0 || s.waiting.app !== undefined) ? "Waiting" : s.status === "idle" ? "Done" : "Ready";
  return (
    <button type="button" className="cl-project-member" onClick={() => open(s.id)}>
      <SessionShard {...shard} size={18} />
      <strong className="cl-window__title-text">{s.title || s.backend}</strong>
      <span>{state}</span>
      <small className="cl-window__title-text">{offline ? s.computer : line || s.backend}</small>
    </button>
  );
}

function Members({ id, open }: { id: string; open: Open }) {
  const { sessions, computers } = usePluginApi();
  const core = useCore();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const environments = useLiveList<ComputerView>(() => computers?.list?.() ?? Promise.resolve([]),
    (changed) => computers?.watch?.(changed) ?? (() => {}), (a, b) => a.device === b.device, [computers]);
  const finish = async () => {
    if (!core || busy) return;
    setBusy(true);
    try {
      await core.call("agent.finishProject", { session: id });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not finish the project.");
      setBusy(false);
    }
  };
  const list = useLiveList<SessionView>(() => sessions?.list() ?? Promise.resolve([]),
    (changed) => sessions?.watch(changed) ?? (() => {}), (a, b) => a.id === b.id, [sessions]);
  const members = list?.filter((s) => !s.archived && s.project?.id === id && s.id !== id).sort((a, b) => a.startedAt - b.startedAt);
  return (
    <div className="cl-project">
      {confirm ? <>
        <span className="cl-project-confirm" role="status">{error || "Stop the main agent and keep all sessions. Members continue independently."}</span>
        <button type="button" disabled={busy} onClick={() => { setConfirm(false); setError(""); }}>Cancel</button>
        <button type="button" disabled={busy} onClick={() => void finish()}>Finish project</button>
      </> : <>
        <nav className="cl-project-members" aria-label="Project members">
          <span>Members{members ? ` · ${members.length}` : ""}</span>
          {members?.length === 0 && <span>Tell the main agent what to delegate.</span>}
          {members?.map((s) => <Member key={s.id} session={s} open={open}
            offline={!!environments?.some((c) => c.name === s.computer && c.link !== "self" && c.state !== "online")} />)}
        </nav>
        {core && <button type="button" onClick={() => setConfirm(true)}>Finish project</button>}
      </>}
    </div>
  );
}

export function ProjectHeader({ session, open }: { session: SessionView; open: Open }) {
  const project = session.project;
  if (!project) return null;
  if (project.id === session.id) return <Members id={project.id} open={open} />;
  return <div className="cl-project"><button type="button" className="cl-window__title-text" aria-label={`Back to ${project.name}`} onClick={() => open(project.id)}><MossIcon name="arrow-left" size={14} /> {project.name}</button></div>;
}
