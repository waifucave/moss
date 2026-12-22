// The fake engine's settings list: the entries the real one gives MOSS (packages/core/src/settings-list/entries.ts), here and on
// one other environment, with the lists beside it (the read rules, the saved secrets, the muted plugins). A change is kept.
import { MOSS_LOCAL_MODEL } from "../../../../packages/core/src/local-model/model";
type Value = string | number | boolean | null;
export interface FakeEntry {
  id: string; section: string; title: string; help?: string; apps: string[]; kind: string; choices?: { value: Value; title: string; confirm?: true }[]; choicesFrom?: string;
  min?: number; max?: number; value?: Value; set?: boolean; belongs: "computer" | "person" | { bot: string }; change: string;
}

const BOTH = ["moss", "moss-code"];
const CODE = ["moss-code"];
const MOSS = ["moss"];
const toggle = (id: string, section: string, title: string, value: boolean, more: Partial<FakeEntry> = {}): FakeEntry => ({ id, section, title, apps: BOTH, kind: "toggle", value, belongs: "computer", change: "yes", ...more });
const LEVELS = [["read-only", "Read only"], ["ask", "Ask before every action"], ["ask-risky", "Ask before risky actions"], ["accept-edits", "Ask before risky actions, edits allowed"], ["automatic", "Fully automatic"]] as const;

function own(name: string, level: string): FakeEntry[] {
  return [
    { id: "links.relay", section: "devices", title: "Relay", help: "When two of your devices can't connect directly, a relay carries their traffic, end-to-end encrypted.", apps: BOTH, kind: "choice", choices: [{ value: "n0", title: "n0's public relays" }, { value: "off", title: "No relay" }], value: "n0", belongs: "computer", change: "yes" },
    { id: "ui.appearance", section: "appearance", title: "Light or dark", apps: BOTH, kind: "choice", choices: [{ value: "light", title: "Light" }, { value: "dark", title: "Dark" }, { value: "system", title: "System" }], value: "system", belongs: "computer", change: "yes" },
    toggle("push.enabled", "notifications", "Phone notifications", true),
    toggle("push.message", "notifications", "Bot replies on your phone", true),
    toggle("push.agent-finished", "notifications", "Agent finishes on your phone", false),
    toggle("push.attention", "notifications", "Questions and approvals on your phone", true),
    toggle("push.routine-result", "notifications", "Routine results on your phone", true),
    { id: "computer.level", section: "levels", title: `${name}'s level`, apps: BOTH, kind: "choice", choices: LEVELS.map(([value, title]) => ({ value, title, ...(value === "automatic" ? { confirm: true as const } : {}) })), value: level, belongs: "computer", change: "confirm" },
  ];
}

export class FakeSettings {
  readonly here: FakeEntry[];
  readonly laptop: FakeEntry[] = own("Laptop", "ask");
  rules = ["Read(~/Private/**)", "Read(~/Documents/taxes.pdf)"];
  secrets = [{ name: "calendar", purpose: "Read the calendar", lastUsedHere: 1_780_000_000_000 as number | null }];
  muted: string[] = [];

