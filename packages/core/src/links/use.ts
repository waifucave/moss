// Whether the person or an agent uses a link now: their messages and acts, an agent's turn, the folder tree, a browser or a
// screen. What MOSS keeps going by itself (sync, clocks, a session handed over quietly) isn't use, and waits for it.
const USE = /^(agent|tree|tool|browser|mount|screen|computer)\.|^(peer\.call|peer\.session\.send|link\.session\.(deliver|stop|work))$/;
/** Said now and then with nobody at it. */
const BY_ITSELF: ReadonlySet<string> = new Set(["computer.hello", "computer.holds", "tree.renew", "tree.ungrant", "tree.changed", "agent.pause", "agent.stop"]);

export function isUse(method: string, params: unknown): boolean {
  if (method === "link.agent.place") {
    const call = (params as { call?: unknown } | null)?.call;
    return typeof call === "string" && !call.startsWith("move.") && call !== "session.told";
  }
  return USE.test(method) && !BY_ITSELF.has(method);
}
