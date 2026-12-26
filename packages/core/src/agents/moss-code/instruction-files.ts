// The instruction files MOSS's own coding agent is given: the person's own (`sdk/MOSS.md` in the MOSS home), then the project's, from its
// repository's top folder down to the session's folder. In each folder one file counts: MOSS.md, else AGENTS.md, else CLAUDE.md.
//
// Only their text goes in. The runtime's own sources (`settingSources`) stay off: with them a folder's settings, plugins and tool servers
// would load too.
import { lstat, open, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { neutralizeReminderTags } from "../../agent/context";
import { storeHomeFor } from "../../agent/paths";
import { OLD_INSTRUCTIONS_FILE } from "../../old-names";
import { gitRootFor } from "../../runtime-sdk/run-home-input";

/** The first of these in a folder is the one that counts. */
export const INSTRUCTION_NAMES = ["MOSS.md", OLD_INSTRUCTIONS_FILE, "AGENTS.md", "CLAUDE.md"] as const;
/** The most of one file that goes in: about 8,000 tokens, sent with every request. */
export const INSTRUCTIONS_MAX_BYTES = 32 * 1024;
const MAX_FOLDERS = 16;

export interface InstructionFilesInput {
  /** The MOSS home, for the person's own file; none for a bot's agent, which gets the project's alone. */
  home?: string;
  /** The session's folder. */
  root: string;
  /** Whether the agent itself may not read this file (its fence, the person's read rules): it is then not given either. */
  refused(path: string): boolean;
}

/** Where the person's own instructions are. */
export const ownInstructionsPath = (home: string): string => join(storeHomeFor(home), "MOSS.md");

/** The file that counts in a folder, or undefined when it has none. */
export async function instructionsIn(folder: string): Promise<string | undefined> {
  for (const name of INSTRUCTION_NAMES) if (await stat(join(folder, name)).then((s) => s.isFile(), () => false)) return name;
  return undefined;
}

/** A file's text, at most `INSTRUCTIONS_MAX_BYTES` of it, and its whole size; undefined when it isn't a file that can be read. */
async function read(path: string): Promise<{ text: string; size: number } | undefined> {
  const file = await open(path, "r").catch(() => undefined);
  if (file === undefined) return undefined;
  try {
    const st = await file.stat();
    if (!st.isFile()) return undefined;
    const { buffer, bytesRead } = await file.read(Buffer.alloc(Math.min(st.size, INSTRUCTIONS_MAX_BYTES)), 0, undefined, 0);
    // A character cut in two at the end is left out.
    return { text: new TextDecoder().decode(buffer.subarray(0, bytesRead), { stream: true }).trim(), size: st.size };
  } catch {
    return undefined;
  } finally {
    await file.close();
  }
}

const kb = (bytes: number): string => `${Math.ceil(bytes / 1024)} KB`;

function section(title: string, f: { text: string; size: number }, rest: string): string {
  const cut = f.size > INSTRUCTIONS_MAX_BYTES ? `\n\n[Only the first ${kb(INSTRUCTIONS_MAX_BYTES)} of this file's ${kb(f.size)} are here. ${rest}]` : "";
  return `## ${title}\n\n${neutralizeReminderTags(f.text)}${cut}`;
}

/** The folders from the repository's top to `root`; `root` alone outside one. */
function foldersOf(root: string): string[] {
  const top = gitRootFor(root);
  const below = top === null ? "" : relative(top, root);
  if (top === null || below.startsWith("..")) return [root];
  const parts = below === "" ? [] : below.split(sep);
  return [top, ...parts.map((_, i) => join(top, ...parts.slice(0, i + 1)))].slice(-MAX_FOLDERS);
}

/** What the agent is told, or undefined when there is no such file. */
export async function instructionFilesText(o: InstructionFilesInput): Promise<string | undefined> {
  const parts: string[] = [];
  const own = o.home === undefined ? undefined : await read(ownInstructionsPath(o.home));
  if (own !== undefined && own.text !== "") parts.push(section("The person's own, for every project", own, "The rest can't be read from here."));
  for (const folder of foldersOf(o.root)) {
    for (const name of INSTRUCTION_NAMES) {
      const path = join(folder, name);
      // Most folders have none. A negative directory lookup costs one asynchronous call,
      // while deciding access to each candidate resolves every denied place. Don't follow
      // a link here. Every file we might open still goes through the full check below.
      if (await lstat(path).then(() => false, (err: NodeJS.ErrnoException) => err.code === "ENOENT")) continue;
      const f = o.refused(path) ? undefined : await read(path);
      if (f === undefined) continue;
      if (f.text !== "") parts.push(section(path, f, "Read the file for the rest."));
      break;
    }
  }
  return parts.length === 0 ? undefined : `# Instructions of ${o.home === undefined ? "" : "the person and "}the project\n\nFollow them. Where two differ, the later one counts.\n\n${parts.join("\n\n")}`;
}
