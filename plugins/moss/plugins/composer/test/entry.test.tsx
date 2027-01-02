// The composer on the runtime: sends, stops, model and level changes through the core.
import { card, computerView, emitLayerMessage, fakeApi, fakeApprovals, fakeCore, fakeFiles, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { BotView, ComputerView, SessionView } from "@waifucave/moss-plugin-sdk";
import type { EntryComponent } from "../client/local";
import { FRESH_MS } from "@waifucave/moss-plugin-sdk/answers";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { useFill } from "@waifucave/moss-plugin-sdk/ui";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { forgetUnsent } from "../client/unsent";
import { ComposerEntry, type ComposerEntryProps, type HandedPart, MAX_FILE_BYTES, MAX_PICTURE_BYTES, writtenPath, lastAnswer, readLastAnswer } from "../client/entry";
import type { SlashCommand } from "../client/slash";

afterEach(() => { cleanup(); forgetUnsent(); });

const ALPHA: BotView = { id: "alpha", name: "Alpha", model: "openai/gpt-6", effort: "medium", userLayer: [], state: "idle", computer: "Studio", mainSession: "s_alpha" };
const STUDIO: ComputerView = computerView("Studio", { device: "d1", level: "ask-risky", link: "self", isMain: true });
const session = (extra: Partial<SessionView>): SessionView => ({ id: "s_alpha", kind: "bot", bot: "alpha", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, ...extra });

async function mount(s: SessionView = session({}), opts: { onStop?: ComposerEntryProps["onStop"]; refuseStop?: true; onComputers?: (l: () => void) => void; onHanded?: ComposerEntryProps["onHanded"]; lead?: true; stands?: Parameters<typeof runtimeWith>[0]["kept"]; task?: boolean; fill?: { text: string; n: number }; settings?: Record<string, unknown>; openLevel?: number; onNewSession?: (at: { computer: string; folder: string }) => void; onOpenSession?: (id: string) => void; options?: unknown[]; refuseOption?: boolean | string; refuseLevel?: string; level?: "applied" | "card"; entries?: Parameters<typeof runtimeWith>[0]["entries"]; component?: EntryComponent; refuse?: string; kept?: Map<string, string>; models?: { id: string; name: string; providerName: string; plugin?: string; signedIn?: boolean; endsOn?: string; efforts?: string[]; defaultEffort?: string }[]; modelsRead?: () => Promise<unknown>; commands?: SlashCommand[]; run?: (name: string, args: unknown) => unknown; tokens?: Record<string, number>; calls?: Parameters<typeof fakeCore>[0]; onOpenMemory?: () => void; onOpenPlugins?: (id?: string) => void; actions?: ComposerEntryProps["actions"]; onActions?: ComposerEntryProps["onActions"]; computers?: ComputerView[]; files?: Parameters<typeof fakeFiles>[0] } = {}) {
  const core = fakeCore({ "computer.setLevel": () => (opts.level === "applied" ? { applied: true } : { applied: false, card: "card-level" }), ...opts.calls });
  // The composer spot's host callbacks: the core decides what each one is (a bot's user layer, a session's model).
  const host: string[][] = [];
  let held: BotView = ALPHA; // what the daemon holds: a pick changes it
  const composerHost = {
    models: opts.modelsRead ?? (async () => ({ models: opts.models ?? [{ id: "openai/gpt-6", name: "GPT-6", providerName: "OpenAI" }, { id: "xai/grok-5", name: "Grok 5", providerName: "xAI" }], ...(opts.options ? { options: opts.options } : {}) })),
    setOption: async (option: string, value: string) => { host.push(["setOption", option, value]); if (opts.refuseOption) throw new Error(opts.refuseOption === true ? "refused" : opts.refuseOption); },
    setLevel: async (level: unknown, planning?: true) => { host.push(["setLevel", `${String(level)}${planning === true ? "+plan" : ""}`]); if (opts.refuseLevel !== undefined) throw new Error(opts.refuseLevel); },
    setModel: async (model: string, effort?: string) => { host.push(["setModel", model, effort ?? ""]); held = { ...held, model, ...(effort !== undefined ? { effort } : {}) }; },
    interrupt: async () => { host.push(["interrupt"]); if (opts.refuseStop) throw new Error("refused"); },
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
  const watching: ((v: SessionView) => void)[] = [];
  const api = fakeApi({
    ...(opts.settings === undefined ? {} : { settings: opts.settings }),
    // The session as the core holds it (`sessions.get`): its model is what a pick last set.
    sessions: { list: async () => [s], get: async () => (held === ALPHA && s.kind !== "bot" ? s : { ...s, model: held.model, ...(held.effort !== undefined ? { effort: held.effort } : {}) }), watch: (l: (v: SessionView) => void) => { watching.push(l); return () => { watching.splice(watching.indexOf(l), 1); }; }, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined },
    computers: { list: async () => opts.computers ?? [STUDIO], watch: (l) => { opts.onComputers?.(l as () => void); return () => undefined; } },
    ...(opts.files ? { files: fakeFiles(opts.files) } : {}),
  });
  const runtime = runtimeWith({
    api: () => api,
    core: () => core,
    composerHost: () => composerHost,
    userSend: () => async (to, message) => {
      if (opts.refuse !== undefined) throw new Error(opts.refuse);
      sends.push({ to, message });
      return { seq: 10 * sends.length };
    },
    approvals,
    spot: (name) => (name === "composer.action" ? { shape: "keyed" } : undefined),
    entries: opts.entries ?? [],
    component: () => opts.component,
    ...(opts.stands === undefined ? {} : { kept: opts.stands }),
    ...(opts.tokens ? { tokens: () => opts.tokens! } : {}),
  });
  const drawn = (id: string) => (
    <TestLayer runtime={runtime} spot="composer">
      <ComposerEntry props={{ bot: { id: s.kind === "bot" ? "alpha" : "codex", name: s.kind === "bot" ? "Alpha" : "Codex" }, session: id, ...(opts.onStop ? { onStop: opts.onStop } : {}), ...(opts.task ? { task: true as const } : {}), ...(opts.fill ? { fill: opts.fill } : {}), ...(opts.lead ? { lead: true } : {}), ...(opts.onOpenPlugins ? { onOpenPlugins: opts.onOpenPlugins } : {}), ...(opts.onOpenMemory ? { onOpenMemory: opts.onOpenMemory } : {}), ...(opts.actions ? { actions: opts.actions } : {}), ...(opts.onActions ? { onActions: opts.onActions } : {}), ...(opts.onOpenSession ? { onOpenSession: opts.onOpenSession } : {}), ...(opts.onNewSession ? { onNewSession: opts.onNewSession } : {}), ...(opts.openLevel !== undefined ? { openLevel: opts.openLevel } : {}), ...(opts.onHanded ? { onHanded: opts.onHanded } : {}) }} />
    </TestLayer>
  );
  const { rerender } = render(drawn(s.id));
  await act(() => settle());
  return {
    core, approvals, sends, host,
    /** The session as the engine says it now. */
    changed: (v: SessionView) => { for (const l of [...watching]) l(v); },
    /** The window goes to another session, in the same box. */
    goTo: (id: string) => rerender(drawn(id)),
  };
}

/** The window loads anew: what the parts here hold stands ready in the document that leaves, beside this one. */
function loadsAnew(): () => void {
  const held = new Map([...((globalThis as { __mossCarried?: Map<string, () => unknown> }).__mossCarried ?? [])].map(([name, give]) => { const is = give(); return [name, () => is] as const; }));
  // The new document begins with none of the old one's memory.
  forgetUnsent();
  const real = Object.getOwnPropertyDescriptor(window, "parent");
  Object.defineProperty(window, "parent", { configurable: true, value: { length: 1, 0: { __mossLeaving: "the old one", __mossCarried: held } } });
  return () => { if (real !== undefined) Object.defineProperty(window, "parent", real); else delete (window as { parent?: unknown }).parent; };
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

describe("the card an agent leaves as its turn ends", () => {
  const CARD = { id: "card-1", recap: "The rows are in.", ask: "Publish the page?", actions: ["Publish it", "Show me first"] };
  const code = (extra: Partial<SessionView> = {}) => session({ id: "code-1", kind: "coding", closing: CARD, ...extra });
  const shown = () => document.querySelector<HTMLElement>(".cl-closing");
  const mac = /mac/i.test(navigator.platform);
  /** Command or Ctrl with Return, as the person's own press. */
  const key = async () => {
    const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...(mac ? { metaKey: true } : { ctrlKey: true }) });
    Object.defineProperty(e, "isTrusted", { value: true });
    await act(async () => { (document.activeElement ?? document.body).dispatchEvent(e); await settle(); });
  };
  const stood = () => act(() => new Promise((r) => setTimeout(r, FRESH_MS + 20)));
  const real = HTMLElement.prototype.getClientRects;
  beforeEach(() => { HTMLElement.prototype.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList; });
  afterEach(() => { HTMLElement.prototype.getClientRects = real; });

  test("is read as the recap, the question, the answers and the cross; it goes with its session's view", async () => {
    const { changed } = await mount(code());
    expect([...shown()!.children].map((e) => e.className.split(" ").at(-1))).toEqual(["cl-closing__recap", "cl-closing__ask", "cl-answers", "cl-closing__away"]);
    expect([...shown()!.querySelectorAll("button")].map((b) => [b.getAttribute("aria-label") ?? b.querySelector(".cl-closing__words")!.textContent, b.dataset.main, b.querySelectorAll("kbd").length])).toEqual([["Publish it", "true", 2], ["Show me first", undefined, 0], ["Dismiss", undefined, 0]]);
    const { closing: _gone, ...after } = code();
    act(() => changed(after));
    expect(shown()).toBeNull();
  });

  test("a press sends the answer's words as the person's message, once; one that didn't go says so and can be pressed again", async () => {
    const { sends } = await mount(code());
    fireEvent.click(screen.getByRole("button", { name: "Show me first" }));
    fireEvent.click(screen.getByRole("button", { name: "Show me first" }));
    await act(() => settle());
    expect(sends).toEqual([{ to: { session: "code-1" }, message: { text: "Show me first" } }]);
    cleanup();
    await mount(code(), { refuse: "no link" });
    fireEvent.click(screen.getByRole("button", { name: "Show me first" }));
    await act(() => settle());
    expect(document.querySelector(".cl-composer__error")).not.toBeNull();
    expect((screen.getByRole("button", { name: "Show me first" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("the key presses the first answer while the box is empty; with words in it the key sends those", async () => {
    const { sends } = await mount(code());
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    box.focus();
    await stood();
    fireEvent.change(box, { target: { value: "Wait" } });
    expect(shown()!.querySelectorAll("kbd").length).toBe(0);
    await key();
    expect(sends.map((s) => s.message)).toEqual([{ text: "Wait" }]);
    await stood();
    await key();
    expect(sends.map((s) => s.message)).toEqual([{ text: "Wait" }, { text: "Publish it" }]);
  });

  test("the cross puts it away and sends nothing; a recap alone has only the cross", async () => {
    const { core, sends } = await mount(code({ closing: { id: "card-2", recap: "It is tidy." } }), { calls: { "session.putAway": () => ({ ok: true }) } });
    expect(within(shown()!).getAllByRole("button").length).toBe(1);
    fireEvent.click(within(shown()!).getByRole("button", { name: "Dismiss" }));
    await act(() => settle());
    expect([core.calls.filter((c) => c.method === "session.putAway").map((c) => c.params), sends]).toEqual([[{ id: "code-1", card: "card-2" }], []]);
  });

  test("beside its answers no messages are suggested, nor asked for", async () => {
    const calls = { "session.nextMessages": () => ({ messages: ["Add a test"] }) };
    const { core } = await mount(code(), { calls });
    expect([document.querySelector(".cl-composer__next"), core.calls.filter((c) => c.method === "session.nextMessages")]).toEqual([null, []]);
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
    for (const [refuse, said] of [["the user's words go only right after their own key press or click", "press Send, or Enter, again"], ["MOSS isn't running", "MOSS isn't running"], ["bad request", "wasn't sent"], ["the engine said: This session is archived. Restore it first.", "Put back"]] as const) {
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

  test("a Stop that wasn't taken is said at once, in the box", async () => {
    await mount(session({ status: "prompting" }), { refuseStop: true });
    expect(screen.queryByText("It couldn't be stopped. Press Stop again.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(screen.getByText("It couldn't be stopped. Press Stop again.")).toBeTruthy());
  });

  test("the window gets the box's own Stop, also before a turn begins and while it ends, whatever is written; none when nothing runs, or once the box is gone", async () => {
    for (const status of ["starting", "prompting", "cancelling"] as const) {
      const given: (string | undefined)[] = [];
      let last: (() => void) | undefined;
      const { host } = await mount(session({ status }), { onStop: (stop) => { last = stop; given.push(stop === undefined ? undefined : "stop"); } });
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "and then" } });
      expect([status, given.at(-1)]).toEqual([status, "stop"]);
      act(() => last!());
      expect(host).toEqual([["interrupt"]]);
      cleanup();
      expect(given.at(-1)).toBeUndefined();
    }
    const none: unknown[] = [];
    await mount(session({}), { onStop: (stop) => none.push(stop) });
    expect(none).toEqual([]);
  });

  test("a private chat, which no watch tells of, stops showing Stop when its answer is over", async () => {
    const own = session({ status: "prompting", chat: {}, private: true });
    const { core } = await mount(own);
    expect(screen.queryByRole("button", { name: "Stop" })).not.toBeNull();
    act(() => core.emit("session_changed", { session: { ...own, status: "idle" } }));
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  test("over a background agent's transcript in the tasks the box stands alone: it asks for a message to this agent, and says nothing of where it runs", async () => {
    const agent = session({ id: "agent-1", kind: "agent", parent: "s_alpha", backend: "Codex", root: "home/Studio/projects/moss" });
    await mount(agent, { task: true });
    const said = () => [screen.getByRole<HTMLTextAreaElement>("textbox").placeholder, document.querySelector("[data-level]") !== null];
    expect(said()).toEqual(["Message this agent", false]);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
    cleanup();
    await mount({ ...agent, status: "prompting" }, { task: true });
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull(); // its head has it
    cleanup();
    // A session of its own that this one started, while it works: the same box, without a model, a + or the key's hint.
    await mount(session({ status: "prompting" }), { task: true });
    expect([...said(), document.querySelector("[data-model]") !== null, screen.queryByRole("button", { name: /^Model/ }), screen.queryByRole("button", { name: /^Add/ })]).toEqual(["Message this agent", false, false, null, null]);
    cleanup();
    await mount(agent);
    expect(said()[1]).toBe(true);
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
    // Where the agent says why in a sentence, that is what the box says.
    await mount(session({ id: "code-3", kind: "coding", bot: undefined, backend: "demo" }), { models: own, refuseOption: "session.setConfig: The agent takes this only before its first message.", options: [{ id: "v", name: "Verbosity", current: "x", values: [{ value: "x" }, { value: "y" }] }] });
    fireEvent.click(await screen.findByRole("button", { name: "Verbosity: x" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "y" }));
    expect(await screen.findByText("The agent takes this only before its first message.")).toBeDefined();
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

  test("Plan is the menu's first choice where the session's agent has that mode, and nowhere else; while it plans the level says so", async () => {
    const rows = () => screen.getAllByRole("menuitemradio").map((e) => e.textContent!.replace(/^(Plan|Read only).*/, "$1"));
    const open = () => fireEvent.click(screen.getByRole("button", { name: /^Approval level: / }));
    const coding = await mount(session({ id: "code-9", kind: "coding", bot: undefined, level: "ask" }), { calls: { "session.offers": () => ({ joins: true, compacts: false, commands: [], waiting: [], plans: true }) } });
    open();
    expect(rows().slice(0, 2)).toEqual(["Plan", "Read only"]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Plan/ }));
    await act(() => settle());
    expect(coding.host).toEqual([["setLevel", "read-only+plan"]]);
    cleanup();
    await mount(session({ id: "code-9", kind: "coding", bot: undefined, level: "read-only", planning: { then: "ask" } }));
    expect(screen.getByRole("button", { name: "Approval level: Plan" })).toBeTruthy();
    cleanup();
    await mount(session({ id: "code-9", kind: "coding", bot: undefined, level: "ask" }));
    open();
    expect(rows()[0]).toBe("Read only");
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

  test("a card in this session holds nothing back: the menus open while it waits, one that is open stays when it comes, a pick counts, and the card is left alone", async () => {
    const { approvals, host } = await mount(session({ id: "code-1", kind: "coding", bot: undefined, backend: "moss-code", model: "openai/gpt-6" }), { commands: [], level: "applied" });
    const waits = () => { act(() => approvals.set([card("c1", { session: "code-1" })])); };
    const press = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
    press(/^Model:/);
    waits();
    expect(screen.getByRole("menu")).toBeTruthy();
    press(/^Model:/);
    expect(screen.queryByRole("menu")).toBeNull();
    for (const name of [/^Add$/, /^Approval level/, /^Model:/]) {
      const button = screen.getByRole("button", { name }) as HTMLButtonElement;
      expect([name.source, button.disabled]).toEqual([name.source, false]);
      press(name);
      expect([name.source, screen.queryByRole("menu") !== null]).toEqual([name.source, true]);
      if (name.source !== "^Model:") press(name);
    }
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Grok 5/ }));
    expect(host).toEqual([["setModel", "xai/grok-5", ""]]);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "/" } });
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } });
    // The box still says what the session waits for; the card waits as it did.
    expect(document.body.textContent).toContain("Answer the card to go on");
    expect(document.body.textContent).not.toContain("Answer the card first");
    expect(approvals.cards().map((c) => c.id)).toEqual(["c1"]);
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

  test("words the window puts in the box stay there to be changed, and nothing is sent", async () => {
    const { sends } = await mount(session({}), { fill: { text: "Have a session read the code.", n: 1 } });
    const box = screen.getByRole("textbox", { name: "Message to Alpha" }) as HTMLTextAreaElement;
    expect(box.value).toBe("Have a session read the code.");
    fireEvent.change(box, { target: { value: "Something else" } });
    await act(() => settle());
    expect(box.value).toBe("Something else");
    expect(sends).toEqual([]);
  });

  test("a project's main agent is asked in words of its own, without a key's hint in their place", async () => {
    await mount(session({ kind: "coding", bot: undefined, title: "Shop" }), { lead: true });
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).placeholder).toBe("Ask Codex a question or start a task");
    expect(document.querySelector(".cl-composer__hint")).toBeNull();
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

  test("the + menu's plugins: a search, a switch each for this session, one that waits for its sign-in goes to its page, and the way to all of them", async () => {
    const opened: (string | undefined)[] = [];
    const set: unknown[] = [];
    let off = false;
    await mount(CODING, { onOpenPlugins: (id) => opened.push(id), calls: {
      "session.context": () => null, "session.offers": () => ({ joins: true, compacts: false, commands: [], waiting: [], folders: [] }),
      "session.connectors": () => ({ total: 2, needSignIn: 1, items: [{ plugin: "calendar", name: "Calendar", needSignIn: false, ...(off ? { off } : {}) }, { plugin: "issues", name: "Issues", needSignIn: true }] }),
      "session.setPlugin": (p: unknown) => { set.push(p); off = !(p as { on: boolean }).on; return { ok: true }; },
    } as never });
    const add = () => fireEvent.click(document.querySelector(".cl-composer__row button[aria-haspopup=menu]")!);
    add();
    const top = [...document.querySelectorAll(".cl-menu:not([data-second]) .cl-menu__label")].map((e) => e.textContent);
    expect(top.slice(0, 4)).toEqual(["Add files or pictures", "Add folder", "Commands", "Plugins"]);
    const open = () => fireEvent.click(screen.getByRole("menuitem", { name: "Plugins" }));
    open();
    const calendar = () => screen.getByRole("menuitemcheckbox", { name: "Calendar" });
    expect(calendar().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(calendar());
    expect(calendar().getAttribute("aria-checked")).toBe("false");
    await act(() => settle());
    expect([set, calendar().getAttribute("aria-checked")]).toEqual([[{ id: "code-1", plugin: "calendar", on: false }], "false"]);
    fireEvent.change(screen.getByRole("textbox", { name: "Search plugins" }), { target: { value: "iss" } });
    expect([...document.querySelectorAll("[data-second] .cl-menu__label")].map((e) => e.textContent)).toEqual(["Issues", "Manage plugins"]);
    fireEvent.click(screen.getByRole("menuitem", { name: /^Issues/ }));
    add();
    open();
    fireEvent.click(screen.getByRole("menuitem", { name: "Manage plugins" }));
    expect(opened).toEqual(["issues", undefined]);
  });

  test("words the window puts into the box come once; what the person wrote there stays, after them", () => {
    const n = Date.now() + 10_000;
    let write!: (text: string) => void;
    function Box({ fill }: { fill?: { text: string; n: number } }) {
      const [words, setWords] = useState("");
      write = setWords;
      useFill(fill, setWords);
      return <p data-words="">{words}</p>;
    }
    const words = () => document.querySelector("[data-words]")!.textContent;
    const r = render(<Box fill={{ text: "And per day?", n }} />);
    expect(words()).toBe("And per day?");
    act(() => write("mine"));
    r.rerender(<Box fill={{ text: "And per day?", n }} />);
    expect(words()).toBe("mine");
    r.rerender(<Box fill={{ text: "Again", n: n + 1 }} />);
    expect(words()).toBe("Again\n\nmine");
    r.unmount();
    render(<Box fill={{ text: "Again", n: n + 1 }} />);
    expect(words()).toBe("");
  });

  test("a level that means something else for the session's agent says so in its own line of the menu", async () => {
    const note = "Codex has no mode for this: MOSS answers what it asks.";
    await mount(session({ id: "code-9", kind: "coding", bot: undefined, level: "ask" }), { calls: { "session.offers": () => ({ joins: true, compacts: false, commands: [], levelNotes: { "ask-risky": note } }) } });
    fireEvent.click(screen.getByRole("button", { name: /^Approval level: / }));
    expect(screen.getAllByRole("menuitemradio").map((e) => e.textContent!.includes(note))).toEqual([false, false, true, false, false]);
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
      "session.branches": () => ({ current: "main", branches: [{ name: "main" }, { name: "fix-tabs" }, { name: "lane", elsewhere: true }, ...Array.from({ length: 200 }, (_, i) => ({ name: `topic-${i}` }))] }),
      "session.switchBranch": ({ branch }: { branch: string }) => { if (refuse) throw new Error("An agent works in that folder."); return { branch }; },
    } as never });
    const open = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Branch: main" }));
      await act(() => settle());
      fireEvent.click(screen.getByRole("menuitem", { name: "Switch branch" }));
    };
    const asked = () => core.calls.filter((c) => c.method === "session.switchBranch").map((c) => c.params);
    await open();
    expect(screen.getByText(/Only some matches/)).toBeTruthy();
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

  test("a folder on a commit alone: the pill says so, and its menu makes a branch from here", async () => {
    const { core } = await mount({ ...CODING, branch: undefined, repository: "acme/moss" } as SessionView, { calls: {
      "session.context": () => null, "session.branches": () => ({ branches: [{ name: "main" }] }), "session.switchBranch": ({ branch }: { branch: string }) => ({ branch }),
    } as never });
    fireEvent.click(screen.getByRole("button", { name: "No branch" }));
    await act(() => settle());
    expect(screen.queryByRole("menuitem", { name: "Copy branch name" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Switch branch" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Find or name a branch" }), { target: { value: "keep-it" } });
    fireEvent.click(screen.getByRole("menuitem", { name: "New branch keep-it" }));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "session.switchBranch").map((c) => c.params)).toEqual([{ id: "code-1", branch: "keep-it", create: true }]);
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
      fireEvent.click(screen.getByRole("option", { name: "All commands" }));
      // The agents-only plugin's command isn't offered in a bot's conversation.
      const options = within(screen.getByRole("listbox", { name: "All commands" })).getAllByRole("option").map((o) => o.textContent);
      expect(options.filter((o) => ["wave", "say", "lint"].includes(o!))).toEqual(["wave", "say"]);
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
      fireEvent.click(screen.getByRole("option", { name: "All commands" }));
      const shown = within(screen.getByRole("listbox", { name: "All commands" })).getAllByRole("option").map((o) => o.textContent);
      expect(shown.filter((o) => ["wave", "say", "lint"].includes(o!))).toEqual(["say", "lint"]);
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

  describe("while a coding agent works", () => {
    const WORKS = { ...CODING, status: "prompting" as const, backend: "claude-code" };
    const agent = (offers: Record<string, unknown>, calls: Parameters<typeof fakeCore>[0] = {}) => ({
      "agent.backends": () => ({ backends: [{ id: "claude-code", name: "Claude Code" }] }),
      "session.offers": () => ({ joins: true, compacts: false, commands: [], waiting: [], ...offers }), ...calls,
    }) as Parameters<typeof fakeCore>[0];
    const box = () => (screen.queryByRole("combobox") ?? document.querySelector("textarea")) as HTMLTextAreaElement;
    const write = (text: string) => fireEvent.change(box(), { target: { value: text } });

    const hint = () => document.querySelector(".cl-composer__hint")?.textContent;
    const said = () => (box().getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent).join(" ");

    test("Return goes into the running turn, Return with Cmd or Ctrl waits for its end: the empty box shows the key, and no line stands under it", async () => {
      const { sends } = await mount(WORKS, { calls: agent({ joins: true }) });
      expect(hint()).toMatch(/^(Ctrl\+|⌘) to queue$/);
      expect(said()).toMatch(/^The agent is working\. Return sends a message in after its next step, (Control|Command) Return queues it until the turn is over\.$/);
      expect(box().getAttribute("aria-label")).toStartWith("Message to ");
      write("the logs too");
      expect(hint()).toBeUndefined();
      expect(document.querySelector(".cl-composer__note")).toBeNull();
      fireEvent.keyDown(box(), { key: "Enter" });
      await act(() => settle());
      // The box is empty again: another one.
      expect(hint()).toBe("Esc to stop");
      write("then the changelog");
      fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
      await act(() => settle());
      expect(sends.map((x) => x.message)).toEqual([{ text: "the logs too" }, { text: "then the changelog", wait: true }]);
    });

    test("an agent that takes nothing while it works: the box says Return queues, never that it interrupts", async () => {
      await mount({ ...WORKS, id: "code-waits" }, { calls: agent({ joins: false }) });
      expect(hint()).toBe(" to queue");
      expect(said()).toBe("The agent is working. Return queues a message until the turn is over.");
      write("the logs too");
      expect(document.querySelector(".cl-composer__note")).toBeNull();
    });

    test("a side chat has a hint only of what it can do, and /btw is one where the session has it", async () => {
      await mount({ ...CODING, id: "code-side", sideOf: "code-1" } as SessionView, { commands: [], calls: agent({ folders: [] }, { "session.points": () => ({ git: true, points: [{ id: "p1", at: 1, text: "x" }] }) }) });
      fireEvent.change(box(), { target: { value: "/" } });
      await act(() => settle());
      expect(screen.queryByRole("option", { name: /rewind|add-dir/ })).toBeNull();
    });

    test("a new session's first hint is the commands; a context nearly full goes before all; a typed word hides it", async () => {
      await mount({ ...CODING, id: "code-new" }, { commands: [], calls: agent({}) });
      expect(hint()).toBe("Type / for commands");
      cleanup();
      await mount({ ...CODING, id: "code-full" }, { commands: [], calls: agent({ compacts: true }, { "session.context": () => ({ used: 0.93, tokens: 93, window: 100 }) }) });
      expect(hint()).toBe("/compact to make room");
      write("x");
      expect(hint()).toBeUndefined();
    });

    test("a waiting message stands over the box: sent now, taken back, or back in the box to change", async () => {
      const asked: unknown[] = [];
      let waiting = [{ seq: 7, text: "then the changelog", images: 0, files: 0 }, { seq: 9, text: "look at this [Image #1]", images: 1, files: 0 }];
      const gone = (p: unknown) => { asked.push(p); waiting = waiting.filter((w) => w.seq !== (p as { seq: number }).seq); };
      await mount(WORKS, { calls: { ...agent({}), "session.offers": () => ({ joins: true, compacts: false, commands: [], waiting }), "session.takeBack": (p: unknown) => { gone(p); return { text: "" }; }, "session.sendWaiting": (p: unknown) => { gone(p); return { ok: true }; } } as Parameters<typeof fakeCore>[0] });
      const rows = () => screen.queryAllByRole("listitem").map((r) => r.textContent);
      expect(rows()).toEqual(["then the changelog", "look at this1 attachment"]);
      // A picture sent from another window can't come back into this box, so that one has no Edit.
      expect(screen.getAllByRole("button", { name: "Edit" }).length).toBe(1);
      write("and more");
      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      await act(() => settle());
      expect(box().value).toBe("then the changelog\n\nand more");
      expect(rows()).toEqual(["look at this1 attachment"]);
      fireEvent.click(screen.getByRole("button", { name: "Send it in after the next step" }));
      await act(() => settle());
      expect(rows()).toEqual([]);
      expect(asked).toEqual([{ id: "code-1", seq: 7 }, { id: "code-1", seq: 9 }]);
    });

    test("Edit brings back the files of that waiting message alone, even for identical words and pictures", async () => {
      const waiting: { seq: number; text: string; images: number; files: number }[] = [];
      const { changed, sends } = await mount(WORKS, { calls: agent({ waiting }, {
        "session.takeBack": ({ seq }: { seq: number }) => { waiting.splice(waiting.findIndex((w) => w.seq === seq), 1); return { text: "same" }; },
      }) });
      // A picture's own first bytes, then whose it is.
      const shot = (name: string): Uint8Array<ArrayBuffer> => new Uint8Array([137, 80, 78, 71, ...new TextEncoder().encode(name)]);
      for (const name of ["one", "two"]) {
        const files = [new File([name], name + ".txt"), new File([shot(name)], name + ".png", { type: "image/png" })];
        fireEvent.paste(box(), { clipboardData: { files, getData: () => "" } });
        write("same");
        fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
        await act(() => settle());
        waiting.push({ seq: sends.length * 10, text: "same [Image #1] [File #1]", images: 1, files: 1 });
        await act(async () => { changed({ ...WORKS, queued: waiting.length } as SessionView); await settle(); });
      }
      // Another window's identical message has no file in this window. This window can't edit it.
      waiting.unshift({ ...waiting[0]!, seq: 7 });
      await act(async () => { changed({ ...WORKS, queued: 3 } as SessionView); await settle(); });
      const edits = screen.getAllByRole("button", { name: "Edit" });
      expect(edits.length).toBe(2);
      fireEvent.click(edits[1]!);
      await act(() => settle());
      expect(box().value).toBe("same");
      expect([...document.querySelectorAll(".cl-composer__attachment")].map((e) => e.getAttribute("title"))).toEqual(["two.txt", "two.png"]);
      fireEvent.keyDown(box(), { key: "Enter" });
      await act(() => settle());
      expect(sends[2]?.message).toMatchObject({ files: [{ name: "two.txt" }], images: [{ data: shot("two") }] });
      expect(waiting.map((w) => w.seq)).toEqual([7, 10]);
    });

    /** Three that wait; the engine's answers wait for `answer`. */
    const three = async (o: { refuse?: true } = {}) => {
      const asked: unknown[] = [];
      let waiting = [7, 8, 9].map((seq) => ({ seq, text: `message ${seq}`, images: 0, files: 0 }));
      let release: (() => void)[] = [];
      const go = (name: string) => async (p: unknown) => {
        const seq = (p as { seq: number }).seq;
        asked.push([name, seq]);
        await new Promise<void>((done) => { release.push(done); });
        if (o.refuse) throw new Error("not now");
        waiting = waiting.filter((w) => w.seq !== seq);
        return { text: "" };
      };
      await mount(WORKS, { calls: { ...agent({}), "session.offers": () => ({ joins: true, compacts: false, commands: [], waiting }), "session.takeBack": go("back"), "session.sendWaiting": go("send") } as Parameters<typeof fakeCore>[0] });
      const button = (n: number, name: string) => within(screen.getByText(`message ${n}`).closest("li")!).getByRole("button", { name });
      const rows = () => screen.queryAllByRole("listitem").map((r) => `${r.textContent}${r.hasAttribute("data-done") ? " (over)" : ""}`);
      return { asked, button, rows, answer: () => act(async () => { for (const f of release) f(); release = []; await settle(); }) };
    };

    for (const [name, what] of [["Take back", "back"], ["Send it in after the next step", "send"]] as const) {
      test(`${name} pressed with the pointer: its row keeps its place, greyed, until the pointer has left the list, and a second press does nothing`, async () => {
        const w = await three();
        const at = w.button(8, name);
        fireEvent.click(at, { detail: 1 });
        fireEvent.click(at, { detail: 2 });
        expect(w.rows()).toEqual(["message 7", "message 8 (over)", "message 9"]);
        await w.answer();
        fireEvent.click(at, { detail: 1 });
        fireEvent.pointerMove(w.button(9, name));
        await act(() => settle());
        expect([w.rows(), w.asked]).toEqual([["message 7", "message 8 (over)", "message 9"], [[what, 8]]]);
        fireEvent.pointerMove(box());
        await act(() => settle());
        expect(w.rows()).toEqual(["message 7", "message 9"]);
        // The last ones too: the list stands until then, though nothing waits any more.
        for (const n of [7, 9]) { fireEvent.click(w.button(n, name), { detail: 1 }); await w.answer(); }
        expect(w.rows()).toEqual(["message 7 (over)", "message 9 (over)"]);
        fireEvent.pointerMove(box());
        await act(() => settle());
        expect(w.rows()).toEqual([]);
      });

      test(`${name} pressed with a key: the focus goes to the next row's same button once it is done and the key is up, and a held key presses once`, async () => {
        const w = await three();
        const first = w.button(7, name);
        first.focus();
        fireEvent.keyDown(first, { key: "Enter" });
        fireEvent.click(first);
        await w.answer();
        // Done, and the key still down: its repeats press the same greyed row.
        fireEvent.keyDown(first, { key: "Enter", repeat: true });
        fireEvent.click(first);
        await act(() => settle());
        expect([document.activeElement === first, w.rows(), w.asked]).toEqual([true, ["message 7 (over)", "message 8", "message 9"], [[what, 7]]]);
        fireEvent.keyUp(first, { key: "Enter" });
        await act(() => settle());
        expect([document.activeElement === w.button(8, name), w.rows()]).toEqual([true, ["message 8", "message 9"]]);
        // Up before the engine has answered: it waits for that.
        const second = w.button(8, name);
        fireEvent.keyDown(second, { key: " " });
        fireEvent.keyUp(second, { key: " " });
        fireEvent.click(second);
        await act(() => settle());
        expect([document.activeElement === second, w.rows()]).toEqual([true, ["message 8 (over)", "message 9"]]);
        await w.answer();
        expect([document.activeElement === w.button(9, name), w.rows()]).toEqual([true, ["message 9"]]);
        fireEvent.click(w.button(9, name));
        await w.answer();
        expect([document.activeElement === box(), w.rows()]).toEqual([true, []]);
      });
    }

    test("a refused one can be pressed again", async () => {
      const w = await three({ refuse: true });
      fireEvent.click(w.button(8, "Take back"), { detail: 1 });
      await w.answer();
      expect(w.rows()).toEqual(["message 7", "message 8", "message 9"]);
      fireEvent.click(w.button(8, "Take back"), { detail: 1 });
      expect(w.asked).toEqual([["back", 8], ["back", 8]]);
      await w.answer();
    });

    test("one the agent has meanwhile: said, and the row goes", async () => {
      let waiting = [{ seq: 7, text: "x", images: 0, files: 0 }];
      await mount(WORKS, { calls: { ...agent({}), "session.offers": () => ({ joins: true, compacts: false, commands: [], waiting }), "session.takeBack": () => { waiting = []; throw new Error("that message isn't waiting any more"); } } as Parameters<typeof fakeCore>[0] });
      fireEvent.click(screen.getByRole("button", { name: "Take back" }));
      await act(() => settle());
      expect(screen.getByText("The agent already has that message.")).toBeTruthy();
      expect(screen.queryAllByRole("listitem")).toEqual([]);
    });
  });

  describe("a coding session's own commands", () => {
    const calls = (offers: Record<string, unknown>, more: Record<string, unknown> = {}) => ({
      "agent.backends": () => ({ backends: [{ id: "claude-code", name: "Claude Code" }] }),
      "session.offers": () => ({ joins: true, compacts: false, commands: [], waiting: [], ...offers }), ...more,
    }) as Parameters<typeof fakeCore>[0];
    const tick = async (fn: () => void) => { await act(async () => { fn(); await settle(); }); };
    const type = async (text: string) => { fireEvent.change((screen.queryByRole("combobox") ?? document.querySelector("textarea"))!, { target: { value: text } }); await act(() => settle()); };
    const enter = async () => { fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" }); await act(() => settle()); };

    test("Compact session asks MOSS for its own agent, and is the agent's own command where it has one", async () => {
      const did: unknown[] = [];
      await mount(CODING, { commands: [], calls: calls({ compacts: true }, { "session.compact": (p: unknown) => { did.push(p); return { ok: true }; } }) });
      await type("/compact");
      await enter();
      expect(did).toEqual([{ id: "code-1" }]);
      expect(screen.getByRole("status").textContent).toContain("The conversation is summarized.");
      cleanup();
      const { sends } = await mount({ ...CODING, backend: "claude-code" }, { commands: [], calls: calls({ commands: [{ name: "compact", description: "Its own", kind: "command" }] }) });
      await type("/compact");
      expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["compact"]);
      await enter();
      expect(sends.map((x) => x.message)).toEqual([{ text: "/compact", wait: true }]);
    });

    test("add-dir gives the session another folder, and lists those it has to take one back; none where its agent takes none", async () => {
      const did: unknown[] = [];
      let folders: string[] = [];
      const more = { "session.addFolder": (p: unknown) => { did.push(p); folders = ["home/Studio/site"]; return { name: "site" }; }, "session.removeFolder": (p: unknown) => { did.push(p); folders = []; return { ok: true }; } };
      const live = { ...calls({}, more), "session.offers": () => ({ joins: true, compacts: false, commands: [], waiting: [], folders }) } as Parameters<typeof fakeCore>[0];
      await mount(CODING, { commands: [], calls: live });
      await type("/add-dir");
      await enter();
      expect(did).toEqual([{ id: "code-1" }]);
      expect(screen.getByRole("status").textContent).toContain("site is part of this session");
      await type("/add-dir ");
      expect(screen.getAllByRole("option").map((o) => o.getAttribute("aria-label"))).toEqual(["Choose a folder…", "~/site, Take back"]);
      await tick(() => { fireEvent.click(screen.getAllByRole("option")[1]!); });
      expect(did[1]).toEqual({ id: "code-1", folder: "home/Studio/site" });
      // The folder's own menu under the box gives it one too.
      fireEvent.click(screen.getByRole("button", { name: "Folder: moss" }));
      await tick(() => { fireEvent.click(screen.getByRole("menuitem", { name: "Add folder" })); });
      expect(did[2]).toEqual({ id: "code-1" });
      cleanup();
      await mount(CODING, { commands: [], calls: { ...live, "session.offers": () => ({ joins: true, compacts: false, commands: [], waiting: [] }) } as Parameters<typeof fakeCore>[0] });
      await type("/add-dir");
      expect(screen.queryAllByRole("option").length).toBe(0);
    });

    test("change folder, where its agent can go on in another: here in the app's own dialog, elsewhere among that environment's folders", async () => {
      const did: unknown[] = [];
      const offers = { joins: true, compacts: false, commands: [], waiting: [], folders: [], changesFolder: true };
      const more = {
        "session.offers": () => offers, "session.changeFolder": (p: unknown) => { did.push(p); return { name: "site" }; }, "session.addFolder": () => { throw new Error("not this one"); },
        "agent.folders": () => ({ home: true, folders: [], recent: [{ token: "t1", name: "docs" }], more: false }),
      };
      const press = async (name: string) => tick(() => { fireEvent.click(screen.getByRole("menuitem", { name })); });
      await mount(CODING, { commands: [], calls: calls({}, more) });
      fireEvent.click(screen.getByRole("button", { name: "Folder: moss" }));
      expect(screen.getAllByRole("menuitem").map((e) => e.textContent).slice(-3)).toEqual(expect.arrayContaining(["Change folder", "Add folder"]));
      await press("Change folder");
      expect(did).toEqual([{ id: "code-1" }]);
      expect(screen.getByRole("status").textContent).toContain("goes on in site");
      cleanup();
      await mount({ ...CODING, computer: "Laptop", root: "home/Laptop/moss" }, { commands: [], calls: calls({}, more) });
      fireEvent.click(screen.getByRole("button", { name: "Folder: moss" }));
      await press("Change folder");
      await press("docs");
      expect(did[1]).toEqual({ id: "code-1", folder: "t1" });
      cleanup();
      await mount(CODING, { commands: [], calls: calls({}, { "session.offers": () => ({ ...offers, changesFolder: undefined }) }) });
      fireEvent.click(screen.getByRole("button", { name: "Folder: moss" }));
      expect(screen.queryByRole("menuitem", { name: "Change folder" })).toBeNull();
    });

    test("add-dir for a session that runs on another environment: that one's folders, in and up again, and one of them given by its token", async () => {
      const did: unknown[] = [];
      const list = (p: unknown) => { did.push(p); return (p as { at?: string }).at === "t-code" ? { folder: { token: "t-code2", name: "code" }, folders: [{ token: "t-app", name: "app" }], more: false } : { home: true, recent: [{ token: "t-site", name: "site" }], folders: [{ token: "t-code", name: "code" }], more: false }; };
      await mount({ ...CODING, computer: "Laptop", root: "home/Laptop/app" } as SessionView, { commands: [], computers: [STUDIO, { ...STUDIO, name: "Laptop", device: "dev-laptop", link: "lan" }] as never, calls: calls({ folders: [] }, { "agent.folders": list, "session.addFolder": (p: unknown) => { did.push(p); return { name: "code" }; } }) });
      await type("/add-dir");
      await tick(() => { fireEvent.keyDown(document.querySelector("textarea")!, { key: "Enter" }); });
      const menu = () => screen.getByRole("menu", { name: "Folders on Laptop" });
      const row = (name: string | RegExp) => within(menu()).getByRole("menuitem", { name });
      await tick(() => { fireEvent.click(row("code")); });
      expect(did).toEqual([{ computer: "Laptop", for: "session.addFolder" }, { computer: "Laptop", for: "session.addFolder", at: "t-code" }]);
      expect(row("app")).toBeTruthy();
      await tick(() => { fireEvent.click(row("Add code")); });
      expect(did.at(-1)).toEqual({ id: "code-1", folder: "t-code2" });
      expect(screen.getByRole("status").textContent).toContain("code is part of this session from its next message on.");
      expect(screen.queryByRole("menu")).toBeNull();
    });

    test("the folder menu says when only a page of a large folder was loaded", async () => {
      const folders = Array.from({ length: 200 }, (_, i) => ({ token: `f${i}`, name: `Folder ${i}` }));
      await mount({ ...CODING, computer: "Laptop" }, { commands: [], computers: [STUDIO, { ...STUDIO, name: "Laptop", device: "dev-laptop", link: "lan" }] as never, calls: calls({ folders: [] }, { "agent.folders": () => ({ home: true, folders, more: true }) }) });
      await type("/add-dir");
      await tick(() => { fireEvent.keyDown(document.querySelector("textarea")!, { key: "Enter" }); });
      expect(screen.getByText(/Only some folders were loaded/)).toBeTruthy();
    });

    test("memory opens the coding agent's page, for MOSS's own agent alone", async () => {
      let opened = 0;
      const has = async (backend: string) => {
        await mount({ ...CODING, backend } as SessionView, { commands: [], calls: calls({}), onOpenMemory: () => { opened++; } });
        await type("/memory");
        const there = screen.queryAllByRole("option").length > 0;
        if (there) await enter();
        cleanup();
        return there;
      };
      expect([await has("moss-code"), await has("claude-code"), opened]).toEqual([true, false, 1]);
    });

    test("rewind lists the messages, says what going back does to the files, and does it only on the yes", async () => {
      const did: unknown[] = [];
      const back = {
        "session.points": () => ({ git: true, points: [{ id: "p2", at: 1, text: "And the tests" }, { id: "p1", at: 1, text: "Rename it" }] }),
        "session.pointLook": (p: unknown) => { did.push(["look", p]); return { now: "abc", total: 2, after: 1, large: ["film.mov"], largeTotal: 1, files: [{ path: "a.ts", what: "changes", added: 1, removed: 4 }, { path: "b.ts", what: "goes", added: 0, removed: 9, after: true }] }; },
        "session.goBack": (p: unknown) => { did.push(["back", p]); return { files: 2 }; },
      };
      await mount(CODING, { commands: [], calls: calls({}, back) });
      await type("/rewind ");
      expect(screen.getAllByRole("option").map((o) => o.querySelector(".cl-menu__label")!.textContent)).toEqual(["And the tests", "Rename it"]);
      await tick(() => { fireEvent.click(screen.getAllByRole("option")[1]!); });
      const asked = () => screen.getByRole("region", { name: /before “Rename it”/ });
      expect([...asked().querySelectorAll("li")].map((l) => l.textContent)).toEqual(["a.ts+1 −4", "b.tsChanged after the agent's turnRemoved again", "film.movStays as it is"]);
      expect(asked().textContent).toContain("These 2 files go back to how they were then; what was written in them since is undone. One of them was changed after the agent's turn, perhaps by you. One file is too large to be kept and stays as it is now.");
      await tick(() => { fireEvent.click(screen.getByRole("button", { name: "Leave as it is" })); });
      expect(did).toEqual([["look", { id: "code-1", point: "p1" }]]);
      await type("/rewind ");
      await tick(() => { fireEvent.click(screen.getAllByRole("option")[1]!); });
      // Its key is on the button, and leaves it while something is typed in the box.
      const main = () => screen.getByRole("button", { name: "Take back" });
      expect(main().getAttribute("aria-keyshortcuts")).toMatch(/^(Meta|Control)\+Enter$/);
      fireEvent.change(document.querySelector("textarea")!, { target: { value: "wait" } });
      expect(main().getAttribute("aria-keyshortcuts")).toBeNull();
      fireEvent.change(document.querySelector("textarea")!, { target: { value: "" } });
      await tick(() => { fireEvent.click(main()); });
      expect(did.at(-1)).toEqual(["back", { id: "code-1", point: "p1", now: "abc" }]);
      expect(screen.getByRole("status").textContent).toContain("The files are as they were then");
    });

    test("output-style lists the styles with the one it has marked, and a pick sets it", async () => {
      const did: unknown[] = [];
      await mount(CODING, { commands: [], calls: calls({ style: { now: "default", list: [{ name: "default", description: "Its own way." }, { name: "learning", description: "Leaves you some to do." }] } }, { "session.setStyle": (p: unknown) => { did.push(p); return { ok: true }; } }) });
      await type("/output-style ");
      expect(screen.getAllByRole("option").map((o) => [o.getAttribute("aria-label"), o.querySelector(".cl-menu__end") !== null])).toEqual([["default", true], ["learning", false]]);
      await tick(() => { fireEvent.click(screen.getAllByRole("option")[1]!); });
      expect(did).toEqual([{ id: "code-1", style: "learning" }]);
      expect(screen.getByRole("status").textContent).toContain("“learning”");
    });

    test("rewind says why it can't: no git, nothing yet, an agent at work", async () => {
      const why = async (points: unknown, status = "idle") => {
        await mount({ ...CODING, status } as SessionView, { commands: [], calls: calls({}, { "session.points": () => points }) });
        await type("/rewind");
        const row = screen.getByRole("option");
        const said = [row.getAttribute("aria-disabled"), (document.querySelector(".cl-slash__note") ?? document.querySelector(".cl-slash__foot"))?.textContent];
        cleanup();
        return said;
      };
      expect(await why({ git: false, points: [] })).toEqual(["true", "Only for a folder under git"]);
      expect(await why({ git: true, points: [] })).toEqual(["true", "No earlier message to go back to yet"]);
      expect(await why({ git: true, points: [{ id: "p1", at: 1, text: "x" }] }, "prompting")).toEqual(["true", "Once the agent is done, or stopped"]);
    });

    test("the plugins' commands can't be read: the session's own are there all the same", async () => {
      await mount(CODING, { calls: calls({ compacts: true }) });
      await type("/");
      expect(screen.getAllByRole("option").map((o) => o.textContent)).toContain("Compact session");
      await type("/comp");
      expect(screen.getAllByRole("option").length).toBeGreaterThan(0);
    });

    const PLACES = [1_000_000, 700_000, 500_000, 400_000, 300_000].map((limit) => ({ limit, room: 33_000 }));
    test("many agents: a switch at the foot of the model's menu, said beside the effort while it is on; not while it plans, and none where its agent can't", async () => {
      const did: unknown[] = [];
      let many: object | undefined = { on: false, atOnce: 6 };
      const all = { ...calls({}, { "session.setManyAgents": (p: { on: boolean }) => { did.push(p); many = { on: p.on, atOnce: 6 }; return { ok: true }; } }),
        "session.offers": () => ({ joins: true, compacts: true, commands: [], waiting: [], ...(many === undefined ? {} : { manyAgents: many }) }) } as Parameters<typeof fakeCore>[0];
      const shown = (row: SessionView) => mount(row, { commands: [], calls: all, models: [{ id: "openai/gpt-6", name: "GPT-6", providerName: "OpenAI", signedIn: true, efforts: ["low", "high"], defaultEffort: "high" }] });
      const pill = () => screen.getByRole("button", { name: /^Model:/ });
      const row = () => [...document.querySelectorAll(".cl-menu [role='menuitemcheckbox']")].find((e) => /Many agents/.test(e.textContent ?? ""));
      await shown({ ...CODING, model: "openai/gpt-6" });
      await tick(() => { fireEvent.click(pill()); });
      expect(row()!.textContent).toBe("Many agentsSplits a big task among many agents, 6 at once. Uses your plan up fast.");
      expect(row()!.getAttribute("aria-checked")).toBe("false");
      await tick(() => { fireEvent.click(row()!); });
      expect([did, row()!.getAttribute("aria-checked"), pill().querySelector(".cl-composer__pill-detail")!.textContent]).toEqual([[{ id: "code-1", on: true }], "true", "High · Many agents"]);
      cleanup();
      await shown({ ...CODING, planning: { then: "ask-risky" } } as SessionView);
      await tick(() => { fireEvent.click(pill()); });
      expect([row(), pill().textContent!.includes("Many")]).toEqual([undefined, false]);
      cleanup();
      many = undefined;
      await shown({ ...CODING, model: "openai/gpt-6" });
      await tick(() => { fireEvent.click(pill()); });
      expect(row()).toBeUndefined();
    });

    const AUTO = { limit: 1_000_000, room: 80_000 };
    const FILL = {
      parts: { messages: 569_900, systemPrompt: 3_100, systemTools: 18_600, mcpTools: 22_500, memoryFiles: 16_400, skills: 10_000, mcpInstructions: 0, agents: 10_000 },
      deferred: { systemTools: 17_800, mcpTools: 466_200 },
      items: { mcpTools: [{ server: "issues", name: "find", tokens: 22_500 }], deferredMcpTools: [], memoryFiles: [{ name: "~/projects/moss/AGENTS.md", tokens: 16_400 }], agents: [], skills: [{ name: "charts", tokens: 10_000 }] },
    };
    /** A core whose session holds so many tokens, at a size that can be chosen. */
    const contextCore = (o: { tokens: number; size?: number | null; fill?: typeof FILL; compact?: () => Promise<unknown> } & Record<string, unknown>) => {
      const did: { method: string; params: unknown }[] = [];
      let size = o.size === undefined ? 700_000 : o.size;
      const now = { ...o };
      const all = { ...calls({}, {
        "session.context": (p: { parts?: true }) => { did.push({ method: "context", params: p }); const place = size === null ? AUTO : PLACES.find((x) => x.limit === size)!; return { used: now.tokens / 1_000_000, tokens: now.tokens, window: 1_000_000, place, measured: now.measured ?? true, at: Date.now(), ...(p.parts && now.fill ? { fill: now.fill } : {}), ...(now.compactedAt ? { compactedAt: now.compactedAt } : {}), ...(now.compacting ? { compacting: now.compacting } : {}) }; },
        "session.setCompactAt": (p: unknown) => { did.push({ method: "size", params: p }); size = (p as { size: number | null }).size; return { ok: true }; },
        "session.compact": (p: unknown) => { did.push({ method: "compact", params: p }); return o.compact?.() ?? { ok: true }; },
      }), "session.offers": () => ({ joins: true, compacts: true, commands: [], waiting: [], compactAt: { size, auto: AUTO, sizes: PLACES } }) } as Parameters<typeof fakeCore>[0];
      return { all, did, now };
    };
    const card = () => screen.getByRole("dialog", { name: "Context" });
    const rows = () => [...card().querySelectorAll("ul")].map((l) => [...l.querySelectorAll("li")].map((r) => r.textContent));

    test("the context card: against the size chosen, what fills it by size, what is left, what is loaded when needed, and the lists that open; read only as it opens", async () => {
      const { all, did } = contextCore({ tokens: 650_500, fill: FILL });
      const [memory, plugins] = [[] as number[], [] as unknown[]];
      await mount(CODING, { commands: [], calls: all, onOpenMemory: () => memory.push(1), onOpenPlugins: (id) => plugins.push(id) });
      expect(did.map((d) => d.params)).toEqual([{ id: "code-1" }]);
      await tick(() => { fireEvent.click(screen.getByRole("button", { name: "Context: 93% used" })); });
      expect(did.at(-1)!.params).toEqual({ id: "code-1", parts: true });
      expect(card().querySelector(".cl-composer__context-line")!.textContent).toBe("93% used650.5K / 700K");
      expect(rows()).toEqual([
        // The largest first, and none that is empty.
        ["Messages569.9K81.4%", "MCP tools22.5K3.2%", "System tools18.6K2.7%", "Memory files16.4K2.3%", "Skills10K1.4%", "Agents10K1.4%", "System prompt3.1K0.4%"],
        ["Auto-compact buffer33K4.7%", "Free space16.5K2.4%"],
        ["MCP tools (as needed)466.2K\u2014", "System tools (as needed)17.8K\u2014"],
      ]);
      expect(card().querySelector(".cl-composer__context-foot")!.textContent).toBe("Auto-compacts soonCompact session");
      const list = screen.getByRole("button", { name: /^MCP tools ?1$/, expanded: false });
      fireEvent.click(list);
      expect(rows().at(-1)).toEqual(["issues \u00b7 find22.5K"]);
      expect(list.getAttribute("aria-expanded")).toBe("true");
      // A name that leads somewhere goes there, and the card with it.
      fireEvent.click(within(card()).getByRole("button", { name: "Memory files" }));
      expect([memory.length, screen.queryByRole("dialog")]).toEqual([1, null]);
    });

    test("a card opened before the number is there has its parts too, once it is", async () => {
      const { all, did } = contextCore({ tokens: 650_500, fill: FILL });
      let answered = false;
      const read = all!["session.context"]!;
      const { changed } = await mount({ ...CODING, status: "prompting" }, { commands: [], calls: { ...all, "session.context": (p: unknown) => (answered ? read(p as never) : { reported: false }) } });
      fireEvent.click(screen.getByRole("button", { name: "Context" }));
      expect(rows()).toEqual([]);
      answered = true;
      await tick(() => changed({ ...CODING, status: "idle" }));
      expect(did.at(-1)!.params).toEqual({ id: "code-1", parts: true });
      expect(rows()[0]![0]).toBe("Messages569.9K81.4%");
      expect(rows()).toHaveLength(3);
    });

    test("going to another session leaves nothing of the last one's on the card: its number and sizes come with its own read", async () => {
      const { all } = contextCore({ tokens: 650_500, fill: FILL });
      const [read, offers] = [all!["session.context"]!, all!["session.offers"]!];
      let answer!: () => void;
      const busy = new Promise<void>((done) => { answer = done; });
      const small = { limit: 200_000, room: 16_000 };
      const { goTo, core } = await mount(CODING, { commands: [], calls: {
        ...all,
        "session.context": async (p: { id: string }) => { if (p.id === "code-1") return read(p as never); await busy; return { used: 0.2, tokens: 43_300, window: 200_000, place: small, measured: true, at: Date.now() }; },
        "session.offers": async (p: { id: string }) => { if (p.id === "code-1") return offers(p as never); await busy; return { joins: true, compacts: true, commands: [], waiting: [], compactAt: { size: null, auto: small, sizes: [{ limit: 80_000, room: 16_000 }] } }; },
      } });
      expect(screen.getByRole("button", { name: "Context: 93% used" })).toBeTruthy();
      await tick(() => goTo("code-2"));
      expect(document.querySelector(".cl-composer__meter")).toBeNull();
      await tick(answer);
      fireEvent.click(screen.getByRole("button", { name: "Context: 22% used" }));
      expect(card().querySelector(".cl-composer__context-line")!.textContent).toBe("22% used43.3K / 200K");
      fireEvent.click(screen.getByRole("button", { name: "Auto-compact at Auto" }));
      expect(screen.getAllByRole("menuitemradio").map((r) => r.textContent)).toEqual(["Auto", "80K"]);
      expect(core.calls.filter((c) => c.method === "session.context").at(-1)!.params).toEqual({ id: "code-2", parts: true });
    });

    test("a conversation being made short is that session's: the next one's card has its own Compact session", async () => {
      const { all, did } = contextCore({ tokens: 650_500, fill: FILL, compact: () => new Promise(() => undefined) });
      const { goTo } = await mount(CODING, { commands: [], calls: all });
      fireEvent.click(screen.getByRole("button", { name: "Context: 93% used" }));
      await tick(() => { fireEvent.click(within(card()).getByRole("button", { name: "Compact session" })); });
      expect(card().querySelector(".cl-composer__context-foot")!.textContent).toBe("Compacting\u2026Compact session");
      await tick(() => goTo("code-2"));
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Context: 93% used" }));
      await tick(() => { fireEvent.click(within(card()).getByRole("button", { name: "Compact session" })); });
      expect(did.filter((d) => d.method === "compact").map((d) => d.params)).toEqual([{ id: "code-1" }, { id: "code-2" }]);
    });

    test("before a session's first answer the size can be chosen, and no number is made up", async () => {
      const { all, did } = contextCore({ tokens: 0, size: null });
      await mount(CODING, { commands: [], calls: { ...all, "session.context": () => ({ reported: false }) } });
      fireEvent.click(screen.getByRole("button", { name: "Context" }));
      expect(card().textContent).toBe("ContextAuto-compact atAutoLower uses less of your limit. Older messages are summarized sooner.Counted with the next answer");
      expect(card().querySelector("[role=meter]")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Auto-compact at Auto" }));
      await tick(() => { fireEvent.click(screen.getByRole("menuitemradio", { name: "500K" })); });
      expect(did.at(-1)).toEqual({ method: "size", params: { id: "code-1", size: 500_000 } });
      expect(card().textContent).toContain("Auto-compact at500K");
    });

    test("the sizes: a menu over the card, by keys too; the one chosen counts at once, and Escape leaves the card", async () => {
      const { all, did } = contextCore({ tokens: 231_100 });
      await mount(CODING, { commands: [], calls: all });
      fireEvent.click(screen.getByRole("button", { name: "Context: 33% used" }));
      expect(card().textContent).toContain("435.9K until auto-compact");
      const button = screen.getByRole("button", { name: "Auto-compact at 700K" });
      fireEvent.click(button);
      const options = screen.getAllByRole("menuitemradio");
      expect(options.map((r) => [r.textContent, r.getAttribute("aria-checked")])).toEqual([["Auto", "false"], ["1M", "false"], ["700K", "true"], ["500K", "false"], ["400K", "false"], ["300K", "false"]]);
      expect(document.activeElement).toBe(options[2]!);
      fireEvent.keyDown(options[2]!, { key: "Escape" });
      expect([screen.queryByRole("menu"), screen.queryByRole("dialog") !== null, document.activeElement === button]).toEqual([null, true, true]);
      fireEvent.click(button);
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
      expect(document.activeElement!.textContent).toBe("500K");
      fireEvent.keyDown(document.activeElement!, { key: "End" });
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
      expect(document.activeElement!.textContent).toBe("Auto");
      // Before the engine has answered.
      fireEvent.click(screen.getByRole("menuitemradio", { name: "300K" }));
      expect(card().querySelector(".cl-composer__context-line")!.textContent).toBe("77% used231.1K / 300K");
      await act(() => settle());
      expect(did.filter((d) => d.method === "size").map((d) => d.params)).toEqual([{ id: "code-1", size: 300_000 }]);
      expect(card().querySelector(".cl-composer__context-line")!.textContent).toBe("77% used231.1K / 300K");
      expect(card().textContent).not.toContain("next turn on");
      fireEvent.click(screen.getByRole("button", { name: "Auto-compact at 300K" }));
      await tick(() => { fireEvent.click(screen.getByRole("menuitemradio", { name: "Auto" })); });
      expect(did.filter((d) => d.method === "size").at(-1)!.params).toEqual({ id: "code-1", size: null });
      expect(card().textContent).toContain("231.1K / 1M");
      // The box taking its focus back leaves the card; Tab past its last button closes it.
      act(() => document.querySelector("textarea")!.focus());
      expect(screen.queryByRole("dialog")).not.toBeNull();
      screen.getByRole("button", { name: "Compact session" }).focus();
      fireEvent.keyDown(document.activeElement!, { key: "Tab" });
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    test("while the agent works the card says how old its numbers are, that a size counts from the next turn, and that the session is made short after this one", async () => {
      const { all } = contextCore({ tokens: 231_100, compact: () => new Promise(() => undefined) });
      await mount({ ...CODING, status: "prompting" }, { commands: [], calls: all });
      fireEvent.click(screen.getByRole("button", { name: "Context: 33% used" }));
      expect(card().textContent).toContain("Last updated just now. Refreshes when this turn ends.");
      fireEvent.click(screen.getByRole("button", { name: "Auto-compact at 700K" }));
      await tick(() => { fireEvent.click(screen.getByRole("menuitemradio", { name: "500K" })); });
      expect(card().textContent).toContain("from its next turn on");
      await tick(() => { fireEvent.click(screen.getByRole("button", { name: "Compact session" })); });
      expect(card().querySelector(".cl-composer__context-foot")!.textContent).toBe("Compacts when this turn endsCompact session");
    });

    test("Compact session runs from the card, which says so, and then the smaller number", async () => {
      let done!: (v: unknown) => void;
      const core = contextCore({ tokens: 650_500, compact: () => new Promise((r) => { done = r; }) });
      await mount(CODING, { commands: [], calls: core.all });
      fireEvent.click(screen.getByRole("button", { name: "Context: 93% used" }));
      const press = () => screen.getByRole("button", { name: "Compact session" });
      await tick(() => { fireEvent.click(press()); });
      expect(card().querySelector(".cl-composer__context-foot")!.textContent).toBe("Compacting\u2026Compact session");
      // A second press while it runs asks for nothing more.
      await tick(() => { fireEvent.click(press()); });
      expect(core.did.filter((d) => d.method === "compact").map((d) => d.params)).toEqual([{ id: "code-1" }]);
      Object.assign(core.now, { tokens: 58_900, measured: false, compactedAt: Date.now() });
      await tick(() => { done({ ok: true }); });
      expect(card().querySelector(".cl-composer__context-line")!.textContent).toBe("8% usedAbout 58.9K / 700K");
      expect(card().querySelector(".cl-composer__context-foot")!.textContent).toBe("Compacted just nowCompact session");
    });

    test("a compaction that couldn't be done says why", async () => {
      const { all } = contextCore({ tokens: 9_000, compact: () => Promise.reject(new Error("The conversation is still too short to compact.")) });
      await mount(CODING, { commands: [], calls: all });
      fireEvent.click(screen.getByRole("button", { name: "Context: 1% used" }));
      await tick(() => { fireEvent.click(screen.getByRole("button", { name: "Compact session" })); });
      expect(document.querySelector(".cl-composer__slash-result")!.textContent).toContain("still too short to compact");
      expect(card().textContent).toContain("until auto-compact");
    });

    test("an agent that can't be compacted has no such row", async () => {
      await mount(CODING, { commands: [], calls: calls({}) });
      await type("/compact");
      expect(screen.queryAllByRole("option")).toEqual([]);
    });

    test("the agent's own command goes to it as it stands, with its name at the end of the row; a skill takes what it should do and is remembered", async () => {
      localStorage.clear();
      const { sends } = await mount({ ...CODING, backend: "claude-code" }, { commands: [], calls: calls({ commands: [{ name: "review", description: "Review the changes", kind: "command" }, { name: "slides", description: "Make slides", kind: "skill" }] }) });
      await type("/rev");
      expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["reviewClaude Code"]);
      await enter();
      await type("/slides about the plan");
      await enter();
      expect(sends.map((x) => x.message)).toEqual([{ text: "/review", wait: true }, { text: "/slides about the plan" }]);
      await type("/");
      expect(screen.getAllByRole("option").map((o) => o.textContent)[0]).toBe("slides");
      expect(localStorage.getItem("moss.composer.skills")).toBe('["slides"]');
    });

    test("the window's own actions are commands too, and it is handed this session's", async () => {
      const did: string[] = [];
      let handed: readonly { id: string; title: string; value?: string; run(rest?: string): void }[] | undefined;
      const does = (id: string, name: string) => ({ id, name, title: id, about: `About ${id}`, run: () => did.push(id) });
      await mount({ ...CODING, model: "openai/gpt-6" }, { commands: [], calls: calls({ compacts: true }), actions: () => [does("panel-diff", "diff"), does("panel-tasks", "tasks"), does("plugins", "plugins")], onActions: (a) => { handed = a; } });
      await type("/diff");
      await enter();
      await type("/agents");
      await enter();
      expect(did).toEqual(["panel-diff", "panel-tasks"]);
      expect(handed!.map((a) => [a.id, a.value].filter(Boolean).join(" · "))).toEqual(["model · GPT-6", "permissions · Ask if risky", "compact", "clear", "copy", "export"]);
      // One with choices opens the menu at them.
      await tick(() => handed![0]!.run());
      expect((screen.getByRole("combobox") as HTMLTextAreaElement).value).toBe("/model ");
      expect(screen.getAllByRole("option").map((o) => o.getAttribute("aria-label"))).toContain("Grok 5, xAI");
      cleanup();
      expect(handed).toBeUndefined();
    });

    test("changing a setting from window search leaves the draft in the box, even on Escape", async () => {
      let handed: Parameters<NonNullable<ComposerEntryProps["onActions"]>>[0];
      const { sends, host } = await mount({ ...CODING, model: "openai/gpt-6", effort: "high" }, {
        commands: [], calls: calls({}), onActions: (actions) => { handed = actions; },
        models: [{ id: "openai/gpt-6", name: "GPT-6", providerName: "OpenAI", efforts: ["low", "high"] }],
      });
      const text = "Keep the first change.\nExplain the second.";
      await type(text);
      for (const id of ["model", "permissions", "effort"]) {
        await tick(() => handed!.find((a) => a.id === id)!.run());
        expect(document.querySelector("textarea")!.value).toBe(text);
        const menu = screen.getByRole("menu");
        if (id === "effort") fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Low" }));
        else fireEvent.keyDown(menu, { key: "Escape" });
        expect(document.querySelector("textarea")!.value).toBe(text);
      }
      expect(host).toContainEqual(["setModel", "openai/gpt-6", "low"]);
      expect(sends).toEqual([]);
    });

    test("words after a command that takes none stay in the box; rename with no name keeps its line and says what it needs", async () => {
      const did: unknown[] = [];
      const note = (m: string) => (p: unknown) => { did.push([m, p]); return { ok: true }; };
      await mount(CODING, { commands: [], calls: calls({}, { "session.organize": note("organize"), "session.startOver": note("startOver") }) });
      const box = () => (screen.queryByRole("combobox") ?? document.querySelector("textarea")) as HTMLTextAreaElement;
      await type("/clear このメモは残してください");
      await enter();
      expect([did.map((d) => (d as unknown[])[0]), box().value]).toEqual([["startOver"], "このメモは残してください"]);
      await type("/rename");
      await enter();
      expect([did.length, box().value]).toEqual([1, "/rename "]);
      expect(screen.getByText("Write the new name after /rename.")).toBeTruthy();
      await type("/rename " + "a".repeat(199) + "🎉");
      await enter();
      expect(did).toHaveLength(1);
      expect(box().value).toBe("/rename " + "a".repeat(199) + "🎉");
      expect(screen.getByText(/limit is 200 characters/)).toBeTruthy();
    });

    test("every command given words it doesn't take, in Japanese, sends nothing and loses none of them", async () => {
      const ok = () => ({ ok: true });
      const { sends } = await mount({ ...CODING, model: "openai/gpt-6", effort: "high", backend: "moss-code" }, {
        commands: [], onOpenMemory: () => undefined, onOpenPlugins: () => undefined, models: [{ id: "openai/gpt-6", name: "GPT-6", providerName: "OpenAI", efforts: ["low", "high"] }],
        calls: calls({ compacts: true, style: { now: "Default", list: [{ name: "Default" }, { name: "Short" }] }, folders: [] }, { "session.compact": ok, "session.startOver": ok, "session.export": ok, "session.organize": ok, "session.addFolder": ok,
          "session.points": () => ({ git: true, points: [{ id: "p1", at: 1, text: "before" }] }) }),
      });
      const box = () => (screen.queryByRole("combobox") ?? document.querySelector("textarea")) as HTMLTextAreaElement;
      const tried: string[] = [], lost: string[] = [];
      for (const name of ["model", "permissions", "environment", "plugins", "effort", "plan", "context", "mcp", "compact", "output-style", "rewind", "add-dir", "memory", "clear", "copy", "export", "help"]) {
        for (const line of [`/${name} これは違う`, `/${name}`]) {
          await type("");
          await type(line);
          if (screen.queryAllByRole("option").length === 0 && line === `/${name}`) continue;
          tried.push(line);
          if (screen.queryByRole("combobox") !== null) await enter();
          if (line !== `/${name}` && !box().value.includes("これは違う")) lost.push(name);
        }
      }
      expect(tried.length).toBeGreaterThan(20);
      expect([lost, sends]).toEqual([[], []]);
    });

    test("rename and export act on the session", async () => {
      const did: unknown[] = [];
      const note = (m: string) => (p: unknown) => { did.push([m, p]); return { ok: true }; };
      await mount(CODING, { commands: [], calls: calls({}, { "session.organize": note("organize"), "session.export": note("export") }) });
      await type("/rename The big one");
      await enter();
      await type("/export");
      await enter();
      expect(did).toEqual([["organize", { id: "code-1", edit: { title: "The big one" } }], ["export", { id: "code-1" }]]);
    });
  });

  test("copy looks past full pages in a 50,000-event chat and reports a bounded search honestly", async () => {
    let pages = 0;
    const read = async ({ before = 50_000, limit }: { before?: number; limit: number }) => {
      pages++;
      return { hasMore: before > limit, events: Array.from({ length: limit }, (_, i) => {
        const seq = before - limit + i;
        return seq === 49_399 ? { seq, type: "assistant_message", text: "Last answer" } : { seq, type: "tool_call" };
      }) };
    };
    expect(await readLastAnswer(read)).toBe("Last answer");
    expect(pages).toBe(4);
    pages = 0;
    await expect(readLastAnswer(p => read({ ...p, before: p.before ?? 40_000 }))).rejects.toThrow(/whole conversation/);
    expect(pages).toBe(10);
  });

  test("the last answer is the newest thing the agent said", () => {
    expect(lastAnswer([{ type: "assistant_message", text: "one" }, { type: "assistant_message", text: "two" }, { type: "assistant_message", text: " " }, { type: "user_message", text: "x" }])).toBe("two");
    expect(lastAnswer([{ type: "user_message", text: "x" }])).toBeUndefined();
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
        // The box goes (another page): the picture stays with its session, for when the person is back.
        cleanup();
        expect(back).toEqual([made[0]!]);
        await mount();
        expect(document.querySelector<HTMLImageElement>(".cl-composer__attachment img")!.getAttribute("src")).toBe(made[1]!);
        fireEvent.click(screen.getByRole("button", { name: "Remove two.png" }));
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

    test("a file dropped on the app's icon goes into the box of the session it is for, as it opens or when the app says so, and is not sent", async () => {
      const grant = (n: number, name: string) => ({ token: `grant:12345678-1234-4234-8234-12345678901${n}`, name, kind: "file" as const, access: "read" as const, size: 4 });
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([255, 216, 255, 217]).buffer })) as unknown as typeof fetch;
      try {
        const asked: string[] = [];
        let waiting = [grant(1, "first.jpg")];
        const handed = async (id: string) => { asked.push(id); return { grants: waiting.splice(0) }; };
        const { sends } = await mount(session({}), { files: { handed, url: (t: string) => `/_g/${t.slice(6)}` } as never });
        await act(() => settle());
        expect(screen.getByRole("button", { name: "Remove first.jpg" })).toBeTruthy();
        waiting = [grant(2, "second.jpg")];
        await act(async () => { emitLayerMessage({ type: "command", name: "files-handed", args: { session: "s_other" } }); await settle(); });
        expect(screen.queryByRole("button", { name: "Remove second.jpg" })).toBeNull();
        await act(async () => { emitLayerMessage({ type: "command", name: "files-handed", args: { session: "s_alpha" } }); await settle(); });
        expect(screen.getByRole("button", { name: "Remove second.jpg" })).toBeTruthy();
        expect(asked).toEqual(["s_alpha", "s_alpha"]);
        expect(sends).toEqual([]);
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

    test("a part of a page the person pointed at lands in the box with its page's name, sends nothing by itself, and goes with the words: its picture, and the page's words as a file", async () => {
      let hand: ((part: HandedPart) => boolean) | undefined, stopped = 0;
      const { sends } = await mount(session({ id: "code-1", kind: "coding", bot: undefined }), { onHanded: (take) => { hand = take; return () => { stopped++; }; } });
      const part = (name: string): HandedPart => ({ name, place: "localhost:3000", picture: new Blob([new Uint8Array([137, 80])], { type: "image/png" }), words: { name: "What the page says.txt", text: "> Sign up" } });
      let took: boolean[] = [];
      await act(async () => { took = [hand!(part("Button \u201cSign up\u201d")), hand!(part("Marked area"))]; await settle(); });
      expect([took, sends]).toEqual([[true, true], []]);
      expect([...document.querySelectorAll('.cl-composer__attachment[data-kind="part"]')].map((c) => [...c.querySelectorAll(".cl-composer__part-words > span")].map((x) => x.textContent))).toEqual([["Button \u201cSign up\u201d", "localhost:3000"], ["Marked area", "localhost:3000"]]);
      const box = screen.getByRole("textbox", { name: "Message to Codex" });
      expect(document.activeElement).toBe(box);
      fireEvent.change(box, { target: { value: "make this green" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => settle());
      const picture = { mediaType: "image/png", data: new Uint8Array([137, 80]) }, data = new TextEncoder().encode("> Sign up");
      // The person's words are theirs alone; two parts' files keep names of their own.
      expect(sends).toEqual([{ to: { session: "code-1" }, message: { text: "make this green", images: [picture, picture], files: [{ name: "What the page says.txt", data }, { name: "What the page says 2.txt", data }] } }]);
      expect(document.querySelector('[data-kind="part"]')).toBeNull();
      cleanup();
      expect(stopped).toBeGreaterThan(0);
    });

    test("a part taken out again doesn't go; a ninth picture is refused in a line", async () => {
      let hand: ((part: HandedPart) => boolean) | undefined;
      const { sends } = await mount(session({ id: "code-1", kind: "coding", bot: undefined }), { onHanded: (take) => { hand = take; return () => undefined; } });
      const part = (n: number): HandedPart => ({ name: `Part ${n}`, place: "example.com", picture: new Blob([new Uint8Array([n])]), words: { name: "What the page says.txt", text: "> a" } });
      await act(async () => { for (let n = 1; n <= 9; n++) hand!(part(n)); await settle(); });
      expect(screen.getByRole("alert").textContent).toBe("A message can carry at most 8 pictures.");
      for (const n of [1, 2, 3, 4, 5, 6, 7]) fireEvent.click(screen.getByRole("button", { name: `Remove Part ${n}` }));
      fireEvent.change(screen.getByRole("textbox", { name: "Message to Codex" }), { target: { value: "look" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => settle());
      expect((sends[0]!.message as { images: { data: Uint8Array }[]; files: unknown[] }).images.map((i) => [...i.data])).toEqual([[8]]);
      expect((sends[0]!.message as { files: unknown[] }).files).toHaveLength(1);
    });

    test("a picture too large to go as one goes to a coding session as a file, said in a line", async () => {
      expect(MAX_PICTURE_BYTES).toBe(6_094_848); // the protocol's STAGE_IMAGE_MAX_BYTES
      const { sends } = await mount(coding());
      const big = png("scan.png");
      Object.defineProperty(big, "size", { value: MAX_PICTURE_BYTES + 1 });
      await paste(big);
      expect(screen.getByRole("alert").textContent).toBe("scan.png is too large to go as a picture, so it goes as a file.");
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "read this" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => settle());
      expect(sends.map((s) => s.message)).toEqual([{ text: "read this", files: [{ name: "scan.png", data: new Uint8Array([137, 80, 78, 71]) }] }]);
    });

    test("a HEIC or a text named like a picture goes to a coding session as a file, not as a picture the engine refuses", async () => {
      const { sends } = await mount(coding());
      const heic = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 104, 101, 105, 99]);
      await paste(new File([heic], "IMG_1.jpg", { type: "image/jpeg" }), new File(["words"], "note.png", { type: "image/png" }), png());
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "read these" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => settle());
      const sent = sends[0]!.message as { files: { name: string }[]; images: unknown[] };
      expect([sent.files.map((f) => f.name), sent.images.length]).toEqual([["IMG_1.jpg", "note.png"], 1]);
    });

    test("a picture that proves to be a file is a ninth file beside eight, and is said", async () => {
      await mount(coding());
      await paste(...Array.from({ length: 8 }, (_, i) => file(`${i}.txt`)));
      await paste(new File(["words"], "note.png", { type: "image/png" }));
      expect(document.querySelectorAll(".cl-composer__attachment")).toHaveLength(8);
      expect(screen.getByRole("alert").textContent).toContain("8 files");
    });

    test("elsewhere a picture too large to go as one is refused in a line", async () => {
      await mount();
      const big = png("scan.png");
      Object.defineProperty(big, "size", { value: MAX_PICTURE_BYTES + 1 });
      fireEvent.paste(screen.getByRole("textbox"), { clipboardData: { files: [big], types: ["Files"], getData: () => "" } });
      await act(() => settle());
      expect(screen.getByRole("alert").textContent).toBe("A picture over 5.8 MB wasn't attached.");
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

    test("a ninth picture is refused in a line and eight go to the bot", async () => {
      const { sends } = await mount();
      const box = screen.getByRole("textbox", { name: "Message to Alpha" });
      fireEvent.paste(box, { clipboardData: { files: Array.from({ length: 9 }, (_, i) => png(`${i + 1}.png`)), types: ["Files"], getData: () => "" } });
      await act(() => settle());
      expect(screen.queryByRole("button", { name: "Remove 9.png" })).toBeNull();
      expect(screen.getByRole("alert").textContent).toContain("A message can carry at most 8 pictures.");
      fireEvent.change(box, { target: { value: "eight" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => settle());
      expect((sends[0]!.message as { images: unknown[] }).images.length).toBe(8);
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
    // The box is one that takes keys on while the window loads anew.
    expect(screen.getByRole("textbox", { name: "Message to Alpha" }).getAttribute("data-moss-types-on")).toBe("message:s_alpha");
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

  test("the files attached are there again when the window's document loads anew, as the bytes they are, and ride the send; another conversation has none", async () => {
    await mount(session({ kind: "coding", bot: undefined }));
    const field = () => document.querySelector<HTMLTextAreaElement>(".cl-composer textarea")!;
    fireEvent.paste(field(), { clipboardData: { files: [new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" }), new File(["notes"], "notes.txt", { type: "text/plain" })], types: ["Files"], getData: () => "" } });
    await act(() => settle());
    const undo = loadsAnew();
    try {
      cleanup();
      const { sends } = await mount(session({ kind: "coding", bot: undefined }));
      expect([...document.querySelectorAll(".cl-composer__attachment")].map((e) => e.getAttribute("title")).sort()).toEqual(["notes.txt", "shot.png"]);
      fireEvent.change(field(), { target: { value: "look" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => settle());
      expect(sends).toMatchObject([{ message: { text: "look", images: [{ mediaType: "image/png", data: new Uint8Array([137, 80, 78, 71]) }], files: [{ name: "notes.txt", data: new TextEncoder().encode("notes") }] } }]);
      cleanup();
      await mount(session({ id: "s_other", kind: "coding", bot: undefined }));
      expect(document.querySelector(".cl-composer__attachment")).toBeNull();
    } finally { undo(); }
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

    test("a chat's says only where it runs: it offers no other environment, and its folder starts no other session", async () => {
      await mount(mine({ chat: {} }), { computers: THREE, calls, onOpenSession: () => undefined, onNewSession: () => undefined });
      expect(document.querySelector('[data-place="environment"]')?.textContent).toBe("Studio");
      expect(screen.queryByRole("button", { name: /Studio/, expanded: false })).toBeNull();
    });

    test("a chat another environment runs says so over its box, and Move here brings it", async () => {
      const { core } = await mount(mine({ chat: {}, computer: "Laptop" }), { computers: THREE, calls: { ...calls, "session.move": () => ({ ok: true }), "session.offers": () => ({ joins: true, compacts: true, commands: [] }) } as never, onOpenSession: () => undefined });
      expect(screen.getByText("This chat runs on Laptop.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Move here" }));
      await act(() => settle());
      expect(screen.getByRole("dialog", { name: "Move Garden calendar to Studio" })).toBeTruthy();
      expect(core.calls.find((c) => c.method === "session.move")?.params).toEqual({ id: "code-1", computer: "Studio", ask: false });
      cleanup();
    });

    test("that environment goes off while the chat is open: the line follows it", async () => {
      const now = [...THREE];
      let changed = () => {};
      await mount(mine({ chat: {}, computer: "Laptop" }), { computers: now, calls, onOpenSession: () => undefined, onComputers: (l) => { changed = l; } });
      expect(screen.getByRole("button", { name: "Move here" })).toBeTruthy();
      now[1] = computerView("Laptop", { device: "d2", level: "ask", state: "offline" });
      await act(async () => { changed(); await settle(); });
      expect(screen.getByRole("button", { name: "Go on here with a copy" })).toBeTruthy();
    });

    test("that environment off: a copy with what was said, and what it lacks is said before the press; where nothing of it is here, no button", async () => {
      const opened: string[] = [];
      const { core } = await mount(mine({ chat: {}, computer: "Attic" }), { computers: THREE, calls: { ...calls, "session.moveCopy": () => ({ id: "copy-1" }) } as never, onOpenSession: (id: string) => { opened.push(id); } });
      expect(screen.getByText("Attic is off. A copy here has what was said, without the files: they are on Attic and stay there.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Move here" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Go on here with a copy" }));
      await act(() => settle());
      expect([core.calls.find((c) => c.method === "session.moveCopy")?.params, opened]).toEqual([{ id: "code-1" }, ["copy-1"]]);
      cleanup();
      await mount(mine({ chat: {}, computer: "Attic", listed: true }), { computers: THREE, calls, onOpenSession: () => undefined });
      expect(screen.getByText("Attic is off.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /copy|Move here/ })).toBeNull();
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

describe("what stood in the box when the window closed", () => {
  const CODE = session({ id: "s_code", kind: "coding", backend: "moss-code", root: "home/Studio/shop" } as Partial<SessionView>);
  const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;
  type Kept = { box: string; words: string; files: readonly string[] };
  const store = (boxes: Record<string, { words: string; files: number }>, files: Record<string, { id: string; file: { name: string; data: Uint8Array } }[]> = {}) => {
    const told: Kept[] = [];
    return { told, stands: { here: () => ({ boxes }), keep: (w: unknown) => { if ("box" in (w as object)) told.push(w as Kept); }, file: (f: File | string) => (typeof f === "string" || f.name !== "pasted.png" ? "place-1" : undefined), files: (b: string) => files[b] ?? [] } };
  };
  const later = () => act(async () => { globalThis.dispatchEvent(new Event("blur")); await settle(); });

  test("the words not sent are there from the first moment, and the files that still exist beside them", async () => {
    const { stands, told } = store({ s_code: { words: "Words I had not sent", files: 2 } }, { s_code: [{ id: "f1", file: { name: "orders.csv", data: new Uint8Array([97]) } }] });
    await mount(CODE, { stands });
    expect(box().value).toBe("Words I had not sent");
    expect(await screen.findByText("orders.csv")).toBeTruthy();
    await later();
    expect(told.at(-1)).toEqual({ box: "s_code", words: "Words I had not sent", files: ["f1"] });
  });

  test("what is written is told late, once; emptied it is told as nothing", async () => {
    const { stands, told } = store({});
    await mount(CODE, { stands });
    await later();
    told.length = 0;
    for (const v of ["a", "a t", "a thought"]) fireEvent.change(box(), { target: { value: v } });
    expect(told).toEqual([]);
    await later();
    expect(told).toEqual([{ box: "s_code", words: "a thought", files: [] }]);
    fireEvent.change(box(), { target: { value: "" } });
    await later();
    expect(told.at(-1)).toEqual({ box: "s_code", words: "", files: [] });
  });

  test("the restored message waits for its files before Send, including Return while they load", async () => {
    const reading = Promise.withResolvers<{ id: string; file: { name: string; data: Uint8Array } }[]>();
    const { stands, told } = store({ s_code: { words: "Read this", files: 1 } });
    const { sends } = await mount(CODE, { stands: { ...stands, files: () => reading.promise as never } });
    expect(box().value).toBe("Read this");
    fireEvent.keyDown(box(), { key: "Enter" });
    await later();
    expect(sends).toEqual([]);
    expect(told).toEqual([]);
    await act(async () => { reading.resolve([{ id: "p1", file: { name: "notes.txt", data: new Uint8Array([97]) } }]); await settle(); });
    fireEvent.keyDown(box(), { key: "Enter" });
    await later();
    expect(sends).toMatchObject([{ message: { text: "Read this", files: [{ name: "notes.txt" }] } }]);
  });

  test("a picture too large to go as one stands as a file again, and goes as one", async () => {
    const data = new Uint8Array(MAX_PICTURE_BYTES + 1);
    const { stands } = store({ s_code: { words: "read this", files: 1 } }, { s_code: [{ id: "f1", file: { name: "scan.png", data } }] });
    const { sends } = await mount(CODE, { stands });
    expect(await screen.findByText("scan.png")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send" })); await settle(); });
    const sent = sends[0]!.message as { files?: { name: string }[]; images?: unknown[] };
    expect([sent.files?.map((f) => f.name), sent.images]).toEqual([["scan.png"], undefined]);
  });

  test("sent, nothing is kept of it", async () => {
    const { stands, told } = store({ s_code: { words: "go on", files: 0 } });
    const { sends } = await mount(CODE, { stands });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send" })); await settle(); });
    expect(sends.length).toBe(1);
    await later();
    expect(told.at(-1)).toEqual({ box: "s_code", words: "", files: [] });
  });

  test("a replacement file in another window comes back with the unchanged words", async () => {
    const boxes = { s_code: { words: "Read this", files: 1, fileIds: ["a"] } };
    const file = (id: string) => ({ id, file: { name: id + ".csv", data: new Uint8Array([97]) } });
    const files = { s_code: [file("a")] };
    const { stands, told } = store(boxes, files);
    await mount(CODE, { stands });
    await later();
    expect(told.at(-1)?.files).toEqual(["a"]);
    cleanup();
    files.s_code = [file("b")];
    boxes.s_code.fileIds = ["b"];
    told.length = 0;
    const { sends } = await mount(CODE, { stands });
    await later();
    expect(screen.queryByText("a.csv")).toBeNull();
    expect(screen.getByText("b.csv")).toBeTruthy();
    expect(told.map((k) => k.files)).toEqual([["b"]]);
    fireEvent.keyDown(box(), { key: "Enter" });
    await later();
    expect(sends).toMatchObject([{ message: { text: "Read this", files: [{ name: "b.csv" }] } }]);
  });

  test("written on or sent in another window, this window shows that, not the words it had", async () => {
    const boxes: Record<string, { words: string; files: number }> = {};
    const { stands } = store(boxes);
    const app = { ...stands, keep: (w: unknown) => { const k = w as Kept; if ("box" in k) boxes[k.box] = { words: k.words, files: k.files.length }; } };
    await mount(CODE, { stands: app });
    fireEvent.change(box(), { target: { value: "first half" } });
    await later();
    cleanup(); // the session goes to a window of its own, where more is written
    boxes.s_code = { words: "first half, and the second", files: 0 };
    await mount(CODE, { stands: app });
    await later();
    expect([box().value, boxes.s_code!.words]).toEqual(["first half, and the second", "first half, and the second"]);
    cleanup(); // and there it is sent
    delete boxes.s_code;
    await mount(CODE, { stands: app });
    expect(box().value).toBe("");
    await later();
  });

  test("a private chat's words are told to nobody", async () => {
    const { stands, told } = store({});
    await mount({ ...CODE, private: true } as SessionView, { stands });
    fireEvent.change(box(), { target: { value: "between us" } });
    await later();
    expect(told).toEqual([]);
  });
});
