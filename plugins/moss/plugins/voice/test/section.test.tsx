// MOSS Voice's part in the window: Settings › Voice ("Speak replies" in its own settings; which voice speaks is the
// platform's one-at-a-time picker, not this section's).
import { fakeApi, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { VoiceSection } from "../client";
import { whyNot } from "../client/section";
import type { PluginApi, PointEntry, TurnState } from "@waifucave/moss-plugin-sdk";

afterEach(cleanup);

function mount(api: PluginApi, node: React.ReactNode) {
  render(<TestLayer runtime={runtimeWith({ api: () => api })}>{node}</TestLayer>);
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
  function coding(o: { listeners: unknown[]; speakers?: unknown; settings?: Record<string, unknown> }) {
    const a = api({ ...(o.settings !== undefined ? { settings: o.settings } : {}) });
    const call = a.host.call.bind(a.host);
    a.host.call = (async (name: string, args: unknown) => (name === "listeners" ? o.listeners : name === "speakers" ? (o.speakers ?? { choices: [] }) : call(name, args ?? {}))) as never;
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
    expect([...screen.getByRole("combobox").querySelectorAll("option")].map((x) => x.value)).toEqual(["", "de", "gsw"]);
    await act(async () => { fireEvent.click(listens.getByRole("radio", { name: "This Mac" })); await settle(4); });
    expect(a.stored.get("listener")).toBe("m#s");
    await act(async () => { fireEvent.change(screen.getByRole("combobox"), { target: { value: "de" } }); await settle(4); });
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
    expect(screen.getAllByRole("radio").map((r) => [r.textContent, r.getAttribute("aria-checked"), (r as HTMLButtonElement).disabled])).toEqual([["Fish Audio", "false", false], ["This Mac", "false", true]]);
    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: "This Mac" })); await settle(4); });
    expect(a.stored.get("listener")).toBeUndefined();
    expect(screen.getByText("Pick who writes it down. Until then coding sessions show no microphone.")).toBeTruthy();
    expect(screen.getByText("This Mac: macOS doesn't write down this language.")).toBeTruthy();
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("gsw");
  });

  test("those that can't be picked for the same reason share a line", () => {
    const key = (name: string) => ({ name, why: `add your ${name} key in Settings first` });
    expect(whyNot([key("Google"), key("OpenAI"), { name: "xAI", why: "xAI didn't take your key" }, key("OpenRouter")])).toEqual(["Google, OpenAI and OpenRouter: add your key in Settings first.", "xAI: didn't take your key."]);
    expect(whyNot([{ name: "OpenAI", why: "set to an address of your own, which MOSS doesn't use for speech" }])).toEqual(["OpenAI: set to an address of your own, which MOSS doesn't use for speech."]);
    expect(whyNot([key("Fish Audio")])).toEqual(["Fish Audio: add your Fish Audio key in Settings first."]);
  });

  test("where nothing can listen it says why, with what to do, and offers no language", async () => {
    mount(coding({ listeners: [{ id: "f#f", name: "Fish Audio", ready: false, why: "add your Fish Audio API key in the Fish Audio plugin's settings" }] }), <VoiceSection />);
    await act(() => settle(8));
    expect(screen.getByText("Fish Audio: add your Fish Audio API key in the Fish Audio plugin's settings.")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
