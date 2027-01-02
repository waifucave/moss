// hooks.waifucave.com: the waifucave forwarder's Worker (spec §7).
//
//   /<tag>/<routine>   a webhook from a service (GitHub, Sentry, ...), with the routine's key
//   /v1/...            the forwarder plugin's API, with the computer's account token (see wire/protocol.ts)
//
// The Worker checks what it can without state (the path, the tag's MAC), then the presented key: against a
// short-lived cache of keys this instance has seen check out, or else with a small call to the account's
// Durable Object, limited per sender address, before any body is read. Only a request with the routine's key
// is counted against the routine's rate and the account's, read (up to the cap) and handed to the Durable
// Object, which seals and holds it. Nothing here logs a payload, a key or a token.

import { bearerToken } from "../../shared/account-token";
import { checkAccountTokenFrom, checkEraseTokenFrom, checkRevokeTokenFrom, KEYS_RETRY_SECONDS, KEYS_UNAVAILABLE } from "../../shared/jwks";
import { b64u, fromB64u } from "../../shared/encoding";
import { errorResponse, json, readBodyCapped, readJsonObject, TooLarge } from "../../shared/http";
import { encodeRequestRecord, ROUTINE_ID_RE } from "../../../plugins/moss/plugins/forwarder/src/wire/envelope";
import {
  DEVICE_ID_RE,
  hookKeyHash,
  type DeviceRegistered,
  type RoutineConflict,
  type RoutineRegistered,
  type Ticket,
} from "../../../plugins/moss/plugins/forwarder/src/wire/protocol";
import type { Caller, ForwarderDO, Refusal } from "./forwarder-do";
import { limitsFrom, type Env } from "./env";
import { accountObject, accountTag, mintTicket, ownerHash, readTag, readTicket, TAG_RE, tagKeysFrom } from "./identity";
import { forwardedHeaders, forwardedQuery, presentedKey, REFUSED_METHODS } from "./ingress";

export { ForwarderDO } from "./forwarder-do";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const url = new URL(request.url);
      const segments = url.pathname.split("/").slice(1);
      if (segments[0] === "v1") return await api(request, env, url, segments.slice(1));
      if (segments.length === 2 && TAG_RE.test(segments[0]!) && ROUTINE_ID_RE.test(segments[1]!)) {
        return await webhook(request, env, url, segments[0]!, segments[1]!);
      }
      return errorResponse(404, "not_found");
    } catch (err) {
      console.error(`forwarder: unhandled ${err instanceof Error ? err.name : "error"}`);
      return errorResponse(500, "internal");
    }
  },
} satisfies ExportedHandler<Env>;

function refusal(result: Refusal): Response {
  if (result.error === "held_elsewhere") {
    const body: RoutineConflict = { error: "held_elsewhere", device: result.device ?? "" };
    return json(body, 409);
  }
  return errorResponse(result.status, result.error);
}

// ---- webhooks ----

/**
 * Keys this Worker instance has seen check out lately, by "<object>/<routine>": a sender's next webhook skips
 * the check call. A stale entry only lets a body be read; the Durable Object checks the key again.
 */
const verified = new Map<string, { keyHash: string; allowGet: boolean; until: number }>();
const VERIFIED_TTL_MS = 5 * 60_000;
const VERIFIED_MAX = 1000;

function remember(cacheKey: string, entry: { keyHash: string; allowGet: boolean }): void {
  verified.delete(cacheKey);
  verified.set(cacheKey, { ...entry, until: Date.now() + VERIFIED_TTL_MS });
  while (verified.size > VERIFIED_MAX) verified.delete(verified.keys().next().value!);
}

const rateLimited = () => errorResponse(429, "rate_limited", {}, { "retry-after": "60" });

