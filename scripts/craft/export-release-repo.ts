// The content of github.com/waifucave/moss-craft (MOSS's builds of the Craft editors, released by their own workflow) as a
// plain folder, made from this repository so the two never differ: vendor/craft (pins, patches, the patch record, the
// release's notices config), the scripts the builds run (scripts/craft), the release workflow, and the licence files of
// every upstream it builds from, read at their pinned commits through `gh api` (text files only; nothing is built here).
//
//   bun scripts/craft/export-release-repo.ts --out <folder>
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { embeddedFaces, manifestRows, readPins, ROOT } from "./prepare";
import { fontLicences } from "./stage-web";

/** The files of this repository the release repository carries, at the same paths (so the scripts run unchanged). */
export const SAME_PATHS = [
  ".bun-version",
  "vendor/craft/pins.json",
  "vendor/craft/icons.json",
  "vendor/craft/common-icons.json",
  "vendor/craft/panel-icons.json",
  "vendor/craft/symbols.json",
  "packages/plugin-sdk/src/ui/icons/icons.json",
  "scripts/craft/ui-icons.ts",
  "scripts/craft/panel-icons.ts",
  "scripts/craft/ui-symbols.ts",
  "scripts/icon-contours.ts",
  "vendor/craft/README.md",
  "vendor/craft/release/about.toml",
  "vendor/craft/release/about.hbs",
  "scripts/craft/prepare.ts",
  "scripts/craft/quiet.ts",
  "vendor/craft/quiet/editors.json",
  "vendor/craft/quiet/moss_quiet.rs",
  "vendor/craft/quiet/moss_quiet_web.rs",
  "scripts/craft/stage-web.ts",
  "scripts/craft/stage-cli.ts",
  "scripts/craft/program-check.ts",
  "scripts/craft/names.ts",
  "scripts/craft/digests.ts",
  "scripts/craft/editor-pictures.mjs",
  "scripts/craft/panel-walk.mjs",
  "scripts/ci/apt-retry.sh",
  "scripts/ci/apt-ubuntu-sources.sh",
  "scripts/craft/panel-files.mjs",
  "scripts/craft/japanese.test.ts",
  "scripts/craft/package-release.ts",
] as const;

/** Files this repository keeps for the release repository under another name there. */
export const MOVED: Readonly<Record<string, string>> = {
  "vendor/craft/release/README.md": "README.md",
  "vendor/craft/release/release.yml": ".github/workflows/release.yml",
  "plugins/office/test/fixtures/moss-theme-dark.json": "scripts/craft/fixtures/moss-theme-dark.json",
  "plugins/office/test/fixtures/moss-theme-light.json": "scripts/craft/fixtures/moss-theme-light.json",
  LICENSE: "LICENSE",
};

/** The licence and notice files of each upstream, by the folder they go to under LICENSES/: repository, commit, paths. */
export function upstreamLicences(): { folder: string; repo: string; commit: string; paths: string[] }[] {
  const pins = readPins();
  const out: { folder: string; repo: string; commit: string; paths: string[] }[] = [];
  for (const [id, e] of Object.entries(pins.editors)) {
    out.push({ folder: id, repo: e.repo, commit: e.commit, paths: ["LICENSE-MIT", "LICENSE-APACHE", "NOTICE", "ATTRIBUTION.md", "docs/brand/LICENSE-brand.txt"] });
    if (e.libsRev !== pins.libs.rev) out.push({ folder: `craft-libs-${id}`, repo: pins.libs.repo, commit: e.libsRev, paths: ["LICENSE-MIT", "LICENSE-APACHE", "NOTICE"] });
    if (e.eguiRev && e.eguiRev !== pins.egui.rev) out.push({ folder: `egui-${id}`, repo: pins.egui.repo, commit: e.eguiRev, paths: ["LICENSE-MIT", "LICENSE-APACHE"] });
    if (e.i18n !== undefined) out.push({ folder: `craft-i18n-${id}`, repo: e.i18n.repo, commit: e.i18n.commit, paths: ["LICENSE-MIT", "LICENSE-APACHE", "ATTRIBUTION.md"] });
    if (e.assets !== undefined) {
      for (const [name, from] of Object.entries(e.assets.notices ?? {})) {
        const src = e.assets.files[from];
        if (src !== undefined) out.push({ folder: `${id}-assets`, repo: src.repo ?? e.assets.repo, commit: src.commit ?? e.assets.commit, paths: [`${src.from}=>${name}`] });
      }
    }
  }
  out.push({ folder: "craft-libs", repo: pins.libs.repo, commit: pins.libs.rev, paths: ["LICENSE-MIT", "LICENSE-APACHE", "NOTICE"] });
  out.push({ folder: "egui", repo: pins.egui.repo, commit: pins.egui.rev, paths: ["LICENSE-MIT", "LICENSE-APACHE"] });
  return out;
}

