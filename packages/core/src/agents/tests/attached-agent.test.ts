import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectRecords } from "../../sessions/wire";
import type { AcpAgentSession } from "../acp/session";
import type { FakeAcpConfig } from "../testing/fake-acp-agent";
import { closePair, make, notification } from "./pair";
import { waitFor, World } from "./world";

setDefaultTimeout(60_000);
let local: World | undefined;
afterEach(async () => {
  await local?.close();
  local = undefined;
  await closePair();
});

function script(w: World, patch: Partial<FakeAcpConfig>) {
  const file = w.agent.config;
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...patch }));
}

async function coding(patch: Partial<FakeAcpConfig>, choice: { model?: string; effort?: string } = {}) {
  const w = (local = new World({ durableHost: true, warmStart: false, script: [[{ say: "ready" }], [{ say: "again" }]] }));
  script(w, patch);
  const device = "d".repeat(16);
  const { sessionId: id } = await w.manager.start({
    caller: { kind: "user", device, clientMessageId: "m0" }, backend: "fake", prompt: "", root: "home/Studio/project1", ...choice,
  });
  const ends = () => w.host.history(id).flatMap((r) => r.type === "turn_ended" ? [r.end] : []);
  const events = (type: string) => w.host.history(id).flatMap((r) => r.type === "driver" && r.event.type === type ? [r.event] : []);
  let count = 0;
  async function send(text: string) {
    await w.host.sendUser(id, { device, text, clientMessageId: "m" + ++count, sentAt: w.clock.now() });
    await waitFor(() => { w.clock.advance(100); return ends().length === count; }, "the end of turn " + count);
  }
  return { w, id, ends, events, send };
}

test("a second failed start still offers a retry and the next try includes both unread messages", async () => {
  const { w, send, events, ends } = await coding({ exitOnNew: true });
  await send("first request");
  await send("second request");
  expect(ends().map((e) => e.unread)).toEqual([true, true]);
  expect(events("agent_error")[1]).toMatchObject({
    code: "process_death", message: "The agent couldn't start because its process exited. MOSS kept your message and will send it with the next try.",
  });
  script(w, { exitOnNew: false });
  await send("back now");
  expect(w.report("prompt").map((p) => p["text"])).toEqual([expect.stringMatching(/first request[\s\S]*second request[\s\S]*back now/)]);
});

test("after Stop the agent's question and page are cancelled without a card until another prompt", async () => {
  const { w, id, send } = await coding({ askOnModel: [
    { mode: "form", message: "Name?", requestedSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } },
    { mode: "url", message: "Sign in", url: "https://example.invalid/" },
  ] });
  await send("one");
  const session = w.manager.sessionOptions(id)!.session as AcpAgentSession;
  const cards: string[] = [];
  session.onQuestion(async () => { cards.push("question"); return { action: "decline" }; });
  session.onPage(async () => { cards.push("page"); return false; });
  await session.cancel();
  await session.setConfig("model", "fake-model-b");
  expect(cards).toEqual([]);
  expect(w.report("client-call").map((r) => r["result"])).toEqual([{ action: "cancel" }, { action: "cancel" }]);
  await send("two");
  await session.setConfig("model", "fake-model-a");
  expect(cards).toEqual(["question", "page"]);
});

test("a remote model change removes the old effort in the owner's record and tells the picker", async () => {
  const p = make({ b: { script: [[{ say: "ready" }]] } });
  script(p.b, { noEffortModel: "fake-model-b" });
  const { sessionId: id } = await p.a.manager.start({
    caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: "fake",
    prompt: "hello", root: "home/Laptop/project1", computer: "Laptop", model: "fake-model-a", effort: "high",
  });
  await waitFor(() => notification(p.a), "the remote answer");
  const record = () => JSON.parse(readFileSync(join(p.a.mossHome, "bots", "alpha", "agents", id, "agent.json"), "utf8"));
  expect(record().effort).toBe("high");
  expect(await p.a.manager.setModel(id, "fake-model-b", "high")).toEqual({ noEffort: true });
  expect(record().model).toBe("fake-model-b");
  expect(record().effort).toBeUndefined();
});

test("a remote start with no effort option also clears the choice on the computer keeping the session", async () => {
  const p = make({ a: { durableHost: true }, b: { script: [[{ say: "ready" }]] } });
  script(p.b, { noEffortModel: "fake-model-b" });
  const { sessionId: id } = await p.a.manager.start({
    caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: "fake",
    prompt: "hello", root: "home/Laptop/project1", computer: "Laptop", model: "fake-model-b", effort: "high",
  });
  await waitFor(() => notification(p.a), "the remote answer");
  expect(p.a.host.get(id)?.effort).toBeUndefined();
  expect(projectRecords(p.a.host.history(id), { kind: "agent" }).filter((e) => e.type === "note" && e["text"] === "This agent doesn't offer an effort setting for this model. MOSS cleared your choice.")).toHaveLength(1);
  const record = JSON.parse(readFileSync(join(p.a.mossHome, "bots", "alpha", "agents", id, "agent.json"), "utf8"));
  expect(record.effort).toBeUndefined();
});

test("when the agent lists options without effort, the session clears it and explains once", async () => {
  const { w, id, send } = await coding({ noEffortModel: "fake-model-b" }, { model: "fake-model-b", effort: "high" });
  await send("one");
  await send("two");
  expect(projectRecords(w.host.history(id), { kind: "coding" }).filter((e) => e.type === "note")).toEqual([
    expect.objectContaining({ from: { kind: "core" }, text: "This agent doesn't offer an effort setting for this model. MOSS cleared your choice." }),
  ]);
  expect(w.host.get(id)?.effort).toBeUndefined();
  expect(w.report("config").some((c) => c["option"] === "effort")).toBe(false);
});
