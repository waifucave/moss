// The waifucave account on this computer (spec §8.1: Supabase auth with email, Discord and Google; "the account is
// the root of trust"). Signing in is enough to add a device: each device registers its link key with the account
// service, and every device of the account takes the others from that list.
//
// * The Supabase session (access and refresh tokens) is a device item in the secret store: it never syncs, never
//   reaches a log or a file, and a used refresh token is never sent twice (one refresh at a time).
// * Sign-in runs Supabase's PKCE flow through a loopback redirect on 127.0.0.1: the client opens the URL, the user
//   signs in, the provider sends the browser back to the loopback with a code, and the core trades it for a session.
// * Account tokens for waifucave's services (hooks, push, the handshake) are minted by the account service from the
//   session, for one audience each, living at most 5 minutes (`ACCOUNT_TOKEN_MAX_MS`); the request is signed with the
//   device's link key, so a stolen session alone can't mint for another device. The core's `mintedTokenSource`
//   caches them per audience.
//
// The account service is lane I's to run; until it exists its wire is lane H's proposal (`account-fake.ts` speaks it):
//   POST   /v1/devices           {device, t, sig}   registers this device (sig over `registerStatement`)
//   GET    /v1/devices                               {devices: [...], removed: [id, ...]}, revoked ones with `revokedAt`; `removed`: without a row
//   DELETE /v1/devices/:id                           revokes a device of the account
//   POST   /v1/tokens            {aud, dev, t, sig} {token, expiresAt} (sig over `mintStatement`, which names the account)
//   POST   /v1/devices/leave     {dev, t, sig}      this device leaves at sign-out (sig over `leaveStatement`)
//   POST   /v1/account/delete    {dev, t, sig}      {deletion}: deletes the account (sig over `deleteStatement`)
//   GET    /.well-known/jwks.json                    the keys tokens are checked against
// A 410 `account_deleted` from the service means the account was deleted (here or on another device): the session is
// dropped and the account's end is told once (`whenEnded`), never asked about again.
// Each takes the Supabase access token as `Authorization: Bearer`.
import { createHash } from "node:crypto";
import type { AccountView, DeviceKind, DeviceOs } from "@waifucave/moss-protocol";
import { encode } from "../links/codec";
import { ContractError, Listeners, type Unsubscribe } from "../contracts/common";
import { ACCOUNT_TOKEN_MAX_MS, type KeyedTokenSource, mintedTokenSource, Secret, type SecretRef, type SecretStore } from "../contracts/secret-store";
import { randomBytes, toBase64Url, utf8 } from "./bytes";
import type { DeviceKey } from "./device-key";

export const ACCOUNT_SESSION_REF: SecretRef = { owner: { kind: "device" }, name: "account:session" };
/** The account deletion's marker (account-deletion.ts): a device item, never synced, never in a file a plugin could write. */
export const ACCOUNT_DELETION_REF: SecretRef = { owner: { kind: "device" }, name: "account:deletion" };

export type AccountProvider = "email" | "discord" | "google";

// Keeps its old spelling on purpose: data already on disk (paired devices, sealed boxes, signed records) was made under this value, so it stays. No service is deployed.
/** What a device signs to register with the account: the whole record it lists, box key included, so the service (or
 *  anyone between) can't list the device with another key or name than it gave. Canonical CBOR, so no field can read
 *  as another. */
export const registerStatement = (account: string, d: { id: string; publicKey: string; boxKey: string; name: string; kind: string; os?: string }, t: number): Uint8Array =>
  encode(["clover-account-v2 register", account, d.id, d.publicKey, d.boxKey, d.name, d.kind, d.os ?? null, t]);
// Keeps its old spelling on purpose: data already on disk (paired devices, sealed boxes, signed records) was made under this value, so it stays. No service is deployed.
/** What a device signs to have a token minted: the account it's on too, as the register statement names it (lane I). */
export const mintStatement = (account: string, audience: string, device: string, t: number): Uint8Array =>
  utf8(["clover-account-v1 mint", account, audience, device, String(t)].join("\n"));
/** What a device signs to delete the account (services/accounts PROTOCOL.md, "Deleting the account"): its own purpose
 *  tag, so no registration's or mint's signature can pass as one. */
