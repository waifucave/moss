// A bot's saved conversation that can't be opened again: the person is told in plain words, nothing new is begun in its place, and the next
// message goes on with it. Through BotSessionDriver on the embedded runtime, with the scripted fake model.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { MEMORY_GONE } from "../../src/agents/heard";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import { botPaths } from "../../src/bots/paths";
import type { TurnControl, TurnInput } from "../../src/contracts/session-host";
import { NOT_OPENED_AGAIN } from "../../src/projector/errors";
import { BotSessionDriver } from "../../src/runtime-sdk/turn-loop/driver";
import { sessionKept } from "../../src/runtime-sdk/session-kept";
import { holdSession } from "../helpers/held-session";
import { describeWithEmbeddedRuntime } from "../helpers/embedded-runtime";

setDefaultTimeout(60_000);
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
function home(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "bot-again-")));
  temps.push(base);
  const moss = join(base, "u", ".moss");
  mkdirSync(moss, { recursive: true });
  writeFileSync(join(moss, "settings.json"), "{}\n");
  return moss;
}
const transcripts = (moss: string) => (readdirSync(moss, { recursive: true }) as string[]).filter((f) => /[\\/]projects[\\/].*[0-9a-f-]{36}\.jsonl$/.test(`/${f}`)).map((f) => join(moss, f));

/** A driver over `moss`, as an engine that has just started makes one. */
function make(spawn: SpawnClaudeCodeProcess, moss: string, log: string[] = [], kept?: () => string | undefined) {
  const paths = botPaths(moss, "luna");
  mkdirSync(paths.scratch, { recursive: true });
  mkdirSync(paths.root, { recursive: true });
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx = {
    bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths, level: "automatic",
    caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  } as unknown as BotSessionContext & { bot: EffectiveBot };
  const d = new BotSessionDriver(ctx, { home: moss, spawn: spawn as never, stopGraceMs: 5_000, log: (l: string) => log.push(l), canUseTool: () => async () => ({ behavior: "deny", message: "no" }), ...(kept === undefined ? {} : { kept }) } as never);
  const events: { type: string; message?: string }[] = [];
  const ctl: TurnControl = { origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: (e) => void events.push(e as never) };
  const say = (text: string) => d.turn({ from: "user", text, device: "d_1", clientMessageId: crypto.randomUUID(), sentAt: 1 } satisfies TurnInput, ctl);
  return { d, say, events };
}

describeWithEmbeddedRuntime("a bot's conversation held by another live process", (spawn) => {
  const driver = (moss: string, log: string[] = []) => make(spawn, moss, log);

  test("the message then ends in plain words, and once that process has ended the next goes on in the same conversation", async () => {
    const moss = home();
    const first = driver(moss);
    expect((await first.say("hello")).reason).toBe("end_turn");
    await first.d.stop();
    expect(transcripts(moss)).toHaveLength(1);
    const [kept] = transcripts(moss);
    const holder = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 2147483647);"], { stdout: "ignore", stderr: "ignore" });
    const log: string[] = [], again = driver(moss, log);
    try {
      holdSession(kept!, holder.pid);
      expect(await again.say("what did I say?")).toMatchObject({ reason: "failed", text: NOT_OPENED_AGAIN });
      expect(again.events.filter((e) => e.type === "agent_error").map((e) => e.message)).toEqual([NOT_OPENED_AGAIN]);
      expect(log.some((l) => l.includes("the runtime ended: runtime exited before init"))).toBe(true);
    } finally {
      holder.kill();
      await holder.exited;
    }
    expect((await again.say("and now?")).reason).toBe("end_turn");
    await again.d.stop();
    expect(transcripts(moss)).toEqual([kept!]);
    const text = readFileSync(kept!, "utf8");
    expect([text.includes("hello"), text.includes("and now?")]).toEqual([true, true]);
  });
});

describeWithEmbeddedRuntime("a bot whose runtime has no record of a conversation that has been going on", (spawn) => {
  const KEPT = "You are going on with an earlier conversation.\n\nUser: my project is Harbour\n\nThe user's new message:";
  test("its own is gone: the person is told once, and it is given the conversation MOSS keeps, once; a new conversation is given nothing", async () => {
    const moss = home();
    const first = make(spawn, moss, [], () => undefined);
    await first.say("my project is Harbour");
    await first.d.stop();
    expect(first.events.filter((e) => e.type === "continuity_warning")).toEqual([]);
    for (const f of transcripts(moss)) rmSync(f);
    const again = make(spawn, moss, [], () => KEPT);
    for (const text of ["what is it called?", "thanks"]) expect((await again.say(text)).reason).toBe("end_turn");
    await again.d.stop();
    expect(again.events.filter((e) => e.type === "continuity_warning")).toEqual([expect.objectContaining({ warning: "memory_gone", text: MEMORY_GONE })]);
    expect(readFileSync(transcripts(moss)[0]!, "utf8").split("User: my project is Harbour")).toHaveLength(2);
  });
  test("it never ran here (the conversation came from another computer): it is given it, and nobody is told of a loss", async () => {
    const moss = home();
    const bot = make(spawn, moss, [], () => KEPT);
    expect((await bot.say("what is it called?")).reason).toBe("end_turn");
    await bot.d.stop();
    expect(bot.events.filter((e) => e.type === "continuity_warning")).toEqual([]);
    expect(readFileSync(transcripts(moss)[0]!, "utf8")).toContain("User: my project is Harbour");
  });
});

describe("whether the runtime keeps a conversation", () => {
  test("none is a no; a store that can't be read is an error, never a no", async () => {
    const moss = home(), id = "0b9a4a57-8f3f-4a4f-9d1c-6a2f0c1b7e11";
    expect(await sessionKept(moss, id)).toBe(false);
    const project = join(moss, "projects", "p");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, `${id}.jsonl`), "{}\n");
    const store = join(moss, "sdk");
    try { mkdirSync(store); renameSync(join(moss, "projects"), join(store, "projects")); } catch { /* this build keeps it in the home itself */ }
    expect([await sessionKept(moss, id), await sessionKept(moss, "0b9a4a57-8f3f-4a4f-9d1c-6a2f0c1b7e12")]).toEqual([true, false]);
    rmSync(join(store, "projects"), { recursive: true });
    writeFileSync(join(store, "projects"), "not a folder");
    await expect(sessionKept(moss, id)).rejects.toThrow();
  });
});
