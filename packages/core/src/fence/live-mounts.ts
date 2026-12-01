// THE ENGINE'S LIVE MOUNTS (the cross-computer mount, lane XC's slice c): another computer's files at
// `<scratch>/home/<Computer>/` in a bot's own environment. Nothing the engine depends on may enter one: a walk there
// could stall on the link (the helper answers within its deadline, but a walk makes thousands of calls), and its files
// are judged by the computer that holds them, not by this computer's deny patterns. So every walker asks here before
// it descends, by the exact path, before touching the disk under it:
//   * MOSS's repository-config scan (`gitRunLaterPlaces`, approvals/ordinary-paths.ts);
//   * the agent runtime's walks (the pattern walk, Glob and Grep) through `HostCodeProtection.walkStops`, which the
//     engine fills from `points()`;
//   * the file tools: a path under a mount is routed to the computer that holds it (`tree/route.ts`, `treePathOf`),
//     never read through the kernel by the engine.
// Only a mount the engine itself made and holds live is listed: a folder of the same name that isn't one is ordinary.
import type { Os } from "@waifucave/moss-protocol";
import { pathWithin } from "./fold";

export interface LiveMount {
  /** The mount point's real path: `<scratch>/home/<computer>`. */
  point: string;
  /** The other computer, as the folder tree names it. */
  computer: string;
  /** The session whose environment it is in. */
  session: string;
}

export class LiveMounts {
  readonly #by = new Map<string, LiveMount>();
  #revision = 0;

  add(m: LiveMount): void {
    this.#by.set(m.point, m);
    this.#revision++;
  }

  remove(point: string): void {
    if (this.#by.delete(point)) this.#revision++;
  }

  /** Changes with every add and remove (the runtime's walk stops are pushed again on a change). */
  get revision(): number {
    return this.#revision;
  }

  points(): string[] {
    return [...this.#by.keys()];
  }

  /** Whether `path` is a live mount point, exactly. */
  isPoint(path: string): boolean {
    return this.#by.has(path);
  }

  /** The live mount that holds `path` (the point itself or under it). */
  holding(path: string, os: Os): LiveMount | undefined {
    for (const m of this.#by.values()) if (pathWithin(path, m.point, os)) return m;
    return undefined;
  }

  /** `path` (absolute) under a live mount as its tree path, `home/<computer>/…`; undefined when no mount holds it. */
  treePathOf(path: string, os: Os): string | undefined {
    const m = this.holding(path, os);
    if (m === undefined) return undefined;
    const rest = path.slice(m.point.length).replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
    return rest === "" ? `home/${m.computer}` : `home/${m.computer}/${rest}`;
  }
}

/** The engine's one set. */
export const liveMounts = new LiveMounts();
