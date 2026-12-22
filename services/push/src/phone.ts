import { b64u, fromB64u, sha256, utf8 } from "../../shared/encoding";
import type { Env } from "./env";
import type { Sealed } from "./apns";
import type { Target } from "./push-do";

export const phoneId = /^[a-z2-7]{32}$/;
type Phone = Exclude<Target, { kind: "webpush" }>;

export async function verifyClaim(body: Record<string, unknown>, target: Phone, account: string, device: string, phone: string): Promise<string | null> {
  const { at, publicKey, signature } = body;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || Math.abs(Date.now() - at) > 300_000 ||
      typeof publicKey !== "string" || !/^[\w-]{43}$/.test(publicKey) ||
      typeof signature !== "string" || !/^[\w-]{86}$/.test(signature)) return null;
  try {
    const raw = fromB64u(publicKey);
    if (b64u(raw) !== publicKey) return null;
    const key = await crypto.subtle.importKey("raw", raw, "Ed25519", false, ["verify"]);
    const message = ["moss/phone-push/1", account, device, phone, target.app, target.kind === "fcm" ? "fcm" : target.env, target.token, at].join("\n");
    return await crypto.subtle.verify("Ed25519", key, fromB64u(signature), utf8(message)) ? publicKey : null;
  } catch { return null; }
}

// Separate namespace within PUSH, one atomic pin per token across all accounts.
// No raw address, account id or alert history in the index.
export async function pin(env: Env, target: Phone, owner: string, key?: string): Promise<boolean> {
  const id = b64u(await sha256(utf8("phone-token|" + target.token)));
  return env.PUSH.getByName(id).pin(owner, key);
}

export function parseSealed(input: unknown): Record<string, Sealed> | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const entries = Object.entries(input);
  if (!entries.length || entries.length > 64) return null;
  const out: Record<string, Sealed> = {};
  for (const [id, value] of entries) {
    if (!phoneId.test(id) || !value || typeof value !== "object") return null;
    const { kid, nonce, ciphertext } = value as Partial<Sealed>;
    if (typeof kid !== "string" || !/^[\w-]{22}$/.test(kid) ||
        typeof nonce !== "string" || !/^[\w-]{16}$/.test(nonce) ||
        typeof ciphertext !== "string" || !/^[\w-]{23,3000}$/.test(ciphertext)) return null;
    out[id] = { kid, nonce, ciphertext };
  }
  return out;
}
