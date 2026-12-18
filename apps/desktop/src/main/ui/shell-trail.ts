// What the shell says about its open panels, as lines for the app's log: which panels are open when that list changes, and a press on
// the bar that the shell took. Ids and fixed words only (a panel id is a stock name or `<plugin id>#<key>`, checked as the report's
// own names are; the kind is one word of the session kinds); nothing a plugin wrote besides its id and key.

/** A panel id as a plugin's id and key may spell it (the same grammar `cleanReport` keeps panel names by). */
const PANEL_ID = /^[a-z][a-z0-9-]{0,80}(\/[a-z][a-z0-9-]{0,80})?(#[a-z][a-z0-9-]{0,31})?$/;
const KINDS = new Set(["bot", "side-thread", "agent", "coding"]);
const WHY: Record<string, string> = {
  press: "closed by the person's press",
  filler: "closed: its filler is missing",
  pushed: "closed: a third panel pushed it out",
  plugin: "closed by a plugin's request",
};

export interface Trail { n: number; kind?: string; why?: string; press?: { id: string; to: "open" | "closed" } }
/** What was last logged for a window. */
export interface TrailSeen { n: number; open: string[]; tab: string }

/** The shell's trail as data it must be: a count, a session kind, a reason word and a press with a valid panel id; anything else is dropped. */
export function cleanTrail(v: unknown): Trail | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const t = v as Record<string, unknown>;
  if (typeof t.n !== "number" || !Number.isInteger(t.n) || t.n < 0 || t.n > 1e9) return undefined;
  const press = typeof t.press === "object" && t.press !== null ? (t.press as Record<string, unknown>) : undefined;
  return {
    n: t.n,
    ...(typeof t.kind === "string" && KINDS.has(t.kind) ? { kind: t.kind } : {}),
    ...(typeof t.why === "string" && WHY[t.why] !== undefined ? { why: t.why } : {}),
    ...(press !== undefined && typeof press.id === "string" && PANEL_ID.test(press.id) && (press.to === "open" || press.to === "closed") ? { press: { id: press.id, to: press.to } } : {}),
  };
}

/** The lines a report earns (none when nothing changed), and what to remember for the next one. */
export function trailLines(windowId: number, seen: TrailSeen | undefined, state: { tab: { kind: string; id?: string }; panels: { open: readonly string[] } }, trail: Trail | undefined): { lines: string[]; seen: TrailSeen } {
  const open = state.panels.open.filter((id) => PANEL_ID.test(id));
  const tab = `${state.tab.kind}:${state.tab.id ?? ""}`;
  const next: TrailSeen = { n: trail?.n ?? seen?.n ?? 0, open: [...open], tab };
  const lines: string[] = [];
  const w = `w${Math.max(0, Math.floor(windowId))}`;
  if (trail?.press !== undefined && trail.n !== (seen?.n ?? 0)) lines.push(`shell: ${w} press on the bar: ${trail.press.id} -> ${trail.press.to}`);
  const was = seen?.open ?? [];
  if (open.join(",") !== was.join(",")) {
    const left = was.some((id) => !open.includes(id));
    const why = !left ? undefined : seen !== undefined && seen.tab !== tab ? "the tab changed" : trail?.why !== undefined && trail.n !== (seen?.n ?? 0) ? WHY[trail.why] : undefined;
    const who = trail?.kind !== undefined ? trail.kind : "no session";
    lines.push(`shell: ${w} ${who} panels open: ${open.length === 0 ? "none" : open.join(", ")}${why !== undefined ? ` (${why})` : ""}`);
  }
  return { lines, seen: next };
}
