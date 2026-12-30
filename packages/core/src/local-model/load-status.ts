/** What an engine of 29 and 30 December 2026 kept in a conversation whenever a local model took more than five seconds, loaded or not. It is shown no more
 *  (`sessions/wire.ts`); while a model is really loaded the live line says it (`loading.ts`). */
export const SAID_OF_ANY_WAIT = "Waiting for the local model. Loading it can take a few minutes.";

export const saidOfAnyWait = (e: { [key: string]: unknown }): boolean => e["warning"] === "local_model" && e["text"] === SAID_OF_ANY_WAIT;

/** Whether an event says that the model MOSS runs itself answered in the session's own model's place. */
export const saysLocalAnswered = (e: { type: string; [key: string]: unknown }): boolean => e.type === "continuity_warning" && e["warning"] === "local_model" && !saidOfAnyWait(e);

export function loadFailure(code: unknown): string | undefined {
  if (code === "local_model_window_too_small") return "The local model cannot fit the instructions. Choose a model with a longer context.";
  if (code === "local_model_load_failed") return "This environment could not load the local model. Choose a smaller model.";
  return undefined;
}
