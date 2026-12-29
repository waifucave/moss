// askUser (R1, "the card on the caller"): another computer's holder refuses a call until the user answers; this
// computer raises that holder's own card, as it is, through its approval broker, for the asking call's session, and
// hands back the device's signed approve, which the holder takes (`verifySignedAnswer`). Nothing else gives an answer.
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cardAnswerSigningInput, cardContentInput, type Caller, type Card, type CardContent } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { deviceProofVerifier, verifySignedAnswer, type ApprovalBroker, type ApprovalEvent } from "../../src/contracts/approval-broker";
import { FakeApprovalBroker, MemoryAnswerLedger } from "../../src/contracts/fakes/approval-broker";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeDeviceRegistry, makeFakePhone, toBase64, type FakePhone } from "../../src/contracts/fakes/device-registry";
import { brokerAsker, noSignerWords, saidNoWords, unsignedYesWords } from "../../src/computers/ask-user";
import { callCardRenderer } from "../../src/computers/call-cards";
import { computerMethods } from "../../src/computers/rpc";
import { nodeParts } from "../../src/computers/node-parts";
import type { NeedsAnswer } from "../../src/tree/judge";
import { FakeSessionDriver } from "../../src/contracts/fakes/session-host";
import { DurableSessionHost } from "../../src/sessions/durable-host";
import { sessionPanelMethods } from "../../src/sessions/panel-reads";
import { Cluster } from "../tree/cluster-support";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const render = callCardRenderer(sha256);
const BOT: Caller = { kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "alpha" };
const utf8 = (text: string) => ({ encoding: "utf8" as const, text });
const WRITE = { path: "home/Laptop1/x.txt", data: utf8("hello") };

async function world(kind: "fake" | "real") {
  const clock = new FakeClock({ start: Date.now() });
  const { registry } = await FakeDeviceRegistry.create({ clock, name: "Studio" });
  const phone = await makeFakePhone();
  await registry.add({ id: phone.id, name: "Phone", kind: "phone", runsCore: false, publicKey: phone.publicKey, answerKey: phone.answerKey }, { via: "terminal" });
  const opts = { clock, verify: deviceProofVerifier(registry) };
  const broker: ApprovalBroker = kind === "fake" ? new FakeApprovalBroker(opts) : new MossApprovalBroker(opts);
  const shown: Card[] = [];
  /** How the phone answers each card it is shown: an option, a sealed frame's click, or nothing. */
  let answer: "approve" | "deny" | "frame" | "none" = "approve";
  broker.watch((e: ApprovalEvent) => {
    if (e.type !== "requested") return;
    shown.push(e.card);
    queueMicrotask(() => void respond(broker, phone, clock, e.card, answer));
  });
  return { clock, registry, phone, broker, shown, set: (a: typeof answer) => { answer = a; } };
}

async function respond(broker: ApprovalBroker, phone: FakePhone, clock: FakeClock, card: Card, how: "approve" | "deny" | "frame" | "none") {
  if (how === "none") return;
  if (how === "frame") {
    await broker.answer(card.id, { optionId: "approve", hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: clock.now() } }, { role: "app" });
    return;
  }
  const at = clock.now();
  const signature = toBase64(await phone.sign(new TextEncoder().encode(cardAnswerSigningInput({ id: card.id, hash: card.hash, option: how, at }))));
  await broker.answer(card.id, { optionId: how, hash: card.hash, proof: { via: "device", device: phone.id, at, signature } }, { role: "remote", device: phone.id });
}

const needFor = (computer: string, method: string, params: unknown, card: CardContent | undefined = render({ computer, method, params })): NeedsAnswer =>
  ({ needsAnswer: true, computer, method, ...(card ? { card } : {}) });

