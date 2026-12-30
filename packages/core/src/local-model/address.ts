// The local model as the rest of the core meets it: which model it is, where its door is and whether it is there. A few
// values the daemon's one `LocalModelService` keeps current, in a file of its own, so the settings' endpoint reader and
// the model lists can read them without the engine's code.
import type { WinterCatalog } from "@waifucave/clover-provider-catalog";
import { chatOf } from "./reading";
import { LOCAL_PROVIDER_ID } from "@waifucave/clover-provider-runtime";

export { LOCAL_PROVIDER_ID };

export interface LocalModelPresence {
  /** Its catalog key, `local/<id>`. */
  model: string;
  name: string;
  /** The engine's door on this computer, which every session shares. */
  baseUrl: string;
  /** The same for one session, so what the model has read of it is kept while the engine is let go (`reading.ts`). */
  addressOf?(chat: string): string;
  /** What the model is, as the lists and its sessions read it: a catalog of its provider and its one row, and the file that holds it. */
  catalog: WinterCatalog;
  file: { path: string; sha256: string };
}

let present: LocalModelPresence | undefined;

/** The daemon's service says so at its start and at every change; undefined: off, not in this build, or this computer
 *  is too small for it. */
export function setLocalModel(now: LocalModelPresence | undefined): void {
  present = now;
}

/** The local model, when this computer has it and the person hasn't turned it off. */
export function localModel(): LocalModelPresence | undefined {
  return present;
}

/** Where a session reaches the local model. */
export function localAddress(session: string | undefined): string | undefined {
  return session === undefined || present?.addressOf === undefined ? present?.baseUrl : present.addressOf(chatOf(session));
}

/** Whether a model (or its provider) is the one MOSS runs itself. */
export function isLocalModel(model: string): boolean {
  return model === LOCAL_PROVIDER_ID || model.startsWith(`${LOCAL_PROVIDER_ID}/`);
}

let notHere: string | undefined;

/** The daemon's service says it while the model would be on but its files aren't here yet: where they stand, in a sentence. */
export function setLocalModelNotHere(why: string | undefined): void {
  notHere = why;
}

/** Why the local model can't answer yet though it is on, and what can meanwhile. Undefined: it is here, off, or not for this computer. */
export function localModelNotHere(): string | undefined {
  return notHere === undefined ? undefined : `${notHere} Until it is here, add a model provider, by key or by signing in, in Settings or the setup guide.`;
}

/** The same without what to do about it, for a place that offers the ways itself. */
export function localModelWhere(): string | undefined {
  return notHere;
}

/** What a turn on the local model is refused with where it isn't here. */
export function localModelGone(): string {
  return localModelNotHere() ?? LOCAL_MODEL_GONE;
}

/** Said where a turn is on the local model and this computer hasn't got it. */
export const LOCAL_MODEL_GONE = "The local model is off, or this environment can't run it. Pick another model, or turn it on in Settings.";
