// A deleted session whose agent ran on another of the person's computers: what the agent's runtime keeps lies there, and goes too. The order is
// written down before anything is deleted here (`transcripts/deleting-there.json`) and stays until that computer has answered that it is done:
// one that is off, or whose MOSS is older, gets it when its link comes back, or at the next start.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SessionId } from "@waifucave/moss-protocol";
import { writeJsonAtomic } from "../sessions/atomic-file";
import { transcriptsDir } from "../sessions/ids";
import { SAVED_ID } from "./agent-sessions";

/** `kept`: that computer keeps the session itself, and it is deleted there; without it, what its runtime keeps of the agent goes. */
export interface PlacedOrder { id: string; computer: string; saved: string[]; kept?: true }

export interface PlacedDeps {
  /** This computer's tree name. */
  self(): string;
  /** Whether that computer can be reached now. */
  up(computer: string): boolean;
  /** Has it delete the session it keeps, or what it keeps of that agent (`agent.forget`): true once nothing of it is there. Throws when it can't be asked. */
  forget(order: PlacedOrder): Promise<boolean>;
}

const path = (home: string) => join(transcriptsDir(home), "deleting-there.json");

export function placedOrders(home: string): PlacedOrder[] {
  try {
    const v = JSON.parse(readFileSync(path(home), "utf8")) as unknown;
    return (Array.isArray(v) ? v as PlacedOrder[] : []).filter((o) => o !== null && typeof o === "object" && SessionId.safeParse(o.id).success && typeof o.computer === "string" && Array.isArray(o.saved))
      .map((o) => ({ id: o.id, computer: o.computer, ...(o.kept === true ? { kept: true as const } : {}), saved: o.saved.filter((s) => typeof s === "string" && SAVED_ID.test(s)) }));
  } catch { return []; }
}

function write(home: string, orders: PlacedOrder[]): void {
  if (orders.length === 0) return rmSync(path(home), { force: true });
  mkdirSync(transcriptsDir(home), { recursive: true });
  writeJsonAtomic(path(home), orders);
}

export function orderThere(home: string, orders: readonly PlacedOrder[]): void {
  if (orders.length > 0) write(home, [...placedOrders(home).filter((o) => !orders.some((n) => n.id === o.id && n.computer === o.computer)), ...orders]);
}

/** Takes orders back: what they were for wasn't deleted. */
export function unorderThere(home: string, ids: readonly string[]): void { write(home, placedOrders(home).filter((o) => !ids.includes(o.id))); }

const running = new Map<string, Promise<unknown>>();

/** Sends what is owed, to `computer` or to every one that can be reached now, one round at a time. Gives the computers still owed; never throws. */
export function settleThere(home: string, deps: PlacedDeps, computer?: string, log?: (line: string) => void): Promise<string[]> {
  const next = (running.get(home) ?? Promise.resolve()).then(async () => {
    for (const o of placedOrders(home)) {
      if ((computer !== undefined && o.computer.toLowerCase() !== computer.toLowerCase()) || !deps.up(o.computer)) continue;
      try {
        if (await deps.forget(o)) write(home, placedOrders(home).filter((x) => x.id !== o.id || x.computer !== o.computer));
        else log?.(`[sessions] ${o.id}: some of its agent's files are still on ${o.computer}; tried again`);
      } catch (err) {
        log?.(`[sessions] ${o.id}: its agent's files on ${o.computer} are still to be deleted (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    return [...new Set(placedOrders(home).map((o) => o.computer))];
  });
  running.set(home, next.catch(() => {}));
  return next.catch(() => []);
}
