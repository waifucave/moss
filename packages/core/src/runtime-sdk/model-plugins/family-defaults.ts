// Each model family's ONE default: a model (by the catalog's canonical id) and an effort (the owner, 2026-11-20: "default
// pick a default per model family, claude would be opus 5.5 at medium. gpt would be gpt 6.2 sol at medium."; 2026-12-23: new
// chats with Claude start on Opus 5.6 at medium). A provider's
// recommended model is its family's default as that provider serves it (`default-model.ts`); the effort is written with it.
//
// Kept here, beside the code that reads the catalog, because the families are declared in the agent SDK's catalog package
// (`@waifucave/clover-provider-catalog`), which this repo installs and cannot change without a release of it. One line
// per family; Claude and GPT are the owner's, the rest are the lane's picks (each family's balanced tier at medium where
// its rows take an effort), his to change. A family not listed (`o-series`, `other`) recommends nothing.
//
// A WEAK model is never a default (the catalog's hand-set `strength`, the class the file tools' read-before-edit rule
// reads: `weak` is a model that must have read what it edits; the owner's ruling of 2026-11-12 sets it by hand per model).
// A default must be `strong` or `medium` on every vendor row that serves it; `recommended()` also skips a weak row, so a
// row the catalog reclasses later stops being recommended without an edit here. A family whose vendors serve only weak
// models (Gemma, Llama in agent SDK 0.0.86) declares no default: its vendors recommend nothing there and the person picks.
// The 2026-11-24 catalog audit (lane CT) moved: gemini 3.7 Flash -> 3.8 Flash (Google routes 3.7 Flash to 3.8 Flash and
// no longer lists it, https://aistudio.google.com/docs/deprecations); mistral Medium 3.5 -> Large 3 (`mistral-large-2512`:
// Medium 3.5 is deprecated, retiring 2027-03-05, https://docs.mistral.ai/models; its named successor, Large 4, is in no
// published catalog yet); gemma and llama dropped (weak); grok 4.6 -> 4.7.
// With agent SDK 0.0.85 (2026-11-24): gemini -> gemini-4-hydrogen at medium (Google's everyday tier; 3.8 Flash is
// "previous-generation" and its price rises to Hydrogen's on 2027-01-01), then 3.8 Flash (see THE FALLBACKS); mistral -> mistral-large-4 (GA since 2026-10-05; Large 3 deprecated 2026-10-31, retiring
// 2027-04-30, https://docs.mistral.ai/models); hunyuan -> hy4, light hy4-flash (Hy4 Preview goes offline 2026-12-07); muse
// light -> muse-ember-1.0 (see the light table).
//
// THE FALLBACKS (the controller's ruling, 2026-11-24: a person must not lose yesterday's default because the newest row is
// not on their provider yet). A family's entry may name fallbacks (`then`), in order; a provider recommends the FIRST of
// the default and its fallbacks that it serves (not blocked, not deprecated, tools not refused, never weak). The same holds
// for the light table. A test holds every family and provider: one that serves a non-weak model of a family recommends one
// for it, so a catalog refresh cannot silently drop a provider's default.
// Gemini: Hydrogen, then 3.8 Flash. Vertex has no Hydrogen row in agent SDK 0.0.85, though its model-versions page lists
// it (https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/model-versions, read 2026-11-24: released
// "November 12, 2026", in "Models available for shorter availability periods"). 3.8 Flash is yesterday's default, Vertex
// serves it, and the same page puts it among "Models available for at least 12 months after release": released
// "September 2, 2026", retiring "September 2, 2027 or later", so not before spring. Argon is the other strong model Vertex
// serves, but it is the Pro tier: $4 / $20 per million tokens on Google's own API against 3.8 Flash's $0.75 / $3.75 (the
// catalog's google rows; every vertex row is unpriced), not an everyday default. Agent SDK 0.0.86 carries
// `vertex/gemini-4-hydrogen` (LOW to XHIGH as a named level), so Vertex recommends Hydrogen with no effort, as Google
// does; 3.8 Flash stays the fallback for a provider that doesn't serve Hydrogen.
//
// THE GEMINI 4 EFFORT (2026-11-24, kept on agent SDK 0.0.86). Hydrogen is the default with NO effort, so no thinking
// control is sent and the model thinks at its own default (high). Vertex's card,
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-hydrogen (read 2026-11-24), says setting
// `thinking_budget` on Hydrogen "returns an HTTP 400 error"; Google AI Studio's https://aistudio.google.com/docs/thinking
// (read 2026-11-24) documents only `thinking_level` for Gemini 4. Since 0.0.86 the Google adapter sends each row's
// declared form, a named `thinkingLevel` for Gemini 4 and the covered Gemini 3.x rows, never a budget there; but no real
// call has confirmed the level form yet, so the default keeps the form that cannot fail. It goes back to
// `effort: "medium"` once the owner's one real Gemini turn at an effort works. A person who PICKS an effort for Hydrogen
// gets the named level (the picker offers low/medium/high/xhigh).
//
// THE EFFORT STATES WHAT IS SENT (2026-11-24): `recommended()` drops a declared effort the row does not list, so a
// declaration the rows cannot take was a promise nobody got. Where every vendor row's vocabulary is low/high/max
// (DeepSeek V4 Pro, Kimi K3.1 Pro, GLM-5.3) the default is `high`: the nearest level to the medium every other family
// declares (low is the light jobs' effort). Before, nothing was written and the row's own default ran: high on DeepSeek
// and the Kimi Code plans, MAX on Moonshot's own API and on GLM, so those two now run one step lighter by default. Where
// the vendors' rows take no effort at all (Mistral Large 3, MiniMax M3, Command A, MiMo V2.6 Pro, Nova Pro, Nemotron 3
// Super, ERNIE 5.1) the default names none. Qwen 3.7 Plus, Hy4 Preview and Muse Spark keep medium: some of their vendors'
// rows take it, the rest take no effort.
export interface FamilyDefault {
  /** The catalog's canonical model id (`row.canonicalModelId`). */
  model: string;
  /** The effort written with it; dropped for a row whose effort list doesn't hold it. */
  effort?: string;
  /** Fallbacks, in order, for a provider that doesn't serve `model` (THE FALLBACKS above). */
  then?: readonly FamilyChoice[];
}

