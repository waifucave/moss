// What a plugin's own `host` tool server may ask of the engine for one of its tools, by marks in MCP's `_meta`. Honoured from a `host` server only: a
// connector's or a command's server gets none of them.
//
// * A handed file marked `moss/output` goes to the calling session's outputs folder (`computers/mcp.ts` `keepOutputFiles`).
// * `moss/spend`: what a call cost, as the plugin estimates it. Asked of the engine before the money is spent (a request `moss/spend` with the call's
//   request id, answered once the ledger has it), so nothing that happens after loses it; an estimate until the result's `_meta["moss/spend"]` says the
//   sum (`{ "none": true }`: nothing was billed, and it is taken out again).
// * A listed tool's `moss/costs: true` says that a call spends the person's money. The engine then judges it as a purchase: a card at every level below
//   fully automatic, and never without asking in a turn a bot began by itself. The card always has the price, or that it isn't known.
// * A listed tool's `moss/cardLine` names a tool of the same server, never offered to a model, that says in one sentence what a call would do
//   (the card shows it beside its own words). Its `moss/fixed` comes back with the call, so what the card said is what runs. `moss/sendsTo`: who the files go to.
//   `moss/price` `{ "usd": 0.03 }`: what it would cost. An error marked `moss/refused` is why the call can't be made at all: it is said, with no card.
// * A listed tool's `moss/inputFiles` names input fields that hold pictures of the session's: the engine reads them as the session does and hands the
//   tool copies in its own temporary folder (`sessions/input-pictures.ts`).

export const SPEND_META = "moss/spend";
/** The request a plugin makes before it spends: answered once the engine has written it down. */
export const SPEND_ASK = "moss/spend";
export const COSTS_META = "moss/costs";
export const PRICE_META = "moss/price";
export const REFUSED_META = "moss/refused";
export const CARD_LINE_META = "moss/cardLine";
export const FIXED_META = "moss/fixed";
export const SENDS_META = "moss/sendsTo";
export const INPUT_FILES_META = "moss/inputFiles";

/** The most one call's estimate may say and still be believed. */
const SPEND_MAX_USD = 100;
export const CARD_LINE_MAX = 300;

export interface ToolSpend { provider: string; model: string; usd?: number }

const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const word = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.length > 0 && v.length <= max && /^[\w.:/@+-]+$/.test(v) ? v : undefined);

/** A spend as a plugin said it: `null` when it says nothing was billed, `undefined` when it says nothing readable. A sum that is no sane one is left out. */
export function readSpend(v: unknown): ToolSpend | null | undefined {
  if (!obj(v)) return undefined;
  if (v.none === true) return null;
  const provider = word(v.provider, 64), model = word(v.model, 160);
  if (provider === undefined || model === undefined) return undefined;
  const usd = typeof v.usd === "number" && Number.isFinite(v.usd) && v.usd > 0 && v.usd <= SPEND_MAX_USD ? v.usd : undefined;
  return { provider, model, ...(usd === undefined ? {} : { usd }) };
}

/** The price a card says, in the engine's own words: "about", since the maker's bill is what counts. */
export const PRICE = "Price";
/** The heading over the rows of a card that says a price. */
export const WHAT_IT_COSTS = "What it costs";
export const PRICE_UNKNOWN = "The price isn't known.";
export function priceLine(v: unknown): string {
  const usd = obj(v) && typeof v.usd === "number" && Number.isFinite(v.usd) && v.usd > 0 && v.usd <= SPEND_MAX_USD ? v.usd : undefined;
  return usd === undefined ? PRICE_UNKNOWN : `About $${usd < 0.01 ? Number(usd.toPrecision(2)).toString() : Number(usd.toFixed(3)).toString()}`;
}

/** The input fields a tool says hold files. */
export const readInputFields = (v: unknown): string[] | undefined => {
  const out = Array.isArray(v) ? v.filter((f): f is string => typeof f === "string" && /^[A-Za-z_]\w{0,31}$/.test(f)).slice(0, 4) : [];
  return out.length === 0 ? undefined : out;
};

/** The files a call's input names in those fields (a text, or a list of texts), in order. */
export function inputRefs(input: Record<string, unknown>, fields: readonly string[]): string[] {
  return fields.flatMap((f) => {
    const v = Object.hasOwn(input, f) ? input[f] : undefined;
    return (Array.isArray(v) ? v : [v]).filter((s): s is string => typeof s === "string" && s !== "");
  });
}

/** The input with each named file replaced by what `to` gives for it. */
export function withInputPaths(input: Record<string, unknown>, fields: readonly string[], to: (ref: string) => string): Record<string, unknown> {
  const out = { ...input };
  for (const f of fields) {
    const v = Object.hasOwn(input, f) ? input[f] : undefined;
    if (Array.isArray(v)) out[f] = v.map((s) => (typeof s === "string" && s !== "" ? to(s) : s));
    else if (typeof v === "string" && v !== "") out[f] = to(v);
  }
  return out;
}

const COUNTED = ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
/** "Two of your pictures go to OpenAI." */
export const sendsLine = (count: number, to: string): string => `${COUNTED[count - 1] ?? String(count)} of your pictures ${count === 1 ? "goes" : "go"} to ${to}.`;

/** One call's key, to find again what its card fixed: the fields the placement adds are not part of it. */
export function callKey(session: string, server: string, tool: string, input: Record<string, unknown>): string {
  const { computer: _c, saveTo: _s, mossComputer: _mc, mossSaveTo: _ms, ...own } = input;
  const sorted = JSON.stringify(own, (_k, v: unknown) => (obj(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));
  return `${session}\0${server}\0${tool}\0${sorted}`;
}
