// Signing in to a connector: a plugin's remote MCP server (`type: "http"`, a pasted address among them) that asks for an
// OAuth sign-in. The same sign-in as the older MCP settings' servers have, one code for both: the doors
// (`oauth-doors.ts`) start it and sign out, the daemon's one MCP OAuth store holds the tokens (keyed by the server's
// address, so one sign-in serves both), and the same renewal renews them. What is here is the connector's side:
//
// * for the engine's own client (`computers/http-mcp.ts`): the bearer of the next request, and what a 401 means;
// * for `plugin.auth.*` (`runtime-sdk/plugin-auth.ts`): a server that asked for a sign-in, or has one, is one of its
//   plugin's sign-ins, shown and signed in and out wherever the others are.
//
// A server is known here once it was opened, and shown only when it asked or is signed in: most servers want none. Only a
// server whose entry sends no `Authorization` header of its own is ever given a bearer or a sign-in; one that takes a
// plain key goes on as it was, and its 401 stays "its key is wrong". Whether a server wants a sign-in is what its answers
// say at any request, not only at the first: some answer the handshake to anybody. One that names
// the person's own app needs no answer to say so.
//
// No token, code, address of a sign-in page or server text is ever logged or put into an error here.
import {
  decodeMcpOAuthTokenRecord, MCP_OAUTH_EXPIRY_SKEW_MS, mcpOAuthTokenAccount, type McpOAuthStore, type McpOAuthTokenRecord,
  type RefreshMcpOAuthTokenOptions, type RefreshMcpOAuthTokenResult,
} from "@waifucave/clover-agent-runtime/mcp-auth";
import type { PluginAuthView } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import { McpOAuthDoorRefusal, type McpOAuthDoors } from "./oauth-doors";

/** What the engine's client asks before and after each request to one server. */
export interface ConnectorAuth {
  /** The bearer for the next request, or none; rejects with the sentence for whoever called when the person has to sign in first. */
  token(): Promise<string | undefined>;
  /** The server refused a request sent with `used` (401). `retry`: a newer token is there now. Else why not, as a sentence. */
  refused(used: string | undefined, challenge: string | null): Promise<{ retry: true } | { retry: false; why: string } | undefined>;
  /** The server wants a wider sign-in (403 `insufficient_scope`): the sentence, or undefined for any other 403. */
  scopeMissing(challenge: string | null): Promise<string | undefined>;
  /** The server took a request sent with a bearer: the sign-in holds. */
  accepted(): void;
}

/** The app a server lets sign in, where it takes no app it doesn't know: its id, its secret if it has one, and the one sign-in service they go to. */
export interface ConnectorApp { clientId: string; secret?: string; scopes?: string[]; issuer: string; callbackPort?: number; callbackHost?: "localhost" }

export interface ConnectorSignInDeps {
  /** The sign-in doors, once the engine's own server has made them. */
  doors(): Pick<McpOAuthDoors, "login" | "loginStatus" | "logout" | "setClientSecret"> | undefined;
  /** The daemon's one MCP OAuth store as its readers see it. */
  store: McpOAuthStore;
  /** The one renewal (through the environment that renews the sign-in, when it is synced). */
  refresh(o: RefreshMcpOAuthTokenOptions): Promise<RefreshMcpOAuthTokenResult>;
  /** The plugin's name, for the sentences. */
  nameOf(pluginId: string): string;
  /** A server's sign-in changed (it asks for one, it runs, it ended): told to the apps. */
  changed?(pluginId: string, server: string): void;
  /** A sign-in that was started ended; `why` when it wasn't made. */
  ended?(pluginId: string, server: string, why?: string): void;
  /** The person signed out: a sign-in still waiting for its page is over, and reports no ending. */
  dropped?(pluginId: string, server: string): void;
  /** These servers can be listed again: a sign-in was made or taken back. */
  relist?(pluginId: string, servers: string[]): void;
  now?(): number;
}

interface Known {
  pluginId: string;
  server: string;
  url: string;
  account: string;
  app?: ConnectorApp;
  /** The person has to sign in: for the first time, or again. */
  waits?: "sign-in" | "again";
  loginId?: string;
  failed?: string;
}

const SHOWN = 'MOSS shows them "Sign in" here; it is also in';
/** The same sentence where no card is raised: where they sign in, and nothing of one shown. */
export const withoutCard = (sentence: string): string => sentence.replace(SHOWN, "They sign in under");
const WHERE = `${SHOWN} Settings, Keys and sign-ins. Tell them in a few words, and don't call it again before they have.`;

const keyOf = (pluginId: string, server: string): string => `${pluginId}\u0000${server}`;

