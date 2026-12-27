// The new session page's calls (src/main/ui/start-calls.ts): folders and repositories of the environment it names as one-use
// tokens and names, a start in one of them with the first message's pictures and files, and every refusal said with what it
// is about.
import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { RpcCallError } from "../src/main/protocol/client";
import { PickTokens, routeCall, type TreeRoute } from "../src/main/ui/tree-calls";

const PART = "moss/canvas";
type Answer = (params: any) => unknown;

function page(answers: Record<string, Answer> = {}, o: { caps?: string[]; part?: string; gesture?: boolean; handed?: Record<string, string>; privateChats?: boolean } = {}) {
  let at = 1_000;
  const tokens = new PickTokens(() => at);
  const sent: [string, any][] = [];
  const shown: string[] = [];
  const call = async (method: string, params: unknown): Promise<any> => {
    const r = {
      caller: { windowId: 1, pluginId: o.part ?? PART, capabilities: new Set(o.caps ?? ["sessions.start", "sessions.read", "user.send"]) },
      method, params, tokens, takeGesture: () => o.gesture !== false, layer: async () => "layer", log: () => {}, refuse: (why: string) => new Error(why),
      openSession: (_w: number, id: string) => void shown.push(id), ...(o.privateChats === true ? { privateChats: () => true } : {}),
      handedFolder: (name: string) => o.handed?.[name],
      request: async (m: string, p: unknown) => {
        sent.push([m, p]);
        if (m === "computer.list") return { computers: [{ name: "Studio", link: "self" }, { name: "Laptop", link: "lan" }] };
        if (m === "agent.options" && answers[m] === undefined) return { known: false, models: [] };
        const a = answers[m];
        if (a === undefined) throw new Error(`no answer for ${m}`);
        return a(p);
      },
    } as unknown as TreeRoute;
    return routeCall(r);
  };
  return { call, sent, shown, tokens, later: (ms: number) => { at += ms; }, of: (m: string) => sent.filter((s) => s[0] === m).map((s) => s[1]) };
}
const no = (about: string | undefined, why: string, code = "refused") => () => { throw new RpcCallError(-32600, why, { code, ...(about === undefined ? {} : { about }) }); };

const HOME = { root: "home/Laptop", name: "", folders: [{ root: "home/Laptop/code", name: "code" }], recent: [{ root: "home/Laptop/code/app", name: "app", repository: true, branch: "fix" }], more: false };
const APP = { root: "home/Laptop/code/app", name: "app", parent: "home/Laptop/code", folders: [{ root: "home/Laptop/code/app/src", name: "src" }], more: false, git: { repository: "acme/app", branch: "fix", branches: [{ name: "fix" }, { name: "main" }] } };
const folders: Answer = (p) => (p.root === undefined ? HOME : APP);

