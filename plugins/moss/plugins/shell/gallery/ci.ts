// The shell's `gallery` script, run by CI's gallery job (docs/moss-layout.md, "A gallery"): builds the gallery,
// installs Playwright's Chromium and renders every story to PNG, light and dark, under $MOSS_GALLERY_OUT/shell/ (MOSS_GALLERY_SHARD=i/n shoots one share of the (theme, story) pairs: shard.mjs)
// (`site/`, the page, and `png/<theme>/<part>--<state>.png`). CI only: it downloads and runs a browser.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { reasonOf } from "./reason.mjs";
import { parseShard } from "./shard.mjs";

const root = process.env.MOSS_GALLERY_OUT;
if (root === undefined || root === "") {
  console.error("gallery: set MOSS_GALLERY_OUT to the folder the galleries go in (CI's gallery job does)");
  process.exit(2);
}
if (process.env.GITHUB_ACTIONS !== "true") {
  console.error("gallery: renders in CI only (GITHUB_ACTIONS=true), since it downloads and runs Chromium");
  process.exit(2);
}

const pkg = join(import.meta.dir, "..");
const out = join(root, "shell");
function run(cmd: string[]): void {
  console.log(`$ ${cmd.join(" ")}`);
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd: pkg, stdio: "inherit", env: { ...process.env } });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

run(["bun", "gallery/build.ts", join(out, "site")]);
run(["node", "node_modules/playwright/cli.js", "install", "--with-deps", "chromium"]);
// Encode only the gallery's synthetic conversations, on the hosted runner.
run(["bash", "../../../../scripts/ci/apt-retry.sh", "install", "-y", "-qq", "--no-install-recommends", "ffmpeg"]);
// Keep the runner's evidence even if one of the checked stories fails. The
// original exit status still fails the gallery after the pictures are printed.
const shot = Bun.spawn(["node", "gallery/shoot.mjs", join(out, "site"), join(out, "png")], { cwd: pkg, stdout: "inherit", stderr: "pipe", env: { ...process.env } });
// Its errors go through as they come, and are kept: the reason is said once more after the pictures.
let errors = "";
const heard = shot.stderr.getReader(), words = new TextDecoder();
for (let part = await heard.read(); !part.done; part = await heard.read()) { process.stderr.write(part.value); errors += words.decode(part.value, { stream: true }); }
await shot.exited;
process.exitCode = shot.exitCode ?? 1;

