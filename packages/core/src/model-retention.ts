// A model that needs 30-day data retention, asked for by an organisation that allows none: Claude Opus 5.6, which new chats with Claude start on
// (Anthropic's 400, `projector/errors.ts` `DATA_RETENTION`). A chat with a model of its own says what is wrong and which model works
// (`data_retention`'s sentence). Google Cloud asks the same of the project in words of its own, a 403 ("requires data sharing"). A chat that only runs on the default doesn't stop there (the owner, 2026-12-23): one card offers Claude Opus 5.5,
// and one press makes it the default and answers the message that waited. One per engine, so the person is asked once whatever number of chats wait.
//
// Not now: the message is sent once more, refused, and says so; no card again for that model until the engine starts again.
import { modelEnded, type WinterCatalog } from "@waifucave/clover-provider-catalog";
import type { ApprovalRequest } from "./contracts/approval-broker";
import type { TurnControl, TurnEnd, TurnInput } from "./contracts/session-host";
import type { DriverFactory } from "./bots/service";
import { isWeak, providerOfTag } from "./default-model";
import { CLAUDE_ON_GOOGLE, claudeOnGoogleName } from "./runtime-sdk/model-plugins/google-cloud";
import { DATA_RETENTION_TEXT, DATA_SHARING_TEXT, isDataRetentionRefusal, isDataSharingRefusal } from "./projector/errors";

/** The model that works without retention, by the catalog's canonical id (Anthropic's own page names it). */
const WITHOUT_RETENTION = "claude-opus-5.5";

export interface NamedModel { model: string; name: string }

/** What a refused model's provider serves in its place, or undefined. */
export function withoutRetention(catalog: Pick<WinterCatalog, "models">, refused: string): { from: NamedModel; to: NamedModel } | undefined {
  const provider = providerOfTag(refused);
  const from = catalog.models.find((m) => m.key === refused);
  const to = catalog.models.find((m) => m.providerId === provider && m.canonicalModelId === WITHOUT_RETENTION && m.variant === undefined && m.status !== "blocked" && !modelEnded(m) && !isWeak(m));
  return to === undefined || to.key === refused ? undefined : { from: { model: refused, name: from ? claudeOnGoogleName(from) : refused }, to: { model: to.key, name: claudeOnGoogleName(to) } };
}

export function retentionCard(session: string, bot: string | undefined, from: string, to: string, onGoogle = false): ApprovalRequest {
  const why = onGoogle ? `${from} needs data sharing with Anthropic, which isn't on for your Google Cloud project.` : `${from} needs 30-day data retention, which your organisation doesn't allow.`;
  return {
    kind: "change", change: "default-model", session, ...(bot === undefined ? {} : { bot }), origin: "user", computers: [], effect: "other",
    fields: {
      title: { type: "text", text: `Use ${to} instead?` },
      what: { type: "text", text: `${why} ${to} works without it and becomes your default.` },
    },
    words: { title: `Use ${to}?`, line: `${why} ${to} works without it.` },
    options: [{ id: "keep", kind: "deny", label: "Not now" }, { id: "use", kind: "approve", label: `Use ${to.replace(/^Claude /, "")}` }],
  };
}

export interface RetentionOfferDeps {
  catalog(): Pick<WinterCatalog, "models">;
  /** Shows the card in a session's chat; `answered`: true for the press, false for Not now, undefined when it ended otherwise. */
  ask(session: string, from: string, to: string, answered: (use: boolean | undefined) => void, onGoogle: boolean): string | undefined;
  withdraw(card: string): void;
  /** Makes a model the default. */
  use(model: string): Promise<unknown>;
  /** Starts what waits in every session whose gate is open now. */
  resume(): void;
  /** Whether a session still has something to run. */
  stillWaits(session: string): boolean;
  /** A test's: how often a change of model is looked for. */
  lookMs?: number;
  log?(line: string): void;
}

interface Refused { model: string; to: string; card: { id: string; session: string }; timer: ReturnType<typeof setInterval> }

