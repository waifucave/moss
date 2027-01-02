// Sessions write each other as often and for as long as they like (the owner, 2026-12-29: no guard on how many a minute, none on how many without the person).
// What stays is who may message whom: the rule written out here, and held against the messenger over generated sends.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { SessionView } from "@waifucave/moss-protocol";
import type { DeliveredInput } from "../../contracts/session-host";
import { EngineSessionMessenger, type EngineMessengerWorld } from "../bridge/messenger";
import { waitFor, World } from "./world";

setDefaultTimeout(120_000);

let world: World | undefined;
afterEach(async () => { await world?.close(); world = undefined; });

const ROUNDS = 24;

test("two coding sessions answer each other for 24 messages in a row, none of them the person's, all within a minute by the clock", async () => {
  // Each turn of a scripted agent says something; with no step left a turn does nothing and the agent's session ends.
  const w = (world = new World({ script: Array.from({ length: ROUNDS }, () => [{ say: "ok" }]) }));
  const start = async (title: string, n: number) => (await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: `m${n}` }, backend: "fake", prompt: "Hi.", root: "home/Studio/project1", title })).sessionId;
  const idle = (id: string) => waitFor(() => (w.host.get(id)?.status === "idle" ? true : undefined), `${id} to be idle`);
  const turns = (id: string) => w.host.history(id).filter((r) => r.type === "turn_started").length;
  let from = await start("Planner", 1), to = await start("Docs pass", 2);
  await idle(from); await idle(to);
  for (let i = 0; i < ROUNDS; i++) {
    const before = turns(to);
    await w.manager.bridgeHandlers().sendMessage(from, { text: `round ${i}`, to });
    await waitFor(() => (turns(to) > before ? true : undefined), `turn ${i} to start`);
    await idle(to);
    [from, to] = [to, from];
  }
  const got = [from, to].flatMap((id) => w.host.history(id).flatMap((r) => (r.type === "input" && r.input.from === "session" ? [r.input.text] : [])));
  expect(got.sort()).toEqual(Array.from({ length: ROUNDS }, (_, i) => `round ${i}`).sort());
});

/** A small deterministic generator (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { int: (n: number) => Math.floor(next() * n) };
}

describe("who may message whom, with a bot's sessions among the sender and the receivers", () => {
  const view = (id: string, extra: Partial<SessionView>): SessionView => ({ id, kind: "coding", computer: "Studio", status: "idle", startedAt: 1, updatedAt: 1, ...extra });
  const SESSIONS: SessionView[] = [
    view("p1", { startedBy: { kind: "user" }, title: "One" }), view("p2", { startedBy: { kind: "user" }, title: "Two" }), view("p3", { startedBy: { kind: "user" }, title: "Three" }),
    view("p4", { parent: "p1", startedBy: { kind: "session", session: "p1" }, title: "Child" }),
    view("bl", { kind: "bot", bot: "luna", title: "Luna" }), view("kl", { kind: "agent", bot: "luna", parent: "bl", startedBy: { kind: "bot", bot: "luna", session: "bl" } }),
    view("bm", { kind: "bot", bot: "moss", title: "MOSS" }),
  ];
  const BOT_OF: Record<string, string> = { bl: "luna", kl: "luna", bm: "moss" };
  const CONVERSATIONS = ["bl", "bm"];
  /** Who each sender may message, written out as the owner's rule (not read from the code): a bot's own conversation reaches its bot's
   *  sessions, every bot's conversation and the sessions the person started; any other session (a bot's agent, a session the person
   *  started, a child of one) reaches any other session, and a bot's conversation only its own, or once that bot has written to it. */
  const mayReach = (from: string, to: string, wrote: ReadonlyMap<string, ReadonlySet<string>>): boolean => {
    if (from === to) return false;
    if (CONVERSATIONS.includes(from)) return CONVERSATIONS.includes(to) || (to === "kl" && BOT_OF[from] === "luna") || ["p1", "p2", "p3"].includes(to);
    if (CONVERSATIONS.includes(to)) return BOT_OF[to] === BOT_OF[from] || wrote.get(from)?.has(BOT_OF[to]!) === true;
    return true;
  };
  /** The form a delivery takes: a bot's conversation to anything of a bot's is `bot`, an agent to its own bot's conversation `agent`, the rest a session's own. */
  const formOf = (from: string, to: string): string =>
    CONVERSATIONS.includes(from) && BOT_OF[to] !== undefined ? "bot" : from === "kl" && to === "bl" ? "agent" : "session";
  /** The world, with the engine's record of which bots' conversations have written to which session (the host's, as a delivery is accepted). */
  const world = (pending: { to: string; input: DeliveredInput }[], wrote: Map<string, Set<string>>): EngineMessengerWorld => ({
    sessions: () => SESSIONS,
    deliver: (to, input) => {
      pending.push({ to, input });
      const sender = input.from === "session" || input.from === "bot" ? input.session : undefined;
      if (sender !== undefined && CONVERSATIONS.includes(sender)) wrote.set(to, (wrote.get(to) ?? new Set()).add(BOT_OF[sender]!));
    },
    botsThatWrote: (id) => [...(wrote.get(id) ?? [])],
  });

  test("generated sends: each is delivered exactly where the rule says, in its sender's form, however many went before", async () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed), delivered: { to: string; input: DeliveredInput }[] = [], wrote = new Map<string, Set<string>>();
      const m = new EngineSessionMessenger(world(delivered, wrote));
      for (let step = 0; step < 300; step++) {
        const s = SESSIONS[r.int(SESSIONS.length)]!.id, to = SESSIONS[r.int(SESSIONS.length)]!.id, before = delivered.length, allowed = mayReach(s, to, wrote);
        const out = await m.send(s, { message: `m${step}`, to });
        if (!allowed) { expect([s, to, "refused" in out, delivered.length]).toEqual([s, to, true, before]); continue; }
        expect(out).toMatchObject({ delivered: to });
        expect([s, to, delivered.length, delivered.at(-1)!.input.from]).toEqual([s, to, before + 1, formOf(s, to)]);
      }
    }
  });

  test("a bot writes to a session the person started; it may then answer that bot, for as long as they like; a session never written to is refused by every bot", async () => {
    const delivered: { to: string; input: DeliveredInput }[] = [];
    const m = new EngineSessionMessenger(world(delivered, new Map()));
    for (const to of ["bl", "bm"]) expect([to, "refused" in (await m.send("p1", { message: "first", to }))]).toEqual([to, true]);
    expect(await m.send("p1", { message: "to the agent", to: "kl" })).toMatchObject({ delivered: "kl" });
    delivered.length = 0;
    expect(await m.send("bl", { message: "please look at this", to: "p1" })).toMatchObject({ delivered: "p1" });
    expect(delivered[0]).toEqual({ to: "p1", input: { from: "session", session: "bl", text: "please look at this" } });
    expect("refused" in (await m.send("p1", { message: "reply", to: "bm" }))).toBe(true);
    for (const to of ["bl", "bm"]) expect([to, "refused" in (await m.send("p3", { message: "reply", to }))]).toEqual([to, true]);
    for (let i = 0; i < 25; i++) for (const [from, to] of [["p1", "bl"], ["bl", "p1"]] as const) expect(await m.send(from, { message: `round ${i}`, to })).toMatchObject({ delivered: to });
    expect(delivered.length).toBe(51);
  });
});
