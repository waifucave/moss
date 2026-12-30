import { activeCatalog } from "../runtime-sdk/model-plugins/catalog-source";

export const LOADING = "Waiting for the local model. Loading it can take a few minutes.";
export function loadFailure(code: unknown): string | undefined {
  if (code === "local_model_window_too_small") return "The local model cannot fit the instructions. Choose a model with a longer context.";
  if (code === "local_model_load_failed") return "This environment could not load the local model. Choose a smaller model.";
  return undefined;
}

function later(show: () => void): () => void {
  const timer = setTimeout(show, 5000);
  timer.unref?.();
  return () => clearTimeout(timer);
}

/** The SDK does not report a percentage. Show the wait only until the first
 *  response, and never describe a provider on the internet as loading locally. */
export function loadNotice(model: string, show: () => void, wait = later): () => void {
  const id = model.split("/")[0];
  if (id !== "local" && !activeCatalog().providers.some(p => p.id === id && p.authKinds.includes("local-none"))) return () => {};
  return wait(show);
}
