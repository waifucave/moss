// What the conversation log promises while the drive takes its time (../event-log.ts, ../durable-host.ts `#out`): a message taken, a turn begun and
// ended, a card answered, what another environment is told it has. Each flush here waits until the test ends it, so each row looks at the moment
// between a line's write and its flush: nobody is told anything of it yet. Then the engine ends there (the lines are in the file) or the power goes
// (the file is as the drive last confirmed it), and the next start finds nothing missing that anyone was told of, and nothing twice.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, fstatSync, mkdtempSync, readdirSync, rmSync, statSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { boot } from "../../bots/tests/fixtures";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { DeliveredInput, SessionRecord, UserInput } from "../../contracts/session-host";
import { askUserQuestionBridge } from "../../runtime-sdk/question-bridge";
import { QuestionBroker } from "../../agent/questions";
import { STOPPED_BEFORE_RUN_WHY } from "@waifucave/moss-protocol";
import { DurableSessionHost } from "../durable-host";
import { logFlushForTests } from "../event-log";

const homes: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "moss-d-flush-")); homes.push(d); return d; };
afterEach(() => { logFlushForTests(); for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

const until = async (what: () => unknown): Promise<void> => { for (let n = 0; !what(); n++) { if (n > 3_000) throw new Error("timed out"); await Bun.sleep(1); } };
/** Time for anything that would go out too early to go out. */
const aWhile = (): Promise<void> => Bun.sleep(25);

/** The drive: each flush waits while it is held, and then confirms the file as it was when the flush began, or refuses. */
function drive() {
  const confirmed = new Map<string, number>();
  const waiting: { file: string; end(err?: Error): void }[] = [];
  let held = false;
  let refuses: Error | undefined;
  logFlushForTests(async (fd, path) => {
    const size = fstatSync(fd).size, file = basename(path);
    if (held) await new Promise<void>((ok, fail) => waiting.push({ file, end: (err) => { if (err) fail(err); else ok(); } }));
    if (refuses !== undefined) throw refuses;
    confirmed.set(file, size);
  });
  const release = (file?: string): void => { for (const w of waiting.splice(0)) if (file === undefined || w.file.includes(file)) w.end(); else waiting.push(w); };
  return {
    hold: () => { held = true; },
    waiting: () => waiting.map((w) => w.file),
    release,
    go: () => { held = false; release(); },
    refuse: (err: Error) => { refuses = err; held = false; release(); },
    /** The home as a start finds it after the engine ended now, or after the power went now. */
    after: (home: string, how: "engine ended" | "power cut"): string => {
      const next = temp();
      cpSync(home, next, { recursive: true });
      if (how === "engine ended") return next;
      const walk = (dir: string): void => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const path = join(dir, e.name);
          if (e.isDirectory()) walk(path);
          else if (e.name.endsWith(".ndjson")) truncateSync(path, Math.min(statSync(path).size, confirmed.get(e.name) ?? 0));
        }
      };
      walk(next);
      return next;
    },
  };
}

const user = (text: string): Omit<UserInput, "from"> => ({ text, device: "phone0000000000000", sentAt: 1, clientMessageId: `m-${text}` });
const start = (home: string) => {
  const host = new DurableSessionHost({ home, clock: new FakeClock(), computer: "Studio", warn: (m) => said.push(m) });
  return host;
};
const said: string[] = [];
const BOT = { id: "b_alpha", kind: "bot" as const, bot: "alpha", computer: "Studio" };
const texts = (host: DurableSessionHost, id: string): string[] => host.history(id).flatMap((r) => (r.type === "input" && r.requeues === undefined && "text" in r.input ? [r.input.text] : []));
const types = (rs: readonly SessionRecord[]): string[] => rs.map((r) => (r.type === "driver" ? r.event.type : r.type));