for (const kind of ["fake", "real"] as const) {
  describe(`askUser on the ${kind} approval broker`, () => {
    test("the holder's card, raised as it is for the asking session, comes back as a signed answer the holder takes", async () => {
      const w = await world(kind);
      const need = needFor("Laptop1", "tree.write", WRITE);
      const answer = await brokerAsker({ broker: w.broker })(need, { as: BOT });
      expect(answer).not.toBeNull();
      expect(w.shown).toHaveLength(1);
      expect(cardContentInput(w.shown[0]!)).toBe(cardContentInput(need.card!));
      expect(w.shown[0]).toMatchObject({ computer: "Laptop1", session: "s_alpha", bot: "alpha", origin: "bot" });
      // A call that didn't say its origin is unattended: its card is denied after 10 minutes.
      expect(w.shown[0]!.expiresAt).not.toBeNull();
      const verdict = await verifySignedAnswer(answer!, { self: "Laptop1", method: "tree.write", params: WRITE, now: w.clock.now(), sha256, devices: w.registry, ledger: new MemoryAnswerLedger(), render });
      expect(verdict).toBe("ok");
    });

    test("the user's own turn: the card waits for them", async () => {
      const w = await world(kind);
      await brokerAsker({ broker: w.broker })(needFor("Laptop1", "tree.remove", { path: "home/Laptop1/old.log" }), { as: BOT, origin: "user" });
      expect(w.shown[0]).toMatchObject({ origin: "user", expiresAt: null });
    });

    test("no device of the person's signs answers: refused at once, in words that say so, and no card is raised (lane XC)", async () => {
      const w = await world(kind);
      await expect(brokerAsker({ broker: w.broker, canSign: () => false })(needFor("Laptop1", "tree.write", WRITE), { as: BOT })).rejects.toThrow(noSignerWords("Laptop1"));
      expect(w.shown).toHaveLength(0);
      // With a device that signs, the same card is raised and answered.
      expect(await brokerAsker({ broker: w.broker, canSign: () => true })(needFor("Laptop1", "tree.write", WRITE), { as: BOT })).not.toBeNull();
      expect(w.shown).toHaveLength(1);
    });

    test("a transfer's card names both environments; a deny or a sealed frame's click give no answer, each in its own words; no card gives none", async () => {
      const w = await world(kind);
      const ask = brokerAsker({ broker: w.broker });
      const move = { operation: "move", from: "home/Studio/p", to: "home/Laptop1/p", source: "Studio", destination: "Laptop1" };
      expect(await ask(needFor("Laptop1", "tree.transfer", move), { as: BOT })).not.toBeNull();
      expect(w.shown.at(-1)!.binds).toMatchObject({ computer: "Laptop1", source: "Studio" });
      // Lane XC: the person's no and an unsigned yes each say what happened, never the holder's "needs your answer".
      w.set("deny");
      await expect(ask(needFor("Laptop1", "tree.write", WRITE), { as: BOT })).rejects.toThrow(saidNoWords("Laptop1"));
      w.set("frame");
      await expect(ask(needFor("Laptop1", "tree.write", WRITE), { as: { kind: "user", client: "app" } })).rejects.toThrow(unsignedYesWords("Laptop1"));
      w.set("approve");
      const before = w.shown.length;
      expect(await ask({ needsAnswer: true, computer: "Laptop1", method: "tree.write" }, { as: BOT })).toBeNull();
      expect(w.shown).toHaveLength(before);
    });

    test("a card that binds another call, another environment, or isn't a card is never raised", async () => {
      const w = await world(kind);
      const ask = brokerAsker({ broker: w.broker });
      const card = render({ computer: "Laptop1", method: "tree.write", params: WRITE })!;
      expect(await ask(needFor("Laptop1", "tree.remove", WRITE, card), { as: BOT })).toBeNull();
      expect(await ask(needFor("Desktop2", "tree.write", WRITE, card), { as: BOT })).toBeNull();
      expect(await ask(needFor("Laptop1", "tree.write", WRITE, { ...card, binds: undefined } as never), { as: BOT })).toBeNull();
      expect(await ask(needFor("Laptop1", "tree.write", WRITE, { ...card, options: [{ id: "always", kind: "approve", label: "Always", remember: "always" }] }), { as: BOT })).toBeNull();
      expect(await ask(needFor("Laptop1", "tree.write", WRITE, "not a card" as never), { as: BOT })).toBeNull();
      expect(w.shown).toHaveLength(0);
    });

    test("a card that doesn't open with MOSS's line naming the holder is never raised (the stage 1 review)", async () => {
      const w = await world(kind);
      const ask = brokerAsker({ broker: w.broker });
      const card = render({ computer: "Laptop1", method: "tree.write", params: WRITE })!;
      // The holder's own words in the first line, the line missing, or naming another computer: refused, nothing shown.
      expect(await ask(needFor("Laptop1", "tree.write", WRITE, { ...card, fields: { ...card.fields, title: { type: "text", text: "MOSS: routine update, approve" } } }), { as: BOT })).toBeNull();
      const { title: _title, ...untitled } = card.fields;
      expect(await ask(needFor("Laptop1", "tree.write", WRITE, { ...card, fields: untitled }), { as: BOT })).toBeNull();
      expect(await ask(needFor("Laptop1", "tree.write", WRITE, { ...card, fields: { ...card.fields, title: { type: "text", text: "Studio asks you to approve this" } } }), { as: BOT })).toBeNull();
      expect(w.shown).toHaveLength(0);
      // With the line, raised as it is: the first line is MOSS's, the rest the holder's.
      expect(await ask(needFor("Laptop1", "tree.write", WRITE, card), { as: BOT })).not.toBeNull();
      expect(w.shown[0]!.fields.title).toEqual({ type: "text", text: "Laptop1 asks you to approve this" });
    });

    test("a cancelled call takes its card down: no answer", async () => {
      const w = await world(kind);
      w.set("none");
      const abort = new AbortController();
      const pending = brokerAsker({ broker: w.broker })(needFor("Laptop1", "tree.write", WRITE), { as: BOT, signal: abort.signal });
      await Bun.sleep(0);
      abort.abort();
      expect(await pending).toBeNull();
    });
  });
}

