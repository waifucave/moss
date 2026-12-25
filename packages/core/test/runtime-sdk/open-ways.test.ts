// Every way a bot or an agent starts a command here, at every level that opens this environment (`fence/open-level.ts`): each runs as the person's own would,
// with no sandbox. The command reads a file of the MOSS home, which every sandbox keeps from it, so one that still ran in a sandbox, or was refused for want
// of one, never says what is in it. A new way to start a command gets a line here.
import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExecSession } from "../../src/contracts/exec-tools";
import { mossExecToolsFor } from "../../src/exec-tools/wire";
import { opensAt } from "../../src/fence/open-level";
import { ref } from "../../src/settings-list/secret-prompts";
import { app, daemon, engine, stopEngine } from "../helpers/stand-in-engine";

setDefaultTimeout(150_000);
process.env.LC_ROW = "there";
afterAll(() => { delete process.env.LC_ROW; });
afterEach(stopEngine);

type World = Awaited<ReturnType<typeof engine>>;
interface Way {
  /** Starts `command`, by the words `mark`; what it said is looked for in the answer, and in everything a model is then asked. */
  start(w: World, command: string, mark: string): Promise<string | void>;
}
const coding = async (w: World, mark: string): Promise<string> => {
  const { session } = await app!.request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/work", prompt: `begin-${mark}`, clientMessageId: crypto.randomUUID() });
  await w.until("the session at rest", async () => (await app!.request("session.get", { id: session })).session.status === "idle");
  return session;
};
/** The words another session is given, which never stand for the first one's. */
const inner = (mark: string): string => mark.replace("way", "inner");
const bash = (command: string, more: object = {}) => ({ call: "Bash", input: { command, ...more } });

const WAYS: Record<string, Way> = {
  "a bot's Bash": { start: (w, command, mark) => w.turn(w.bot, mark, bash(command)) },
  "a bot's command in the background": {
    start: async (w, command, mark) => {
      await w.turn(w.bot, mark, bash(command, { run_in_background: true }));
      const file = /output_file: (\S+)/.exec(w.results(mark).at(-1)!)![1]!;
      await w.until("its output", () => readFileSync(file, "utf8").trim() !== "");
      return readFileSync(file, "utf8");
    },
  },
  "a bot's Monitor": {
    start: async (w, command, mark) => {
      await w.turn(w.bot, mark, { call: "Glossary", input: { load: "Monitor" } }, { call: "Monitor", input: { command, description: `watch-${mark}`, timeout_ms: 5_000, persistent: false } });
      // (Told inside the turn, or in one of its own when it had ended: the two name the file differently.)
      const id = /"taskId":"([^"]+)"/.exec(w.results(mark).at(-1)!)![1]!, named = new RegExp(`(?:<output-file>|Its output: )([^<"\\\\]*${id}[^<"\\\\]*)`);
      const ended = () => w.api.asked.map((a) => named.exec(a.text)).findLast((m) => m !== null)?.[1];
      await w.until("the end of what it watches", () => ended() !== undefined);
      return readFileSync(ended()!, "utf8");
    },
  },
  "a bot's command with a saved secret": {
    start: async (w, command, mark) => {
      await w.secrets.set(ref("dummy"), JSON.stringify({ value: "dummy123", purpose: "a row" }));
      await w.turn(w.bot, mark, { call: "Glossary", input: { load: "Secrets" } }, { call: "Secrets", input: { action: "command", name: "dummy", variable: "DUMMY", command: `[ "$LC_ROW" = there ] && ${command}` } }); // (its fence lets this read through, but not the person's own environment)
      return w.results(mark).at(-1);
    },
  },
  "an agent a bot starts": { start: async (w, command, mark) => { w.api.answer(inner(mark), bash(command)); await w.turn(w.bot, mark, { call: "Agent", input: { description: "Read it", prompt: inner(mark), worker: "moss-code", root: "home/Studio/work" } }); } },
  "a routine's step": {
    start: async (w, command, mark) => {
      const at = join(w.home, "routines", "alpha");
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, `${mark}.md`), `---\nid: r_${mark}\nname: Row\ntriggers:\n  - schedule: "0 8 1 1 *"\n---\nDo ${inner(mark)}.\n`);
      w.api.answer(inner(mark), bash(command));
      await w.until("the routine", async () => (await app!.request("routine.list", {})).routines.some((r: { id: string }) => r.id === `r_${mark}`));
      await app!.request("routine.runNow", { id: `r_${mark}` });
    },
  },
  "a coding session's Bash": { start: async (w, command, mark) => w.turn(await coding(w, mark), mark, bash(command)) },
  "a subagent in a coding session": {
    start: async (w, command, mark) => {
      w.api.answer(inner(mark), bash(command));
      const id = await coding(w, mark);
      w.api.answer(mark, { call: "Agent", input: { description: "Read it", prompt: inner(mark), subagent_type: "general-purpose", run_in_background: false } });
      await w.ask(id, mark);
    },
  },
  "a terminal tab an agent opens": {
    start: async (w, command, mark) => {
      const id = await coding(w, mark);
      const first = w.api.asked.find((a) => a.text.includes(`begin-${mark}`) && a.body.tools !== undefined)!;
      const tool = `mcp__${/mcp__(moss_[0-9a-f]+)__ListSessions/.exec(first.text)![1]}__Terminal`;
      await w.turn(id, mark, { call: "Glossary", input: { load: "Terminal" } }, { call: tool, input: { do: "open", title: "Row", command } });
    },
  },
  "exec_command of another program's agent": {
    start: async (w, command, mark) => {
      const id = await coding(w, mark), manager = daemon!.mossParts.agents()!.manager;
      const tools = mossExecToolsFor({ mossHome: w.home, userHome: homedir(), sandboxOf: (s) => manager.execSandboxOf(s), rootsOf: (s) => manager.execRootsOf(s) });
      try { return (await tools.exec_command({ id, folder: w.work } as ExecSession, { cmd: command }, new AbortController().signal)).text; } finally { await tools.close(id); }
    },
  },
};

