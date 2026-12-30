// The window goes from one session to another in the same box: nothing in it is the last session's, and nothing the person wrote is lost.
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { emitLayerMessage, fakeApi, fakeApprovals, fakeCore, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { ComposerEntry } from "../client/entry";
import { forgetUnsent } from "../client/unsent";

afterEach(() => { cleanup(); forgetUnsent(); sessionStorage.clear(); });

const settle = () => new Promise((done) => setTimeout(done, 5));
const tick = async (fn: () => void = () => undefined) => { await act(async () => { fn(); await settle(); }); };
const at = (id: string, more: object) => ({ id, kind: "coding", status: "idle", title: id, computer: "Studio", startedBy: { kind: "user" }, createdAt: 1, startedAt: 1, updatedAt: 1, ...more }) as unknown as SessionView;
const A = at("code-a", { backend: "codex", model: "openai/gpt-6", effort: "high", level: "automatic", root: "home/Studio/alpha", branch: "fix-alpha" });
const B = at("code-b", { backend: "moss-code", model: "anthropic/opus", effort: "low", level: "ask", root: "home/Studio/beta", branch: "main" });
const OWN: Record<string, { models: unknown[]; options: unknown[]; waiting: string; plugin: string; tokens: number }> = {
  "code-a": { models: [{ id: "openai/gpt-6", name: "GPT-6", providerName: "OpenAI", efforts: ["low", "high"] }], options: [{ id: "speed", name: "Speed", current: "fast", values: [{ value: "fast", name: "Alpha fast" }, { value: "slow", name: "Alpha slow" }] }], waiting: "alpha waits", plugin: "Alpha tracker", tokens: 100_000 },
  "code-b": { models: [{ id: "anthropic/opus", name: "Opus", providerName: "Anthropic", efforts: ["low", "high"] }], options: [], waiting: "beta waits", plugin: "Beta tracker", tokens: 20_000 },
};
const STUDIO = { name: "Studio", kind: "desktop", os: "macos", state: "online", link: "self", level: "ask-risky", device: "d1" };

/** The box on A; `goTo` takes the window to another session; until `answer`, none of B's reads come back. */
async function box(o: { refuse?: () => string | undefined; sending?: Promise<void>; b?: SessionView; kept?: Parameters<typeof runtimeWith>[0]["kept"] } = {}) {
  const second = o.b ?? B;
  let answer!: () => void;
  const busy = new Promise<void>((done) => { answer = done; });
  const own = async <T,>(id: string, v: T): Promise<T> => { if (id === "code-b") await busy; return v; };
  let now = "code-a";
  let insert: (words: string) => void = () => undefined;
  const did: unknown[][] = [];
  const core = fakeCore({
    "session.offers": (p: { id: string }) => own(p.id, { joins: true, compacts: true, commands: [], folders: [], waiting: [{ seq: 1, text: OWN[p.id]!.waiting, images: 0, files: 0 }] }),
    "session.context": (p: { id: string }) => own(p.id, { used: OWN[p.id]!.tokens / 200_000, tokens: OWN[p.id]!.tokens, window: 200_000, measured: true, at: 1 }),
    "session.connectors": (p: { id: string }) => own(p.id, { total: 1, needSignIn: 0, items: [{ plugin: p.id, name: OWN[p.id]!.plugin, needSignIn: false }] }),
    "session.changes": (p: { id: string }) => own(p.id, { label: "x", repository: `acme/${p.id}` }),
    "session.points": (p: { id: string }) => own(p.id, { git: true, points: [{ id: "p1", at: 1, text: p.id }] }),
    "session.nextMessages": () => ({ messages: [] }), "agent.backends": () => ({ backends: [] }), "usage.plans": () => ({ readings: [] }),
    "session.setPlugin": (p: unknown) => { did.push(["setPlugin", p]); return { ok: true }; },
    "session.takeBack": (p: unknown) => { did.push(["takeBack", p]); return { ok: true }; },
  } as never);
  const act_ = (name: string) => async (...a: unknown[]) => { did.push([name, now, ...a]); };
  const host = {
    models: () => own(now, { models: OWN[now]!.models, options: OWN[now]!.options }),
    setModel: act_("setModel"), setLevel: act_("setLevel"), setOption: act_("setOption"), interrupt: act_("interrupt"), stop: act_("stop"),
  };
  const api = fakeApi({
    sessions: { list: async () => [A, second], get: (id: string) => own(id, id === "code-a" ? A : second), watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }) },
    computers: { list: async () => [STUDIO], watch: () => () => undefined },
  } as never);
  const sends: { to: unknown; message: unknown }[] = [];
  const runtime = runtimeWith({
    kept: o.kept,
    api: () => api, core: () => core, composerHost: () => host as never, approvals: fakeApprovals(), spot: (name) => (name === "composer.action" ? { shape: "keyed" } : undefined), entries: [{ pluginId: "any-voice", id: "talk", spot: "composer.action", key: "voice", component: "Talk", source: "installed", enabledAt: 1 }] as never,
    component: () => ({ props }: { props: { insert: (words: string) => void } }) => { insert = props.insert; return null; },
    userSend: () => async (to, message) => { await o.sending; const no = o.refuse?.(); if (no !== undefined) throw new Error(no); sends.push({ to, message }); },
  });
  const drawn = (id: string) => (
    <TestLayer runtime={runtime} spot="composer">
      <ComposerEntry props={{ bot: { id: "codex", name: "Codex" }, session: id, sessionKind: "coding", onOpenPlugins: () => undefined, onOpenPanel: () => undefined }} />
    </TestLayer>
  );
  const { rerender } = render(drawn("code-a"));
  await tick(); await tick();
  /** The window goes to a page with no message box. */
  const away = () => tick(() => { rerender(<TestLayer runtime={runtime} spot="composer">{null}</TestLayer>); });
  /** Its first drawing alone: nothing it reads has come back. */
  const draw = (id: string) => { now = id; act(() => { rerender(drawn(id)); }); };
  return { did, sends, away, draw, insert: () => insert, answer: () => tick(answer), goTo: (id: string) => tick(() => { now = id; rerender(drawn(id)); }) };
}
const text = () => document.querySelector(".cl-composer")!.parentElement!.textContent ?? "";
const field = () => document.querySelector<HTMLTextAreaElement>(".cl-composer textarea")!;
const type = (value: string) => tick(() => { fireEvent.change(field(), { target: { value } }); });
const paste = (name: string) => tick(() => { fireEvent.paste(field(), { clipboardData: { files: [new File(["notes"], name, { type: "text/plain" })], types: ["Files"], getData: () => "" } }); });
const files = () => [...document.querySelectorAll(".cl-composer__attachment")].map((e) => e.getAttribute("title"));

