// An agent of a bot, or a member of a project, on another of the person's environments (hand-over.ts `beginAgent`): a session of that one, with a copy
// where its bot runs. Two environments, each with a real manager, a real session host and a home of its own, the sessions' own sync between them.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ContractError } from "../../contracts/common";
import { hostForSync } from "../../daemon-session-sync";
import { DurableSessionHost } from "../../sessions/durable-host";
import { actHere, KeptThere } from "../../sessions/kept-there";
import { sessionsMethods } from "../../bots/rpc";
import { SessionRecordSync } from "../../sync/session-records";
import { sessionDeletionMethods, type SessionDeletionMethodsDeps } from "../../deletion/session-rpc";
import { settleThere } from "../../deletion/placed";
import { doored } from "../../links/tests/doored";
import { notDeliveredOff } from "../../links/outbox";
import type { MethodHandler } from "../../rpc/handler";
import { toMethodError } from "../../rpc/handler";
import { S5_CURSOR_QUIRKS } from "../../contracts/fakes/agent-backend";
import { hostOs } from "../../tree/names";
import { CoreNotices } from "../../notify/core-updates";
import { CardsEverywhere } from "../../approvals/cards-there";
import { HandOver } from "../hand-over";
import { BOT_TOLD_AFTER_MS } from "../manager";
import { MoveHalves } from "../move-halves";
import { OlderPlace } from "../older-place";
import { AnyPlace, StartPlaces } from "../places";
import { SentFiles } from "../sent-files";
import { closePair, delegate, LAPTOP, make, notification, proceed, blockedOn, STUDIO, Switch } from "./pair";
import { waitFor, type World, type WorldOptions } from "./world";

setDefaultTimeout(60_000);
const closers: (() => void)[] = [];
afterEach(async () => { for (const c of closers.splice(0).reverse()) c(); await closePair(); });

/** Studio runs the bots; Laptop is the other environment. */
function world(b: Pick<WorldOptions, "script" | "quirks" | "level"> & { older?: true } = {}) {
  const pause = new Switch();
  const up = () => p.net.endpoint(STUDIO).links().some((l) => l.up);
  const to = (of: () => World, name: string): NonNullable<WorldOptions["forward"]> => async (v, input, o) => {
    // (A report is held until the link is back, anything else is refused: links/outbox.ts.)
    if (!up()) { const off = new ContractError("computer_offline", "no link"); throw input.from === "task-notification" ? off : notDeliveredOff(name, off); }
    return (of().host as unknown as DurableSessionHost).deliver(v.id, input, o);
  };
  const { older, ...rest } = b;
  const p = make({
    a: { durableHost: true, namedHost: true, forward: to(() => p.b, "Laptop"), forwardStop: async (v, reason) => { if (!up()) throw notDeliveredOff("Laptop", new ContractError("computer_offline", "no link"), { stop: { session: v.id } }); await p.b.host.stop(v.id, reason); } },
    b: { durableHost: true, namedHost: true, botsElsewhere: true, forward: to(() => p.a, "Studio"), pause, ...rest },
  });
  const side = (w: World, self: string, peer: string) => {
    const named = (id: string) => ({ id, computer: id === LAPTOP ? "Laptop" : "Studio", runsCore: true, kind: "desktop" });
    const registry = { get: (id: string) => (id === peer ? named(peer) : undefined), list: () => [named(peer)] };
    const host = w.host as unknown as DurableSessionHost, transport = p.net.endpoint(self);
    const over = new HandOver({ host, manager: w.manager, self: () => w.computer });
    const methods: Record<string, MethodHandler> = {};
    const place: AnyPlace = new AnyPlace({
      kept: { offered: () => ({ ok: true }), cards: () => ({ ok: true }), changed: () => ({ ok: true }), terminals: () => ({ ok: true }), told: () => ({ ok: true }), file: async () => ({}), made: async () => ({}), remove: async () => ({}),
        act: (raw, from) => actHere({ host, method: (name) => methods[name], self: () => ({ name: w.computer, level: w.level }) }, raw, from), begin: (raw) => over.begin(raw), beginAgent: (raw) => over.beginAgent(raw) },
      self: () => w.computer, files: new SentFiles({ mossHome: w.mossHome, userHome: w.userHome, self: () => w.computer }),
      moves: new MoveHalves({ self: () => w.computer, mossHome: w.mossHome, userHome: w.userHome, os: hostOs(), startRoot: (r) => w.manager.startRoot(r), reads: () => undefined, memory: async () => ({ projects: w.mossHome, temp: w.mossHome }), over }),
      here: new StartPlaces({ self: () => w.computer, userHome: w.userHome, startRoot: (r) => w.manager.startRoot(r) }),
      link: { transport, registry: registry as never, level: () => w.level },
    });
    const isUp = () => transport.links().some((l) => l.peer === peer && l.up);
    const there: KeptThere = new KeptThere({ host, others: () => [named(peer).computer], up: isUp, send: async () => ({ seq: 0 }), ask: (c, call, params) => place.ask(c, call, params) });
    w.manager.startsThere(over.startAgentThere((c, params) => { if (older) throw new OlderPlace("refused", `${c}'s MOSS is older`); return place.ask(c, "agent.begin", params); }));
    const deletion: SessionDeletionMethodsDeps = {
      home: w.mossHome, host, computer: () => w.computer, openCard: async () => ({ card: "card-1", allowed: Promise.resolve(true) }) as never, there: { up: isUp, delete: (c, id) => there.delete(c, id) },
      placed: { self: () => w.computer, up: isUp, forget: async (o) => { expect(o.kept).toBe(true); await there.delete(o.computer, o.id); return true; } },
    };
    Object.assign(methods, sessionsMethods({ home: w.mossHome, computer: w.computer, bots: { has: () => false, botsRunHere: () => [], mainSession: () => "", awaitingConversation: () => false, awaitConversation: async () => {}, awaitingView: () => undefined } as never, host, clock: w.clock, localDevice: self, phoneMay: () => true, there,
      setAgentModel: (id: string, m: string, e?: string) => w.manager.setModel(id, m, e), } as never), sessionDeletionMethods(deletion));
    const sync = new SessionRecordSync({ self, computer: () => w.computer, transport, registry: registry as never, host: hostForSync(host), isStale: () => false, scope: () => "account" });
    const off = place.mount();
    closers.push(() => { off(); sync.close(); place.close(); });
    const door = doored(methods, () => there, () => true);
    const press = async (method: string, params: unknown): Promise<unknown> => { try { return await door[method]!(params, { caller: { kind: "user", client: "app" } } as never); } catch (err) { return toMethodError(err).message; } };
    return { host, press, deletion };
  };
  return { p, a: side(p.a, STUDIO, LAPTOP), b: side(p.b, LAPTOP, STUDIO), pause };
}

