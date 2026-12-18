// Where a plugin's downloads are kept (the manifest's `downloads`): `<home>/run/plugin-downloads/<plugin id>/<name>/<sha256>/`
// (a child of MOSS's own: `<home>/run/plugin-downloads/moss/@<child>/<name>/<sha256>/`),
// with the archive's files in `files/` and what was placed in `.moss-download.json` beside it. The run folder is fenced
// for every runner and every plugin process (no read, no write), so nothing a plugin runs can change what is served.
// A temp file of a fetch in flight is under `.tmp/`, and a folder being unpacked is a `.stage-*` beside its final one.
import { join } from "node:path";

/** The record written beside the files. */
export const DOWNLOAD_STAMP = ".moss-download.json";
/** The folder inside a download's own that holds its files (what `/_x/` serves). */
export const DOWNLOAD_FILES = "files";

export const downloadsRoot = (home: string): string => join(home, "run", "plugin-downloads");
/** A plugin's downloads, all of them: removed with the plugin. A child of MOSS's own (`moss/<child>`) keeps its own in
 *  `<root>/moss/@<child>/`, which no download name can be (a name starts with a letter), so it never meets one of its
 *  parent's downloads, and its parent's folder holds it (removed with it). */
export const pluginDownloadsFolder = (home: string, pluginId: string): string => {
  const [top = "", ...children] = pluginId.split("/");
  return join(downloadsRoot(home), top, ...children.map((c) => `@${c}`));
};
/** One download's versions, by hash. */
export const downloadNameFolder = (home: string, pluginId: string, name: string): string => join(pluginDownloadsFolder(home, pluginId), name);
/** One version of a download, ready once its stamp is there. */
export const downloadFolder = (home: string, pluginId: string, name: string, sha256: string): string => join(downloadNameFolder(home, pluginId, name), sha256);
/** What `/_x/<plugin id>/<name>/` serves, for the pinned hash. */
export const downloadFilesFolder = (home: string, pluginId: string, name: string, sha256: string): string => join(downloadFolder(home, pluginId, name, sha256), DOWNLOAD_FILES);
/** The temp files of fetches in flight. */
export const downloadsTmp = (home: string): string => join(downloadsRoot(home), ".tmp");

/** The URL prefix a ready download is served under on its plugin's own layer origin. */
export function downloadBase(pluginId: string, name: string): string {
  return `/_x/${encodeURIComponent(pluginId)}/${encodeURIComponent(name)}/`;
}