const button = (name: string | RegExp) => screen.queryByRole("button", { name });
const names = () => [...document.querySelectorAll("button")].map((x) => x.getAttribute("aria-label") ?? x.textContent).join(" | ");
const ALPHA = /alpha|GPT-6|high|Fully automatic|50%/i;

test("from the first drawing the box is the next session's: its folder, branch, model, effort and level as the list has them; the rest once it is read", async () => {
  const b = await box();
  expect(names()).toMatch(/Folder: alpha \| Branch: fix-alpha \| Model: GPT-6, high \| Speed: Alpha fast \| Approval level: Fully automatic/);
  await b.goTo("code-b");
  expect(names()).toContain("Folder: beta | Branch: main | Model: Opus, low | Approval level: Ask before every action");
  expect([ALPHA.test(names()), ALPHA.test(text())]).toEqual([false, false]);
  // The meter's room is kept.
  expect(document.querySelector(".cl-composer__meter-room")).not.toBeNull();
  await b.answer();
  expect(text()).toContain("beta waits");
  expect(button("Context: 10% used")).not.toBeNull();
  // And back: its own, as they were read before, at once.
  await b.goTo("code-a");
  expect(names()).toMatch(/Model: GPT-6, high \| Speed: Alpha fast \| Approval level: Fully automatic/);
  expect(text()).toContain("alpha waits");
});

test("a box that is drawn anew has the room of its row from its first drawing: it doesn't rise from under a press when its session is read", async () => {
  const b = await box();
  await b.away();
  b.draw("code-b");
  const row = document.querySelector(".cl-composer__under");
  expect([row !== null, button(/^Folder/)]).toEqual([true, null]);
  await tick();
  expect([document.querySelector(".cl-composer__under") === row, button("Folder: beta") !== null]).toEqual([true, true]);
});

test("a session on the same agent has that agent's models at once; the room of its options is kept, with nothing in it to press, until its own are read", async () => {
  const b = await box({ b: at("code-b", { backend: "codex", model: "openai/gpt-6", effort: "low", level: "ask", root: "home/Studio/beta" }) });
  await b.goTo("code-b");
  expect(button("Model: GPT-6, low")).not.toBeNull();
  const speed = document.querySelector<HTMLButtonElement>("[data-option=speed]")!;
  expect([speed.disabled, speed.dataset.later]).toEqual([true, "true"]);
  await b.answer();
  expect(document.querySelector("[data-option=speed]")).toBeNull();
});

test("a menu open on the last session is shut, and a press before the next one is read is the next one's, from its own values", async () => {
  const b = await box();
  fireEvent.click(button(/^Approval level/)!);
  expect(screen.queryByRole("menu")).not.toBeNull();
  await b.goTo("code-b");
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.click(button(/^Approval level/)!);
  const levels = screen.getAllByRole("menuitemradio");
  expect(levels.filter((l) => l.getAttribute("aria-checked") === "true").map((l) => l.textContent)).toEqual(["Ask before every action"]);
  await tick(() => { fireEvent.click(levels.find((l) => /Read only/.test(l.textContent ?? "")) ?? levels[0]!); });
  expect(b.did.map((d) => d.slice(0, 2))).toEqual([["setLevel", "code-b"]]);
});

