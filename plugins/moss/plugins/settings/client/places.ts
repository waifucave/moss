// Where a person finds each setting in Settings, for both desktop apps, and why one is not there. Everything MOSS can change by
// itself (the engine's settings list, and the named actions of its tools) has an entry here: the pages draw the list's entries by
// this map, and packages/core/test/settings-list/places.test.ts fails on a setting or an action with none.
//
// A key is an entry's id with its variable part as `*` (`placeKey`). A plugin's own field needs no line of its own: it is on the
// Plugins page, under that plugin's Settings, unless its manifest names a page (`page`: the entry's section) or a line here says otherwise.

export type SettingsAppName = "moss" | "code";
/** `page`: the Settings page's id; `bot` is a bot's own panel, `app` a place in the window itself (the bot list, the session list). */
export type Place = { page: string } | { left: string };

const CODING = "Only coding sessions have it, and those live in MOSS Code.";
const BOTS = "Bots, their routines and the secrets they use are MOSS's.";
const LOOK = "Only MOSS Code's window takes themes and a text size.";
const AVATAR = "MOSS Code draws the avatar; its figures are picked by picture there.";

const at = (page: string): Place => ({ page });
const left = (why: string): Place => ({ left: why });
const both = (page: string): Record<SettingsAppName, Place> => ({ moss: at(page), code: at(page) });
const code = (page: string, why: string): Record<SettingsAppName, Place> => ({ moss: left(why), code: at(page) });
const moss = (page: string): Record<SettingsAppName, Place> => ({ moss: at(page), code: left(BOTS) });

export const PLACES: Readonly<Record<string, Record<SettingsAppName, Place>>> = {
  "telemetry.tools": both("telemetry"),
  "telemetry.failures": both("telemetry"),
  "telemetry.startup": both("telemetry"),
  "telemetry.speed": both("telemetry"),
  "telemetry.preview": both("telemetry"),
  "devices.main": both("devices"),
  "sandbox.bash": both("account"),
  "key:*": both("keys"),
  "model.default": both("models"),
  "model.titles": both("models"),
  "model.titles.effort": both("models"),
  "model.reviewer": both("models"),
  "model.reviewer.effort": both("models"),
  "model.reviewer.way": both("models"),
  "model.dream": both("models"),
  "model.dream.effort": both("models"),
  "model.cleaner": both("models"),
  "model.cleaner.effort": both("models"),
  "model.local": both("models"),
  "model.localFiles": both("models"),
  "model.offline": both("models"),
  "model.routinesOffline": moss("models"),
  "links.relay": both("devices"),
  "links.relayAddress": both("devices"),
  "screen.permissions": both("devices"),
  "computers.mode": both("devices"),
  "coding.toolType": code("coding.toolType", CODING),
  "coding.instructions": code("coding", CODING),
  "coding.memory": code("coding", CODING),
  "coding.transcript": code("coding", CODING),
  "coding.statusLabels": code("coding", CODING),
  "coding.branchPrefix": code("coding", CODING),
  "coding.notices": code("notifications", CODING),
  "ui.appearance": both("appearance"),
  "ui.timeZone": both("appearance"),
  "ui.deviceTimeZone": both("appearance"),
  "ui.theme": code("appearance", LOOK),
  "ui.newSessionKey": code("appearance", CODING),
  "ui.newSessionKeyTaken": code("appearance", CODING),
  "ui.codeTheme": code("appearance", LOOK),
  "ui.codeFont": code("appearance", LOOK),
  "ui.language": both("appearance"),
  "push.setup": both("notifications"),
  "push.enabled": both("notifications"),
  "push.message": both("notifications"),
  "push.agent-finished": both("notifications"),
  "push.attention": both("notifications"),
  "push.approvals": both("notifications"),
  "push.session.*": code("notifications", CODING),
  "push.bot.*": moss("notifications"),
  "tools:*": both("tools"),
  "computer.smallWindow": both("opensky"),
  "computer.attachedPointer": both("opensky"),
  "browser.proxy": both("opensky"),
  "browser.proxyAddress": both("opensky"),
  "opensky:*": both("opensky"),
  "talks.enabled": code("voice", "The wave stands in the box of a session, in MOSS Code."),
  "computer.level": both("levels"),
  "coding.startLevel": code("levels", CODING),
  "bots.agentsPerBot": both("levels"),
  "bots.helperLimit": both("levels"),
  "plugin:*": both("plugins"),
  "plugin:moss/settings.appearance.textSize": code("appearance", LOOK),
  "plugin:moss/shell.appearance.shard": code("appearance", "The shard is MOSS Code's; MOSS's bots have faces."),
  "plugin:moss/composer.nextMessages": code("models", CODING),
  "plugin:moss/notifications.needsYou": both("notifications"),
  "plugin:moss/notifications.agentDone": both("notifications"),
  "plugin:moss/notifications.sounds": both("notifications"),
  // MOSS Code's own Voice and Avatar pages are those plugins' (`settings.section`).
  "plugin:moss/voice.speakReplies": both("voice"),
  "plugin:moss/voice.listener": both("voice"),
  "plugin:moss/voice.language": both("voice"),
  "plugin:moss/character.figure": code("avatar", AVATAR),
  "plugin:moss/character.ownModels": code("avatar", AVATAR),
  "plugin:moss/character.onScreen": code("avatar", AVATAR),
  "plugin:moss/character.followBots": code("avatar", AVATAR),
  "plugin:moss/character.overFullScreen": code("avatar", AVATAR),
  "plugin:moss/character.inPictures": code("avatar", AVATAR),
  "bot:*.name": moss("bot"),
  "bot:*.model": moss("bot"),
  "bot:*.speed": moss("bot"),
  "bot:*.effort": moss("bot"),
  "bot:*.shape": moss("bot"),
  "bot:*.color": moss("bot"),
  "bot:*.eyes": moss("bot"),
  "bot:*.temper": moss("bot"),
  "bot:*.material": moss("bot"),
  "bot:*.toolType": moss("bot"),
  "bot:*.visualAnswers": moss("bot"),
  "bot:*.ownWork": moss("bot"),
  "bot:*.lan": moss("bot"),
  "bot:*.plugin:*": moss("bot"),
};

