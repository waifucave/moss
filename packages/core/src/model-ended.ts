// Only an ended model with an identical published rate table may continue automatically.
// An unknown or changed rate and a blocked model need a choice before any request.
import { isDeepStrictEqual } from "node:util";
import { modelEnded, successorOf, type WinterCatalog } from "@waifucave/clover-provider-catalog";
import type { SessionRecord, TurnControl, TurnEnd, TurnInput } from "./contracts/session-host";
import type { DriverFactory } from "./bots/service";
import type { SayWarning } from "./bots/warnings";
import { effortVocabularyOf } from "./runtime-sdk/provider-selection";

/** The record's `warning` (`continuity_warning`), and an agent's notice. */
export const MODEL_ENDED_NOTE = "model_ended";

export interface MovedModel {
  model: string;
  effort?: string;
  /** The one that ended, as it is set. */
  from: string;
}

type Catalog = Pick<WinterCatalog, "models">;

const nameOf = (catalog: Catalog, model: string): string => catalog.models.find((m) => m.key === model)?.displayName ?? model;

/** The name of a model that has ended; undefined for one that is still served. */
function endedName(catalog: Catalog, model: string, now: Date = new Date()): string | undefined {
  const row = catalog.models.find((m) => m.key === model);
  return row !== undefined && modelEnded(row, now) ? row.displayName : undefined;
}

/** Every effort a provider names, weakest first: what "as far as it has it" is measured on. */
const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/** `wanted` where the model has it, else the strongest it has below that, else its own default (undefined). */
export function effortKept(wanted: string | undefined, has: readonly string[] | null): string | undefined {
  if (wanted === undefined || has === null) return undefined;
  if (has.includes(wanted)) return wanted;
  const at = EFFORTS.indexOf(wanted);
  return at < 0 ? undefined : EFFORTS.slice(0, at).reverse().find((e) => e !== "none" && has.includes(e));
}

/** What a session set to `model` runs on when that has ended and the catalog names another; undefined when it stays as it is. */
export function movedOn(catalog: Catalog, model: string, effort?: string, now: Date = new Date()): MovedModel | undefined {
  const to = successorOf(catalog, model, now);
  if (to === undefined) return undefined;
  const old = catalog.models.find(row => row.key === model);
  if (!old || old.status === "blocked" || !old.pricing?.value || !to.pricing?.value ||
      !isDeepStrictEqual(old.pricing.value, to.pricing.value)) return undefined;
  const kept = effortKept(effort, effortVocabularyOf(to));
  return { model: to.key, ...(kept === undefined ? {} : { effort: kept }), from: model };
}

/** The sentence for a conversation that goes on with another model. */
export function movedText(catalog: Catalog, from: string, to: string): string {
  const [old, next] = [nameOf(catalog, from), nameOf(catalog, to)];
  // The provider's pages name no model for this one: the choice is MOSS's, and says so.
  return catalog.models.find((m) => m.key === from)?.successor?.confidence === "inferred"
    ? `${old} has ended. Its provider names no successor, so MOSS chose ${next}, which answers from now on.`
    : `${old} has ended. ${next} answers from now on.`;
}

/** The sentence for a refusal: the model asked has ended, or stands in for one that has (`from`); undefined for any other model. */
export function endedRefusalText(catalog: Catalog, asked: string, from: string | undefined, where: "bot" | "session", now: Date = new Date()): string | undefined {
  const pick = where === "bot" ? "Pick another model in the bot's settings." : "Pick another model for this session.";
  if (from !== undefined) return `${nameOf(catalog, from)} has ended, and your account can't use ${nameOf(catalog, asked)}. ${pick}`;
  const row = catalog.models.find(m => m.key === asked);
  if (row && (row.status === "blocked" || modelEnded(row, now))) {
    const next = row.successor && catalog.models.find(m => m.providerId === row.providerId &&
      m.key === row.providerId + "/" + row.successor!.value && m.status !== "blocked" && !modelEnded(m, now));
    if (next) {
      return where === "bot"
        ? `${row.displayName} is no longer available. Choose ${next.displayName} or another model in the bot's settings.`
        : `${row.displayName} is no longer available. Choose ${next.displayName} or another model for this session.`;
    }
    if (row.status === "blocked") return where === "bot"
      ? `${row.displayName} is unavailable through this provider. Pick another model in the bot's settings.`
      : `${row.displayName} is unavailable through this provider. Pick another model for this session.`;
  }
  const ended = endedName(catalog, asked, now);
  return ended === undefined ? undefined : `${ended} has ended. ${pick}`;
}

