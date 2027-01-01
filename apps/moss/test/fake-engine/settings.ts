// The fake engine's settings list: the entries the real one gives MOSS (packages/core/src/settings-list/entries.ts), here and on
// one other environment, with the lists beside it (the read rules, the saved secrets, the muted plugins). A change is kept.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cantSaveText, noRoomText, NOT_BY_PROXY_TEXT } from "../../../../packages/core/src/local-model/files";
import { LOCAL_MODEL_LIMIT, MOSS_LOCAL_MODEL } from "../../../../packages/core/src/local-model/model";
import { BATTERY_TEXT } from "../../../../packages/core/src/local-model/moment";
import { JOB_MODELS, localFilesChoices, REVIEW_WAY_HELP, REVIEW_WAY_TITLE, REVIEW_WAYS } from "../../../../packages/core/src/settings-list/entries";
import type { LocalFiles } from "../../src/main/render-marker";
type Value = string | number | boolean | null;
export interface FakeEntry {
  id: string; section: string; title: string; help?: string; apps: string[]; kind: string; choices?: { value: Value; title: string; confirm?: true }[]; choicesFrom?: string;
  min?: number; max?: number; value?: Value; set?: boolean; belongs: "computer" | "person" | { bot: string }; change: string;
}

const BOTH = ["moss", "moss-code"];
const CODE = ["moss-code"];
const MOSS = ["moss"];
const toggle = (id: string, section: string, title: string, value: boolean, more: Partial<FakeEntry> = {}): FakeEntry => ({ id, section, title, apps: BOTH, kind: "toggle", value, belongs: "computer", change: "yes", ...more });
const LEVELS = [["ask-risky", "Ask if risky"], ["automatic", "Fully automatic"]] as const;

const APP = [["always", "Always allow"], ["ask", "Ask"], ["refuse", "Refuse"]];
const app = (id: string, title: string, value: string): FakeEntry => ({ id: `opensky:${id}`, section: "opensky", title, apps: BOTH, kind: "choice", choices: APP.map(([v, t]) => ({ value: v!, title: t! })), value, belongs: "computer", change: "yes" });
/** Two made-up apps' icons, as `settings.icon` gives them. */
export const FAKE_APP_ICONS: Readonly<Record<string, string>> = {
  "opensky:com.example.notebook": "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAChklEQVR42u2bS27bMBCGcwMdRUfQtYouqiNo0zpteoqmtdOulPiV7nKIIIkjSqbfcrKZzgDKJqjBoUWLEsEBvqU5///BsJRAOjvz48ePH415fd2HSIykiETAMrLKQpnCUxaPqkXQcihjZLJ4gCQdKP4eyhzUKv/ysg+QOwQ6CmUPjixfYvkSDyih41CH4BgBiQPl30i0yu/3ZYSAY0Q6AlIHBaTM8rsQAUdR3yeU5S5GwFFijoDUYQEpR4B0WIBUCtjttuAyRgVMb//Ch4+frEIZrAmwXf4NowK22y1wOf/63Xp5yqCTmSFgA1yKIofp9BYGV3+sQLspg05mowK6iFLAZrMBl/EC1ALW4DJKAev1GrhM8EfI9lWAMuhkNiqgLfcB1gT0WnAfQBkMC1gBFyEyGE+m0B/8tgLtpgw6mZUCVqsVuIwX4AUoZrlcgssYFTAaTxr7taddrRPQ9CWvEQGLxRK49M4vmrve4y6dbIdgCFgAl9lsBqPRBH71r04K7aBdOtkOYVRAF1EKkHIBLuMFqAVIcBmlgPlcApfhcGz9r0HKoJPZqIC2/D/AmoAvDd4HHIIyGBVQFHPg8vj4BDf4Fbz8ObAC7aYMOpmNCugiXoBq8nwOLsMQUEgEHEVyBKTcA69vRrV/xemMBgWoH5ERoogR4GDqUsbdZ4CYIyDkHvi59612eTqjQQG8x+mFyFMEVNzfP0B6PYQfl/2joM/SGZxdBuA9KFkJiLIsB5egTlrPC+OHEocE6D0sXQkIkDsHylOH494ZyDKBEgQeIKCjUPZ6b408P4sASRDoGJS5Xvl3IiIk7UBxymjupan/iAiRuFokW1BYVlko0+lem/Pjx4+T8w92NWCPwmvNdwAAAABJRU5ErkJggg==",
  "opensky:com.example.reminders": "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABPklEQVR42u3bTQrCMBCGYW/Qo+QI3XqrHKFHCrhUShfiObIRBBFiAnFTVCb9wWZ8B76lmHnoJFm0ux1FUVRB3fq9ibExLsbHhB/H57WkNZk1G2/zH4WNJ62xXbLxJqaroPFx0pqbJZofKmz+lWEygoLm5yFU+th/HIcpG15QlrYEwCkEcCXnfFAaIwGwigHsvz7+8jHYyPV2tWuzBCBoDgAAAPC9Hvdr0BwAAAAAAAAAAAAAAOYCXM6n0B8Pm0haCwCMAAAAAAAAAABwDwCAEQAAAAAAAACAGQBe8T3ASwCcYgAnAbCKR8BKAIxiANnr9NIxqCyyFyUzQKsQoOwbgviDTlHzZS9LZ4AmZlDQfOph2jcDChCmNz9CqHEcutnNv9kYazgdXPGGVwhh8mXJSa/NK8fntVjxOU9RFJXrCSZtyd8BDeLzAAAAAElFTkSuQmCC",
};