function gh(args: string[]): string {
  const r = Bun.spawnSync(["gh", ...args], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`gh ${args.join(" ")} exited ${r.exitCode}: ${r.stderr.toString().slice(0, 400)}`);
  return r.stdout.toString();
}

function main(argv: string[]): void {
  const i = argv.indexOf("--out");
  const out = i >= 0 ? argv[i + 1] : undefined;
  if (out === undefined) throw new Error("--out is required");
  if (existsSync(out)) rmSync(out, { recursive: true });
  const put = (from: string, to: string) => {
    mkdirSync(dirname(join(out, to)), { recursive: true });
    cpSync(join(ROOT, from), join(out, to), { recursive: true });
  };
  for (const p of SAME_PATHS) put(p, p);
  for (const [from, to] of Object.entries(MOVED)) put(from, to);
  for (const set of ["libs", ...Object.keys(readPins().editors)]) {
    for (const f of readdirSync(join(ROOT, "vendor", "craft", set, "patches")).sort()) put(`vendor/craft/${set}/patches/${f}`, `vendor/craft/${set}/patches/${f}`);
  }
  for (const u of upstreamLicences()) {
    for (const spec of u.paths) {
      const [path, name] = spec.includes("=>") ? (spec.split("=>") as [string, string]) : [spec, spec.split("/").at(-1)!];
      let text: Buffer;
      try {
        text = Buffer.from(JSON.parse(gh(["api", `repos/${u.repo}/contents/${path}?ref=${u.commit}`])).content as string, "base64");
      } catch (e) {
        // Not every upstream carries every optional file (LightCraft has no ATTRIBUTION.md).
        if ((path === "ATTRIBUTION.md" || path === "docs/brand/LICENSE-brand.txt") && String(e).includes("404")) {
          console.log(`[export] LICENSES/${u.folder}/${name}: ${u.repo}@${u.commit.slice(0, 10)} has no ${path}, skipped`);
          continue;
        }
        throw e;
      }
      mkdirSync(join(out, "LICENSES", u.folder), { recursive: true });
      writeFileSync(join(out, "LICENSES", u.folder, name), text);
      console.log(`[export] LICENSES/${u.folder}/${name} from ${u.repo}@${u.commit.slice(0, 10)} ${path}`);
    }
  }
  // The licence texts of the craft-fonts faces a web build embeds or ships beside it (stage-web ships the same texts
  // beside the build): every craftFonts editor's embedded faces, plus VectorCraft's fetched ones (its web-fonts.txt).
  const pins = readPins();
  if (pins.craftFonts !== undefined && Object.values(pins.editors).some((e) => e.craftFonts === true)) {
    const c = pins.craftFonts;
    const read = (path: string): Buffer => Buffer.from(JSON.parse(gh(["api", `repos/${c.repo}/contents/${path}?ref=${c.commit}`])).content as string, "base64");
    const rows = Object.keys(c.manifests).flatMap((m) => manifestRows(read(m).toString("utf8")));
    const faces = Object.entries(pins.editors).filter(([, e]) => e.craftFonts === true).flatMap(([id, e]) => {
      const own = embeddedFaces(id, rows);
      if (id !== "vectorcraft") return own;
      const listed = Buffer.from(JSON.parse(gh(["api", `repos/${e.repo}/contents/crates/text/web-fonts.txt?ref=${e.commit}`])).content as string, "base64").toString("utf8");
      const fetched = listed.split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#")).map((l) => l.split(" | ").map((x) => x.trim()))
        .map((f) => rows.find((r) => r.family === f[1] && r.style === f[2])).filter((r) => r !== undefined);
      return [...own, ...fetched];
    });
    for (const [name, path] of Object.entries(fontLicences(faces))) {
      mkdirSync(join(out, "LICENSES", "craft-fonts"), { recursive: true });
      writeFileSync(join(out, "LICENSES", "craft-fonts", name), read(path));
      console.log(`[export] LICENSES/craft-fonts/${name} from ${c.repo}@${c.commit.slice(0, 10)} ${path}`);
    }
  }
  console.log(`[export] ${out}`);
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`[export] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
