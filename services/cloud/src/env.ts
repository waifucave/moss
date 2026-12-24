import { fetchableUrl } from "../../shared/web";
import type { AccountUseDO } from "./account-do";
import type { AllUseDO } from "./all-do";
import { nanos, type Prices } from "./money";

export interface Env {
  /** One object per account: what it used, by day. */
  USE: DurableObjectNamespace<AccountUseDO>;
  /** One object for everybody together: the day's and the month's amounts. */
  ALL: DurableObjectNamespace<AllUseDO>;
  /** Per client address, before a token is checked. */
  ADDRESS_RATE: RateLimit;

  ACCOUNT_ISSUER: string;
  /** The account service's keys: inline, or at a URL fetched and cached (shared/jwks.ts), which wins when set. */
  ACCOUNT_JWKS?: string;
  ACCOUNT_JWKS_URL?: string;
  /** Production: a service binding to the account service, for its JWKS (shared/jwks.ts). */
  ACCOUNT_SERVICE?: Fetcher;
  /** The `aud` an account token must carry for this service. */
  CLOUD_AUDIENCE: string;

  /** Who is served: "everyone", or only the accounts of ALLOWED_ACCOUNTS. Anything but "everyone" is the list, and an empty list serves nobody. */
  ACCESS?: string;
  /** Account ids, comma-separated. */
  ALLOWED_ACCOUNTS?: string;
  /** Account ids that also see how much everybody together used, comma-separated. */
  OWNER_ACCOUNTS?: string;

  /** The model's name for the outside, the only one a request may ask for. */
  MODEL: string;
  /** Where requests go: the base address (`/chat/completions` is added), the model's id there, and the dialect spoken there. */
  UPSTREAM_URL: string;
  UPSTREAM_MODEL: string;
  UPSTREAM_DIALECT: string;
  /** The field that dialect's output limit goes in: "max_completion_tokens" (the default) or "max_tokens". */
  UPSTREAM_OUTPUT_FIELD?: string;
  /** The header that keeps a conversation's requests together there, where it has one: its cache of what it read already depends on it. */
  UPSTREAM_SESSION_HEADER?: string;
  /** Secret: the key for the upstream. */
  UPSTREAM_KEY?: string;

  /** Dollars per million tokens there. */
  PRICE_INPUT: string;
  PRICE_CACHED: string;
  PRICE_OUTPUT: string;

  /** Dollars. */
  DAY_PER_PERSON: string;
  DAY_PER_PERSON_LEAST: string;
  TURN_GRACE: string;
  MONTH_FOR_ALL: string;
  /** How many times an even day's part of what is left of the month one day may use. */
  DAY_SPREAD: string;
  /** How many times an even part of the day's ceiling one person may use. */
  SHARE_SPREAD: string;

  REQUESTS_PER_MINUTE: string;
  REQUESTS_AT_ONCE: string;
  MAX_INPUT_TOKENS: string;
  MAX_OUTPUT_TOKENS: string;
  MAX_EFFORT: string;
  /** How long one answer may take, in seconds. */
  MAX_SECONDS: string;
  KEEP_DAYS: string;

  /** Secret: what `GET /v1/status` asks for. Unset, there is no status. */
  STATUS_KEY?: string;
}

/** Every effort the model takes, weakest first. */
export const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export interface Config {
  model: string;
  upstream: { url: string; model: string; key: string; outputField: "max_completion_tokens" | "max_tokens"; sessionHeader?: string };
  prices: Prices;
  person: { day: number; least: number; grace: number; perMinute: number; atOnce: number };
  all: { month: number; daySpread: number; shareSpread: number };
  maxInput: number;
  maxOutput: number;
  maxEffort: Effort;
  maxMs: number;
}

const count = (v: string | undefined): number | undefined => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isSafeInteger(n) && n > 0 ? n : undefined;
};
const factor = (v: string | undefined): number | undefined => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) && n >= 1 ? n : undefined;
};

/** The settings read whole, or the name of the first one that is missing or makes no sense: the service then serves nobody
 *  rather than guess a limit or a price. */
