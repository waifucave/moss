// The settings window's props: the values it shows and one door back for every change. A change to the
// core's settings goes straight to the host; anything sensitive (a computer's level, removing a device)
// becomes a sealed card there (spec §5.5). The window closes Settings while a card it draws waits, so
// asking from here closes it and the card shows in its place. A change still waiting on a card drawn
// elsewhere (asked from another device) shows here as asked for, beside the level that holds.
// Its sections are MOSS's own (spec §5.8, §12); a page with nothing to set yet says so.

import type { GroupedTool } from "@waifucave/moss-plugin-sdk/tool-groups";
import type { ShardDesign } from "@waifucave/moss-plugin-sdk/ui";
import type { ReactNode } from "react";
import type { AccountControls } from "./account";
import type { SettingsDoor } from "./door";

/** MOSS's own sections. Usage is the usage plugin's, which fills `settings.section` (the controller's R3). */
export type SettingsSection = "account" | "keys" | "models" | "devices" | "appearance" | "notifications" | "coding" | "plugins" | "tools" | "opensky" | "privacy" | "telemetry" | "levels";

/** One of the keys and sign-ins a plugin asks for (a model's or a voice's provider): its state only, never a key. */
export interface KeyRow {
  /** The host's own id for it (`<plugin id>#<index>`). */
  id: string;
  /** The provider's name. */
  name: string;
  /** A key pasted here, a sign-in in the person's browser, or one MOSS's engine holds itself. */
  method: "api-key" | "oauth-pkce" | "custom" | "core";
  /** Signed in or holding a key: listed first, the rest only by a search or "Add a provider". */
  connected: boolean;
  /** Its state in a few words ("Key saved", the account it signed in as, "Expired"). */
  status: string;
  /** The sign-in that takes over a key saved for another provider, when there is one that fits (the host's own id for it). */
  saved?: string;
  /** Lines the host adds under the row (which computer added it, which renews it), drawn as they are. */
  lines?: ReactNode;
  /** `core`, not on: it is reached with the person's MOSS account. Signed in to that, they turn it on; else they sign in first and it goes on by itself. */
  byAccount?: { signedIn: boolean; waiting: boolean; why?: string };
}

export type ToolPermission = "allow" | "ask" | "deny";
/** Whether a model is offered a tool at all (spec §6.7): off, behind Glossary (or an agent's own tool search), or preloaded. */
export type ToolAvailability = "off" | "on-demand" | "always";
/** The Tools tab's data (`tool.permissions`), the bots named for their cards' rules. `availability` and `declared` come from an
 *  engine that serves the tool setting: `declared` is what the plugin says, the default. */
export interface ToolsView {
  plugins: { pluginId: string; name: string; server: string; connector?: boolean; unmarked?: boolean; tools: (GroupedTool & { availability?: ToolAvailability; declared?: "preload" | "on-demand" })[] }[];
  /** The connectors that list no tools yet. */
  unconnected?: { pluginId: string; name: string }[];
}

/** A plugin's state (lane B's `PLUGIN_STATES`, spec §5.1): found and waiting for the user's OK, refused, invalid, off,
 *  waiting for a point another plugin declares, running, or stopped after crashes. */
export type PluginState = "found" | "refused" | "invalid" | "off" | "waiting" | "running" | "stopped";

export interface SettingsPlugin {
  id: string;
  name: string;
  /** Where it came from: bundled, the plugin index, a folder. */
  source: string;
  state: PluginState;
  /** Switched on: the toggle. A plugin can be on and still waiting or stopped. */
  enabled: boolean;
  /** Why it is in that state: "waiting for `pill.target`", what stopped it. */
  reason?: string;
  /** MOSS's own plugin this build can't run yet: its reason is the one line, with no switch, Open or Logs. */
  notYet?: true;
  /** Comes with MOSS: it can be turned off, never removed. */
  bundled?: true;
  /** Brings a provider's models and nothing else: these rows fold together. */
  provider?: true;
  /** What its OK lets it do, in plain words: shown when known (the Plugins page shows it for one plugin opened). */
  oks?: string[];
}

