import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { SessionShard, sessionShardState, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { endOfSession, END_LABEL } from "@waifucave/moss-plugin-sdk/session-words";
import { useLiveList, useLoad } from "./data";

type Open = (id: string) => void;

function Member({ session: s, open }: { session: SessionView; open: Open }) {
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
  const shard = sessionShardState(s);
  const end = endOfSession(s);
  const state = shard.attention === "needs-you" ? "Waiting for you" : end && end !== "finished" ? END_LABEL[end]
    : s.status === "prompting" ? "Working" : s.status === "cancelling" ? "Stopping"
    : s.status === "starting" ? "Starting" : s.waiting && s.waiting.tasks + s.waiting.children > 0 ? "Waiting" : s.status === "idle" ? "Done" : "Ready";
  return (
    <button type="button" className="cl-project-member" onClick={() => open(s.id)}>
      <SessionShard {...shard} size={18} />
      <strong className="cl-window__title-text">{s.title || s.backend}</strong>
      <span>{state}</span>
      <small className="cl-window__title-text">{line || s.backend}</small>
    </button>
  );
}

function Members({ id, open }: { id: string; open: Open }) {
  const { sessions } = usePluginApi();
  const list = useLiveList<SessionView>(() => sessions?.list() ?? Promise.resolve([]),
    (changed) => sessions?.watch(changed) ?? (() => {}), (a, b) => a.id === b.id, [sessions]);
  const members = list?.filter((s) => !s.archived && s.project?.id === id && s.id !== id).sort((a, b) => a.startedAt - b.startedAt);
  return (
    <nav className="cl-project" aria-label="Project members">
      <span>Members{members ? ` · ${members.length}` : ""}</span>
      {members?.length === 0 && <span>Tell the main agent what to delegate.</span>}
      {members?.map((s) => <Member key={s.id} session={s} open={open} />)}
    </nav>
  );
}

export function ProjectHeader({ session, open }: { session: SessionView; open: Open }) {
  const project = session.project;
  if (!project) return null;
  if (project.id === session.id) return <Members id={project.id} open={open} />;
  return <div className="cl-project"><button type="button" className="cl-window__title-text" onClick={() => open(project.id)}>← {project.name}</button></div>;
}