/** A bot's conversation open on a drive that then holds its flushes; what clients and other environments hear of it. */
async function opened() {
  const disk = drive(), home = temp(), host = start(home), driver = new FakeSessionDriver();
  host.open(BOT, driver);
  await host.settled("b_alpha");
  const clients: SessionRecord[] = [], environments: SessionRecord[] = [], views: string[] = [];
  host.subscribe("b_alpha", (r) => clients.push(r));
  host.tap(({ record }) => environments.push(record));
  host.watch((v) => views.push(v.status));
  return { disk, home, host, driver, clients, environments, views };
}

describe("a message taken and a turn begun", () => {
  test("until the drive holds them nobody is told: no answer to the sender, nothing to a client or another environment, and the agent doesn't begin", async () => {
    const { disk, host, driver, clients, environments, views } = await opened();
    disk.hold();
    let answer: unknown;
    void host.sendUser("b_alpha", user("hello")).then((a) => { answer = a; });
    await until(() => disk.waiting().length > 0);
    await aWhile();
    expect([answer, clients, environments, views, driver.turns.length]).toEqual([undefined, [], [], [], 0]);
    expect([texts(host, "b_alpha"), host.length("b_alpha")]).toEqual([[], 1]);
    // The same message sent again meanwhile isn't answered from what the drive doesn't hold.
    let again: unknown;
    void host.sendUser("b_alpha", user("hello")).then((a) => { again = a; });
    await aWhile();
    expect(again).toBeUndefined();
    disk.go();
    await until(() => answer !== undefined && again !== undefined && driver.turns.length === 1);
    expect([answer, again]).toEqual([{ disposition: "turn", seq: 1 }, { disposition: "turn", seq: 1 }]);
    expect([types(clients), types(environments)]).toEqual([["input", "turn_started", "status"], ["input", "turn_started", "status"]]);
    expect(texts(host, "b_alpha")).toEqual(["hello"]);
    await host.close();
  });

  for (const how of ["engine ended", "power cut"] as const) {
    test(`${how} between the write and the flush: sent again, the message is there once and its agent gets it once`, async () => {
      const { disk, home, host } = await opened();
      disk.hold();
      void host.sendUser("b_alpha", user("hello")).catch(() => undefined);
      await until(() => disk.waiting().length > 0);
      const next = start(disk.after(home, how));
      disk.go();
      const driver = new FakeSessionDriver();
      next.open(BOT, driver);
      await next.settled("b_alpha");
      expect(texts(next, "b_alpha")).toEqual(how === "engine ended" ? ["hello"] : []);
      await next.sendUser("b_alpha", user("hello"));
      await until(() => driver.turns.length > 0 || how === "engine ended");
      await aWhile();
      expect(texts(next, "b_alpha")).toEqual(["hello"]);
      expect(driver.turns.length).toBeLessThanOrEqual(1);
      await next.close();
      await host.close();
    });
  }

  test("a message that joins the running turn reaches its agent once the drive holds it", async () => {
    const { disk, host, driver } = await opened();
    await host.sendUser("b_alpha", user("go"));
    await until(() => driver.running);
    disk.hold();
    let taken = false;
    void host.deliver("b_alpha", { from: "bot", bot: "luna", session: "s_luna", text: "The deploy finished." } as DeliveredInput).then(() => { taken = true; });
    await until(() => disk.waiting().length > 0);
    await aWhile();
    expect([taken, driver.turns[0]!.folded.length]).toEqual([false, 0]);
    disk.go();
    await until(() => taken);
    expect(driver.turns[0]!.folded.map((i) => ("text" in i ? i.text : ""))).toEqual(["The deploy finished."]);
    await host.close();
  });
});