/** The ways another file starts, at these levels too. */
const ELSEWHERE: Record<string, { file: string; row: string }> = {
  "a command on another environment, fully automatic": { file: "test/computers/peer-open.test.ts", row: "fully automatic on both: it runs as the person's own, writes outside its folder" },
  "a command on another environment, ask if risky": { file: "test/computers/peer-open.test.ts", row: "ask if risky: a harmless command at once; the reviewer reads another" },
  "a command on another environment, accept edits": { file: "test/computers/peer-open.test.ts", row: "accept edits: what the reviewer finds risky asks on the holder's card" },
  "a command the person allowed on its card": { file: "src/bots/tests/approved-run.test.ts", row: "for a bot with no sandbox at its level it runs as the bot's own command would" },
};

for (const level of (["ask-risky", "accept-edits", "automatic"] as const).filter((l) => opensAt(l))) {
  test(`${level}: each of them runs with no sandbox`, async () => {
    const w = await engine();
    await daemon!.mossParts.node()!.registry.setLevel("Studio", level, { via: "terminal" });
    w.api.verdict = "safe";
    const missed: string[] = [];
    for (const [n, [what, way]] of Object.entries(WAYS).entries()) {
      const mark = `way${n}${level.replace("-", "")}`, says = `open-${crypto.randomUUID()}`, file = join(w.home, `${mark}.txt`);
      writeFileSync(file, `${says}\n`);
      try {
        const said = await way.start(w, `cat '${file}'`, mark);
        if (said?.includes(says) !== true) await w.until("what it said", () => w.api.asked.some((a) => a.text.includes(says)));
      } catch (err) { missed.push(`${what}: ${err instanceof Error ? err.message : String(err)}: ${(() => { try { return w.results(mark).at(-1)?.slice(0, 300); } catch { return "no answer"; } })()}`); }
    }
    expect(missed).toEqual([]);
    expect((await app!.request("card.list", {})).cards).toEqual([]);
  });
}

test("the ways that have their row in another file have it there", () => {
  for (const [what, { file, row }] of Object.entries(ELSEWHERE)) expect([what, readFileSync(join(import.meta.dir, "../..", file), "utf8").includes(row)]).toEqual([what, true]);
});
