// MOSS Voice's hold-to-talk button (`composer.action`, key `voice`): shown only while its host half says the bot's voice
// would hear; held, it takes the device's microphone turn, streams the recording to its host half, and released, sends
// the words its host half heard as the user's message, once; a refusal or nothing heard says why by the button. The
// recording comes from a test source (the build's own would be the generated clip); getUserMedia is never reached.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { bridgeCalls, fakeApi, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { TalkButton } from "../client";
import { HOLD_MS, TAKE_MS, TALK_TEXT_MAX, setTalkLimit, setTalkSource, spokenText } from "../client/talk";
import type { EntryProps, PluginApi } from "@waifucave/moss-plugin-sdk";
import type { BotRef } from "../client/local";

afterEach(() => {
  cleanup();
  setTalkSource(undefined);
  setTalkLimit(undefined);
});

const alpha = { props: { bot: { id: "alpha", name: "Alpha" }, session: "b_alpha" } } as unknown as EntryProps<{ bot: BotRef; session: string }>;

function world(o: { listens?: boolean | { why: string } | (() => Promise<unknown>); heard?: { text?: string; note?: string }; writeFails?: boolean; buttons?: number; /** Answers to `heard` before the last one (`o.heard`). */ first?: ({ waiting: true } | Promise<unknown>)[]; sendRefused?: boolean; /** Something else has the microphone: its turn is granted when this is called. */ busy?: (grant: () => void) => void; /** A coding session's box (`s_1`), or the new session page's (no session). */ code?: "session" | "page" } = {}) {
  const calls: { name: string; args: unknown }[] = [];
  const turns: string[] = [];
  const done: string[] = [];
  const written: number[] = [];
  const streams: { name: string; meta: Record<string, unknown>; closed: boolean }[] = [];
  const sent: { to: unknown; message: unknown }[] = [];
  /** What its host half sends its parts (`host.on`): every listener of each event. */
  const heard = new Map<string, Set<(data: unknown) => void>>();
  /** Who watches this plugin's settings. */
  const watchers = new Set<() => void>();
  const a = fakeApi({ pluginId: "moss/voice", settings: {} });
  const api = Object.assign(a, {
    settings: { ...a.settings, watch: (_k: string | null, fn: () => void) => { watchers.add(fn); return () => watchers.delete(fn); } },
    points: { ...a.points, onActive: () => () => undefined, watch: () => () => undefined },
    turns: { ...a.turns, take: async (name: string) => { turns.push(name); if (o.busy !== undefined) await new Promise<void>((r) => { o.busy!(r); }); return { id: "t1", done: async () => { done.push(name); }, lost: new Promise(() => undefined) }; } },
    streams: {
      open: async (name: string, opts: { meta: Record<string, unknown> }) => {
        const rec = { name, meta: opts.meta, closed: false };
        streams.push(rec);
        return { getWriter: () => ({ write: async (c: Uint8Array) => { if (o.writeFails === true) throw new Error("too long"); written.push(c.length); }, close: async () => { rec.closed = true; }, abort: async () => undefined }) };
      },
    },
    host: {
      call: async (name: string, args: unknown) => {
        calls.push({ name, args });
        if (name === "listens") return typeof o.listens === "function" ? o.listens() : o.listens ?? true;
        if (name === "heard" && (o.first?.length ?? 0) > 0) return o.first!.shift();
        if (name === "heard") return o.heard ?? { text: "hello from the clip" };
        return { ok: true };
      },
      on: (event: string, fn: (data: unknown) => void) => {
        const set = heard.get(event) ?? new Set();
        heard.set(event, set.add(fn));
        return () => set.delete(fn);
      },
    },
  }) as unknown as PluginApi;
  const box: string[] = [];
  const insert = (words: string) => { box.push(words); };
  const props = o.code === undefined ? alpha : ({ props: o.code === "session" ? { bot: { id: "claude", name: "Claude Code" }, session: "s_1", insert } : { insert } } as never);
  // Several composers each with its own button and text box (the key binding picks the one nearest the focus).
  const drawn = (props: typeof alpha) => (
    <TestLayer runtime={runtime}>
      {Array.from({ length: o.buttons ?? 1 }, (_, i) => (
        <div key={i} data-composer={i}>
          <textarea aria-label={`box ${i}`} />
          <TalkButton {...props} />
        </div>
      ))}
    </TestLayer>
  );
  const runtime = runtimeWith({ api: () => api, userSend: () => async (to, message) => { if (o.sendRefused === true) throw new Error("no press in time"); sent.push({ to, message }); } });
  const { rerender } = render(drawn(props));
  /** The window goes to another session: the same button, with that one's box. */
  const other: string[] = [];
  const goTo = (session: string) => rerender(drawn({ props: { bot: { id: "claude", name: "Claude Code" }, session, insert: (words: string) => { other.push(words); } } } as never));
  /** Its host half passing on the held key binding's down or up. */
  const key = (phase: "down" | "up" | "cancel") => { for (const fn of heard.get(`talk-${phase}`) ?? []) fn({}); };
  /** Its host half saying whose voice sounds. */
  const sounds = (...who: string[]) => { for (const fn of heard.get("sounding") ?? []) fn({ who }); };
  const unsaid = (session: string, why: string) => { for (const fn of heard.get("unsaid") ?? []) fn({ session, why }); };
  /** Its host half passing on the words so far of a recording. */
  const words = (utterance: unknown, text: string) => { for (const fn of heard.get("words") ?? []) fn({ utterance, text }); };
  /** A setting of the plugin's changed. */
  const settingsChanged = () => { for (const fn of watchers) fn(); };
  return { calls, turns, done, written, streams, sent, key, box, other, goTo, sounds, unsaid, words, settingsChanged };
}

