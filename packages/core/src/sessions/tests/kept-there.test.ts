// Which of the person's environments keeps a session, and what they do with it there (`KeptThere`): every door of theirs asks this one part.
import { OlderPlace } from "../../agents/older-place";
import { expect, test } from "bun:test";
import { ContractError } from "../../contracts/common";
import { DEVICES_METHODS } from "@waifucave/moss-protocol";
import { AnyPlace } from "../../agents/places";
import { SystemClock } from "../../clock/system-clock";
import { makeLinkCluster } from "../../links/testing";
import { toMethodError } from "../../rpc/handler";
import { failureOf, refusalOf } from "../../settings-list/bot-tools";
import { actHere, KeptThere, SessionLists, type KeptThereOptions } from "../kept-there";

const SESSIONS: Record<string, { kind: string; computer: string }> = {
  c_here: { kind: "coding", computer: "Studio" }, c_there: { kind: "coding", computer: "Laptop" }, a_there: { kind: "agent", computer: "Laptop" }, t_there: { kind: "side-thread", computer: "Laptop" },
};
const host = { get: (id: string) => SESSIONS[id], runsElsewhere: (id: string) => SESSIONS[id]?.computer === "Laptop" } as unknown as KeptThereOptions["host"];
const sent: unknown[] = [];
const part = (ask?: KeptThereOptions["ask"]) => new KeptThere({ host, send: async (...m) => { sent.push(m); return { seq: 3 }; }, ...(ask === undefined ? {} : { ask }) });
const why = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);

test("a session kept here is nobody else's; one kept there is that environment's, and what is done with it is done there, a bot's agent as a coding session", () => {
  const p = part(async () => ({}));
  expect(["c_here", "c_there", "a_there", "t_there", "c_none"].map((id) => [p.keeper(id), p.acts(id)])).toEqual([[undefined, undefined], ["Laptop", "Laptop"], ["Laptop", "Laptop"], ["Laptop", undefined], [undefined, undefined]]);
});

test("a reaction in a bot's conversation is done where the bots run, and nowhere else", async () => {
  const bots = (here: boolean) => ({ get: () => ({ kind: "bot", computer: here ? "Studio" : "Laptop" }), runsElsewhere: () => !here, runsNowHere: () => here, keptHere: () => false }) as never;
  const ask = async () => ({});
  expect([true, false].map((here) => new KeptThere({ host: bots(here), send: async () => ({ seq: 1 }), ask }).botAt("b_alpha"))).toEqual([undefined, "Laptop"]);
  const act = (here: boolean, method: string) => actHere({ host: bots(here), method: () => async () => ({ seq: 4 }) }, { method, params: { id: "b_alpha", message: "m1-aaaaa", emoji: null } }, "laptop0000000000000a");
  expect(await act(true, "session.react")).toEqual({ seq: 4 });
  expect(await why(act(false, "session.react"))).toBe("That session isn't here.");
  // Everything else stays a coding session's alone.
  expect(await why(act(true, "session.setModel"))).toBe("That session isn't here.");
});

test("where no environment can be asked only a message goes there", async () => {
  const p = part();
  expect([p.asks, p.keeper("c_there"), p.acts("c_there")]).toEqual([false, "Laptop", undefined]);
  expect(await p.send("Laptop", "c_there", { text: "Hello" } as never, { text: "Hello" } as never)).toEqual({ seq: 3 });
  expect(sent.at(-1)).toEqual(["Laptop", "c_there", { text: "Hello" }, { text: "Hello" }]);
  expect(await why(p.act("Laptop", { method: "session.setModel", params: { id: "c_there" } }))).toBe("This environment has no way to ask Laptop.");
});

test("the person's calls go by the one door, a file is asked for by its place; an environment that is away is said in a sentence, and its own refusal stays as it says it", async () => {
  const asked: unknown[] = [];
  const p = part(async (computer, call, params) => { asked.push([computer, call, params]); return { path: "/laptop/one.png" }; });
  await p.act("Laptop", { method: "session.setModel", params: { id: "c_there" }, phone: true });
  expect(await p.picture("Laptop", { id: "c_there", mediaType: "image/png", dataBase64: "AA==" })).toBe("/laptop/one.png");
  await p.askFile("Laptop", { id: "c_there", name: "notes.md" } as never);
  expect(asked).toEqual([
    ["Laptop", "session.act", { method: "session.setModel", params: { id: "c_there" }, phone: true }],
    ["Laptop", "session.act", { method: "session.stageImage", params: { id: "c_there", mediaType: "image/png", dataBase64: "AA==" } }],
    ["Laptop", "session.file", { id: "c_there", name: "notes.md" }],
  ]);
  const act = { method: "session.setModel", params: { id: "c_there" } };
  expect(await why(part(async () => { throw new ContractError("computer_offline", "Laptop can't be reached now."); }).act("Laptop", act))).toBe("Laptop can't be reached now, and this session is there. Try again when it is back.");
  const out = new KeptThere({ host, send: async () => ({ seq: 3 }), ask: async () => { throw new ContractError("computer_offline", "Laptop can't be reached now."); }, out: () => true });
  expect(await why(out.act("Laptop", act))).toBe("Laptop isn't one of your environments any more, and this session is there.");
  expect(await why(part(async () => { throw new ContractError("refused", "The model isn't there."); }).act("Laptop", act))).toBe("The model isn't there.");
});

