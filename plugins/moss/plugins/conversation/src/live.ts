// Live lookups for the coding reply widgets (Stock, Exchange, Weather, Places): when the person has
// added their own key for a source in Settings (this plugin's `auth` entries in moss.json), its
// Refresh button fetches fresh display data from that source's provider instead of asking the agent
// for a new snapshot.
//
// The key never reaches this code. Every request goes through the fetch it is handed bound to one
// secret by name (the plugin host's keyed fetch, `net.fetch(url, init, { auth })`, which adds the
// person's key in the header the manifest's placement names and refuses when none is saved). Only
// display data comes back; a refusal is answered in fixed words, never a provider's body, which
// could echo what was sent.
//
// Kinds without a keyed source here (Reservation, Scoreboard, Tracking, Route, Offers) keep the
// agent-refresh snapshot: their usual providers take the key in a query string or a path, which the
// keyed fetch cannot place, so no unused key is asked for them.

export type LiveKind = "Exchange" | "Stock" | "Weather" | "Places";

/** One widget kind's live source: the `auth` secret its key is saved under. */
export const LIVE_SOURCES: Record<LiveKind, { secret: string; label: string }> = {
  Exchange: { secret: "currency-key", label: "CurrencyAPI" },
  Stock: { secret: "stock-key", label: "Twelve Data" },
  Weather: { secret: "weather-key", label: "Tomorrow.io" },
  Places: { secret: "google-maps-key", label: "Google Maps" },
};

export const LIVE_KINDS = Object.keys(LIVE_SOURCES) as LiveKind[];

export function liveKindOfSecret(secret: string): LiveKind | undefined {
  return LIVE_KINDS.find((k) => LIVE_SOURCES[k].secret === secret);
}

/** Display data for one widget, as the connected widgets merge it over their snapshot props. */
export interface LiveSnapshot {
  asOf: string;
  source?: string;
  fields: Record<string, unknown>;
}

/** A fetch bound to one saved key by the caller (the host's keyed fetch); the key itself never appears here. */
export type KeyedFetch = (url: string, init?: RequestInit) => Promise<Response>;
export type FetchFor = (secret: string) => KeyedFetch;

const MAX_TEXT = 300;

const text = (v: unknown): string => (typeof v === "string" ? v.trim().slice(0, MAX_TEXT) : "");

const propsOf = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** The core keyed fetch's refusal codes that say the request itself was refused, never retried as data. */
const CORE_REFUSALS = new Set([
  "host_not_declared", "insecure_url", "redirect_refused", "unknown_auth", "ambiguous_auth",
  "no_credential", "no_account", "credential_header", "refused",
]);

function refusal(err: unknown, label: string): Error | undefined {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  if (typeof code !== "string") return undefined;
  if (code === "no_credential") return new Error(`no ${label} key is saved; add yours in Settings to refresh this live`);
  if (CORE_REFUSALS.has(code)) return new Error(`MOSS refused the request to ${label} (${code})`);
  return undefined;
}

async function fetchJson(fetch: KeyedFetch, label: string, url: string, init: RequestInit | undefined, signal: AbortSignal): Promise<Record<string, unknown>> {
  if (signal.aborted) throw new Error("the request was cancelled");
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal });
  } catch (err) {
    throw refusal(err, label) ?? new Error(`${label} couldn't be reached`);
  }
  if (!res.ok) throw new Error(`${label} answered ${res.status}`);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error(`${label}'s answer wasn't JSON`);
  }
  return propsOf(body);
}

const now = (): string => new Date().toISOString();

async function exchange(props: Record<string, unknown>, fetch: KeyedFetch, signal: AbortSignal): Promise<LiveSnapshot> {
  const base = text(props.base).toUpperCase();
  const target = text(props.target).toUpperCase();
  if (!/^[A-Z0-9]{2,10}$/.test(base) || !/^[A-Z0-9]{2,10}$/.test(target)) throw new Error("which two currencies?");
  const url = `https://api.currencyapi.com/v3/latest?base_currency=${base}&currencies=${target}`;
  const body = await fetchJson(fetch, "CurrencyAPI", url, undefined, signal);
  const rate = (propsOf(body.data)[target] as { value?: unknown } | undefined)?.value;
  if (typeof rate !== "number" || !(rate > 0) || !Number.isFinite(rate)) throw new Error("CurrencyAPI gave no rate for that pair");
  return { asOf: now(), source: "https://api.currencyapi.com/v3/latest", fields: { base, target, rate } };
}

/** A ticker out of a widget's title ("AAPL", "Apple (AAPL) stock"): the first symbol-shaped word. */
function symbolOf(props: Record<string, unknown>): string {
  const from = text(props.symbol) || text(props.title);
  const hit = from.toUpperCase().match(/\b[A-Z]{1,5}(?:[.-][A-Z]{1,2})?\b/);
  return hit?.[0] ?? "";
}