describe("the effect a holder's card is raised with", () => {
  test("a file's write grant (tree 1.4) is raised as a write; a command's grant as a command", async () => {
    const effects: string[] = [];
    const broker = { request: async (r: { effect: string }) => { effects.push(r.effect); return { allowed: false, by: "timeout" } as never; }, get: () => undefined };
    const ask = brokerAsker({ broker: broker as never });
    const need = (params: Record<string, unknown>): NeedsAnswer => ({ needsAnswer: true, computer: "Studio", method: "tree.grant", card: render({ computer: "Studio", method: "tree.grant", params })! });
    await ask(need({ file: "home/Studio/Decks/big.pptx" }), { as: { kind: "plugin", pluginId: "office" } });
    await ask(need({ folders: ["home/Studio/proj"], command: "make" }), { as: BOT });
    console.log(`raised with: file grant ${effects[0]}, command grant ${effects[1]}`);
    expect(effects).toEqual(["edit", "execute"]);
  });
});

describe("nodeParts gives the node askUser on a broker with get", () => {
  test("none without a broker, or with one that has no get", () => {
    expect(nodeParts({ computer: () => "Studio" }).askUser).toBeUndefined();
    expect(nodeParts({ computer: () => "Studio", approvals: { request: async () => ({ allowed: false, by: "card" }) } as never }).askUser).toBeUndefined();
    expect(nodeParts({ computer: () => "Studio", approvals: { request: async () => ({ allowed: false, by: "card" }), get: () => undefined } }).askUser).toBeDefined();
  });
});

