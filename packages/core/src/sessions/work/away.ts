// The keeper's side of a session whose agent runs on another of the person's computers: the turns and their tool calls are
// heard here, the folder they change is there. So this computer tells that one when to look: at the first sight of the
// session, after tool calls (spaced), at a turn's end, and when the link comes up. What it finds comes back as any other
// change does (`link.session.workChanged`).
import type { SessionView } from "@waifucave/moss-protocol";
import type { Unsubscribe } from "../../contracts/common";
import type { WorkHost } from "./feed";
import type { KeptSession } from "./guests";

const GAP_MS = 5_000;
const SETTLE_MS = 500;
/** Sessions asked about when a link comes up: the lately used ones. */
const FIRST_MAX = 64;
const RUNNING = new Set(["starting", "prompting", "cancelling"]);

/** What this computer says of a session it keeps. */
export const keptOf = (v: SessionView, branches: readonly string[], linked: readonly string[] = []): KeptSession | undefined =>
  v.root === undefined || (v.kind !== "coding" && v.kind !== "agent") ? undefined
    : { kind: v.kind, root: v.root, running: RUNNING.has(v.status), startedAt: v.startedAt, branches, ...(linked.length === 0 ? {} : { linked }), ...(v.title === undefined ? {} : { title: v.title.slice(0, 200) }) };

export class AwayWork {
  readonly #offs: Unsubscribe[] = [];
  readonly #was = new Map<string, boolean>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #lastAt = new Map<string, number>();
  #closed = false;

  constructor(private readonly o: {
    host: Pick<WorkHost, "list" | "watch" | "tap">;
    /** Whether this computer keeps the session and another one runs its agent. */
    away(view: SessionView): boolean;
    /** Has that computer look at the session's folder. */
    look(view: SessionView): Promise<unknown>;
    gapMs?: number;
    settleMs?: number;
  }) {
    this.#offs.push(o.host.watch((v) => this.#seen(v)), o.host.tap(({ record, view }) => {
      if (record.type !== "driver" || !this.#counts(view)) return;
      const e = record.event;
      if (e.type === "tool_result" || (e.type === "agent_tool_call_update" && (e["status"] === "completed" || e["status"] === "failed"))) this.#soon(view.id, false);
    }));
  }

  /** The link to `computer` is up: its sessions here are asked about, one after another. */
  async up(computer: string): Promise<void> {
    const theirs = this.o.host.list().filter((v) => this.#counts(v) && v.computer.toLowerCase() === computer.toLowerCase()).sort((a, b) => b.updatedAt - a.updatedAt);
    for (const v of theirs.slice(0, FIRST_MAX)) {
      if (this.#closed) return;
      await this.o.look(v).catch(() => {});
    }
  }

  close(): void {
    this.#closed = true;
    for (const off of this.#offs.splice(0)) off();
    for (const t of this.#timers.values()) clearTimeout(t);
    this.#timers.clear();
  }

  #counts(v: SessionView): boolean {
    return v.archived !== true && (v.kind === "coding" || v.kind === "agent") && this.o.away(v);
  }

  #seen(v: SessionView): void {
    if (!this.#counts(v)) return;
    const was = this.#was.get(v.id);
    const runs = RUNNING.has(v.status);
    this.#was.set(v.id, runs);
    // Both ends of a turn are told: that computer keeps a turn's last branch with the session.
    if (was !== runs) this.#soon(v.id, true);
  }

  #soon(id: string, now: boolean): void {
    if (this.#closed || (this.#timers.has(id) && !now)) return;
    clearTimeout(this.#timers.get(id));
    const wait = now ? 0 : Math.max(this.o.settleMs ?? SETTLE_MS, (this.#lastAt.get(id) ?? 0) + (this.o.gapMs ?? GAP_MS) - Date.now());
    const timer = setTimeout(() => {
      this.#timers.delete(id);
      this.#lastAt.set(id, Date.now());
      const v = this.o.host.list().find((x) => x.id === id);
      if (v !== undefined) void this.o.look(v).catch(() => { /* it is asked again at the next change, or when the link is back */ });
    }, wait);
    (timer as { unref?: () => void }).unref?.();
    this.#timers.set(id, timer);
  }
}
