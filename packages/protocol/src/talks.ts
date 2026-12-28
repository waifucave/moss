// MOSS protocol: a talk (spec §5.4 `user.send`): the person speaks with one session aloud. They open it with one press, and while it is open the plugin whose
// button they pressed sends that session what it hears them say, as their messages. The engine keeps it: it says to every window that it is open, so that the app
// itself can show it, and it ends it. Cards and questions are answered by a press, as ever.
import { z } from "zod";
import { NOT_A_SETTING } from "./chat-reach";
import { AnyPluginId, ComputerName, Ok, SessionId, Timestamp } from "./common";
import { coreEvent, defineEvent, defineMethod } from "./rpc";
import { utf16 } from "./strings";

/** The longest one talk stays open. */
export const TALK_MAX_MS = 65 * 60_000;

export const OpenTalk = z.object({
  id: utf16(64, 1),
  session: SessionId,
  /** The environment that session runs on. */
  environment: ComputerName,
  /** The plugin that listens and speaks. */
  plugin: AnyPluginId,
  /** The paired phone owns capture and playback for this talk. Its audio stays off the desktop's devices. */
  phone: z.literal(true).optional(),
  since: Timestamp,
  /** It ends then by itself. */
  until: Timestamp,
});
export type OpenTalk = z.infer<typeof OpenTalk>;

export const TALK_METHODS = {
  phoneReady: defineMethod({
    name: "talk.phoneReady", owner: "D", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.talk,
    params: z.strictObject({}), result: z.object({ on: z.boolean(), available: z.boolean() }),
    doc: "Whether the person's switch and the linked environment's voice plugin allow a phone talk now.",
  }),
  phoneOpen: defineMethod({
    name: "talk.phoneOpen", owner: "D", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.talk,
    params: z.strictObject({ session: SessionId }),
    result: z.object({ id: utf16(64, 1), rate: z.literal(24000), until: Timestamp }),
    doc: "Open one voice conversation with the environment's own voice plugin. Only this paired connection can send or receive its audio.",
  }),
  phoneWrite: defineMethod({
    name: "talk.phoneWrite", owner: "D", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.talk,
    params: z.strictObject({ id: utf16(64, 1), pcm: utf16(32_000, 4) }), result: Ok,
    doc: "Microphone samples for this connection's talk. Base64 of at most 500 ms of mono signed little-endian 16-bit PCM at 24 kHz.",
  }),
  phoneRead: defineMethod({
    name: "talk.phoneRead", owner: "D", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.talk,
    params: z.strictObject({ id: utf16(64, 1) }),
    result: z.object({ pcm: utf16(32_000, 4).optional(), cut: z.literal(true).optional(), ended: z.literal(true).optional() }),
    doc: "The next voice samples, with up to two seconds of waiting. Clear queued playback on cut. Close microphone and playback on ended or a lost link.",
  }),
  phoneEnd: defineMethod({
    name: "talk.phoneEnd", owner: "D", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.talk,
    params: z.strictObject({ id: utf16(64, 1) }), result: Ok,
    doc: "End this phone connection's own voice conversation. Disconnecting ends it too.",
  }),
  talkOpen: defineMethod({
    /** From a window's main process alone, for a part whose plugin holds `user.send`, inside the press it saw land in that part (as `user.send`). */
    name: "talk.open", owner: "D", roles: ["app"], userOnly: true, windowOnly: true, chat: NOT_A_SETTING.talk,
    params: z.object({
      session: SessionId,
      /** Where the window shows it to run. The engine knows itself where it does. */
      environment: ComputerName.optional(),
      plugin: AnyPluginId,
      /** The app's own name for the window the press was in. */
      window: utf16(64, 1),
    }),
    result: z.object({ talk: OpenTalk }),
    doc: "Opens a talk to one session, on whichever of the person's environments it runs: while it is open, this plugin sends that session what it hears the person say, as their messages. It ends the talk that was open.",
  }),
  talkEnd: defineMethod({
    name: "talk.end", owner: "D", roles: ["app", "cli"], userOnly: true, chat: NOT_A_SETTING.talk,
    /** `window`: whichever was opened there, for the app whose window closed. `sleep`: this computer goes to sleep. None of them: the one that is open. */
    params: z.object({ id: utf16(64, 1).optional(), window: utf16(64, 1).optional(), sleep: z.literal(true).optional() }), result: Ok,
    doc: "Ends a talk, whatever the plugin does. One that is over already is no error.",
  }),
  talkList: defineMethod({
    name: "talk.list", owner: "D", roles: ["app", "cli"], chat: NOT_A_SETTING.talk,
    params: z.object({}), result: z.object({ talks: z.array(OpenTalk).max(8), on: z.boolean() }),
    doc: "The talks that are open now, and whether one can be opened at all (`on`, the person's switch).",
  }),
  talkAllow: defineMethod({
    /** The person's press in Settings; the settings list has the same switch (`talks.enabled`). */
    name: "talk.allow", owner: "D", roles: ["app", "cli"], userOnly: true, chat: { setting: "talks.enabled" },
    params: z.object({ on: z.boolean() }), result: Ok,
    doc: "Turns talks on or off on this environment. Off, none can be opened and the one that is open ends.",
  }),
} as const;

/** Why a talk ended that nobody ended: its session's environment can't be reached any more, say. */
export const TalkEnded = z.object({ id: utf16(64, 1), session: SessionId, why: utf16(300, 1) });
export type TalkEnded = z.infer<typeof TalkEnded>;

export const TalksChangedEvent = coreEvent("talks_changed", { talks: z.array(OpenTalk).max(8), on: z.boolean(), ended: TalkEnded.optional() });

export const TALK_EVENTS = {
  talksChanged: defineEvent({
    type: "talks_changed", owner: "D", roles: ["app", "cli", "layer"], capability: "sessions.read", schema: TalksChangedEvent,
    fixture: {
      type: "talks_changed", ts: 1781270000000, on: true,
      talks: [{ id: "talk_1", session: "s_code_1", environment: "Studio", plugin: "moss/speaker", since: 1781270000000, until: 1781273900000 }],
    },
    doc: "A talk began or ended, or the switch was turned: all that are open now, and whether one can be opened. `ended`: one ended by itself just now, and why, in a sentence for the person. The window shows on the session that it listens, and a press there ends it.",
  }),
} as const;
