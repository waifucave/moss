// What an MCP Apps page is told of the place it is in (the extension's `hostContext`: its theme, its size, the way it is shown), and
// when it may be shown larger. The window's to say and not the engine's: the engine knows no window. Pure, so it is unit-tested.

export interface PagePlace {
  dark: boolean;
  /** Undefined: the part that draws it has no larger place for it. True: it is in the larger one now. */
  larger?: boolean;
  /** The page says it can be shown larger (`saysLarger`). */
  can: boolean;
  width: number;
  height: number;
  /** The most height it gets in its own place. */
  maxHeight: number;
  locale?: string;
  timeZone?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Whether a page can be shown larger: by what its server says of it, and where that says nothing by what the page says as it starts (`ui/initialize`). */
export function saysLarger(modes: readonly string[] | undefined, start?: unknown): boolean {
  if (modes !== undefined) return modes.includes("fullscreen");
  const caps = isRecord(start) ? start["appCapabilities"] : undefined;
  const said = isRecord(caps) ? caps["availableDisplayModes"] : undefined;
  return Array.isArray(said) && said.includes("fullscreen");
}

export function pageContext(p: PagePlace): Record<string, unknown> {
  return {
    theme: p.dark ? "dark" : "light",
    displayMode: p.larger === true ? "fullscreen" : "inline",
    availableDisplayModes: p.larger !== undefined && p.can ? ["inline", "fullscreen"] : ["inline"],
    ...(p.width <= 0 ? {} : { containerDimensions: p.larger === true ? { width: p.width, height: p.height } : { width: p.width, maxHeight: p.maxHeight } }),
    ...(p.locale === undefined ? {} : { locale: p.locale }),
    ...(p.timeZone === undefined ? {} : { timeZone: p.timeZone }),
  };
}

/** What changed for the page since it was last told, or undefined. */
export function contextChange(told: Record<string, unknown>, now: Record<string, unknown>): Record<string, unknown> | undefined {
  const out = Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(told[k]) !== JSON.stringify(v)));
  return Object.keys(out).length === 0 ? undefined : out;
}

/** The engine's answer to the page's start, with what this window knows of its place. */
export function withContext(messages: readonly Record<string, unknown>[], id: unknown, context: Record<string, unknown>): Record<string, unknown>[] {
  return messages.map((m) => (m["id"] === id && isRecord(m["result"]) ? { ...m, result: { ...m["result"], hostContext: { ...(isRecord(m["result"]["hostContext"]) ? m["result"]["hostContext"] : {}), ...context } } } : m));
}
