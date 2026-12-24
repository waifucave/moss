// "/clear" in MOSS Code (`session.startOver`, `sessions.work` and the person's press): a fresh session with the same agent, model and folder,
// on the same environment, opened in the window that asked. The one it was asked in stays as it is. The page names only its session: the
// folder is read here and never reaches it.
import { neutralised, obj, type TreeRoute } from "./tree-calls";

export async function startOver(r: Pick<TreeRoute, "params" | "request" | "refuse" | "openSession">, windowId: number): Promise<{ session: string; note?: string }> {
  const id = obj(r.params).id;
  if (typeof id !== "string" || id === "") throw r.refuse("which session?");
  const was = obj(obj(await r.request("session.get", { id })).session);
  if (was.kind !== "coding" || typeof was.backend !== "string" || typeof was.root !== "string" || typeof was.computer !== "string") throw r.refuse("only a coding session is started over");
  const got = obj(await r.request("agent.start", {
    backend: was.backend, computer: was.computer, root: was.root,
    ...(typeof was.model === "string" ? { model: was.model } : {}), ...(typeof was.effort === "string" ? { effort: was.effort } : {}),
  }));
  if (typeof got.session !== "string") throw r.refuse("the session didn't start");
  // (Started on its environment, and not to be opened from here yet.)
  if (typeof got.note === "string") return { session: got.session, note: neutralised(got.note, 1_000) };
  r.openSession?.(windowId, got.session);
  return { session: got.session };
}