export interface SettingsDevice {
  id: string;
  name: string;
  kind: "computer" | "phone" | "web";
  apps?: ("moss" | "code")[];
  /** This device. */
  here?: boolean;
  main?: boolean;
  /** So many sent files lie only there and are still being copied to the main environment, `to`; `damaged`: so many can't be opened any more. */
  copying?: { files: number; to: string; noRoom?: true; damaged?: number };
  /** Of the main one: how many sent files lie there and nowhere else; `off`: it can't be asked now. */
  only?: number | "off";
  /** Only this environment had removed it, before the person's devices were one group: the others have it. */
  removedHere?: boolean;
  /** Named in this environment's list, but never confirmed by its MOSS: not let in. */
  unconfirmed?: boolean;
  /** Reached over its link now. */
  online?: boolean;
  /** When it was last seen over its link, in ms (shown when it is not online now). */
  lastSeen?: number;
  /** When it was paired. */
  since?: number;
  /** A computer's answer keys, each program's as four words (read-only), to compare with a "new key" card on another
   *  computer. */
  keys?: { program: "moss" | "code" | "host"; words: string }[];
}

/** How agents reach other environments (`computers.mode`), as the one settings list (`settings.list`) describes it:
 *  its title, its choices and its help come from the entry; the stored value is the choice in force. */
export interface SettingsAttachEntry {
  title: string;
  help?: string;
  value: string;
  choices: { value: string; title: string }[];
  /** What the caller may do with it (`yes` here; anything else draws it as said, not chosen). */
  change: string;
}

/** One computer's level (spec §9.1: levels are per computer). */
export interface SettingsComputerLevel {
  screenUnavailable?: "Offline" | "No display";
  computer: string;
  /** This device. */
  here?: boolean;
  level: string;
  legacy?: boolean;
  oldTitle?: string;
  /** Its level can't be changed from here now (it is off, or its MOSS is older): it is said, not offered. */
  fixed?: true;
  /** A change asked for, its card still waiting (one drawn on another device). */
  requested?: string;
}

export interface SettingsValues {
  phoneAlerts?: { id: string; title: string; help?: string; value: boolean }[];
  account: { name: string; main: string };
  appearance: { theme: "light" | "dark" | "system"; textSize: "small" | "default" | "large"; appIcon: "auto" | "1" | "2" | "3" | "4" | "5" | "6" };
  language: { id: string; name: string };
  notifications: { needsYou: boolean; agentDone: boolean; sounds: boolean };
  plugins: SettingsPlugin[];
  /** The installed themes (spec §5.5: a theme is a plugin). */
  themes: { id: string; name: string }[];
  theme: string;
  levels: SettingsComputerLevel[];
  /** MOSS's levels, from the most careful. */
  levelOptions: { id: string; label: string }[];
  devices: SettingsDevice[];
  botsRun?: string;
  /** The bots, for the Bots page: each opens in the bot editor. */
  bots?: { id: string; name: string }[];
}

/** A section a plugin adds (`settings.section`): its title, and what its page draws. */
export interface ExtraSection {
  id: string;
  title: string;
  render: () => ReactNode;
  /** Its icon in the list; none: the plugin mark. */
  icon?: ReactNode;
  /** The words of its settings, for the search box. */
  index?: string[];
  /** What is useful but not needed: behind the question mark beside the page's title. */
  help?: string;
}

/** A point that takes one filler at a time (spec §5.4 "One at a time"), as `point.active.list` gives it: Settings
 *  draws a picker for it, titled by its own title, when it has two or more fillers. */
export interface OneAtATimeView {
  point: string;
  title: string;
  fillers: { pluginId: string; entryId: string; name: string }[];
  active?: { pluginId: string; entryId: string };
  chosen?: { pluginId: string; entryId: string };
}