describe("a turn ended", () => {
  /** A bot's agent whose turn ends while the drive holds its flushes: its report is owed to the bot. */
  async function ending() {
    const o = await opened();
    const agent = new FakeSessionDriver();
    o.host.open({ id: "a_one", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "fake" }, agent);
    await o.host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "Look into it." } as DeliveredInput);
    await until(() => agent.running);
    void o.host.sendUser("a_one", user("and then this"));
    await until(() => texts(o.host, "a_one").length === 2);
    o.clients.length = 0;
    const ended: SessionRecord[] = [];
    o.host.subscribe("a_one", (r) => ended.push(r));
    o.disk.hold();
    agent.end({ text: "All fine." });
    await until(() => o.disk.waiting().some((f) => f.includes("a_one")));
    await aWhile();
    return { ...o, agent, ended };
  }
  const reports = (host: DurableSessionHost): string[] => host.history("b_alpha").flatMap((r) => (r.type === "input" && r.requeues === undefined && r.input.from === "task-notification" ? [r.input.text] : []));

  test("until the drive holds it nobody is told, the next turn doesn't begin and the report isn't delivered", async () => {
    const { disk, host, agent, ended } = await ending();
    expect([ended, agent.turns.length, reports(host)]).toEqual([[], 1, []]);
    disk.go();
    await until(() => agent.turns.length === 2 && reports(host).length === 1);
    expect(types(ended).filter((t) => t.startsWith("turn_"))).toEqual(["turn_ended", "turn_started"]);
    expect(reports(host)).toEqual(["All fine."]);
    await host.close();
  });

  for (const how of ["engine ended", "power cut"] as const) {
    test(`${how} between the write and the flush: the turn has ended once, its bot hears of it once, and what waited is there once`, async () => {
      const { disk, home, host } = await ending();
      const next = start(disk.after(home, how));
      disk.go();
      next.open(BOT, new FakeSessionDriver());
      const due = how === "engine ended" ? 2 : 1;
      await until(() => reports(next).length >= due);
      await aWhile();
      // The next turn's start was written too: cut off before its agent had it, and said so.
      expect(reports(next).map((t) => (t.startsWith("Cut off") ? "cut off" : t))).toEqual(how === "engine ended" ? ["All fine.", "cut off"] : ["cut off"]);
      expect(texts(next, "a_one")).toEqual(["Look into it.", "and then this"]);
      const turns = types(next.history("a_one")).filter((t) => t.startsWith("turn_"));
      expect(turns.filter((t) => t === "turn_started")).toHaveLength(turns.filter((t) => t === "turn_ended").length);
      await next.close();
      await host.close();
    });
  }
});

describe("a conversation made short", () => {
  test("who asked for it hears of it once the drive holds it, and a look at that word finds it made short", async () => {
    const disk = drive(), host = start(temp());
    class Compacts extends FakeSessionDriver { compact = () => Promise.resolve({ compacted: true }); }
    host.open(BOT, new Compacts());
    await host.settled("b_alpha");
    disk.hold();
    const ended = (): unknown[] => host.history("b_alpha").flatMap((r) => (r.type === "driver" && r.event.type === "compaction" && r.event["phase"] === "ended" ? [r.event["outcome"]] : []));
    let heard: unknown;
    void host.compact("b_alpha", "user").then((outcome) => { heard = { outcome, ended: ended() }; });
    await until(() => host.compactingOf("b_alpha") === undefined && disk.waiting().length > 0);
    await aWhile();
    expect([heard, ended()]).toEqual([undefined, []]);
    disk.go();
    await until(() => heard !== undefined);
    expect(heard).toEqual({ outcome: "compacted", ended: ["compacted"] });
    await host.close();
  });

  test("the drive refuses it: who asked isn't left waiting", async () => {
    const disk = drive(), host = start(temp());
    class Compacts extends FakeSessionDriver { compact = () => Promise.resolve({ compacted: true }); }
    host.open(BOT, new Compacts());
    await host.settled("b_alpha");
    disk.hold();
    const asked = host.compact("b_alpha", "user");
    await until(() => disk.waiting().length > 0);
    disk.refuse(new Error("the drive is full"));
    expect(await asked).toBe("compacted");
    await host.close().catch(() => undefined);
  });
});

