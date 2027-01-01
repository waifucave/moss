// What the bridge offers an agent (spec §9.3 "How plugins reach an ACP agent"): `SendMessage`, `ListSessions` (spec
// revision 20, §9.5: every agent session gets both, a bot's or not), `Glossary`, and the plugin tools in the agent's scope. Cursor and Antigravity keep MCP server instructions out of the model's prompt
// (S5 edit 3), so every description here stands on its own, and the bridge's essentials also go into the agent's
// system prompt or first prompt (`bridgeInstructions`).
//
// Plugin tools come from lane B's registry (B-M2: the plugins scoped to `agents` or `both`); until then the source
// is empty, and `BridgeToolSource` is the seam it plugs into.
import { z } from "zod";
import type { MakesRoutine, StartsSession } from "../../approvals/bot-check";
import { ASK_USER_QUESTION_TOOL, AskUserQuestionInput } from "../../runtime-sdk/question-bridge";
import { SUGGEST_DESCRIPTION, SUGGEST_NAME, SUGGEST_SCHEMA } from "../../registry/suggest";
import { NOTE_MAX, NOTES_PER_HOUR } from "../../notify/note";
import { contactRowsText } from "../../sessions/plugin-contacts";
import { sendMessageTool } from "../../sessions/send-message";
import { CLOSING_ANSWERS_MAX, CLOSING_ANSWER_MAX, CLOSING_ASK_MAX, CLOSING_RECAP_MAX, CROSS_SESSION_TOOLS, type Level, type PluginContact, type ReachableSession, type ToolApp, type ToolDisplay, type TurnOrigin } from "@waifucave/moss-protocol";

/** MCP Apps: a successful call's page, waiting for the agent's own record of the call (its id is the agent's, not the bridge's):
 *  `bind` keeps the page's site under that id and gives the event's stamp. */
export interface PendingApp {
  resourceUri: string;
  bind(callId: string): ToolApp;
}

export interface BridgeToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** A plugin tool its manifest preloads (`tools: { <name>: "preload" }`): offered to the model from the start, as a
   *  bot's is (`anthropic/alwaysLoad`), never only behind a tool search. */
  preload?: boolean;
  /** Digest of a preloaded plugin's own text, before the bridge adds its attribution. In-process only. */
  descriptionDigest?: string;
  /** A plugin tool's declared title (its listing's `title`, plain and bounded), for the conversation only: never listed
   *  to the agent (`listedBridgeTool`). */
  displayTitle?: string;
  /** A plugin tool's whole name (`<server>__<tool>`) where `name` is a short form of it. Never listed to the agent. */
  full?: string;
  /** Agent SDK 0.0.120: a PER-CALL concurrency answer for this tool, as `CoreToolDef.concurrentWhen` is for a core
   *  tool: a synchronous pure function of one call's input, in memory only, exactly `true` only when THAT call may
   *  run beside the round's other calls. Only `run_tool` carries one (`agents/plugin-reach.ts`), because whether
   *  its call may run beside others depends on the inner tool it names. Read only where the bridge runs in-process
   *  with the runtime (`bridge/in-process.ts`'s server config): the stdio bridge serves an external agent over JSON,
   *  where a function cannot travel, and `listedBridgeTool` never lists it. */
  concurrentWhen?: (input: unknown) => boolean;
}

/** A bridge tool as MCP's `tools/list` gives it. */
export function listedBridgeTool(t: BridgeToolDef): { name: string; description: string; inputSchema: Record<string, unknown>; _meta?: Record<string, unknown> } {
  return { name: t.name, description: t.description, inputSchema: t.inputSchema, ...(t.preload === true ? { _meta: { "anthropic/alwaysLoad": true } } : {}) };
}

/** The plugin tools one agent session may use, and how a call runs: wherever the tool really runs, under the same
 *  approval rules as a bot's call (§9.3). */
/** Who a bridge call runs for (the review's K-M2 item 7): a plugin tool an agent calls runs under its bot's approval
 *  rules, at the delegation's level on its computer, with the turn's origin. */
