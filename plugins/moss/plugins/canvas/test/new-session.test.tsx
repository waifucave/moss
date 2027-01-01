// The new session page over a pretend door: what it preselects, what a send starts, and what it says when MOSS refuses.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { ChoiceMenu } from "@waifucave/moss-plugin-sdk/choice-menu";
import { NewSessionPage, type NewSessionPageProps, type StartChosen } from "../client/NewSessionPage";
import { repositoryOf, startSource } from "../client/start";
import { S } from "../client/strings";
import { fakeApi, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { NewSessionStart } from "../client/entry";
import { BACKENDS, FOLDERS, OPTIONS, RECENT } from "../gallery/fixtures";

afterEach(() => cleanup());

function press(el: Element, init: { key?: string } = {}) {
  const e = init.key !== undefined ? new KeyboardEvent("keydown", { key: init.key, bubbles: true, cancelable: true }) : new MouseEvent("click", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "isTrusted", { value: true });
  act(() => { el.dispatchEvent(e); });
}

test("a menu's search keeps the arrows and Escape while a word is being converted", () => {
  let closed = 0;
  render(<ChoiceMenu label="Start in" side="start" opener={{ current: null }} onClose={() => { closed += 1; }} find={{ label: "Search folders", value: "", onChange: () => undefined }} sections={[{ items: [{ id: "a", label: "web-app" }] }]} />);
  const field = screen.getByRole("textbox", { name: "Search folders" });
  expect(document.activeElement).toBe(field);
  fireEvent.keyDown(field, { key: "ArrowDown", isComposing: true });
  fireEvent.keyDown(field, { key: "Escape", isComposing: true });
  expect([document.activeElement === field, closed]).toEqual([true, 0]);
  fireEvent.keyDown(field, { key: "Escape" });
  expect(closed).toBe(1);
});

const HOME = { home: true, folders: [{ token: "h1", name: "website" }, { token: "h2", name: "notes" }], recent: [{ token: "r1", name: "web-app", repository: true, branch: "main" }, { token: "r2", name: "docs-site" }], more: false };
const OPENED: Record<string, unknown> = {
  r1: { folder: { token: "r1b", name: "web-app", repository: true, branch: "main" }, up: "u1", folders: [], more: false, git: { repository: "web-app", branch: "main", branches: [{ name: "main" }, { name: "release" }] } },
  h2: { folder: { token: "h2b", name: "notes" }, folders: [], more: false },
  k1f: { folder: { token: "k1g", name: "site", repository: true }, folders: [], more: false },
  r2: { folder: { token: "r2b", name: "docs-site" }, up: "u2", folders: [{ token: "d1", name: "pages" }], more: false },
};
/** The door with the calls that reach every environment; `today` leaves them out. */
function door(over: Record<string, (p: any) => unknown> = {}, today = false) {
  const calls: { method: string; params: any }[] = [];
  const handlers: Record<string, (p: any) => unknown> = {
    "computer.list": () => ({ computers: [{ name: "Studio", link: "self" }, { name: "Laptop", state: "online" }, { name: "Attic", state: "offline" }] }),
    "agent.backends": () => ({ backends: BACKENDS }),
    "agent.recent": () => RECENT,
    "agent.options": (p) => OPTIONS[p.backend] ?? { backend: p.backend, known: false, models: [] },
    "ui.pick": (p) => (p.recent ? { recent: FOLDERS } : { picked: { token: "pick-9", name: "website" } }),
    "agent.start": () => ({ session: "s_new" }),
    ...(today ? {} : {
      "agent.folders": (p: { at?: string }) => (p.at === undefined ? HOME : OPENED[p.at] ?? { folder: { token: `${p.at}+`, name: "website" }, folders: [], more: false }),
      "agent.repositories": () => ({ signedIn: true, repositories: [{ repo: "acme/site", private: true }, { repo: "acme/web-app", private: false, folder: { token: "c1", name: "web-app" } }], more: false }),
      "agent.clone": () => ({ clone: "k1" }),
      "agent.cloneStatus": () => ({ state: "done", folder: { token: "k1f", name: "site" } }),
    }),
    ...over,
  };
  return { handlers, calls, of: (m: string) => calls.filter((c) => c.method === m).map((c) => c.params), source: startSource(async (method, params) => { calls.push({ method, params }); const h = handlers[method]; if (h === undefined) throw new Error(`no ${method}`); return h(params); }) };
}
function show(d: ReturnType<typeof door>, props: Partial<NewSessionPageProps> = {}, words = "") {
  const started: string[] = [], sent: unknown[] = [];
  function Page() {
    const [draft, setDraft] = useState(words);
    return <NewSessionPage source={d.source} draft={draft} onDraft={setDraft} onStarted={(s) => started.push(s)} onSend={async (session, text) => { sent.push([session, text]); }} greeting="Hello" {...props} />;
  }
  render(<Page />);
  return { started, sent };
}
const box = () => screen.getByRole("textbox", { name: /^(Describe a task or ask a question|Ask or tell me anything)$/ });
const write = (text: string) => fireEvent.change(box(), { target: { value: text } });
const send = () => screen.getByRole("button", { name: /^Start the (session|chat)$/ }) as HTMLButtonElement;
const noSend = () => expect(screen.queryByRole("button", { name: /^Start the (session|chat)$/ })).toBeNull();
const pill = (name: RegExp) => screen.findByRole("button", { name });

/** The window loads anew: what the parts here hold stands ready in the document that leaves, beside this one. */
function loadsAnew(): () => void {
  const held = new Map((globalThis as { __mossCarried?: Map<string, () => unknown> }).__mossCarried);
  const real = Object.getOwnPropertyDescriptor(window, "parent");
  Object.defineProperty(window, "parent", { configurable: true, value: { length: 1, 0: { __mossLeaving: "the old one", __mossCarried: held } } });
  return () => { if (real !== undefined) Object.defineProperty(window, "parent", real); else delete (window as { parent?: unknown }).parent; };
}

describe("the new session page", () => {
  const bothEnvironments = () => ({ backends: BACKENDS.map(row => row.id === "moss-code" ? { ...row, computers: [...row.computers, { computer: "Laptop", installed: true }] } : row) });
  for (const computer of ["Studio", "Laptop"]) test(`reopening the first draft checks its exact folder on ${computer} and uses the returned token`, async () => {
    const d = door({ "agent.backends": bothEnvironments, "agent.folders": (p) => p.at === undefined ? HOME : { folder: { token: "checked", name: "notes" }, folders: [] } });
    const { started } = show(d, { chosen: { computer, restored: "from-main", agent: "moss-code" } }, "Check these notes");
    await pill(new RegExp("^Runs on " + computer));
    await pill(/^Folder: notes/);
    await waitFor(() => expect(send().disabled).toBe(false));
    expect(d.of("agent.folders")).toContainEqual({ computer, at: "from-main" });
    press(send());
    await waitFor(() => expect(started).toEqual(["s_new"]));
    expect(d.of("agent.start")[0]).toMatchObject({ computer, root: "checked", prompt: "Check these notes" });
  });

  test("a removed folder leaves the words without choosing another notes folder or a recent folder", async () => {
    const d = door({ "agent.folders": (p) => p.at === undefined ? HOME : { refused: { about: "folder", why: "Gone" } } });
    show(d, { chosen: { computer: "Studio", restored: "from-main", agent: "moss-code" } }, "Keep these words");
    await pill(/^Agent: MOSS/);
    await pill(/^Choose a folder/);
    expect((box() as HTMLTextAreaElement).value).toBe("Keep these words");
    expect(send().disabled).toBe(true);
    expect(document.body.textContent).not.toContain("Gone");
    expect(d.of("agent.folders").filter(p => p.at)).toEqual([{ computer: "Studio", at: "from-main" }]);
  });

  for (const known of [true, false]) test(`a paired environment ${known ? "still offline" : "missing from the first listing"} restores only its own folder when it returns`, async () => {
    let online = false;
    let ready: ((token?: string) => void) | undefined;
    const d = door({
      "computer.list": () => ({ computers: [{ name: "Studio", link: "self" }, ...(known || online ? [{ name: "Laptop", state: online ? "online" : "offline" }] : [])] }),
      "agent.backends": bothEnvironments,
      "agent.folders": (p) => online ? (p.at ? OPENED[p.at] : HOME) : { refused: { about: "environment", why: "Laptop is off." } },
    });
    show(d, { chosen: { computer: "Laptop", restored: "earlier", agent: "moss-code" }, whenOnline: (name, notify) => {
      expect(name).toBe("Laptop"); ready = notify; return () => { ready = undefined; };
    } }, "Read this");
    await pill(/^Runs on Laptop/);
    await waitFor(() => expect(ready).toBeDefined());
    expect(d.of("agent.folders").every(p => p.computer === "Laptop" && !p.at)).toBe(true);
    online = true;
    act(() => ready!("h2"));
    await pill(/^Folder: notes/);
    expect(d.of("agent.folders").at(-1)).toEqual({ computer: "Laptop", at: "h2" });
    await waitFor(() => expect(send().disabled).toBe(false));
    expect(document.body.textContent).not.toContain("Laptop is off.");
  });

  test("the restored draft supplies the environment and token, and a fresh selection goes back with the words", async () => {
    const history: { words: string; folder?: string | null }[] = [];
    const d = door({ "agent.backends": bothEnvironments });
    const kept = {
      here: () => ({ boxes: { new: { words: "Read this", files: 0, start: { computer: "Laptop", token: "h2" } } } }),
      keep: (what: unknown) => { if ("box" in (what as object)) history.push(what as never); },
    };
    render(<TestLayer runtime={runtimeWith({ api: () => fakeApi(), core: () => fakeCore(d.handlers), kept })} pluginId="moss/canvas" entry="new" spot="main" spotKey="new"><NewSessionStart props={{}} /></TestLayer>);
    await pill(/^Runs on Laptop/);
    await pill(/^Folder: notes/);
    await waitFor(() => expect(send().disabled).toBe(false));
    act(() => { globalThis.dispatchEvent(new Event("blur")); });
    expect(history.at(-1)).toMatchObject({ words: "Read this", folder: "h2b" });
    fireEvent.click(await pill(/^Folder: notes/));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /^docs-site/ }));
    await pill(/^Folder: docs-site/);
    await act(() => settle());
    act(() => { globalThis.dispatchEvent(new Event("blur")); });
    expect(history.at(-1)).toMatchObject({ words: "Read this", folder: "r2b" });
  });

  test("what was chosen comes along when the window loads anew: the environment, the folder with its token or by its name, the agent, the model and the branch", async () => {
    const chosen: StartChosen = { computer: "Studio", folder: { token: "h2", name: "notes" }, agent: "moss-code", pick: { model: "anthropic/claude-opus-5-5", effort: "high", from: "last" } };
    const told: StartChosen[] = [];
    const d = door();
    show(d, { chosen, onChosen: (c) => told.push(c) });
    await pill(/^Folder: notes/);
    await pill(/^Agent: MOSS/);
    await waitFor(() => expect(told.at(-1)).toEqual({ ...chosen, folder: { token: "h2b", name: "notes" } }));
    cleanup();
    // Its token spent: the same folder by its name, and nothing is said about it.
    const spent = door({ "agent.folders": (p: { at?: string }) => { if (p.at === "gone") throw new Error("choose the folder again"); return p.at === undefined ? HOME : OPENED[p.at]; } });
    show(spent, { chosen: { computer: "Laptop", folder: { token: "gone", name: "notes" } } });
    await pill(/^Folder: notes/);
    await pill(/^Runs on Laptop/);
    expect(document.body.textContent).not.toContain("choose the folder again");
  });

  test("comes with the last folder, agent and model chosen; Enter starts with the words and goes to the session", async () => {
    const d = door();
    const { started } = show(d);
    await pill(/^Folder: web-app/);
    await pill(/^Where in the repository/);
    await pill(/^Agent: Claude Code/);
    await pill(/^Model:/);
    noSend();
    write("Fix the login page");
    press(box(), { key: "Enter" });
    await waitFor(() => expect(started).toEqual(["s_new"]));
    // The folder's fresh token, the environment by name, in the folder itself.
    expect(d.of("agent.start")).toEqual([{ backend: "claude-code", root: "r1b", computer: "Studio", model: RECENT.model, effort: RECENT.effort, prompt: "Fix the login page" }]);
  });

  test("about a file of the library: it starts here, in the library's folder", async () => {
    const d = door({ "agent.folders": (p: { at?: string; library?: true }) => (p.library ? { folder: { token: "lib", name: "Library" }, folders: [], more: false } : p.at === undefined ? HOME : { folder: { token: `${p.at}+`, name: "Library" }, folders: [], more: false }) });
    const { started } = show(d, { library: true });
    await pill(/^Folder: Library/);
    await pill(/^Agent:/);
    await pill(/^Model:/);
    write('"Budget.xlsx" add a total');
    press(box(), { key: "Enter" });
    await waitFor(() => expect(started).toEqual(["s_new"]));
    expect(d.of("agent.start")[0]).toMatchObject({ root: "lib+", computer: "Studio", prompt: '"Budget.xlsx" add a total' });
  });

  test("a private chat says that it isn't saved, and starts as one; a session is never private", async () => {
    const d = door();
    const { started } = show(d, { initialChat: true });
    const on = await screen.findByRole("button", { name: "Private" });
    expect([on.getAttribute("aria-pressed"), screen.queryByText(/^Not saved/)]).toEqual(["false", null]);
    fireEvent.click(on);
    expect(screen.getByText(/^Not saved. It's gone when you close it\.$/)).toBeDefined();
    await pill(/^Model:/);
    write("A present for Sam");
    await waitFor(() => expect(send().disabled).toBe(false));
    press(box(), { key: "Enter" });
    await waitFor(() => expect(started).toEqual(["s_new"]));
    expect(d.of("agent.start")[0]).toMatchObject({ chat: true, private: true, prompt: "A present for Sam" });
    cleanup();
    show(door());
    await pill(/^Model:/);
    expect(screen.queryByRole("button", { name: "Private" })).toBeNull();
  });

  test("files dropped on the app's icon before there is a session lie in the box, unsent, and go with the first message; one too big is said", async () => {
    let waiting: unknown[] = [{ name: "notes.txt", size: 2, data: new Uint8Array([1, 2]) }, { name: "sunset.png", size: 1, data: new Uint8Array([3]) }, { name: "film.mov", size: 90_000_000 }];
    const d = door({ "files.handed": () => ({ files: waiting.splice(0) }) });
    const { started } = show(d, { filesTold: 0 });
    await pill(/^Folder: web-app/);
    await waitFor(() => expect(document.body.textContent).toContain("notes.txt"));
    expect(document.body.textContent).toContain("A file over 20 MB wasn't added.");
    await pill(/^Agent:/);
    await pill(/^Model:/);
    expect(d.of("agent.start")).toEqual([]);
    write("Read these");
    press(box(), { key: "Enter" });
    await waitFor(() => expect(started).toEqual(["s_new"]));
    expect(d.of("files.handed")).toEqual([{ start: true }]);
    const first = d.of("agent.start")[0];
    expect([first.files, first.images]).toEqual([[{ name: "notes.txt", data: new Uint8Array([1, 2]) }], [{ mediaType: "image/png", data: new Uint8Array([3]) }]]);
  });

  test("with a folder dropped on the app's icon it starts there; one that isn't held any more leaves the last folder", async () => {
    const folders = (p: { at?: string; handed?: string }) => (p.handed === "1" ? { folder: { token: "given", name: "dropped" }, folders: [], more: false } : p.handed !== undefined ? { folders: [], more: false }
      : p.at === undefined ? HOME : { folder: { token: `${p.at}+`, name: p.at === "given" ? "dropped" : "web-app" }, folders: [], more: false });
    const d = door({ "agent.folders": folders });
    const { started } = show(d, { handed: "1" }, "Look around");
    await pill(/^Folder: dropped/);
    await pill(/^Agent:/);
    await pill(/^Model:/);
    expect(d.of("agent.start")).toEqual([]);
    press(box(), { key: "Enter" });
    await waitFor(() => expect(started).toEqual(["s_new"]));
    expect(d.of("agent.start")[0]).toMatchObject({ root: "given+", computer: "Studio" });
    cleanup();
    show(door({ "agent.folders": folders }), { handed: "9" });
    await pill(/^Folder: web-app/);
  });

  test("a chat starts with MOSS's own agent and no folder; one the person picks goes along, and can be taken away again", async () => {
    const d = door();
    const { started } = show(d, { initialChat: true });
    fireEvent.click(await pill(/^Add a folder$/));
    expect(screen.queryByRole("button", { name: /^(Where in|Runs on|Agent:)/ })).toBeNull();
    // Folders only: no repository to clone, and no other kind of session.
    expect(screen.queryByRole("menuitem", { name: /repositories/i })).toBeNull();
    expect(screen.queryByRole("menuitemradio", { name: /^Chat/ })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Search folders" })).not.toBeNull();
    // Nor the branch a folder is on.
    expect((await screen.findByRole("menuitemradio", { name: /^docs-site/ })).textContent).toBe("docs-site");
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^docs-site/ }));
    fireEvent.click(await pill(/^Folder: docs-site/));
    fireEvent.click(screen.getByRole("menuitem", { name: "No folder" }));
    await pill(/^Add a folder$/);
    await pill(/^Model:/);
    write("Plan a birthday");
    await waitFor(() => expect(send().disabled).toBe(false));
    press(send());
    await waitFor(() => expect(started).toEqual(["s_new"]));
    const [asked] = d.of("agent.start");
    expect(asked).toMatchObject({ backend: "moss-code", chat: true, computer: "Studio", prompt: "Plan a birthday" });
    expect("root" in asked).toBe(false);
    cleanup();
    const e = door();
    const other = show(e, { initialChat: true });
    fireEvent.click(await pill(/^Add a folder$/));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /^docs-site/ }));
    await pill(/^Folder: docs-site/);
    write("What is in it?");
    await waitFor(() => expect(send().disabled).toBe(false));
    press(send());
    await waitFor(() => expect(other.started).toEqual(["s_new"]));
    expect(e.of("agent.start")[0]).toMatchObject({ chat: true, root: expect.any(String), prompt: "What is in it?" });
  });

  test("asked for from a session's own menu it opens in that folder, here or on another environment; one that isn't there leaves the choice to the person", async () => {
    const chosen = async (at: { computer: string; folder: string }) => { show(door(), { at }); await pill(new RegExp(`^Runs on ${at.computer}`)); };
    await chosen({ computer: "Studio", folder: "docs-site" });
    await pill(/^Folder: docs-site/);
    cleanup();
    await chosen({ computer: "Laptop", folder: "notes" });
    await pill(/^Folder: notes/);
    cleanup();
    await chosen({ computer: "Laptop", folder: "garden" });
    await screen.findByText("Laptop has no folder named garden among its last ones. Choose one, or clone it from GitHub.");
    expect(screen.queryByRole("button", { name: /^Folder: / })).toBeNull();
  });

  test("a picture and any other file go with the first words, as the bytes they are; an empty one is refused in a line", async () => {
    const d = door();
    const { started } = show(d);
    await pill(/^Where in the repository/);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByRole("menuitem", { name: "Add files or pictures" })).toBeTruthy();
    const paste = (...files: File[]) => fireEvent.paste(box(), { clipboardData: { files, getData: () => "" } });
    paste(new File([], "nothing.txt"));
    await screen.findByText(/nothing\.txt is empty or couldn't be read/);
    paste(new File([new Uint8Array([137, 80])], "shot.png", { type: "image/png" }), new File(["notes"], "notes.txt", { type: "text/plain" }));
    await screen.findByRole("button", { name: "Remove shot.png" });
    await screen.findByRole("button", { name: "Remove notes.txt" });
    write("Read these");
    press(send());
    await waitFor(() => expect(started).toEqual(["s_new"]));
    expect(d.of("agent.start")[0]).toMatchObject({ prompt: "Read these", images: [{ mediaType: "image/png", data: new Uint8Array([137, 80]) }], files: [{ name: "notes.txt", data: new TextEncoder().encode("notes") }] });
  });

  test("the files attached are there again when the window loads anew, and go with the first words", async () => {
    show(door());
    await pill(/^Where in the repository/);
    expect(box().getAttribute("data-moss-types-on")).toBe("start");
    fireEvent.paste(box(), { clipboardData: { files: [new File([new Uint8Array([137, 80])], "shot.png", { type: "image/png" }), new File(["notes"], "notes.txt", { type: "text/plain" })], getData: () => "" } });
    await screen.findByRole("button", { name: "Remove shot.png" });
    await screen.findByRole("button", { name: "Remove notes.txt" });
    const undo = loadsAnew();
    try {
      cleanup();
      const d = door();
      const { started } = show(d);
      // Nothing starts before the folder, the agent and its model are read.
      await pill(/^Where in the repository/);
      await pill(/^Model: /);
      expect(screen.getByRole("button", { name: "Remove shot.png" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Remove notes.txt" })).toBeTruthy();
      write("Read these");
      press(send());
      await waitFor(() => expect(started).toEqual(["s_new"]));
      expect(d.of("agent.start")[0]).toMatchObject({ images: [{ mediaType: "image/png", data: new Uint8Array([137, 80]) }], files: [{ name: "notes.txt", data: new TextEncoder().encode("notes") }] });
    } finally { undo(); }
  });

  test("the window's switch makes it a chat's page and back: a greeting by the hour with the person's first name, and the agent chosen before", async () => {
    const d = door();
    let turn!: (chat: boolean) => void;
    function Page() {
      const [draft, setDraft] = useState("");
      const [chat, setChat] = useState(false);
      turn = setChat;
      return <NewSessionPage source={d.source} draft={draft} onDraft={setDraft} onStarted={() => undefined} onSend={async () => undefined} greeting="Hello" initialChat={chat} personName="Sam Example" hour={9} />;
    }
    render(<Page />);
    await pill(/^Folder: web-app/);
    const agent = (await pill(/^Agent:/)).getAttribute("aria-label");
    expect(screen.getByRole("heading").textContent).toBe("Hello");
    act(() => turn(true));
    await pill(/^Add a folder$/);
    expect(screen.getByRole("heading").textContent).toBe("Good morning, Sam");
    expect(box().getAttribute("placeholder")).toBe("Ask or tell me anything");
    act(() => turn(false));
    await pill(/^Folder: web-app/);
    expect((await pill(/^Agent:/)).getAttribute("aria-label")).toBe(agent);
  });

  test("a chat's page says the level it begins with, this environment's, in a chat's words; a session's page and an engine that names none say nothing", async () => {
    const at = (level?: string) => door({ "computer.list": () => ({ computers: [{ name: "Studio", link: "self", ...(level !== undefined ? { level } : {}) }, { name: "Laptop", state: "online", level: "read-only" }] }) });
    for (const [level, chat, words] of [["ask-risky", true, "Ask when needed"], ["automatic", true, "Automatic"], ["ask-risky", false, undefined], [undefined, true, undefined]] as const) {
      show(at(level), { initialChat: chat });
      await pill(/^Model:/);
      expect(screen.queryByLabelText(/^Permission mode:/)?.textContent).toBe(words);
      cleanup();
    }
  });

  test("a chat's greeting without a name, over the day", () => {
    expect([4, 8, 13, 20, 23].map((h) => S.chatGreeting(h))).toEqual(["Still awake?", "Good morning", "Good afternoon", "Good evening", "Still awake?"]);
  });

  test("on Windows a chat says that it can't run commands yet, and a session in a folder doesn't", async () => {
    const line = () => screen.queryByText("On Windows, use a session in a folder to run commands because chats can’t limit them to your chosen files.");
    show(door(), { windows: true });
    await pill(/^Folder: web-app/);
    expect(line()).toBeNull();
    cleanup();
    show(door(), { windows: true, initialChat: true });
    await pill(/^Add a folder$/);
    expect(line()).not.toBeNull();
    cleanup();
    show(door(), { windows: false, initialChat: true });
    await pill(/^Add a folder$/);
    expect(line()).toBeNull();
  });

  test("a file pasted before the folders are read is kept, and goes with the first words", async () => {
    let answer!: (v: unknown) => void;
    const d = door({ "agent.folders": (p: { at?: string }) => (p.at === undefined ? new Promise((ok) => { answer = ok; }) : OPENED[p.at]) });
    const { started } = show(d);
    await waitFor(() => expect(answer).toBeDefined());
    fireEvent.paste(box(), { clipboardData: { files: [new File(["notes"], "notes.txt", { type: "text/plain" })], getData: () => "" } });
    await screen.findByRole("button", { name: "Remove notes.txt" });
    await act(async () => { answer(HOME); });
    await pill(/^Where in the repository/);
    write("Read this");
    press(send());
    await waitFor(() => expect(started).toEqual(["s_new"]));
    expect(d.of("agent.start")[0]).toMatchObject({ prompt: "Read this", files: [{ name: "notes.txt" }] });
  });

  test("where files can't go, one pasted before that is known leaves the page with a word", async () => {
    let refuse!: (e: Error) => void;
    const d = door({ "agent.folders": () => new Promise((_, no) => { refuse = no; }) }, true);
    show(d);
    await waitFor(() => expect(refuse).toBeDefined());
    fireEvent.paste(box(), { clipboardData: { files: [new File(["notes"], "notes.txt", { type: "text/plain" })], getData: () => "" } });
    await screen.findByRole("button", { name: "Remove notes.txt" });
    await act(async () => { refuse(new Error("unknown method")); });
    await screen.findByText(/notes\.txt is empty or couldn't be read/);
    expect(screen.queryByRole("button", { name: "Remove notes.txt" })).toBeNull();
  });

  test("a click a page makes itself starts nothing", async () => {
    const d = door();
    show(d);
    await pill(/^Where in the repository/);
    write("Hello");
    await waitFor(() => expect(send().disabled).toBe(false));
    fireEvent.click(send());
    expect(d.of("agent.start")).toEqual([]);
  });

  test("a worktree of its own, from a branch, only in a repository", async () => {
    const d = door();
    show(d);
    fireEvent.click(await pill(/^Where in the repository/));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Own worktree/ }));
    fireEvent.click(await pill(/^Where in the repository: Own worktree/));
    fireEvent.click(screen.getByRole("menuitem", { name: /Starts from/ }));
    fireEvent.click(within(screen.getByRole("menu", { name: "Starts from" })).getByRole("menuitemradio", { name: "release" }));
    write("Go");
    press(send());
    await waitFor(() => expect(d.of("agent.start")[0]?.worktree).toEqual({ base: "release" }));
    cleanup();
    show(door({ "agent.folders": (p: { at?: string }) => (p.at === undefined ? { ...HOME, recent: [HOME.recent[1]] } : OPENED.r2) }));
    await pill(/^Folder: docs-site/);
    expect(screen.queryByRole("button", { name: /^Where in the repository/ })).toBeNull();
  });

  test("another environment brings its own folders and agents; one that is off can't be chosen", async () => {
    const d = door();
    show(d);
    fireEvent.click(await pill(/^Runs on Studio/));
    const off = screen.getByRole("menuitemradio", { name: /Attic/ });
    expect(off.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(off);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Laptop/ }));
    await pill(/^Runs on Laptop/);
    await waitFor(() => expect(d.of("agent.folders").some((p) => p.computer === "Laptop" && p.at === undefined)).toBe(true));
    expect(d.of("agent.folders").some((p) => p.computer === "Attic")).toBe(false);
    await waitFor(() => expect(d.of("agent.backends").at(-1)).toEqual({ computer: "Laptop" }));
    // The app's own folder dialog is this computer's.
    fireEvent.click(await pill(/^Folder:/));
    expect(screen.queryByRole("menuitem", { name: "Open a folder" })).toBeNull();
  });

  test("a partial folder list says what the search can reach", async () => {
    const folders = Array.from({ length: 200 }, (_, i) => ({ token: `folder-${i}`, name: `Topic ${i}` }));
    show(door({ "agent.folders": (p) => p.at ? OPENED[p.at] : { ...HOME, folders, more: true } }));
    fireEvent.click(await pill(/^Folder: web-app/));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Folders/ }));
    expect(await screen.findByText(/Only some folders were loaded/)).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Search folders" }), { target: { value: "Topic 199" } });
    expect(screen.getByRole("menuitem", { name: "Topic 199" })).toBeTruthy();
  });

  test("folders open one inside the other, each chosen as it opens", async () => {
    show(door());
    fireEvent.click(await pill(/^Folder: web-app/));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Folders/ }));
    fireEvent.click(within(screen.getByRole("menu", { name: "Folders" })).getByRole("menuitem", { name: "notes" }));
    await pill(/^Folder: notes/);
    const inside = screen.getByRole("menu", { name: "Folders" });
    // One level below the home folder: back to the home's own list.
    fireEvent.click(await within(inside).findByRole("menuitem", { name: "The folder above" }));
    await waitFor(() => expect(within(inside).queryByRole("menuitem", { name: "website" })).not.toBeNull());
  });

  test("a repository is cloned first, and its folder is the one chosen", async () => {
    const d = door();
    show(d);
    fireEvent.click(await pill(/^Folder: web-app/));
    fireEvent.change(screen.getByRole("textbox", { name: "Search folders and repositories" }), { target: { value: "https://github.com/acme/shop.git" } });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Clone acme/shop" }));
    expect((await screen.findByRole("status")).textContent).toContain("Cloning acme/shop");
    write("Open the shop");
    expect(send().disabled).toBe(true);
    await screen.findByRole("button", { name: "Folder: site" }, { timeout: 3_000 });
    expect(screen.queryByRole("status")).toBeNull();
    expect(d.of("agent.clone")).toEqual([{ computer: "Studio", repo: "acme/shop" }]);
  }, 10_000);

  test("a clone that couldn't be stopped says why", async () => {
    const d = door({ "agent.cloneStatus": () => ({ state: "cloning" }), "agent.cloneStop": () => ({ refused: { about: "clone", why: "Studio didn't answer." } }) });
    show(d);
    fireEvent.click(await pill(/^Folder: web-app/));
    fireEvent.change(screen.getByRole("textbox", { name: "Search folders and repositories" }), { target: { value: "https://github.com/acme/shop.git" } });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Clone acme/shop" }));
    fireEvent.click(within(await screen.findByRole("status")).getByRole("button", { name: "Stop" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Studio didn't answer.");
    expect(d.of("agent.cloneStop")).toEqual([{ computer: "Studio", clone: "k1" }]);
  });

  test("a refusal says why, marks what it is about and keeps the words; the next send uses the fresh token", async () => {
    let n = 0;
    const d = door({ "agent.start": () => (n++ === 0 ? { refused: { about: "worktree", why: "That branch is open elsewhere.", folder: { token: "again", name: "web-app" } } } : { session: "s2" }) });
    const { started } = show(d);
    await pill(/^Where in the repository/);
    write("Go");
    await waitFor(() => expect(send().disabled).toBe(false));
    press(send());
    expect((await screen.findByRole("alert")).textContent).toContain("That branch is open elsewhere.");
    expect((await pill(/^Where in the repository/)).hasAttribute("data-refused")).toBe(true);
    expect((box() as HTMLTextAreaElement).value).toBe("Go");
    await waitFor(() => expect(send().disabled).toBe(false));
    press(send());
    await waitFor(() => expect(started).toEqual(["s2"]));
    expect(d.of("agent.start").map((p) => p.root)).toEqual(["r1b", "again"]);
  });

  test("a press the window didn't take for the person's own: said plainly, the folder and the words stay, and the next press starts it", async () => {
    let n = 0;
    const d = door({ "agent.start": () => { if (n++ === 0) throw new Error("agent.start goes only right after the user's own key press or click"); return { session: "s3" }; } });
    const { started } = show(d);
    const folder = (await pill(/^Folder/)).textContent;
    write("Go");
    await waitFor(() => expect(send().disabled).toBe(false));
    const lists = d.of("agent.folders").length;
    press(send());
    expect((await screen.findByRole("alert")).textContent).toContain("It wasn't started. Press again.");
    expect((await pill(/^Folder/)).textContent).toBe(folder);
    expect(d.of("agent.folders").length).toBe(lists);
    expect((box() as HTMLTextAreaElement).value).toBe("Go");
    press(send());
    await waitFor(() => expect(started).toEqual(["s3"]));
  });

  test("a session started where it can't be opened from yet: said as a line, the words are gone from the box, and nothing is offered to start them again", async () => {
    const note = "Laptop can't be reached now, and your session was started there. It is in your list when it is back.";
    const d = door({ "agent.start": () => ({ session: "s4", note }) });
    const { started } = show(d);
    await pill(/^Where in the repository/);
    write("Go");
    await waitFor(() => expect(send().disabled).toBe(false));
    press(send());
    await screen.findByText(note);
    expect(screen.queryByRole("alert")).toBeNull();
    expect([(box() as HTMLTextAreaElement).value, screen.queryByRole("button", { name: /^Start the/ })]).toEqual(["", null]);
    expect([started, d.of("agent.start").length]).toEqual([[], 1]);
  });

  test("a session that started without its message: the words stay, and the next send goes to that session", async () => {
    const d = door({ "agent.start": () => ({ session: "s3", unsent: "the agent wasn't ready." }) });
    const { started, sent } = show(d);
    await pill(/^Where in the repository/);
    write("Go");
    await waitFor(() => expect(send().disabled).toBe(false));
    press(send());
    await screen.findByRole("button", { name: "Open the session" });
    press(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(started).toEqual(["s3"]));
    expect(sent).toEqual([["s3", "Go"]]);
    expect(d.of("agent.start").length).toBe(1);
  });

  test("without the calls that reach further: this computer, its recent folders and the app's own dialog, and nothing that leads nowhere", async () => {
    const d = door({}, true);
    const { started } = show(d);
    await pill(new RegExp(`^Folder: ${FOLDERS[0]!.name}`));
    expect(screen.queryByRole("button", { name: /^Runs on/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Where in/ })).toBeNull();
    fireEvent.click(await pill(/^Folder:/));
    expect(screen.getAllByRole("menuitem").map((e) => e.textContent)).toEqual(["Open a folder"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Open a folder" }));
    await pill(/^Folder: website/);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.queryAllByRole("menuitem")).toEqual([]);
    write("Go");
    press(send());
    await waitFor(() => expect(started).toEqual(["s_new"]));
    expect(Object.keys(d.of("agent.start")[0]).sort()).toEqual(["backend", "effort", "model", "prompt", "root"]);
  });

  test("in the search window it is only the box: it says where it starts, takes files by a key, and sends as the page does", async () => {
    const d = door();
    const { started } = show(d, { compose: { onPage: () => undefined } }, "Draw");
    const words = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Write a message" });
    expect([words.value, words.selectionStart]).toEqual(["Draw", 4]);
    expect(await screen.findByText("in web-app")).toBeTruthy();
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Folder:/ })).toBeNull();
    let chose = 0;
    const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
    input.click = () => { chose++; };
    fireEvent.keyDown(words, { key: "u", metaKey: true });
    expect(chose).toBe(1);
    fireEvent.change(words, { target: { value: "Draw the harbour" } });
    await waitFor(() => expect(send().disabled).toBe(false));
    press(send());
    await waitFor(() => expect(started).toEqual(["s_new"]));
    expect(d.of("agent.start")[0]).toMatchObject({ prompt: "Draw the harbour" });
  });

  test("in the search window on the chats' side it starts a chat: no folder is named or asked for", async () => {
    const d = door({ "agent.folders": () => ({ home: true, folders: [], recent: [], more: false }) });
    const { started } = show(d, { compose: { onPage: () => undefined }, initialChat: true }, "Plan a trip");
    expect(await screen.findByText("New chat")).toBeTruthy();
    await waitFor(() => expect(send().disabled).toBe(false));
    expect(screen.queryByRole("button", { name: "Choose a folder" })).toBeNull();
    press(send());
    await waitFor(() => expect(started).toEqual(["s_new"]));
    expect(d.of("agent.start")[0]).toMatchObject({ prompt: "Plan a trip", chat: true });
    expect(d.of("agent.start")[0]).not.toHaveProperty("root");
  });

  test("with no folder yet it leads to the page where one is chosen", async () => {
    let page = 0;
    show(door({ "agent.folders": () => ({ home: true, folders: [], recent: [], more: false }) }), { compose: { onPage: () => { page++; } } });
    fireEvent.click(await screen.findByRole("button", { name: "Choose a folder" }));
    expect(page).toBe(1);
  });

  test("made a project instead, the words written so far go along and nothing starts here", async () => {
    const d = door(), words: string[] = [];
    show(d, { onProject: (w) => words.push(w) });
    await pill(/^Where in the repository/);
    write("Plan it");
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Make it a project/ }));
    expect(words).toEqual(["Plan it"]);
    expect(d.of("agent.start")).toEqual([]);
  });

  test("a repository's name is read from what people paste", () => {
    expect(["acme/site", "https://github.com/acme/site", "github.com/acme/site.git", "git@github.com:acme/site.git", "site", "https://example.com/acme/site"].map(repositoryOf)).toEqual(["acme/site", "acme/site", "acme/site", "acme/site", undefined, undefined]);
  });

  test("a microphone stands alone in the empty box, the arrow comes with the first word, and its words land where the cursor is", async () => {
    const d = door();
    let insert: ((words: string) => void) | undefined;
    show(d, { mic: (put) => { insert = put; return <button type="button">Dictate</button>; } });
    await pill(/^Folder: web-app/);
    expect(screen.queryByRole("button", { name: "Start the session" })).toBeNull();
    write("Fix the page.");
    expect(screen.getByRole("button", { name: "Dictate" }).compareDocumentPosition(send()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const el = box() as HTMLTextAreaElement;
    act(() => { el.focus(); el.setSelectionRange(7, 7); insert!("login"); });
    expect(el.value).toBe("Fix the login page.");
    expect(el.selectionStart).toBe(13);
    // Two phrases before the next drawing add up.
    act(() => { insert!("and"); insert!("start"); });
    expect(el.value).toBe("Fix the login and start page.");
  });

  test("the empty box has no arrow without a microphone either", async () => {
    show(door());
    await pill(/^Folder: web-app/);
    noSend();
  });
});

