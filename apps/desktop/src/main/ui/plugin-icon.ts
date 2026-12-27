// A plugin's own icon for the Plugins page's lists, for a plugin `plugin.ui` doesn't show (off, found and waiting for
// its OK, or with no UI): `/_icon/<id>`, asked by a frame main bound to the moss tree's layer and no other. A found
// plugin's files are untrusted content shown before its OK, so this route serves only what an <img> decodes as a small
// still picture: the manifest's `icon`, a relative path inside the plugin's folder (links resolved, still inside), read
// once through one descriptor (no link followed at the end, never blocking: a FIFO is refused, not waited on), a
// regular file of 1 byte to ICON_MAX_BYTES, a PNG, JPEG or WebP by its own header (never its name; never SVG), at most
// ICON_MAX_SIDE pixels each way and not animated. Anything else is no icon (the puzzle).
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import type { PLUGINS_METHODS } from "@waifucave/moss-protocol";
import { ICON_MAX_BYTES, pictureAllowed } from "@waifucave/moss-protocol/raster-picture";

/** A top plugin's id, or a part's of MOSS's own tree. */
const ID_RE = /^(?:moss\/)?[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** A manifest's `icon` as a path inside its folder, or undefined. */
export function iconPathOf(manifest: unknown): string | undefined {
  const icon = (manifest as { icon?: unknown } | null | undefined)?.icon;
  if (typeof icon !== "string" || icon === "" || icon.length > 4096 || isAbsolute(icon) || icon.startsWith("/") || icon.includes("\\")) return undefined;
  if (/^[a-z][a-z0-9+.-]*:/i.test(icon) || icon.split("/").some((p) => p === "" || p === "." || p === "..")) return undefined;
  return icon;
}

/** Where a plugin's icon is: `plugin.iconSource`'s own result (its folder and the manifest's icon, or nothing). */
export type IconSource = (typeof PLUGINS_METHODS.pluginIconSource.result)["_zod"]["output"];

/** A file's bytes through one descriptor: opened with no link followed at its end and without blocking, a regular
 *  file of 1 byte to `max` by the descriptor's own stat, at most `max` + 1 bytes read; closed on every path. */
export function readSmallFile(path: string, max: number): Buffer | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size < 1 || st.size > max) return undefined;
    const buf = Buffer.alloc(max + 1);
    let got = 0;
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, got);
      if (n === 0) break;
      got += n;
    }
    return got < 1 || got > max ? undefined : buf.subarray(0, got);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // closed
      }
    }
  }
}

/** The icon of plugin `id`, read from its own folder as the rules above say; undefined when it has none to show. */
export async function pluginIconFile(get: (id: string) => Promise<IconSource>, id: string, why?: (reason: string) => void): Promise<{ data: Buffer; type: string } | undefined> {
  const none = (reason: string) => {
    why?.(reason);
    return undefined;
  };
  if (!ID_RE.test(id) || id.replace(/^moss\//, "").length > 40) return none("not a plugin id");
  let p: IconSource;
  try {
    p = await get(id);
  } catch (err) {
    return none(`where it is couldn't be asked (${err instanceof Error ? err.message : String(err)})`.slice(0, 300));
  }
  if (typeof p.folder !== "string") return none("it has no icon");
  const rel = iconPathOf({ icon: p.icon });
  if (rel === undefined) return none("its icon isn't a path inside its folder");
  let file: string;
  try {
    const root = realpathSync(p.folder);
    file = realpathSync(join(root, ...rel.split("/")));
    if (!file.startsWith(root + sep)) return none("its icon leaves its folder");
  } catch {
    return none("its icon isn't there");
  }
  const data = readSmallFile(file, ICON_MAX_BYTES);
  if (data === undefined) return none("its icon isn't a regular file of 1 byte to 256 KB");
  const type = pictureAllowed(data);
  return type === undefined ? none("its icon isn't a still PNG, JPEG or WebP of at most 1024 px") : { data, type };
}

/** The route's door: `/_icon/` is answered only for a frame main bound to the moss tree's layer (by the frame that
 *  asks, never the URL's host); a request with no known frame, or from another layer's, is refused. Other paths aren't
 *  this door's. */
export function iconRequest(frameLayer: string | undefined, url: string): "not-icon" | "allow" | "refuse" {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "not-icon";
  }
  if (!u.pathname.startsWith("/_icon/")) return "not-icon";
  return frameLayer === "moss" && u.host === "moss" ? "allow" : "refuse";
}
