import type { ReactNode } from "react";
import type { ManyAtWork } from "./tool-phrases";
import type { ConversationActions, ConversationFormat, DeviceRef, MessageAction, SharedTime } from "./types";

/** What every message is drawn with besides its own item: data and the host's callbacks only, as a
 *  spot's props must be (spec §5.5). */
/** A background agent this bot started, as the sessions area and its own messages tell it. */
export interface AgentLive {
  id: string;
  /** The definition's id after its plugin: `study-buddy`. */
  name: string;
  backend?: string;
  status: string;
  /** Its latest message to the bot, one line. */
  line?: string;
}

export interface MemberLive { title?: string; state: "working" | "needs" | "still" }

export interface MessageContext {
  /** Agents started from this session, newest last (live). */
  agents?: readonly AgentLive[];
  /** The calls whose agent works on in the background. */
  atWork?: ReadonlySet<string>;
  /** The task of many agents that runs, by the call that began it. */
  many?: ManyAtWork;
  /** Opens the background tasks, where each of the many agents and its stop stand. */
  onOpenTasks?: () => void;
  /** The calls whose command still runs in the background, each with its task's id. */
  live?: ReadonlyMap<string, string>;
  /** Opens the background tasks with this one unfolded. */
  onOpenTask?: (task: string) => void;
  /** The sessions of the project this conversation leads, by id: each one's name and how it stands. */
  members?: Readonly<Record<string, MemberLive>>;
  /** The session plans, and goes on with this level once its plan is started. */
  planThen?: string;
  botId: string;
  botName: string;
  /** The session this conversation is, for `<AppView call>` (a call id is unique only within it). */
  session: string;
  /** The waiting card the key answers: the first in the stack that asks about a step. */
  keyCard?: string;
  now: SharedTime;
  format: ConversationFormat;
  /** The device this view is on, so a message from another one says where it came from. */
  device?: DeviceRef;
  /** The bot's main conversation has a turn running. */
  turnLive: boolean;
  /** The answers the person pinned, by their events' numbers; with `actions.onPin`, each finished answer has a pin. */
  pinned?: ReadonlySet<number>;
  /** The terminals the agent opened that are still there, by id. */
  terminals?: readonly string[];
  /** The commands of replies the person ran whose terminals are still there. */
  ran?: readonly import("./types").RanLine[];
  /** The session's environment is a Windows one. */
  windowsThere?: boolean;
  /** The environment this session runs on: a step says where it ran only when that was another one. */
  environment?: string;
  /** The connectors with a picture of their own, by the name their tools go by (`mcp__<name>__…`): where the app serves it. */
  connectors?: Readonly<Record<string, string>>;
  /** Short labels for steps with no words of their own, and how a row asks for them. */
  stepLabels?: import("./work-labels").StepLabels;
  /** Every step stands open at first (the view "all"). */
  stepsOpen?: boolean;
  /** Which replies a new session can go on from: any that is finished (`before`: the message the running turn answers), or the last alone (`only`). */
  branchable?: { before?: number; only?: number };
  /** In a chat: which of the person's messages can be asked again or written anew, and which have versions. */
  asked?: import("./messages/asked").Asked;
  /** The message that was gone to by its number, from the search; `ask` tells one asking from the next. */
  found?: { seq: number; ask: number };
  /** Plugins' small buttons for a message's row of actions (`conversation.message.action`). */
  messageActions?: readonly MessageAction[];
  /** The microphone (a voice plugin's button), given what puts its words where the cursor is: beside the person's own answer to a question. */
  mic?: (insert: (words: string) => void) => ReactNode;
  actions: ConversationActions;
}

/** What each `conversation.message` entry gets (lane B's catalog, B-M0): the bot, the session, the item
 *  (under the `tool` key, a run of calls) and the context. */
export interface MessageSpotProps<T> {
  bot: { id: string; name: string };
  session: string;
  item: T;
  ctx: MessageContext;
}
