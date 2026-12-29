// `model.complete` (the plugin API, no capability): one model call for the session whose tool call a host half is
// serving, run inside the core under that session's provider credentials — the plugin hands over messages and gets
// back text, never a key. Absent a named model tag it runs on the session provider's light model, resolved exactly
// as the titles job resolves one for a session (`resolve("titles.model", …, { lightOf: <the session's model> })`):
// the light model of that model's family on its own provider, else the titles job's usual answer for a model the
// catalog doesn't know, else a refusal saying why (no light model, no credential). A named tag resolves on its own
// provider through the router's `resolveTag`. Refused outside a tool call (a timer, a `start` task, a component),
// so the spend is always a session's tool call asking, never a plugin acting alone.
import { ContractError } from "../../contracts/common";
import { isInternalRefusal, type InternalRouter } from "../../providers/internal-router";
import type { TurnInputItem } from "../../providers/types";
import type { ModelTag } from "../../runtime-sdk/model-tag";
import type { Settings } from "../../settings";
import type { ApiHandlers } from "./router";
import { startBackground } from "../background";

/** What the handler needs from the daemon, read at each call: the internal-jobs router (service-built, under the
 *  session's provider credentials), the live settings, and the model tag a session runs on. */
export interface ModelApiDeps {
  router: () => InternalRouter | null;
  settings: () => Settings | null | undefined;
  /** The qualified tag `sessionId` runs on, when the daemon knows one (its stored per-session model). */
  sessionModel?: (sessionId: string) => string | undefined;
  /** How long one call may run before it is ended (default three minutes). */
  timeoutMs?: number;
}

/** The most text one `model.complete` request may carry, per message and in all. */
export const MODEL_MESSAGE_MAX = 200_000;
export const MODEL_REQUEST_MAX = 400_000;
const MODEL_MESSAGES_MAX = 64;
const MODEL_SYSTEM_MAX = 20_000;
const DEFAULT_TIMEOUT_MS = 180_000;

type Role = "user" | "assistant" | "system";

function messagesOf(raw: unknown): TurnInputItem[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MODEL_MESSAGES_MAX) {
    throw new ContractError("invalid", "model.complete takes messages: 1 to 64 of { role, content }");
  }
  let total = 0;
  return raw.map((m, i) => {
    const o = m !== null && typeof m === "object" ? m as Record<string, unknown> : {};
    const role = o.role;
    if (role !== "user" && role !== "assistant" && role !== "system") throw new ContractError("invalid", `model.complete message ${i + 1} has no role of user, assistant or system`);
    const content = o.content;
    if (typeof content !== "string" || content.length > MODEL_MESSAGE_MAX) throw new ContractError("invalid", `model.complete message ${i + 1} needs text of at most ${MODEL_MESSAGE_MAX} characters`);
    total += content.length;
    if (total > MODEL_REQUEST_MAX) throw new ContractError("invalid", `model.complete's messages together are over ${MODEL_REQUEST_MAX} characters`);
    return { type: "message", role: role as Role, content };
  });
}

export function modelApi(deps: ModelApiDeps): ApiHandlers {
  return {
    "model.background": (ctx, args) => {
      if (ctx.process === "ui" || ctx.caller.kind !== "session" || !ctx.invocation?.tool || !ctx.invocation.server) {
        throw new ContractError("refused", "model.background runs only while serving a session's tool call");
      }
      return startBackground(ctx.invocation, args[0]);
    },
    "model.complete": async (ctx, args) => {
      if (ctx.process === "ui") throw new ContractError("refused", "model.complete is a host half's: a component serves no tool call");
      const c = ctx.caller;
      if (c.kind !== "session" || ctx.invocation?.server === undefined) {
        throw new ContractError("refused", "model.complete runs only while serving a session's tool call");
      }
      const req = args[0] !== null && typeof args[0] === "object" ? args[0] as Record<string, unknown> : {};
      const input = messagesOf(req.messages);
      const system = req.system;
      if (system !== undefined && (typeof system !== "string" || system.length > MODEL_SYSTEM_MAX)) {
        throw new ContractError("invalid", `model.complete's system text is over ${MODEL_SYSTEM_MAX} characters`);
      }
      const named = req.model;
      if (named !== undefined && (typeof named !== "string" || named.trim() === "" || named.length > 256)) {
        throw new ContractError("invalid", "model.complete's model is a provider-qualified tag (<provider>/<model>)");
      }
      const router = deps.router();
      if (router === null) throw new ContractError("refused", "the daemon's model reader is not wired on this environment");
      const settings = deps.settings();
      const call = named !== undefined
        ? (router.resolveTag === undefined ? undefined : router.resolveTag(named.trim() as ModelTag, settings))
        : router.resolve("titles.model", settings, (() => {
            const tag = deps.sessionModel?.(c.sessionId);
            return tag === undefined ? undefined : { lightOf: tag as ModelTag };
          })());
      if (call === undefined) throw new ContractError("refused", "a named model cannot be resolved on this environment");
      if (isInternalRefusal(call)) throw new ContractError("refused", `no reader model could be resolved: ${call.detail}`);
      const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const ac = new AbortController();
      const run = (async (): Promise<string> => {
        let text = "";
        for await (const ev of call.provider.streamTurn({
          model: call.model,
          ...(call.effort === undefined ? {} : { reasoningEffort: call.effort }),
          ...(system === undefined ? {} : { instructions: system }),
          input, tools: [], signal: ac.signal,
        })) {
          if (ev.type === "text_delta") text += ev.delta;
          else if (ev.type === "error") throw new ContractError("refused", `the model answered an error (${ev.code})`);
          else if (ev.type === "done" && ev.stopReason === "aborted") throw new ContractError("refused", "the model call was stopped");
        }
        return text;
      })();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new ContractError("refused", `the model call ran out of time after ${Math.round(timeoutMs / 1000)} seconds`)), timeoutMs);
      });
      try {
        return { text: await Promise.race([run, timeout]), model: call.tag };
      } finally {
        clearTimeout(timer!);
        ac.abort();
      }
    },
  };
}