/** A test source: two chunks at once, then nothing until stopped. */
function twoChunks(): void {
  setTalkSource(async (sink) => {
    sink.chunk(new Uint8Array(3200));
    sink.chunk(new Uint8Array(3200));
    return { stop: () => undefined };
  });
}

describe("MOSS Voice's hold-to-talk button", () => {
  test("none where the bot's voice wouldn't hear; it asks for this bot in this conversation", async () => {
    const w = world({ listens: false });
    await act(() => settle(6));
    expect(screen.queryByRole("button", { name: "Hold to talk" })).toBeNull();
    expect(w.calls[0]).toEqual({ name: "listens", args: { bot: "alpha", session: "b_alpha" } });
  });

  test("where nobody writes it down for a coding session it stands dimmed; a press says why and the next leads to Settings, Voice; nothing is recorded", async () => {
    twoChunks();
    const w = world({ code: "session", listens: { why: "This Mac can't write it down: add your key." } });
    await act(() => settle(6));
    const button = screen.getByRole("button", { name: "Dictate (off)" });
    expect(document.querySelector<HTMLElement>(".cl-voice-talk")!.dataset.voiceTalk).toBe("off");
    expect(screen.queryByRole("note")).toBeNull();
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 1, button: 0 }); fireEvent.pointerUp(button, { pointerId: 1, button: 0 }); fireEvent.click(button); await settle(6); });
    expect(screen.getByRole("note").textContent).toBe("This Mac can't write it down: add your key.");
    expect([w.turns, w.streams]).toEqual([[], []]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open Settings" })); await settle(4); });
    expect(bridgeCalls("open").map((c) => c.args[0])).toEqual([{ kind: "settings", section: "moss/voice#settings" }]);
  });

  test("a slow no that comes after the yes of a later question doesn't dim it again", async () => {
    const answers: ((v: unknown) => void)[] = [];
    const w = world({ code: "session", listens: () => new Promise((ok) => { answers.push(ok); }) });
    await act(() => settle(4));
    // He picks somebody while the first question is still being answered.
    await act(async () => { w.settingsChanged(); await settle(4); });
    expect(answers.length).toBe(2);
    await act(async () => { answers[1]!(true); await settle(4); });
    expect(screen.queryByRole("button", { name: "Dictate (off)" })).toBeNull();
    await act(async () => { answers[0]!({ why: "Pick who writes down what you say." }); await settle(4); });
    expect(screen.queryByRole("button", { name: "Dictate (off)" })).toBeNull();
    expect(document.querySelector<HTMLElement>(".cl-voice-talk")!.dataset.voiceTalk).not.toBe("off");
  });

  test("held: the microphone's turn, the recording streamed to its host half; released: the words sent as the user's message, once", async () => {
    twoChunks();
    const w = world();
    await act(() => settle(6));
    const button = screen.getByRole("button", { name: "Hold to talk" });
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 1, button: 0 }); await settle(6); });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("Listening… release to send");
    expect(w.turns).toEqual(["device/microphone"]);
    expect(w.streams.map((s) => [s.name, s.meta.bot])).toEqual([["talk", "alpha"]]);
    expect(w.written).toEqual([3200, 3200]);
    await act(async () => { fireEvent.pointerUp(button, { pointerId: 1, button: 0 }); await settle(10); });
    expect(w.streams[0]!.closed).toBe(true);
    expect(w.done).toEqual(["device/microphone"]);
    expect(w.calls.find((c) => c.name === "heard")?.args).toEqual({ utterance: w.streams[0]!.meta.utterance });
    expect(w.sent).toEqual([{ to: { session: "b_alpha" }, message: { text: "hello from the clip" } }]);
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  /** A recording let go and still being written down: `written` finishes it. */
  async function writingDown() {
    twoChunks();
    let written!: () => void;
    const w = world({ first: [new Promise((done) => { written = () => done({ text: "the first words" }); })] });
    await act(() => settle(6));
    const button = screen.getByRole("button", { name: "Hold to talk" });
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 1, button: 0 }); await settle(6); });
    await act(async () => { fireEvent.pointerUp(button, { pointerId: 1, button: 0 }); await settle(10); });
    expect(screen.getByRole("status").textContent).toBe("Writing it down…");
    return { w, button, written: async () => { await act(async () => { written(); await settle(14); }); } };
  }

  test("a hold begun while the last words are still being written down starts as soon as they are, and until then says so", async () => {
    const { w, button, written } = await writingDown();
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 2, button: 0 }); await settle(6); });
    expect(screen.getByRole("status").textContent).toBe("Still writing down your last words. Keep holding: it listens next.");
    expect(w.streams).toHaveLength(1);
    await written();
    expect(screen.getByRole("status").textContent).toBe("Listening… release to send");
    expect(w.streams).toHaveLength(2);
    await act(async () => { fireEvent.pointerUp(button, { pointerId: 2, button: 0 }); await settle(10); });
    expect(w.sent).toHaveLength(2);
  });

  test("let go before the last words are written, it records nothing and says to hold again", async () => {
    const { w, button, written } = await writingDown();
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 2, button: 0 }); await settle(6); });
    await act(async () => { fireEvent.pointerUp(button, { pointerId: 2, button: 0 }); await settle(6); });
    expect(screen.getByRole("status").textContent).toBe("Still writing down your last words. Hold again when they are in.");
    await written();
    expect([w.streams.length, w.sent.length]).toEqual([1, 1]);
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("a press made while a hold that was let go still waits for the microphone starts when that one is done with", async () => {
    twoChunks();
    const grants: (() => void)[] = [];
    const w = world({ busy: (grant) => { grants.push(grant); } });
    await act(() => settle(6));
    const button = screen.getByRole("button", { name: "Hold to talk" });
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 1, button: 0 }); fireEvent.pointerUp(button, { pointerId: 1, button: 0 }); await settle(6); });
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 2, button: 0 }); await settle(6); });
    expect(screen.getByRole("status").textContent).toBe("Still writing down your last words. Keep holding: it listens next.");
    await act(async () => { grants[0]!(); await settle(10); });
    expect(grants).toHaveLength(2);
    await act(async () => { grants[1]!(); await settle(10); });
    expect(screen.getByRole("status").textContent).toBe("Listening… release to send");
    await act(async () => { fireEvent.pointerUp(button, { pointerId: 2, button: 0 }); await settle(10); });
    expect(w.sent).toHaveLength(1);
  });

  test("the words so far of what is being said stand by the button, this recording's alone, until it is over", async () => {
    twoChunks();
    const w = world();
    await act(() => settle(6));
    const button = screen.getByRole("button", { name: "Hold to talk" });
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 1, button: 0 }); await settle(6); });
    await act(async () => { w.words("another", "not these"); w.words(w.streams[0]!.meta.utterance, "Run the"); await settle(2); });
    expect(document.querySelector(".cl-voice-talk__words")?.textContent).toBe("Run the");
    await act(async () => { fireEvent.pointerUp(button, { pointerId: 1, button: 0 }); await settle(10); });
    expect(document.querySelector(".cl-voice-talk__words")).toBeNull();
    await act(async () => { w.words(w.streams[0]!.meta.utterance, "too late"); await settle(2); });
    expect(document.querySelector(".cl-voice-talk__words")).toBeNull();
  });

  test("by key: Space held while it has the focus does the same", async () => {
    twoChunks();
    const w = world();
    await act(() => settle(6));
    const button = screen.getByRole("button", { name: "Hold to talk" });
    await act(async () => { fireEvent.keyDown(button, { key: " " }); await settle(6); });
    await act(async () => { fireEvent.keyDown(button, { key: " ", repeat: true }); await settle(2); });
    expect(w.streams).toHaveLength(1);
    await act(async () => { fireEvent.keyUp(button, { key: " " }); await settle(10); });
    expect(w.sent).toHaveLength(1);
  });

  test("by its held key binding (Ctrl+Shift+Space, passed on by its host half): the down starts, a second down does nothing, the up sends once", async () => {
    twoChunks();
    const w = world();
    await act(() => settle(6));
    const button = screen.getByRole("button", { name: "Hold to talk" });
    await act(async () => { w.key("down"); await settle(6); });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { w.key("down"); await settle(4); });
    expect(w.turns).toEqual(["device/microphone"]);
    expect(w.streams).toHaveLength(1);
    await act(async () => { w.key("up"); await settle(10); });
    expect(w.sent).toEqual([{ to: { session: "b_alpha" }, message: { text: "hello from the clip" } }]);
    await act(async () => { w.key("up"); await settle(4); });
    expect(w.sent).toHaveLength(1);
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  test("a cancel from its held key binding (the window let go, not the user) drops the recording: nothing heard, nothing sent", async () => {
    twoChunks();
    const w = world();
    await act(() => settle(6));
    const button = screen.getByRole("button", { name: "Hold to talk" });
    await act(async () => { w.key("down"); await settle(6); });
    expect(w.streams).toHaveLength(1);
    await act(async () => { w.key("cancel"); await settle(10); });
    expect(w.calls.some((c) => c.name === "heard")).toBe(false);
    expect(w.sent).toEqual([]);
    expect(w.done).toEqual(["device/microphone"]);
    expect(w.streams[0]!.closed).toBe(false); // aborted, never closed for the voice to write down
    expect(button.getAttribute("aria-pressed")).toBe("false");
    // A later up is nobody's: still nothing.
    await act(async () => { w.key("up"); await settle(6); });
    expect(w.sent).toEqual([]);
  });

  test("the key's up doesn't end a hold the mouse started; its down doesn't start a second one", async () => {
    twoChunks();
    const w = world();
    await act(() => settle(6));
    const button = screen.getByRole("button", { name: "Hold to talk" });
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 1, button: 0 }); await settle(6); });
    await act(async () => { w.key("down"); w.key("up"); await settle(6); });
    expect(w.streams).toHaveLength(1);
    expect(w.sent).toEqual([]);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { fireEvent.pointerUp(button, { pointerId: 1, button: 0 }); await settle(10); });
    expect(w.sent).toHaveLength(1);
  });

  test("of several talk buttons, the key holds the one in the composer that has the focus, else the first", async () => {
    twoChunks();
    const w = world({ buttons: 2 });
    await act(() => settle(6));
    const [first, second] = screen.getAllByRole("button", { name: "Hold to talk" });
    screen.getByLabelText("box 1").focus();
    await act(async () => { w.key("down"); await settle(6); });
    expect([first!.getAttribute("aria-pressed"), second!.getAttribute("aria-pressed")]).toEqual(["false", "true"]);
    await act(async () => { w.key("up"); await settle(10); });
    expect(w.sent).toHaveLength(1);
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => { w.key("down"); await settle(6); });
    expect([first!.getAttribute("aria-pressed"), second!.getAttribute("aria-pressed")]).toEqual(["true", "false"]);
    await act(async () => { w.key("up"); await settle(10); });
    expect(w.sent).toHaveLength(2);
  });

  test("with no microphone a hold says it didn't open, and nothing is sent", async () => {
    setTalkSource(async () => { throw new DOMException("Requested device not found", "NotFoundError"); });
    const w = world();
    await act(() => settle(6));
    await act(async () => { fireEvent.pointerDown(screen.getByRole("button", { name: "Hold to talk" }), { pointerId: 1, button: 0 }); await settle(10); });
    expect([screen.getByRole("note").textContent, w.sent, w.done]).toEqual(["The microphone didn't open.", [], ["device/microphone"]]);
  });

  test("nothing heard: no send, and a note says why by the button", async () => {
    twoChunks();
    const w = world({ heard: { note: "Nothing was heard." } });
    await act(() => settle(6));
    const button = screen.getByRole("button", { name: "Hold to talk" });
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 1, button: 0 }); await settle(6); });
    await act(async () => { fireEvent.pointerUp(button, { pointerId: 1, button: 0 }); await settle(10); });
    expect(w.sent).toEqual([]);
    expect(screen.getByRole("note").textContent).toBe("Nothing was heard.");
  });
});

