// The one door between the person's environments (links/one-door.ts): where a call runs.
import { describe, expect, test } from "bun:test";
import { carried, LIVES, MOSS_METHODS, type Caller } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import { MethodError } from "../../rpc/handler";
import { OlderPlace } from "../../agents/older-place";
import { OneDoor, pagesWhere } from "../one-door";
import { startedId } from "../../agents/started-id";
import { actHere } from "../../sessions/kept-there";
import { toMethodError } from "../../rpc/handler";
import { refusalOf } from "../../settings-list/bot-tools";

const APP: Caller = { kind: "user", client: "app" };
const PHONE: Caller = { kind: "user", client: "ios", device: "phone" };
const FAR = "agent_far";

/** An environment that keeps every session but `agent_far`, which is Laptop's. */
function setup(answer: (method: string, computer: string) => unknown = () => ({ ok: true }), mayStart = true, o: { others?: string[]; up?: string[]; library?: string } = {}) {
  const went: unknown[] = [], settled: string[] = [];
  const door = new OneDoor({
    listMs: 50, routineHere: (id) => id === "r_here", library: () => o.library,
    there: () => ({ others: () => o.others ?? [], linked: (c: string) => (o.up ?? o.others ?? []).includes(c), acts: (id: string) => (id === FAR ? "Laptop" : undefined), botAt: (id: string) => (id === FAR ? "Laptop" : undefined), runsBot: (bot: string) => (bot === "luna" ? "Laptop" : undefined), settled: async (id: string) => { settled.push(id); }, act: async (keeper: string, call: { method: string }) => { went.push([keeper, call]); return answer(call.method, keeper); } }) as never,
    phoneMay: () => mayStart,
  });
  const press = (method: string, params: unknown, caller = APP, here: () => unknown = () => "here") => door.through(method, params, caller, here);
  return { press, went, settled };
}