/** Whether an entry's own headers already authorize it (no sign-in applies then). */
export const hasOwnAuthorization = (headers: Readonly<Record<string, string>>): boolean => Object.keys(headers).some((h) => h.toLowerCase() === "authorization");

/** Why a sign-in couldn't start, in a sentence: the service didn't answer, or it takes no app it doesn't know (many say so only here). */
const startFailure = (code: string): string => code === "network"
  ? "Its sign-in service didn't answer. Try again later."
  : code === "login_failed"
    ? "It doesn't let MOSS sign in this way. If it gives out a key or token, add the connector again with that."
    : `The sign-in couldn't start (${code}).`;

/** One parameter of a `WWW-Authenticate: Bearer …` challenge. */
function challengeParam(challenge: string | null, name: string): string | undefined {
  const m = new RegExp(`(?:^|[\\s,])${name}\\s*=\\s*(?:"([^"]*)"|([^\\s,]+))`, "i").exec(challenge ?? "");
  return m?.[1] ?? m?.[2];
}

export class ConnectorSignIns {
  readonly #known = new Map<string, Known>();
  readonly #o: ConnectorSignInDeps;

  constructor(o: ConnectorSignInDeps) {
    this.#o = o;
  }

  /** The bearer of one server the client is opening now. `headers`: the entry's own, filled. */
  auth(pluginId: string, server: string, url: string, headers: Readonly<Record<string, string>>, app?: ConnectorApp): ConnectorAuth | undefined {
    const key = keyOf(pluginId, server);
    if (hasOwnAuthorization(headers)) {
      this.#known.delete(key);
      return undefined;
    }
    const account = mcpOAuthTokenAccount(url);
    const before = this.#known.get(key);
    const k: Known = before?.account === account ? before : { pluginId, server, url, account };
    k.app = app;
    this.#known.set(key, k);
    // An entry that names the person's own app takes only a signed-in person. Some such servers greet and list their tools for anybody
    // and would ask only at a first call, and until then there would be no "Sign in" to press: it waits from the start.
    if (app !== undefined && k.waits === undefined) {
      void this.#read(k).then((record) => { if (record === undefined && this.#known.get(key) === k) this.#set(k, "sign-in"); }).catch(() => undefined);
    }
    return {
      token: () => this.#token(k),
      refused: (used, challenge) => this.#refused(k, used, challenge, Object.keys(headers).length > 0),
      scopeMissing: (challenge) => this.#scopeMissing(k, challenge),
      accepted: () => this.#set(k, undefined),
    };
  }

  /** The sentence for a server that waits for the person's sign-in; undefined for any other. */
  waits(pluginId: string, server: string): string | undefined {
    const k = this.#known.get(keyOf(pluginId, server));
    return k?.waits === undefined ? undefined : this.#sentence(k);
  }

  /** The host a waiting server's address names, for the card. */
  siteOf(pluginId: string, server: string): string | undefined {
    const k = this.#known.get(keyOf(pluginId, server));
    return k === undefined ? undefined : new URL(k.url).host;
  }

  /** The servers of a plugin that wait for the person's sign-in. */
  waitingOf(pluginId: string): string[] {
    return [...this.#known.values()].filter((k) => k.pluginId === pluginId && k.waits !== undefined).map((k) => k.server);
  }

  #sentence(k: Known): string {
    const name = this.#o.nameOf(k.pluginId);
    return k.waits === "again"
      ? `${name} needs the person to sign in again: their sign-in ended. ${WHERE}`
      : `${name} needs the person to sign in first. ${WHERE}`;
  }

