// An inert built-in theme beside the tab-title extension. The server is still the pinned
// archive. Add the definitions before the normal plugin signing and measurement step.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import controlIds from "./editor-control-ids.json" with { type: "json" };
import { editorFont, FIRST, type Icon } from "./icon-font";

// File associations never select a foreign product glyph or a language extension's artwork.
// The foreground follows the workbench, including selection, dimmed items and high contrast.
const extensions = {
  "file-text": "mdx txt text mdtext log rtf doc docx odt pages",
  markdown: "md markdown mdown",
  sheet: "csv tsv xls xlsx ods numbers",
  slides: "ppt pptx odp key",
  pdf: "pdf",
  json: "json jsonc jsonl ndjson",
  "file-markup": "html htm xhtml xml vue svelte astro xib storyboard plist",
  "file-style": "css scss sass less styl stylus",
  "file-code": "js cjs mjs jsx ts mts cts tsx swift kt kts m mm h hpp c cc cpp cs py pyw java rb rs go lua php scala dart zig r jl ex exs fs fsx clj elm",
  "file-script": "sh zsh bash nu ps1 cmd bat fish",
  "file-config": "ini env toml yaml yml properties conf config cfg lock xcconfig",
  "file-font": "ttf otf woff woff2",
  "file-image": "jpg jpeg png bmp webp avif heic heif gif tiff tif exr ico icns",
  "file-video": "mp4 mov mkv webm m4v avi gifv mpeg",
  "file-audio": "aac aiff wav ogg mp3 mp4a m4a flac opus mid midi",
  "file-model": "glb gltf fbx dae obj ply stl usd usdz usda usdc vrm blend",
  vector: "svg svgz eps ai vectorcraft",
  design: "fig figcraft acme",
  composition: "effectcraft aep",
  slate: "filmcraft",
  database: "sql db sqlite sqlite3",
  zip: "zip tar rar gz bz2 zst tgz xz 7z jar aar",
  "file-diff": "patch diff",
  binary: "bin dat wasm so dll dylib o a",
  "file-test": "test.ts test.tsx test.js test.jsx spec.ts spec.tsx spec.js spec.jsx",
  notebook: "ipynb",
} as const satisfies Partial<Record<Icon, string>>;

const files = {
  "license": "file-license", "license.md": "file-license", "license.txt": "file-license", "notice": "file-license",
  "readme": "book", "readme.md": "book", "changelog.md": "history", ".gitignore": "branch",
  "package.json": "cube", "dockerfile": "cube", "makefile": "wrench", "cargo.toml": "cube",
} as const satisfies Record<string, Icon>;

const font = { id: "moss-controls", src: [{ path: "./controls.woff", format: "woff" }], style: "normal", weight: "normal" };
const packageInfo = {
  name: "moss-icons", displayName: "MOSS Icons", publisher: "moss", version: "1.0.0",
  engines: { vscode: "^1.100.0" },
  contributes: {
    productIconThemes: [{ id: "moss-controls", label: "MOSS", path: "./moss-product-icon-theme.json" }],
    iconThemes: [{ id: "moss-files", label: "MOSS", path: "./moss-icon-theme.json" }],
  },
} as const;

export function editorThemes() {
  const productIds: Record<string, Icon> = {};
  const controls: Partial<Record<Icon, readonly string[]>> = controlIds;
  // Code - OSS 1.150.0. Map the control IDs, including compact controls. Keep the
  // workbench's spacer and the provider identities. No code points come from it.
  for (const [name, ids] of Object.entries(controls)) {
    for (const id of ids) {
      if (Object.hasOwn(productIds, id)) throw new Error("Repeated editor control " + id);
      productIds[id] = name as Icon;
    }
  }
  const fileExtensions = Object.fromEntries(Object.entries(extensions).flatMap(([name, list]) =>
    list.split(" ").map(ext => [ext, name as Icon] as const)));
  const fileIds = new Set<Icon>(["file", "folder", "folder-open", ...Object.values(fileExtensions), ...Object.values(files)]);
  const names = [...new Set([...Object.values(productIds), ...fileIds])].sort();
  const definition = (name: Icon) => ({ fontCharacter: String.fromCodePoint(FIRST + names.indexOf(name)), fontId: font.id });
  const product = {
    fonts: [font],
    iconDefinitions: Object.fromEntries(Object.entries(productIds).map(([id, name]) => [id, definition(name)])),
  };
  const tree = {
    fonts: [{ ...font, size: "115%" }],
    iconDefinitions: Object.fromEntries([...fileIds].map(name => [name, definition(name)])),
    file: "file", folder: "folder", folderExpanded: "folder-open", fileExtensions, fileNames: files, showLanguageModeIcons: false,
  };
  return { product, tree, names, packageInfo };
}

export function stageEditorIcons(server: string) {
  const dir = join(server, "extensions", "moss-icons");
  const { names, product, tree } = editorThemes();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "controls.woff"), editorFont(names));
  writeFileSync(join(dir, "moss-product-icon-theme.json"), JSON.stringify(product));
  writeFileSync(join(dir, "moss-icon-theme.json"), JSON.stringify(tree));
  writeFileSync(join(dir, "package.json"), JSON.stringify(packageInfo));
}