  /** `model`: the default one; `mode`: how agents reach other environments, which its caller keeps. */
  constructor(private readonly o: { bots(): { id: string; name: string }[]; mode(): string; model: string; tools(): { pluginId: string; name: string; server: string; tools: { permission: string }[] }[] }) {
    this.here = [
      { id: "model.default", section: "models", title: "Default model", help: "What a bot or a session with no model of its own runs on.", apps: BOTH, kind: "choice", choicesFrom: "models", value: o.model, belongs: "person", change: "yes" },
      toggle("model.local", "models", "Local model", true, { help: `${MOSS_LOCAL_MODEL.displayName} runs on this environment. It answers when no provider is set up, and with no internet as you choose below. It is small: good for questions, notes and files, not for big jobs. What you write to it stays here.` }),
      { id: "model.offline", section: "models", title: "When there is no internet", help: "Ask shows one card for all your chats. Never keeps your messages and sends them when the connection is back.", apps: BOTH, kind: "choice", choices: [{ value: "ask", title: "Ask" }, { value: "always", title: "Always use the local model" }, { value: "never", title: "Never" }], value: "ask", belongs: "computer", change: "yes" },
      { id: "model.routinesOffline", section: "models", title: "Routines with no internet", help: "A run that waits runs once when the connection is back. A routine can have its own choice.", apps: MOSS, kind: "choice", choices: [{ value: "wait", title: "Wait until the internet is back" }, { value: "local", title: "Run on the local model" }, { value: "skip", title: "Skip" }], value: "wait", belongs: "computer", change: "yes" },
      ...own("Studio", "ask-risky"),
      { id: "coding.toolType", section: "devices", title: "Tool type", apps: CODE, kind: "choice", choices: [{ value: "normal", title: "Normal tools" }, { value: "script", title: "Script tool" }], value: "normal", belongs: "person", change: "yes" },
      toggle("push.session.s_1", "notifications", "Phone alerts for Changelog", true, { apps: CODE }),
      toggle("plugin:moss/voice.speakReplies", "plugin:moss/voice", "Speak replies", true, { apps: CODE, belongs: "person", help: "Your bots say their replies aloud with their voices." }),
      { id: "plugin:moss/web.blockedDomains", section: "plugin:moss/web", title: "Blocked domains", help: "Sites your bots never open, with commas between them.", apps: CODE, kind: "text", value: "example.test", belongs: "person", change: "yes" },
      { id: "plugin:moss/web.maxVideoMB", section: "plugin:moss/web", title: "Largest video (MB)", help: "0 for no limit.", apps: CODE, kind: "number", min: 0, max: 100_000, value: 0, belongs: "person", change: "yes" },
    ];
  }

  list(device: string, now: number): unknown {
    const mode: FakeEntry = { id: "computers.mode", section: "devices", title: "How agents reach your other environments", help: "Attached: an agent works on one environment at a time and moves when it attaches to another. By folder (Beta 1): each command runs on the environment whose folder it names.", apps: BOTH, kind: "choice", choices: [{ value: "attached", title: "Attached" }, { value: "by-folder", title: "By folder (Beta 1)" }], value: this.o.mode(), belongs: "person", change: "yes" };
    const perBot = this.o.bots().map((b) => this.here.find((e) => e.id === `push.bot.${b.id}`) ?? toggle(`push.bot.${b.id}`, "notifications", `Phone alerts for ${b.name}`, true, { apps: MOSS, belongs: { bot: b.id } }));
    const tools = this.o.tools().map((p): FakeEntry => ({ id: `tools:${p.pluginId}`, section: "tools", title: p.name, apps: CODE, kind: "choice", choices: [{ value: "allow", title: "Always allow" }, { value: "ask", title: "Ask" }, { value: "deny", title: "Always block" }], value: p.tools.every((t) => t.permission === p.tools[0]!.permission) ? p.tools[0]!.permission : null, belongs: "person", change: "yes" }));
    return { computers: [
      { computer: "Studio", device, self: true, online: true, asOf: now, entries: [...this.here.filter((e) => !e.id.startsWith("push.bot.")), mode, ...perBot, ...tools] },
      { computer: "Laptop", device: "devlaptop0000000001", self: false, online: true, asOf: now, entries: this.laptop },
    ] };
  }

  /** Keeps a change, or undefined when no entry has that id. */
  set(computer: string, id: string, value: Value): FakeEntry | undefined {
    const rows = computer === "Laptop" ? this.laptop : this.here;
    let e = rows.find((x) => x.id === id);
    const bot = /^push\.bot\.(.+)$/.exec(id)?.[1];
    if (e === undefined && bot !== undefined && this.o.bots().some((b) => b.id === bot)) rows.push((e = toggle(id, "notifications", `Phone alerts for ${this.o.bots().find((b) => b.id === bot)!.name}`, true, { apps: MOSS, belongs: { bot } })));
    if (e === undefined) return undefined;
    e.value = value;
    return e;
  }
}
