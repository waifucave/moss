// No internet: the one card, what waits and what goes on (`src/local-model/offline.ts`), over the real session host with scripted drivers; and the
// routines' three choices. With networking really off: scripts/ci/local-model-e2e.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RoutineRunView } from "@waifucave/moss-protocol";
import type { BotSessionContext, SideThreadRun } from "../../src/bots/service";
import { FakeClock, flush } from "../../src/contracts/fakes/clock";
import type { SessionDriver, TurnInput } from "../../src/contracts/session-host";
import type { LocalModelPresence } from "../../src/local-model/address";
import { LOCAL_MODEL_NOTE, withLocalModel } from "../../src/local-model/bot-driver";
import { noInternetCard } from "../../src/local-model/card";
import { keptMeanwhile } from "../../src/local-model/meanwhile";
import { Offline, WAITING_NOTE, WAITING_TEXT, type RoutineOffline, type WhenOffline } from "../../src/local-model/offline";
import { RoutineEngine, routineFilePath } from "../../src/routines/engine";
import { patchRoutine } from "../../src/routines/file";
import { DurableSessionHost } from "../../src/sessions/durable-host";
import { cleanUp, cleanUpWith, temp } from "./helpers";

afterEach(cleanUp);
const LOCAL: LocalModelPresence = { model: "local/small", name: "Small", baseUrl: "http://127.0.0.1:1/k/v1", catalog: { providers: [], models: [] } as never, file: { path: "/nowhere", sha256: "" } };
const until = async (what: () => boolean, why: string): Promise<void> => { for (let i = 0; i < 400 && !what(); i++) await Bun.sleep(5); expect([why, what()]).toEqual([why, true]); };

/** A computer with a network that can be taken away, some bots on a provider out on the internet, and the person. */
function computer(o: { home?: string; setting?: WhenOffline; online?: boolean; model?: string } = {}) {
  const home = o.home ?? temp();
  const s = { online: o.online ?? false, setting: o.setting ?? ("ask" as WhenOffline), local: true, model: o.model ?? "anthropic/claude" };
  const cards: { id: string; session: string; answer(allow: boolean): void; open: boolean }[] = [];
  const asked = { own: [] as string[], small: [] as string[] };
  const offline: Offline = new Offline({
    home, setting: () => s.setting, canAnswer: () => s.local, resume: () => host.resume(), stillWaits: (id) => host.waiting(id) > 0 || host.turnOrigin(id) !== undefined, lookMs: 10,
    ask: (session, answered) => { const card = { id: `card_${cards.length + 1}`, session, open: true, answer: (allow: boolean) => { card.open = false; answered(allow); } }; cards.push(card); return card.id; },
    withdraw: (id) => { cards.find((c) => c.id === id)!.open = false; },
    link: { interfaces: () => (s.online ? { en0: [{ address: "192.168.1.5", family: "IPv4", internal: false }] } : {}) as never, reach: async () => s.online, env: {} },
  });
  const host = new DurableSessionHost({ home, clock: new FakeClock(), mayStart: (v) => offline.mayStart(v.id), waits: (v) => offline.waits(v.id) });
  const scripted = (list: string[], from: string): SessionDriver => ({
    canFold: true, acksInputs: true, interrupt: async () => {}, stop: async () => {},
    turn: async (input, ctl) => { ctl.inputsTaken?.(1); list.push((input as { text: string }).text); return { reason: "end_turn", text: from }; },
  });
  const bell: string[] = [];
  const driver = withLocalModel({
    tell: (w) => bell.push(`${w.title}. ${w.said}`),
    own: () => scripted(asked.own, "mine"), small: () => scripted(asked.small, "from the local model"), local: () => (s.local ? LOCAL : undefined), offline, routine: () => "wait",
    endpointOf: (m) => (m.startsWith("local/") ? "http://127.0.0.1:1/v1" : "https://api.example.com/v1"), meanwhile: (id) => keptMeanwhile(home, id),
  });
  for (const bot of ["luna", "wren", "ember"]) {
    host.open({ id: `b_${bot}`, kind: "bot", bot, computer: "Studio" }, driver({ sessionId: `b_${bot}`, botId: bot, kind: "bot", current: () => ({ id: bot, model: s.model }) } as unknown as BotSessionContext));
  }
  cleanUpWith(() => { offline.close(); return host.close?.(); });
  const say = (bot: string, text: string) => host.sendUser(`b_${bot}`, { text, device: "d_user", sentAt: 1, clientMessageId: crypto.randomUUID() });
  const ends = (bot: string) => host.history(`b_${bot}`).flatMap((r) => (r.type === "turn_ended" ? [r.end] : []));
  const notes = (bot: string) => host.history(`b_${bot}`).flatMap((r) => (r.type === "driver" && r.event.type === "continuity_warning" ? [r.event] : []));
  return { home, s, cards, asked, bell, offline, host, say, ends, notes, open: () => cards.filter((c) => c.open) };
}

