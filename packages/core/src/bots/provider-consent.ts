// Asking before a bot spends a provider its plugin chose (the controller's ruling on #298's review, and #311's).
// Owner: lane D.
//
// A bot's provider follows from its model tag (`<provider>/<model>`), and the tag may come from the bot's plugin: left
// alone, a plugin could pick any provider the user keeps a key for and spend it. A session's model is the user's own
// choice; a plugin's isn't. So:
//
// * **The user's choice asks nothing:** a model the user set for the bot (its user layer), or the user's default model
//   the bot falls back to (with `hasKeyFor`, a plugin's tag the user holds no key for falls back to the default too).
// * **Nor does MOSS's own bundled plugin's** (the owner's ruling, revising #298's and #311's): a model tag from a
//   bot whose plugin is MOSS's own bundled one, as staging verified it (`EffectiveBot.modelBundled`, decided once per
//   load from the bot side's `bundledChoice`: the record's source is `bundled`, its
//   folder is the staged copy under `run/`, which no runner can write, its manifest's bytes are the staged digest, and
//   the tag loaded is the tag those verified bytes name). Not the bot's id or name, nor anything a manifest says: a development folder or an installed plugin named `alpha` is refused at load
//   (its id is reserved to the bundled tree), and any record not staged as bundled asks. The card protects against a
//   third party's plugin spending a key.
// * **A plugin's choice asks once per bot and provider:** the first use of a provider the plugin's tag names shows a
//   sealed `change` card. A yes is kept for that bot and that provider only, as a grant in the bot's main conversation
//   (the shared `SessionGrants`, lane C's card path): its side threads and its next turns use it, and a plugin that
//   moves its tag to a new provider asks again. Only the user's answer on the card counts (`SessionGrants`, review B1).
// * **The same rule for what else a bot picks:** an agent it starts with a model on another provider than the bot's own
//   user-chosen (or bundled) one (#311 S1). (A bot's voice isn't checked here: it is MOSS Voice's, the user's choice
//   in the bot's Voice section, else a default the plugin bringing the bot gives on MOSS Voice's point
//   `moss.voice.defaults`, which that plugin's OK card says (the point's `fills` line) and which speaks only through a
//   provider the user set up.)
// * **A no holds** until the user's next message of their own: until then nothing asks again, not a wake, a routine or
//   an agent's report (#311 S2); the turn fails with a clear reason, and nothing reaches the provider. The hold is kept
//   with the grants (`SessionGrants.hold`), in the bot's main conversation's log, so it survives a restart. Only the
//   user's own no on the card holds: a card nobody answered in time, or one withdrawn or cancelled with its turn, says
//   so in the reason and asks again next time. With no broker to ask, a plugin's provider is refused.
// * **The card is MOSS's own words** (#267's house rule, #311 B2): a fixed title and sentence; the bot, the provider
//   and the model, which a plugin wrote, only as code values with every hiding character removed (`plainOf`). Its
//   origin is the asking session's turn (a side thread's own), never the main conversation's.
import type { TurnOrigin } from "@waifucave/moss-protocol";
import { CardFieldName, type SealedValue } from "@waifucave/moss-protocol";
import { plainOf } from "../approvals/strings";
import { testProviderNameFor } from "../runtime-sdk/provider-selection";
import type { SessionGrants } from "../sessions/grants";
import type { EffectiveBot } from "./service";

/** The grant that lets a bot use a provider its plugin chose, in the bot's main conversation. */
export function providerGrantKey(provider: string): string {
  return `bot.provider:${provider}`;
}


/** The provider a model tag names (`anthropic/claude-sonnet-5-5` → `anthropic`); none for an untagged id, and none for
 *  the runtime's test models, which use no stored key (the provider fill gives them nothing). */
export function providerOfModel(model: string): string | undefined {
  if (testProviderNameFor(model) !== undefined) return undefined;
  const slash = model.indexOf("/");
  return slash > 0 ? model.slice(0, slash) : undefined;
}

export type ProviderConsent = { ok: true } | { ok: false; reason: string };

export interface ConsentAsk {
  signal?: AbortSignal;
  /** The session that asks (a side thread's, an agent-starting turn's): the card is its, with its turn's origin. */
  asker?: string;
  /** What started the asking turn: only the user's own message lifts a held no. */
  origin?: TurnOrigin;
  /** Called once, as the card is raised (or joins one already pending): the answer waits for the user. */
  onAsk?: () => void;
}

export interface BotProviderConsentOptions {
  /** The computer's one `SessionGrants` (`BotSide.grants`); without it nothing can be asked, and a plugin's provider
   *  is refused. */
  grants?: Pick<SessionGrants, "has" | "ensure" | "held" | "hold" | "lift">;
}

type Subject = { what: "model" | "agent"; provider: string; model: string };

export class BotProviderConsent {
  readonly #o: BotProviderConsentOptions;

  constructor(opts: BotProviderConsentOptions) {
    this.#o = opts;
  }

  /** Whether `bot` may use its model's provider now, asking the user the first time when its plugin chose it. */
  check(bot: EffectiveBot, mainSession: string, opts: ConsentAsk = {}): Promise<ProviderConsent> {
    if (bot.modelFrom !== "plugin" || bot.modelBundled === true) return Promise.resolve({ ok: true });
    const provider = providerOfModel(bot.model);
    if (provider === undefined) return Promise.resolve({ ok: true });
    return this.#ask(bot, mainSession, providerGrantKey(provider), { what: "model", provider, model: bot.model }, opts);
  }