const WORKS = [[{ say: "Working." }, { wait: true }, { tool: { kind: "execute", title: "npm test", rawInput: { command: "npm test" } } }, { say: "Done." }]] as never;
const texts = (host: DurableSessionHost, id: string): string[] => host.history(id).flatMap((r) => (r.type === "driver" && r.event.type === "agent_text" ? [String((r.event as { text?: unknown }).text)] : []));

test("a bot's agent on another environment is that one's session: its bot's environment follows it, and its report and its messages reach the bot", async () => {
  const w = world({ quirks: S5_CURSOR_QUIRKS, script: [[{ say: "Halfway." }, { mcp: { server: "$bridge", tool: "SendMessage", input: { message: "Halfway: 6 of 12 fixed." } } }, { say: "Done." }]] as never });
  const r = await delegate(w.p);
  expect(await r.up).toEqual({ up: true });
  const n = await waitFor(() => notification(w.p.a), "the task notification");
  expect(n).toMatchObject({ agent: r.sessionId, stopReason: "end_turn", text: "Done.", transcript: r.transcript });
  expect(w.b.host.keptHere(r.sessionId)).toBe(true);
  expect(w.a.host.runsElsewhere(r.sessionId)).toBe(true);
  expect(w.a.host.get(r.sessionId)).toMatchObject({ kind: "agent", bot: "alpha", parent: "s_alpha", computer: "Laptop", title: "Fix the tests" });
  // Its card in the bot's conversation comes from the start, and says where it runs.
  expect(w.a.host.history("s_alpha").flatMap((x) => (x.type === "driver" && x.event.type === "agent_opened" ? [x.event] : []))).toEqual([
    { type: "agent_opened", agent: r.sessionId, backend: "fake", computer: "Laptop", title: "Fix the tests" },
  ]);
  // Nothing of it is run for Studio on Laptop, and Studio drives nothing.
  expect(w.p.b.manager.peerHosted(r.sessionId)).toBeUndefined();
  await waitFor(() => texts(w.a.host, r.sessionId).includes("Done."), "the copy");
  expect(texts(w.a.host, r.sessionId)).toEqual(texts(w.b.host, r.sessionId));
  expect(w.p.a.parentInputs("agent").map((x) => (x.input as { text?: string }).text)).toEqual(["Halfway: 6 of 12 fixed."]);
  // Its transcript lies where it runs, under the name the tree has for it.
  expect(r.transcript).toBe(`home/Laptop/.moss/bots/alpha/agents/${r.sessionId}/acp.ndjson`);
  expect(existsSync(join(w.p.b.mossHome, "bots/alpha/agents", r.sessionId, "acp.ndjson"))).toBe(true);
});