describe("the one door", () => {
  const all = [...LIVES.keys()].flatMap((m) => { const l = carried(m); return l?.key === undefined || l.of !== "session" || l.first !== undefined ? [] : [[m, l.key] as const]; });

  test("every call it carries runs where the session is kept, as it was made; the same call for one kept here runs here", async () => {
    const { press, went } = setup(() => { throw new ContractError("computer_offline", "said there"); });
    for (const [method, key] of all) {
      const there = press(method, { [key]: FAR, more: 1 });
      // A read has what is known here to fall back on; a press says what that environment said.
      if (carried(method)!.elseHere === true) expect(await there).toBe("here"); else await expect(there).rejects.toThrow("said there");
      expect(went.pop()).toEqual(["Laptop", { method, params: { [key]: FAR, more: 1 }, ...(LIVES.get(method)!.once === true ? { once: expect.stringMatching(/^[0-9a-f]{24}$/) } : {}) }]);
      expect(await press(method, { [key]: "agent_here" })).toBe("here");
    }
    expect(went).toEqual([]);
  });

  test("a read that environment failed at stands as its answer, and none of what it threw is MOSS's to repeat", async () => {
    const host = { get: () => ({ kind: "coding" }), keptHere: () => true } as never;
    const there = { others: () => ["Laptop"], linked: () => true, settled: async () => {}, acts: () => undefined, act: () => actHere({ host, method: () => async () => { throw toMethodError(new Error("EACCES: permission denied, open '/x/y'")); }, self: () => ({ name: "Laptop", level: "ask" }) },
      { method: "projects.get", params: { id: FAR } }, "laptop0000000000000a") };
    const door = new OneDoor({ projectAt: () => "Laptop", phoneMay: () => true, there: () => there as never });
    const err = await door.through("projects.get", { id: FAR }, APP, () => "here").then(() => "answered from here", (e: unknown) => e);
    expect(refusalOf(err)).toBeUndefined();
    expect((err as MethodError).message).toContain("EACCES");
  });

  test("a routine the person makes is made where that bot runs", async () => {
    const { press, went } = setup();
    const made = (bot: string) => ({ bot, name: "Brief", schedule: "every 1d", instructions: "Do it." });
    expect([await press("routine.create", made("luna")), await press("routine.create", made("alpha")), went]).toEqual([{ ok: true }, "here", [["Laptop", { method: "routine.create", params: made("luna") }]]]);
  });

  test("what can start a routine is asked where that bot runs; an older MOSS there doesn't know the call, and what is here isn't offered in its place", async () => {
    const { press, went } = setup();
    expect([await press("routine.starts", { bot: "luna" }), await press("routine.starts", { bot: "alpha" }), went]).toEqual([{ ok: true }, "here", [["Laptop", { method: "routine.starts", params: { bot: "luna" } }]]]);
    const older = setup(() => { throw new OlderPlace("refused", "Laptop's MOSS is older"); });
    await expect(older.press("routine.starts", { bot: "luna" })).rejects.toThrow("Laptop's MOSS is older");
  });

  test("the person's message is looked at here first, and its handler sends it on", async () => {
    const { press, went } = setup();
    expect([await press("session.send", { id: FAR, message: { text: "Go", clientMessageId: "m1" } }), went]).toEqual(["here", []]);
  });

  test("a call that couldn't be done there is told of, and one that was isn't", async () => {
    let away = true;
    const failed: unknown[] = [];
    const door = new OneDoor({
      there: () => ({ others: () => [], linked: () => true, acts: () => undefined, settled: async () => {}, act: async () => { if (away) throw new ContractError("computer_offline", "Laptop is off"); return { ok: true }; } }) as never,
      where: { "session.interrupt": (id, keeper) => keeper ?? (id === "s_there" ? "Laptop" : undefined) },
      failed: { "session.interrupt": (d) => { failed.push(d); } },
    });
    const stop = (id: string) => door.through("session.interrupt", { id }, APP, () => "here");
    await expect(stop("s_there")).rejects.toThrow("Laptop is off");
    away = false;
    expect(await stop("s_there")).toEqual({ ok: true });
    expect(await stop("s_here")).toBe("here");
    expect(failed).toEqual([{ computer: "Laptop", params: { id: "s_there" } }]);
  });

  test("a page in a bot's conversation is opened where the bot runs, and Stop for a bot goes as it did", async () => {
    const there = { others: () => ["Laptop"], linked: () => true, acts: () => undefined, settled: async () => {}, botAt: (id: string) => (id === "b_far" ? "Laptop" : undefined), act: async (_c: string, call: { method: string }) => ({ there: call.method }) };
    const door = new OneDoor({ there: () => there as never, phoneMay: () => true, where: pagesWhere(() => there) });
    const run = (method: string, params: unknown) => door.through(method, params, PHONE, () => "here");
    for (const m of ["mcpApp.open", "mcpApp.request"]) expect([await run(m, { session: "b_far", callId: "c" }), await run(m, { session: "b_here", callId: "c" })]).toEqual([{ there: m }, "here"]);
    expect(await run("session.interrupt", { id: "b_far" })).toBe("here");
  });

  test("a refusal there is the answer, also of a read", async () => {
    const { press } = setup(() => { throw new ContractError("refused", "not this one"); });
    for (const [method, key] of all) await expect(press(method, { [key]: FAR })).rejects.toThrow("not this one");
  });

  test("one whose MOSS is older: the calls it still answers in its own way go on here, the others say so", async () => {
    const { press } = setup(() => { throw new OlderPlace("refused", "Laptop's MOSS is older"); });
    for (const [method, key] of all) { const l = carried(method)!, there = press(method, { [key]: FAR }); if (l.older !== undefined || l.elseHere === true) expect(await there).toBe("here"); else await expect(there).rejects.toThrow("older"); }
  });

  test("a call with a way of its own, one about this device and one that names nothing run here", async () => {
    const { press, went } = setup();
    for (const [method, lives] of LIVES) if (carried(method) === undefined) expect(await press(method, { [lives.key ?? "id"]: FAR })).toBe("here");
    expect(await press("models.list", {})).toBe("here");
    expect(went).toEqual([]);
  });

  test("only the person's own call is carried", async () => {
    const { press, went } = setup();
    for (const caller of [{ kind: "plugin", pluginId: "weather" }, { kind: "session", sessionId: "s_1" }, { kind: "peer", device: "laptop" }] as unknown as Caller[]) expect(await press("session.setModel", { id: FAR }, caller)).toBe("here");
    expect(went).toEqual([]);
  });

  test("a phone's call says it is a phone's; one that may not change a session here doesn't there", async () => {
    const may = setup();
    await may.press("session.setModel", { id: FAR }, PHONE);
    expect(may.went).toEqual([["Laptop", { method: "session.setModel", params: { id: FAR }, phone: true, by: { device: "phone", client: "ios" } }]]);
    const not = setup(undefined, false);
    await expect(not.press("session.setConfig", { id: FAR }, PHONE)).rejects.toBeInstanceOf(MethodError);
    expect(not.went).toEqual([]);
  });

  test("a session being handed over is asked for once it has settled", async () => {
    const { press, settled } = setup();
    await press("session.interrupt", { id: FAR });
    expect(settled).toEqual([FAR]);
  });

  test("connectors there: one that waits for a sign-in says so with no button here, as its browser is there", async () => {
    const { press } = setup(() => ({ total: 2, needSignIn: 1, items: [{ plugin: "acme/issues", name: "Issues", needSignIn: true, canSignIn: true }, { plugin: "acme/files", name: "Files", needSignIn: false, off: true }] }));
    expect(await press("session.connectors", { id: FAR })).toEqual({ total: 2, needSignIn: 1, items: [{ plugin: "acme/issues", name: "Issues", needSignIn: true }, { plugin: "acme/files", name: "Files", needSignIn: false, off: true }] });
  });

  const routine = (id: string, computer: string, state = "active") => ({ id, name: id, bot: "alpha", computer, file: `home/${computer}/.moss/routines/alpha/${id}.md`, triggers: [], level: "ask", state });

  test("a bot's routines: one list of every environment's, those that can't be asked are named, and each routine's calls go to where it runs", async () => {
    const { press, went } = setup((method, computer) => (method === "routine.list" ? (computer === "Laptop" ? { routines: [routine("r_far", "Laptop"), routine("r_here", "Laptop", "duplicate")] } : new Promise(() => {})) : { runs: [] }), true, { others: ["Attic", "Laptop", "Shed"], up: ["Laptop", "Shed"] });
    const here = () => ({ routines: [routine("r_here", "Studio")] });
    // Attic has no link; Shed's is up and it doesn't answer.
    expect(await press("routine.list", { bot: "alpha" }, APP, here)).toEqual({ routines: [routine("r_here", "Studio"), routine("r_far", "Laptop")], away: ["Attic", "Shed"] });
    went.length = 0;
    expect(await press("routine.runs", { id: "r_far" })).toEqual({ runs: [] });
    expect(went.filter((x) => (x as [string, { method: string }])[1].method !== "routine.list")).toEqual([["Laptop", { method: "routine.runs", params: { id: "r_far" } }]]);
    expect(await press("routine.runs", { id: "r_here" })).toBe("here");
    expect(await press("routine.runs", { id: "r_nobodys" })).toBe("here");
  });

  test("a call that names an environment runs there, whatever way its name is written; one for this one, or for one that isn't the person's, runs here", async () => {
    const { press, went } = setup(() => ({ ok: true }), true, { others: ["Laptop"] });
    for (const [method, lives] of LIVES) {
      if (carried(method)?.key === undefined || lives.of !== "environment") continue;
      // (Its handler here comes first, and goes there by itself.)
      if (lives.first !== undefined) { expect([method, await press(method, { [lives.key!]: "laptop" }), went]).toEqual([method, "here", []]); continue; }
      expect(await press(method, { id: "r1", [lives.key!]: "laptop" })).toEqual({ ok: true });
      expect(went.pop()).toEqual(["Laptop", { method, params: { id: "r1", [lives.key!]: "laptop" }, ...(lives.once === true ? { once: expect.stringMatching(/^[0-9a-f]{24}$/) } : {}) }]);
      for (const name of ["Studio", "Nobody"]) expect(await press(method, { [lives.key!]: name })).toBe("here");
    }
    expect(went).toEqual([]);
  });

  test("a routine shows while its environment is off, as it last was, after a restart too, and a press says it can't be reached", async () => {
    let kept: unknown;
    const up = ["Laptop"], here = () => ({ routines: [] });
    const start = () => new OneDoor({ listMs: 50, routineHere: () => false, routines: { read: () => kept, write: (v) => { kept = JSON.parse(JSON.stringify(v)); } }, there: () => ({
      others: () => ["Laptop"], linked: (c: string) => up.includes(c), settled: async () => {}, acts: () => undefined,
      act: async (_c: string, call: { method: string }, thing: string) => { if (up.length === 0) throw new ContractError("computer_offline", `Laptop can't be reached now, and this ${thing} is there.`); return call.method === "routine.list" ? { routines: [routine("r_far", "Laptop")] } : { runs: [] }; },
    }) as never });
    await start().through("routine.list", {}, APP, here);
    up.length = 0;
    const again = start();
    expect(await again.through("routine.list", { bot: "alpha" }, APP, here)).toEqual({ routines: [routine("r_far", "Laptop")], away: ["Laptop"] });
    expect(await again.through("routine.list", { bot: "bravo" }, APP, here)).toEqual({ routines: [], away: ["Laptop"] });
    await expect(again.through("routine.runNow", { id: "r_far" }, APP, () => "here")).rejects.toThrow("Laptop can't be reached now, and this routine is there.");
  });

  test("a routine nobody listed yet is found by asking; a phone that isn't paired with a key changes none there", async () => {
    const answer = (method: string) => (method === "routine.list" ? { routines: [routine("r_far", "Laptop")] } : { session: "s_run0001" });
    const w = setup(answer, true, { others: ["Laptop"] });
    expect(await w.press("routine.runNow", { id: "r_far" }, PHONE)).toEqual({ session: "s_run0001" });
    expect(w.went.at(-1)).toEqual(["Laptop", { method: "routine.runNow", params: { id: "r_far" }, phone: true, by: { device: "phone", client: "ios" } }]);
    const not = setup(answer, false, { others: ["Laptop"] });
    for (const m of ["routine.runNow", "routine.get", "routine.edit"]) await expect(not.press(m, { bot: "alpha", id: "r_far" }, PHONE)).rejects.toBeInstanceOf(MethodError);
    // (Asked before anything goes anywhere, and for one that is here as well.)
    expect(not.went).toEqual([]);
    await expect(not.press("session.setConfig", { id: "agent_here" }, PHONE)).rejects.toThrow("this phone isn't paired with an answer key any more, so it can't change a session's mode here");
  });

  test("a start goes there with what this environment knows and who it is for, once under an id of its own; done, what is left here is done, and a refusal leaves nothing", async () => {
    const went: Record<string, unknown>[] = [], left: unknown[] = [];
    let no: Error | undefined;
    const door = new OneDoor({
      phoneMay: () => true, along: { "agent.folders": () => ({ recent: ["home/Laptop/shop"] }) }, done: { "agent.start": ({ computer, answer, named }) => { left.push([computer, answer, named]); } },
      there: () => ({ others: () => ["Laptop"], linked: () => true, settled: async () => {}, acts: () => undefined, act: async (_c: string, call: Record<string, unknown>) => { went.push(call); if (no !== undefined) throw no; return { session: "agent_new" }; } }) as never,
    });
    await door.through("agent.folders", { computer: "Laptop" }, APP, () => "here");
    expect(went.pop()).toEqual({ method: "agent.folders", params: { computer: "Laptop", recent: ["home/Laptop/shop"] } });
    const by = { session: "agent_asks", atMost: "ask" } as const, named = { title: "Tests" };
    expect(await door.through("agent.start", { computer: "Laptop" }, APP, () => "here", { by, named })).toEqual({ session: "agent_new" });
    expect(went.pop()).toEqual({ method: "agent.start", params: { computer: "Laptop" }, once: expect.stringMatching(/^[0-9a-f]{24}$/), startedBy: by, named });
    expect(left).toEqual([["Laptop", { session: "agent_new" }, named]]);
    no = new ContractError("refused", "no such agent", { about: "agent" });
    await expect(door.through("agent.start", { computer: "Laptop" }, APP, () => "here")).rejects.toMatchObject({ message: "no such agent", data: { about: "agent" } });
    expect(left).toHaveLength(1);
  });

  test("the same words pressed again after that environment couldn't be reached are the same start; other words, and the same ones once it is listed or was answered, are a new one", async () => {
    const ids: string[] = [], listed = new Set<string>();
    let away = true;
    const door = new OneDoor({ phoneMay: () => true, listed: (id) => listed.has(id), there: () => ({ others: () => ["Laptop"], linked: () => true, settled: async () => {}, acts: () => undefined, act: async (_c: string, call: { once: string }) => { ids.push(call.once); if (away) throw new ContractError("computer_offline", "Laptop can't be reached now."); return { session: "agent_new" }; } }) as never });
    const press = (prompt: string) => door.through("agent.start", { computer: "Laptop", prompt }, APP, () => "here").catch(() => undefined);
    await press("Go"); await press("Go"); await press("Stop"); await press("Go");
    expect([ids[1], ids[2] === ids[0], ids[3]]).toEqual([ids[0]!, false, ids[0]!]);
    listed.add(startedId(ids[0]!));
    await press("Go");
    expect(ids[4]).not.toBe(ids[0]!);
    away = false;
    await press("Go"); await press("Go");
    expect([ids[5] === ids[4], ids[6] === ids[5]]).toEqual([true, false]);
  });

  test("search by what was said: every environment's hits, newest first, each session once, and who couldn't be asked", async () => {
    const hit = (session: string, at: number, text: string) => ({ session, seq: 1, at, by: "agent", text });
    const { press } = setup(() => ({ hits: [hit("agent_two", 9, "new"), hit("agent_one", 5, "theirs")], old: [], reading: true, cut: false }), true, { others: ["Attic", "Laptop"], up: ["Laptop"] });
    const here = () => ({ hits: [hit("agent_one", 3, "a copy"), hit("agent_zero", 7, "mine")], old: [{ id: "o1", at: 1 }], reading: false, cut: false });
    expect(await press("session.search", { query: "oak" }, APP, here)).toEqual({ hits: [hit("agent_two", 9, "new"), hit("agent_zero", 7, "mine"), hit("agent_one", 5, "theirs")], old: [{ id: "o1", at: 1 }], reading: true, cut: false, away: ["Attic"] });
    expect(((await press("session.search", { query: "oak", limit: 1 }, APP, here)) as { hits: unknown[] }).hits).toHaveLength(1);
  });

  test("the library's calls run on the main environment, and what is known here answers while it is away or its MOSS older; nothing is deleted then", async () => {
    const params = { ids: ["file_1"] }, calls = ["library.files", "library.space", "library.remove"];
    const main = setup(() => ({ ok: true }), true, { library: "Studio" });
    for (const m of calls) { expect(await main.press(m, params)).toEqual({ ok: true }); expect(main.went.pop()).toEqual(["Studio", { method: m, params }]); }
    for (const m of calls) expect(await setup().press(m, params)).toBe("here");
    for (const err of [new ContractError("computer_offline", "Studio is away"), new OlderPlace("refused", "Studio is older")]) {
      const press = setup(() => { throw err; }, true, { library: "Studio" }).press;
      expect([await press("library.files", params), await press("library.space", {})]).toEqual(["here", "here"]);
      await expect(press("library.remove", params)).rejects.toThrow("Studio is");
    }
    await expect(setup(() => { throw new ContractError("refused", "read only there"); }, true, { library: "Studio" }).press("library.remove", params)).rejects.toThrow("read only there");
  });

  test("every list it carries has a way to be joined", async () => {
    const { press } = setup();
    for (const [method] of LIVES) if (carried(method)?.all === true) expect(await press(method, {}, APP, () => ({ routines: [], hits: [], old: [], reading: false, cut: false }))).toBeObject();
  });

  test("the calls it carries are the person's", () => {
    for (const [method] of all) expect(MOSS_METHODS.get(method)!.roles.some((r) => r === "app" || r === "cli" || r === "remote")).toBe(true);
  });
});
