// What Settings draws from the engine's settings list and its neighbours: every place places.ts names is a row on its page, each
// kind has its control, a change goes back as that entry's, and a secret's value is never drawn.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { type ListedEnvironment, type ListedSetting, settingsDoor } from "../client/door";
import { refusal } from "../client/listed-words";
import { fieldWords, rulePlace } from "../client/list";
import { PLACES, type SettingsAppName } from "../client/places";
import { SettingsModal } from "../client/SettingsModal";
import { S } from "../client/strings";
import type { SettingsModalProps } from "../client/types";
import { VALUES } from "../gallery/fixtures";

afterEach(cleanup);

test("download refusals keep the available space and folder, and unrelated errors stay out", () => {
  for (const text of ["It needs 3 GB of free space, and there is 1.2 GB.", "It can't be saved in /test/models. See whether that disk works and MOSS may write there."]) {
    expect(refusal(new Error(text))).toBe(text);
  }
  expect(refusal(new Error("other failure"))).toBeUndefined();
});
const settle = () => act(async () => { await Bun.sleep(5); });

const entry = (id: string, over: Partial<ListedSetting> = {}): ListedSetting => ({ id, section: "x", title: id, kind: "toggle", value: true, belongs: "computer", change: "yes", ...over });
const RELAY = entry("links.relay", { title: "Relay", kind: "choice", value: "n0", choices: [{ value: "n0", title: "Public" }, { value: "off", title: "None" }] });
const APP_CHOICES = [{ value: "always", title: "Always allow" }, { value: "ask", title: "Ask" }, { value: "refuse", title: "Refuse" }];
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const ENTRIES: ListedSetting[] = [
  ...["tools", "failures", "startup", "speed"].map(key => entry("telemetry." + key, { section: "telemetry", value: false })),
  entry("telemetry.preview", { section: "telemetry", title: "Show what would be sent", kind: "state", change: "no", value: "Totals only" }),
  entry("model.default", { title: "Default model", kind: "choice", choicesFrom: "models", value: "a/one", belongs: "person" }),
  entry("model.local", { title: "Local model", kind: "toggle", value: true, belongs: "computer" }),
  entry("model.localFiles", { title: "Local model download", kind: "choice", choices: [{ value: "coming", title: "Downloading, 42% of 1.2 GB" }, { value: "paused", title: "Pause" }, { value: "removed", title: "Remove" }], value: "coming", belongs: "computer" }),
  entry("model.offline", { title: "When there is no internet", kind: "choice", choices: [{ value: "ask", title: "Ask" }, { value: "never", title: "Never" }], value: "ask", belongs: "computer" }),
  entry("model.routinesOffline", { title: "Routines with no internet", kind: "choice", choices: [{ value: "wait", title: "Wait" }, { value: "skip", title: "Skip" }], value: "wait", belongs: "computer", apps: ["moss"] }),
  entry("plugin:moss/composer.nextMessages", { title: "Suggested messages", kind: "toggle", value: true, belongs: "person" }),
  entry("push.setup", { title: "Notifications need a set-up step", kind: "state", value: "Open the paired app.", change: "no" }),
  RELAY,
  entry("bots.agentsPerBot", { title: "Agents at once", help: "How many at once.", kind: "number", min: 1, max: 20, value: 6 }),
  entry("bots.helperLimit", { title: "Helpers across bot sessions", kind: "number", min: 1, max: 200, value: 60 }),
  entry("coding.startLevel", { title: "New coding sessions start at", kind: "choice", value: "ask", choices: [{ value: "ask", title: "Ask before every action" }, { value: "automatic", title: "Fully automatic" }] }),
  entry("coding.instructions", { title: "Instructions for every project", kind: "text", value: "Be brief.\nUse metres." }),
  entry("ui.newSessionKey", { title: "Key for a new session", kind: "choice", choices: [{ value: "off", title: "Off" }, { value: "N", title: "N" }], value: "N" }),
  entry("ui.newSessionKeyTaken", { title: "Another program has this key", kind: "state", value: "Pick another letter" }),
  entry("plugin:moss/pill.keepOnScreen", { title: "Keep the message pill on the screen", kind: "toggle", value: false, belongs: "person", section: "appearance" }),
  entry("ui.codeTheme", { title: "Colours of code", kind: "choice", choices: [{ value: "theme", title: "The theme's" }, { value: "warm", title: "Warm" }], value: "theme" }),
  entry("ui.codeFont", { title: "Font of code", kind: "text", value: "" }),
  entry("coding.memory", { title: "Memory", kind: "toggle", value: true }),
  entry("coding.statusLabels", { title: "Session status labels", kind: "toggle", value: false }),
  entry("coding.transcript", { title: "New sessions show", kind: "choice", choices: [{ value: "standard", title: "Standard" }, { value: "all", title: "Every step" }], value: "standard" }),
  entry("coding.notices", { title: "Tell me about coding sessions", kind: "choice", choices: [{ value: "all", title: "Needs me and done" }, { value: "needs", title: "Needs me" }, { value: "none", title: "None" }], value: "all" }),
  entry("coding.branchPrefix", { title: "New branches start with", kind: "text", value: "moss/", belongs: "person" }),
  entry("plugin:moss/web.blockedDomains", { title: "Blocked domains", kind: "text", value: "example.test", belongs: "person" }),
  entry("plugin:moss/web.maxVideoMB", { title: "Largest video", kind: "number", min: 0, max: 100, value: 5, belongs: "person" }),
  entry("plugin:weather.token", { title: "Token", kind: "secret", value: undefined, set: true, belongs: "person" }),
  entry("computer.smallWindow", { title: "Small window while an agent uses your screen", kind: "toggle", value: true }),
  entry("computer.attachedPointer", { title: "Show a pointer in attached apps", kind: "toggle", value: true }),
  entry("browser.proxy", { title: "Proxy for MOSS's browser", kind: "choice", value: "off", choices: [{ value: "off", title: "No proxy" }, { value: "system", title: "This system's proxy" }] }),
  entry("browser.proxyAddress", { title: "Your proxy's address", kind: "text", value: "" }),
  entry("opensky:foreground", { title: "Your mouse and keyboard", kind: "choice", value: "ask", choices: APP_CHOICES }),
  entry("opensky:com.example.notebook", { title: "Notebook", kind: "choice", value: "always", choices: APP_CHOICES }),
  entry("plugin:moss/push.origin", { title: "Push address", kind: "text", value: "https://push.example.test", change: "no" }),
];
const PLUGINS: SettingsModalProps["values"]["plugins"] = [
  { id: "moss/web", name: "Web", source: "Bundled", state: "running", enabled: true, bundled: true },
  { id: "moss/push", name: "Push", source: "Bundled", state: "running", enabled: true, bundled: true },
  { id: "weather", name: "Weather", source: "From npm", state: "running", enabled: true },
  { id: "moss/model-one", name: "One", source: "Bundled", state: "running", enabled: true, bundled: true, provider: true },
];

