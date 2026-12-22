import * as nodePath from "node:path";
import { AbsoluteDirPath } from "@waifucave/moss-protocol";

/**
 * The wire shape of a directory (`AbsoluteDirPath`) takes a POSIX, a Windows drive and a UNC path alike, so a client on one
 * system can name a folder for a daemon on another. A daemon then takes only a path that is absolute on ITS host: a drive path
 * handed to a Mac would otherwise be read as a folder below the working directory. `path` is the host's `node:path` (the tests
 * pass the other system's).
 */
export function hostAbsoluteDirIssue(p: string, path: Pick<typeof nodePath, "isAbsolute" | "dirname"> = nodePath): string | null {
  if (!path.isAbsolute(p)) return "path must be absolute on this environment";
  if (path.dirname(p) === p) return "path must not be the filesystem root";
  return null;
}

type Def = { type?: string; innerType?: unknown; shape?: Record<string, unknown> };
const defOf = (schema: unknown): Def | undefined => (schema as { _zod?: { def?: Def } } | null)?._zod?.def;

/** The names of an object schema's fields that are `AbsoluteDirPath` (plain, optional, defaulted or nullable). */
function directoryFields(schema: unknown): string[] {
  const def = defOf(schema);
  if (def?.type !== "object" || def.shape === undefined) return [];
  const names: string[] = [];
  for (const [name, field] of Object.entries(def.shape)) {
    let inner: unknown = field;
    for (let depth = 0; depth < 4 && inner !== AbsoluteDirPath; depth++) {
      const d = defOf(inner);
      if (d?.type !== "optional" && d?.type !== "default" && d?.type !== "nullable") break;
      inner = d.innerType;
    }
    if (inner === AbsoluteDirPath) names.push(name);
  }
  return names;
}

/**
 * The field names, in the schema's order, whose value is a path that is not absolute on this host (empty when every
 * directory the request names is). Read off the schema itself, so a new field typed `AbsoluteDirPath` is covered with no
 * second list.
 */
export function nonHostDirectoryFields(schema: unknown, data: unknown, path: Pick<typeof nodePath, "isAbsolute" | "dirname"> = nodePath): string[] {
  if (data === null || typeof data !== "object") return [];
  const bad: string[] = [];
  for (const name of directoryFields(schema)) {
    const value = (data as Record<string, unknown>)[name];
    if (typeof value === "string" && hostAbsoluteDirIssue(value, path) !== null) bad.push(name);
  }
  return bad;
}