async function stock(props: Record<string, unknown>, fetch: KeyedFetch, signal: AbortSignal): Promise<LiveSnapshot> {
  const symbol = symbolOf(props);
  if (symbol === "") throw new Error("which stock symbol?");
  const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}&interval=1day&outputsize=30`;
  const body = await fetchJson(fetch, "Twelve Data", url, undefined, signal);
  if (body.status === "error") throw new Error("Twelve Data refused that symbol");
  const values = Array.isArray(body.values) ? body.values : [];
  const points: { x: number; y: number; label: string }[] = [];
  for (const row of values) {
    const r = propsOf(row);
    const close = Number(r.close);
    if (!Number.isFinite(close)) continue;
    points.push({ x: 0, y: close, label: text(r.datetime) });
  }
  if (points.length === 0) throw new Error("Twelve Data gave no prices for that symbol");
  // Twelve Data answers newest first; the widget sorts by x and reads left to right.
  points.reverse();
  points.forEach((p, i) => { p.x = i; });
  const title = text(props.title) || symbol;
  return { asOf: now(), source: "https://api.twelvedata.com/time_series", fields: { title, prices: points } };
}

/** Tomorrow.io weather codes, the ones a forecast row can say plainly. */
const WEATHER_CODE: Record<string, string> = {
  "1000": "Clear", "1001": "Cloudy", "1100": "Mostly clear", "1101": "Partly cloudy", "1102": "Mostly cloudy",
  "2000": "Fog", "2100": "Light fog", "4000": "Drizzle", "4001": "Rain", "4200": "Light rain", "4201": "Heavy rain",
  "5000": "Snow", "5001": "Flurries", "5100": "Light snow", "5101": "Heavy snow",
  "6000": "Freezing drizzle", "6001": "Freezing rain", "6200": "Light freezing rain", "6201": "Heavy freezing rain",
  "7000": "Ice pellets", "7101": "Heavy ice pellets", "7102": "Light ice pellets", "8000": "Thunderstorm",
};

const degrees = (v: unknown): string => (typeof v === "number" && Number.isFinite(v) ? `${Math.round(v)}°` : "");

async function weather(props: Record<string, unknown>, fetch: KeyedFetch, signal: AbortSignal): Promise<LiveSnapshot> {
  const place = text(props.place);
  if (place === "") throw new Error("which place's weather?");
  const url = `https://api.tomorrow.io/v4/weather/forecast?location=${encodeURIComponent(place)}&timesteps=daily&units=metric`;
  const body = await fetchJson(fetch, "Tomorrow.io", url, undefined, signal);
  const daily = (propsOf(body.timelines).daily as unknown[] | undefined) ?? [];
  const forecast: { when: string; status: string; detail?: string }[] = [];
  for (const row of daily.slice(0, 7)) {
    const r = propsOf(row);
    const values = propsOf(r.values);
    const hi = degrees(values.temperatureMax);
    const lo = degrees(values.temperatureMin);
    if (hi === "" && lo === "") continue;
    const code = WEATHER_CODE[String(values.weatherCodeMax)] ?? WEATHER_CODE[String(values.weatherCode)];
    forecast.push({
      when: text(r.time).slice(0, 10),
      status: [hi, lo].filter(Boolean).join(" / "),
      ...(code !== undefined ? { detail: code } : {}),
    });
  }
  if (forecast.length === 0) throw new Error("Tomorrow.io gave no forecast for that place");
  const first = propsOf(daily[0]).values;
  const nowText = degrees(propsOf(first).temperatureAvg) || forecast[0]!.status;
  const named = text(propsOf(body.location).name);
  return {
    asOf: now(),
    source: "https://api.tomorrow.io/v4/weather/forecast",
    fields: { place: named || place, now: nowText, forecast },
  };
}

const pinOf = (v: unknown): Record<string, unknown> => propsOf(v);

async function places(props: Record<string, unknown>, fetch: KeyedFetch, signal: AbortSignal): Promise<LiveSnapshot> {
  const pins = Array.isArray(props.pins) ? props.pins.map(pinOf).slice(0, 6) : [];
  if (pins.length === 0) throw new Error("which places?");
  const found: Record<string, unknown>[] = [];
  for (const pin of pins) {
    const title = text(pin.title);
    if (title === "") continue;
    const body = await fetchJson(fetch, "Google Maps", "https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-fieldmask": "places.displayName,places.formattedAddress,places.location,places.googleMapsUri",
      },
      body: JSON.stringify({ textQuery: title }),
    }, signal);
    const rows = Array.isArray(body.places) ? body.places : [];
    const place = propsOf(rows[0]);
    const loc = propsOf(place.location);
    const lat = loc.latitude;
    const lng = loc.longitude;
    if (typeof lat !== "number" || typeof lng !== "number" || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      found.push(pin);
      continue;
    }
    found.push({
      title,
      latitude: lat,
      longitude: lng,
      ...(text(place.formattedAddress) !== "" ? { detail: text(place.formattedAddress) } : {}),
      ...(text(place.googleMapsUri) !== "" ? { url: text(place.googleMapsUri) } : {}),
    });
  }
  if (found.length === 0) throw new Error("Google Maps found none of those places");
  const firstUrl = text(found[0]?.url);
  return { asOf: now(), ...(firstUrl !== "" ? { source: firstUrl } : {}), fields: { pins: found } };
}

/** Fresh display data for one widget kind from its keyed source; `fetchFor` binds the person's saved key. */
export async function liveSnapshot(kind: LiveKind, props: unknown, fetchFor: FetchFor, signal: AbortSignal): Promise<LiveSnapshot> {
  const source = LIVE_SOURCES[kind];
  const fetch = fetchFor(source.secret);
  const p = propsOf(props);
  switch (kind) {
    case "Exchange": return exchange(p, fetch, signal);
    case "Stock": return stock(p, fetch, signal);
    case "Weather": return weather(p, fetch, signal);
    case "Places": return places(p, fetch, signal);
  }
}