describe("a card answered", () => {
  /** A coding session's agent waits for the person's answer; the person gives it while the drive holds its flushes. */
  async function answered() {
    const disk = drive(), home = temp(), host = start(home), driver = new FakeSessionDriver(), questions = new QuestionBroker();
    host.open({ id: "c_code", kind: "coding", computer: "Studio", backend: "moss" }, driver);
    await host.sendUser("c_code", user("ask me"));
    await until(() => driver.running);
    const ask = askUserQuestionBridge({
      sessionId: "c_code", questions, kept: () => host.settled("c_code"),
      emit: (e) => void host.recordCore("c_code", e as unknown as { type: string; [key: string]: unknown }),
    });
    let given: unknown;
    void ask("q1", { questions: [{ question: "Which one?", header: "Pick", options: [{ label: "A", description: "a" }, { label: "B", description: "b" }], multiSelect: false }] }, { signal: new AbortController().signal }).then((r) => { given = r; });
    await until(() => host.openQuestions("c_code").length === 1);
    await host.sendUser("c_code", user("meanwhile")); // (the question is on the drive with it)
    const clients: SessionRecord[] = [];
    host.subscribe("c_code", (r) => clients.push(r));
    const answer = () => questions.respond("c_code", "q1", { "Which one?": "A" }, "user");
    return { disk, home, host, clients, answer, given: () => given as { behavior: string; message?: string; updatedInput?: { answers?: unknown } } | undefined };
  }

  test("the agent gets the answer, and clients hear of it, once the drive holds it", async () => {
    const { disk, host, clients, answer, given } = await answered();
    disk.hold();
    answer();
    await until(() => disk.waiting().length > 0);
    await aWhile();
    expect([given(), clients]).toEqual([undefined, []]);
    disk.go();
    await until(() => given() !== undefined);
    expect(given()!.updatedInput?.answers).toEqual({ "Which one?": "A" });
    expect(types(clients)).toEqual(["question_resolved"]);
    await host.close();
  });

  for (const how of ["engine ended", "power cut"] as const) {
    test(`${how} between the write and the flush: the question is settled once, by the answer or as withdrawn`, async () => {
      const { disk, home, host, answer } = await answered();
      disk.hold();
      answer();
      await until(() => disk.waiting().length > 0);
      const next = start(disk.after(home, how));
      disk.go();
      await next.settled("c_code");
      const settled = next.history("c_code").flatMap((r) => (r.type === "driver" && r.event.type === "question_resolved" ? [r.event["by"]] : []));
      expect(settled).toEqual([how === "engine ended" ? "user" : "aborted"]);
      expect(next.openQuestions("c_code")).toEqual([]);
      await next.close();
      await host.close();
    });
  }

  test("the drive refuses it: the agent doesn't get the answer", async () => {
    const { disk, host, answer, given } = await answered();
    disk.refuse(new Error("ENOSPC: no space left on device"));
    answer();
    await until(() => given() !== undefined);
    expect(given()).toMatchObject({ behavior: "deny", message: expect.stringContaining("couldn't be saved") });
    await host.close();
  });
});

