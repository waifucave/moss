// The composer's everyday behaviour, the same in this window as in MOSS Code's: a draft kept per bot (never another
// bot's words), Enter sends and Alt+Enter starts a new line, Escape stops a running turn, files pasted into the box
// attach like dropped ones, and the microphone stands where Send stands while there is nothing to send.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BotRow, MossBridge } from "../src/shared/view";

GlobalRegistrator.register();
const noop = new Proxy({}, { get: () => () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
// In a full-suite run every file's module loads before any test runs, and an earlier file's afterAll may already
// have unregistered this file's document: register again just before these tests, and stub the canvas on the new one.
beforeAll(() => {
  try {
    GlobalRegistrator.register();
  } catch {
    // Already registered (this file's own top-level registration still stands): the document above is the one to use.
  }
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
});
afterAll(async () => { await GlobalRegistrator.unregister(); });

// Queries go through each render's own container, never `screen`: in a full-suite run the document is replaced
// between files, and `screen` stays bound to the document it was created under.
const { act, render, cleanup, fireEvent, within } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { Conversation } = await import("../src/window/conversation/Conversation");

afterEach(() => cleanup());

const settle = () => act(async () => { await new Promise((res) => setTimeout(res, 30)); });

interface FakeBridge {
  bridge: MossBridge;
  drafts: Map<string, string>;
  sent: { bot: string; text: string; images?: readonly string[]; files?: readonly string[] }[];
  stopped: string[];
  dropped: File[][];
  talked: string[];
}

function fakeBridge(): FakeBridge {
  const talked: string[] = [];
  const drafts = new Map<string, string>();
  const sent: FakeBridge["sent"] = [];
  const stopped: string[] = [];
  const dropped: File[][] = [];
  const bridge = {
    conversation: async (bot: string) => ({ bot, hasMore: false, messages: [] }),
    onMessage: () => () => undefined,
    markRead: () => undefined,
    cardFrame: async () => undefined,
    onCardHeight: () => () => undefined,
    onCardSaid: () => () => undefined,
    openLink: async () => true,
    menuDraft: async (bot: string) => drafts.get(bot) ?? "",
    menuAction: (a: { bot: string; draft: string } | { select: string } | { height: number; reduced: boolean } | { open: "settings" | "conversation" } | { dismiss: true }) => {
      if ("bot" in a && "draft" in a) {
        if (a.draft) drafts.set(a.bot, a.draft);
        else drafts.delete(a.bot);
      }
    },
    send: async (bot: string, text: string, images?: readonly string[], files?: readonly string[]) => {
      sent.push({ bot, text, ...(images !== undefined ? { images } : {}), ...(files !== undefined ? { files } : {}) });
      return { ok: true as const };
    },
    stop: async (bot: string) => { stopped.push(bot); return { ok: true as const }; },
    pickAttachments: async () => [],
    dropAttachments: async (files: readonly File[]) => {
      dropped.push([...files]);
      return files.map((f) => ({ id: `att-${f.name}`, name: f.name, kind: "file" as const }));
    },
    releaseAttachments: () => undefined,
    talk: (phase: string, bot: string) => { talked.push(`${phase} ${bot}`); },
    openMicrophoneSettings: async () => { talked.push("settings"); return true; },
  } as unknown as MossBridge;
  (window as unknown as { moss: MossBridge }).moss = bridge;
  return { bridge, drafts, sent, stopped, dropped, talked };
}

const botA: BotRow = { id: "kite", name: "Kite", mood: "idle", unread: false };
const botB: BotRow = { id: "juniper", name: "Juniper", mood: "idle", unread: false };

function view(bot: BotRow) {
  return h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} });
}

