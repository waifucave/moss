// The pictures of what an update that doesn't work says (MOSS_RENDER_SCENES=update-words, or update-words-ja): MOSS's own line is drawn in its window
// (test-runs.ts); here is every message of both apps' start page, on the page's own card with the apps' own words and mapping, and the two bars MOSS
// Code draws over a shell that is showing.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReleaseNotice } from "@waifucave/moss-app-release/release";
import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui/bridge";
import type { StartNotice } from "@waifucave/moss-plugin-sdk/start";
import { releaseTitle, releaseWords } from "../../desktop/src/core/release-words";
import { CORE_STRINGS_EN } from "../../desktop/src/main/ui/core-strings";
import ja from "../../desktop/src/main/ui/locales/ja.json";
import { releaseBanner, releaseCard, updateLine } from "../src/main/release";
import { windowText } from "../src/shared/window-words";
import mossJa from "../src/window/locales/ja.json";
import { startNotice } from "../src/window/start-notice";

const needs = "1.4.0", incoming = needs, command = '"/opt/MOSS/resources/daemon/moss-core" engine reset';
const NOTICES: Record<string, ReleaseNotice> = {
  checking: { kind: "updating", phase: "checking", needs }, installing: { kind: "updating", phase: "installing", needs }, offline: { kind: "offline", needs },
  none: { kind: "cannot", needs }, reset: { kind: "cannot", needs, command },
  download: { kind: "cannot", needs, way: "download" }, packages: { kind: "cannot", needs, way: "packages" }, place: { kind: "cannot", needs, way: "place" }, room: { kind: "cannot", needs, way: "room" },
  notes: { kind: "cannot", needs, way: "notes", folder: "/home/sam/.moss", why: "EACCES: permission denied" }, back: { kind: "cannot", needs, way: "back", from: needs },
  "back-command": { kind: "cannot", needs, way: "back", from: needs, command },
  "switch-failed": { kind: "cannot", needs, way: "engine", command }, "switch-stuck": { kind: "cannot", needs, way: "engine-stuck", command },
  waiting: { kind: "waiting", incoming, turns: 0, agents: 0 }, working: { kind: "waiting", incoming, turns: 2, agents: 1 }, switching: { kind: "switching", incoming }, engine: { kind: "engine-down", incoming },
};

const repo = join(import.meta.dir, "..", "..", "..");
const values: Record<string, string> = { needs: "1.4.0", incoming: "1.4.0", from: "1.4.0", folder: "/home/sam/.moss", why: "EACCES: permission denied" };

export async function updatePages(dir: string, language: "en" | "ja"): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const core = join(repo, "apps", "desktop", "src", "core"), kit = join(repo, "packages", "plugin-sdk", "src", "ui");
  cpSync(join(core, "root.css"), join(dir, "root.css"));
  cpSync(join(kit, "daybreak", "daybreak.css"), join(dir, "daybreak.css"));
  cpSync(join(kit, "start", "start.css"), join(dir, "start.css"));
  const html = readFileSync(join(core, "index.html"), "utf8").replace(/<script[^>]*><\/script>/, "").replace('lang="en"', `lang="${language}"`).replace("<!-- start -->", "");
  const t = (key: string, params: Record<string, string | number> = {}): string => {
    const id = `moss.core.${key}`, text: unknown = language === "ja" ? (ja.strings as Record<string, unknown>)[id] : CORE_STRINGS_EN[id];
    if (typeof text !== "string") throw new Error(`no words for ${id}`);
    return text.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ""));
  };
  setWindowStrings({ lang: language, strings: language === "ja" ? mossJa.strings : {} });
  const bar = (text: string, more = "") => html.replace('<div id="moss-release" hidden></div>', `<div id="moss-release">${text}${more}</div>`);
  const down = releaseWords(NOTICES.engine!, t);
  writeFileSync(join(dir, "code-engine-bar.html"), bar(down.text, `<button type="button">${down.action!.label}</button>`));
  writeFileSync(join(dir, "code-down-bar.html"), bar(t("root.down")));

  // `say`: a notice; `fail`: an engine that isn't there, with its reason (none: the page's own).
  type Page = { product: "MOSS" | "MOSS Code"; say?: Omit<StartNotice, "action"> & { action?: { label: string } }; fail?: { reason?: string } };
  const pages: Record<string, Page> = {
    "start-code": { product: "MOSS Code", fail: {} }, "start-code-unverified": { product: "MOSS Code", fail: { reason: t("root.unverified") } },
    "start-code-empty": { product: "MOSS Code", say: { title: t("root.empty-title"), line: t("root.empty"), action: { label: t("root.restart-safe") } } },
    "start-code-empty-safe": { product: "MOSS Code", say: { title: t("root.empty-title"), line: t("root.empty-safe") } },
    "start-code-failed": { product: "MOSS Code", say: { title: t("root.failed-title"), line: t("root.failed", { error: "the layer's address is spent" }) } },
    "start-code-stopped": { product: "MOSS Code", say: { title: t("root.stopped-title"), line: t("root.stopped"), action: { label: t("root.reload") } } },
    "start-moss": { product: "MOSS", fail: {} }, "start-moss-unproven": { product: "MOSS", fail: { reason: windowText("moss.bots.connection.why.unverified") } }, "start-moss-no-token": { product: "MOSS", fail: { reason: windowText("moss.bots.connection.why.starting") } },
  };
  for (const [name, n] of Object.entries(NOTICES)) {
    const { text, action } = releaseWords(n, t);
    pages[`start-code-${name}`] = { product: "MOSS Code", say: { title: releaseTitle(n, t), line: text, wait: n.kind === "waiting", ...(action !== undefined ? { action } : {}) } };
    const said = releaseBanner(n), update = updateLine(n, { kind: "none" }, undefined, undefined);
    const say = startNotice({ connection: { ...said, ...releaseCard(n) }, ...(update !== undefined ? { update } : {}) }, () => {});
    pages[`start-moss-${name}`] = say !== undefined ? { product: "MOSS", say } : { product: "MOSS", fail: { reason: said.reason } };
  }
  const entry = join(dir, "start.ts");
  writeFileSync(entry, `import { startConnection } from ${JSON.stringify(join(kit, "start", "index.ts"))};
import { setWindowStrings } from ${JSON.stringify(join(kit, "strings.ts"))};
setWindowStrings({ lang: ${JSON.stringify(language)}, strings: {} });
const page = JSON.parse(document.getElementById("say").textContent);
const start = startConnection(document.body.appendChild(document.createElement("div")), page.product, { environment: () => "Studio", retry() {}, settings() {} });
if (page.say) start.say({ ...page.say, ...(page.say.action ? { action: { label: page.say.action.label, run() {} } } : {}) });
else start.fail(page.fail.reason);
`);
  const built = await Bun.build({ entrypoints: [entry], target: "browser", format: "iife", outdir: dir, ...{ macros: false } });
  if (!built.success) throw new Error(built.logs.map(String).join("\n"));
  for (const [name, page] of Object.entries(pages)) writeFileSync(join(dir, `${name}.html`), html.replace("</body>", () => `<script type="application/json" id="say">${JSON.stringify(page).replaceAll("<", "\\u003c")}</script><script src="start.js"></script></body>`));
}
