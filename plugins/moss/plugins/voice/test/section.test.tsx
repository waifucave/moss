// MOSS Voice's part in the window: Settings › Voice ("Speak replies" in its own settings; which voice speaks is the
// platform's one-at-a-time picker, not this section's).
import { bridgeCalls, fakeApi, fakeCore, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { VoiceSection } from "../client";
import type { PluginApi, PointEntry, TurnState } from "@waifucave/moss-plugin-sdk";

afterEach(cleanup);

function mount(api: PluginApi, node: React.ReactNode, core?: ReturnType<typeof fakeCore>) {
  render(<TestLayer runtime={runtimeWith({ api: () => api, ...(core !== undefined ? { core: () => core } : {}) })}>{node}</TestLayer>);
}

/** A fake API whose settings know bots (`key@bot`). */
function api(o: { settings?: Record<string, unknown>; modes?: PointEntry[]; turn?: TurnState; calls?: { name: string; args: unknown }[]; byBot?: Record<string, unknown> } = {}) {
  const a = fakeApi({ pluginId: "moss/voice", settings: o.settings ?? {}, points: { "moss.voice.modes": o.modes ?? [] } });
  const stored = a.stored;
  const watchers = new Set<(s: TurnState) => void>();
  return Object.assign(a, {
    settings: {
      get: async <T,>(key: string, opts?: { bot?: string }) => stored.get(opts?.bot ? `${key}@${opts.bot}` : key) as T | undefined,
      set: async (key: string, value: unknown, opts?: { bot?: string }) => void stored.set(opts?.bot ? `${key}@${opts.bot}` : key, value),
      watch: () => () => undefined,
    },
    turns: { ...a.turns, state: async () => o.turn ?? { name: "device/speech", waiting: 0 }, watch: (_n: string, l: (s: TurnState) => void) => { watchers.add(l); return () => watchers.delete(l); } },
    host: {
      call: async (name: string, args: unknown) => {
        const bot = (args as { bot?: string }).bot;
        if (name === "voiceOf") {
          const p = stored.get(`provider@${bot}`), v = stored.get(`voice@${bot}`);
          const off = stored.get(`silent@${bot}`) === true ? { off: true } : {};
          return typeof p === "string" && p !== "" && typeof v === "string" ? { provider: p, voice: v, from: "user", ...off } : (o.byBot?.[bot!] ?? (off.off ? off : null));
        }
        if (name === "setOff") { stored.set(`silent@${bot}`, (args as { off: boolean }).off ? true : null); return { ok: true }; }
        if (name === "forget") { stored.set(`provider@${bot}`, null); stored.set(`voice@${bot}`, null); return { ok: true }; }
        o.calls?.push({ name, args });
        return { ok: true };
      },
      on: () => () => undefined,
    },
    turnWatchers: watchers,
  }) as PluginApi & { stored: Map<string, unknown>; turnWatchers: Set<(s: TurnState) => void> };
}

describe("Settings › Voice", () => {
  test("no voice picker of its own: which voice speaks is the platform's one-at-a-time picker", async () => {
    mount(api(), <VoiceSection />);
    await act(() => settle(6));
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  test("Speak replies: on while unset; the user's click writes the plugin's own speakReplies", async () => {
    const a = api();
    mount(a, <VoiceSection />);
    await act(() => settle(6));
    const sw = screen.getByRole("switch", { name: "Speak replies" });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    await act(async () => { fireEvent.click(sw); await settle(4); });
    expect(a.stored.get("speakReplies")).toBe(false);
    expect(screen.getByRole("switch", { name: "Speak replies" }).getAttribute("aria-checked")).toBe("false");
  });

  /** What the host half says of coding sessions. */
  const LANGUAGES = [{ value: "", title: "This environment's", now: true }, { value: "de", title: "Deutsch" }, { value: "gsw", title: "Schwiizertüütsch" }];
  function coding(o: { listeners: unknown[]; speakers?: unknown; settings?: Record<string, unknown> }) {
    const a = api({ ...(o.settings !== undefined ? { settings: o.settings } : {}) });
    const call = a.host.call.bind(a.host);
    a.host.call = (async (name: string, args: unknown) => (name === "listeners" ? o.listeners : name === "languageChoices" ? LANGUAGES : name === "speakers" ? (o.speakers ?? { choices: [] }) : call(name, args ?? {}))) as never;
    return a;
  }

  test("coding sessions: who writes down what is said, chosen where two can; its language; the voice they answer in", async () => {
    const a = coding({ listeners: [{ id: "f#f", name: "Fish Audio", ready: true, used: true, price: "$1 an hour", about: "It costs money.", languages: ["de", "gsw"] }, { id: "m#s", name: "This Mac", ready: true, price: "free", about: "Nothing leaves this Mac." }], speakers: { now: "", choices: [{ id: "", name: "MOSS's own" }, { id: "m#s", name: "This Mac" }] } });
    mount(a, <VoiceSection />);
    await act(() => settle(8));
    const listens = within(screen.getByRole("radiogroup", { name: "Writes down what you say" }));
    expect(listens.getAllByRole("radio").map((r) => [r.textContent, r.getAttribute("aria-checked")])).toEqual([["Fish Audio", "true"], ["This Mac", "false"]]);
    // What each costs stands beside it before he picks, its own sentence behind its question mark; the languages are the used one's.
    expect(listens.getAllByRole("radio").map((r) => document.getElementById(r.getAttribute("aria-describedby")!)?.textContent)).toEqual(["$1 an hour", "free"]);
    expect(screen.queryByText("It costs money.")).toBeNull();
    fireEvent.click(listens.getByRole("button", { name: "More about Fish Audio" }));
    expect(screen.getByRole("tooltip").textContent).toBe("It costs money.");
    expect(a.stored.get("listener")).toBeUndefined();
    await act(async () => { fireEvent.click(listens.getByRole("radio", { name: "This Mac" })); await settle(4); });
    expect(a.stored.get("listener")).toBe("m#s");
    // The language, in the page as Settings' other long lists are: the one in force, and Change.
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("This environment's")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    const languages = within(screen.getByRole("radiogroup", { name: "The language you speak" }));
    expect(languages.getAllByRole("radio").map((x) => x.getAttribute("data-value"))).toEqual(["", "de", "gsw"]);
    await act(async () => { fireEvent.click(languages.getByRole("radio", { name: "Deutsch" })); await settle(4); });
    expect(a.stored.get("language")).toBe("de");
    await act(async () => { fireEvent.click(within(screen.getByRole("radiogroup", { name: "Coding sessions answer in" })).getByRole("radio", { name: "This Mac" })); await settle(4); });
    expect(a.stored.get("speaker")).toBe("m#s");
  });

  test("a voice plugin that doesn't say whether it is set up can be picked, alone too", async () => {
    const a = coding({ listeners: [{ id: "q#q", name: "Quiet", ready: false, unsaid: true }] });
    mount(a, <VoiceSection />);
    await act(() => settle(8));
    const radio = screen.getByRole("radio", { name: "Quiet" });
    expect(radio.getAttribute("aria-checked")).toBe("false");
    await act(async () => { fireEvent.click(radio); await settle(4); });
    expect(a.stored.get("listener")).toBe("q#q");
  });

  test("one that is set up and not picked is offered and not used, one that can't stands there and can't be picked, and a language nobody writes down can be changed back", async () => {
    const a = coding({ listeners: [{ id: "f#f", name: "Fish Audio", ready: true }, { id: "m#s", name: "This Mac", ready: false, why: "macOS doesn't write down this language" }], settings: { language: "gsw" } });
    mount(a, <VoiceSection />);
    await act(() => settle(8));
    expect(screen.getAllByRole("radio").map((r) => [r.textContent, r.getAttribute("aria-checked")])).toEqual([["Fish Audio", "false"]]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "This Mac" })); await settle(4); });
    expect(a.stored.get("listener")).toBeUndefined();
    expect(screen.getByText("Pick who writes it down. Until then there is no microphone.")).toBeTruthy();
    expect(screen.getByText("This Mac: macOS doesn't write down this language.")).toBeTruthy();
    expect(screen.getByText("Schwiizertüütsch")).toBeTruthy();
  });

  /** The places the page asked the app to open. */
  const opened = () => bridgeCalls("open").map((c) => c.args[0]);
  /** One used, one that waits for the person's key, one that can't for another reason. */
  const offered = [
    { id: "moss/mac#s", name: "This Mac", ready: true, used: true, price: "Free" },
    { id: "moss/x#x", name: "xAI", ready: false, needs: "key", why: "add your xAI key in Settings first", price: "$0.10 an hour" },
    { id: "moss/o#o", name: "OpenAI", ready: false, why: "set to an address of your own, which MOSS doesn't use for speech", price: "$0.27 an hour", about: "It costs money." },
  ];

  test("a press on one that waits for the person's key goes to where it is entered, and tells the host half which one he wants", async () => {
    const a = coding({ listeners: offered });
    const asked: unknown[] = [];
    const call = a.host.call.bind(a.host);
    a.host.call = (async (name: string, args: unknown) => {
      if (name === "pickWithKey") { asked.push(args); return { ok: true }; }
      return call(name, (args ?? {}) as never);
    }) as never;
    mount(a, <VoiceSection />);
    await act(() => settle(8));
    expect(screen.queryByText(/add your xAI key/)).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^xAI/ })); await settle(8); });
    expect(asked).toEqual([{ id: "moss/x#x" }]);
    expect(opened()).toEqual([{ kind: "settings", section: "key", item: expect.stringMatching(/^moss\/x \d+$/) }]);
    expect(a.stored.get("listener")).toBeUndefined();
  });

  test("a pick that wasn't kept says so, and the next one that is puts that away", async () => {
    const a = coding({ listeners: [offered[0]!, { id: "moss/y#y", name: "Whisper", ready: true }] as never });
    const set = a.settings.set.bind(a.settings);
    a.settings.set = (async () => { throw new Error("The environment didn't answer."); }) as never;
    mount(a, <VoiceSection />);
    await act(() => settle(8));
    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: /^Whisper/ })); await settle(8); });
    expect(screen.getByRole("alert").textContent).toBe("That didn't work: The environment didn't answer.");
    a.settings.set = set as never;
    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: /^Whisper/ })); await settle(8); });
    expect([a.stored.get("listener"), screen.queryByRole("alert")]).toEqual(["moss/y#y", null]);
  });

  test("a press on one that can't for another reason says why, under it, and the next press puts that away", async () => {
    const a = coding({ listeners: offered });
    mount(a, <VoiceSection />);
    await act(() => settle(8));
    const openai = screen.getByRole("button", { name: "OpenAI" });
    expect(screen.queryByRole("note")).toBeNull();
    await act(async () => { fireEvent.click(openai); await settle(4); });
    expect(screen.getByRole("note").textContent).toBe("OpenAI is set to an address of your own, which MOSS doesn't use for speech.");
    await act(async () => { fireEvent.click(openai); await settle(4); });
    expect(screen.queryByRole("note")).toBeNull();
    // The question mark says it too, and one that only waits for the key doesn't need it there: its key sign says so.
    fireEvent.click(screen.getByRole("button", { name: "More about OpenAI" }));
    expect(screen.getByRole("tooltip").textContent).toBe("OpenAI is set to an address of your own, which MOSS doesn't use for speech. It costs money.");
    expect(screen.queryByRole("button", { name: "More about xAI" })).toBeNull();
    expect(opened()).toEqual([]);
    expect(a.stored.get("listener")).toBeUndefined();
  });

  test("when the one he picked can't any more, that is said unasked", async () => {
    mount(coding({ listeners: [offered[0], { ...offered[1], chosen: true, needs: "new-key", why: "xAI didn't take your key" }] }), <VoiceSection />);
    await act(() => settle(8));
    expect(screen.getByText("xAI didn't take your key.")).toBeTruthy();
  });

  test("where nothing can listen it says why, with what to do, and offers no language", async () => {
    mount(coding({ listeners: [{ id: "f#f", name: "Fish Audio", ready: false, why: "add your Fish Audio API key in the Fish Audio plugin's settings" }] }), <VoiceSection />);
    await act(() => settle(8));
    expect(screen.getByText("Fish Audio: add your Fish Audio API key in the Fish Audio plugin's settings.")).toBeTruthy();
    expect(screen.queryByText("The language you speak")).toBeNull();
  });

  /** The engine with its switch, and what the host half says of who one can talk through. */
  function talks(o: { on: boolean; talkers?: unknown[]; refuse?: true }) {
    const a = coding({ listeners: [offered[0]] }), asked: unknown[] = [], turned: unknown[] = [];
    const call = a.host.call.bind(a.host);
    a.host.call = (async (name: string, args: unknown) => {
      if (name === "talkers") return o.talkers ?? [];
      if (name === "talkWithKey") { asked.push(args); return { ok: true }; }
      return call(name, (args ?? {}) as never);
    }) as never;
    const core = fakeCore({ "talk.list": () => ({ talks: [], on: o.on }), "talk.allow": (p) => { turned.push(p); if (o.refuse === true) throw new Error("no"); return { ok: true }; } });
    mount(a, <VoiceSection />, core);
    return { a, core, asked, turned };
  }
  const talkers = [
    { id: "moss/f#f#live", name: "Fish Audio Live 3", ready: false, needs: "key", why: "add your Fish Audio key in Settings first", price: "$1 an hour" },
    { id: "moss/x#x#grok", name: "xAI Grok Voice 3.0", ready: true, price: "$4.80 an hour" },
    { id: "moss/o#o#live", name: "OpenAI GPT Live 1.2", ready: false, why: "set to an address of your own, which MOSS doesn't use for speech" },
  ];
  const sw = () => screen.getByRole("switch", { name: "Talk with your agents" });

  test("talking with a session is off until the person turns it on; who they talk through comes with it, and nobody is used unpicked", async () => {
    const w = talks({ on: false, talkers });
    await act(() => settle(8));
    expect(sw().getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText("Who you talk through")).toBeNull();
    await act(async () => { fireEvent.click(sw()); await settle(8); });
    expect([w.turned, sw().getAttribute("aria-checked")]).toEqual([[{ on: true }], "true"]);
    const list = within(screen.getByRole("radiogroup", { name: "Who you talk through" }));
    expect(list.getAllByRole("radio").map((r) => [r.textContent, r.getAttribute("aria-checked")])).toEqual([["xAI Grok Voice 3.0", "false"]]);
    expect(screen.getByText("Pick who you talk through.")).toBeTruthy();
    expect(list.getByText("$4.80 an hour")).toBeTruthy();
    await act(async () => { fireEvent.click(list.getByRole("radio", { name: "xAI Grok Voice 3.0" })); await settle(4); });
    expect(w.a.stored.get("conversation")).toBe("moss/x#x#grok");
    // Turned off elsewhere, it says so here.
    await act(async () => { w.core.emit("talks_changed", { talks: [], on: false }); await settle(4); });
    expect(sw().getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText("Who you talk through")).toBeNull();
  });

  test("a press on one that waits for the person's key goes to where it is entered; the place the wave leads to is this list", async () => {
    const w = talks({ on: true, talkers });
    await act(() => settle(8));
    expect(within(document.querySelector<HTMLElement>("[data-item=talk]")!).getByText("Who you talk through")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Fish Audio Live 3/ })); await settle(8); });
    expect(w.asked).toEqual([{ id: "moss/f#f#live" }]);
    expect(opened()).toEqual([{ kind: "settings", section: "key", item: expect.stringMatching(/^moss\/f \d+$/) }]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "OpenAI GPT Live 1.2" })); await settle(4); });
    expect(screen.getByRole("note").textContent).toBe("OpenAI GPT Live 1.2 is set to an address of your own, which MOSS doesn't use for speech.");
  });

  test("the one they talk through that lost its key says so, and a switch that wasn't kept goes back", async () => {
    talks({ on: true, refuse: true, talkers: [{ ...talkers[0], chosen: true }, talkers[1]] });
    await act(() => settle(8));
    expect(screen.getByText("Fish Audio Live 3 waits for your key. Press it to add it.")).toBeTruthy();
    await act(async () => { fireEvent.click(sw()); await settle(4); });
    expect(sw().getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe("That wasn't kept. Try again.");
  });

  test("where each still waits for a key, that is what it says to press for", async () => {
    talks({ on: true, talkers: [talkers[0], talkers[2]] });
    await act(() => settle(8));
    expect(screen.getByText("Press one to add your key.")).toBeTruthy();
    expect(screen.queryByText("Pick who you talk through.")).toBeNull();
  });

  test("an engine without talks shows no switch for them", async () => {
    mount(coding({ listeners: [offered[0]] }), <VoiceSection />, fakeCore({}));
    await act(() => settle(8));
    expect(screen.queryByRole("switch", { name: "Talk with your agents" })).toBeNull();
  });
});
