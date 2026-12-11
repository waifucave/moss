// A message to a dormant agent whose backend plugin isn't on this computer: every sender is told it waits for the program,
// not that it is queued for the agent's next turn, and ListAgents shows the same state.
import { afterEach, describe, expect, test } from "bun:test";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { AGENT_PROGRAM_MISSING, deliveryOutcome } from "../../agents/bridge/messenger";
import { botToolDefs } from "../tools";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir } from "./fixtures";

afterEach(() => removeTemps());

describe("an agent whose program isn't here", () => {
  test("deliveryOutcome says it waits for the program, and says queued without it", () => {
    expect(deliveryOutcome("queued", undefined, "later")).toBe("waits: its agent program isn't available on this computer now");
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
    expect(line).toContain(`messages ${AGENT_PROGRAM_MISSING}`);
    // The program is back: the same agent reads as any other.
    missing = undefined;
    expect((await list!.run({ kind: "agent" })).text).not.toContain(AGENT_PROGRAM_MISSING);
    expect((await send!.run({ to: "s_mine", message: "again" })).text).not.toContain(AGENT_PROGRAM_MISSING);
    await b.shutdown();
  });
});