test("the files that stood in the box come back by their names, and what stands there is told only once they are here", async () => {
  const told: string[][] = [];
  let give: (v: { id: string; file: { name: string; data: Uint8Array } }[]) => void = () => undefined;
  const files = { came: () => new Promise<{ id: string; file: { name: string; data: Uint8Array } }[]>((r) => { give = r; }), lies: async () => "place-2", now: (at: readonly string[]) => { told.push([...at]); }, sent: () => undefined };
  show(door(), { files }, "A new idea");
  await act(async () => { await Promise.resolve(); });
  expect(told).toEqual([]);
  await act(async () => { give([{ id: "f1", file: { name: "orders.csv", data: new Uint8Array([97]) } }]); await Promise.resolve(); });
  expect(await screen.findByText("orders.csv")).toBeTruthy();
  expect(told.at(-1)).toEqual(["f1"]);
});

describe("a start that takes its time", () => {
  const FILES = (told: string[]) => ({ came: async () => [], lies: async () => undefined, now: () => undefined, sent: (how: string) => { told.push(how); } });
  const slow = () => { let end: (v: unknown) => void = () => undefined; const d = door({ "agent.start": () => new Promise((r) => { end = r; }) }); return { d, end: (v: unknown) => act(async () => { end(v); await Promise.resolve(); }) }; };

  test("a worktree says that it is being made, and the word goes with it; one that is there at once says nothing", async () => {
    const { d, end } = slow(), told: string[] = [];
    const { started } = show(d, { files: FILES(told) }, "Fix the login page");
    fireEvent.click(await pill(/^Where in the repository/));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Own worktree/ }));
    await waitFor(() => expect(send().disabled).toBe(false));
    press(send());
    expect(screen.queryByText("Making the worktree")).toBeNull();
    expect(await screen.findByText("Making the worktree", undefined, { timeout: 2_000 })).toBeTruthy();
    await end({ session: "s_new" });
    expect(screen.queryByText("Making the worktree")).toBeNull();
    expect([started, told]).toEqual([["s_new"], ["going", "gone"]]);
  });

  test("refused, the words stand there still", async () => {
    const told: string[] = [];
    const d = door({ "agent.start": () => ({ refused: { about: "folder", why: "That folder is gone." } }) });
    show(d, { files: FILES(told) }, "Fix the login page");
    await waitFor(() => expect(send().disabled).toBe(false));
    press(send());
    expect(await screen.findByText(/That folder is gone/)).toBeTruthy();
    expect(told).toEqual(["going", "refused"]);
  });

  test("the person who went elsewhere meanwhile stays there; what was sent stands in no box, and refused it is there again", async () => {
    for (const refused of [false, true]) {
      const { d, end } = slow(), went: unknown[] = [], told: { box: string; words: string }[] = [];
      const core = fakeCore(d.handlers);
      const kept = { here: () => ({ boxes: { new: { words: "Fix the login page", files: 0 } } }), keep: (w: unknown) => { if ("box" in (w as object)) told.push(w as never); } };
      let leave: () => void = () => undefined;
      const Window = () => { const [away, setAway] = useState(false); leave = () => setAway(true); return away ? null : <NewSessionStart props={{ navigate: (to: unknown) => went.push(to) } as never} />; };
      render(<TestLayer runtime={runtimeWith({ api: () => fakeApi(), core: () => core, kept })} pluginId="moss/canvas" entry="new" spot="main" spotKey="new"><Window /></TestLayer>);
      await waitFor(() => expect(send().disabled).toBe(false));
      press(send());
      await act(() => settle(20));
      act(() => leave());
      await end(refused ? { refused: { about: "folder", why: "That folder is gone." } } : { session: "s_new" });
      globalThis.dispatchEvent(new Event("blur"));
      expect(went).toEqual([]);
      expect(told.at(-1)).toMatchObject({ box: "new", words: refused ? "Fix the login page" : "" });
      cleanup();
    }
  });
});
