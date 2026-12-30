// A plugin's own servers and the programs of its own downloads (`host.outside.servers`, `download:<name>/<path>`): the
// rules a manifest meets and the OK card's lines, kept here so the validator and the OK card (`validateManifest`,
// `describeOk`) call one place.
//
// * `download:<name>/<path>` names a file of the plugin's own download `<name>` (the manifest's `downloads`): a plain
//   relative path, no `..`, no empty or `.` part, no backslash. The engine starts it only while that download's hash
//   matched and the file is still the one it checked (its size and modification time).
// * `staged:<path>` names a file the build staged for the plugin's TREE, a plain relative path from the tree's top folder
//   as the release staged it (`bin/<helper>/<file>`): only a plugin of the app's own trees may name one (`bundled`), and
//   the engine starts it only for a plugin of the build's verified copy, from that copy, while every file of the
//   program's own folder still has the digest staging measured. A server or a spawn may name one too (the same rule);
//   it then runs with its program's folder as its working directory, and writes nothing there (it is the signed app's).
// * `servers` lists each long-running program its host half starts with `api.outside.serve`: a `name` (lower-case
//   letters, digits and `-`, unique in the list) and a `program`, named as in `programs` (a name on the PATH, an absolute
//   path, a download's file, or a staged file). A server not listed doesn't start.
// * `spawns` lists each program its host half talks to through its standard input and output with `api.outside.spawn`: a
//   `name` (as a server's, and unique across `servers` and `spawns`, so one `outside.stop(name)` covers both) and a
//   `program`, named exactly as a server's is. A spawn not listed doesn't start.

/** A server's name in `host.outside.servers`. */
export const OUTSIDE_SERVER_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** The most servers a manifest lists. */
export const OUTSIDE_SERVERS_MAX = 4;
/** The most spawns a manifest lists. */
export const OUTSIDE_SPAWNS_MAX = 4;
/** The prefix of a program named inside one of the plugin's own downloads. */
export const DOWNLOAD_PROGRAM_PREFIX = "download:";
/** The prefix of a program named as a file the build staged for the plugin's tree. */
export const STAGED_PROGRAM_PREFIX = "staged:";
/** A download's name, as the manifest's `downloads` keys it (`DOWNLOAD_NAME_RE` in the schema). */
const DOWNLOAD_NAME = /^[a-z][a-z0-9-]{0,31}$/;

export interface OutsideServer {
  name: string;
  program: string;
}

export interface OutsideSpawn {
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
  return plainRelative(path) ? { name, path } : undefined;
}

/** A plain relative path: no empty, `.` or `..` part, no backslash, nothing absolute. */
function plainRelative(path: string): boolean {
  if (path === "" || path.includes("\0") || path.includes("\\") || path.startsWith("/") || /^[A-Za-z]:/.test(path)) return false;
  return !path.split("/").some((p) => p === "" || p === "." || p === "..");
}

/** `staged:<path>` split into its path from the tree's top folder, or undefined when it isn't one. */
export function parseStagedProgram(program: string): { path: string } | undefined {
  if (!program.startsWith(STAGED_PROGRAM_PREFIX)) return undefined;
  const path = program.slice(STAGED_PROGRAM_PREFIX.length);
  return plainRelative(path) ? { path } : undefined;
}

/** One problem with `host.outside`'s download programs or servers: where (below `host.outside`), a code and the reason. */
export interface OutsideServerProblem {
  path: (string | number)[];
  code: "download_program_invalid" | "download_program_unknown" | "staged_program_invalid" | "staged_program_bundled_only" | "server_name_taken" | "server_program_invalid" | "spawn_name_taken" | "spawn_program_invalid";
  message: string;
}

/** The problems of a manifest's `host.outside` download programs (in `programs`, `servers` and `spawns`), its staged programs (in
 *  `programs`), its `servers` and its `spawns`. `downloads`: the download names the manifest has. `programOk`: whether a program in
 *  another form (a name on the PATH, an absolute path) is one a manifest may name (the validator's own rule).
 *  `bundled`: the plugin is one of the app's own (`ValidateOptions.bundled`), the only kind that may name a staged file. */
