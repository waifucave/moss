// The bot's agent tools (spec §9.3 "How a delegation runs"): `Agent` and `TaskStop`, in a neutral shape: a name, a
// description that stands on its own, a JSON Schema and a `run`. The embedded runtime registers them as core tools
// (lane A, with lane D for the bot's session). `SendMessage` and `ListAgents` are the bot's own tools (lane D's
// bots/tools.ts, the controller's ruling: one `ListAgents`): `SendMessage` reaches an agent through the
// session host, as it reaches any session, and `ListAgents` lists the agents from `AgentManager.sessionHooks().agents`.
import { RESERVED_BACKEND_IDS } from "./plugin-backends";
import { ContractError, isContractError } from "../contracts/common";
import type { AgentBackendOptions, BackendModelOption, Level, TurnOrigin } from "@waifucave/moss-protocol";
import type { AgentManager } from "./manager";
import { isNotDeliveredOff } from "../links/outbox";

export interface CoreToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Changes nothing: listed with `readOnlyHint` (the runtime-facing `CoreToolDef`'s field of the same name). */
  readOnly?: boolean;
  run(input: unknown): Promise<{ text: string; isError: boolean }>;
}

/** The calling bot's session, as the runtime knows it. */
export interface AgentToolCaller {
  bot: string;
  session: string;
  origin: TurnOrigin;
  /** A routine's raised level, for a side thread's delegations (§7). */
  level?: Level;
}

function fail(err: unknown): { text: string; isError: true } {
  const msg = err instanceof Error ? err.message : String(err);
  return { text: isContractError(err) ? `${msg} (${err.code})` : msg, isError: true };
}

