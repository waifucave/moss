// "What's new" (the new session page): there after the app updated itself, until the person has looked. An update comes only from a MOSS
// release (updater.ts), whose page says what it changed, so its version is noted as it is downloaded; the version that runs has news when it
// is that one. A copy that came any other way, and every one while there is no release, has none: no link to a page that isn't there.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const UPDATE_NEWS_FILE = "update-news";
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,40})?$/;

export class UpdateNews {
  constructor(private readonly home: string, private readonly current: string) {}

  /** An update from a release is downloaded and will be installed. */
  downloaded(version: string): void {
    if (!VERSION.test(version)) return;
    try { writeFileSync(join(this.home, UPDATE_NEWS_FILE), `${version}\n`, { mode: 0o600 }); } catch { /* then nothing is said of it */ }
  }

  /** The page of the release that runs, while the person hasn't looked. */
  page(): string | undefined {
    let noted: string;
    try { noted = readFileSync(join(this.home, UPDATE_NEWS_FILE), "utf8").slice(0, 100).trim(); } catch { return undefined; }
    return noted === this.current && VERSION.test(noted) ? `https://github.com/waifucave/moss/releases/tag/v${noted}` : undefined;
  }

  looked(): void {
    try { rmSync(join(this.home, UPDATE_NEWS_FILE), { force: true }); } catch { /* it shows once more */ }
  }
}