function mount(section: string, o: { app?: SettingsAppName; entries?: ListedSetting[]; others?: ListedEnvironment[]; answers?: Record<string, (p: any) => unknown>; props?: Partial<SettingsModalProps> } = {}) {
  const calls: { method: string; params: unknown }[] = [];
  let rules = ["Read(~/Private/**)"];
  let secrets = [{ name: "calendar", purpose: "Read the calendar", lastUsedHere: null as number | null }];
  let muted: string[] = [];
  let notes = ["MEMORY.md", "tests.md"];
  const answers: Record<string, (p: any) => unknown> = {
    "settings.set": () => ({ applied: true }),
    "settings.icon": ({ id }) => ({ png: id === "opensky:com.example.notebook" ? PNG : null }),
    "settings.choices": () => ({ choices: Array.from({ length: 20 }, (_, i) => ({ value: i === 0 ? "a/one" : `a/m${i}`, title: i === 0 ? "One · Alpha" : `Model ${i} · Beta` })) }),
    "plugin.settings.set": () => ({ applied: false, card: "c" }),
    "plugin.remove": () => ({ applied: false, card: "c" }),
    "notify.mutes": () => ({ muted }),
    "notify.setMuted": (p) => { muted = p.muted ? [p.pluginId] : []; return { ok: true }; },
    "device.rename": () => ({ applied: true }),
    "reads.list": () => ({ rules }),
    "coding.list": () => ({ projects: [{ project: "/p/web", name: "web", file: "AGENTS.md", notes }, { project: "/p/notes", name: "notes", notes: [] }] }),
    "coding.get": ({ note }) => ({ text: note === undefined ? "Run make check." : `about ${note}` }),
    "coding.set": ({ note, text }) => { if (text === null) notes = notes.filter((n) => n !== note); return { ok: true }; },
    "reads.deny": ({ rule }) => { if (!rule.startsWith("~")) throw new Error("reads.deny: Type a folder or file, like ~/Private"); rules = [...rules, `Read(${rule})`]; return { rules }; },
    "reads.remove": ({ rule }) => { rules = rules.filter((r) => r !== rule); return { rules }; },
    "secret.saved": () => ({ secrets }),
    "secret.save": ({ name, purpose }) => { secrets = [...secrets.filter((s) => s.name !== name), { name, purpose, lastUsedHere: null }]; return { secrets }; },
    "secret.remove": ({ name }) => { secrets = secrets.filter((s) => s.name !== name); return { secrets }; },
    ...o.answers,
  };
  const environments = [{ computer: "Studio", self: true, online: true, entries: o.entries ?? ENTRIES }, ...(o.others ?? [])];
  const door = settingsDoor(async (method, params) => { calls.push({ method, params }); return answers[method]!(params); }, { environments, changed: async () => {}, ...(o.app === "moss" ? { secrets: true } : { openKey: async (id, key) => { calls.push({ method: "ui.secret", params: { id, key } }); } }) });
  const props: SettingsModalProps = { app: o.app ?? "code", section, onSection: () => {}, onClose: () => {}, onChange: () => {}, values: { ...VALUES, plugins: PLUGINS }, door, ...o.props };
  render(<SettingsModal {...props} />);
  return { calls, of: (method: string) => calls.filter((c) => c.method === method).map((c) => c.params) };
}