/** One entry of a family's ordered list: a model and its effort. */
export type FamilyChoice = Omit<FamilyDefault, "then">;

/** A family's ordered list: the entry itself, then its fallbacks. Empty for a family with no entry. */
export function choicesOf(entry: FamilyDefault | undefined): FamilyChoice[] {
  if (entry === undefined) return [];
  return [{ model: entry.model, ...(entry.effort !== undefined ? { effort: entry.effort } : {}) }, ...(entry.then ?? [])];
}

/** A cloud that serves one maker's models alone recommends that maker's, as the maker does, though it isn't the maker: Claude on Google Cloud. Its single
 *  regions run only the older models, so there the same tier's older one stands in (`then`), and the older light one (`light`). */
export const FAMILY_CLOUDS: Readonly<Record<string, { family: string; then: readonly FamilyChoice[]; light: readonly FamilyChoice[] }>> = {
  "vertex-anthropic": { family: "claude", then: [{ model: "claude-opus-4.6", effort: "medium" }], light: [{ model: "claude-haiku-4.5" }] },
};

/** A family's ordered list on one provider: its default or its light model with the fallbacks, and what a cloud adds. */
export function choicesOn(providerId: string, familyId: string, which: "default" | "light"): FamilyChoice[] {
  const cloud = FAMILY_CLOUDS[providerId], own = choicesOf((which === "default" ? FAMILY_DEFAULTS : FAMILY_LIGHT_MODELS)[familyId]);
  return own.length === 0 || cloud?.family !== familyId ? own : [...own, ...(which === "default" ? cloud.then : cloud.light)];
}

/** Whether a provider recommends a family's models: one of its makers, or a cloud that serves it alone. */
export const recommendsFamily = (family: { id: string; vendorProviders?: readonly string[] }, providerId: string): boolean =>
  (family.vendorProviders ?? []).includes(providerId) || FAMILY_CLOUDS[providerId]?.family === family.id;

