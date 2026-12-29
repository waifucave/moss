import type { ResultFrame } from "./conversation";
import { LOCAL_PROVIDER_ID } from "@waifucave/clover-provider-runtime";
import { accountProviders } from "../runtime-sdk/account-use";
import { activeCatalog } from "../runtime-sdk/model-plugins/catalog-source";
import { classifyResult, historyDetail, isDataSharingRefusal, NOT_OPENED_AGAIN, NOT_STARTED, readableFailureText, requestFailure, runtimeFailureClass, sanitizeDetail, vendorFrameMessage, type AgentErrorCode } from "./errors";

/**
 * What the person reads when a turn failed: one sentence on what happened with what they can do, in MOSS, MOSS Code, the phones and the
 * terminal alike, and after it the provider's own message where it sent a sentence ("Anthropic said: …"). Never a body as it came, a
 * status or an error's name: those stay in `agent_error.detail`, which models, the engine's own readers and the log keep reading.
 *
 * What happened is read from what the runtime names (`provider request failed (<class>)`, the HTTP status, the terminal reason), which
 * `errors.ts` has made a code of. The runtime's class is asked first where it says more than the code: an account without credit comes as
 * a 400, and a provider that went silent has the code of one that can't be reached.
 */
type Kind = AgentErrorCode | "silent" | "plan_used_up" | "not_sent" | "no_key" | "data_sharing" | "local_memory" | "local_start" | "local_stopped" | "local_moved" | "local_long";

export interface Provider { name: string; /** A server on the person's own environment (Ollama, LM Studio). */ local: boolean }

/** The provider as people know it; undefined for one the catalog doesn't have. */
export function providerNamed(id: string | undefined): Provider | undefined {
  if (id === undefined || id === "") return undefined;
  try {
    const p = activeCatalog().providers.find((x) => x.id === id);
    return p === undefined ? undefined : { name: p.displayName, local: (p.authKinds ?? []).includes("local-none") };
  } catch {
    return undefined;
  }
}

/** The provider the runtime's own first frame names (`winter_provider.providerId`). */
export function providerOfInit(init: Record<string, unknown>): string | undefined {
  const p = init.winter_provider;
  const id = typeof p === "object" && p !== null ? (p as { providerId?: unknown }).providerId : undefined;
  return typeof id === "string" && id !== "" ? id : undefined;
}

/** The provider in a model's key (`anthropic/claude-…`); undefined for a bare name. */
export function providerOfModel(model: string): string | undefined {
  const at = model.indexOf("/");
  return at > 0 ? model.slice(0, at) : undefined;
}

/** An agent whose program ended, or whose link broke, in the middle of its work. */
export const AGENT_GONE = "The agent stopped unexpectedly. Try again.";

/** The model or the effort a session is set to isn't taken: only another choice helps. */
export const CHOOSE_ANOTHER = "MOSS couldn't send this to the model as it is set. Choose another model or effort.";