async function webhook(request: Request, env: Env, url: URL, tag: string, routineId: string): Promise<Response> {
  if (REFUSED_METHODS.has(request.method)) return errorResponse(405, "method_not_allowed", {}, { allow: "GET, POST, PUT, PATCH, DELETE" });
  const named = await readTag(tagKeysFrom(env.TAG_KEYS), tag);
  if (!named) return errorResponse(404, "not_found");
  const key = presentedKey(request, url);
  if (key === null) return errorResponse(401, "unauthorized");
  const keyHash = await hookKeyHash(key);
  const keyHashText = b64u(keyHash);
  const stub = env.FORWARDER.getByName(named.object);

  // The key, before anything is counted against the routine or read: a sender without it spends only the
  // check limit of its own address.
  const cacheKey = `${named.object}/${routineId}`;
  let known = verified.get(cacheKey);
  // A routine can opt into GET without changing its key. A cached refusal may predate that change.
  if (!known || known.keyHash !== keyHashText || known.until < Date.now() || (request.method === "GET" && !known.allowGet)) {
    const sender = request.headers.get("cf-connecting-ip") ?? "unknown";
    if (!(await env.CHECK_RATE.limit({ key: `${named.object}|${sender}` })).success) return rateLimited();
    const check = await stub.checkKey(routineId, keyHash);
    if (!check.ok) {
      verified.delete(cacheKey);
      return errorResponse(401, "unauthorized");
    }
    remember(cacheKey, { keyHash: keyHashText, allowGet: check.allowGet });
    known = verified.get(cacheKey)!;
  }
  // Link previewers and mail scanners fetch pasted links: GET counts only for routines that ask for it.
  if (request.method === "GET" && !known.allowGet) return errorResponse(405, "method_not_allowed", {}, { allow: "POST, PUT, PATCH, DELETE" });
  if (!(await env.HOOK_RATE.limit({ key: cacheKey })).success) return rateLimited();
  if (!(await env.TAG_RATE.limit({ key: named.object })).success) return rateLimited();

  const limits = limitsFrom(env);
  let body: Uint8Array;
  try {
    body = await readBodyCapped(request, limits.maxBodyBytes);
  } catch (err) {
    if (err instanceof TooLarge) return errorResponse(413, "too_large");
    throw err;
  }
  const headers = forwardedHeaders(request, limits.maxHeaderBytes);
  if (headers === null) return errorResponse(431, "headers_too_large");
  const ip = request.headers.get("cf-connecting-ip") ?? undefined;
  const record = encodeRequestRecord({ method: request.method, query: forwardedQuery(url), headers, body, ...(ip ? { ip } : {}) });

  const result = await stub.receive({ routineId, keyHash, method: request.method, record, receivedAt: Date.now() });
  if (!result.ok) {
    if (result.status === 401 || result.status === 405) verified.delete(cacheKey);
    return errorResponse(result.status, result.error);
  }
  return json({ id: result.id }, 202);
}

// ---- the plugin's API ----

/** The account service's keys can't be had now: the token may be good, so the device asks again and keeps its sign-in. */
const keysUnavailable = (): Response => errorResponse(503, "auth_unavailable", {}, { "retry-after": String(KEYS_RETRY_SECONDS) });

async function api(request: Request, env: Env, url: URL, path: string[]): Promise<Response> {
  if (path.length === 1 && path[0] === "connect") return connect(request, env, url);
  if (path.length === 1 && path[0] === "account" && request.method === "DELETE") return eraseAccount(request, env);

  const token = bearerToken(request);
  const identity = token
    ? await checkAccountTokenFrom(token, env, env.HOOKS_AUDIENCE)
    : null;
  if (identity === KEYS_UNAVAILABLE) return keysUnavailable();
  if (!identity) return (token && request.method === "DELETE" && path.length === 2 && path[0] === "devices" ? await toldOfRevoke(token, env, path[1]!) : null) ?? errorResponse(401, "unauthorized");
  const { success } = await env.API_RATE.limit({ key: identity.account });
  if (!success) return errorResponse(429, "rate_limited", {}, { "retry-after": "60" });

  const object = await accountObject(env.ACCOUNT_ID_KEY, identity.account);
  const tag = await accountTag(tagKeysFrom(env.TAG_KEYS), env.ACCOUNT_ID_KEY, identity.account);
  const caller: Caller = { owner: await ownerHash(identity.account), device: identity.device };
  const stub: DurableObjectStub<ForwarderDO> = env.FORWARDER.getByName(object);
  const route = `${request.method} ${path[0] ?? ""}${path.length > 1 ? "/:id" : ""}`;
  const id = path[1] ?? "";
  if (path.length > 2) return errorResponse(404, "not_found");

  switch (route) {
    case "PUT devices/:id": {
      if (id !== "self") return errorResponse(404, "not_found");
      const body = await readJsonObject(request);
      if (!body || typeof body.encKey !== "string") return errorResponse(400, "bad_request");
      let encKey: Uint8Array;
      try {
        encKey = fromB64u(body.encKey);
      } catch {
        return errorResponse(400, "bad_request");
      }
      const name = typeof body.name === "string" ? body.name.slice(0, 64) : null;
      const result = await stub.putDevice(caller, { encKey, name });
      if (!result.ok) return refusal(result);
      const out: DeviceRegistered = { device: identity.device, kid: result.kid, tag };
      return json(out);
    }
    case "GET devices": {
      const result = await stub.listDevices(caller);
      return result.ok ? json({ devices: result.devices }) : refusal(result);
    }
    case "DELETE devices/:id": {
      if (!DEVICE_ID_RE.test(id)) return errorResponse(404, "not_found");
      const result = await stub.revokeDevice(caller, id);
      return result.ok ? new Response(null, { status: 204 }) : refusal(result);
    }
    case "PUT routines/:id": {
      if (!ROUTINE_ID_RE.test(id)) return errorResponse(404, "not_found");
      const body = await readJsonObject(request);
      if (!body || typeof body.keyHash !== "string") return errorResponse(400, "bad_request");
      let keyHash: Uint8Array;
      try {
        keyHash = fromB64u(body.keyHash);
      } catch {
        return errorResponse(400, "bad_request");
      }
      if (keyHash.length !== 32) return errorResponse(400, "bad_request");
      const result = await stub.putRoutine(caller, id, { keyHash, takeover: body.takeover === true, allowGet: body.allowGet === true });
      if (!result.ok) return refusal(result);
      const out: RoutineRegistered = { routine: id, device: result.device, url: `${env.HOOKS_ORIGIN}/${tag}/${id}` };
      return json(out);
    }
    case "DELETE routines/:id": {
      if (!ROUTINE_ID_RE.test(id)) return errorResponse(404, "not_found");
      const result = await stub.deleteRoutine(caller, id);
      return result.ok ? new Response(null, { status: 204 }) : refusal(result);
    }
    case "GET routines": {
      const result = await stub.listRoutines(caller);
      return result.ok ? json({ routines: result.routines }) : refusal(result);
    }
    case "POST tickets": {
      const limits = limitsFrom(env);
      const { ticket, claims } = await mintTicket(env.TICKET_SECRET, {
        object,
        device: identity.device,
        now: Date.now(),
        ttlMs: limits.ticketTtlMs,
        authExpiresAt: identity.expiresAt * 1000,
      });
      const ws = env.HOOKS_ORIGIN.replace(/^http/, "ws");
      const out: Ticket = { ticket, url: `${ws}/v1/connect?ticket=${ticket}`, expiresAt: claims.expiresAt };
      return json(out);
    }
    default:
      return errorResponse(404, "not_found");
  }
}

