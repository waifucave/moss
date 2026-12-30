// One computer renews each sign-in (lead L12's key sync; spec §8.5 "Credentials": "only one device refreshes a login at
// a time, the refresher, and pushes each new token to the others at once"). A refresh token that two computers post
// can make the provider end the whole token family, so every renewal seam on a computer goes through this router:
// the daemon's `credentialRefreshers` (the host credential broker and the model plugins' keys), the internal jobs'
// credential store (`store.refresh`), a plugin's oauth-pkce renewal (`oauth-renewal.ts`) and the MCP refresh the host
// credential broker answers (`mcp_oauth_refresh`).
//
// * **On the refresher** (the record's `refresher` is this computer): it renews, one at a time per sign-in, through
//   the same store as before, and the stream pushes the new version at once. Before a grant it takes what its linked
//   computers hold, so a refresher that comes back never posts a token another computer already rotated.
// * **On any other computer:** it never calls a token endpoint. A seam that finds the token due, expired or refused
//   asks the refresher over the link (`link.signins.renew`, refused unless the asker is one of the person's computers:
//   runs the core, not revoked, never a phone or a browser), which renews when it is due (or at once for a refusal)
//   and pushes; the asker waits for that version, a bounded time, then pulls it. The answer carries the version's
//   writer and time, never a token.
// * **The refresher is off** (no link reaches it, relays included): a computer holding the main lease now takes the
//   role (a version naming itself, pushed) and renews; without the lease it never renews, and `renewsOn` says
//   `waiting: "off"`.
// * **Renew here instead** (`renewHere`, the person's button on a row whose refresher is off): the same takeover as the
//   lease's, without the lease: this computer takes the role and renews at once, through the single flight. A token that
//   is dead (the refresher renewed it meanwhile, or it ended) is taken nothing for: the role goes back and the answer
//   is `sign-in`. Only the person's click calls it: no timer, no retry.
// * **Hand over and quit** (`handOver`): each sign-in this computer renews goes to a linked computer that is on (the
//   main first), and that computer is asked to pull it before this one goes.
// * **A revoked refresher** (`claimFrom`, called by the door where the person revokes, not on every computer that
//   learns of it): this computer takes the role and renews each at once, so where the provider rotates tokens the
//   revoked computer's copy dies.
// * **A dead refresh token** on the refresher: it first takes what its links hold (bounded); a newer version is
//   adopted and nothing is signed out. Only with none does the sign-in end as it does today (a plugin's or an MCP
//   server's is removed, and the removal syncs; Codex keeps its record, as before).
//
// Exported: `startSignInSync(deps)`, `SignInRouter`, `SignInGate`, `signInMethods`, `SIGNIN_LINK`, `oauthMaterialGrant`.
import { join } from "node:path";
import type { CredentialStore } from "@waifucave/clover-provider-runtime";
import { refreshOauthMaterial } from "@waifucave/clover-provider-runtime";
import {
  decodeMcpOAuthTokenRecord,
  refreshMcpOAuthToken,
  toSessionMcpTokenRecord,
  type McpOAuthStore,
  type RefreshMcpOAuthTokenOptions,
  type RefreshMcpOAuthTokenResult,
} from "@waifucave/clover-agent-runtime/mcp-auth";
import { PLUGINS_METHODS } from "@waifucave/moss-protocol";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { DeviceRecord } from "../contracts/device-registry";
import type { LinkTransport } from "../contracts/link-transport";
import { handler, requireUser, type MethodHandler } from "../rpc/handler";
import { oauthKeptRef } from "../runtime-sdk/model-plugins/oauth-renewal";
import type { KeyItemId, KeyRenewsOn } from "./key-origin";
import { copiesListed, copiesOwed, formerIds } from "../devices/new-key";
import { LeftCopies } from "./left-copies";
import { isSyncComputer, RecordStream, type RecordLimits, type RecordStreamOptions } from "./record-stream";
import { keyItemOf } from "./key-items";
import { NAMED_SIGN_INS, recordedRefresherOf, SIGN_IN_FILE, SIGN_IN_PREFIX, SignInRoles, SignInSource, signInIdOf, signInRecordId, signInRefOf, type SignInRef, type SignInStores, type SignInValue } from "./sign-ins";

/** The link's own messages for the sign-ins (they never leave the link; not protocol methods). */
export const SIGNIN_LINK = {
  /** request `{id, force?, generation?, stepUpScope?}` → `{ok, outcome, by?, ts?}`: renew `id` if it is due (at once
   *  with `force`), and push it. Never a token in the answer. */
  renew: "link.signins.renew",
  /** request → `{ok, took}`: pull the sign-ins from the asker now (a hand-over before a quit). */
  pull: "link.signins.pull",
} as const;

/** A token this close to its expiry is renewed when another computer asks (the seams' own window, 60 s). */
export const SIGNIN_RENEW_BEFORE_MS = 60_000;
/** After a renewal another computer asked for, how long more asks are answered with what there is. */
export const SIGNIN_MIN_INTERVAL_MS = 30_000;

export type RenewOutcome =
  /** A newer token is here now. */
  | "renewed"
  /** Nothing to renew: what is here is current. */
  | "current"
  /** No such sign-in here, or no way to renew it here. */
  | "none"
  /** The sign-in ended (the refresh token is dead and no computer holds a newer one). */
  | "refused"
  /** The refresher is off and this computer may not take over. */
  | "off"
  | "failed";

type PluginResult = "renewed" | "none" | "refused" | "failed";

/** `renewHere`'s answer: `renewed` (a newer token is here, and unless the refresher answered, this computer renews it from
 *  now on); `sign-in` (its refresh token is dead: only signing in again helps); `failed` (nothing changed; try again). */
export type RenewHereState = "renewed" | "sign-in" | "failed";

interface RenewOpts {
  /** Renew even if the token isn't due (a 401). */
  force?: boolean;
  /** Asked by another computer (its asks are throttled and judged by expiry). */
  remote?: boolean;
  /** An MCP sign-in: the generation the asker last read. */
  generation?: number;
  stepUpScope?: string;
  /** The person's "Renew here instead": a takeover without the main lease. */
  person?: true;
}

/** A named slot's grant that posts the refresh-token grant ITSELF, through a store without `refresh`. Its ref names
 *  its own service, so the runtime's in-process single-flight (keyed on service, account and token URL) never joins
 *  it to an outer `refreshOauthMaterial` that is waiting on this very renewal. */
export function oauthMaterialGrant(o: { store: CredentialStore; tokenUrl: string; clientId: string }): (account: string) => Promise<void> {
  return async (account) => {
    await refreshOauthMaterial({ store: o.store, ref: { kind: "keychain", account, service: "moss-signins-refresher" }, tokenUrl: o.tokenUrl, clientId: o.clientId });
  };
}

