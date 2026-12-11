// What this computer runs and how: the server entry for its system, the arguments the engine's `outside.serve` is given,
// the session's folder as the editor wants it, and the address the panel frames. Pure: nothing here starts anything.
import { posix, win32 } from "node:path";

/** MOSS's platform ids, as `downloads[].platform` names them. MOSS ships nothing for macOS on Intel, so the editor has no
 *  entry for it (a platform id for it doesn't exist in the manifest's schema). */
export type MossPlatform = "darwin-arm64" | "linux-x64" | "linux-arm64" | "windows-x64";

export interface ServerEntry {
  platform: MossPlatform;
  /** The server's name in the manifest's `host.outside.servers`, and the download it runs from. */
  name: string;
  /** The program, as the manifest names it: a file of the download. */
  program: string;
  /** The bundled Node's file name in the archive's top folder. */
  node: string;
}

const entry = (platform: MossPlatform, node: string): ServerEntry => ({ platform, name: `editor-${platform}`, program: `download:editor-${platform}/${node}`, node });

/** One entry for each system the editor is built for. */
export const SERVER_ENTRIES: readonly ServerEntry[] = [
  entry("darwin-arm64", "node"),
  entry("linux-x64", "node"),
  entry("linux-arm64", "node"),
  entry("windows-x64", "node.exe"),
];

/** This computer's entry: from Node's `process.platform` and `process.arch`, or undefined where the editor has none. */
export function serverEntryFor(platform: string, arch: string): ServerEntry | undefined {
  const id = `${platform === "win32" ? "windows" : platform}-${arch}`;
  return SERVER_ENTRIES.find((e) => e.platform === id);
}

/** The arguments of the editor's server, as `outside.serve` takes them (the engine fills `${…}`): listening on the host the
 *  engine names, the port it picked, the token in the file it wrote, nothing sent to a telemetry service, and its own data
 *  in the plugin's data folder. */
export function serveArgs(dataFolder: string, join: (...parts: string[]) => string = posix.join): string[] {
  return [
    "${downloadDir}/out/server-main.js",
    "--host", "${host}",
    "--port", "${port}",
    "--connection-token-file", "${tokenFile}",
    "--accept-server-license-terms",
    "--telemetry-level", "off",
    "--server-data-dir", join(dataFolder, "server"),
  ];
}

/** The environment the server is given beyond the user's: the framed workbench sets its token cookie so a frame of another
 *  site receives it (patch 0006 of the editor reads this variable and nothing else). */
export const SERVE_ENV: Readonly<Record<string, string>> = { MOSS_EDITOR_FRAMED: "1" };

/** A session's folder as the tree names it (`home/<computer>/<path>`), as a path on this computer's disk under `userHome`;
 *  undefined for a folder the tree puts elsewhere or none. Each system's own separators. */
export function nativeFolder(root: string | undefined, computer: string, userHome: string, system: string): string | undefined {
  if (root === undefined || userHome === "") return undefined;
  const parts = root.split("/").filter((p) => p !== "");
  if (parts[0] !== "home" || parts[1] === undefined || parts[1].toLowerCase() !== computer.toLowerCase()) return undefined;
  const rest = parts.slice(2);
  if (rest.some((p) => p === ".." || p === ".")) return undefined;
  return system === "win32" ? win32.join(userHome, ...rest) : posix.join(userHome, ...rest);
}

/** The folder as the editor's `?folder=` wants it: a path in the server's own filesystem, `/c:/Users/me/proj` for a drive. */
export function folderParam(folder: string): string {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(folder);
  if (m !== null) return `/${m[1]!.toLowerCase()}:/${m[2]!.replace(/\\/g, "/")}`;
  if (/^[A-Za-z]:$/.test(folder)) return `/${folder.toLowerCase()}/`;
  return folder.replace(/\\/g, "/");
}

/** The page the panel frames: the server's address (`http://127.0.0.1:<port>/`), the connection token (`tkn`) and the
 *  folder to open, each encoded. */
export function panelUrl(server: string, token: string, folder?: string): string {
  const base = server.endsWith("/") ? server : `${server}/`;
  const q = [`tkn=${encodeURIComponent(token)}`];
  if (folder !== undefined) q.push(`folder=${encodeURIComponent(folderParam(folder))}`);
  return `${base}?${q.join("&")}`;
}