describe("folders of an environment", () => {
  test("a selected folder can be kept while its listing is still travelling, without a second use of its token", async () => {
    let finish!: (value: typeof APP) => void;
    let ready!: () => void;
    const opening = new Promise<void>(ok => { ready = ok; });
    const p = page({ "agent.folders": x => x.root === undefined ? HOME : new Promise(ok => { finish = ok; ready(); }) });
    const token = (await p.call("agent.folders", { computer: "Laptop" })).recent[0].token;
    const pending = p.call("agent.folders", { computer: "Laptop", at: token });
    await opening;
    expect(p.tokens.draftRoot(token, PART)).toBe("home/Laptop/code/app");
    expect(p.tokens.draftRoot(token, "someone-else")).toBeUndefined();
    expect(p.tokens.redeem(token, PART, "agent.start")).toBeUndefined();
    finish(APP);
    const fresh = (await pending).folder.token;
    expect(fresh).not.toBe(token);
    expect(p.tokens.redeem(fresh, PART, "agent.start")).toBe("home/Laptop/code/app");
    p.later(6 * 60_000);
    expect(p.tokens.draftRoot(token, PART)).toBeUndefined();
  });

  test("the home with the recent ones, then inside one of them, with its branches; no path ever reaches the page", async () => {
    const p = page({ "agent.folders": folders });
    const home = await p.call("agent.folders", { computer: "Laptop" });
    expect(home).toEqual({ home: true, recent: [{ token: expect.any(String), name: "app", repository: true, branch: "fix" }], folders: [{ token: expect.any(String), name: "code" }], more: false });
    const app = await p.call("agent.folders", { computer: "Laptop", at: home.recent[0].token });
    expect(p.of("agent.folders")).toEqual([{ computer: "Laptop" }, { computer: "Laptop", root: "home/Laptop/code/app" }]);
    expect(app).toEqual({ folder: { token: expect.any(String), name: "app" }, up: expect.any(String), folders: [{ token: expect.any(String), name: "src" }], more: false, git: APP.git });
    expect(JSON.stringify([home, app])).not.toContain("home/");
  });

  test("a folder picked in this environment's own dialog opens the same way; one outside the home, a spent and an expired token ask to choose again", async () => {
    const p = page({ "agent.folders": () => ({ ...APP, root: "home/Studio/code/app" }) });
    const pick = (path: string) => p.tokens.issue(PART, path, "agent.start");
    const token = pick(join(homedir(), "code", "app"));
    expect((await p.call("agent.folders", { computer: "Studio", at: token })).folder.name).toBe("app");
    expect(p.of("agent.folders")).toEqual([{ computer: "Studio", root: "home/Studio/code/app" }]);
    const again = { refused: { about: "folder", why: "Choose the folder again." } };
    expect(await p.call("agent.folders", { computer: "Studio", at: token })).toEqual(again);
    const old = pick(join(homedir(), "code", "app"));
    p.later(6 * 60_000);
    expect(await p.call("agent.folders", { computer: "Studio", at: old })).toEqual(again);
    expect((await p.call("agent.folders", { computer: "Studio", at: pick("/opt/x") })).refused.about).toBe("folder");
    expect((await p.call("agent.folders", { computer: "Laptop", at: pick(join(homedir(), "code")) })).refused.why).toBe("That folder isn't on Laptop.");
  });
});

test("a private chat goes to an engine that has them, and to no older one, which would keep it", async () => {
  const start = (p: ReturnType<typeof page>, more: object = {}) => p.call("agent.start", { backend: "moss-code", computer: "Studio", chat: true, private: true, prompt: "Hi", ...more });
  const has = page({ "agent.start": () => ({ session: "agent_1" }) }, { privateChats: true });
  expect(await start(has)).toEqual({ session: "agent_1" });
  expect(has.of("agent.start")).toEqual([{ backend: "moss-code", computer: "Studio", chat: true, private: true, prompt: "Hi" }]);
  await expect(start(has, { chat: undefined })).rejects.toThrow("only a chat is private");
  const older = page({ "agent.start": () => ({ session: "agent_1" }) });
  expect((await start(older)).refused.why).toContain("older than private chats");
  expect(older.of("agent.start")).toEqual([]);
});

test("a folder of another environment for a session that is there: its token is good for that alone, once, and no path reaches the page", async () => {
  const p = page({ "agent.folders": folders, "session.addFolder": () => ({ ok: true }), "session.changeFolder": () => ({ ok: true }) }, { caps: ["sessions.work"], part: "moss/composer" });
  const home = await p.call("agent.folders", { computer: "Laptop", for: "session.addFolder" });
  const app = await p.call("agent.folders", { computer: "Laptop", for: "session.addFolder", at: home.recent[0].token });
  expect(JSON.stringify([home, app])).not.toContain("home/");
  expect(await p.call("session.addFolder", { id: "s_1", folder: app.folder.token })).toEqual({ name: "app" });
  expect(p.of("session.addFolder")).toEqual([{ id: "s_1", folder: "home/Laptop/code/app" }]);
  await expect(p.call("session.addFolder", { id: "s_1", folder: app.folder.token })).rejects.toThrow("choose it again");
  // The one it goes on in is chosen the same way.
  const next = await p.call("agent.folders", { computer: "Laptop", for: "session.addFolder", at: (await p.call("agent.folders", { computer: "Laptop", for: "session.addFolder" })).recent[0].token });
  expect([await p.call("session.changeFolder", { id: "s_1", folder: next.folder.token }), p.of("session.changeFolder")]).toEqual([{ name: "app" }, [{ id: "s_1", folder: "home/Laptop/code/app" }]]);
  // To start a session there takes what the new session page has.
  await expect(p.call("agent.folders", { computer: "Laptop" })).rejects.toThrow();
  const start = page({ "agent.folders": folders });
  const token = (await start.call("agent.folders", { computer: "Laptop" })).folders[0].token;
  expect(start.tokens.redeem(token, PART, "session.addFolder")).toBeUndefined();
});

