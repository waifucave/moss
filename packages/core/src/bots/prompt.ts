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
export function memoryBlock(o: { paths: BotPaths; computer: string }): string {
  const { paths } = o;
  const index = readMemoryIndex(paths);
  const lines = [
    "<memory>",
    "You keep a persistent memory of your own, across every conversation and restart, kept the same on all of the user's computers: Markdown files in one folder of your folder tree. Read them with Read, and write and edit them with Write and Edit; only your own conversation and side threads can reach it.",
    `- Your memory folder: ${MEMORY_TREE_PATH}/ (in Read, Write, Edit, Glob and Grep). Inside a shell command it is ${paths.memory}/: the shell doesn't know folder-tree paths other than a leading \`cd\`.`,
    `  ${MEMORY_INDEX} there is its index: one line for each memory file, with a link to it. Read the files it links to when they bear on what you are doing. When you learn something worth keeping (about the user, what they want, how they work, what you agreed), write it to a memory file and link it from ${MEMORY_INDEX}; when a memory turns out wrong, fix or remove it. Keep ${MEMORY_INDEX} short: only its first ${MEMORY_INDEX_MAX_LINES} lines are shown to you here.`,
    `- Your background agents' transcripts: ${paths.agents}/ (each task notification names its file).`,
    `- Scratch, for working files: ${paths.scratch}/ on ${o.computer}. It is never synced and isn't memory.`,
    // Lane XC (the controller's ruling: file tools never follow the shell's tree folder).
    `- Each of the user's computers' files: home/ and the computer's name (home/${o.computer}/… for this one) in Read, Write, Edit, Glob and Grep, always as the full path. A shell command that starts with \`cd home/…\` into another computer runs on that computer, and the commands after it stay there; your file tools' relative paths stay in your scratch folder. A shell command runs on one computer: of shell commands only \`cp\` and \`mv\` move files between computers (\`cp home/A/… home/B/…\`; they never replace a file that's there, \`-f\` included: remove it there first); to use another computer's files in any other command, run it there or copy them here first.`,
  ];
  if (index === undefined || index.text.trim() === "") lines.push(`${MEMORY_INDEX} is empty so far.`);
  else {
    lines.push(`${MEMORY_INDEX} now${index.cut ? " (cut here; read the file for the rest)" : ""}:`, "<memory-index>", escapeTags(index.text.trimEnd()), "</memory-index>");
  }
  lines.push("</memory>");
  return lines.join("\n");
}
