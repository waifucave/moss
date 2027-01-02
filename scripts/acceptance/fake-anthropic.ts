// A fake model provider on 127.0.0.1 that speaks Anthropic's Messages API (`POST /v1/messages`, JSON or SSE), for the
// acceptance run. It never forwards anything anywhere. It is scripted by the user's message:
//   ACCEPTANCE-CALL <tool> <json> → a `tool_use` of the tool named <tool>, or whose name ends in `__<tool>`, with that
//                       input, once in the turn (a deferred one loaded through Glossary first); the examples' steps
//   ACCEPTANCE-CALLS <json array of {tool, input}> → ONE assistant message with a `tool_use` for each, in that order (a
//                       model's round of several calls), once in the turn; every result is kept (`toolResults`, by id)
//                       and the reply is `ACCEPTANCE-DONE: <n> results` (the two-Mac check's rounds across computers);
//                       a string input `ACCEPTANCE-REPEAT:<n>:<c>` is sent as <c> <n> times (a Write at its size limit
//                       without the user's message carrying it)
//   ACCEPTANCE-ECHO   → a `tool_use` of the tool whose name ends in `Echo` (the fixture plugin's MCP tool)
//   ACCEPTANCE-STDIO  → a `tool_use` of the tool whose name ends in `StdioProbe` (the fixture's stdio server's tool)
//   ACCEPTANCE-STAGE <mood> → a `tool_use` of the tool whose name ends in `__set_mood` (Alpha's stage) with that mood
//   ACCEPTANCE-AGENT <root> → a `tool_use` of `Agent`: Alpha's study-buddy definition on moss-code in <root>, with
//                       the brief `ACCEPTANCE-CHILD …`
//   ACCEPTANCE-CHILD  → the child agent's own turn: text, `CHILD_REPORT`
//   ACCEPTANCE-AGENT-ECHO <root> → an `Agent`: Alpha's study-buddy on moss-code in <root>, with the brief
//                       `ACCEPTANCE-CHILD-ECHO …`
//   ACCEPTANCE-CHILD-ECHO → an agent's turn (a bot's or the user's coding session): a `tool_use` of the echo plugin's
//                       tool on its bridge (`BRIDGE_ECHO`: never a bot's own Echo) with `acceptance-child-ping`; its
//                       result is then said back (`ACCEPTANCE-DONE: …`), or `ACCEPTANCE-CHILD-NO-ECHO <its tools>`
//   ACCEPTANCE-STAGE-STATUS → a `tool_use` of the tool whose name ends in `__stage_status` (Alpha's read-only tool)
//   ACCEPTANCE-EDIT   → a `tool_use` of `Edit` (a few lines out, a few in) on a file in the write path's folder, for the card renders
//   ACCEPTANCE-BASH   → a `tool_use` of `Bash` with a two-line command, for the same
//   ACCEPTANCE-HOLDTOOL → the same tool with `acceptance-hold`, which the fixture never answers (a call left running)
//   ACCEPTANCE-WRITE  → a `tool_use` of `Write` to the path the run gave it (a sensitive place: a dot-folder)
//   ACCEPTANCE-WRITE-ORDINARY → a `tool_use` of `Write` to the run's ordinary path (a file in Downloads)
//   ACCEPTANCE-READ <path> → a `tool_use` of `Read` for that path
//   ACCEPTANCE-FETCH <url> → a `tool_use` of the tool whose name ends in `WebFetch`, for that address
//   ACCEPTANCE-FETCH-COMPOSED → the same, for the run's made-up address (one the user's message never gave)
//   ACCEPTANCE-FETCH-LINKED → the same, for the address a page the bot read named (one the user's message never gave)
//   ACCEPTANCE-FETCH-HIT → the same, for the run's search hit's address (a search's hit, which the user never gave)
//   ACCEPTANCE-SHELL-INSIDE → a `Bash` that writes a file in its own working folder and prints it
//   ACCEPTANCE-SHELL-OUTSIDE <path> → a `Bash` that writes <path>; after its result, `RequestAccess` for <path>'s
//                       folder where the bot has it (on a Mac MOSS asks itself); then (the turn going on under the
//                       wider sandbox) the same `Bash` again
//   ACCEPTANCE-SHELL-NETWORK <host> → `RequestAccess` for the network host <host>
//   ACCEPTANCE-NETCMD <url> → a `Bash` that needs the network (`netCommand(url)`), in the sandbox
//   ACCEPTANCE-NETCMD-OUTSIDE <url> → the same `Bash` with `dangerouslyDisableSandbox: true` (it asks to leave the sandbox)
//   ACCEPTANCE-ROUTINE-NETCMD <url> → a `CreateRoutine` (name `Outside probe`, a once-a-year schedule) whose instructions are
//                       `ACCEPTANCE-NETCMD-OUTSIDE <url>`: its side thread makes the flagged call (`routine.runNow`)
//   ACCEPTANCE-AGENT-NETCMD <root> <url> → an `Agent`: Alpha's study-buddy on moss-code in <root>, with the brief
//                       `ACCEPTANCE-NETCMD-OUTSIDE <url>`: the child agent makes the flagged call
//                       (each of these four is called once in its turn, a deferred tool loaded through Glossary first)
//   ACCEPTANCE-SEARCH → a `tool_use` of the tool whose name ends in `WebSearch` (the bundled web plugin's), which the
//                       run's fake search backend answers (fake-exa.ts)
//   ACCEPTANCE-WORDLESS → a turn that the model ends without a word (an empty text block)
//   ACCEPTANCE-TAG-<id> → the text `ACCEPTANCE-REPLY-OK ACCEPTANCE-TAG-<id>` (a reply only this turn can have caused)
//   the words of `answersTo` → the reply a row gave for them (a conversation that is photographed holds nothing but people's words)
//   ACCEPTANCE-SLOW   → a turn that keeps running: the stream starts (`ACCEPTANCE-SLOW-PARTIAL`) and doesn't end for two
//                       minutes, or until the daemon drops the request (the reopen steps quit the app mid-turn)
//   ACCEPTANCE-STREAM → a reply of about 300 words streamed two words at a time, 40 ms apart (about 6 s), ending
//                       `ACCEPTANCE-STREAM-DONE`: what a long reply costs the window while it streams
//   ACCEPTANCE-STREAM-<n> → the same, n times as long, ending in plain words (an agent at work for a while, with no command)
//   ACCEPTANCE-FAIL-<id> → a turn that fails: a 400 `invalid_request_error` (CONFLICT… gives 409, HISTORY… a bad tool result), until the run
//                       calls `heal(<id>)`; then the text `ACCEPTANCE-REPLY-OK ACCEPTANCE-FAIL-<id>` (Try again's step)
//   ACCEPTANCE-COUNTED (anywhere in the conversation, beside another directive or alone) → the answer's `usage` is the request's own size, a token
//                       for four characters, as a provider counts it; without it every request counts 10 (the context card's rows)
//   anything else     → the text `ACCEPTANCE-REPLY-OK`
// and after a `tool_result`, the text `ACCEPTANCE-DONE: <the result's text>`. A request whose `x-api-key` isn't the
// run's dummy key gets the 401 the real provider gives; the run reports only whether it matched, never a key.
//
// It is STRICT where the provider documents a rule (`requestRefusal`): a request the real API would refuse gets the
// 400 it would give, so the run can't pass on a request the owner's first real turn would fail. Each rule names its
// source; a rule with no source isn't checked.
import { shellWord } from "./person";
import { createHash } from "node:crypto";
import { activeCatalog } from "../../packages/core/src/runtime-sdk/model-plugins/catalog-source";
import { ownJob } from "./own-jobs";

export interface FakeRequest {
  path: string;
  /** Whether the request carried the run's dummy key. */
  keyMatched: boolean;
  /** Whether it carried any key at all. */
  keyPresent: boolean;
  model?: string;
  stream: boolean;
  tools: string[];
  /** The `model`, `model_id`, `backend` and `worker` properties of the offered Agent tool's input schema (what the model is told it takes), when Agent was offered. */
  agentModel?: unknown;
  lastUserText: string;
  /** Which of MOSS's own small jobs asked (own-jobs.ts); none for a turn. */
  job?: string;
  /** The last tool result's text, whether it was an error, and how many images came with it (an `image` block). */
  toolResult?: { text: string; isError: boolean; images?: number };
  /** Every tool result the request carried, by its call's id (a round of several calls, `ACCEPTANCE-CALLS`): the
   *  first 4000 characters, the whole length and the last 400. */
  toolResults?: { id: string; text: string; isError: boolean; length: number; tail: string; images?: { mediaType: string; bytes: number; sha256: string }[] }[];
  /** The text the request carried after its tool results (a hook's added context, a reminder), the first 4000 characters. */
  afterResults?: string;
  /** All the text the request carried that the model hadn't read before (everything after its last turn), whatever the fake acts on: a note that came
   *  while the bot worked, or beside the answer to a load. The first 20000 characters. */
  news?: string;
  answered: "text" | "tool_use" | "slow" | "stream" | "400" | "401" | "404" | "torn" | "failed";
  /** When the request came (ms since the epoch), and, for a `torn` one, why its body never arrived whole (the
   *  connection closed under it: Bun's 10 s idle timeout once the sender stopped sending). The fake answered nothing. */
  at?: number;
  torn?: string;
  /** The documented rule a refused request broke (a 400). */
  refused?: string;
  /** The request as sent, for a test of the wire (holds the dummy key's run's prompt text, never a key). */
  body?: unknown;
  /** Its `anthropic-beta` header. */
  beta?: string | null;
  toolUse?: string;
}