export function outsideServerProblems(
  outside: { programs?: readonly unknown[]; servers?: readonly unknown[]; spawns?: readonly unknown[] } | undefined,
  downloads: readonly string[],
  programOk: (p: string) => boolean,
  o: { bundled?: boolean } = {},
): OutsideServerProblem[] {
  const out: OutsideServerProblem[] = [];
  // A field that isn't a list is the schema's finding; there is nothing in it to check here.
  const list = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);
  // A staged file is named the same way in `programs`, `servers` and `spawns`, and only a plugin MOSS ships may.
  const stagedProblem = (p: string, at: (string | number)[]): void => {
    if (parseStagedProgram(p) === undefined) out.push({ path: at, code: "staged_program_invalid", message: `"${p}" isn't a file the build staged: "staged:" and a plain path from the tree's top folder (no "..", no empty part)` });
    else if (o.bundled !== true) out.push({ path: at, code: "staged_program_bundled_only", message: `"${p}" names a file MOSS's build stages, which only the plugins MOSS ships have` });
  };
  list(outside?.programs).forEach((p, i) => {
    if (typeof p === "string" && p.startsWith(STAGED_PROGRAM_PREFIX)) stagedProblem(p, ["programs", i]);
  });
  const downloadProblem = (p: string, at: (string | number)[]): void => {
    const parsed = parseDownloadProgram(p);
    if (parsed === undefined) {
      out.push({ path: at, code: "download_program_invalid", message: `"${p}" isn't a file of one of its downloads: "download:", the download's name, "/" and a plain path in it (no "..", no empty part)` });
    } else if (!downloads.includes(parsed.name)) {
      out.push({ path: at, code: "download_program_unknown", message: `"${p}" names the download "${parsed.name}", which its manifest's \`downloads\` doesn't have` });
    }
  };
  list(outside?.programs).forEach((p, i) => {
    if (typeof p === "string" && p.startsWith(DOWNLOAD_PROGRAM_PREFIX)) downloadProblem(p, ["programs", i]);
  });
  const seen = new Set<string>();
  list(outside?.servers).forEach((s, i) => {
    if (typeof s !== "object" || s === null) return; // the schema's
    const { name, program } = s as { name?: unknown; program?: unknown };
    if (typeof name === "string") {
      if (seen.has(name)) out.push({ path: ["servers", i, "name"], code: "server_name_taken", message: `two servers are named "${name}"; each name runs at most one` });
      seen.add(name);
    }
    if (typeof program !== "string") return;
    if (program.startsWith(DOWNLOAD_PROGRAM_PREFIX)) downloadProblem(program, ["servers", i, "program"]);
    else if (program.startsWith(STAGED_PROGRAM_PREFIX)) stagedProblem(program, ["servers", i, "program"]);
    else if (!programOk(program)) out.push({ path: ["servers", i, "program"], code: "server_program_invalid", message: `"${program}" isn't a program: a name found on the PATH, an absolute path with no "..", or "download:" and a file of one of its downloads` });
  });
  // A spawn's name is also unique across the servers' (`outside.stop(name)` covers both); its program is checked as a server's.
  list(outside?.spawns).forEach((s, i) => {
    if (typeof s !== "object" || s === null) return; // the schema's
    const { name, program } = s as { name?: unknown; program?: unknown };
    if (typeof name === "string") {
      if (seen.has(name)) out.push({ path: ["spawns", i, "name"], code: "spawn_name_taken", message: `"${name}" is already the name of a server or another spawn; each name runs at most one` });
      seen.add(name);
    }
    if (typeof program !== "string") return;
    if (program.startsWith(DOWNLOAD_PROGRAM_PREFIX)) downloadProblem(program, ["spawns", i, "program"]);
    else if (program.startsWith(STAGED_PROGRAM_PREFIX)) stagedProblem(program, ["spawns", i, "program"]);
    else if (!programOk(program)) out.push({ path: ["spawns", i, "program"], code: "spawn_program_invalid", message: `"${program}" isn't a program: a name found on the PATH, an absolute path with no "..", or "download:" and a file of one of its downloads` });
  });
  return out;
}

/** The servers a manifest's `host.outside` lists, as they are (no checks: the validator's). */
export function outsideServersOf(outside: { servers?: unknown } | undefined): OutsideServer[] {
  const list = Array.isArray(outside?.servers) ? (outside.servers as unknown[]) : [];
  return list.filter((s): s is OutsideServer => typeof s === "object" && s !== null && typeof (s as OutsideServer).name === "string" && typeof (s as OutsideServer).program === "string");
}

/** The spawns a manifest's `host.outside` lists, as they are (no checks: the validator's). */
export function outsideSpawnsOf(outside: { spawns?: unknown } | undefined): OutsideSpawn[] {
  const list = Array.isArray(outside?.spawns) ? (outside.spawns as unknown[]) : [];
  return list.filter((s): s is OutsideSpawn => typeof s === "object" && s !== null && typeof (s as OutsideSpawn).name === "string" && typeof (s as OutsideSpawn).program === "string");
}

/** How a program reads on the OK card: a download's file names its download. */
export function outsideProgramLabel(program: string): string {
  const staged = parseStagedProgram(program);
  if (staged !== undefined) return `${staged.path}, which MOSS's build ships`;
  const d = parseDownloadProgram(program);
  return d === undefined ? program : `${d.path} from its download ${d.name}`;
}

/** The OK line saying a plugin's panel shows what its servers serve. */
export const OUTSIDE_SERVERS_PANEL_LINE = "Its panel shows pages its own servers serve on this environment.";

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
  const lines = here.map((s) => `Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running as a server on this environment: ${outsideProgramLabel(s.program)} (its server "${s.name}"). It has your own access: your files, your network and your sign-ins.`);
  lines.push(OUTSIDE_SERVERS_PANEL_LINE);
  return lines;
}

/** The OK card's lines for a plugin's spawns, each a warning: what runs as the person outside the sandbox and is talked to through
 *  its input and output. Nothing for a plugin with none. A spawn whose program is a file of one of its downloads is named only
 *  where that download is for this computer (`downloadHere`), as a server's is. */
export function outsideSpawnsOkLines(spawns: readonly OutsideSpawn[], downloadHere?: (download: string) => boolean): string[] {
  return spawns
    .filter((s) => {
      const d = parseDownloadProgram(s.program);
      return d === undefined || downloadHere === undefined || downloadHere(d.name);
    })
    .map((s) => `Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running, talking to it through its input and output: ${outsideProgramLabel(s.program)} (its process "${s.name}"). It has your own access: your files, your network and your sign-ins.`);
}