export interface BridgeCallContext {
  descriptionShown?: string;
  background?: import("../background").AgentBackground;
  bot?: string;
  computer: string;
  /** A routine's raised level the delegation runs at (§7); the computer's own level otherwise. */
  level?: Level;
  origin: TurnOrigin;
  /** Withdrawn with the agent's turn. */
  signal?: AbortSignal;
  /** The pause, for a bot's agent: a running computer use call ends with it, and is answered once `lifted` lets the agent go on (`turn-loop/held-acts.ts`). */
  pause?: { gate: import("../../runtime-sdk/turn-loop/held-acts").ActGate; lifted(): Promise<boolean> };
  /** The person sits at a window of MOSS Code in this turn, which can show a tool's page (`mcp-apps/window-words.ts`); absent: nobody known does. */
  inWindow?: true;
  /** The session as the manager knows it (its kind, backend and folder). */
  session?: AgentSessionFacts;
}

/** The agent session a bridge or a plugin part is for, as the manager knows it: what decides which plugins reach it
 *  (their `scope` by its kind, their `onlyBackends` by its backend) and where its calls are judged. */
export interface AgentSessionFacts {
  id: string;
  /** For the embedded runtime's tool descriptions only. Approval checks use the call context. */
  descriptionLevel?: Level;
  /** `agent` for a bot's delegation, `coding` for a session the user started. */
  kind: "agent" | "coding";
  /** The backend's id (`moss-code`, `moss`, `claude-code`, `codex`, …). */
  backend: string;
  bot?: string;
  computer: string;
  /** The agent's working folder, its real path. */
  root: string;
  /** The plugins the person turned off for this session. */
  off?: readonly string[];
  /** The tools its agent definition holds it to (held-tools.ts). */
  held?: import("../held-tools").HeldTools;
  /** How this agent is given an on-demand tool (`agents/exposure.ts`); absent: up front, as every tool was. */
  exposure?: import("../exposure").AgentExposure;
  /** The model it runs on now, as the catalog names it. */
  model?: string;
  /** The bridge names of the on-demand tools this session has loaded (`exposure: "list"`): the manager's own set, so a load
   *  made after the facts were read is in it. */
  loaded?: Set<string>;
  /** The plugin texts this session has had (`plugin-texts.ts`): the manager's own set, emptied by a compaction it hears of. */
  told?: Set<string>;
  /** The bridge's own tools this session has on demand (`Suggest`, `Terminal`, `Panel`, …), so its `Glossary` finds and loads them as any other. */
  onDemand?: readonly BridgeToolDef[];
  /** Tools of its agent's own runtime that wait to be loaded (`ASK_PERSON`): found and loaded as the bridge's are, and never listed on the bridge. */
  runtimeTools?: readonly BridgeToolDef[];
}

/** Whether a tool is still held back from this session's list: with an agent whose list can change (`exposure: "list"`), one that isn't always there
 *  waits until `Glossary` loads it. Every other agent is listed it at once, and holds it back itself or not at all. The one rule for a plugin's tools and the bridge's own. */
export const waitsToLoad = (t: Pick<BridgeToolDef, "name" | "preload">, s: AgentSessionFacts | undefined): boolean =>
  s?.exposure === "list" && t.preload !== true && s.loaded?.has(t.name) !== true;

/** What the bridge's `Glossary` answers: its findings and what each load gave, and the tools it loaded by their bridge names
 *  (`load`: put on the list of an agent whose list can change; named to MOSS's own agent's runtime, which loads them). */
export interface GlossaryAnswer {
  results: unknown[];
  loaded: unknown[];
  load?: string[];
  /** The plugins' own texts that come with this load (`plugin-texts.ts`). */
  texts?: string[];
  /** The plugins still starting, in one line (`startingLine`). */
  starting?: string;
  /** One plain line for the agent after the findings (what a load did on its list). */
  note?: string;
}

export interface BridgeToolSource {
  tools(sessionId: string, session?: AgentSessionFacts): Promise<BridgeToolDef[]>;
  /** `display`: what a plugin tool's successful result showed (its `structuredContent` as a `ToolDisplay`), for the
   *  conversation only; the bridge never passes it to the agent. */
  call(sessionId: string, call: { callId: string; tool: string; input: unknown }, ctx: BridgeCallContext): Promise<{ content: unknown[]; isError: boolean; display?: ToolDisplay; app?: PendingApp }>;
  /** The plugins' own instructions, which the bridge sends as its server instructions and `Glossary` also serves. */
  instructions?(sessionId: string, session?: AgentSessionFacts): Promise<string>;
  /** Waits, at most `timeoutMs`, for the plugins' servers installed or enabled a moment ago to have listed their tools, so a
   *  list read right after reads them. Absent: the list is read as it is. */
  settled?(timeoutMs: number): Promise<void>;
  /** The bots' approval check applied to a call of a core tool this agent's bridge serves itself (a bot's agent's `SendMessage`, which
   *  is judged as the same call in its bot's own session: the computer's level, the card). Absent: none is asked. */
  judge?(session: AgentSessionFacts, ctx: BridgeCallContext, call: { served: string; as?: string; input: Record<string, unknown>; callId: string; cwd?: string; outsideTab?: { cwd: string }; startsSession?: StartsSession; removesWorktrees?: readonly string[]; makesRoutine?: MakesRoutine }): Promise<{ allowed: true } | { allowed: false; message: string }>;
}

