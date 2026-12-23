// The composer on the runtime: sends, stops, model and level changes through the core.
import { card, computerView, fakeApi, fakeApprovals, fakeCore, fakeFiles, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { BotView, ComputerView, SessionView } from "@waifucave/moss-plugin-sdk";
import type { EntryComponent } from "../client/local";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ComposerEntry, MAX_FILE_BYTES, writtenPath } from "../client/entry";
import type { SlashCommand } from "../client/slash";

afterEach(cleanup);

const ALPHA: BotView = { id: "alpha", name: "Alpha", model: "openai/gpt-6", effort: "medium", userLayer: [], state: "idle", computer: "Studio", mainSession: "s_alpha" };
const STUDIO: ComputerView = computerView("Studio", { device: "d1", level: "ask-risky", link: "self", isMain: true });
const session = (extra: Partial<SessionView>): SessionView => ({ id: "s_alpha", kind: "bot", bot: "alpha", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, ...extra });

async function mount(s: SessionView = session({}), opts: { settings?: Record<string, unknown>; openLevel?: number; onNewSession?: (at: { computer: string; folder: string }) => void; onOpenSession?: (id: string) => void; options?: unknown[]; refuseOption?: boolean; refuseLevel?: string; level?: "applied" | "card"; entries?: Parameters<typeof runtimeWith>[0]["entries"]; component?: EntryComponent; refuse?: string; kept?: Map<string, string>; models?: { id: string; name: string; providerName: string; plugin?: string; signedIn?: boolean; endsOn?: string; efforts?: string[]; defaultEffort?: string }[]; modelsRead?: () => Promise<unknown>; commands?: SlashCommand[]; run?: (name: string, args: unknown) => unknown; tokens?: Record<string, number>; calls?: Parameters<typeof fakeCore>[0]; onOpenPlugins?: (id?: string) => void; computers?: ComputerView[]; files?: Parameters<typeof fakeFiles>[0] } = {}) {
  const core = fakeCore({ "computer.setLevel": () => (opts.level === "applied" ? { applied: true } : { applied: false, card: "card-level" }), ...opts.calls });
  // The composer spot's host callbacks: the core decides what each one is (a bot's user layer, a session's model).
  const host: string[][] = [];
  let held: BotView = ALPHA; // what the daemon holds: a pick changes it
  const composerHost = {
    models: opts.modelsRead ?? (async () => ({ models: opts.models ?? [{ id: "openai/gpt-6", name: "GPT-6", providerName: "OpenAI" }, { id: "xai/grok-5", name: "Grok 5", providerName: "xAI" }], ...(opts.options ? { options: opts.options } : {}) })),
    setOption: async (option: string, value: string) => { host.push(["setOption", option, value]); if (opts.refuseOption) throw new Error("refused"); },
    setLevel: async (level: unknown) => { host.push(["setLevel", String(level)]); if (opts.refuseLevel !== undefined) throw new Error(opts.refuseLevel); },
    setModel: async (model: string, effort?: string) => { host.push(["setModel", model, effort ?? ""]); held = { ...held, model, ...(effort !== undefined ? { effort } : {}) }; },
    interrupt: async () => { host.push(["interrupt"]); },
    stop: async () => { host.push(["stop"]); },
    ...(opts.commands
      ? {
          commands: async () => ({ commands: opts.commands! }),
          // The run is recorded at once, as the host takes it: inside the key press or click, or not at all.
          runCommand: (name: string, args?: unknown) => {
            host.push(["runCommand", name, JSON.stringify(args ?? null)]);
            return Promise.resolve().then(() => ({ result: opts.run ? opts.run(name, args) : undefined }));
          },
        }
      : {}),
  };
  const approvals = fakeApprovals();
  const sends: { to: unknown; message: unknown }[] = [];
  const api = fakeApi({
    ...(opts.settings === undefined ? {} : { settings: opts.settings }),
    // The session as the core holds it (`sessions.get`): its model is what a pick last set.
    sessions: { list: async () => [s], get: async () => (held === ALPHA && s.kind !== "bot" ? s : { ...s, model: held.model, ...(held.effort !== undefined ? { effort: held.effort } : {}) }), watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined },
    computers: { list: async () => opts.computers ?? [STUDIO] },
    ...(opts.files ? { files: fakeFiles(opts.files) } : {}),
  });
  const runtime = runtimeWith({
    api: () => api,
    core: () => core,
    composerHost: () => composerHost,
    userSend: () => async (to, message) => {
      if (opts.refuse !== undefined) throw new Error(opts.refuse);
      sends.push({ to, message });
    },
    approvals,
    spot: (name) => (name === "composer.action" ? { shape: "keyed" } : undefined),
    entries: opts.entries ?? [],
    component: () => opts.component,
    ...(opts.tokens ? { tokens: () => opts.tokens! } : {}),
  });
  render(
    <TestLayer runtime={runtime} spot="composer">
      <ComposerEntry props={{ bot: { id: s.kind === "bot" ? "alpha" : "codex", name: s.kind === "bot" ? "Alpha" : "Codex" }, session: s.id, ...(opts.onOpenPlugins ? { onOpenPlugins: opts.onOpenPlugins } : {}), ...(opts.onOpenSession ? { onOpenSession: opts.onOpenSession } : {}), ...(opts.onNewSession ? { onNewSession: opts.onNewSession } : {}), ...(opts.openLevel !== undefined ? { openLevel: opts.openLevel } : {}) }} />
    </TestLayer>,
  );
  await act(() => settle());
  return { core, approvals, sends, host };
}

describe("what the person might write next", () => {
  const code = (extra: Partial<SessionView> = {}) => session({ id: "code-1", kind: "coding", ...extra });
  const calls = { "session.nextMessages": () => ({ messages: ["Add a test", "Push it"] }) };
  const shown = () => [...document.querySelectorAll(".cl-composer__next-one")].map((e) => e.textContent);
  const asks = (core: { calls: { method: string; params?: unknown }[] }) => core.calls.filter((c) => c.method === "session.nextMessages").map((c) => c.params);

  test("stands over an empty box after an answer; a press puts it into the box and sends nothing; words in the box put them away", async () => {
    const { core, sends } = await mount(code(), { calls });
    expect([shown(), asks(core)]).toEqual([["Add a test", "Push it"], [{ id: "code-1" }]]);
    fireEvent.click(screen.getByRole("button", { name: "Push it" }));
    await act(() => settle());
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect([box.value, document.activeElement === box, sends, shown()]).toEqual(["Push it", true, [], []]);
  });

  test("none, and nothing asked for, while the agent works, for a bot, in a side chat, and with the switch in Settings off", async () => {
    for (const [s, settings] of [[code({ status: "prompting" }), {}], [session({}), {}], [code({ sideOf: "code-0" }), {}], [code(), { nextMessages: false }]] as const) {
      const { core } = await mount(s, { calls, settings });
      expect([shown(), asks(core)]).toEqual([[], []]);
      cleanup();
    }
  });

  test("an engine that has none, or doesn't know the call, leaves the box as it is", async () => {
    for (const answer of [() => ({ messages: [] }), () => { throw new Error("no such method"); }]) {
      await mount(code(), { calls: { "session.nextMessages": answer } });
      expect(document.querySelector(".cl-composer__next")).toBeNull();
      cleanup();
    }
  });
});

