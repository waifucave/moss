// Everything the engine can know of a bot's `Agent` call before anyone is asked (the owner's word of 2026-12-22: he said yes three
// times and got nothing): the agent, its model, the environment it will run on and its folder there. The approval check asks this
// before it raises the start's card (`start-policy.ts`), so a card is only ever for a start that can work, and the tool asks it
// again as it starts (`tools.ts`). What it answers is the call as it will run: the worker's exact line, the folder as a tree path
// and the environment by name.
import type { AgentBackendOptions, BackendModelOption } from "@waifucave/moss-protocol";
import { ContractError, isContractError } from "../contracts/common";
import { RESERVED_BACKEND_IDS } from "./plugin-backends";
import { providerOfModel } from "../bots/provider-consent";

/** What a bot's start asks of the environment it will run on. */
export interface StartLook { backend: string; bot: string; root?: string }
/** Where it will run: the environment, the folder there, and `own` when that folder is the bot's own work folder. */
export interface StartPlace { computer: string; root: string; own?: true }

export interface StartCheckOptions {
  bot: string;
  /** `AgentManager.lookAtStart`. Without it (a test's) nothing of the environment or the folder is checked here. */
  look?: (q: StartLook & { computer?: string }) => Promise<StartPlace>;
  /** What an agent offers on an environment (`agent.options`), before any session exists. */
  modelsOf?: (backend: string, computer?: string) => Promise<AgentBackendOptions | undefined>;
  /** The bot's own model now, which MOSS's own agents run on when the bot names none. */
  botModel?: () => string | undefined;
}

/** `runs`: the model it will run on, where that is known (the one named, or for MOSS's own agents the bot's), with the row of the
 *  agent's list it is and `taken` when that row was chosen among several of the same model; `key`: the provider whose stored key
 *  it will use (`storedKeyOf`). */
export interface CheckedStart extends StartPlace { backend: string; model?: string; worker: string; runs?: { model: string; row?: BackendModelOption; taken?: true }; key?: string }

/** The provider whose key MOSS holds for the person that a start of `backend` on `model` will use, or none. Only MOSS's own agents
 *  are ever given one (the provider fill: `moss-code/backend.ts`, `turn-loop/subagent-backend.ts`). Every other agent is a program of
 *  its own on its own sign-in: its launch gets the daemon's environment through an allow-list and its plugin's settings
 *  (`AcpAgentBackend`), and nothing MOSS holds. `tests/stored-key.test.ts` holds each kind to that. */
export function storedKeyOf(backend: string, model: string | undefined): string | undefined {
  return model !== undefined && RESERVED_BACKEND_IDS.has(backend) ? providerOfModel(model) : undefined;
}

/** `worker`: `"<agent>"` for the agent's default model, or `"<agent>/<model>"`. Split at the first "/": the rest is the agent's own id for the model. */
export function splitWorker(worker: string): { agent: string; model?: string } {
  const slash = worker.indexOf("/");
  if (slash < 0) return { agent: worker };
  const model = worker.slice(slash + 1);
  return model.length > 0 ? { agent: worker.slice(0, slash), model } : { agent: worker.slice(0, slash) };
}

/** MOSS's own agents (`moss`, `moss-code`) run on the model catalog: their lines are its models, as moss-code lists them. */
export const listedAs = (agent: string): string => (RESERVED_BACKEND_IDS.has(agent) ? "moss-code" : agent);

export function modelName(m: BackendModelOption): string {
  return typeof m.name === "string" ? m.name : m.name.en;
}

const plain = (s: string): string => s.toLowerCase().replace(/[\s._-]+/g, " ").trim();

/** The models a person's or a bot's word for one means: the one with that id, else those of that name, else those whose id or name
 *  contains it ("ember": `nova-ember-2`), else those whose id has its parts in order ("acme/ember": `acme/nova-ember-2`).
 *  A model's faster mode is meant only by its own words, never beside the model itself. */
export function modelsMeant(asked: string, models: readonly BackendModelOption[]): BackendModelOption[] {
  const exact = models.find((m) => m.id === asked);
  if (exact !== undefined) return [exact];
  const want = plain(asked);
  if (want === "") return [];
  const parts = asked.split("/").map(plain).filter((p) => p !== "");
  const inOrder = (id: string): boolean => {
    let at = 0;
    for (const seg of id.split("/").map(plain)) if (at < parts.length && seg.includes(parts[at]!)) at++;
    return at === parts.length;
  };
  for (const fits of [
    (m: BackendModelOption) => plain(m.id) === want || plain(modelName(m)) === want,
    (m: BackendModelOption) => plain(m.id).includes(want) || plain(modelName(m)).includes(want),
    (m: BackendModelOption) => inOrder(m.id),
  ]) {
    const hits = models.filter(fits);
    if (hits.length > 0) return hits.filter((m) => !hits.some((o) => o !== m && o.id === m.variantOf?.model));
  }
  return [];
}

/** Of several rows a word fits, the one to take: when they are one model at several providers (the same last part of the id, word for
 *  word), the one at the provider the agent is itself set up with (its own default model's). Undefined: the person is to say. */
