// HTTP v1. Only paired, signed targets receive high-priority data messages.
import type { PushApp } from "../../../packages/protocol/src/push-routing";
import { b64u, fromB64, utf8 } from "../../shared/encoding";
import type { Env } from "./env";
import type { Sealed, SendOutcome } from "./apns";
import { pushTimeoutMs } from "./env";

export interface FcmTarget { token: string; app: PushApp }
export const FCM_TOKEN_RE = /^[A-Za-z0-9_:-]{100,4096}$/;
interface FcmConfig { project_id: string; client_email: string; private_key: string }

export function fcmConfig(env: Env): FcmConfig | null {
  try {
    const c = JSON.parse(env.FCM_SERVICE_ACCOUNT ?? "") as FcmConfig;
    return /^[a-z][a-z0-9-]{4,29}$/.test(c.project_id) && c.client_email && c.private_key ? c : null;
  } catch { return null; }
}

const oauth = "https://oauth2.googleapis.com/token";
let cached: { email: string; until: number; access: string } | undefined;

async function accessToken(config: FcmConfig, now: number, timeout: number): Promise<string> {
  if (cached?.email === config.client_email && now < cached.until) return cached.access;
  const iat = Math.floor(now / 1000);
  const claims = { iss: config.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: oauth, iat, exp: iat + 3600 };
  const input = b64u(utf8(JSON.stringify({ alg: "RS256", typ: "JWT" }))) + "." + b64u(utf8(JSON.stringify(claims)));
  const der = fromB64(config.private_key.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, ""));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, utf8(input));
  const assertion = input + "." + b64u(new Uint8Array(signature));
  const response = await fetch(oauth, {
    method: "POST", signal: AbortSignal.timeout(timeout), redirect: "manual",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  const result = await response.json<{ access_token?: string; expires_in: number }>();
  if (!response.ok || !result.access_token) throw new Error("FCM unavailable");
  cached = { email: config.client_email, until: now + (result.expires_in - 60) * 1000, access: result.access_token };
  return cached.access;
}

/** `still`: whether the phone is still there to be sent to, asked before a second send: it may have been removed while the first was on its way. */
export async function sendFcm(env: Env, target: FcmTarget, sealed: Sealed | undefined, now: number, quiet = false, still: () => boolean = () => true): Promise<SendOutcome> {
  const config = fcmConfig(env);
  if (!config || !sealed) return { ok: false, gone: false, status: 0, reason: "not_configured" };
  const timeout = pushTimeoutMs(env);
  type Refusal = { error?: { details?: { errorCode?: string }[] } } | null;
  let error = null as Refusal, status = 0;
  // An access token Google no longer takes is replaced once; nothing else is tried again here.
  for (const again of [false, true]) {
    const access = await accessToken(config, now, timeout);
    if (again && !still()) return { ok: false, gone: false, status: 0, reason: "removed" };
    const response = await fetch("https://fcm.googleapis.com/v1/projects/" + config.project_id + "/messages:send", {
      method: "POST", signal: AbortSignal.timeout(timeout), redirect: "manual",
      headers: { authorization: "Bearer " + access, "content-type": "application/json" },
      body: JSON.stringify({ message: { token: target.token, data: quiet ? { ...sealed, quiet: "1" } : sealed, android: quiet ? { priority: "NORMAL", ttl: "86400s", collapse_key: "quiet" } : { priority: "HIGH", ttl: "86400s" } } }),
    });
    if (response.ok) return { ok: true };
    status = response.status;
    error = await response.json<Refusal>().catch(() => null);
    if (status !== 401) break;
    cached = undefined;
    if (again) break;
  }
  const gone = error?.error?.details?.some(d => d.errorCode === "UNREGISTERED") === true;
  return { ok: false, gone, status, reason: "fcm" };
}
