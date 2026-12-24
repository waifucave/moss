// A side chat, and going on from an answer in a new session, for a page (packages/core/src/agents/beside.ts).
//
//   session.sideChat { id, question? }    the person's press; answers `{ id, unsent? }`
//   session.branch { id, seq?, place }    the person's press; `place`: "folder" or "worktree"; answers `{ id }`
//   session.branch { id, place, instead, text }    a message of a chat written anew: `text` goes to the new version; answers `{ id, unsent? }`
//
// `question` is the person's first words in the side chat: they go with the same press, as a first message goes with a start. So does `text`.
import { engineSentence } from "./engine-send";
import { sendWith } from "./sent-with";
import { obj, USER_SEND, type TreeRoute } from "./tree-calls";

export const BESIDE_CALLS: ReadonlySet<string> = new Set(["session.sideChat", "session.branch"]);

export async function besideCall(r: TreeRoute, has: (cap: string) => boolean): Promise<unknown> {
  const { id, ...p } = obj(r.params);
  if (typeof id !== "string" || id === "") throw r.refuse("which session?");
  const known = r.method === "session.branch" ? ["seq", "place", "instead", "text"] : ["question"];
  for (const k of Object.keys(p)) if (!known.includes(k)) throw r.refuse(`${r.method} doesn't take ${k.slice(0, 40)}`);
  if (r.method === "session.sideChat") {
    const { question } = p;
    if (question !== undefined) {
      if (typeof question !== "string" || question.trim() === "" || question.length > 1_000_000) throw r.refuse("what is the question?");
      if (!has(USER_SEND)) throw r.refuse("a question takes the user.send capability as well as sessions.work");
    }
    const made = obj(await r.request(r.method, { id }));
    return question === undefined ? made : withWords(r, made, question as string, "The question didn't go. It is still here to send again.");
  }
  if (p.place !== "folder" && p.place !== "worktree") throw r.refuse("in which folder?");
  if (p.seq !== undefined && !(Number.isSafeInteger(p.seq) && (p.seq as number) >= 0)) throw r.refuse("from which answer?");
  if (p.instead !== undefined || p.text !== undefined) {
    if (!(Number.isSafeInteger(p.instead) && (p.instead as number) >= 0) || p.seq !== undefined || p.place !== "folder") throw r.refuse("in place of which message?");
    if (typeof p.text !== "string" || p.text.trim() === "" || p.text.length > 1_000_000) throw r.refuse("what does the message say now?");
    if (!has(USER_SEND)) throw r.refuse("a message takes the user.send capability as well as sessions.work");
    return withWords(r, obj(await r.request(r.method, { id, place: "folder", instead: p.instead })), p.text, "Your message didn't go. It is in the box to send again.");
  }
  return r.request(r.method, { id, place: p.place, ...(p.seq === undefined ? {} : { seq: p.seq }) });
}

/** The person's words, to the session just made. */
async function withWords(r: TreeRoute, made: Record<string, unknown>, words: string, fallback: string): Promise<Record<string, unknown>> {
  if (typeof made.id !== "string") return made;
  try {
    await sendWith(r.request, made.id, words, [], []);
    return made;
  } catch (err) {
    return { ...made, unsent: engineSentence(err) ?? fallback };
  }
}
