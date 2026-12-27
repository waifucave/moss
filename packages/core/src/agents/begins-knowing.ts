// A session that begins with the whole conversation of another (the owner, 2026-12-26): `Sessions` starts or proposes it with `begin_with`
// "conversation", for work that leans on what was said; "task" begins with the task alone. It is started as any other (`AgentManager.start`), with
// the agent's memory of that session copied under it:
//
// * **A log of its own, empty at first**: its task is the first thing in it. So no card, question, waiting message, running command or terminal of the
//   first session is in it, and nothing of it is shown twice. `SessionView.branchOf` names the session it knows.
// * **The memory by the agent's own means**, as a side chat's (beside.ts): MOSS's here at once (saved-fork.ts), another's as its program starts
//   (`DaemonAgentRecord.fork`). Up to this moment, the turn that runs too: a call that has no result yet is closed by whoever opens the copy.
// * **The model's cache**: what a request begins with (the instructions, the tools under their names, the messages) is the first session's, so its style,
//   its folders and the name of its bridge go along, and OpenAI is asked for that session's cache (`cacheOf`). Another model reads it all anew.
// * **What it is told** ahead of its task: who started it, that the rest goes on elsewhere, and that nothing open there is its own.
// * Only the same agent on the same environment can: anything else is refused in one sentence, before any card and any worktree.
import type { SessionView } from "@waifucave/moss-protocol";
import type { besideOf } from "./beside";
import type { DaemonAgentRecord } from "./records";

/** The start it is asked for, of the session it would know. */
export interface KnowingStart { backend: string; computer: string; root: string; worktree?: unknown }

/** Why a session can't begin with this one's conversation, for the person and the agent alike; undefined when it can. */
export function cantKnow(view: SessionView | undefined, agent: { name: string; agentSession?: string } | undefined, can: ReturnType<typeof besideOf>, start: KnowingStart, self: string, named: (backend: string) => string): string | undefined {
  if (view === undefined || agent === undefined || view.root === undefined) return "That session's conversation isn't here any more, so none can begin with it.";
  // (In a session a bot started the tool begins none before the person wrote into it: `NOT_BEFORE_THE_PERSON`.)
  if (view.kind !== "coding" && view.kind !== "agent") return "A bot's conversation isn't copied.";
  if (view.private === true) return "A private chat's conversation isn't copied.";
  if (view.sideOf !== undefined) return "A side chat's conversation isn't copied.";
  if (start.backend !== view.backend) return `${named(start.backend)} can't take over ${agent.name}'s conversation.`;
  if (start.computer.toLowerCase() !== view.computer.toLowerCase()) return `This conversation is on ${view.computer}, so a session that begins with it can't start on ${start.computer}.`;
  if (view.computer.toLowerCase() !== self.toLowerCase()) return `This session's agent works on ${view.computer} and its conversation is kept on ${self}, so it isn't copied. Move the session to ${view.computer} first.`;
  if (can.branches === undefined) return `${agent.name} can't copy a conversation.`;
  if (agent.agentSession === undefined) return "The agent's memory of this conversation isn't here any more.";
  if (can.branches === "end" && (start.worktree !== undefined || start.root !== view.root)) return `${agent.name} takes a conversation along in the same folder only.`;
  return undefined;
}

/** Said to the agent after `cantKnow`. */
export const OR_THE_TASK = "Start it with begin_with \"task\" and write everything it needs into the task.";

/** Of the first session's own record: what its requests begin with, what it was held to, and where its memory lies (`copy`: MOSS's own, copied already). */
export function knowingRecord(was: DaemonAgentRecord, copy: string | undefined, first: string): Partial<DaemonAgentRecord> {
  const { style, folders, visual, manyAgents, compactSize, compactAt, definition, held, bridge, agentSessionId } = was;
  const same = Object.fromEntries(Object.entries({ style, folders, visual, manyAgents, compactSize, compactAt, definition, held, bridge }).filter(([, v]) => v !== undefined));
  return { ...same, first, ...(copy === undefined ? { fork: { from: agentSessionId! } } : { agentSessionId: copy, heard: true, cacheOf: cacheOf(was) }) };
}

/** The conversation whose cache a copy of this one asks for: its own, or the one it shares itself. */
export const cacheOf = (was: Pick<DaemonAgentRecord, "agentSessionId" | "cacheOf">): string => was.cacheOf ?? was.agentSessionId!;

/** What it is told ahead of its task. `byPerson`: they started it from the card. `at`: its folder, where that isn't the first session's (`was`). */
export function knowingWords(o: { id: string; title?: string; byPerson: boolean; was: string; at?: string; worktree?: boolean }): string {
  const name = o.title?.replace(/\s+/g, " ").trim().slice(0, 200), session = `${name ? `the session ${JSON.stringify(name)}` : "another session"} (${o.id})`;
  return [
    `[This is a new session. It was begun ${o.byPerson ? `by the user, as ${session} proposed` : `by ${session}`}, for the task below, and you know that session's whole conversation up to now: everything above was said there, not here.`,
    "That session goes on with its own work. Don't answer what was last said in it, don't finish what was under way in it, and make no call of it again, also not one that has no result above.",
    "Commands, agents, questions and cards that were open there stay there; none of them is yours. What the user reads here begins with your task, so name what you refer to.",
    ...(o.at === undefined ? ["You work in the same folder as that session, at the same time: change only what your task needs."]
      : [`You work in a folder of your own: ${o.at}${o.worktree === true ? ", a git worktree made from the last commit, so what wasn't committed there isn't here" : ""}. ${o.was} is that session's: leave it alone.`]),
    "Your task is only this:]",
  ].join("\n");
}