/** The named actions of MOSS's tools (packages/core/src/settings-list/bot-tools.ts, and `secret.*` of secrets-tool.ts). A list is
 *  where its rows are. */
export const ACTION_PLACES: Readonly<Record<string, Record<SettingsAppName, Place>>> = {
  "bot.records": moss("app"), "bot.create": moss("app"), "bot.edit": moss("bot"), "bot.remove": moss("bot"),
  "bot.order": moss("app"), "bot.setOrder": moss("app"), "bot.restore": moss("archived"), "bot.delete": moss("bot"),
  "session.delete": both("app"),
  "home.erase": both("account"), "account.signOut": both("account"),
  "routine.list": moss("app"), "routine.get": moss("app"), "routine.edit": moss("app"), "routine.remove": moss("app"),
  "plugin.field": both("plugins"), "plugin.list": both("plugins"), "plugin.setEnabled": both("plugins"), "plugin.remove": both("plugins"),
  "plugin.index.search": both("app"), "plugin.connector.list": both("app"), "plugin.install": both("app"),
  "plugin.auth.list": both("keys"), "plugin.auth.signIn": both("keys"), "plugin.auth.signOut": both("keys"),
  "device.list": both("devices"), "device.pair.begin": both("devices"), "device.rename": both("devices"), "device.revoke": both("devices"), "device.leave": both("devices"), "device.addBack": both("devices"), "main.set": both("devices"),
  "tool.permissions": both("tools"), "tool.setPermission": both("tools"), "tool.setAvailability": both("tools"), "tool.takeBackRule": both("tools"),
  "notify.mutes": both("plugins"), "notify.setMuted": both("plugins"),
  "reads.list": both("privacy"), "reads.deny": both("privacy"), "reads.remove": both("privacy"),
  "account.delete": both("account"), "cli.path.get": both("account"), "cli.path.set": both("account"),
  "routine.runNow": moss("app"),
  "coding.list": code("coding", CODING), "coding.get": code("coding", CODING), "coding.set": code("coding", CODING),
  "plugin.confirmAdult": both("app"), "plugin.update": both("app"), "plugin.pin": both("app"), "plugin.restart": both("app"),
  "plugin.index.list": both("app"), "plugin.index.add": both("app"), "plugin.index.remove": both("app"),
  "plugin.grant.list": both("app"), "plugin.grant.remove": both("app"),
  "plugin.dev.list": both("app"), "plugin.dev.renew": both("app"), "plugin.dev.remove": both("app"),
  "point.active.list": both("plugins"), "point.active.set": both("plugins"),
  "signins.renewHere": both("keys"),
  "device.relay.get": both("devices"), "device.relay.set": both("devices"),
  "secret.list": moss("keys"), "secret.request": moss("keys"), "secret.remove": moss("keys"),
};

/** The map's key for an entry's id: its own line, or its pattern. */
export function placeKey(id: string): string {
  if (Object.hasOwn(PLACES, id)) return id;
  const bot = /^bot:[^.]+\.(.+)$/.exec(id);
  if (bot !== null) return bot[1]!.startsWith("plugin:") ? "bot:*.plugin:*" : `bot:*.${bot[1]}`;
  for (const head of ["push.session.", "push.bot.", "key:", "tools:", "opensky:", "plugin:"]) if (id.startsWith(head)) return `${head}*`;
  return id;
}

/** The pages a bundled plugin's manifest may name for a setting of its own (the plugin SDK's `SETTING_PAGES`, which a test holds equal). */
export const NAMED_PAGES: readonly string[] = ["appearance", "models", "notifications"];
/** `section`: the entry's, for a plugin's field: one of those is where its manifest puts it. */
export const placeOf = (id: string, app: SettingsAppName, section?: string): Place | undefined => {
  const key = placeKey(id);
  return key === "plugin:*" && section !== undefined && NAMED_PAGES.includes(section) ? at(section) : PLACES[key]?.[app];
};
/** Whether this app shows the entry on that page. */
export const isOn = (id: string, app: SettingsAppName, page: string): boolean => {
  const p = placeOf(id, app);
  return p !== undefined && "page" in p && p.page === page;
};
