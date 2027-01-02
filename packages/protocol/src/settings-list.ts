// The one settings list (G1): a description, in each environment's engine, of every setting on the MOSS and MOSS Code
// Settings pages, plus plugin-declared and per-bot settings. It is not a store: a change goes to the handler that owns
// the value today (`ui.set`, `computer.setLevel`, `plugin.settings.set`, `models.setDefault`, `device.relay.set`,
// `tool.setPermission`, `bot.edit`, `plugin.auth.signIn`), and the list says what each holds now.
//
// * Read: each environment publishes its own list to the person's other environments on a signed record stream (prefix
//   `settings-list:`, one record per environment, its id the environment's device id, its value the ordered entries,
//   `SettingsRecordEntry`). An environment that is off keeps showing its last record, with `asOf`. One whose list is
//   too long for a record is asked for it while it can be reached, and its record is shown until the answer is in. The app, the
//   terminal and a paired phone read every environment's list from the engine they talk to (`settings.list`).
// * Change: `settings.set` is one live call to the environment that owns the setting. An environment that is off is
//   refused at once; one whose MOSS doesn't name the link feature `settings-1` gets the older-MOSS line. A change answers
//   with the new entry; everyone else hears `settings_changed`, then the stream. Two changes at once: the later one to
//   arrive wins.
// * Who: the engine works out each entry's `change` for the caller (the app or terminal on that environment, a paired
//   phone, another of the person's environments). A bot, a plugin or a layer is never a caller.
// * Text is the engine's, in English; a client with its own translation for an id may use it. Wire names keep
//   `computer` (the `computer` parameter, the `computers` area).
import { z } from "zod";
import { ownTimeZone } from "./own-day";
import { utf16 } from "./strings";
import { AnyPluginId, BotId, CardId, ComputerName, DeviceId, Timestamp } from "./common";
import { NOT_A_SETTING } from "./chat-reach";
import { coreEvent, defineEvent, defineMethod } from "./rpc";

/** The hello feature an engine that serves the list names (`protocol.hello`'s result `features`). */
export const SETTINGS_LIST_FEATURE = "settings.list";
/** The hello feature an engine names whose `settings.set` knows `secretOnly`. A phone that doesn't hear it sends no key for a setting: that MOSS is updated first. */
export const SETTINGS_SECRET_FEATURE = "settings.secret";
/** The link feature an engine names in its `peer.hello` when it takes `settings.set` and `settings.choices` over the link. */
export const LINK_FEATURE_SETTINGS = "settings-1";
/** The link feature an engine names when it serves `settings.icon` over the link: an older one shows no icon. */
export const LINK_FEATURE_SETTINGS_ICON = "settings-icon-1";
/** The link feature an engine names when a question about an app here is asked where the bot's conversation is (`access.*`,
 *  approvals/app-access-link.ts). With an older one on either end both keep the card they had. */
export const LINK_FEATURE_APP_ACCESS = "app-access-1";
/** The link feature an engine names when a card about a browser that can't be used, and the word that the person has stopped using an
 *  app, go where the conversation is too (`access.offer`, `access.word`). */
export const LINK_FEATURE_BROWSER_CHOICE = "browser-choice-1";
/** The link feature an engine names when a conversation that waits for another environment's screen to be unlocked shows and hears it where it is
 *  (`access.lock`). */