  #set(k: Known, waits: Known["waits"]): void {
    if (k.waits === waits) return;
    k.waits = waits;
    if (waits === undefined) k.failed = undefined;
    this.#o.changed?.(k.pluginId, k.server);
  }

  #waiting(k: Known, waits: NonNullable<Known["waits"]>): string {
    this.#set(k, waits);
    return this.#sentence(k);
  }

  async #read(k: Known): Promise<McpOAuthTokenRecord | undefined> {
    const raw = await this.#o.store.read(k.account);
    if (raw === null) return undefined;
    try {
      return decodeMcpOAuthTokenRecord(raw);
    } catch {
      // A record nobody can read is no sign-in.
      return undefined;
    }
  }

  /** The renewed record, or why there is none: `sign-in` when only the person can help, `later` when the service didn't answer. */
  async #renewed(k: Known, record: McpOAuthTokenRecord): Promise<McpOAuthTokenRecord | "sign-in" | "later"> {
    // Asked also with no refresh token in sight: a sign-in another environment renews shows none here.
    const r = await this.#o.refresh({ account: k.account, store: this.#o.store, generation: record.generation }).catch(() => ({ ok: false as const, reason: "transient" as const }));
    if (!r.ok) return r.reason === "needs_auth" ? "sign-in" : "later";
    const next = await this.#read(k);
    return next === undefined || next.generation === record.generation ? "sign-in" : next;
  }

  async #token(k: Known): Promise<string | undefined> {
    // Where the kept sign-ins can't be read it is asked without one: most servers need none, and one that does says so (`#refused`).
    const record = await this.#read(k).catch(() => undefined);
    if (record === undefined) return undefined;
    const left = record.expiresAt === undefined ? Infinity : record.expiresAt - (this.#o.now ?? Date.now)();
    // The margin is a reason to renew early, so only where it can be renewed.
    if (left > (record.refreshToken === undefined ? 0 : MCP_OAUTH_EXPIRY_SKEW_MS)) return record.accessToken;
    const next = await this.#renewed(k, record);
    if (typeof next === "object") return next.accessToken;
    if (next === "sign-in") throw new ContractError("refused", this.#waiting(k, "again"));
    // Not renewed just now: the token is used while it still holds.
    if (left > 0) return record.accessToken;
    throw new ContractError("failed", `${this.#o.nameOf(k.pluginId)}'s sign-in couldn't be renewed just now. Try again later.`);
  }

  async #refused(k: Known, used: string | undefined, challenge: string | null, ownHeaders: boolean): Promise<{ retry: true } | { retry: false; why: string } | undefined> {
    // Its own key was refused: only a server that names a sign-in is offered one.
    const keyOnly = ownHeaders && !/^\s*bearer\b/i.test(challenge ?? "");
    let record: McpOAuthTokenRecord | undefined;
    try {
      record = await this.#read(k);
    } catch {
      // There may be one: it is never asked for anew because it couldn't be read.
      return keyOnly ? undefined : { retry: false, why: `${this.#o.nameOf(k.pluginId)}'s sign-in couldn't be read just now. Try again later.` };
    }
    if (record !== undefined && used !== undefined) {
      // Another request, or another environment, has renewed it meanwhile.
      if (record.accessToken !== used) return { retry: true };
      const next = await this.#renewed(k, record);
      if (typeof next === "object") return { retry: true };
      return { retry: false, why: next === "sign-in" ? this.#waiting(k, "again") : `${this.#o.nameOf(k.pluginId)}'s sign-in couldn't be renewed just now. Try again later.` };
    }
    if (record !== undefined) return { retry: true };
    if (keyOnly) return undefined;
    return { retry: false, why: this.#waiting(k, k.waits ?? "sign-in") };
  }

  async #scopeMissing(k: Known, challenge: string | null): Promise<string | undefined> {
    if (challengeParam(challenge, "error") !== "insufficient_scope") return undefined;
    const record = await this.#read(k).catch(() => undefined);
    if (record === undefined) return undefined;
    const scope = challengeParam(challenge, "scope");
    // Kept for the next sign-in, which asks for it.
    if (scope !== undefined) await this.#o.refresh({ account: k.account, store: this.#o.store, generation: record.generation, stepUpScope: scope }).catch(() => undefined);
    const name = this.#o.nameOf(k.pluginId);
    return `${name} refused this: the person's sign-in doesn't cover it. They can sign out of ${name} and in again in Settings, Keys and sign-ins, and allow it there.`;
  }

  // ---- plugin.auth.* -----------------------------------------------------------------------------------------------

  /** A server's sign-in as Settings shows it; undefined for one that never asked and has none. */
  async view(pluginId: string, server: string): Promise<Pick<PluginAuthView, "state" | "reason"> | undefined> {
    const k = this.#known.get(keyOf(pluginId, server));
    if (k === undefined) return undefined;
    if (k.loginId !== undefined && this.#o.doors()?.loginStatus(k.loginId).state === "pending") return { state: "refreshing" };
    const signedIn = (await this.#read(k).catch(() => undefined)) !== undefined;
    if (k.waits === undefined) return signedIn ? { state: "signed-in" } : undefined;
    if (k.failed !== undefined) return { state: "failed", reason: k.failed };
    return k.waits === "again" ? { state: "expired", reason: "The sign-in ended." } : { state: "signed-out" };
  }

  async signIn(pluginId: string, server: string): Promise<{ state: "refreshing"; authorizeUrl: string }> {
    const k = this.#known.get(keyOf(pluginId, server));
    const doors = this.#o.doors();
    if (k === undefined || doors === undefined) throw new ContractError("not_found", `${pluginId} has no sign-in for ${server} now`);
    let started;
    const app = k.app;
    const at = { name: this.#o.nameOf(pluginId), scope: "user" as const, type: "http" as const, url: k.url, ...(app === undefined ? {} : { oauth: {
      clientId: app.clientId, ...(app.scopes === undefined ? {} : { scopes: app.scopes }), ...(app.callbackPort === undefined ? {} : { callbackPort: app.callbackPort }), ...(app.callbackHost === undefined ? {} : { callbackHost: app.callbackHost }), ...(app.secret === undefined ? {} : { clientSecretRef: { kind: "keychain" as const } }),
    } }) };
    try {
      // The secret goes to the sign-in service the plugin names, and to no other: one that moved is refused there.
      if (app?.secret !== undefined) await doors.setClientSecret(at, app.secret, app.issuer);
      started = await doors.login(at);
    } catch (err) {
      if (err instanceof McpOAuthDoorRefusal && err.code === "mcp_issuer_change_requires_confirmation") {
        throw new ContractError("refused", `${this.#o.nameOf(pluginId)} now signs in somewhere else (${String(err.data.newIssuerOrigin)}, before ${String(err.data.storedIssuerOrigin)}). If that is right, sign out of it first and then sign in.`);
      }
      if (err instanceof McpOAuthDoorRefusal) throw new ContractError("refused", startFailure(typeof err.data.reason === "string" ? err.data.reason : err.code));
      throw err;
    }
    k.loginId = started.loginId;
    k.failed = undefined;
    this.#o.changed?.(pluginId, server);
    return { state: "refreshing", authorizeUrl: started.authUrl };
  }

  /** Signs out: the token and the registration at the sign-in service go, so the next sign-in starts from nothing. */
  async signOut(pluginId: string, server: string): Promise<void> {
    const k = this.#known.get(keyOf(pluginId, server));
    const doors = this.#o.doors();
    if (k === undefined || doors === undefined) throw new ContractError("not_found", `${pluginId} has no sign-in for ${server} now`);
    k.loginId = undefined;
    k.failed = undefined;
    // It wanted one before, so it does again; its next answer says otherwise if not.
    k.waits = "sign-in";
    this.#o.dropped?.(pluginId, server);
    await doors.logout({ name: this.#o.nameOf(pluginId), scope: "user", type: "http", url: k.url }, { forgetClient: true });
  }

  #at(url: string): Known[] {
    let account: string;
    try {
      account = mcpOAuthTokenAccount(url);
    } catch {
      return [];
    }
    return [...this.#known.values()].filter((k) => k.account === account);
  }

  /** A sign-in in the person's browser ended: made, failed with a code, or never finished. */
  loginEnded(url: string, how: "done" | "unfinished" | { failed: string }): void {
    for (const k of this.#at(url)) {
      k.loginId = undefined;
      const why = how === "done" ? undefined : typeof how === "object" && how.failed.startsWith("authorization_denied") ? "The sign-in was refused on its page." : "The sign-in wasn't finished.";
      k.failed = typeof how === "object" ? why : undefined;
      if (how === "done") k.waits = undefined;
      this.#o.ended?.(k.pluginId, k.server, why);
      this.#o.changed?.(k.pluginId, k.server);
    }
  }

  /** The sign-in at this address is another now, or gone: its servers are asked again. */
  signInChanged(url: string): void {
    const byPlugin = new Map<string, string[]>();
    for (const k of this.#at(url)) {
      byPlugin.set(k.pluginId, [...(byPlugin.get(k.pluginId) ?? []), k.server]);
      this.#o.changed?.(k.pluginId, k.server);
    }
    for (const [pluginId, servers] of byPlugin) this.#o.relist?.(pluginId, servers);
  }

  /** The store's item for this account was written or removed by the sync: as `signInChanged`, for a server that waits. */
  synced(account: string): void {
    for (const k of this.#known.values()) if (k.account === account && k.waits !== undefined) return this.signInChanged(k.url);
  }

  /** The addresses signed in to here or asked for a sign-in, for the sign-in sync. */
  servers(): { url: string; name: string }[] {
    return [...this.#known.values()].map((k) => ({ url: k.url, name: this.#o.nameOf(k.pluginId) }));
  }

  /** The person removed a plugin here: its servers' sign-ins go with its keys, unless `usedElsewhere` (another server at the address). */
  async removed(pluginId: string, usedElsewhere: (account: string) => boolean): Promise<void> {
    const gone = [...this.#known].filter(([, k]) => k.pluginId === pluginId);
    for (const [key] of gone) this.#known.delete(key);
    const accounts = new Set<string>();
    for (const [, k] of gone) {
      if (accounts.has(k.account) || usedElsewhere(k.account) || [...this.#known.values()].some((o) => o.account === k.account)) continue;
      accounts.add(k.account);
      if ((await this.#o.store.read(k.account)) === null) continue;
      await this.#o.doors()?.logout({ name: pluginId, scope: "user", type: "http", url: k.url }, { forgetClient: true });
    }
  }
}
