// Another maker's agent that goes on by itself after its answer (a command or a helper of its own in the background) and asks then: its request is
// the person's card as one made during a turn is, at every level that shows one.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { waitFor } from "./world";
import { oddWorld, type OddWorld } from "./odd-agent";

setDefaultTimeout(60_000);
let odd: OddWorld | undefined;
afterEach(async () => { await odd?.close(); odd = undefined; });

const ASKS_LATE = `
on["session/prompt"] = () => {
  if (first("asked")) setTimeout(async () => {
    update({ sessionUpdate: "tool_call", toolCallId: "late", title: "Edit notes.txt", kind: "edit", status: "pending" });
    note({ answer: await ask("session/request_permission", { sessionId: "s1", toolCall: { toolCallId: "late", title: "Edit notes.txt", kind: "edit" }, options: [{ optionId: "yes", name: "Yes", kind: "allow_once" }, { optionId: "no", name: "No", kind: "reject_once" }] }) });
  }, 200);
  say("done");
  return { stopReason: "end_turn" };
};`;

async function answer(o: OddWorld, kind: "approve" | "deny") {
  const { approvals, clock } = o.world;
  const card = await waitFor(() => approvals.cards()[0], "the card");
  const frame = approvals.frameChannel(card.id)!;
  expect(await approvals.answer(card.id, { optionId: card.options.find((x) => x.kind === kind)!.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: clock.now() } }, { role: "app" })).toBe("accepted");
  return card;
}

for (const [pressed, picked] of [["approve", "yes"], ["deny", "no"]] as const) {
  test(`asked after its turn ended: a card, and ${pressed} reaches the agent`, async () => {
    const o = (odd = await oddWorld(ASKS_LATE, { level: "ask" }));
    await o.send("one");
    await o.ended(1);
    const card = await answer(o, pressed);
    expect(card.session).toBe(o.id);
    expect(await waitFor(() => o.noted("answer")[0], "the agent's answer")).toEqual({ outcome: { outcome: "selected", optionId: picked } });
  });
}

test("a message sent meanwhile leaves the card standing, and the end of the agent's program takes it away", async () => {
  const o = (odd = await oddWorld(ASKS_LATE, { level: "ask" }));
  await o.send("one");
  await o.ended(1);
  const { approvals } = o.world;
  await waitFor(() => approvals.cards()[0], "the card");
  await o.send("two");
  await o.ended(2);
  expect(approvals.cards()).toHaveLength(1);
  process.kill(o.pids()[0]!, "SIGKILL");
  await waitFor(() => approvals.cards().length === 0 || undefined, "the card to go");
});

test("fully automatic answers it at once, and read only refuses it", async () => {
  for (const [level, picked] of [["automatic", "yes"], ["read-only", "no"]] as const) {
    const o = (odd = await oddWorld(ASKS_LATE, { level }));
    await o.send("one");
    await o.ended(1);
    expect(await waitFor(() => o.noted("answer")[0], "the agent's answer")).toEqual({ outcome: { outcome: "selected", optionId: picked } });
    expect(o.world.approvals.cards()).toHaveLength(0);
    await o.close();
    odd = undefined;
  }
});

const ASK = `const asks = async () => { note({ answer: await ask("session/request_permission", { sessionId: "s1", toolCall: { toolCallId: "late", title: "Edit notes.txt", kind: "edit" }, options: [{ optionId: "yes", name: "Yes", kind: "allow_once" }, { optionId: "no", name: "No", kind: "reject_once" }] }) }); };`;

test("fully automatic: asked after the person's Stop has ended the turn, it is answered cancelled; after their next message it is answered as ever", async () => {
  const o = (odd = await oddWorld(`${ASK}
let end;
on["session/cancel"] = () => { end({ stopReason: "cancelled" }); setTimeout(asks, 100); };
on["session/prompt"] = () => { if (first("stopped")) { say("working"); return new Promise((r) => { end = r; }); } setTimeout(asks, 100); say("done"); return { stopReason: "end_turn" }; };`, { level: "automatic" }));
  await o.send("one");
  await waitFor(() => o.said().includes("working") || undefined, "its first words");
  await o.stop();
  await o.ended(1);
  expect(await waitFor(() => o.noted("answer")[0], "the first answer")).toEqual({ outcome: { outcome: "cancelled" } });
  await o.send("two");
  await o.ended(2);
  expect(await waitFor(() => o.noted("answer")[1], "the second answer")).toEqual({ outcome: { outcome: "selected", optionId: "yes" } });
});

test("a finished plan sent after its turn ended is answered cancelled, at every level", async () => {
  for (const level of ["automatic", "ask"] as const) {
    const o = (odd = await oddWorld(`
on["session/prompt"] = () => {
  setTimeout(async () => { note({ answer: await ask("session/request_permission", { sessionId: "s1", toolCall: { toolCallId: "plan", title: "Ready to code?", kind: "switch_mode", rawInput: { plan: "1. Make the file." } }, options: [{ optionId: "yes", name: "Yes", kind: "allow_once" }, { optionId: "no", name: "No", kind: "reject_once" }] }) }); }, 200);
  say("done");
  return { stopReason: "end_turn" };
};`, { level }));
    await o.send("one");
    await o.ended(1);
    expect(await waitFor(() => o.noted("answer")[0], "the agent's answer")).toEqual({ outcome: { outcome: "cancelled" } });
    expect(o.world.approvals.cards()).toHaveLength(0);
    await o.close();
    odd = undefined;
  }
});
