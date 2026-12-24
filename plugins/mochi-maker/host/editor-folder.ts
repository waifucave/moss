// Where the editor's web build is on disk: the plugin's own `editors/editor-web/`, which comes with MOSS (the release stages it).
import { join } from "node:path";

const OWN = join(import.meta.dir, "..", "editors", "editor-web");
let folder = OWN;

export const editorFolder = (): string => folder;

/** Tests: another folder, or the plugin's own again. */
export function setEditorFolder(to?: string): void {
  folder = to ?? OWN;
}
