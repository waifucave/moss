// Whether MOSS or MOSS Code runs, for a surface that shows only with them (`window.with: "apps"`), such as a character on the screen: it
// stays when their windows are closed, and goes when the person quits them. On macOS an app without a window still runs. On Windows and
// Linux closing the last window ends MOSS, so there it counts as running until the person's Quit (`pair.quit` without `closed`).
import type { DaemonPlatform } from "../platform/transport";

export class AppsRun {
  private readonly leaving = new Set<string>();
  private ran = false;

  constructor(private readonly os: DaemonPlatform, private readonly connected: () => readonly string[]) {}

  now(): boolean {
    const live = this.connected();
    for (const id of this.leaving) if (!live.includes(id)) this.leaving.delete(id);
    if (live.some((id) => !this.leaving.has(id))) return (this.ran = true);
    return this.os !== "darwin" && this.ran;
  }

  /** This app said that it quits: `closed` when only its last window was closed. */
  quits(conn: string, closed: boolean): void {
    this.now();
    this.leaving.add(conn);
    if (!closed && !this.connected().some((id) => !this.leaving.has(id))) this.ran = false;
  }
}