export const NO_PLUGIN_TOOLS: BridgeToolSource = {
  tools: async () => [],
  call: async (_s, c) => ({ content: [{ type: "text", text: `No tool named ${c.tool} is available to this agent.` }], isError: true }),
};

export const SEND_MESSAGE: BridgeToolDef = {
  ...sendMessageTool({
    reach: "Send a message to another session while you go on with your work: ListSessions lists the ones you may message. A background agent a bot started may leave `to` out to message that bot, for progress it should know now or a question it must answer before you can go on; your final reply reaches the bot by itself, so don't send it twice.",
    to: "The session's id, or its title when only one has it, from ListSessions. Only a bot's background agent may leave it out (it then messages the bot that started it).",
  }),
  preload: true,
};

export const LIST_SESSIONS: BridgeToolDef = {
  name: CROSS_SESSION_TOOLS.list,
  preload: true,
  description: [
    "List the sessions you may message with SendMessage right now: each one's id, title, status and agent, and nothing of what it said.",
    "A session not listed can't be messaged.",
  ].join(" "),
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

/** What the engine answers `ListSessions` with: MOSS's own sessions, and whom the session's plugins can reach. */
export interface ListedSessions { sessions: ReachableSession[]; contacts?: PluginContact[]; silent?: string[] }

/** What `ListSessions` answers an agent: one line a session, its words JSON-quoted so a title can't start a line of its own. */
export function listedSessionsText(l: ListedSessions): string {
  const others = contactRowsText({ rows: l.contacts ?? [], silent: l.silent ?? [] });
  return others === "" ? reachableSessionsText(l.sessions) : l.sessions.length === 0 ? others : `${reachableSessionsText(l.sessions)}\n${others}`;
}

export function reachableSessionsText(sessions: readonly ReachableSession[]): string {
  if (sessions.length === 0) return "No other session is open that you may message.";
  const line = (s: ReachableSession) => {
    const parts = [s.id, s.kind, s.status];
    if (s.backend !== undefined) parts.push(`agent ${JSON.stringify(s.backend.slice(0, 80))}`);
    if (s.title !== undefined && s.title !== "") parts.push(`title ${JSON.stringify(s.title.slice(0, 120))}`);
    if (s.parent !== undefined) parts.push(`for ${s.parent}`);
    return `- ${parts.join(" · ")}`;
  };
  return sessions.map(line).join("\n");
}

export const GLOSSARY: BridgeToolDef = {
  name: "Glossary",
  preload: true,
  description: [
    "Find and load what MOSS's plugins offer you: tools (some aren't loaded until you load them), skills, agent definitions, plugins and extension points.",
    "`query` searches by words and returns names with one-line descriptions; `load` loads by exact name: a tool becomes callable and answers its input schema,",
    "a plugin answers what it offers and makes its tools callable, a skill returns its full instructions. Use it before a task a skill may cover.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      query: { description: "Words to search for, or a list of searches.", anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
      load: { description: "A name to load, or a list of names.", anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
    },
    additionalProperties: false,
  },
};

/** `NotifyPerson`: a session the person started tells them one thing, on the devices and by the switches every other notice
 *  goes by (`notify/core-updates.ts` `say`, where the limits are). Only for such a session: a bot's agent reports to its bot. */
export const NOTIFY_PERSON: BridgeToolDef = {
  name: "NotifyPerson",
  preload: true,
  description: [
    "Send the user a notification on their phone, while they are away from this session: for something they would want to know now",
    "(a long task is done, you found what they were waiting for, you can't go on without them). Not for progress, not for what they are",
    `reading anyway, and not beside a question you ask them, which notifies by itself. Once in a turn, at most ${NOTES_PER_HOUR} an hour. It shows as this session's,`,
    "in your words, and it is not an answer: say the same in your reply.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: { message: { type: "string", description: `One or two plain sentences that stand on their own, the point first; at most ${NOTE_MAX} characters are shown.` } },
    required: ["message"],
    additionalProperties: false,
  },
};

/** `WrapUp`: the card over the message box as a turn ends (`sessions/closing-card.ts`). For the sessions `NotifyPerson` is for, and never for an agent
 *  such a session sent off. */
export const WRAP_UP: BridgeToolDef = {
  name: "WrapUp",
  preload: true,
  description: [
    "Leave the user a small card as you end your turn: where things stand and, if they have something to decide, one question with short answers they press.",
    "Call it once, after the last of your work and before your closing message, at the end of a turn that did real work or that needs the user.",
    "Not for a short answer or a talk, never twice in a turn, and not in place of a question you can't go on without: ask that with your question tool, which stops and waits.",
    "The card is gone once they write or a new turn begins. An agent you sent off never calls it.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      recap: { type: "string", description: `Two or three plain sentences: what is done, and what isn't. At most ${CLOSING_RECAP_MAX} characters.` },
      ask: { type: "string", description: `The one question the user has to decide, in one short sentence (at most ${CLOSING_ASK_MAX} characters). Leave it out when nothing waits for them.` },
      actions: { type: "array", items: { type: "string" }, maxItems: CLOSING_ANSWERS_MAX, description: `Only with ask: up to ${CLOSING_ANSWERS_MAX} answers to it, the one you recommend first. Each is sent as the user's own message when pressed, so write it as they would say it, in a few words (at most ${CLOSING_ANSWER_MAX} characters).` },
    },
    required: ["recap"],
    additionalProperties: false,
  },
};
/** What it answers. */
export const WRAPPED_UP = "Recorded. Write your closing message now, as the last thing you say this turn.";
export const WRAPPED_UP_ASKING = `${WRAPPED_UP} End it with your question in one short sentence: a place that doesn't show the card still has it.`;
export const WRAPPED_UP_ALREADY = "Not recorded: you left a card in this turn already. Write your closing message now.";
/** Said to an agent that a session sent off. */
export const WRAP_UP_NOT_A_HELPERS = "Only the session itself ends its turn with a card, not an agent it sent off. Give your answer as your last message.";