test("the link goes while it works: it works on, and its report is there once the link is back", async () => {
  const w = world({ script: WORKS });
  const r = await delegate(w.p);
  await waitFor(() => blockedOn(w.p.b, "wait"), "the agent's long step");
  w.p.net.partition(STUDIO, LAPTOP);
  await waitFor(() => w.p.peersB.isDown(STUDIO), "the link gone");
  proceed(w.p.b);
  await waitFor(() => texts(w.b.host, r.sessionId).includes("Done."), "the agent done, without its bot's environment");
  expect(w.p.b.report("answer")).toHaveLength(1);
  expect(notification(w.p.a)).toBeUndefined();
  w.p.net.heal(STUDIO, LAPTOP);
  await waitFor(() => { w.p.b.clock.advance(60_000); return notification(w.p.a) !== undefined; }, "the task notification");
  expect(notification(w.p.a)).toMatchObject({ agent: r.sessionId, stopReason: "end_turn", text: "Done." });
  await waitFor(() => texts(w.a.host, r.sessionId).includes("Done."), "the copy");
});

test("the bots paused on the environment it runs on: its next call waits, and goes on after", async () => {
  const w = world({ script: WORKS });
  await delegate(w.p);
  await waitFor(() => blockedOn(w.p.b, "wait"), "the agent's long step");
  // (The switch is one on all environments: sync/tests/settings-sync.test.ts.)
  w.pause.set(true);
  proceed(w.p.b);
  await waitFor(() => blockedOn(w.p.b, "permission"), "the agent's call");
  await Bun.sleep(300);
  expect(w.p.b.report("answer")).toEqual([]);
  w.pause.set(false);
  expect((await waitFor(() => notification(w.p.a), "the task notification")).text).toBe("Done.");
});

test("one that doesn't come up is said to the bot at its start", async () => {
  const w = world();
  const r = await delegate(w.p, { backend: "nobody" }).catch((e: Error) => e.message);
  expect(r).toContain("no agent backend named nobody");
  expect(w.a.host.list({ kind: "agent" })).toEqual([]);
  expect(w.b.host.list({ kind: "agent" })).toEqual([]);
});

test("TaskStop stops it where it runs; with that environment off it is refused, and it works on", async () => {
  const w = world({ script: WORKS });
  const r = await delegate(w.p);
  await waitFor(() => blockedOn(w.p.b, "wait"), "the agent at work");
  w.p.net.partition(STUDIO, LAPTOP);
  await waitFor(() => w.p.peersA.isDown(LAPTOP), "the link gone");
  expect(await w.p.a.manager.stop(r.sessionId, { bot: "alpha" }).catch((e: Error) => e.message)).toBe(`Not delivered: Laptop is off, so ${r.sessionId} wasn't stopped and may still be running there`);
  expect(w.b.host.get(r.sessionId)?.status).toBe("prompting");
  w.p.net.heal(STUDIO, LAPTOP);
  await waitFor(() => !w.p.peersA.isDown(LAPTOP), "the link back");
  await w.p.a.manager.stop(r.sessionId, { bot: "alpha" });
  expect(w.b.host.get(r.sessionId)?.status).toBe("stopped");
  await waitFor(() => w.a.host.get(r.sessionId)?.status === "stopped", "the copy");
});

test("the person's act on it is done where it runs", async () => {
  const w = world({ script: WORKS });
  const r = await delegate(w.p);
  await waitFor(() => blockedOn(w.p.b, "wait"), "the agent at work");
  expect(typeof await w.a.press("session.interrupt", { id: r.sessionId })).toBe("object");
  await waitFor(() => w.b.host.get(r.sessionId)?.status === "idle", "its turn ended there");
  await waitFor(() => w.a.host.get(r.sessionId)?.status === "idle", "the copy");
});

test("deleted with its bot's session here, it is deleted there: at once, or when that environment is back", async () => {
  const w = world({ script: [[{ say: "Done." }]] as never });
  w.a.host.open({ id: "a_side0001", kind: "side-thread", bot: "alpha", parent: "s_alpha", computer: "Studio" }, w.p.a.parentDriver);
  const start = () => w.p.a.manager.start({ caller: { kind: "bot", bot: "alpha", session: "a_side0001", origin: "routine" }, backend: "fake", prompt: "Look.", root: "home/Laptop/project1", computer: "Laptop" });
  const { sessionId } = await start();
  await waitFor(() => texts(w.a.host, sessionId).includes("Done."), "the copy");
  w.p.net.partition(STUDIO, LAPTOP);
  await waitFor(() => w.p.peersA.isDown(LAPTOP), "the link gone");
  expect(typeof await w.a.press("session.delete", { id: "a_side0001", confirm: true })).toBe("object");
  await waitFor(() => w.a.host.get(sessionId) === undefined, "gone here");
  expect(w.b.host.get(sessionId)).toBeDefined();
  w.p.net.heal(STUDIO, LAPTOP);
  await waitFor(async () => (await settleThere(w.p.a.mossHome, w.a.deletion.placed!)).length === 0, "it done there");
  expect(w.b.host.get(sessionId)).toBeUndefined();
});

