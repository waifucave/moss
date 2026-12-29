// The sidebar's "Relaunch to update": what the window is told of a downloaded update, and its press. A part reads it once as it loads
// (`app.update`, so it is right after a reload too) and is told to read it again at every change; the press (`app.installUpdate`) goes
// through the one InstallGate (packages/app-release's updater.ts), never around it.
import type { UpdateStand } from "@waifucave/moss-app-release/updater";

/** The app's own event that says "read `app.update` again"; it carries nothing. */
export const UPDATE_CHANGED = "moss.update.changed";

/** What a part is told. While `waiting`: what still runs, as counts, or what else it waits for. Never a version, a name or a file. */
export type UpdateView =
  | { state: "none" | "installing" }
  /** `back`: the person went back from it, so it waits for their press alone. */
  | { state: "ready"; back?: true }
  | { state: "waiting"; agents: number; bots: number; for?: "answer" | "unsaved" | "engine" };

/** What the engine's idle verdict names (`UpdateGate.register`, packages/core), as the person knows it. */
const AGENTS = new Set(["turns", "agent-turns", "agents", "workflows"]), ANSWERS = new Set(["approvals", "questions", "elicitations", "bot-questions"]);

export function updateView(stand: UpdateStand): UpdateView {
  if (stand.kind === "ready") return { state: "ready", ...(stand.back === true ? { back: true } : {}) };
  if (stand.kind !== "waiting") return { state: stand.kind };
  let agents = 0, bots = 0, answer = false, unsaved = false;
  for (const b of stand.busy) {
    const [name = "", count] = b.split(":"), n = Math.max(1, Number(count) || 1);
    if (name === "bot-turns") bots += n;
    else if (ANSWERS.has(name)) answer = true;
    else if (name === "unsaved") unsaved = true;
    // Work this app doesn't know by name is work all the same.
    else if (AGENTS.has(name) || name !== "") agents += n;
  }
  const other = agents + bots > 0 ? undefined : answer ? "answer" as const : unsaved ? "unsaved" as const : "engine" as const;
  return { state: "waiting", agents, bots, ...(other === undefined ? {} : { for: other }) };
}

export interface UpdateRowDeps {
  stand(): UpdateStand;
  press(): Promise<void>;
  /** Tells one plugin's parts, in every window. */
  tell(pluginId: string): void;
}

export class UpdateRow {
  /** The plugins that read it: they are told when it changes, and no other. */
  readonly #readers = new Set<string>();
  constructor(private readonly d: UpdateRowDeps) {}

  read(pluginId: string): UpdateView {
    this.#readers.add(pluginId);
    return updateView(this.d.stand());
  }

  press(): UpdateView {
    void this.d.press();
    return updateView(this.d.stand());
  }

  changed(): void {
    for (const id of this.#readers) this.d.tell(id);
  }
}
