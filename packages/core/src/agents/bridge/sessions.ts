// `Sessions`: an agent of a coding session keeps the person's list of coding sessions in order and looks into the others (the owner,
// 2026-12-24: what the person can do here, their agent may too). It lists, reads and searches them on every environment of theirs, and
// renames, pins, groups, archives and brings one back, or sets its model.
//
// * **The engine's own calls**, the ones the person's window makes, through the one door between environments (`links/one-door.ts`): a
//   session kept elsewhere is changed there, by that environment's rules. `SESSIONS_CALLS` is the whole of what it may ask for.
// * **Starting one** (`begin`): the person's own start, for this session: judged by its level as its other acts, never above that level, and its
//   first message is this session's, never the person's. Its report comes back when it is done (`durable-host.ts` `reportsTurns`).
// * **Never here**: deleting one, its approval level, an answer to its card or question, and a message as the person (`SendMessage` says
//   who it is from). At read only it lists, reads and searches, and changes nothing.
// * What stands in another session is for it to read, and is handed over as that (`read`: sessions-read.ts).
import { PICTURE_LINE } from "../task-pictures";
import { timeWords } from "../../clock/time-words";
import { PLAIN_ENVIRONMENTS, type EnvironmentNames } from "../../tree/environment-names";
import { SESSION_LABEL_MAX } from "@waifucave/moss-protocol";
import { ANSWER_MAX, MESSAGE_MAX, READ_MAX, READ_STEPS_MAX, readSession, type HistoryPage, type ReadView } from "./sessions-read";
import type { ReadCopy } from "../../sessions/kept-there";
import type { BridgeToolDef } from "./tools";

export const SESSIONS_CALLS = ["session.list", "session.history", "session.search", "session.organize", "session.setModel"] as const;
export type SessionsCall = (typeof SESSIONS_CALLS)[number];

/** What a proposal's record holds (`SessionProposalEvent`). */
const PROPOSED_MAX = 20_000;
/** What a card shows whole. */
const TASK_MAX = 60_000;
/** Said to the new session after its task. */
export const REPORTS = "(When you have finished, your last answer goes to the session that started you by itself; you need not send it.)";
const LIST_MAX = 60;
const PROPOSED_SHOWN = 5;

/** How many sessions one has at work at once that it started itself. */
export const STARTED_AT_ONCE = 10;
/** What a start names (`agent.start`), without the task. */
export interface SessionStart { backend: string; computer: string; root: string; model?: string; effort?: string; worktree?: Record<string, never>; title?: string; /** The session whose whole conversation it begins with (begins-knowing.ts). */ copyOf?: string }
/** What the model may say of one. */
export interface SessionBegin { folder?: string; agent?: string; model?: string; effort?: string; worktree: boolean; title?: string; /** With this whole conversation. */ knows?: true }

const DOING = ["start", "propose", "list", "read", "search", "rename", "pin", "unpin", "group", "archive", "unarchive", "model", "watch", "unwatch"] as const;