test("what a handler there threw stands as that environment's refusal, with no words of MOSS's to repeat", async () => {
  const here = { get: () => ({ kind: "coding" }), keptHere: () => true } as never;
  const thrown = (err: Error) => actHere({ host: here, method: () => async () => { throw toMethodError(err); }, self: () => ({ name: "Studio", level: "ask" }) },
    { method: "session.setModel", params: { id: "c_here0000", model: "m" } }, "laptop0000000000000a").catch((e: unknown) => [(e as ContractError).code, (e as ContractError).detail?.["said"]]);
  expect(await thrown(new Error("EACCES: permission denied, open '/x/y'"))).toEqual(["refused", ""]);
  expect(await thrown(new ContractError("refused", "The model isn't there."))).toEqual(["refused", undefined]);
});

/** What comes back of an error a handler there threw, as the one who says it reads it. */
const carriedBack = async (err: Error): Promise<unknown> => actHere({ host: { get: () => ({ kind: "coding" }), keptHere: () => true } as never, method: () => async () => { throw toMethodError(err); }, self: () => ({ name: "Studio", level: "ask" }) },
  { method: "session.setModel", params: { id: "c_here0000", model: "m" } }, "laptop0000000000000a").catch((e: unknown) => e);

test("a coded error marked as none of MOSS's words there stays so here", async () => {
  const written = "GET https://api.example.test/?key=sample-key-123 failed";
  expect(refusalOf(await carriedBack(new ContractError("refused", written, { said: "" })))).toBeUndefined();
  expect(refusalOf(await carriedBack(new ContractError("refused", "voice is only partly removed: the store is locked", { said: "voice is only partly removed." })))).toBe("voice is only partly removed.");
});

test("a call there that was lost in flight may have been done here too", async () => {
  expect(failureOf(await carriedBack(new ContractError("computer_offline", "Laptop can't be reached now.", { lostInFlight: true })))).toBe("It may have been done: Laptop can't be reached now.");
});

test("a change carried there whose link drops mid-call may have been done, by the real way there", async () => {
  const c = await makeLinkCluster(["studio", "laptop"], { clock: new SystemClock() });
  try {
    const studio = c.devices.get("studio")!, laptop = c.devices.get("laptop")!;
    let heard = false;
    laptop.transport.handle(DEVICES_METHODS.linkAgentPlace.name, () => { heard = true; return new Promise(() => {}); });
    const places = new AnyPlace({ self: () => "studio", link: { registry: studio.registry, transport: studio.transport } } as never);
    const kept = new KeptThere({ host, send: async () => ({ seq: 1 }), ask: (computer, call, params) => places.ask(computer, call, params as never) });
    const carried = kept.carry("laptop", "settings.set", { id: "appearance.theme", value: "dark" }, async () => "older").catch((e: unknown) => e as ContractError);
    for (let i = 0; !heard && i < 500; i++) await Bun.sleep(10);
    await laptop.transport.close();
    const err = (await carried) as ContractError;
    expect([err.code, err.detail?.["lostInFlight"]]).toEqual(["computer_offline", true]);
  } finally {
    await c.close();
  }
});

test("a call asked for once more keeps that the first try had gone out, though the second never left", async () => {
  let tries = 0;
  const p = part(async () => { throw new ContractError("computer_offline", "Laptop can't be reached now.", tries++ === 0 ? { lostInFlight: true } : undefined); });
  const err = await p.act("Laptop", { method: "session.setModel", params: { id: "c_there" }, once: "a".repeat(24) } as never).catch((e: unknown) => e);
  expect([tries, (err as ContractError).detail?.["lostInFlight"]]).toEqual([2, true]);
});

test("an answer lost in flight stays marked as one that may have been done", async () => {
  const lost = async () => { throw new ContractError("computer_offline", "Laptop can't be reached now.", { lostInFlight: true }); };
  const err = await part(lost).act("Laptop", { method: "session.setModel", params: { id: "c_there" } }).catch((e: unknown) => e);
  expect((err as ContractError).detail?.["lostInFlight"]).toBe(true);
});