export const LINK_FEATURE_SCREEN_LOCK = "screen-lock-1";
/** The link feature an engine names when the card that asks to unlock another environment's screen shows where the conversation is (`access.unlock*`). */
export const LINK_FEATURE_SCREEN_UNLOCK = "screen-unlock-1";
/** The link feature an engine names when the card about a question of macOS on another environment shows where the bot's conversation is (`access.question*`). */
export const LINK_FEATURE_SYSTEM_QUESTION = "system-question-1";
/** The link feature an engine names when it hears from another environment which bots and sessions use that one (`screen.work.told`). */
export const LINK_FEATURE_SCREEN_WORK = "screen-work-1";
/** The section and the ids' prefix of the apps the person answered a card about (`opensky:<app id>`). */
export const APP_ACCESS_SECTION = "opensky";
export const APP_ACCESS_ID_PREFIX = "opensky:";
/** What one of those rows holds. */
export const APP_ACCESS_ANSWERS = ["always", "ask", "refuse"] as const;
export type AppAccessAnswer = (typeof APP_ACCESS_ANSWERS)[number];
/** The two rows that are no app: the person's own mouse and keyboard, and their own browser. */
export const APP_ACCESS_FOREGROUND = "foreground";
export const APP_ACCESS_OWN_BROWSER = "browser-extension";
/** What stands in such a card's row when it asks to unlock an environment's screen: no row of the list. A client that finds it on a card
 *  (`Card.accessRow`, after the prefix) reads `unlock.about` for the password's field. */
export const APP_ACCESS_UNLOCK = "unlock-screen";
/** The same on a card about a question of macOS that a bot needs answered (engine: approvals/question-card.ts). Its `reason` is the bot's own words and its
 *  `detail` macOS's. The buttons of macOS among its options have the ids `QUESTION_BUTTON_ID` matches: a client draws their labels as they are, in no
 *  other language, and none of them as the one to press. */
export const APP_ACCESS_QUESTION = "system-question";
export const QUESTION_BUTTON_ID = /^b[0-5]$/;
/** The record stream's prefix (sync/record-stream.ts): one record per environment, its id the device id. */
export const SETTINGS_LIST_STREAM_PREFIX = "settings-list:";

/** The kinds a client knows today. `kind` is an open string: a client skips an entry whose kind it doesn't know. */
export const SETTING_KINDS = ["toggle", "choice", "number", "text", "secret", "state"] as const;
export type SettingKind = (typeof SETTING_KINDS)[number];

/** Which Settings pages show an entry. */
export const SettingsApp = z.enum(["moss", "moss-code"]);
export type SettingsApp = z.infer<typeof SettingsApp>;

/** A setting's value: a toggle's boolean, a number, a choice's or a text's string, or null for none. Never a secret. */
export const SettingValue = z.union([z.boolean(), z.number().finite(), utf16(8192), z.null()]);
export type SettingValue = z.infer<typeof SettingValue>;

/** One of a choice's options. `confirm`: choosing it needs the person's one plain confirmation on the device where they
 *  pressed (`settings.set`'s `confirmed: true`), as Fully automatic does. */
export const SettingChoice = z.object({
  value: z.union([utf16(256, 1), z.number().finite(), z.boolean()]),
  title: utf16(200, 1),
  confirm: z.literal(true).optional(),
  /** A few words beside the title, such as a price; and a sentence about it, shown when asked for. */
  detail: utf16(200, 1).optional(),
  help: utf16(500, 1).optional(),
  /** Why it can't be chosen now ("add your key in Settings first"): `settings.set` refuses it with this. */
  off: utf16(300, 1).optional(),
  /** With `off`: all it waits for is the person's key for this plugin (`plugin.auth.signIn`), so what shows it can take the key there. */
  needsKey: AnyPluginId.optional(),
  /** What holds while nothing is chosen. */
  now: z.literal(true).optional(),
  /** A choice that is a model: its family, its maker, its own id (the same at every provider that serves it) and the provider's name. The list comes in the order it
   *  is shown in, by family and newest first; an older app shows it so without these. */
  family: z.object({ id: utf16(64, 1), name: utf16(100, 1) }).optional(),
  maker: utf16(100, 1).optional(),
  model: utf16(200, 1).optional(),
  providerName: utf16(128, 1).optional(),
});
export type SettingChoice = z.infer<typeof SettingChoice>;

/** Metadata is separate from the choices: an older app sees only the values it can set.
 *  A reset removes the override with the existing null write, never a provider id. */
