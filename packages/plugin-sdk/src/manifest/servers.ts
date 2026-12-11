// A plugin's own servers and the programs of its own downloads (`host.outside.servers`, `download:<name>/<path>`): the
// rules a manifest meets and the OK card's lines, kept here so the validator and the OK card (`validateManifest`,
// `describeOk`) call one place.
//
// * `download:<name>/<path>` names a file of the plugin's own download `<name>` (the manifest's `downloads`): a plain
//   relative path, no `..`, no empty or `.` part, no backslash. The engine starts it only while that download's hash
//   matched and the file is still the one it checked (its size and modification time).
// * `servers` lists each long-running program its host half starts with `api.outside.serve`: a `name` (lower-case
//   letters, digits and `-`, unique in the list) and a `program`, named as in `programs` (a name on the PATH, an absolute
//   path, or a download's file). A server not listed doesn't start.

/** A server's name in `host.outside.servers`. */
export const OUTSIDE_SERVER_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** The most servers a manifest lists. */
export const OUTSIDE_SERVERS_MAX = 4;
/** The prefix of a program named inside one of the plugin's own downloads. */
export const DOWNLOAD_PROGRAM_PREFIX = "download:";
/** A download's name, as the manifest's `downloads` keys it (`DOWNLOAD_NAME_RE` in the schema). */
const DOWNLOAD_NAME = /^[a-z][a-z0-9-]{0,31}$/;

export interface OutsideServer {
  name: string;
  program: string;
}

/** `download:<name>/<path>` split into the download's name and the file's path, or undefined when it isn't one. Only
 *  the form: whether the manifest has that download is `outsideServerProblems`'s. */
export function parseDownloadProgram(program: string): { name: string; path: string } | undefined {
  if (!program.startsWith(DOWNLOAD_PROGRAM_PREFIX)) return undefined;
  const rest = program.slice(DOWNLOAD_PROGRAM_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return undefined;
  const name = rest.slice(0, slash);
  const path = rest.slice(slash + 1);
  if (!DOWNLOAD_NAME.test(name)) return undefined;
  if (path === "" || path.includes("\0") || path.includes("\\") || path.startsWith("/") || /^[A-Za-z]:/.test(path)) return undefined;
  if (path.split("/").some((p) => p === "" || p === "." || p === "..")) return undefined;
  return { name, path };
}

/** One problem with `host.outside`'s download programs or servers: where (below `host.outside`), a code and the reason. */
export interface OutsideServerProblem {
  path: (string | number)[];
  code: "download_program_invalid" | "download_program_unknown" | "server_name_taken" | "server_program_invalid";
  message: string;
}

/** The problems of a manifest's `host.outside` download programs (in `programs` and `servers`) and its `servers`.
 *  `downloads`: the download names the manifest has. `programOk`: whether a program in another form (a name on the
 *  PATH, an absolute path) is one a manifest may name (the validator's own rule). */
export function outsideServerProblems(
  outside: { programs?: readonly unknown[]; servers?: readonly unknown[] } | undefined,
  downloads: readonly string[],
  programOk: (p: string) => boolean,
): OutsideServerProblem[] {
  const out: OutsideServerProblem[] = [];
  const downloadProblem = (p: string, at: (string | number)[]): void => {
    const parsed = parseDownloadProgram(p);
    if (parsed === undefined) {
      out.push({ path: at, code: "download_program_invalid", message: `"${p}" isn't a file of one of its downloads: "download:", the download's name, "/" and a plain path in it (no "..", no empty part)` });
    } else if (!downloads.includes(parsed.name)) {
      out.push({ path: at, code: "download_program_unknown", message: `"${p}" names the download "${parsed.name}", which its manifest's \`downloads\` doesn't have` });
    }
  };
  (outside?.programs ?? []).forEach((p, i) => {
    if (typeof p === "string" && p.startsWith(DOWNLOAD_PROGRAM_PREFIX)) downloadProblem(p, ["programs", i]);
  });
  const seen = new Set<string>();
  (outside?.servers ?? []).forEach((s, i) => {
    if (typeof s !== "object" || s === null) return; // the schema's
    const { name, program } = s as { name?: unknown; program?: unknown };
    if (typeof name === "string") {
      if (seen.has(name)) out.push({ path: ["servers", i, "name"], code: "server_name_taken", message: `two servers are named "${name}"; each name runs at most one` });
      seen.add(name);
    }
    if (typeof program !== "string") return;
    if (program.startsWith(DOWNLOAD_PROGRAM_PREFIX)) downloadProblem(program, ["servers", i, "program"]);
    else if (!programOk(program)) out.push({ path: ["servers", i, "program"], code: "server_program_invalid", message: `"${program}" isn't a program: a name found on the PATH, an absolute path with no "..", or "download:" and a file of one of its downloads` });
  });
  return out;
}

/** The servers a manifest's `host.outside` lists, as they are (no checks: the validator's). */
export function outsideServersOf(outside: { servers?: unknown } | undefined): OutsideServer[] {
  const list = Array.isArray(outside?.servers) ? (outside.servers as unknown[]) : [];
  return list.filter((s): s is OutsideServer => typeof s === "object" && s !== null && typeof (s as OutsideServer).name === "string" && typeof (s as OutsideServer).program === "string");
}

/** How a program reads on the OK card: a download's file names its download. */
export function outsideProgramLabel(program: string): string {
  const d = parseDownloadProgram(program);
  return d === undefined ? program : `${d.path} from its download ${d.name}`;
}

/** The OK card's lines for a plugin's servers, each a warning: what runs as the person outside the sandbox, and that its
 *  panel shows the pages its own servers serve on this computer. Nothing for a plugin with none. A server whose program
 *  is a file of one of its downloads is named only where that download is for this computer (`downloadHere`: false for a
 *  download meant for another platform), as the download's own line is; the panel line stays while one server is shown. */
export function outsideServersOkLines(servers: readonly OutsideServer[], downloadHere?: (download: string) => boolean): string[] {
  const here = servers.filter((s) => {
    const d = parseDownloadProgram(s.program);
    return d === undefined || downloadHere === undefined || downloadHere(d.name);
  });
  if (here.length === 0) return [];
  const lines = here.map((s) => `Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running as a server on this computer: ${outsideProgramLabel(s.program)} (its server "${s.name}"). It has your own access: your files, your network and your sign-ins.`);
  lines.push("Its panel shows pages its own servers serve on this computer.");
  return lines;
}