describe("the composer entry", () => {
  test("sends the draft as the user's words through useUserSend (never a bare session.send), and clears it", async () => {
    const { core, sends } = await mount();
    fireEvent.change(screen.getByRole("textbox", { name: "Message to Alpha" }), { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await act(() => settle());
    expect(sends).toEqual([{ to: { session: "s_alpha" }, message: { text: "Hello" } }]);
    expect(core.calls.some((c) => c.method === "session.send")).toBe(false);
    expect((screen.getByRole("textbox", { name: "Message to Alpha" }) as HTMLTextAreaElement).value).toBe("");
  });

  test("a coding session attached to another environment shows it in the controls row; the list it opens is read-only", async () => {
    const laptop = computerView("Laptop", { device: "d2", level: "ask", link: "lan" });
    const { host, sends } = await mount(
      session({ kind: "coding", bot: undefined, shellMode: "attached", attachedComputer: "d2" }),
      { computers: [STUDIO, laptop] },
    );
    const pill = screen.getByRole("button", { name: "Attached to Laptop" });
    expect(pill.textContent).toContain("Laptop");
    fireEvent.click(pill);
    await act(() => settle());
    const menu = screen.getByRole("menu", { name: "Attached environment" });
    expect(menu.textContent).toContain("Studio");
    expect(menu.textContent).toContain("Laptop");
    expect(menu.textContent).toContain("This environment");
    expect(menu.textContent).toContain("read-only");
    // A press on an environment changes nothing: the agent attaches, the person watches.
    const before = [...host];
    fireEvent.click(screen.getByRole("menuitem", { name: /Studio/ }));
    await act(() => settle());
    expect(host).toEqual(before);
    expect(sends).toEqual([]);
  });

  test("the local attachment appears only with several environments, never in folder mode", async () => {
    const laptop = computerView("Laptop", { device: "d2", level: "ask", link: "lan" });
    const local = session({ kind: "coding", bot: undefined, shellMode: "attached", attachedComputer: "d1" });
    await mount(local, { computers: [STUDIO] });
    expect(screen.queryByRole("button", { name: /Attached to/ })).toBeNull();
    cleanup();
    await mount(session({ kind: "coding", bot: undefined, shellMode: "attached" }), { computers: [STUDIO, laptop] });
    expect(screen.getByRole("button", { name: "Attached to Studio" })).toBeTruthy();
    cleanup();
    await mount(local, { computers: [STUDIO, laptop] });
    expect(screen.getByRole("button", { name: "Attached to Studio" })).toBeTruthy();
    for (const s of [
      session({ kind: "coding", bot: undefined, shellMode: "by-folder", attachedComputer: "d2" }),
      session({ kind: "coding", bot: undefined }),
    ]) {
      cleanup();
      await mount(s, { computers: [STUDIO, laptop] });
      expect(screen.queryByRole("button", { name: /Attached to/ })).toBeNull();
    }
  });

  test("a refused send keeps the draft and says why, in a few words, by the composer", async () => {
    for (const [refuse, said] of [["the user's words go only right after their own key press or click", "press Send, or Enter, again"], ["MOSS isn't running", "MOSS isn't running"], ["bad request", "wasn't sent"]] as const) {
      cleanup();
      await mount(session({}), { refuse });
      const box = screen.getByRole("textbox", { name: "Message to Alpha" }) as HTMLTextAreaElement;
      fireEvent.change(box, { target: { value: "Hello" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => settle());
      expect(box.value).toBe("Hello");
      expect(screen.getByRole("alert").textContent).toContain(said);
      // Typing again takes the notice away.
      fireEvent.change(box, { target: { value: "Hello!" } });
      expect(screen.queryByRole("alert")).toBeNull();
    }
  });

  test("a refusal the engine gave a sentence for shows that sentence, and the draft stays", async () => {
    const sentences = [
      "Not delivered: Studio's MOSS is older and can't take a message from another environment; update MOSS on Studio, then send it again",
      "Not delivered: Studio is off",
    ];
    for (const sentence of sentences) {
      cleanup();
      // As the frame gets it over Electron's IPC: the remote method's name, the error's name, then the app's mark and the sentence.
      await mount(session({}), { refuse: `Error invoking remote method 'moss:user-send': LayerError: the engine said: ${sentence}` });
      const box = screen.getByRole("textbox", { name: "Message to Alpha" }) as HTMLTextAreaElement;
      fireEvent.change(box, { target: { value: "Hello" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => settle());
      expect(box.value).toBe("Hello");
      expect(screen.getByRole("alert").textContent).toBe(`${sentence}. Your message is still here.`);
    }
  });

  test("a failure the app did not mark shows the general line", async () => {
    cleanup();
    await mount(session({}), { refuse: "Error invoking remote method 'moss:user-send': Error: Not delivered: Studio is off" });
    const box = screen.getByRole("textbox", { name: "Message to Alpha" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await act(() => settle());
    expect(box.value).toBe("Hello");
    expect(screen.getByRole("alert").textContent).toBe("Your message wasn't sent. It is still here.");
  });

  test("the theme's composer.controls.inside sets the row under the text inside the box", async () => {
    await mount(session({}), { tokens: { "composer.controls.inside": 1 } });
    expect(document.querySelector(".cl-composer__box > .cl-composer__under[data-inside]")).toBeTruthy();
    cleanup();
    await mount(session({}));
    expect(document.querySelector(".cl-composer__box > .cl-composer__under")).toBeNull();
  });

  test("a running turn shows Stop, which interrupts it", async () => {
    const { core, host } = await mount(session({ status: "prompting" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(host).toEqual([["interrupt"]]);
    expect(core.calls.some((c) => c.method === "session.interrupt")).toBe(false);
  });

  test("a model pick goes through the composer spot's host callback, never a bare core call", async () => {
    const bot = await mount();
    fireEvent.click(screen.getByRole("button", { name: "Model: GPT-6, medium" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Grok 5/ }));
    expect(bot.host).toEqual([["setModel", "xai/grok-5", "medium"]]);
    expect(bot.core.calls.some((c) => c.method === "bot.setUserLayer")).toBe(false);
    cleanup();
    const agent = await mount(session({ id: "agent-1", kind: "agent", parent: "s_alpha", backend: "Codex", model: "openai/gpt-6" }));
    fireEvent.click(screen.getByRole("button", { name: /^Model: GPT-6/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Grok 5/ }));
    expect(agent.host).toEqual([["setModel", "xai/grok-5", ""]]);
  });

  // The picker's model read: the one acceptance row 11 failed on (a packaged run, 2026-11-24).
  test("the first models read is used even though the session's status changed while it ran, and a failed read is tried again", async () => {
    const own = [{ id: "a-1", name: "Agent One", providerName: "Demo", signedIn: true }, { id: "a-2", name: "Agent Two", providerName: "Demo", signedIn: true }];
    // 1. Each read is held open by the test. The session arrives (its status changes), which starts a second read; the FIRST
    //    one finishing is enough: before, its answer was thrown away and the picker waited for the second.
    const reads: { resolve: (v: unknown) => void; reject: (e: Error) => void }[] = [];
    await mount(session({ id: "code-1", kind: "coding", bot: undefined, backend: "demo", model: "a-1" }), {
      modelsRead: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
    });
    expect(reads.length).toBe(2);
    await act(async () => { reads[0]!.resolve({ models: own }); await settle(); });
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    expect(screen.getAllByRole("menuitemradio").length).toBe(2);
    cleanup();
    // 2. A read that fails is read again (not left as one row), and the picker fills.
    let calls = 0;
    await mount(session({ id: "code-1", kind: "coding", bot: undefined, backend: "demo", model: "a-1" }), {
      modelsRead: async () => {
        calls++;
        if (calls <= 2) throw new Error("this document isn't bound to a mount");
        return { models: own };
      },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    expect(screen.getAllByRole("menuitemradio").length).toBe(1);
    await waitFor(() => expect(screen.getAllByRole("menuitemradio").length).toBe(2), { timeout: 4000 });
  });

  test("each option the agent lets the person choose is its own picker, named as the agent names it; a pick goes through the host", async () => {
    const own = [{ id: "a-1", name: "Agent One", providerName: "Demo", signedIn: true }];
    const options = [
      { id: "verbosity", name: "Verbosity", current: "terse", values: [{ value: "terse", name: "Terse" }, { value: "chatty", name: "Chatty" }] },
      { id: "style", current: "a", values: [{ value: "a" }, { value: "b" }] },
    ];
    const coding = await mount(session({ id: "code-1", kind: "coding", bot: undefined, backend: "demo" }), { models: own, options });
    const verbosity = await screen.findByRole("button", { name: "Verbosity: Terse" });
    // No name from the agent: a plain fallback, never the id alone.
    expect(screen.getByRole("button", { name: "Option style: a" })).toBeDefined();
    fireEvent.click(verbosity);
    expect(screen.getByRole("menuitemradio", { name: "Terse" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Chatty" }));
    expect(coding.host).toEqual([["setOption", "verbosity", "chatty"]]);
  });

  test("an option the agent refuses is said, as a refused model is; no options, no pickers", async () => {
    const own = [{ id: "a-1", name: "Agent One", providerName: "Demo", signedIn: true }];
    await mount(session({ id: "code-1", kind: "coding", bot: undefined, backend: "demo" }), { models: own, refuseOption: true, options: [{ id: "v", name: "Verbosity", current: "x", values: [{ value: "x" }, { value: "y" }] }] });
    fireEvent.click(await screen.findByRole("button", { name: "Verbosity: x" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "y" }));
    expect(await screen.findByText("That option wasn't changed.")).toBeDefined();
    cleanup();
    await mount(session({ id: "code-2", kind: "coding", bot: undefined, backend: "demo" }), { models: own });
    expect(screen.queryByRole("button", { name: /Verbosity/ })).toBeNull();
  });

  test("a coding session on an agent's own default still offers the models its agent has, and a pick goes through the host", async () => {
    const own = [{ id: "a-1", name: "Agent One", providerName: "Demo", signedIn: true, efforts: ["low", "high"] }, { id: "a-2", name: "Agent Two", providerName: "Demo", signedIn: true }];
    const coding = await mount(session({ id: "code-1", kind: "coding", bot: undefined, backend: "demo" }), { models: own });
    fireEvent.click(screen.getByRole("button", { name: "Model: Default model" }));
    expect(screen.getAllByRole("menuitemradio").map((r) => r.textContent)).toEqual(expect.arrayContaining([expect.stringContaining("Agent One"), expect.stringContaining("Agent Two")]));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Agent Two/ }));
    expect(coding.host).toEqual([["setModel", "a-2", ""]]);
    cleanup();
    // A bot's conversation with no model of its own, or an agent the user didn't start, gets no picker as before.
    await mount(session({ id: "s_x", kind: "bot" }), { models: own });
    expect(screen.queryByRole("button", { name: "Model: Default model" })).toBeNull();
  });

  test("after a pick the label says the model the daemon now holds, at once", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Model: GPT-6, medium" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Grok 5/ }));
    await act(() => settle());
    expect(screen.getByRole("button", { name: /^Model: Grok 5/ })).toBeTruthy();
  });

  test("the environment's level is a label, not a control: no menu, and computer.setLevel is never called", async () => {
    const { core } = await mount();
    const label = screen.getByLabelText("Approval level on Studio: Ask before risky actions");
    expect(label.tagName).not.toBe("BUTTON");
    fireEvent.click(label);
    expect(screen.queryByRole("menuitemradio")).toBeNull();
    expect(core.calls.some((c) => c.method === "computer.setLevel")).toBe(false);
  });

  test("a coding session's level is set through the host; the cross follows the environment again; a bot's level is words", async () => {
    const coding = await mount(session({ id: "code-9", kind: "coding", bot: undefined, level: "accept-edits" }));
    fireEvent.click(screen.getByRole("button", { name: "Same as Studio" }));
    fireEvent.click(screen.getByRole("button", { name: /^Approval level: / }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Read only/ }));
    await act(() => settle());
    expect(coding.host).toEqual([["setLevel", "null"], ["setLevel", "read-only"]]);
    expect(screen.queryByRole("alert")).toBeNull();
    cleanup();
    await mount();
    expect(screen.queryByRole("button", { name: /^Approval level/ })).toBeNull();
  });

  test("a level the engine refuses is said; a no in MOSS's own question is not", async () => {
    for (const [refuseLevel, said] of [["the engine said: closed", true], ["Fully automatic wasn't confirmed: nothing changed", false]] as const) {
      cleanup();
      await mount(session({ id: "code-9", kind: "coding", bot: undefined, level: "ask" }), { refuseLevel });
      fireEvent.click(screen.getByRole("button", { name: "Same as Studio" }));
      await act(() => settle());
      expect([refuseLevel, screen.queryByRole("alert") !== null]).toEqual([refuseLevel, said]);
    }
  });

  test("a card in this session holds the pills", async () => {
    const { approvals } = await mount();
    act(() => approvals.set([card("c1", { session: "s_alpha" })]));
    expect((screen.getByRole("button", { name: /^Model:/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("a plugin that fills `composer.action` for a key draws that button", async () => {
    const Suggest: EntryComponent = ({ props }) => <button type="button">{`Suggest for ${(props.bot as { name: string }).name}`}</button>;
    await mount(session({}), { component: Suggest, entries: [{ pluginId: "suggest", id: "send", spot: "composer.action", key: "send", component: "Suggest", source: "installed", enabledAt: 1 }] });
    expect(screen.getByRole("button", { name: "Suggest for Alpha" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  test("a voice plugin's button is the microphone: it stands alone while there is nothing to send, and beside Send after", async () => {
    const Talk: EntryComponent = ({ props }) => <button type="button">{`Talk to ${(props.bot as { name: string }).name}`}</button>;
    await mount(session({}), { component: Talk, entries: [{ pluginId: "any-voice", id: "talk", spot: "composer.action", key: "hold-to-talk", component: "Talk", source: "installed", enabledAt: 1 }] });
    expect(screen.getByRole("button", { name: "Talk to Alpha" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Message to Alpha" }), { target: { value: "Hello" } });
    await act(() => settle());
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Talk to Alpha" })).toBeTruthy();
  });

  test("a plugin's button puts words where the cursor is: nothing typed is replaced, and nothing is sent", async () => {
    const Talk: EntryComponent = ({ props }) => <button type="button" onClick={() => (props.insert as (words: string) => void)("green")}>Say it</button>;
    await mount(session({}), { component: Talk, entries: [{ pluginId: "any-voice", id: "talk", spot: "composer.action", key: "voice", component: "Talk", source: "installed", enabledAt: 1 }] });
    const box = screen.getByRole("textbox", { name: "Message to Alpha" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Make it, please" } });
    act(() => { box.focus(); box.setSelectionRange(7, 7); });
    fireEvent.click(screen.getByRole("button", { name: "Say it" }));
    await act(() => settle());
    expect(box.value).toBe("Make it green, please");
    expect([box.selectionStart, box.selectionEnd]).toEqual([13, 13]);
  });

  test("at rest there is no Send, with a microphone or without; it comes with the first word", async () => {
    await mount(session({}), { component: () => null, entries: [{ pluginId: "any-voice", id: "talk", spot: "composer.action", key: "voice", component: "Talk", source: "installed", enabledAt: 1 }] });
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Message to Alpha" }), { target: { value: "Hello" } });
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("a plugin's own button that is not a voice button keeps its place, empty box or not", async () => {
    const Suggest: EntryComponent = ({ props }) => <button type="button">{`Suggest for ${(props.bot as { name: string }).name}`}</button>;
    await mount(session({}), { component: Suggest, entries: [{ pluginId: "suggest", id: "suggest", spot: "composer.action", key: "suggest", component: "Suggest", source: "installed", enabledAt: 1 }] });
    expect(screen.getByRole("button", { name: "Suggest for Alpha" })).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Message to Alpha" }), { target: { value: "Hello" } });
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Suggest for Alpha" })).toBeTruthy();
  });

  test("the model menu lists the signed-in providers' models first; the rest are under More models", async () => {
    const { host } = await mount(session({}), {
      models: [
        { id: "openai/gpt-6", name: "GPT-6", providerName: "OpenAI", signedIn: true },
        { id: "openai/gpt-6-mini", name: "GPT-6 mini", providerName: "OpenAI", signedIn: true },
        { id: "xai/grok-5", name: "Grok 5", providerName: "xAI", signedIn: false },
        { id: "other/x", name: "Other X", providerName: "Other", signedIn: false },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    expect(screen.getAllByRole("menuitemradio").map((e) => e.textContent)).toEqual([expect.stringContaining("GPT-6"), expect.stringContaining("GPT-6 mini")]);
    fireEvent.click(screen.getByRole("menuitem", { name: "More models" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Show all models \(2 more\)/ }));
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(4);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Grok 5/ }));
    expect(host).toEqual([["setModel", "xai/grok-5", "medium"]]);
  });

  test("a model whose provider ends it soon says the day in its row", async () => {
    await mount(session({}), {
      models: [
        { id: "openai/gpt-6", name: "GPT-6", providerName: "OpenAI", signedIn: true, endsOn: "2027-02-18" },
        { id: "openai/gpt-6-mini", name: "GPT-6 mini", providerName: "OpenAI", signedIn: true },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    expect(screen.getAllByRole("menuitemradio").map((e) => /ends (18 \S+|\S+ 18)/.test(e.textContent ?? ""))).toEqual([true, false]);
  });

  test("the model menu offers the current model's effort levels; a pick sets it, and a model that lacks the level gets its own default", async () => {
    const { host } = await mount(session({}), {
      models: [
        { id: "openai/gpt-6", name: "GPT-6", providerName: "OpenAI", signedIn: true, efforts: ["low", "medium", "high"], defaultEffort: "medium" },
        { id: "moonshot/kimi-k3", name: "Kimi K3", providerName: "Moonshot", signedIn: true, efforts: ["low", "max"], defaultEffort: "low" },
        { id: "xai/grok-5", name: "Grok 5", providerName: "xAI", signedIn: true },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Effort/ }));
    const levels = () => within(screen.getByRole("menu", { name: "Effort" })).getAllByRole("menuitemradio");
    const name = (e: Element | undefined) => e?.querySelector(".cl-menu__label")?.textContent;
    expect(levels().map(name)).toEqual(["Low", "Medium", "High"]);
    expect(name(levels().find((e) => e.getAttribute("aria-checked") === "true"))).toBe("Medium");
    fireEvent.click(levels()[2]!);
    expect(host).toEqual([["setModel", "openai/gpt-6", "high"]]);
    // Kimi K3 has no "high": it gets its own default, not a level it would refuse.
    await waitFor(() => expect(screen.getByRole("button", { name: /^Model:.*high/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Kimi K3/ }));
    expect(host.at(-1)).toEqual(["setModel", "moonshot/kimi-k3", "low"]);
  });

  test("a session's model is read by its name while the list isn't there, and when no list names it", async () => {
    await mount(session({ id: "code-9", kind: "coding", bot: undefined, model: "anthropic/claude-opus-5-6" }), { modelsRead: () => new Promise(() => undefined) });
    expect(screen.getByRole("button", { name: /^Model:/ }).textContent).toBe("Opus 5.6");
    cleanup();
    await mount(session({ id: "code-9", kind: "coding", bot: undefined, model: "anthropic/claude-opus-5-6" }));
    expect(screen.getByRole("button", { name: /^Model:/ }).textContent).toBe("Opus 5.6");
    expect(document.body.textContent).not.toContain("anthropic/");
  });

  test("a model with no effort setting shows no Effort section", async () => {
    await mount(session({}), { models: [{ id: "openai/gpt-6", name: "GPT-6", providerName: "OpenAI", signedIn: true }] });
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(1);
  });

  test("a model a third-party plugin brings names that plugin; MOSS's own don't", async () => {
    await mount(session({}), {
      models: [
        { id: "openai/gpt-6", name: "GPT-6", providerName: "OpenAI", plugin: "moss/openai", signedIn: true },
        { id: "acme/zed-1", name: "Zed 1", providerName: "Acme", plugin: "acme-models", signedIn: true },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    const rows = screen.getAllByRole("menuitemradio").map((e) => e.textContent ?? "");
    expect(rows.find((t) => t.includes("Zed 1"))).toContain("Acme · from acme-models");
    expect(rows.find((t) => t.includes("GPT-6"))).not.toContain("from");
  });

  const CODING = session({ id: "code-1", kind: "coding", bot: undefined, root: "home/Studio/projects/moss", branch: "main" } as Partial<SessionView>);

  test("how full the context is: a meter whose card says it in numbers; Escape goes back to the meter; an agent that reports none has no meter", async () => {
    await mount(CODING, { calls: { "session.context": () => ({ used: 0.643, tokens: 450_100, window: 700_000 }) } });
    const meter = screen.getByRole("button", { name: "Context: 64% used" });
    fireEvent.click(meter);
    const card = screen.getByRole("dialog", { name: "Context" });
    expect(card.textContent).toBe("Context64% used450.1K / 700K249.9K free. Older messages are summarized before it is full.");
    fireEvent.keyDown(card, { key: "Escape" });
    expect([screen.queryByRole("dialog"), document.activeElement]).toEqual([null, meter]);
    cleanup();
    await mount(CODING, { calls: { "session.context": () => ({ reported: false }) } });
    // Its room is kept from the start, so the row's other buttons stay where they are when it comes.
    expect(document.querySelector(".cl-composer__under")!.lastElementChild!.className).toBe("cl-composer__meter-room");
    expect(screen.queryByRole("button", { name: /^Context/ })).toBeNull();
  });

  test("the + menu lists the session's plugins and opens one's page, or all of them; the permissions are there too", async () => {
    const opened: (string | undefined)[] = [];
    await mount(CODING, { onOpenPlugins: (id) => opened.push(id), calls: { "session.context": () => null, "session.connectors": () => ({ total: 2, needSignIn: 1, items: [{ plugin: "calendar", name: "Calendar", needSignIn: false }, { plugin: "issues", name: "Issues", needSignIn: true }] }) } as never });
    const add = () => fireEvent.click(document.querySelector(".cl-composer__row button[aria-haspopup=menu]")!);
    add();
    const top = [...document.querySelectorAll(".cl-menu:not([data-second]) .cl-menu__label")].map((e) => e.textContent);
    expect(top.slice(0, 3)).toEqual(["Add files or pictures", "Plugin commands", "Plugins"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Plugins" }));
    expect([...document.querySelectorAll("[data-second] [role=menuitem]")].map((e) => e.textContent)).toEqual(["Calendar", "IssuesSign in", "All plugins"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Calendar" }));
    add();
    fireEvent.click(screen.getByRole("menuitem", { name: "Plugins" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "All plugins" }));
    expect(opened).toEqual(["calendar", undefined]);
  });

  test("a chat's box says Reply, and its levels are told by what they do there", async () => {
    await mount(session({ id: "c1", kind: "coding", bot: undefined, chat: {}, level: "ask-risky" }), { calls: { "session.context": () => null } });
    expect(screen.getByRole("textbox").getAttribute("placeholder")).toBe("Reply");
    fireEvent.click(screen.getByText("Ask when needed"));
    expect(screen.getAllByRole("menuitemradio").map((e) => e.querySelector(".cl-menu__label")!.textContent)).toEqual(["Read only", "Ask before every tool", "Ask when needed", "Fully automatic"]);
  });

  test("a chat's own folder isn't shown: only where it runs", async () => {
    await mount(session({ id: "c1", kind: "coding", bot: undefined, chat: {}, root: "home/Studio/.moss-chats/c1" }), { calls: { "session.context": () => null } });
    expect(document.querySelector('[data-place="environment"]')?.textContent).toBe("Studio");
    expect(document.querySelector('[data-place="folder"]')).toBeNull();
  });

  test("the folder's menu: shown here, its repository, its path; on another environment there is no file manager to show it in", async () => {
    const calls = { "session.context": () => null, "session.folderOpen": () => ({ ok: true }), "session.changes": () => ({ label: "main", repository: "acme/moss", added: 0, removed: 0, files: 0, uncommitted: 0, prs: [], canCreatePr: false }) } as never;
    const { core } = await mount(CODING, { calls });
    const rows = () => { fireEvent.click(screen.getByRole("button", { name: "Folder: moss" })); return [...document.querySelectorAll("[role=menuitem] .cl-menu__label")].map((e) => e.textContent); };
    expect(rows()).toEqual(["Show the folder", "Open repository on GitHub", "Copy path"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Show the folder" }));
    expect(core.calls.filter((c) => c.method === "session.folderOpen").map((c) => c.params)).toEqual([{ id: "code-1" }]);
    cleanup();
    await mount({ ...CODING, computer: "Laptop", root: "home/Laptop/projects/moss" }, { calls, computers: [STUDIO, computerView("Laptop", { device: "d2", level: "ask-risky", link: "direct" })] });
    expect(rows()).toEqual(["Open repository on GitHub", "Copy path"]);
    expect([writtenPath("home/Studio/projects/moss"), writtenPath("home/Studio"), writtenPath("disk/x")]).toEqual(["~/projects/moss", "~", "disk/x"]);
  });

  test("the branch's menu: another branch, one that is open elsewhere can't be taken, a name nobody has makes one; a refusal shows", async () => {
    let refuse = false;
    const { core } = await mount(CODING, { calls: {
      "session.context": () => null,
      "session.branches": () => ({ current: "main", branches: [{ name: "main" }, { name: "fix-tabs" }, { name: "lane", elsewhere: true }] }),
      "session.switchBranch": ({ branch }: { branch: string }) => { if (refuse) throw new Error("An agent works in that folder."); return { branch }; },
    } as never });
    const open = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Branch: main" }));
      await act(() => settle());
      fireEvent.click(screen.getByRole("menuitem", { name: "Switch branch" }));
    };
    const asked = () => core.calls.filter((c) => c.method === "session.switchBranch").map((c) => c.params);
    await open();
    expect(screen.queryByRole("menuitem", { name: "main" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: /^lane/ }));
    expect(asked()).toEqual([]);
    fireEvent.click(screen.getByRole("menuitem", { name: "fix-tabs" }));
    await open();
    refuse = true;
    fireEvent.change(screen.getByRole("textbox", { name: "Find or name a branch" }), { target: { value: "new-one" } });
    fireEvent.click(screen.getByRole("menuitem", { name: "New branch new-one" }));
    await act(() => settle());
    expect(asked()).toEqual([{ id: "code-1", branch: "fix-tabs" }, { id: "code-1", branch: "new-one", create: true }]);
    expect(screen.getByText("An agent works in that folder.")).toBeTruthy();
  });

  describe("the slash menu", () => {
    const ECHO: SlashCommand = { name: "echo.say", pluginId: "echo", pluginName: "Echo", description: "Says it back", args: { type: "object", required: ["text"], properties: { text: { type: "string" } } }, scope: "both", own: false };
    const MINE: SlashCommand = { name: "alpha.wave", pluginId: "alpha", pluginName: "Alpha", description: "Waves", own: true };
    const AGENTS_ONLY: SlashCommand = { name: "coder.lint", pluginId: "coder", pluginName: "Coder", description: "Lints", scope: "agents", own: false };

    test("a / lists the running plugins' commands for this session, the bot's own first; a pick runs it with the rest of the line, never sends it", async () => {
      const { host, sends } = await mount(session({}), { commands: [MINE, ECHO, AGENTS_ONLY], run: (_n, a) => `heard ${(a as { text: string }).text}` });
      const box = screen.getByRole("textbox", { name: "Message to Alpha" });
      fireEvent.change(box, { target: { value: "/" } });
      await act(() => settle());
      const options = screen.getAllByRole("option").map((o) => o.textContent);
      // The agents-only plugin's command isn't offered in a bot's conversation.
      expect(options.length).toBe(2);
      expect(options[0]).toContain("/wave");
      expect(options[0]).toContain("This bot's");
      expect(options[1]).toContain("/say");
      fireEvent.change(screen.getByRole("combobox"), { target: { value: "/say hello there" } });
      await act(() => settle());
      fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
      expect(host.filter((h) => h[0] === "runCommand")).toEqual([["runCommand", "echo.say", JSON.stringify({ text: "hello there" })]]);
      await act(() => settle());
      expect(sends).toEqual([]);
      const row = screen.getByRole("status", { name: "Result of /say" });
      expect(row.textContent).toContain("heard hello there");
      // The draft went to the plugin, so the box is empty; the row stays until dismissed.
      expect((screen.getByRole("textbox", { name: "Message to Alpha" }) as HTMLTextAreaElement).value).toBe("");
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(screen.queryByRole("status", { name: "Result of /say" })).toBeNull();
    });

    test("a refusal shows as a row, and the line stays to fix", async () => {
      const { host } = await mount(session({}), { commands: [ECHO], run: () => { throw new Error("Error invoking remote method 'moss:composer': Error: echo.say: args at /text fail \"maxLength\""); } });
      fireEvent.change(screen.getByRole("textbox", { name: "Message to Alpha" }), { target: { value: "/say too long" } });
      await act(() => settle());
      fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
      await act(() => settle());
      expect(host.filter((h) => h[0] === "runCommand").length).toBe(1);
      const row = screen.getByRole("status", { name: "/say didn't run" });
      expect(row.textContent).toContain('echo.say: args at /text fail "maxLength"');
      expect(row.textContent).not.toContain("invoking remote method");
      expect((screen.getByRole("combobox") as HTMLTextAreaElement).value).toBe("/say too long");
    });

    test("args that don't fit the schema are refused here, and nothing runs", async () => {
      const { host } = await mount(session({}), { commands: [MINE] });
      fireEvent.change(screen.getByRole("textbox", { name: "Message to Alpha" }), { target: { value: "/wave at everyone" } });
      await act(() => settle());
      fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
      await act(() => settle());
      expect(host.filter((h) => h[0] === "runCommand")).toEqual([]);
      expect(screen.getByRole("status", { name: "/wave didn't run" }).textContent).toContain("takes nothing after its name");
    });

    test("in an agent's tab, a bots-only plugin's command isn't offered and an agents-only one is", async () => {
      await mount(session({ kind: "agent", bot: undefined }), { commands: [ECHO, AGENTS_ONLY, { ...MINE, scope: "bots" }] });
      fireEvent.change(screen.getByRole("textbox", { name: "Message to Codex" }), { target: { value: "/" } });
      await act(() => settle());
      const shown = screen.getAllByRole("option").map((o) => o.querySelector(".cl-composer__slash-name")?.textContent);
      expect(shown).toEqual(["/say", "/lint"]);
    });

    test("a composer whose command list the app refuses (its plugin holds no commands.run) offers none, and / is plain text", async () => {
      const { sends } = await mount();
      fireEvent.change(screen.getByRole("textbox", { name: "Message to Alpha" }), { target: { value: "/say hi" } });
      await act(() => settle());
      expect(screen.queryAllByRole("option")).toEqual([]);
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Message to Alpha" }), { key: "Enter" });
      await act(() => settle());
      expect(sends).toEqual([{ to: { session: "s_alpha" }, message: { text: "/say hi" } }]);
    });
  });

  describe("attachments", () => {
    const png = (name = "shot.png"): File => new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" });

    test("a picture pasted into the box rides the send as its bytes, and the chip clears with the words", async () => {
      const { sends } = await mount();
      const box = screen.getByRole("textbox", { name: "Message to Alpha" });
      fireEvent.paste(box, { clipboardData: { files: [png()], types: ["Files"], getData: () => "" } });
      await act(() => settle());
      expect(screen.getByRole("button", { name: "Remove shot.png" })).toBeTruthy();
      fireEvent.change(box, { target: { value: "look at this" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => settle());
      expect(sends).toEqual([{ to: { session: "s_alpha" }, message: { text: "look at this", images: [{ mediaType: "image/png", data: new Uint8Array([137, 80, 78, 71]) }] } }]);
      expect(screen.queryByRole("button", { name: "Remove shot.png" })).toBeNull();
    });

    test("a picture's preview is given back when the picture goes, one still there keeps its own", async () => {
      const made: string[] = [], back: string[] = [];
      const real = { make: URL.createObjectURL, give: URL.revokeObjectURL };
      URL.createObjectURL = () => { made.push(`blob:test/${made.length}`); return made.at(-1)!; };
      URL.revokeObjectURL = (u) => { back.push(u); };
      try {
        await mount();
        fireEvent.paste(screen.getByRole("textbox", { name: "Message to Alpha" }), { clipboardData: { files: [png("one.png"), png("two.png")], types: ["Files"], getData: () => "" } });
        await act(() => settle());
        fireEvent.click(screen.getByRole("button", { name: "Remove one.png" }));
        await act(() => settle());
        expect([made.length, back]).toEqual([2, [made[0]!]]);
        cleanup();
        expect(back).toEqual(made);
      } finally { URL.createObjectURL = real.make; URL.revokeObjectURL = real.give; }
    });

    test("a picture dropped on the box attaches the same way", async () => {
      const { sends } = await mount();
      const root = document.querySelector(".cl-composer") as HTMLElement;
      fireEvent.drop(root, { dataTransfer: { types: ["Files"], files: [png("dropped.png")] } });
      await act(() => settle());
      expect(screen.getByRole("button", { name: "Remove dropped.png" })).toBeTruthy();
      fireEvent.change(screen.getByRole("textbox", { name: "Message to Alpha" }), { target: { value: "dropped" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => settle());
      expect(sends).toEqual([{ to: { session: "s_alpha" }, message: { text: "dropped", images: [{ mediaType: "image/png", data: new Uint8Array([137, 80, 78, 71]) }] } }]);
    });

    test("the + button picks pictures through the files door and they ride the send", async () => {
      const grant = { token: "grant:12345678-1234-4234-8234-123456789012", name: "picked.jpg", kind: "file" as const, access: "read" as const, size: 4 };
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([255, 216, 255, 217]).buffer })) as unknown as typeof fetch;
      try {
        const { sends } = await mount(session({}), { files: { pickOpen: async () => ({ grants: [grant] }), url: (t: string) => `/_g/${t.slice(6)}` } });
        fireEvent.click(screen.getByRole("button", { name: "Add" }));
        fireEvent.click(screen.getByRole("menuitem", { name: "Add pictures" }));
        await act(() => settle());
        expect(screen.getByRole("button", { name: "Remove picked.jpg" })).toBeTruthy();
        fireEvent.change(screen.getByRole("textbox", { name: "Message to Alpha" }), { target: { value: "picked" } });
        fireEvent.click(screen.getByRole("button", { name: "Send" }));
        await act(() => settle());
        expect(sends).toEqual([{ to: { session: "s_alpha" }, message: { text: "picked", images: [{ mediaType: "image/jpeg", data: new Uint8Array([255, 216, 255, 217]) }] } }]);
      } finally {
        globalThis.fetch = realFetch;
      }
    });

    test("what is not a PNG, JPEG or WebP picture is refused in a line, never silently held", async () => {
      await mount();
      const box = screen.getByRole("textbox", { name: "Message to Alpha" });
      fireEvent.paste(box, { clipboardData: { files: [new File(["notes"], "notes.txt", { type: "text/plain" })], types: ["Files"], getData: () => "" } });
      await act(() => settle());
      expect(screen.queryByRole("button", { name: "Remove notes.txt" })).toBeNull();
      expect(screen.getByRole("alert").textContent).toContain("Only PNG, JPEG and WebP pictures can be attached here.");
    });

    const coding = (): SessionView => session({ kind: "coding", bot: undefined });
    const file = (name: string, body = "notes", size?: number): File => {
      const f = new File([body], name, { type: "text/plain" });
      if (size !== undefined) Object.defineProperty(f, "size", { value: size });
      return f;
    };
    const paste = async (...files: File[]): Promise<void> => {
      fireEvent.paste(screen.getByRole("textbox"), { clipboardData: { files, types: ["Files"], getData: () => "" } });
      await act(() => settle());
    };

    test("a coding session takes any file: the menu says so, it stands as a chip with its name, and goes with the words beside a picture", async () => {
      const { sends } = await mount(coding());
      fireEvent.click(screen.getByRole("button", { name: "Add" }));
      expect(screen.getByRole("menuitem", { name: "Add files or pictures" })).toBeTruthy();
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await paste(file("notes.txt"), png());
      expect([...document.querySelectorAll(".cl-composer__attachment")].map((e) => e.getAttribute("title"))).toEqual(["notes.txt", "shot.png"]);
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "read this" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => settle());
      expect(sends.map((s) => s.message)).toEqual([{
        text: "read this",
        images: [{ mediaType: "image/png", data: new Uint8Array([137, 80, 78, 71]) }],
        files: [{ name: "notes.txt", data: new TextEncoder().encode("notes") }],
      }]);
      expect(document.querySelector(".cl-composer__attachment")).toBeNull();
    });

    test("a ninth file, one over 20 MB, an empty one and a folder are each refused in a line", async () => {
      await mount(coding());
      await paste(file("big.log", "x", MAX_FILE_BYTES + 1));
      expect(screen.getByRole("alert").textContent).toBe("A file over 20 MB wasn't attached.");
      await paste(file("nothing.txt", ""));
      expect(screen.getByRole("alert").textContent).toBe("nothing.txt is empty or couldn't be read, so it wasn't attached.");
      const folder = file("src", "x");
      folder.arrayBuffer = () => Promise.reject(new Error("a folder"));
      await paste(folder);
      expect(screen.getByRole("alert").textContent).toContain("src is empty or couldn't be read");
      expect(document.querySelector(".cl-composer__attachment")).toBeNull();
      await paste(...Array.from({ length: 9 }, (_, i) => file(`${i}.txt`)));
      expect(document.querySelectorAll(".cl-composer__attachment").length).toBe(8);
      expect(screen.getByRole("alert").textContent).toBe("A message can carry at most 8 files.");
    });

    test("the engine's no to a file is shown in its own words, and the words and the file stay", async () => {
      await mount(coding(), { refuse: "the engine said: that file is a program, and a program can't be sent" });
      await paste(file("tool"));
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "run it" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => settle());
      expect(screen.getByRole("alert").textContent).toContain("that file is a program");
      expect(screen.getByRole("button", { name: "Remove tool" })).toBeTruthy();
      expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("run it");
      expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
    });

    test("a fifth picture is refused in a line; four ride", async () => {
      const { sends } = await mount();
      const box = screen.getByRole("textbox", { name: "Message to Alpha" });
      fireEvent.paste(box, { clipboardData: { files: [png("1.png"), png("2.png"), png("3.png"), png("4.png"), png("5.png")], types: ["Files"], getData: () => "" } });
      await act(() => settle());
      expect(screen.queryByRole("button", { name: "Remove 5.png" })).toBeNull();
      expect(screen.getByRole("alert").textContent).toContain("A message can carry at most 4 pictures.");
      fireEvent.change(box, { target: { value: "four" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => settle());
      expect((sends[0]!.message as { images: unknown[] }).images.length).toBe(4);
    });

    test("a refused send keeps the picture; removing its chip lets it go", async () => {
      const { sends } = await mount(session({}), { refuse: "bad request" });
      const box = screen.getByRole("textbox", { name: "Message to Alpha" });
      fireEvent.paste(box, { clipboardData: { files: [png()], types: ["Files"], getData: () => "" } });
      await act(() => settle());
      fireEvent.change(box, { target: { value: "keep me" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => settle());
      expect(sends).toEqual([]);
      expect(screen.getByRole("button", { name: "Remove shot.png" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Remove shot.png" }));
      expect(screen.queryByRole("button", { name: "Remove shot.png" })).toBeNull();
    });
  });

  test("the draft outlives a reload of the window's document (a plugin with its own layer installed), per conversation", async () => {
    sessionStorage.clear();
    await mount(session({}));
    fireEvent.change(screen.getByRole("textbox", { name: "Message to Alpha" }), { target: { value: "half a thought" } });
    await act(() => settle());
    // The document goes with no unmount (a reload runs no cleanup): the window's session storage as it was.
    const atReload = Object.fromEntries(Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)!).map((k) => [k, sessionStorage.getItem(k)!]));
    const restore = () => { sessionStorage.clear(); for (const [k, v] of Object.entries(atReload)) sessionStorage.setItem(k, v); };
    cleanup();
    restore();
    await mount(session({}));
    expect((screen.getByRole("textbox", { name: "Message to Alpha" }) as HTMLTextAreaElement).value).toBe("half a thought");
    // Another conversation's composer starts empty.
    cleanup();
    restore();
    await mount(session({ id: "s_other" }));
    expect((screen.getByRole("textbox", { name: "Message to Alpha" }) as HTMLTextAreaElement).value).toBe("");
  });

  test("asked by the session's own menu, the level's menu opens under the box, once the level can be changed", async () => {
    await mount(session({ id: "code-1", kind: "coding", bot: undefined, level: "ask" }), { openLevel: 1 });
    expect(screen.getByRole("menuitemradio", { name: /^Read only/ })).toBeTruthy();
  });

  describe("the environment under the box", () => {
    const mine = (extra: Partial<SessionView> = {}): SessionView => session({ id: "code-1", kind: "coding", bot: undefined, title: "Garden calendar", root: "home/Studio/projects/garden", ...extra });
    const THREE = [STUDIO, computerView("Laptop", { device: "d2", level: "ask", link: "lan" }), computerView("Attic", { device: "d3", level: "ask", state: "offline" }), computerView("Phone", { device: "d4", level: "ask", link: "lan", kind: "phone" })];
    const calls = { "session.moveStatus": () => null };

    test("a press says where the session works and offers the others; one that is off is greyed and says so, a phone isn't listed", async () => {
      await mount(mine(), { computers: THREE, calls, onOpenSession: () => undefined });
      fireEvent.click(screen.getByRole("button", { name: /Studio/, expanded: false }));
      const rows = [...document.querySelectorAll<HTMLElement>("[role^=menuitem]")];
      expect(rows.map((e) => e.querySelector(".cl-menu__label")!.textContent)).toEqual(["Studio", "Continue on Laptop", "Continue on Attic"]);
      expect(rows[2]!.textContent).toContain("Off");
      fireEvent.click(rows[2]!);
      expect(screen.queryByRole("dialog", { name: /Move/ })).toBeNull();
    });

    test("a chat's says only where it runs: it can't go on elsewhere yet, and its folder starts no other session", async () => {
      await mount(mine({ chat: {} }), { computers: THREE, calls, onOpenSession: () => undefined, onNewSession: () => undefined });
      expect(document.querySelector('[data-place="environment"]')?.textContent).toBe("Studio");
      expect(screen.queryByRole("button", { name: /Studio/, expanded: false })).toBeNull();
    });

    test("Continue on opens the page that moves it, and nothing is asked of the session before a press there", async () => {
      const { core } = await mount(mine(), { computers: THREE, calls, onOpenSession: () => undefined });
      fireEvent.click(document.querySelector<HTMLElement>("button[data-place=environment]")!);
      fireEvent.click(screen.getByText("Continue on Laptop"));
      await act(() => settle());
      expect(screen.getByRole("dialog", { name: "Move Garden calendar to Laptop" })).toBeTruthy();
      expect(core.calls.filter((c) => c.method.startsWith("session.move")).map((c) => c.method)).toEqual(["session.moveStatus"]);
    });

    test("New session begins in the same folder here, New session on in it elsewhere; a session that can't be moved has these two alone", async () => {
      const asked: unknown[] = [];
      const at = { computers: THREE, calls, onOpenSession: () => undefined, onNewSession: (x: unknown) => { asked.push(x); } };
      const open = () => fireEvent.click(document.querySelector<HTMLElement>("button[data-place=environment]")!);
      await mount(mine(), at);
      open();
      fireEvent.click(screen.getByRole("menuitem", { name: "New session" }));
      open();
      fireEvent.click(screen.getByRole("menuitem", { name: "New session on" }));
      fireEvent.click(document.querySelector<HTMLElement>("[data-second] [role=menuitem]")!);
      expect(asked).toEqual([{ computer: "Studio", folder: "garden" }, { computer: "Laptop", folder: "garden" }]);
      cleanup();
      await mount(mine({ project: { id: "p1", name: "Shop" } } as Partial<SessionView>), at);
      open();
      expect([...document.querySelectorAll("[role^=menuitem] .cl-menu__label")].map((e) => e.textContent)).toEqual(["Studio", "New session", "New session on"]);
    });

    test("where nothing can be moved the name stays plain words: a project's session, one that works elsewhere, no other environment", async () => {
      const plain = async (s: SessionView, computers: ComputerView[]) => {
        await mount(s, { computers, calls, onOpenSession: () => undefined });
        const e = document.querySelector("[data-place=environment]")!.tagName;
        cleanup();
        return e;
      };
      expect([await plain(mine({ project: { id: "p1", name: "Shop" } } as Partial<SessionView>), THREE), await plain(mine({ computer: "Laptop" }), THREE), await plain(mine(), [STUDIO])]).toEqual(["SPAN", "SPAN", "SPAN"]);
    });
  });
});
