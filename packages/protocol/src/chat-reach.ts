// Whatever a person can change by hand, MOSS's own agent can change when asked in a chat, or can say where the person does it. The answer stands where the
// change is declared, so a call or a control added without one is red in its own branch: beside a call of the engine (`defineMethod`'s `chat`), beside a
// call a window answers itself (the desktop's tree-calls.ts), and beside a control of a window (MOSS's `BRIDGE_CHAT`, the Settings page's `PAGE_CHAT`).
// packages/core/test/settings-list/chat-reach.test.ts holds every door to it and checks that each way named is there.

/** How a chat gets the same thing done. */
export type ChatReach =
  /** An action of MOSS's `SettingsAction` tool (core's `SETTINGS_ACTIONS`). */
  | { readonly action: string }
  /** An entry of the settings list holds the same value. */
  | { readonly setting: string }
  /** Another of MOSS's own tools does it. */
  | { readonly tool: "Secrets" | "EditBot" }
  /** Only the person can: the line of core's `BY_HAND` that says where and why. */
  | { readonly hand: string }
  /** Not a setting: something the person does, in words (`NOT_A_SETTING` has the usual ones). */
  | { readonly not: string };

export const NOT_A_SETTING = {
  talk: { not: "Talking with a bot or an agent, not a setting." },
  session: { not: "One session's own working state, not a setting." },
  looking: { not: "Watching a screen, not a setting." },
  answer: { not: "The person's answer; no bot answers for them." },
  move: { not: "Only the person moves a session, at one of their computers." },
  routine: { not: "Only the person makes or changes a coding routine." },
  order: { not: "How the person's own list of bots stands, not a setting." },
  window: { not: "The window's own housekeeping." },
  opens: { not: "Opens a page or another app." },
  programs: { not: "Between MOSS's own programs, no control of a person's." },
  noControl: { not: "No page has a control for it." },
} as const satisfies Record<string, ChatReach>;
