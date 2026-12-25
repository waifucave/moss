// What the home's setup needs, held by the engine (the setup guide, 2026-11-20): the providers the person added, the
// default model computed from them (`default-model.ts`), and whether the person skipped the guide. Any client asks it
// (`setup.state`) and hears when it changes (`setup_changed`); the apps only draw it. General: nothing here knows a
// window, an app or a plugin.
//
// The providers the person has are read from the credential store and the plugins' sign-ins (`readPresent`), once at
// boot, again once the plugins have started, and whenever a key or a sign-in changes (`refresh`). After each read the
// default is settled by `settledDefault` (default-model.ts has the rule): a named model is never changed by the engine
// on its own except when none is named, when it is the untouched older default, or when the person removed its
// provider (`providerRemoved`), and then only after a COMPLETE read. A read that isn't complete, or that fails, writes
// nothing.
import { SESSIONS_METHODS, type SetupState } from "@waifucave/moss-protocol";
import { ContractError } from "./contracts/common";
import { isLocalModel } from "./local-model/address";
import { aloneDefault, effectiveDefault, hasProviderOf, settledDefault, setupMissing, type DefaultAnswer, type ProvidersRead, type Recommendation } from "./default-model";
import { handler, type MethodHandler } from "./rpc/handler";
import type { CredentialPresence } from "./runtime-sdk/host/selection/runtime-selection";
import type { PluginAuth } from "./runtime-sdk/plugin-auth";
import { chatModels, notRunningReason, type LocalServerAnswer } from "./runtime-sdk/model-plugins/local-servers";

/** The daemon's read of the providers: the credential slots, then the plugins' sign-ins and keyless providers. It is
 *  complete only once the plugins' sign-ins can be read (the registry open, the model plugins started), that read
 *  worked, and no slot's probe failed. */
export async function readProviders(deps: {
  presence(): Promise<Pick<CredentialPresence, "byProvider" | "failedProbes">>;
  auth(): Pick<PluginAuth, "signedInProviders" | "keylessProviders" | "modelPluginsReady"> & Partial<Pick<PluginAuth, "unsignableProviders">> | undefined;
  /** The local servers that answered at their last ask (2026-11-24, `local-servers.ts`): each is a provider the person
   *  has. Read, never asked here: `setup.state` asks them first. */
  local?(): ReadonlyMap<string, LocalServerAnswer> | undefined;
}): Promise<ProvidersRead & { incomplete?: string; local?: Record<string, number> }> {
  const presence = await deps.presence();
  const present = new Set(Object.keys(presence.byProvider));
  let incomplete: string | undefined;
  if (presence.failedProbes !== undefined && presence.failedProbes > 0) incomplete = `${presence.failedProbes} credential slot probe(s) failed`;
  const auth = deps.auth();
  let keyless: Set<string> | undefined;
  let unsignable: Set<string> | undefined;
  if (auth === undefined) incomplete ??= "the plugins haven't opened yet";
  else {
    if (!auth.modelPluginsReady()) incomplete ??= "the model plugins haven't started yet";
    try {
      for (const p of await auth.signedInProviders()) present.add(p);
    } catch (err) {
      incomplete ??= `the plugins' sign-ins weren't read (${err instanceof Error ? err.name : typeof err})`;
    }
    keyless = auth.keylessProviders();
    unsignable = auth.unsignableProviders?.();
  }
  // A local server that answers is a provider the person has, with the models it lists (none yet: it still counts, and
  // the guide says to pull one).
  const answering = deps.local?.();
  const local: Record<string, number> = {};
  for (const [p, a] of answering ?? []) {
    present.add(p);
    local[p] = chatModels(a).length;
  }
  return { present, complete: incomplete === undefined, ...(incomplete !== undefined ? { incomplete } : {}), ...(keyless !== undefined ? { keyless } : {}), ...(unsignable !== undefined ? { unsignable } : {}), ...(answering !== undefined ? { local } : {}) };
}

export interface SetupDeps {
  /** The providers the person added now (a stored key or a plugin sign-in), by catalog provider id; whether the read
   *  is complete (`incomplete` says why not, an error's class at most), and the keyless providers. */
  readPresent(): Promise<ProvidersRead & { incomplete?: string; local?: Record<string, number> }>;
  /** Whether a provider is a local server (`local-none`): a default on one that isn't there "isn't running". */
  isLocalServer?(provider: string): boolean;
  /** Asks the local servers (`LocalServers.refresh`) before `setup.state` reads: on demand only; `force`, the guide's
   *  explicit ask (again at most once a second per server). */
  askLocal?(opts?: { force?: boolean }): Promise<void>;
  /** The model the settings name as the default, if any, and its effort. */
  storedModel(): string | undefined;
  storedEffort(): string | undefined;
  /** A provider's recommended default (its family's, `recommended`). */
  recommend(provider: string): Recommendation | undefined;
  /** The effort a picked model starts with (its family's default effort when it is the family's default model). */
  effortFor(model: string): string | undefined;
  /** Writes the default model and its effort (absent: none) into the settings. */
  writeModel(model: string, effort: string | undefined): void;
  /** Takes the default model (and its effort) out of the settings. */
  clearModel(): void;
  /** The model MOSS runs itself, where this computer has it: what answers with nothing set up. */
  localModel?(): { model: string; name: string } | undefined;
  /** While it would be there but its files aren't yet: where they stand, in a sentence. */
  localNotHere?(): string | undefined;
  /** Exception (iv): what the named default moves to, and whether this home was looked at for it (once, for good). */
  movedDefault?(): { looked: boolean; to?: Recommendation };
  writeLooked?(): void;
  dismissed(): boolean;
  writeDismissed(dismissed: boolean): void;
  /** Whether a model is one a picker offers (`models.list`'s rows), for `models.setDefault`; `not-running`: a local
   *  server's model whose server was asked and found silent. */
  offered(model: string): boolean | "not-running";
  emit(state: SetupState): void;
  log(line: string): void;
  /** The first set, from the boot's own presence read (never complete: the plugins haven't started). */
  seed?: ReadonlySet<string>;
}

