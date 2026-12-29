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
import { choices } from "../code-cli";
import { t } from "../words";

export const TASK_USAGE = `${t("cli.task.usage")}
  moss task start --bot <name|id> [--file <path in the folder tree>]... "<text>"
  moss task start --agent <backend> --folder <path> [--environment <Name>] [--model <id>] [--effort <e>] [--level <level>] "<prompt>"
  moss task edit <id> [--level <level>] ["<new instructions>"]
  moss task status <id> | result <id> | cancel <id>
  moss task wait <id> [--timeout <seconds>]      ${t("cli.task.usageWait")}
  ${t("cli.task.usageJson")}
${t("cli.task.usageMore", { levels: TASK_LEVELS.join(", ") })}`;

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
      if (v === undefined || v === "" || v.startsWith("--")) return t("cli.needsValue", { flag: a });
      if (a === "--computer" && flags.has(a)) return t("cli.task.oneEnvironment");
      flags.set(a, [...(flags.get(a) ?? []), v]);
      i++;
    } else if (a.startsWith("-") && a !== "-") return t("cli.unknownOption", { flag: a });
    else positional.push(a);
  }
  return { verb: argv[0] ?? "", flags, positional, json };
}

const exitOf = (info: Pick<TaskInfo, "state">): number => (info.state === "failed" || info.state === "cancelled" ? 1 : TERMINAL_STATES.includes(info.state) ? 0 : 2);

