// The Projects page's calls (protocol projects.ts), the person's own from the app. Making a project is `agents/rpc.ts`'s (`projects.create`):
// it is a start like any other. The projects come with the agents and go with them: until they are up a call is told to try again.
import { AGENTS_METHODS, ERR } from "@waifucave/moss-protocol";
import { handler, MethodError, requireUser, type MethodHandler } from "../bots/rpc";
import type { Projects } from "./service";

export function projectMethods(projects: () => Projects | undefined): Record<string, MethodHandler> {
  const M = AGENTS_METHODS;
  const up = (): Projects => { const p = projects(); if (p === undefined) throw new MethodError(ERR.RETRY, "MOSS isn't ready for projects yet: try again in a moment"); return p; };
  return {
    [M.projectList.name]: handler(M.projectList, async (_p, ctx) => { requireUser(ctx, "list projects"); return { projects: await up().list() }; }),
    [M.projectGet.name]: handler(M.projectGet, async ({ id }, ctx) => { requireUser(ctx, "open a project"); return up().get(id); }),
    [M.projectEdit.name]: handler(M.projectEdit, async ({ id, patch }, ctx) => { requireUser(ctx, "change a project"); up().edit(id, patch); return { ok: true as const }; }),
    [M.projectTell.name]: handler(M.projectTell, async ({ id, text, clientMessageId }, ctx) => {
      requireUser(ctx, "write to a project's sessions");
      if (text.trim() === "") throw new MethodError(ERR.INVALID_PARAMS, "a message needs text");
      return up().tell(id, text, clientMessageId);
    }),
    [M.projectMoveSession.name]: handler(M.projectMoveSession, async ({ session, project }, ctx) => { requireUser(ctx, "move a session to a project"); await up().place(session, project ?? undefined); return { ok: true as const }; }),
    [M.projectOpenSession.name]: handler(M.projectOpenSession, async ({ project, session }, ctx) => { requireUser(ctx, "open a session"); await up().openSession(project, session); return { ok: true as const }; }),
  };
}
