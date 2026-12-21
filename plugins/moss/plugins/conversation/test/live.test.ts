// The host half's live lookups (../host/index.ts, ../src/live.ts): each keyed source is fetched
// through the core's keyed fetch with its secret named (the key itself never appears here), and
// the answer is mapped to the widget's display fields. No real keys anywhere: the fake fetch
// stands in for the provider and for the core's placement of the person's saved key.
import { describe, expect, test } from "bun:test";
import { liveFeed, type LiveContext } from "../host/index";
import { LIVE_SOURCES, liveKindOfSecret } from "../src/live";

interface Seen {
  url: string;
  method: string;
  auth: string | false | undefined;
  headers: Record<string, string>;
  body?: string;
}

function context(answer: (url: string, reqBody: string) => unknown, seen: Seen[] = []): LiveContext {
  return {
    signal: new AbortController().signal,
    api: {
      net: {
        fetch: async (url: string, init: RequestInit = {}, opts: { auth?: string | false } = {}) => {
          seen.push({
            url,
            method: init.method ?? "GET",
            auth: opts.auth,
            headers: Object.fromEntries(new Headers(init.headers).entries()),
            ...(typeof init.body === "string" ? { body: init.body } : {}),
          });
          const body = answer(url, typeof init.body === "string" ? init.body : "");
          if (body instanceof Error) throw body;
          return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
        },
      },
    },
  } as unknown as LiveContext;
}

describe("live lookups for the coding widgets", () => {
  test("exchange: the pair's own secret, the rate mapped plainly, no key in the address", async () => {
    const seen: Seen[] = [];
    const out = await liveFeed(
      { kind: "Exchange", props: { base: "EUR", target: "GBP", rate: 0.8 } },
      context(() => ({ data: { GBP: { code: "GBP", value: 0.91 } } }), seen),
    );
    expect(out.fields).toEqual({ base: "EUR", target: "GBP", rate: 0.91 });
    expect(out.source).toBe("https://api.currencyapi.com/v3/latest");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.auth).toBe(LIVE_SOURCES.Exchange.secret);
    expect(seen[0]!.url).toContain("base_currency=EUR");
    expect(seen[0]!.url).not.toContain("key");
  });

  test("stock: newest-first prices become oldest-first points with their dates", async () => {
    const seen: Seen[] = [];
    const out = await liveFeed(
      { kind: "Stock", props: { title: "AAPL", prices: [] } },
      context(() => ({
        meta: { symbol: "AAPL" },
        values: [
          { datetime: "2026-12-19", close: "12.5" },
          { datetime: "2026-12-18", close: "10" },
          { datetime: "2026-12-17", close: "9.25" },
        ],
      }), seen),
    );
    expect(out.fields.prices).toEqual([
      { x: 0, y: 9.25, label: "2026-12-17" },
      { x: 1, y: 10, label: "2026-12-18" },
      { x: 2, y: 12.5, label: "2026-12-19" },
    ]);
    expect(seen[0]!.auth).toBe(LIVE_SOURCES.Stock.secret);
    expect(seen[0]!.url).toContain("symbol=AAPL");
  });

  test("weather: daily intervals become dated forecast rows, today kept as the observation", async () => {
    const seen: Seen[] = [];
    const out = await liveFeed(
      { kind: "Weather", props: { place: "Porto", now: "", forecast: [] } },
      context(() => ({
        location: { name: "Porto, Portugal" },
        timelines: {
          daily: [
            { time: "2026-12-21T00:00:00Z", values: { temperatureAvg: 11.4, temperatureMax: 14.2, temperatureMin: 8.6, weatherCodeMax: 4001 } },
            { time: "2026-12-22T00:00:00Z", values: { temperatureMax: 13, temperatureMin: 7, weatherCodeMax: 1001 } },
          ],
        },
      }), seen),
    );
    expect(out.fields).toEqual({
      place: "Porto, Portugal",
      now: "11°",
      forecast: [
        { when: "2026-12-21", status: "14° / 9°", detail: "Rain" },
        { when: "2026-12-22", status: "13° / 7°", detail: "Cloudy" },
      ],
    });
    expect(seen[0]!.auth).toBe(LIVE_SOURCES.Weather.secret);
    expect(seen[0]!.url).toContain("location=Porto");
  });

  test("places: each pin is searched and keeps its own title with the found coordinates", async () => {
    const seen: Seen[] = [];
    const out = await liveFeed(
      { kind: "Places", props: { pins: [{ title: "Cafe Central" }, { title: "Nowhere Known" }] } },
      context((_url, reqBody) => reqBody.includes("Nowhere")
        ? {}
        : { places: [{ formattedAddress: "Praca 1, Porto", location: { latitude: 41.15, longitude: -8.61 }, googleMapsUri: "https://maps.example/cafe" }] }, seen),
    );
    expect(out.fields.pins).toEqual([
      { title: "Cafe Central", latitude: 41.15, longitude: -8.61, detail: "Praca 1, Porto", url: "https://maps.example/cafe" },
      { title: "Nowhere Known" },
    ]);
    expect(seen).toHaveLength(2);
    for (const s of seen) {
      expect(s.auth).toBe(LIVE_SOURCES.Places.secret);
      expect(s.method).toBe("POST");
      expect(s.headers["x-goog-fieldmask"]).toContain("places.location");
    }
    expect(seen[0]!.body).toContain("Cafe Central");
  });

  test("a kind with no keyed source, and a pair or symbol that can't be read, are refused before any request", async () => {
    const seen: Seen[] = [];
    const ctx = context(() => ({}), seen);
    await expect(liveFeed({ kind: "Offers", props: {} }, ctx)).rejects.toThrow("no live lookup");
    await expect(liveFeed({ kind: "Exchange", props: { base: "€€€", target: "GBP" } }, ctx)).rejects.toThrow("which two currencies");
    await expect(liveFeed({ kind: "Stock", props: { title: "" } }, ctx)).rejects.toThrow("which stock symbol");
    expect(seen).toEqual([]);
  });

  test("no key saved: the keyed fetch's refusal is answered in plain words, with nothing of a key in it", async () => {
    const noKey = Object.assign(new Error("no_credential"), { code: "no_credential" });
    const ctx = context(() => noKey);
    const err = await liveFeed({ kind: "Weather", props: { place: "Porto" } }, ctx).then(() => undefined, (e: Error) => e);
    expect(err?.message).toBe("no Tomorrow.io key is saved; add yours in Settings to refresh this live");
  });

  test("each live kind names its secret, and the manifest's entries are the same names", async () => {
    expect(liveKindOfSecret("stock-key")).toBe("Stock");
    expect(liveKindOfSecret("something-else")).toBeUndefined();
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "moss.json"), "utf8")) as { auth: { secret: string; placement?: unknown }[] };
    expect(manifest.auth.map((a) => a.secret).sort()).toEqual(Object.values(LIVE_SOURCES).map((s) => s.secret).sort());
  });
});
