// The Routines page's calls (`coderoutines.*`), for MOSS Code's own parts: the person's own coding routines, made and changed by their press. The
// folder comes as a pick token (`start-calls.ts`), and the agent, model and effort are checked against what that environment offers, as for a
// start. What the engine refuses comes back as `{ refused: { about, why } }`.
import { CodeRoutineDetails, CodeRoutineId, CodeRoutinePatch, SessionId } from "@waifucave/moss-protocol";
import { redeemFolder, refusedOf } from "./start-calls";
import { obj, startParams, type TreeCaller, type TreeRoute } from "./tree-calls";

export const ROUTINE_CALLS: ReadonlySet<string> = new Set(["coderoutines.list", "coderoutines.get", "coderoutines.create", "coderoutines.edit", "coderoutines.delete", "coderoutines.runNow", "coderoutines.stop", "coderoutines.openRun"]);
const COMPUTER = /^[^\u0000-\u001f/\\]{1,64}$/;
const Said = CodeRoutineDetails.pick({ name: true, schedule: true, instructions: true });

export async function routineCall(r: TreeRoute, part: string, c: TreeCaller): Promise<unknown> {
  if (r.method === "coderoutines.list") return r.request("coderoutines.list", {});
  const raw = obj(r.params), { computer } = raw;
  if (typeof computer !== "string" || !COMPUTER.test(computer)) throw r.refuse("which environment?");
  const id = (): string => { const v = CodeRoutineId.safeParse(raw.id); if (!v.success) throw r.refuse("which routine?"); return v.data; };
  const ask = async (params: Record<string, unknown>, fallback: string): Promise<unknown> => {
    try { return await r.request(r.method, { computer, ...params }); } catch (err) { return refusedOf(err, "environment", fallback); }
  };
  /** The agent with its model and effort, where one of them is named. */
  const start = (p: Record<string, unknown>) => startParams(r, c, { backend: p.backend, ...(p.model == null ? {} : { model: p.model }), ...(p.effort == null ? {} : { effort: p.effort }) }, computer);

  switch (r.method) {
    case "coderoutines.get": return ask({ id: id() }, `${computer} didn't answer.`);
    case "coderoutines.delete": return ask({ id: id() }, "The routine wasn't deleted.");
    case "coderoutines.runNow": return ask({ id: id() }, "The routine didn't start.");
    case "coderoutines.stop": return ask({ id: id() }, "The run wasn't stopped.");
    case "coderoutines.openRun": {
      const session = SessionId.safeParse(raw.session);
      if (!session.success) throw r.refuse("which session?");
      return ask({ session: session.data }, "That session can't be opened.");
    }
    case "coderoutines.edit": {
      const { root, ...rest } = obj(raw.patch), patch = CodeRoutinePatch.omit({ root: true }).safeParse(rest), at = id();
      if (!patch.success) throw r.refuse("that isn't a change of a routine");
      if (patch.data.model != null || patch.data.effort != null || patch.data.backend !== undefined) {
        const now = patch.data.backend === undefined ? obj(obj(await r.request("coderoutines.get", { computer, id: at })).routine) : {};
        try { await start({ ...now, ...patch.data }); } catch (err) { return refusedOf(err, "agent", `${computer} didn't answer.`); }
      }
      const folder = root === undefined ? undefined : await redeemFolder(r, part, root, computer);
      if (folder !== undefined && "refused" in folder) return folder;
      return ask({ id: at, patch: { ...patch.data, ...(folder === undefined ? {} : { root: folder.root }) } }, "The routine wasn't changed.");
    }
    default: break;
  }
  const { computer: _on, root, backend, model, effort, ...rest } = raw;
  const said = Said.strict().safeParse(rest);
  if (!said.success) return { refused: { about: "agent", why: "A routine needs a name, a time and what it should do." } };
  let checked: Record<string, unknown>;
  try { checked = await start({ backend, model, effort }); } catch (err) { return refusedOf(err, "agent", `${computer} didn't answer.`); }
  const at = await redeemFolder(r, part, root, computer);
  if ("refused" in at) return at;
  return ask({ ...said.data, name: said.data.name.trim(), ...checked, root: at.root }, "The routine wasn't made.");
}
