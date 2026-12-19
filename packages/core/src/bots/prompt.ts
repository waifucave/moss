// The memory block of a bot's system prompt (spec §6.1 "The harness owns the system prompt", §6.5 "Where it lives").
// Owner: lane D; lane A's runtime puts it in the prompt, with the other harness blocks, when it (re)builds the prompt.
//
// It names the bot's three folders and gives its memory index. Until C5 there is no folder tree, so it names real
// local paths for its agents' transcripts and scratch. Its memory is named by its tree path, `home/memory/` (stored in
// `<home>/bots/<bot>/memory/`, which lane J maps there and lane H syncs): there is no memory tool, the bot reads and
// writes it with Read, Write and Edit, and only its own sessions reach it (§6.5).
//
// `MEMORY.md` is the bot's own file, read by the core, which runs outside the fence: it is read only as a regular
// file of its own (no link, one name), inside folders that are real folders, and capped, so a bot can't have the core
// read something else into its prompt.
import { dirname, join } from "node:path";
import { MEMORY_INDEX } from "./memory";
import { readOwnFile } from "./own-file";
import { MEMORY_TREE_PATH, type BotPaths } from "./paths";

/** How much of `MEMORY.md` the prompt holds, as Claude Code's memory does: the first 200 lines, at most 25 KB. */
export const MEMORY_INDEX_MAX_LINES = 200;
export const MEMORY_INDEX_MAX_BYTES = 25_000;

/** The first `MEMORY_INDEX_MAX_BYTES` of the bot's memory index, or undefined when there is none or it can't be read
 *  safely: a link at its name or on the way (one the bot planted toward another bot's memory included), a folder
 *  swapped for a link, a file with a second name (`readOwnFile`, the fence review). */
export function readMemoryIndex(paths: BotPaths): { text: string; cut: boolean } | undefined {
  // The MOSS home, which no bot writes: `<home>/bots/<bot>` is `paths.root`.
  const home = dirname(dirname(paths.root));
  const read = readOwnFile(home, join(paths.memory, MEMORY_INDEX), { maxBytes: MEMORY_INDEX_MAX_BYTES + 4 });
  if (!read.ok) return undefined;
  let text = read.data.subarray(0, Math.min(read.data.length, MEMORY_INDEX_MAX_BYTES)).toString("utf8");
  let cut = read.size > MEMORY_INDEX_MAX_BYTES;
  // A cut through a character leaves a replacement mark at the end; it goes.
  if (cut) text = text.replace(/\uFFFD+$/, "");
  const lines = text.split("\n");
  if (lines.length > MEMORY_INDEX_MAX_LINES) {
    text = lines.slice(0, MEMORY_INDEX_MAX_LINES).join("\n");
    cut = true;
  }
  return { text, cut };
}

/** No tag written in the bot's file is a tag in the prompt: any `<` or `</` before a tag-like name, spaces between them
 *  or not (`< /safety`), becomes `‹`, so the index (which the bot writes, perhaps from a web page's text) can't close its
 *  own block or `</bot-instructions>`, nor open a `<safety>`, `<harness>` or any other harness block (A-M3's review,
 *  #202's S2). It covers every name, so A's `defuseTags` list is a subset. A `<` before a digit, as in `1 < 2`, stays. */
export function escapeTags(text: string): string {
  return text.replace(/<(\s*\/?\s*)(?=[A-Za-z_!?])/g, "‹$1");
}

/** The block itself. `computer` is the one whose scratch folder it names (the session's own computer). */
/** What a bot is told about the other computers' files in its shell (lane XC's slice d): with a live mount
 *  (`mount`, the engine's mount of every other computer at `<scratch>/home/<Computer>/`), a command reaches them as
 *  local files without `cd`, and `cd` into one still runs there; without one (`mount` undefined: no mount can be had
 *  on this computer, or it failed), only `cp` and `mv` carry files between computers, as before. */
