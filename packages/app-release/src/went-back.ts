// Whether the person went back to an earlier copy of this app: `<home>/app-version-<program>` holds the version that ran on this home last. An app
// that finds a newer one there was put in its place by the person, and doesn't bring that version back by itself, nor an older one than it: it stays
// offered, with a button. The next newer release installs as usual.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareReleases, SemverVersion } from "@waifucave/moss-protocol";

const known = (v: unknown): v is string => SemverVersion.safeParse(v).success;

export class WentBack {
  /** The newest version the person went back from; undefined when they didn't. */
  readonly from: string | undefined;

  constructor(home: string, program: "moss" | "code", current: string, log: (line: string) => void = () => {}) {
    if (!known(current)) return;
    const path = join(home, `app-version-${program}`);
    let kept: { last?: unknown; from?: unknown } = {};
    try { kept = JSON.parse(readFileSync(path, "utf8")) as typeof kept ?? {}; } catch { /* the first start that writes one */ }
    for (const v of [kept.last, kept.from]) if (known(v) && compareReleases(v, current) > 0 && (this.from === undefined || compareReleases(v, this.from) > 0)) this.from = v;
    if (kept.last === current && kept.from === this.from) return;
    try {
      mkdirSync(home, { recursive: true });
      writeFileSync(`${path}.tmp`, `${JSON.stringify({ last: current, ...(this.from !== undefined ? { from: this.from } : {}) })}\n`, { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
    } catch (err) {
      try { rmSync(`${path}.tmp`, { force: true }); } catch { /* nothing was written */ }
      log(`updater: this version wasn't noted: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Whether `version` waits for the person's press. */
  holds(version: string): boolean {
    return this.from !== undefined && known(version) && compareReleases(version, this.from) <= 0;
  }
}