test("a folder comes back, usable again, when its environment doesn't answer; one that is gone doesn't", async () => {
  let answer: Answer = no("environment", "Laptop can't be reached now.", "computer_offline");
  const p = page({ "agent.folders": (x) => answer(x) });
  const at = () => p.tokens.issue(PART, "home/Laptop/code/app", "agent.start");
  const off = await p.call("agent.folders", { computer: "Laptop", at: at() });
  expect(off).toEqual({ refused: { about: "environment", why: "Laptop can't be reached now.", folder: { token: expect.any(String), name: "app" } } });
  const gone = no("folder", "That folder isn't there any more.", "not_found");
  answer = folders;
  expect((await p.call("agent.folders", { computer: "Laptop", at: off.refused.folder.token })).folder.name).toBe("app");
  answer = gone;
  expect(await p.call("agent.folders", { computer: "Laptop", at: at() })).toEqual({ refused: { about: "folder", why: "That folder isn't there any more." } });
});

describe("a repository", () => {
  test("the list, the ones cloned already with their folder; a clone by name or address, its progress, its folder", async () => {
    const states = [{ state: "running", step: "downloading", percent: 40 }, { state: "done", existed: false, folder: { root: "home/Laptop/MOSS/app", name: "app", repository: true, branch: "main" } }];
    const p = page({ "agent.repositories": () => ({ signedIn: true, more: false, repositories: [{ repo: "acme/app", private: true, root: "home/Laptop/MOSS/app" }, { repo: "acme/b", private: false }] }), "agent.clone": () => ({ clone: "c1" }), "agent.cloneStatus": () => states.shift(), "agent.cloneStop": () => ({ ok: true }) });
    expect((await p.call("agent.repositories", { computer: "Laptop" })).repositories).toEqual([{ repo: "acme/app", private: true, folder: { token: expect.any(String), name: "app", repository: true } }, { repo: "acme/b", private: false }]);
    for (const repo of ["acme/b", "https://github.com/acme/b", "github.com/acme/b.git/", "git@github.com:acme/b.git"]) expect(await p.call("agent.clone", { computer: "Laptop", repo })).toEqual({ clone: "c1" });
    expect(p.of("agent.clone")).toEqual(Array(4).fill({ computer: "Laptop", repo: "acme/b" }));
    expect((await p.call("agent.clone", { computer: "Laptop", repo: "https://example.com/acme/b" })).refused.about).toBe("clone");
    expect(await p.call("agent.cloneStatus", { computer: "Laptop", clone: "c1" })).toEqual({ state: "running", step: "downloading", percent: 40 });
    expect(await p.call("agent.cloneStatus", { computer: "Laptop", clone: "c1" })).toEqual({ state: "done", folder: { token: expect.any(String), name: "app", repository: true, branch: "main" } });
    expect(await p.call("agent.cloneStop", { computer: "Laptop", clone: "c1" })).toEqual({ ok: true });
  });
});

