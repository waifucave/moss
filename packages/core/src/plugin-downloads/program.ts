// A program inside a plugin's own download (`download:<name>/<path>` in `host.outside`), for the engine to start as the
// person (`outside.run`, `outside.serve`). It is the file the download placed, still as it was checked:
//
// * the download is ready for the hash its manifest pins now (its SHA-256 matched before anything was unpacked);
// * the path is a plain relative path inside the download's files folder: no `..`, no empty or `.` part, no absolute
//   path, and no link anywhere on the way (each part is looked at without following it);
// * the file is one the stamp lists, of the size it lists, and its modification time is the one recorded when the
//   download was placed (`mtimes` in the stamp). A download placed before that record existed has its time recorded
//   the first time one of its programs is asked for (`.moss-checked.json` beside the stamp), and checked from then on.
//
// A mismatch refuses with a plain reason; nothing is started.
import { lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ContractError } from "../contracts/common";
import { DOWNLOAD_STAMP, downloadFilesFolder, downloadFolder } from "./paths";

export { DOWNLOAD_PROGRAM_PREFIX, parseDownloadProgram } from "@waifucave/moss-plugin-sdk";

/** The record of modification times first taken when a program was asked for, for a download placed without them. */
export const DOWNLOAD_CHECKED = ".moss-checked.json";

/** A program file of a ready download, checked: its real path, and its download's files folder. */
export interface DownloadProgram {
  path: string;
  folder: string;
}

interface Stamp { sha256?: unknown; name?: unknown; files?: unknown; mtimes?: unknown }

/** Checks `path` in the download `name` (pinned at `sha256`) of `pluginId`, in the MOSS home `home`, as the file it
 *  placed; throws a `ContractError` with the reason otherwise. */
export function checkDownloadProgram(home: string, pluginId: string, name: string, sha256: string, path: string): DownloadProgram {
  const label = `${name}/${path}`.slice(0, 200);
  if (path === "" || path.includes("\0") || path.includes("\\") || path.startsWith("/") || /^[A-Za-z]:/.test(path)) {
    throw new ContractError("invalid", `${JSON.stringify(label)} isn't a relative path in the download ${name}`);
  }
  const parts = path.split("/");
  if (parts.some((p) => p === ".." || p === "" || p === ".")) throw new ContractError("invalid", `${JSON.stringify(label)} isn't a plain path in the download ${name}`);
  const dir = downloadFolder(home, pluginId, name, sha256);
  let stamp: Stamp;
  try {
    stamp = JSON.parse(readFileSync(join(dir, DOWNLOAD_STAMP), "utf8")) as Stamp;
  } catch {
    throw new ContractError("refused", `the download ${name} isn't ready: fetch it first (downloads.fetch)`, { reason: "not_ready" });
  }
  if (stamp.sha256 !== sha256 || stamp.name !== name) throw new ContractError("refused", `the download ${name} isn't ready: fetch it first (downloads.fetch)`, { reason: "not_ready" });
  const listed = Array.isArray(stamp.files) ? (stamp.files as { path?: unknown; size?: unknown }[]).find((f) => f.path === path) : undefined;
  if (listed === undefined || typeof listed.size !== "number") throw new ContractError("not_found", `the download ${name} has no file ${path}`);
  let base: string;
  try {
    base = realpathSync(downloadFilesFolder(home, pluginId, name, sha256));
  } catch {
    throw new ContractError("refused", `the download ${name} isn't ready: fetch it first (downloads.fetch)`, { reason: "not_ready" });
  }
  // No link anywhere on the way: each part is looked at as it is.
  let at = base;
  let st: ReturnType<typeof lstatSync> | undefined;
  for (const part of parts) {
    at = join(at, part);
    try {
      st = lstatSync(at);
    } catch {
      throw new ContractError("refused", `${path} in the download ${name} isn't there any more`);
    }
    if (st.isSymbolicLink()) throw new ContractError("refused", `${path} in the download ${name} leads through a link, so it doesn't run`);
  }
  if (st === undefined || !st.isFile()) throw new ContractError("refused", `${path} in the download ${name} isn't a file`);
  if (st.size !== listed.size) throw new ContractError("refused", `${path} in the download ${name} changed since it was checked (its size is ${st.size} bytes, not ${listed.size}), so it doesn't run`, { reason: "changed" });
  const mtimes = typeof stamp.mtimes === "object" && stamp.mtimes !== null ? (stamp.mtimes as Record<string, unknown>) : undefined;
  let expected = mtimes !== undefined && typeof mtimes[path] === "number" ? (mtimes[path] as number) : undefined;
  if (expected === undefined) {
    // Placed before times were recorded: the first time it is asked for, its time now is the one checked from then on.
    const file = join(dir, DOWNLOAD_CHECKED);
    let checked: Record<string, number> = {};
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
      if (typeof parsed === "object" && parsed !== null) checked = parsed as Record<string, number>;
    } catch { /* none yet */ }
    expected = typeof checked[path] === "number" ? checked[path] : undefined;
    if (expected === undefined) {
      checked[path] = st.mtimeMs;
      expected = st.mtimeMs;
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(checked)}\n`, { mode: 0o600 });
      renameSync(tmp, file);
    }
  }
  if (st.mtimeMs !== expected) throw new ContractError("refused", `${path} in the download ${name} changed since it was checked (it was modified after it was placed), so it doesn't run`, { reason: "changed" });
  return { path: at, folder: base };
}
