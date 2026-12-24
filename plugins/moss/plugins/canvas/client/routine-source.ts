// What the Routines page asks of MOSS (`coderoutines.*`, each act the person's own press). A new folder is a one-use token, as everywhere here;
// the one a routine has comes back as the engine's own path, which this page only shows.
import type { CodeRoutineOpened } from "@waifucave/moss-plugin-sdk/ui";
import { Refused, type Refusal } from "./start";

export interface RoutineSaid { name: string; schedule: string; instructions: string; backend: string; model?: string; effort?: string }
export type RoutineChange = Partial<Omit<RoutineSaid, "model" | "effort">> & { root?: string; model?: string | null; effort?: string | null; paused?: boolean };
export interface RoutineAt { computer: string; id: string }

export interface RoutineSource {
  get(at: RoutineAt): Promise<CodeRoutineOpened>;
  create(computer: string, folder: string, said: RoutineSaid): Promise<void>;
  edit(at: RoutineAt, patch: RoutineChange): Promise<void>;
  remove(at: RoutineAt): Promise<void>;
  /** The session of the run that started. */
  run(at: RoutineAt): Promise<string>;
  /** Ends the run going on, and what it waits for the person with. */
  stop(at: RoutineAt): Promise<void>;
  /** Makes a run's session readable here. */
  open(computer: string, session: string): Promise<void>;
}

export function routineSource(call: (method: string, params: unknown) => Promise<unknown>): RoutineSource {
  const asked = async <T>(method: string, params: unknown): Promise<T> => {
    const r = await call(method, params) as (T & { refused?: Refusal }) | undefined;
    if (r?.refused !== undefined) throw new Refused(r.refused);
    return r as T;
  };
  return {
    get: ({ computer, id }) => asked("coderoutines.get", { computer, id }),
    create: async (computer, folder, said) => { await asked("coderoutines.create", { computer, root: folder, ...said }); },
    edit: async ({ computer, id }, patch) => { await asked("coderoutines.edit", { computer, id, patch }); },
    remove: async ({ computer, id }) => { await asked("coderoutines.delete", { computer, id }); },
    run: async ({ computer, id }) => (await asked<{ session: string }>("coderoutines.runNow", { computer, id })).session,
    stop: async ({ computer, id }) => { await asked("coderoutines.stop", { computer, id }); },
    open: async (computer, session) => { await asked("coderoutines.openRun", { computer, session }); },
  };
}
