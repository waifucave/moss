// Cross-session messages end to end (spec revision 20, §9.5; lane CM): a session the person drives messages another through the
// bridge, the real manager, the scripted agent and the real durable host. What the reviewer tries: that the message is
// never the person's, that the receiver's own approvals still apply, and that a refusal tells nothing.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type SessionView } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { originOf } from "../../contracts/session-host";
import { formatSessionMessage, formatTurnInput } from "../../runtime-sdk/turn-loop/input";
import { DurableSessionHost } from "../../sessions/durable-host";
import { projectRecords } from "../../sessions/wire";
import { promptOf } from "../manager";
import { waitFor, World, type WorldOptions } from "./world";

setDefaultTimeout(60_000);

let world: World | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});
const make = (o: WorldOptions = {}) => (world = new World(o));
const USER = { kind: "user", device: "d".repeat(16) } as const;
const startCode = (w: World, title: string, n: number) =>
  w.manager.start({ caller: { ...USER, clientMessageId: `m${n}` }, backend: "fake", prompt: "Hi.", root: "home/Studio/project1", title });
const idle = (w: World, id: string) => waitFor(() => (w.host.get(id)?.status === "idle" ? true : undefined), `${id} to be idle`);
const refusal = async (p: Promise<unknown>) => ((await p.catch((e: unknown) => e)) as Error).message;

describe("a message from one session of the person's to another", () => {
  test("the receiver's own approvals apply: a message to a session at ask raises ITS card, for its turn (origin agent), and nothing answers it", async () => {
    const w = make({ level: "ask", script: [[{ say: "ready" }], [{ tool: { kind: "edit", title: "Edit notes", paths: [] } }, { say: "edited" }]] });
    const a = await startCode(w, "Planner", 1);
    const b = await startCode(w, "Docs pass", 2);
    await idle(w, a.sessionId);
    await idle(w, b.sessionId);
    // A's SendMessage, as the bridge hands it to the manager (the scripted agent's own call path is the same `bridge.sendMessage`).
    await w.manager.bridgeHandlers().sendMessage(a.sessionId, { text: "Please edit the notes file.", to: "Docs pass" });
    const card = await waitFor(() => w.approvals.cards()[0], "B's card");
    // Enforced where every turn is judged: B's own request to the broker at B's own level, from a turn whose origin is `agent`
    // (`originOf`), never `user`, so the card waits for the person (§5.5) and no message can be the press that answers it.
    expect(card.session).toBe(b.sessionId);
    expect(card.origin).toBe("agent");
    expect(w.report("answer")).toEqual([]);
    expect(w.approvals.cards().length).toBe(1);
    const log = w.host.history(b.sessionId);
    expect(log.find((r) => r.type === "input" && r.input.from === "session")).toMatchObject({ input: { from: "session", session: a.sessionId, text: "Please edit the notes file." } });
    expect(log.filter((r) => r.type === "turn_started").at(-1)).toMatchObject({ origin: "agent" });
    // The model reads it as another session's words, with the sender's title and id.
    const prompt = String(w.report("prompt").at(-1)!["text"]);
    expect(prompt).toContain(`from-session="${a.sessionId}"`);
    expect(prompt).toContain('title="Planner"');
    expect(prompt).toContain("not the person's words");
    expect(prompt).toContain("Please edit the notes file.");
  });

  test("ListSessions lists the person's other sessions and no bot's; SendMessage to a bot's conversation or an unknown name is refused in the same words, delivering nothing", async () => {
    const w = make({ script: [[{ say: "ready" }]] });
    const a = await startCode(w, "Planner", 1);
    const b = await startCode(w, "Docs pass", 2);
    await idle(w, a.sessionId);
    await idle(w, b.sessionId);
    w.host.open({ id: "s_beta", kind: "bot", bot: "beta", computer: "Studio", title: "Beta" }, w.parentDriver);
    const h = w.manager.bridgeHandlers();
    const listed = (await h.listSessions(a.sessionId)).sessions;
    expect(listed.map((s) => s.id)).toEqual([b.sessionId]);
    expect(JSON.stringify(listed)).not.toContain("beta");
    expect(JSON.stringify(listed)).not.toContain("alpha");
    const bots = await refusal(h.sendMessage(a.sessionId, { text: "hi", to: "s_alpha" }));
    const beta = await refusal(h.sendMessage(a.sessionId, { text: "hi", to: "Beta" }));
    const unknown = await refusal(h.sendMessage(a.sessionId, { text: "hi", to: "s_nobody" }));
    expect(bots).toContain("No session you may message is");
    // The same sentence but for the name the sender typed: it tells nothing of a session it may not reach.
    expect([bots.replace("s_alpha", "X"), beta.replace("Beta", "X"), unknown.replace("s_nobody", "X")]).toEqual([bots.replace("s_alpha", "X"), bots.replace("s_alpha", "X"), bots.replace("s_alpha", "X")]);
    expect(bots).not.toContain("beta");
    expect(w.parentInputs()).toEqual([]);
    expect(w.host.history("s_beta").filter((r) => r.type === "input")).toEqual([]);
    // Itself, and no `to` at all.
    expect(await refusal(h.sendMessage(a.sessionId, { text: "hi", to: a.sessionId }))).toContain("this session");
    expect(await refusal(h.sendMessage(a.sessionId, { text: "hi" }))).toContain("Name the session");
  });
});
