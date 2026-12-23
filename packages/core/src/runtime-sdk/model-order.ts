// The order a model picker lists a provider's models in: newest first (the catalog's own is by id, which put Opus 4.5 above 5.6). The catalog states no
// release date, and a version says nothing across a family's lines (Fable 5.2 is not older than Haiku 5.5), so in each family come first its current
// models, in the order the family itself lists them (its slots), then the others by the version in their canonical id. A family stands where its first
// model stood, and a model of no family stays where it was: a list of many makers keeps its alphabet.
import type { WinterCatalog, WinterModelDescriptor } from "@waifucave/clover-provider-catalog";
import { choicesOf, FAMILY_DEFAULTS } from "./model-plugins/family-defaults";

/** Current models that are no slot of their family yet and whose name has no version. */
const NEWEST_BY_NAME: ReadonlySet<string> = new Set(["gemini-helium"]);

type Row = Pick<WinterModelDescriptor, "canonicalModelId" | "upstreamId" | "modelFamily">;
const idOf = (r: Row): string => r.canonicalModelId ?? r.upstreamId;

/** `claude-opus-5.6` → [5, 6]; a model named by its month (`command-a-03-2025`) → [2025, 3]; none → [-1, 0]. A size (`14b`) or a
 *  maker's date (`-2512`) is no version. */
export function versionOf(id: string): readonly [number, number] {
  if (NEWEST_BY_NAME.has(id)) return [Infinity, 0];
  const month = /-(\d{2})-(20\d{2})(?:-|$)/.exec(id);
  if (month !== null) return [Number(month[2]), Number(month[1])];
  const v = /(?<![\d.])(\d{1,2})(?:\.(\d+))?(?!\d|\.\d|b(?![a-z]))/.exec(id);
  if (v === null) return [-1, 0];
  // xAI counts in decimals: Grok 4.20 came before 4.3.
  return [Number(v[1]), id.startsWith("grok-") ? Number(`0.${v[2] ?? 0}`) * 10 : Number(v[2] ?? 0)];
}

const higher = (a: number, b: number): number => (a === b ? 0 : a > b ? -1 : 1);
const newerId = (a: string, b: string): number => { const [x, y] = [versionOf(a), versionOf(b)]; return higher(x[0], y[0]) || higher(x[1], y[1]); };
const newer = (a: Row, b: Row): number => newerId(idOf(a), idOf(b));

/** The newest of a family's rows by version. */
export function newestOf<R extends Row>(rows: readonly R[]): R | undefined {
  return rows.reduce<R | undefined>((best, r) => (best === undefined || newer(r, best) < 0 ? r : best), undefined);
}

export function newestFirst<R extends Row>(rows: readonly R[], catalog: Pick<WinterCatalog, "families">): R[] {
  const current = new Map<string, string[]>();
  for (const f of catalog.families ?? []) {
    if (f.id === "other") continue;
    const slots = f.slots.map((s) => s.canonicalModelId);
    // The family's default is current too where the family's own list doesn't have it: before the first of them that is no newer (Gemini 4 Hydrogen
    // before Carbon, GLM-5.3 behind 5.4).
    const own = choicesOf(FAMILY_DEFAULTS[f.id])[0]?.model;
    if (own !== undefined && !slots.includes(own)) {
      const at = slots.findIndex((slot) => newerId(own, slot) <= 0);
      slots.splice(at === -1 ? slots.length : at, 0, own);
    }
    current.set(f.id, [...NEWEST_BY_NAME, ...slots]);
  }
  const at = new Map<string, number>();
  rows.forEach((r, i) => { const f = r.modelFamily ?? ""; if (current.has(f) && !at.has(f)) at.set(f, i); });
  return rows.map((r, i) => {
    const list = current.get(r.modelFamily ?? "");
    const rank = list?.indexOf(idOf(r)) ?? -1;
    return { r, i, family: list === undefined ? i : at.get(r.modelFamily!)!, rank: rank === -1 ? Infinity : rank };
  }).sort((a, b) => a.family - b.family || (a.rank === b.rank ? 0 : a.rank - b.rank) || (a.rank === Infinity ? newer(a.r, b.r) : 0) || a.i - b.i).map((x) => x.r);
}
