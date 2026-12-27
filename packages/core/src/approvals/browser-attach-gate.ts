// The built-in browser attach's gate (the owner's one-browser ruling): the Browser tool's own setting
// and per-site card, judged for OpenSky's `builtin` browser acts. Off or blocked refuses every attach
// request; always lets acts through; ask raises the same card the Browser tool's acting verbs raised
// (built by `botToolRequest`, named the same, rule-keyed the same, so a kept answer carries over) —
// except at level "ask", where the old card was kept-answerless and asked every time, as here. The
// broker decides the rest by level, as it did for the tool. Looking (every other attach request) is
// the gate's `use` only: no card, at any level, as the old look verbs were.
import type { Level } from "@waifucave/moss-protocol";
import type { BrowserAttachGate } from "../browser/attach";
import type { BotSessionContext } from "../bots/service";
import { botToolRequest, browserRuleKey } from "./bot-check";
import type { MossApprovalBroker } from "./broker";

export interface BrowserAttachGateDeps {
  /** The daemon's approval broker, read at each act (it comes up with the daemon's parts). */
  broker: () => Pick<MossApprovalBroker, "request"> | undefined;
  /** The Browser tool's stored setting now (its availability off and its permission, through the one
   *  reader the approval check uses). */
  setting: () => { setting: "allow" } | { setting: "deny"; message: string } | undefined;
  /** The session's level, when the daemon knows it (its broker derives the computer's otherwise). */
  levelOf: (session: string) => Level | undefined;
  /** The current registered name, including a rename after the daemon started. */
  computer(): string;
  /** A folder for the request's paths (the card names no paths; the session made none). */
  scratch: string;
}

export function makeBrowserAttachGate(deps: BrowserAttachGateDeps): BrowserAttachGate {
  return async ({ session, bot, action, host, act }) => {
    const setting = deps.setting();
    if (setting?.setting === "deny") return setting.message;
    if (action !== "act" || setting?.setting === "allow") return undefined;
    const broker = deps.broker();
    if (broker === undefined) return undefined;
    const level = deps.levelOf(session);
    const computer = deps.computer();
    const ctx = {
      botId: bot, sessionId: session, computer, level, paths: { scratch: deps.scratch },
    } as unknown as Pick<BotSessionContext, "botId" | "sessionId" | "computer" | "level" | "paths">;
    const req = botToolRequest(ctx, bot === undefined ? "user" : "bot", "mcp__browser__Browser", {}, { effect: "screen", localComputer: computer });
    req.fields.what = { type: "code", code: (host === undefined ? "Click and type in its browser tab" : `Click and type on ${host}`).toWellFormed() };
    req.words = { title: "Use a website?", does: `click and type ${host === undefined ? "in its browser tab" : `on ${host}`}`.toWellFormed() };
    if (act !== undefined) req.fields.command = { type: "code", code: act.toWellFormed() };
    if (level === "ask") {
      req.cardAlways = true;
      delete req.ruleKey;
    } else {
      req.ruleKey = browserRuleKey("mcp__browser__Browser", "moss/browser", host ?? "");
    }
    req.toolPlugin = "moss/browser";
    const decision = await broker.request(req);
    if (decision.allowed) return undefined;
    const why = decision.by === "level" ? "this environment's level doesn't allow click and type in the browser"
      : decision.by === "expired" ? "no one answered its card in time"
      : decision.by === "withdrawn" || decision.by === "cancelled" ? "the turn was stopped"
      : "the person declined it";
    return `Refused: click and type ${host === undefined ? "in the browser tab" : `on ${host}`} was refused (${why}).`;
  };
}
