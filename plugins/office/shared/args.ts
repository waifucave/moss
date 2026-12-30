// What a bot gave a tool, against what the tool says it takes (its `inputSchema`): a missing, extra or wrongly typed value is said, never
// dropped, so that no call does something else than was asked and answers as if it had. Spellings that mean what was asked are taken: a
// null, or an empty text for a choice, for a value left out, a number written as text, and an object or a list written as JSON text. The editors' tools use it before anything is done (each `mcp.ts`).

interface Schema {
  type?: string | readonly string[];
  enum?: readonly unknown[];
  properties?: Record<string, Schema>;
  required?: readonly string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  anyOf?: readonly Schema[];
  minimum?: number;
  minItems?: number;
  maxItems?: number;
}

const A: Record<string, string> = { string: "text", number: "a number", integer: "a whole number", boolean: "true or false", object: "an object", array: "a list", null: "null" };
const typesOf = (s: Schema): readonly string[] => (s.type === undefined ? [] : typeof s.type === "string" ? [s.type] : s.type);
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const is = (v: unknown, type: string): boolean =>
  type === "null" ? v === null : type === "array" ? Array.isArray(v) : type === "object" ? isObject(v) : type === "integer" ? Number.isInteger(v) : type === "number" ? typeof v === "number" && Number.isFinite(v) : typeof v === type;

const shown = (v: unknown): string => {
  const t = JSON.stringify(v) ?? String(v);
  return t.length > 60 ? `${[...t].slice(0, 60).join("")}…` : t;
};

class Wrong extends Error {}

/** `v` as `s` takes it; throws `Wrong` with what is wrong of `at`. */
function fits(v: unknown, s: Schema, at: string): unknown {
  if (s.anyOf !== undefined) {
    const whys: string[] = [];
    // What takes the value as it stands goes first: the text "3" where a text is taken is that text.
    for (const one of [...s.anyOf].sort((a, b) => Number(typesOf(b).some((t) => is(v, t))) - Number(typesOf(a).some((t) => is(v, t))))) {
      try {
        return fits(v, one, at);
      } catch (e) {
        if (!(e instanceof Wrong)) throw e;
        whys.push(e.message);
      }
    }
    // The one that fits its kind says the most.
    throw new Wrong(whys.find((w) => !w.startsWith(`\`${at}\` must be`)) ?? `\`${at}\` must be ${s.anyOf.map((x) => typesOf(x).map((t) => A[t] ?? t).join(" or ")).join(" or ")}, not ${shown(v)}`);
  }
  const types = typesOf(s);
  let value = v;
  if (typeof value === "string" && !types.includes("string") && (types.includes("object") || types.includes("array"))) {
    try {
      const read: unknown = JSON.parse(value);
      if (types.some((t) => (t === "object" || t === "array") && is(read, t))) value = read;
    } catch {
      // Said below as the text it is.
    }
  }
  if (typeof value === "string" && !types.includes("string") && (types.includes("number") || types.includes("integer")) && /^\s*[+-]?\d+(\.\d+)?\s*$/.test(value)) value = Number(value);
  if (s.enum !== undefined && !s.enum.includes(value)) throw new Wrong(`\`${at}\` must be one of ${s.enum.map((x) => String(x)).join(", ")}, not ${shown(v)}`);
  if (types.length > 0 && !types.some((t) => is(value, t))) throw new Wrong(`\`${at}\` must be ${types.map((t) => A[t] ?? t).join(" or ")}, not ${shown(v)}`);
  // A number over the most a tool takes is held to that most by the tool itself.
  if (typeof value === "number" && s.minimum !== undefined && value < s.minimum) throw new Wrong(`\`${at}\` must be ${s.minimum} or more, not ${value}`);
  if (Array.isArray(value)) {
    if ((s.minItems !== undefined && value.length < s.minItems) || (s.maxItems !== undefined && value.length > s.maxItems)) throw new Wrong(`\`${at}\` has ${value.length} items; it takes ${s.minItems ?? 0}${s.maxItems !== undefined ? ` to ${s.maxItems}` : " or more"}`);
    return s.items === undefined ? value : value.map((x, i) => fits(x, s.items!, `${at}[${i}]`));
  }
  if (isObject(value) && (s.properties !== undefined || typeof s.additionalProperties === "object")) return members(value, s, at);
  return value;
}

function members(v: Record<string, unknown>, s: Schema, at: string): Record<string, unknown> {
  const props = s.properties ?? {}, name = (k: string) => (at === "" ? k : `${at}.${k}`);
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    const p = Object.hasOwn(props, k) ? props[k]! : undefined;
    if (p === undefined) {
      if (s.additionalProperties === false) throw new Wrong(`there is no \`${name(k)}\`${Object.keys(props).length === 0 ? " (it takes nothing)" : ` (it takes ${Object.keys(props).join(", ")})`}`);
      out[k] = typeof s.additionalProperties === "object" ? fits(x, s.additionalProperties, name(k)) : x;
      continue;
    }
    // A null for something that can be left out is that, unless null has a meaning of its own there.
    if (x === undefined || (x === null && s.required?.includes(k) !== true && !typesOf(p).includes("null") && p.anyOf?.some((o) => typesOf(o).includes("null")) !== true)) continue;
    if (x === "" && p.enum !== undefined && !p.enum.includes("") && s.required?.includes(k) !== true) continue;
    out[k] = fits(x, p, name(k));
  }
  for (const k of s.required ?? []) if (out[k] === undefined) throw new Wrong(`it needs \`${name(k)}\``);
  return out;
}

/** Tools' values that a tool checks itself and refuses in words of its own that say more: `{ MediaExport: ["format"] }`. */
export type OwnWords = Readonly<Record<string, readonly string[]>>;

/** A tool call's arguments as the tool takes them, or the sentence that says what is wrong with them. */
export function given(tool: string, schema: Record<string, unknown>, args: unknown, own: OwnWords = {}): { args: Record<string, unknown> } | { wrong: string } {
  try {
    if (args !== undefined && args !== null && !isObject(args)) throw new Wrong("its arguments are an object");
    const s = schema as Schema, left = own[tool] ?? [];
    const properties = Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, p]) => [k, left.includes(k) ? {} : p]));
    return { args: members((args ?? {}) as Record<string, unknown>, { ...s, properties }, "") };
  } catch (e) {
    if (!(e instanceof Wrong)) throw e;
    return { wrong: `Nothing was done. ${tool}: ${e.message}.` };
  }
}
