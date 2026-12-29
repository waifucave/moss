// The bot's agent tools (spec §9.3 "How a delegation runs"): `Agent` and `TaskStop`, in a neutral shape: a name, a
// description that stands on its own, a JSON Schema and a `run`. The embedded runtime registers them as core tools
// (lane A, with lane D for the bot's session). `SendMessage` and `ListAgents` are the bot's own tools (lane D's
// bots/tools.ts, the controller's ruling: one `ListAgents`): `SendMessage` reaches an agent through the
// session host, as it reaches any session, and `ListAgents` lists the agents from `AgentManager.sessionHooks().agents`.
import { PICTURE_LINE } from "./task-pictures";
import type { HeldTools } from "./held-tools";
import { callRefusal, checkAgentStart, listedAs, modelName, modelsMeant, splitWorker, storedKeyOf, type CheckedStart } from "./start-check";
import { ContractError, isContractError } from "../contracts/common";
import type { AgentBackendOptions, BackendModelOption, Level, TurnOrigin } from "@waifucave/moss-protocol";
import type { AgentManager } from "./manager";
import { isNotDeliveredOff } from "../links/outbox";
import { environmentOf, PLAIN_ENVIRONMENTS, type EnvironmentNames } from "../tree/environment-names";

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
  environments?: EnvironmentNames;
  backends?: () => string[];
  /** The runtime's own `TaskStop`, which this one hides (A-M3's `shadowBuiltins`): a task id that names none of the
   *  bot's agents is passed on to it, so the bot's background commands and monitors still stop. */
  stopRuntimeTask?: (taskId: string) => Promise<{ text: string; isError: boolean }>;
  /** What `stopRuntimeTask` reaches, for TaskStop's description: `background`, the bot's background commands and monitors
   *  too (Windows, where the core runs them); `approved`, only a command the person allowed that MOSS runs in the
   *  background (macOS and Linux, where the runtime's own background commands are not stopped through it). */
  stopReaches?: "background" | "approved";
  /** Whether the bot may start an agent on `model` (lane D's provider check, #311 S1): a provider the user didn't
   *  choose or allow for the bot asks the user first, and a no refuses the call. Asked only of a start that uses a key MOSS
   *  holds (`storedKeyOf`), and not where the start's own card said so (`keyShown`). */
  checkModel?: (model: string) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /** A plugin's agent definition by the name Glossary gives it (`<plugin>:<id>`). It brings its
   *  words, which go before the bot's brief, and the list of tools it is held to, which only narrows; the backend,
   *  the model, the effort, the folder and the computer are the bot's alone. */
  definition?: (name: string) => AgentDefinitionView | undefined;
  /** The bot's own model now: MOSS's own agents (`moss`, `moss-code`) run on it when the bot names none, rather
   *  than on the user's default, which may be a provider the bot doesn't use. */
  botModel?: () => string | undefined;
  /** What a backend offers to start with, before any session exists (`agent.options`: MOSS's coding agent's model catalog,
   *  an agent plugin's declared list, or what a session of it once reported). Reading it starts nothing. It gives the lines
   *  `worker` takes; without it `Agent` passes the model on as given. */
  modelsOf?: (backend: string, computer?: string) => Promise<AgentBackendOptions | undefined>;
  /** How a start that was allowed ended (`AgentStarts.settled`): its agent came up, or it never ran and is given back. */
  settled?: (start: { backend: string; computer: string; text: string; key?: string }, end: { ran: boolean; theirs?: boolean; unopened?: boolean }) => void;
  /** Whether the card the person said yes to for this start already named the model and the key it uses (`AgentStarts.keyShown`). */
  keyShown?: (start: { backend: string; computer: string; text: string; key: string }) => boolean;
  /** Its session is open (`AgentStarts.opened`). */
  opened?: () => void;
}

/** How long `Agent` waits for the agent to come up before it answers: long enough for a wrong model or a missing sign-in to show. */
const COME_UP_MS = 10_000;

/** The most lines a refusal names, and the most AgentModels lists at once (`search` narrows it). */
const LINES_SHOWN = 60;

