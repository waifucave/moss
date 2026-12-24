// Sessions another of the person's computers keeps while their agent runs here (`agent.start` on another computer). The
// session, its log and its conversation are that computer's; the folder and the commands are here, so its branch, changes,
// pull requests and commands are answered here. This computer has no session of its own to look up: the keeper says the few
// things an answer needs with each call (`link.session.work`'s `kept`), and they are remembered here until the engine ends,
// so what changes in the folder afterwards is told to the keeper as well.
import type { SessionView, SessionWork } from "@waifucave/moss-protocol";
import { Listeners } from "../../contracts/common";
import type { WorkHost } from "./feed";

const GUESTS_MAX = 200;

/** What the keeper says of its session. */
export interface KeptSession {
  kind: "coding" | "agent";
  root: string;
  running: boolean;
  startedAt: number;
  title?: string;
  branches: readonly string[];
  /** The pull requests its agent made itself. */
  linked?: readonly string[];
}

interface Guest { view: SessionView; device: string; branches: readonly string[]; linked: readonly string[] }

export class GuestSessions {
  readonly #guests = new Map<string, Guest>();
  readonly #changed = new Listeners<SessionView>();

  constructor(private readonly self: () => string) {}

  /** The keeper's word of its session, now. */
  take(device: string, id: string, kept: KeptSession): SessionView {
    const had = this.#guests.get(id);
    const view = {
      id, kind: kept.kind, computer: this.self(), root: kept.root, status: kept.running ? "prompting" : "idle",
      startedAt: kept.startedAt, updatedAt: kept.startedAt, ...(kept.title === undefined ? {} : { title: kept.title }),
    } as SessionView;
    this.#guests.delete(id);
    // A branch this computer told of since the keeper last heard stays.
    this.#guests.set(id, { view, device, branches: had?.device === device && had.branches.length > 0 ? had.branches : kept.branches, linked: kept.linked ?? [] });
    while (this.#guests.size > GUESTS_MAX) this.#guests.delete(this.#guests.keys().next().value!);
    this.#changed.emit(view);
    return view;
  }

  view(id: string): SessionView | undefined { return this.#guests.get(id)?.view; }
  /** The computer that keeps it: the only one told of it. */
  keeper(id: string): { device: string; branches: readonly string[] } | undefined { return this.#guests.get(id); }

  /** `host` with the guests beside its own sessions, for the feed. */
  beside(host: WorkHost): WorkHost {
    return {
      list: () => [...host.list(), ...[...this.#guests.values()].map((g) => g.view)],
      get: (id) => host.get(id) ?? this.view(id),
      watch: (fn) => { const offs = [host.watch(fn), this.#changed.add(fn)]; return () => { for (const off of offs) off(); }; },
      tap: (fn) => host.tap(fn),
      setWork: (id, work: SessionWork | undefined) => { if (!this.#guests.has(id)) host.setWork(id, work); },
      workBranches: (id) => this.#guests.get(id)?.branches ?? host.workBranches(id),
      // (Found by its keeper, which has its conversation.)
      linkedPrs: (id) => this.#guests.get(id)?.linked ?? host.linkedPrs(id),
      setLinkedPrs: (id, urls) => { if (!this.#guests.has(id)) host.setLinkedPrs(id, urls); },
      setWorkBranches: (id, branches) => {
        const g = this.#guests.get(id);
        if (g === undefined) host.setWorkBranches(id, branches);
        else g.branches = [...branches];
      },
    };
  }
}
