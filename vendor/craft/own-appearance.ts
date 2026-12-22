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

/** Slides writes its new colours to the style that is current and changes styles only with the next frame, where the one
 *  it wrote at its start waits: asked once it goes on drawing the old appearance, asked again it writes the right one. */
const TWICE = new Set(["deckcraft"]);

/** Gives the editor `mode` by its own command. */
export async function giveAppearance(id: string, editor: Pick<Dressed, "call">, mode: Appearance): Promise<void> {
  const command = ownAppearance(id, mode);
  if (command === undefined) return;
  await editor.call("execute", command);
  if (TWICE.has(id)) await editor.call("execute", command);
}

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
export function followAppearance(id: string, editor: Dressed, doc: Document = document, retryMs = RETRY_MS): { set(mode: Appearance): void; stop(): void } {
  let want: Appearance | undefined;
  let has: Appearance | undefined;
  let asking = false;
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const dress = () => {
    if (over || asking || timer !== undefined || want === undefined || want === has || editor.status !== "ready" || doc.hidden) return;
    const mode = want;
    if (ownAppearance(id, mode) === undefined || tries >= TRIES) return;
    asking = true;
    tries += 1;
    giveAppearance(id, editor, mode).then(() => { has = mode; tries = 0; }, () => {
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
  return {
    set(mode) { want = mode; tries = 0; dress(); },
    stop() { over = true; off(); clearTimeout(timer); doc.removeEventListener("visibilitychange", shown); },
  };
}