function own(name: string, level: string): FakeEntry[] {
  return [
    { id: "links.relay", section: "devices", title: "Relay", help: "When two of your devices can't connect directly, a relay carries their traffic, end-to-end encrypted.", apps: BOTH, kind: "choice", choices: [{ value: "n0", title: "n0's public relays" }, { value: "off", title: "No relay" }], value: "n0", belongs: "computer", change: "yes" },
    { id: "ui.appearance", section: "appearance", title: "Light or dark", apps: BOTH, kind: "choice", choices: [{ value: "light", title: "Light" }, { value: "dark", title: "Dark" }, { value: "system", title: "System" }], value: "system", belongs: "computer", change: "yes" },
    toggle("push.enabled", "notifications", "Phone notifications", true),
    toggle("push.message", "notifications", "Messages from bots and agents on your phone", true),
    toggle("push.agent-finished", "notifications", "Agent finishes on your phone", false),
    toggle("push.attention", "notifications", "Questions and approvals on your phone", true),
    { id: "computer.level", section: "levels", title: `${name}'s level`, apps: BOTH, kind: "choice", choices: LEVELS.map(([value, title]) => ({ value, title, ...(value === "automatic" ? { confirm: true as const } : {}) })), value: level, belongs: "computer", change: "confirm" },
  ];
}

/** The one line of the local model's download, in the engine's own words. */
function localFilesRow(at: LocalFiles): FakeEntry {
  const total = MOSS_LOCAL_MODEL.weights.bytes + MOSS_LOCAL_MODEL.vision.bytes, bytes = Math.ceil(total * 0.42);
  const { value, choices } = localFilesChoices(at === "waiting" ? { at, bytes: 0, total } : at === "battery" ? { at: "waiting", bytes, total, why: BATTERY_TEXT }
    : at === "off" ? { at: "waiting", bytes, total } : at === "folder" ? { at: "stopped", bytes, total, why: cantSaveText("/Users/sam/.moss/run/local-model/lfm3") } : at === "proxy" ? { at: "waiting", bytes: 0, total, why: NOT_BY_PROXY_TEXT }
    : at === "tight" ? { at: "here", total, tight: true } : at === "beside" ? { at: "coming", bytes, total, beside: true }
    : at === "no-room" ? { at: "stopped", bytes: 0, total, why: noRoomText(1.2 * 1024 ** 3) } : at === "coming" || at === "paused" ? { at, bytes, total } : { at, total }, at === "off");
  return { id: "model.localFiles", section: "models", title: "Local model download", help: "MOSS downloads the local model once, by itself, from its own releases on GitHub, and both apps use the one copy. Its first download needs 3 GB of free space.", apps: BOTH, kind: "choice", choices, value, belongs: "computer", change: "yes" };
}