test("the plugins in the + menu are the session's own", async () => {
  const listed = async () => {
    await tick(() => { fireEvent.click(button("Add")!); });
    const row = [...document.querySelectorAll<HTMLElement>("[role^=menuitem]")].find((x) => /Plugins/.test(x.textContent ?? ""))!;
    await tick(() => { fireEvent.mouseEnter(row); fireEvent.click(row); });
    return [/Alpha tracker/, /Beta tracker/].map((n) => n.test(document.body.textContent ?? ""));
  };
  await box();
  expect(await listed()).toEqual([true, false]);
  cleanup();
  const b = await box();
  await b.goTo("code-b");
  expect(await listed()).toEqual([false, false]);
  await b.answer();
  expect([/Alpha tracker/, /Beta tracker/].map((n) => n.test(document.body.textContent ?? ""))).toEqual([false, true]);
});

test("what is written and attached stays with its session, over another page too, and never goes with another one's message", async () => {
  const b = await box();
  await type("for alpha"); await paste("alpha.txt");
  await b.goTo("code-b");
  expect([field().value, files()]).toEqual(["", []]);
  await type("for beta");
  await tick(() => { fireEvent.click(button("Send")!); });
  expect(b.sends).toEqual([{ to: { session: "code-b" }, message: { text: "for beta" } }]);
  await b.goTo("code-a");
  expect([field().value, files()]).toEqual(["for alpha", ["alpha.txt"]]);
  cleanup();
  const again = await box();
  expect([field().value, files()]).toEqual(["for alpha", ["alpha.txt"]]);
  await tick(() => { fireEvent.click(button("Send")!); });
  expect(again.sends).toMatchObject([{ to: { session: "code-a" }, message: { text: "for alpha", files: [{ name: "alpha.txt" }] } }]);
  expect([field().value, files()]).toEqual(["", []]);
});

test("a second Return during a slow send delivers the words once and leaves the next draft intact", async () => {
  const sending = Promise.withResolvers<void>();
  const b = await box({ sending: sending.promise });
  await type("one message");
  await tick(() => { fireEvent.keyDown(field(), { key: "Enter" }); });
  await tick(() => { fireEvent.keyDown(field(), { key: "Enter" }); });
  await type("next draft");
  await tick(sending.resolve);
  expect(b.sends.map((s) => s.message)).toEqual([{ text: "one message" }]);
  expect(field().value).toBe("next draft");
});

test("a document replaced just after a switch hands each session its own last words", async () => {
  const b = await box();
  await type("for alpha");
  await b.goTo("code-b");
  await type("for beta");
  await b.goTo("code-a");
  // A replacement document takes the note left as the old field went away.
  const key = Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i))
    .find((k) => k?.startsWith("moss.kept.left:") && k.endsWith("composer.draft:code-b"))!;
  const note = JSON.parse(sessionStorage.getItem(key)!);
  cleanup();
  forgetUnsent();
  sessionStorage.setItem(key, JSON.stringify({ ...note, doc: "previous document" }));
  const replacement = await box();
  await replacement.goTo("code-b");
  expect(field().value).toBe("for beta");
});

test("a message still on its way as the window goes on: taken, it is gone from its own box alone; refused, its words and why are there on the way back", async () => {
  for (const no of [undefined, "no"]) {
    let go!: () => void;
    const b = await box({ sending: new Promise((done) => { go = done; }), refuse: () => no });
    await type("for alpha");
    await tick(() => { fireEvent.click(button("Send")!); });
    await b.goTo("code-b");
    await type("for beta");
    await tick(go);
    expect([field().value, screen.queryByRole("alert")]).toEqual(["for beta", null]);
    expect(button("Send")!.hasAttribute("disabled")).toBe(false);
    await b.goTo("code-a");
    expect(field().value).toBe(no === undefined ? "" : "for alpha");
    if (no !== undefined) expect(text()).toContain("Your message wasn't sent. It is still here.");
    cleanup(); forgetUnsent(); sessionStorage.clear();
  }
});

test("words said for a session stand in its box, also when they come once the window is at another", async () => {
  const b = await box();
  await type("so far");
  const said = b.insert();
  await b.goTo("code-b");
  await tick(() => said("and this"));
  expect(field().value).toBe("");
  await tick(() => b.insert()("for beta"));
  expect(field().value).toBe("for beta");
  await b.goTo("code-a");
  expect(field().value).toBe("so far and this");
});