describe("it never sticks on (review item 7): a hold that ends without the user's release is dropped, nothing sent", () => {
  /** A test source that says when it is stopped. */
  function stoppable(): { stopped: () => boolean } {
    let stopped = false;
    setTalkSource(async (sink) => {
      sink.chunk(new Uint8Array(3200));
      return { stop: () => { stopped = true; } };
    });
    return { stopped: () => stopped };
  }
  const held = async () => {
    const button = screen.getByRole("button", { name: "Hold to talk" });
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 1, button: 0 }); await settle(6); });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    return button;
  };

  for (const [what, end] of [
    ["the window losing the focus", () => window.dispatchEvent(new Event("blur"))],
    ["the window going hidden", () => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); }],
    ["the button losing the focus", () => fireEvent.blur(screen.getByRole("button", { name: "Hold to talk" }))],
    ["the pointer cancelled", () => fireEvent.pointerCancel(screen.getByRole("button", { name: "Hold to talk" }), { pointerId: 1 })],
  ] as const) {
    test(what, async () => {
      const src = stoppable();
      const w = world();
      await act(() => settle(6));
      const button = await held();
      await act(async () => { end(); await settle(10); });
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      expect(src.stopped()).toBe(true);
      expect(w.done).toEqual(["device/microphone"]);
      expect(w.calls.some((c) => c.name === "heard")).toBe(false);
      expect(w.sent).toEqual([]);
      expect(button.getAttribute("aria-pressed")).toBe("false");
      expect(screen.getByRole("note").textContent).toBe("Stopped: you let go elsewhere. Hold to talk again.");
    });
  }

  test("the button going away (another bot's tab)", async () => {
    const src = stoppable();
    const w = world();
    await act(() => settle(6));
    await held();
    await act(async () => { cleanup(); await settle(10); });
    expect(src.stopped()).toBe(true);
    expect(w.done).toEqual(["device/microphone"]);
    expect(w.sent).toEqual([]);
  });

  test("a release after the hold was dropped sends nothing either", async () => {
    stoppable();
    const w = world();
    await act(() => settle(6));
    const button = await held();
    await act(async () => { window.dispatchEvent(new Event("blur")); await settle(6); });
    await act(async () => { fireEvent.pointerUp(button, { pointerId: 1, button: 0 }); await settle(10); });
    expect(w.sent).toEqual([]);
  });
});