export interface SettingsModalProps {
  /** False until every section is known: the list is drawn then, so none that comes later moves the ones under it. Left out: it is known. */
  listed?: boolean;
  /** MOSS's optional menu bar tab comes immediately after Notifications. */
  waitingForMenu?: boolean;
  /** MOSS uses the shared window without the coding group. */
  app?: "moss" | "code";
  /** The settings list and its neighbours (door.ts); undefined while the host can't reach them. */
  door?: SettingsDoor;
  /** The settings list hasn't answered yet: the rows it brings keep their places meanwhile, so none of them moves a control under a press. */
  waiting?: boolean;
  /** The theme list determines the height of the rows above Text size. */
  waitingForThemes?: boolean;
  shard?: { value: ShardDesign; save: (design: ShardDesign) => Promise<void> };
  onEditShard?: () => void;
  /** The sealed cards this page's own changes raised (a device added, a level changed, a plugin removed), placed over the page's body: a person confirms what they started where they started it. */
  cards?: import("react").ReactNode;
  /** A change that didn't take, said at the top of the page (the control has gone back to what is real). */
  failure?: string;
  /** The controls whose change is being saved (each takes no second press until it is done), and those whose last
   *  change wasn't saved (each back on its stored value, with a line beside it saying so), by their path
   *  (`notifications.needsYou`, `plugins.<id>.enabled`). */
  saves?: { busy: ReadonlySet<string>; failed: ReadonlySet<string> };
  /** One of MOSS's own sections, or an added one's id. */
  section: SettingsSection | string;
  onSection: (section: SettingsSection | string) => void;
  /** A row to bring into view and mark: a device's id on Devices, a plugin's id on Plugins, a computer's name on
   *  Levels, a bot's id on Bots. Other sections have nothing to mark. */
  item?: string;
  onClose: () => void;
  values: SettingsValues;
  /** One door for every plain change: a dotted path into `values` (`appearance.theme`) and the new value. */
  onChange: (path: SettingsPath, value: unknown) => void;
  /** Opens the language chooser; none: no Language row. */
  onOpenLanguage?: () => void;
  /** Which of MOSS's own sections this app shows, in their order (an app that has no theme or plugin page leaves them out); none:
   *  all of them, Keys and sign-ins when `keys` is given. An added section with a section's id draws that section's page. */
  sections?: readonly SettingsSection[];
  /** Keys and sign-ins is listed from the first paint (its page reads until the rows arrive), so the list never moves under a press. */
  keysListed?: boolean;
  /** Keys and sign-ins: every one a plugin asks for, connected or not, undefined while they are read. */
  keys?: KeyRow[] | undefined;
  /** A key pasted for a row (the field is emptied as it is sent and never drawn back), a browser sign-in started, or a key removed
   *  or a sign-out asked (a sealed card first). Each answers a short line to show under the row, or nothing. */
  onKeySave?: (id: string, key: string) => Promise<string | undefined>;
  onKeySignIn?: (id: string) => Promise<string | undefined>;
  /** Where the host keeps keys out of the page (MOSS Code: MOSS's own key dialog, `ui.secret`): an `api-key` row's
   *  press opens that instead of a field here. */
  onKeyDialog?: (id: string) => Promise<string | undefined>;
  onKeyRemove?: (id: string) => Promise<string | undefined>;
  /** Account rows this app has no setting for (MOSS keeps no name of yours and names no main computer): left out. */
  hideRows?: readonly ("main" | "themePlugin" | "textSize" | "appIcon")[];
  /** Watch another computer's screen, from its row on Approval level (MOSS's side panel shows it); none: no button. */
  onWatchScreen?: (computer: string) => void;
  /** The core's call for the Windows sandbox row (`sandbox.state`, `sandbox.setup`); none: no row. */
  sandboxCall?: (method: string) => Promise<unknown>;
  /** The host's way to the engine for "Use moss in the terminal" (`cli.path.get` / `cli.path.set`); absent, the row is not drawn. */
  terminalCall?: (method: string, params: unknown) => Promise<unknown>;
  /** The host's way to `release.status`, for the version line; absent, the line is not drawn. */
  versionCall?: () => Promise<unknown>;
  /** Moves when a setting changed anywhere: a row that reads its own state reads it again. */
  changes?: number;
  /** Opens the setup guide again (Account's "Setup guide" row); none: no row. */
  onOpenSetup?: () => void;
  /** Opens this environment's settings file in the person's editor (Account's "Settings file" row); none: no row. */
  onOpenFile?: () => void;
  /** Opens an http or https address in the person's browser (the open-source software row's link). */
  onOpenLink?: (url: string) => void;
  /** The waifucave account's sign-in and sign-out, in the Account section; none: no row. */
  account?: AccountControls;
  /** The deletion lane: asks the engine to delete the account (shown when signed in) or to erase everything MOSS keeps
   *  here. Each ends on the engine's sealed card, which names what goes and what stays; none: no row. */
  onDeleteAccount?: () => void;
  onEraseEverything?: () => void;
  onOpenPluginManager?: () => void;
  /** A plugin's logs (spec §5.8). */
  onOpenPluginLogs?: (id: string) => void;
  /** Opens one plugin on the Plugins page (what it may do, its tools, settings and log). */
  onOpenPlugin?: (id: string) => void;
  /** Ask to change a computer's level: always a sealed card (spec §5.5). */
  onRequestLevel?: (computer: string, level: string) => void;
  /** Ask to remove a device: a sealed card too. */
  onRemoveDevice?: (id: string) => void;
  /** Ask to make a computer the main one: a sealed card too (§6.4). */
  onMakeMain?: (id: string) => void;
  /** This environment leaves the person's devices. */
  onLeave?: () => void;
  /** A device removed on this environment alone comes back. */
  onAddBack?: (id: string) => void;
  /** Pairing a device without an account (§8.1): the code this device shows with its expiry, then the step the engine's card is at. */
  pairing?: SettingsPairing;
  /** Which relay the links use (§8.3); undefined while it loads. */
  relay?: RelayChoice;
  /** How agents reach other environments (`computers.mode` from the one settings list); none: no row. */
  attach?: SettingsAttachEntry;
  toolType?: SettingsAttachEntry;
  onSetToolType?: (value: string) => void;
  /** The person's pick of how agents reach other environments, through the one settings list. */
  onSetAttach?: (value: string) => void;
  /** The person's own choice of relay, applied at once by the engine. */
  onSetRelay?: (choice: RelayChoice) => void;
  /** The core's call, for the Screen row (MOSS Screen's two macOS grants). Given by the entry; the row is drawn only where it is (the gallery's stand-alone page has no core to ask). */
  screenCall?: (method: string) => Promise<unknown>;
  /** The host's own pairing, drawn on Devices in place of this window's (MOSS: its conversation shows the same one). */
  pairSlot?: ReactNode;
  /** What the host adds at the end of Devices (MOSS: the screens it can watch). */
  devicesSlot?: ReactNode;
  /** Show a code here for another device to enter. */
  onPairBegin?: () => void;
  /** Enter the code another device shows. */
  onPairJoin?: (code: string) => void;
  onPairCancel?: () => void;
  /** Sections plugins add, after MOSS's own. */
  extraSections?: ExtraSection[];
  /** A plugin's log, shown on the Plugins page in place of the list. */
  logs?: { name: string; lines: string[]; onBack: () => void };
  /** Open a bot in the bot editor. */
  onEditBot?: (id: string) => void;
  /** Tools: what each plugin tool is set to, undefined while it loads; set one tool, several at once (or, with no tool, all the plugin lists now), or take back a card's saved rule for one bot, or with no bot for the coding sessions. */
  tools?: ToolsView;
  onSetTool?: (server: string, tool: string | readonly string[] | undefined, permission: ToolPermission) => void;
  /** Off, on demand or always on for one tool (or, with no tool, every tool the plugin lists now): what models are offered. */
  onSetAvailability?: (server: string, tool: string | undefined, availability: ToolAvailability) => void;
  onTakeBackRule?: (server: string, tool: string, bot: string | undefined) => void;
  /** The one-at-a-time points (on the Plugins page), and the user's pick of the active filler of one. */
  oneAtATime?: OneAtATimeView[];
  onPickActive?: (point: string, entry: { pluginId: string; entryId: string }) => void;
}

