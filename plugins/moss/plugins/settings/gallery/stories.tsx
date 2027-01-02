// Every settings state the gallery shows.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { DEFAULT_SHARD, type ShardDesign } from "@waifucave/moss-plugin-sdk/ui";
import { settingsDoor, toolsView, type SettingsDoor } from "../client/door";
import { LanguageChooser } from "../client/LanguageChooser";
import { SettingsModal } from "../client/SettingsModal";
import { PAIRING_REMOVALS, S } from "../client/strings";
import type { SettingsDevice, SettingsPairing, SettingsSection, ToolsView } from "../client/types";
import { LANGUAGES, LOG_LINES, VALUES } from "./fixtures";
import { OwnCardPicture, PairCardFrame } from "./pair-card";
import { connectorAnswer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { Story } from "./story";
import { keysStories } from "./keys-stories";

const noop = () => undefined;

const TOOLS: ToolsView = {
  plugins: [
    { pluginId: "reel", name: "Reel", server: "reel-reel", tools: [
      { name: "Export", permission: "ask", readOnly: false, availability: "on-demand", declared: "on-demand", cardRules: [{ bot: "alpha", botName: "Alpha", computers: ["Studio"] }] },
      { name: "Trim", permission: "allow", readOnly: false, availability: "always", declared: "on-demand", isNew: true, cardRules: [] },
      { name: "Cut", permission: "deny", readOnly: false, availability: "off", declared: "preload", cardRules: [] },
    ] },
    // A tool only a Mac has (computer use): preloaded, with a titled name and a kept card rule.
    { pluginId: "moss/computer-use", name: "Computer use", server: "computer-use", tools: [
      { name: "computer", title: "Computer", permission: "ask", readOnly: false, availability: "always", declared: "preload", cardRules: [{ bot: "alpha", botName: "Alpha", computers: ["Studio"] }] },
    ] },
  ],
};

/** A connector opened on the Plugins page: its door answers nothing but its mutes. */
function ConnectorDemo() {
  const door = { environments: [{ computer: "Studio", self: true, entries: [] }], mutes: async () => [], setMuted: async () => {}, removePlugin: async () => undefined } as unknown as SettingsDoor;
  return (
    <SettingsModal
      section="plugins" item="plugin:mcp-notes." onSection={noop} onClose={noop} onChange={noop} onOpenLanguage={noop} door={door}
      values={{ ...VALUES, plugins: [{ id: "mcp-notes", name: "Notes", source: "Added by you", state: "running", enabled: true }, ...VALUES.plugins] }}
      tools={toolsView(connectorAnswer({ set: true }), () => "Juniper")} onSetTool={noop} onTakeBackRule={noop}
    />
  );
}

/** Settings over the gallery's fixtures. A host that draws the cards Settings raises passes their doors. */
export function SettingsDemo({ start, onRequestLevel = noop, onRemoveDevice = noop, logs, extra, pairing, fixedLevels, tools, item, paired, cards, devices }: { /** The plugin whose tools stand open. */ item?: string; /** The person's devices, in place of the fixtures' own. */ devices?: SettingsDevice[]; paired?: boolean; /** The cards Settings places over its body. */ cards?: ReactNode; start: SettingsSection | string; onRequestLevel?: () => void; onRemoveDevice?: () => void; logs?: boolean; extra?: boolean; pairing?: SettingsPairing; /** The levels as MOSS Code's window draws them: no way to change one here. */ fixedLevels?: boolean; tools?: ToolsView }) {
  const [section, setSection] = useState<SettingsSection | string>(start);
  const [showLogs, setShowLogs] = useState(logs === true);
  return (
    <SettingsModal
      section={section}
      shard={{ value: DEFAULT_SHARD, save: async () => {} }}
      onSection={(s) => {
        setShowLogs(false);
        setSection(s);
      }}
      onClose={noop}
      values={devices ? { ...VALUES, devices } : paired ? { ...VALUES, devices: [...VALUES.devices, { id: "d4", name: "Pixel", kind: "phone" }] } : VALUES}
      onChange={noop}
      onOpenLanguage={noop}
      onOpenFile={noop}
      onOpenSetup={noop}
      onOpenPluginManager={noop}
      onOpenPluginLogs={noop}
      {...(fixedLevels ? {} : { onRequestLevel })}
      {...(tools ? { tools, item: item ?? "reel", onSetTool: noop, onSetAvailability: noop } : {})}
      onRemoveDevice={onRemoveDevice}
      onEditBot={noop}
      onMakeMain={onRequestLevel}
      onLeave={noop}
      onAddBack={noop}
      onPairBegin={noop}
      onPairJoin={noop}
      onPairCancel={noop}
      attach={{ title: "How agents reach your other environments", help: "Attached: an agent works on one environment at a time and moves when it attaches to another. By folder (Beta 1): each command runs on the environment whose folder it names.", value: "attached", choices: [{ value: "attached", title: "Attached" }, { value: "by-folder", title: "By folder (Beta 1)" }], change: "yes" }}
      onSetAttach={noop}
      {...(pairing ? { pairing } : {})}
      {...(cards ? { cards } : {})}
      {...(extra ? { extraSections: [{ id: "moss-usage#settings", title: "Usage", render: () => <p className="cl-settings__note">The usage plugin draws this page: today's spend by model and by bot.</p> }] } : {})}
      {...(showLogs ? { logs: { name: "Story mode", lines: LOG_LINES, onBack: () => setShowLogs(false) } } : {})}
    />
  );
}

/** The person's devices as one group, as each environment shows them. */
const DAY = 86_400_000;
const GROUP = {
  studio: { id: "d1", name: "Studio", kind: "computer" as const, online: true, main: true },
  laptop: { id: "d2", name: "Laptop", kind: "computer" as const, online: true },
  server: { id: "d4", name: "Server", kind: "computer" as const, online: true },
  phone: { id: "d3", name: "iPhone", kind: "phone" as const, apps: ["moss" as const, "code" as const], online: true },
};
const groupStory = (id: string, title: string, notes: string, devices: SettingsDevice[], press?: string): Story => ({
  id: `settings/devices-${id}`, title: `Settings: Devices, ${title}`, notes, width: 1060, height: 820,
  render: () => (press === undefined ? <SettingsDemo start="devices" devices={devices} /> : <Pressed press={press}><SettingsDemo start="devices" devices={devices} /></Pressed>),
});
const GROUP_STORIES: Story[] = [
  groupStory("main", "from the main one", "Transfer main on its own row; Remove on every other.", [{ ...GROUP.studio, here: true }, GROUP.laptop, GROUP.server, GROUP.phone]),
  groupStory("other", "from another environment", "Leave on its own row, Transfer main on the main one's, Remove on the others.", [{ ...GROUP.laptop, here: true }, GROUP.studio, GROUP.server, GROUP.phone]),
  groupStory("transfer", "choosing another main one", "The person picks which one; one that is off can't be asked.", [{ ...GROUP.laptop, here: true }, GROUP.studio, { ...GROUP.server, online: false, lastSeen: Date.now() - 2 * DAY }, GROUP.phone], '[data-item="d1"] .cl-settings__button:last-child'),
  groupStory("off", "one of them off", "One that is off says when it was last seen, and can be removed all the same: it hears it when it is back.", [{ ...GROUP.laptop, here: true }, GROUP.studio, { ...GROUP.server, online: false, lastSeen: Date.now() - 2 * DAY }, GROUP.phone]),
  groupStory("copying", "files still being copied", "What lies only on another environment is said on its row, and what is damaged there.", [{ ...GROUP.studio, here: true, only: 42 }, { ...GROUP.laptop, copying: { files: 3, to: "Studio", damaged: 1 } }, GROUP.phone]),
  groupStory("files-hand-on", "the main one is handed on, with files", "Before another one is picked: how many files lie only on the main one, and that it stays on until they are copied.", [{ ...GROUP.laptop, here: true }, { ...GROUP.studio, only: 42 }, GROUP.phone], '[data-item="d1"] .cl-settings__button:last-child'),
  groupStory("files-leave-main", "the main one leaves, with files", "Alone with a phone: the first press says how many files lie only here, the second goes on to the card.", [{ ...GROUP.studio, here: true, only: 42 }, GROUP.phone], '[data-item="d1"] .cl-settings__button:last-child'),
  groupStory("files-remove", "one with files still waiting is removed", "The first press says which files would be out of reach, the second goes on to the card.", [{ ...GROUP.studio, here: true, only: 42 }, { ...GROUP.laptop, copying: { files: 3, to: "Studio" } }, GROUP.phone], '[data-item="d2"] .cl-settings__button:last-child'),
  groupStory("two-phones", "two phones of one name", "Each says when it was paired and last seen, so an entry that isn't used any more can be told and removed.", [{ ...GROUP.laptop, here: true }, GROUP.studio, { ...GROUP.phone, since: Date.now() - DAY }, { ...GROUP.phone, id: "d5", apps: ["moss"], online: false, since: Date.now() - 5 * DAY, lastSeen: Date.now() - 2 * DAY }]),
  groupStory("removed-here", "one removed here alone", "Removed on this environment before the devices were one group: the others have it, and it can be added back.", [{ ...GROUP.laptop, here: true }, GROUP.studio, GROUP.phone, { id: "d4", name: "Server", kind: "computer", removedHere: true }]),
  groupStory("unconfirmed", "one the list names that MOSS never confirmed", "It isn't let in: paired again it is back, or it is taken out of the list.", [{ ...GROUP.laptop, here: true }, GROUP.studio, GROUP.phone, { id: "d4", name: "Server", kind: "computer", unconfirmed: true }]),
  {
    id: "settings/card-leave", title: "Settings: leaving your devices, the card over it", notes: "It says what happens at once and what the others show until they hear of it.", width: 1060, height: 820,
    render: () => <SettingsDemo start="devices" devices={[{ ...GROUP.laptop, here: true }, GROUP.studio, GROUP.server, GROUP.phone]} cards={<OwnCardPicture of="leave" />} />,
  },
];

const OTHERS = [
  { agent: "claude-code", items: [
    { id: "1", kind: "instructions", name: "Instructions, 14 lines", about: "# How I work" }, { id: "2", kind: "rule", name: "Never read ~/Private/**" },
    { id: "3", kind: "connector", name: "issues", about: "https://mcp.example.com/mcp", asksForKey: true }, { id: "4", kind: "connector", name: "files", about: "npx -y files-server ~/notes" },
    { id: "5", kind: "skill", name: "release-notes", about: "Writes the notes for a release", here: true },
  ], not: [
    { kind: "deny", what: "Bash(git push *)", why: "MOSS has no such rule." }, { kind: "ask", what: "Bash(npm publish *)", why: "MOSS has no such rule." },
    { kind: "other", what: "calendar", why: "Its command or address holds a key. Add it by hand." },
  ], mode: { was: "Accept edits", near: "accept-edits" } },
  { agent: "codex", items: [{ id: "6", kind: "instructions", name: "Instructions, 6 lines", about: "Use tabs." }, { id: "7", kind: "connector", name: "docs", about: "https://docs.example.com/mcp", asksForKey: true }],
    not: [{ kind: "deny", what: "git push", why: "MOSS has no such rule." }, { kind: "other", what: "3 rules that allow", why: "MOSS has no such rule." }], mode: { was: "Write in the project", near: "accept-edits" } },
  { agent: "opencode", items: [{ id: "8", kind: "connector", name: "notes", about: "npx notes-server" }], not: [] },
];

/** The Coding agent page over a few made-up projects. */
function CodingDemo({ open, press = open === true ? ["Open: garden"] : [], others = OTHERS, whole }: { open?: boolean; press?: string[]; others?: typeof OTHERS; /** The window as tall as its page, for a picture of all of it. */ whole?: true }) {
  const page = useRef<HTMLDivElement>(null);
  const [door] = useState(() => {
    const entry = (id: string, title: string, kind: string, value: unknown, help: string) => ({ id, section: "coding", title, kind, value, help, change: "yes" });
    const answers: Record<string, unknown> = {
      "coding.list": { projects: [
        { project: "/garden", name: "garden", file: "AGENTS.md", notes: ["MEMORY.md", "release-steps.md", "slow-tests.md"] },
        { project: "/recipes", name: "recipes", notes: [] }, { project: "/weather", name: "weather", file: "CLAUDE.md", notes: ["MEMORY.md"] },
      ] },
      "others.look": { found: others },
      "coding.get": { text: "Run the tests with make check before you say it works.\nNever change files in vendor/." },
    };
    return settingsDoor(async (method) => answers[method] ?? {}, { changed: async () => {}, environments: [{ computer: "Studio", self: true, online: true, entries: [
      { id: "computer.level", section: "levels", title: "Approval level", kind: "choice", value: "ask-risky", change: "yes", choices: [{ value: "ask-risky", title: "Ask if risky" }, { value: "automatic", title: "Fully automatic" }] },
      entry("coding.instructions", "Instructions for every project", "text", "Answer in short sentences.\nAsk before you add a dependency.", "Its rules and what it should know of you."),
      entry("coding.memory", "Memory", "toggle", true, "MOSS's agent notes what is worth knowing of a project."),
      { ...entry("coding.transcript", "New sessions show", "choice", "standard", "How much of an agent's work stands between its answers."), choices: [{ value: "short", title: "Short: the answers" }, { value: "standard", title: "Standard: steps in one line" }, { value: "all", title: "Every step" }] },
      entry("coding.branchPrefix", "New branches start with", "text", "moss/", "The branch of a new worktree."),
    ] }] });
  });
  useEffect(() => {
    const todo = [...press];
    const t = setInterval(() => {
      if (todo.length === 0) return clearInterval(t);
      const b = [...(page.current?.querySelectorAll<HTMLElement>("button, input") ?? [])].find((x) => (x.getAttribute("aria-label") ?? x.textContent) === todo[0]);
      if (b) { todo.shift(); b.click(); }
    }, 20);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <div ref={page} style={{ display: "contents" }}>{whole && <style>{`[data-story="settings/take-over-found"] .cl-settings { height: 100%; }`}</style>}<SettingsModal section="coding" onSection={noop} onClose={noop} values={VALUES} onChange={noop} door={door} /></div>;
}

/** Appearance with what MOSS Code alone has: the key for a new session, which another program holds, and how code looks. */
function CodeLookDemo() {
  const [door] = useState(() => {
    const entry = (id: string, title: string, kind: string, value: unknown, more: object = {}) => ({ id, section: "appearance", title, kind, value, change: "yes", ...more });
    return settingsDoor(async () => ({}), { changed: async () => {}, environments: [{ computer: "Studio", self: true, online: true, entries: [
      entry("ui.newSessionKey", "Key for a new session", "choice", "N", { help: "Hold Ctrl, Alt and Shift and press the letter, wherever you are.", choices: ["off", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((k) => ({ value: k, title: k === "off" ? "Off" : k })) }),
      entry("ui.newSessionKeyTaken", "Another program has this key", "state", "Pick another letter", { change: "no" }),
      entry("ui.codeTheme", "Colours of code", "choice", "warm", { choices: Object.entries({ theme: "The theme's", warm: "Warm", cool: "Cool", strong: "Strong", plain: "No colours" }).map(([value, title]) => ({ value, title })) }),
      entry("ui.codeFont", "Font of code", "text", "JetBrains Mono", { help: "The name of a font on this environment." }),
    ] }] });
  });
  return <SettingsModal section="appearance" onSection={noop} onClose={noop} values={VALUES} onChange={noop} onOpenLanguage={noop} door={door} />;
}

/** A page with one of its buttons pressed once it is there. */
function Pressed({ press, children }: { press: string; children: ReactNode }) {
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setInterval(() => { const b = page.current?.querySelector<HTMLButtonElement>(press); if (b) { clearInterval(t); b.click(); } }, 20);
    return () => clearInterval(t);
  }, [press]);
  return <div ref={page} style={{ display: "contents" }}>{children}</div>;
}

/** The same, with something typed in its search once that is there: beside a list that isn't all there is, what was typed can be taken. */
function Typed({ text, children }: { text: string; children: ReactNode }) {
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setInterval(() => {
      const field = page.current?.querySelector<HTMLInputElement>("[data-pick] input");
      if (!field) return;
      clearInterval(t);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }, 20);
    return () => clearInterval(t);
  }, [text]);
  return <div ref={page} style={{ display: "contents" }}>{children}</div>;
}

const APP_CHOICES = [{ value: "always", title: "Always allow" }, { value: "ask", title: "Ask" }, { value: "refuse", title: "Refuse" }];

/** The pages the engine's own list fills: the models, the phone's alerts, the private files, OpenSky's apps. */
function ListedDemo({ section, more }: { section: "models" | "notifications" | "privacy" | "opensky"; more?: true }) {
  const [door] = useState(() => {
    const entry = (id: string, title: string, kind: string, value: unknown, more: object = {}) => ({ id, section, title, kind, value, change: "yes", ...more });
    const logo = (globalThis as { __mossPluginIcons?: Record<string, string> }).__mossPluginIcons?.["moss/opensky/assets/icon.png"]?.split(",")[1];
    const answers: Record<string, unknown> = {
      "settings.choices": { choices: [{ value: "a/opus", title: "Claude Opus 5.6 · Anthropic" }, { value: "o/astra", title: "GPT-6.3 Astra · OpenAI" }], ...(more ? { more } : {}) },
      "reads.list": { rules: ["Read(~/Private/**)", "Read(~/Documents/Taxes/**)"] },
    };
    return settingsDoor(async (method, params) => (method === "settings.icon" && ["opensky:connect", "opensky:connect.state", "opensky:locked", "opensky:unlock", "opensky:unlock.who", "opensky:question.who"].includes((params as { id?: string } | undefined)?.id ?? "") && logo !== undefined ? { png: logo } : answers[method] ?? {}), { changed: async () => {}, environments: [{ computer: "Studio", self: true, online: true, entries: [
      entry("coding.notices", "Tell me about coding sessions", "choice", "all", { help: "Your system's own notification, while the session isn't in front of you.", choices: [{ value: "all", title: "Needs me and done" }, { value: "needs", title: "Needs me" }, { value: "none", title: "None" }] }),
      entry("model.default", "Default model", "choice", "a/opus", { choicesFrom: "models", help: "What a new bot and a new session begin with." }),
      entry("model.local", "Local model", "toggle", true, { help: "A small model on this environment, for when no provider is there." }),
      entry("model.localFiles", "Local model download", "choice", "coming", { choices: [{ value: "coming", title: "Downloading, 42% of 1.2 GB" }, { value: "paused", title: "Pause" }, { value: "removed", title: "Remove" }] }),
      entry("model.offline", "When there is no internet", "choice", "ask", { choices: [{ value: "ask", title: "Ask" }, { value: "always", title: "Use the local model" }, { value: "never", title: "Never" }] }),
      entry("computer.smallWindow", "Small window while an agent uses your screen", "toggle", true, { help: "The window with its conversation goes small in a corner, above the others, so you can follow the work and stop it. It is back at its size when the agent is done." }),
      entry("computer.attachedPointer", "Show a pointer in attached apps", "toggle", true),
      entry("browser.proxy", "Proxy for MOSS's browser", "choice", "explicit", { help: "How the pages of the built-in browser reach the internet. Pages that are open take a change at once. Your local network is always reached directly.", choices: [{ value: "off", title: "No proxy" }, { value: "system", title: "This system's proxy" }, { value: "explicit", title: "Your own address" }] }),
      entry("browser.proxyAddress", "Your proxy's address", "text", "http://192.168.1.5:3128", { help: "Like http://192.168.1.5:3128 or socks5://proxy.example:1080. Saving an address turns it on. Empty: none." }),
      entry("opensky:connect", "Connect Chrome", "toggle", true),
      entry("opensky:connect.state", "OpenSky for Chrome", "state", "Connected", { change: "no" }),
      entry("opensky:locked", "See apps while this Mac is locked", "toggle", true),
      entry("opensky:unlock.who", "May unlock this Mac", "choice", "who", { help: "You chose Always allow on their card. They unlock Studio without asking you, and it is locked again when they are done. When you remove the last one, the password is deleted too.", choices: [{ value: "who", title: "Juniper, Notes" }, { value: "bot:juniper", title: "Remove Juniper" }, { value: "session:s_notes", title: "Remove Notes" }] }),
      entry("opensky:question.who", "May answer macOS", "choice", "who", { help: "You chose Always allow on their card. They answer macOS's questions on Studio without asking you: MOSS can then open programs and give them access to this Mac. Passwords stay yours.", choices: [{ value: "who", title: "Juniper" }, { value: "bot:juniper", title: "Remove Juniper" }] }),
      entry("opensky:unlock", "Password to unlock this Mac", "choice", "kept", { choices: [{ value: "kept", title: "Kept" }, { value: "removed", title: "Delete" }] }),
      entry("opensky:foreground", "Your mouse and keyboard", "choice", "ask", { choices: APP_CHOICES }),
      entry("opensky:com.example.notebook", "Notebook", "choice", "always", { choices: APP_CHOICES }),
      entry("opensky:com.example.mail", "Mail", "choice", "refuse", { choices: APP_CHOICES }),
    ] }] });
  });
  const phoneAlerts = [["push.enabled", "Phone notifications", true], ["push.message", "A bot writes", true], ["push.agent-finished", "An agent finishes", true], ["push.approvals", "Approvals", false],
    ["push.session.a", "Phone alerts for The panels as plugins", true]].map(([id, title, value]) => ({ id: id as string, title: title as string, value: value as boolean }));
  return <SettingsModal section={section} onSection={noop} onClose={noop} values={{ ...VALUES, phoneAlerts }} onChange={noop} door={door} />;
}

/** The creator as Settings has it: inside the page, the list beside it. */
function shardStory(id: string, title: string, value: ShardDesign): Story {
  return { id, title, width: 1060, height: 820, render: () => (
    <Pressed press='[data-item="appearance.shard"] .cl-settings__button'>
      <SettingsModal section="appearance" shard={{ value, save: async () => {} }} onSection={noop} onClose={noop} values={VALUES} onChange={noop} />
    </Pressed>
  ) };
}

export const settingsStories: Story[] = [
  shardStory("settings/shard", "Your shard", DEFAULT_SHARD),
  shardStory("settings/shard-saved", "Your shard with a saved design", { seed: "Garden", shape: "lozenge", pieces: 5, seam: "#59B98C" }),
  { id: "settings/appearance", title: "Settings: Appearance", notes: "Light or dark, the theme (themes are plugins), text size, and the language, which opens the chooser.", width: 1060, height: 820, render: () => <SettingsDemo start="appearance" /> },
  { id: "settings/appearance-code", title: "Settings: Appearance (MOSS Code)", notes: "The key for a new session, held by another program here, and the colours and font of code.", width: 1060, height: 820, render: () => <CodeLookDemo /> },
  { id: "settings/plugins", title: "Settings: Plugins", notes: "Each plugin with its state, the OKs it runs with, its logs and its switch (spec §5.8).", width: 1060, height: 820, render: () => <SettingsDemo start="plugins" /> },
  { id: "settings/plugin-logs", title: "Settings: a plugin's logs", notes: "A plugin's log in place of the list, with Back (spec §5.8). Story mode stopped after an error.", width: 1060, height: 820, render: () => <SettingsDemo start="plugins" logs /> },
  { id: "settings/bots", title: "Settings: Bots", notes: "Each bot, opening in the bot editor.", width: 1060, height: 820, render: () => <SettingsDemo start="bots" /> },
  { id: "settings/levels", title: "Settings: Levels", notes: "One row for each environment: the level in force, and the others in a list it opens.", width: 1060, height: 820, render: () => <SettingsDemo start="levels" /> },
  { id: "settings/levels-open", title: "Settings: Levels, one being picked", notes: "The levels hang from the environment's row, over the rows under it.", width: 1060, height: 820, render: () => <Pressed press="[data-pick-open]"><SettingsDemo start="levels" /></Pressed> },
  { id: "settings/models", title: "Settings: Models", notes: "The default model, the local one, and what happens with no internet.", width: 1060, height: 820, render: () => <ListedDemo section="models" /> },
  { id: "settings/models-open", title: "Settings: Models, one being picked", notes: "A search and the models, hanging from their row.", width: 1060, height: 820, render: () => <Pressed press="[data-pick-open]:not(:disabled)"><ListedDemo section="models" /></Pressed> },
  { id: "settings/choice-typed", title: "Settings: a value of one's own", notes: "A list that isn't all there is: under what matches, what was typed can be taken.", width: 1060, height: 820, render: () => <Typed text="astra"><Pressed press="[data-pick-open]:not(:disabled)"><ListedDemo section="models" more /></Pressed></Typed> },
  { id: "settings/notifications", title: "Settings: Notifications", notes: "This environment's own, then the phone's; one switch for each session is folded.", width: 1060, height: 820, render: () => <ListedDemo section="notifications" /> },
  { id: "settings/private-files", title: "Settings: Private files", notes: "The places bots and coding sessions may not read.", width: 1060, height: 820, render: () => <ListedDemo section="privacy" /> },
  { id: "settings/opensky", title: "Settings: OpenSky", notes: "The apps bots and agents asked to use, each with its answer.", width: 1060, height: 820, render: () => <ListedDemo section="opensky" /> },
  { id: "settings/levels-1440", title: "Settings: Levels at 1440", notes: "The same page in a wide window: Settings keeps its size.", width: 1440, height: 900, render: () => <SettingsDemo start="levels" /> },
  { id: "settings/levels-fixed", title: "Settings: Levels (MOSS Code)", notes: "Where a level can't be changed: each environment's level said, not drawn as a choice; the question mark says where it is changed.", width: 1060, height: 820, render: () => <SettingsDemo start="levels" fixedLevels /> },
  { id: "settings/coding", title: "Settings: Coding agent", notes: "What MOSS's coding agent is told for every project, its memory, what new branches start with, and the projects.", width: 1060, height: 820, render: () => <CodingDemo /> },
  { id: "settings/coding-project", title: "Settings: one project", notes: "The project's own instruction file and the notes the agent kept.", width: 1060, height: 820, render: () => <CodingDemo open /> },
  { id: "settings/coding-remove", title: "Settings: a note being removed", notes: "The question stands in the note's row, with the answers every question ends with.", width: 1060, height: 820, render: () => <Pressed press='[aria-label="Remove release-steps.md"]'><CodingDemo open /></Pressed> },
  { id: "settings/take-over", title: "Settings: From other agents, before the press", notes: "It says which files it looks in; nothing is read yet.", width: 1060, height: 820, render: () => <CodingDemo press={["Open: From other agents"]} /> },
  { id: "settings/take-over-found", title: "Settings: From other agents, what was found", notes: "Each thing with a box of its own; what refuses stands first under what isn't taken over.", width: 1060, height: 1500, render: () => <CodingDemo whole press={["Open: From other agents", "Look for them", "Instructions, 14 lines", "issues"]} /> },
  { id: "settings/take-over-none", title: "Settings: From other agents, nothing found", notes: "None of the three has anything set up here.", width: 1060, height: 820, render: () => <CodingDemo press={["Open: From other agents", "Look for them"]} others={[]} /> },
  { id: "settings/connector", title: "Settings: a connector's page", notes: "Every tool of a connector in two groups by its server's own mark, each with Always allow, Ask and Always block, and one choice for a whole group.", width: 1060, height: 1720, render: () => <ConnectorDemo /> },
  { id: "settings/connector-narrow", title: "Settings: a connector's page, narrow", notes: "The choice goes under the tool's name.", width: 560, height: 2300, render: () => <ConnectorDemo /> },
  { id: "settings/connector-tools", title: "Settings: Tools, a connector open", notes: "The same rows on the Tools tab, beside whether bots are offered each tool.", width: 1060, height: 2100, render: () => <SettingsDemo start="tools" tools={{ ...TOOLS, plugins: [...toolsView(connectorAnswer({ set: true }), () => "Juniper").plugins, ...TOOLS.plugins] }} item="mcp-notes" /> },
  { id: "settings/tools", title: "Settings: Tools", notes: "What each plugin tool may do, and whether bots are offered it (two short lines above the rows).", width: 1060, height: 820, render: () => <SettingsDemo start="tools" tools={TOOLS} /> },
  { id: "settings/devices", title: "Settings: Devices", notes: "The paired devices; removing one asks on a card first. At the foot, how agents reach your other environments: Attached, or By folder (Beta 1), from the one settings list.", width: 1060, height: 820, render: () => <SettingsDemo start="devices" /> },
  ...GROUP_STORIES,
  { id: "settings/usage", title: "A section a plugin adds: Usage", notes: "Usage is the usage plugin's (`settings.section`), after MOSS's own; a stand-in draws its page here.", width: 1060, height: 820, render: () => <SettingsDemo start="moss-usage#settings" extra /> },
  { id: "settings/pairing", title: "Settings: pairing a device", notes: "Another device is in: a card on this environment draws the four words, and the person compares them with the other screen. The page never has them. Make main asks on a card too.", width: 1060, height: 820, render: () => <SettingsDemo start="devices" pairing={{ checking: true, peerName: "Pixel" }} /> },
  { id: "settings/pairing-card-short", title: "Settings: a pairing, the card over it (a short name)", notes: "Settings stays open on Devices with one line saying what to do; the card with the four words, numbered, and the other device's name and kind in view, sits over the page's body, inside Settings.", width: 1060, height: 820, render: () => <SettingsDemo start="devices" pairing={{ checking: true, peerName: "Pixel" }} cards={<PairCardFrame name="Pixel" />} /> },
  { id: "settings/pairing-card-long", title: "Settings: a pairing, the card over it (a long name)", notes: "The same with a name that wraps: it stays in its own element, and the words keep their size.", width: 1060, height: 820, render: () => <SettingsDemo start="devices" pairing={{ checking: true, peerName: "Anastasia's travelling phone" }} cards={<PairCardFrame name="Anastasia's travelling phone with the cracked blue case, the old one" />} /> },
  { id: "settings/card-main", title: "Settings: another main environment, the card over it", notes: "The card stands in the middle over the window, in the shape of a permission card; its button says what the row's button said.", width: 1060, height: 820, render: () => <SettingsDemo start="devices" cards={<OwnCardPicture of="main" />} /> },
  { id: "settings/card-plugin", title: "Settings: a plugin being removed, the card over it", notes: "Which plugin stands on a row of its own under the question, never in the question.", width: 1060, height: 820, render: () => <SettingsDemo start="plugins" cards={<OwnCardPicture of="plugin" />} /> },
  { id: "settings/card-long", title: "Settings: the longest question, in the narrowest window", notes: "The question stands whole on the lines it needs, never cut.", width: 640, height: 420, render: () => <SettingsDemo start="plugins" cards={<OwnCardPicture of="long" />} /> },
  { id: "settings/pairing-removed", title: "Settings: a pairing with an environment that was removed", notes: "It ends with what happens next, whole, on the lines it needs.", width: 1060, height: 820, render: () => <SettingsDemo start="devices" pairing={{ ended: S.pairFailed(PAIRING_REMOVALS.removedThere) }} /> },
  { id: "settings/pairing-new-key", title: "Settings: this environment was removed, in a narrow window", notes: "MOSS starts again for its new key by itself, and says so.", width: 640, height: 820, render: () => <SettingsDemo start="devices" pairing={{ ended: S.pairFailed(PAIRING_REMOVALS.newKey) }} /> },
  { id: "settings/paired", title: "Settings: the device is paired", notes: "After the words matched and the card was answered: the page says so and the device is in the list.", width: 1060, height: 820, render: () => <SettingsDemo start="devices" pairing={{ ended: "The device was added." }} paired /> },
  { id: "settings/pairing-code", title: "Settings: a code to scan", notes: "The code (and its picture for a phone to scan) with the time it stops working.", width: 1060, height: 820, render: () => <SettingsDemo start="devices" pairing={{ code: "KQ7-M2P", qr: "clover-pair:1:AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QA", expiresAt: Date.now() + 9 * 60_000 }} /> },
  {
    id: "settings/languages",
    title: "The language chooser",
    notes: "Each language named in itself and in the app's language; the current one checked.",
    width: 900,
    height: 580,
    render: () => <LanguageChooser languages={LANGUAGES} current="en-US" onPick={noop} onClose={noop} />,
  },
  ...keysStories,
];
