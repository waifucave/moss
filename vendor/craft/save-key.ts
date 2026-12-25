// The save key over a Craft editor in a panel of MOSS. The editor's own save hands its file to the page and takes the document
// for saved, whether or not anybody writes it. So the key is taken before the editor sees it, and the panel's own Save (with
// Shift, its Save as) runs: the one that writes through MOSS and says when it could not.
import { commandKey } from "./host-theme";

/** Runs `save` for Cmd+S on a Mac and Ctrl+S elsewhere, `as` with Shift. With `only` "as", the key without Shift stays the
 *  editor's. Returns what ends it. */
export function onSaveKey(doc: Pick<Document, "addEventListener" | "removeEventListener">, save: (as: boolean) => void, only?: "as"): () => void {
  const key = (e: KeyboardEvent) => {
    const command = commandKey() === "Cmd" ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!command || e.altKey || e.key.toLowerCase() !== "s" || (only === "as" && !e.shiftKey)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) save(e.shiftKey);
  };
  doc.addEventListener("keydown", key, true);
  return () => doc.removeEventListener("keydown", key, true);
}

/** What a panel says when the picker for a place was refused: MOSS opens it only just after the person's own press, and a busy computer or a
 *  large document can take longer than that to ask. `again`: what the person does then. Any other reason is said as it is. */
export function pickRefused(e: unknown, again = "Not saved yet: use Save as… to choose where."): string {
  const why = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 300);
  return /only right after the user's own/.test(why) ? again : `Not saved: ${why}`;
}

/** Whether a command given to an editor is a save of its own, which writes nothing by itself. */
export const savesInPage = (method: string, args: readonly unknown[]): boolean => {
  const params = args[1] as { command?: unknown; id?: unknown; copy?: unknown } | null | undefined;
  const id = method === "execute" ? args[0] : method === "request" ? params?.command ?? params?.id : undefined;
  return typeof id === "string" && /^(file|project|document)\.(save|saveAs|save_as|markSaved|setSaved)$/.test(id);
};