export const SESSIONS: BridgeToolDef = {
  name: "Sessions",
  description: [
    "Start a new session (a nested session of its own, to run something separately from this conversation, in parallel), or look into the user's coding sessions, on every environment of theirs: `list` them (`archived` for the ones in the archive), `read` what was said in one, `search` all of them by words;",
    `\`read\` begins with the newest: its last ${READ_MAX} messages at most, in the order they were written, each with its number and who wrote it (the user, the agent, or another session, agent or bot), after the session's state and how its last turn ended. \`before\` a number goes back, \`after\` one goes on. A message is cut at ${MESSAGE_MAX} characters and an answer ends at ${ANSWER_MAX}; \`message\` gives one whole, and \`offset\` the next part of one longer than that. Tool calls, thinking, pictures, files, notes and agents' reports are left out and counted; \`steps\` shows the tool calls too, what they were given and gave back shortened, while you are at "Ask if risky" or above. Where the session's environment can't be reached, it says that this is a copy and when that environment was last heard of, or that there is none.`,
    "`rename`, `pin`, `unpin`, `group` (a label; an empty one takes it off), `archive` or `unarchive` one, or set its `model` and effort.",
    "`watch` one that works, whoever started it: you get one message when it is done, so don't wait or ask meanwhile; `unwatch` ends that. One you started yourself tells you anyway.",
    "`start` a session of its own for a `task` that stands apart from yours: it begins at once, the user sees it under yours in their list, and its answer comes back to you when it is done. Write the task whole: it knows nothing of this conversation.",
    "With `begin_with` \"conversation\" it knows this whole one instead: right only for work that leans on what was said here (a decision to carry out, a thread to follow up beside you), wrong for a task you can write down in a few paragraphs. It costs more, as it reads all of this again with every step; it works on this environment with your own agent, and another model makes it dearer still.",
    "`propose` one instead when it is work the user may want and didn't ask for: a card with your `title` and `task` stays in this conversation, they start it or set it aside, and you go on without waiting. One at a time, and not again once it was set aside; `list` says what became of it.",
    "Change one when the user asked for it or plainly wants it, and say what you changed. Deleting a session, its approval level and its cards are the user's alone.",
    "To write to a session, use SendMessage.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      do: { type: "string", enum: [...DOING] },
      session: { type: "string", description: "The session's id, from list or search; \"this\" is your own." },
      query: { type: "string", description: "For search: the words." },
      archived: { type: "boolean", description: "For list: the archived ones." },
      before: { type: "number", description: "For read: only what came before this message number, the newest of it." },
      after: { type: "number", description: "For read: only what came after this message number, the oldest of it; -1 begins at the first message." },
      message: { type: "number", description: "For read: this one message, whole." },
      offset: { type: "number", description: `For read with message: the character to read on from, in one longer than ${ANSWER_MAX}.` },
      steps: { type: "boolean", description: `For read: the tool calls too, shortened, at "Ask if risky" and above; a page then has at most ${READ_STEPS_MAX} messages and steps.` },
      task: { type: "string", description: `For start and propose: the whole task, as its first message. For MOSS’s own agent: ${PICTURE_LINE}` },
      folder: { type: "string", description: "For start and propose: the folder it works in, by its whole path, or home/<environment>/… on another environment. Yours when left out." },
      worktree: { type: "boolean", description: "For start and propose: in a git worktree of its own, so its changes stay apart from yours." },
      agent: { type: "string", description: "For start and propose: another coding agent's id. Yours when left out." },
      begin_with: { type: "string", enum: ["task", "conversation"], description: "For start and propose: what it knows at first: the task alone (when left out), or this whole conversation and the task." },
      title: { type: "string", description: "For rename, start and propose: a short name." },
      label: { type: "string", description: "For group." },
      model: { type: "string", description: "For model, start and propose: the model's id, as list shows it." },
      effort: { type: "string", description: "For model, start and propose: how much it thinks, such as low, medium or high." },
    },
    required: ["do"],
    additionalProperties: false,
  },
};

/** Said to a session a bot started that begins, proposes or changes one before the person has written into it (`SessionHost.personWrote`). */
export const NOT_BEFORE_THE_PERSON = "This session was started by a bot, so it starts, proposes and changes sessions only once the user has written in it themselves.";
/** Said to an agent that a session sent off. */
export const NOT_FOR_A_HELPER = "Only the session itself starts or proposes sessions, not an agent it sent off. Say in your answer what should run in one of its own.";
/** Whether a call of the tool begins a session or proposes one. */
export const beginsSession = (input: unknown): boolean => ["start", "propose"].includes((input as { do?: unknown } | null | undefined)?.do as string);
/** What it does for a session a bot started from the beginning on. */
const LOOKS: ReadonlySet<string> = new Set(["list", "read", "search", "watch", "unwatch"]);

interface View extends ReadView { kind: string; computer?: string; root?: string; model?: string; effort?: string; archived?: boolean; pinned?: boolean; label?: string; sideOf?: string; chat?: unknown }

const quoted = (text: string, max = 200) => JSON.stringify(text.length > max ? `${text.slice(0, max)} (cut)` : text);

function lineOf(s: View, self: string, environments: EnvironmentNames): string {
  return `- ${[
    s.id === self ? `${s.id} (this one)` : s.id, s.chat === undefined ? "coding" : "chat", s.status, ...(s.title === undefined ? [] : [`title ${quoted(s.title)}`]),
    ...(s.computer === undefined ? [] : [`on ${environments.said(s.computer)}`]), ...(s.root === undefined ? [] : [`in ${quoted(s.root)}`]),
    ...(s.model === undefined ? [] : [`model ${s.model}${s.effort === undefined ? "" : ` ${s.effort}`}`]),
    ...(s.pinned === true ? ["pinned"] : []), ...(s.label === undefined ? [] : [`group ${quoted(s.label)}`]), `last ${timeWords(s.updatedAt)}`,
  ].join(" · ")}`;
}

