// The pictures of what an update that doesn't work says (MOSS_RENDER_SCENES=update-words, or update-words-ja): MOSS's own banner is drawn in its window
// (test-runs.ts); here are MOSS Code's, as pages of its own markup, styles and words, and both apps' start page when the engine never comes.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CORE_STRINGS_EN } from "../../desktop/src/main/ui/core-strings";
import ja from "../../desktop/src/main/ui/locales/ja.json";

const repo = join(import.meta.dir, "..", "..", "..");
const values: Record<string, string> = { needs: "1.4.0", incoming: "1.4.0", from: "1.4.0", folder: "/home/sam/.moss", why: "EACCES: permission denied" };

export async function updatePages(dir: string, language: "en" | "ja"): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const core = join(repo, "apps", "desktop", "src", "core"), kit = join(repo, "packages", "plugin-sdk", "src", "ui");
  cpSync(join(core, "root.css"), join(dir, "root.css"));
  cpSync(join(kit, "daybreak", "daybreak.css"), join(dir, "daybreak.css"));
  cpSync(join(kit, "start", "start.css"), join(dir, "start.css"));
  const html = readFileSync(join(core, "index.html"), "utf8").replace(/<script[^>]*><\/script>/, "").replace('lang="en"', `lang="${language}"`).replace("<!-- start -->", "");
  const word = (key: string): string => {
    const text: unknown = language === "ja" ? (ja.strings as Record<string, unknown>)[key] : CORE_STRINGS_EN[key];
    if (typeof text !== "string") throw new Error(`no words for ${key}`);
    return text.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? "");
  };
  const button = `<button type="button">${word("moss.core.release.retry")}</button>`;
  // Without a shell the words stand in the window's middle; over one that shows, in the bar at the top (root.ts: `note`, `drawRelease`).
  const note = (text: string, more = "") => html.replace('<div id="moss-stage"></div>', `<div id="moss-stage"><div class="moss-core-note" role="status"><p>${text}</p>${more}</div></div>`);
  const bar = (text: string, more = "") => html.replace('<div id="moss-release" hidden></div>', `<div id="moss-release">${text}${more}</div>`);
  for (const way of ["download", "packages", "place", "room", "notes"]) writeFileSync(join(dir, `code-${way}.html`), note(word(`moss.core.release.cannot-${way}`)));
  writeFileSync(join(dir, "code-back.html"), note(word("moss.core.release.cannot-back"), `<button type="button">${word("moss.core.release.install")}</button>`));
  writeFileSync(join(dir, "code-engine-note.html"), note(word("moss.core.release.engine-down"), button));
  writeFileSync(join(dir, "code-engine-bar.html"), bar(word("moss.core.release.engine-down"), button));
  writeFileSync(join(dir, "code-down-bar.html"), bar(word("moss.core.root.down")));
  for (const [file, product, why] of [["start-code", "MOSS Code"], ["start-moss", "MOSS"], ["start-code-unverified", "MOSS Code", word("moss.core.root.unverified")]] as const) {
    const entry = join(dir, `${file}.ts`);
    writeFileSync(entry, `import { startConnection } from ${JSON.stringify(join(kit, "start", "index.ts"))};\nimport { setWindowStrings } from ${JSON.stringify(join(kit, "strings.ts"))};\nsetWindowStrings({ lang: ${JSON.stringify(language)}, strings: {} });\nconst host = document.body.appendChild(document.createElement("div"));\nstartConnection(host, ${JSON.stringify(product)}, { environment: () => "Studio", retry() {}, settings() {} }).fail(${why === undefined ? "" : JSON.stringify(why)});\n`);
    const built = await Bun.build({ entrypoints: [entry], target: "browser", format: "iife", outdir: dir, ...{ macros: false } });
    if (!built.success) throw new Error(built.logs.map(String).join("\n"));
    writeFileSync(join(dir, `${file}.html`), html.replace("</body>", `<script src="${file}.js"></script></body>`));
  }
}
