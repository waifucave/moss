// The account's deletion at the other services (PROTOCOL.md, "Deleting the account"). The account's object has already
// wiped its own rows and keeps only a mark that refuses every call of the account; this tells each other service to
// forget the account, with an erase token this service mints for itself (never for a device: `erase: true`, which a
// service takes on its account wipe alone and refuses everywhere else), then deletes the person's sign-in at the
// Supabase project. Each step is retried by the object's alarm until it is confirmed; the sign-in goes last, so the
// person's session still works to ask how far the deletion got until everything else is done.
//
// A device the person removed is told to the same services the same way (PROTOCOL.md, "Revocation"), with a revoke token that is good for
// that one device's removal and nothing else.

import { b64u } from "../../shared/encoding";
import { fetchableUrl } from "../../shared/web";
import type { Env } from "./env";
import { signerFor } from "./keys";
import { DELETION_STEPS, type DeletionStep, REVOKE_STEPS, type RevokeStep } from "./wire";

const TIMEOUT_MS = 10_000;
/** An erase or revoke token lives as long as an ordinary one; it is used at once. */
const ERASE_TOKEN_SECONDS = 300;
/** The token's `dev`: not a device id (lowercase base32 of 32 characters), so it can never be one. */
export const ERASE_DEVICE = "account-erase";
/** The same for a revoke token; the device it is about is its `revoke`. */
export const REVOKE_DEVICE = "account-revoke";

interface ServiceStep {
  /** Its place in `AUDIENCES` (hooks, push, handshake, cloud: the order the deploy renders them in): its token audience and,
   *  without a URL or a binding, its host. */
  index: number;
  path: string;
  /** What a removed device's id is put after, at a service that keeps something of a device. */
  devices?: string;
  url: keyof Pick<Env, "HOOKS_URL" | "PUSH_URL" | "HANDSHAKE_URL" | "CLOUD_URL">;
  binding: keyof Pick<Env, "HOOKS_SERVICE" | "PUSH_SERVICE" | "HANDSHAKE_SERVICE" | "CLOUD_SERVICE">;
}

const SERVICES: Record<Exclude<DeletionStep, "sign-in">, ServiceStep> = {
  hooks: { index: 0, path: "/v1/account", devices: "/v1/devices/", url: "HOOKS_URL", binding: "HOOKS_SERVICE" },
  push: { index: 1, path: "/v1/account", devices: "/v1/devices/", url: "PUSH_URL", binding: "PUSH_SERVICE" },
  handshake: { index: 2, path: "/v1/accounts/self", devices: "/v1/accounts/self/devices/", url: "HANDSHAKE_URL", binding: "HANDSHAKE_SERVICE" },
  cloud: { index: 3, path: "/v1/account", url: "CLOUD_URL", binding: "CLOUD_SERVICE" },
};

const AUD_RE = /^[a-z0-9.-]{1,253}$/;

const listed = (text: string | undefined): string[] => (text ?? "").split(",").map((a) => a.trim());

/** The steps this Worker's deletions take: a wipe at each service that runs (`DELETION_SERVICES`, which the deploy fills in from what is there), then
 *  the sign-in. A service that isn't there would never confirm, and the sign-in would never go. */
export function stepsOf(env: Pick<Env, "DELETION_SERVICES">): DeletionStep[] {
  const running = listed(env.DELETION_SERVICES);
  return DELETION_STEPS.filter((s) => s === "sign-in" || running.includes(s));
}

/**
 * Why this Worker can't finish an account's deletion, or undefined when it can: the sign-in's deletion needs the
 * project's URL and service-role key, and it must know which services run, each with its audience. Checked before anything is deleted, so a
 * deletion never half-starts on a Worker that could never finish it (the request answers 503).
 */
