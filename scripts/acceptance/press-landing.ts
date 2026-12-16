// Where one press on the shell's bar landed, read from the app's log line `shell: w<N> press on the bar: <panel id> -> open|closed`
// (apps/desktop/src/main/ui/shell-trail.ts). Row 32 of the acceptance run presses the media panel's own button once; when the bar changed
// under the point it aimed at, the press opened another panel, and the row used to read "not found" with no word of it (run 49521529344:
// the Screen panel opened). The wording lives here, a pure function, so a unit test can call it.

/** The media panel's id as the shell names it: `<plugin id>#<key>` (fixtures/acceptance-media/moss.json). */
export const MEDIA_PANEL_ID = "acceptance-media#acceptance-media-panel";

/** The press lines among `lines` (the lines the log gained since just before the press), as the shell wrote them. */
export function pressLines(lines: readonly string[]): { id: string; to: string; line: string }[] {
  const out: { id: string; to: string; line: string }[] = [];
  for (const line of lines) {
    const m = /shell: w\d+ press on the bar: (\S+) -> (open|closed)\s*$/.exec(line);
    if (m !== null) out.push({ id: m[1]!, to: m[2]!, line: line.trim() });
  }
  return out;
}

/** True when `id` is the media plugin's own panel (its id, or any panel of its plugin). */
export const isMediaPanel = (id: string): boolean => id === MEDIA_PANEL_ID || id === "acceptance-media" || id.startsWith("acceptance-media#");

/** What a press landing elsewhere says, or undefined when no press line is there or every one names the media panel. `centres` are the two
 *  points the row read for the button (the first and the one just before the press). */
export function wrongLanding(lines: readonly string[], centres: { first?: { x: number; y: number }; last?: { x: number; y: number } } = {}): string | undefined {
  // The panel button (`panel`) only shows the panel; the press that opens a panel is the one on its item (or its tab).
  const other = pressLines(lines).find((p) => p.id !== "panel" && !isMediaPanel(p.id));
  if (other === undefined) return undefined;
  const at = (c?: { x: number; y: number }) => (c === undefined ? "not read" : `${Math.round(c.x)},${Math.round(c.y)}`);
  return `the one press landed on ${other.id}, not on ${MEDIA_PANEL_ID} (the bar moved under the aimed point); the centres read: first ${at(centres.first)}, before the press ${at(centres.last)}; the app's line: ${other.line}`;
}
