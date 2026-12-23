// A side chat, and going on from an answer in a new session, for a page (packages/core/src/agents/beside.ts).
//
//   session.sideChat { id, question? }    the person's press; answers `{ id, unsent? }`
//   session.branch { id, seq?, place }    the person's press; `place`: "folder" or "worktree"; answers `{ id }`
//
// `question` is the person's first words in the side chat: they go with the same press, as a first message goes with a start.
import { engineSentence } from "./engine-send";
import { sendWith } from "./sent-with";
import { obj, USER_SEND, type TreeRoute } from "./tree-calls";

export const BESIDE_CALLS: ReadonlySet<string> = new Set(["session.sideChat", "session.branch"]);

export async function besideCall(r: TreeRoute, has: (cap: string) => boolean): Promise<unknown> {
  const { id, ...p } = obj(r.params);
  if (typeof id !== "string" || id === "") throw r.refuse("which session?");
  const known = r.method === "session.branch" ? ["seq", "place"] : ["question"];
  for (const k of Object.keys(p)) if (!known.includes(k)) throw r.refuse(`${r.method} doesn't take ${k.slice(0, 40)}`);
  if (r.method === "session.sideChat") {
    const { question } = p;
    if (question !== undefined) {
      if (typeof question !== "string" || question.trim() === "" || question.length > 1_000_000) throw r.refuse("what is the question?");
      if (!has(USER_SEND)) throw r.refuse("a question takes the user.send capability as well as sessions.work");
    }
    const made = obj(await r.request(r.method, { id }));
    if (question === undefined || typeof made.id !== "string") return made;
    try {
      await sendWith(r.request, made.id, question as string, [], []);
      return made;
    } catch (err) {
      return { ...made, unsent: engineSentence(err) ?? "The question didn't go. It is still here to send again." };
    }
  }
  if (p.place !== "folder" && p.place !== "worktree") throw r.refuse("in which folder?");
  if (p.seq !== undefined && !(Number.isSafeInteger(p.seq) && (p.seq as number) >= 0)) throw r.refuse("from which answer?");
  return r.request(r.method, { id, place: p.place, ...(p.seq === undefined ? {} : { seq: p.seq }) });
}
