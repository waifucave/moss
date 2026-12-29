import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Look at display code, including styles embedded in TSX. A progress word, a
// dialog label and an example in a comment are not evidence of shortening.
const surfaces = {
  "MOSS": ["apps/moss/src", "apps/moss/mock"],
  "MOSS Code": ["apps/desktop/src", "plugins/moss/plugins"],
  "System menu": ["packages/app-release/src"],
  "Notification service": ["plugins/moss/plugins/notifications/src", "packages/core/src/notify", "packages/core/src/engine-notices"],
  "Web companion": ["services/web/src"],
  "Usage": ["plugins/moss/plugins/usage/src"],
  "Island": ["plugins/moss/plugins/island/src"],
  "Pill": ["plugins/moss/plugins/pill/src"],
  "Stage": ["plugins/alpha/client", "plugins/alpha/tab", "plugins/alpha/server"],
  "Site": ["services/site/src/client", "services/site/src/style"],
  "iPhone": ["apps/ios/Packages/MossPhoneKit/Sources/MossPhoneKit"],
  "Terminal": ["packages/cli/src"],
  "Android": ["apps/android/shared/src/main/kotlin"],
};
const style = /(?:text-?overflow\s*:\s*["']?ellipsis|(?:-webkit-)?line-?clamp\s*:|TextOverflow\.(?:Start|Middle)?Ellipsis|\.truncationMode\s*\()/i;
const appended = /(?:\b(?:slice|substring|substr|take|prefix)\([^;\n]*?\}|\+\s*["'])(?:…|\\u2026|\.{3})["'`]/;
const fixedLabel = /\.lineLimit\([12](?:, reservesSpace: true)?\)/;
const files = new Bun.Glob("**/*.{css,tsx,ts,js,kt,swift,html}");
for (const [name, folders] of Object.entries(surfaces)) {
  test(name + " fades overflowing text without appending dots", () => {
    const found: string[] = [];
    let checked = 0;
    for (const folder of folders) {
      const cwd = resolve(import.meta.dir, "..", folder);
      for (const file of files.scanSync({ cwd })) {
        if (/(^|\/)(tests?|gallery|node_modules|dist|generated)\/|\.(test|spec)\./.test(file)) continue;
        if (name === "MOSS Code" && folder.startsWith("plugins/") && !/^[^/]+\/client\//.test(file)) continue;
        checked++;
        const lines = readFileSync(resolve(cwd, file), "utf8").split("\n");
        lines.forEach((line, i) => {
          if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) return;
          const unfaded = name === "iPhone" && /\bText\(/.test(line) && fixedLabel.test(line) && !/\.fixedSize\(|\.hidden\(|\.minimumScaleFactor\(/.test(line);
          if (style.test(line) || appended.test(line) || unfaded) found.push(folder + "/" + file + ":" + (i + 1));
        });
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(found).toEqual([]);
  });
}

test("reduced motion keeps the stage credit and status fades tied to overflow", () => {
  const room = readFileSync(resolve(import.meta.dir, "../plugins/alpha/client/room.tsx"), "utf8");
  const reduced = room.slice(room.indexOf("@media (prefers-reduced-motion: reduce)")).split("`")[0]!;
  expect(reduced).toMatch(/\.rm__credit\s*\{[^}]*cl-fade-below[^}]*scroll\(self block\) !important/);
  expect(reduced).toMatch(/\.rm__say em\s*\{[^}]*cl-fade-end[^}]*scroll\(self inline\) !important/);
});
