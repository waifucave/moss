// The Projects page's calls (`projects.*`), for MOSS Code's own parts. The engine keeps the projects; here a folder the person adds comes
// as a pick token, never as a path of the page's own making (`start-calls.ts`), beside those the project already has, by their paths as
// the engine told them. What the engine refuses comes back as `{ refused: { about, why } }`, as for a start.
import { ProjectDetails, ProjectName, ProjectPatch, PROJECT_FOLDERS_MAX, SessionIcon, SessionId } from "@waifucave/moss-protocol";
import { redeemFolder, refusedOf, type Refused } from "./start-calls";
import { neutralised, obj, startParams, type TreeCaller, type TreeRoute } from "./tree-calls";

export const PROJECT_CALLS: ReadonlySet<string> = new Set(["projects.list", "projects.get", "projects.openSession", "projects.create", "projects.edit", "projects.tell", "projects.moveSession"]);
const COMPUTER = /^[^\u0000-\u001f/\\]{1,64}$/;
const SAID = ProjectDetails.omit({ folders: true }).extend({ icon: SessionIcon.optional() });

export async function projectCall(r: TreeRoute, part: string, c: TreeCaller): Promise<unknown> {
  const raw = obj(r.params);
  const id = (k: string): string => { const v = SessionId.safeParse(raw[k]); if (!v.success) throw r.refuse("which project?"); return v.data; };
  /** The folders beside its own: tokens of this part's, and paths `had` holds already. */
  const foldersOf = async (v: unknown, had: readonly string[]): Promise<string[] | Refused> => {
    if (!Array.isArray(v) || v.length > PROJECT_FOLDERS_MAX) throw r.refuse(`at most ${PROJECT_FOLDERS_MAX} folders`);
    const out: string[] = [];
    for (const f of v) {
      if (typeof f === "string" && had.includes(f)) { out.push(f); continue; }
      const at = await redeemFolder(r, part, f);
      if ("refused" in at) return at;
      out.push(at.root);
    }
    return [...new Set(out)];
  };

  switch (r.method) {
    case "projects.list": return r.request("projects.list", {});
    case "projects.get": return r.request("projects.get", { id: id("id") });
    case "projects.openSession":
      try { return await r.request("projects.openSession", { project: id("project"), session: id("session") }); } catch (err) { return refusedOf(err, "environment", "That environment didn't answer."); }
    case "projects.tell": {
      const { text, clientMessageId } = raw;
      if (typeof text !== "string" || text.trim() === "" || typeof clientMessageId !== "string") throw r.refuse("that isn't a message");
      try { return await r.request("projects.tell", { id: id("id"), text, clientMessageId }); } catch (err) { return refusedOf(err, "environment", "Nothing was sent."); }
    }
    case "projects.moveSession": {
      const project = raw.project === null ? null : id("project");
      try { return await r.request("projects.moveSession", { session: id("session"), project }); } catch (err) { return refusedOf(err, "environment", "The session wasn't moved."); }
    }
    case "projects.edit": {
      const { folders, ...rest } = obj(raw.patch);
      const patch = ProjectPatch.omit({ folders: true }).safeParse(rest);
      if (!patch.success) throw r.refuse("that isn't a change of a project");
      const at = id("id");
      let next: string[] | undefined;
      if (folders !== undefined) {
        const now = obj(obj(await r.request("projects.get", { id: at })).project).folders;
        const got = await foldersOf(folders, Array.isArray(now) ? now.filter((x): x is string => typeof x === "string") : []);
        if ("refused" in got) return got;
        next = got;
      }
      try { return await r.request("projects.edit", { id: at, patch: { ...patch.data, ...(next === undefined ? {} : { folders: next }) } }); } catch (err) { return refusedOf(err, "agent", "The project wasn't changed."); }
    }
    default: break;
  }
  const { computer, root, folders, backend, model, effort, name, ...rest } = raw;
  if (typeof computer !== "string" || !COMPUTER.test(computer)) throw r.refuse("which environment?");
  const called = ProjectName.safeParse(typeof name === "string" ? name.trim() : name), said = SAID.strict().safeParse(rest);
  if (!called.success) return { refused: { about: "agent", why: "Give the project a short name." } };
  if (!said.success) throw r.refuse("that isn't a project");
  let checked: Record<string, unknown>;
  try { checked = await startParams(r, c, { backend, ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) }, computer); } catch (err) { return refusedOf(err, "agent", `${computer} didn't answer.`); }
  const more = folders === undefined ? [] : await foldersOf(folders, []);
  if ("refused" in more) return more;
  const at = await redeemFolder(r, part, root, computer);
  if ("refused" in at) return at;
  try {
    const got = obj(await r.request("projects.create", { ...said.data, ...checked, name: called.data, computer, root: at.root, ...(more.length === 0 ? {} : { folders: more }) }));
    if (typeof got.project !== "string") return { refused: { about: "agent", why: "The project didn't start." } };
    if (typeof got.note === "string") return { project: got.project, note: neutralised(got.note, 1_000) };
    r.openSession?.(c.windowId, got.project);
    return { project: got.project };
  } catch (err) { return refusedOf(err, "agent", "The project didn't start."); }
}