describe("what another environment is told it has", () => {
  /** Records of a session another environment runs, copied here; the agent's own lines among them. */
  const copies = async () => {
    const there = temp(), theirs = new DurableSessionHost({ home: there, clock: new FakeClock(), computer: "Laptop" }), driver = new FakeSessionDriver();
    theirs.open({ id: "c_code", kind: "coding", computer: "Laptop", backend: "moss" }, driver);
    await theirs.sendUser("c_code", user("go"));
    await until(() => driver.running);
    driver.emit({ type: "agent_text", text: "one" });
    driver.emit({ type: "agent_text", text: "two" });
    driver.end();
    await until(() => theirs.get("c_code")?.status === "idle");
    await theirs.settled("c_code");
    const out = { view: theirs.get("c_code")!, records: theirs.history("c_code") };
    await theirs.close();
    return out;
  };

  test("the records taken are said to be held after one flush of them all, the agent's own lines too; a power cut before it leaves them to be asked for again", async () => {
    const { view, records } = await copies();
    const disk = drive(), home = temp(), host = start(home);
    disk.hold();
    host.ingest(view, records, { from: "laptop", late: false });
    let held: boolean | undefined;
    void host.settled("c_code").then((x) => { held = x; });
    await until(() => disk.waiting().length > 0);
    await aWhile();
    // Known here, so the next batch goes on after them; told to nobody.
    expect([held, host.head("c_code"), host.length("c_code")]).toEqual([undefined, records.length, 0]);
    expect(disk.waiting()).toHaveLength(1);
    const cut = start(disk.after(home, "power cut")), ended = start(disk.after(home, "engine ended"));
    disk.go();
    await until(() => held !== undefined);
    expect([held, host.length("c_code")]).toEqual([true, records.length]);
    // Asked for again, they are there once each.
    for (const [next, first] of [[cut, 0], [ended, records.length]] as const) {
      expect(next.head("c_code")).toBe(first);
      next.ingest(view, records, { from: "laptop", late: false });
      await next.settled("c_code");
      expect(next.history("c_code").map((r) => r.seq)).toEqual(records.map((r) => r.seq));
      await next.close();
    }
    await host.close();
  });

  test("the drive refuses them: they aren't said to be held", async () => {
    const { view, records } = await copies();
    const disk = drive(), host = start(temp());
    disk.refuse(new Error("EIO: i/o error"));
    host.ingest(view, records, { from: "laptop", late: false });
    expect(await host.settled("c_code")).toBe(false);
    expect([host.head("c_code"), host.length("c_code")]).toEqual([0, 0]);
    await host.close();
  });
});

describe("a flush that fails", () => {
  test("the message isn't confirmed and its sender hears why; the agent doesn't begin; nobody is told of it", async () => {
    const { disk, host, driver, clients, environments } = await opened();
    said.length = 0;
    disk.refuse(new Error("ENOSPC: no space left on device"));
    await expect(host.sendUser("b_alpha", user("hello"))).rejects.toThrow("the drive didn't confirm the write: ENOSPC");
    await aWhile();
    expect([driver.turns.length, clients, environments, texts(host, "b_alpha")]).toEqual([0, [], [], []]);
    expect([host.get("b_alpha")?.status, host.waiting("b_alpha")]).toEqual(["idle", 0]);
    expect(said.join("\n")).toContain("its last records weren't kept");
    // The same message again: refused with the reason, never answered as one that was taken.
    await expect(host.sendUser("b_alpha", user("hello"))).rejects.toThrow("takes no more records");
    await host.close();
  });

  test("a message to a turn that runs is refused and doesn't reach its agent; the turn goes on", async () => {
    const { disk, host, driver } = await opened();
    await host.sendUser("b_alpha", user("go"));
    await until(() => driver.running);
    disk.refuse(new Error("ENOSPC: no space left on device"));
    await expect(host.deliver("b_alpha", { from: "bot", bot: "luna", session: "s_luna", text: "The deploy finished." } as DeliveredInput)).rejects.toThrow("ENOSPC");
    await aWhile();
    expect([driver.running, driver.turns[0]!.folded, texts(host, "b_alpha")]).toEqual([true, [], ["go"]]);
    await host.close();
  });

  test("a message taken back that couldn't be recorded waits on", async () => {
    const disk = drive(), host = start(temp()), driver = new FakeSessionDriver({ canFold: false });
    host.open({ id: "c_code", kind: "coding", computer: "Studio", backend: "fake" }, driver);
    await host.sendUser("c_code", user("one"));
    await until(() => driver.running);
    const { seq } = await host.sendUser("c_code", user("two"));
    disk.refuse(new Error("EIO: i/o error"));
    await expect(host.takeBack("c_code", seq)).rejects.toThrow("EIO");
    expect(host.waitingMessages("c_code").map((m) => m.text)).toEqual(["two"]);
    await host.close();
  });
});

