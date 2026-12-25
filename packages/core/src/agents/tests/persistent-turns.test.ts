// Long quiet turns and the person's message during a turn (the owner's persistent level, 2026-12-16): the stall watchdog's
// limit follows the session's effort, and a message the person sends while a turn runs reaches it where the agent has a way
// (Codex's `_session/steering`), or waits for the next turn, never lost and never sent twice. The scripted agent stands in
// for the real one, on the world's fake clock.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { AGENT_STALL_MS, AGENT_STALL_MAX_MS, AGENT_STALL_XHIGH_MS, stallLimitFor, type AgentQuirks } from "../../contracts/agent-backend";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import { advanceAndSettle, flush } from "../../contracts/fakes/clock";
import { INPUTS_DROPPED_EVENT, STEER_UNCLEAR_WHY } from "../../sessions/durable-host";
import { STEER_TIMEOUT_MS } from "../acp/session";
import { waitFor, World, type WorldOptions } from "./world";

// Real processes: generous on a loaded CI runner.
setDefaultTimeout(60_000);

let world: World | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});
const make = (o: WorldOptions = {}) => (world = new World(o));

/** A bot's agent at this effort, its one turn waiting on the agent (it says one thing, then goes quiet). */
async function quietTurn(w: World, effort?: string) {
  const r = await w.manager.start({
    caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" },
    backend: "fake", prompt: "Think it through.", root: "home/Studio/project1", title: "Think",
    ...(effort === undefined ? {} : { effort }),
  });
  await waitFor(() => w.report("blocked").length > 0, "the agent to go quiet");
  return r.sessionId;
}

const endsOf = (w: World, id: string) => w.host.history(id).filter((r) => r.type === "turn_ended").map((r) => (r as unknown as { end: { reason: string; text?: string; failure?: string } }).end);

describe("the silence limit follows the effort", () => {
  test("the limits by effort name: 10 minutes up to high and for a name not known, 30 at xhigh, 60 at max and ultra, none at persistent", () => {
    for (const e of [undefined, "minimal", "low", "medium", "high", "default", "something-new"]) expect(stallLimitFor(e)).toBe(AGENT_STALL_MS);
    expect(AGENT_STALL_MS).toBe(10 * 60_000);
    expect(stallLimitFor("xhigh")).toBe(AGENT_STALL_XHIGH_MS);
    expect(stallLimitFor("max")).toBe(AGENT_STALL_MAX_MS);
    expect(stallLimitFor("ultra")).toBe(AGENT_STALL_MAX_MS);
    expect(stallLimitFor("Persistent")).toBeNull();
    expect(AGENT_STALL_XHIGH_MS).toBeGreaterThan(AGENT_STALL_MS);
    expect(AGENT_STALL_MAX_MS).toBeGreaterThan(AGENT_STALL_XHIGH_MS);
  });

  test("at the middle effort a turn silent for 11 minutes is ended, in today's words", async () => {
    const w = make({ script: [[{ say: "Thinking." }, { wait: true }]] });
    const id = await quietTurn(w, "medium");
    await advanceAndSettle(w.clock, 9 * 60_000, 60_000);
    expect(w.host.get(id)!.status).toBe("prompting");
    await advanceAndSettle(w.clock, 2 * 60_000, 60_000);
    await waitFor(() => w.host.get(id)!.failure === "stalled", "the stall");
    expect(endsOf(w, id).at(-1)).toMatchObject({ reason: "failed", failure: "stalled", text: "The agent made no progress for 10 minutes, so MOSS stopped it." });
  });

  test("at the highest effort a turn silent for 11 minutes is not ended, and reads as working; past its own hour it is", async () => {
    const w = make({ script: [[{ say: "Thinking." }, { wait: true }]] });
    const id = await quietTurn(w, "max");
    await advanceAndSettle(w.clock, 11 * 60_000, 60_000);
    await flush();
    expect(w.host.get(id)!.status).toBe("prompting");
    expect(w.host.get(id)!.failure).toBeUndefined();
    await advanceAndSettle(w.clock, 50 * 60_000, 60_000);
    await waitFor(() => w.host.get(id)!.failure === "stalled", "the stall at the hour");
    expect(endsOf(w, id).at(-1)?.text).toBe("The agent made no progress for 60 minutes, so MOSS stopped it.");
  });

  test("at the persistent effort a turn silent for three hours is not ended; the Stop still ends it at once", async () => {
    const w = make({ script: [[{ say: "Waiting on the clock." }, { wait: true }]] });
    const id = await quietTurn(w, "persistent");
    expect(w.report("config").some((c) => c["option"] === "effort" && c["value"] === "persistent")).toBe(true);
    await advanceAndSettle(w.clock, 3 * 60 * 60_000, 60_000);
    await flush();
    expect(w.host.get(id)!.status).toBe("prompting");
    expect(w.host.get(id)!.failure).toBeUndefined();
    await w.manager.stop(id, { bot: "alpha" });
    expect(w.host.get(id)!.status).toBe("stopped");
  });

  test("at the persistent effort an agent whose process dies still ends its turn, by the exit", async () => {
    const w = make({ script: [[{ say: "Waiting on the clock." }, { wait: true }]] });
    const id = await quietTurn(w, "persistent");
    process.kill(Number(w.report("started")[0]!["pid"]), "SIGKILL");
    await waitFor(() => w.host.get(id)!.failure === "crashed", "the crash");
    expect(endsOf(w, id).at(-1)).toMatchObject({ reason: "failed", failure: "crashed" });
  });
});

