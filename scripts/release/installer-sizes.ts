// How large the release's files are, and what fills them.
//
// GitHub refuses a release file of 2 GiB or more, and a Windows installer (NSIS) can't be larger either. Every build measures the
// files it made against that (`sizeProblems`: build.ts for macOS and Windows, check-artifacts.ts for Linux and for the release
// workflow) and fails from 1.9 GiB, so a build says so long before a release day does.
//
// `--pieces` lists the twenty largest pieces of an unpacked app, by the size they add to the installer, with what each is for:
//
//   bun scripts/release/installer-sizes.ts --pieces <unpacked app> [<the other app>]
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** The size GitHub refuses a release file from. */
export const HARD_LIMIT = 2 * 1024 ** 3;
/** The size a build fails from. */
export const RED_FROM = Math.floor(1.9 * 1024 ** 3);

const gib = (n: number): string => `${(n / 1024 ** 3).toFixed(2)} GiB`;
const mb = (n: number): string => `${(n / 1_000_000).toFixed(1)} MB`;

/** The files that are too large to release, each with how much too large. */
export function sizeProblems(files: readonly { name: string; size: number }[]): string[] {
  return files.filter((f) => f.size >= RED_FROM)
    .map((f) => `${f.name} is ${gib(f.size)} (${f.size} bytes): a release file must stay under ${gib(RED_FROM)}, as GitHub refuses one from ${gib(HARD_LIMIT)}`);
}

/** The regular files of a build's folder with their sizes, the largest first. */
export function filesIn(dir: string): { name: string; size: number }[] {
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => ({ name: e.name, size: statSync(join(dir, e.name)).size })).sort((a, b) => b.size - a.size);
}

/** One line per large file: its size and the room left. */
export const sizeLines = (files: readonly { name: string; size: number }[]): string[] =>
  files.filter((f) => f.size >= 100_000_000).map((f) => `${f.name}: ${mb(f.size)}, ${mb(RED_FROM - f.size)} under the ${gib(RED_FROM)} line`);

/** A file of an unpacked app: its path in it, its size, about what it adds to an installer, and its content's hash. */
export interface AppFile { path: string; size: number; packed: number; sha256: string }

/** Every file of an unpacked app, links left out. The packed size is zstd's at its default level, file by file: near what an installer
 *  makes of it, not the same. */
export function appFiles(dir: string, rel = ""): AppFile[] {
  return readdirSync(join(dir, rel)).sort().flatMap((name): AppFile[] => {
    const path = rel === "" ? name : `${rel}/${name}`;
    const st = lstatSync(join(dir, path));
    if (st.isSymbolicLink()) return [];
    if (st.isDirectory()) return appFiles(dir, path);
    const bytes = readFileSync(join(dir, path));
    return [{ path, size: st.size, packed: st.size === 0 ? 0 : Bun.zstdCompressSync(bytes).length, sha256: createHash("sha256").update(bytes).digest("hex") }];
  });
}

/** The folders whose children are pieces of their own (`*` is any one name); everything outside `resources/` is Electron. */
const OPENED = ["resources", "resources/daemon", "resources/local-model", "resources/plugins", "resources/plugins/*", "resources/plugins/*/editors", "resources/plugins/moss/bin", "resources/plugins/moss/plugins", "resources/plugins/moss/plugins/*"]
  .map((p) => new RegExp(`^${p.replaceAll("*", "[^/]+")}$`));

/** What a piece is for, by the first pattern that fits its path. */
const PURPOSE: readonly [RegExp, string][] = [
  [/^electron$/, "Electron: the app's window and the browser engine that draws it"],
  [/^resources\/daemon\/moss-core/, "MOSS's engine, with the Bun it runs on"],
  [/^resources\/daemon\/moss-plugin-bun/, "the Bun that runs plugins and their host halves"],
  [/^resources\/daemon\/moss-screen|MOSS Screen/, "computer use and the remote screen"],
  [/^resources\/daemon\/moss-link/, "the link between a person's devices"],
  [/^resources\/daemon\/moss-mount/, "live folders"],
  [/^resources\/local-model/, "the local model: its engine, its weights"],
  [/editors\/wordcraft-web/, "the Documents panel"], [/editors\/gridcraft-web/, "the Sheets panel"], [/editors\/deckcraft-web/, "the Slides panel"],
  [/editors\/gridcraft-cli/, "Sheets for bots, without the panel"], [/editors\/wordcraft-cli/, "Documents for bots, without the panel"], [/editors\/deckcraft-cli/, "Slides for bots, without the panel"], [/editors\/photocraft-cli/, "Photo for bots, without the panel"],
  [/editors\/vectorcraft-web/, "the Vector panel"], [/editors\/pdfcraft-web/, "the PDF panel"], [/editors\/figcraft-web/, "the Design panel"], [/editors\/lightcraft-web/, "the Photo library panel"],
  [/editors\/filmcraft-web/, "the Video panel"], [/editors\/effectcraft-web/, "the Motion panel"],
  [/^resources\/plugins\/mochi-maker/, "the Mochi Maker panel"],
  [/^resources\/plugins\/vscode\/server/, "MOSS Editor: the code editor's server, with the Node it runs on"],
  [/moss\/bin\/deno/, "runs the video site scripts yt-dlp needs"], [/moss\/bin\/yt-dlp/, "reads videos from the web"], [/moss\/bin\/ffmpeg/, "converts video and sound"],
  [/^resources\/preview/, "the device preview's helper for Apple's simulators"], [/^resources\/plugins\/preview/, "the device preview panel"], [/^resources\/plugins\/scene/, "the 3D panels"], [/^resources\/plugins\/alpha/, "Alpha, the first bot"],
  [/^resources\/plugins\/moss\/plugins\/opensky-browser/, "computer use: the browsers and Linux's apps"],
  [/^resources\/(app|app\.asar)/, "the app's own code"], [/^resources\/host/, "the other app's shell, for the engine's host"],
];