const SENTENCE: Readonly<Record<Kind, (p: Provider) => string>> = {
  network: (p) => (p.local ? `${p.name} didn't answer. Check that it is running, then try again.` : `${p.name} can't be reached. Check your internet connection, then try again.`),
  silent: (p) => `${p.name} stopped answering. Try again.`,
  rate_limit: (p) => `You have reached ${p.name}'s limit for now. Wait a moment, then try again.`,
  plan_used_up: (p) => `Your plan with ${p.name} is used up for now. Try again later, or choose another model.`,
  server: (p) => `${p.name} is busy or not working right now. Try again in a moment.`,
  auth: (p) => `${p.name} didn't accept your key or sign-in. Check it in Settings, then try again.`,
  no_key: (p) => `MOSS has no working key or sign-in for ${p.name}. Add one in Settings, then try again.`,
  billing: (p) => `Your account with ${p.name} has no credit left or has reached its spending limit. Add credit there, or choose another model.`,
  model_not_found: (p) => `${p.name} couldn't find this model. Choose an available model.`,
  access_denied: (p) => `${p.name} denied access. Check which models your account can use.`,
  context_overflow: () => "This chat is too long for the model. Shorten it to make room.",
  malformed_request: () => "MOSS couldn't send this chat in a format the provider accepts. Nothing was lost. Shortening the chat summarizes earlier messages so you can continue.",
  image_limit: () => "The pictures exceed the model's limit. Send fewer or smaller pictures.",
  request_conflict: (p) => `${p.name} couldn't take this request just now. Try again in a moment.`,
  bad_request: (p) => `${p.name} couldn't accept the request from MOSS. Check the model settings.`,
  not_sent: () => CHOOSE_ANOTHER,
  max_output_tokens: () => "The answer reached the longest this model can write. Ask it to go on.",
  max_turns: () => "It stopped after too many steps. Send a message to go on.",
  max_budget: () => "It reached its spending limit and stopped. Send a message to go on.",
  structured_output_exhausted: () => "The model couldn't produce the required format. Ask for a simpler result.",
  tool_failure: () => "A tool stopped with an error. Check what it finished before continuing.",
  unknown_error: () => "The answer stopped unexpectedly. Check what finished before continuing.",
  refusal: () => "The model declined to answer this. Ask in another way, or choose another model.",
  pause_turn_limit: () => "The model kept pausing, so MOSS stopped it. Send a message to go on.",
  data_retention: () => "This model needs 30-day data retention, which your organisation doesn't allow. Claude Opus 5.5 works without it: choose it as the model.",
  data_sharing: () => "This model needs data sharing with Anthropic, which isn't on for your Google Cloud project. Claude Opus 5.5 works without it: choose it as the model.",
  local_memory: () => "There isn't enough free memory for the local model right now. Close something, then try again.",
  local_start: () => "The local model couldn't start on this environment. Try again, or choose another model.",
  local_stopped: () => "The local model stopped while it was answering. Try again, or choose another model.",
  local_moved: () => "The local model's files were moved or deleted. MOSS is looking for them: try again in a moment.",
  local_long: () => "That was too much for the local model at once. Send less, or choose another model.",
  aborted: () => "The answer was stopped before it was finished.",
  process_death: () => AGENT_GONE,
  protocol_decode: () => AGENT_GONE,
  connection_closed: () => AGENT_GONE,
  store_error: () => "MOSS couldn't read or save this chat. Check available space and folder access.",
  store_lease: () => "This conversation is open in another MOSS on this environment. Close it there, then try again.",
};

/** What the provider itself sent an answer about, so its own message can stand after the sentence. */
const FROM_PROVIDER: ReadonlySet<Kind> = new Set(["rate_limit", "server", "auth", "billing", "model_not_found"]);

const PLAN_USED_UP = /usage limit reached/i;
const NOT_SENT = "provider request failed (capability)";

/** The local model's own engine says why it doesn't answer (the agent SDK's `local-engine/engine.ts`, `local-model/service.ts`): that is no fault of the model or
 *  effort chosen. */