describe("the MOSS composer", () => {
  test("a draft is kept per bot, restored after a reload, and never carried to another bot", async () => {
    const fake = fakeBridge();
    const r = render(view(botA));
    await settle();
    const boxA = within(r.container).getByRole("textbox", { name: "Message Kite" }) as HTMLTextAreaElement;
    fireEvent.change(boxA, { target: { value: "half a thought for Kite" } });
    await settle();
    expect(fake.drafts.get("kite")).toBe("half a thought for Kite");
    r.rerender(view(botB));
    await settle();
    const boxB = within(r.container).getByRole("textbox", { name: "Message Juniper" }) as HTMLTextAreaElement;
    expect(boxB.value).toBe("");
    // The document going away (a reload runs no cleanup) keeps main's per-bot drafts.
    r.unmount();
    const again = render(view(botA));
    await settle();
    expect((within(again.container).getByRole("textbox", { name: "Message Kite" }) as HTMLTextAreaElement).value).toBe("half a thought for Kite");
  });

  test("the held microphone names the bot whose conversation it stands in, and why a hold came to nothing shows at that bot's box alone", async () => {
    const fake = fakeBridge();
    const said = { ready: true as const, said: { bot: "kite", why: "Nothing was heard.", n: 1 } };
    const r = render(h(Conversation, { bot: botA, cards: [], panelOpen: false, onPanel: () => {}, talk: said }));
    await settle();
    const mic = within(r.container).getByRole("button", { name: "Hold to talk" });
    fireEvent.pointerDown(mic);
    fireEvent.pointerUp(mic);
    expect(fake.talked).toEqual(["down kite", "up kite"]);
    expect(within(r.container).getByRole("status").textContent).toBe("Nothing was heard.");
    // The system lets MOSS have no microphone: its own page of that is one press away.
    r.rerender(h(Conversation, { bot: botA, cards: [], panelOpen: false, onPanel: () => {}, talk: { ready: true as const, said: { bot: "kite", why: "MOSS may not use the microphone.", settings: "microphone" as const, n: 2 } } }));
    fireEvent.click(within(within(r.container).getByRole("status")).getByRole("button"));
    expect(fake.talked.at(-1)).toBe("settings");
    // Nobody writes it down: MOSS's own Voice page is.
    let opened = 0;
    r.rerender(h(Conversation, { bot: botA, cards: [], panelOpen: false, onPanel: () => {}, onVoiceSettings: () => { opened++; }, talk: { ready: true as const, said: { bot: "kite", why: "Pick who writes down what you say.", settings: "voice" as const, n: 3 } } }));
    fireEvent.click(within(within(r.container).getByRole("status")).getByRole("button", { name: "Open Settings" }));
    expect(opened).toBe(1);
    // With no voice plugin on it stands dimmed: a press says why and holds nothing.
    const before = fake.talked.length;
    r.rerender(h(Conversation, { bot: botA, cards: [], panelOpen: false, onPanel: () => {}, talk: { ready: false as const, why: "No voice plugin is on." } }));
    const dim = within(r.container).getByRole("button", { name: "Hold to talk" });
    fireEvent.pointerDown(dim);
    fireEvent.pointerUp(dim);
    fireEvent.click(dim);
    expect(within(r.container).getByRole("status").textContent).toBe("No voice plugin is on.");
    expect(fake.talked.length).toBe(before);
    r.rerender(h(Conversation, { bot: botB, cards: [], panelOpen: false, onPanel: () => {}, talk: said }));
    await settle();
    expect(within(r.container).queryByRole("status")).toBeNull();
  });

  test("a held microphone is let go by the release, not by the pointer no longer being over it (the button moves when a reply ends)", async () => {
    const fake = fakeBridge();
    const r = render(h(Conversation, { bot: botA, cards: [], panelOpen: false, onPanel: () => {}, talk: { ready: true as const } }));
    await settle();
    const mic = within(r.container).getByRole("button", { name: "Hold to talk" });
    fireEvent.pointerDown(mic, { pointerId: 1 });
    fireEvent.pointerLeave(mic, { pointerId: 1 });
    expect(fake.talked).toEqual(["down kite"]);
    fireEvent.pointerUp(mic, { pointerId: 1 });
    expect(fake.talked).toEqual(["down kite", "up kite"]);
    // The system taking the pointer away ends it too, and so does a release that lands somewhere else (the button gone from under it).
    fireEvent.pointerDown(mic, { pointerId: 2 });
    fireEvent.pointerCancel(mic, { pointerId: 2 });
    expect(fake.talked.slice(2)).toEqual(["down kite", "up kite"]);
    fireEvent.pointerDown(mic, { pointerId: 3 });
    fireEvent.pointerUp(document.body, { pointerId: 3 });
    fireEvent.pointerUp(document.body, { pointerId: 3 });
    expect(fake.talked.slice(4)).toEqual(["down kite", "up kite"]);
  });

  test("an answer that ends under a touched microphone keeps Stop's room empty until the pointer has left, so the microphone stays put", async () => {
    fakeBridge();
    const box = (mood: "working" | "idle") => h(Conversation, { bot: { ...botA, mood }, cards: [], panelOpen: false, onPanel: () => {}, talk: { ready: true as const } });
    const r = render(box("working"));
    await settle();
    const mic = () => within(r.container).getByRole("button", { name: "Hold to talk" });
    const stop = () => r.container.querySelector("[data-stop]") !== null, room = () => r.container.querySelector("[data-stop-room]") !== null;
    expect([stop(), room()]).toEqual([true, false]);
    r.rerender(box("idle"));
    expect([stop(), room()]).toEqual([false, false]);
    r.rerender(box("working"));
    fireEvent.pointerEnter(mic());
    r.rerender(box("idle"));
    expect([stop(), room()]).toEqual([false, true]);
    fireEvent.pointerLeave(mic());
    expect(room()).toBe(false);
    // Held, the pointer gone from over it: the room stays until the release.
    r.rerender(box("working"));
    fireEvent.pointerDown(mic(), { pointerId: 9 });
    r.rerender(box("idle"));
    expect(room()).toBe(true);
    fireEvent.pointerUp(mic(), { pointerId: 9 });
    expect(room()).toBe(false);
  });

  test("unsent speech waits for its own bot's draft when switching conversations", async () => {
    const fake = fakeBridge();
    fake.drafts.set("juniper", "Already written.");
    const r = render(view(botA));
    await settle();
    const field = () => r.container.querySelector("textarea")!;
    fireEvent.change(field(), { target: { value: "Only for Kite." } });
    const talk = { ready: true as const, said: { bot: "juniper", why: "Not sent.", words: "Also spoken.", n: 1 } };
    const juniper = () => h(Conversation, { bot: botB, cards: [], panelOpen: false, onPanel: () => {}, talk });
    r.rerender(juniper());
    await settle();
    expect(field().value).toBe("Already written. Also spoken.");
    expect(fake.drafts.get("juniper")).toBe(field().value);
    r.rerender(view(botA));
    await settle();
    expect(field().value).toBe("Only for Kite.");
    r.rerender(juniper());
    await settle();
    expect(field().value).toBe("Already written. Also spoken.");
  });

  test("words that were said and not sent stand in the box, once, after what is there", async () => {
    fakeBridge();
    const said = (n: number) => ({ ready: true as const, said: { bot: "kite", why: "The engine didn't take the message. Your words are in the box.", words: "Book the table.", n } });
    const at = (n: number) => h(Conversation, { bot: botA, cards: [], panelOpen: false, onPanel: () => {}, talk: said(n) });
    const r = render(at(1));
    await settle();
    const box = () => within(r.container).getByRole("textbox", { name: "Message Kite" }) as HTMLTextAreaElement;
    expect(box().value).toBe("Book the table.");
    r.rerender(at(1));
    await settle();
    expect(box().value).toBe("Book the table.");
    r.rerender(at(2));
    await settle();
    expect(box().value).toBe("Book the table. Book the table.");
  });

  test("sending an oversized paste leaves all the words in the box until shortened", async () => {
    const fake = fakeBridge();
    const r = render(view(botA));
    await settle();
    const field = r.container.querySelector("textarea")!;
    const atLimit = "a".repeat(100_000), longer = atLimit + " ending";
    fireEvent.change(field, { target: { value: longer } });
    await act(async () => { fireEvent.keyDown(field, { key: "Enter" }); });
    expect(fake.sent.length).toBe(0);
    expect(field.value === longer).toBe(true);
    expect(r.container.querySelector(".composer [role=status]")?.textContent).toContain("100,000");
    fireEvent.change(field, { target: { value: atLimit } });
    await act(async () => { fireEvent.keyDown(field, { key: "Enter" }); });
    expect(fake.sent[0]?.text === atLimit).toBe(true);
    expect(field.value).toBe("");
  });

  test("Enter sends; Alt+Enter starts a new line instead", async () => {
    const fake = fakeBridge();
    const r = render(view(botA));
    await settle();
    const box = within(r.container).getByRole("textbox", { name: "Message Kite" });
    fireEvent.change(box, { target: { value: "line one" } });
    fireEvent.keyDown(box, { key: "Enter", altKey: true });
    await settle();
    expect(fake.sent).toEqual([]);
    fireEvent.keyDown(box, { key: "Enter" });
    await settle();
    expect(fake.sent).toEqual([{ bot: "kite", text: "line one", images: [], files: [] }]);
    expect(fake.drafts.has("kite")).toBe(false);
  });

  test("Escape stops a running turn and does nothing when no turn runs", async () => {
    const fake = fakeBridge();
    const running: BotRow = { ...botA, mood: "thinking" };
    const r = render(view(running));
    await settle();
    fireEvent.keyDown(within(r.container).getByRole("textbox", { name: "Message Kite" }), { key: "Escape" });
    await settle();
    expect(fake.stopped).toEqual(["kite"]);
    r.unmount();
    const idle = render(view(botA));
    await settle();
    fireEvent.keyDown(within(idle.container).getByRole("textbox", { name: "Message Kite" }), { key: "Escape" });
    await settle();
    expect(fake.stopped).toEqual(["kite"]);
  });

  test("files pasted into the box attach like dropped ones; pasted text alone attaches nothing", async () => {
    const fake = fakeBridge();
    const r = render(view(botA));
    await settle();
    const box = within(r.container).getByRole("textbox", { name: "Message Kite" });
    fireEvent.paste(box, { clipboardData: { files: [], types: ["text/plain"], getData: () => "words" } });
    await settle();
    expect(fake.dropped).toEqual([]);
    const file = new File(["notes"], "notes.txt");
    fireEvent.paste(box, { clipboardData: { files: [file], types: ["Files"], getData: () => "" } });
    await act(async () => { await new Promise((res) => setTimeout(res, 30)); });
    expect(fake.dropped).toEqual([[file]]);
    expect(within(r.container).getByRole("button", { name: "Remove notes.txt" })).toBeTruthy();
  });

  test("a screenshot pasted during a turn can be sent, and a refused picture stays with the reason", async () => {
    const fake = fakeBridge();
    const r = render(view({ ...botA, mood: "thinking" }));
    await settle();
    const q = within(r.container);
    const box = q.getByRole("textbox", { name: "Message Kite" });
    const file = new File(["png"], "screenshot.png", { type: "image/png" });
    fake.bridge.dropAttachments = async () => [{ id: "shot", name: file.name, kind: "image" }];
    await act(async () => { fireEvent.paste(box, { clipboardData: { files: [file] } }); });
    const send = fake.bridge.send;
    fake.bridge.send = async () => ({ ok: false, why: "This model can't read pictures." });
    await act(async () => { fireEvent.click(q.getByRole("button", { name: "Send" })); });
    const composer = within(r.container.querySelector<HTMLElement>("[data-composer]")!);
    expect(composer.getByRole("status").textContent).toBe("This model can't read pictures.");
    expect(q.getByRole("button", { name: "Remove screenshot.png" })).toBeTruthy();
    fake.bridge.send = send;
    await act(async () => { fireEvent.click(q.getByRole("button", { name: "Send" })); });
    expect(fake.sent).toEqual([{ bot: "kite", text: "", images: ["shot"], files: [] }]);
    expect(composer.queryByRole("status")).toBeNull();
  });

  test("an empty or failed paste says so in the box", async () => {
    const { bridge } = fakeBridge();
    const r = render(view(botA));
    await settle();
    const q = within(r.container);
    const box = q.getByRole("textbox", { name: "Message Kite" });
    fireEvent.paste(box, { clipboardData: { files: [], types: ["image/png"] } });
    expect(q.getByRole("status").textContent).toContain("couldn't read");
    for (const drop of [async () => [], async () => { throw new Error("unavailable"); }, async () => ({ why: "MOSS couldn't read this paste." })]) {
      bridge.dropAttachments = drop;
      await act(async () => { fireEvent.paste(box, { clipboardData: { files: [new File(["x"], "image.png")] } }); });
      expect(q.getByRole("status").textContent).toContain("MOSS couldn't");
    }
  });

  test("the microphone stands where Send stands while there is nothing to send", async () => {
    fakeBridge();
    const r = render(view(botA));
    await settle();
    const q = within(r.container);
    expect(q.getByRole("button", { name: "Hold to talk" })).toBeTruthy();
    expect(q.queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.change(q.getByRole("textbox", { name: "Message Kite" }), { target: { value: "hi" } });
    await settle();
    expect(q.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(q.queryByRole("button", { name: "Hold to talk" })).toBeNull();
  });

  test("the field grows to the same bound as MOSS Code's, and the box keeps the same width cap", () => {
    const css = readFileSync(join(import.meta.dir, "..", "src", "window", "window.css"), "utf8");
    expect(css).toContain("max-height: 240px");
    expect(css).toContain("calc(var(--cl-input-width, 768px) + 36px)");
  });
});