test("one whose MOSS is older takes a picture and a file's pieces, and deletes, by the calls it knows", async () => {
  const asked: string[] = [];
  const p = part(async (_computer, call, params) => {
    if (call === "session.act") throw new OlderPlace("refused", "Laptop's MOSS is older");
    asked.push(`${call} ${String(params["id"])}`);
    return call === "file.put" ? { upload: "u1", path: "home/Laptop/plan.txt" } : { path: "/laptop/one.png" };
  });
  expect(await p.picture("Laptop", { id: "c_there", mediaType: "image/png", dataBase64: "AA==" })).toBe("/laptop/one.png");
  expect(await p.file("Laptop", "c_there", { path: import.meta.path, name: "plan.txt" }).catch((e: Error) => e.message)).toBe("home/Laptop/plan.txt");
  await p.delete("Laptop", "c_there");
  expect(asked).toEqual(["picture.put c_there", "file.put c_there", "session.delete c_there"]);
});

test("a phone's call carried here is the phone's own where this environment knows it, refused where it isn't one of the person's devices, or isn't named", async () => {
  const phone = "phone00000000000000a", laptop = "laptop0000000000000a", callers: unknown[] = [];
  const records: Record<string, { kind: string; revokedAt?: number; publicKey?: string; answerKey?: { publicKey: string } }> = { [phone]: { kind: "phone", publicKey: "k", answerKey: { publicKey: "a" } }, keyless00000000000000: { kind: "phone", publicKey: "k" }, gone0000000000000000: { kind: "phone", revokedAt: 5 }, tower000000000000000: { kind: "desktop" } };
  const here = { get: () => ({ kind: "coding" }), keptHere: () => true } as never;
  const act = (method: string, by?: object) => actHere({
    host: here, method: () => async (_p, ctx) => { callers.push([ctx.caller, ctx.from]); return { ok: true }; }, self: () => ({ name: "Studio", level: "ask" }), record: (id) => records[id] as never,
  }, { method, params: { id: "c_here0000", session: "c_here0000", model: "m" }, phone: true, ...(by === undefined ? {} : { by }) }, laptop);
  expect(await act("session.setModel", { device: phone, client: "android" })).toEqual({ ok: true });
  expect(callers.pop()).toEqual([{ kind: "user", client: "android", device: phone }, { device: laptop, phone: true }]);
  // What asks for a paired phone (`Lives.paired`) asks this environment's own record of it.
  expect(await act("session.setConfig", { device: phone, client: "ios" })).toEqual({ ok: true });
  expect(await why(act("session.setConfig", { device: "keyless00000000000000", client: "ios" }))).toBe("this phone isn't paired with an answer key any more, so it can't change a session's mode here");
  for (const by of [{ device: "gone0000000000000000", client: "ios" }, { device: "tower000000000000000", client: "ios" }, { device: "nobody00000000000000", client: "ios" }, undefined]) expect(await why(act("session.setModel", by))).toBe("Studio doesn't have this phone among your devices, so it takes nothing from it.");
  expect(await act("terminal.join", { device: phone, client: "ios" })).toEqual({ ok: true });
  expect(callers.pop()).toEqual([{ kind: "user", client: "ios", device: phone }, { device: laptop, phone: true }]);
  expect(await why(act("terminal.join", { device: "keyless00000000000000", client: "ios" }))).toBe("this phone isn't paired with an answer key any more, so it can't join a terminal here");
  // What a phone can't press at all it can't press through another environment, known or not.
  expect(await why(act("session.putFile", { device: phone, client: "ios" }))).toBe("It takes a file by its place on the disk of the environment it is pressed at. A phone sends the bytes (session.stageFile).");
  expect(callers).toHaveLength(1);
});

test("a bot's own conversation is stopped from another environment where it runs, and nothing else of it is done from there", async () => {
  const act = (method: string, id = "b_here0000", keeps = true) => actHere({
    host: { get: (s: string) => (s === "b_here0000" ? { kind: "bot" } : undefined), keptHere: () => keeps } as never, method: () => async () => ({ ok: true }), self: () => ({ name: "Studio", level: "ask" }),
  }, { method, params: { id, model: "m" } }, "laptop0000000000000a");
  expect(await act("session.interrupt")).toEqual({ ok: true });
  expect(await why(act("session.setModel"))).toBe("That session isn't here.");
  expect(await why(act("session.interrupt", "b_none00000"))).toBe("That session isn't here.");
  expect(await why(act("session.interrupt", "b_here0000", false))).toBe("That session isn't here.");
});