export interface EndedModelDeps {
  catalog(): Catalog;
  /** Puts it behind the bell too (`bots/warnings.ts`). */
  tell?: SayWarning;
  /** The session's records so far: a sentence that stands in them isn't said again, after a restart either. */
  history(session: string): readonly SessionRecord[];
}

/** Whether a provider's words refuse the model itself (a code session's agent hands on only its words). Read only for a model that has ended. */
export function isModelRefusal(text: string | undefined): boolean {
  return text !== undefined && /model_not_found|not_found_error|\bmodel\b[^\n]{0,200}(not found|not exist|not available|no longer|not supported|retired|deprecated|end of life)|(unknown|invalid) model/i.test(text);
}

const notes = (records: readonly SessionRecord[]): string[] =>
  records.flatMap((r) => (r.type === "driver" && r.event["warning"] === MODEL_ENDED_NOTE && typeof r.event["text"] === "string" ? [r.event["text"]] : []));

/** The name of the ended model whose place `model` has taken in this conversation, read from the sentence it was told: the session itself is
 *  set to `model` by then. */
export function saidEnded(d: EndedModelDeps, session: string, model: string): string | undefined {
  const next = nameOf(d.catalog(), model);
  const said = notes(d.history(session)).at(-1);
  return said !== undefined && said.includes(` has ended.`) && said.includes(next) ? said.slice(0, said.indexOf(" has ended.")) : undefined;
}

/** Whether a conversation has read this sentence. */
export function alreadySaid(records: readonly SessionRecord[], text: string): boolean {
  return notes(records).includes(text);
}

/** A bot's driver that says once when its model has ended, and says a refusal for it in plain words. A routine's own thread says nothing: its
 *  result is written up in the bot's conversation, which does. */
export function withEndedModels(own: DriverFactory, d: EndedModelDeps): DriverFactory {
  return (ctx) => {
    const driver = own(ctx);
    const turn = driver.turn.bind(driver);
    let said: string | undefined;
    driver.turn = async (input: TurnInput, ctl: TurnControl): Promise<TurnEnd> => {
      const { model, movedFrom } = ctx.current();
      const unavailable = endedRefusalText(d.catalog(), model, undefined, "bot");
      if (unavailable !== undefined) {
        ctl.inputsTaken?.(1);
        ctl.record({ type: "agent_error", threadId: ctx.sessionId, message: unavailable, code: "model_not_found" });
        return { reason: "failed", failure: "error", text: unavailable, said: unavailable };
      }
      if (movedFrom !== undefined && ctx.kind === "bot") {
        const text = movedText(d.catalog(), movedFrom, model);
        if (said !== text && !alreadySaid(d.history(ctx.sessionId), text)) {
          ctl.record({ type: "continuity_warning", threadId: ctx.sessionId, warning: MODEL_ENDED_NOTE, text });
          const at = text.indexOf(" has ended. ") + " has ended".length;
          d.tell?.({ warning: MODEL_ENDED_NOTE, title: text.slice(0, at), said: text.slice(at + 2), of: movedFrom });
        }
        said = text;
      }
      let refused: string | undefined;
      const record: TurnControl["record"] = (e) => {
        if (e.type !== "agent_error" || e["code"] !== "model_not_found") return ctl.record(e);
        refused = endedRefusalText(d.catalog(), model, movedFrom, "bot");
        if (refused === undefined) return ctl.record(e);
        const { detail: _detail, ...rest } = e;
        return ctl.record({ ...rest, message: refused });
      };
      const end = await turn(input, Object.create(ctl, { record: { value: record } }) as TurnControl);
      return refused === undefined || end.reason !== "failed" ? end : { ...end, text: refused, said: refused };
    };
    return driver;
  };
}