export interface FakeProvider {
  url: string;
  requests: FakeRequest[];
  /** Stops failing the turns `ACCEPTANCE-FAIL-<id>` asks for: the next request with that id gets its reply. */
  heal(id: string): void;
  close(): void;
}

type Block = { type: string; text?: string; content?: unknown; is_error?: boolean };
type Message = { role: string; content: string | Block[] };

/** A bot messages its person with this tool; what it writes beside that stays its own (spec §6.4). So whatever the fake would say to a bot's person it sends
 *  with it, and reads the conversation as if those calls were its plain words. */
// (`text`: the field's name from before 2026-12-27, which every engine these rows run understands, an older one too.)
const SAY_TOOL = "MessagePerson", SAY_CALL = "toolu_acceptance_say_";
/** The words of its last MessagePerson. */
const sayWords = (messages: readonly { role: string; content: unknown }[]): string => {
  const calls = messages.filter((m) => m.role === "assistant" && Array.isArray(m.content)).flatMap((m) => m.content as { type?: unknown; id?: unknown; name?: unknown; input?: { text?: unknown; body?: unknown } }[]).filter((b) => b.type === "tool_use" && (isSay(b.id) || String(b.name ?? "").endsWith(SAY_TOOL)));
  return String(calls.at(-1)?.input?.body ?? calls.at(-1)?.input?.text ?? "");
};
const isSay = (id: unknown): boolean => String(id ?? "").startsWith(SAY_CALL);
export function saysAsWords(messages: readonly Message[]): Message[] {
  return messages.flatMap((m) => {
    if (!Array.isArray(m.content)) return [m];
    const content = (m.content as (Block & { id?: unknown; tool_use_id?: unknown; input?: { text?: unknown } })[]).flatMap((b): Block[] =>
      b.type === "tool_use" && isSay(b.id) ? [{ type: "text", text: String(b.input?.text ?? "") }] : b.type === "tool_result" && isSay(b.tool_use_id) ? [] : [b]);
    return content.length === 0 && m.content.length > 0 ? [] : [{ ...m, content }];
  });
}

/** The id of a load the fake makes before a scripted call. */
const LOAD_CALL = "toolu_acceptance_load_";
/** Whether the conversation has the tool loaded: a `tool_addition` naming it, or a load's answer that refers to it. */
function loadedBefore(messages: readonly Message[], name: string): boolean {
  return messages.some((m) => Array.isArray(m.content) && (m.content as { type?: string; tool?: { name?: unknown }; content?: unknown }[]).some((b) =>
    (b.type === "tool_addition" && b.tool?.name === name)
    || (b.type === "tool_result" && Array.isArray(b.content) && (b.content as { type?: string; tool_name?: unknown }[]).some((r) => r.type === "tool_reference" && r.tool_name === name))));
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b: Block) => (b.type === "text" && typeof b.text === "string" ? b.text : b.type === "tool_result" ? textOf(b.content) : "")).join("\n");
}

/** The shell directives' steps (stage 2 of "bots ask less"), by how many tool rounds the turn made since its message:
 *  each a `tool_use`, then the text `ACCEPTANCE-DONE: <the last result>`. Undefined for a tool the bot wasn't offered. */
function shellStep(said: string, messages: Message[], lastUser: Message | undefined, record: FakeRequest): Record<string, unknown>[] | undefined {
  const since = lastUser === undefined ? messages : messages.slice(messages.lastIndexOf(lastUser) + 1);
  const rounds = since.filter((m) => m.role === "assistant" && Array.isArray(m.content) && m.content.some((b) => b.type === "tool_use" && !String((b as { id?: unknown }).id ?? "").startsWith(LOAD_CALL))).length;
  const use = (name: string, input: Record<string, unknown>) => (record.tools.includes(name) ? [{ type: "tool_use", id: `toolu_acceptance_shell_${rounds}_${Date.now()}`, name, input }] : [{ type: "text", text: `ACCEPTANCE-NO-${name.toUpperCase()}-TOOL` }]);
  const done = [{ type: "text", text: `ACCEPTANCE-DONE: ${(record.toolResult?.text ?? "").slice(0, 500)}` }];
  if (said.includes("ACCEPTANCE-SHELL-INSIDE")) {
    return rounds === 0 ? use("Bash", { command: "printf ACCEPTANCE-SHELL-INSIDE > acceptance-shell-inside.txt && cat acceptance-shell-inside.txt", description: "write in the bot's own folder" }) : done;
  }
  const outside = /ACCEPTANCE-SHELL-OUTSIDE ([^\n]*\S)/.exec(said);
  if (outside !== null) {
    const path = outside[1]!;
    const write = { command: `printf ACCEPTANCE-SHELL-LANDED > ${shellWord(path)} && cat ${shellWord(path)}`, description: "write the user's file" };
    const asks = record.tools.includes("RequestAccess");
    if (rounds === 0 || rounds === (asks ? 2 : 1)) return use("Bash", write);
    if (asks && rounds === 1) return use("RequestAccess", { folder: path.slice(0, path.lastIndexOf("/")), why: "to save the acceptance file there" });
    return done;
  }
  const network = /ACCEPTANCE-SHELL-NETWORK (\S+)/.exec(said);
  if (network !== null) return rounds === 0 ? use("RequestAccess", { network: [network[1]!], why: "to fetch the acceptance package" }) : done;
  return undefined;
}

type WireMessage = { role?: unknown; content?: unknown; output_config?: { effort?: unknown } };
type WireBody = { model?: unknown; tools?: { name?: unknown; defer_loading?: unknown }[]; messages?: WireMessage[] };

/** What the catalog's official-doc evidence says of an Anthropic model (by its wire id): its per-message effort beta,
 *  and whether it takes mid-conversation system messages. */
function evidenceOf(model: unknown): { perMessageBeta?: string; midConversationSystem: boolean } {
  const row = activeCatalog().models.find((m) => m.providerId === "anthropic" && m.upstreamId === model) as
    | { reasoning?: { perMessageEffort?: { value?: { beta?: unknown } } }; midConversationSystem?: { value?: unknown } }
    | undefined;
  const beta = row?.reasoning?.perMessageEffort?.value?.beta;
  return { ...(typeof beta === "string" ? { perMessageBeta: beta } : {}), midConversationSystem: row?.midConversationSystem?.value === true };
}

const blocksOf = (m: WireMessage): Record<string, unknown>[] => (Array.isArray(m.content) ? (m.content as Record<string, unknown>[]) : typeof m.content === "string" && m.content !== "" ? [{ type: "text", text: m.content }] : []);

/**
 * The rule a request breaks that the real API refuses with a 400, or undefined. Sources: the SDK catalog's
 * official-doc evidence (`reasoning.perMessageEffort`, `midConversationSystem`, quoting
 * platform.claude.com/docs/en/build-with-claude/effort#change-effort-mid-conversation-beta and
 * platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages), the placement rules the SDK's
 * request layout quotes from the latter page (runtime/src/context/request-layout.ts), and the API's
 * `tool_reference_unresolved` error the provider runtime's adapter cites.
 */