describe("what a transcription sends: one plain line, cut at TALK_TEXT_MAX, never refused for its length", () => {
  test("control, line-break, zero-width and direction characters collapse to one space, as the SDK's plainLine does", () => {
    expect(spokenText("  hi\nthere\u0007\u200b you\u202e\tok  ")).toBe("hi there you ok");
    expect(spokenText("x".repeat(5000))).toHaveLength(TALK_TEXT_MAX);
    // Never half a surrogate pair at the cut.
    expect(spokenText("a".repeat(TALK_TEXT_MAX - 1) + "\u{1F600}")).toBe("a".repeat(TALK_TEXT_MAX - 1));
  });

  test("a long, unclean transcription is sent cut and plain", async () => {
    twoChunks();
    const w = world({ heard: { text: "one\ntwo\u0000 " + "z".repeat(4000) } });
    await act(() => settle(6));
    const button = screen.getByRole("button", { name: "Hold to talk" });
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 1, button: 0 }); await settle(6); });
    await act(async () => { fireEvent.pointerUp(button, { pointerId: 1, button: 0 }); await settle(10); });
    expect(w.sent).toHaveLength(1);
    const text = (w.sent[0]!.message as { text: string }).text;
    expect(text).toHaveLength(TALK_TEXT_MAX);
    expect(text.startsWith("one two " + "z")).toBe(true);
  });
});