// The job's artifact can't be downloaded, so the screens the owner looks at (the main computer can't be reached; a send the engine refused; a choice it refused) are also
// printed into the log, in the format of pictures-code.yml's PRINT_PICTURES: a manifest, then per picture a BEGIN line
// (label, name, bytes, sha256), its base64 in `@@D ` lines of 3000 characters, and an END line; and DONE.
const label = "shell-gallery";
const shown = [...["settings", "main-unreachable", "send-refused", "choice-refused", "agent-ends"].map((screen) => `${screen}-1440`), "own-panels-900", "own-panels-other-900", "own-panels-1024", "own-panels-1440", "own-panels-menu-1440", "own-panels-corner-office-1024", "own-panels-corner-creative-1024"].flatMap((screen) => ["light", "dark"].map((theme) => ({ name: `${theme}_screen--${screen}.png`, path: join(out, "png", theme, `screen--${screen}.png`) }))).filter((f) => existsSync(f.path));
// The strip of open sessions in the top bar (screens, not stories of a part): one tab, five, many, the status line and the start page's tab, at two widths.
shown.push(...["tabs-one", "tabs-five", "tabs-many", "tabs-many-rest", "tabs-many-middle", "tabs-many-end", "tabs-canvas", "session-window", "session-window-main"].flatMap((screen) => ["1440", "900"].flatMap((width) => ["light", "dark"].map((theme) => ({ name: `${theme}_screen--${screen}-${width}.png`, path: join(out, "png", theme, `screen--${screen}-${width}.png`) })))).filter((f) => existsSync(f.path)));
// Three of Settings' pages (stories, not whole-window screens): Tools, Levels and Appearance (the theme plugin row); and the cards over it: a device
// added, another main environment, a plugin removed, the longest question in the narrowest window, and a device that is off removed;
// beside them a conversation's card with labelled rows.
shown.push(...["settings--tools", "settings--levels", "settings--appearance", "settings--pairing-card-short", "settings--card-main", "settings--card-plugin", "settings--card-long", "settings--pairing-card-long", "conversation--approval-rows", "screen--settings-device-away-1440"].flatMap((story) => ["light", "dark"].map((theme) => ({ name: `${theme}_${story}.png`, path: join(out, "png", theme, `${story}.png`) }))).filter((f) => existsSync(f.path)));
// A connector's tools in their two groups (stories): on its page among the plugins and in Settings, on the Tools tab, narrow, with nothing set, and not connected yet.
shown.push(...["settings--connector", "settings--connector-narrow", "settings--connector-tools", "plugin-index--detail-connector", "plugin-index--detail-connector-start", "plugin-index--detail-connector-unmarked", "plugin-index--detail-connector-narrow", "plugin-index--detail-connector-waiting"].flatMap((story) => ["light", "dark"].map((theme) => ({ name: `${theme}_${story}.png`, path: join(out, "png", theme, `${story}.png`) }))).filter((f) => existsSync(f.path)));
// OpenSky's logo where the apps have it (stories): its page, its rows in Settings, the cards that offer its extension, a session's connectors and the message box's plugins.
shown.push(...["plugin-index--detail-opensky", "settings--opensky", "panel--session", "composer--plugins-menu", "screen--chrome-connect-1024", "screen--chrome-add-1024"].flatMap((story) => ["light", "dark"].map((theme) => ({ name: `${theme}_${story}.png`, path: join(out, "png", theme, `${story}.png`) }))).filter((f) => existsSync(f.path)));
// The conversation's delivery marks (a story): Queued, Not delivered, Not run.
shown.push(...["light", "dark"].map((theme) => ({ name: `${theme}_conversation--delivery.png`, path: join(out, "png", theme, "conversation--delivery.png") })).filter((f) => existsSync(f.path)));
// A reply with a link (a story): the text colour and an underline.
shown.push(...["light", "dark"].map((theme) => ({ name: `${theme}_conversation--basic.png`, path: join(out, "png", theme, "conversation--basic.png") })).filter((f) => existsSync(f.path)));
// A reply's interface at its widest (a story): an eight-column table over a line chart, in MOSS Code's reading column.
shown.push(...["light", "dark"].map((theme) => ({ name: `${theme}_conversation--visual-answer-wide.png`, path: join(out, "png", theme, "conversation--visual-answer-wide.png") })).filter((f) => existsSync(f.path)));
// The overview's sections (screens): the grip under the pointer, and an order of the person's; and commands without and with their short labels.
shown.push(...["sections-grip", "sections-own", "labels-plain", "labels-made"].flatMap((state) => ["light", "dark"].map((theme) => ({ name: `${theme}_screen--${state}-1512.png`, path: join(out, "png", theme, `screen--${state}-1512.png`) }))).filter((f) => existsSync(f.path)));
// A plugin's choice setting on the Plugins page's detail (a story with many options, one current), under the name the owner's pictures use;
// a picture that was not rendered is said, never dropped.
for (const theme of ["light", "dark"]) {
  const f = { name: `${theme}_07-choice-plugin-setting.png`, path: join(out, "png", theme, "plugin-index--detail-choice.png") };
  if (existsSync(f.path)) shown.push(f);
  else if (parseShard(process.env.MOSS_GALLERY_SHARD).count > 1) console.log(`not in this shard: 07-choice-plugin-setting (${theme}) is shot by the shard that owns plugin-index/detail-choice`);
  else console.log(`MISSING 07-choice-plugin-setting (${theme}): the gallery did not render plugin-index/detail-choice (${f.path})`);
}
for (const theme of ["light", "dark"]) {
  const folder = join(out, "png", theme);
  if (!existsSync(folder)) continue;
  // shoot.mjs prints the icon proofs at capture time.
  for (const name of readdirSync(folder).filter(n => (n.startsWith("daybreak--") || n.startsWith("conversation--reply-")) && n.endsWith(".png"))) {
    shown.push({ name: theme + "_" + name, path: join(folder, name) });
  }
}
console.log(`@@MANIFEST ${label} ${shown.length}`);
for (const f of shown) {
  const bytes = readFileSync(f.path);
  console.log(`@@BEGIN ${label} ${f.name} ${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}`);
  const b64 = bytes.toString("base64");
  for (let i = 0; i < b64.length; i += 3000) console.log(`@@D ${b64.slice(i, i + 3000)}`);
  console.log(`@@END ${label} ${f.name}`);
}
console.log(`@@DONE ${label} ${shown.length}`);
// The last lines: the reason of a red gallery, and the same as the run's own note.
if (process.exitCode !== 0) {
  const reason = reasonOf(errors);
  console.log(`::error title=gallery ${process.env.MOSS_GALLERY_SHARD ?? ""}::${reason}`);
  console.log(`the gallery is red (exit ${shot.exitCode ?? shot.signalCode}): ${reason}`);
}
