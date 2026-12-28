import type { D1Database, RateLimit } from "@cloudflare/workers-types";
import { addressKey } from "../../shared/web";
import { b64u, sha256, utf8 } from "../../shared/encoding";
import { readBodyCapped, TooLarge } from "../../shared/http";
import { cleanBatch, maxBytes } from "../../shared/telemetry";

interface Env { SUMS: D1Database; RATE: RateLimit }
const add = "INSERT INTO sums(day, metric, total) VALUES (date('now'), ?, ?) ON CONFLICT(day, metric) DO UPDATE SET total = total + excluded.total";
const reply = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      if (request.method !== "POST" || new URL(request.url).pathname !== "/v1/counts") return reply(404);
      // A minute at one edge. No address or limiter key in storage, logs or metrics.
      const key = b64u(await sha256(utf8(Math.floor(Date.now() / 60_000) + "|" + addressKey(request))));
      if (!(await env.RATE.limit({ key })).success) return reply(429);
      if (request.headers.get("content-type") !== "application/json") return reply(415);
      const bytes = await readBodyCapped(request, maxBytes);
      let batch: unknown;
      try { batch = JSON.parse(new TextDecoder().decode(bytes)); }
      catch { return reply(400); }
      const rows = cleanBatch(batch);
      if (!rows.length) return reply(400);
      const statement = env.SUMS.prepare(add);
      await env.SUMS.batch(rows.map(({ count, ...metric }) => statement.bind(JSON.stringify(metric), count)));
      return reply(204);
    } catch (e) {
      return reply(e instanceof TooLarge ? 413 : 503);
    }
  },

  async scheduled(_event: unknown, env: Env) {
    await env.SUMS.prepare("DELETE FROM sums WHERE day < date('now', '-29 days')").run();
  },
};