describe("the microphone never outlives the recording", () => {
  /** Waits for what the test means (bounded, so a failure can't hang), not for a guessed time: a loaded runner takes far
   *  longer than a laptop over a few event-loop turns, and a backstop timer set tight (15 ms) fired before the test looked. */
  async function until(what: string, ok: () => boolean, ms = 5_000): Promise<void> {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`${what}: not within ${ms} ms`);
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }
  }

  function stoppable(): { stopped: () => boolean } {
    let stopped = false;
    setTalkSource(async (sink) => {
      // A piece once the source is open, as a microphone gives them.
      setTimeout(() => sink.chunk(new Uint8Array(3200)), 1);
      return { stop: () => { stopped = true; } };
    });
    return { stopped: () => stopped };
  }

  test("a piece the stream refuses (the host half cut it) closes the source at once, while the user still holds", async () => {
    const src = stoppable();
    const w = world({ writeFails: true });
    await act(() => settle(6));
    const button = screen.getByRole("button", { name: "Hold to talk" });
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 1, button: 0 }); await settle(6); });
    await until("the source closed after the refused piece", src.stopped);
    await act(() => settle(6));
    expect(src.stopped()).toBe(true);
    expect(w.done).toEqual(["device/microphone"]);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("note").textContent).toBe("The recording stopped. Hold to talk again.");
    // The release that follows sends nothing.
    await act(async () => { fireEvent.pointerUp(button, { pointerId: 1, button: 0 }); await settle(10); });
    expect(w.calls.some((c) => c.name === "heard")).toBe(false);
    expect(w.sent).toEqual([]);
  });

  test("at the host half's limit (and a little past it) the source closes even with no refused piece", async () => {
    // Long enough that the hold is still held when the test looks (a runner can stall well past 15 ms between turns), and
    // the close is waited for, not guessed at.
    setTalkLimit(1_000);
    const src = stoppable();
    const w = world();
    await act(() => settle(6));
    const button = screen.getByRole("button", { name: "Hold to talk" });
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 1, button: 0 }); await settle(6); });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    await until("the backstop closed the source", src.stopped);
    await act(() => settle(6));
    expect(src.stopped()).toBe(true);
    expect(w.done).toEqual(["device/microphone"]);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("note").textContent).toBe("That was longer than a minute; hold to talk for less.");
    await act(async () => { fireEvent.pointerUp(button, { pointerId: 1, button: 0 }); await settle(10); });
    expect(w.sent).toEqual([]);
  });

  test("a release before the limit clears it: nothing is dropped afterwards", async () => {
    // The release must come before the limit and the wait after it, whatever the runner's speed: the limit is long against
    // the two turns before the release, and the wait is longer than the limit.
    setTalkLimit(500);
    twoChunks();
    const w = world();
    await act(() => settle(6));
    const button = screen.getByRole("button", { name: "Hold to talk" });
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 1, button: 0 }); await settle(6); });
    await act(async () => { fireEvent.pointerUp(button, { pointerId: 1, button: 0 }); await settle(10); });
    await act(async () => { await new Promise((r) => setTimeout(r, 650)); await settle(4); });
    expect(w.sent).toHaveLength(1);
    expect(screen.queryByRole("note")).toBeNull();
  });
});