// `worker` is the one line naming who runs a bot's task (the owner's word, 2026-12-10): `"<agent>"` for the agent's default model,
// or `"<agent>/<model>"` (`splitWorker`, start-check.ts), where `<model>` is the agent's own id for it, or a name only one of its
// models has (MOSS's own agents, `moss` and `moss-code`, take a catalog id: `moss-code/anthropic/claude-opus-5-5`).

/** One model of an agent as an AgentModels line: `<agent>/<id>`, its name where that differs, the faster mode it is
 *  (the catalog row's own `variantOf`, never its name), and its efforts. */
function lineWords(agent: string, m: BackendModelOption): string {
  const name = modelName(m);
  const mode = m.variantOf !== undefined ? ` [${m.variantOf.label} mode of ${agent}/${m.variantOf.model}]` : "";
  return `${agent}/${m.id}${name !== "" && name !== m.id ? ` (${name})` : ""}${mode}${m.efforts.length > 0 ? ` [efforts: ${m.efforts.join(", ")}]` : ""}`;
}

/** The lines in words, at most `LINES_SHOWN`, the default named. */
function linesWords(agent: string, o: AgentBackendOptions, search?: string): string {
  const want = search?.trim().toLowerCase();
  const seen = new Set<string>();
  const listed = o.models.filter((m) => {
    const line = `${agent}/${m.id}`;
    if (seen.has(line)) return false;
    seen.add(line);
    return true;
  });
  const has = listed.filter((m) => want === undefined || want === "" || `${agent}/${m.id}`.toLowerCase().includes(want) || modelName(m).toLowerCase().includes(want));
  const models = has.length > 0 || want === undefined ? has : modelsMeant(want, listed);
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
  /** The tools it is held to (held-tools.ts): only MOSS's own coding agent keeps a session to them. */
  held?: HeldTools;
}

/** The task an agent started from a definition gets: the definition's instructions, then the bot's brief. The same text
 *  the approval card shows (`bot-check.ts`'s `agentStart`). */
export function agentTaskText(def: Pick<AgentDefinitionView, "prompt">, brief: string): string {
  return `${def.prompt === "" ? "" : `${def.prompt}\n\n---\n\n`}${brief}`;
}

