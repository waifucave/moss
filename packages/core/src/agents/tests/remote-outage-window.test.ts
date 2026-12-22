// An agent on another computer past the lease record's end, while the handshake can't be reached and the spec's
// exception lets the holder act on (lease.ts `outlasting`): the holder (Studio, running the bot) opens the agent on
// Laptop and its events, transcript and turn end come back; Laptop's own acts toward Studio are refused. Each computer's
// fence is the product's own (`leaseFence`, tree/fencing.ts) over a lease whose record ran out (no holder in its view)
// and whose own rule names Studio as the holder acting on.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { FencingToken, LeaseView } from "@waifucave/moss-protocol";
import { isContractError } from "../../contracts/common";
import { leaseFence } from "../../tree/fencing";
import { waitFor } from "./world";
import { closePair, delegate, LAPTOP, make, notification, STUDIO } from "./pair";

setDefaultTimeout(60_000);
afterEach(closePair);

const WINDOW: FencingToken = { scope: "acct_1", epoch: 3, holder: STUDIO };

/** A computer's fence past its record's end: its view names no holder, and `acting` says whether its own rule still
 *  names Studio. */
function windowFence(self: string, acting: () => boolean = () => true) {
  const state = { main: STUDIO, holder: null, scope: "acct_1", epoch: 3, expiresAt: null, refresher: null, state: "unreachable" } as LeaseView;
  return leaseFence({ self, state: () => state, watch: () => () => {}, outlasting: () => (acting() ? { ...WINDOW } : undefined) });
}

describe("an agent on another environment, past the lease record's end with the holder acting on", () => {
  test("the holder opens it there, and its events, transcript and turn end come back to the holder", async () => {
    const p = make({ b: { script: [[{ say: "Working. " }, { say: "Done in the window." }]] }, actFenceA: windowFence(STUDIO), actFenceB: windowFence(LAPTOP) });
    const r = await delegate(p);
    const n = await waitFor(() => notification(p.a), "the task notification");
    expect(n).toMatchObject({ agent: r.sessionId, stopReason: "end_turn", text: "Working. Done in the window." });
    const log = p.a.host.history(r.sessionId).filter((x) => x.type === "driver").map((x) => (x as { event: { type: string } }).event.type);
    expect(log).toEqual(expect.arrayContaining(["agent_started", "agent_text"]));
  });

  test("the other environment's own agent open toward the holder is refused not_main", async () => {
    const p = make({ b: { script: [[{ say: "Done." }]] }, actFenceA: windowFence(STUDIO), actFenceB: windowFence(LAPTOP) });
    const laptop = await p.net.endpoint(LAPTOP).connect(STUDIO);
    const open = { id: "agent_window01", backend: "fake", root: "home/Studio/project1", bot: "alpha", parent: "s_alpha", paused: false, epoch: "laptop:1", fence: { ...WINDOW } };
    expect(isContractError(await laptop.request("agent.open", open).catch((e: unknown) => e), "not_main")).toBe(true);
    // Nor is a message for an agent Studio never placed there taken as the leg back of one.
    expect(isContractError(await laptop.request("agent.message", { id: "agent_window01", text: "hi", fence: { ...WINDOW } }).catch((e: unknown) => e), "not_main")).toBe(true);
  });

  test("once the other environment's own rule no longer names the holder, the holder's open is refused there", async () => {
    const p = make({ b: { script: [[{ say: "Done." }]] }, actFenceA: windowFence(STUDIO), actFenceB: windowFence(LAPTOP, () => false) });
    expect(isContractError(await delegate(p).catch((e: unknown) => e), "not_main")).toBe(true);
  });
});