export const deleteStatement = (account: string, device: string, t: number): Uint8Array => encode(["moss-account-v1 delete", account, device, t]);
/** What a device signs to leave the account at sign-out (PROTOCOL.md, "Leaving"). */
export const leaveStatement = (account: string, device: string, t: number): Uint8Array => encode(["moss-account-v1 leave", account, device, t]);

/** The account deletion's steps at the services, as the account service names them; each one it hasn't confirmed yet
 *  it retries on its own. */
export type AccountDeletionStep = "hooks" | "push" | "handshake" | "cloud" | "sign-in";
/** Why the account ended here without a sign-out (`whenEnded`). */
export type AccountEnd = "deleted";
export interface AccountDeletion {
  deletedAt: number;
  pending: AccountDeletionStep[];
}

export interface AccountConfig {
  /** The Supabase project URL. */
  authUrl: string;
  /** The project's public (anon) key. */
  anonKey: string;
  /** The account service. */
  serviceUrl: string;
  /** Where email sign-in starts (waifucave's sign-in page, which sends the browser back with a PKCE code). */
  emailSignInUrl?: string;
}

interface StoredSession {
  accessToken: string;
  refreshToken: string;
  /** ms */
  expiresAt: number;
  user: { id: string; email?: string };
  provider: AccountProvider;
}

export interface AccountDevice {
  id: string;
  publicKey: string;
  /** Its X25519 key for the handshake's account-scope boxes, base64url. */
  boxKey: string;
  name: string;
  kind: DeviceKind;
  os?: DeviceOs;
  addedAt: number;
  revokedAt?: number;
}

export interface AccountClientOptions {
  config: AccountConfig;
  store: Pick<SecretStore, "get" | "set" | "delete">;
  device: DeviceKey;
  clock: { now(): number };
  fetch?: (req: Request) => Promise<Response>;
}

// Keeps its old spelling on purpose: data already on disk (paired devices, sealed boxes, signed records) was made under this value, so it stays. No service is deployed.
/** The account service ended this sign-in with `device`, which was removed. */
class SessionEnded extends ContractError {
  constructor(readonly device: string) {
    super("refused", "the sign-in ended: sign in again");
  }
}

export class AccountClient {
  readonly #o: AccountClientOptions;
  readonly #fetch: (req: Request) => Promise<Response>;
  readonly #listeners = new Listeners<AccountView>();
  readonly #ends = new Listeners<AccountEnd>();
  #session: StoredSession | null | undefined;
  #refreshing: Promise<StoredSession | null> | undefined;
  #pending: { server: ReturnType<typeof Bun.serve>; timer: ReturnType<typeof setTimeout> } | undefined;
  readonly tokens: KeyedTokenSource;