  /** Whether an agent `bot` starts may run on `model` (#311 S1): its provider is the one the user chose for the bot, or
   *  one granted for the bot; any other asks the same card, keyed to the bot. */
  checkAgentModel(bot: EffectiveBot, model: string, mainSession: string, opts: ConsentAsk = {}): Promise<ProviderConsent> {
    const provider = providerOfModel(model);
    if (provider === undefined) return Promise.resolve({ ok: true });
    if ((bot.modelFrom !== "plugin" || bot.modelBundled === true) && providerOfModel(bot.model) === provider) return Promise.resolve({ ok: true });
    return this.#ask(bot, mainSession, providerGrantKey(provider), { what: "agent", provider, model }, opts);
  }

  /** Whether `bot` may use its model's provider now without asking (a compaction never shows a card). */
  allowedNow(bot: EffectiveBot, mainSession: string): boolean {
    if (bot.modelFrom !== "plugin" || bot.modelBundled === true) return true;
    const provider = providerOfModel(bot.model);
    return provider === undefined || (this.#o.grants?.has(mainSession, providerGrantKey(provider)) ?? false);
  }

  async #ask(bot: EffectiveBot, mainSession: string, key: string, subject: Subject, opts: ConsentAsk): Promise<ProviderConsent> {
    const grants = this.#o.grants;
    const what = describe(subject);
    if (grants === undefined) {
      return { ok: false, reason: `This bot's plugin chose ${what}, and MOSS can't ask you here whether it may use your stored key. Pick it in the bot's settings.` };
    }
    if (grants.has(mainSession, key)) return { ok: true };
    if (grants.held(mainSession, key)) {
      // A no holds until the user's next message of their own (#311 S2).
      if (opts.origin !== "user") return { ok: false, reason: declined(what) };
      grants.lift(mainSession, key);
    }
    opts.onAsk?.();
    const decision = await grants.ensure(mainSession, key, { kind: "change", change: "bot-provider", computers: [], effect: "other", fields: cardFields(bot, subject), words: { title: "Use your key?", does: subject.what === "agent" ? "start an agent on this model, with your key" : "use the model its plugin chose, with your key", labels: { source: "Bot", host: "Provider", command: "Model" } } }, {
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
      ...(opts.asker === undefined ? {} : { asker: opts.asker }),
    });
    if (decision.allowed) return { ok: true };
    // Only the user's own no on the card holds; a card that ended any other way says how, and asks again next time.
    if (decision.by !== "card") return { ok: false, reason: unanswered(what, decision.by) };
    grants.hold(mainSession, key);
    return { ok: false, reason: declined(what) };
  }
}

/** What the plugin chose, in the reason's words: never its own text, only the kind. */
function describe(subject: Subject): string {
  if (subject.what === "agent") return "a model for an agent on a provider you didn't choose for it";
  return "a model on a provider you didn't choose";
}

/** Why a card that ended without the user's answer refused: expired, withdrawn or cancelled with its turn, or
 *  answered some way other than on the card (which never grants). */
function unanswered(what: string, by: string): string {
  const asked = `the card asking whether this bot may use ${what} with your stored key`;
  if (by === "expired") return `Nobody answered ${asked} in time, so it didn't go ahead. It asks again next time.`;
  if (by === "withdrawn" || by === "cancelled") return `${capital(asked)} was withdrawn when its turn stopped, before anyone answered, so it didn't go ahead. It asks again next time.`;
  return `Only your own answer on ${asked} lets it, and that card ended without one, so it didn't go ahead. It asks again next time.`;
}

function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function declined(what: string): string {
  return `You didn't let this bot use ${what} with your stored key, so it didn't go ahead. Pick it in the bot's settings, or say yes when it asks again after your next message.`;
}

/** The card: MOSS's own title and sentence, and what the plugin wrote only as code values (#267's house rule). */
function cardFields(bot: EffectiveBot, subject: Subject): Partial<Record<CardFieldName, SealedValue>> {
  const chosen = subject.model;
  return {
    title: { type: "text", text: "Let this bot use a provider its plugin chose?" },
    what: {
      type: "text",
      text: subject.what === "agent"
          ? "This bot wants to start an agent on a model whose provider uses your stored key, and you didn't choose that provider for it. A yes lets this bot use that provider with your key, and no other bot or provider."
          : "This bot's plugin, not you, chose a model whose provider uses your stored key. A yes lets this bot use that provider with your key, and no other bot or provider.",
    },
    reason: { type: "text", text: "You can choose the model yourself in the bot's settings instead: then nothing asks." },
    source: { type: "code", code: sealedCode(`${bot.id}`) },
    host: { type: "code", code: sealedCode(subject.provider) },
    command: { type: "code", code: sealedCode(chosen) },
  };
}

/** A plugin's text as a sealed code value: every hiding character removed (`plainOf`), well formed, within its room. */
function sealedCode(s: string): string {
  const text = plainOf(s).toWellFormed();
  return text.length <= 4000 ? text : `${text.slice(0, 3999)}…`;
}
