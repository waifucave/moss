// WHEN THE MODEL MOSS RUNS ITSELF IS REALLY BEING LOADED, AND FOR WHICH SESSION. Its engine starts with the first message after it was let go, and that
// takes from a second to most of a minute. The session's live line says so for exactly that long ("Loading the local model"), and nothing is
// kept of it. A loaded model that reads or thinks is a model that thinks. A server of the person's own (Ollama and the like) doesn't tell MOSS whether it
// loads, so nothing is said of one.
import { chatOf } from "./reading";

/** How often an engine that starts is asked whether it is ready: a session whose turn comes later than the load's end waits for its turn, not for the load. */
const LOOK_MS = 100;

const loading = new Map<string, number>();
let heard: ((session: (id: string) => boolean, on: boolean) => void) | undefined;

/** The daemon's word on who hears it: `session` tells whether an id is the one the model is loaded for. */
export function setLoadingHeard(fn: typeof heard): void { heard = fn; }

/** Whether the model is being loaded for this session now. */
export const loadsFor = (session: string): boolean => loading.has(chatOf(session));

const say = (chat: string, on: boolean): void => { heard?.((id) => chatOf(id) === chat, on); };

/** `chat` waits for the model from now, until `ready` or until what is returned is called. Said once, however many of its requests wait. */
export function loads(chat: string, ready: () => boolean): () => void {
  if (ready()) return () => {};
  const n = loading.get(chat) ?? 0;
  loading.set(chat, n + 1);
  if (n === 0) say(chat, true);
  let over = false;
  const end = (): void => {
    if (over) return;
    over = true;
    clearInterval(look);
    const left = (loading.get(chat) ?? 1) - 1;
    if (left > 0) { loading.set(chat, left); return; }
    loading.delete(chat);
    say(chat, false);
  };
  const look = setInterval(() => { if (ready()) end(); }, LOOK_MS);
  look.unref?.();
  return end;
}
