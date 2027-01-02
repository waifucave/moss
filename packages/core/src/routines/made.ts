// When a bot made its routines, read off its conversation (nothing is kept for it): each `CreateRoutine` stands there with its answer, which names the routine, and
// the time. One the person made in a window, or a run made beside the conversation, isn't in it: of those nothing is said. Read once, then only what came since.
import type { SessionRecord } from "../contracts/session-host";

export interface MadeHost {
  length(id: string): number;
  history(id: string, o?: { afterSeq?: number; limit?: number }): SessionRecord[];
}
const AT_ONCE = 2_000;
const CREATED = /^Created\.\n- (r_[a-z0-9]{6,40}) /;

export class RoutinesMade {
  readonly #read = new Map<string, { next: number; calls: Set<string>; at: Map<string, number> }>();
  constructor(private readonly host: MadeHost) {}

  at(session: string, id: string): number | undefined {
    let length: number;
    try { length = this.host.length(session); } catch { return undefined; }
    let r = this.#read.get(session);
    // (A conversation that was cleared begins anew.)
    if (r === undefined || length < r.next) this.#read.set(session, (r = { next: 0, calls: new Set(), at: new Map() }));
    while (r.next < length) {
      const some = this.host.history(session, { afterSeq: r.next - 1, limit: AT_ONCE });
      if (some.length === 0) break;
      for (const x of some) {
        if (x.type !== "driver") continue;
        const e = x.event as { type: string; name?: unknown; callId?: unknown; output?: unknown };
        if (typeof e.callId !== "string") continue;
        if (e.type === "tool_call" && typeof e.name === "string" && e.name.endsWith("CreateRoutine")) r.calls.add(e.callId);
        else if (e.type === "tool_result" && r.calls.delete(e.callId) && typeof e.output === "string") { const made = CREATED.exec(e.output)?.[1]; if (made !== undefined) r.at.set(made, x.ts); }
      }
      r.next += some.length;
    }
    return r.at.get(id);
  }
}