export class RetentionOffer {
  readonly #d: RetentionOfferDeps;
  #refused: Refused | undefined;
  /** The sessions whose message waits, and what each would run on now (the person may pick another model meanwhile). */
  readonly #held = new Map<string, () => string>();
  readonly #declined = new Set<string>();

  constructor(d: RetentionOfferDeps) { this.#d = d; }

  /** A turn on the default was refused: whether its message waits for the person's answer. `asks`: the person wrote it here. */
  waits(o: { session: string; model: () => string; asks: boolean }): boolean {
    const model = o.model();
    const other = withoutRetention(this.#d.catalog(), model);
    if (!o.asks || other === undefined || this.#declined.has(model)) return false;
    const at = this.#refused;
    if (at === undefined || at.model !== model || at.card.session !== o.session) {
      if (at !== undefined) this.#forget();
      let id: string | undefined;
      id = this.#d.ask(o.session, other.from.name, other.to.name, (use) => { if (this.#refused?.card.id === id) void this.#answered(use); }, providerOfTag(model) === CLAUDE_ON_GOOGLE);
      if (id === undefined) return false;
      const timer = setInterval(() => this.look(), this.#d.lookMs ?? 3_000);
      timer.unref?.();
      this.#refused = { model, to: other.to.model, card: { id, session: o.session }, timer };
    }
    this.#held.set(o.session, o.model);
    return true;
  }

  /** The host's start gate. */
  mayStart(session: string): boolean { return !this.#held.has(session); }

  close(): void { if (this.#refused !== undefined) clearInterval(this.#refused.timer); }

  /** Whether another model was picked meanwhile, or nothing waits any more: then nothing is left to ask. */
  look(): void {
    const at = this.#refused;
    if (at === undefined) return;
    let gone = false;
    for (const [s, model] of [...this.#held]) if (!this.#d.stillWaits(s) || model() !== at.model) { this.#held.delete(s); gone = true; }
    if (this.#held.size === 0) this.#forget();
    if (gone) this.#d.resume();
  }

  #forget(): void {
    const at = this.#refused;
    this.#refused = undefined;
    if (at === undefined) return;
    clearInterval(at.timer);
    this.#d.withdraw(at.card.id);
  }

  async #answered(use: boolean | undefined): Promise<void> {
    const at = this.#refused!;
    this.#refused = undefined;
    clearInterval(at.timer);
    if (use === false) this.#declined.add(at.model);
    if (use === true) {
      try { await this.#d.use(at.to); } catch (err) { this.#declined.add(at.model); this.#d.log?.(`the default model wasn't changed (${err instanceof Error ? err.name : typeof err})`); }
    }
    this.#held.clear();
    this.#d.resume();
  }
}

/** A bot's driver with the offer behind it: a turn on the default model that was refused for retention gives its message back to wait. */
export function withRetentionOffer(own: DriverFactory, offer: Pick<RetentionOffer, "waits">): DriverFactory {
  return (ctx) => {
    const driver = own(ctx);
    const turn = driver.turn.bind(driver);
    driver.turn = async (input: TurnInput, ctl: TurnControl): Promise<TurnEnd> => {
      if (ctx.current().modelFrom !== "default") return turn(input, ctl);
      const held: Parameters<TurnControl["record"]>[0][] = [];
      const record: TurnControl["record"] = (e) => { if (e.type === "agent_error" && e.code === "data_retention") held.push(e); else ctl.record(e); };
      const end = await turn(input, Object.create(ctl, { record: { value: record } }) as TurnControl);
      if (held.length > 0 && end.reason === "failed" && !ctl.signal.aborted && offer.waits({ session: ctx.sessionId, model: () => ctx.current().model, asks: input.from === "user" })) return { reason: "interrupted", held: true };
      for (const e of held) ctl.record(e);
      return end;
    };
    return driver;
  };
}

export { DATA_RETENTION_TEXT, DATA_SHARING_TEXT, isDataRetentionRefusal, isDataSharingRefusal };