test("two changes that came from another environment in one breath are done here in the order they came", async () => {
  let go!: () => void;
  const slow = new Promise<void>((r) => { go = r; }), models: unknown[] = [];
  const host = { get: () => ({ kind: "coding" }), keptHere: () => true } as never;
  const act = (model: string) => actHere({ host, method: () => async (p) => { if (model === "one") await slow; models.push((p as { model: string }).model); return { ok: true }; } }, { method: "session.setModel", params: { id: "c_here", model } }, "laptop0000000000000a");
  const both = [act("one"), act("two")];
  await Bun.sleep(10);
  expect(models).toEqual([]);
  go();
  expect(await Promise.all(both)).toEqual([{ ok: true }, { ok: true }]);
  expect(models).toEqual(["one", "two"]);
});

test("an environment still starting as it is told what is kept here is told all of it once it says what it keeps itself, and each once", async () => {
  type Lists = ConstructorParameters<typeof SessionLists>[0];
  const heard: Record<string, string[]> = { Studio: [], Laptop: [] };
  let ready = false;
  const side = (self: string, other: string, ids: string[], to: () => SessionLists): SessionLists => new SessionLists({
    host: {
      list: () => ids.map((id) => ({ id, kind: "coding", computer: self })), get: (id: string) => ({ id, kind: "coding", computer: self }), keptHere: () => true, watch: () => () => {},
      toList: (id: string) => ({ view: { id, kind: "coding", computer: self, status: "idle", startedAt: 1, updatedAt: 1 }, meta: {} }), listAs: (v: { id: string }) => { heard[self]!.push(v.id); }, listNoMore: () => [],
    } as unknown as Lists["host"],
    up: () => [other],
    offer: async (_c, p) => { if (other === "Laptop" && !ready) throw new ContractError("busy", "Laptop is still starting; try again in a moment"); return to().hear(self, p); },
  });
  const studio: SessionLists = side("Studio", "Laptop", ["agent_onstudio01"], () => laptop), laptop: SessionLists = side("Laptop", "Studio", ["agent_onlaptop01"], () => studio);
  await studio.up("Laptop");
  expect(heard).toEqual({ Studio: [], Laptop: [] });
  ready = true;
  await laptop.up("Studio");
  await Bun.sleep(10);
  expect(heard).toEqual({ Studio: ["agent_onlaptop01"], Laptop: ["agent_onstudio01"] });
  studio.close(); laptop.close();
});

test("an environment set to read only takes no command, no keys and no close of a session's terminal from another; what stands there is still shown", async () => {
  const ran: string[] = [];
  const act = (method: string, params: object, level: string) => actHere({
    host: { get: () => ({ kind: "coding" }), keptHere: () => true } as never, method: (m) => async () => { ran.push(m); return { ok: true }; }, self: () => ({ name: "Studio", level }),
  }, { method, params: { session: "c_here0000", terminalId: "tab_1", ...params } }, "laptop0000000000000a");
  for (const [m, p] of [["terminal.runLine", { seq: 1, at: 0, line: "ls" }], ["terminal.write", { data: "x" }], ["terminal.close", {}]] as const) {
    expect(await why(act(m, p, "read-only"))).toBe("Studio is set to read only, so nothing is changed there from another environment.");
    expect(await act(m, p, "ask")).toEqual({ ok: true });
  }
  expect(await act("terminal.join", {}, "read-only")).toEqual({ ok: true });
  expect(ran).toEqual(["terminal.runLine", "terminal.write", "terminal.close", "terminal.join"]);
});

test("what is here of a session is said as it stands: followed, a copy of then, or not come; whoever reads one on its way waits until it can be read", async () => {
  const at: { listed: boolean; up: boolean; ends?: () => void } = { listed: true, up: false };
  const views = { get: (id: string) => (id === "c_there" ? { ...SESSIONS[id], ...(at.listed ? { listed: true } : {}) } : SESSIONS[id]), runsElsewhere: (id: string) => id === "c_there" } as unknown as KeptThereOptions["host"];
  const p = new KeptThere({
    host: views, send: async () => ({ seq: 1 }), up: () => at.up, seenAt: () => 7,
    fetch: async () => { if (!at.up) throw new ContractError("computer_offline", "off"); at.listed = false; await new Promise<void>((r) => { at.ends = r; }); },
  });
  await p.whole("c_there");
  expect([p.copy("c_here"), p.copy("c_there")]).toEqual([undefined, { computer: "Laptop", up: false, out: false, absent: true, at: 7 }]);
  at.up = true;
  expect(p.copy("c_there")).toMatchObject({ up: true, absent: true });
  const first = p.whole("c_there");
  let read = false;
  const second = p.whole("c_there").then(() => { read = true; });
  await new Promise((r) => setTimeout(r, 5));
  expect([at.listed, read]).toEqual([false, false]);
  at.ends!();
  await Promise.all([first, second]);
  expect([read, p.copy("c_there")]).toEqual([true, undefined]);
  at.up = false;
  expect(p.copy("c_there")).toEqual({ computer: "Laptop", up: false, out: false, at: 7 });
});
