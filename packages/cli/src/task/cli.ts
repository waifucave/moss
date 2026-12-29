// `moss task`: hand a piece of work to a bot or a coding agent from the command line. A thin layer over ./core.ts; the
// engine is reached by `call` (a v1 `cli` connection), so this runs with no engine under it in a test.
//
//   moss task start --bot <name|id> [--file <tree path>]... "<text>"
//   moss task start --agent <backend> --folder <path> [--computer <Name>] [--model <id>] [--effort <e>] [--level <level>] "<prompt>"
//   moss task status|result|cancel <id>      moss task wait <id> [--timeout <seconds>]
//
// Every verb takes --json (one JSON object on stdout). Exit codes: 0 done (start: started), 1 failed, refused or
// cancelled, 2 timed out (wait) or not finished yet (result).
import { TASK_LEVELS, TERMINAL_STATES, TaskError, parseTaskId, cancelTask, editTask, isTaskLevel, startAgentTask, startBotTask, taskResult, taskStatus, unknownLevel, waitTask, type Call, type TaskInfo } from "./core";

export const TASK_USAGE = `usage:
  moss task start --bot <name|id> [--file <path in the folder tree>]... "<text>"
  moss task start --agent <backend> --folder <path> [--environment <Name>] [--model <id>] [--effort <e>] [--level <level>] "<prompt>"
  moss task edit <id> [--level <level>] ["<new instructions>"]
  moss task status <id> | result <id> | cancel <id>
  moss task wait <id> [--timeout <seconds>]      (default 600)
  add --json to any of them for one JSON object on stdout.
--agent moss-code (or moss) starts the built-in coding agent.
--environment (also --computer): left out, this environment when it is the only one (a folder home/<Name>/... names its own).
edit sends new instructions to the same conversation and gives you a new task id for the reply. A level alone keeps the id.
--level: the coding session's approval level: ${TASK_LEVELS.join(", ")}. automatic needs your confirmation in MOSS,
  which this command never gives: the task starts at the level it has, and you set automatic in the session's level control.
A task that needs a card answered waits until you answer it in MOSS or on your phone: moss task never answers one.
Exit codes: 0 done, 1 failed, refused or cancelled, 2 timed out or not finished (result and wait).
status exits 0 for any task that is still going, a waiting card included: read its state; wait and result exit 2 for it.`;

export interface TaskCliDeps {
  call: Call;
  local?: boolean;
  watch?: (session: string) => Promise<import("./core").TaskDeps & { close(): void }>;
  log(line: string): void;
  error(line: string): void;
  cwd?: string;
  home?: string;
  env?: Record<string, string | undefined>;
  readStdin?: () => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  pollMs?: number;
}

interface Parsed { verb: string; flags: Map<string, string[]>; positional: string[]; json: boolean }

const VALUE_FLAGS = new Set(["--bot", "--agent", "--folder", "--computer", "--model", "--effort", "--level", "--file", "--timeout"]);

/** The options each verb reads: another one is refused, since passed over it would leave the person thinking it was done. */
const TAKES: Record<string, readonly string[]> = {
  "start --bot": ["--bot", "--file"], "start --agent": ["--agent", "--folder", "--computer", "--model", "--effort", "--level"],
  edit: ["--level"], wait: ["--timeout"], status: [], result: [], cancel: [],
};

function parse(argv: readonly string[]): Parsed | string {
  const flags = new Map<string, string[]>();
  const positional: string[] = [];
  let json = false;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i] === "--environment" ? "--computer" : argv[i]!;
    if (a === "--json") json = true;
    else if (VALUE_FLAGS.has(a)) {
      const v = argv[i + 1];
      if (v === undefined || v === "" || v.startsWith("--")) return `${a} needs a value`;
      if (a === "--computer" && flags.has(a)) return "name one environment";
      flags.set(a, [...(flags.get(a) ?? []), v]);
      i++;
    } else if (a.startsWith("-") && a !== "-") return `unknown option ${a}`;
    else positional.push(a);
  }
  return { verb: argv[0] ?? "", flags, positional, json };
}

const exitOf = (info: Pick<TaskInfo, "state">): number => (info.state === "failed" || info.state === "cancelled" ? 1 : TERMINAL_STATES.includes(info.state) ? 0 : 2);

