// The editors that have no `theme` message of MOSS's yet (Documents, Slides, Video, Motion) have light and dark of
// their own, by a command: their panel runs it when the editor is ready and each time MOSS's appearance changes.
import type { Appearance } from "./host-theme";

const COMMAND: Record<string, (dark: boolean) => [command: string, params: object]> = {
  wordcraft: (dark) => ["ui.dark", { value: dark }],
  deckcraft: (dark) => ["view.dark", { on: dark }],
  filmcraft: (dark) => [dark ? "view.theme.dark" : "view.theme.light", {}],
  effectcraft: (dark) => [dark ? "view.theme.dark" : "view.theme.light", {}],
};

/** The command that gives the editor `mode`; none for an editor that is told MOSS's theme. */
export const ownAppearance = (id: string, mode: Appearance) => COMMAND[id]?.(mode === "dark");

/** Slides keeps a style for the browser's light and one for its dark, and its command writes only the one in use. The
 *  browser changes a moment after MOSS's own word does, so Slides is asked again once it has. */
const BY_SCHEME = new Set(["deckcraft"]);
const AFTER_SCHEME_MS = 300;

/** What this needs of a panel's editor. */
export interface Dressed {
  readonly status: string;
  onChange(fn: () => void): () => void;
  call(method: "execute", args: unknown[]): Promise<unknown>;
}

const RETRY_MS = 1_500;
const TRIES = 8;

/** Keeps an editor in MOSS's appearance. An editor that can't take it now (hidden, or between documents) is asked again, a
 *  few times, and again when the panel shows. */
export function followAppearance(id: string, editor: Dressed, doc: Document = document, retryMs = RETRY_MS, afterMs = AFTER_SCHEME_MS): { set(mode: Appearance): void; stop(): void } {
  let want: Appearance | undefined;
  let has: Appearance | undefined;
  let asking = false;
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const dress = () => {
    if (over || asking || timer !== undefined || want === undefined || want === has || editor.status !== "ready" || doc.hidden) return;
    const mode = want;
    const command = ownAppearance(id, mode);
    if (command === undefined || tries >= TRIES) return;
    asking = true;
    tries += 1;
    editor.call("execute", command).then(() => { has = mode; tries = 0; }, () => {
      if (!over) timer = setTimeout(() => { timer = undefined; dress(); }, retryMs);
    }).finally(() => { asking = false; dress(); });
  };
  const shown = () => { tries = 0; dress(); };
  const off = editor.onChange(() => {
    // An editor that starts again starts in its own appearance.
    if (editor.status !== "ready") { has = undefined; tries = 0; }
    dress();
  });
  doc.addEventListener("visibilitychange", shown);
  const scheme = BY_SCHEME.has(id) ? doc.defaultView?.matchMedia?.("(prefers-color-scheme: dark)") : undefined;
  let later: ReturnType<typeof setTimeout> | undefined;
  // After the editor's own listener has heard of it and drawn with it.
  const changed = () => { clearTimeout(later); later = setTimeout(() => { has = undefined; shown(); }, afterMs); };
  scheme?.addEventListener("change", changed);
  return {
    set(mode) { want = mode; tries = 0; dress(); },
    stop() { over = true; off(); clearTimeout(timer); clearTimeout(later); scheme?.removeEventListener("change", changed); doc.removeEventListener("visibilitychange", shown); },
  };
}