/** How MOSS's own agent does the same when asked in a chat, for each of the callbacks above (the shape is the protocol's `ChatReach`; this page imports no
 *  package of the engine's). The type asks for a line for every callback; packages/core/test/settings-list/chat-reach.test.ts checks that each way is there. */
export type PageReach = { readonly action: string } | { readonly setting: string } | { readonly tool: "Secrets" | "EditBot" } | { readonly hand: string } | { readonly not: string };
export const PAGE_CHAT: { readonly [K in Exclude<Extract<keyof SettingsModalProps, `on${Capitalize<string>}`>, "onChange">]: PageReach } = {
  onEditShard: { setting: "plugin:moss/shell.appearance.shard" },
  onSection: { not: "Moves between the pages." },
  onClose: { not: "Closes the page." },
  onOpenLanguage: { setting: "ui.language" },
  onKeySave: { tool: "Secrets" },
  onKeySignIn: { action: "plugin.auth.signIn" },
  onKeyDialog: { tool: "Secrets" },
  onKeyRemove: { setting: "key:*" },
  onWatchScreen: { not: "Watching a screen, not a setting." },
  onOpenSetup: { not: "Opens a page." },
  onOpenFile: { not: "Opens a file." },
  onOpenLink: { not: "Opens a page." },
  onDeleteAccount: { action: "account.delete" },
  onEraseEverything: { action: "home.erase" },
  onOpenPluginManager: { not: "Opens a page." },
  onOpenPluginLogs: { not: "Opens a page." },
  onOpenPlugin: { not: "Opens a page." },
  onRequestLevel: { setting: "computer.level" },
  onRemoveDevice: { action: "device.revoke" },
  onMakeMain: { action: "main.set" },
  onLeave: { action: "device.leave" },
  onAddBack: { action: "device.addBack" },
  onSetToolType: { setting: "coding.toolType" },
  onSetAttach: { setting: "computers.mode" },
  onSetRelay: { action: "device.relay.set" },
  onPairBegin: { action: "device.pair.begin" },
  onPairJoin: { hand: "pairJoin" },
  onPairCancel: { hand: "pairCancel" },
  onEditBot: { action: "bot.edit" },
  onSetTool: { action: "tool.setPermission" },
  onSetAvailability: { action: "tool.setAvailability" },
  onTakeBackRule: { action: "tool.takeBackRule" },
  onPickActive: { action: "point.active.set" },
};
/** The page's own values, by the path its controls write through `onChange`: the setting with the same value. A path without a line here is no path. */
export const PAGE_VALUES = {
  theme: "ui.theme",
  "appearance.theme": "ui.appearance",
  "appearance.textSize": "plugin:moss/settings.appearance.textSize",
  "appearance.appIcon": "window.appIcon",
  "notifications.needsYou": "plugin:moss/notifications.needsYou",
  "notifications.agentDone": "plugin:moss/notifications.agentDone",
  "notifications.sounds": "plugin:moss/notifications.sounds",
} as const;
/** What `onChange` takes: those, a plugin's switch, and a switch of the phone's alerts (entries of the settings list by their own ids). */
export type SettingsPath = keyof typeof PAGE_VALUES | `plugins.${string}.enabled` | `push.${string}`;