function describe(info: TaskInfo): string {
  switch (info.state) {
    case "running": return `${info.task}: running`;
    case "waiting_for_you": {
      const w = info.waitingFor;
      const what = w ? [w.cards > 0 ? `${w.cards} card${w.cards === 1 ? "" : "s"}` : "", w.questions > 0 ? `${w.questions} question${w.questions === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ") : "a card";
      return `${info.task}: waiting for you: ${what} in MOSS (or on your phone) must be answered before it goes on; moss task cannot answer it`;
    }
    case "done": return `${info.task}: done`;
    case "failed": return `${info.task}: failed${info.reason ? `: ${info.reason}` : ""}`;
    case "cancelled": return `${info.task}: cancelled${info.reason ? `: ${info.reason}` : ""}`;
  }
}

/** Runs `moss task ...`; resolves with the exit code. */
export async function runTaskCommand(argv: readonly string[], deps: TaskCliDeps): Promise<number> {
  const verb = argv[0];
  if (verb === undefined || verb === "help" || verb === "--help" || verb === "-h") {
    deps.log(TASK_USAGE);
    return verb === undefined ? 1 : 0;
  }
  const p = parse(argv);
  const wantsJson = argv.includes("--json");
  const fail = (message: string, code = "usage"): number => {
    if (wantsJson) deps.log(JSON.stringify({ ok: false, error: message, code }));
    else deps.error(`moss task: ${message}`);
    return 1;
  };
  if (typeof p === "string") return fail(`${p}\n${TASK_USAGE}`);
  const td = { call: deps.call, ...(deps.sleep ? { sleep: deps.sleep } : {}), ...(deps.now ? { now: deps.now } : {}), ...(deps.pollMs ? { pollMs: deps.pollMs } : {}) };
  const one = (name: string) => p.flags.get(name)?.[0];
  const stray = (what: string) => [...p.flags].find(([flag, values]) => !TAKES[what]!.includes(flag) || (values.length > 1 && flag !== "--file"))?.[0];
  const show = (info: TaskInfo & { timedOut?: true; cancelled?: boolean }): void => {
    if (p.json) { deps.log(JSON.stringify({ ok: true, ...info })); return; }
    deps.log(describe(info));
    if (info.timedOut) deps.log("not finished in time: it keeps going; moss task wait <id> again, or moss task cancel <id>");
    if (verb === "result" || verb === "wait") if (info.text) deps.log(info.text);
  };
  try {
    switch (verb) {
      case "start": {
        let text = p.positional.join(" ");
        if (text === "-" && deps.readStdin) text = (await deps.readStdin()).trim();
        const bot = one("--bot");
        const agent = one("--agent");
        if ((bot === undefined) === (agent === undefined)) return fail(`name one of --bot or --agent\n${TASK_USAGE}`);
        const wrong = stray(bot !== undefined ? "start --bot" : "start --agent");
        if (wrong !== undefined && !(bot !== undefined && (wrong === "--level" || wrong === "--computer"))) return fail(`${wrong} ${p.flags.get(wrong)!.length > 1 && TAKES[bot !== undefined ? "start --bot" : "start --agent"]!.includes(wrong) ? "is given twice" : `isn't for ${bot !== undefined ? "a bot" : "an agent"}'s task`}\n${TASK_USAGE}`);
        const outside = p.flags.get("--file")?.find((f) => !/^(home|bots|disk)\//.test(f));
        if (outside !== undefined) return fail(`--file takes a path in the folder tree, like home/<Name>/notes.md, not ${outside}`);
        if (text.trim() === "") return fail(`say what the task is\n${TASK_USAGE}`);
        const level = one("--level");
        if (level !== undefined && !isTaskLevel(level)) return fail(unknownLevel(level).message, "unknown_level");
        if (bot !== undefined && level !== undefined) return fail("a bot uses its environment's level, set in Settings: --level is for an agent task");
        if (bot !== undefined) {
          if (one("--computer")) return fail("a bot runs on its main environment: --environment is for an agent task");
          const r = await startBotTask(td, { bot, text, ...(p.flags.has("--file") ? { files: p.flags.get("--file")! } : {}) });
          if (p.json) deps.log(JSON.stringify({ ok: true, ...r }));
          else deps.log(`Started ${r.task} (${r.bot.name}).`);
        } else {
          const folder = one("--folder");
          if (folder === undefined) return fail(`an agent task needs --folder <path>\n${TASK_USAGE}`);
          const r = await startAgentTask(td, {
            backend: agent === "moss" ? "moss-code" : agent!, folder, prompt: text, ...(deps.local ? { local: true } : {}),
            ...(one("--computer") ? { computer: one("--computer")! } : {}), ...(one("--model") ? { model: one("--model")! } : {}), ...(one("--effort") ? { effort: one("--effort")! } : {}),
            ...(level === undefined ? {} : { level }),
            ...(deps.cwd ? { cwd: deps.cwd } : {}), ...(deps.home ? { home: deps.home } : {}), ...(deps.env ? { env: deps.env } : {}),
          });
          if (p.json) deps.log(JSON.stringify({ ok: true, ...r }));
          else {
            deps.log(`Started ${r.task} (${r.backend}) in ${r.root}${r.level === undefined ? "" : ` at the level ${r.level}`}.`);
            if (r.levelWaits !== undefined) deps.log(`The level ${r.levelWaits} waits for you: set it in the session's level control in MOSS. The task runs at the level it has until then.`);
          }
        }
        return 0;
      }
      case "edit": {
        const [id, ...words] = p.positional;
        if (!id) return fail(`name one task id\n${TASK_USAGE}`);
        for (const [flag, values] of p.flags) if (flag !== "--level" || values.length !== 1) return fail("edit takes only one --level and new instructions");
        let text = words.join(" ");
        if (text === "-" && deps.readStdin) text = (await deps.readStdin()).trim();
        const r = await editTask(td, id, text, one("--level"));
        if (p.json) deps.log(JSON.stringify({ ok: true, ...r }));
        else {
          if (r.level) deps.log(`Level ${r.level} applies ${r.applies === "at-turn-end" ? "after this turn" : "now"}.`);
          if (text.trim()) deps.log(`Sent. The reply is task ${r.task}.`);
        }
        return 0;
      }
      case "status": case "result": case "cancel": case "wait": {
        const id = p.positional[0];
        if (id === undefined || p.positional.length > 1) return fail(`name one task id\n${TASK_USAGE}`);
        const wrong = stray(verb);
        if (wrong !== undefined) return fail(`${verb} doesn't take ${wrong}${wrong === "--timeout" && verb === "wait" ? " twice" : ""}\n${TASK_USAGE}`);
        if (verb === "status") { const i = await taskStatus(td, id); show(i); return i.state === "failed" || i.state === "cancelled" ? 1 : 0; }
        if (verb === "result") { const i = await taskResult(td, id); show(i); return exitOf(i); }
        if (verb === "cancel") { const i = await cancelTask(td, id); show(i); if (!p.json) deps.log(i.cancelled ? "Asked it to stop." : "It had already ended."); return 0; }
        const t = one("--timeout");
        const sec = t === undefined ? undefined : Number(t);
        if (sec !== undefined && (!Number.isFinite(sec) || sec < 0)) return fail("--timeout is a number of seconds");
        const stream = await deps.watch?.(parseTaskId(id).session);
        const i = await waitTask(stream ?? td, id, {
          ...(sec === undefined ? {} : { timeoutSec: sec }),
          onState: (s) => { if (s.state === "waiting_for_you" && !p.json) deps.error(describe(s)); },
        }).finally(() => stream?.close());
        show(i);
        return i.timedOut ? 2 : exitOf(i);
      }
      default:
        return fail(`unknown verb ${verb.slice(0, 40)}\n${TASK_USAGE}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (verb === "start" && one("--agent") && /no agent backend named|not an agent a person opens/.test(message)) {
      try {
        const { backends } = await deps.call("agent.backends", {}) as { backends: { id: string; userStartable: boolean }[] };
        const names = backends.filter(b => b.userStartable).map(b => b.id);
        if (names.length) return fail(message + ". Choose one of " + names.join(", "), "unknown_agent");
      } catch { /* Keep the original refusal if discovery is unavailable. */ }
    }
    return fail(message, err instanceof TaskError ? err.code : typeof (err as { code?: unknown }).code === "string" ? (err as { code: string }).code : "error");
  }
}
