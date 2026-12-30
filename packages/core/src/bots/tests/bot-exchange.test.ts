// The bots' own `SendMessage`: two bots answering each other, a ring of three, and a bot and its own agent go on for as long as they like, whether a message starts a
// turn or joins a running one (the owner, 2026-12-29: no guard on how many a minute, none on how many without the person).
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { SessionLogFile } from "../../sessions/event-log";
import { botToolDefs } from "../tools";
import { ALPHA_FOLDER, boot, botManifest, pluginFromFolder, removeTemps, tempDir, writePlugin } from "./fixtures";

// The sessions' logs are written as ever, but not flushed to the drive after each record: these rows are about how many arrive, and hundreds of flushes were nine tenths
// of their time (4 ms each on a Mac, more when others write too: the 5 s limit was passed with every row right).
let appends: { mockRestore(): void };
beforeEach(() => {
  const append = SessionLogFile.prototype.append;
  appends = spyOn(SessionLogFile.prototype, "append").mockImplementation(function (this: SessionLogFile, record) { append.call(this, record, { durable: false }); });
});
afterEach(() => { appends.mockRestore(); return removeTemps(); });

async function world() {
  const root = tempDir();
  const extra = [];
  for (const [id, name] of [["luna", "Luna"], ["mira", "Mira"]] as const) {
    extra.push(...(await pluginFromFolder(writePlugin(root, id, { "moss.json": botManifest(id, name), "bot/instructions.md": `You are ${name}.` }))).inputs);
  }
  const clock = new FakeClock();
  const b = await boot({ home: tempDir(), plugins: [...(await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, ...extra], clock });
  const mine = new FakeSessionDriver();
  b.host.open({ id: "s_mine", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "codex" }, mine);
  return Object.assign(b, { mine });
}
type World = Awaited<ReturnType<typeof world>>;
const driverOf = (w: World, session: string): FakeSessionDriver => (session === "s_mine" ? w.mine : w.drivers.for(session));

/** One step of a cycle: `from` sends to `to` (a bot's name or a session id). */
type Step = { from: string; to: string };
const SHAPES: Record<string, Step[]> = {
  "two bots": [{ from: "b_alpha", to: "luna" }, { from: "b_luna", to: "alpha" }],
  "a ring of three": [{ from: "b_alpha", to: "luna" }, { from: "b_luna", to: "mira" }, { from: "b_mira", to: "alpha" }],
  "a bot and its own agent": [{ from: "b_alpha", to: "s_mine" }, { from: "s_mine", to: "alpha" }],
};
const EACH = 24;

describe("bots write each other as often and for as long as they like", () => {
  for (const [name, steps] of Object.entries(SHAPES)) {
    test(`${name}: ${EACH} messages each, in one minute and with nothing from the person, all arrive`, async () => {
      const w = await world(), targets = steps.map((s) => (w.bots.has(s.to) ? w.bots.mainSession(s.to) : s.to));
      const send = new Map(steps.map((s) => [s.from, botToolDefs({ host: w.host, bots: w.bots }, s.from)[0]!]));
      for (let i = 0; i < EACH * steps.length; i++) {
        const step = steps[i % steps.length]!;
        const r = await send.get(step.from)!.run({ to: step.to, message: `m${i}` });
        expect([i, r.isError, r.text.startsWith("Sent to")]).toEqual([i, false, true]);
        await flush();
        // The sender's turn is over after every other message, or goes on, so that the answer joins it.
        const driver = driverOf(w, step.from);
        if (i % 2 === 0 && driver.running) { driver.end(); await flush(); }
      }
      const got = targets.map((t) => w.host.history(t).filter((r) => r.type === "input" && (r.input.from === "bot" || r.input.from === "agent" || r.input.from === "session")).length);
      expect(got).toEqual(steps.map(() => EACH));
      await w.shutdown();
    });
  }
});

describe("SendMessage says only what is true", () => {
  test("a session an outside client drives is refused up front, saying where to message it", async () => {
    const w = await world();
    w.host.open({ id: "c_client", kind: "coding", computer: "Studio", startedBy: { kind: "user" } }, Object.assign(new FakeSessionDriver({ canFold: false }), { drivenFrom: "Zed" }));
    const [send] = botToolDefs({ host: w.host, bots: w.bots }, "b_alpha");
    expect(await send!.run({ to: "c_client", message: "hello" })).toEqual({ text: "This session is driven from Zed: message it there.", isError: true });
    expect(w.host.waiting("c_client")).toBe(0);
    await w.shutdown();
  });

  test("a stopped agent is refused with why it was stopped", async () => {
    const w = await world();
    await w.host.stop("s_mine", "TaskStop from its bot");
    const [send] = botToolDefs({ host: w.host, bots: w.bots }, "b_alpha");
    expect(await send!.run({ to: "s_mine", message: "are you there?" })).toEqual({ text: "The session s_mine has ended (it was stopped (TaskStop from its bot)); it takes no messages.", isError: true });
    await w.shutdown();
  });
});
