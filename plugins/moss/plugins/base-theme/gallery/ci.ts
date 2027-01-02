// The base theme gallery's `gallery` script, run by CI's gallery job (docs/moss-layout.md, "A gallery"): builds the
// page, installs Playwright's Chromium, renders every story (render.mjs) and copies the result, `out/`, to
// $MOSS_GALLERY_OUT/base-theme/. CI only: it downloads and runs a browser (render.mjs refuses to run elsewhere too).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.env.MOSS_GALLERY_OUT;
if (root === undefined || root === "") {
  console.error("gallery: set MOSS_GALLERY_OUT to the folder the galleries go in (CI's gallery job does)");
  process.exit(2);
}
if (process.env.GITHUB_ACTIONS !== "true") {
  console.error("gallery: renders in CI only (GITHUB_ACTIONS=true), since it downloads and runs Chromium");
  process.exit(2);
}

// CI shares the galleries between legs (MOSS_GALLERY_SHARD=i/n; the shell's gallery shares its own stories): this one renders in leg 1 only.
const shard = /^(\d+)\/(\d+)$/.exec(process.env.MOSS_GALLERY_SHARD ?? "1/1");
if (shard === null || Number(shard[1]) < 1 || Number(shard[1]) > Number(shard[2])) {
  console.error(`gallery: MOSS_GALLERY_SHARD must be i/n with 1 <= i <= n, got ${JSON.stringify(process.env.MOSS_GALLERY_SHARD)}`);
  process.exit(2);
}
if (shard[1] !== "1") {
  console.log(`gallery: shard ${shard[1]}/${shard[2]}: this gallery is rendered by shard 1`);
  process.exit(0);
}

const here = import.meta.dir;
function status(cmd: string[]): number {
  console.log(`$ ${cmd.join(" ")}`);
  return spawnSync(cmd[0]!, cmd.slice(1), { cwd: here, stdio: "inherit", env: { ...process.env } }).status ?? 1;
}
function run(cmd: string[]): void {
  const failed = status(cmd);
  if (failed !== 0) process.exit(failed);
}

run(["bun", "run", "build.ts"]);
run(["node", "node_modules/playwright/cli.js", "install", "--with-deps", "chromium"]);
// A story that fails still has its picture, which says why: the pictures are kept and printed first, and the leg is red at the end.
const rendered = status(["node", "render.mjs"]);
if (existsSync(join(here, "out"))) cpSync(join(here, "out"), join(root, "base-theme"), { recursive: true });

// The job's artifact can't be downloaded, so the pictures that show the pill's plume and the choice of a watched screen's sound are also
// printed into the log, in the format of the shell gallery's printer: a manifest, then per picture a BEGIN line (label, name,
// bytes, sha256), its base64 in `@@D ` lines of 3000 characters, and an END line; and DONE. render.mjs draws these in the light
// scheme only. A picture that is missing is named, not skipped.
const label = "base-theme-gallery";
const wanted = ["pill__working.png", "pill__working-stopping.png", "pill__plume-palettes.png",
  ...["sound-narrow", "sound-wide", "sound-not-open", "sound-not-open-menu", "sound-japanese"].map((s) => `screen-view__${s}.png`)];
console.log(`@@MANIFEST ${label} ${wanted.length}`);
let printed = 0;
for (const name of wanted) {
  const path = join(here, "out", "png", name);
  if (!existsSync(path)) {
    console.log(`@@MISSING ${label} ${name} (not rendered)`);
    continue;
  }
  const bytes = readFileSync(path);
  console.log(`@@BEGIN ${label} ${name} ${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}`);
  const b64 = bytes.toString("base64");
  for (let i = 0; i < b64.length; i += 3000) console.log(`@@D ${b64.slice(i, i + 3000)}`);
  console.log(`@@END ${label} ${name}`);
  printed++;
}
console.log(`@@DONE ${label} ${printed}`);
process.exit(rendered);
