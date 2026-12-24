// The Routines page's calls (protocol code-routines.ts), the person's own from the app: no bot, plugin or phone makes or changes one, and a coding session's
// agent by that session's level (`agents/bridge/routines.ts`), said with the call (`by`).
// They come with the agents and go with them: until they are up a call is told to try again.
import { AGENTS_METHODS, ERR } from "@waifucave/moss-protocol";
import { handler, MethodError, requireUser, type MethodHandler } from "../bots/rpc";
import type { CodeRoutines } from "./service";

export function codeRoutineMethods(routines: () => CodeRoutines | undefined): Record<string, MethodHandler> {
  const M = AGENTS_METHODS;
  const up = (): CodeRoutines => { const r = routines(); if (r === undefined) throw new MethodError(ERR.RETRY, "MOSS isn't ready for routines yet: try again in a moment"); return r; };
  return {
    [M.codeRoutineList.name]: handler(M.codeRoutineList, async (_p, ctx) => { requireUser(ctx, "list routines"); return { routines: up().list() }; }),
    [M.codeRoutineGet.name]: handler(M.codeRoutineGet, async ({ computer, id }, ctx) => { requireUser(ctx, "open a routine"); return up().get(computer, id); }),
    [M.codeRoutineCreate.name]: handler(M.codeRoutineCreate, async ({ computer, by, ...details }, ctx) => { requireUser(ctx, "make a routine"); return { routine: await up().create(computer, details, by) }; }),
    [M.codeRoutineEdit.name]: handler(M.codeRoutineEdit, async ({ computer, id, patch }, ctx) => { requireUser(ctx, "change a routine"); return { routine: await up().edit(computer, id, patch) }; }),
    [M.codeRoutineDelete.name]: handler(M.codeRoutineDelete, async ({ computer, id }, ctx) => { requireUser(ctx, "remove a routine"); await up().remove(computer, id); return { ok: true as const }; }),
    [M.codeRoutineRunNow.name]: handler(M.codeRoutineRunNow, async ({ computer, id }, ctx) => { requireUser(ctx, "run a routine now"); return { session: await up().runNow(computer, id) }; }),
    [M.codeRoutineStop.name]: handler(M.codeRoutineStop, async ({ computer, id }, ctx) => { requireUser(ctx, "stop a routine's run"); await up().stop(computer, id); return { ok: true as const }; }),
    [M.codeRoutineOpenRun.name]: handler(M.codeRoutineOpenRun, async ({ computer, session }, ctx) => { requireUser(ctx, "open a session"); await up().openRun(computer, session); return { ok: true as const }; }),
  };
}