export interface SettingChoiceList { choices: SettingChoice[]; more?: true; reset?: true }
export function settingChoiceList(said: unknown): SettingChoiceList {
  const result: SettingChoiceList = { choices: [] };
  if (!Array.isArray(said)) return result;
  // A full page can also have the two markers. A marker never displaces a choice.
  for (const item of said.slice(0, 258)) {
    if (item && typeof item === "object" && item.value === undefined) {
      if (item.more === true) result.more = true;
      if (item.reset === true) result.reset = true;
    } else if (result.choices.length < 256) {
      const choice = SettingChoice.safeParse(item);
      if (choice.success) result.choices.push(choice.data);
    }
  }
  return result;
}

/** Whose a setting is: this environment's own, the person's (the same on every environment), or one bot's. */
export const SettingBelongs = z.union([z.enum(["computer", "person"]), z.object({ bot: BotId })]);
export type SettingBelongs = z.infer<typeof SettingBelongs>;

/** What the caller may do: change it at once, after one confirmation (a choice marked `confirm`), only on its own
 *  environment (`hereLine` says where), or never from Settings. */
export const SettingChange = z.enum(["yes", "confirm", "here", "no"]);
export type SettingChange = z.infer<typeof SettingChange>;

/** The owning environment's rule for an entry, the same for every caller; the reading engine turns it into `change`.
 *  `open`: any of the person's places; `here`: only on its own environment; `level`: a choice marked `confirm` needs the
 *  person's confirmation, except from the terminal on that environment; `no`: shown only. An unknown rule reads as `no`. */
export const SETTING_RULES = ["open", "here", "level", "no"] as const;
export type SettingRule = (typeof SETTING_RULES)[number];

