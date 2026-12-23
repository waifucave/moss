// A session that comes to this computer to stay (agents/moves.ts, move-halves.ts): what of it arrives besides its files, and how
// it becomes this computer's. The computer it leaves lets go of it first and waits for the answer, so `arrive` is the one moment
// at which who keeps it changes; asked again later, `kept` says whether it did.
import { z } from "zod";
import { SessionView, utf16 } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { SessionRecord } from "../contracts/session-host";
import type { DurableSessionHost, HandedMeta } from "../sessions/durable-host";
import type { AgentManager } from "./manager";
import { HandedRecord } from "./records";

const upTo = (max: number) => z.string().max(max).optional();
/** The settings that go along (`HANDED_META`): what this version doesn't know is left out. */
const Meta = z.object({
  title: upTo(400), titleBy: upTo(32), pinned: z.boolean().optional(), backend: upTo(200), model: upTo(200), effort: upTo(32), definition: upTo(400), shellMode: upTo(32),
  attachedComputer: upTo(200), level: upTo(32), workBranches: z.array(z.string().max(256)).max(50).optional(), tasksClearedAt: z.number().finite().optional(),
  archived: z.boolean().optional(), archivedWhy: upTo(300), organizedAt: z.object({ title: z.number().optional(), pinned: z.number().optional(), archived: z.number().optional() }).optional(),
  startedBy: z.unknown().optional(), wroteBy: z.array(z.string().max(200)).max(200).optional(),
});
export const Handed = z.object({ from: z.string().min(1).max(200), view: SessionView, meta: Meta, record: HandedRecord });
export type Handed = z.infer<typeof Handed>;
export const Heard = z.object({ label: utf16(200, 1), text: utf16(60_000, 1) });

export interface HandOverOptions {
  host: Pick<DurableSessionHost, "arrive" | "handed" | "keptHere" | "get" | "heard" | "deliver" | "list">;
  manager: Pick<AgentManager, "takeRecord" | "dropRecord">;
  self(): string;
  /** The person deleted it here: it doesn't come back. */
  deleted?(id: string): boolean;
  log?(line: string): void;
}

export class HandOver {
  constructor(private readonly o: HandOverOptions) {}

  async arrive(h: Handed, records: SessionRecord[], to: { move: string; root: string; heard: z.infer<typeof Heard> }): Promise<void> {
    const { id } = h.view;
    if (this.o.deleted?.(id) === true) throw new ContractError("refused", `This session was deleted on ${this.o.self()}, so it can't go there.`);
    const had = this.o.host.keptHere(id);
    if (!had) await this.o.manager.takeRecord(id, h.record, to.root);
    // Attached to this computer: that is its own now.
    const { attachedComputer, ...meta } = h.meta as HandedMeta;
    try {
      await this.o.host.arrive(h.view, { ...meta, ...(attachedComputer === undefined || attachedComputer.toLowerCase() === this.o.self().toLowerCase() ? {} : { attachedComputer }) }, records, { from: h.from, ...to });
    } catch (err) {
      if (!had) this.o.manager.dropRecord(id);
      throw err;
    }
    void this.tell(id);
  }

  /** Where it lies, if that move brought it here to stay. */
  kept(id: string, move: string): string | undefined {
    const k = this.o.host.handed(id);
    return k?.move === move && this.o.host.keptHere(id) ? this.o.host.get(id)?.root : undefined;
  }

  /** Its agent hears where things lie now, once: right after it came, or after a stop of the engine in between. */
  async tell(id: string): Promise<void> {
    const words = this.o.host.handed(id)?.heard;
    if (words === undefined || !this.o.host.keptHere(id)) return;
    try {
      await this.o.host.deliver(id, { from: "notice", ...words });
      this.o.host.heard(id);
    } catch (err) {
      this.o.log?.(`moves: ${id}'s agent wasn't told yet: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  tellAll(): void { for (const v of this.o.host.list()) void this.tell(v.id); }
}
