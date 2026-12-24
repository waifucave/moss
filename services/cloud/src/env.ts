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
  /** Where requests go: the base address (`/v1/messages` is added), and the model's id there. It speaks the Anthropic messages dialect. */
  UPSTREAM_URL: string;
  UPSTREAM_MODEL: string;
  /** Secret: the key for the upstream. */
  UPSTREAM_KEY?: string;
  /** Secret, 32 random bytes as base64url: makes the number an account goes by at the upstream, so that it can't be worked out from the account's id. */
  PERSON_KEY?: string;

  /** Dollars per million tokens there. */
  PRICE_INPUT: string;
  /** Input it keeps for the next request, for five minutes or for an hour, and input it had kept. */
  PRICE_WRITE: string;
  PRICE_WRITE_HOUR: string;
  PRICE_CACHED: string;
  PRICE_OUTPUT: string;
  /** A request longer than so many tokens costs so many times as much there. */
  PRICE_LONG_FROM: string;
  PRICE_LONG_TIMES: string;

  /** Dollars. */
  DAY_PER_PERSON: string;
  DAY_PER_PERSON_LEAST: string;
  TURN_GRACE: string;
  MONTH_FOR_ALL: string;
  /** The day of the month, 1 to 28, on which a month begins here: the day the upstream's own amount is new. */
  MONTH_STARTS_ON: string;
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
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export interface Config {
  model: string;
  upstream: { url: string; model: string; key: string; personKey: string };
  prices: Prices;
  person: { day: number; least: number; grace: number; perMinute: number; atOnce: number };
  all: { month: number; monthStartsOn: number; daySpread: number; shareSpread: number };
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
  const price: Record<string, number> = {};
  for (const name of ["PRICE_INPUT", "PRICE_WRITE", "PRICE_WRITE_HOUR", "PRICE_CACHED", "PRICE_OUTPUT"] as const) {
    const v = nanos(env[name]);
    if (v === undefined) return { missing: name };
    price[name] = v;
  }
  const longFrom = count(env.PRICE_LONG_FROM), longTimes = factor(env.PRICE_LONG_TIMES);
  if (longFrom === undefined) return { missing: "PRICE_LONG_FROM" };
  if (longTimes === undefined) return { missing: "PRICE_LONG_TIMES" };
  const money: Record<string, number> = {};
  for (const name of ["DAY_PER_PERSON", "DAY_PER_PERSON_LEAST", "TURN_GRACE", "MONTH_FOR_ALL"] as const) {
    const v = nanos(env[name]);
    if (v === undefined) return { missing: name };
    // An amount in dollars; a price is dollars per million tokens, so a million times more.
    money[name] = v * 1_000_000;
  }
  const counts: Record<string, number> = {};
  const monthStartsOn = count(env.MONTH_STARTS_ON);
  if (monthStartsOn === undefined || monthStartsOn > 28) return { missing: "MONTH_STARTS_ON" };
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
  if (!env.UPSTREAM_KEY) return { missing: "UPSTREAM_KEY" };
  if (!/^[\w-]{43}$/.test(env.PERSON_KEY ?? "")) return { missing: "PERSON_KEY" };
  return {
    model: env.MODEL,
    upstream: { url: env.UPSTREAM_URL.replace(/\/+$/, ""), model: env.UPSTREAM_MODEL, key: env.UPSTREAM_KEY, personKey: env.PERSON_KEY! },
    prices: { input: price.PRICE_INPUT!, write: price.PRICE_WRITE!, writeHour: price.PRICE_WRITE_HOUR!, cached: price.PRICE_CACHED!, output: price.PRICE_OUTPUT!, long: { from: longFrom, times: longTimes } },
    person: { day: money.DAY_PER_PERSON!, least: money.DAY_PER_PERSON_LEAST!, grace: money.TURN_GRACE!, perMinute: counts.REQUESTS_PER_MINUTE!, atOnce: counts.REQUESTS_AT_ONCE! },
    all: { month: money.MONTH_FOR_ALL!, monthStartsOn, daySpread, shareSpread },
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