export function agentToolDefs(manager: AgentManager, caller: AgentToolCaller, opts: AgentToolOptions = {}): CoreToolDef[] {
  const backends = opts.backends?.() ?? [];
  // A test's manager may have none; then only what the tool itself knows is checked.
  const look = typeof manager.lookAtStart === "function" ? manager.lookAtStart.bind(manager) : undefined;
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
        "\"<agent>/<model>\" from a line AgentModels lists (it starts nothing); a part of a model's name that only one of them",
        "has is enough (\"acme/ember\"). A model's faster modes, where its provider offers them, are lines of their own",
        "(\"moss-code/anthropic/claude-opus-5-5-fast\"). Leave root out unless the task is about a certain folder: the agent",
        "then works in your own work folder. A refusal says what to do instead; nobody was asked for it. How many agents you",
        "may have at once is the person's setting \"Agents at once\": change it only when they ask you to.",
      ].join(" "),
      inputSchema: {
        type: "object",
        properties: {
          description: { type: "string", description: "A short title for the task, three to six words, beginning with what is to be done (Write the packing list)." },
          prompt: { type: "string", description: `The task, as a complete brief. For MOSS’s own agent: ${PICTURE_LINE}` },
          // Not named `model`: the runtime puts one family's aliases (fable, opus, sonnet, haiku) into the `model` property of any tool
          // named Agent, this one included, so the model would be told those are the only choices.
          worker: { type: "string", description: `Who runs it: "<agent>" for its default model, or "<agent>/<model>" as AgentModels lists it, or with a part of the model's name.${backends.length > 0 ? ` Agents here: ${backends.join(", ")}.` : ""}` },
          root: { type: "string", description: "The folder it works in: home/<Environment>/ and its path under that environment's home folder (home/Studio/Projects/site, never home/Studio/Users/…). Left out: your own work folder on the environment it runs on." },
          effort: { type: "string", description: "The agent's effort level, where its model offers one (AgentModels lists them)." },
          environment_id: { type: "string", description: "The environment to run on, by its environment_id or name; left out, the one holding the root, or yours without one." },
          ...(opts.definition === undefined ? {} : { agent: { type: "string", description: "A plugin's agent definition to start from, by the name Glossary lists (<plugin>:<id>): its instructions go before your brief. It brings its words, and its list of tools where it has one (then the worker is moss-code, on this environment); the worker, the folder and the rest stay yours to give." } }),
        },
        required: ["prompt", "worker"],
        additionalProperties: false,
      },
      run: async (input) => {
        const named = str(input, "agent");
        const def = named === undefined ? undefined : opts.definition?.(named);
        if (named !== undefined && def === undefined) return fail(new ContractError("not_found", `no agent definition ${named.slice(0, 120)} (Glossary lists them as <plugin>:<id>)`));
        const brief = str(input, "prompt");
        const prompt = def === undefined || brief === undefined ? brief : agentTaskText(def, brief);
        const unreadable = callRefusal((input ?? {}) as Record<string, unknown>);
        const worker = str(input, "worker");
        const root = str(input, "root");
        if (unreadable !== undefined || !prompt || !worker) return fail(new ContractError("invalid", unreadable ?? "Agent needs a prompt and a worker"));
        const { agent: backend } = splitWorker(worker);
        if (backends.length > 0 && !backends.includes(backend)) return fail(new ContractError("invalid", `no agent ${backend.slice(0, 64)} here (${backends.join(", ")}); AgentModels lists each one's lines`));
        let place: CheckedStart | undefined;
        const on = environmentOf((input ?? {}) as Record<string, unknown>);
        // What the approval check knows this start by; its line is exact by now, so its key is known before it is looked at again.
        const wish = () => {
          const runs = place?.runs?.model ?? splitWorker(worker).model ?? opts.botModel?.();
          const key = storedKeyOf(backend, runs) === undefined ? undefined : runs;
          return { backend, computer: place?.computer ?? on ?? "", text: prompt, ...(key === undefined ? {} : { key }) };
        };
        const settle = (end: { ran: boolean; theirs?: boolean; unopened?: boolean }): void => {
          try { opts.settled?.(wish(), end); } catch { /* the count is a convenience */ }
        };
        let r: Awaited<ReturnType<AgentManager["start"]>>;
        let model: string | undefined;
        const title = str(input, "description") ?? def?.name;
        let effort: string | undefined;
        try {
          effort = str(input, "effort");
          const computer = on;
          // What the approval check found before any card, looked at again now that it starts.
          place = await checkAgentStart({ worker, ...(root === undefined ? {} : { root }), ...(computer === undefined ? {} : { computer }), ...(effort === undefined ? {} : { effort }) }, {
            bot: caller.bot, ...(look === undefined ? {} : { look }), ...(opts.modelsOf === undefined ? {} : { modelsOf: opts.modelsOf }), ...(opts.botModel === undefined ? {} : { botModel: opts.botModel }),
          });
          if (place.root === "") throw new ContractError("invalid", "Agent needs a root folder here: name one as home/<Environment>/…");
          model = place.runs?.model;
          const start = wish();
          if (start.key !== undefined && opts.checkModel !== undefined && opts.keyShown?.({ ...start, key: start.key }) !== true) {
            const verdict = await opts.checkModel(start.key);
            if (!verdict.ok) {
              settle({ ran: false, theirs: true, unopened: true });
              return { text: verdict.reason, isError: true };
            }
          }
          r = await manager.start({
            caller: { kind: "bot", bot: caller.bot, session: caller.session, origin: caller.origin, ...(caller.level === undefined ? {} : { level: caller.level }) },
            backend, prompt, root: place.root, ...(def === undefined ? {} : { definition: { pluginId: def.pluginId, id: def.id }, ...(def.held === undefined ? {} : { held: def.held }) }),
            ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(place.computer !== "" ? { computer: place.computer } : {}), ...(title ? { title } : {}),
          });
        } catch (err) {
          settle({ ran: false, unopened: true });
          return fail(err);
        }
        opts.opened?.();
        const from = def === undefined ? "" : ` with ${def.pluginId}'s agent definition ${def.id}`;
        const line = model === undefined ? backend : `${backend}/${model}`;
        const up = r.up?.then((u) => { settle(u.up ? { ran: true } : { ran: false, theirs: u.theirs }); return u; });
        if (up === undefined) settle({ ran: true });
        else {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const u = await Promise.race([up, new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), COME_UP_MS); })]);
          clearTimeout(timer);
          if (u !== undefined && !u.up) return { text: `Not started: ${line} didn't come up: ${u.why.replace(/[\s.]+$/, "")}. ${u.theirs ? "Ask the person before you try again." : `Try it once more with what that says put right (another model${place.model === undefined ? "" : `, or "${backend}" alone for its default`}).`}`, isError: true };
        }
        return {
            // What tells it from the others, and where it is; how it reports is in the description.
            text: [
              `Started agent ${r.sessionId}${from}. Its report comes to you when it finishes.`, ...(title === undefined ? [] : [`title: ${title.replace(/\s+/g, " ").trim().slice(0, 100)}`]),
              `worker: ${line}`, ...(place.computer === "" ? [] : [`environment: ${(opts.environments ?? PLAIN_ENVIRONMENTS).said(place.computer)}`]), `folder: ${place.root}`, "status: running", `transcript: ${r.transcript}`,
            ].join("\n"),
            isError: false,
        };
      },
    },
    {
      name: "AgentModels",
      readOnly: true,
      description: "The lines Agent's `worker` takes for one agent: \"<agent>\" (its default model) and \"<agent>/<model>\" for each model it offers, with each model's efforts, and a model's faster modes as lines of their own. Copy a line exactly. It starts no session and calls no model provider, but the first look at an agent may run that agent's own list command as a local child process; an agent that has no list before it first runs says so, and then a model the person named is tried as they said it.",
      inputSchema: {
        type: "object",
        properties: {
          agent: backends.length > 0 ? { type: "string", enum: backends, description: "Which agent." } : { type: "string", description: "Which agent (an agent backend's id)." },
          environment_id: { type: "string", description: "The environment you mean, by its environment_id or name; yours by default." },
          search: { type: "string", description: "Only the lines containing this text (a provider, a model's name); the list is long for MOSS's own agents." },
        },
        required: ["agent"],
        additionalProperties: false,
      },
      run: async (input) => {
        const backend = str(input, "agent") ?? str(input, "backend");
        if (!backend) return fail(new ContractError("invalid", "AgentModels needs an agent"));
        if (backends.length > 0 && !backends.includes(backend)) return fail(new ContractError("invalid", `no agent ${backend.slice(0, 64)} (${backends.join(", ")})`));
        const at = environmentOf((input ?? {}) as Record<string, unknown>);
        const unknown = `${backend} has no model list before it first runs${at === undefined ? "" : ` on ${at.slice(0, 80)}`}. Start it with worker "${backend}" for its default model, or "${backend}/<model>" when the person named one: it is tried as you write it.`;
        if (opts.modelsOf === undefined) return { text: unknown, isError: false };
        try {
          const o = await opts.modelsOf(listedAs(backend), at);
          if (o === undefined || !o.known || o.models.length === 0) return { text: `${unknown}${o?.default?.model !== undefined ? ` Its default is ${o.default.model}.` : ""}`, isError: false };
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
          ? "Stop one of your background agents, or a task you gave to Fork, by its session id (it is cancelled, its process ends, and you get its task notification), or, by its task id, a command the person allowed that MOSS is running for you in the background. It doesn't stop your own background Bash commands or monitors."
          : "Stop one of your background agents, or a task you gave to Fork, by its session id (it is cancelled, its process ends, and you get its task notification), or one of your background commands or monitors by its task id.",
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
          const { hadEnded } = await manager.stop(id, { bot: caller.bot });
          return { text: hadEnded ? `${id} had already ended, so there was nothing to stop.` : `Stopped ${id}.`, isError: false };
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