export class SetupService {
  #read: ProvidersRead & { local?: Record<string, number> };
  #last: string | undefined;
  #lastIncomplete: string | undefined;
  /** The read running now, if any: one at a time. */
  #reading: Promise<void> | undefined;
  /** Refreshes asked so far, and the newest of them a finished read covers (each read covers every refresh asked
   *  before it started). */
  #asked = 0;
  #covered = 0;
  /** Providers the person removed in this run, until a complete read settles the default for it (exception iii). */
  readonly #removed = new Set<string>();

  constructor(private readonly deps: SetupDeps) {
    this.#read = { present: deps.seed ?? new Set(), complete: false };
  }

  get #present(): ReadonlySet<string> {
    return this.#read.present;
  }

  #answer(): DefaultAnswer {
    return effectiveDefault(this.deps.storedModel(), this.#present, (p) => this.deps.recommend(p), {
      ...(this.deps.storedEffort() !== undefined ? { storedEffort: this.deps.storedEffort()! } : {}),
      complete: this.#read.complete,
      ...(this.#read.keyless !== undefined ? { keyless: this.#read.keyless } : {}),
      ...(this.#read.unsignable !== undefined ? { unsignable: this.#read.unsignable } : {}),
    });
  }

  /** The providers as last read. */
  present(): ReadonlySet<string> {
    return this.#present;
  }

  /** The default model now, or none. */
  defaultModel(): string | undefined {
    return this.#answer().model;
  }

  /** The named default kept while its provider isn't there: the person hears of that, and no other model takes its place. */
  signedOut(): string | undefined {
    return this.#answer().signedOut;
  }

  /** Whether the last read was complete. */
  complete(): boolean {
    return this.#read.complete;
  }

  state(): SetupState {
    const answer = this.#answer();
    const providers = [...this.#present].sort();
    const recommended: Record<string, Recommendation> = {};
    for (const p of providers) {
      const r = this.deps.recommend(p) ?? (providers.length === 1 ? aloneDefault(p) : undefined);
      if (r !== undefined) recommended[p] = r;
    }
    const missing = setupMissing(this.#present, answer);
    return {
      ready: missing.length === 0,
      missing,
      providers,
      ...(answer.model !== undefined && answer.source !== undefined ? { default: { model: answer.model, source: answer.source, ...(answer.effort !== undefined ? { effort: answer.effort } : {}) } } : {}),
      ...(answer.signedOut !== undefined ? { signedOut: answer.signedOut } : {}),
      ...(answer.signedOut !== undefined && this.deps.isLocalServer?.(answer.signedOut.slice(0, Math.max(0, answer.signedOut.indexOf("/")))) === true ? { signedOutWhy: "not-running" as const } : {}),
      ...(Object.keys(recommended).length > 0 ? { recommended } : {}),
      ...(this.#read.local !== undefined && Object.keys(this.#read.local).length > 0 ? { local: Object.fromEntries(Object.entries(this.#read.local).filter(([p]) => this.#present.has(p))) } : {}),
      ...((own) => (own === undefined ? {} : { localModel: { model: own.model, name: own.name } }))(this.deps.localModel?.()),
      ...((why) => (why === undefined ? {} : { localNotHere: why }))(this.deps.localNotHere?.()),
      dismissed: this.deps.dismissed(),
    };
  }

  /** `setup.state`: the local servers asked (on demand, cached; `force`: asked again), then `refresh()`. */
  async ask(opts: { force?: boolean } = {}): Promise<SetupState> {
    await this.deps.askLocal?.(opts).catch(() => undefined);
    return this.refresh();
  }

  /** Reads the providers again, settles the default and says so if anything changed. One read at a time: a refresh
   *  asked while one runs waits for it, and then ONE more read runs for every refresh asked meanwhile; a read during
   *  which a newer refresh was asked doesn't settle (its set may be old already), the newest read does. */
  async refresh(): Promise<SetupState> {
    const mine = ++this.#asked;
    while (this.#covered < mine) {
      if (this.#reading !== undefined) {
        await this.#reading.catch(() => undefined);
        continue;
      }
      const covers = this.#asked;
      this.#reading = this.#readNow(covers).finally(() => {
        this.#covered = Math.max(this.#covered, covers);
        this.#reading = undefined;
      });
      await this.#reading.catch(() => undefined);
    }
    return this.state();
  }

  async #readNow(covers: number): Promise<void> {
    try {
      const read = await this.deps.readPresent();
      this.#read = { present: new Set(read.present), complete: read.complete, ...(read.keyless !== undefined ? { keyless: new Set(read.keyless) } : {}), ...(read.unsignable !== undefined ? { unsignable: new Set(read.unsignable) } : {}), ...(read.local !== undefined ? { local: { ...read.local } } : {}) };
      const why = read.complete ? undefined : read.incomplete;
      if (why !== undefined && why !== this.#lastIncomplete) this.deps.log(`[setup] the providers' read isn't complete (${why}): the default model is left as it is`);
      this.#lastIncomplete = why;
    } catch (err) {
      // The last set is kept, and it no longer counts as complete: nothing is written from it.
      this.#read = { ...this.#read, complete: false };
      this.deps.log(`[setup] the providers weren't read (${err instanceof Error ? err.name : typeof err}); keeping the last set`);
    }
    // A newer refresh was asked while this read ran: the read after this one settles, from the newer set.
    if (this.#asked > covers) return;
    this.settle();
  }

  /** The person removed a provider (`credential.remove`, a plugin's sign-out): when it served the named default, the
   *  next complete read replaces it (the one provider's recommended model) or takes it away. */
  async providerRemoved(provider: string): Promise<SetupState> {
    this.#removed.add(provider);
    return this.refresh();
  }

  /** Writes what `settledDefault` says after a complete read, then says what changed. */
  settle(): void {
    const action = settledDefault(this.deps.storedModel(), this.#read, (p) => this.deps.recommend(p), this.#removed);
    if (this.#read.complete) {
      this.#removed.clear();
      this.#moveOnce();
    }
    if (action !== undefined) {
      try {
        if (action.kind === "write") {
          this.deps.writeModel(action.model, action.effort);
          this.deps.log(`[setup] the default model is now ${action.model}${action.effort !== undefined ? ` at ${action.effort}` : ""}, the one provider's recommended model`);
        } else {
          this.deps.clearModel();
          this.deps.log("[setup] the default model's provider was removed: there is no default model until one is picked");
        }
      } catch (err) {
        this.deps.log(`[setup] the default model wasn't written (${err instanceof Error ? err.name : typeof err})`);
      }
    }
    this.#announce();
  }

  /** A family's new default takes the older one's place, once per home; from then on the named default is the person's again. */
  #moveOnce(): void {
    const move = this.deps.movedDefault?.();
    if (move === undefined || move.looked) return;
    try {
      if (move.to !== undefined) {
        this.deps.writeModel(move.to.model, move.to.effort);
        this.deps.log(`[setup] the default model is now ${move.to.model}${move.to.effort !== undefined ? ` at ${move.to.effort}` : ""}: its family's new default`);
      }
      this.deps.writeLooked?.();
    } catch (err) {
      this.deps.log(`[setup] the default model wasn't moved (${err instanceof Error ? err.name : typeof err})`);
    }
  }

  #announce(): void {
    const state = this.state();
    const key = JSON.stringify(state);
    if (key === this.#last) return;
    this.#last = key;
    this.deps.emit(state);
  }

  /** The person picks the default model: one a picker offers, whose provider they added. */
  async setDefault(model: string): Promise<SetupState> {
    // A fresh fact first: the local servers asked again where their answer is out of date (at most 1.5 s).
    await this.ask();
    const offered = this.deps.offered(model);
    if (offered === "not-running") throw new ContractError("invalid", notRunningReason(model));
    if (!offered && !model.startsWith("winter-test/")) throw new ContractError("invalid", `${model} isn't a model MOSS offers: pick another`);
    if (!isLocalModel(model) && !hasProviderOf(model, this.#present)) throw new ContractError("invalid", `add ${model.slice(0, model.indexOf("/"))} first (a key or a sign-in), then pick its model`);
    this.deps.writeModel(model, this.deps.effortFor(model));
    // His own choice: no family's new default takes its place later.
    if (this.deps.movedDefault?.().looked === false) this.deps.writeLooked?.();
    this.#announce();
    return this.state();
  }

  dismiss(dismissed: boolean): SetupState {
    this.deps.writeDismissed(dismissed);
    this.#announce();
    return this.state();
  }
}

/** `setup.state`, `setup.dismiss` and `models.setDefault`. */
export function setupMethods(service: SetupService): Record<string, MethodHandler> {
  return {
    [SESSIONS_METHODS.setupState.name]: handler(SESSIONS_METHODS.setupState, () => service.ask({ force: true })),
    [SESSIONS_METHODS.setupDismiss.name]: handler(SESSIONS_METHODS.setupDismiss, (p) => service.dismiss(p.dismissed)),
    [SESSIONS_METHODS.modelsSetDefault.name]: handler(SESSIONS_METHODS.modelsSetDefault, async (p) => ({ setup: await service.setDefault(p.model) })),
  };
}
