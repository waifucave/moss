// MOSS Cloud (PROTOCOL.md): the model MOSS offers by itself, free, with an allowance that is new each day. It takes the model requests of signed-in MOSS
// accounts, passes them to the upstream set for it with a key only it holds, streams the answer back and counts what the upstream says it used.
//   POST   /v1/chat/completions   one request of a turn (the OpenAI chat dialect, streamed)
//   GET    /v1/allowance          { model, usedPercent, resetsAt, reduced, everyone? }: the caller's own day
//   DELETE /v1/account            the account's deletion, on the account service's erase token alone
//   GET    /v1/status             what everybody together used, for whoever runs the service (STATUS_KEY)
//
// What is asked and answered is never written down: not in a log, not in an error, not beside the amounts. An error's own words are ours, never the
// upstream's, which may quote the request.
import { bearerToken, type AccountIdentity } from "../../shared/account-token";
import { b64u, sha256, utf8 } from "../../shared/encoding";
import { json, readBodyCapped, TooLarge } from "../../shared/http";
import { verifyAccountTokenFrom, verifyEraseTokenFrom } from "../../shared/jwks";
import { addressKey } from "../../shared/web";
import type { AccountLimits, AccountUseDO, Spent } from "./account-do";
import type { AllLimits, AllUseDO, Overview } from "./all-do";
import { configOf, listOf, served, type Config, type Env } from "./env";
import { costOf, nextDay, nextMonth, type Usage } from "./money";
import { prepare } from "./request";
import { passOn, tokensOf, type Heard } from "./stream";

export { AccountUseDO } from "./account-do";
export { AllUseDO } from "./all-do";

/** Pictures travel in the request. */
const MAX_BODY_BYTES = 24 * 1024 * 1024;
const SESSION_RE = /^[\x21-\x7e]{1,200}$/;
/** An answer may be this many bytes for each token it was allowed, before it is taken that the upstream doesn't keep to the limit. */
const BYTES_A_TOKEN = 12;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      return await serve(request, env, ctx);
    } catch (err) {
      console.error(`cloud: unhandled ${err instanceof Error ? err.name : "error"}`);
      return refusal(500, "internal", "MOSS Cloud ran into a problem.");
    }
  },
} satisfies ExportedHandler<Env>;