/** The desktop returns the ordered opaque IDs of saved attachments, without their paths. */
function savedBoxes() {
  const boxes: Record<string, { words: string; files: number; fileIds?: readonly string[] }> = {};
  const kept = {
    here: () => ({ boxes }),
    keep: (what: { window: unknown } | { box: string; words: string; files: readonly string[] }) => {
      if ("box" in what) boxes[what.box] = { words: what.words, files: what.files.length, ...(what.files.length ? { fileIds: [...what.files] } : {}) };
    },
    file: () => "place",
    files: (id: string) => (boxes[id]?.fileIds ?? []).map((key) => ({ id: key, file: { name: key + ".txt", data: new Uint8Array([97]) } })),
  };
  return { boxes, kept };
}

test("a send in another window clears the matching open draft and cancels its pending save", async () => {
  const { kept, boxes } = savedBoxes();
  const b = await box({ kept });
  await type("Sent there");
  await tick(() => emitLayerMessage({ type: "draft-sent", session: "code-b", words: "Sent there", files: [] }));
  expect(field().value).toBe("Sent there");
  boxes["code-a"] = { words: "Other window's next draft", files: 0 };
  await tick(() => emitLayerMessage({ type: "draft-sent", session: "code-a", words: "Sent there", files: [] }));
  await tick(() => { globalThis.dispatchEvent(new Event("blur")); });
  expect([field().value, b.sends.length, boxes["code-a"]?.words]).toEqual(["", 0, "Other window's next draft"]);
  await type("Keep this");
  await tick(() => emitLayerMessage({ type: "draft-sent", session: "code-a", words: "Sent there", files: [] }));
  expect(field().value).toBe("Keep this");
});

test("only an accepted send tells the other window, with the original attachments", async () => {
  const { kept } = savedBoxes();
  let refuse: string | undefined = "no";
  const sent: unknown[] = [];
  await box({ kept: { ...kept, sent: (...args) => { sent.push(args); } }, refuse: () => refuse });
  await type("The notes");
  await paste("notes.txt");
  await tick(() => { fireEvent.click(button("Send")!); });
  expect(sent).toEqual([]);
  refuse = undefined;
  await tick(() => { fireEvent.click(button("Send")!); });
  expect(sent).toEqual([["code-a", "The notes", ["place"]]]);
});

test("a send that lands in the background clears its saved box too, without clearing the next draft", async () => {
  const { boxes, kept } = savedBoxes();
  const sending = Promise.withResolvers<void>();
  const b = await box({ kept, sending: sending.promise });
  await type("Already sent");
  await paste("sent.txt");
  await tick(() => { fireEvent.click(button("Send")!); });
  await b.goTo("code-b");
  expect(boxes["code-a"]).toEqual({ words: "Already sent", files: 1, fileIds: ["place"] });
  await type("Keep this");
  await tick(sending.resolve);
  await b.goTo("code-a");
  expect([field().value, files()]).toEqual(["", []]);
  expect(boxes["code-b"]?.words).toBe("Keep this");
  expect(boxes["code-a"]).toEqual({ words: "", files: 0 });
});

for (const back of ["after it is taken", "before it is taken"] as const) {
  test(`a different attachment with the same words survives a late acknowledgement, back ${back}`, async () => {
    const { boxes, kept } = savedBoxes();
    const sending = Promise.withResolvers<void>();
    const b = await box({ kept, sending: sending.promise });
    await type("Read this");
    await paste("sent.txt");
    await tick(() => { fireEvent.click(button("Send")!); });
    await b.away();
    globalThis.dispatchEvent(new Event("blur"));
    const newer = { words: "Read this", files: 1, fileIds: ["other"] };
    boxes["code-a"] = newer;
    if (back === "before it is taken") await b.goTo("code-a");
    await tick(sending.resolve);
    if (back === "after it is taken") await b.goTo("code-a");
    await tick(() => { globalThis.dispatchEvent(new Event("blur")); });
    expect([field().value, files(), b.sends.length]).toEqual(["Read this", ["other.txt"], 1]);
    expect(boxes["code-a"]).toEqual(newer);
  });
  test(`a message sent as the window goes to another page doesn't come back into the box, come back ${back}`, async () => {
    const { boxes, kept } = savedBoxes();
    const sending = Promise.withResolvers<void>();
    const b = await box({ kept, sending: sending.promise });
    await type("Already sent");
    await paste("sent.txt");
    await tick(() => { fireEvent.click(button("Send")!); });
    await b.away();
    if (back === "before it is taken") await b.goTo("code-a");
    await tick(sending.resolve);
    if (back === "after it is taken") await b.goTo("code-a");
    await tick();
    expect([field().value, files(), b.sends.length]).toEqual(["", [], 1]);
    await b.goTo("code-b");
    expect(boxes["code-a"]).toEqual({ words: "", files: 0 });
  });
}