/** A family default that took another's place by the owner's word: a home whose default is exactly the old one, as the engine wrote it (2026-11-20 on),
 *  is moved to the new one ONCE (`default-model.ts`, exception iv). The person's later choice of the old one stands. */
export const MOVED_DEFAULTS: Readonly<Record<string, { from: FamilyChoice; to: string }>> = {
  claude: { from: { model: "claude-opus-5.5", effort: "medium" }, to: "claude-opus-5.6" },
};

/** Providers whose own model is the default for somebody who chose that provider and has NOTHING else, whatever its strength (the owner, 2026-12-24, for MOSS
 *  Cloud: free, and without this its one, weak, model would leave a person who took it without a default). Beside any other provider it recommends nothing. */
export const ALONE_DEFAULTS: Readonly<Record<string, FamilyChoice>> = {
  "moss-cloud": { model: "moss-cloud/claude-haiku-5-5", effort: "high" },
};

export const FAMILY_DEFAULTS: Readonly<Record<string, FamilyDefault>> = {
  // The owner's: Opus 5.6 since 2026-12-23. Opus 5.5 answers where a provider doesn't serve it, and for an organisation that allows no data
  // retention, which 5.6 needs (`model-retention.ts`).
  claude: { model: "claude-opus-5.6", effort: "medium", then: [{ model: "claude-opus-5.5", effort: "medium" }] },
  gpt: { model: "gpt-6.2-sol", effort: "medium" }, // the owner's
  // NO EFFORT on Hydrogen (the controller's ruling, 2026-11-24): see THE GEMINI 4 EFFORT above. 3.8 Flash, where Hydrogen
  // isn't served, keeps medium: sent as the level MEDIUM since agent SDK 0.0.86.
  gemini: { model: "gemini-4-hydrogen", then: [{ model: "gemini-3.8-flash", effort: "medium" }] },
  grok: { model: "grok-4.7", effort: "medium" }, // xAI's current model (https://docs.x.ai/docs/release-notes.md, September 2026), same price as 4.6
  deepseek: { model: "deepseek-v4-pro", effort: "high" }, // rows take low, high, max: no medium
  kimi: { model: "kimi-k3.1-pro", effort: "high" }, // rows take low, high, max: no medium
  qwen: { model: "qwen3.7-plus", effort: "medium" },
  mistral: { model: "mistral-large-4" }, // its row takes no effort (agent SDK 0.0.85)
  glm: { model: "glm-5.3", effort: "high" }, // rows take low, high, max: no medium
  minimax: { model: "minimax-m3" }, // its vendors' rows take no effort
  command: { model: "command-a-03-2025" }, // its vendors' rows take no effort
  mimo: { model: "mimo-v2.6-pro" }, // its vendors' rows take no effort
  nova: { model: "amazon.nova-pro" }, // its row takes no effort
  nemotron: { model: "nemotron-3.5-super-vl-120b-a12b" }, // NVIDIA retired Nemotron 3 Super (agent SDK 0.0.126): its next generation, the same tier; its vendors' rows take no effort
  ernie: { model: "ernie-5.1" }, // its vendors' rows take no effort
  hunyuan: { model: "hy4", effort: "medium" }, // Hy4 Preview goes offline 2026-12-07 (agent SDK 0.0.85)
  muse: { model: "muse-spark-1.3", effort: "medium" },
  "gpt-oss": { model: "gpt-oss-120b", effort: "medium" },
};