describe("order", () => {
  test("two sessions don't wait for one another", async () => {
    const { disk, host, driver } = await opened();
    const other = new FakeSessionDriver();
    host.open({ id: "c_code", kind: "coding", computer: "Studio", backend: "fake" }, other);
    await host.settled("c_code");
    disk.hold();
    let first = false;
    void host.sendUser("b_alpha", user("hello")).then(() => { first = true; });
    const second = host.sendUser("c_code", user("hi"));
    await until(() => disk.waiting().length === 2);
    disk.release("c_code");
    await second;
    await until(() => other.running);
    expect([first, driver.turns.length]).toEqual([false, 0]);
    disk.go();
    await until(() => first && driver.running);
    await host.close();
  });

  test("within one, what is told keeps the lines' order, and what needs no flush doesn't overtake what does", async () => {
    const { disk, host, driver, clients } = await opened();
    await host.sendUser("b_alpha", user("go"));
    await until(() => driver.running);
    clients.length = 0;
    const live: string[] = [];
    host.onTransient("b_alpha", (e) => live.push(`${e.type} after ${clients.length}`));
    disk.hold();
    const sent = host.deliver("b_alpha", { from: "bot", bot: "luna", session: "s_luna", text: "The deploy finished." } as DeliveredInput);
    driver.emit({ type: "tool_call", callId: "c-1", name: "Read", input: {} });
    driver.emit({ type: "assistant_delta", delta: "Done" });
    driver.emit({ type: "tool_result", callId: "c-1", output: "ok", isError: false });
    await until(() => disk.waiting().length > 0);
    await aWhile();
    expect([clients, live]).toEqual([[], []]);
    disk.go();
    await sent;
    await until(() => clients.length === 3);
    expect(types(clients)).toEqual(["input", "tool_call", "tool_result"]);
    expect(live[0]).toBe("assistant_delta after 2");
    expect(host.history("b_alpha").map((r) => r.seq)).toEqual(host.history("b_alpha").map((_, i) => i));
    await host.close();
  });
});

const ends = (host: DurableSessionHost): string[] => host.history("b_alpha", { written: true }).flatMap((r) => (r.type === "turn_ended" ? [r.end.reason] : []));

test("two messages of the person's, the second while the first one's turn waits for the drive: it waits behind it, and cuts nothing off", async () => {
  const { disk, host, driver } = await opened();
  disk.hold();
  const first = host.sendUser("b_alpha", user("one"));
  await until(() => disk.waiting().length > 0);
  const second = host.sendUser("b_alpha", user("two"));
  await aWhile();
  expect(driver.turns).toHaveLength(0);
  disk.go();
  expect((await Promise.all([first, second])).map((r) => r.disposition)).toEqual(["turn", "queued"]);
  await aWhile();
  expect([driver.turns.length, ends(host)]).toEqual([1, []]);
  driver.end({ text: "done" });
  await until(() => driver.turns.length === 2);
  expect(driver.turns.map((t) => ("text" in t.input ? t.input.text : ""))).toEqual(["one", "two"]);
  expect(ends(host)).toEqual(["end_turn"]);
  await host.close();
});

test("a message while the drive takes the end of a turn whose own message goes back in line: the first one is still first", async () => {
  const { disk, host, driver } = await opened();
  await host.sendUser("b_alpha", user("one"));
  await until(() => driver.turns.length === 1);
  disk.hold();
  driver.end({ reason: "interrupted", held: true });
  await until(() => disk.waiting().length > 0);
  const second = host.sendUser("b_alpha", user("two"));
  await aWhile();
  disk.go();
  expect((await second).disposition).toBe("queued");
  await until(() => driver.turns.length === 2);
  driver.end({ text: "done" });
  await until(() => driver.turns.length === 3);
  expect(driver.turns.map((t) => ("text" in t.input ? t.input.text : ""))).toEqual(["one", "one", "two"]);
  await host.close();
});

