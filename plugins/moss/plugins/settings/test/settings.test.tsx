import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { DEFAULT_SHARD } from "@waifucave/moss-plugin-sdk/ui";
import { filesOf } from "../client/copying";
import { LanguageChooser } from "../client/LanguageChooser";
import { SECTIONS, SettingsModal, sectionsMatching } from "../client/SettingsModal";
import { type SettingsDoor, toolsView } from "../client/door";
import type { SettingsModalProps } from "../client/types";
import { connectorAnswer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { LANGUAGES, VALUES } from "../gallery/fixtures";
import { S } from "../client/strings";

afterEach(cleanup);

function setup(props: Partial<SettingsModalProps> = {}) {
  const h = {
    onSection: mock((_s: string) => undefined),
    onClose: mock(() => undefined),
    onChange: mock((_p: string, _v: unknown) => undefined),
    onOpenLanguage: mock(() => undefined),
    onRemoveDevice: mock((_id: string) => undefined),
    onRequestLevel: mock((_c: string, _l: string) => undefined),
    onOpenPluginLogs: mock((_id: string) => undefined),
  };
  const all: SettingsModalProps = { section: "appearance", values: VALUES, ...h, ...props };
  const { rerender } = render(<SettingsModal {...all} />);
  return { ...h, props: all, rerender };
}

describe("the settings window", () => {
  test("a dialog with every section listed; a section opens its page; Escape closes", () => {
    const h = setup();
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const nav = screen.getByRole("navigation", { name: "Sections" });
    // Keys and sign-ins, Models, OpenSky, Private files, Telemetry and the coding agent are listed only where the host gives their doors (their own tests).
    expect(within(nav).getAllByRole("tab")).toHaveLength(SECTIONS.length - 6);
    expect(within(nav).getAllByRole("tab").map((b) => b.textContent)).toEqual([
      "Account", "Appearance", "Notifications", "Devices", "Plugins", "Tools", "Approval level",
    ]);
    expect(within(nav).getByRole("tab", { name: "Appearance" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(within(nav).getByRole("tab", { name: "Approval level" }));
    expect(h.onSection).toHaveBeenCalledWith("levels");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });

  test("Escape that only cancels a word's conversion, in the search or on a page, leaves Settings open", () => {
    const h = setup();
    const search = screen.getByRole("searchbox");
    fireEvent.keyDown(search, { key: "Escape", isComposing: true });
    fireEvent.keyDown(search, { key: "Escape", keyCode: 229 });
    expect(h.onClose).toHaveBeenCalledTimes(0);
    fireEvent.keyDown(search, { key: "Escape" });
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });

  test("Tools and the bundled plugin tabs have distinct drawings, including when a title changes", () => {
    const rows = [
      ["moss/character", "Avatar", "character"], ["moss/voice", "Voice", "microphone"],
      ["moss/usage", "Numbers", "chart"], ["moss/delegation", "Other apps", "link"], ["other", "Other", "plugin"],
      ["creative", "Design", "design"], ["scene", "3D", "cube"], ["media", "Video", "video"], ["office", "Sheets", "sheet"],
      ["moss/browser", "Browser", "browser"],
    ] as const;
    setup({ extraSections: rows.map(([id, title]) => ({ id: id + "#settings", title, render: () => null })) });
    const mark = (name: string) => screen.getByRole("tab", { name }).querySelector("svg")?.getAttribute("data-moss-icon");
    expect(mark("Tools")).toBe("tools");
    for (const [, title, icon] of rows) expect(mark(title)).toBe(icon);
  });

  test("MOSS Code's Settings is a window: its name and a cross in its head, a line between the groups and no words over them, no title over a page", () => {
    const h = setup({ section: "appearance" });
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    expect([dialog.hasAttribute("data-code-settings"), dialog.hasAttribute("data-app-settings")]).toEqual([true, false]);
    expect([...document.querySelectorAll(".cl-settings__group, .cl-settings__page-title, .cl-settings__back")]).toEqual([]);
    expect([...document.querySelectorAll("[data-group-end]")].map((el) => el.textContent)).toEqual(["Account", "Notifications", "Plugins"]);
    const cross = screen.getByRole("button", { name: "Close settings" });
    expect([cross.textContent, cross.closest("header") !== null]).toEqual(["", true]);
    fireEvent.click(cross);
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });

  test("a provider reached with the MOSS account is the first to add: a few words under its name, the rest behind its question mark; on, neither", () => {
    const key = { id: "a", name: "Alpha", method: "api-key" as const, connected: false, status: "" };
    const cloud = { id: "m", name: "MOSS Cloud", method: "core" as const, connected: false, status: "", byAccount: { signedIn: false, waiting: false } };
    const h = setup({ section: "keys", keysListed: true, keys: [key, cloud] });
    fireEvent.click(document.querySelector("[data-keys-add-open]")!);
    expect([...document.querySelectorAll("[data-key-row]")].map((r) => r.getAttribute("data-key-row"))).toEqual(["m", "a"]);
    const row = () => document.querySelector<HTMLElement>('[data-key-row="m"]')!;
    expect(row().querySelector(".cl-settings__text")!.textContent).toBe("MOSS CloudFree with your MOSS account.");
    expect(document.querySelector('[data-key-row="a"] [data-help-mark]')).toBeNull();
    fireEvent.click(row().querySelector("[data-help-mark] button")!);
    expect(row().querySelector("[data-help-text]")!.textContent).toBe(S.keysByAccountHelp);
    h.rerender(<SettingsModal {...h.props} keys={[key, { ...cloud, connected: true, status: "Sam", byAccount: undefined }]} />);
    expect(row().querySelector(".cl-settings__text")!.textContent).toBe("MOSS CloudSam");
  });

  test("signing in from that provider's row is one call that names the row; what the account's sign-in says stands on the row", () => {
    const cloud = { id: "moss/cloud#0", name: "MOSS Cloud", method: "core" as const, connected: false, status: "", byAccount: { signedIn: false, waiting: false } };
    const onSignIn = mock(() => {}), onKeySignIn = mock(async () => undefined);
    const account = { signedIn: false, waiting: false, busy: false, onSignIn, onSignOut: () => {} };
    const h = setup({ section: "keys", keysListed: true, keys: [cloud], account, onKeySignIn });
    fireEvent.click(document.querySelector("[data-keys-add-open]")!);
    fireEvent.click(document.querySelector("[data-key-use=google]")!);
    expect(onSignIn.mock.calls as unknown[]).toEqual([["google", "moss/cloud#0"]]);
    expect(onKeySignIn).toHaveBeenCalledTimes(0);
    h.rerender(<SettingsModal {...h.props} account={{ ...account, note: "MOSS Cloud isn't open to this account yet." }} />);
    expect(document.querySelector("[data-key-row] [role=status]")?.textContent).toBe("MOSS Cloud isn't open to this account yet.");
  });

  test("a press beside the window closes it, one inside does not; with something typed and not kept it stays, and the field has the focus", () => {
    const onClose = mock(() => {});
    render(<div className="cl-window__dialog" data-testid="beside"><SettingsModal section="keys" onSection={() => {}} onClose={onClose} values={VALUES} onChange={() => {}} keysListed
      keys={[{ id: "a", name: "Alpha", method: "api-key", connected: true, status: "Key saved" }]} onKeySave={async () => undefined} /></div>);
    const beside = screen.getByTestId("beside");
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(onClose).toHaveBeenCalledTimes(0);
    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    const field = document.querySelector<HTMLInputElement>("[data-key-field]")!;
    fireEvent.change(field, { target: { value: "typed" } });
    // The press is stopped there, or the browser would move the focus away again.
    expect(fireEvent.mouseDown(beside)).toBe(false);
    expect([onClose.mock.calls.length, document.activeElement === field]).toEqual([0, true]);
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(0);
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.mouseDown(beside);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("the shard is edited inside Settings: the list stays, and Cancel or Escape goes back to Appearance", () => {
    const h = setup({ section: "appearance", shard: { value: DEFAULT_SHARD, save: async () => {} } });
    const edit = () => fireEvent.click(screen.getByRole("button", { name: "Edit shard" }));
    edit();
    expect([screen.queryByRole("group", { name: "Shard creator" }) !== null, screen.getByRole("tab", { name: "Appearance" }).getAttribute("aria-selected")]).toEqual([true, "true"]);
    fireEvent.keyDown(screen.getByRole("group", { name: "Shard creator" }), { key: "Escape" });
    expect([screen.queryByRole("group", { name: "Shard creator" }), h.onClose.mock.calls.length]).toEqual([null, 0]);
    edit();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Edit shard" })).toBeTruthy();
  });

  test("MOSS: search keeps matching groups, including plugin pages, and Back returns to the app", () => {
    const h = setup({ app: "moss", extraSections: [{ id: "usage#settings", title: "Usage", render: () => null }] });
    const headings = () => [...document.querySelectorAll(".cl-settings__group")].map(el => el.textContent);
    expect(headings()).toEqual(["Account", "App", "Data & privacy", "Integrations", "Plugin settings"]);
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "privacy" } });
    expect(headings()).toEqual(["Data & privacy"]);
    expect(screen.getAllByRole("tab").map(el => el.textContent)).toEqual(["Approval level"]);
    fireEvent.change(search, { target: { value: "usage" } });
    expect(headings()).toEqual(["Plugin settings"]);
    fireEvent.click(screen.getByRole("tab", { name: "Usage" }));
    expect(h.onSection).toHaveBeenCalledWith("usage#settings");
    expect(screen.getByRole("button", { name: "Close settings" }).textContent).toBe("Back to app");
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });

  test("the sections are a tablist: only the open tab is in the Tab order, and an arrow key moves to the next tab and opens it", () => {
    const h = setup();
    const list = screen.getByRole("tablist", { name: "Sections" });
    expect(list.getAttribute("aria-orientation")).toBe("vertical");
    const open = within(list).getByRole("tab", { name: "Appearance" });
    expect([open.getAttribute("aria-selected"), open.tabIndex]).toEqual(["true", 0]);
    expect(within(list).getByRole("tab", { name: "Account" }).tabIndex).toBe(-1);
    expect(screen.getByRole("tabpanel", { name: "Appearance" }).id).toBe(open.getAttribute("aria-controls")!);
    open.focus();
    fireEvent.keyDown(open, { key: "ArrowDown" });
    expect(h.onSection).toHaveBeenLastCalledWith("notifications");
    expect(document.activeElement?.textContent).toBe("Notifications");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(h.onSection).toHaveBeenLastCalledWith("account");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(h.onSection).toHaveBeenLastCalledWith("levels");
  });

  test("the search box keeps sections whose name or settings match", () => {
    expect(sectionsMatching("logs")).toEqual(["plugins"]);
    expect(sectionsMatching("lang")).toEqual(["appearance"]);
    expect(sectionsMatching("")).toEqual([...SECTIONS]);
    setup();
    const search = screen.getByRole("searchbox", { name: "Find a setting" });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "sounds" } });
    expect(within(screen.getByRole("navigation")).getAllByRole("tab").map((b) => b.textContent)).toEqual(["Notifications"]);
  });

  test("how agents reach other environments is drawn from the list entry it is given, in Devices, and a pick goes back as that choice", () => {
    const onSetAttach = mock((_v: string) => undefined);
    setup({
      section: "devices",
      attach: { title: "How agents reach your other environments", help: "Attached: one at a time. By folder (Beta 1): by folder.", value: "attached", choices: [{ value: "attached", title: "Attached" }, { value: "by-folder", title: "By folder (Beta 1)" }], change: "yes" },
      onSetAttach,
    });
    const group = screen.getByRole("radiogroup", { name: "How agents reach your other environments" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Attached", "By folder (Beta 1)"]);
    expect(within(group).getByRole("radio", { name: "Attached" }).getAttribute("aria-checked")).toBe("true");
    // The extras sit behind the question mark, not under the title.
    const row = document.querySelector<HTMLElement>("[data-item='computers.mode']")!;
    fireEvent.click(within(row).getByRole("button", { name: "More about this" }));
    expect(screen.getByRole("tooltip").textContent).toContain("Attached: one at a time");
    fireEvent.click(within(group).getByRole("radio", { name: "By folder (Beta 1)" }));
    expect(onSetAttach).toHaveBeenCalledTimes(1);
    expect(onSetAttach).toHaveBeenLastCalledWith("by-folder");
    cleanup();
    // Where the caller may not change it, the choice in force is said, not drawn as a choice.
    setup({
      section: "devices",
      attach: { title: "How agents reach your other environments", value: "by-folder", choices: [{ value: "attached", title: "Attached" }, { value: "by-folder", title: "By folder (Beta 1)" }], change: "no" },
      onSetAttach,
    });
    expect(screen.queryByRole("radiogroup", { name: "How agents reach your other environments" })).toBeNull();
    expect(screen.getByText("By folder (Beta 1)")).toBeTruthy();
  });

  test("coding tool type has its own choice independent of attachment", () => {
    const onSetToolType = mock((_v: string) => undefined);
    setup({ section: "coding.toolType", toolType: { title: "Tool type", value: "normal", change: "yes",
      choices: [{ value: "normal", title: "Normal tools" }, { value: "script", title: "Script tool" }] }, onSetToolType });
    const group = screen.getByRole("radiogroup", { name: "Tool type" });
    expect(within(group).getByRole("radio", { name: "Normal tools" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(group).getByRole("radio", { name: "Script tool" }));
    expect(onSetToolType).toHaveBeenLastCalledWith("script");
  });

  test("a long theme list cannot grow above a live text size choice", () => {
    const h = setup({ values: { ...VALUES, themes: [] }, waitingForThemes: true });
    expect(screen.queryByRole("radiogroup", { name: "Text size" }) === null).toBe(true);
    const themes = Array.from({ length: 6 }, (_, i) => ({ id: String(i), name: "Theme " + i }));
    h.rerender(<SettingsModal {...h.props} waitingForThemes={false} values={{ ...VALUES, themes }} />);
    expect(within(screen.getByRole("radiogroup", { name: "Theme" })).getAllByRole("radio")).toHaveLength(6);
    expect(screen.getByRole("radiogroup", { name: "Text size" })).toBeTruthy();
  });

  test("find the terminal, version, settings file and app icon by their labels", () => {
    setup({ app: "moss" });
    for (const [word, section] of [["terminal", "Account"], ["version", "Account"], ["app icon", "Appearance"]] as const) {
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: word } });
      expect(screen.getByRole("tab", { name: section })).toBeTruthy();
    }
    expect(sectionsMatching("settings file")).toContain("account");
  });

  test("every plain control sends its change through one door", () => {
    const h = setup();
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(h.onChange).toHaveBeenLastCalledWith("appearance.theme", "dark");
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Theme" })).getByRole("radio", { name: "Alpha's tab" }));
    expect(h.onChange).toHaveBeenLastCalledWith("theme", "alpha-tab");
    cleanup();
    const n = setup({ section: "notifications" });
    fireEvent.click(screen.getByRole("switch", { name: "Sounds" }));
    expect(n.onChange).toHaveBeenLastCalledWith("notifications.sounds", true);
  });

  test("a gated choice is buttons in the page, never a select: it goes at the press, whenever the control was shown", () => {
    const realNow = Date.now;
    let at = realNow();
    Date.now = () => at;
    try {
      const h = setup();
      expect(document.querySelector("select")).toBeNull();
      at += 5_000; // well past a second since the control was drawn
      const group = screen.getByRole("radiogroup", { name: "Theme" });
      expect(within(group).getAllByRole("radio").map((r) => r.tagName)).toEqual(within(group).getAllByRole("radio").map(() => "BUTTON"));
      fireEvent.click(within(group).getByRole("radio", { name: "Alpha's tab" }));
      expect(h.onChange.mock.calls.filter((c) => c[0] === "theme")).toEqual([["theme", "alpha-tab"]]);
      // The one that holds is marked; pressing it again sends nothing.
      const current = within(group).getByRole("radio", { checked: true });
      fireEvent.click(current);
      expect(h.onChange.mock.calls.filter((c) => c[0] === "theme")).toHaveLength(1);
      // Keys: an arrow moves between the options; the press (Enter or Space is the button's click) chooses.
      (current as HTMLElement).focus();
      fireEvent.keyDown(group, { key: "ArrowRight" });
      expect(document.activeElement).not.toBe(current);
      expect(document.activeElement?.getAttribute("role")).toBe("radio");
      cleanup();
      const l = setup({ section: "levels" });
      expect(document.querySelector("select")).toBeNull();
      at += 5_000;
      fireEvent.click(screen.getByRole("button", { name: /^Studio's level/ }));
      fireEvent.click(within(screen.getByRole("radiogroup", { name: "Studio's level" })).getByRole("radio", { name: "Fully automatic" }));
      expect(l.onRequestLevel.mock.calls).toEqual([["Studio", "automatic"]]);
    } finally {
      Date.now = realNow;
    }
  });

  test("plugins show their state, their OKs and their logs (spec §5.8)", () => {
    const h = setup({ section: "plugins" });
    const weather = screen.getByRole("group", { name: "Weather routine" });
    expect(weather.textContent).toContain("Waits for your OK");
    expect(weather.textContent).toContain("Reaches api.weather.example");
    expect(screen.getByRole("group", { name: "Story mode" }).textContent).toContain("Stopped after an error");
    fireEvent.click(screen.getByRole("button", { name: "Tarot panel's logs" }));
    expect(h.onOpenPluginLogs).toHaveBeenCalledWith("tarot-panel");
    fireEvent.click(screen.getByRole("switch", { name: "Tarot panel" }));
    expect(h.onChange).toHaveBeenLastCalledWith("plugins.tarot-panel.enabled", false);
  });

  test("each environment has its level; a pick is a request, the old level standing until its card is answered", () => {
    const h = setup({ section: "levels" });
    // One row an environment: the level in force on its button, the others in the list it opens.
    expect(screen.queryAllByRole("radiogroup")).toEqual([]);
    const button = screen.getByRole("button", { name: "Studio's level: Ask if risky" });
    fireEvent.click(button);
    const studio = screen.getByRole("radiogroup", { name: "Studio's level" });
    expect(within(studio).getByRole("radio", { checked: true }).textContent).toBe("Ask if risky");
    fireEvent.click(within(studio).getByRole("radio", { name: "Fully automatic" }));
    expect(h.onRequestLevel).toHaveBeenCalledWith("Studio", "automatic");
    expect([button.textContent, document.activeElement === button, screen.queryAllByRole("radiogroup")]).toEqual(["Ask if risky", true, []]);
    // Escape and a press elsewhere put the list away; Settings stays.
    fireEvent.click(button);
    fireEvent.keyDown(screen.getByRole("radiogroup", { name: "Studio's level" }), { key: "Escape" });
    expect([screen.queryAllByRole("radiogroup"), h.onClose.mock.calls.length]).toEqual([[], 0]);
    fireEvent.click(button);
    fireEvent.mouseDown(screen.getByRole("group", { name: "Laptop" }));
    expect(screen.queryAllByRole("radiogroup")).toEqual([]);
    expect(screen.getByRole("group", { name: "Laptop" }).textContent).toContain("Asked for: Fully automatic");
  });

  test("a level that cannot be changed here is said, not a choice, one that can is a choice; in MOSS one option a line", () => {
    const h = setup({ section: "levels", onRequestLevel: undefined });
    // Said, not drawn as a choice that can't be pressed.
    expect(screen.queryAllByRole("radiogroup")).toEqual([]);
    expect([...document.querySelectorAll("[data-level]")].length).toBeGreaterThan(0);
    fireEvent.focus(screen.getAllByRole("button", { name: "More about this" })[0]!);
    expect(screen.getByRole("tooltip").textContent).toBe("What bots and agents may do without asking you first. A coding session can have a level of its own. At Fully automatic an agent of another maker works in its own mode that asks nothing: your read rules and Always block then hold for MOSS's own tools alone.");
    cleanup();
    setup({ section: "levels", app: "moss", onRequestLevel: h.onRequestLevel });
    expect(within(screen.getByRole("radiogroup", { name: "Studio's level" })).getAllByRole("radio").some((r) => (r as HTMLButtonElement).disabled)).toBe(false);
    expect(screen.queryByText(/open MOSS/)).toBeNull();
    const list = screen.getByRole("radiogroup", { name: "Studio's level" });
    expect(list.classList.contains("cl-settings__segmented--list")).toBe(true);
    for (const radio of within(list).getAllByRole("radio")) {
      expect(radio.querySelector('[dir="auto"]')?.getAttribute("title")).toBe(radio.textContent);
    }
  });

  test("nothing of the reference app's own features: no code page, no desktop page", () => {
    setup();
    const nav = screen.getByRole("navigation", { name: "Sections" });
    for (const name of ["Code", "Desktop app", "Capabilities", "Customize"]) expect(within(nav).queryByRole("tab", { name })).toBeNull();
  });

  test("appearance opens the language chooser; devices can be removed, but never this one", () => {
    const h = setup({ section: "appearance" });
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(h.onOpenLanguage).toHaveBeenCalledTimes(1);
    cleanup();
    const d = setup({ section: "devices" });
    fireEvent.click(screen.getByRole("button", { name: "Remove Laptop" }));
    expect(d.onRemoveDevice).toHaveBeenCalledWith("d2");
    expect(screen.queryByRole("button", { name: "Remove Studio" })).toBeNull();
  });

  test("Usage is the usage plugin's section, in the first group beside the account; Settings has none of its own (R3)", () => {
    expect(SECTIONS).not.toContain("usage" as never);
    setup({ section: "moss-usage#settings", extraSections: [{ id: "moss-usage#settings", title: "Usage", render: () => <p>Usage today</p> }] });
    const nav = [...document.querySelectorAll(".cl-settings__section")].map((b) => b.textContent);
    expect(nav.slice(0, 2)).toEqual(["Account", "Usage"]);
    expect(screen.getByText("Usage today")).toBeTruthy();
  });

  test("an item marks its row on each page that has rows: a device, a plugin, an environment (no Bots page in MOSS Code)", () => {
    const h = setup({ section: "devices", item: "d2" });
    const marked = () => [...document.querySelectorAll<HTMLElement>("[data-marked]")].map((el) => el.dataset.item);
    expect(marked()).toEqual(["d2"]);
    expect(screen.getByText("Laptop").closest(".cl-settings__row")!.getAttribute("aria-current")).toBe("true");
    h.rerender(<SettingsModal {...h.props} section="plugins" item={VALUES.plugins[1]!.id} />);
    expect(marked()).toEqual([VALUES.plugins[1]!.id]);
    h.rerender(<SettingsModal {...h.props} section="levels" item="Cloud environment" />);
    expect(marked()).toEqual(["Cloud environment"]);
  });

  test("a verified phone shows both apps with a single removal button", () => {
    setup({ section: "devices", values: { ...VALUES, devices: [{ id: "phone", name: "One phone", kind: "phone", apps: ["moss", "code"] }] } });
    expect(screen.getAllByText("One phone")).toHaveLength(1);
    expect(screen.getByText(/MOSS · MOSS Code/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Remove One phone/ })).toHaveLength(1);
  });

  test("devices: files that lie on one environment only, or are damaged there, are said on its row", () => {
    const space = { on: "Studio", files: 4, waiting: [{ computer: "laptop", files: 3, damaged: 1 }, { computer: "Server", files: 0, damaged: 2 }] };
    const studio = { id: "d1", name: "Studio", kind: "computer" as const, main: true, here: true }, laptop = { id: "d2", name: "Laptop", kind: "computer" as const, online: true }, server = { id: "d3", name: "Server", kind: "computer" as const, online: true };
    setup({ section: "devices", values: { ...VALUES, devices: [studio, laptop, server].map((d) => ({ ...d, ...filesOf(space, d.name) })) } });
    expect(screen.getByText(/3 sent files are still being copied to Studio · 1 sent file is damaged and can't be opened/)).toBeTruthy();
    expect(screen.getByText(/ · 2 sent files are damaged and can't be opened/)).toBeTruthy();
    expect([filesOf(space, "studio"), filesOf({ ...space, away: true }, "Studio"), filesOf(space, "iPhone"), filesOf(undefined, "Studio")]).toEqual([{ only: 4 }, { only: "off" }, {}, {}]);
  });

  test("devices: before the main role is handed on, the main one leaves, or one is removed, the files that would be out of reach are said; with none, nothing is asked", () => {
    const studio = { id: "b", name: "Studio", kind: "computer" as const, online: true, main: true }, laptop = { id: "a", name: "Laptop", kind: "computer" as const, online: true }, phone = { id: "p", name: "iPhone", kind: "phone" as const };
    const on = { onMakeMain: mock((_: string) => undefined), onLeave: mock(() => undefined), onRemoveDevice: mock((_: string) => undefined) };
    const h = setup({ section: "devices", ...on, values: { ...VALUES, devices: [{ ...laptop, here: true }, { ...studio, only: 4 }, phone] } });
    const shown = (devices: SettingsModalProps["values"]["devices"]) => h.rerender(<SettingsModal {...h.props} values={{ ...VALUES, devices }} />);
    const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    press("Transfer main");
    expect(screen.getByText(/4 sent files that lie only on Studio are copied there: leave Studio on until then/)).toBeTruthy();
    press("Cancel");
    shown([{ ...laptop, here: true }, { ...studio, online: false, only: "off" }, phone]);
    press("Transfer main");
    expect(screen.getByText(/Studio is off: sent files that lie only there can't be opened until it's back/)).toBeTruthy();
    press("Cancel");
    // The main one leaves: said first, then on to the card.
    shown([{ ...studio, here: true, only: 1 }, phone]);
    press("Leave your devices");
    expect(screen.getByText(/1 sent file lies only here/)).toBeTruthy();
    expect(on.onLeave).not.toHaveBeenCalled();
    press("Leave your devices");
    expect(on.onLeave).toHaveBeenCalledTimes(1);
    // One with files still waiting is removed; Cancel leaves it.
    shown([{ ...studio, here: true, only: 1 }, { ...laptop, copying: { files: 3, to: "Studio" } }, phone]);
    press("Remove Laptop");
    expect(screen.getByText(/3 sent files on Laptop aren't copied to Studio yet/)).toBeTruthy();
    press("Cancel");
    expect(on.onRemoveDevice).not.toHaveBeenCalled();
    press("Remove Laptop"); press("Remove Laptop");
    expect(on.onRemoveDevice.mock.calls).toEqual([["a"]]);
    // One that is off can't be asked what it holds.
    shown([{ ...studio, here: true, only: 1 }, { ...laptop, online: false }, phone]);
    press("Remove Laptop");
    expect(screen.getByText(/Laptop is off. Sent files it hasn't copied to Studio yet/)).toBeTruthy();
    press("Cancel");
    // Nothing at stake: straight to the card.
    shown([{ ...studio, here: true, only: 0 }, laptop, phone]);
    press("Remove Laptop"); press("Remove iPhone");
    expect(on.onRemoveDevice.mock.calls).toEqual([["a"], ["a"], ["p"]]);
  });

  test("devices: two phones of one name each say when they were paired; another one doesn't", () => {
    const at = Date.UTC(2026, 11, 19, 12), says = (id: string) => document.querySelector(`.cl-settings__row[data-item="${id}"] .cl-settings__detail`)?.textContent ?? "";
    const phone = (id: string, name: string, days: number) => ({ id, name, kind: "phone" as const, since: at + days * 86_400_000, lastSeen: at + days * 86_400_000 });
    setup({ section: "devices", values: { ...VALUES, devices: [phone("p", "iPhone", 0), phone("q", "iPhone", 3), phone("r", "Pixel", 1)] } });
    const [p, q, r] = [says("p"), says("q"), says("r")];
    expect([/^Phone · Paired .* · Last seen /.test(p), /^Phone · Paired .* · Last seen /.test(q), r.includes("Paired")]).toEqual([true, true, false]);
    expect(p).not.toBe(q);
  });

  test("devices: each row offers what that device can do: leave, remove, or hand the main role on, from any environment", () => {
    const names = () => [...document.querySelectorAll<HTMLElement>(".cl-settings__row[data-item]")].filter((r) => ["a", "b", "c", "p"].includes(r.dataset.item!)).map((r) => [r.dataset.item, [...r.querySelectorAll("button")].map((b) => b.textContent)]);
    const studio = { id: "b", name: "Studio", kind: "computer" as const, online: true };
    const laptop = { id: "a", name: "Laptop", kind: "computer" as const, online: true };
    const server = { id: "c", name: "Server", kind: "computer" as const, lastSeen: 1 };
    const phone = { id: "p", name: "iPhone", kind: "phone" as const, online: true };
    const on = { onMakeMain: mock((_: string) => undefined), onLeave: mock(() => undefined), onAddBack: mock((_: string) => undefined) };
    // From Laptop, with Studio the main one.
    const h = setup({ section: "devices", ...on, values: { ...VALUES, devices: [{ ...laptop, here: true }, { ...studio, main: true }, server, phone] } });
    expect(names()).toEqual([["a", ["Leave"]], ["b", ["Transfer main"]], ["c", ["Remove"]], ["p", ["Remove"]]]);
    fireEvent.click(screen.getByRole("button", { name: "Leave your devices" }));
    expect(on.onLeave).toHaveBeenCalledTimes(1);
    // The person picks which one; one that is off can't be asked.
    fireEvent.click(screen.getByRole("button", { name: "Transfer main" }));
    expect((screen.getByRole("button", { name: "Make Server the main environment" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Make Laptop the main environment" }));
    expect(on.onMakeMain).toHaveBeenCalledWith("a");
    // From Studio itself: the same row, and no Leave.
    h.rerender(<SettingsModal {...h.props} values={{ ...VALUES, devices: [{ ...studio, here: true, main: true }, laptop, server, phone] }} />);
    expect(names()).toEqual([["b", ["Transfer main"]], ["a", ["Remove"]], ["c", ["Remove"]], ["p", ["Remove"]]]);
    // Alone with a phone, the main one leaves like any other; alone, there is nothing to leave.
    h.rerender(<SettingsModal {...h.props} values={{ ...VALUES, devices: [{ ...studio, here: true, main: true }, phone] }} />);
    expect(names()).toEqual([["b", ["Leave"]], ["p", ["Remove"]]]);
    h.rerender(<SettingsModal {...h.props} values={{ ...VALUES, devices: [{ ...studio, here: true, main: true }] }} />);
    expect(names()).toEqual([["b", []]]);
    // One this environment alone had removed: said so, last, with a way back.
    h.rerender(<SettingsModal {...h.props} values={{ ...VALUES, devices: [{ ...server, removedHere: true }, { ...laptop, here: true }, { ...studio, main: true }] }} />);
    expect(names()).toEqual([["a", ["Leave"]], ["b", ["Transfer main"]], ["c", ["Add back"]]]);
    expect(screen.getByText("Environment · Removed here")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add Server back" }));
    expect(on.onAddBack).toHaveBeenCalledWith("c");
    // One the list names that MOSS never confirmed: said so, last, and it makes no group of its own.
    const begin = mock(() => undefined), remove = mock((_: string) => undefined);
    h.rerender(<SettingsModal {...h.props} onPairBegin={begin} onRemoveDevice={remove} values={{ ...VALUES, devices: [{ ...server, unconfirmed: true }, { ...laptop, here: true }] }} />);
    expect(names()).toEqual([["a", []], ["c", ["Pair again", "Remove"]]]);
    expect(screen.getByText("Environment · Not confirmed, so it isn't let in")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pair Server again" }));
    expect(begin).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Remove Server" }));
    expect(remove).toHaveBeenCalledWith("c");
  });

  test("devices: make another environment the main one, and pair a device by a code or by joining one", () => {
    const onMakeMain = mock((_id: string) => undefined);
    const onPairBegin = mock(() => undefined);
    const onPairJoin = mock((_c: string) => undefined);
    const { rerender, props } = setup({ section: "devices", onMakeMain, onPairBegin, onPairJoin, values: { ...VALUES, devices: VALUES.devices.map((d) => ({ ...d, online: true })) } });
    // Studio is the main one already; the phone can't be.
    fireEvent.click(screen.getByRole("button", { name: "Transfer main" }));
    expect(screen.queryByRole("button", { name: "Make Studio the main environment" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Make iPhone the main environment" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Make Laptop the main environment" }));
    expect(onMakeMain).toHaveBeenCalledWith("d2");
    fireEvent.click(screen.getByRole("button", { name: "Show a code" }));
    expect(onPairBegin).toHaveBeenCalledTimes(1);
    const codeField = screen.getByLabelText("Code from another device");
    expect(codeField.getAttribute("type")).toBe("password");
    fireEvent.change(codeField, { target: { value: "KQ7-M2P" } });
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    expect(onPairJoin).toHaveBeenCalledWith("KQ7-M2P");
    rerender(<SettingsModal {...props} onMakeMain={onMakeMain} onPairBegin={onPairBegin} pairing={{ code: "KQ7-M2P" }} />);
    expect(screen.getByRole("status").textContent).toContain("KQ7-M2P");
    // Another device is in: the page says a card has the words; it has none to show and no button that confirms.
    rerender(<SettingsModal {...props} onPairBegin={onPairBegin} pairing={{ checking: true, peerName: "Pixel" }} />);
    expect(screen.getByRole("status").textContent).toContain("with Pixel.");
    expect(screen.getByRole("status").textContent).toContain("Compare the four words on the card with Pixel.");
    // A long name is whole in the line (the page wraps it, never cuts it) and the line is the one sentence.
    const long = "Anastasia's travelling phone with the cracked blue case, the old one";
    rerender(<SettingsModal {...props} onPairBegin={onPairBegin} pairing={{ checking: true, peerName: long }} />);
    expect(screen.getByRole("status").textContent).toContain(`Compare the four words on the card with ${long}.`);
    expect(screen.queryByRole("button", { name: "They match" })).toBeNull();
  });
});

describe("the language chooser", () => {
  test("each language in itself and in the app's language; the current one checked; a pick reaches the host", () => {
    const onPick = mock((_id: string) => undefined);
    render(<LanguageChooser languages={LANGUAGES} current="en-US" onPick={onPick} onClose={() => undefined} />);
    expect(screen.getByRole("dialog", { name: "Choose your language" })).toBeTruthy();
    const current = screen.getByRole("radio", { name: /English \(United States\)/ });
    expect(current.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: /日本語/ }));
    expect(onPick).toHaveBeenCalledWith("ja");
  });

  test("search matches a language's own name or its name in the app's language", () => {
    render(<LanguageChooser languages={LANGUAGES} current="en-US" onPick={() => undefined} onClose={() => undefined} />);
    const search = screen.getByRole("searchbox", { name: "Find a language" });
    fireEvent.change(search, { target: { value: "deutsch" } });
    expect(screen.getAllByRole("radio").map((r) => r.querySelector(".cl-languages__name")?.textContent)).toEqual(["German"]);
    fireEvent.change(search, { target: { value: "japanese" } });
    expect(screen.getAllByRole("radio")).toHaveLength(1);
    fireEvent.change(search, { target: { value: "klingon" } });
    expect(screen.getByText("No language matches")).toBeTruthy();
  });
});

describe("the Tools tab", () => {
  /** A plugin's tools open under its row. */
  const unfold = () => fireEvent.click(screen.getByRole("button", { name: "Reel's tools, one by one" }));
  const tools = {
    plugins: [{
      pluginId: "reel", name: "Reel", server: "reel-reel", tools: [
        { name: "Export", permission: "ask" as const, cardRules: [{ bot: "alpha", botName: "Alpha", computers: ["Delta"] }] },
        { name: "Trim", permission: "allow" as const, isNew: true, cardRules: [] },
      ],
    }],
  };

  test("each plugin is one row that sets all its tools; its tools open under it by their own names, three choices each", () => {
    const onSetTool = mock((_s: string, _t: string | readonly string[] | undefined, _p: string) => undefined);
    setup({ section: "tools", tools, onSetTool });
    expect(screen.getByText("Reel")).toBeTruthy();
    expect(screen.queryByText("Export")).toBeNull();
    unfold();
    expect(screen.getByText("Export")).toBeTruthy();
    expect(screen.queryByText("mcp__reel-reel__Export")).toBeNull();
    const group = screen.getByRole("radiogroup", { name: "What Export may do" });
    expect(within(group).getAllByRole("radio").map((r) => [r.textContent, r.getAttribute("aria-checked")])).toEqual([["Always allow", "false"], ["Ask", "true"], ["Always block", "false"]]);
    fireEvent.click(within(group).getByRole("radio", { name: "Always allow" }));
    expect(onSetTool).toHaveBeenLastCalledWith("reel-reel", "Export", "allow");
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "What every tool of Reel may do" })).getByRole("radio", { name: "Always block" }));
    expect(onSetTool).toHaveBeenLastCalledWith("reel-reel", undefined, "deny");
  });

  test("a mixed plugin shows no row value; a tool added later is marked new; the plain words say what Always allow means once", () => {
    setup({ section: "tools", tools });
    const row = screen.getByRole("radiogroup", { name: "What every tool of Reel may do" });
    expect(within(row).getAllByRole("radio").map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "false", "false"]);
    expect(screen.getByText("It has new tools")).toBeTruthy();
    unfold();
    expect(screen.getByText("New")).toBeTruthy();
    expect(screen.getAllByText(/Always allow runs a tool without asking/)).toHaveLength(1);
  });

  test("the page keeps one warning line visible; the rest is behind the question mark, and the offered words only when a tool has that control", () => {
    const OFFERED = "Off hides a tool and refuses calls to it";
    setup({ section: "tools", tools });
    expect(screen.getByText("Always allow runs a tool without asking, for every bot here.")).toBeTruthy();
    const mark = screen.getByRole("button", { name: "More about this" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.focus(mark);
    expect(screen.getByRole("tooltip").textContent).toContain("Always block refuses every use");
    expect(screen.getByRole("tooltip").textContent).not.toContain(OFFERED);
    expect(mark.getAttribute("aria-describedby")).toBe(screen.getByRole("tooltip").id);
    cleanup();
    const withSetting = { plugins: [{ pluginId: "reel", name: "Reel", server: "reel-reel", tools: [
      { name: "Export", permission: "ask" as const, availability: "on-demand" as const, declared: "on-demand" as const, cardRules: [] },
    ] }] };
    setup({ section: "tools", tools: withSetting, onSetAvailability: mock(() => undefined) });
    fireEvent.click(screen.getAllByRole("button", { name: "More about this" })[0]!);
    expect(screen.getAllByRole("tooltip")[0]!.textContent).toContain(OFFERED);
    const page = document.body.textContent ?? "";
    for (const word of ["Glossary", "tool search", "still offered", "whatever it is given"]) expect(page).not.toContain(word);
  });

  test("two short lines say what the controls leave out: a tool that only reads, and an always-allowed tool in routines and after an update (the same words as MOSS's Plugins page)", () => {
    setup({ section: "tools", tools });
    // Behind the question mark beside the page's title: shown on focus.
    fireEvent.focus(screen.getAllByRole("button", { name: "More about this" })[0]!);
    const tip = screen.getByRole("tooltip").textContent ?? "";
    expect(tip).toContain("A tool that only reads may run without a card at Ask.");
    expect(tip).toContain("An always-allowed tool also runs in routines, and after its plugin is updated or edited.");
  });

  test("each tool also has whether it is offered: off, on demand or always on, the plugin's own default marked, and it never reads as Always block", () => {
    const withSetting = { plugins: [{ pluginId: "reel", name: "Reel", server: "reel-reel", tools: [
      { name: "Export", permission: "deny" as const, availability: "on-demand" as const, declared: "on-demand" as const, cardRules: [] },
      { name: "Trim", permission: "ask" as const, availability: "off" as const, declared: "preload" as const, cardRules: [] },
    ] }] };
    const onSetAvailability = mock((_s: string, _t: string | undefined, _a: string) => undefined);
    setup({ section: "tools", tools: withSetting, onSetAvailability });
    unfold();
    const offered = screen.getByRole("radiogroup", { name: "Whether Export is offered" });
    expect(within(offered).getAllByRole("radio").map((r) => [r.textContent, r.getAttribute("aria-checked")])).toEqual([["Off", "false"], ["On demand (default)", "true"], ["Always on", "false"]]);
    // The permission beside it is its own: Export is blocked and still offered.
    expect(within(screen.getByRole("radiogroup", { name: "What Export may do" })).getByRole("radio", { name: "Always block" }).getAttribute("aria-checked")).toBe("true");
    // Trim's declared default is marked even though the user turned it off.
    const trim = screen.getByRole("radiogroup", { name: "Whether Trim is offered" });
    expect(within(trim).getAllByRole("radio").map((r) => [r.textContent, r.getAttribute("aria-checked")])).toEqual([["Off", "true"], ["On demand", "false"], ["Always on (default)", "false"]]);
    fireEvent.click(within(trim).getByRole("radio", { name: "On demand" }));
    expect(onSetAvailability).toHaveBeenLastCalledWith("reel-reel", "Trim", "on-demand");
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Whether every tool of Reel is offered" })).getByRole("radio", { name: "Always on" }));
    expect(onSetAvailability).toHaveBeenLastCalledWith("reel-reel", undefined, "always");
  });

  test("a tool set to on demand says a conversation already running may keep it loaded until it starts over; off and always on say nothing of the kind", () => {
    const withSetting = { plugins: [{ pluginId: "reel", name: "Reel", server: "reel-reel", tools: [
      { name: "Export", permission: "ask" as const, availability: "on-demand" as const, declared: "on-demand" as const, cardRules: [] },
      { name: "Trim", permission: "ask" as const, availability: "off" as const, declared: "preload" as const, cardRules: [] },
      { name: "Cut", permission: "ask" as const, availability: "always" as const, declared: "preload" as const, cardRules: [] },
    ] }] };
    setup({ section: "tools", tools: withSetting, onSetAvailability: mock(() => undefined) });
    unfold();
    fireEvent.click(screen.getAllByRole("button", { name: "More about this" }).at(-1)!);
    expect(screen.getAllByText("A conversation already running may keep it loaded until it starts over.")).toHaveLength(1);
  });

  test("an engine that doesn't serve the tool setting shows the three permissions only", () => {
    setup({ section: "tools", tools });
    unfold();
    expect(screen.queryByRole("radiogroup", { name: "Whether Export is offered" })).toBeNull();
    expect(screen.queryByText("Offered to bots and agents")).toBeNull();
  });

  test("a card's Always allow for one bot is on the tool's row and is taken back there", () => {
    const onTakeBackRule = mock((_s: string, _t: string, _b: string | undefined) => undefined);
    setup({ section: "tools", tools, onTakeBackRule });
    unfold();
    expect(screen.getByText("Always allowed for Alpha, on Delta only")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Take back Alpha's Always allow for Export" }));
    expect(onTakeBackRule).toHaveBeenCalledWith("reel-reel", "Export", "alpha");
  });

  test("where the engine marks what only reads, the tools stand in two groups and a whole group is set with one press", () => {
    const onSetTool = mock((_s: string, _t: string | readonly string[] | undefined, _p: string) => undefined);
    setup({ section: "tools", tools: toolsView(connectorAnswer({ set: true }), () => "Juniper"), item: "mcp-notes", onSetTool });
    const group = (name: string) => screen.getByRole("region", { name });
    expect([group("Read only"), group("Can change things")].map((g) => g.querySelectorAll("[data-tool]").length)).toEqual([11, 14]);
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Read only: what every tool of Notes here may do" })).getByRole("radio", { name: "Ask" }));
    const [server, names, to] = onSetTool.mock.calls.at(-1)!;
    expect([server, (names as string[]).length, (names as string[])[0], to]).toEqual(["notes", 11, "search", "ask"]);
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "What Search may do" })).getByRole("radio", { name: "Always block" }));
    expect(onSetTool).toHaveBeenLastCalledWith("notes", "search", "deny");
  });
});

describe("a connector's own page", () => {
  const door = { environments: [{ computer: "Studio", self: true, entries: [] }], mutes: async () => [], setMuted: async () => {}, removePlugin: async () => undefined } as unknown as SettingsDoor;
  const plugin = (id: string, name: string) => ({ id, name, source: "Added by you", state: "running" as const, enabled: true });

  test("its tools stand there in their two groups with what a card kept; one that isn't connected yet says when they show", () => {
    const onTakeBackRule = mock((_s: string, _t: string, _b: string | undefined) => undefined);
    const props = { section: "plugins" as const, door, tools: toolsView(connectorAnswer({ set: true }), () => "Juniper"), onSetTool: mock(() => undefined), onTakeBackRule };
    setup({ ...props, item: "plugin:mcp-notes.", values: { ...VALUES, plugins: [plugin("mcp-notes", "Notes")] } });
    expect(screen.getAllByRole("radiogroup")).toHaveLength(27);
    expect(screen.getByText("Always allowed for coding sessions, on Studio only")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Take back coding sessions' Always allow for Add a row" }));
    expect(onTakeBackRule).toHaveBeenLastCalledWith("notes", "add_row", undefined);
    expect(screen.queryByText(/doesn't say which/)).toBeNull();
    cleanup();
    // One whose server marks none of its tools: one group, a line that says why, and one press for all of them.
    const onSetTool = mock((_s: string, _t: string | readonly string[] | undefined, _p: string) => undefined);
    setup({ ...props, onSetTool, tools: toolsView(connectorAnswer({ unmarked: true }), () => ""), item: "plugin:mcp-notes.", values: { ...VALUES, plugins: [plugin("mcp-notes", "Notes")] } });
    expect(screen.getByText("Notes doesn't say which of its tools only read, so all of them start at Ask.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Read only" })).toBeNull();
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Can change things: what every tool of Notes here may do" })).getByRole("radio", { name: "Always allow" }));
    expect((onSetTool.mock.calls[0]![1] as readonly string[]).length).toBe(25);
    cleanup();
    setup({ ...props, item: "plugin:moss/slack.", values: { ...VALUES, plugins: [plugin("moss/slack", "Slack")] } });
    expect(screen.getByText("Its tools show here once it's connected.")).toBeTruthy();
  });
});

describe("one at a time (spec §5.4)", () => {
  const point = (over: Partial<NonNullable<SettingsModalProps["oneAtATime"]>[number]> = {}) => ({
    point: "deck.mode", title: "Deck mode",
    fillers: [{ pluginId: "one", entryId: "one", name: "First" }, { pluginId: "two", entryId: "two", name: "Second" }],
    active: { pluginId: "one", entryId: "one" }, ...over,
  });

  test("a picker per point with two or more fillers on the Plugins page, titled by its title; a press picks one", () => {
    const onPickActive = mock((_p: string, _e: { pluginId: string; entryId: string }) => undefined);
    setup({ section: "plugins", oneAtATime: [point(), point({ point: "deck.lone", title: "Lone", fillers: [{ pluginId: "one", entryId: "lone", name: "Only" }] })], onPickActive });
    const group = screen.getByRole("radiogroup", { name: "Deck mode" });
    expect(within(group).getAllByRole("radio").map((r) => [r.textContent, r.getAttribute("aria-checked")])).toEqual([["First", "true"], ["Second", "false"]]);
    expect(screen.queryByRole("radiogroup", { name: "Lone" })).toBeNull();
    fireEvent.focus(within(screen.getByRole("region", { name: "Deck mode" })).getByRole("button", { name: "More about this" }));
    expect(screen.getByRole("tooltip").textContent).toBe("Only one of these is used at a time.");
    fireEvent.click(within(group).getByRole("radio", { name: "Second" }));
    expect(onPickActive).toHaveBeenCalledWith("deck.mode", { pluginId: "two", entryId: "two" });
  });

  test("a pick that isn't running: the one standing in is pressed, and the row says so", () => {
    setup({ section: "plugins", oneAtATime: [point({ chosen: { pluginId: "three", entryId: "three" } })] });
    expect(screen.getByText("The one you picked isn't running, so First is used for now.")).toBeTruthy();
  });
});

describe("Keys and sign-ins", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    id: `p${i}#0`, name: i === 0 ? "Anthropic" : i === 1 ? "OpenAI" : `Provider ${String(i).padStart(2, "0")}`,
    method: (i === 1 ? "oauth-pkce" : "api-key") as "api-key" | "oauth-pkce", connected: i < 2, status: i === 0 ? "Key saved" : "you@example.com",
  }));

  test("listed after Account where the host gives its doors; the connected ones first and the rest only behind Add a provider", () => {
    const onKeySave = mock(async (_id: string, _key: string) => "Key saved.");
    setup({ section: "keys", keys: rows, onKeySave, onKeySignIn: async () => undefined, onKeyRemove: async () => undefined });
    const nav = screen.getByRole("navigation", { name: "Sections" });
    expect(within(nav).getAllByRole("tab").map((b) => b.textContent).slice(0, 2)).toEqual(["Account", "Keys and sign-ins"]);
    // Two rows, never a wall of 28 empty fields.
    expect(document.querySelectorAll("[data-key-row]")).toHaveLength(2);
    expect(document.querySelectorAll("[data-key-field]")).toHaveLength(0);
    expect(screen.getByRole("group", { name: "Anthropic" }).textContent).toContain("Key saved");
    expect(within(screen.getByRole("group", { name: "OpenAI" })).getByRole("button", { name: "Sign out" })).toBeTruthy();
    // Add a provider: a search and the first twelve, then one found by name.
    fireEvent.click(screen.getByRole("button", { name: "Add a provider" }));
    expect(document.querySelectorAll("[data-key-row]:not([data-connected])")).toHaveLength(12);
    expect(screen.getByText("16 more: type to find one.")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a provider" }), { target: { value: "provider 27" } });
    const found = screen.getByRole("group", { name: "Provider 27" });
    // A key's field opens in the row on its press, and goes once, emptied.
    fireEvent.click(within(found).getByRole("button", { name: "Add key" }));
    const field = within(found).getByLabelText("Provider 27's key") as HTMLInputElement;
    expect(field.type).toBe("password");
    fireEvent.change(field, { target: { value: "sk-dummy" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onKeySave).toHaveBeenCalledWith("p27#0", "sk-dummy");
    expect(document.querySelector("[data-key-field]")).toBeNull();
  });

  test("a key saved for another provider is offered on the row of the one it fits, beside adding one", () => {
    const onKeySignIn = mock(async (_id: string) => "Signed in.");
    const claude = { id: "moss/model-vertex-anthropic#0", name: "Claude on Google Cloud", method: "api-key" as const, connected: false, status: "Key saved", saved: "moss/model-vertex-anthropic#1" };
    setup({ section: "keys", keys: [rows[0]!, claude], onKeySave: async () => undefined, onKeySignIn });
    fireEvent.click(screen.getByRole("button", { name: "Add a provider" }));
    const row = within(screen.getByRole("group", { name: "Claude on Google Cloud" }));
    expect(row.getAllByRole("button").map((b) => b.textContent)).toEqual(["Use the key saved for Google Vertex AI", "Add key"]);
    fireEvent.click(row.getByRole("button", { name: "Use the key saved for Google Vertex AI" }));
    expect(onKeySignIn).toHaveBeenCalledWith("moss/model-vertex-anthropic#1");
  });

  test("a link that names a provider opens it among the rest, marked", () => {
    setup({ section: "keys", item: "p20#0", keys: rows, onKeySave: async () => undefined });
    const row = document.querySelector('[data-key-row="p20#0"]');
    expect(row?.getAttribute("data-marked")).toBe("true");
  });

  test("a host that shows only some sections lists only them, and an added section with a section's id draws that page in its place", () => {
    setup({ app: "moss", section: "devices", sections: ["account", "keys", "devices", "levels"], keys: [], onKeySave: async () => undefined, extraSections: [{ id: "devices", title: "Devices", render: () => <p>MOSS's own devices</p> }, { id: "archived", title: "Archived bots", render: () => <p>none</p> }] });
    const nav = screen.getByRole("navigation", { name: "Sections" });
    expect(within(nav).getAllByRole("tab").map((b) => b.textContent)).toEqual(["Account", "Keys and sign-ins", "Approval level", "Archived bots", "Devices"]);
    expect(screen.getByText("MOSS's own devices")).toBeTruthy();
    expect(within(nav).getByRole("tab", { name: "Devices" }).getAttribute("data-section")).toBe("devices");
  });
});

describe("the Account section", () => {
  test("has no name field: nothing would keep or read one (the account's own name is on its row)", () => {
    setup({ section: "account", onOpenSetup: () => undefined });
    expect(screen.queryByLabelText("Your name")).toBeNull();
    expect(screen.queryByText("Your name")).toBeNull();
    expect(document.querySelectorAll(".cl-settings__page input:not([type=search])")).toHaveLength(0);
  });
});

describe("a page that can't be drawn", () => {
  test("a section page that throws draws one plain line and the dialog stays; another section draws afresh", () => {
    const quiet = console.error;
    console.error = () => undefined;
    try {
      const Boom = (): never => { throw new Error("boom"); };
      const h = setup({ section: "account", sections: ["account", "appearance"], extraSections: [{ id: "account", title: "Account", render: () => <Boom /> }] });
      expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
      expect(screen.getByText("This page couldn't be shown.")).toBeTruthy();
      h.rerender(<SettingsModal {...h.props} section="appearance" />);
      expect(screen.queryByText("This page couldn't be shown.")).toBeNull();
    } finally {
      console.error = quiet;
    }
  });
  test("a chosen section this app doesn't list shows the first section, and the id is kept for when it is listed", () => {
    const h = setup({ section: "keys", sections: ["account", "appearance"] });
    expect(document.querySelector("button.cl-settings__section[aria-current=page]")?.textContent).toBe("Account");
    h.rerender(<SettingsModal {...h.props} sections={["account", "keys", "appearance"]} keys={[]} />);
    expect(document.querySelector("button.cl-settings__section[aria-current=page]")?.textContent).toBe("Keys and sign-ins");
  });
});

describe("the question mark", () => {
  test("opens on hover, on focus and on a press, is a button with a name, and its text is tied to it", () => {
    setup({ section: "account", onOpenSetup: () => undefined });
    const row = document.querySelector('[data-help-mark]')!;
    const mark = within(row as HTMLElement).getByRole("button", { name: "More about this" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseEnter(row);
    expect(screen.getByRole("tooltip")).toBeTruthy();
    expect(mark.getAttribute("aria-describedby")).toBe(screen.getByRole("tooltip").id);
    fireEvent.mouseLeave(row);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.focus(mark);
    expect(screen.getByRole("tooltip")).toBeTruthy();
    fireEvent.blur(mark);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.click(mark);
    expect(screen.getByRole("tooltip")).toBeTruthy();
  });

  test("no explanation longer than about twelve words stays visible on any page", () => {
    for (const section of ["account", "appearance", "notifications", "plugins", "levels"] as const) {
      cleanup();
      setup({ section, onOpenSetup: () => undefined, onDeleteAccount: () => undefined, onEraseEverything: () => undefined, onRequestLevel: () => undefined });
      const page = document.querySelector(".cl-settings__page")!;
      // A plugin's OKs are what it may do (what a setting exposes): a list of states, kept.
      const lines = [...page.querySelectorAll(".cl-settings__detail:not(.cl-settings__oks), .cl-settings__note")].map((e) => e.textContent ?? "");
      expect(lines.filter((l) => l.split(/\s+/).length > 12), section).toEqual([]);
    }
  });

  test("Delete account and Erase everything show their titles and buttons only: every word of theirs is behind the question mark", () => {
    setup({ section: "account", onDeleteAccount: () => undefined, onEraseEverything: () => undefined });
    for (const [title, words] of [
      ["Delete account", [S.deleteAccountDetail, S.deleteAccountHelp]],
      ["Erase everything", [S.eraseEverythingDetail, S.eraseEverythingHelp]],
    ] as const) {
      const row = [...document.querySelectorAll<HTMLElement>(".cl-settings__row")].find((r) => r.querySelector(".cl-settings__label")?.textContent === title)!;
      expect([title, row.querySelector(".cl-settings__detail")]).toEqual([title, null]);
      for (const w of words) expect(row.textContent).not.toContain(w);
      const mark = row.querySelector(".cl-settings__label [data-help-mark]")!;
      fireEvent.mouseEnter(mark);
      expect(row.querySelector("[data-help-text]")?.textContent).toBe(`${words[0]} ${words[1]}`);
      fireEvent.mouseLeave(mark);
    }
  });
});

test("the setup join action opens the masked pairing form without a settings detour", () => {
  const calls: string[] = [];
  setup({ section: "devices", item: "setup-join", onPairJoin: () => calls.push("join"), onOpenSetup: () => calls.push("resume") });
  expect(document.querySelector(".cl-settings__nav")).toBeNull();
  const field = screen.getByLabelText("Code from another device");
  expect(field.getAttribute("type")).toBe("password");
  fireEvent.change(field, { target: { value: "fixture" } });
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
  expect(calls).toEqual(["join"]);
  expect((field as HTMLInputElement).value).toBe("");
});
