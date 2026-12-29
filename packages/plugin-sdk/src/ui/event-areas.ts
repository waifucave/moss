// The core events a part may hear through `useCore().on(type)`, and the area each is sent in: `on` subscribes the
// part's plugin's connection to that area, and only for these. An event not listed here never reaches a part that way
// (the bundled parts' events test, packages/core/src/plugin-host/tests/bundled-part-events.test.ts, checks each part
// listens only for events it can hear). Plain data, with no React, so a test can read it.
export const EVENT_AREAS: Readonly<Record<string, string>> = {
  ui_settings_changed: "app", card_pending: "approvals", card_resolved: "approvals", pairing_changed: "devices", device_changed: "devices", device_removed: "devices",
  session_changed: "sessions", session_removed: "sessions", bot_changed: "sessions", computer_changed: "computers", plugin_changed: "plugins", plugin_removed: "plugins", plugin_found: "plugins", plugin_card_note: "plugins",
  // What a tool may do was changed (Settings, a card's yes, an agent the person allowed it).
  tool_settings_changed: "plugins",
  // The activity feed and the live pictures (spec revision 19, §3.6), heard by the kind the plugin reads.
  activity_changed: "activity", picture_changed: "activity", picture_ended: "activity",
  // A message crossing between two sessions (spec revision 20, §9.5), heard only by a plugin that reads both ends' kinds.
  session_link: "sessions",
  // A talk with a session began or ended.
  talks_changed: "sessions",
  // A coding project made, changed or finished, or one of its sessions standing differently.
  projects_changed: "agents",
  // A coding routine made, changed or removed, or a run of one standing differently.
  code_routines_changed: "agents",
  // A bot or a coding session began, went on or stopped using a computer (the card in the chat).
  screen_work_changed: "screen",
};