export function otherComputersLine(o: { computer: string; scratch: string; shell?: "attached" | "by-folder"; mount?: { writeNote?: string; readOnly?: boolean; macPrivacy?: boolean } }): string {
  // Attached to one computer (`tree/route.ts` `ShellMode`), an ENVIRONMENT to the agent: the tools to attach, list and transfer
  // are taught, `cd` into another computer is not; the other computers' files are reached through the tools.
  if (o.shell === "attached") {
    const head = `- Your environments (the places the user lets you work in): you are attached to one environment at a time, and your shell commands and file tools (Read, Write, Edit, Glob, Grep) act on it; you start attached to ${o.computer}, where you run. list_environments shows each environment's environment_id, whether it is online and which one you are attached to; attach_environment {environment_id} moves you to another, and you stay there across turns until you call attach_environment again (an offline one can't be attached; if the one you are attached to goes off, calls answer "environment offline" and you stay attached to it). A path you give (/…, ~, C:\\… or a relative one) is the attached environment's; every environment's files are also home/<Name>/… (home/${o.computer}/… for this one), which names that environment whichever one you are attached to. The places MOSS named to you on ${o.computer} (your scratch folder, your memory, saved tool output, what the person sent) still open there. A \`cd home/<Name>/…\` in a command does not move you: it is only the command's own text. To carry files between environments use transfer_files {from, to, move?}: it copies (or moves) straight from one environment to the other, never replaces a file that's there (remove it there first), and takes a folder whole. The Browser tool opens a new tab on the environment you are attached to, and a tab stays where it was opened. A phone (kind phone) has the Browser only, while its MOSS app is open: attached to one, your shell and file tools don't run until you attach back.`;
    // Attached mode never speaks of a live folder: nothing is mounted for it.
    return head;
  }
  const head = `- The files of each of the user's environments: home/ and the environment's name (home/${o.computer}/… for this one) in Read, Write, Edit, Glob and Grep, always as the full path. A shell command that starts with \`cd home/…\` into another environment runs in that environment, and the commands after it stay there; your file tools' relative paths stay in your scratch folder.`;
  if (o.mount === undefined) {
    return `${head} A shell command runs in one environment: of shell commands only \`cp\` and \`mv\` move files between environments (\`cp home/A/… home/B/…\`; they never replace a file that's there, \`-f\` included: remove it there first); to use another environment's files in any other command, run it there or copy them here first.`;
  }
  return `${head} In your shell the other environments' files are also a live folder: ${o.scratch}/home/<Environment>/ (from your scratch folder, home/<Environment>/…). A command that doesn't \`cd\` into another environment reaches every environment's files there as local files, read live, with any program (\`grep -r TODO home/Studio/proj\`, \`diff home/Studio/a home/Laptop/a\`, \`cp home/Studio/x.txt .\`). For git, builds and anything that walks a whole project in another environment's folder, start the command with \`cd home/<Environment>/…\`: it runs in that environment, where the files are local. ${o.mount.readOnly
    // macOS until the agent runtime can open a write there for one command (condition 25): what the bot CAN do instead.
    ? "The folder under `home/` is for this environment's own tools reading those files: in this environment it is read-only, and a change through it fails as `Permission denied` or `Read-only file system`. To change another environment's files, use Write and Edit with their home/<Environment>/… path, run the command there (`cd home/<Environment>/… && …`), or copy with `cp` and `mv` between home/ paths. The other environment judges every change."
    : `The folder under \`home/\` is for this environment's own tools reading or editing those files. It may change them only in the folder that command was let write in that environment${o.mount.writeNote ? ` (${o.mount.writeNote})` : ""}; anywhere else a change fails as \`Permission denied\` or \`Read-only file system\`, and the result says so. A job that goes on writing there after its command has returned (a plain \`&\` job ends with its command on Linux and Windows) is started with \`run_in_background\`: its write access then lasts as long as the job. The other environment judges every change, as it does a command run there.`} Places that run code later (a .git and its hooks, a shell's start files, an editor's or agent's settings) and secret files are never made or changed through the live folder; to make a repository in another environment, run it there: \`cd home/<Environment>/x && git init\`. A command run outside the sandbox doesn't get the live folder (it may see an empty folder there, and never changes files through it). Only MOSS makes the folders in your scratch folder's home/: nothing you run can create, rename or remove anything directly there (each environment's folder appears by itself).${o.mount.macPrivacy ? " If a command gets `Operation not permitted` on a folder under home/<Environment>/, this Mac hasn't let MOSS read network volumes: tell the person to turn on Network Volumes for MOSS (it may be listed as moss-core) in System Settings, Privacy & Security, Files & Folders; until then use your file tools or `cd home/<Environment>/…`." : ""}`;
}

export function memoryBlock(o: { paths: BotPaths; computer: string; shell?: "attached" | "by-folder"; mount?: { writeNote?: string; readOnly?: boolean; macPrivacy?: boolean } }): string {
  const { paths } = o;
  const index = readMemoryIndex(paths);
  const lines = [
    "<memory>",
    "You keep a persistent memory of your own, across every conversation and restart, kept the same in all of the user's environments: Markdown files in one folder of your folder tree. Read them with Read, and write and edit them with Write and Edit; only your own conversation and side threads can reach it.",
    `- Your memory folder: ${MEMORY_TREE_PATH}/ (in Read, Write, Edit, Glob and Grep). Inside a shell command it is ${paths.memory}/: the shell doesn't know folder-tree paths other than a leading \`cd\`.`,
    `  ${MEMORY_INDEX} there is its index: one line for each memory file, with a link to it. Read the files it links to when they bear on what you are doing. When you learn something worth keeping (about the user, what they want, how they work, what you agreed), write it to a memory file and link it from ${MEMORY_INDEX}; when a memory turns out wrong, fix or remove it. Keep ${MEMORY_INDEX} short: only its first ${MEMORY_INDEX_MAX_LINES} lines are shown to you here.`,
    `- Your background agents' transcripts: ${paths.agents}/ (each task notification names its file).`,
    `- Scratch, for working files: ${paths.scratch}/ on ${o.computer}. It is never synced and isn't memory.`,
    // Lane XC (the controller's ruling: file tools never follow the shell's tree folder).
    otherComputersLine({ computer: o.computer, scratch: paths.scratch, ...(o.shell === undefined ? {} : { shell: o.shell }), ...(o.mount ? { mount: o.mount } : {}) }),
  ];
  if (index === undefined || index.text.trim() === "") lines.push(`${MEMORY_INDEX} is empty so far.`);
  else {
    lines.push(`${MEMORY_INDEX} now${index.cut ? " (cut here; read the file for the rest)" : ""}:`, "<memory-index>", escapeTags(index.text.trimEnd()), "</memory-index>");
  }
  lines.push("</memory>");
  return lines.join("\n");
}