describe("a turn whose start waits for the drive, and it must not begin any more", () => {
  const asks = (d: FakeSessionDriver): string[] => d.turns.map((t) => ("text" in t.input ? t.input.text : ""));

  test("the person presses Stop: the agent never gets it, the turn ends once, the message is marked not run, and the next one runs", async () => {
    const { disk, host, driver } = await opened();
    disk.hold();
    const sent = host.sendUser("b_alpha", user("one"));
    await until(() => disk.waiting().length > 0);
    const stop = host.interrupt("b_alpha", { by: "user" });
    await aWhile();
    disk.go();
    await Promise.all([sent, stop]);
    await until(() => ends(host).length > 0);
    await aWhile();
    expect([asks(driver), driver.interrupts, ends(host), host.get("b_alpha")!.status]).toEqual([[], 0, ["interrupted"], "idle"]);
    expect(host.history("b_alpha").flatMap((r) => (r.type === "driver" && r.event.type === "inputs_dropped" ? [r.event["why"]] : []))).toEqual([STOPPED_BEFORE_RUN_WHY]);
    await host.sendUser("b_alpha", user("two"));
    await until(() => driver.turns.length > 0);
    expect(asks(driver)).toEqual(["two"]);
    await host.close();
  });

  test("the bot is archived: its agent never gets it, the turn ends once before the files move, and the bot brought back answers it once", async () => {
    const b = await boot({ home: temp(), plugins: [], botSource: "records", modelOffer: () => "offered" });
    const call = (name: string, params: unknown) => b.side.methods({ localDevice: "studio0000000000000" })[name]!(params, { caller: { kind: "user", client: "app" } } as never) as Promise<unknown>;
    await call("bot.create", { name: "Nova" });
    await b.host.settled("b_nova");
    const disk = drive(), before = b.drivers.for("b_nova");
    disk.hold();
    const sent = b.host.sendUser("b_nova", user("one"));
    await until(() => disk.waiting().length > 0);
    const archived = call("bot.remove", { id: "nova" });
    await aWhile();
    expect(asks(before)).toEqual([]);
    disk.go();
    await Promise.all([sent, archived]);
    expect([asks(before), b.host.get("b_nova")]).toEqual([[], undefined]);
    await call("bot.restore", { id: "nova" });
    await until(() => b.drivers.for("b_nova") !== before && b.drivers.for("b_nova").turns.length > 0);
    expect(asks(b.drivers.for("b_nova"))).toEqual(["one"]);
    b.drivers.for("b_nova").end({ text: "done" });
    await b.host.settled("b_nova");
    await aWhile();
    expect(asks(b.drivers.for("b_nova"))).toEqual(["one"]);
    expect(b.host.history("b_nova", { written: true }).flatMap((r) => (r.type === "turn_ended" ? [r.end.reason] : []))).toEqual(["interrupted", "end_turn"]);
    await b.shutdown();
  });

  test("MOSS is closed: its agent never gets it, the turn ends once, and the next start answers it once", async () => {
    const { disk, home, host, driver } = await opened();
    disk.hold();
    const sent = host.sendUser("b_alpha", user("one"));
    await until(() => disk.waiting().length > 0);
    const closed = host.close();
    await aWhile();
    disk.go();
    await Promise.all([sent, closed]);
    expect([asks(driver), ends(host)]).toEqual([[], ["interrupted"]]);
    const next = start(home), again = new FakeSessionDriver();
    next.open(BOT, again);
    await until(() => again.turns.length > 0);
    again.end({ text: "done" });
    await next.settled("b_alpha");
    await aWhile();
    expect([asks(again), ends(next)]).toEqual([["one"], ["interrupted", "end_turn"]]);
    expect(texts(next, "b_alpha")).toEqual(["one"]);
    await next.close();
  });
});
