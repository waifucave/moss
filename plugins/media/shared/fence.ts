// Which media a project may load, pure. A project records each media file by a path. The panel loads a file only when that
// path is a name in the project's own folder or below it, and reads it from there (beside the project, by the plugin's normal
// file reading, so the person's read rules and the existing fences still apply). Anything else stays missing, and the panel
// offers Import… instead: a path with `..`, an absolute path (a rooted one, a drive, a share, a URL), a name that is empty.
//
// The editor's own form of a path beside the project is `/projects/<name>` (the folder it keeps an opened project in); it is the
// same name as `<name>`.

export type MediaRef = { inside: true; rel: string } | { inside: false; why: string };

export const WHY_DOTDOT = "a path with .. is never read";
export const WHY_ABSOLUTE = "an absolute path is never read: only files in the project's own folder or below it";
const PROJECTS = "/projects/";

/** Whether a recorded media path names a file in the project's folder or below it, and which (its name, `/` between parts). */
export function classifyMedia(recorded: string): MediaRef {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(recorded)) return { inside: false, why: "a name with a control character is never read" };
  let p = recorded.trim().replace(/\\/g, "/");
  if (p === "") return { inside: false, why: "no name is recorded" };
  if (p.toLowerCase().startsWith(PROJECTS)) p = p.slice(PROJECTS.length);
  else if (/^[a-z][a-z0-9+.-]*:/i.test(p) || p.startsWith("/")) return { inside: false, why: WHY_ABSOLUTE };
  if (/^[a-z][a-z0-9+.-]*:/i.test(p) || p.startsWith("/")) return { inside: false, why: WHY_ABSOLUTE };
  const parts: string[] = [];
  for (const part of p.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") return { inside: false, why: WHY_DOTDOT };
    parts.push(part);
  }
  if (parts.length === 0 || p.endsWith("/")) return { inside: false, why: "a folder is not a file" };
  return { inside: true, rel: parts.join("/") };
}

/** The folder a tree path sits in (`""` at the top). */
export function dirOf(treePath: string): string {
  const i = treePath.lastIndexOf("/");
  return i < 0 ? "" : treePath.slice(0, i);
}

/** Where a recorded name is read from for the project at `projectPath`: its folder plus the name. Throws for a name that isn't inside. */
export function beside(projectPath: string, recorded: string): string {
  const r = classifyMedia(recorded);
  if (!r.inside) throw new Error(r.why);
  const dir = dirOf(projectPath);
  return dir === "" ? r.rel : `${dir}/${r.rel}`;
}

/** The name `file` has below `folder` (both tree paths), or undefined when it isn't below it. Case is ignored, as the disks' is. */
export function relativeInside(folder: string, file: string): string | undefined {
  const f = folder.replace(/\\/g, "/").replace(/\/+$/, "");
  const p = file.replace(/\\/g, "/");
  if (f === "") return p === "" || p.startsWith("/") ? undefined : p;
  if (p.length <= f.length + 1 || p[f.length] !== "/" || p.slice(0, f.length).toLowerCase() !== f.toLowerCase()) return undefined;
  const rest = p.slice(f.length + 1);
  return rest === "" ? undefined : rest;
}

/** The string a project's text holds for the media file named `rel` (as classifyMedia reads it): the first JSON string value that is inside
 *  the folder and names `rel`, exactly as written (`./clip.png`, `clip.png`, `media\\clip.png`). undefined when the text holds none. */
export function findRecorded(projectText: string, rel: string): string | undefined {
  for (const m of projectText.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
    let s: unknown;
    try {
      s = JSON.parse(m[0]);
    } catch {
      continue;
    }
    if (typeof s !== "string" || s === "") continue;
    const c = classifyMedia(s);
    if (c.inside && c.rel === rel) return s;
  }
  return undefined;
}