export async function sessionsCall(raw: unknown, o: {
  environments?: EnvironmentNames;
  /** The asking session's own id. */
  self: string;
  /** The session is at read only. */
  readOnly: boolean;
  /** The session's level now opens this environment to it (`fence/open-level.ts`): `read` shows it another session's steps. */
  opens?: boolean;
  /** A bot started the session, and the person hasn't written into it: it looks into the others, and no more. */
  looksOnly?: boolean;
  /** One of `SESSIONS_CALLS`, done as the person's own call. */
  ask(call: SessionsCall, params: Record<string, unknown>): Promise<unknown>;
  /** How what is here of a session another environment keeps stands (`KeptThere.copy`). */
  copy?(session: string): ReadCopy | undefined;
  /** Starts one with `task` as its first message. `unsaid`: it is there, and the task didn't reach it. `silent`: its answer won't come back by itself.
   *  Without it none is started here. */
  begin?(p: SessionBegin, task: string): Promise<{ session: string; unsaid?: string; silent?: true } | { refused: string }>;
  /** Leaves a card for the person in the conversation. Without it none is proposed here. */
  propose?(p: SessionBegin, task: string): Promise<{ refused: string } | undefined>;
  /** Hears once when that session is done; false: it is at rest already, or (`off`) wasn't watched; refused: the exchange has gone far enough
   *  without the person. Without it none is watched here. */
  watch?(session: string, off?: true): boolean | { refused: string };
  /** What this session proposed, and what became of each. */
  proposed?(): readonly { title: string; state: "open" | "started" | "dismissed"; session?: string }[];
}): Promise<{ text: string; isError: boolean }> {
  const input = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const no = (text: string) => ({ text, isError: true });
  const yes = (text: string) => ({ text, isError: false });
  const doing = DOING.find((d) => d === input.do);
  if (doing === undefined) return no(`Sessions takes do: ${DOING.join(", ")}.`);
  const words = (key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
  if (o.looksOnly === true && !LOOKS.has(doing)) return no(NOT_BEFORE_THE_PERSON);
  try {
    if (doing === "start" || doing === "propose") {
      if (doing === "start" && o.readOnly) return no("This session is set to read only, so it starts no session.");
      const task = words("task");
      if (task === "") return no("Write the task.");
      const max = doing === "propose" ? PROPOSED_MAX : TASK_MAX;
      if (task.length > max) return no(`The task is ${task.length} characters; it takes at most ${max}. Put the rest in a file and name it.`);
      const some = (key: "folder" | "agent" | "model" | "effort" | "title", max: number) => (words(key) === "" ? {} : { [key]: words(key).replace(/\s+/g, " ").slice(0, max) });
      if (words("begin_with") !== "" && !["task", "conversation"].includes(words("begin_with"))) return no("begin_with is \"task\" or \"conversation\".");
      const named = { ...(words("begin_with") === "conversation" ? { knows: true as const } : {}), ...some("folder", 4_096), ...some("agent", 128), ...some("model", 200), ...some("effort", 32), ...some("title", 120), worktree: input.worktree === true };
      if (doing === "propose") {
        if (words("title") === "") return no("Name the title: the user reads it first.");
        const refused = o.propose === undefined ? { refused: "Sessions can't be proposed here." } : await o.propose(named, task);
        return refused !== undefined ? no(refused.refused) : yes("The card is in the conversation. The user decides; go on without waiting for it.");
      }
      if (o.begin === undefined) return no("Sessions can't be started here.");
      const r = await o.begin(named, task);
      if ("refused" in r) return no(r.refused);
      if (r.unsaid !== undefined) return no(`Session ${r.session} is there, but your task didn't reach it: ${r.unsaid.replace(/[.\s]+$/, "")}. Send it again with SendMessage.`);
      if (r.silent === true) return yes(`Session ${r.session} works on it now, and the user sees it in their list. MOSS there is older, so its answer won't come to you by itself: read it later.`);
      return yes(`Session ${r.session} works on it now${named.knows === true ? ", and knows this conversation up to here" : ""}. The user sees it in their list. Its answer comes to you when it is done, so don't wait or ask; SendMessage reaches it meanwhile.`);
    }
    // (The person's coding sessions and chats: no bot's conversation, no agent a bot started, and a side chat goes with its session.)
    const all = (await o.ask("session.list", { kinds: ["coding"] }) as { sessions: View[] }).sessions.filter((s) => s.kind === "coding" && s.sideOf === undefined);
    if (doing === "list") {
      const some = all.filter((s) => (s.archived === true) === (input.archived === true)).sort((a, b) => b.updatedAt - a.updatedAt);
      const proposed = input.archived === true ? [] : (o.proposed?.() ?? []).slice(-PROPOSED_SHOWN).map((p) => `(You proposed ${quoted(p.title)}: ${p.state === "started" ? `the user started it, session ${p.session ?? "unknown"}` : p.state === "open" ? "the user hasn't decided yet" : "the user set it aside, so it wasn't started"}.)`);
      if (some.length === 0) return yes(input.archived === true ? "The archive is empty." : "There is no session.");
      return yes([...some.slice(0, LIST_MAX).map((s) => lineOf(s, o.self, o.environments ?? PLAIN_ENVIRONMENTS)), ...(some.length > LIST_MAX ? [`(${some.length - LIST_MAX} older ones not shown; search finds them)`] : []), ...proposed].join("\n"));
    }
    if (doing === "search") {
      const query = words("query").slice(0, 200);
      if (query === "") return no("Name the words in query.");
      const found = await o.ask("session.search", { query, limit: 30 }) as { hits: { session: string; seq?: number; at: number; by: string; text: string }[]; reading: boolean; cut: boolean; away?: string[] };
      const by = new Map(all.map((s) => [s.id, s]));
      const lines = found.hits.flatMap((h) => { const s = by.get(h.session); return s === undefined ? [] : [`- ${h.session}${s.title === undefined ? "" : ` · title ${quoted(s.title)}`}${h.seq === undefined ? "" : ` · message ${h.seq}`} · ${timeWords(h.at)} · ${h.by === "person" ? "the user" : "the agent, or another that wrote to it"}: ${quoted(h.text, 400)}`]; });
      return yes([
        lines.length === 0 ? "Nothing found." : lines.join("\n"),
        ...(found.reading ? ["(Not every session was read yet: the same search again finds more.)"] : []),
        ...(found.cut ? ["(The least lately used sessions were not searched.)"] : []),
        ...((found.away ?? []).length === 0 ? [] : [`(Can't be reached now, so not searched there: ${found.away!.join(", ")}.)`]),
      ].join("\n"));
    }
    const id = words("session") === "this" ? o.self : words("session");
    if (id === "") return no("Name the session: its id, from list or search.");
    const s = all.find((x) => x.id === id);
    if (s === undefined) return no("No coding session of the user's has that id. List or search them to see which there are.");
    if (doing === "read") {
      return await readSession(input, {
        self: o.self, session: s, titleOf: (x) => all.find((v) => v.id === x)?.title,
        opens: o.opens === true, said: (c) => (o.environments ?? PLAIN_ENVIRONMENTS).said(c), ...(o.copy === undefined ? {} : { copy: o.copy }),
        history: async (p) => await o.ask("session.history", { id, ...p }) as HistoryPage,
      });
    }
    const named = id === o.self ? "This session" : s.title === undefined ? id : quoted(s.title);
    if (doing === "watch" || doing === "unwatch") {
      if (id === o.self) return no("That is your own session.");
      if (o.watch === undefined) return no("Sessions can't be watched here.");
      if (doing === "unwatch") return o.watch(id, true) ? yes(`${named} isn't watched any more.`) : no(`You don't watch ${named}.`);
      const watched = o.watch(id);
      if (typeof watched === "object") return no(watched.refused);
      return watched ? yes(`You get a message when ${named} is done. Don't wait for it.`) : no(`${named} is at rest already: read it.`);
    }
    if (o.readOnly) return no("This session is set to read only, so it changes no session.");
    const organize = async (edit: Record<string, unknown>, said: string) => { await o.ask("session.organize", { id, edit }); return yes(said); };
    if (doing === "rename") { const title = words("title").replace(/\s+/g, " ").slice(0, 200); return title === "" ? no("Name the title.") : await organize({ title }, `${named} is called ${quoted(title)} now.`); }
    if (doing === "pin" || doing === "unpin") return await organize({ pinned: doing === "pin" }, `${named} is ${doing === "pin" ? "pinned" : "not pinned any more"}.`);
    if (doing === "group") { const label = words("label").slice(0, SESSION_LABEL_MAX); return await organize({ label: label === "" ? null : label }, label === "" ? `${named} is in no group now.` : `${named} is in the group ${quoted(label)} now.`); }
    if (doing === "archive" || doing === "unarchive") return await organize({ archived: doing === "archive" }, doing === "archive" ? `${named} is in the archive. Nothing of it is gone; unarchive brings it back.` : `${named} is back in the list.`);
    const model = words("model") || s.model;
    if (model === undefined) return no("Name the model.");
    if (words("model") === "" && words("effort") === "") return no("Name the model, the effort or both.");
    await o.ask("session.setModel", { id, model, ...(words("effort") === "" ? {} : { effort: words("effort") }) });
    return yes(`${named} works with ${model}${words("effort") === "" ? "" : ` at ${words("effort")}`} from its next answer.`);
  } catch (err) {
    return no(err instanceof Error ? err.message.slice(0, 500) : "That didn't work.");
  }
}
