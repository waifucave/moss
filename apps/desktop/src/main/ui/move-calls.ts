// Moving a session to another of the person's environments, for a page (packages/core/src/agents/moves.ts). What may go along
// comes from the engine by its path; the page gets an id made from it, a name and the folder in words, and names its choice by
// those ids, which are looked up here in the engine's own list again.
//
//   session.move { id, computer, ask? }  the person's press; `ask: false`: without the agent's own turn
//   session.moveStatus { id }            polled about once a second; null when none was begun
//   session.moveGo { id, take: ids }     the person's press
//   session.moveStop { id }              the person's press
//   session.moveCopy { id }              the person's press, while the state is `waiting`; answers the new session's { id }
import { createHash } from "node:crypto";
import { neutralised, obj, type TreeRoute } from "./tree-calls";

export const MOVE_CALLS: ReadonlySet<string> = new Set(["session.move", "session.moveStatus", "session.moveGo", "session.moveStop", "session.moveCopy"]);

const idOf = (path: unknown): string => createHash("sha256").update(String(path)).digest("hex").slice(0, 24);
const things = (state: Record<string, unknown>): Record<string, unknown>[] => (Array.isArray(state.things) ? state.things : []).map(obj);

export async function moveCall(r: TreeRoute): Promise<unknown> {
  const p = obj(r.params);
  if (typeof p.id !== "string" || p.id === "") throw r.refuse("which session?");
  const known: Record<string, readonly string[]> = { "session.move": ["computer", "ask"], "session.moveGo": ["take"] };
  for (const k of Object.keys(p)) if (k !== "id" && !(known[r.method] ?? []).includes(k)) throw r.refuse(`${r.method} doesn't take ${k.slice(0, 40)}`);
  switch (r.method) {
    case "session.move":
      if (typeof p.computer !== "string" || p.computer === "" || p.computer.length > 64) throw r.refuse("which environment?");
      return r.request("session.move", { id: p.id, computer: p.computer, ask: p.ask !== false });
    case "session.moveStop": return r.request("session.moveStop", { id: p.id });
    case "session.moveCopy": return r.request("session.moveCopy", { id: p.id });
    case "session.moveStatus": {
      const got = await r.request("session.moveStatus", { id: p.id });
      if (got === null) return null;
      const state = obj(got);
      if (state.state !== "ready") return state;
      return { ...state, things: things(state).map((t) => ({ ...t, id: idOf(t.id), name: neutralised(String(t.name ?? ""), 255), ...(typeof t.where === "string" ? { where: neutralised(t.where, 500) } : {}), ...(typeof t.why === "string" ? { why: neutralised(t.why, 200) } : {}) })) };
    }
    default: {
      if (!Array.isArray(p.take) || p.take.length > 1_000 || p.take.some((t) => typeof t !== "string")) throw r.refuse("what goes along?");
      const offered = new Map(things(obj(await r.request("session.moveStatus", { id: p.id }))).map((t) => [idOf(t.id), t.id]));
      const take = p.take.map((t) => offered.get(t as string));
      if (take.includes(undefined)) throw r.refuse("The list has changed. Look at it again.");
      return r.request("session.moveGo", { id: p.id, take });
    }
  }
}