/** The account's deletion (services/accounts PROTOCOL.md, "Deleting the account"), on the account service's erase token
 *  alone: a device's own token is refused here, and an erase token everywhere else. */
async function eraseAccount(request: Request, env: Env): Promise<Response> {
  const token = bearerToken(request);
  const identity = token ? await checkEraseTokenFrom(token, env, env.HOOKS_AUDIENCE) : null;
  if (identity === KEYS_UNAVAILABLE) return keysUnavailable();
  if (!identity) return errorResponse(401, "unauthorized");
  const stub: DurableObjectStub<ForwarderDO> = env.FORWARDER.getByName(await accountObject(env.ACCOUNT_ID_KEY, identity.account));
  const result = await stub.eraseAccount(await ownerHash(identity.account));
  return result.ok ? new Response(null, { status: 204 }) : refusal(result);
}

/** A device the person removed, told by the account service itself with a revoke token for that device (services/accounts PROTOCOL.md,
 *  "Revocation"); null for any other token. */
async function toldOfRevoke(token: string, env: Env, id: string): Promise<Response | null> {
  if (!DEVICE_ID_RE.test(id)) return null;
  const identity = await checkRevokeTokenFrom(token, env, env.HOOKS_AUDIENCE, id);
  if (identity === KEYS_UNAVAILABLE) return keysUnavailable();
  if (!identity) return null;
  const stub: DurableObjectStub<ForwarderDO> = env.FORWARDER.getByName(await accountObject(env.ACCOUNT_ID_KEY, identity.account));
  const result = await stub.revokeDevice({ owner: await ownerHash(identity.account) }, id);
  return result.ok ? new Response(null, { status: 204 }) : refusal(result);
}

/** Opens a computer's WebSocket to its account's Durable Object, on a ticket from POST /v1/tickets. */
async function connect(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== "GET" || request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return errorResponse(426, "upgrade_required", {}, { upgrade: "websocket" });
  }
  const claims = await readTicket(env.TICKET_SECRET, url.searchParams.get("ticket") ?? "", Date.now());
  if (!claims) return errorResponse(401, "unauthorized");
  const headers = new Headers(request.headers);
  headers.delete("authorization");
  headers.delete("cookie");
  headers.set("x-moss-device", claims.device);
  headers.set("x-moss-nonce", claims.nonce);
  headers.set("x-moss-ticket-expires", String(claims.expiresAt));
  headers.set("x-moss-auth-expires", String(claims.authExpiresAt));
  return env.FORWARDER.getByName(claims.object).fetch(new Request("https://forwarder.internal/connect", { method: "GET", headers }));
}
