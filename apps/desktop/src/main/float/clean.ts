// What the floating picture's page says to the main process, checked here (pure: the rows read it).
import type { FromFloatPage } from "./controller";

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** What the page said, field by field. */
export function cleanFromPage(v: unknown): FromFloatPage | { op: "hand"; phase: "down" | "move" | "up"; how?: "move" | "size" } | undefined {
  const m = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  switch (m.op) {
    case "ready": case "close": case "waiting": return { op: m.op };
    case "drawn": return { op: "drawn", seq: num(m.seq) };
    case "size": { const width = num(m.width), height = num(m.height); return width > 0 && height > 0 && width <= 32_768 && height <= 32_768 ? { op: "size", width, height } : undefined; }
    case "seen": return { op: "seen", on: m.on === true };
    case "ended": return { op: "ended", ...(typeof m.why === "string" ? { why: m.why.slice(0, 300) } : {}) };
    case "hand": return m.phase === "down" || m.phase === "move" || m.phase === "up" ? { op: "hand", phase: m.phase, how: m.how === "size" ? "size" : "move" } : undefined;
    default: return undefined;
  }
}