export function sameModelAtOwnProvider(meant: readonly BackendModelOption[], ownModel: string | undefined): BackendModelOption | undefined {
  const parts = (id: string): { provider: string; model: string } => ({ provider: id.slice(0, Math.max(0, id.indexOf("/"))), model: plain(id.slice(id.lastIndexOf("/") + 1)) });
  if (ownModel === undefined || meant.length < 2 || meant.some((m) => parts(m.id).provider === "" || parts(m.id).model !== parts(meant[0]!.id).model)) return undefined;
  const own = meant.filter((m) => parts(m.id).provider === parts(ownModel).provider);
  return own.length === 1 ? own[0] : undefined;
}

/** How many lines a refusal names. */
const LINES_IN_REFUSAL = 12;
function lines(agent: string, models: readonly BackendModelOption[]): string {
  const shown = models.slice(0, LINES_IN_REFUSAL).map((m) => `${agent}/${m.id}`).join(", ");
  return models.length > LINES_IN_REFUSAL ? `${shown} and ${models.length - LINES_IN_REFUSAL} more` : shown;
}

/** Why a call can't be read as a start at all, or undefined: the fields `worker` replaced are refused plainly, never dropped (a call that
 *  names its model there would start the agent on its default without a word), and a start has a task and a worker. */
export function callRefusal(input: Record<string, unknown>): string | undefined {
  const str = (k: string) => (typeof input[k] === "string" && input[k] !== "" ? (input[k] as string) : undefined);
  const old = (["backend", "model_id", "model"] as const).filter((k) => input[k] !== undefined);
  if (old.length > 0) {
    const model = str("model_id") ?? str("model");
    const example = `${str("backend") ?? str("worker")?.split("/")[0] ?? "<agent>"}${model === undefined ? "" : `/${model}`}`.slice(0, 160);
    return `Agent takes no ${old.join(" or ")}: name the agent and its model in worker, as one line AgentModels lists (for example worker: "${example}")`;
  }
  return str("prompt") === undefined || str("worker") === undefined ? "Agent needs a prompt and a worker (\"<agent>\" or \"<agent>/<model>\")" : undefined;
}

/** The call as it will run, or a `ContractError` that says in one line what to do instead. Starts nothing and asks nobody. */
export async function checkAgentStart(q: { worker: string; root?: string; computer?: string; effort?: string }, o: StartCheckOptions): Promise<CheckedStart> {
  const { agent: backend, model: asked } = splitWorker(q.worker);
  if (asked === undefined && q.worker !== backend) throw new ContractError("invalid", `"${q.worker.slice(0, 120)}" names no model after the "/"; use "${backend.slice(0, 64)}" alone for its default`);
  let place: StartPlace;
  if (o.look !== undefined) {
    place = await o.look({ backend, bot: o.bot, ...(q.root === undefined ? {} : { root: q.root }), ...(q.computer === undefined ? {} : { computer: q.computer }) })
      .catch((err: unknown) => { throw isContractError(err, "computer_offline") || isContractError(err, "offline") || isContractError(err, "timeout") ? new ContractError("computer_offline", `${q.computer ?? "that environment"} is off or can't be reached; start the agent on another environment, or ask the person to turn it on`)
        : isContractError(err, "not_found") && err.message.startsWith("no environment ") ? new ContractError("not_found", `${err.message}; name one of the person's environments, or leave environment_id out`) : err; });
  } else place = { computer: q.computer ?? "", root: q.root ?? "" };
  const there = place.computer === "" ? undefined : place.computer;
  let model = asked;
  // MOSS's own agents run on the bot's model when it names none; what another agent's default is, is that agent's to know.
  const given = asked ?? (RESERVED_BACKEND_IDS.has(backend) ? o.botModel?.() : undefined);
  const offered = given === undefined || o.modelsOf === undefined ? undefined : await o.modelsOf(listedAs(backend), there).catch(() => undefined);
  let row: BackendModelOption | undefined = asked === undefined ? offered?.models.find((m) => m.id === given) : undefined;
  let taken = false;
  if (asked !== undefined) {
    // A list that can't be had refuses nothing: the model the person named is tried, and the agent says whether it has it.
    if (offered !== undefined && offered.known && offered.models.length > 0) {
      const meant = modelsMeant(asked, offered.models);
      if (meant.length === 0) throw new ContractError("invalid", `${backend} has no model "${asked.slice(0, 120)}"; use one AgentModels lists for it${offered.models.length <= LINES_IN_REFUSAL ? ` (${lines(backend, offered.models)})` : ""}, or "${backend}" alone for its default`);
      const own = sameModelAtOwnProvider(meant, offered.default?.model);
      taken = own !== undefined;
      if (meant.length > 1 && own === undefined) throw new ContractError("invalid", `"${asked.slice(0, 120)}" fits ${meant.length} of ${backend}'s models; use one of these lines, or ask the person which they mean: ${lines(backend, meant)}`);
      row = own ?? meant[0]!;
      model = row.id;
      if (q.effort !== undefined && row.efforts.length > 0 && !row.efforts.includes(q.effort)) throw new ContractError("invalid", `${backend}/${row.id} has no effort "${q.effort.slice(0, 40)}"; use one of ${row.efforts.join(", ")}, or leave effort out`);
    }
  }
  const runs = model ?? given;
  const key = storedKeyOf(backend, runs);
  return {
    ...place, backend, ...(model === undefined ? {} : { model }), worker: model === undefined ? backend : `${backend}/${model}`,
    ...(runs === undefined ? {} : { runs: { model: runs, ...(row === undefined ? {} : { row }), ...(taken ? { taken: true as const } : {}) } }), ...(key === undefined ? {} : { key }),
  };
}
