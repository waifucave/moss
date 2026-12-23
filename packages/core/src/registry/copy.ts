// A copy of a plugin's record or contribution, for a reader who may change it. The records are plain data (a manifest's JSON and the
// engine's own fields), and every reader copies hundreds of them: walking them is several times faster than `structuredClone`, which is
// still what copies anything that isn't a plain object, a list or a simple value.
export function copyOf<T>(v: T): T {
  if (typeof v !== "object" || v === null) return typeof v === "function" || typeof v === "symbol" ? structuredClone(v) : v;
  if (Array.isArray(v)) {
    const out = new Array<unknown>(v.length);
    for (let i = 0; i < v.length; i++) out[i] = copyOf(v[i] as unknown);
    return out as T;
  }
  const proto: unknown = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return structuredClone(v);
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v)) {
    const value = copyOf((v as Record<string, unknown>)[k]);
    // Assigned, this one name would set the copy's prototype instead of a field.
    if (k === "__proto__") Object.defineProperty(out, k, { value, enumerable: true, configurable: true, writable: true });
    else out[k] = value;
  }
  return out as T;
}