describe("no internet: ask", () => {
  test("one card for all, in the chat he wrote in last; nothing answers until he does, and each chat says why", async () => {
    const c = computer();
    await c.say("luna", "one");
    await until(() => c.open().length === 1, "a card");
    await c.say("wren", "two");
    await until(() => c.open()[0]?.session === "b_wren", "the card came along");
    expect(c.open()).toHaveLength(1);
    expect(c.asked).toEqual({ own: [], small: [] });
    await flush();
    expect(c.notes("luna").map((n) => [n.warning, n.text])).toEqual([[WAITING_NOTE, WAITING_TEXT]]);
    expect(c.bell[0]).toBe("No internet. What you write is sent when the connection is back.");
    expect([c.host.waiting("b_luna"), c.host.waiting("b_wren"), c.host.get("b_luna")!.status]).toEqual([1, 1, "idle"]);
  });

  test("Allow: every chat goes on, on the local model, and says so; nobody is asked again until the connection has been back", async () => {
    const c = computer();
    await c.say("luna", "one");
    await c.say("wren", "two");
    await until(() => c.open().length === 1 && c.host.waiting("b_wren") === 1, "both wait");
    c.open()[0]!.answer(true);
    await until(() => c.asked.small.length === 2, "both answered");
    expect(c.bell.at(-1)).toMatch(/^The local model answers\. No internet: .+ answers on this environment\. Your own model is back when the connection is\.$/);
    expect(c.asked.small.sort()).toEqual(["one", "two"]);
    await c.say("ember", "three");
    await until(() => c.asked.small.length === 3, "the third");
    expect(c.open()).toEqual([]);
    expect(c.notes("ember").map((n) => n.warning)).toEqual([LOCAL_MODEL_NOTE]);
    c.s.online = true;
    await until(() => !c.offline.likely(), "the connection noticed");
    await c.say("luna", "four");
    await until(() => c.asked.own.length === 1, "his own model again");
    c.s.online = false;
    await c.say("luna", "five");
    await until(() => c.open().length === 1, "another time without: asked anew");
  });

  test("Wait: his messages are kept in order and sent by themselves when the connection is back, to his own model", async () => {
    const c = computer();
    await c.say("luna", "one");
    await until(() => c.open().length === 1, "a card");
    await Bun.sleep(0); // a person's answer comes after the turn that asked has ended, which is in the same tick
    c.open()[0]!.answer(false);
    await c.say("luna", "two");
    await c.say("wren", "three");
    await until(() => c.host.waiting("b_luna") === 2 && c.host.waiting("b_wren") === 1, "kept");
    await Bun.sleep(40);
    expect(c.open()).toEqual([]);
    expect(c.asked).toEqual({ own: [], small: [] });
    // Each message that waits is told so after it: the next one takes the card before it away.
    const said = c.host.history("b_luna").flatMap((r) => (r.type === "input" && r.input.from === "user" && r.requeues === undefined ? [r.input.text] : r.type === "driver" && r.event.type === "continuity_warning" ? [r.event["warning"]] : []));
    expect(said).toEqual(["one", WAITING_NOTE, "two", WAITING_NOTE]);
    c.s.online = true;
    await until(() => c.asked.own.length === 3, "sent");
    expect(c.asked.own.filter((t) => t !== "three")).toEqual(["one", "two"]);
    expect(c.asked.small).toEqual([]);
  });

  test("the connection back while the card is open: the card goes, and his own model answers", async () => {
    const c = computer();
    await c.say("luna", "one");
    await until(() => c.open().length === 1, "a card");
    c.s.online = true;
    await until(() => c.asked.own.length === 1, "answered");
    expect(c.open()).toEqual([]);
    expect(c.asked.small).toEqual([]);
    await flush();
    expect(c.ends("luna").map((e) => [e.reason, e.held])).toEqual([["interrupted", true], ["end_turn", undefined]]);
  });

  test("a restart meanwhile: the message is still in line and the answer still holds", async () => {
    const c = computer();
    await c.say("luna", "one");
    await until(() => c.open().length === 1, "a card");
    c.open()[0]!.answer(false);
    c.offline.close();
    await c.host.close?.();
    const again = computer({ home: c.home });
    await until(() => again.host.waiting("b_luna") === 1 && again.ends("luna").length >= 2, "held again");
    expect(again.cards).toEqual([]);
    again.s.online = true;
    await until(() => again.asked.own.length === 1, "sent");
    expect(again.asked.own).toEqual(["one"]);
    expect(existsSync(join(c.home, "run", "no-internet.json"))).toBe(false);
  });

  test("while it waits he picks the local model for the bot, or a server of his own: that chat goes on, and the card with nobody waiting goes", async () => {
    const c = computer();
    await c.say("luna", "one");
    await until(() => c.open().length === 1, "a card");
    c.s.model = "local/small";
    await until(() => c.asked.small.length === 1, "answered");
    await until(() => c.open().length === 0, "the card went");
  });

  test("the card says it in a few words, with Allow and Wait, and offers no always", () => {
    const card = noInternetCard("b_luna", "luna", "Small");
    expect(card.fields).toEqual({
      title: { type: "text", text: "No internet. Use the local model instead?" },
      what: { type: "text", text: "Small answers until the connection is back." },
    });
    expect(card.options!.map((o) => [o.label, o.kind, o.remember])).toEqual([["Wait", "deny", undefined], ["Allow", "approve", undefined]]);
  });
});