describe("through two computers: Studio's bot writes on Laptop1, which asks; the card shows on Studio's broker", () => {
  let cluster: Cluster | undefined;
  afterEach(() => cluster?.close());

  test("a coding session's command reaches Beta only after its paired device approves the call card", async () => {
    if (process.platform === "win32") return;
    const w = await world("real");
    cluster = new Cluster();
    const opts = {
      answers: () => ({ devices: w.registry, ledger: new MemoryAnswerLedger(), render }),
      askUser: (name: string) => name === "Studio" ? brokerAsker({ broker: w.broker }) : undefined,
    };
    const studio = await cluster.add("Studio", opts);
    const ran: unknown[] = [];
    const beta = await cluster.add("Beta", { ...opts, executor: () => ({
      async run(_tool, input) { ran.push(input); return { output: { stdout: "ok", stderr: "", code: 0 }, isError: false }; },
    }) });
    await beta.node.registry.setLevel("Beta", "ask", { via: "terminal" });
    await cluster.join();
    const run = (callId: string) => studio.node.tools.run("Bash", { command: "cd home/Beta && npm install" }, { session: "agent_1", sessionKind: "coding", cwd: "home/Studio", callId });
    expect((await run("first")).isError).toBe(false);
    expect(w.shown[0]).toMatchObject({ computer: "Beta", session: "agent_1", binds: { method: "tool.run" } });
    expect(ran).toHaveLength(1);
    w.set("deny");
    expect((await run("second")).isError).toBe(true);
    expect(w.shown).toHaveLength(2);
    expect(ran).toHaveLength(1);
  }, 30_000);

  for (const way of ["by the one door", "its MOSS older"] as const) test(`Laptop1's level changed from Studio, ${way}: lowered at once, raised with the answer to its own card, and a no leaves it`, async () => {
    const w = await world("real");
    cluster = new Cluster();
    const opts = { answers: () => ({ devices: w.registry, ledger: new MemoryAnswerLedger(), render }), askUser: (name: string) => (name === "Studio" ? brokerAsker({ broker: w.broker }) : undefined) };
    let carried = 0;
    const studio = await cluster.add("Studio", { ...opts, ...(way === "by the one door" ? { carry: async (_computer: string, method: string, params: Record<string, unknown>) => {
      carried++;
      return computerMethods({ registry: laptop.node.registry, fromThere: (raw, from) => laptop.node.peers.levelAsked(raw, from) })[method]!(params, { caller: { kind: "user", client: "app" }, from: { device: studio.device } });
    } } : {}) });
    const laptop = await cluster.add("Laptop1", opts), level = () => laptop.node.registry.self().level;
    await laptop.node.registry.setLevel("Laptop1", "ask", { via: "terminal" });
    await cluster.join();
    const set = (l: "read-only" | "ask" | "automatic", terminal = false) => computerMethods({ registry: studio.node.registry })["computer.setLevel"]!({ name: "Laptop1", level: l }, { caller: { kind: "user", client: terminal ? "cli" : "app" } });
    await set("read-only");
    expect([level(), w.shown.length]).toEqual(["read-only", 0]);
    await set("ask", true);
    expect([level(), w.shown.map((c) => c.binds?.method)]).toEqual(["ask", ["computer.setLevel"]]);
    w.set("deny");
    await expect(set("automatic", true)).rejects.toThrow();
    expect([level(), carried > 0]).toEqual(["ask", way === "by the one door"]);
  }, 30_000);

  test("the phone approves on Studio's broker and the file is written on Laptop1; a deny leaves nothing", async () => {
    const w = await world("real");
    cluster = new Cluster();
    const opts = {
      answers: () => ({ devices: w.registry, ledger: new MemoryAnswerLedger(), render }),
      askUser: (name: string) => (name === "Studio" ? brokerAsker({ broker: w.broker }) : undefined),
    };
    const studio = await cluster.add("Studio", opts);
    const laptop = await cluster.add("Laptop1", opts);
    await laptop.node.registry.setLevel("Laptop1", "ask", { via: "terminal" });
    await cluster.join();
    await studio.node.tree.write("home/Laptop1/x.txt", utf8("hello"), { as: BOT });
    expect(readFileSync(join(laptop.home, "x.txt"), "utf8")).toBe("hello");
    expect(w.shown.map((c) => [c.computer, c.session, c.fields.title])).toEqual([["Laptop1", "s_alpha", { type: "text", text: "Laptop1 asks you to approve this" }]]);
    w.set("deny");
    const refused = await studio.node.tree.write("home/Laptop1/y.txt", utf8("no"), { as: BOT }).catch((e: { code?: string }) => e);
    expect(refused).toMatchObject({ code: "refused" });
  }, 30_000);

  test("a file the person saves on their phone into a session's folder on Laptop1: its card is counted on that session, names the file, and the yes saves it", async () => {
    const w = await world("real");
    w.set("none");
    cluster = new Cluster();
    const opts = {
      answers: () => ({ devices: w.registry, ledger: new MemoryAnswerLedger(), render }),
      askUser: (name: string) => (name === "Studio" ? brokerAsker({ broker: w.broker }) : undefined),
    };
    const studio = await cluster.add("Studio", opts), laptop = await cluster.add("Laptop1", opts);
    await laptop.node.registry.setLevel("Laptop1", "ask", { via: "terminal" });
    await cluster.join();
    mkdirSync(join(laptop.home, "work"));
    writeFileSync(join(laptop.home, "work", "notes.md"), "Ready for review");
    const host = new DurableSessionHost({ home: join(studio.home, "sessions-home"), clock: w.clock, approvals: w.broker, warn: () => {} });
    host.open({ id: "s_code", kind: "coding", computer: "Studio", root: "home/Laptop1/work", backend: "claude-code" }, new FakeSessionDriver());
    const save = sessionPanelMethods({
      home: studio.home, view: (id) => host.get(id), history: () => [], length: () => 0, localFolder: () => ({ reason: "on Laptop1" }),
      access: { self: "Studio", tree: studio.node.tree, refused: async () => undefined },
    })["session.saveFile"]!({ id: "s_code", path: "notes.md", data: Buffer.from("Draft. Ready").toString("base64") }, { caller: { kind: "user", client: "android", device: w.phone.id } });
    for (let i = 0; i < 200 && w.shown.length === 0; i++) await Bun.sleep(10);
    expect(host.get("s_code")?.needsYou).toEqual({ cards: 1, questions: 0 });
    expect(w.shown[0]).toMatchObject({ kind: "tool", computer: "Laptop1", session: "s_code", fields: { paths: { type: "list", items: ["home/Laptop1/work/notes.md"] }, command: { type: "code", code: "Draft. Ready" } } });
    await respond(w.broker, w.phone, w.clock, w.shown[0]!, "approve");
    expect(await save).toMatchObject({ saved: true, size: 12 });
    expect(readFileSync(join(laptop.home, "work", "notes.md"), "utf8")).toBe("Draft. Ready");
    expect(host.get("s_code")?.needsYou).toEqual({ cards: 0, questions: 0 });
  }, 30_000);

  /** Laptop1 at "Ask" with a session's folder on it, saved into from a phone linked to Studio. */
  async function saving() {
    const w = await world("real");
    w.set("none");
    cluster = new Cluster();
    const opts = {
      answers: () => ({ devices: w.registry, ledger: new MemoryAnswerLedger(), render }),
      askUser: (name: string) => (name === "Studio" ? brokerAsker({ broker: w.broker }) : undefined),
    };
    const studio = await cluster.add("Studio", opts), laptop = await cluster.add("Laptop1", opts);
    await laptop.node.registry.setLevel("Laptop1", "ask", { via: "terminal" });
    await cluster.join();
    mkdirSync(join(laptop.home, "work"));
    const file = join(laptop.home, "work", "notes.md");
    writeFileSync(file, "Ready");
    const m = sessionPanelMethods({
      home: studio.home, view: () => ({ id: "s_code", kind: "coding", root: "home/Laptop1/work", computer: "Studio" }) as never, history: () => [], length: () => 0, localFolder: () => ({ reason: "on Laptop1" }),
      access: { self: "Studio", tree: studio.node.tree, refused: async () => undefined },
    });
    const phone = { caller: { kind: "user", client: "android", device: w.phone.id } } as const;
    const at = statSync(file), was = { size: at.size, modified: Math.floor(at.mtimeMs) };
    /** The save, once its card has come. */
    const save = async (text: string, over = false) => {
      const before = w.shown.length;
      const done = m["session.saveFile"]!({ id: "s_code", path: "notes.md", data: Buffer.from(text).toString("base64"), ...(over ? {} : { was }) }, phone);
      for (let i = 0; i < 200 && w.shown.length === before; i++) await Bun.sleep(10);
      expect(w.shown).toHaveLength(before + 1);
      return { done, allow: () => respond(w.broker, w.phone, w.clock, w.shown[before]!, "approve") };
    };
    return { file, save, now: () => readFileSync(file, "utf8") };
  }

  test("two saves of one file wait for their cards: the newer one allowed first is saved, and the older one allowed after it writes nothing and says that the file changed", async () => {
    const s = await saving();
    const older = await s.save("Older words"), newer = await s.save("The newer words");
    await newer.allow();
    expect(await newer.done).toMatchObject({ saved: true, size: 15 });
    await older.allow();
    expect(await older.done).toEqual({ saved: false, why: "changed" });
    expect(s.now()).toBe("The newer words");
  }, 30_000);

  test("a file that changes, or goes, while its save waits for the card isn't written over, one the person chose to replace neither", async () => {
    const s = await saving();
    for (const over of [false, true]) {
      const waiting = await s.save("Mine", over);
      writeFileSync(s.file, over ? "The agent's second words" : "The agent's words");
      await waiting.allow();
      expect(await waiting.done).toEqual({ saved: false, why: "changed" });
      expect(s.now()).toBe(over ? "The agent's second words" : "The agent's words");
      if (!over) writeFileSync(s.file, "Ready");
    }
    const waiting = await s.save("Mine", true);
    rmSync(s.file);
    await waiting.allow();
    expect(await waiting.done).toEqual({ saved: false, why: "gone" });
    expect(existsSync(s.file)).toBe(false);
  }, 30_000);
});