// Each model family's LIGHT model, beside its default and in the same shape (the owner, 2026-11-21: "a light model per
// family"): the cheap, fast tier MOSS's own background jobs (conversation titles, memory tidying) run on, so a title is
// not written by the person's strongest model. The same rule for every family, so a provider plugin's family gets one by
// declaring it here, and no code names a plugin. The lane's picks, his to change:
//   * a family whose catalog names a smaller tier takes it (Claude: Haiku 5.5, which the catalog carries beside its
//     slot list; GPT: the `luna` slot; Gemini `lite`; DeepSeek `flash`; GLM and MiMo `flash`; Mistral `small`; Qwen `small`;
//     Nova `micro`; gpt-oss `20b`);
//   * a family with no cheaper tier (one model, or tiers that differ in speed or purpose, not size) has its default as
//     its light model; the effort is what makes the job light there;
//   * a family with no default (its vendors serve only weak models: Gemma, Llama) still names a light model, so a person who picks one of
//     its models has its jobs run on it.
// A light model may be weak (the `strength` mark is about how a model edits files, not about judging a command): it is a
// deliberate choice, never a default.
// THE LIGHT MODEL IS ALSO THE COMMAND SAFETY REVIEWER (and the plugin Review), so it is "the smallest model that can still
// judge a shell command sensibly", not the vendor's tiniest. The reviewer (`agent/reviewer.ts`) sends a short instruction
// and the command and asks for a plain JSON reply ({"verdict","reason"}): no structured-output mode, no forced tool, no
// effort; any context of 128K or more fits it many times over.
// The 2026-11-24 audit (lane CT) moved, each a current tier that judges a command as well as the one it replaces:
// GLM 4.7 Flash -> GLM-5.3 Flash (newer generation, served by all four GLM vendors; 4.7 Flash is missing on
// zhipu-anthropic); Qwen 3.6 27B -> Qwen 3.8 Flash (Qwen's current Flash, 1M context; on 7 of the 11 Qwen vendors, 3.6
// 27B on 5; the four Coding Plan providers carry neither); MiniMax M3 -> MiniMax M3.1 Flash (MiniMax's current small
// tier, 1M context, on all six vendors); Llama 4 Scout -> Llama 3.3 70B (served by both Llama vendors; Scout is not on
// Together). Kept: Nemotron Super (3.5 since NVIDIA retired 3, 2026-12-23), not Nemotron 3.5 Lightning 30B-A3B (3B active
// parameters does not clearly qualify to judge a command).
// The effort is the one a job that has none of its own asks for (titles; the dreamer and the cleaner keep theirs) when the
// person set none for it; a row that doesn't list it drops it.
// A family not listed (`o-series`, `other`) has no light model.
export const FAMILY_LIGHT_MODELS: Readonly<Record<string, FamilyDefault>> = {
  claude: { model: "claude-haiku-5.5", effort: "low" },
  gpt: { model: "gpt-6-luna", effort: "low" },
  gemini: { model: "gemini-3.1-flash-lite", effort: "low" },
  deepseek: { model: "deepseek-flash", effort: "low" },
  glm: { model: "glm-5.3-flash", effort: "low" },
  mimo: { model: "mimo-v2.6-flash", effort: "low" },
  mistral: { model: "mistral-small-latest", effort: "low" },
  qwen: { model: "qwen3.8-flash", effort: "low" },
  nova: { model: "amazon.nova-micro", effort: "low" },
  "gpt-oss": { model: "gpt-oss-20b", effort: "low" },
  minimax: { model: "minimax-m3.1-flash", effort: "low" },
  // One tier, or tiers that differ in speed or purpose rather than size: the default is the light model.
  grok: { model: "grok-4.7", effort: "low" },
  kimi: { model: "kimi-k3.1-pro", effort: "low" },
  command: { model: "command-a-03-2025", effort: "low" },
  ernie: { model: "ernie-5.1", effort: "low" },
  hunyuan: { model: "hy4-flash", effort: "low" },
  // Meta's "efficient execution model" (agent SDK 0.0.85). The catalog rates it WEAK; it is Muse's light model, and so the
  // command safety reviewer on Meta runs on it, by the owner's decision (2026-11-21: each family's light model does the
  // titles and the command safety check; 2026-11-24: "a weak model per every family").
  muse: { model: "muse-ember-1.0", effort: "low" },
  nemotron: { model: "nemotron-3.5-super-vl-120b-a12b", effort: "low" },
  // Its vendors serve only weak models, so no default; the light model is the family's own (a person who picks one gets its jobs on it).
  gemma: { model: "gemma-4-31b-it", effort: "low" },
  llama: { model: "llama-3.3-70b-instruct-turbo", effort: "low" },
};