describe("no internet: decided in Settings", () => {
  test("Always: answered on the local model at once, with no card", async () => {
    const c = computer({ setting: "always" });
    await c.say("luna", "one");
    await until(() => c.asked.small.length === 1, "answered");
    expect(c.cards).toEqual([]);
    expect(c.notes("luna").map((n) => n.warning)).toEqual([LOCAL_MODEL_NOTE]);
  });
  test("Never: waits without a card, says so, and is sent when the connection is back", async () => {
    const c = computer({ setting: "never" });
    await c.say("luna", "one");
    await until(() => c.host.waiting("b_luna") === 1, "kept");
    expect(c.cards).toEqual([]);
    expect(c.notes("luna").map((n) => n.text)).toEqual([WAITING_TEXT]);
    c.s.online = true;
    await until(() => c.asked.own.length === 1, "sent");
  });
  test("changed while the card is open: Always lets everything go on, Never takes the card away", async () => {
    const a = computer();
    await a.say("luna", "one");
    await until(() => a.open().length === 1, "a card");
    a.s.setting = "always";
    await until(() => a.asked.small.length === 1, "answered");
    expect(a.open()).toEqual([]);
    const b = computer();
    await b.say("luna", "one");
    await until(() => b.open().length === 1, "a card");
    b.s.setting = "never";
    await until(() => b.open().length === 0, "taken away");
    expect(b.host.waiting("b_luna")).toBe(1);
  });
});