function str(input: unknown, key: string): string | undefined {
  const v = (input as Record<string, unknown> | undefined)?.[key];
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

export interface AgentToolOptions {
  backends?: () => string[];
  /** The runtime's own `TaskStop`, which this one hides (A-M3's `shadowBuiltins`): a task id that names none of the
   *  bot's agents is passed on to it, so the bot's background commands and monitors still stop. */
  stopRuntimeTask?: (taskId: string) => Promise<{ text: string; isError: boolean }>;
  /** What `stopRuntimeTask` reaches, for TaskStop's description: `background`, the bot's background commands and monitors
   *  too (Windows, where the core runs them); `approved`, only a command the person allowed that MOSS runs in the
   *  background (macOS and Linux, where the runtime's own background commands are not stopped through it). */
  stopReaches?: "background" | "approved";
  /** Whether the bot may start an agent on `model` (lane D's provider check, #311 S1): a provider the user didn't
   *  choose or allow for the bot asks the user first, and a no refuses the call. */
  checkModel?: (model: string) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /** A plugin's agent definition by the name Glossary gives it (`<plugin>:<id>`). It brings words only (the
   *  controller's ruling): its instructions go before the bot's brief, and nothing else of it is taken; the backend,
   *  the model, the effort, the folder, the computer and the tools are the bot's alone. */
  definition?: (name: string) => AgentDefinitionView | undefined;
  /** The bot's own model now: MOSS's own agents (`moss`, `moss-code`) run on it when the bot names none, rather
   *  than on the user's default, which may be a provider the bot doesn't use. */
  botModel?: () => string | undefined;
  /** What a backend offers to start with, before any session exists (`agent.options`: MOSS's coding agent's model catalog,
   *  an agent plugin's declared list, or what a session of it once reported). Reading it starts nothing. It gives the lines
   *  `worker` takes; without it `Agent` passes the model on as given. */
  modelsOf?: (backend: string) => Promise<AgentBackendOptions | undefined>;
}

/** The most lines a refusal names, and the most AgentModels lists at once (`search` narrows it). */
const LINES_SHOWN = 60;

/**
 * `worker`, the one line naming who runs a bot's task (the owner's word, 2026-12-10): `"<agent>"` for the agent's
 * default model, or `"<agent>/<model>"` where `<model>` is that agent's OWN id for it exactly as AgentModels lists it
 * (MOSS's own agents, `moss` and `moss-code`, take a catalog id: `moss-code/anthropic/claude-opus-5-5`, and its fast mode
 * `moss-code/anthropic/claude-opus-5-5-fast`). Split at the FIRST "/": nothing is inferred from a model's name.
 */
export function splitWorker(worker: string): { agent: string; model?: string } {
  const slash = worker.indexOf("/");
  if (slash < 0) return { agent: worker };
  const model = worker.slice(slash + 1);
  return model.length > 0 ? { agent: worker.slice(0, slash), model } : { agent: worker.slice(0, slash) };
}

function nameText(m: BackendModelOption): string {
  return typeof m.name === "string" ? m.name : m.name.en;
}

/** One model of an agent as an AgentModels line: `<agent>/<id>`, its name where that differs, the faster mode it is
 *  (the catalog row's own `variantOf`, never its name), and its efforts. */
function lineWords(agent: string, m: BackendModelOption): string {
  const name = nameText(m);
  const mode = m.variantOf !== undefined ? ` [${m.variantOf.label} mode of ${agent}/${m.variantOf.model}]` : "";
  return `${agent}/${m.id}${name !== "" && name !== m.id ? ` (${name})` : ""}${mode}${m.efforts.length > 0 ? ` [efforts: ${m.efforts.join(", ")}]` : ""}`;
}

/** An agent's valid lines: `<agent>` (its default) and `<agent>/<id>` for each model its list gives, each once. */
export function workerLines(agent: string, models: readonly BackendModelOption[]): string[] {
  return [...new Set([agent, ...models.map((m) => `${agent}/${m.id}`)])];
}

/** The lines in words, at most `LINES_SHOWN`, the default named. */
function linesWords(agent: string, o: AgentBackendOptions, search?: string): string {
  const want = search?.trim().toLowerCase();
  const seen = new Set<string>();
  const models = o.models.filter((m) => {
    const line = `${agent}/${m.id}`;
    if (seen.has(line)) return false;
    seen.add(line);
    return want === undefined || want === "" || line.toLowerCase().includes(want) || nameText(m).toLowerCase().includes(want);
  });
  const shown = models.slice(0, LINES_SHOWN).map((m) => lineWords(agent, m));
  const more = models.length > LINES_SHOWN ? `\n… and ${models.length - LINES_SHOWN} more (narrow them with search)` : "";
  const def = o.default?.model !== undefined ? ` (now ${o.default.model})` : "";
  return [`${agent} (its default model${def})`, ...shown].join("\n") + more;
}

/** What the Agent tool takes of a plugin's agent definition (glossary.ts `AgentDefinition`). */
export interface AgentDefinitionView {
  pluginId: string;
  id: string;
  name: string;
  prompt: string;
  backend?: string;
  model?: string;
  effort?: string;
}

/** The task an agent started from a definition gets: the definition's instructions, then the bot's brief. The same text
 *  the approval card shows (`bot-check.ts`'s `agentStart`). */
export function agentTaskText(def: Pick<AgentDefinitionView, "prompt">, brief: string): string {
  return `${def.prompt === "" ? "" : `${def.prompt}\n\n---\n\n`}${brief}`;
}

export function agentToolDefs(manager: AgentManager, caller: AgentToolCaller, opts: AgentToolOptions = {}): CoreToolDef[] {
  const backends = opts.backends?.() ?? [];
  // MOSS's own agents (`moss`, `moss-code`) run on the model catalog: their lines are its models, as moss-code lists them.
  const listFor = (agent: string): string => (RESERVED_BACKEND_IDS.has(agent) ? "moss-code" : agent);
  return [
    {
      name: "Agent",
      description: [
        "Start a background coding agent (Claude Code, Codex, Cursor, Antigravity, MOSS's own …) on a task, in a folder of",
        "the folder tree. It returns at once with the agent's session id; the agent works in the background, can message",
        "you with SendMessage while it works, and when it finishes you get a task notification with its final report",
        "and the path to its full transcript. Use ListAgents to see it and TaskStop to stop it; a message you send it",
        "with SendMessage becomes its next prompt. Write the prompt as a complete brief: the agent sees nothing of this",
        "conversation. `worker` names the agent and its model in one line: \"<agent>\" for its default model, or",
        "\"<agent>/<model>\" copied EXACTLY from a line AgentModels lists (it starts nothing). A model's faster modes, where",
        "its provider offers them, are lines of their own (\"moss-code/anthropic/claude-opus-5-5-fast\"). A line AgentModels",
        "doesn't list is refused with the ones it does.",
      ].join(" "),
      inputSchema: {
        type: "object",
        properties: {
          description: { type: "string", description: "A short title for the task, three to six words." },
          prompt: { type: "string", description: "The task, as a complete brief." },
          // Not named `model`: the runtime puts one family's aliases (fable, opus, sonnet, haiku) into the `model` property of any tool
          // named Agent, this one included, so the model would be told those are the only choices.
          worker: { type: "string", description: `Who runs it: "<agent>" for its default model, or "<agent>/<model>" exactly as AgentModels lists it.${backends.length > 0 ? ` Agents here: ${backends.join(", ")}.` : ""}` },
          root: { type: "string", description: "The folder it works in, as a folder-tree path: home/<Environment>/…" },
          effort: { type: "string", description: "The agent's effort level, where its model offers one (AgentModels lists them)." },
          computer: { type: "string", description: "The environment to run in, by name; the one holding the root by default." },
          ...(opts.definition === undefined ? {} : { agent: { type: "string", description: "A plugin's agent definition to start from, by the name Glossary lists (<plugin>:<id>): its instructions go before your brief. It brings words only: the worker, the folder and the rest stay yours to give." } }),
        },
        required: ["prompt", "worker", "root"],
        additionalProperties: false,
      },
      run: async (input) => {
        const named = str(input, "agent");
        const def = named === undefined ? undefined : opts.definition?.(named);
        if (named !== undefined && def === undefined) return fail(new ContractError("not_found", `no agent definition ${named.slice(0, 120)} (Glossary lists them as <plugin>:<id>)`));
        const brief = str(input, "prompt");
        const prompt = def === undefined || brief === undefined ? brief : agentTaskText(def, brief);
        // The fields `worker` replaced are refused plainly, never dropped: a call that names its model there would start the
        // agent on its default without a word.
        const old = (["backend", "model_id", "model"] as const).filter((k) => (input as Record<string, unknown> | undefined)?.[k] !== undefined);
        if (old.length > 0) {
          const agentPart = str(input, "backend") ?? str(input, "worker")?.split("/")[0] ?? "<agent>";
          const modelPart = str(input, "model_id") ?? str(input, "model");
          const example = `${agentPart}${modelPart === undefined ? "" : `/${modelPart}`}`.slice(0, 160);
          return fail(new ContractError("invalid", `Agent takes no ${old.join(" or ")}: name the agent and its model in worker, as one line AgentModels lists (for example worker: "${example}").`));
        }
        const worker = str(input, "worker");
        const root = str(input, "root");
        if (!prompt || !worker || !root) return fail(new ContractError("invalid", "Agent needs a prompt, a worker (\"<agent>\" or \"<agent>/<model>\") and a root folder"));
        const { agent: backend, model: asked } = splitWorker(worker);
        if (asked === undefined && worker !== backend) return fail(new ContractError("invalid", `"${worker.slice(0, 120)}" names no model after the "/"; use "${backend.slice(0, 64)}" alone for its default`));
        if (backends.length > 0 && !backends.includes(backend)) return fail(new ContractError("invalid", `no agent ${backend.slice(0, 64)} here (${backends.join(", ")}); AgentModels lists each one's lines`));
        try {
          let model = asked;
          if (model !== undefined && opts.modelsOf !== undefined) {
            // The agent's own list (MOSS's own agents: the model catalog): the line must be one it lists, exactly.
            const offered = await opts.modelsOf(listFor(backend)).catch(() => undefined);
            const known = offered !== undefined && offered.known && offered.models.length > 0;
            if (!known) return fail(new ContractError("invalid", `${backend}'s models aren't known until it runs, so "${worker.slice(0, 120)}" can't be checked; start it with worker "${backend}" for its default model.`));
            if (!workerLines(backend, offered.models).includes(worker)) {
              return fail(new ContractError("invalid", `"${worker.slice(0, 120)}" isn't a line ${backend} offers. Its lines:\n${linesWords(backend, offered)}\nStart it again with one of these, exactly as written (AgentModels with search finds one).`));
            }
          }
          model ??= RESERVED_BACKEND_IDS.has(backend) ? opts.botModel?.() : undefined;
          if (model !== undefined && opts.checkModel !== undefined) {
            const verdict = await opts.checkModel(model);
            if (!verdict.ok) return { text: verdict.reason, isError: true };
          }
          const effort = str(input, "effort");
          const computer = str(input, "computer");
          const title = str(input, "description") ?? def?.name;
          const r = await manager.start({
            caller: { kind: "bot", bot: caller.bot, session: caller.session, origin: caller.origin, ...(caller.level === undefined ? {} : { level: caller.level }) },
            backend, prompt, root, ...(def === undefined ? {} : { definition: { pluginId: def.pluginId, id: def.id } }),
            ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(computer ? { computer } : {}), ...(title ? { title } : {}),
          });
          const from = def === undefined ? "" : ` with ${def.pluginId}'s agent definition ${def.id}`;
          return {
            text: `Started agent ${r.sessionId} (${model === undefined ? backend : `${backend}/${model}`})${from} in ${root}. It runs in the background: you'll get a task notification when it finishes, with its report and its transcript (${r.transcript}). ListAgents shows it; TaskStop stops it.`,
            isError: false,
          };
        } catch (err) {
          return fail(err);
        }
      },
    },
    {
      name: "AgentModels",
      readOnly: true,
      description: "The lines Agent's `worker` takes for one agent: \"<agent>\" (its default model) and \"<agent>/<model>\" for each model it offers, with each model's efforts, and a model's faster modes as lines of their own. Copy a line exactly. It starts no session and calls no model provider, but the first look at an agent may run that agent's own list command as a local child process; an agent whose models aren't known until it runs says so, and then only \"<agent>\" starts it.",
      inputSchema: {
        type: "object",
        properties: {
          agent: backends.length > 0 ? { type: "string", enum: backends, description: "Which agent." } : { type: "string", description: "Which agent (an agent backend's id)." },
          search: { type: "string", description: "Only the lines containing this text (a provider, a model's name); the list is long for MOSS's own agents." },
        },
        required: ["agent"],
        additionalProperties: false,
      },
      run: async (input) => {
        const backend = str(input, "agent") ?? str(input, "backend");
        if (!backend) return fail(new ContractError("invalid", "AgentModels needs an agent"));
        if (backends.length > 0 && !backends.includes(backend)) return fail(new ContractError("invalid", `no agent ${backend.slice(0, 64)} (${backends.join(", ")})`));
        if (opts.modelsOf === undefined) return { text: `The models ${backend} offers aren't known here; start it with worker "${backend}" for its default model.`, isError: false };
        try {
          const o = await opts.modelsOf(listFor(backend));
          if (o === undefined || !o.known || o.models.length === 0) return { text: `${backend}'s models aren't known until it runs; start it with worker "${backend}" for its default model.${o?.default?.model !== undefined ? ` Its default is ${o.default.model}.` : ""}`, isError: false };
          return { text: `${backend}'s lines:\n${linesWords(backend, o, str(input, "search"))}`, isError: false };
        } catch (err) {
          return fail(err);
        }
      },
    },
    {
      name: "TaskStop",
      description: !opts.stopRuntimeTask
        ? "Stop one of your background agents by its session id: it is cancelled, its process ends, and you get its task notification."
        : opts.stopReaches === "approved"
          ? "Stop one of your background agents by its session id (it is cancelled, its process ends, and you get its task notification), or, by its task id, a command the person allowed that MOSS is running for you in the background. It doesn't stop your own background Bash commands or monitors."
          : "Stop one of your background agents by its session id (it is cancelled, its process ends, and you get its task notification), or one of your background commands or monitors by its task id.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: opts.stopRuntimeTask ? "The agent's session id, or the background task's id." : "The agent's session id." },
          ...(opts.stopRuntimeTask ? { task_id: { type: "string", description: "The same as id, as background commands name it." } } : {}),
        },
        ...(opts.stopRuntimeTask ? {} : { required: ["id"] }),
        additionalProperties: false,
      },
      run: async (input) => {
        const id = str(input, "id") ?? (opts.stopRuntimeTask ? str(input, "task_id") : undefined);
        if (!id) return fail(new ContractError("invalid", "TaskStop needs the agent's session id"));
        try {
          await manager.stop(id, { bot: caller.bot });
          return { text: `Stopped ${id}.`, isError: false };
        } catch (err) {
          // Not one of MOSS's agents at all: the runtime's own task (a background command, a monitor), if it has one.
          if (opts.stopRuntimeTask && isContractError(err) && err.code === "not_found") return opts.stopRuntimeTask(id);
          // A computer that is off: "Not delivered: Laptop is off, so … may still be running there", its whole answer.
          if (isNotDeliveredOff(err)) return { text: `${err.message}.`, isError: true };
          return fail(err);
        }
      },
    },
  ];
}