const entryFields = {
  /** `model.default`, `computer.level`, `ui.appearance`, `plugin:moss/voice.speakReplies`, `bot:<id>.model`, … */
  id: utf16(300, 1),
  /** The Settings section it sits in (`account`, `keys`, `models`, `devices`, `appearance`, `notifications`, `plugins`, `tools`,
   *  `levels`, or a plugin's own), in the pages' order. */
  section: utf16(128, 1),
  title: utf16(200, 1),
  help: utf16(1000).optional(),
  /** Full size of the environment’s local model, for confirmation before starting its download. */
  downloadBytes: z.number().int().positive().optional(),
  apps: z.array(SettingsApp).min(1).max(2),
  kind: utf16(32, 1),
  choices: z.array(SettingChoice).max(64).optional(),
  /** A list of choices kept out of the record (the models of every provider; a plugin's own field, `plugin:<id>.<key>`, whose
   *  choices the plugin names when asked): the client asks for it with `settings.choices`. `value` still names the chosen one. */
  choicesFrom: utf16(64, 1).optional(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  /** Never on a secret. */
  value: SettingValue.optional(),
  /** A secret's: whether one is stored. Its value is never in the list, a record or a reply. */
  set: z.boolean().optional(),
  belongs: SettingBelongs,
  /** With a `here` rule: "Do this on <Name>". */
  hereLine: utf16(300).optional(),
};

/** One entry as an environment publishes it in its record: the owner's rule, not yet the caller's `change`. */
export const SettingsRecordEntry = z.object({ ...entryFields, rule: utf16(32, 1) });
export type SettingsRecordEntry = z.infer<typeof SettingsRecordEntry>;

/** One entry as a client reads it: its `change` for this caller, and when its environment last published it. */
export const SettingsEntry = z.object({ ...entryFields, change: SettingChange, asOf: Timestamp });
export type SettingsEntry = z.infer<typeof SettingsEntry>;

/** The most entries of one environment's list in its record, and in the answer to a caller that doesn't ask for the whole list: what an app, a phone or
 *  an environment from before `whole` takes. */
export const SETTINGS_ENTRIES_MAX = 512;
/** The most in the answer to one that does (`settings.list`'s `whole`). */
export const SETTINGS_WHOLE_MAX = 10_000;

/** One environment's list, as `settings.list` gives it. `older`: its MOSS doesn't take changes from here (update it);
 *  `online: false`: it is off, its last record is shown and nothing on it can be changed. */
export const SettingsComputerList = z.object({
  computer: ComputerName,
  device: DeviceId,
  self: z.boolean(),
  online: z.boolean(),
  older: z.literal(true).optional(),
  /** When it last published its list; absent when no record of it has arrived yet. */
  asOf: Timestamp.optional(),
  entries: z.array(SettingsEntry).max(SETTINGS_WHOLE_MAX),
});
export type SettingsComputerList = z.infer<typeof SettingsComputerList>;

/** The long choice lists `choicesFrom` names, beside the plugins' own (`plugin:<id>.<key>`). */
export const SETTINGS_CHOICE_LISTS = ["models"] as const;

export const SettingsChangedEvent = coreEvent("settings_changed", { computer: ComputerName, ids: z.array(utf16(300, 1)).max(512) });

export const SecretPrompt = z.object({
  request: z.string().uuid(), bot: BotId, name: utf16(96, 1), purpose: utf16(500, 1), replacing: z.boolean(),
});
export type SecretPrompt = z.infer<typeof SecretPrompt>;
/** What a client draws on a card that asks to unlock an environment's screen, beside the card itself. */
export const UnlockAbout = z.object({
  computer: ComputerName,
  /** The card has a field for the password. */
  field: z.boolean(),
  /** That environment keeps one: "Always allow" (the option `always`) can go with the field left empty, every other yes needs it. */
  kept: z.literal(true).optional(),
  ask: z.string().regex(/^[0-9a-f]{24}$/),
  /** That environment's own X25519 key, base64url. */
  key: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export type UnlockAbout = z.infer<typeof UnlockAbout>;
export const SecretPromptsChanged = coreEvent("secret_prompts_changed", {});

export const SecretName = z.string().regex(/^[A-Za-z0-9._-]{1,96}$/);
/** One secret saved for the bots: never its value. */
export const SavedSecret = z.object({ name: SecretName, purpose: utf16(500), lastUsedHere: z.number().nullable() });
export type SavedSecret = z.infer<typeof SavedSecret>;
const SavedSecrets = z.object({ secrets: z.array(SavedSecret).max(10_000) });
const ReadRules = z.object({ rules: z.array(utf16(4096)).max(10_000) });

/** The settings MOSS's window keeps itself, as MOSS's settings tools list them beside the engine's. */
export const WindowSettingId = z.enum(["window.menuBar", "window.menuBarShortcut", "window.appIcon"]);
export type WindowSettingId = z.infer<typeof WindowSettingId>;
export const WindowSetting = z.object({
  id: WindowSettingId, title: utf16(200, 1), kind: z.enum(["toggle", "choice"]), value: z.union([z.boolean(), utf16(200)]),
  choices: z.array(z.object({ value: utf16(200), title: utf16(200, 1) })).max(64).optional(),
});
export type WindowSetting = z.infer<typeof WindowSetting>;

/** The most of a settings file that is read or changed on a phone. */
export const SETTINGS_FILE_MAX = 262_144;
/** What stands in a settings file on a phone for a value that stays on its environment. Left as it is, the value is kept. */
export const SETTINGS_FILE_HIDDEN = "••••••";

export const SETTINGS_LIST_METHODS = {
  secretPending: defineMethod({
    name: "secret.pending", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: "reads",
    params: z.object({}), result: z.object({ prompts: z.array(SecretPrompt) }),
    doc: "Pending private entry cards in conversations. Contains names and purposes only.",
  }),
  secretSubmit: defineMethod({
    name: "secret.submit", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.answer,
    params: z.strictObject({ request: z.string().uuid(), value: utf16(8192, 1).nullable() }),
    result: z.object({ saved: z.boolean() }),
    doc: "Send directly from an entry card to the environment credential store, or null to cancel. Never replay or queue.",
  }),
  unlockAbout: defineMethod({
    name: "unlock.about", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: "reads",
    params: z.object({ card: CardId }),
    result: z.object({ card: UnlockAbout.nullable() }),
    doc: "What a card that asks to unlock an environment's screen needs to be drawn: whether it has a field for the password, whether the always option can go without one, and the key one is sealed to. Null once the card is over.",
  }),
  unlockEnter: defineMethod({
    name: "unlock.enter", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.answer,
    params: z.strictObject({ card: CardId, password: utf16(1024, 1).optional(), sealed: z.string().regex(/^[A-Za-z0-9_-]{60,8192}$/).optional(), keep: z.boolean() }),
    result: z.object({ ok: z.boolean(), say: utf16(300).optional() }),
    doc: "The password typed on that card, before it is answered: checked by the environment it opens, which keeps it only once the answer is the always option. `keep` is for an engine from before that answer: a client sends false. A phone sends it `sealed` to that environment (HPKE to `key`, info `moss unlock v1`, the card's `ask` as its associated data). Never replay, queue or log.",
  }),
  secretSaved: defineMethod({
    name: "secret.saved", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: "reads",
    params: z.object({}), result: SavedSecrets,
    doc: "The secrets saved for the bots, for Settings: names, purposes and last use here. Never a value.",
  }),
  secretSave: defineMethod({
    name: "secret.save", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: { tool: "Secrets" },
    params: z.strictObject({ name: SecretName, purpose: utf16(500, 1), value: utf16(8192, 1) }), result: SavedSecrets,
    doc: "The person adds or replaces a saved secret in Settings. The value goes to the credential store and never comes back.",
  }),
  secretRemove: defineMethod({
    name: "secret.remove", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: { tool: "Secrets" },
    params: z.strictObject({ name: SecretName }), result: SavedSecrets,
    doc: "The person removes a saved secret in Settings.",
  }),
  readsList: defineMethod({
    name: "reads.list", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: "reads",
    params: z.object({}), result: ReadRules,
    doc: "The files bots and agents may not read, as the person's own `Read(...)` rules on this environment.",
  }),
  readsDeny: defineMethod({
    name: "reads.deny", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: { action: "reads.deny" },
    params: z.strictObject({ rule: utf16(2048, 1) }), result: ReadRules,
    doc: "Adds a place to that list: a folder or file by its path (`~/Private`), a pattern, or a `Read(...)` rule as written.",
  }),
  readsRemove: defineMethod({
    name: "reads.remove", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: { action: "reads.remove" },
    params: z.strictObject({ rule: utf16(4096, 1) }), result: ReadRules,
    doc: "Takes one rule off that list, by its exact text.",
  }),
  appSetupStep: defineMethod({
    name: "app.setupStep", owner: "J", roles: ["app"], direction: "from-daemon",
    params: z.object({ bot: BotId, provider: utf16(256, 1).optional(), index: z.number().int().min(0).max(31).optional() }),
    result: z.object({ ok: z.boolean(), state: utf16(128).optional() }),
    doc: "Show pairing in the bot conversation or start a provider sign-in in MOSS. Only status comes back.",
  }),
  appWindowSettings: defineMethod({
    name: "app.windowSettings", owner: "J", roles: ["app"], direction: "from-daemon",
    params: z.strictObject({ set: z.strictObject({ id: WindowSettingId, value: z.union([z.boolean(), utf16(200)]) }).optional() }),
    result: z.object({ settings: z.array(WindowSetting).max(16) }),
    doc: "MOSS's own window's settings (its bot in the menu bar and the shortcut, the app's icon), which the app keeps itself: read, or one of them set when MOSS's settings tools were asked to.",
  }),
  settingsList: defineMethod({
    name: "settings.list", owner: "J", roles: ["app", "cli", "remote"], userOnly: true,
    chat: "reads",
    /** `look`: a page of settings is open and shows them. Only then is an environment asked for what its record doesn't hold. `whole`: the caller takes
     *  more than `SETTINGS_ENTRIES_MAX` entries of an environment; one that doesn't say so gets that many, with the line that some are missing. */
    params: z.object({ computer: ComputerName.optional(), look: z.literal(true).optional(), whole: z.literal(true).optional() }),
    result: z.object({ computers: z.array(SettingsComputerList).max(64) }),
    doc: "Every environment's settings (or one's), each from its own last record (one too long for a record: with `look`, from that environment itself, while it can be reached), with each entry's `change` for this caller and when it was published. At most 512 entries of each, the line `settings.partial` among them where there are more; with `whole`, all of them. A client reads it again after `settings_changed`.",
  }),
  settingsChoices: defineMethod({
    name: "settings.choices", owner: "J", roles: ["app", "cli", "remote"], userOnly: true,
    chat: "reads",
    params: z.object({ computer: ComputerName, list: utf16(64, 1) }),
    /** `more`: the list isn't complete, and `settings.set` takes a value that isn't on it too. */
    result: z.object({ choices: z.array(SettingChoice).max(10_000), more: z.literal(true).optional(), reset: z.literal(true).optional() }),
    doc: "A long choice list an entry names (`choicesFrom`), from the environment that owns the entry: refused at once when it is off. `more` says that it isn't all there is: a value of one's own may be set too. `reset` offers the default through a null write.",
  }),
  settingsIcon: defineMethod({
    name: "settings.icon", owner: "J", roles: ["app", "cli", "remote"], userOnly: true,
    chat: "reads",
    params: z.object({ computer: ComputerName, id: utf16(300, 1) }),
    /** A small PNG, base64; null when the system gives none (or that environment is off or its MOSS is older). */
    result: z.object({ png: utf16(65_536, 1).regex(/^[A-Za-z0-9+/]+={0,2}$/).nullable() }),
    doc: "The icon of the app an `opensky:<app id>` entry is about, from the environment that owns the entry. Kept out of the list and out of the cards; a client keeps what it read.",
  }),
  uiKeyTaken: defineMethod({
    name: "ui.keyTaken", owner: "J", roles: ["app"], userOnly: true, chat: NOT_A_SETTING.noControl,
    params: z.strictObject({ taken: z.boolean() }), result: z.object({ ok: z.literal(true) }),
    doc: "MOSS Code, or its host, says whether another program on this environment has the key for a new session, so that Settings can.",
  }),
  settingsOpenFile: defineMethod({
    name: "settings.openFile", owner: "J", roles: ["app"], userOnly: true, windowOnly: true, chat: NOT_A_SETTING.opens,
    params: z.strictObject({}), result: z.object({ ok: z.literal(true) }),
    doc: "Opens this environment's settings file in the person's usual editor. A change they save there counts at once.",
  }),
  settingsFile: defineMethod({
    name: "settings.file", owner: "J", roles: ["remote"], userOnly: true, chat: "reads",
    params: z.strictObject({ computer: ComputerName }),
    /** `hidden`: how many values stay out of it (a key somebody typed into the file); each stands in `text` as `SETTINGS_FILE_HIDDEN`. */
    result: z.object({ text: utf16(SETTINGS_FILE_MAX), size: z.number().int().nonnegative(), modified: z.number().int().nonnegative(), hidden: z.number().int().nonnegative() }),
    doc: "An environment's settings file, for the person to read and change on a paired phone. What reads as a key is never sent.",
  }),
  settingsSaveFile: defineMethod({
    name: "settings.saveFile", owner: "J", roles: ["remote"], userOnly: true,
    chat: { not: "The person's own edit of the file; each setting in it has its own row." },
    params: z.strictObject({
      computer: ComputerName, text: utf16(SETTINGS_FILE_MAX),
      /** The file as `settings.file` gave it when it was opened. Left out: what is there now is replaced (the person was told that it changed, and chose so). */
      was: z.strictObject({ size: z.number().int().nonnegative(), modified: z.number().int().nonnegative() }).optional(),
    }),
    /** `changed`: it isn't as it was opened any more; `invalid`: MOSS can't read it as settings (`say`: where). Nothing was written then. */
    result: z.union([
      z.object({ saved: z.literal(true), size: z.number().int().nonnegative(), modified: z.number().int().nonnegative() }),
      z.object({ saved: z.literal(false), why: z.enum(["changed", "invalid"]), say: utf16(300).optional() }),
    ]),
    doc: "Writes an environment's settings file as the person changed it on a paired phone, whole. It counts at once. A file MOSS couldn't read, or one that changed since it was opened, is not written.",
  }),
  settingsSet: defineMethod({
    name: "settings.set", owner: "J", roles: ["app", "cli", "remote"], userOnly: true,
    chat: { setting: "*" },
    params: z.object({
      computer: ComputerName,
      id: utf16(300, 1),
      /** A secret's key goes once to that environment's secret store and never comes back; null removes it. */
      value: SettingValue,
      /** The person confirmed a choice marked `confirm` on the device where they pressed. */
      confirmed: z.boolean().optional(),
      /** MOSS's own settings tools make it, with what the person said on their card: a level that was changed meanwhile is not raised. */
      byBot: z.literal(true).optional(),
      /** The value was typed as a secret: it goes into a secret's field and nowhere else. */
      secretOnly: z.literal(true).optional(),
    }),
    result: z.object({ applied: z.literal(true), entry: SettingsEntry }),
    doc: "Changes one setting on the environment that owns it, through the handler that owns the value. Refused at once when that environment is off or its MOSS is older, for an entry this caller may not change, and for a choice marked `confirm` without `confirmed: true` (but from the terminal on that environment).",
  }),
} as const;

export const SETTINGS_LIST_EVENTS = {
  secretPromptsChanged: defineEvent({
    type: "secret_prompts_changed", owner: "J", roles: ["app", "remote"], schema: SecretPromptsChanged,
    fixture: { type: "secret_prompts_changed", ts: 1781270000000 },
    doc: "Read secret.pending again. No card content is in the event.",
  }),
  settingsChanged: defineEvent({
    type: "settings_changed", owner: "J", roles: ["app", "cli", "remote"], schema: SettingsChangedEvent,
    fixture: { type: "settings_changed", ts: 1781270000000, computer: "Studio", ids: ["computer.level"] },
    doc: "Settings of one environment changed (a change made here, or its new record arrived): a client reads `settings.list` again.",
  }),
} as const;

/** Only a press can make this device the person's clock. Coalesce bursts of typing. */
export function deviceZoneReporter(zone = ownTimeZone, now = Date.now) {
  type Client = { request<T>(method: string, params: unknown): Promise<T> };
  let last: { client: Client; zone: string; at: number } | undefined;
  return async (client: Client | undefined, event: "input" | "focus" | "connected"): Promise<void> => {
    if (!client || event !== "input") return;
    const at = now();
    if (client === last?.client && at >= last.at && at - last.at < 5_000) return;
    const here = zone();
    const turn = last = { client, zone: here, at };
    try {
      const result = await client.request<{ computers: SettingsComputerList[] }>("settings.list", {});
      const self = result.computers.find(c => c.self);
      const entry = self?.entries.find(e => e.id === "ui.deviceTimeZone");
      if (turn === last && self && entry && entry.value !== here) {
        await client.request("settings.set", { computer: self.computer, id: entry.id, value: here });
      }
    } catch { if (turn === last) last = undefined; }
  };
}