describe("no internet: routines", () => {
  const EVERY = 60_000;
  async function routines(o: { rule: RoutineOffline; own?: RoutineOffline; local?: boolean; home?: string; online?: boolean }) {
    const home = o.home ?? temp();
    const s = { online: o.online ?? false };
    const clock = new FakeClock();
    const runs: SideThreadRun[] = [];
    const back: (() => void)[] = [];
    const file = routineFilePath(home, "alpha", "brief");
    if (!existsSync(file)) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `---\nid: r_7k2m9q4x1c8v\nname: Brief\ntriggers:\n  - schedule: "every 1m"\n${o.own === undefined ? "" : `offline: ${o.own}\n`}---\nPost a brief.\n`);
    }
    const engine = new RoutineEngine({
      home, computer: "Studio", clock, computerLevel: () => "ask-risky", watchFiles: false, userTimeZone: () => "UTC",
      bots: { has: () => true, runSideThread: async (_b, run): Promise<RoutineRunView> => { runs.push(run); return { routine: run.routine, session: "s_1", startedAt: 1, endedAt: 2, outcome: "done", summary: "Done." }; } },
      internet: { rule: () => o.rule, local: () => o.local !== false, none: async () => !s.online, whenBack: (_b, fn) => { back.push(fn); } },
    });
    await engine.start();
    cleanUpWith(() => engine.stop());
    const pass = async (n: number) => { for (let i = 0; i < n; i++) { clock.advance(EVERY); await Bun.sleep(5); } };
    const online = async () => { s.online = true; for (const fn of back.splice(0)) fn(); await Bun.sleep(10); };
    return { home, engine, runs, pass, online, file, view: () => engine.list("alpha")[0]!, records: () => engine.runs("r_7k2m9q4x1c8v").runs };
  }

  test("Wait: due three times without internet, it runs once when that is back, a restart in between included", async () => {
    const r = await routines({ rule: "wait" });
    await r.pass(3);
    expect(r.runs).toEqual([]);
    expect(r.view().waitsForInternet).toBe(true);
    r.engine.stop();
    const again = await routines({ rule: "wait", home: r.home });
    await Bun.sleep(10);
    expect(again.runs).toEqual([]);
    await again.online();
    expect(again.runs).toHaveLength(1);
    expect(again.view().waitsForInternet).toBeUndefined();
  });
  test("Run on the local model: it runs when it is due; with no local model here it waits", async () => {
    const r = await routines({ rule: "local" });
    await r.pass(1);
    expect(r.runs).toHaveLength(1);
    expect(r.engine.offlineRule("r_7k2m9q4x1c8v")).toBe("local");
    const none = await routines({ rule: "local", local: false });
    await none.pass(1);
    expect(none.runs).toEqual([]);
    expect(none.view().waitsForInternet).toBe(true);
  });
  test("Skip: each is recorded as missed, and nothing runs when the connection is back", async () => {
    const r = await routines({ rule: "skip" });
    await r.pass(2);
    await r.online();
    expect(r.runs).toEqual([]);
    expect(r.records().map((x) => [x.outcome, x.summary])).toEqual(Array(2).fill(["missed", "There was no internet; the routine skips a run then."]));
  });
  test("a routine's own choice goes before the setting; it is one line of its file, set and taken out by an edit", async () => {
    const r = await routines({ rule: "wait", own: "skip" });
    await r.pass(1);
    expect(r.records()).toHaveLength(1);
    expect(r.view().offline).toBe("skip");
    expect((await r.engine.edit("r_7k2m9q4x1c8v", "alpha", { offline: "local" })).offline).toBe("local");
    expect(readFileSync(r.file, "utf8")).toContain("\noffline: ");
    expect((await r.engine.edit("r_7k2m9q4x1c8v", "alpha", { offline: null })).offline).toBeUndefined();
    expect(readFileSync(r.file, "utf8")).not.toContain("offline");
    expect(patchRoutine(readFileSync(r.file, "utf8"), "brief", { offline: "later" as never }).ok).toBe(false);
  });
  test("a routine's own turn that finds no connection asks nobody: its session waits until that is back", async () => {
    const c = computer();
    await c.host.deliver("b_luna", { from: "routine", routine: "r_7k2m9q4x1c8v", name: "Brief", sideThread: "t_1", text: "Done.", notify: true });
    await until(() => c.ends("luna").length === 1, "its write-up has no way out: shown as it is, not held in his conversation");
    expect(c.ends("luna")[0]).toMatchObject({ reason: "failed" });
    c.offline.hold("t_1", () => "https://api.example.com/v1");
    expect(c.offline.mayStart("t_1")).toBe(false);
    expect(c.cards).toEqual([]);
  });

});