test("a refused save keeps the branch prefix ready to correct or send again", async () => {
  let refuse!: () => void;
  const pending = new Promise((_, reject) => { refuse = () => reject(new Error("not saved")); });
  mount("coding", { answers: { "settings.set": () => pending } });
  const field = screen.getByRole("textbox", { name: "New branches start with" }) as HTMLInputElement;
  fireEvent.change(field, { target: { value: "work/" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await settle();
  refuse();
  await settle();
  expect(field.value).toBe("work/");
  expect(field.hasAttribute("data-unsaved")).toBe(true);
  expect(screen.getByRole("alert").textContent).toContain("wasn't changed");
  expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  fireEvent.keyDown(field, { key: "Escape" });
  expect(field.value).toBe("moss/");
});

test("a settings refresh keeps typing, including edits made while an earlier save was in flight", async () => {
  const page = (value: string) => {
    const environments = [{ computer: "Studio", self: true, entries: [
      entry("coding.instructions", { title: "Instructions", kind: "text", value }),
      entry("coding.branchPrefix", { title: "Prefix", kind: "text", value }),
    ] }];
    const door = settingsDoor(async () => ({ projects: [], applied: true }), { environments, changed: async () => {} });
    return <SettingsModal section="coding" onSection={() => {}} onClose={() => {}} onChange={() => {}} values={VALUES} door={door} />;
  };
  const view = render(page("old"));
  const instructions = screen.getByRole("textbox", { name: "Instructions" }) as HTMLTextAreaElement;
  const prefix = screen.getByRole("textbox", { name: "Prefix" }) as HTMLInputElement;
  fireEvent.change(instructions, { target: { value: "sent" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  fireEvent.change(instructions, { target: { value: "still typing" } });
  fireEvent.change(prefix, { target: { value: "other/" } });
  view.rerender(page("sent"));
  await settle();
  expect([instructions.value, prefix.value]).toEqual(["still typing", "other/"]);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.keyDown(prefix, { key: "Escape" });
  expect([instructions.value, prefix.value]).toEqual(["sent", "sent"]);
  view.rerender(page("new"));
  await settle();
  expect([instructions.value, prefix.value]).toEqual(["new", "new"]);
});

test("a missing or empty list leaves a message on list-only pages", () => {
  for (const section of ["models", "telemetry"]) {
    mount(section, { entries: [] });
    expect(screen.getByRole("status").textContent).toBe("Nothing to set here yet.");
    cleanup();
  }
  const door = settingsDoor(async () => ({}), { environments: [], changed: async () => {} });
  mount("coding", { props: { door } });
  expect(screen.getByRole("alert").textContent).toContain("couldn't");
});

test("telemetry is off and its live preview takes a press", async () => {
  const { of } = mount("telemetry", { answers: { "settings.choices": () => ({ choices: [{ value: "0", title: "[]" }] }) } });
  expect(screen.getAllByRole("switch").map(b => b.getAttribute("aria-checked"))).toEqual(["false", "false", "false", "false"]);
  expect(of("settings.choices")).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Show what would be sent" }));
  await settle();
  expect(screen.getByText("[]")).toBeTruthy();
  expect(of("settings.set")).toEqual([]);
});

describe("every place is a row", () => {
  /** Rows whose page draws them from its own values: how each is found. The rest carry the entry's id (`data-item`). */
  const OWN: Record<string, () => Element | null> = {
    "devices.main": () => screen.queryAllByText(/ · Main/)[0] ?? null,
    // Its field stands under the relay's choice, with "Your own server" picked.
    "links.relayAddress": () => document.querySelector("[data-item='links.relay']"),
    "sandbox.bash": () => document.querySelector("[data-item=sandbox], [data-sandbox]"),
    "key:*": () => document.querySelector("[data-key-row]"),
    "screen.permissions": () => document.querySelector("[data-item=screen]"),
    "ui.appearance": () => screen.queryByRole("radiogroup", { name: "Light or dark" }),
    "ui.theme": () => screen.queryByRole("radiogroup", { name: "Theme" }),
    "ui.language": () => screen.queryAllByRole("button", { name: "Change" }).find(button => button.closest(".cl-settings__row")?.textContent?.includes("Language")) ?? null,
    "plugin:moss/settings.appearance.textSize": () => screen.queryByRole("radiogroup", { name: "Text size" }),
    "plugin:moss/shell.appearance.shard": () => document.querySelector("[data-item='appearance.shard']"),
    "plugin:moss/notifications.needsYou": () => screen.queryByRole("switch", { name: "When a bot needs you" }),
    "plugin:moss/notifications.agentDone": () => screen.queryByRole("switch", { name: "When a background agent finishes" }),
    "plugin:moss/notifications.sounds": () => screen.queryByRole("switch", { name: "Sounds" }),
    // A step on the phone itself has no control here: it is behind the question mark of "Phone notifications".
    "push.setup": () => { const mark = document.querySelector("[data-item='push.enabled'] [data-help-mark]")!; fireEvent.mouseEnter(mark); return document.body.textContent!.includes("Open the paired app.") ? mark : null; },
    "computer.level": () => screen.queryByRole("radiogroup", { name: "Studio's level" }) ?? screen.queryByRole("button", { name: /^Studio's level/ }),
    "tools:*": () => document.querySelector("section[data-item='moss/web']"),
    "plugin:*": () => screen.queryByRole("button", { name: "Web's settings" }),
    "opensky:*": () => document.querySelector("[data-item='opensky:com.example.notebook']"),
  };
  const push = (app: SettingsAppName) => ["enabled", "message", "agent-finished", "attention", "approvals", app === "moss" ? "bot.pip" : "session.s_1"].map((k) => ({ id: `push.${k}`, title: `Phone alerts for ${k}`, value: true }));
  const { DEFAULT_SHARD } = require("@waifucave/moss-plugin-sdk/ui") as typeof import("@waifucave/moss-plugin-sdk/ui");
  const mode = { title: "How agents reach your other environments", value: "attached", choices: [{ value: "attached", title: "Attached" }], change: "yes" };
  // The bots' panel, and the pages other plugins (or MOSS alone) draw, have their own tests.
  const ELSEWHERE = new Set(["bot", "voice", "avatar"]);
  for (const app of ["moss", "code"] as const) {
    const pages = new Map<string, string[]>();
    for (const [key, p] of Object.entries(PLACES)) {
      const at = p[app];
      if ("page" in at && !ELSEWHERE.has(at.page)) pages.set(at.page, [...(pages.get(at.page) ?? []), key]);
    }
    for (const [page, keys] of pages) {
      test(`${app}: ${page} shows ${keys.length} of them`, async () => {
        const rows = [
          ...ENTRIES,
          ...["model.titles", "model.reviewer", "model.dream", "model.cleaner"].flatMap(id => [
            entry(id, { kind: "choice", choicesFrom: id, value: "auto" }),
            entry(id + ".effort", { kind: "choice", choices: [{ value: "default", title: "Default effort" }], value: "default" }),
          ]),
          entry("model.reviewer.way", { kind: "choice", choices: [{ value: "chat", title: "Chat model" }, { value: "decisions", title: "Decision model" }], value: "decisions" }),
          entry("ui.timeZone", { kind: "choice", choicesFrom: "timeZones", value: "auto" }),
          entry("ui.deviceTimeZone", { kind: "state", change: "no", value: "Asia/Tokyo" }),
        ];
        mount(page, { app, entries: rows, props: {
          values: { ...VALUES, plugins: PLUGINS, phoneAlerts: push(app) },
          onRequestLevel: () => {}, onSetRelay: () => {}, relay: { mode: "n0" }, attach: mode, onSetAttach: () => {}, onOpenLanguage: () => {},
          shard: { value: DEFAULT_SHARD, save: async () => {} }, toolType: { ...mode, title: "Tool type" },
          keys: [{ id: "moss/model-one#0", name: "One", method: "api-key", connected: true, status: "Key saved" }], onKeySave: async () => undefined,
          tools: { plugins: [{ pluginId: "moss/web", name: "Web", server: "web", tools: [{ name: "Fetch", permission: "ask", cardRules: [] }] }] },
          sandboxCall: async () => ({ supported: true, kind: "ready", say: "Set up" }),
          screenCall: async () => ({ available: true, screenRecording: true, accessibility: true }),
        } });
        await settle();
        const fold = screen.queryByRole("button", { name: /^(Bots|Sessions)/ });
        if (fold !== null) fireEvent.click(fold);
        const shown = (key: string) => (OWN[key] !== undefined ? OWN[key]() : document.querySelector(`[data-item="${key.replace("push.session.*", "push.session.s_1").replace("push.bot.*", "push.bot.pip")}"]`)) !== null;
        expect(keys.filter((k) => !shown(k))).toEqual([]);
      });
    }
  }
});

test("a plugin's setting stands on the page its manifest names, in both apps, and not among its plugin's own", async () => {
  const row = () => document.querySelector("[data-item='plugin:moss/pill.keepOnScreen']");
  for (const app of ["moss", "code"] as const) {
    for (const [page, there] of [["appearance", true], ["notifications", false], ["models", false]] as const) {
      const { of } = mount(page, { app });
      await settle();
      expect([app, page, row() !== null]).toEqual([app, page, there]);
      if (there) {
        fireEvent.click(screen.getByRole("switch", { name: "Keep the message pill on the screen" }));
        await settle();
        expect(of("settings.set")).toEqual([{ computer: "Studio", id: "plugin:moss/pill.keepOnScreen", value: true }]);
      }
      cleanup();
    }
  }
});

test("what the desktop tells of coding sessions is one row of MOSS Code's Notifications page, and no row of MOSS's", async () => {
  const { of } = mount("notifications");
  await settle();
  const choice = within(screen.getByRole("radiogroup", { name: "Tell me about coding sessions" }));
  expect(choice.getAllByRole("radio").map((r) => [r.textContent, r.getAttribute("aria-checked")])).toEqual([["Needs me and done", "true"], ["Needs me", "false"], ["None", "false"]]);
  fireEvent.click(choice.getByRole("radio", { name: "None" }));
  await settle();
  expect(of("settings.set")).toEqual([{ computer: "Studio", id: "coding.notices", value: "none" }]);
  cleanup();
  mount("notifications", { app: "moss" });
  await settle();
  expect(document.querySelector('[data-item="coding.notices"]')).toBeNull();
});

describe("the Coding agent page", () => {
  test("the person's instructions keep their lines; Save shows once they changed", async () => {
    const { of } = mount("coding");
    await settle();
    const box = screen.getByRole("textbox", { name: "Instructions for every project" }) as HTMLTextAreaElement;
    expect([box.value, screen.queryByRole("button", { name: "Save" })]).toEqual(["Be brief.\nUse metres.", null]);
    fireEvent.change(box, { target: { value: "Be brief.\nUse feet." } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(of("settings.set")).toEqual([{ computer: "Studio", id: "coding.instructions", value: "Be brief.\nUse feet." }]);
  });

  test("Escape leaves a text that isn't kept yet as it was typed, and Settings open; Cancel takes it back", async () => {
    mount("coding");
    await settle();
    const box = screen.getByRole("textbox", { name: "Instructions for every project" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Be brief.\nUse feet." } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect([box.value, box.isConnected, document.activeElement === box]).toEqual(["Be brief.\nUse feet.", true, true]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(box.value).toBe("Be brief.\nUse metres.");
  });

  test("what other agents have set up here is looked for at the press alone; the page names the files first; only what is ticked is taken", async () => {
    const found = [{ agent: "claude-code", items: [
      { id: "i1", kind: "instructions", name: "Instructions, 3 lines" }, { id: "c1", kind: "connector", name: "issues", about: "https://mcp.example.com/mcp", asksForKey: true }, { id: "s1", kind: "skill", name: "notes", here: true }, { id: "p1", kind: "command", name: "/release" }, { id: "g1", kind: "agent", name: "reviewer" },
    ], not: [{ kind: "deny", what: "Bash(rm *)", why: "No such rules here." }, { kind: "other", what: "calendar", why: "It holds a key." }], mode: { was: "Accept edits" } }];
    const { of, calls } = mount("coding", { answers: { "others.look": () => ({ found }), "others.take": ({ ids }) => ({ done: ids.map((id: string) => ({ id, ok: true, ...(id === "c1" ? { card: "card_abcdef" } : {}) })) }) } });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Open: From other agents" }));
    await settle();
    expect(document.body.textContent).toContain("~/.claude.json");
    expect(calls.filter((c) => c.method.startsWith("takeOver"))).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Look for them" }));
    await settle();
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((b) => [b.getAttribute("aria-label"), b.checked])).toEqual([["Instructions, 3 lines", false], ["issues", false], ["/release", false], ["reviewer", false]]);
    const words = document.querySelector("[aria-label='Claude Code']")!.textContent!;
    for (const part of ["asks for its key", "Command, as a skill", "Agent"]) expect(words).toContain(part);
    expect(words.indexOf("Refuses: Bash(rm *)")).toBeGreaterThan(words.indexOf("Not taken over"));
    expect(words.indexOf("Refuses: Bash(rm *)")).toBeLessThan(words.indexOf("calendar"));
    expect(words).toContain("Connectors of single projects stay with Claude Code.");
    expect((screen.getByRole("button", { name: "Take over" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(boxes[1]!);
    fireEvent.click(screen.getByRole("button", { name: "Take over 1" }));
    await settle();
    expect(of("others.take")).toEqual([{ ids: ["c1"] }]);
    expect(screen.getByRole("group", { name: "issues" }).textContent).toContain("Look for the card to confirm.");
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
  });

  test("with nothing set up in another agent there is nothing to take over, only to look again", async () => {
    mount("coding", { answers: { "others.look": () => ({ found: [] }) } });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Open: From other agents" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Look for them" }));
    await settle();
    expect(screen.getByRole("status").textContent).toBe("Nothing found here");
    expect([screen.queryByRole("button", { name: /^Take over/ }), screen.queryByRole("button", { name: "Look again" }) !== null]).toEqual([null, true]);
  });

  test("a project opens on the file that counts and its notes; the file is changed, a note is read and removed", async () => {
    const { of } = mount("coding");
    await settle();
    expect(document.querySelector("[data-item='coding.projects']")!.textContent).toMatch(/web.*AGENTS\.md · 2 notes.*notes.*No instructions yet/s);
    fireEvent.click(screen.getByRole("button", { name: "Open: web" }));
    await settle();
    const box = screen.getByRole("textbox", { name: "web: AGENTS.md" }) as HTMLTextAreaElement;
    expect(box.value).toBe("Run make check.");
    fireEvent.change(box, { target: { value: "Run make quick." } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Open: tests.md" }));
    await settle();
    expect((screen.getByRole("textbox", { name: "tests.md" }) as HTMLTextAreaElement).value).toBe("about tests.md");
    // Remove keeps its place at the row's end while its question stands before it, so a second press there answers nothing.
    const remove = screen.getByRole("button", { name: "Remove tests.md" }) as HTMLButtonElement;
    fireEvent.click(remove);
    expect([remove.isConnected, remove.disabled, [...remove.closest(".cl-settings__row")!.querySelectorAll("button")].at(-1) === remove]).toEqual([true, true, true]);
    fireEvent.click(remove);
    expect(of("coding.set")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Remove for good" }));
    await settle();
    expect(of("coding.set")).toEqual([{ project: "/p/web", text: "Run make quick." }, { project: "/p/web", note: "tests.md", text: null }]);
    expect(screen.queryByRole("button", { name: "Open: tests.md" })).toBeNull();
  });

  test("a file that couldn't be read isn't called too long, and a note that wasn't removed says so in its row", async () => {
    let why = "no answer";
    mount("coding", { answers: { "coding.get": () => { throw new Error(why); }, "coding.set": () => { throw new Error("no answer"); } } });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Open: web" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe(S.notRead("web: AGENTS.md"));
    fireEvent.click(screen.getByRole("button", { name: "Remove tests.md" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove for good" }));
    await settle();
    expect(screen.getAllByRole("alert").map((x) => x.textContent)).toContain(S.choiceFailed("tests.md"));
    cleanup();
    why = "coding.get: AGENTS.md is too long to change here. Open the file itself.";
    mount("coding", { answers: { "coding.get": () => { throw new Error(why); } } });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Open: web" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe(S.codingTooLong);
  });

  test("MOSS's window has no such page", () => {
    mount("account", { app: "moss" });
    expect(screen.queryByRole("button", { name: "Coding agent" })).toBeNull();
  });
});

describe("OpenSky's apps", () => {
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-item="${id}"]`)!;
  for (const app of ["moss", "code"] as const) test(app + " can hide the pointer independently of the small window", async () => {
    const { of } = mount("opensky", { app });
    await settle();
    const switches = screen.getAllByRole("switch");
    const pointer = screen.getByRole("switch", { name: "Show a pointer in attached apps" });
    const small = screen.getByRole("switch", { name: "Small window while an agent uses your screen" });
    expect(switches.indexOf(pointer)).toBe(switches.indexOf(small) + 1);
    expect(pointer.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(pointer);
    await settle();
    expect(of("settings.set")).toEqual([{ computer: "Studio", id: "computer.attachedPointer", value: false }]);
    expect(small.getAttribute("aria-checked")).toBe("true");
  });

  for (const [said, shown] of [["MOSS can't use a proxy with a name and password. Type an address without them.", "MOSS can't use a proxy with a name and password. Type an address without them."], ["the link went", "Your proxy's address wasn't changed. Try again."]] as const) {
    test(`a proxy's address the engine doesn't take: ${shown}`, async () => {
      const { of } = mount("opensky", { answers: { "settings.set": () => { throw new Error(said); } } });
      await settle();
      const field = screen.getByRole("textbox", { name: "Your proxy's address" });
      fireEvent.change(field, { target: { value: "http://me:pw@proxy.test:1" } });
      fireEvent.submit(field.closest("form")!);
      await settle();
      expect(of("settings.set")).toEqual([{ computer: "Studio", id: "browser.proxyAddress", value: "http://me:pw@proxy.test:1" }]);
      expect(screen.getByRole("alert").textContent).toBe(shown);
      expect(screen.getByRole("alert").closest(".cl-settings__text")).not.toBeNull();
      // What was typed stays, to be corrected.
      expect((field as HTMLInputElement).value).toBe("http://me:pw@proxy.test:1");
    });
  }

  test("each app with its icon, its name and its three answers, the mouse and keyboard first; a press sends the new answer", async () => {
    const { of } = mount("opensky");
    await settle();
    expect([...document.querySelectorAll("[data-item^='opensky:']")].map((r) => (r as HTMLElement).dataset.item)).toEqual(["opensky:foreground", "opensky:com.example.notebook"]);
    const app = row("opensky:com.example.notebook");
    expect(app.querySelector("img")!.getAttribute("src")).toBe(`data:image/png;base64,${PNG}`);
    expect(within(app).getAllByRole("radio").map((r) => [r.textContent, r.getAttribute("aria-checked")])).toEqual([["Always allow", "true"], ["Ask", "false"], ["Refuse", "false"]]);
    expect(row("opensky:foreground").querySelector("[data-moss-icon=pointer]")).not.toBeNull();
    fireEvent.click(within(app).getByRole("radio", { name: "Refuse" }));
    await settle();
    expect(of("settings.set")).toEqual([{ computer: "Studio", id: "opensky:com.example.notebook", value: "refuse" }]);
  });

  test("one plain line before the first answer; an app with no icon shows its letter", async () => {
    mount("opensky", { entries: [RELAY] });
    await settle();
    expect(screen.getByText("The apps your bots ask to use show up here.")).toBeTruthy();
    cleanup();
    const { of } = mount("opensky", { entries: [entry("opensky:com.example.sketch", { title: "Sketchbook", kind: "choice", value: "ask", choices: APP_CHOICES })] });
    await settle();
    expect(row("opensky:com.example.sketch").querySelector(".cl-settings__app")!.textContent).toBe("S");
    expect(of("settings.icon")).toEqual([{ computer: "Studio", id: "opensky:com.example.sketch" }]);
    expect(screen.queryByText("The apps your bots ask to use show up here.")).toBeNull();
  });
});

describe("the rows", () => {
  test("the local model's download is said, not picked: what can be done about it are buttons, and removing it is asked twice", async () => {
    const { of } = mount("models");
    await settle();
    const line = document.querySelector<HTMLElement>("[data-item='model.localFiles']")!;
    expect(line.querySelector("[role=status]")!.textContent).toBe("Downloading, 42% of 1.2 GB");
    expect(line.querySelector("[role=radiogroup]")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Remove: Local model download" })); });
    expect(of("settings.set")).toEqual([]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Pause: Local model download" })); });
    expect(of("settings.set")).toEqual([{ computer: "Studio", id: "model.localFiles", value: "paused" }]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Remove it" })); });
    expect(of("settings.set")).toHaveLength(2);
    expect(of("settings.set")[1]).toMatchObject({ id: "model.localFiles", value: "removed" });
  });

  test("who may unlock this Mac stands in one row, and each is taken away with a button of its own", async () => {
    const who = entry("opensky:unlock.who", { section: "opensky", title: "May unlock this Mac", kind: "choice", value: "who", choices: [{ value: "who", title: "Juniper, Notes" }, { value: "bot:juniper", title: "Remove Juniper" }, { value: "session:s_notes", title: "Remove Notes" }], belongs: "computer" });
    const { of } = mount("opensky", { entries: [...ENTRIES, who] });
    await settle();
    const line = document.querySelector<HTMLElement>("[data-item='opensky:unlock.who']")!;
    expect([line.querySelector("[role=status]")!.textContent, line.querySelector("[role=radiogroup]")]).toEqual(["Juniper, Notes", null]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Remove Notes: May unlock this Mac" })); });
    expect(of("settings.set")).toEqual([{ computer: "Studio", id: "opensky:unlock.who", value: "session:s_notes" }]);
  });

  test("the bots that may answer macOS stand in such a row too, each with a button that takes it away", async () => {
    const who = entry("opensky:question.who", { section: "opensky", title: "May answer macOS", kind: "choice", value: "who", choices: [{ value: "who", title: "Juniper" }, { value: "bot:juniper", title: "Remove Juniper" }], belongs: "computer" });
    const { of } = mount("opensky", { entries: [...ENTRIES, who] });
    await settle();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Remove Juniper: May answer macOS" })); });
    expect(of("settings.set")).toEqual([{ computer: "Studio", id: "opensky:question.who", value: "bot:juniper" }]);
  });

  test("where the download stands is said beside its buttons in a few words, and under the row's name when it is a sentence", async () => {
    const at = (title: string, button: string) => mount("models", { entries: ENTRIES.map((e) => e.id !== "model.localFiles" ? e : { ...e, value: "stopped", choices: [{ value: "stopped", title }, { value: "on", title: button }] }) });
    for (const [title, under, button] of [["Paused, 42% of 1.2 GB", false, "Try again"], ["On this environment, 1.2 GB", true, "No room for both: remove it and download again"], ["It can't be saved in /Users/sam/.moss/run/local-model. See whether that disk works and MOSS may write there.", true, "Try again"]] as const) {
      at(title, button);
      await settle();
      const line = document.querySelector<HTMLElement>("[data-item='model.localFiles']")!, said = line.querySelectorAll("[role=status]");
      expect([said.length, said[0]!.textContent, said[0]!.closest(".cl-settings__text") !== null]).toEqual([1, title, under]);
      cleanup();
    }
  });

  test("no room for a second copy: Download again says so on its button, asks, and goes back with his yes", async () => {
    const { of } = mount("models", { entries: ENTRIES.map((e) => e.id !== "model.localFiles" ? e : { ...e, value: "here", choices: [
      { value: "here", title: "On this environment, 1.2 GB" }, { value: "again", title: "No room for both: remove it and download again", confirm: true as const }, { value: "removed", title: "Remove" }] }) });
    await settle();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "No room for both: remove it and download again: Local model download" })); });
    expect(of("settings.set")).toEqual([]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Remove it" })); });
    expect(of("settings.set")).toEqual([{ computer: "Studio", id: "model.localFiles", value: "again", confirmed: true }]);
  });

  test("the default model is said by its name; Change opens a search over the models, and a pick goes back as the entry's", async () => {
    const { of } = mount("models");
    await settle();
    const row = document.querySelector<HTMLElement>("[data-item='model.default']")!;
    expect(row.textContent).toContain("One · Alpha");
    fireEvent.click(within(row).getByRole("button", { name: "Change" }));
    expect(within(screen.getByRole("radiogroup", { name: "Default model" })).getAllByRole("radio")).toHaveLength(12);
    expect(screen.getByText("8 more: type to find one.")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "Find: Default model" }), { target: { value: "beta 17" } });
    fireEvent.click(screen.getByRole("radio", { name: "Model 17 · Beta" }));
    await settle();
    expect(of("settings.set")).toEqual([{ computer: "Studio", id: "model.default", value: "a/m17" }]);
  });

  test("models that couldn't be read aren't called missing; Change reads them again", async () => {
    let there = false;
    const { of } = mount("models", { answers: { "settings.choices": () => { if (!there) throw new Error("no answer"); return { choices: [{ value: "a/one", title: "One" }, { value: "a/two", title: "Two" }] }; } } });
    await settle();
    const open = () => document.querySelector<HTMLElement>("[data-item='model.default'] [data-pick-open]")!;
    fireEvent.click(open());
    await settle();
    expect(document.querySelector("[data-pick='model.default']")!.textContent).toBe(S.choicesUnread);
    fireEvent.click(open());
    there = true;
    fireEvent.click(open());
    await settle();
    fireEvent.click(document.querySelector("[data-pick='model.default'] [data-value='a/two']")!);
    await settle();
    expect(of("settings.set")).toEqual([{ computer: "Studio", id: "model.default", value: "a/two" }]);
  });

  test("a change the engine refuses in a sentence says that sentence", async () => {
    mount("models", { answers: { "settings.set": () => { throw new Error("settings.set: Choose an available model."); } } });
    await settle();
    fireEvent.click(document.querySelector("[data-item='model.default'] [data-pick-open]")!);
    await settle();
    fireEvent.click(document.querySelector("[data-pick='model.default'] [data-value='a/m3']")!);
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("Choose an available model.");
  });

  test("a choice with many of its own opens the same search: a letter is found and picked", async () => {
    const letters = ["off", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((k) => ({ value: k, title: k === "off" ? "Off" : k }));
    const { of } = mount("appearance", { entries: [entry("ui.newSessionKey", { title: "Key for a new session", kind: "choice", choices: letters, value: "N" })] });
    await settle();
    const row = document.querySelector<HTMLElement>("[data-item='ui.newSessionKey']")!;
    expect(row.textContent).toContain("N");
    fireEvent.click(within(row).getByRole("button", { name: "Change" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Find: Key for a new session" }), { target: { value: "j" } });
    fireEvent.click(screen.getByRole("radio", { name: "J" }));
    await settle();
    expect(of("settings.set")).toEqual([{ computer: "Studio", id: "ui.newSessionKey", value: "J" }]);
    expect(of("settings.choices")).toEqual([]);
  });

  test("two models of one name each say their id; the others don't", async () => {
    mount("models", { answers: { "settings.choices": () => ({ choices: [{ value: "a/one", title: "One · Alpha" }, { value: "a/two-1", title: "Two · Alpha" }, { value: "a/two-2", title: "Two · Alpha" }] }) } });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(within(screen.getByRole("radiogroup", { name: "Default model" })).getAllByRole("radio").map((r) => r.textContent)).toEqual(["One · Alpha", "Two · Alphatwo-1", "Two · Alphatwo-2"]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find: Default model" }), { target: { value: "alpha two-2" } });
    expect(screen.queryAllByRole("radio").filter(r => r.closest(".cl-settings__pick")).map(r => r.getAttribute("data-value"))).toEqual(["a/two-2"]);
  });

  test("a change that isn't taken goes back to what holds and says so", async () => {
    mount("models", { answers: { "settings.set": () => { throw new Error("no"); } } });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    fireEvent.click(screen.getByRole("radio", { name: "Model 1 · Beta" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("Default model wasn't changed. Try again.");
    expect(document.querySelector("[data-item='model.default']")!.textContent).toContain("One · Alpha");
  });

  test("a plugin's Settings: its fields, each kept with Save; one that decides what it reaches goes to the engine's card", async () => {
    const { of } = mount("plugins");
    fireEvent.click(screen.getByRole("button", { name: "Web's settings" }));
    await settle();
    const text = screen.getByRole("textbox", { name: "Blocked domains" });
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.change(text, { target: { value: "a.test, b.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    // Out of its bounds there is nothing to save.
    fireEvent.change(screen.getByRole("spinbutton", { name: "Largest video" }), { target: { value: "101" } });
    expect(of("settings.set")).toEqual([{ computer: "Studio", id: "plugin:moss/web.blockedDomains", value: "a.test, b.test" }]);
    // Bundled with MOSS: nothing to remove or to mute.
    expect(screen.queryByRole("switch", { name: "Notifications" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Push's settings" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Push address" }), { target: { value: "https://other.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(of("plugin.settings.set")).toEqual([{ id: "moss/push", key: "origin", value: "https://other.example.test" }]);
    expect(screen.getByText("Look for the card to confirm.")).toBeTruthy();
  });

  test("an added plugin is muted and removed there; its key opens the app's own dialog, or is typed once and never drawn", async () => {
    const code = mount("plugins");
    fireEvent.click(screen.getByRole("button", { name: "Weather's settings" }));
    await settle();
    fireEvent.click(screen.getByRole("switch", { name: "Notifications" }));
    await settle();
    expect(code.of("notify.setMuted")).toEqual([{ pluginId: "weather", muted: true }]);
    expect(screen.getByRole("switch", { name: "Notifications" }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    await settle();
    expect(code.of("plugin.remove")).toEqual([{ id: "weather" }]);
    expect(code.of("ui.secret")).toEqual([{ id: "weather", key: "token" }]);
    cleanup();
    const moss = mount("plugins", { app: "moss" });
    fireEvent.click(screen.getByRole("button", { name: "Weather's settings" }));
    await settle();
    const field = screen.getByLabelText("Token", { selector: "input" }) as HTMLInputElement;
    expect([field.type, field.value]).toEqual(["password", ""]);
    fireEvent.change(field, { target: { value: "dummy-value" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(moss.of("settings.set")).toEqual([{ computer: "Studio", id: "plugin:weather.token", value: "dummy-value" }]);
    expect((screen.getByLabelText("Token", { selector: "input" }) as HTMLInputElement).value).toBe("");
  });

  test("the model providers fold into one row, and the search finds a setting by its own words", async () => {
    mount("plugins");
    expect(screen.queryByText("One")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Model providers/ }));
    expect(screen.getByText("One")).toBeTruthy();
    fireEvent.change(screen.getAllByRole("searchbox")[0]!, { target: { value: "blocked dom" } });
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Plugins"]);
    fireEvent.change(screen.getAllByRole("searchbox")[0]!, { target: { value: "default model" } });
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Models"]);
  });
});

describe("private files", () => {
  test("listed by their place, added by a path and removed at the press; a word that is no place says what to type", async () => {
    const { of } = mount("privacy");
    await settle();
    expect(screen.getByText("~/Private")).toBeTruthy();
    const field = screen.getByRole("textbox", { name: "Folder or file" });
    fireEvent.change(field, { target: { value: "Private" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("Type a folder or file, like ~/Private.");
    fireEvent.change(field, { target: { value: "~/taxes.pdf" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await settle();
    expect(screen.getByText("~/taxes.pdf")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove ~/Private" }));
    await settle();
    expect(of("reads.remove")).toEqual([{ rule: "Read(~/Private/**)" }]);
    expect(screen.queryByText("~/Private")).toBeNull();
  });

  test("a place that couldn't be kept isn't called a wrong one, and a list that couldn't be read says so", async () => {
    mount("privacy", { answers: { "reads.deny": () => { throw new Error("reads.deny: the rules file couldn't be read"); } } });
    await settle();
    fireEvent.change(screen.getByRole("textbox", { name: "Folder or file" }), { target: { value: "~/taxes" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe(S.choiceFailed(S.section.privacy));
    expect((screen.getByRole("textbox", { name: "Folder or file" }) as HTMLInputElement).value).toBe("~/taxes");
    cleanup();
    mount("privacy", { answers: { "reads.list": () => { throw new Error("no answer"); } } });
    await settle();
    expect(screen.getByRole("status").textContent).toBe(S.notRead(S.section.privacy));
  });

  test("one removed with the pointer keeps its place, greyed, until the pointer leaves the list: the next isn't under a second press", async () => {
    const { of } = mount("privacy");
    await settle();
    fireEvent.change(screen.getByRole("textbox", { name: "Folder or file" }), { target: { value: "~/taxes.pdf" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await settle();
    const row = (place: string) => screen.getByRole("button", { name: `Remove ${place}` }) as HTMLButtonElement;
    const first = row("~/Private");
    fireEvent.click(first, { detail: 1 });
    await settle();
    expect([first.isConnected, first.disabled, row("~/taxes.pdf").disabled]).toEqual([true, true, false]);
    fireEvent.click(first, { detail: 2 });
    fireEvent.pointerMove(row("~/taxes.pdf"));
    await settle();
    expect([of("reads.remove"), first.isConnected]).toEqual([[{ rule: "Read(~/Private/**)" }], true]);
    fireEvent.pointerMove(document.body);
    await settle();
    expect([screen.queryByText("~/Private"), row("~/taxes.pdf").disabled]).toEqual([null, false]);
  });

  test("a rule reads as the place it names", () => {
    expect(["Read(~/Private/**)", "Read(//opt/keys/**)", "Read(//C:/Keys/**)", "Read(**/.env)", "Read(~/a\\\\[b\\\\].txt)", "Read"].map(rulePlace)).toEqual(["~/Private", "/opt/keys", "C:/Keys", "**/.env", "~/a[b].txt", "Every file"]);
    expect(["accountId", "resource", "Blocked domains", "API"].map(fieldWords)).toEqual(["Account id", "Resource", "Blocked domains", "API"]);
  });
});

test("the Escape that only cancels a conversion leaves a Settings field and the secret's form as typed", async () => {
  mount("coding");
  await settle();
  const prefix = screen.getByRole("textbox", { name: "New branches start with" }) as HTMLInputElement;
  fireEvent.change(prefix, { target: { value: "しごと/" } });
  fireEvent.keyDown(prefix, { key: "Escape", isComposing: true });
  fireEvent.keyDown(prefix, { key: "Escape", keyCode: 229 });
  expect(prefix.value).toBe("しごと/");
  cleanup();
  mount("keys", { app: "moss", props: { keys: [], onKeySave: async () => undefined } });
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Add a secret" }));
  const purpose = screen.getByLabelText("What it is for") as HTMLInputElement;
  fireEvent.change(purpose, { target: { value: "メール" } });
  fireEvent.keyDown(purpose, { key: "Escape", isComposing: true });
  fireEvent.keyDown(purpose, { key: "Escape", keyCode: 229 });
  expect((screen.getByLabelText("What it is for") as HTMLInputElement).value).toBe("メール");
});

describe("saved secrets (MOSS)", () => {
  test("listed by name and purpose, added and replaced through a private field, removed after a second press; never on MOSS Code", async () => {
    const { of } = mount("keys", { app: "moss", props: { keys: [], onKeySave: async () => undefined } });
    await settle();
    expect(screen.getByText("Read the calendar")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add a secret" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "two words" } });
    expect(screen.getByRole("alert").textContent).toBe("A name has letters, numbers, dots and dashes only.");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "mail" } });
    fireEvent.change(screen.getByLabelText("What it is for"), { target: { value: "Send mail" } });
    expect((screen.getByLabelText("Secret") as HTMLInputElement).type).toBe("password");
    fireEvent.change(screen.getByLabelText("Secret"), { target: { value: "dummy-value" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(of("secret.save")).toEqual([{ name: "mail", purpose: "Send mail", value: "dummy-value" }]);
    expect(document.body.innerHTML).not.toContain("dummy-value");
    fireEvent.click(screen.getByRole("button", { name: "Remove calendar" }));
    expect(of("secret.remove")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Remove for good" }));
    await settle();
    expect(of("secret.remove")).toEqual([{ name: "calendar" }]);
    expect(screen.queryByText("calendar")).toBeNull();
    cleanup();
    mount("keys", { props: { keys: [], onKeySave: async () => undefined } });
    await settle();
    expect(screen.queryByText("Saved secrets")).toBeNull();
  });
});

describe("devices", () => {
  const laptop: ListedEnvironment = { computer: "Laptop", self: false, online: true, entries: [{ ...RELAY }, entry("computer.level", { kind: "choice" }), entry("coding.toolType", { belongs: "person" })] };

  test("a device is renamed in its row", async () => {
    const { of } = mount("devices");
    fireEvent.click(screen.getByRole("button", { name: "Rename iPhone" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Rename iPhone" }), { target: { value: "Pocket" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(of("device.rename")).toEqual([{ id: "d3", name: "Pocket" }]);
  });

  test("partial settings lists announce which environment is affected", () => {
    const partial = entry("settings.partial", { kind: "state", change: "no" });
    mount("devices", { entries: [partial, ...ENTRIES], others: [{ ...laptop, entries: [partial, ...laptop.entries] }] });
    expect(screen.getByText("This list is too long to show every setting.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Laptop's settings" }));
    expect(screen.getByText(/Some settings are missing from this copy/)).toBeTruthy();
  });

  test("another environment that is on opens its own settings, and a change goes to it; one that is off has none", async () => {
    const { of } = mount("devices", { others: [laptop] });
    fireEvent.click(screen.getByRole("button", { name: "Laptop's settings" }));
    // Its own alone: what is yours is the same everywhere, and its level is on Approval level.
    expect([...document.querySelectorAll("[data-item]")].map((e) => (e as HTMLElement).dataset.item)).toEqual(["links.relay"]);
    fireEvent.click(screen.getByRole("radio", { name: "None" }));
    await settle();
    expect(of("settings.set")).toEqual([{ computer: "Laptop", id: "links.relay", value: "off" }]);
    cleanup();
    mount("devices", { others: [{ ...laptop, online: false }] });
    expect(screen.queryByRole("button", { name: "Laptop's settings" })).toBeNull();
  });
});

test("a list that could not be loaded shows its limit instead of an empty search", async () => {
  const why = "This list has more than 10,000 choices. Disable some plugins to shorten it.";
  mount("models", { entries: [entry("model.default", { kind: "choice", choicesFrom: "models" })], answers: { "settings.choices": () => { throw new Error(why); } } });
  await settle();
  fireEvent.click(document.querySelector<HTMLButtonElement>("[data-pick-open]")!);
  expect(screen.getByRole("alert").textContent).toBe(why);
});

test("beside a list that isn't complete what he typed can be taken; one that is complete offers only what is on it; a value that isn't on it is shown as it is", async () => {
  const voice = (value: string) => entry("model.default", { title: "Voice", kind: "choice", choicesFrom: "plugin:moss/voice.voice", value, belongs: "person" });
  const choices = [{ value: "clara", title: "Clara" }, { value: "bo", title: "Bo" }];
  for (const more of [true, undefined]) {
    const { of } = mount("models", { entries: [voice("7f/own-voice")], answers: { "settings.choices": () => ({ choices, ...(more ? { more } : {}) }) } });
    await settle();
    expect(document.body.textContent).toContain("7f/own-voice");
    fireEvent.click(document.querySelector<HTMLButtonElement>("[data-pick-open]")!);
    const type = (value: string) => fireEvent.change(screen.getByRole("searchbox", { name: "Find: Voice" }), { target: { value } });
    type("Clara");
    expect(screen.queryByRole("button", { name: "Use “Clara”" })).toBeNull();
    type(" 声の id ");
    const own = screen.queryByRole("button", { name: "Use “声の id”" });
    expect(own !== null).toBe(more === true);
    expect(screen.queryByText("Nothing matches.") !== null).toBe(more !== true);
    if (own !== null) { fireEvent.click(own); await settle(); }
    expect(of("settings.set")).toEqual(more ? [{ computer: "Studio", id: "model.default", value: "声の id" }] : []);
    cleanup();
  }
});

test("a named list can offer a reset independently of typed choices", async () => {
  const voice = entry("model.default", { title: "Voice", kind: "choice", choicesFrom: "plugin:moss/voice.voice", value: "clara", belongs: "person" });
  const { of } = mount("models", { entries: [voice], answers: { "settings.choices": () => ({ choices: [{ value: "clara", title: "Clara" }], reset: true }) } });
  await settle();
  fireEvent.click(document.querySelector<HTMLButtonElement>("[data-pick-open]")!);
  fireEvent.click(screen.getByRole("button", { name: "Use default" }));
  await settle();
  expect(of("settings.set")).toEqual([{ computer: "Studio", id: "model.default", value: null }]);
});