test("one whose MOSS is older runs it for the bot's environment, as before", async () => {
  const w = world({ older: true, script: [[{ say: "Done." }]] as never });
  const r = await delegate(w.p);
  expect((await waitFor(() => notification(w.p.a), "the task notification")).text).toBe("Done.");
  expect(w.a.host.keptHere(r.sessionId)).toBe(true);
  expect(r.transcript).toBe(`bots/alpha/agents/${r.sessionId}/acp.ndjson`);
});

for (const older of [false, true]) test(`its card is not answered for a minute: its bot is told once, from where it runs${older ? " (one whose MOSS is older)" : ""}`, async () => {
  const w = world({ ...(older ? { older } : {}), level: "ask", script: [[{ tool: { kind: "edit", title: "Edit a", paths: [] } }, { say: "Done." }]] as never });
  const { a, b } = w.p;
  // Studio shows Laptop's cards as it does everywhere (approvals/cards-there.ts).
  const shown = new CardsEverywhere({ broker: a.approvals });
  const pushes: string[] = [];
  const notices = new CoreNotices({ host: w.a.host, sink: { core() {}, answered() {} }, phone: (u) => pushes.push(u.kind) });
  closers.push(() => notices.close());
  shown.join({
    host: w.a.host, device: STUDIO, up: () => ["Laptop"], bot: (id) => id === "alpha", paired: () => true, tell: async () => ({}),
    call: async (_computer, method) => (method === "card.list" ? { cards: b.approvals.cards() } : {}),
  });
  closers.push(a.manager.followCards(shown), () => shown.close());
  const { sessionId } = await delegate(w.p);
  const card = await waitFor(() => b.approvals.cards()[0], "the card there");
  shown.heard("Laptop");
  await waitFor(() => shown.cards().find((c) => c.id === card.id), "the card here");
  // Its session is Studio's to open; where the agent only runs for Studio, there is no such session.
  expect(shown.meta(card).session).toBe(sessionId);
  expect(w.a.host.get(sessionId)?.needsYou?.cards).toBe(1);
  // Only the environment that raised it sends a push for it.
  expect(pushes.filter((kind) => kind === "card")).toEqual([]);
  expect(b.host.get(sessionId) === undefined).toBe(older);
  const told = () => a.parentInputs("notice").map((r) => (r.input as { text: string }).text).filter((t) => t.includes("waits for the person's answer"));
  for (const c of [a.clock, b.clock]) c.advance(BOT_TOLD_AFTER_MS + 1);
  expect(await waitFor(() => told()[0], "the notice")).toContain(sessionId);
  for (const c of [a.clock, b.clock]) c.advance(60 * 60_000);
  expect(told()).toHaveLength(1);
  const proof = { via: "sealed-frame", frame: b.approvals.frameChannel(card.id)!, input: "click", at: b.clock.now() } as const;
  expect(await b.approvals.answer(card.id, { optionId: "deny", hash: card.hash, proof }, { role: "app" })).toBe("accepted");
  shown.heard("Laptop");
  await waitFor(() => shown.cards().length === 0, "the card to leave Studio");
  expect(w.a.host.get(sessionId)?.needsYou?.cards).toBe(0);
});

test("a project's member on another environment is that one's session, and its report reaches the main agent", async () => {
  const w = world({ script: [[{ say: "Catalog ready." }]] as never });
  w.a.host.open({ id: "c_lead0001", kind: "coding", computer: "Studio", backend: "fake", root: "home/Studio/project1", project: { id: "c_lead0001", name: "Store" } }, w.p.a.parentDriver);
  const { sessionId } = await w.p.a.manager.start({ caller: { kind: "project", session: "c_lead0001" }, backend: "fake", root: "home/Laptop/project1", prompt: "Check the catalog", title: "API" });
  expect(w.b.host.keptHere(sessionId)).toBe(true);
  expect(w.a.host.get(sessionId)).toMatchObject({ kind: "coding", computer: "Laptop", project: { id: "c_lead0001", name: "Store" }, startedBy: { kind: "session", session: "c_lead0001" } });
});
