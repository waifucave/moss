// A bot's agent on another of the person's environments, on two whole engines paired as a person pairs them (screen/joined-engines.ts): the engine's own
// wiring of `agent.begin`, of the report's way back and of the bots' pause. What the parts do by themselves is in src/agents/tests/agents-there.test.ts.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeAgentBackend } from "../src/contracts/fakes/agent-backend";
import { botManifest, pluginFromFolder, writePlugin } from "../src/bots/tests/fixtures";
import { pausedFile, readPaused } from "../src/bots/gate";
import { mainSessionIdFor } from "../src/sessions/ids";
import { SystemClock } from "../src/clock/system-clock";
import { deniedMossHomes } from "../src/fence/mount-homes";
import { defaultMossHomeSpellings } from "../src/mount/engine-records";
import { joinEngines, waitFor, type JoinedEngine } from "./screen/joined-engines";

setDefaultTimeout(120_000);
const stops: (() => Promise<void>)[] = [];
afterEach(async () => { for (const s of stops.splice(0).reverse()) await s(); });

test("a bot's agent runs on the other engine as that one's session, reports to the bot's conversation, and the bots' pause holds it there", async () => {
  // (On Linux an agent's commands write /tmp, which can't hold the folders they are kept out of: the engines' homes lie beside it, as a person's do.)
  const root = realpathSync(mkdtempSync(join(process.platform === "linux" ? "/var/tmp" : tmpdir(), "moss-two-agents-")));
  stops.push(async () => rmSync(root, { recursive: true, force: true }));
  const luna = writePlugin(join(root, "plugins"), "luna", { "moss.json": botManifest("luna", "Luna"), "bot/instructions.md": "You are Luna." });
  const made = new Map<string, FakeAgentBackend>();
  const e = await joinEngines({
    root, plugins: (await pluginFromFolder(luna)).inputs,
    backends: (name) => { const b = new FakeAgentBackend({ id: "fake", clock: new SystemClock(), script: [[{ say: "Working." }, { wait: true }, { say: "Done." }]] }); made.set(name, b); return [b]; },
  });
  stops.push(() => e.stop());
  const side = (x: JoinedEngine) => x.daemon.mossParts.bots()!;
  await e.desk.app.call("main.set", { device: e.desk.daemon.mossParts.links()!.key.id });
  await waitFor("Desk running Luna", () => side(e.desk).bots.botsRunHere().includes("luna"));
  await waitFor("Studio knowing it", () => side(e.studio).bots.computerFor("luna") === "Desk");
  mkdirSync(join(root, "Studio-user", "project"), { recursive: true });
  const main = mainSessionIdFor("luna"), { manager } = e.desk.daemon.mossParts.agents()!;
  const r = await manager.start({ caller: { kind: "bot", bot: "luna", session: main, origin: "bot" }, backend: "fake", prompt: "Look.", root: "home/Studio/project", title: "Look", computer: "Studio" });
  const here = side(e.desk).host, there = side(e.studio).host;
  expect([there.keptHere(r.sessionId), here.runsElsewhere(r.sessionId)]).toEqual([true, true]);
  expect(await r.up).toEqual({ up: true });
  // Pressed on Desk, it holds on Studio.
  await e.desk.app.call("bots.pause", { paused: true });
  await waitFor("Studio paused too", () => readPaused(pausedFile(e.studio.home)).paused);
  await e.desk.app.call("bots.pause", { paused: false });
  await waitFor("Studio going on", () => !readPaused(pausedFile(e.studio.home)).paused);
  made.get("Studio")!.sessions[0]!.proceed();
  const report = await waitFor("the report in Luna's conversation", () => here.history(main).find((x) => x.type === "input" && x.input.from === "task-notification"));
  expect(report).toMatchObject({ input: { agent: r.sessionId, stopReason: "end_turn", text: expect.stringContaining("Done."), transcript: `home/Studio/.moss/bots/luna/agents/${r.sessionId}/acp.ndjson` } });
  await waitFor("the copy whole", () => here.length(r.sessionId) === there.length(r.sessionId));
  // While it runs, an engine names the other's home in every sandbox it draws; stopped, it names none, so nothing drawn later in this process does.
  expect(deniedMossHomes("/m")).toContain(e.desk.home);
  await e.stop();
  expect(deniedMossHomes("/m")).toEqual(["/m", ...defaultMossHomeSpellings()]);
});