describe("a start", () => {
  const start = (p: ReturnType<typeof page>, more: object = {}, root = "home/Laptop/code/app") => p.call("agent.start", { backend: "moss-code", computer: "Laptop", root: p.tokens.issue(PART, root, "agent.start"), ...more });

  test("on the environment it names, in the folder itself or in a worktree of its own, with the first words", async () => {
    const p = page({ "agent.start": () => ({ session: "agent_1" }) });
    expect(await start(p, { prompt: "Go" })).toEqual({ session: "agent_1" });
    await start(p, { worktree: {} });
    await start(p, { worktree: { base: "main" } });
    const base = { backend: "moss-code", computer: "Laptop", root: "home/Laptop/code/app" };
    expect(p.of("agent.start")).toEqual([{ ...base, prompt: "Go" }, { ...base, worktree: {} }, { ...base, worktree: { base: "main" } }]);
    expect(p.shown).toEqual(["agent_1", "agent_1", "agent_1"]);
  });

  test("started where it can't be opened from yet: the page gets the sentence, and no tab of it is shown", async () => {
    const note = "Laptop can't be reached now, and your session was started there. It is in your list when it is back.", p = page({ "agent.start": () => ({ session: "agent_1", note }) });
    expect(await start(p, { prompt: "Go" })).toEqual({ session: "agent_1", note });
    expect(p.shown).toEqual([]);
  });

  test("a chat works in a folder of its own; its files go after it as any session's", async () => {
    const p = page({ "agent.start": () => ({ session: "agent_1" }) });
    expect(await p.call("agent.start", { backend: "moss-code", computer: "Studio", chat: true, prompt: "Hi" })).toEqual({ session: "agent_1" });
    expect(p.of("agent.start")).toEqual([{ backend: "moss-code", computer: "Studio", chat: true, prompt: "Hi" }]);
    await expect(p.call("agent.start", { backend: "moss-code", computer: "Studio", chat: true, worktree: {} })).rejects.toThrow("a chat works in no worktree");
  });

  test("a folder the person chose for a chat is given to it before the first words; one that can't be given leaves them unsent", async () => {
    const p = page({ "agent.start": () => ({ session: "agent_1" }), "session.addFolder": () => ({ ok: true }), "session.send": () => ({ seq: 1 }) });
    const chat = (q: typeof p) => q.call("agent.start", { backend: "moss-code", computer: "Studio", chat: true, prompt: "What is in it?", root: q.tokens.issue(PART, "home/Studio/docs", "agent.start") });
    expect(await chat(p)).toEqual({ session: "agent_1" });
    expect(p.sent.map((s) => s[0]).filter((m) => m !== "agent.options")).toEqual(["agent.start", "session.addFolder", "session.send"]);
    expect(p.of("agent.start")).toEqual([{ backend: "moss-code", computer: "Studio", chat: true }]);
    expect(p.of("session.addFolder")).toEqual([{ id: "agent_1", folder: "home/Studio/docs" }]);
    const q = page({ "agent.start": () => ({ session: "agent_1" }), "session.addFolder": no(undefined, "That folder isn't there any more."), "session.send": () => ({ seq: 1 }) });
    expect(await chat(q)).toMatchObject({ session: "agent_1", unsent: expect.any(String) });
    expect(q.of("session.send")).toEqual([]);
  });

  test("pictures and files go with the first words, right after the start; a large file in pieces", async () => {
    const pieces: string[] = [];
    const p = page({ "agent.start": () => ({ session: "agent_1" }), "session.stageImage": () => ({ path: "/staged/1.png" }), "session.putFile": (x) => { pieces.push(`${x.name ?? x.upload}:${Buffer.from(x.dataBase64, "base64").length}:${x.last}`); return { upload: "u1", ...(x.last ? { path: "home/Laptop/.moss-received/agent_1/log.txt" } : {}) }; }, "session.send": () => ({ seq: 1 }) });
    expect(await start(p, { prompt: "See", images: [{ mediaType: "image/png", data: new Uint8Array([1]) }], files: [{ name: "log.txt", data: new Uint8Array(3 * 1024 * 1024 + 5) }] })).toEqual({ session: "agent_1" });
    expect(p.of("agent.start")[0].prompt).toBeUndefined();
    expect(pieces).toEqual(["log.txt:3145728:false", "u1:5:true"]);
    expect(p.of("session.send")).toEqual([{ id: "agent_1", message: { text: "See [Image #1] [File #1]", clientMessageId: expect.any(String), images: [{ n: 1, path: "/staged/1.png" }], files: [{ n: 1, path: "home/Laptop/.moss-received/agent_1/log.txt" }] } }]);
  });

  test("a message that doesn't go after the session started says so, with the session", async () => {
    const p = page({ "agent.start": () => ({ session: "agent_1" }), "session.putFile": no("message", "A program isn't sent.") });
    expect(await start(p, { files: [{ name: "x", data: new Uint8Array([1]) }] })).toEqual({ session: "agent_1", unsent: "A program isn't sent." });
  });

  test("a refusal says what it is about, and gives the folder back where it can be used again", async () => {
    const cases: [Answer, object][] = [
      [no("environment", "Laptop can't be reached now.", "computer_offline"), { about: "environment", why: "Laptop can't be reached now.", folder: { token: expect.any(String), name: "app" } }],
      [no("worktree", "main isn't there any more."), { about: "worktree", why: "main isn't there any more.", folder: { token: expect.any(String), name: "app" } }],
      [no("folder", "That folder isn't there any more.", "not_found"), { about: "folder", why: "That folder isn't there any more." }],
      [no(undefined, "stack trace", "failed"), { about: "agent", why: "The session didn't start.", folder: { token: expect.any(String), name: "app" } }],
    ];
    for (const [answer, refused] of cases) expect(await start(page({ "agent.start": answer }))).toEqual({ refused });
    const p = page({ "agent.start": () => ({ session: "agent_1" }) });
    expect(await start(p, { images: [{ mediaType: "image/png", data: new Uint8Array(6_200_000) }] })).toEqual({ refused: { about: "message", why: "A picture can be at most 5.8 MB." } });
    expect((await start(p, { files: Array(9).fill({ name: "a", data: new Uint8Array([1]) }) })).refused.about).toBe("message");
    expect(p.of("agent.start")).toEqual([]);
  });

  test("takes the person's press; pictures take the right to send; an installed plugin's part names no environment", async () => {
    await expect(start(page({}, { gesture: false }))).rejects.toThrow("only right after the user's own");
    await expect(start(page({}, { caps: ["sessions.start"] }), { images: [{ mediaType: "image/png", data: new Uint8Array([1]) }] })).rejects.toThrow("user.send");
    const other = page({}, { part: "acme-panel" });
    await expect(other.call("agent.folders", { computer: "Laptop" })).rejects.toThrow("MOSS Code's own");
    await expect(other.call("agent.start", { backend: "codex", computer: "Laptop", root: "x" })).rejects.toThrow("not computer");
  });
});

