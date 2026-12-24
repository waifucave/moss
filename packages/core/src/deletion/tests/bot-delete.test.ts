// Deleting a bot (the deletion lane, item 4), through the bot side as a client calls it: the person only; a listed or an
// archived bot goes for good with everything kept by its id (record, instructions, conversation, memory, scratch,
// agents' transcripts, routines, the user's layer, its sessions' driver state); archive keeps working beside it; a stop
// in the middle is finished at the next start; and a bot made later with its name starts with nothing of the old one.
import { isDeletedBot } from "../tombstones";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { MOSS_ERR, type Caller } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { boot, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { botPaths, userLayerFile } from "../../bots/paths";
import { storeHomeFor } from "../../agent/paths";
import { noteAgentSession } from "../../agents/records";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { sessionLogPath } from "../../sessions/ids";
import { journalSessionDeletion } from "../session-files";

afterEach(removeTemps);

const TERMINAL: Caller = { kind: "user", client: "cli" } as Caller;

async function world(home = tempDir()) {
  const b = await boot({ home, clock: new FakeClock(), plugins: [], botSource: "records", modelOffer: () => "offered" });
  const all = b.side.methods({ localDevice: "studio0000000000000" });
  const call = (name: string, params: unknown, caller: Caller = TERMINAL) => all[name]!(params, { caller } as never) as Promise<Record<string, unknown>>;
  return { home, b, call };
}

function named(root: string, needle: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries: import("node:fs").Dirent[] = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.name.includes(needle)) out.push(relative(root, p));
      if (e.isDirectory() && !e.isSymbolicLink()) walk(p);
    }
  };
  walk(root);
  return out;
}

async function madeNova(w: Awaited<ReturnType<typeof world>>) {
  await w.call("bot.create", { name: "Nova", instructions: "You are Nova." });
  const paths = botPaths(w.home, "nova");
  writeFileSync(join(paths.memory, "pets.md"), "Has a cat");
  mkdirSync(paths.scratch, { recursive: true });
  writeFileSync(join(paths.scratch, "draft.txt"), "draft");
  writeFileSync(userLayerFile(w.home, "nova"), "{}");
  mkdirSync(join(w.home, "sessions-runtime"), { recursive: true });
  writeFileSync(join(w.home, "sessions-runtime", "b_nova.json"), "{}");
  mkdirSync(join(w.home, "routines", "nova"), { recursive: true });
  writeFileSync(join(w.home, "routines", "nova", "daily.md"), "every day");
}

/** What the agent runtime keeps under `id`, as it leaves it. */
function savedSession(home: string, id: string): void {
  const dir = join(storeHomeFor(home), "projects", "-somewhere");
  mkdirSync(dir, { recursive: true });
  for (const s of [".jsonl", ".provider-state.jsonl", ".permission-journal.jsonl", ".summary.json"]) writeFileSync(join(dir, `${id}${s}`), "{}\n");
}

describe("what the agent runtime keeps of a bot's conversations", () => {
  const MAIN = "11111111-0000-4000-8000-000000000001", OLD = "11111111-0000-4000-8000-000000000002", AGENT = "11111111-0000-4000-8000-000000000003", ORBIT = "11111111-0000-4000-8000-000000000004";
  async function bots() {
    const w = await world();
    await madeNova(w);
    await w.call("bot.create", { name: "Orbit" });
    for (const id of [MAIN, OLD, AGENT, ORBIT]) savedSession(w.home, id);
    writeFileSync(join(w.home, "sessions-runtime", "b_nova.json"), JSON.stringify({ backendSessionId: MAIN }));
    writeFileSync(join(w.home, "sessions-runtime", "b_orbit.json"), JSON.stringify({ backendSessionId: ORBIT }));
    // An agent the bot started: its record names the one it goes on with, its own log one from before.
    w.b.host.open({ id: "a_nova_agent", kind: "agent", bot: "nova", parent: "b_nova", computer: w.b.host.get("b_nova")!.computer, backend: "moss-code", root: "home/x" }, new FakeSessionDriver());
    await w.b.host.stop("a_nova_agent", "stopped");
    await flush(); // its report is with the bot, and nothing more is written to its log
    writeFileSync(sessionLogPath(w.home, "nova", "a_nova_agent"), `${JSON.stringify({ type: "driver", event: { type: "agent_started", agentSessionId: OLD }, seq: 2, sessionId: "a_nova_agent", ts: 1 })}\n`, { flag: "a" });
    noteAgentSession(w.home, "a_nova_agent", AGENT);
    return w;
  }
  test("a bot's conversation deleted: its own and its agents' are gone, the bot and another bot's stay", async () => {
    const w = await bots();
    expect(await w.call("session.delete", { id: "b_nova", confirm: true })).toEqual({ applied: true });
    for (const id of [MAIN, OLD, AGENT]) expect(named(w.home, id)).toEqual([]);
    expect(named(w.home, ORBIT)).toHaveLength(4);
    expect(w.b.bots.has("nova")).toBe(true);
    await w.b.shutdown();
  });
  test("a bot deleted, listed or archived: the same", async () => {
    for (const archived of [false, true]) {
      const w = await bots();
      if (archived) await w.call("bot.remove", { id: "nova" });
      expect(await w.call("bot.delete", { id: "nova", confirm: true })).toEqual({ applied: true });
      for (const id of [MAIN, OLD, AGENT, "nova"]) expect(named(w.home, id)).toEqual([]);
      expect(named(w.home, ORBIT)).toHaveLength(4);
      await w.b.shutdown();
    }
  });
});