describe("in a coding session the same button dictates on a click and talks while held", () => {
  /** A source that says one second loud when told to, until stopped. */
  function speaker() {
    let say: ((pcm: Uint8Array) => void) | undefined, stops = 0;
    setTalkSource(async (sink) => { say = (pcm) => sink.chunk(pcm); return { stop: () => { stops++; } }; });
    const loud = new Int16Array(16_000).map((_, i) => Math.round(Math.sin(i / 5) * 8_000)), quiet = new Int16Array(16_000);
    return { word: () => { say!(new Uint8Array(loud.buffer)); say!(new Uint8Array(quiet.buffer)); }, half: () => say!(new Uint8Array(loud.buffer)), stops: () => stops };
  }
  const button = () => document.querySelector<HTMLButtonElement>(".cl-voice-talk__button")!;
  const state = () => { const el = document.querySelector<HTMLElement>(".cl-voice-talk")!; return [el.dataset.voiceTalk, el.dataset.voiceMode]; };
  const click = () => act(async () => { fireEvent.pointerDown(button(), { pointerId: 1, button: 0 }); fireEvent.pointerUp(button(), { pointerId: 1, button: 0 }); await settle(6); });

  test("a click: the words of each phrase go into the box as he speaks; a second click stops it; nothing is sent", async () => {
    const mic = speaker();
    const w = world({ code: "session" });
    await act(() => settle(6));
    expect(w.calls.find((c) => c.name === "listens")?.args).toEqual({ bot: "claude", session: "s_1" });
    expect(button().title).toBe("Click to dictate, hold to talk");
    await click();
    expect(state()).toEqual(["listening", "dictate"]);
    expect(button().title).toBe("Stop dictating");
    await act(async () => { mic.word(); await settle(10); });
    expect(w.box).toEqual(["", "hello from the clip"]);
    // The first is open as long as he dictates (no voice speaks meanwhile), the second was the phrase.
    expect(w.streams.map((s) => [s.meta.dictating, s.meta.session, s.closed])).toEqual([[true, undefined, false], [undefined, "s_1", true]]);
    expect(state()[0]).toBe("listening");
    await act(async () => { mic.half(); await settle(4); });
    await click();
    await act(() => settle(10));
    expect(w.box).toEqual(["", "hello from the clip", "hello from the clip"]);
    expect(state()).toEqual(["idle", undefined]);
    expect(mic.stops()).toBe(1);
    expect(w.streams[0]!.closed).toBe(true);
    expect(w.sent).toEqual([]);
  });

  test("the window goes to another session: a dictation ends, and its last words go into the box it began in; a hold is dropped, and said to nobody", async () => {
    const mic = speaker();
    const w = world({ code: "session" });
    await act(() => settle(6));
    await click();
    await act(async () => { mic.half(); await settle(4); });
    await act(async () => { w.goTo("s_2"); await settle(12); });
    expect([w.box, w.other]).toEqual([["", "hello from the clip"], []]);
    expect(state()).toEqual(["idle", undefined]);
    await act(async () => { fireEvent.pointerDown(button(), { pointerId: 1, button: 0 }); await new Promise((r) => setTimeout(r, HOLD_MS + 30)); await settle(6); });
    await act(async () => { mic.half(); w.goTo("s_3"); await settle(4); });
    await act(async () => { fireEvent.pointerUp(button(), { pointerId: 1, button: 0 }); await settle(12); });
    expect([w.sent, w.other, state()]).toEqual([[], [], ["idle", undefined]]);
  });

  test("Escape stops it, and reaches nothing else: the session's own work goes on", async () => {
    speaker();
    world({ code: "session" });
    await act(() => settle(6));
    let reached = 0;
    const seen = (e: KeyboardEvent) => { if (e.key === "Escape") reached++; };
    document.addEventListener("keydown", seen);
    await click();
    await act(async () => { fireEvent.keyDown(screen.getByLabelText("box 0"), { key: "Escape" }); await settle(6); });
    expect(state()).toEqual(["idle", undefined]);
    expect(reached).toBe(0);
    fireEvent.keyDown(screen.getByLabelText("box 0"), { key: "Escape" });
    expect(reached).toBe(1);
    document.removeEventListener("keydown", seen);
  });

  test("held: it talks to the session; letting go sends the words once, told as spoken, and nothing goes into the box", async () => {
    const mic = speaker();
    const w = world({ code: "session" });
    await act(() => settle(6));
    await act(async () => { fireEvent.pointerDown(button(), { pointerId: 1, button: 0 }); await new Promise((r) => setTimeout(r, HOLD_MS + 30)); await settle(6); });
    expect(state()).toEqual(["listening", "talk"]);
    await act(async () => { mic.half(); fireEvent.pointerUp(button(), { pointerId: 1, button: 0 }); await settle(12); });
    expect(w.sent).toEqual([{ to: { session: "s_1" }, message: { text: "hello from the clip" } }]);
    expect(w.calls.find((c) => c.name === "talked")?.args).toEqual({ session: "s_1" });
    expect(w.box).toEqual([]);
  });

  test("what takes long to write down is waited for; come too late to be sent by itself, the words stand in the box", async () => {
    const mic = speaker();
    const w = world({ code: "session", first: [{ waiting: true }, { waiting: true }], sendRefused: true });
    await act(() => settle(6));
    await act(async () => { fireEvent.pointerDown(button(), { pointerId: 1, button: 0 }); await new Promise((r) => setTimeout(r, HOLD_MS + 30)); await settle(6); });
    await act(async () => { mic.half(); fireEvent.pointerUp(button(), { pointerId: 1, button: 0 }); await settle(16); });
    expect(w.calls.filter((c) => c.name === "heard")).toHaveLength(3);
    expect(w.sent).toEqual([]);
    expect(w.box).toEqual(["hello from the clip"]);
    expect(screen.getByRole("note").textContent).toBe("That took too long to send by itself. Your words are in the box.");
  });

  test("while the session's answer is said aloud a click stops the voice, and holding it talks over it", async () => {
    speaker();
    const w = world({ code: "session" });
    await act(() => settle(6));
    const microphone = button().innerHTML;
    await act(async () => { w.sounds("alpha", "s_1"); await settle(2); });
    expect(button().innerHTML).not.toBe(microphone);
    expect([state(), button().title]).toEqual([["speaking", undefined], "Stop speaking"]);
    await click();
    expect(w.calls.at(-1)).toEqual({ name: "stop", args: { bot: "s_1" } });
    expect(w.turns).toEqual([]);
    await act(async () => { fireEvent.pointerDown(button(), { pointerId: 1, button: 0 }); await new Promise((r) => setTimeout(r, HOLD_MS + 30)); await settle(6); });
    expect(state()).toEqual(["listening", "talk"]);
    await act(async () => { fireEvent.pointerUp(button(), { pointerId: 1, button: 0 }); w.sounds("alpha"); await settle(12); });
    expect([state(), button().title]).toEqual([["idle", undefined], "Click to dictate, hold to talk"]);
    expect(button().innerHTML).toBe(microphone);
  });

  test("in the new session page there is nobody to talk to yet: a click dictates, a hold dictates while it lasts", async () => {
    const mic = speaker();
    const w = world({ code: "page" });
    await act(() => settle(6));
    expect(w.calls[0]).toEqual({ name: "listens", args: {} });
    expect(button().title).toBe("Dictate");
    await act(async () => { fireEvent.pointerDown(button(), { pointerId: 1, button: 0 }); await new Promise((r) => setTimeout(r, HOLD_MS + 30)); await settle(6); });
    expect(state()).toEqual(["listening", "dictate"]);
    await act(async () => { mic.half(); fireEvent.pointerUp(button(), { pointerId: 1, button: 0 }); await settle(12); });
    expect(w.box).toEqual(["", "hello from the clip"]);
    expect(state()).toEqual(["idle", undefined]);
    // The talk key has nobody to talk to there either.
    await act(async () => { w.key("down"); await settle(6); });
    expect(state()).toEqual(["idle", undefined]);
    expect(w.sent).toEqual([]);
  });

  test("nobody can write it down any more while he dictates or holds: the microphone closes, and what was said still comes", async () => {
    let can: boolean | { why: string } = true;
    const mic = speaker();
    const w = world({ code: "session", listens: async () => can });
    await act(() => settle(6));
    await click();
    await act(async () => { mic.word(); await settle(4); });
    expect(mic.stops()).toBe(0);
    can = { why: "Add your key." };
    await act(async () => { w.settingsChanged(); await settle(12); });
    expect(mic.stops()).toBe(1);
    expect(w.done).toEqual(["device/microphone"]);
    expect(w.box.filter((x) => x !== "")).toEqual(["hello from the clip"]);
    expect(screen.getByRole("button", { name: "Dictate (off)" })).toBeDefined();
    can = true;
    await act(async () => { w.settingsChanged(); await settle(6); });
    const button = screen.getByRole("button", { name: "Click to dictate, hold to talk" });
    await act(async () => { fireEvent.pointerDown(button, { pointerId: 1, button: 0 }); await new Promise((r) => setTimeout(r, HOLD_MS + 40)); });
    expect(w.turns.length).toBe(2);
    can = false;
    await act(async () => { w.settingsChanged(); await settle(8); });
    expect([mic.stops(), w.done.length, w.sent]).toEqual([2, 2, []]);
  });

  test("something else has the microphone (a talk): it says so soon, in place of listening to nobody, and takes no turn that comes later", async () => {
    let grant!: () => void;
    const mic = speaker();
    const w = world({ code: "session", busy: (g) => { grant = g; } });
    await act(() => settle(6));
    for (const how of ["click", "hold"]) {
      if (how === "click") await click();
      else await act(async () => { fireEvent.pointerDown(button(), { pointerId: 1, button: 0 }); await new Promise((r) => setTimeout(r, HOLD_MS + 30)); fireEvent.pointerUp(button(), { pointerId: 1, button: 0 }); });
      expect(state()[0]).toBe("listening");
      await act(async () => { await new Promise((r) => setTimeout(r, TAKE_MS + 100)); });
      expect([how, state()[0], screen.getByRole("note").textContent]).toEqual([how, "idle", how === "click" ? "The microphone didn't open." : "That didn't go. Hold to talk to try again."]);
      const done = w.done.length;
      await act(async () => { grant(); await settle(6); });
      expect(w.done.length).toBe(done + 1);
      expect([state()[0], mic.stops(), w.sent]).toEqual(["idle", 0, []]);
    }
  }, 15_000);

  test("an answer that can't be said aloud: why stands beside the microphone, in that session alone, until the next press", async () => {
    speaker();
    const w = world({ code: "session" });
    await act(() => settle(6));
    await act(async () => { w.unsaid("s_2", "Another's."); await settle(2); });
    expect(screen.queryByRole("note")).toBeNull();
    await act(async () => { w.unsaid("s_1", "Its voice couldn't speak this reply: Fish Audio didn't take your key."); await settle(2); });
    expect(screen.getByRole("note").textContent).toBe("Its voice couldn't speak this reply: Fish Audio didn't take your key.");
    await click();
    expect(screen.queryByRole("note")).toBeNull();
  });
});
