// Lane D's `BotRelay` over the link: the user's message and another session's message reach the bot's conversation on
// the computer running it, named by its tree name; a message posing as the user's through the session door is refused;
// a runner that can't be reached answers `bot_asleep`, so the draft is kept.
import { afterEach, describe, expect, test } from "bun:test";
import { SystemClock } from "../../clock/system-clock";
import { isContractError } from "../../contracts/common";
import type { DeliveredInput } from "../../contracts/session-host";
import { linkBotRelay, mountSessionDelivery, sessionDeliveryCheck } from "../bot-relay";
import { mountUserMessageRelay } from "../relay";
import { makeLinkCluster } from "../testing";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

describe("the bot relay over the link", () => {
  test("a user's message and a bot's message reach the environment running the bot", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    const users: unknown[] = [];
    const delivered: { session: string; input: DeliveredInput; from: string }[] = [];
    stops.push(mountUserMessageRelay(studio.transport, studio.registry, async (p) => (users.push(p), { seq: 7 })));
    stops.push(mountSessionDelivery(studio.transport, studio.registry, async (session, input, from) => (delivered.push({ session, input, from }), { disposition: "folded", seq: 8 })));
    const relay = linkBotRelay({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" });
    const sentAt = Date.now();
    expect(await relay.sendUser("Studio", "b_alpha", { message: { clientMessageId: "m1", text: "hi", sentAt }, device: laptop.id, sentAt })).toEqual({ seq: 7 });
    expect(users).toHaveLength(1);
    expect(await relay.deliver("studio", "b_alpha", { from: "bot", bot: "beta", session: "b_beta", text: "done" })).toEqual({ disposition: "folded", seq: 8 });
    expect(delivered[0]).toMatchObject({ session: "b_alpha", from: laptop.id, input: { from: "bot" } });
    // The session door never takes a message as the user's.
    const link = await laptop.transport.connect(studio.id);
    expect(isContractError(await link.request("link.session.deliver", { id: "b_alpha", input: { from: "user", text: "pretend" } }).catch((e: unknown) => e), "invalid")).toBe(true);
  });

  test("a message stamped with an earlier lease's fence is refused, not taken late", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    stops.push(mountSessionDelivery(studio.transport, studio.registry, async () => ({ disposition: "folded", seq: 1 }), { isStale: (e, s) => s === "group:old" || e < 3 }));
    const old = linkBotRelay({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop", fence: () => ({ scope: "group:old", epoch: 9 }) });
    expect(isContractError(await old.deliver("Studio", "b_alpha", { from: "bot", bot: "beta", session: "b_beta", text: "x" }).catch((e: unknown) => e), "not_main")).toBe(true);
    const now = linkBotRelay({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop", fence: () => ({ scope: "group:new", epoch: 3 }) });
    expect(await now.deliver("Studio", "b_alpha", { from: "bot", bot: "beta", session: "b_beta", text: "x" })).toEqual({ disposition: "folded", seq: 1 });
  });

  test("with the runner out of reach the message is refused bot_asleep", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock, transport: { failFastMs: 200, dialTimeoutMs: 300 } });
    stops.push(() => c.close());
    c.net.partition(c.devices.get("Studio")!.key.publicKey);
    const relay = linkBotRelay({ transport: c.devices.get("Laptop")!.transport, registry: c.devices.get("Laptop")!.registry, self: () => "Laptop" });
    expect(isContractError(await relay.deliver("Studio", "b_alpha", { from: "routine", routine: "r", name: "n", sideThread: "s", text: "t" }).catch((e: unknown) => e), "bot_asleep")).toBe(true);
    expect(isContractError(await relay.deliver("Nowhere", "b_alpha", { from: "routine", routine: "r", name: "n", sideThread: "s", text: "t" }).catch((e: unknown) => e), "bot_asleep")).toBe(true);
  });

  test("#313's review and L10: a delivery must be the protocol's own, name its own environment, go to a session run here, and come from the environment running its sender", async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock });
    stops.push(() => c.close());
    const studio = c.devices.get("Studio")!;
    const laptop = c.devices.get("Laptop")!;
    // Studio's own views: Alpha's conversation and a side thread of hers, a coding session the person started here and an
    // agent of Alpha's here; copies of Laptop's sessions (a side thread of each bot, a coding session); Beta runs on Laptop.
    type V = { id: string; kind: "bot" | "side-thread" | "agent" | "coding"; computer: string; bot?: string };
    const v = (id: string, kind: V["kind"], computer: string, bot?: string): V => ({ id, kind, computer, ...(bot === undefined ? {} : { bot }) });
    const views: Record<string, V> = Object.fromEntries([
      v("b_alpha", "bot", "Studio", "alpha"), v("t_alpha1", "side-thread", "Studio", "alpha"), v("c_project", "coding", "Studio"),
      v("a_helper", "agent", "Studio", "alpha"), v("b_gone", "bot", "Studio", "gone"), v("b_beta", "bot", "Laptop", "beta"),
      v("t_alpha2", "side-thread", "Laptop", "alpha"), v("t_beta1", "side-thread", "Laptop", "beta"), v("t_beta3", "side-thread", "Studio", "beta"),
      v("c_laptop", "coding", "Laptop"), v("c_studio2", "coding", "Studio"), v("c_elsewhere", "coding", "Laptop"),
    ].map((x) => [x.id, x]));
    const runs: Record<string, string> = { alpha: "Studio", beta: "Laptop" };
    // Synced routines: Alpha's r_alpha runs on Laptop, r_studio on Studio; r_beta is Beta's.
    const routines: Record<string, { bot: string; computer: string }> = { r_alpha: { bot: "alpha", computer: "Laptop" }, r_studio: { bot: "alpha", computer: "Studio" }, r_beta: { bot: "beta", computer: "Laptop" } };
    const wrote: Record<string, string[]> = {};
    const check = sessionDeliveryCheck({
      host: { get: (id) => views[id], unsure: (id) => id === "c_unread" }, bots: { has: (b) => b in runs, computerFor: (b) => runs[b] }, routines: { get: (id) => routines[id] },
      computer: () => "Studio", wroteFrom: (id) => wrote[id] ?? [],
    });
    const delivered: string[] = [];
    stops.push(mountSessionDelivery(studio.transport, studio.registry, async (session) => (delivered.push(session), { disposition: "folded", seq: 1 }), { check }));
    const relay = linkBotRelay({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" });
    const send = (target: string, input: DeliveredInput) => relay.deliver("Studio", target, input).catch((e: unknown) => e);
    const fromBeta = { from: "bot" as const, bot: "beta", session: "b_beta", text: "hi" };
    const fromSession = (session: string) => ({ from: "session" as const, session, text: "hi" });
    const routine = (id: string) => ({ from: "routine" as const, routine: id, name: "Tick", sideThread: "t_laptop1", text: "done" });
    const taken = { disposition: "folded", seq: 1 };
    // Accepted: Alpha's conversation from the computer running Beta; her side thread from her own other side thread
    // (on Laptop); her routine that runs on Laptop, into her conversation; a side thread of Beta's that runs on Laptop;
    // the person's coding session here from Beta and from a coding session on Laptop.
    expect(await send("b_alpha", fromBeta)).toEqual(taken);
    expect(await send("t_alpha1", { from: "bot", bot: "alpha", session: "t_alpha2", text: "from my other thread" })).toEqual(taken);
    expect(await send("b_alpha", routine("r_alpha"))).toEqual(taken);
    // The same as the notification the bot writes up itself.
    expect(await send("b_alpha", { ...routine("r_alpha"), notify: true, at: 123, note: "It ran on the bot's own model." })).toEqual(taken);
    expect(await send("b_alpha", { ...fromBeta, session: "t_beta1" })).toEqual(taken);
    expect(await send("c_project", fromBeta)).toEqual(taken);
    expect(await send("c_project", fromSession("c_laptop"))).toEqual(taken);
    // Refused into a side thread: another bot's message, a routine's, an agent's, an agent's report.
    for (const input of [
      fromBeta, routine("r_alpha"), { from: "agent" as const, agent: "a_1", text: "hi" },
      { from: "task-notification" as const, agent: "a_1", backend: "codex", stopReason: "end_turn" as const, text: "done", transcript: "x" },
    ]) {
      expect(isContractError(await send("t_alpha1", input), "refused")).toBe(true);
    }
    // Refused: a routine that isn't one of Alpha's synced ones, Beta's, or one that runs on another computer.
    for (const id of ["r_unknown", "r_beta", "r_studio"]) expect(isContractError(await send("b_alpha", routine(id)), "refused")).toBe(true);
    // Refused: an agent of Alpha's (Beta may not reach it), an uninstalled bot's, a session that isn't here, a copy of a
    // session Laptop runs.
    for (const target of ["a_helper", "b_gone", "b_nobody", "c_elsewhere"]) expect(isContractError(await send(target, fromBeta), "refused")).toBe(true);
    // One that can't be read on Studio now is asked again, not given up.
    expect(isContractError(await send("c_unread", fromBeta), "busy")).toBe(true);
    // Refused: a forged sender — Alpha's main conversation from Laptop (she runs on Studio), another bot's main
    // conversation named as the sender's, a bot nobody knows, a side thread whose copy here runs on Studio.
    for (const forged of [{ bot: "alpha", session: "b_alpha" }, { bot: "alpha", session: "b_beta" }, { bot: "nobody", session: "b_nobody" }, { bot: "beta", session: "t_beta3" }]) {
      expect(isContractError(await send("b_alpha", { ...fromBeta, ...forged }), "refused")).toBe(true);
    }
    // A session reaches Alpha only once Alpha messaged it first (this computer's own record); a session whose copy says it
    // runs here is refused; one whose copy hasn't arrived yet is asked to try again (`busy`).
    expect(isContractError(await send("b_alpha", fromSession("c_laptop")), "refused")).toBe(true);
    wrote["c_laptop"] = ["alpha"];
    expect(await send("b_alpha", fromSession("c_laptop"))).toEqual(taken);
    expect(isContractError(await send("c_project", fromSession("c_studio2")), "refused")).toBe(true);
    expect(isContractError(await send("c_project", fromSession("c_notyet")), "busy")).toBe(true);
    expect(isContractError(await send("b_alpha", { ...fromBeta, session: "t_beta9" }), "busy")).toBe(true);
    // The engine's own notice (a message the session sent wasn't delivered) reaches a session that runs here, never a copy.
    const notice = { from: "notice" as const, label: "Not delivered", text: "Your message to c_x was not delivered: it ended." };
    expect(await send("c_project", notice)).toEqual(taken);
    expect(isContractError(await send("c_elsewhere", notice), "refused")).toBe(true);
    // Its own note too (the person took over the session's browser tab), which starts no turn there.
    const note = { from: "note" as const, label: "Browser", text: "The person took over the browser tab.", by: { kind: "core" as const } };
    expect(await send("c_project", note)).toEqual(taken);
    expect(isContractError(await send("c_elsewhere", note), "refused")).toBe(true);
    expect(delivered).toEqual(["b_alpha", "t_alpha1", "b_alpha", "b_alpha", "b_alpha", "c_project", "c_project", "b_alpha", "c_project", "c_project"]);
    // Refused: a request naming another computer than the link's peer, and malformed inputs.
    const link = await laptop.transport.connect(studio.id);
    const ask = (params: unknown) => link.request("link.session.deliver", params).catch((e: unknown) => e);
    expect(isContractError(await ask({ id: "b_alpha", computer: "Studio", input: fromBeta }), "refused")).toBe(true);
    for (const input of [
      { ...fromBeta, extra: "a field the protocol doesn't name" },
      { from: "bot", bot: "beta", text: "no session" },
      { from: "routine", routine: "r_1", text: "no name or side thread" },
      { from: "agent", agent: "", text: "an empty agent" },
      { from: "bot", bot: "beta", session: "b_beta", text: 42 },
      { from: "note", label: "x", text: "a plugin's note", by: { kind: "plugin", pluginId: "acme/notes" } },
      { from: "note", label: "x", text: "a note that names no one" },
    ]) {
      expect(isContractError(await ask({ id: "b_alpha", computer: "Laptop", input }), "invalid")).toBe(true);
    }
    expect(isContractError(await ask({ id: "b_alpha", input: fromBeta }), "invalid")).toBe(true);
    expect(delivered).toHaveLength(10);
  });
});