export interface SignInRouterOptions {
  self: string;
  stream: Pick<RecordStream<SignInValue>, "changed" | "catchUpFrom" | "meta" | "watch">;
  source: SignInSource;
  transport: Pick<LinkTransport, "connect" | "handle" | "links" | "watch">;
  registry: { get(id: string): DeviceRecord | undefined };
  /** Whether this computer holds the main lease now (the lease coordinator's holder is this computer). */
  holdsLease(): boolean;
  /** The main lease changed (for `renewsOn`'s watchers). */
  watchLease?(fn: () => void): Unsubscribe;
  /** The main computer, for a hand-over. */
  main?(): string | null;
  /** Per named slot, its grant here (Codex: `oauthMaterialGrant`). A slot without one isn't renewed here. */
  grants?: Readonly<Record<string, (account: string) => Promise<void>>>;
  /** The MCP grant on this computer (default: the agent runtime's `refreshMcpOAuthToken`). Never this router's own
   *  `refreshMcp`: that one routes, and would call itself. */
  refreshMcp?: (opts: RefreshMcpOAuthTokenOptions) => Promise<RefreshMcpOAuthTokenResult>;
  /** The daemon's ONE MCP OAuth store. */
  mcpStore?: McpOAuthStore;
  isPluginSignIn?(pluginId: string, name: string): boolean;
  now?(): number;
  /** How long to try reaching the refresher (connect), wait for its answer, and wait for its pushed version. */
  reachMs?: number;
  askMs?: number;
  waitMs?: number;
  /** How long a refresher spends taking what its links hold before a grant, or before signing a dead token out. */
  catchUpMs?: number;
  minIntervalMs?: number;
  log?(line: string): void;
}

export class SignInRouter {
  readonly #o: SignInRouterOptions;
  readonly #running = new Map<string, Promise<RenewOutcome>>();
  readonly #renewedAt = new Map<string, number>();
  readonly #off = new Set<string>();
  readonly #before = new Map<string, string | undefined>();
  /** Sign-ins this computer is taking over from an unreachable refresher, and from which one: kept only if the grant
   *  gives a new token, else the role goes back (that computer may hold a newer sign-in). */
  readonly #tentative = new Map<string, string>();
  /** A takeover whose grant was refused, with the items it was refused for: not tried again until they change. */
  readonly #failedTakeover = new Map<string, string | undefined>();
  /** Sign-ins whose grant here just met a dead refresh token (for `renewHere`'s answer). */
  readonly #dead = new Set<string>();
  /** A takeover that met a dead refresh token, with the items it met it for: the person's click doesn't post them again. */
  readonly #deadTakeover = new Map<string, string | undefined>();
  readonly #watchers = new Set<() => void>();
  readonly #offs: Unsubscribe[] = [];
  /** MCP token accounts whose removal waits for the dead-token check (a routed refresh is in flight). */
  readonly #holdRemove = new Set<string>();
  readonly #removeHeld = new Set<string>();
  readonly #wrapped = new WeakMap<McpOAuthStore, McpOAuthStore>();
  #pluginGrant: ((pluginId: string, secret: string) => Promise<PluginResult>) | undefined;
  #closed = false;
  #revoked = false;