function describe(info: TaskInfo): string {
  switch (info.state) {
    case "running": return t("cli.task.running", { task: info.task });
    case "waiting_for_you": {
      const w = info.waitingFor;
      const what = w ? [w.cards > 0 ? t(w.cards === 1 ? "cli.task.card" : "cli.task.cards", { count: w.cards }) : "", w.questions > 0 ? t(w.questions === 1 ? "cli.task.question" : "cli.task.questions", { count: w.questions }) : ""].filter(Boolean).join(t("cli.and")) : t("cli.task.aCard");
      return t("cli.task.waiting", { task: info.task, what });
    }
    case "done": return t("cli.task.done", { task: info.task });
    case "failed": return `${t("cli.task.failed", { task: info.task })}${info.reason ? t("cli.task.reason", { reason: info.reason }) : ""}`;
    case "cancelled": return `${t("cli.task.cancelled", { task: info.task })}${info.reason ? t("cli.task.reason", { reason: info.reason }) : ""}`;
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
    if (info.timedOut) deps.log(t("cli.task.notFinished"));
    if (verb === "result" || verb === "wait") if (info.text) deps.log(info.text);
  };
  try {
    switch (verb) {
      case "start": {
        let text = p.positional.join(" ");
        if (text === "-" && deps.readStdin) text = (await deps.readStdin()).trim();
        const bot = one("--bot");
        const agent = one("--agent");
        if ((bot === undefined) === (agent === undefined)) return fail(`${t("cli.task.botOrAgent")}\n${TASK_USAGE}`);
        const wrong = stray(bot !== undefined ? "start --bot" : "start --agent");
        if (wrong !== undefined && !(bot !== undefined && (wrong === "--level" || wrong === "--computer"))) return fail(`${t(p.flags.get(wrong)!.length > 1 && TAKES[bot !== undefined ? "start --bot" : "start --agent"]!.includes(wrong) ? "cli.task.twice" : bot !== undefined ? "cli.task.notForBot" : "cli.task.notForAgent", { flag: wrong })}\n${TASK_USAGE}`);
        const outside = p.flags.get("--file")?.find((f) => !/^(home|bots|disk)\//.test(f));
        if (outside !== undefined) return fail(t("cli.task.filePath", { path: outside }));
        if (text.trim() === "") return fail(`${t("cli.task.sayWhat")}\n${TASK_USAGE}`);
        const level = one("--level");
        if (level !== undefined && !isTaskLevel(level)) return fail(unknownLevel(level).message, "unknown_level");
        if (bot !== undefined && level !== undefined) return fail(t("cli.task.botLevelFlag"));
        if (bot !== undefined) {
          if (one("--computer")) return fail(t("cli.task.botEnvironment"));
          const r = await startBotTask(td, { bot, text, ...(p.flags.has("--file") ? { files: p.flags.get("--file")! } : {}) });
          if (p.json) deps.log(JSON.stringify({ ok: true, ...r }));
          else deps.log(t("cli.task.startedBot", { task: r.task, name: r.bot.name }));
        } else {
          const folder = one("--folder");
          if (folder === undefined) return fail(`${t("cli.task.needsFolder")}\n${TASK_USAGE}`);
          const r = await startAgentTask(td, {
            backend: agent === "moss" ? "moss-code" : agent!, folder, prompt: text, ...(deps.local ? { local: true } : {}),
            ...(one("--computer") ? { computer: one("--computer")! } : {}), ...(one("--model") ? { model: one("--model")! } : {}), ...(one("--effort") ? { effort: one("--effort")! } : {}),
            ...(level === undefined ? {} : { level }),
            ...(deps.cwd ? { cwd: deps.cwd } : {}), ...(deps.home ? { home: deps.home } : {}), ...(deps.env ? { env: deps.env } : {}),
          });
          if (p.json) deps.log(JSON.stringify({ ok: true, ...r }));
          else {
            deps.log(r.level === undefined ? t("cli.task.started", { task: r.task, backend: r.backend, root: r.root }) : t("cli.task.startedLevel", { task: r.task, backend: r.backend, root: r.root, level: r.level }));
            if (r.levelWaits !== undefined) deps.log(t("cli.task.levelWaits", { level: r.levelWaits }));
          }
        }
        return 0;
      }
      case "edit": {
        const [id, ...words] = p.positional;
        if (!id) return fail(`${t("cli.task.oneId")}\n${TASK_USAGE}`);
        for (const [flag, values] of p.flags) if (flag !== "--level" || values.length !== 1) return fail(t("cli.task.editTakes"));
        let text = words.join(" ");
        if (text === "-" && deps.readStdin) text = (await deps.readStdin()).trim();
        const r = await editTask(td, id, text, one("--level"));
        if (p.json) deps.log(JSON.stringify({ ok: true, ...r }));
        else {
          if (r.level) deps.log(t(r.applies === "at-turn-end" ? "cli.task.levelAfter" : "cli.task.levelNow", { level: r.level }));
          if (text.trim()) deps.log(t("cli.task.sent", { task: r.task }));
        }
        return 0;
      }
      case "status": case "result": case "cancel": case "wait": {
        const id = p.positional[0];
        if (id === undefined || p.positional.length > 1) return fail(`${t("cli.task.oneId")}\n${TASK_USAGE}`);
        const wrong = stray(verb);
        if (wrong !== undefined) return fail(`${t(wrong === "--timeout" && verb === "wait" ? "cli.task.doesntTakeTwice" : "cli.task.doesntTake", { flag: wrong, verb })}\n${TASK_USAGE}`);
        if (verb === "status") { const i = await taskStatus(td, id); show(i); return i.state === "failed" || i.state === "cancelled" ? 1 : 0; }
        if (verb === "result") { const i = await taskResult(td, id); show(i); return exitOf(i); }
        if (verb === "cancel") { const i = await cancelTask(td, id); show(i); if (!p.json) deps.log(t(i.cancelled ? "cli.task.askedToStop" : "cli.task.alreadyEnded")); return 0; }
        const limit = one("--timeout");
        const sec = limit === undefined ? undefined : Number(limit);
        if (sec !== undefined && (!Number.isFinite(sec) || sec < 0)) return fail(t("cli.task.timeout"));
        const stream = await deps.watch?.(parseTaskId(id).session);
        const i = await waitTask(stream ?? td, id, {
          ...(sec === undefined ? {} : { timeoutSec: sec }),
          onState: (s) => { if (s.state === "waiting_for_you" && !p.json) deps.error(describe(s)); },
        }).finally(() => stream?.close());
        show(i);
        return i.timedOut ? 2 : exitOf(i);
      }
      default:
        return fail(`${t("cli.task.unknownVerb", { verb: verb.slice(0, 40) })}\n${TASK_USAGE}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const named = verb === "start" && one("--agent") ? await choices(message, deps.call) : "";
    if (named !== "") return fail(message + named, "unknown_agent");
    return fail(message, err instanceof TaskError ? err.code : typeof (err as { code?: unknown }).code === "string" ? (err as { code: string }).code : "error");
  }
}