export class FakeSettings {
  readonly here: FakeEntry[];
  readonly laptop: FakeEntry[] = own("Laptop", "ask-risky").map(e => e.id === "computer.level"
    ? { ...e, help: "The previous level is no longer available for bots. They now use Ask if risky." } : e);
  rules = ["Read(~/Private/**)", "Read(~/Documents/taxes.pdf)"];
  secrets = [{ name: "calendar", purpose: "Read the calendar", lastUsedHere: 1_780_000_000_000 as number | null }];
  muted: string[] = [];

  /** `model`: the default one; `mode`: how agents reach other environments, which its caller keeps. */
  constructor(private readonly o: { bots(): { id: string; name: string }[]; mode(): string; model: string; tools(): { pluginId: string; name: string; server: string; tools: { permission: string }[] }[] }) {
    this.here = [
      { id: "model.default", section: "models", title: "Default model", help: "What a bot or a session with no model of its own runs on.", apps: BOTH, kind: "choice", choicesFrom: "models", value: o.model, belongs: "person", change: "yes" },
      ...JOB_MODELS.flatMap(([id, role, title, effort]): FakeEntry[] => [
        { id, section: "models", title, apps: BOTH, kind: "choice", choicesFrom: id, value: role === "reviewer.model" ? o.model : "auto", belongs: "person", change: "yes" },
        { id: id + ".effort", section: "models", title: effort, apps: BOTH, kind: "choice", choices: [{ value: "default", title: "Default effort" }, { value: "low", title: "low" }, { value: "high", title: "high" }], value: "default", belongs: "person", change: "yes" },
      ]),
      { id: "model.reviewer.way", section: "models", title: REVIEW_WAY_TITLE, help: REVIEW_WAY_HELP, apps: BOTH, kind: "choice", choices: REVIEW_WAYS, value: "decisions", belongs: "computer", change: "yes" },
      { id: "ui.timeZone", section: "appearance", title: "Routine time zone", apps: BOTH, kind: "choice", choicesFrom: "timeZones", value: "auto", belongs: "person", change: "yes" },
      { id: "ui.deviceTimeZone", section: "appearance", title: "Last device time zone", apps: BOTH, kind: "state", value: Intl.DateTimeFormat().resolvedOptions().timeZone, belongs: "person", change: "no" },
      toggle("model.local", "models", "Local model", true, { help: `${MOSS_LOCAL_MODEL.displayName} runs on this environment. It answers when no provider is set up, and with no internet as you choose below. It is small: good for questions, notes and files, not for big jobs. What you write to it stays here. ${LOCAL_MODEL_LIMIT}` }),
      localFilesRow("coming"),
      { id: "model.offline", section: "models", title: "When there is no internet", help: "Ask shows one card for all your chats. Never keeps your messages and sends them when the connection is back.", apps: BOTH, kind: "choice", choices: [{ value: "ask", title: "Ask" }, { value: "always", title: "Always use the local model" }, { value: "never", title: "Never" }], value: "ask", belongs: "computer", change: "yes" },
      { id: "model.routinesOffline", section: "models", title: "Routines with no internet", help: "A skipped run isn't made up for. The bot hears of it once the internet is back and decides what still matters.", apps: MOSS, kind: "choice", choices: [{ value: "skip", title: "Skip" }, { value: "local", title: "Run on the local model" }], value: "skip", belongs: "computer", change: "yes" },
      ...own("Studio", "ask-risky"),
      { id: "bots.agentsPerBot", section: "levels", title: "Agents at once", help: "How many agents one of your bots may have working at once, and start in one turn or one routine.", apps: MOSS, kind: "number", min: 1, max: 20, value: 6, belongs: "computer", change: "yes" },
      toggle("telemetry.tools", "telemetry", "Tools", false, { change: "no", help: "Calls and failures by built-in tool. Plugins and connectors count as other." }),
      toggle("telemetry.failures", "telemetry", "Failure reports", false, { change: "no", help: "Failure code, place in MOSS, MOSS version and system, with a count." }),
      toggle("telemetry.startup", "telemetry", "Startup time", false, { change: "no", help: "How often the engine starts in each time range." }),
      toggle("telemetry.speed", "telemetry", "How fast models answer", false, { change: "no", help: "Provider, model, and ranges for tokens a second and the wait for the first word, with a count. Your own servers and models MOSS doesn't list count as other." }),
      { id: "telemetry.preview", section: "telemetry", title: "Show what would be sent", apps: BOTH, kind: "state", choicesFrom: "telemetry.preview", value: "Reporting is unavailable. Nothing is sent.", change: "no", belongs: "computer" },
      toggle("computer.smallWindow", "opensky", "Small window while an agent uses your screen", true, { help: "The window with its conversation goes small in a corner, above the others, so you can follow the work and stop it. It is back at its size when the agent is done." }),
      toggle("computer.attachedPointer", "opensky", "Show a pointer in attached apps", true),
      { id: "browser.proxy", section: "opensky", title: "Proxy for MOSS's browser", help: "How the pages of the built-in browser reach the internet. Pages that are open take a change at once. Your local network is always reached directly.", apps: BOTH, kind: "choice", choices: [{ value: "off", title: "No proxy" }, { value: "system", title: "This system's proxy" }, { value: "explicit", title: "Your own address" }], value: "explicit", belongs: "computer", change: "yes" },
      { id: "browser.proxyAddress", section: "opensky", title: "Your proxy's address", help: "Like http://192.168.1.5:3128 or socks5://proxy.example:1080. Saving an address turns it on. Empty: none.", apps: BOTH, kind: "text", value: "http://192.168.1.5:3128", belongs: "computer", change: "yes" },
      app("foreground", "Your mouse and keyboard", "ask"), app("browser-extension", "Your own browser", "ask"),
      app("com.example.notebook", "Notebook", "always"), app("com.example.reminders", "Reminders", "ask"), app("com.example.shell", "Shell", "refuse"),
      { id: "coding.toolType", section: "devices", title: "Tool type", apps: CODE, kind: "choice", choices: [{ value: "normal", title: "Normal tools" }, { value: "script", title: "Script tool" }], value: "normal", belongs: "person", change: "yes" },
      toggle("push.session.s_1", "notifications", "Phone alerts for Changelog", true, { apps: CODE }),
      toggle("plugin:moss/pill.keepOnScreen", "appearance", "Keep the message pill on the screen", false, { belongs: "person", help: "Off, it comes when you call it: with a four-finger tap on a Mac's trackpad, or with Dispatch Pill in the menu bar or tray." }),
      toggle("plugin:moss/voice.speakReplies", "plugin:moss/voice", "Speak replies", true, { apps: CODE, belongs: "person", help: "Your bots say their replies aloud with their voices." }),
      { id: "plugin:moss/voice.listener", section: "plugin:moss/voice", title: "Writes down what you say", apps: BOTH, kind: "choice", choicesFrom: "plugin:moss/voice.listener", value: "moss/fish-audio#fish-audio", belongs: "person", change: "yes" },
      { id: "plugin:moss/voice.language", section: "plugin:moss/voice", title: "The language you speak", help: "What is written down when you dictate or talk.", apps: BOTH, kind: "choice", choicesFrom: "plugin:moss/voice.language", value: "", belongs: "person", change: "yes" },
      { id: "plugin:moss/web.blockedDomains", section: "plugin:moss/web", title: "Blocked domains", help: "Sites your bots never open, with commas between them.", apps: CODE, kind: "text", value: "example.test", belongs: "person", change: "yes" },
      { id: "plugin:moss/web.maxVideoMB", section: "plugin:moss/web", title: "Largest video (MB)", help: "0 for no limit.", apps: CODE, kind: "number", min: 0, max: 100_000, value: 0, belongs: "person", change: "yes" },
    ];
  }

