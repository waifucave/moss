// The order a model picker lists a provider's models in: newest first (the catalog's own is by id, which put Opus 4.5 above 5.6). The catalog states no
// release date, so a family's models go by the version in their canonical id; at one version the family's own list of current models decides (Opus before
// Sonnet), then the catalog's order. Families keep the order they first come in, and a faster mode stays behind its base model.
import type { WinterCatalog, WinterModelDescriptor } from "@waifucave/clover-provider-catalog";

/** Current models whose name has no version: newer than every numbered one of their family. */
const NEWEST_BY_NAME: ReadonlySet<string> = new Set(["gemini-helium"]);

/** `claude-opus-5.6` → [5, 6]. A maker's `-latest` name and `NEWEST_BY_NAME` come first, any other name with no version last. */
export function versionOf(id: string): readonly [number, number] {
  if (NEWEST_BY_NAME.has(id) || id.endsWith("-latest")) return [Infinity, 0];
  // A model named by its month (`command-a-03-2025`).
  const month = /-(\d{2})-(20\d{2})(?:-|$)/.exec(id);
  if (month !== null) return [Number(month[2]), Number(month[1])];
  const v = /(\d+)(?:\.(\d+))?/.exec(id);
  return v === null ? [-1, 0] : [Number(v[1]), Number(v[2] ?? 0)];
}

export function newestFirst<R extends Pick<WinterModelDescriptor, "canonicalModelId" | "upstreamId" | "modelFamily">>(rows: readonly R[], catalog: Pick<WinterCatalog, "families">): R[] {
  const slot = new Map<string, number>();
  for (const f of catalog.families ?? []) f.slots.forEach((s, i) => { if (!slot.has(s.canonicalModelId)) slot.set(s.canonicalModelId, i); });
  const family = new Map<string, number>();
  for (const r of rows) if (!family.has(r.modelFamily ?? "")) family.set(r.modelFamily ?? "", family.size);
  const key = (r: R) => { const id = r.canonicalModelId ?? r.upstreamId; return { f: family.get(r.modelFamily ?? "")!, v: versionOf(id), s: slot.get(id) ?? Infinity }; };
  const higher = (a: number, b: number): number => (a === b ? 0 : a > b ? -1 : 1);
  return rows.map((r, i) => ({ r, i, k: key(r) }))
    .sort((a, b) => a.k.f - b.k.f || higher(a.k.v[0], b.k.v[0]) || higher(a.k.v[1], b.k.v[1]) || (a.k.s === b.k.s ? 0 : a.k.s - b.k.s) || a.i - b.i)
    .map((x) => x.r);
}
