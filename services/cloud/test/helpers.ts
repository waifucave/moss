// Test helpers inside workerd: account tokens from the test signing key, the Worker with a test's own settings, and the made-up upstream's memory.
import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";

import { b64u, utf8 } from "../../shared/encoding";
import cloud from "../src/index";
import type { Env } from "../src/env";
import type { Plan, Sent } from "./node/upstream";

export const ORIGIN = "https://cloud.test";
const signingKeys = JSON.parse(env.TEST_SIGNING_KEYS ?? "{}") as { es256: JsonWebKey & { kid: string } };

export async function accountToken(o: { account: string; device?: string; aud?: string; erase?: boolean }): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "ES256", kid: signingKeys.es256.kid, typ: "JWT" };
  const claims = { iss: env.ACCOUNT_ISSUER, aud: o.aud ?? env.CLOUD_AUDIENCE, sub: o.account, dev: o.device ?? "studio", iat: now, exp: now + 300, ...(o.erase ? { erase: true } : {}) };
  const input = `${b64u(utf8(JSON.stringify(header)))}.${b64u(utf8(JSON.stringify(claims)))}`;
  const { kid: _kid, alg: _alg, use: _use, key_ops: _ops, ...bare } = signingKeys.es256 as JsonWebKey & { kid: string; use?: string };
  const key = await crypto.subtle.importKey("jwk", bare, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return `${input}.${b64u(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(input))))}`;
}

let n = 0;
export const uniqueAccount = (): string => `acct-${Date.now().toString(36)}-${++n}`;

/** The Worker as one test has it: open to everyone unless it says otherwise, with everybody's amounts to itself. */
export function service(settings: Partial<Env> = {}) {
  const all = `all-${Date.now().toString(36)}-${++n}`;
  const here = { ...env, ACCESS: "everyone", ALL: { getByName: () => env.ALL.getByName(all) } as unknown as Env["ALL"], ...settings } as Env;
  /** Waits for what is counted after the answer too. */
  const fetch = async (request: Request): Promise<{ status: number; text: string; headers: Headers }> => {
    const ctx = createExecutionContext();
    const res = await cloud.fetch(request, here, ctx);
    const text = await res.text();
    await waitOnExecutionContext(ctx);
    return { status: res.status, text, headers: res.headers };
  };
  const call = (token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(new Request(`${ORIGIN}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) }));
  return {
    env: here, all: () => env.ALL.getByName(all), call,
    ask: (token: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) => call(token, "POST", "/v1/chat/completions", { ...chat(), ...body }, headers),
    allowance: async (token: string) => JSON.parse((await call(token, "GET", "/v1/allowance")).text) as { model: string; usedPercent: number; resetsAt: number; reduced: boolean; everyone?: { usedPercent: number; resetsAt: number } },
    status: async () => JSON.parse((await call("made-up-status-key", "GET", "/v1/status")).text) as any,
  };
}

/** One request of a turn, as MOSS's runtime sends it. */
export const chat = (text = "hi"): Record<string, unknown> => ({ model: "muse-ember-1.1", messages: [{ role: "system", content: "You are a bot." }, { role: "user", content: text }], stream: true, stream_options: { include_usage: true } });
export const errorOf = (r: { text: string }): { code: string; message: string; resets_in_seconds?: number } => (JSON.parse(r.text) as { error: { code: string; message: string } }).error;
/** The text of a streamed answer. */
export const said = (r: { text: string }): string => frames(r).flatMap((f) => (f.choices ?? []).map((c: any) => c.delta?.content ?? "")).join("");
export const frames = (r: { text: string }): any[] => r.text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)));

export const plan = async (...plans: Plan[]): Promise<void> => void (await fetch("https://control.test/plan", { method: "POST", body: JSON.stringify(plans) }));
export const upstream = async (): Promise<{ sent: Sent[]; given: number }> => (await (await fetch("https://control.test/sent")).json()) as { sent: Sent[]; given: number };
export const forget = async (): Promise<void> => void (await fetch("https://control.test/forget", { method: "POST" }));