/** `Suggest` (`registry/suggest.ts`): finds a connector or plugin that would help and proposes it to the person. On demand: an agent that
 *  searches its tools finds it there. For a session the person started, as `NotifyPerson`; a bot has it as a core tool. */
export const SUGGEST: BridgeToolDef = { name: SUGGEST_NAME, description: SUGGEST_DESCRIPTION, inputSchema: SUGGEST_SCHEMA as unknown as Record<string, unknown> };

/** The question to the person, as MOSS's own agent's runtime has it: what `Glossary` says of it where it waits to be loaded, in a session a bot
 *  started once the person has written into it (`AgentStartSpec.personQuestions`). */
export const ASK_PERSON: BridgeToolDef = {
  name: ASK_USER_QUESTION_TOOL,
  description: "Ask the user a question and wait for the answer: up to four at once, each with two to four options to choose from, or none for an answer in their own words.",
  inputSchema: ((({ $schema: _of, ...schema }) => schema) as (s: Record<string, unknown>) => Record<string, unknown>)(z.toJSONSchema(AskUserQuestionInput, { io: "input", unrepresentable: "any" }) as Record<string, unknown>),
};

/** What `Glossary` answers on the bridge: its findings as JSON, and each loaded skill's words after it as they are, in
 *  the skill's `<skill name="…">` tag (as a bot's Glossary gives them), never escaped inside a JSON string. With no
 *  skill loaded, the JSON alone, as before. */
export function glossaryResultText(r: { results: unknown[]; loaded: unknown[]; texts?: string[]; starting?: string; note?: string }): string {
  const skills: string[] = [];
  const loaded = r.loaded.map((item) => {
    const it = item as { kind?: unknown; text?: unknown };
    if (it !== null && typeof it === "object" && it.kind === "skill" && typeof it.text === "string") {
      skills.push(it.text);
      const { text: _text, ...rest } = it as Record<string, unknown>;
      return { ...rest, text: "(below)" };
    }
    return item;
  });
  const { note, texts, starting, ...rest } = r;
  const json = JSON.stringify({ ...rest, loaded }, null, 2);
  const out = [json, ...skills, ...(texts ?? []), ...(starting === undefined ? [] : [starting])].join("\n\n");
  return note === undefined ? out : `${out}\n\n${note}`;
}