  constructor(o: SignInRouterOptions) {
    this.#o = o;
    const t = o.transport;
    this.#offs.push(t.handle(SIGNIN_LINK.renew, (p, from) => this.#onAsk(p, from)));
    this.#offs.push(t.handle(SIGNIN_LINK.pull, async (_p, from) => {
      if (!this.#isComputer(from)) throw new ContractError("refused", "only a paired environment asks");
      return { ok: true, took: await o.stream.catchUpFrom(from) };
    }));
    this.#offs.push(t.watch(() => this.#emit()));
    this.#offs.push(o.stream.watch(() => this.#emit()));
    if (o.watchLease) this.#offs.push(o.watchLease(() => this.#emit()));
  }

  /** A plugin sign-in's grant here (`OAuthRenewal.renewHere`); set once the renewal exists. */
  setPluginGrant(fn: ((pluginId: string, secret: string) => Promise<PluginResult>) | undefined): void {
    this.#pluginGrant = fn;
  }

  // ---- the seams ----

  /** Whether a named slot is a synced sign-in (its renewal goes through `renewAccount`). */
  handles(account: string): boolean {
    return NAMED_SIGN_INS.includes(account);
  }

  /** Seams (a) and (b): `credentialRefreshers`' entry for a sign-in slot, and the internal jobs' `store.refresh`.
   *  Resolves when there may be newer material (the caller re-reads); throws when none can come now. */
  async renewAccount(account: string, o: { force?: boolean } = {}): Promise<void> {
    if (!this.handles(account)) return;
    const r = await this.renew(signInIdOf({ kind: "named", account }), { force: o.force ?? true });
    if (r === "off") throw new ContractError("offline", `${account} renews on another environment, which is off`);
    if (r === "failed") throw new ContractError("failed", `${account} wasn't renewed`);
  }

  /** Seam (c): `OAuthRenewal`'s route. `here` is the grant on this computer. */
  async routePlugin(pluginId: string, secret: string, here: () => Promise<PluginResult>): Promise<PluginResult> {
    const id = signInIdOf({ kind: "plugin", pluginId, secret });
    const r = await this.#route(id, { force: true }, here);
    // `current`: the refresher holds a token that is still good, and it is here now.
    return r === "renewed" || r === "current" ? "renewed" : r === "none" ? "none" : r === "refused" ? "refused" : "failed";
  }

  /** `OAuthRenewal`'s check before it signs a dead token out: a computer that holds a newer version wins. */
  async adoptNewerPlugin(pluginId: string, secret: string): Promise<boolean> {
    const id = signInIdOf({ kind: "plugin", pluginId, secret });
    if (await this.adoptNewer(id)) return true;
    // Taking over, the unreachable refresher may hold a newer sign-in: keep this one (the takeover is undone).
    return this.#tentative.has(id);
  }

  /** Seam (d): the host credential broker's MCP refresh (`HostCredentialDeps.refreshMcp`). */
  async refreshMcp(opts: RefreshMcpOAuthTokenOptions): Promise<RefreshMcpOAuthTokenResult> {
    const id = signInIdOf({ kind: "mcp", account: opts.account });
    const stored = await this.#mcpGeneration(id);
    if (opts.generation !== undefined && stored !== undefined && stored > opts.generation && opts.stepUpScope === undefined) return { ok: true, generation: stored };
    const r = await this.#route(id, { force: true, ...(opts.generation !== undefined ? { generation: opts.generation } : {}), ...(opts.stepUpScope !== undefined ? { stepUpScope: opts.stepUpScope } : {}) });
    const now = await this.#mcpGeneration(id);
    if (opts.stepUpScope !== undefined) return { ok: false, reason: "needs_auth" };
    if (now !== undefined && (r === "renewed" || r === "current") && (opts.generation === undefined || now > opts.generation)) return { ok: true, generation: now };
    if (r === "refused" || now === undefined) return { ok: false, reason: "needs_auth" };
    return { ok: false, reason: "transient" };
  }

  /** The daemon's MCP OAuth store as every in-process reader should see it (one instance per store): on a computer
   *  that doesn't renew a sign-in, its refresh token reads as the host-held marker, so no in-process refresh (the
   *  `mcp.list` probe's) ever posts it, and a token near its expiry is first renewed on the refresher. A removal the
   *  dead-token check is deciding waits for it. */
  mcpStore(base: McpOAuthStore): McpOAuthStore {
    const hit = this.#wrapped.get(base);
    if (hit) return hit;
    const wrapped: McpOAuthStore = {
      read: async (account) => {
        const raw = await base.read(account);
        if (raw === null) return raw;
        const ref = signInRefOf(`named:${account}`);
        if (ref?.kind !== "mcp") return raw;
        const id = signInIdOf(ref);
        const r = this.#o.source.refresherOf(id);
        if (r === undefined || r === this.#o.self) return raw;
        let current = raw;
        try {
          const rec = decodeMcpOAuthTokenRecord(raw);
          if (rec.refreshToken !== undefined && rec.expiresAt !== undefined && rec.expiresAt - this.#now() <= SIGNIN_RENEW_BEFORE_MS) {
            await this.renew(id, { force: false }).catch(() => "failed");
            current = (await base.read(account)) ?? raw;
          }
          return this.#o.source.refresherOf(id) === this.#o.self ? current : toSessionMcpTokenRecord(current);
        } catch {
          return current;
        }
      },
      write: (account, value) => base.write(account, value),
      remove: async (account) => {
        if (this.#holdRemove.has(account)) {
          this.#removeHeld.add(account);
          return;
        }
        await base.remove(account);
      },
    };
    this.#wrapped.set(base, wrapped);
    return wrapped;
  }

  // ---- the rules ----

  /** Renews `id` through its refresher (see the header). */
  renew(id: string, opts: RenewOpts = {}): Promise<RenewOutcome> {
    return this.#route(id, opts);
  }

  /** The person's "Renew here instead" (`signins.renewHere`): this computer takes the role from a refresher that can't be
   *  reached, by the lease takeover's path without the lease, and renews at once. A renewal of `id` already in the air
   *  finishes first; this one never joins it (it may be a seam's, answered "off"). */
  async renewHere(id: string): Promise<RenewHereState> {
    if (this.#closed || !signInRefOf(id)) return "failed";
    // Waits, then starts in the same tick it sees none running, so nothing slips in between.
    while (this.#running.has(id)) await this.#running.get(id)!.catch(() => undefined);
    this.#dead.delete(id);
    const o = await this.#route(id, { force: true, person: true });
    const dead = this.#dead.delete(id);
    this.#emit();
    this.#log(`${id}: renewing here, as the person asked: ${o}${dead ? " (its refresh token is dead)" : ""}`);
    if (o === "renewed" || o === "current") return "renewed";
    return o === "refused" || dead ? "sign-in" : "failed";
  }

  /** Takes what the linked computers hold (bounded) and says whether `id` changed from what it was before this
   *  renewal began. */
  async adoptNewer(id: string): Promise<boolean> {
    const before = this.#before.has(id) ? this.#before.get(id) : textOf(await this.#o.source.peek(id).catch(() => undefined));
    await this.#bounded(this.#pullAll(), this.#o.catchUpMs ?? 5_000);
    const after = textOf(await this.#o.source.peek(id).catch(() => undefined));
    const adopted = after !== undefined && after !== before;
    if (adopted) this.#log(`${id}: a newer sign-in from another environment was adopted`);
    return adopted;
  }

  /** Hand over and quit: each sign-in this computer renews goes to a linked computer that is on (the main first). */
  async handOver(): Promise<{ id: string; to: string }[]> {
    if (this.#revoked) return [];
    const mine = this.#o.source.ids().filter((id) => this.#o.source.refresherOf(id) === this.#o.self);
    if (mine.length === 0) return [];
    const up = this.#o.transport.links().filter((l) => l.up && this.#isComputer(l.peer)).map((l) => l.peer).sort();
    if (up.length === 0) {
      this.#log("no environment of the person's is on; the sign-ins stay renewed here");
      return [];
    }
    const main = this.#o.main?.() ?? null;
    const to = main !== null && up.includes(main) ? main : up[0]!;
    const out: { id: string; to: string }[] = [];
    for (const id of mine) {
      // A grant in the air finishes first, so the computer taking over gets the token it gave, never the one it spent.
      await this.#settled(id);
      if (!(await this.#o.source.assign(id, to))) continue;
      // One that started before the role moved finishes before the version naming the new refresher is made.
      await this.#settled(id);
      await this.#o.stream.changed(id);
      out.push({ id, to });
    }
    try {
      const link = await this.#o.transport.connect(to);
      await link.request(SIGNIN_LINK.pull, {}, { timeoutMs: this.#o.askMs ?? 15_000 });
    } catch (e) {
      this.#log(`handing the sign-ins to ${to}: it didn't pull them (${errCode(e)}); it takes them when the two are linked again`);
    }
    this.#log(`handed ${out.length} sign-in(s) to ${to}`);
    this.#emit();
    return out;
  }

  /** The person revoked `device` here: this computer takes each sign-in it renewed and renews it at once. */
  async claimFrom(device: string): Promise<string[]> {
    if (this.#revoked) return [];
    const theirs = this.#o.source.ids().filter((id) => this.#o.source.refresherOf(id) === device);
    const out: string[] = [];
    for (const id of theirs) {
      await this.#settled(id);
      if (!(await this.#o.source.assign(id, this.#o.self))) continue;
      await this.#o.stream.changed(id);
      out.push(id);
      // Through the single-flight, so a seam asking at the same moment joins this grant.
      const r = await this.#route(id, { force: true });
      this.#log(`${id}: renewed here after its refresher was revoked (${r})`);
    }
    this.#emit();
    return out;
  }

  /** Which computer renews a sign-in (`KeyOrigins.renewsOn`). */
  renewsOn(item: KeyItemId): KeyRenewsOn | undefined {
    const id = signInRecordId(item, this.#o.isPluginSignIn);
    if (id === undefined) return undefined;
    const r = this.#o.source.refresherOf(id);
    if (r === undefined) return undefined;
    // A slot no computer has a grant for (xAI today) is renewed nowhere: no "Renews on" for it.
    const ref = signInRefOf(id);
    if (ref?.kind === "named" && this.#o.grants?.[ref.account] === undefined) return undefined;
    if (r === this.#o.self) return { computer: this.#nameOf(r), self: true };
    const off = !this.#linkUp(r) && (!this.#o.holdsLease() || this.#off.has(id));
    // Off: the row's "Renew here instead" names the sign-in back by its record id.
    return { computer: this.#nameOf(r), self: false, ...(off ? { waiting: "off" as const, id } : {}) };
  }

  /** Called whenever `renewsOn` may answer differently. */
  watch(fn: () => void): Unsubscribe {
    this.#watchers.add(fn);
    return () => this.#watchers.delete(fn);
  }

  /** This computer was removed from the person's devices: no computer asks it, it asks no one, and it renews (with its own
   *  grant, never a takeover) only the sign-ins it renews itself. Its stream is closed by the caller. */
  revoked(): void {
    if (this.#closed || this.#revoked) return;
    this.#revoked = true;
    for (const off of this.#offs.splice(0)) off();
    this.#emit();
  }

  close(): void {
    this.#closed = true;
    for (const off of this.#offs.splice(0)) off();
    this.#watchers.clear();
  }

  // ---- routing ----

  /** One renewal per sign-in at a time on this computer, whoever asks (a step-up included: it posts no grant, and two
   *  renewals of one sign-in must never post the same refresh token). */
  #route(id: string, opts: RenewOpts, here?: () => Promise<PluginResult>, depth = 0): Promise<RenewOutcome> {
    const key = id;
    const running = this.#running.get(key);
    if (running) return running;
    const run = this.#routeOnce(id, opts, here, depth).finally(() => this.#running.delete(key));
    this.#running.set(key, run);
    return run;
  }

  async #routeOnce(id: string, opts: RenewOpts, here: (() => Promise<PluginResult>) | undefined, depth: number): Promise<RenewOutcome> {
    if (this.#closed || !signInRefOf(id)) return "none";
    if (this.#revoked) {
      // Removed from the person's devices: only a sign-in this computer renews itself is renewed, here and never asked of
      // another computer; a removed one has no role left, so it is "none".
      if (this.#o.source.refresherOf(id) !== this.#o.self) return "none";
      const o = await this.#here(id, opts, here);
      return o === "moved" ? "failed" : o;
    }
    let r = this.#o.source.refresherOf(id);
    if (r === undefined) {
      // Held here but not looked at yet: the look names its refresher (this computer, for a sign-in made here).
      await this.#o.stream.changed(id);
      r = this.#o.source.refresherOf(id);
      if (r === undefined) return "none";
    }
    if (r === this.#o.self) {
      const o = await this.#here(id, opts, here);
      if (o !== "moved") return o;
      return depth < 1 ? this.#routeOnce(id, opts, here, depth + 1) : "failed";
    }
    const asked = await this.#ask(r, id, opts);
    if (asked === "unreachable") {
      // The person's click takes over without the lease; nothing else does.
      if (opts.person !== true && !this.#o.holdsLease()) return this.#markOff(id);
      // A revoked refresher's sign-ins are the revoking computer's to claim (`claimFrom`), never a takeover's.
      if (!isSyncComputer(this.#o.registry.get(r))) {
        this.#log(`${id}: its refresher was revoked; the environment that revoked it renews it`);
        return "failed";
      }
      const items = textOf(await this.#o.source.peek(id));
      // A takeover already refused for these items isn't tried again on its own. The person's click tries again after a
      // failure, but never posts a refresh token a takeover found dead.
      if (opts.person !== true && this.#failedTakeover.has(id) && this.#failedTakeover.get(id) === items) return this.#markOff(id);
      if (opts.person === true && this.#deadTakeover.has(id) && this.#deadTakeover.get(id) === items) {
        this.#dead.add(id);
        return this.#markOff(id);
      }
      this.#log(opts.person === true
        ? `${id}: its refresher can't be reached; the person asked this environment to renew it, from now on`
        : `${id}: its refresher can't be reached; this environment holds the main lease and renews it from now on`);
      if (!(await this.#o.source.assign(id, this.#o.self))) return "none";
      this.#tentative.set(id, r);
      try {
        const o = await this.#here(id, { ...opts, force: true }, here);
        if (o !== "off") this.#clearOff(id);
        return o === "moved" ? "failed" : o;
      } finally {
        this.#tentative.delete(id);
      }
    }
    this.#clearOff(id);
    if (asked === "not_refresher") return depth < 1 ? this.#routeOnce(id, opts, here, depth + 1) : "failed";
    return asked;
  }

  /** Renews on this computer, the refresher. `moved`: the role went to another computer meanwhile. */
  async #here(id: string, opts: RenewOpts, given?: () => Promise<PluginResult>): Promise<RenewOutcome | "moved"> {
    const ref = signInRefOf(id)!;
    // A refresher that was away first takes what its links hold: a newer token family elsewhere wins.
    if (!this.#revoked && this.#o.transport.links().some((l) => l.up && this.#isComputer(l.peer))) {
      await this.#bounded(this.#pullAll(), this.#o.catchUpMs ?? 5_000);
      if (this.#o.source.refresherOf(id) !== this.#o.self) return "moved";
    }
    const parts = await this.#o.source.peek(id);
    if (parts === undefined) return "none";
    if (opts.remote) {
      if (ref.kind === "mcp" && opts.generation !== undefined && opts.stepUpScope === undefined) {
        const g = generationOf(parts.a);
        if (g !== undefined && g > opts.generation) return "current";
      }
      if (!opts.force && !this.#due(ref, parts)) return "current";
      if ((this.#renewedAt.get(id) ?? -Infinity) + (this.#o.minIntervalMs ?? SIGNIN_MIN_INTERVAL_MS) > this.#now() && opts.stepUpScope === undefined) return "current";
    }
    const before = textOf(parts);
    this.#before.set(id, before);
    // What this grant meets is its own (a flag an earlier grant left would misread it).
    this.#dead.delete(id);
    let outcome: RenewOutcome;
    try {
      outcome = await this.#grant(ref, id, opts, given);
    } finally {
      this.#before.delete(id);
    }
    const from = this.#tentative.get(id);
    if (from !== undefined) {
      const after = textOf(await this.#o.source.peek(id).catch(() => undefined));
      if (outcome !== "renewed" || after === before) {
        // A plugin's grant answers "renewed" with nothing new only when its token was dead (the takeover kept it).
        if (ref.kind === "plugin" && outcome === "renewed") this.#dead.add(id);
        // The takeover gave no new token: the role goes back unannounced (no version of this computer's), and this
        // token isn't posted again until the items change.
        await this.#o.source.assign(id, from);
        this.#failedTakeover.set(id, after);
        if (this.#dead.has(id)) this.#deadTakeover.set(id, after);
        else this.#deadTakeover.delete(id);
        this.#log(`${id}: taking it over gave no new token; it waits for its refresher`);
        outcome = this.#markOff(id);
      } else {
        this.#failedTakeover.delete(id);
        this.#deadTakeover.delete(id);
      }
    }
    await this.#o.stream.changed(id);
    if (outcome === "renewed") this.#renewedAt.set(id, this.#now());
    return outcome;
  }

  async #grant(ref: SignInRef, id: string, opts: RenewOpts, given?: () => Promise<PluginResult>): Promise<RenewOutcome> {
    if (ref.kind === "named") {
      const grant = this.#o.grants?.[ref.account];
      if (grant === undefined) return "none";
      try {
        await grant(ref.account);
        return "renewed";
      } catch (e) {
        // Any refused grant: a computer holding a newer version wins. Codex signs nothing out on a refusal (as before).
        if (await this.adoptNewer(id)) return "renewed";
        if (refreshTokenDeadError(e)) this.#dead.add(id);
        this.#log(`${id}: renewing failed (${errCode(e)})`);
        return "failed";
      }
    }
    if (ref.kind === "plugin") {
      const grant = given ?? (this.#pluginGrant ? () => this.#pluginGrant!(ref.pluginId, ref.secret) : undefined);
      if (grant === undefined) return "none";
      const r = await grant();
      return r === "renewed" ? "renewed" : r === "none" ? "none" : r === "refused" ? "refused" : "failed";
    }
    const base = this.#o.mcpStore;
    if (base === undefined) return "none";
    const store = this.mcpStore(base);
    const before = await this.#mcpGeneration(id);
    this.#holdRemove.add(ref.account);
    this.#removeHeld.delete(ref.account);
    let res: RefreshMcpOAuthTokenResult;
    try {
      res = await (this.#o.refreshMcp ?? refreshMcpOAuthToken)({
        account: ref.account, store,
        ...(opts.generation !== undefined && !opts.remote ? { generation: opts.generation } : {}),
        ...(opts.stepUpScope !== undefined ? { stepUpScope: opts.stepUpScope } : {}),
      });
    } finally {
      this.#holdRemove.delete(ref.account);
    }
    const dead = this.#removeHeld.delete(ref.account);
    if (res.ok) return before !== undefined && res.generation <= before ? "current" : "renewed";
    if (dead) {
      if (await this.adoptNewer(id)) return "renewed";
      // Taking over, the unreachable refresher may hold a newer sign-in: nothing is signed out.
      if (this.#tentative.has(id)) {
        this.#dead.add(id);
        return "failed";
      }
      await base.remove(ref.account);
      return "refused";
    }
    // The service no longer knows this app, or nothing is left to renew with: only a new sign-in helps, though nothing was removed.
    if (res.reason === "needs_auth" && opts.stepUpScope === undefined && !this.#tentative.has(id)) {
      const now = await this.#mcpGeneration(id);
      return now !== undefined && before !== undefined && now > before ? "renewed" : "refused";
    }
    return "failed";
  }

  /** Asks the refresher; `unreachable` when no link reaches it. */
  async #ask(peer: string, id: string, opts: RenewOpts): Promise<RenewOutcome | "unreachable" | "not_refresher"> {
    if (!this.#isComputer(peer)) return "unreachable";
    const before = textOf(await this.#o.source.peek(id));
    let link;
    try {
      link = await this.#reach(peer);
    } catch {
      return "unreachable";
    }
    let reply: { ok?: unknown; outcome?: unknown; reason?: unknown; by?: unknown; ts?: unknown };
    try {
      reply = await link.request<typeof reply>(SIGNIN_LINK.renew, {
        id, force: opts.force === true,
        ...(opts.generation !== undefined ? { generation: opts.generation } : {}),
        ...(opts.stepUpScope !== undefined ? { stepUpScope: opts.stepUpScope } : {}),
      }, { timeoutMs: this.#o.askMs ?? 45_000 });
    } catch (e) {
      if (errCode(e) === "offline") return "unreachable";
      this.#log(`${id}: asking ${peer} to renew it failed (${errCode(e)})`);
      return "failed";
    }
    if (reply?.ok === false && reply.reason === "not_refresher") {
      // The role moved: take what it holds, and route again.
      await this.#bounded(this.#o.stream.catchUpFrom(peer), this.#o.waitMs ?? 10_000);
      return "not_refresher";
    }
    // The version it holds now reaches this computer by its push; if it doesn't in time, it is pulled.
    const by = typeof reply?.by === "string" ? reply.by : undefined;
    const ts = typeof reply?.ts === "number" ? reply.ts : undefined;
    const arrived = () => {
      const m = this.#o.stream.meta(id);
      return by !== undefined && m !== undefined && m.by === by && m.ts === ts;
    };
    if (!(by !== undefined && (await this.#until(arrived, this.#o.waitMs ?? 10_000)))) {
      await this.#bounded(this.#o.stream.catchUpFrom(peer), this.#o.waitMs ?? 10_000);
    }
    const after = textOf(await this.#o.source.peek(id));
    if (after === undefined) return before === undefined ? "none" : "refused";
    if (after !== before) return "renewed";
    return reply?.outcome === "failed" || reply?.ok !== true ? "failed" : "current";
  }

  async #onAsk(p: unknown, from: string): Promise<unknown> {
    if (!this.#isComputer(from)) throw new ContractError("refused", "only a paired environment asks");
    const q = (p ?? {}) as { id?: unknown; force?: unknown; generation?: unknown; stepUpScope?: unknown };
    if (typeof q.id !== "string" || !signInRefOf(q.id)) throw new ContractError("invalid", "link.signins.renew: bad params");
    const id = q.id;
    const meta = () => {
      const m = this.#o.stream.meta(id);
      return m ? { by: m.by, ts: m.ts } : {};
    };
    if (this.#o.source.refresherOf(id) !== this.#o.self) return { ok: false, reason: "not_refresher", ...meta() };
    const opts: RenewOpts = {
      remote: true,
      force: q.force === true,
      ...(typeof q.generation === "number" && Number.isSafeInteger(q.generation) ? { generation: q.generation } : {}),
      ...(typeof q.stepUpScope === "string" && q.stepUpScope.length <= 1_000 ? { stepUpScope: q.stepUpScope } : {}),
    };
    const key = id;
    let outcome: RenewOutcome | "moved";
    const running = this.#running.get(key);
    if (running) outcome = await running;
    else {
      const run = this.#here(id, opts).then((o) => (o === "moved" ? "failed" : o)).finally(() => this.#running.delete(key));
      this.#running.set(key, run);
      outcome = await run;
    }
    if (this.#o.source.refresherOf(id) !== this.#o.self) return { ok: false, reason: "not_refresher", ...meta() };
    return { ok: outcome !== "failed", outcome, ...meta() };
  }

  // ---- helpers ----

  #due(ref: SignInRef, parts: { a: string; b?: string }): boolean {
    const expiresAt = expiryOf(ref, parts);
    return expiresAt === undefined || expiresAt - this.#now() <= SIGNIN_RENEW_BEFORE_MS;
  }

  async #mcpGeneration(id: string): Promise<number | undefined> {
    const parts = await this.#o.source.peek(id).catch(() => undefined);
    return parts === undefined ? undefined : generationOf(parts.a);
  }

  async #reach(peer: string): Promise<{ request<R>(method: string, params: unknown, opts?: { timeoutMs?: number }): Promise<R> }> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.#o.reachMs ?? 3_000);
    try {
      return await this.#o.transport.connect(peer, { signal: abort.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  #until(cond: () => boolean, ms: number): Promise<boolean> {
    if (cond()) return Promise.resolve(true);
    return new Promise((resolve) => {
      let off: Unsubscribe = () => undefined;
      const timer = setTimeout(() => {
        off();
        resolve(false);
      }, ms);
      off = this.#o.stream.watch(() => {
        if (!cond()) return;
        clearTimeout(timer);
        off();
        resolve(true);
      });
    });
  }

  async #bounded<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([p.catch(() => undefined), new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), ms); })]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Pulls from every linked computer what it holds beyond this one (never a scan first: a role being tried out
   *  here, a takeover, must not become a version of this computer's before its grant gives a new token). */
  async #pullAll(): Promise<number> {
    const peers = this.#o.transport.links().filter((l) => l.up && this.#isComputer(l.peer)).map((l) => l.peer);
    const counts = await Promise.all(peers.map((p) => this.#o.stream.catchUpFrom(p).catch(() => 0)));
    return counts.reduce((a, b) => a + b, 0);
  }

  /** Waits for every renewal of `id` running on this computer. */
  async #settled(id: string): Promise<void> {
    for (;;) {
      const running = this.#running.get(id);
      if (running === undefined) return;
      await running.catch(() => undefined);
    }
  }

  #markOff(id: string): "off" {
    if (!this.#off.has(id)) {
      this.#off.add(id);
      this.#log(`${id}: its refresher can't be reached and this environment may not renew it; not renewed`);
      this.#emit();
    }
    return "off";
  }

  #clearOff(id: string): void {
    if (this.#off.delete(id)) this.#emit();
  }

  #isComputer(id: string): boolean {
    return id !== this.#o.self && isSyncComputer(this.#o.registry.get(id));
  }

  #linkUp(peer: string): boolean {
    return this.#o.transport.links().some((l) => l.peer === peer && l.up);
  }

  #nameOf(id: string): string {
    const d = this.#o.registry.get(id);
    return d?.computer ?? d?.name ?? id;
  }

  #now(): number {
    return this.#o.now?.() ?? Date.now();
  }

  #emit(): void {
    for (const fn of this.#watchers) {
      try {
        fn();
      } catch {
        // A watcher's failure is its own.
      }
    }
  }

  #log(line: string): void {
    this.#o.log?.(`[signins] ${line}`);
  }
}

/** The items' text, to see whether a sign-in changed (in memory only). */
function textOf(parts: { a: string; b?: string; c?: string } | undefined): string | undefined {
  return parts === undefined ? undefined : JSON.stringify([parts.a, parts.b ?? null, parts.c ?? null]);
}

function generationOf(raw: string): number | undefined {
  try {
    return decodeMcpOAuthTokenRecord(raw).generation;
  } catch {
    return undefined;
  }
}

/** A sign-in's expiry (epoch ms), from what it stores: the slot's material, the plugin's renewal material, the MCP
 *  token record. */
function expiryOf(ref: SignInRef, parts: { a: string; b?: string }): number | undefined {
  try {
    if (ref.kind === "mcp") return decodeMcpOAuthTokenRecord(parts.a).expiresAt;
    const text = ref.kind === "plugin" ? parts.b : parts.a;
    if (text === undefined) return undefined;
    const v = JSON.parse(text) as { expiresAt?: unknown };
    return typeof v.expiresAt === "number" && Number.isFinite(v.expiresAt) ? v.expiresAt : undefined;
  } catch {
    return undefined;
  }
}

/** A named slot's grant met a dead refresh token: the token endpoint answered 401, or 400 `invalid_grant` (the provider
 *  runtime's `CredentialResolutionError` says only the status, in its message). Read for `renewHere`'s answer alone. */
function refreshTokenDeadError(e: unknown): boolean {
  const x = e as { status?: unknown; oauthError?: unknown } | undefined;
  if (x?.status === 401 || (x?.status === 400 && x.oauthError === "invalid_grant")) return true;
  return e instanceof Error && /\bfailed with HTTP 40[01]\b/.test(e.message);
}

/** An error's code or class: never its message, which could carry what a token endpoint sent. */
function errCode(e: unknown): string {
  const code = (e as { code?: unknown } | undefined)?.code;
  if (typeof code === "string" && code.length <= 64) return code;
  return e instanceof Error ? e.name : "error";
}

export interface SignInSyncDeps {
  /** The MOSS home: `sync/sign-ins.json` (the stream's versions) and `sync/sign-in-roles.json` there. */
  home: string;
  self: string;
  key: { sign(data: Uint8Array): Uint8Array };
  stores: SignInStores;
  transport: Pick<LinkTransport, "connect" | "handle" | "links" | "watch">;
  registry: RecordStreamOptions<SignInValue>["registry"];
  /** The shared clock (§6.4). */
  now(): number;
  holdsLease(): boolean;
  watchLease?(fn: () => void): Unsubscribe;
  main?(): string | null;
  grants?: SignInRouterOptions["grants"];
  refreshMcp?: SignInRouterOptions["refreshMcp"];
  isPluginSignIn?(pluginId: string, name: string): boolean;
  /** The sign-ins the stores can't list (the configured MCP servers' `named:mcp-oauth:<id>`, the installed plugins'
   *  `plugin:<id>:<secret>`). */
  more?(): string[] | Promise<string[]>;
  scanEveryMs?: number;
  limits?: Partial<RecordLimits>;
  timeouts?: Pick<SignInRouterOptions, "reachMs" | "askMs" | "waitMs" | "catchUpMs" | "minIntervalMs">;
  log?(line: string): void;
}

export interface SignInSync {
  stream: RecordStream<SignInValue>;
  source: SignInSource;
  router: SignInRouter;
  /** For `KeyOrigins`: `renewsOn` and its watch (lane KS1's `RenewsOnSource`). */
  renewsOn(item: KeyItemId): KeyRenewsOn | undefined;
  watch(fn: () => void): Unsubscribe;
  /** The sign-ins this computer holds through the stream (current, not removed), by name: for the rotation list, with no
   *  store read. */
  heldItems(): KeyItemId[];
  /** This computer was removed from the person's devices: every sign-in that another computer ever wrote a version of
   *  is removed here, with what renews it; one only this computer ever wrote is kept. The records are forgotten and the
   *  stream and the router are closed BEFORE any item is removed, so no removal makes a version for another computer to
   *  take. Returns the sign-ins removed (the MCP ones by their token). Called again, it removes what the last call couldn't. */
  revokedBy(peer?: string): Promise<KeyItemId[]>;
  /** The copies still to remove here after such a removal, from before this start too. */
  left: { owed(): boolean; remove(): Promise<KeyItemId[]> };
  close(): void;
}

/** Starts the sign-in stream and its router. */
export async function startSignInSync(deps: SignInSyncDeps): Promise<SignInSync> {
  const roles = new SignInRoles(deps.home, deps.stores.contract);
  const source = new SignInSource({
    self: deps.self,
    stores: deps.stores,
    roles,
    ...(deps.more ? { more: deps.more } : {}),
    onRole: () => emitRole(),
    ...(deps.log ? { log: deps.log } : {}),
  });
  let revoked = false;
  let gaveUp = false;
  const roleWatchers = new Set<() => void>();
  const emitRole = () => {
    for (const fn of roleWatchers) {
      try {
        fn();
      } catch {
        // its own
      }
    }
  };
  const left: LeftCopies = new LeftCopies({
    file: join(deps.home, "sync", "sign-ins-left.json"), pairingOf: (peer) => deps.registry.get(peer)?.addedAt,
    digest: async (id) => {
      const [parts, refresher] = [await source.peek(id), source.refresherOf(id)];
      if (parts === undefined) return undefined;
      // With no refresher recorded it is no copy the stream wrote.
      return refresher === undefined ? "" : stream.digest(source.encode({ refresher, ...parts }));
    },
    // Its recorded refresher goes with the removal, so what is left is told by its parts alone.
    found: async (id) => {
      const p = await source.peek(id);
      return p === undefined ? undefined : stream.digest(JSON.stringify([p.a, p.b ?? null, p.c ?? null]));
    },
    remove: (id) => source.removeAll(id),
    held: (id) => stream.meta(id)?.deleted === false,
    nameOf: (id) => `a ${signInRefOf(id)?.kind ?? "sign-in"} sign-in`,
    ...(deps.log ? { log: (line: string) => deps.log!(`[signins] ${line}`) } : {}),
  });
  const removeLeft = async (): Promise<KeyItemId[]> => {
    await roles.ready();
    return (await left.remove()).map(keyItemOf).filter((i): i is KeyItemId => i !== undefined);
  };
  // Judged on every computer that ever wrote a version, not on the last writer: a renewal, a takeover or a hand-over by another computer makes it that
  // computer's last version.
  const copy = (writers: readonly string[], id: string) => signInRefOf(id) !== undefined && !(writers.length > 0 && writers.every((w) => w === deps.self));
  const stream: RecordStream<SignInValue> = await RecordStream.start<SignInValue>({
    home: deps.home, prefix: SIGN_IN_PREFIX, fileName: SIGN_IN_FILE, self: deps.self, key: deps.key, store: deps.stores.contract,
    transport: deps.transport, registry: deps.registry, now: deps.now, source, leftBehind: (id, mac) => left.has(id, mac),
    loaded: async (records) => {
      await roles.ready();
      // This computer was removed, and nobody wrote down yet which sign-ins are the others': before any is offered.
      const owed = copiesOwed(deps.home, "signIns");
      if (owed !== undefined) {
        await records.letGo((id) => copy(records.writers(id), id), (items) => left.keep(owed.by ?? "", items));
        copiesListed(deps.home, "signIns");
      }
      // (A copy that is still to go is known by the refresher it came with.)
      roles.renamed(formerIds(deps.home), deps.self, (id) => left.lists(id));
    },
    ...(deps.scanEveryMs !== undefined ? { scanEveryMs: deps.scanEveryMs } : {}),
    ...(deps.limits ? { limits: deps.limits } : {}),
    ...(deps.log ? { log: deps.log } : {}),
  });
  const router = new SignInRouter({
    self: deps.self, stream, source, transport: deps.transport, registry: deps.registry, holdsLease: deps.holdsLease,
    ...(deps.watchLease ? { watchLease: deps.watchLease } : {}),
    ...(deps.main ? { main: deps.main } : {}),
    ...(deps.grants ? { grants: deps.grants } : {}),
    ...(deps.refreshMcp ? { refreshMcp: deps.refreshMcp } : {}),
    ...(deps.stores.mcp ? { mcpStore: deps.stores.mcp } : {}),
    ...(deps.isPluginSignIn ? { isPluginSignIn: deps.isPluginSignIn } : {}),
    now: deps.now,
    ...deps.timeouts,
    ...(deps.log ? { log: deps.log } : {}),
  });
  // What is signed in or out here reaches the stream at once (a scan every so often catches anything else).
  const offs: Unsubscribe[] = [];
  const look = (id: string | undefined) => {
    if (id !== undefined) void stream.changed(id);
  };
  if (deps.stores.named.onChange) offs.push(deps.stores.named.onChange((name) => look(signInRecordId({ store: "named", name }))));
  if (deps.stores.mcp?.onChange) offs.push(deps.stores.mcp.onChange((account) => look(signInRecordId({ store: "named", name: account }))));
  if (deps.stores.contract.watch) {
    offs.push(deps.stores.contract.watch((c) => {
      if ("status" in c) {
        if (c.status.state !== "locked") void stream.scan();
        return;
      }
      const ref = c.meta.ref;
      if (ref.owner.kind === "plugin") look(signInRecordId({ store: "plugin", pluginId: ref.owner.pluginId, name: ref.name }, deps.isPluginSignIn));
      else if (ref.owner.kind === "device" && ref.name.startsWith("plugin-oauth:")) {
        // A plugin sign-in's renewal material: its record, among the plugin sign-ins held here.
        for (const id of source.ids()) {
          const s = signInRefOf(id);
          if (s?.kind === "plugin" && oauthKeptRef(s.pluginId, s.secret).name === ref.name) look(id);
        }
      }
    }));
  }
  const r = router;
  const s = stream;
  const revokedBy = async (peer = ""): Promise<KeyItemId[]> => {
    revoked = true;
    for (const off of offs.splice(0)) off();
    r.revoked();
    if (!gaveUp) {
      gaveUp = await s.leave((id) => copy(s.writers(id), id), (items) => left.keep(peer, items));
      if (!gaveUp) return [];
      copiesListed(deps.home, "signIns");
      s.close();
    }
    return removeLeft();
  };
  return {
    stream: s,
    source,
    router: r,
    renewsOn: (item) => r.renewsOn(item),
    watch(fn) {
      roleWatchers.add(fn);
      const off = r.watch(fn);
      return () => {
        roleWatchers.delete(fn);
        off();
      };
    },
    revokedBy,
    left: {
      owed: () => left.size > 0 || (revoked && !gaveUp) || copiesOwed(deps.home, "signIns") !== undefined,
      // (Noted since the records were read: this run was removed.)
      remove: async () => {
        const owed = copiesOwed(deps.home, "signIns");
        if (owed !== undefined && !(await s.load())) return [];
        const still = copiesOwed(deps.home, "signIns");
        return still === undefined ? removeLeft() : revokedBy(still.by ?? "");
      },
    },
    heldItems() {
      const out: KeyItemId[] = [];
      for (const id of s.ids()) {
        const item = keyItemOf(id);
        if (item && signInRefOf(id) && s.meta(id)?.deleted === false) out.push(item);
      }
      return out;
    },
    close() {
      for (const off of offs.splice(0)) off();
      r.close();
      s.close();
      roleWatchers.clear();
    },
  };
}

/** How long a renewal seam waits for the sign-in sync, from the daemon's start, before it goes by the recorded roles. */
export const SIGNIN_GATE_WAIT_MS = 30_000;

/**
 * The renewal seams before the sign-in sync is up, or without it (its start failed, no links): the daemon's seams call
 * this, never the router or a grant directly. Within `waitMs` of the daemon's start a seam waits for the sync (it
 * comes up once the links do). Once the sync is up, everything goes through its router. Without it, each sign-in goes
 * by the role this computer last recorded (`recordedRefresherOf`): renewed here when this computer renews it or when
 * none is recorded (it never synced here: its token family is this computer's own); refused, with nothing posted, when
 * another computer renews it. Until the sync is up, the in-process readers' view of the MCP sign-ins hides the refresh
 * token of one another computer renews.
 */
export interface SignInGateOptions {
  /** The MOSS home: its recorded roles. */
  home: string;
  /** This computer's device id, once known. */
  self: () => string | undefined;
  /** The named slots a grant is registered for anywhere (Codex): another slot (xAI) shows no "Renews on". */
  granted?: readonly string[];
  waitMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

export class SignInGate {
  readonly #o: SignInGateOptions;
  readonly #until: number;
  #sync: SignInSync | undefined;
  #settled = false;
  #settle!: () => void;
  readonly #ready: Promise<void>;
  readonly #views = new WeakMap<McpOAuthStore, McpOAuthStore>();

  constructor(o: SignInGateOptions) {
    this.#o = o;
    this.#until = this.#now() + (o.waitMs ?? SIGNIN_GATE_WAIT_MS);
    this.#ready = new Promise<void>((resolve) => (this.#settle = resolve));
  }

  /** The sign-in sync is up (or it won't be: undefined). Called again with undefined at the daemon's stop. */
  settle(sync: SignInSync | undefined): void {
    this.#sync = sync;
    this.#settled = true;
    this.#settle();
  }

  /** Settles with nothing, unless it settled already (every way the links' start can end). */
  settleIfOpen(): void {
    if (!this.#settled) this.settle(undefined);
  }

  /** The running sign-in sync, if it is up. */
  get sync(): SignInSync | undefined {
    return this.#sync;
  }

  /** `credentialRefreshers`' entry for a sign-in slot, and the internal jobs' renewal. `local`: the grant here. */
  async renewAccount(account: string, local: (account: string) => Promise<void>): Promise<void> {
    const sync = await this.#current();
    if (sync !== undefined) return sync.router.renewAccount(account);
    if (!NAMED_SIGN_INS.includes(account) || this.#renewsHere(`named:${account}`)) return local(account);
    this.#refused(`named:${account}`);
    throw new ContractError("offline", `${account} renews on another environment, which can't be reached now`);
  }

  /** The sessions' MCP refresh (`HostCredentialDeps.refreshMcp`). */
  async refreshMcp(o: RefreshMcpOAuthTokenOptions, local: (o: RefreshMcpOAuthTokenOptions) => Promise<RefreshMcpOAuthTokenResult> = refreshMcpOAuthToken): Promise<RefreshMcpOAuthTokenResult> {
    const sync = await this.#current();
    if (sync !== undefined) return sync.router.refreshMcp(o);
    if (this.#renewsHere(`named:${o.account}`)) return local(o);
    this.#refused(`named:${o.account}`);
    return { ok: false, reason: "transient" };
  }

  /** A plugin renewal's `route`. */
  async routePlugin(pluginId: string, secret: string, here: () => Promise<PluginResult>): Promise<PluginResult> {
    const sync = await this.#current();
    if (sync !== undefined) return sync.router.routePlugin(pluginId, secret, here);
    const id = signInIdOf({ kind: "plugin", pluginId, secret });
    if (this.#renewsHere(id)) return here();
    this.#refused(id);
    return "failed";
  }

  /** A plugin renewal's `adoptNewer`: only with the sync up. */
  async adoptNewerPlugin(pluginId: string, secret: string): Promise<boolean> {
    return this.#sync !== undefined && (await this.#sync.router.adoptNewerPlugin(pluginId, secret));
  }

  /** The in-process readers' view of the MCP sign-ins (the sessions' broker, the `mcp.list` probe): the router's own
   *  view once the sync is up; until then, a refresh token another computer renews reads as the host-held marker. */
  mcpStore(base: McpOAuthStore): McpOAuthStore {
    if (this.#sync !== undefined) return this.#sync.router.mcpStore(base);
    const hit = this.#views.get(base);
    if (hit) return hit;
    const view: McpOAuthStore = {
      read: async (account) => {
        if (this.#sync !== undefined) return this.#sync.router.mcpStore(base).read(account);
        const raw = await base.read(account);
        if (raw === null || !signInRefOf(`named:${account}`) || this.#renewsHere(`named:${account}`)) return raw;
        try {
          return toSessionMcpTokenRecord(raw);
        } catch {
          return raw;
        }
      },
      write: (account, value) => (this.#sync !== undefined ? this.#sync.router.mcpStore(base) : base).write(account, value),
      remove: (account) => (this.#sync !== undefined ? this.#sync.router.mcpStore(base) : base).remove(account),
    };
    this.#views.set(base, view);
    return view;
  }

  /** `renewsOn` while the sync isn't up: another computer's sign-ins, as recorded, wait for it. */
  renewsOn(item: KeyItemId, nameOf: (device: string) => string): KeyRenewsOn | undefined {
    if (this.#sync !== undefined) return this.#sync.renewsOn(item);
    const id = signInRecordId(item);
    if (id === undefined) return undefined;
    const ref = signInRefOf(id);
    if (ref?.kind === "named" && this.#o.granted !== undefined && !this.#o.granted.includes(ref.account)) return undefined;
    const r = recordedRefresherOf(this.#o.home, id);
    if (r === undefined) return undefined;
    const self = this.#o.self();
    return r === self ? { computer: nameOf(r), self: true } : { computer: nameOf(r), self: false, waiting: "off", id };
  }

  /** The person's "Renew here instead" (`signins.renewHere`): through the router once the sync is up. Without the sync no
   *  role can move, so nothing is posted: the answer is `failed`. */
  async renewHere(id: string): Promise<RenewHereState> {
    const sync = await this.#current();
    if (sync !== undefined) return sync.router.renewHere(id);
    this.#o.log?.(`[signins] ${id}: renewing here needs the sign-in sync, which isn't up; not renewed`);
    return "failed";
  }

  async #current(): Promise<SignInSync | undefined> {
    if (!this.#settled) {
      const left = this.#until - this.#now();
      if (left > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([this.#ready, new Promise<void>((r) => { timer = setTimeout(r, left); })]);
        if (timer) clearTimeout(timer);
      }
    }
    return this.#sync;
  }

  #renewsHere(id: string): boolean {
    const r = recordedRefresherOf(this.#o.home, id);
    if (r === undefined) return true;
    const self = this.#o.self();
    return self !== undefined && r === self;
  }

  #refused(id: string): void {
    this.#o.log?.(`[signins] ${id}: another environment renews it and the sign-in sync isn't up; not renewed here`);
  }

  #now(): number {
    return this.#o.now?.() ?? Date.now();
  }
}

/** `signins.renewHere`, the person's "Renew here instead": the protocol lets only the app and the CLI call it, and the
 *  caller must be the user (never a bot's or agent's session, a plugin's layer or another computer). */
export function signInMethods(gate: Pick<SignInGate, "renewHere">): Record<string, MethodHandler> {
  const M = PLUGINS_METHODS.signinsRenewHere;
  return {
    [M.name]: handler(M, async (p, ctx) => {
      requireUser(ctx, "renew a sign-in here");
      if (!signInRefOf(p.id)) throw new ContractError("not_found", "no such sign-in");
      return { state: await gate.renewHere(p.id) };
    }),
  };
}
