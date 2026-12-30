// A bot followed through another computer than the one it runs on: what it does, and the bubbles of the answer it is writing, are
// there while it writes. Lane D's real host on two computers, the records' sync and the live one between them, over the links.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TurnSteps } from "../../bots/turn-steps";
import { SystemClock } from "../../clock/system-clock";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { hostForSync } from "../../daemon-session-sync";
import { makeLinkCluster } from "../../links/testing";
import { DurableSessionHost } from "../../sessions/durable-host";
import { LiveTurnSync } from "../live-turns";
import { SessionRecordSync } from "../session-records";

let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

async function waitFor(what: string, cond: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

/** The answer's shape that came all at once: paragraphs, a table, a list. */
const ANSWER = [
  "I found three that fit, all with a direct train.",
  "The first one is the quietest. It has its own garden and the beach is four minutes away on foot.",
  "Here is how they compare:",
  "| Place | Price | Beach |\n|---|---|---|\n| Casa Azul | 90 | 4 min |\n| The Mill | 75 | 12 min |\n| Pine House | 110 | 2 min |",
  "What speaks for each of them:\n\n- **Casa Azul**: quiet, with a garden\n- **The Mill**: the cheapest\n- **Pine House**: closest to the water",
  "I would take Casa Azul.",
];

/** The laptop runs the bot; the person follows it on the studio, as a phone linked to that one does. */
async function two() {
  const c = await makeLinkCluster(["Laptop", "Studio"], { clock: new SystemClock() });
  stops.push(() => c.close());
  const clock = new FakeClock(), hosts = new Map<string, DurableSessionHost>(), drivers = new Map<string, FakeSessionDriver>();
  const [laptopDev, studioDev] = [c.devices.get("Laptop")!, c.devices.get("Studio")!];
  for (const [name, dev] of [["Laptop", laptopDev], ["Studio", studioDev]] as const) {
    const home = mkdtempSync(join(tmpdir(), "moss-live-"));
    stops.push(() => rmSync(home, { recursive: true, force: true }));
    const host = new DurableSessionHost({ home, clock, computer: name, runsHere: () => name === "Laptop", mayStart: () => name === "Laptop" });
    const holder = () => laptopDev.id;
    const sync = new SessionRecordSync({ self: dev.id, computer: () => name, transport: dev.transport, registry: dev.registry, host: hostForSync(host), holder });
    const live = new LiveTurnSync({ computer: () => name, transport: dev.transport, registry: dev.registry, host, holder });
    stops.push(() => { live.close(); sync.close(); });
    const driver = new FakeSessionDriver({ canFold: true });
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Laptop" }, driver);
    hosts.set(name, host);
    drivers.set(name, driver);
  }
  const laptop = hosts.get("Laptop")!, studio = hosts.get("Studio")!, driver = drivers.get("Laptop")!;
  await laptopDev.transport.connect(studioDev.id);
  // What the studio's clients are told, in order: as `session.attach` puts it together.
  const heard: string[] = [];
  const steps = new TurnSteps({ session: "b_alpha", now: () => clock.now(), later: () => () => {}, say: (t) => heard.push(`step: ${t}`) });
  steps.begin([], false);
  studio.subscribe("b_alpha", (r) => { if (r.type === "driver" && r.event.type === "assistant_message") heard.push("answer"); steps.record(r); });
  studio.onTransient("b_alpha", (e) => { if (e.type === "reply_bubble") heard.push(`${e["first"] === true ? "first" : "next"}: ${String(e["text"]).trim().split("\n")[0]}`); steps.event(e); });
  const ask = async (text: string) => {
    await laptop.sendUser("b_alpha", { text, device: "laptop", sentAt: clock.now(), clientMessageId: `m-${text}` });
    await flush();
    await waitFor("the turn on the studio", () => studio.head("b_alpha") === laptop.head("b_alpha"));
  };
  const copied = () => waitFor("the studio's copy", () => studio.head("b_alpha") === laptop.head("b_alpha"));
  return { c, laptop, studio, laptopDev, studioDev, driver, heard, ask, copied };
}

describe("a bot followed through another computer", () => {
  test("its thoughts, and each bubble of an answer with a table and a list, are there while it still writes", async () => {
    const w = await two();
    await w.ask("a house by the sea?");
    w.driver.emit({ type: "thinking_delta", threadId: "main", blockId: "b", phase: "delta", title: "Comparing the houses" });
    await waitFor("the thought", () => w.heard.includes("step: Comparing the houses"));
    w.laptop.modelLoads((id) => id === "b_alpha", true);
    w.laptop.modelLoads((id) => id === "b_alpha", false);
    await waitFor("that the model there was loaded", () => w.heard.at(-1) === "step: Thinking" && w.heard.length > 2);
    w.driver.emit({ type: "tool_call", threadId: "main", callId: "1", name: "WebSearch", argsJson: JSON.stringify({ query: "houses by the sea" }) });
    w.driver.emit({ type: "tool_result", threadId: "main", callId: "1", output: "", isError: false });
    await w.copied();
    // The answer comes a few letters at a time; after each block the ones before it are there, long before the end.
    const text = ANSWER.join("\n\n"), counts: number[] = [];
    const bubbles = () => w.heard.filter((h) => /^(first|next):/.test(h));
    let at = 0;
    for (let i = 1; i < ANSWER.length; i++) {
      // A few letters say what comes next; a table is one once the line under its heads is there.
      const next = ANSWER[i]!, says = next.startsWith("|") ? next.split("\n").slice(0, 2).join("\n").length + 1 : 10;
      const upTo = ANSWER.slice(0, i).join("\n\n").length + 2 + says;
      for (; at < upTo; at += 7) w.driver.emit({ type: "assistant_delta", threadId: "main", delta: text.slice(at, at + 7) });
      await waitFor(`bubble ${i}`, () => bubbles().length >= i);
      counts.push(bubbles().length);
    }
    expect(counts).toEqual(ANSWER.slice(1).map((_, i) => i + 1));
    expect(w.heard).not.toContain("answer");
    expect(w.studio.replySoFar("b_alpha").trim()).toBe(ANSWER.slice(0, -1).join("\n\n"));
    w.driver.emit({ type: "assistant_delta", threadId: "main", delta: text.slice(at) });
    w.driver.emit({ type: "assistant_message", threadId: "main", text });
    await w.copied();
    expect(bubbles()).toEqual(ANSWER.slice(0, -1).map((b, i) => `${i === 0 ? "first" : "next"}: ${b.split("\n")[0]}`));
    expect(w.heard.filter((h) => !/^(first|next):/.test(h))).toEqual(["step: Thinking", "step: Comparing the houses", "step: Loading the local model", "step: Thinking", "step: Searching for houses by the sea", "step: Writing", "answer", "step: null"]);
    expect(w.studio.replySoFar("b_alpha")).toBe("");
    // None of it is kept: both logs hold the same records.
    expect(w.studio.history("b_alpha").map((r) => r.type)).toEqual(w.laptop.history("b_alpha").map((r) => r.type));
  });

  test("a computer whose link comes up in the middle gets the answer so far with the next bubble; the next answer begins anew", async () => {
    const w = await two();
    await w.ask("dinner?");
    w.driver.emit({ type: "assistant_delta", threadId: "main", delta: "Egg fried rice.\n\nBeat" });
    await waitFor("the first bubble", () => w.heard.includes("first: Egg fried rice."));
    w.driver.emit({ type: "assistant_message", threadId: "main", text: "Egg fried rice.\n\nBeat two eggs." });
    await w.copied();
    w.c.net.partition(w.laptopDev.key.publicKey, w.studioDev.key.publicKey);
    await waitFor("the link down", () => !w.laptopDev.transport.links().some((l) => l.peer === w.studioDev.id && l.up));
    w.driver.emit({ type: "assistant_delta", threadId: "main", delta: "Or an omelette.\n\nWith" });
    w.c.net.heal(w.laptopDev.key.publicKey, w.studioDev.key.publicKey);
    await waitFor("the link up", () => { void w.laptopDev.transport.connect(w.studioDev.id).catch(() => undefined); return w.laptopDev.transport.links().some((l) => l.peer === w.studioDev.id && l.up); });
    w.driver.emit({ type: "assistant_delta", threadId: "main", delta: " herbs.\n\nWant" });
    await waitFor("the answer so far", () => w.studio.replySoFar("b_alpha") !== "");
    expect(w.studio.replySoFar("b_alpha")).toBe("Or an omelette.\n\nWith herbs.\n\n");
  });

  test("only the environment that runs the bot is heard, and nothing it says is kept as the bot's words", async () => {
    const w = await two();
    await w.ask("dinner?");
    const link = await w.studioDev.transport.connect(w.laptopDev.id);
    const push = (stream: string, events: unknown) => link.request<{ ok: boolean }>("sync.push", { stream, events });
    expect(await push("live:b_alpha", [{ type: "reply_bubble", text: "Hello.\n\n", first: true, at: 0 }])).toEqual({ ok: false });
    expect(await push("live:b_other", [{ type: "assistant_delta", at: 0 }])).toEqual({ ok: false });
    await expect(push("live:b_alpha", "words")).rejects.toThrow();
    expect(w.laptop.replySoFar("b_alpha")).toBe("");
  });

  test("a device that is no computer of the person's is refused, and an over-long text is dropped", async () => {
    const w = await two();
    await w.ask("dinner?");
    const handlers = new Map<string, (raw: unknown, from: string) => unknown>();
    const asked = { ...w.studioDev.registry.get(w.laptopDev.id)! };
    const live = new LiveTurnSync({
      computer: () => "Studio", host: w.studio, registry: { get: (id: string) => id === "phone" ? { ...asked, runsCore: false } : id === "laptop" ? asked : undefined },
      transport: { links: () => [], connect: () => Promise.reject(new Error("none")), handle: (m: string, fn: never) => { handlers.set(m, fn as (raw: unknown, from: string) => unknown); return () => undefined; } } as never,
    });
    stops.push(() => live.close());
    const push = async (from: string, events: unknown) => handlers.get("sync.push")!({ stream: "live:b_alpha", events }, from);
    for (const from of ["phone", "nobody"]) await expect(push(from, [{ type: "reply_bubble", text: "Hello.\n\n", first: true, at: 0 }])).rejects.toThrow("only a paired environment");
    expect(await push("laptop", [{ type: "reply_bubble", text: "a".repeat(200_001), first: true, at: w.studio.head("b_alpha") }])).toEqual({ ok: true });
    expect(w.studio.replySoFar("b_alpha")).toBe("");
    expect(await push("laptop", [{ type: "reply_bubble", text: "Egg fried rice.\n\n", first: true, at: w.studio.head("b_alpha") }])).toEqual({ ok: true });
    expect(w.studio.replySoFar("b_alpha")).toBe("Egg fried rice.\n\n");
  });
});
