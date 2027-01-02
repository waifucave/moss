// APNs with token-based authentication: a provider token (an ES256 JWT signed with the team's APNs key) and
// one POST per device token to /3/device/<token>.
//
// What goes to Apple is content-free (spec §10): a count and a fixed, localizable "you have N updates"; the
// phone extension opens a sealed preview locally when one is present.

import type { PushApp } from "../../../packages/protocol/src/push-routing";
import { importPkcs8, signJwt } from "./es256";

export interface ApnsConfig {
  /** The APNs key's 10-character Key ID, and the 10-character Team ID. */
  keyId: string;
  teamId: string;
  /** The iOS apps' bundle ids by phone app (`APNS_TOPIC_MOSS`, `APNS_TOPIC_CODE`): configuration, never in code. */
  topics: Record<PushApp, string>;
  /** The .p8 key (PKCS #8 PEM): a secret. */
  privateKey: string;
  productionOrigin: string;
  sandboxOrigin: string;
  /** How long one request may take; PUSH_TIMEOUT_MS when absent. */
  timeoutMs?: number;
}

export interface ApnsTarget {
  token: string;
  env: "production" | "sandbox";
  /** The phone app this token belongs to: a token is one bundle id's, and the app picks the topic it is pushed under. */
  app: PushApp;
}

/**
 * gone: the push service says the target no longer exists (APNs 410 Unregistered, Web Push 404/410): forget it.
 * suspect: APNs calls the token bad or not for this app, which a wrong topic or a sandbox/production mix-up
 * at our end also causes: forget the target only after several in a row.
 */
export type SendOutcome = { ok: true } | { ok: false; gone: boolean; suspect?: boolean; status: number; reason: string };

/** How long one request to a push service may take. */
export const PUSH_TIMEOUT_MS = 10_000;

// APNs wants a provider token refreshed at most every 20 minutes and at least every 60. Every Worker instance
// rounds iat down to the same 40-minute boundary, so the instances mint tokens with one iat between them.
const TOKEN_PERIOD_S = 40 * 60;
const SUSPECT = new Set(["BadDeviceToken", "DeviceTokenNotForTopic"]);

let cached: { cacheKey: string; token: string; iat: number } | null = null;
const keys = new Map<string, Promise<CryptoKey>>();

async function providerToken(config: ApnsConfig, now: number, fresh: boolean): Promise<string> {
  const cacheKey = `${config.teamId}/${config.keyId}`;
  const nowS = Math.floor(now / 1000);
  // After ExpiredProviderToken, mint one stamped now rather than at the boundary.
  const iat = fresh ? nowS : nowS - (nowS % TOKEN_PERIOD_S);
  if (!fresh && cached && cached.cacheKey === cacheKey && cached.iat === iat) return cached.token;
  let key = keys.get(config.privateKey);
  if (!key) {
    key = importPkcs8(config.privateKey);
    keys.set(config.privateKey, key);
  }
  const token = await signJwt({ alg: "ES256", kid: config.keyId }, { iss: config.teamId, iat }, await key);
  if (!fresh) cached = { cacheKey, token, iat };
  return token;
}

// Keeps its old spelling on purpose: clients that keep the old name speak this value on the wire.
/** The notification body: a count, never content. A count of 0 only clears the badge. */
export interface Sealed { kid: string; nonce: string; ciphertext: string }

export function apnsPayload(badge: number, sealed?: Sealed, quiet = false): Record<string, unknown> {
  // The system sets the number by itself; the app is woken, where it may be, to take away what doesn't wait any more.
  if (quiet) return { ...(sealed ? { sealed } : {}), aps: { badge, "content-available": 1 } };
  if (badge === 0) return { aps: { badge: 0 } };
  return {
    ...(sealed ? { sealed } : {}),
    aps: {
      alert: sealed ? { title: "MOSS", body: badge === 1 ? "1 update" : String(badge) + " updates" } : { "loc-key": "CLOVER_UPDATES", "loc-args": [String(badge)] },
      badge,
      sound: "default",
      "mutable-content": 1,
      "thread-id": "clover",
    },
  };
}

export const APNS_TOKEN_RE = /^(?:[0-9a-f]{2}){32,100}$/;

// Keeps its old spelling on purpose: clients that keep the old name speak this value on the wire.
export async function sendApns(config: ApnsConfig, target: ApnsTarget, badge: number, now: number, sealed?: Sealed, quiet = false): Promise<SendOutcome> {
  // An app with no topic configured is nothing to push to: not sent, and the target stays (it is not the token's fault).
  const topic = config.topics[target.app];
  if (typeof topic !== "string" || topic === "") return { ok: false, gone: false, status: 0, reason: "not_configured" };
  const origin = target.env === "sandbox" ? config.sandboxOrigin : config.productionOrigin;
  const body = JSON.stringify(apnsPayload(badge, sealed, quiet));
  let outcome: SendOutcome = { ok: false, gone: false, status: 0, reason: "not sent" };
  for (const fresh of [false, true]) {
    const response = await fetch(`${origin}/3/device/${target.token}`, {
      method: "POST",
      headers: {
        authorization: `bearer ${await providerToken(config, now, fresh)}`,
        "apns-topic": topic,
        "apns-push-type": "alert",
        "apns-priority": quiet || badge === 0 ? "5" : "10",
        "apns-expiration": String(Math.floor(now / 1000) + 24 * 3600),
        // (A quiet one never takes the place of an alert that is on its way. A sealed alert takes nobody's: what it is about is the phone's
        // to know, and the app puts a newer one about the same thing in the older one's place.)
        ...(quiet ? { "apns-collapse-id": "moss-quiet" } : sealed ? {} : { "apns-collapse-id": "clover-updates" }),
        "content-type": "application/json",
      },
      body,
      signal: AbortSignal.timeout(config.timeoutMs ?? PUSH_TIMEOUT_MS),
    });
    if (response.status === 200) return { ok: true };
    const reason = ((await response.json().catch(() => ({}))) as { reason?: string }).reason ?? `http ${response.status}`;
    outcome = { ok: false, gone: response.status === 410, suspect: SUSPECT.has(reason), status: response.status, reason };
    // An expired provider token is retried once with a fresh one; nothing else is retried here.
    if (!(response.status === 403 && reason === "ExpiredProviderToken")) break;
  }
  return outcome;
}