export function deletionUnavailable(env: Pick<Env, "AUTH_URL" | "AUTH_SERVICE_ROLE_KEY" | "AUDIENCES" | "DELETION_SERVICES">): string | undefined {
  if (!env.AUTH_SERVICE_ROLE_KEY) return "the sign-in project's service-role key isn't set";
  if (!env.AUTH_URL || !fetchableUrl(env.AUTH_URL)) return "the sign-in project's URL isn't set";
  const running = listed(env.DELETION_SERVICES), auds = listed(env.AUDIENCES);
  if (running.some((name) => !Object.hasOwn(SERVICES, name))) return "which services run isn't set";
  if (running.some((name) => !AUD_RE.test(auds[SERVICES[name as keyof typeof SERVICES].index] ?? ""))) return "a running service's audience isn't set";
  return undefined;
}

/** Runs one step; true once the service confirms it (or says there was nothing of the account to forget). */
export async function runDeletionStep(env: Env, account: string, step: DeletionStep): Promise<boolean> {
  try {
    if (step === "sign-in") return await deleteSignIn(env, account);
    const status = await tellService(env, account, SERVICES[step], SERVICES[step].path, { dev: ERASE_DEVICE, erase: true });
    return status === 204 || status === 200;
  } catch {
    return false;
  }
}

/** The services that run and are told of a removed device. */
export function revokeStepsOf(env: Pick<Env, "DELETION_SERVICES">): RevokeStep[] {
  const running = listed(env.DELETION_SERVICES);
  return REVOKE_STEPS.filter((s) => running.includes(s));
}

/** Tells one service that `device` was removed; true once it confirms it, or says the whole account is gone there. */
export async function runRevokeStep(env: Env, account: string, device: string, step: RevokeStep): Promise<boolean> {
  try {
    const s = SERVICES[step];
    const status = await tellService(env, account, s, `${s.devices}${encodeURIComponent(device)}`, { dev: REVOKE_DEVICE, revoke: device });
    return status === 204 || status === 200 || status === 410;
  } catch {
    return false;
  }
}

/** A DELETE at a service with a token of this service's own; the status, or undefined when there is no way to it. */
async function tellService(env: Env, account: string, s: ServiceStep, path: string, claims: Record<string, unknown>): Promise<number | undefined> {
  const aud = env.AUDIENCES.split(",").map((a) => a.trim())[s.index];
  if (!aud || !AUD_RE.test(aud)) return undefined;
  const binding = env[s.binding];
  const base = env[s.url] || `https://${aud}`;
  if (!binding && !fetchableUrl(base)) return undefined;
  const iat = Math.floor(Date.now() / 1000);
  const token = await signerFor(env).sign({
    iss: env.ISSUER, aud, sub: account, iat, exp: iat + ERASE_TOKEN_SECONDS,
    jti: b64u(crypto.getRandomValues(new Uint8Array(12))), ...claims,
  });
  const url = `${base.replace(/\/+$/, "")}${path}`;
  const init: RequestInit = { method: "DELETE", headers: { authorization: `Bearer ${token}` }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) };
  const res = binding ? await binding.fetch(url, init) : await fetch(url, init);
  await res.body?.cancel();
  return res.status;
}

/** GoTrue's admin delete, with the project's service-role key: the person's email and sign-in identities go. */
async function deleteSignIn(env: Env, account: string): Promise<boolean> {
  const key = env.AUTH_SERVICE_ROLE_KEY;
  if (!key || !env.AUTH_URL || !fetchableUrl(env.AUTH_URL)) return false;
  const res = await fetch(`${env.AUTH_URL.replace(/\/+$/, "")}/auth/v1/admin/users/${encodeURIComponent(account)}`, {
    method: "DELETE",
    headers: { apikey: key, authorization: `Bearer ${key}` },
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  await res.body?.cancel();
  // 404: the project has no such user any more (deleted before, by this or by hand).
  return res.ok || res.status === 404;
}

/** When to try the pending steps again: soon at first, then less often, never longer than six hours apart. */
export function retryDelayMs(tries: number): number {
  const ladder = [60_000, 10 * 60_000, 3600_000];
  return ladder[tries] ?? 6 * 3600_000;
}
