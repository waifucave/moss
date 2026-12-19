// A message to a dormant agent whose backend plugin isn't on this computer: every sender is told it waits for the program,
// not that it is queued for the agent's next turn, and ListAgents shows the same state.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { DurableSessionHost } from "../../sessions/durable-host";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { AGENT_PROGRAM_MISSING, deliveryOutcome, programMissingRefusal } from "../../agents/bridge/messenger";
import { botToolDefs } from "../tools";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir } from "./fixtures";

afterEach(() => removeTemps());

describe("an agent whose program isn't here", () => {
  test("deliveryOutcome says it waits for the program, and says queued without it", () => {
    expect(deliveryOutcome("queued", undefined, "later")).toBe("waits: its agent program isn't available on this environment now");
    expect(deliveryOutcome("queued")).toBe("it waits for their next turn");
  });

  test("a bot's SendMessage and ListAgents say it waits for the program, until the program is back", async () => {
    const b = await boot({ home: tempDir(), plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs });
    b.host.open({ id: "s_mine", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "later", root: "home/Studio/app" }, new FakeSessionDriver({ canFold: false }));
    let missing: string | undefined = "later";
    const agents = { list: () => b.host.list().filter((v) => v.kind === "agent"), waitingForBackend: (id: string) => (id === "s_mine" ? missing : undefined) };
    const [send, list] = botToolDefs({ host: b.host, bots: b.bots, agents }, "b_alpha");
    const sent = await send!.run({ to: "s_mine", message: "hi" });
    expect(sent.isError).toBe(false);
    expect(sent.text).toContain(AGENT_PROGRAM_MISSING);
    expect(sent.text).not.toContain("their next turn");
    const line = (await list!.run({ kind: "agent" })).text;
    expect(line).toContain("a message waits: its agent program isn't available on this environment now");
    // The program is back: the same agent reads as any other.
    missing = undefined;
    expect((await list!.run({ kind: "agent" })).text).not.toContain(AGENT_PROGRAM_MISSING);
    expect((await send!.run({ to: "s_mine", message: "again" })).text).not.toContain(AGENT_PROGRAM_MISSING);
    await b.shutdown();
  });
});

describe("an agent whose program is missing", () => {
  test("a bot's SendMessage is refused at send time, saying which program, and nothing is delivered", async () => {
    const b = await boot({ home: tempDir(), plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs });
    const driver = new FakeSessionDriver({ canFold: false });
    b.host.open({ id: "s_mine", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "codex", root: "home/Studio/app" }, driver);
    const agents = { list: () => b.host.list().filter((v) => v.kind === "agent"), missingProgram: async (id: string) => (id === "s_mine" ? "codex" : undefined) };
    const [send] = botToolDefs({ host: b.host, bots: b.bots, agents }, "b_alpha");
    const r = await send!.run({ to: "s_mine", message: "hi" });
    expect(r).toEqual({ text: programMissingRefusal("s_mine", "codex"), isError: true });
    expect(r.text).toContain("its program codex isn't installed on this environment");
    await flush();
    expect(driver.turns).toHaveLength(0);
    await b.shutdown();
  });
});

describe("the real host", () => {
  test("a message to a restored dormant agent is queued and runs once when the agent reattaches", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-m8-"));
    try {
      const clock = new FakeClock();
      const spec = { id: "s_mine", kind: "agent" as const, bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "later", root: "home/Studio/app" };
      const first = new DurableSessionHost({ home, clock });
      first.open(spec, new FakeSessionDriver({ canFold: false }));
      // The daemon restarts: the session is restored dormant, with no driver, as the manager finds it when a backend is missing.
      const again = new DurableSessionHost({ home, clock });
      const sent = await again.deliver("s_mine", { from: "session", session: "b_alpha", text: "while you were away", depth: 1 });
      expect(sent.disposition).toBe("queued");
      // The backend arrives and the agent reattaches: the message runs, once.
      const driver = new FakeSessionDriver({ canFold: false });
      again.open(spec, driver);
      await flush();
      expect(driver.turns.map((t) => (t.input.from === "session" ? t.input.text : ""))).toEqual(["while you were away"]);
      await flush();
      expect(driver.turns).toHaveLength(1);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