test("the library's own folder is a start folder like any other; without one it is said", async () => {
  let root: string | undefined = "home/Studio/MOSS/Library";
  const p = page({ "library.own": () => ({ folder: "MOSS/Library", ...(root === undefined ? {} : { root }) }), "agent.folders": (x: { root: string }) => ({ root: x.root, name: "Library", parent: "home/Studio/MOSS", folders: [], more: false }) });
  const got = await p.call("agent.folders", { computer: "Studio", library: true });
  expect([got.folder.name, JSON.stringify(got).includes("home/"), p.of("agent.folders")]).toEqual(["Library", false, [{ computer: "Studio", root: "home/Studio/MOSS/Library" }]]);
  expect((await p.call("agent.folders", { computer: "Laptop", library: true })).refused.why).toBe("That folder isn't on Laptop.");
  root = undefined;
  expect((await p.call("agent.folders", { computer: "Studio", library: true })).refused.why).toBe("The library has no folder here yet.");
});

test("a folder dropped on the app's icon is a start folder by the app's name for it, no path reaches the page; one it doesn't hold is none, one outside the home is said", async () => {
  const p = page({ "agent.folders": () => ({ ...APP, root: "home/Studio/code/app" }) }, { handed: { "1": join(homedir(), "code", "app"), "2": "/opt/x" } });
  const got = await p.call("agent.folders", { computer: "Studio", handed: "1" });
  expect([got.folder.name, JSON.stringify(got).includes("home/"), p.of("agent.folders")]).toEqual(["app", false, [{ computer: "Studio", root: "home/Studio/code/app" }]]);
  expect(await p.call("agent.folders", { computer: "Studio", handed: "7" })).toEqual({ folders: [], more: false });
  expect((await p.call("agent.folders", { computer: "Studio", handed: "2" })).refused.about).toBe("folder");
});