  constructor(opts: AccountClientOptions) {
    this.#o = opts;
    this.#fetch = opts.fetch ?? ((req) => fetch(req));
    const minted = mintedTokenSource((aud) => this.mint(aud), opts.clock);
    // Never a cached token once the session is gone (signed out, or the account deleted).
    this.tokens = {
      current: async (aud) => ((await this.#load()) ? minted.current(aud) : null),
      newer: async (generation, aud) => ((await this.#load()) ? minted.newer(generation, aud) : null),
    };
  }

  watch(fn: (view: AccountView) => void): Unsubscribe {
    return this.#listeners.add(fn);
  }

  /** The account ended here without the person signing out: it was deleted on another device (a 410 from the account
   *  service, or a refused refresh whose user the sign-in project says no longer exists). A refusal for any other reason
   *  only signs this computer out; the devices the account brought in stay. Told once, after the session here is gone; the daemon then removes what the account
   *  put here. */
  whenEnded(fn: (why: AccountEnd) => void): Unsubscribe {
    return this.#ends.add(fn);
  }

  async status(): Promise<AccountView> {
    const s = await this.#load();
    if (!s) return { signedIn: false };
    return { signedIn: true, provider: s.provider, user: { id: s.user.id, ...(s.user.email ? { email: s.user.email } : {}) } };
  }

  /** The account's id, or null when signed out. */
  async accountId(): Promise<string | null> {
    return (await this.#load())?.user.id ?? null;
  }

  /** What two devices compare at pairing to tell whether they share an account, without telling which. */
  async accountHash(): Promise<string | null> {
    const id = await this.accountId();
    return id === null ? null : createHash("sha256").update(`clover-account-v1 hash\n${id}`).digest("base64url").slice(0, 22);
  }

  /** Starts a PKCE sign-in: returns the URL the client opens, and resolves `done` once the browser came back and the
   *  session is stored. A second start ends the first. */
  async startSignIn(provider: AccountProvider, opts: { timeoutMs?: number } = {}): Promise<{ url: string; done: Promise<AccountView> }> {
    this.#endPending();
    // Checked before the loopback server starts, so a refusal leaves nothing listening.
    if (provider === "email" && !this.#o.config.emailSignInUrl) throw new ContractError("refused", "email sign-in isn't set up here");
    const verifier = toBase64Url(randomBytes(32));
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    let finish!: (v: AccountView) => void;
    let fail!: (e: unknown) => void;
    const done = new Promise<AccountView>((res, rej) => {
      finish = res;
      fail = rej;
    });
    const state = toBase64Url(randomBytes(16));
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        if (url.pathname !== "/callback") return new Response("Not found", { status: 404 });
        if (url.searchParams.get("state") !== state) return new Response("This sign-in link is stale. Start again from MOSS.", { status: 400 });
        const code = url.searchParams.get("code");
        if (!code) {
          fail(new ContractError("refused", "the sign-in was cancelled"));
          // After this answer is sent: stopping now would cut the browser's connection before the page arrives.
          setTimeout(() => this.#endPending(server), 0);
          return new Response("Sign-in cancelled. You can close this tab.", { status: 400 });
        }
        try {
          const session = await this.#token("pkce", { auth_code: code, code_verifier: verifier }, provider);
          await this.#signedIn(session);
          finish(await this.status());
          return new Response("Signed in to MOSS. You can close this tab.", { headers: { "content-type": "text/plain; charset=utf-8" } });
        } catch (err) {
          fail(err);
          return new Response("Sign-in failed. Start again from MOSS.", { status: 400 });
        } finally {
          setTimeout(() => this.#endPending(server), 0);
        }
      },
    });
    const timer = setTimeout(() => {
      fail(new ContractError("timeout", "the sign-in wasn't finished in time"));
      this.#endPending();
    }, opts.timeoutMs ?? 10 * 60_000);
    this.#pending = { server, timer };
    const redirect = `http://127.0.0.1:${server.port}/callback?state=${state}`;
    let url: URL;
    if (provider === "email") {
      url = new URL(this.#o.config.emailSignInUrl!);
    } else {
      url = new URL(`${this.#o.config.authUrl.replace(/\/+$/, "")}/auth/v1/authorize`);
      url.searchParams.set("provider", provider);
    }
    url.searchParams.set("redirect_to", redirect);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "s256");
    return { url: url.toString(), done };
  }

  /** Email and password, for tests and a headless server's terminal. */
  async signInWithPassword(email: string, password: Secret): Promise<AccountView> {
    const session = await this.#token("password", { email, password: password.reveal() }, "email");
    await this.#signedIn(session);
    return this.status();
  }

  /** Signs this computer out: it leaves the account first (its row at the account service goes, so the account no
   *  longer lists it and it can sign in again later), then ends its Supabase session and deletes it here. Neither call
   *  stops the sign-out: a leave that fails leaves the row behind, which the next sign-in's registration updates. */
  async signOut(): Promise<{ left: boolean }> {
    const s = await this.#load();
    let left = false;
    if (s) {
      left = await this.leave().then(() => true, () => false);
      await this.#auth("POST", "/auth/v1/logout?scope=local", undefined, s.accessToken).catch(() => undefined);
    }
    await this.#o.store.delete(ACCOUNT_SESSION_REF);
    await this.clearDeletionMark();
    this.#session = null;
    this.#listeners.emit({ signedIn: false });
    return { left };
  }

  /** The account already removed this device. Sign out here first, then end its session at the sign-in service too. */
  async signOutRemoved(): Promise<void> {
    const s = await this.#load();
    await this.forgetSession();
    await this.clearDeletionMark();
    if (s) await this.#auth("POST", "/auth/v1/logout?scope=local", undefined, s.accessToken).catch(() => undefined);
  }

  /** This device leaves the account: its row at the account service goes (signed by its link key). */
  async leave(): Promise<void> {
    const s = await this.#load();
    if (!s) return;
    const t = Math.floor(this.#o.clock.now());
    await this.#service("POST", "/v1/devices/leave", { dev: this.#o.device.id, t, sig: toBase64Url(this.#o.device.sign(leaveStatement(s.user.id, this.#o.device.id, t))) });
  }

  /**
   * Deletes the account at waifucave (services/accounts PROTOCOL.md, "Deleting the account"), signed by this device:
   * the account service wipes its rows at once and refuses the account from then on, and tells the other services and
   * the sign-in project itself, retrying until each confirms. Asked again, it answers how far that got. The session
   * here is NOT dropped by this call (the caller does, once it has kept what it needs to finish): a 410 is the deletion
   * already done, and answers with nothing pending at the account service's own rows.
   */
  async deleteAccount(): Promise<AccountDeletion> {
    const s = await this.#load();
    if (!s) throw new ContractError("refused", "not signed in");
    const t = Math.floor(this.#o.clock.now());
    const body = { dev: this.#o.device.id, t, sig: toBase64Url(this.#o.device.sign(deleteStatement(s.user.id, this.#o.device.id, t))) };
    const res = await this.#service("POST", "/v1/account/delete", body, { gone: "answer" });
    const out = (await res.json()) as { deletion?: { deletedAt?: unknown; pending?: unknown } };
    const d = out.deletion;
    if (!d || typeof d.deletedAt !== "number" || !Array.isArray(d.pending)) throw new ContractError("failed", "the account service answered without the deletion's state");
    const known: AccountDeletionStep[] = ["hooks", "push", "handshake", "cloud", "sign-in"];
    return { deletedAt: d.deletedAt, pending: d.pending.filter((p): p is AccountDeletionStep => known.includes(p as AccountDeletionStep)) };
  }

  /** The account deletion's marker, kept as a device item beside the session (account-deletion.ts). */
  async deletionMark(): Promise<{ account: string; askedAt: number; answeredAt?: number } | null> {
    const v = await this.#o.store.get(ACCOUNT_DELETION_REF);
    if (!v) return null;
    try {
      const m = JSON.parse(v.value.reveal()) as { account?: unknown; askedAt?: unknown; answeredAt?: unknown };
      if (typeof m.account !== "string" || typeof m.askedAt !== "number") return null;
      return { account: m.account, askedAt: m.askedAt, ...(typeof m.answeredAt === "number" ? { answeredAt: m.answeredAt } : {}) };
    } catch {
      return null;
    }
  }

  async setDeletionMark(m: { account: string; askedAt: number; answeredAt?: number }): Promise<void> {
    await this.#o.store.set(ACCOUNT_DELETION_REF, new Secret(JSON.stringify(m)), { synced: false });
  }

  async clearDeletionMark(): Promise<void> {
    await this.#o.store.delete(ACCOUNT_DELETION_REF);
  }

  /** Drops the session here (the account is gone): no logout call, since there is no account to sign out of. */
  async forgetSession(): Promise<void> {
    await this.#o.store.delete(ACCOUNT_SESSION_REF);
    this.#session = null;
    this.#listeners.emit({ signedIn: false });
  }

  /** The session's access token, refreshed when it is near its end. */
  async accessToken(): Promise<string> {
    let s = await this.#load();
    if (!s) throw new ContractError("refused", "not signed in");
    if (s.expiresAt - this.#o.clock.now() < 60_000) s = await this.#refresh();
    if (!s) throw new ContractError("refused", "the sign-in ended: sign in again");
    return s.accessToken;
  }

  /** An account token for one audience (a host), from the account service. */
  async mint(audience: string): Promise<{ value: Secret; expiresAt: number } | null> {
    const session = await this.#load();
    if (!session) return null;
    const t = Math.floor(this.#o.clock.now());
    const body = { aud: audience, dev: this.#o.device.id, t, sig: toBase64Url(this.#o.device.sign(mintStatement(session.user.id, audience, this.#o.device.id, t))) };
    const res = await this.#service("POST", "/v1/tokens", body);
    const out = (await res.json()) as { token?: unknown; expiresAt?: unknown };
    if (typeof out.token !== "string" || typeof out.expiresAt !== "number") throw new ContractError("failed", "the account service answered without a token");
    if (out.expiresAt - this.#o.clock.now() > ACCOUNT_TOKEN_MAX_MS) throw new ContractError("refused", "the account service minted a token that lives too long");
    return { value: new Secret(out.token), expiresAt: out.expiresAt };
  }

  // ---- the account's devices ----

  async registerDevice(d: { name: string; kind: DeviceKind; os?: DeviceOs; boxKey: string }): Promise<AccountDevice> {
    const s = await this.#load();
    if (!s) throw new ContractError("refused", "not signed in");
    const t = Math.floor(this.#o.clock.now());
    const device = { id: this.#o.device.id, publicKey: this.#o.device.publicKeyBase64, boxKey: d.boxKey, name: d.name, kind: d.kind, ...(d.os ? { os: d.os } : {}) };
    const body = { device, t, sig: toBase64Url(this.#o.device.sign(registerStatement(s.user.id, device, t))) };
    return ((await (await this.#service("POST", "/v1/devices", body)).json()) as { device: AccountDevice }).device;
  }

  /** The account's devices, and the ids of the removed ones that have no row there (`removed`; an older service names none). Asked by a device whose sign-in
   *  ended with its removal, the answer is that: itself, removed. */
  async listDevices(): Promise<{ devices: AccountDevice[]; removed: string[] }> {
    let res: Response;
    try {
      res = await this.#service("GET", "/v1/devices");
    } catch (err) {
      if (err instanceof SessionEnded && err.device === this.#o.device.id) return { devices: [], removed: [err.device] };
      throw err;
    }
    const r = (await res.json()) as { devices: AccountDevice[]; removed?: unknown };
    return { devices: r.devices, removed: Array.isArray(r.removed) ? r.removed.filter((x): x is string => typeof x === "string") : [] };
  }

  /** Removes a device from the account. A service of before removals by id answers 404 for one that never was on its list: that isn't done, and the caller
   *  sends it again (devices/account-devices.ts keeps the step) until a service that knows the call has answered. */
  async revokeDevice(id: string): Promise<void> {
    await this.#service("DELETE", `/v1/devices/${encodeURIComponent(id)}`);
  }

  close(): void {
    this.#endPending();
  }

  // ---- internals ----

  /** Ends the pending sign-in; with `only`, only if it is still that one's (a deferred end never stops a newer one). */
  #endPending(only?: ReturnType<typeof Bun.serve>): void {
    if (!this.#pending || (only !== undefined && this.#pending.server !== only)) return;
    clearTimeout(this.#pending.timer);
    this.#pending.server.stop(true);
    this.#pending = undefined;
  }

  async #load(): Promise<StoredSession | null> {
    if (this.#session !== undefined) return this.#session;
    const v = await this.#o.store.get(ACCOUNT_SESSION_REF);
    try {
      this.#session = v ? (JSON.parse(v.value.reveal()) as StoredSession) : null;
    } catch {
      this.#session = null;
    }
    return this.#session;
  }

  /** A sign-in: a deletion marker left from before (another account's, or a deletion the person was told failed) never
   *  outlives it. */
  async #signedIn(s: StoredSession): Promise<void> {
    await this.clearDeletionMark();
    await this.#save(s);
  }

  async #save(s: StoredSession): Promise<void> {
    await this.#o.store.set(ACCOUNT_SESSION_REF, new Secret(JSON.stringify(s)), { synced: false });
    this.#session = s;
    this.#listeners.emit(await this.status());
  }

  /** One refresh at a time: a refresh token is good once. A refused one ends the session here. */
  #refresh(): Promise<StoredSession | null> {
    this.#refreshing ??= (async () => {
      const s = await this.#load();
      if (!s) return null;
      try {
        const next = await this.#token("refresh_token", { refresh_token: s.refreshToken }, s.provider);
        await this.#save(next);
        return next;
      } catch (err) {
        if (err instanceof ContractError && err.code === "refused") {
          // A refused refresh is not by itself the account's end: a password change, a sign-out everywhere on the web or
          // a refresh race refuse it too. Only the sign-in project saying the user no longer exists is.
          const deleted = await this.#userGone(s.accessToken);
          await this.#o.store.delete(ACCOUNT_SESSION_REF);
          this.#session = null;
          this.#listeners.emit({ signedIn: false });
          if (deleted) this.#ends.emit("deleted");
          return null;
        }
        throw err;
      } finally {
        this.#refreshing = undefined;
      }
    })();
    return this.#refreshing;
  }

  async #token(grant: string, body: Record<string, string>, provider: AccountProvider): Promise<StoredSession> {
    const res = await this.#auth("POST", `/auth/v1/token?grant_type=${grant}`, body);
    const j = (await res.json()) as { access_token?: string; refresh_token?: string; expires_at?: number; expires_in?: number; user?: { id?: string; email?: string } };
    if (!j.access_token || !j.refresh_token || !j.user?.id) throw new ContractError("failed", "the sign-in service answered without a session");
    const expiresAt = typeof j.expires_at === "number" ? j.expires_at * 1000 : this.#o.clock.now() + (j.expires_in ?? 3600) * 1000;
    return { accessToken: j.access_token, refreshToken: j.refresh_token, expiresAt, user: { id: j.user.id, ...(j.user.email ? { email: j.user.email } : {}) }, provider };
  }

  async #auth(method: string, path: string, body?: unknown, bearer?: string): Promise<Response> {
    const req = new Request(`${this.#o.config.authUrl.replace(/\/+$/, "")}${path}`, {
      method,
      headers: {
        apikey: this.#o.config.anonKey,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // Never followed: a 307 or 308 would send the body (a refresh token among them) to whatever origin it names.
      redirect: "error",
    });
    const res = await this.#fetch(req);
    if (res.ok) return res;
    // Never the body: it may echo what was sent.
    throw new ContractError(res.status === 400 || res.status === 401 || res.status === 403 ? "refused" : "failed", `the sign-in service answered ${res.status}`);
  }

  /** Whether the sign-in project says this session's user no longer exists (GoTrue's `user_not_found`, read from the
   *  user endpoint with the last access token). Anything else (an expired token, a session ended, no answer) is not. */
  async #userGone(accessToken: string): Promise<boolean> {
    try {
      const res = await this.#fetch(new Request(`${this.#o.config.authUrl.replace(/\/+$/, "")}/auth/v1/user`, {
        method: "GET", headers: { apikey: this.#o.config.anonKey, authorization: `Bearer ${accessToken}` }, redirect: "error",
      }));
      if (res.ok || (res.status !== 403 && res.status !== 404)) {
        await res.body?.cancel();
        return false;
      }
      const j = (await res.json().catch(() => ({}))) as { error_code?: unknown };
      return j.error_code === "user_not_found";
    } catch {
      return false;
    }
  }

  /** The account ended elsewhere (a 410): the session goes and `onEnded` is told, once. */
  async #ended(): Promise<void> {
    if ((await this.#load()) === null) return;
    await this.forgetSession();
    this.#ends.emit("deleted");
  }

  async #service(method: string, path: string, body?: unknown, opts: { gone?: "answer" } = {}): Promise<Response> {
    const token = await this.accessToken();
    const send = async (bearer: string) => this.#fetch(new Request(`${this.#o.config.serviceUrl.replace(/\/+$/, "")}${path}`, {
      method,
      headers: { authorization: `Bearer ${bearer}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
    }));
    let res = await send(token);
    if (res.status === 401) {
      const s = await this.#refresh();
      if (!s) throw new ContractError("refused", "the sign-in ended: sign in again");
      res = await send(s.accessToken);
    }
    if (res.ok) return res;
    if (res.status === 410) {
      // The account was deleted. The deletion's own call answers with what's left (nothing at this service); every
      // other call ends the session here, once, so a device that learns of it never asks again.
      if (opts.gone === "answer") return new Response(JSON.stringify({ deletion: { deletedAt: this.#o.clock.now(), pending: [] } }), { status: 200 });
      await this.#ended();
      throw new ContractError("refused", "the account was deleted");
    }
    if (res.status === 403) {
      const said = (await res.json().catch(() => null)) as { error?: unknown; device?: unknown } | null;
      if (said?.error === "session_ended" && typeof said.device === "string") {
        // It ended with another device than this one is now: the person signs in here again. (With this one: its own sync hears it, and signs out.)
        if (said.device !== this.#o.device.id) {
          await this.#auth("POST", "/auth/v1/logout?scope=local", undefined, (await this.#load())?.accessToken).catch(() => undefined);
          await this.forgetSession();
        }
        throw new SessionEnded(said.device);
      }
    }
    const code = res.status === 404 ? "not_found" : res.status === 409 ? "conflict" : res.status === 401 || res.status === 403 ? "refused" : "failed";
    throw new ContractError(code, `the account service answered ${res.status}`);
  }
}
