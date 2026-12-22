// The web build of an editor a person has today, for the "before" pictures: the release file the plugin pins, checked
// against that pin and unpacked. Runs on the picture runner only.
//
//   bun scripts/craft/published-build.ts <editor> <folder>
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ROOT } from "./prepare";

export interface Published { url: string; sha256: string; root: string }

const read = (path: string) => JSON.parse(readFileSync(join(ROOT, "plugins", path), "utf8"));

/** The file the plugins pin for `editor`'s panel: a build that ships in the installer, or one downloaded on first use. */
export function publishedBuild(editor: string): Published {
  for (const plugin of ["office", "creative"]) {
    const entry = read(`${plugin}/moss.build.json`).fetch.all.find((e: { into: string }) => e.into === `editors/${editor}-web`);
    if (entry) return { url: entry.url, sha256: entry.sha256, root: "" };
  }
  for (const plugin of ["office", "media"]) {
    const entry = read(`${plugin}/moss.json`).downloads?.[editor];
    if (entry) return { url: entry.url, sha256: entry.sha256, root: entry.root ?? "" };
  }
  throw new Error(`No plugin pins a web build of ${editor}`);
}

if (import.meta.main) {
  const [editor, folder] = process.argv.slice(2);
  if (!editor || !folder || process.env.GITHUB_ACTIONS !== "true") throw new Error("Expected an editor and a folder on the picture runner");
  const pin = publishedBuild(editor);
  const r = await fetch(pin.url);
  if (!r.ok) throw new Error(`${pin.url}: HTTP ${r.status}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  const got = createHash("sha256").update(bytes).digest("hex");
  if (got !== pin.sha256) throw new Error(`${pin.url}: SHA-256 ${got}, pinned ${pin.sha256}`);
  mkdirSync(folder, { recursive: true });
  const zip = resolve(folder, "..", `${editor}-published.zip`);
  writeFileSync(zip, bytes);
  const unzip = Bun.spawnSync(["unzip", "-q", zip, "-d", folder]);
  if (unzip.exitCode !== 0) throw new Error(`unzip: ${unzip.stderr.toString().slice(0, 500)}`);
  console.log(`[published] ${editor} ${pin.url} (${bytes.length} bytes, SHA-256 checked)`);
  if (process.env.GITHUB_ENV) writeFileSync(process.env.GITHUB_ENV, `PUBLISHED_DIST=${resolve(folder, pin.root)}\n`, { flag: "a" });
}