/** A pairing under way: the code (and the picture a phone scans) to enter on the other device and when it stops working, then the
 *  engine's own card, which draws the four words. The joiner displays the words while waiting. */
export interface SettingsPairing {
  /** The short code to type on the other device, when the engine has one. */
  code?: string;
  /** What the QR picture holds (and what can be typed or pasted when there is no short code). */
  qr?: string;
  /** When the code stops working, in ms; absent when not known. */
  expiresAt?: number;
  /** Another device is in: the add card is up (or on its way), and the words are on it. */
  checking?: boolean;
  /** Only on the joining device, for comparison with the host's card. */
  joining?: boolean;
  words?: string[];
  /** The name the other device gave itself, once it is known. */
  peerName?: string;
  /** While the code waits: a device tried to join and was turned away, in the engine's words (never the other device's own text). */
  note?: string;
  /** It ended without a device: why, in words. */
  ended?: string;
}

/** The relay the links use (§8.3, `device.relay.get`): n0's public relays, none, or a server of the person's own. */
export interface RelayChoice {
  mode: "n0" | "off" | "custom";
  url?: string;
}

export interface Language {
  id: string;
  /** Its name in itself. */
  native: string;
  /** Its name in the language the app shows now. */
  name: string;
}

export interface LanguageChooserProps {
  languages: Language[];
  current: string;
  onPick: (id: string) => void;
  onClose: () => void;
}