describe("deleting a bot", () => {
  test("a listed bot goes for good with everything kept by its id; other bots stay", async () => {
    const w = await world();
    await madeNova(w);
    await w.call("bot.create", { name: "Orbit" });
    expect(await w.call("bot.delete", { id: "nova", confirm: true })).toEqual({ applied: true });
    expect(named(w.home, "nova")).toEqual([]);
    expect(w.b.bots.has("nova")).toBe(false);
    expect(w.b.bots.archivedBots().some((a) => a.id === "nova")).toBe(false);
    expect(w.b.bots.has("orbit")).toBe(true);
    // Sync never brings it back here (its memory and sessions are refused from any computer).
    expect(isDeletedBot(w.home, "nova")).toBe(true);
    expect(isDeletedBot(w.home, "orbit")).toBe(false);
    await w.b.shutdown();
  });

  test("an archived bot can be deleted, and archive and restore still work for the others", async () => {
    const w = await world();
    await madeNova(w);
    await w.call("bot.create", { name: "Orbit" });
    await w.call("bot.remove", { id: "nova" });
    await w.call("bot.remove", { id: "orbit" });
    expect(await w.call("bot.delete", { id: "nova", confirm: true })).toEqual({ applied: true });
    expect(named(w.home, "nova")).toEqual([]);
    await w.call("bot.restore", { id: "orbit" });
    expect(w.b.bots.has("orbit")).toBe(true);
    await w.b.shutdown();
  });

  test("a damaged record of what was deleted: making a bot is refused with the doctor's words, never a spin", async () => {
    const w = await world();
    writeFileSync(join(w.home, "deleted.json"), "{ not json");
    await expect(w.call("bot.create", { name: "Nova" })).rejects.toThrow("can't be read");
    await w.b.shutdown();
  });

  test("a bot made later with the same name starts with nothing of the old one", async () => {
    const w = await world();
    await madeNova(w);
    await w.call("bot.delete", { id: "nova", confirm: true });
    const made = (await w.call("bot.create", { name: "Nova" })) as { bot?: { id?: string }; id?: string };
    // Never the deleted bot's id: what the person's other computers still hold of it can't reach the new one.
    expect(w.b.bots.has("nova")).toBe(false);
    expect(JSON.stringify(made)).not.toContain('"nova"');
    expect(existsSync(join(botPaths(w.home, "nova").memory, "pets.md"))).toBe(false);
    expect(existsSync(join(botPaths(w.home, "nova").scratch, "draft.txt"))).toBe(false);
    await w.b.shutdown();
  });

  test("half done: a deletion its mark says was under way is finished at the next start", async () => {
    const w = await world();
    await madeNova(w);
    await w.call("bot.remove", { id: "nova" });
    await w.b.shutdown();
    // As if stopped right after the mark was written.
    const mark = join(w.home, "archive", "bots", "nova", "archived.json");
    const m = JSON.parse(await Bun.file(mark).text()) as Record<string, unknown>;
    writeFileSync(mark, JSON.stringify({ ...m, state: "deleting" }));
    journalSessionDeletion(w.home, [{ id: "b_nova", bot: "nova", kind: "bot" }]);
    const again = await world(w.home);
    expect(named(w.home, "nova")).toEqual([]);
    expect(again.b.bots.archivedBots().some((a) => a.id === "nova")).toBe(false);
    await again.b.shutdown();
  });
});

describe("bot.delete: who may ask", () => {
  const callers: [string, Caller][] = [
    ["a bot's own session", { kind: "session", sessionId: "b_orbit", sessionKind: "bot", bot: "orbit" } as Caller],
    ["a plugin", { kind: "plugin", pluginId: "acme/thing" } as Caller],
    ["a peer environment", { kind: "peer", device: "x" } as unknown as Caller],
  ];
  for (const [who, caller] of callers) {
    test(`${who} is refused, and nothing is deleted`, async () => {
      const w = await world();
      await madeNova(w);
      const err = await w.call("bot.delete", { id: "nova", confirm: true }, caller).catch((e: unknown) => e);
      expect((err as { code?: number }).code).toBe(MOSS_ERR.NOT_THE_USER);
      expect(w.b.bots.has("nova")).toBe(true);
      expect(existsSync(join(botPaths(w.home, "nova").memory, "pets.md"))).toBe(true);
      await w.b.shutdown();
    });
  }

  test("the person's terminal without its confirmation: nothing happens", async () => {
    const w = await world();
    await madeNova(w);
    await expect(w.call("bot.delete", { id: "nova" })).rejects.toBeDefined();
    expect(w.b.bots.has("nova")).toBe(true);
    await w.b.shutdown();
  });
});