  list(device: string, now: number): unknown {
    const mode: FakeEntry = { id: "computers.mode", section: "devices", title: "How agents reach your other environments", help: "Attached: an agent works on one environment at a time and moves when it attaches to another. By folder (Beta 1): each command runs on the environment whose folder it names.", apps: BOTH, kind: "choice", choices: [{ value: "attached", title: "Attached" }, { value: "by-folder", title: "By folder (Beta 1)" }], value: this.o.mode(), belongs: "person", change: "yes" };
    const perBot = this.o.bots().map((b) => this.here.find((e) => e.id === `push.bot.${b.id}`) ?? toggle(`push.bot.${b.id}`, "notifications", `Phone alerts for ${b.name}`, true, { apps: MOSS, belongs: { bot: b.id } }));
    const lan = this.o.bots().map((b) => this.here.find((e) => e.id === `bot:${b.id}.lan`) ?? toggle(`bot:${b.id}.lan`, `bot:${b.id}`, `${b.name}: local network`, false, { apps: MOSS, belongs: { bot: b.id } }));
    const tools = this.o.tools().map((p): FakeEntry => ({ id: `tools:${p.pluginId}`, section: "tools", title: p.name, apps: CODE, kind: "choice", choices: [{ value: "allow", title: "Always allow" }, { value: "ask", title: "Ask" }, { value: "deny", title: "Always block" }], value: p.tools.every((t) => t.permission === p.tools[0]!.permission) ? p.tools[0]!.permission : null, belongs: "person", change: "yes" }));
    return { computers: [
      { computer: "Studio", device, self: true, online: true, asOf: now, entries: [...this.here.filter((e) => !e.id.startsWith("push.bot.") && !/^bot:.*\.lan$/.test(e.id)), mode, ...perBot, ...lan, ...tools] },
      { computer: "Laptop", device: "devlaptop0000000001", self: false, online: true, asOf: now, entries: this.laptop },
    ] };
  }

