import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { downloadPinned } from "./plugin-staging";

// Keep the release archive intact. The engine verifies it again before the usual
// download unpack, stamp and executable checks. Only Code includes this directory.
export async function stagePreview(root: string, daemon: string, target: string, get?: typeof fetch) {
  if (target !== "darwin-arm64") return;
  const { downloads: { baguette } } = JSON.parse(readFileSync(join(root, "plugins/preview/moss.json"), "utf8"));
  if (baguette.platform !== target || baguette.unpack !== "tar.gz") throw new Error("Unexpected preview archive target or format");
  const bytes = await downloadPinned(baguette, get);
  if (bytes.length !== baguette.size) throw new Error("The preview archive does not match the manifest size");
  const dir = join(daemon, "preview");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, baguette.sha256 + ".tar.gz"), bytes);
  for (const name of ["LICENSE", "LICENSE.idb", "THIRD-PARTY.md"]) copyFileSync(join(root, "scripts/release/preview", name), join(dir, name));
  console.log("release/build: MOSS Code preview archive " + bytes.length + " bytes");
}