const LOCAL_SAYS: readonly [RegExp, Kind][] = [
  [/enough free memory for the local model/, "local_memory"],
  [/The local model's files were moved or deleted/, "local_moved"],
  [/The local model stopped while it was answering/, "local_stopped"],
  [/The local model (?:couldn't start|took too long to start|was stopped while it was starting)/, "local_start"],
];

/** The runtime's own account of a chat that no longer fits (its reactive compaction didn't run, or failed). */
const TOO_LONG = /^The conversation no longer fits the model's context window/;
export const chatTooLong = (text: string | undefined): boolean => text !== undefined && TOO_LONG.test(text);

/** The code a person's screen acts on. A chat on the local model isn't shortened (`context_overflow` offers that): its next message begins anew by itself. */
export const shownCode = (code: AgentErrorCode, provider: string | undefined): AgentErrorCode => (code === "context_overflow" && provider === LOCAL_PROVIDER_ID ? "bad_request" : code);

function kindOf(code: AgentErrorCode, raw: unknown, provider?: string): Kind {
  const text = typeof raw === "string" ? raw : "";
  if (provider === LOCAL_PROVIDER_ID) {
    if (code === "context_overflow") return "local_long";
    const own = LOCAL_SAYS.find(([says]) => says.test(text));
    if (own !== undefined) return own[1];
  }
  if (code === "data_retention") return isDataSharingRefusal(text) ? "data_sharing" : code;
  if (text.includes(NOT_SENT)) return "not_sent";
  const named = runtimeFailureClass(text);
  if (code === "bad_request" && /credit balance is too low|insufficient[_ ]quota|payment required/i.test(text)) return "billing";
  if (named === "billing" || named === "rate_limit") return named === "rate_limit" && PLAN_USED_UP.test(text) ? "plan_used_up" : named;
  // Nothing was asked: no status, and no word of the provider's.
  if (code === "auth" && named !== undefined && vendorFrameMessage(text) === undefined && !/error frame|HTTP \d{3}/.test(text)) return "no_key";
  if (code === "network" && (named === "timeout" || named === "stall")) return "silent";
  return code === "rate_limit" && PLAN_USED_UP.test(text) ? "plan_used_up" : code;
}

/** The longest the provider's own message stands on a line. */
export const PROVIDER_SAID_MAX = 240;

/** The message in an error body, wherever its dialect keeps it: `{error: {message}}`, `{error: "…"}`, `{message}`, `{detail}`. A body cut
 *  short on the way (the runtime sends 400 characters) no longer parses: its `message` is taken when that came whole. */
function messageIn(body: string): string | undefined {
  const inside = (v: unknown, depth = 0): string | undefined => {
    if (depth > 3 || typeof v !== "object" || v === null) return undefined;
    if (Array.isArray(v)) return inside(v[0], depth + 1);
    const o = v as Record<string, unknown>;
    if (typeof o.error === "string") return o.error;
    const deeper = inside(o.error, depth + 1);
    if (deeper !== undefined) return deeper;
    for (const k of ["message", "Message", "detail"]) if (typeof o[k] === "string") return o[k] as string;
    return inside(o.detail, depth + 1);
  };
  try {
    return inside(JSON.parse(body));
  } catch {
    const m = /"message"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(body)?.[1];
    try { return m === undefined ? undefined : (JSON.parse(m) as string); } catch { return undefined; }
  }
}

/** Words a person can read: a few of them, no markup and nothing of a body. Cut at the end of a sentence. */
function asSentence(raw: string | undefined): string | undefined {
  const text = sanitizeDetail(raw?.replace(/\s+/g, " "));
  if (text === undefined || /[{}<>`]|\b(?:messages|input|contents)(?:\.|\[)\d+|\b(?:tool_use|tool_result|tool_calls?|function_call_output)\b/i.test(text) || text.split(" ").length < 3) return undefined;
  if (text.length <= PROVIDER_SAID_MAX) return /[.!?…]$/.test(text) ? text : `${text}.`;
  const cut = text.slice(0, PROVIDER_SAID_MAX);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > 40 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}

/** The provider's own message in a failure's text, when it is a sentence. */
export function providerSaid(raw: unknown): string | undefined {
  const framed = vendorFrameMessage(raw);
  if (framed !== undefined) return asSentence(framed);
  const text = readableFailureText(raw);
  const body = typeof text === "string" ? /^HTTP \d{3} — ([\s\S]+)$/.exec(text)?.[1]?.trim() : undefined;
  if (body === undefined || body.startsWith("<")) return undefined;
  return asSentence(/^[{[]/.test(body) ? messageIn(body) : body);
}

/** The person's words for a classed failure. `raw` is the text it came with, `provider` the id of who was asked. */
export function failureWords(code: AgentErrorCode, raw?: unknown, provider?: string): string {
  // MOSS's own words for an agent that never began are said as they are.
  if (raw === NOT_STARTED || raw === NOT_OPENED_AGAIN) return raw;
  const kind = kindOf(code, raw, provider);
  const who = providerNamed(provider);
  const said = FROM_PROVIDER.has(kind) ? providerSaid(raw) : undefined;
  // (A free allowance is no plan of the person's. Where the message waits for it, `allowance-wait.ts` says until when instead.)
  const words = kind === "plan_used_up" && provider !== undefined && accountProviders().has(provider)
    ? `${who?.name ?? "This model"} is used up for now. Try again later, or choose another model.`
    : SENTENCE[kind](who ?? { name: "the provider", local: false }).replace(/^the /, "The ");
  return `${words}${said === undefined ? "" : ` ${who?.name ?? "It"} said: ${said}`}`;
}

/** Reopening a chat can bring back the former bad_request sentence, including
 * the provider's raw field names. Convert only that old template, on read. */
export function savedRequestFailure(message: string): { code: AgentErrorCode; message: string; detail?: string } | undefined {
  const old = /^[^\n]{1,100} refused this message\. Try again, or choose another model\.(?: [^\n]{1,100} said: (.*))?$/s.exec(message);
  if (!old) return undefined;
  const code = requestFailure(old[1], 400) ?? "bad_request";
  const detail = code === "malformed_request" ? historyDetail(old[1]) : undefined;
  return { code, message: failureWords(code), ...(detail === undefined ? {} : { detail }) };
}

/** How MOSS's own runtime words a provider's failure: the one text that names its class. */
const RUNTIME_FAILURE = /^provider request failed(?: \([a-z_]+\))?: /;

/**
 * The person's words for a failure an agent hands over as text. MOSS's own runtime names the class in it, which gets its sentence
 * (`provider`: whom it asked). Another maker's agent (Codex, Claude Code, OpenCode …) names none: a sentence stays as it is, and a body in
 * it never reaches the person: its message does, when it is a sentence.
 */
export function agentFailureWords(text: string, provider?: string): string { return agentFailure(text, provider).words; }

/** The same with the failure's code, by which the apps say MOSS's own sentence in the person's language. None for what another maker's agent said itself. */
export function agentFailure(text: string, provider?: string): { words: string; code?: AgentErrorCode } {
  if (RUNTIME_FAILURE.test(text)) {
    const status = /^[^\n]*?: HTTP (\d{3})\b/.exec(text)?.[1];
    const { code } = classifyResult({ type: "result", subtype: "success", terminal_reason: "api_error", api_error_status: status === undefined ? null : Number(status), result: text } as ResultFrame);
    return { words: failureWords(code, text, provider), code: shownCode(code, provider) };
  }
  if (chatTooLong(text)) return { words: failureWords("context_overflow", text, provider), code: shownCode("context_overflow", provider) };
  const at = text.search(/[{[]\s*"|\[\s*\{|<!doctype|<html/i);
  if (at < 0) return { words: text };
  const said = text[at] === "<" ? undefined : asSentence(messageIn(text.slice(at)));
  return { words: said === undefined ? "The agent couldn't go on. Try again." : `The agent couldn't go on. It was told: ${said}` };
}

/** The runtime's failure at the end of what the agent said before it. */
const FAILURE_LAST = /(?:^|\n)(provider request failed(?: \([a-z_]+\))?: [\s\S]+)$/;
/** How a failed run's result begins (`sideThreadResult`). */
const RUN_FAILED = /^The run failed \([a-z-]+\): /;

/**
 * The person's words for a failed report or run that came as text alone, from a MOSS that sends no sentence with it. Undefined where the
 * text isn't a provider's failure as it came: an agent's own words stay as they are. Who was asked isn't in it, so no name is said.
 */
export function reportWords(text: string): string | undefined {
  const run = RUN_FAILED.exec(text)?.[0];
  const own = run === undefined ? text : text.slice(run.length);
  const failure = FAILURE_LAST.exec(own)?.[1];
  // A body alone is only another maker's agent's end where it names an error: an answer may hold one too.
  const words = failure !== undefined ? agentFailureWords(failure) : /"error"\s*:/.test(own) && /[}\]]\s*$/.test(own) ? agentFailureWords(own) : undefined;
  return words === undefined || words === own ? undefined : run === undefined ? words : `The run failed. ${words}`;
}