export function configOf(env: Env): Config | { missing: string } {
  const prices = { input: nanos(env.PRICE_INPUT), cached: nanos(env.PRICE_CACHED), output: nanos(env.PRICE_OUTPUT) };
  for (const [name, v] of [["PRICE_INPUT", prices.input], ["PRICE_CACHED", prices.cached], ["PRICE_OUTPUT", prices.output]] as const) if (v === undefined) return { missing: name };
  const money: Record<string, number> = {};
  for (const name of ["DAY_PER_PERSON", "DAY_PER_PERSON_LEAST", "TURN_GRACE", "MONTH_FOR_ALL"] as const) {
    const v = nanos(env[name]);
    if (v === undefined) return { missing: name };
    // An amount in dollars; a price is dollars per million tokens, so a million times more.
    money[name] = v * 1_000_000;
  }
  const counts: Record<string, number> = {};
  for (const name of ["REQUESTS_PER_MINUTE", "REQUESTS_AT_ONCE", "MAX_INPUT_TOKENS", "MAX_OUTPUT_TOKENS", "MAX_SECONDS"] as const) {
    const v = count(env[name]);
    if (v === undefined) return { missing: name };
    counts[name] = v;
  }
  const daySpread = factor(env.DAY_SPREAD), shareSpread = factor(env.SHARE_SPREAD);
  if (daySpread === undefined) return { missing: "DAY_SPREAD" };
  if (shareSpread === undefined) return { missing: "SHARE_SPREAD" };
  if (!(EFFORTS as readonly string[]).includes(env.MAX_EFFORT)) return { missing: "MAX_EFFORT" };
  if (!env.MODEL) return { missing: "MODEL" };
  if (!env.UPSTREAM_URL || !fetchableUrl(env.UPSTREAM_URL)) return { missing: "UPSTREAM_URL" };
  if (!env.UPSTREAM_MODEL) return { missing: "UPSTREAM_MODEL" };
  if (env.UPSTREAM_DIALECT !== "openai-chat") return { missing: "UPSTREAM_DIALECT" };
  if (!env.UPSTREAM_KEY) return { missing: "UPSTREAM_KEY" };
  const outputField = env.UPSTREAM_OUTPUT_FIELD || "max_completion_tokens";
  if (outputField !== "max_completion_tokens" && outputField !== "max_tokens") return { missing: "UPSTREAM_OUTPUT_FIELD" };
  const sessionHeader = env.UPSTREAM_SESSION_HEADER;
  if (sessionHeader && !/^x-[a-z0-9-]{1,60}$|^session[_-]id$/.test(sessionHeader)) return { missing: "UPSTREAM_SESSION_HEADER" };
  return {
    model: env.MODEL,
    upstream: { url: env.UPSTREAM_URL.replace(/\/+$/, ""), model: env.UPSTREAM_MODEL, key: env.UPSTREAM_KEY, outputField, ...(sessionHeader ? { sessionHeader } : {}) },
    prices: prices as Prices,
    person: { day: money.DAY_PER_PERSON!, least: money.DAY_PER_PERSON_LEAST!, grace: money.TURN_GRACE!, perMinute: counts.REQUESTS_PER_MINUTE!, atOnce: counts.REQUESTS_AT_ONCE! },
    all: { month: money.MONTH_FOR_ALL!, daySpread, shareSpread },
    maxInput: counts.MAX_INPUT_TOKENS!,
    maxOutput: counts.MAX_OUTPUT_TOKENS!,
    maxEffort: env.MAX_EFFORT as Effort,
    maxMs: counts.MAX_SECONDS! * 1000,
  };
}

export const listOf = (value: string | undefined): Set<string> => new Set((value ?? "").split(",").map((s) => s.trim()).filter((s) => s !== ""));

/** Whether an account is served. The list holds until ACCESS says "everyone" in so many letters. */
export const served = (env: Pick<Env, "ACCESS" | "ALLOWED_ACCOUNTS">, account: string): boolean => env.ACCESS === "everyone" || listOf(env.ALLOWED_ACCOUNTS).has(account);

export function keepDays(env: Pick<Env, "KEEP_DAYS">): number {
  return Math.min(count(env.KEEP_DAYS) ?? 60, 60);
}
