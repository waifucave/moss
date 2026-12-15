/** The terms a sealed button page read when it said visible or not (numbers only), as one fixed text for the log. Pure: no Electron.
 *  Diagnostic only: nothing here decides what counts as visible. */
const FIELDS = ["ratio", "vis", "bw", "bh", "iw", "ih", "fw", "fh", "dpr"] as const;

const clamp = (n: number): number => Math.min(100000, Math.max(0, n));

export function sealedTermsText(terms: unknown): string | undefined {
  if (typeof terms !== "object" || terms === null || Array.isArray(terms)) return undefined;
  const proto = Object.getPrototypeOf(terms);
  if (proto !== Object.prototype && proto !== null) return undefined;
  const v: Record<string, number> = {};
  for (const k of FIELDS) {
    const x = (terms as Record<string, unknown>)[k];
    if (typeof x !== "number" || !Number.isFinite(x)) return undefined;
    v[k] = clamp(x);
  }
  const wh = (w: number, h: number) => `${w.toFixed(2)}x${h.toFixed(2)}`;
  return `ratio ${v.ratio!.toFixed(4)}, isVisible ${v.vis === 1 ? "yes" : "no"}, button ${wh(v.bw!, v.bh!)}, seen ${wh(v.iw!, v.ih!)}, frame ${Math.round(v.fw!)}x${Math.round(v.fh!)}, scale ${Number(v.dpr!.toFixed(2))}`;
}
