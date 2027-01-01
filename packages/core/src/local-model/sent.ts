// WHEN THE MODEL MOSS RUNS ITSELF HAS A SESSION'S REQUEST. Its engine is loaded and reads it from then on, and the first word of the answer can be a minute
// away. The door says it for every request of a chat (`LocalEngineDoorOptions.sent`, agent SDK 0.0.172), so who listens knows which are its turn's.
import { chatOf } from "./reading";

const listening = new Map<string, Set<() => void>>();

/** `fn` runs each time the model got a request of this session, until what is returned is called. */
export function onLocalSent(session: string, fn: () => void): () => void {
  const chat = chatOf(session), all = listening.get(chat) ?? new Set();
  listening.set(chat, all);
  all.add(fn);
  return () => { all.delete(fn); if (all.size === 0 && listening.get(chat) === all) listening.delete(chat); };
}

/** The door's word. */
export function localSent(chat: string | undefined): void {
  if (chat !== undefined) for (const fn of [...(listening.get(chat) ?? [])]) fn();
}