  /** Where the local model's files stand from now on. */
  localFiles(at: LocalFiles): void {
    this.here[this.here.findIndex((e) => e.id === "model.localFiles")] = localFilesRow(at);
    this.here.find((e) => e.id === "model.local")!.value = at !== "off";
  }

  /** Keeps a change, or undefined when no entry has that id. */
  set(computer: string, id: string, value: Value): FakeEntry | undefined {
    const rows = computer === "Laptop" ? this.laptop : this.here;
    let e = rows.find((x) => x.id === id);
    const bot = /^push\.bot\.(.+)$/.exec(id)?.[1];
    if (e === undefined && bot !== undefined && this.o.bots().some((b) => b.id === bot)) rows.push((e = toggle(id, "notifications", `Phone alerts for ${this.o.bots().find((b) => b.id === bot)!.name}`, true, { apps: MOSS, belongs: { bot } })));
    const lan = /^bot:(.+)\.lan$/.exec(id)?.[1], of = this.o.bots().find((b) => b.id === lan);
    if (e === undefined && of !== undefined) rows.push((e = toggle(id, `bot:${of.id}`, `${of.name}: local network`, false, { apps: MOSS, belongs: { bot: of.id } })));
    if (e === undefined) return undefined;
    e.value = value;
    return e;
  }
}

/** Who can write down what the person says, as the voice plugin names them: the names, prices and sentences are the providers' own (their moss.json); OpenAI stands
 *  at an address of the person's own, and xAI has no key until `keys` holds it. */
export function listenerChoices(picked: unknown, keys: ReadonlySet<string> = new Set()): { value: string; title: string; detail?: string; help?: string; off?: string; needsKey?: string; now?: true }[] {
  const off: Record<string, string> = { openai: "set to an address of your own, which MOSS doesn't use for speech", xai: "add your xAI key in Settings first" };
  return ["system-voice", "model-openai", "model-openrouter", "model-google", "model-xai", "fish-audio"].map((folder) => {
    const m = JSON.parse(readFileSync(join(import.meta.dir, "../../../../plugins/moss/plugins", folder, "moss.json"), "utf8")) as { contributes: { "moss.voice.providers": { id: string; name: string; price: string; about: string }[] } };
    const e = m.contributes["moss.voice.providers"][0]!;
    const value = `moss/${folder}#${e.id}`;
    return { value, title: e.name, detail: e.price, help: e.about, ...(off[e.id] !== undefined && !keys.has(`moss/${folder}`) ? { off: off[e.id]!, ...(e.id === "xai" ? { needsKey: `moss/${folder}` } : {}) } : {}), ...(value === picked ? { now: true as const } : {}) };
  });
}