/** The piece a file belongs to, by its path in the unpacked app (macOS's `Contents/Resources/` is `resources/`). */
export function pieceOf(path: string): string {
  const p = path.replace(/^Contents\/Resources\//, "resources/");
  if (!p.startsWith("resources/")) return "electron";
  const parts = p.split("/");
  for (let n = 1; n < parts.length; n++) {
    const folder = parts.slice(0, n).join("/");
    if (!OPENED.some((re) => re.test(folder))) return folder;
  }
  // A plugin's own loose files count together.
  const plugin = /^(resources\/plugins\/(?:moss\/plugins\/)?[^/]+)\/[^/]+$/.exec(p)?.[1];
  return plugin ?? p;
}

export interface Piece { piece: string; size: number; packed: number; files: number; purpose: string }

/** The app's pieces, the ones that add most to an installer first. */
export function piecesOf(files: readonly AppFile[]): Piece[] {
  const by = new Map<string, Piece>();
  for (const f of files) {
    const piece = pieceOf(f.path);
    const p = by.get(piece) ?? { piece, size: 0, packed: 0, files: 0, purpose: PURPOSE.find(([re]) => re.test(piece))?.[1] ?? "" };
    by.set(piece, { ...p, size: p.size + f.size, packed: p.packed + f.packed, files: p.files + 1 });
  }
  return [...by.values()].sort((a, b) => b.packed - a.packed);
}

/** The files whose content the app holds more than once, by what the extra copies add. */
export function repeated(files: readonly AppFile[]): { paths: string[]; extra: number }[] {
  const by = Map.groupBy(files.filter((f) => f.size > 0), (f) => f.sha256);
  return [...by.values()].filter((g) => g.length > 1).map((g) => ({ paths: g.map((f) => f.path), extra: g[0]!.packed * (g.length - 1) })).sort((a, b) => b.extra - a.extra);
}

const sum = (files: readonly AppFile[], of: "size" | "packed"): number => files.reduce((n, f) => n + f[of], 0);

export function piecesReport(name: string, files: readonly AppFile[], top = 20): string[] {
  const twice = repeated(files);
  return [
    `${name}: ${mb(sum(files, "packed"))} packed (about), ${mb(sum(files, "size"))} on disk, ${files.length} files`,
    ...piecesOf(files).slice(0, top).map((p, i) => `${String(i + 1).padStart(2)}. ${p.piece}: ${mb(p.packed)} packed, ${mb(p.size)} on disk, ${p.files} files${p.purpose === "" ? "" : ` (${p.purpose})`}`),
    `held more than once: ${mb(twice.reduce((n, t) => n + t.extra, 0))} packed${twice.slice(0, 5).map((t) => `; ${mb(t.extra)}: ${t.paths.slice(0, 3).join(" = ")}`).join("")}`,
  ];
}

if (import.meta.main) {
  const at = process.argv.indexOf("--pieces");
  const dirs = at < 0 ? [] : process.argv.slice(at + 1);
  if (dirs.length < 1 || dirs.length > 2) {
    console.error("usage: installer-sizes --pieces <unpacked app> [<the other app>]");
    process.exit(2);
  }
  const apps = dirs.map((d) => ({ name: d, files: appFiles(d) }));
  for (const a of apps) for (const line of piecesReport(a.name, a.files)) console.log(`pieces: ${line}`);
  if (apps.length === 2) {
    const other = new Set(apps[1]!.files.map((f) => f.sha256));
    const same = apps[0]!.files.filter((f) => other.has(f.sha256));
    console.log(`pieces: the same in both apps: ${mb(sum(same, "packed"))} packed, ${mb(sum(same, "size"))} on disk, ${same.length} files`);
  }
}