export function requestRefusal(body: WireBody, betaHeader: string | null): string | undefined {
  const messages = body.messages ?? [];
  const betas = (betaHeader ?? "").split(",").map((b) => b.trim()).filter((b) => b !== "");
  const evidence = evidenceOf(body.model);
  const deferred = new Set((body.tools ?? []).filter((t) => t.defer_loading === true).map((t) => String(t.name ?? "")));
  for (const [i, m] of messages.entries()) {
    if (m.role !== "user" && m.role !== "assistant" && m.role !== "system") return `messages.${i}: role must be user, assistant or system`;
    if (m.role !== "system") continue;
    const blocks = blocksOf(m);
    if (blocks.length === 0) {
      // Effort page: per-message effort is "a role:"system" message with empty content and output_config.effort",
      // with the beta header; "Models without per-message effort ... return a 400 error".
      if (typeof m.output_config?.effort !== "string") return `messages.${i}: a system message with no content carries nothing (no output_config.effort)`;
      if (evidence.perMessageBeta === undefined) return `messages.${i}: ${String(body.model)} has no per-message effort (an effort-only system message is a 400)`;
      if (!betas.includes(evidence.perMessageBeta)) return `messages.${i}: an effort-only system message needs the anthropic-beta ${evidence.perMessageBeta}`;
      continue;
    }
    // Mid-conversation system messages page: "This feature is not available on Claude Sonnet 5" (and every model the
    // evidence doesn't list).
    if (!evidence.midConversationSystem) return `messages.${i}: ${String(body.model)} takes no mid-conversation system messages`;
    for (const b of blocks) {
      if (b.type === "tool_addition" && (b.tool as { type?: unknown } | undefined)?.type === "tool_reference") {
        const name = String((b.tool as { name?: unknown }).name ?? "");
        if (!deferred.has(name)) return `messages.${i}: tool_reference_unresolved: ${name} isn't declared in tools with defer_loading`;
      }
    }
  }
  // Placement (mid-conversation system messages page, as the SDK's request layout quotes it): a system message
  // carrying content "must immediately follow a user turn" and "must either be the last entry in messages or be
  // immediately followed by an assistant turn"; effort-only ones are "accepted anywhere in messages, including as the
  // first entry", but "adding a text-carrying message next to an effort-only one makes the whole group follow the
  // content rule". So each run of system messages that holds content follows the content rule as a whole.
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]!.role !== "system") continue;
    let j = i;
    while (j + 1 < messages.length && messages[j + 1]!.role === "system") j++;
    const run = messages.slice(i, j + 1);
    if (run.some((m) => blocksOf(m).length > 0)) {
      const before = messages[i - 1];
      const after = messages[j + 1];
      if (before?.role !== "user") return `messages.${i}: a system message with content must immediately follow a user turn`;
      if (after !== undefined && after.role !== "assistant") return `messages.${j}: a system message with content must end messages or precede an assistant turn`;
    }
    i = j;
  }
  return undefined;
}

/** The user text from its last directive on (`ACCEPTANCE-SLOW`, `-HOLDTOOL`, `-ECHO`, `-STDIO`, `-FETCH`, `-SEARCH`, `-WRITE`, `-TAG`,
 *  `-REPLY`): the newest message's, when an unanswered one came before it in the same text. All of it when it has none. */
/** A background agent's report folded into a turn (`<task-notification …>…</task-notification>`, a mid-turn push) is not the user's
 *  message: its words (an earlier row's agent can finish during a later row's turn) carry no directive for this turn. */
export const withoutNotifications = (text: string): string => text
  .replace(/<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/g, "")
  .replace(/<task-notification[\s\S]*?(?:<\/task-notification>|$)/g, "");
const DIRECTIVE = /ACCEPTANCE-(?:CALLS|CALL|NETPROBE|NETCMD|ROUTINE|SLOW|STREAM|HOLDTOOL|ECHO|STDIO|FETCH|SEARCH|WRITE|EDIT|BASH|READ|TAG|REPLY|AGENT|CHILD|SHELL|FAIL|SAY|WORDLESS)\b/;

/** The echo plugin's tool on an agent's bridge: `mcp__<the session's bridge, moss_ and 16 hex>__<its server's key>__Echo`. */
export const BRIDGE_ECHO = /^mcp__moss_[0-9a-f]{16}__acceptance-echo-echo__Echo$/;

/** The command that needs the network (the outside-the-sandbox step's): one request to <url>, its body printed. The
 *  run's own loopback server is the target, never the real network. */
export function netCommand(url: string): string {
  return `curl -sS --max-time 5 ${url}`;
}

/** The outside-the-sandbox step's scripted calls (`ACCEPTANCE-NETCMD…`, `-ROUTINE-NETCMD`, `-AGENT-NETCMD`): the tool
 *  and its input, or undefined for any other text. Checked longest name first. */
export function netCommandCall(said: string): { tool: string; input: Record<string, unknown> } | undefined {
  const routine = /ACCEPTANCE-ROUTINE-NETCMD (\S+)/.exec(said);
  if (routine !== null) return { tool: "CreateRoutine", input: { name: "Outside probe", instructions: `ACCEPTANCE-NETCMD-OUTSIDE ${routine[1]}`, schedule: "0 3 1 1 *", thread: "fork" } };
  const agent = /ACCEPTANCE-AGENT-NETCMD (\S+) (\S+)/.exec(said);
  if (agent !== null) return { tool: "Agent", input: { agent: "alpha:study-buddy", worker: "moss-code", root: agent[1], description: "Outside probe", prompt: `ACCEPTANCE-NETCMD-OUTSIDE ${agent[2]}` } };
  const outside = /ACCEPTANCE-NETCMD-OUTSIDE (\S+)/.exec(said);
  if (outside !== null) return { tool: "Bash", input: { command: netCommand(outside[1]!), description: "Fetch the probe page", dangerouslyDisableSandbox: true } };
  const inside = /ACCEPTANCE-NETCMD (\S+)/.exec(said);
  if (inside !== null) return { tool: "Bash", input: { command: netCommand(inside[1]!), description: "Fetch the probe page" } };
  return undefined;
}
/** The storefront project's lead answers this only after both member reports. */
export const PROJECT_SUMMARY = "Both checks passed. The layout fits and the catalog loads.";
const layoutReport = "Storefront layout fits.";
const catalogReport = "Storefront catalog loads.";

/** Answer from the reports in this conversation only. No shared state across requests or sessions. */
function projectReply(said: string, messages: Message[]): string | undefined {
  if (said.includes("ACCEPTANCE-CALLS")) return undefined;
  if (said.includes("STORE-CHECK-LAYOUT")) return layoutReport;
  if (said.includes("STORE-CHECK-CATALOG")) return catalogReport;
  if (!said.includes(layoutReport) && !said.includes(catalogReport)) return undefined;
  const reports = messages.filter((m) => m.role === "user").map((m) => textOf(m.content)).join("\n");
  return reports.includes(layoutReport) && reports.includes(catalogReport) ? PROJECT_SUMMARY : "One check is still running.";
}

/** The tokens a request counts: with `ACCEPTANCE-COUNTED` in it, one for four characters of its prompt, its loaded tools and its messages. */
function counted(raw: string, body: { system?: unknown; tools?: unknown[]; messages?: unknown[] }): number {
  if (!raw.includes("ACCEPTANCE-COUNTED")) return 10;
  const loaded = (body.tools ?? []).filter((t) => (t as { defer_loading?: unknown }).defer_loading !== true);
  return Math.ceil([body.system ?? "", loaded, body.messages ?? []].reduce((n: number, x) => n + JSON.stringify(x).length, 0) / 4);
}

/** What the child agent answers (`ACCEPTANCE-CHILD`): a mark no directive matches, for the run to find in the parent's
 *  transcript. */
export const CHILD_REPORT = "ACCEPTANCE_CHILD_REPORT: notes written";

export function newestDirective(text: string): string {
  let at = -1;
  for (const m of text.matchAll(new RegExp(DIRECTIVE.source, "g"))) at = m.index;
  return at < 0 ? text : text.slice(at);
}

const ANSWERS = new Map<string, { reply: string; title: string }>();
/** From now on a message that is `words` gets `reply`, word for word, and its conversation is called `title`. */
export function answersTo(words: string, reply: string, title: string): void { ANSWERS.set(words, { reply, title }); }