/** A refusal in the shape the runtime's chat adapter reads: `code` decides what MOSS does with it. */
function refusal(status: number, code: string, message: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Response {
  return json({ error: { type: code, code, message, ...extra } }, status, headers);
}
const waits = (seconds: number, message = "Too many requests at once. This one is asked again in a moment."): Response => refusal(429, "rate_limited", message, {}, { "retry-after": String(seconds) });
/** Nothing more until `until`: the runtime doesn't ask again before that. `usage_limit_reached` is the person's own day, `usage_limit_exceeded` everybody's. */
function usedUp(code: "usage_limit_reached" | "usage_limit_exceeded", message: string, until: number, now: number): Response {
  const seconds = Math.max(1, Math.ceil((until - now) / 1000));
  return refusal(429, code, message, { resets_at: Math.round(until / 1000), resets_in_seconds: seconds }, { "retry-after": String(seconds) });
}

const hashed = async (what: string): Promise<string> => b64u(await sha256(utf8(what)));
const accountObject = async (env: Env, account: string): Promise<DurableObjectStub<AccountUseDO>> => env.USE.getByName(await hashed(`cloud-account|${account}`));
const allObject = (env: Env): DurableObjectStub<AllUseDO> => env.ALL.getByName("all");

const lostMs = (c: Config): number => c.maxMs + 60_000;
const allLimits = (c: Config): AllLimits => ({ ...c.all, most: c.person.day, least: c.person.least, lostMs: lostMs(c) });
const accountLimits = (c: Config, share: number): AccountLimits => ({ share, grace: c.person.grace, perMinute: c.person.perMinute, atOnce: c.person.atOnce, lostMs: lostMs(c) });

async function serve(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const route = `${request.method} ${new URL(request.url).pathname}`;
  if (route === "GET /v1/status") return status(request, env);
  if (!["POST /v1/chat/completions", "GET /v1/allowance", "DELETE /v1/account"].includes(route)) return refusal(404, "not_found", "There is nothing here.");
  if (!(await env.ADDRESS_RATE.limit({ key: addressKey(request) })).success) return waits(60);
  const token = bearerToken(request);
  if (route === "DELETE /v1/account") {
    const erased = token ? await verifyEraseTokenFrom(token, env, env.CLOUD_AUDIENCE) : null;
    if (!erased) return refusal(401, "unauthorized", "Not allowed.");
    await (await accountObject(env, erased.account)).erase(Date.now());
    return new Response(null, { status: 204 });
  }
  const who = token ? await verifyAccountTokenFrom(token, env, env.CLOUD_AUDIENCE) : null;
  if (!who) return refusal(401, "unauthorized", "Sign in to your MOSS account again.");
  if (!served(env, who.account)) return refusal(403, "not_served", "MOSS Cloud isn't open to this account yet.");
  const c = configOf(env);
  if ("missing" in c) {
    // The setting's name, never a value.
    console.error(`cloud: ${c.missing} isn't set, or makes no sense`);
    return refusal(503, "not_configured", "MOSS Cloud isn't set up yet.");
  }
  return route === "GET /v1/allowance" ? allowance(env, c, who.account) : answer(request, env, ctx, c, who);
}

const percent = (part: number, whole: number): number => (whole <= 0 ? 100 : Math.min(100, Math.round((part / whole) * 1000) / 10));

async function allowance(env: Env, c: Config, account: string): Promise<Response> {
  const now = Date.now();
  const own = await accountObject(env, account);
  const [all, used] = await Promise.all([allObject(env).share(allLimits(c), now), own.today(now, lostMs(c))]);
  if (used === null) return refusal(410, "account_deleted", "This account was deleted.");
  return json({
    model: c.model, usedPercent: percent(used, all.share), resetsAt: nextDay(now), reduced: all.reduced,
    ...(listOf(env.OWNER_ACCOUNTS).has(account) ? { everyone: { usedPercent: percent(all.month, c.all.month), resetsAt: nextMonth(now) } } : {}),
  });
}

async function answer(request: Request, env: Env, ctx: ExecutionContext, c: Config, who: AccountIdentity): Promise<Response> {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(await readBodyCapped(request, MAX_BODY_BYTES)));
  } catch (err) {
    return err instanceof TooLarge ? refusal(413, "request_too_large", "The request is too large.") : refusal(400, "bad_request", "The request can't be read.");
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return refusal(400, "bad_request", "The request can't be read.");
  const p = prepare(raw as Record<string, unknown>, c);
  if ("refused" in p) return refusal(p.refused === "model_not_found" ? 404 : 400, p.refused, p.message);

  const now = Date.now(), id = crypto.randomUUID();
  const worst = costOf({ input: p.input, output: p.output }, c.prices);
  const all = allObject(env), own = await accountObject(env, who.account);
  const taken = await all.take(id, worst, allLimits(c), now);
  if (!taken.ok) {
    if (taken.why === "busy") return waits(5);
    return usedUp("usage_limit_exceeded", taken.why === "month" ? "MOSS Cloud's free use is used up for this month, by everybody together." : "MOSS Cloud's free use is used up for today, by everybody together.", taken.until, now);
  }
  const begun = await own.begin(id, worst, p.midTurn, accountLimits(c, taken.share), now);
  if (!begun.ok) {
    await all.release(id);
    if (begun.why === "deleted") return refusal(410, "account_deleted", "This account was deleted.");
    if (begun.why === "busy") return waits(begun.retrySeconds);
    return usedUp("usage_limit_reached", taken.reduced ? "Your free use of MOSS Cloud is used up for today. It is smaller today because many people use it." : "Your free use of MOSS Cloud is used up for today.", nextDay(now), now);
  }

  const nothingUsed = async (trouble?: number): Promise<void> => {
    await Promise.all([own.settle(id, null), all.release(id, trouble === undefined ? undefined : { at: Date.now(), status: trouble })]);
  };
  const settle = async (heard: Heard): Promise<void> => {
    // Told by the upstream; else reckoned from what went through, at the prices set, never nothing. Everybody's amount takes the input as read anew.
    const usage: Usage = heard.usage ?? { input: p.usual, output: tokensOf(heard.bytes) };
    const inputCost = costOf({ ...usage, output: 0 }, c.prices), outputCost = costOf({ input: 0, output: usage.output }, c.prices);
    const spent: Spent = { measured: heard.usage !== undefined, inputTokens: usage.input, inputCost, outputCost };
    const first = await own.settle(id, spent);
    await all.settle(id, inputCost + outputCost, first, { usage, measured: spent.measured, whole: heard.whole }, Date.now());
  };

  const given = new AbortController();
  const late = setTimeout(() => given.abort(), c.maxMs);
  const session = request.headers.get("x-moss-session");
  let res: Response;
  try {
    res = await fetch(`${c.upstream.url}/chat/completions`, {
      method: "POST",
      // Never to another address.
      redirect: "manual",
      signal: given.signal,
      headers: {
        authorization: `Bearer ${c.upstream.key}`, "content-type": "application/json", accept: "text/event-stream",
        // Which conversation it is, so its beginning is found read already; a number of our own, not MOSS's and not the account's.
        ...(c.upstream.sessionHeader !== undefined && session !== null && SESSION_RE.test(session) ? { [c.upstream.sessionHeader]: (await hashed(`cloud-session|${who.account}|${session}`)).slice(0, 32) } : {}),
      },
      body: p.body,
    });
  } catch {
    clearTimeout(late);
    // Given up by us: the upstream had the request all that time and may have read it. Not reached at all: nothing.
    if (given.signal.aborted) {
      await settle({ bytes: 0, whole: false });
      return refusal(502, "upstream_error", "The model took too long to answer.");
    }
    await nothingUsed(0);
    return refusal(502, "upstream_error", "The model can't be reached right now.");
  }
  if (!res.ok || res.body === null) {
    clearTimeout(late);
    const refused = await refusedBy(res);
    await nothingUsed(refused.code === "context_length_exceeded" || refused.code === "bad_request" ? undefined : res.status);
    return refused.answer(now);
  }
  const stream = passOn(res.body, {
    model: c.model, mostBytes: p.output * BYTES_A_TOKEN,
    giveUp: () => given.abort(),
    ended: (heard) => { clearTimeout(late); ctx.waitUntil(settle(heard)); },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" } });
}

/** The upstream's refusal in our own words. Its text is read only for whether the conversation is too long for it, and goes nowhere. */
async function refusedBy(res: Response): Promise<{ code: string; answer(now: number): Response }> {
  const said = res.status === 400 || res.status === 413 ? (await res.text().catch(() => "")).slice(0, 8_192) : (await res.body?.cancel().catch(() => undefined), "");
  const as = (code: string, make: (now: number) => Response) => ({ code, answer: make });
  if (/context_length_exceeded|maximum context length|too many tokens|prompt is too long/i.test(said)) return as("context_length_exceeded", () => refusal(400, "context_length_exceeded", "The conversation is longer than the model can read at once."));
  if (res.status === 400 || res.status === 413 || res.status === 422) return as("bad_request", () => refusal(400, "bad_request", "The model didn't take the request."));
  if (res.status === 429) {
    const after = Number(res.headers.get("retry-after"));
    const seconds = Number.isFinite(after) && after > 0 ? Math.ceil(after) : 5;
    // Its own limit is used up for long: nobody is served until then, so nothing is asked again meanwhile.
    if (seconds > 120) return as("usage_limit_exceeded", (now) => usedUp("usage_limit_exceeded", "MOSS Cloud's model takes no more requests for now.", now + seconds * 1000, now));
    return as("rate_limited", () => waits(seconds, "The model has too many requests right now."));
  }
  // The key, the address or the bill: only whoever runs the service can mend it.
  if (res.status < 500) return as("model_unavailable", () => refusal(503, "model_unavailable", "MOSS Cloud's model isn't available right now."));
  return as("upstream_error", () => refusal(502, "upstream_error", "The model ran into a problem."));
}

async function same(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([sha256(utf8(a)), sha256(utf8(b))]);
  return x.every((v, i) => v === y[i]);
}

const dollars = (nano: number): number => Math.round(nano / 100_000) / 10_000;
/** From here on the status says "warning". */
const WARN_AT = 80;

/** For whoever runs the service, with amounts alone: how much of the month and the day is used, and how the last answers were counted. */
async function status(request: Request, env: Env): Promise<Response> {
  const key = bearerToken(request);
  if (!env.STATUS_KEY || key === null || !(await same(key, env.STATUS_KEY))) return refusal(401, "unauthorized", "Not allowed.");
  const access = env.ACCESS === "everyone" ? { access: "everyone" } : { access: "list", accounts: listOf(env.ALLOWED_ACCOUNTS).size };
  const c = configOf(env);
  if ("missing" in c) return json({ ...access, ready: false, missing: c.missing });
  const now = Date.now();
  return json({ ...access, ready: true, model: c.model, ...overviewOf(await allObject(env).overview(allLimits(c), now), now) });
}

export function overviewOf(o: Overview, now: number): Record<string, unknown> {
  const told = o.last.filter((r) => r.measured), knows = told.filter((r) => r.cached !== null);
  const input = knows.reduce((n, r) => n + r.input, 0), cached = knows.reduce((n, r) => n + (r.cached ?? 0), 0);
  const monthPercent = percent(o.month.spent, o.month.ceiling);
  return {
    month: { usedPercent: monthPercent, usedDollars: dollars(o.month.spent), ceilingDollars: dollars(o.month.ceiling), newAt: new Date(nextMonth(now)).toISOString(), warning: monthPercent >= WARN_AT },
    day: { usedPercent: percent(o.day.spent, o.day.ceiling), usedDollars: dollars(o.day.spent), ceilingDollars: dollars(o.day.ceiling), newAt: new Date(nextDay(now)).toISOString(), people: o.day.people, requests: o.day.requests },
    person: { dayDollars: dollars(o.share.share), reduced: o.share.reduced },
    running: { heldDollars: dollars(o.held) },
    // The first thing to look at: near none, a message costs about four times as much.
    lastRequests: {
      count: o.last.length,
      inputCachedPercent: input === 0 ? null : percent(cached, input),
      withoutUsage: o.last.length - told.length,
      withoutCachedFigure: told.length - knows.length,
      each: o.last.slice(0, 20).map((r) => ({ at: new Date(r.at).toISOString(), inputTokens: r.input, cachedTokens: r.cached, outputTokens: r.output, counted: r.measured ? "by the upstream" : "reckoned here", whole: r.whole })),
    },
    ...(o.trouble === undefined ? {} : { lastUpstreamTrouble: { at: new Date(o.trouble.at).toISOString(), status: o.trouble.status } }),
  };
}