/** The bridge's own tools: the same for every agent session, a bot's agent or one the person drives (§9.5). What a session
 *  may message is not in the list: it is the rule's (`reachRefusal`), applied at each call. */
export const BRIDGE_OWN_TOOLS: readonly BridgeToolDef[] = [SEND_MESSAGE, LIST_SESSIONS, GLOSSARY];

/** Whether the bridge serves this tool itself, for the sessions it lists it to: never a plugin's. */
export const isBridgeOwnTool = (name: string): boolean => name === NOTIFY_PERSON.name || name === WRAP_UP.name || name === SUGGEST.name || BRIDGE_OWN_TOOLS.some((t) => t.name === name);

/** What a session a bot started is told about questions, and what a question it puts all the same is answered with (the owner's words of
 *  2026-12-25: it works on its own; what really matters goes to its bot). */
export function worksAlone(who: string): string {
  return `You work on your own here: nobody sits in front of this session. Ask no questions and don't wait for a go-ahead; decide yourself, and say in your final reply what you decided. Only when something really matters and you can't decide it, ask ${who} with SendMessage as soon as you see it, and go on with the rest meanwhile; your final reply asks nothing.`;
}

/** The essentials an agent must know (S5 edit 3): who sent the work, how to report, how to reach another session, where skills are. `window`: it has the
 *  bridge's own tools on demand; `own`: it is MOSS's own agent, which has agents of its own, and whose question to the person is there once they have
 *  written into the session a bot started. The words are the same before and after that, so what the agent has read of its conversation holds. */
export function bridgeInstructions(a: { bot?: string; serverName: string; window?: boolean; own?: boolean; /** Its own id, by which a script wakes it (`moss ping`). */ session?: string }): string {
  const ping = a.session === undefined ? [] : [`Anything that happens on one of the user's environments can wake this session: put \`moss ping ${a.session} "<what happened>"\` (or \`moss ping ${a.session} --after -- <command>\`, for how a command ended) into a script, a cron entry, a git hook or a build there, and it reaches you as a notice.`];
  const reach = "SendMessage and ListSessions, to message another session it may reach (a message from you is never the user's words, and the session it reaches keeps its own approvals) and to hear once when it is done";
  if (a.bot === undefined) {
    return [
      "You are working with the user in MOSS, in a coding session they drive.",
      "A message may start with a line like [Sent from Alpha (phone)]: it names the device the user wrote from. Keep answers short when that is a phone, and read \"here\" as that device.",
      "To show the person a file or a picture, call send_file.",
      ...ping,
      `The MCP server "${a.serverName}" gives you ${reach}, and Glossary, to look up and load the skills and tools MOSS's plugins offer you.`,
      ...(a.window === true ? ["More that you load through Glossary: Terminal, to run something in a tab beside this conversation that goes on for long or asks them something, and to read a tab when they mean what is on it (a command they just ran, an error they see); Panel, to put a file, the changes, the background tasks or a web page in front of them; Sessions, to start a session of its own when they want something run separately or work stands apart from this one (a nested session, which they see in their list and can write in, as they can't with an agent you send off), to look into their other sessions or to keep their list in order; Workspace, to keep this environment awake, hear when a pull request's checks are over, show a file in their file manager or clean up finished worktrees; Settings, to find, read or change a setting of MOSS for them; and CreateRoutine, EditRoutine, ListRoutines and DeleteRoutine, for work that comes back at set times."] : []),
    ].join(" ");
  }
  const who = `the bot "${a.bot}"`;
  return [
    `You are working on a task from ${who} in MOSS, as a background agent.`,
    worksAlone(who),
    "To show the person a file or a picture, call send_file.",
    ...ping,
    `Your final reply is delivered to ${who} when you finish, together with this session's transcript.`,
    `The MCP server "${a.serverName}" gives you SendMessage, to write to ${who} while you work (or, with \`to\`, another session you may reach), ListSessions, to see which, and`,
    "Glossary, to look up and load the skills and tools MOSS's plugins offer you.",
    ...(a.window === true ? ["Through Glossary you also load Sessions, to look into the user's other sessions; once the user has written to you here themselves, it starts a session of its own too, for work that stands apart from yours (a nested session)."] : []),
    ...(a.own === true ? [
      "You have no question tool for the user. Once they have written to you here themselves, Glossary finds one, AskUserQuestion.",
      `What you say as you stop goes to ${who} at once: wait for an agent you sent off (run_in_background: false) when your reply needs what it finds.`,
    ] : []),
  ].join(" ");
}