/** The scripted agent with Codex's way into a running turn. */
const STEERS: AgentQuirks = { ...WELL_BEHAVED_QUIRKS, turns: { ...WELL_BEHAVED_QUIRKS.turns, steering: "_session/steering" } };

/** A bot's agent on the real session host, its first turn waiting; then the person's message during it. */
async function messageDuringTurn(w: World) {
  const r = await w.delegate();
  await waitFor(() => w.report("blocked").length > 0, "the turn to be running");
  const sent = await w.host.sendUser(r.sessionId, { text: "Also check the staging logs.", device: "dev-phone", sentAt: w.clock.now(), clientMessageId: "c_steer" });
  return { id: r.sessionId, sent };
}

const promptsWith = (w: World, text: string) => w.report("prompt").filter((p) => String(p["text"]).includes(text));
const requeued = (w: World, id: string) => w.host.history(id).filter((r) => r.type === "input" && (r as { requeues?: number }).requeues !== undefined);
const dropped = (w: World, id: string) => w.host.history(id).filter((r) => r.type === "driver" && (r as unknown as { event: { type: string } }).event.type === INPUTS_DROPPED_EVENT).map((r) => (r as unknown as { event: { why: string } }).event);
const wake = (w: World) => process.kill(Number(w.report("started")[0]!["pid"]), "SIGUSR2");

describe("the person's message during a turn", () => {
  test("to an agent that steers, it joins the running turn once and is never sent as a prompt too", async () => {
    const w = make({ durableHost: true, quirks: STEERS, script: [[{ say: "Working." }, { wait: true }, { say: "Done." }], [{ say: "next" }]] });
    const { id, sent } = await messageDuringTurn(w);
    expect(sent.disposition).toBe("folded");
    const steer = await waitFor(() => w.report("steer")[0], "the steer");
    // (It is a bot's agent, which the person's first message there tells that they are there now.)
    expect(steer).toMatchObject({ text: expect.stringMatching(/^Also check the staging logs\.\n\n\[The person has written/), turn: true, idle: "promptRequired" });
    wake(w);
    await waitFor(() => w.host.get(id)?.status === "idle" ? true : undefined, "the turn's end");
    await flush();
    expect(w.report("steer")).toHaveLength(1);
    expect(promptsWith(w, "staging logs")).toHaveLength(0);
    expect(requeued(w, id)).toHaveLength(0);
    expect(dropped(w, id)).toHaveLength(0);
  });

  test("a steer the agent answers failed waits for the next turn and is sent once, then", async () => {
    const w = make({ durableHost: true, quirks: STEERS, steer: "failed", script: [[{ say: "Working." }, { wait: true }, { say: "Done." }], [{ say: "Checked." }]] });
    const { id, sent } = await messageDuringTurn(w);
    expect(sent.disposition).toBe("folded");
    await waitFor(() => requeued(w, id).length === 1 ? true : undefined, "the message put in line");
    expect(promptsWith(w, "staging logs")).toHaveLength(0);
    wake(w);
    await waitFor(() => promptsWith(w, "staging logs").length === 1 ? true : undefined, "the next turn's prompt");
    await waitFor(() => w.host.get(id)?.status === "idle" ? true : undefined, "idle again");
    await flush();
    expect(promptsWith(w, "staging logs")).toHaveLength(1);
    expect(w.report("steer")).toHaveLength(1);
  });

  test("a steer that gets no answer is neither sent again nor queued; the conversation says it may have reached the agent", async () => {
    const w = make({ durableHost: true, quirks: STEERS, steer: "hang", script: [[{ say: "Working." }, { wait: true }, { say: "Done." }], [{ say: "next" }]] });
    const { id } = await messageDuringTurn(w);
    await waitFor(() => w.report("steer")[0], "the steer");
    await advanceAndSettle(w.clock, STEER_TIMEOUT_MS + 1_000, 1_000);
    await waitFor(() => dropped(w, id).length === 1 ? true : undefined, "the message marked");
    expect(dropped(w, id)[0]!.why).toBe(STEER_UNCLEAR_WHY);
    wake(w);
    await waitFor(() => w.host.get(id)?.status === "idle" ? true : undefined, "the turn's end");
    await flush();
    expect(promptsWith(w, "staging logs")).toHaveLength(0);
    expect(requeued(w, id)).toHaveLength(0);
    expect(w.report("steer")).toHaveLength(1);
  });

  test("to an agent with no way into a running turn, it is queued as before and sent once as the next prompt", async () => {
    const w = make({ durableHost: true, script: [[{ say: "Working." }, { wait: true }, { say: "Done." }], [{ say: "Checked." }]] });
    const { id, sent } = await messageDuringTurn(w);
    expect(sent.disposition).toBe("queued");
    wake(w);
    await waitFor(() => promptsWith(w, "staging logs").length === 1 ? true : undefined, "the next turn's prompt");
    await waitFor(() => w.host.get(id)?.status === "idle" ? true : undefined, "idle again");
    await flush();
    expect(promptsWith(w, "staging logs")).toHaveLength(1);
    expect(w.report("steer")).toHaveLength(0);
  });
});