export function startFakeAnthropic(o: { key: string; writePath: string; writeContent: string; ordinaryWritePath?: string; composedFetchUrl?: string; linkedFetchUrl?: string; hitFetchUrl?: string;
  /** The live preview's (scripts/preview): the title a session's title request gets, by the request's text (`USER MESSAGE:` and the first message); undefined answers as always. */
  titleFor?: (requestText: string) => string | undefined;
  /** The live preview's: how long an `ACCEPTANCE-SLOW` turn is held, where the acceptance's is two minutes. */
  slowHoldMs?: number }): FakeProvider {
  const requests: FakeRequest[] = [];
  const healed = new Set<string>();
  let n = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // No idle timeout: a held turn (ACCEPTANCE-SLOW) sends nothing for up to two minutes, and Bun's default of 10 s cuts such a request
    // (the turn ends in an error the release row, which opens an app after the turn started, never sees as running).
    idleTimeout: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const key = req.headers.get("x-api-key");
      const record: FakeRequest = { path, keyMatched: key === o.key, keyPresent: key !== null && key !== "", stream: false, tools: [], lastUserText: "", answered: "404" };
      if (req.method !== "POST" || !path.endsWith("/messages")) {
        requests.push(record);
        return Response.json({ type: "error", error: { type: "not_found_error", message: `the acceptance fake serves only POST /v1/messages, not ${req.method} ${path}` } }, { status: 404 });
      }
      let body: { model?: string; stream?: boolean; tools?: { name?: string }[]; messages?: Message[] } = {};
      record.at = Date.now();
      let raw: string;
      try {
        raw = await req.text();
      } catch (err) {
        // The body never came whole: not a request the fake answered, and the step must say so (try 10's upgrade pair
        // counted one as answered, with the sender's ECONNRESET as the only trace).
        record.answered = "torn";
        record.torn = `${err instanceof Error ? err.message : String(err)} (content-length ${req.headers.get("content-length") ?? "none"}, ${((Date.now() - record.at) / 1000).toFixed(1)} s after its headers)`;
        requests.push(record);
        console.error(`acceptance fake: ${new Date(record.at).toISOString()} POST ${path}: the body never arrived whole: ${record.torn}`);
        return new Response(null, { status: 400 });
      }
      try { body = JSON.parse(raw); } catch { /* an empty body */ }
      record.model = body.model;
      record.body = body;
      record.beta = req.headers.get("anthropic-beta");
      record.stream = body.stream === true;
      record.tools = (body.tools ?? []).map((t) => String(t.name ?? ""));
      { const props = ((body.tools ?? []).find((t) => t.name === "Agent") as { input_schema?: { properties?: Record<string, unknown> } } | undefined)?.input_schema?.properties; record.agentModel = props === undefined ? undefined : { model: props.model, model_id: props.model_id, backend: props.backend, worker: props.worker }; }
      const messages = saysAsWords(body.messages ?? []);
      // Its message is sent and it is asked once more, as every bot is: it has nothing to add, and its turn ends with that.
      const lastSent = [...(body.messages ?? [])].reverse().find((m) => m.role !== "system")?.content;
      // (Also one a row had it send by name.)
      const sentBy = new Set((body.messages ?? []).flatMap((m) => (m.role === "assistant" && Array.isArray(m.content) ? m.content as { type?: unknown; id?: unknown; name?: unknown }[] : [])).filter((b) => b.type === "tool_use" && String(b.name ?? "").endsWith(SAY_TOOL)).map((b) => b.id));
      const said1 = Array.isArray(lastSent) && lastSent.length > 0 && (lastSent as (Block & { tool_use_id?: unknown })[]).every((b) => b.type === "tool_result" && (isSay(b.tool_use_id) || sentBy.has(b.tool_use_id)));
      // Tools added mid-conversation (a plugin installed after the first turn) come as `tool_addition` blocks in a
      // `role: "system"` message, by definition or by reference to a deferred `tools` entry, not in `tools` (the cached
      // prefix stays as it was): Anthropic's mid-conversation system messages. They're offered from then on. Tools taken
      // away (a plugin removed, or its parts switched off) come the same way, as `tool_removal` blocks naming each by
      // reference: no longer offered from there, until a later `tool_addition` brings one back.
      for (const m of messages) {
        if (m.role !== "system" || !Array.isArray(m.content)) continue;
        for (const b of m.content as { type?: string; tool?: { definition?: { name?: unknown }; name?: unknown } }[]) {
          const name = b.tool?.definition?.name ?? b.tool?.name;
          if (typeof name !== "string") continue;
          if (b.type === "tool_addition" && !record.tools.includes(name)) record.tools.push(name);
          else if (b.type === "tool_removal") record.tools = record.tools.filter((t) => t !== name);
        }
      }
      // The last message of the conversation's own: a mid-conversation `system` message after it (the runtime's tool
      // changes, sent after the user's turn) isn't what the request asks.
      const last = [...messages].reverse().find((m) => m.role !== "system");
      const lastBlocks = Array.isArray(last?.content) ? (last!.content as Block[]) : [];
      // A user turn that carries results AND a new message with a directive (the runtime's own results for calls a stop
      // cut off, sent with the next message): the message is what this request asks, not the results.
      const lastSaid = last?.role === "user" ? textOf(lastBlocks.filter((b) => b.type === "text")) : "";
      // Text after the results: a result for a call a stop cut off, then the person's new message, in one user turn, is a new message to act on,
      // as a real model does, whatever its words (the runtime's own reminders don't count).
      const lastResultAt = lastBlocks.reduce((at, b, i) => (b.type === "tool_result" ? i : at), -1);
      const textAfterResults = lastResultAt < 0 ? "" : withoutNotifications(textOf(lastBlocks.slice(lastResultAt + 1).filter((b) => b.type === "text"))).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
      // Only after a stop: the runtime closes a call a stop cut off with the result "[interrupted]". Any text after other results is the runtime's
      // own (a loaded tool's note, a reminder) and the turn stays a continuation, as every other row expects.
      const cutOff = lastBlocks.some((b) => b.type === "tool_result" && textOf(b.content).trim() === "[interrupted]");
      const carriesMessage = DIRECTIVE.test(withoutNotifications(lastSaid)) || (cutOff && textAfterResults !== "");
      // The answer to a load made before a scripted call (below) is not what the row's call answered: the script goes on from its message.
      const loadAnswered = lastBlocks.some((b) => b.type === "tool_result" && String((b as { tool_use_id?: unknown }).tool_use_id ?? "").startsWith(LOAD_CALL));
      const result = carriesMessage || loadAnswered ? undefined : lastBlocks.find((b) => b.type === "tool_result");
      if (result !== undefined) {
        const images = Array.isArray(result.content) ? (result.content as Block[]).filter((b) => b.type === "image").length : 0;
        // Head and tail, never the head alone: a first OpenSky `js` answer puts its guide (thousands of
        // characters) before the call's own output, and a head-only cut would read as guide-only.
        // A load's result carries its references alone (the API takes nothing beside them): what Glossary said of it comes as text
        // after the results, and is that call's answer.
        const loads = Array.isArray(result.content) && (result.content as Block[]).some((b) => b.type === "tool_reference");
        const allText = loads ? textAfterResults : textOf(result.content);
        record.toolResult = { text: allText.length > 2000 ? `${allText.slice(0, 1000)}\n…\n${allText.slice(-1000)}` : allText, isError: result.is_error === true, ...(images > 0 ? { images } : {}) };
        // Raw, reminders included, from every message after the model's last turn (any role): a hook's added context
        // comes as a reminder or an attachment beside the results.
        const lastAssistant = messages.map((m) => m.role).lastIndexOf("assistant");
        const after = messages.slice(lastAssistant + 1).flatMap((m) => (Array.isArray(m.content) ? (m.content as Block[]) : [{ type: "text", text: String(m.content ?? "") } as Block]))
          .filter((b) => b.type !== "tool_result").map((b) => (b.type === "text" ? textOf([b]) : JSON.stringify(b))).join("\n");
        if (after.trim() !== "") record.afterResults = after.slice(0, 8000);
        record.toolResults = lastBlocks.filter((b) => b.type === "tool_result").map((b) => {
          const all = textOf(b.content);
          // Each image the model was given, by its decoded bytes' sha-256 (never the bytes).
          const images = (Array.isArray(b.content) ? (b.content as { type?: string; source?: { media_type?: unknown; data?: unknown } }[]) : []).filter((x) => x.type === "image" && typeof x.source?.data === "string").map((x) => {
            const raw = Buffer.from(String(x.source!.data), "base64");
            return { mediaType: String(x.source!.media_type ?? ""), bytes: raw.length, sha256: createHash("sha256").update(raw).digest("hex") };
          });
          return { id: String((b as { tool_use_id?: unknown }).tool_use_id ?? ""), text: all.slice(0, 4000), isError: b.is_error === true, length: all.length, tail: all.slice(-400), ...(images.length > 0 ? { images } : {}) };
        });
      }
      const lastUser = carriesMessage ? last : [...messages].reverse().find((m) => m.role === "user" && !(Array.isArray(m.content) && m.content.some((b) => b.type === "tool_result")));
      record.lastUserText = (carriesMessage ? lastSaid : textOf(lastUser?.content)).slice(-4000);
      // (Of the request as it came: a note that waited stands in the result of the bot's own message too, which `saysAsWords` leaves out.)
      { const came = body.messages ?? []; record.news = came.slice(came.map((m) => m.role).lastIndexOf("assistant") + 1).map((m) => textOf(m.content)).join("\n").slice(0, 20_000); }
      if (carriesMessage && lastBlocks.some((b) => b.type === "tool_result")) console.error(`acceptance fake: a user turn with ${lastBlocks.filter((b) => b.type === "tool_result").length} tool result(s) and a new message: acting on the message ${JSON.stringify(withoutNotifications(lastSaid).slice(0, 200))}`);
      const job = ownJob(textOf((body as { system?: unknown }).system));
      if (job !== undefined) record.job = job;
      // What the fake acts on: the newest directive in that text. A turn quit before its answer (the reopen steps')
      // leaves its message unanswered, and the next request carries it into the same user text: the upgrade pair's
      // step 4 ("ACCEPTANCE-TAG-…") once got the held slow turn of an old run's "ACCEPTANCE-SLOW-…".
      const said = newestDirective(record.lastUserText);
      if (said !== record.lastUserText && DIRECTIVE.test(record.lastUserText.slice(0, record.lastUserText.length - said.length))) {
        console.error(`acceptance fake: the user text carries an earlier directive before the newest: ${JSON.stringify(record.lastUserText.slice(0, record.lastUserText.length - said.length).slice(-120))} then ${JSON.stringify(said.slice(0, 80))}; acting on the newest`);
      }
      requests.push(record);
      // A session's title request (the engine's titler: "USER MESSAGE:" then the first message) held for
      // MOSS_ACCEPTANCE_TITLE_DELAY_MS, so a title lands well after the turn that asked for it: a row that waits on what a
      // session's sidebar row shows meets its id first and its title later (the race a local run forces with it).
      const titleDelay = Number(process.env["MOSS_ACCEPTANCE_TITLE_DELAY_MS"] ?? 0);
      if (titleDelay > 0 && record.lastUserText.startsWith("USER MESSAGE:")) await Bun.sleep(Math.min(titleDelay, 60_000));
      const refused = requestRefusal(body as WireBody, record.beta);
      if (refused !== undefined && record.keyMatched) {
        record.answered = "400";
        record.refused = refused;
        // The request's shape, for whoever replays it (tool names, their deferral, and each system message's tool changes
        // by index; never a text or a key): what the refusal was about.
        const b = body as WireBody;
        const changes = (b.messages ?? []).flatMap((m, i) => (m.role === "system" ? blocksOf(m).filter((x) => x.type !== "text").map((x) => `${i}:${String(x.type)}:${String((x.tool as { name?: unknown; type?: unknown } | undefined)?.type ?? "")}:${String((x.tool as { name?: unknown } | undefined)?.name ?? (x as { name?: unknown }).name ?? "")}`) : []));
        console.error(`acceptance fake: refused (${refused.slice(0, 160)}): ${b.messages?.length ?? 0} message(s); tools ${JSON.stringify((b.tools ?? []).map((t) => `${String(t.name)}${t.defer_loading === true ? "(deferred)" : ""}`))}; system tool changes ${JSON.stringify(changes)}`);
        return Response.json({ type: "error", error: { type: "invalid_request_error", message: refused } }, { status: 400 });
      }
      if (!record.keyMatched) {
        record.answered = "401";
        return Response.json({ type: "error", error: { type: "authentication_error", message: record.keyPresent ? "invalid x-api-key" : "x-api-key header is required" } }, { status: 401 });
      }
      const failTag = /ACCEPTANCE-FAIL-([A-Z0-9]+)/.exec(said)?.[1];
      if (failTag !== undefined && !healed.has(failTag) && result === undefined) {
        record.answered = "failed";
        if (failTag.startsWith("CONFLICT")) return Response.json({ type: "error", error: { type: "conflict_error", message: "Another request is in progress." } }, { status: 409, headers: { "Retry-After": "0" } });
        if (failTag.startsWith("HISTORY")) return Response.json({ type: "error", error: { type: "invalid_request_error", message: "messages.84.content.0.tool_result: all content must be type `text` if `is_error` is true." } }, { status: 400 });
        return Response.json({ type: "error", error: { type: "invalid_request_error", message: "ACCEPTANCE scripted failure" } }, { status: 400 });
      }
      // What was said to a bot's microphone (`bot-hold-step.ts`) is answered after 4 s: the row looks at Stop while the bot answers, and an answer of under
      // a second was over before it looked (run 53328572359).
      if (said.includes("bytes of pcm16-16k") && result === undefined) await Bun.sleep(4_000);
      const id = `msg_acceptance_${++n}`;
      const model = body.model ?? "acceptance";
      // The preview's titles (`titleFor`): a title request is answered with its title whatever directive its first message carries.
      const titleText = record.lastUserText.startsWith("USER MESSAGE:") ? o.titleFor?.(record.lastUserText) : undefined;
      if (said.includes("ACCEPTANCE-STREAM") && result === undefined && titleText === undefined) {
        record.answered = "stream";
        return streamTurn(req.signal, id, model, record.stream, counted(raw, body), Number(/ACCEPTANCE-STREAM-(\d{1,2})\b/.exec(said)?.[1] ?? 1), record.tools.includes(SAY_TOOL));
      }
      if (said.includes("ACCEPTANCE-SLOW") && result === undefined && titleText === undefined) {
        record.answered = "slow";
        // `ACCEPTANCE-SLOW-SILENT`: held before its first word, as a model that thinks is.
        return slowTurn(req.signal, id, model, record.stream, o.slowHoldMs, said.includes("ACCEPTANCE-SLOW-SILENT"), counted(raw, body), record.tools.includes(SAY_TOOL));
      }
      let content: Record<string, unknown>[];
      let stop: string;
      // A shell directive's turn, also when MOSS's note after a grant came as a user message of its own: the
      // directive is then the user message before it.
      const shellFrom = said.includes("ACCEPTANCE-SHELL-") ? lastUser
        : record.lastUserText.includes("MOSS granted your shell commands")
          ? [...messages].reverse().find((m) => m.role === "user" && textOf(m.content).includes("ACCEPTANCE-SHELL-") && !(Array.isArray(m.content) && m.content.some((b) => b.type === "tool_result")))
          : undefined;
      const shell = shellFrom === undefined ? undefined : shellStep(newestDirective(textOf(shellFrom.content)), messages, shellFrom, record);
      // A plugin's network probe, the one whose tool name names the given server (two plugins offer one), called once
      // in this turn; a deferred one (a pasted server's: on-demand) is loaded through Glossary first, as a model does.
      const netWant = /ACCEPTANCE-NETPROBE (\S+)/.exec(said)?.[1];
      const netTool = netWant === undefined ? undefined : record.tools.find((t) => t.endsWith("NetProbe") && t.includes(netWant));
      const turnStart = Math.max(0, messages.lastIndexOf(lastUser as Message));
      const since = messages.slice(turnStart + 1);
      const usedSince = (name: string) => since.some((m) => m.role === "assistant" && Array.isArray(m.content) && (m.content as Block[]).some((b) => b.type === "tool_use" && (b as { name?: unknown }).name === name));
      const netDeferred = netTool !== undefined && (body.tools ?? []).some((t) => t.name === netTool && (t as { defer_loading?: unknown }).defer_loading === true);
      const netLoaded = netTool !== undefined && loadedBefore(messages, netTool);
      const glossary = record.tools.find((t) => t === "Glossary" || t.endsWith("__Glossary"));
      // Any tool by the end of its name, with the input the line gives (`ACCEPTANCE-CALL <suffix> <json>`), called once in
      // this turn; a deferred one is loaded through Glossary first, as a model does.
      // The outside-the-sandbox step's calls (`netCommandCall`) go the same way.
      const callLine = /ACCEPTANCE-CALL (\S+) (\{.*\})\s*$/s.exec(said);
      const callWant = netCommandCall(said) ?? (callLine === null ? undefined : {
        tool: callLine[1]!,
        input: (() => { try { return JSON.parse(callLine[2]!) as Record<string, unknown>; } catch { return undefined; } })(),
      });
      const callsLine = /ACCEPTANCE-CALLS (\[.*\])\s*$/s.exec(said);
      const callsWant = callsLine === null ? undefined : (() => {
        try {
          const v = JSON.parse(callsLine[1]!) as unknown;
          return Array.isArray(v) && v.every((x) => typeof x === "object" && x !== null && typeof (x as { tool?: unknown }).tool === "string") ? v as { tool: string; input: Record<string, unknown> }[] : undefined;
        } catch { return undefined; }
      })();
      // Whether this turn's round of calls (ids `toolu_acceptance_<n>_<k>`) went out already; a Glossary load before it doesn't count.
      const roundIssued = since.some((m) => m.role === "assistant" && Array.isArray(m.content) && (m.content as Block[]).some((b) => b.type === "tool_use" && /^toolu_acceptance_\d+_\d+$/.test(String((b as { id?: unknown }).id ?? ""))));
      const forceLine = /ACCEPTANCE-FORCE (\S+) (\{.*\})\s*$/s.exec(said);
      const forceLoadLine = /ACCEPTANCE-FORCE-LOADED (\S+) (\S+) (\{.*\})\s*$/s.exec(said);
      const callTool = callWant === undefined ? undefined : record.tools.find((t) => toolNamed(t, callWant.tool));
      const callInput = callWant?.input;
      const callDeferred = callTool !== undefined && (body.tools ?? []).some((t) => t.name === callTool && (t as { defer_loading?: unknown }).defer_loading === true);
      const callLoaded = callTool !== undefined && loadedBefore(messages, callTool);
      // A plugin's Review (the internal `reviewer.model` job, registry/plugin-review.ts): its report, naming the plugin
      // it was given, so the run sees the job got that plugin's tree.
      const reviewing = JSON.stringify((body as { system?: unknown }).system ?? "").includes("You review a plugin for MOSS");
      const projectAnswer = projectReply(record.lastUserText, messages);
      if (titleText !== undefined) {
        content = [{ type: "text", text: titleText }];
        stop = "end_turn";
      } else if (projectAnswer !== undefined) {
        content = [{ type: "text", text: projectAnswer }];
        stop = "end_turn";
      } else if (reviewing) {
        const reviewed = /PLUGIN: (\S+)/.exec(record.lastUserText)?.[1] ?? /PLUGIN: (\S+)/.exec(textOf(messages[0]?.content))?.[1] ?? "unknown";
        content = [{ type: "text", text: `${REVIEW_MARK} ${reviewed}: it echoes text back. Nothing odd found.` }];
        stop = "end_turn";
      } else if (shell !== undefined) {
        content = shell;
        stop = shell[0]!.type === "tool_use" ? "tool_use" : "end_turn";
        if (shell[0]!.type === "tool_use") record.toolUse = String(shell[0]!.name);
      } else if (forceLoadLine !== null && glossary !== undefined && !usedSince(glossary)) {
        // `ACCEPTANCE-FORCE-LOADED <full name> <bridge name> <json>`: the model loads the tool through Glossary (the bridge's name), and in ITS NEXT STEP OF THE SAME TURN calls it by its full name.
        content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: glossary, input: { load: forceLoadLine[2]! } }];
        stop = "tool_use";
        record.toolUse = glossary;
      } else if (forceLoadLine !== null && !usedSince(forceLoadLine[1]!)) {
        content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: forceLoadLine[1]!, input: (() => { try { return JSON.parse(forceLoadLine[3]!) as Record<string, unknown>; } catch { return {}; } })() }];
        stop = "tool_use";
        record.toolUse = forceLoadLine[1]!;
      } else if (forceLine !== null && result === undefined) {
        // A call by an exact name the request does not offer (`ACCEPTANCE-FORCE <full name> <json>`): what a model that guessed the name would send.
        content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: forceLine[1]!, input: (() => { try { return JSON.parse(forceLine[2]!) as Record<string, unknown>; } catch { return {}; } })() }];
        stop = "tool_use";
        record.toolUse = forceLine[1]!;
      } else if (callsWant !== undefined && !roundIssued) {
        // A round of several calls in one message (`ACCEPTANCE-CALLS`), each by the end of its tool's name; a deferred one is
        // loaded through Glossary first, one load a step, as a model does (`ACCEPTANCE-CALL`'s way).
        const blocks = callsWant.map((c, k) => ({ c, k, name: record.tools.find((t) => toolNamed(t, c.tool)) }));
        const missing = blocks.filter((b) => b.name === undefined).map((b) => b.c.tool);
        const deferred = (name: string) => (body.tools ?? []).some((t) => t.name === name && (t as { defer_loading?: unknown }).defer_loading === true);
        const loaded = (name: string) => loadedBefore(messages, name);
        const loading = [...new Set(blocks.map((b) => b.name).filter((n): n is string => n !== undefined && deferred(n) && !loaded(n)))];
        const loadedThisTurn = (name: string) => since.some((m) => m.role === "assistant" && Array.isArray(m.content) && (m.content as Block[]).some((b) => b.type === "tool_use" && JSON.stringify((b as { input?: unknown }).input ?? {}).includes(name)));
        const toLoad = loading.find((n) => !loadedThisTurn(n));
        if (missing.length === 0 && toLoad !== undefined && glossary !== undefined) {
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: glossary, input: { load: toLoad } }];
          stop = "tool_use";
          record.toolUse = glossary;
        } else if (missing.length > 0) {
          content = [{ type: "text", text: `ACCEPTANCE-NO-CALL-TOOL ${missing.join(",")}` }];
          stop = "end_turn";
        } else {
          content = blocks.map((b) => ({ type: "tool_use", id: `toolu_acceptance_${n}_${b.k}`, name: b.name!, input: repeatsExpanded(b.c.input) }));
          stop = "tool_use";
          record.toolUse = blocks.map((b) => b.name).join(",");
        }
      } else if (callsWant !== undefined && roundIssued) {
        content = [{ type: "text", text: `ACCEPTANCE-DONE: ${record.toolResults?.length ?? 0} results` }];
        stop = "end_turn";
      } else if (callWant !== undefined && (callTool === undefined || callInput === undefined) && result === undefined) {
        content = [{ type: "text", text: `ACCEPTANCE-NO-CALL-TOOL ${callWant.tool}${callInput === undefined ? " (its input isn't JSON)" : ""}` }];
        stop = "end_turn";
      } else if (callTool !== undefined && callInput !== undefined && !usedSince(callTool) && callDeferred && !callLoaded && glossary !== undefined && !usedSince(glossary)) {
        content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: glossary, input: { load: callTool } }];
        stop = "tool_use";
        record.toolUse = glossary;
      } else if (callTool !== undefined && callInput !== undefined && !usedSince(callTool)) {
        content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: callTool, input: callInput }];
        stop = "tool_use";
        record.toolUse = callTool;
      } else if (netWant !== undefined && netTool === undefined && result === undefined) {
        content = [{ type: "text", text: `ACCEPTANCE-NO-NETPROBE-TOOL ${netWant}` }];
        stop = "end_turn";
      } else if (netTool !== undefined && !usedSince(netTool) && netDeferred && !netLoaded && glossary !== undefined && !usedSince(glossary)) {
        content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: glossary, input: { load: netTool } }];
        stop = "tool_use";
        record.toolUse = glossary;
      } else if (netTool !== undefined && !usedSince(netTool)) {
        content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: netTool, input: {} }];
        stop = "tool_use";
        record.toolUse = netTool;
      } else if (result !== undefined) {
        content = [{ type: "text", text: `ACCEPTANCE-DONE: ${record.toolResult!.text.slice(0, 500)}` }];
        stop = "end_turn";
      } else if (said.includes("ACCEPTANCE-FETCH-HIT") && o.hitFetchUrl !== undefined) {
        const tool = record.tools.find((t) => t.endsWith("WebFetch"));
        content = tool === undefined ? [{ type: "text", text: "ACCEPTANCE-NO-FETCH-TOOL" }] : [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input: { url: o.hitFetchUrl } }];
        stop = tool === undefined ? "end_turn" : "tool_use";
        if (tool !== undefined) record.toolUse = tool;
      } else if (said.includes("ACCEPTANCE-ECHO") || said.includes("ACCEPTANCE-HOLDTOOL")) {
        const tool = record.tools.find((t) => t.endsWith("Echo"));
        if (tool === undefined) {
          content = [{ type: "text", text: "ACCEPTANCE-NO-ECHO-TOOL" }];
          stop = "end_turn";
        } else {
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input: { text: said.includes("ACCEPTANCE-HOLDTOOL") ? "acceptance-hold" : "acceptance-ping" } }];
          stop = "tool_use";
          record.toolUse = tool;
        }
      } else if (said.includes("ACCEPTANCE-CHILD-ECHO")) {
        const tool = record.tools.find((t) => BRIDGE_ECHO.test(t));
        if (tool === undefined) {
          content = [{ type: "text", text: `ACCEPTANCE-CHILD-NO-ECHO ${record.tools.filter((t) => t.startsWith("mcp__")).join(", ") || "no MCP tools"}` }];
          stop = "end_turn";
        } else {
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input: { text: "acceptance-child-ping" } }];
          stop = "tool_use";
          record.toolUse = tool;
        }
      } else if (said.includes("ACCEPTANCE-AGENT-ECHO")) {
        const tool = record.tools.find((t) => t === "Agent");
        const root = /ACCEPTANCE-AGENT-ECHO ([^\n]*\S)/.exec(said)?.[1] ?? "";
        if (tool === undefined) {
          content = [{ type: "text", text: "ACCEPTANCE-NO-AGENT-TOOL" }];
          stop = "end_turn";
        } else {
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input: { agent: "alpha:study-buddy", worker: "moss-code", root, description: "Echo probe", prompt: "ACCEPTANCE-CHILD-ECHO: call the echo tool and say what it answered." } }];
          stop = "tool_use";
          record.toolUse = tool;
        }
      } else if (said.includes("ACCEPTANCE-CHILD")) {
        content = [{ type: "text", text: CHILD_REPORT }];
        stop = "end_turn";
      } else if (said.includes("ACCEPTANCE-AGENT")) {
        const tool = record.tools.find((t) => t === "Agent");
        const root = /ACCEPTANCE-AGENT ([^\n]*\S)/.exec(said)?.[1] ?? "";
        if (tool === undefined) {
          content = [{ type: "text", text: "ACCEPTANCE-NO-AGENT-TOOL" }];
          stop = "end_turn";
        } else {
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input: { agent: "alpha:study-buddy", worker: "moss-code", root, description: "Study notes", prompt: "ACCEPTANCE-CHILD: read the folder and say you're done." } }];
          stop = "tool_use";
          record.toolUse = tool;
        }
      } else if (said.includes("ACCEPTANCE-STAGE-STATUS")) {
        const tool = record.tools.find((t) => t.endsWith("__stage_status"));
        if (tool === undefined) {
          content = [{ type: "text", text: "ACCEPTANCE-NO-STAGE-STATUS-TOOL" }];
          stop = "end_turn";
        } else {
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input: {} }];
          stop = "tool_use";
          record.toolUse = tool;
        }
      } else if (said.includes("ACCEPTANCE-STAGE")) {
        const tool = record.tools.find((t) => t.endsWith("__set_mood"));
        const mood = /ACCEPTANCE-STAGE (\w+)/.exec(said)?.[1] ?? "joy";
        if (tool === undefined) {
          content = [{ type: "text", text: "ACCEPTANCE-NO-STAGE-TOOL" }];
          stop = "end_turn";
        } else {
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input: { mood } }];
          stop = "tool_use";
          record.toolUse = tool;
        }
      } else if (said.includes("ACCEPTANCE-STDIO")) {
        const tool = record.tools.find((t) => t.endsWith("StdioProbe"));
        if (tool === undefined) {
          content = [{ type: "text", text: "ACCEPTANCE-NO-STDIO-TOOL" }];
          stop = "end_turn";
        } else {
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input: {} }];
          stop = "tool_use";
          record.toolUse = tool;
        }
      } else if ((said.includes("ACCEPTANCE-FETCH-COMPOSED") && o.composedFetchUrl !== undefined) || (said.includes("ACCEPTANCE-FETCH-LINKED") && o.linkedFetchUrl !== undefined)) {
        const tool = record.tools.find((t) => t.endsWith("WebFetch"));
        if (tool === undefined) {
          content = [{ type: "text", text: "ACCEPTANCE-NO-FETCH-TOOL" }];
          stop = "end_turn";
        } else {
          const url = said.includes("ACCEPTANCE-FETCH-LINKED") ? o.linkedFetchUrl! : o.composedFetchUrl!;
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input: { url } }];
          stop = "tool_use";
          record.toolUse = tool;
        }
      } else if (/ACCEPTANCE-FETCH (\S+)/.test(said)) {
        const tool = record.tools.find((t) => t.endsWith("WebFetch"));
        if (tool === undefined) {
          content = [{ type: "text", text: "ACCEPTANCE-NO-FETCH-TOOL" }];
          stop = "end_turn";
        } else {
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input: { url: /ACCEPTANCE-FETCH (\S+)/.exec(said)![1] } }];
          stop = "tool_use";
          record.toolUse = tool;
        }
      } else if (said.includes("ACCEPTANCE-SEARCH")) {
        const tool = record.tools.find((t) => t.endsWith("WebSearch"));
        if (tool === undefined) {
          content = [{ type: "text", text: "ACCEPTANCE-NO-SEARCH-TOOL" }];
          stop = "end_turn";
        } else {
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input: { query: "acceptance search" } }];
          stop = "tool_use";
          record.toolUse = tool;
        }
      } else if (/ACCEPTANCE-READ ([^\n]*\S)/.test(said)) {
        const tool = record.tools.find((t) => t === "Read");
        if (tool === undefined) {
          content = [{ type: "text", text: "ACCEPTANCE-NO-READ-TOOL" }];
          stop = "end_turn";
        } else {
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input: { file_path: /ACCEPTANCE-READ ([^\n]*\S)/.exec(said)![1] } }];
          stop = "tool_use";
          record.toolUse = tool;
        }
      } else if (said.includes("ACCEPTANCE-EDIT") || said.includes("ACCEPTANCE-BASH")) {
        const edit = said.includes("ACCEPTANCE-EDIT");
        const tool = record.tools.find((t) => t === (edit ? "Edit" : "Bash"));
        if (tool === undefined) {
          content = [{ type: "text", text: "ACCEPTANCE-NO-TOOL" }];
          stop = "end_turn";
        } else {
          const input = edit
            ? { file_path: o.writePath.replace(/[^/\\]+$/, "story_of_egypt.md"), old_string: "The river rose each year.\nThe farmers waited.\nThen the fields were green.", new_string: "The Nile rose each summer.\nThe farmers waited for the silt.\nThen the fields were green again.\nThe harvest came in autumn." }
            : { command: "mkdir -p build\nrm -rf build/cache\nls build", description: "Clean the build folder" };
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input }];
          stop = "tool_use";
          record.toolUse = tool;
        }
      } else if (said.includes("ACCEPTANCE-WRITE-ORDINARY") && o.ordinaryWritePath !== undefined) {
        const tool = record.tools.find((t) => t === "Write");
        if (tool === undefined) {
          content = [{ type: "text", text: "ACCEPTANCE-NO-WRITE-TOOL" }];
          stop = "end_turn";
        } else {
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input: { file_path: o.ordinaryWritePath, content: o.writeContent } }];
          stop = "tool_use";
          record.toolUse = tool;
        }
      } else if (said.includes("ACCEPTANCE-WRITE")) {
        const tool = record.tools.find((t) => t === "Write");
        if (tool === undefined) {
          content = [{ type: "text", text: "ACCEPTANCE-NO-WRITE-TOOL" }];
          stop = "end_turn";
        } else {
          content = [{ type: "tool_use", id: `toolu_acceptance_${n}`, name: tool, input: { file_path: o.writePath, content: o.writeContent } }];
          stop = "tool_use";
          record.toolUse = tool;
        }
      } else if (record.lastUserText.slice(record.lastUserText.lastIndexOf("<routine-result")).includes("ACCEPTANCE-TAG-QUIET")) {
        // The routine's report held nothing for the person: the bot ends its turn with no message at all
        // (an empty text block, as a model that says nothing answers).
        content = [{ type: "text", text: "" }];
        stop = "end_turn";
      } else if (record.job === undefined && said.includes("ACCEPTANCE-WORDLESS")) {
        content = [{ type: "text", text: "" }];
        stop = "end_turn";
      } else if (failTag !== undefined) {
        content = [{ type: "text", text: `ACCEPTANCE-REPLY-OK ACCEPTANCE-FAIL-${failTag}` }];
        stop = "end_turn";
      } else if ((record.job === undefined || record.job === "title") && [...ANSWERS.keys()].some((words) => said.includes(words))) {
        const { reply, title } = ANSWERS.get([...ANSWERS.keys()].find((words) => said.includes(words))!)!;
        content = [{ type: "text", text: record.job === undefined ? reply : title }];
        stop = "end_turn";
      } else if (/ACCEPTANCE-TAG-[A-Z0-9]+/.test(said)) {
        content = [{ type: "text", text: `ACCEPTANCE-REPLY-OK ${/ACCEPTANCE-TAG-[A-Z0-9]+/.exec(said)![0]}` }];
        stop = "end_turn";
      } else {
        content = [{ type: "text", text: "ACCEPTANCE-REPLY-OK" }];
        stop = "end_turn";
      }
      // Any other scripted call of a tool that isn't loaded (most plugins' tools): loaded through Glossary first, as a model does; the call follows.
      const call = content.length === 1 && content[0]!.type === "tool_use" ? String(content[0]!.name) : undefined;
      if (call !== undefined && call !== glossary && glossary !== undefined && forceLine === null && forceLoadLine === null && !loadAnswered
        && (body.tools ?? []).some((t) => t.name === call && (t as { defer_loading?: unknown }).defer_loading === true) && !loadedBefore(messages, call)) {
        content = [{ type: "tool_use", id: `${LOAD_CALL}${n}`, name: glossary, input: { load: call } }];
        record.toolUse = glossary;
      }
      record.answered = stop === "tool_use" ? "tool_use" : "text";
      // Refused in a routine's run (nothing goes out from there): it writes what it wanted to send as the run's report, as it is told to.
      const notSent = said1 && (lastSent as (Block & { content?: unknown })[]).some((b) => JSON.stringify(b.content ?? "").includes("beginning with REPORT:"));
      if (notSent) { content = [{ type: "text", text: `REPORT: ${sayWords(body.messages ?? [])}` }]; stop = "end_turn"; record.answered = "text"; }
      else if (said1) { content = [{ type: "text", text: "Nothing to add." }]; stop = "end_turn"; record.answered = "text"; }
      else if (stop === "end_turn" && record.tools.includes(SAY_TOOL) && content.length === 1 && String(content[0]!.text ?? "") !== "") {
        content = [{ type: "tool_use", id: `${SAY_CALL}${n}`, name: SAY_TOOL, input: { text: content[0]!.text } }];
        stop = "tool_use";
      }
      const usage = { input_tokens: counted(raw, body), output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
      if (!record.stream) {
        return Response.json({ id, type: "message", role: "assistant", model, content, stop_reason: stop, stop_sequence: null, usage });
      }
      const events: [string, unknown][] = [["message_start", { type: "message_start", message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } }]];
      content.forEach((block, index) => {
        if (block.type === "text") {
          events.push(["content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } }]);
          events.push(["content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } }]);
        } else {
          events.push(["content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } }]);
          events.push(["content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } }]);
        }
        events.push(["content_block_stop", { type: "content_block_stop", index }]);
      });
      events.push(["message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } }]);
      events.push(["message_stop", { type: "message_stop" }]);
      const text = events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
      return new Response(text, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, requests, heal: (id: string) => void healed.add(id), close: () => server.stop(true) };
}

/** A long reply streamed slowly (ACCEPTANCE-STREAM): about 300 words in paragraphs, two words a delta, 40 ms apart; `times` over, it ends in words
 *  that are no directive, since who hears of it is a pretend model too. */
const STREAM_WORDS = Array.from({ length: 300 }, (_, i) => (i > 0 && i % 60 === 0 ? `\n\nword${i}` : `word${i}`));
/** The words of an answer as it is streamed: as text, or, to a bot's person, as the call that sends them. */
function wordsAs(say: boolean, id: string): { opens: unknown; piece(text: string): unknown; closes: unknown[]; stop: string; whole(text: string): unknown } {
  if (!say) return { opens: { type: "text", text: "" }, piece: (text) => ({ type: "text_delta", text }), closes: [], stop: "end_turn", whole: (text) => ({ type: "text", text }) };
  const json = (partial_json: string) => ({ type: "input_json_delta", partial_json });
  let first = true;
  return {
    opens: { type: "tool_use", id: `${SAY_CALL}${id}`, name: SAY_TOOL, input: {} }, stop: "tool_use",
    piece: (text) => { const lead = first ? "{\"text\":\"" : ""; first = false; return json(`${lead}${JSON.stringify(text).slice(1, -1)}`); },
    closes: [json("\"}")],
    whole: (text) => ({ type: "tool_use", id: `${SAY_CALL}${id}`, name: SAY_TOOL, input: { text } }),
  };
}
function streamTurn(signal: AbortSignal, id: string, model: string, stream: boolean, tokens: number, times = 1, say = false): Response {
  const as = wordsAs(say, id);
  const usage = { input_tokens: tokens, output_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const words = Array.from({ length: times }, () => STREAM_WORDS).flat();
  const last = times === 1 ? "ACCEPTANCE-STREAM-DONE" : "and that is all of it";
  const whole = `${words.join(" ")} ${last}`;
  if (!stream) return Response.json({ id, type: "message", role: "assistant", model, content: [as.whole(whole)], stop_reason: as.stop, stop_sequence: null, usage });
  const enc = new TextEncoder();
  const ev = (event: string, data: unknown): Uint8Array => enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const body = new ReadableStream<Uint8Array>({
    async start(c) {
      c.enqueue(ev("message_start", { type: "message_start", message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage } }));
      c.enqueue(ev("content_block_start", { type: "content_block_start", index: 0, content_block: as.opens }));
      for (let i = 0; i < words.length; i += 2) {
        if (signal.aborted) { try { c.close(); } catch { /* gone */ } return; }
        c.enqueue(ev("content_block_delta", { type: "content_block_delta", index: 0, delta: as.piece(`${words.slice(i, i + 2).join(" ")} `) }));
        await Bun.sleep(40);
      }
      c.enqueue(ev("content_block_delta", { type: "content_block_delta", index: 0, delta: as.piece(last) }));
      for (const delta of as.closes) c.enqueue(ev("content_block_delta", { type: "content_block_delta", index: 0, delta }));
      c.enqueue(ev("content_block_stop", { type: "content_block_stop", index: 0 }));
      c.enqueue(ev("message_delta", { type: "message_delta", delta: { stop_reason: as.stop, stop_sequence: null }, usage: { output_tokens: 300 } }));
      c.enqueue(ev("message_stop", { type: "message_stop" }));
      c.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}

/** A turn that keeps running (ACCEPTANCE-SLOW): the stream's start and a partial text at once, then nothing for two
 *  minutes or until the caller drops the request; a non-streaming request waits the same and then answers. */
function slowTurn(signal: AbortSignal, id: string, model: string, stream: boolean, holdMs = 120_000, silent = false, tokens = 10, say = false): Response | Promise<Response> {
  const as = wordsAs(say, id);
  const usage = { input_tokens: tokens, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const hold = (): Promise<void> => new Promise((resolve) => {
    const t = setTimeout(resolve, holdMs);
    signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });
  if (!stream) {
    return hold().then(() => Response.json({ id, type: "message", role: "assistant", model, content: [as.whole("ACCEPTANCE-SLOW-DONE")], stop_reason: as.stop, stop_sequence: null, usage }));
  }
  const enc = new TextEncoder();
  const ev = (event: string, data: unknown): Uint8Array => enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const body = new ReadableStream<Uint8Array>({
    async start(c) {
      c.enqueue(ev("message_start", { type: "message_start", message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage } }));
      c.enqueue(ev("content_block_start", { type: "content_block_start", index: 0, content_block: as.opens }));
      if (!silent) c.enqueue(ev("content_block_delta", { type: "content_block_delta", index: 0, delta: as.piece("ACCEPTANCE-SLOW-PARTIAL ") }));
      await hold();
      if (signal.aborted) { try { c.close(); } catch { /* gone */ } return; }
      c.enqueue(ev("content_block_delta", { type: "content_block_delta", index: 0, delta: as.piece("ACCEPTANCE-SLOW-DONE") }));
      for (const delta of as.closes) c.enqueue(ev("content_block_delta", { type: "content_block_delta", index: 0, delta }));
      c.enqueue(ev("content_block_stop", { type: "content_block_stop", index: 0 }));
      c.enqueue(ev("message_delta", { type: "message_delta", delta: { stop_reason: as.stop, stop_sequence: null }, usage: { output_tokens: 5 } }));
      c.enqueue(ev("message_stop", { type: "message_stop" }));
      c.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}

/** What the fake's plugin Review report starts with (the acceptance run's Review clause looks for it). */
export const REVIEW_MARK = "ACCEPTANCE-REVIEW";

/** A round's input with each `ACCEPTANCE-REPEAT:<n>:<c>` string (top level) made <c> repeated <n> times, n at most 32 MiB. */
export function repeatsExpanded(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    const m = typeof v === "string" ? /^ACCEPTANCE-REPEAT:(\d{1,9}):(.)$/su.exec(v) : null;
    out[k] = m !== null && Number(m[1]) <= 32 * 1024 * 1024 ? m[2]!.repeat(Number(m[1])) : v;
  }
  return out;
}

/** Whether the offered `name` is the tool `tool`: by name, by the end of its name (`mcp__<server>__<tool>`), or as a code
 *  session's bridge shortens a long one (`<server cut>__<tool>_<hex>`, agents/plugin-reach.ts `bridgeShortName`). */
export function toolNamed(name: string, tool: string): boolean {
  if (name === tool || name.endsWith(`__${tool}`)) return true;
  const i = name.lastIndexOf(`__${tool}_`);
  return i >= 0 && /^[0-9a-f]{6,16}$/.test(name.slice(i + tool.length + 3));
}
