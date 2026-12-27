// A chat (`agent.start` with `chat`, spec §9.4): a coding session of MOSS's own agent in an empty folder of its own. It sees that
// folder, what the person sends it (which is put there) and nothing else of the person's files, its commands included. What a chat may
// reach is said here and nowhere else:
//
// * **Its folder** (`bots/staged-files.ts` `chatFolderOf`) is `<MOSS home>-chats/<session>`, beside MOSS's home (which no agent may read), as what a person sends a session is
//   (`bots/staged-files.ts`): a dev or test home's chats never land beside the person's own. It goes with the session when that is
//   deleted (`deletion/session-files.ts`).
// * **File tools** (`chatFileRefusal`): a path that really lies in its folder or its temp folder, or none.
// * **Commands** (`chatSandbox`): write its folder; of every place a person keeps files they read its folder and the folders of installed
//   programs (`PROGRAM_PLACES`), so what the person installed in their home still runs. They have no internet, as every agent's.
//   Their home folder is the chat's: a program that keeps its settings or its cache at home keeps them there.
// * **A folder the person adds** (`session.addFolder`; the owner, 2026-12-23): its files are read and changed by the file tools, commands only
//   read there. What is removed there goes to the person's trash without a question; deleting for good asks, once a folder and chat
//   (`chatDeletes`, `delete_file`: with commands that only read, the one way to remove a file there).
// * **No card** for a command or a change in its folder, at every level but read-only (`freeInChat`). Everything else (a plugin's tool,
//   the computer) asks as in any session.
// * **On Windows a chat has no commands** (the owner, 2026-12-23): its sandbox can't keep them from the person's other files there yet.
import { constants } from "node:fs";
import { cp, lstat, mkdir, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { Os } from "@waifucave/moss-protocol";
import { chatFolderOf, outsideTestRoot } from "../bots/staged-files";
import { ContractError } from "../contracts/common";
import { HOME_PATH_FOLDERS, type SandboxPolicy } from "../contracts/fence";
import { innerShimPlaces } from "../fence/runtime-sockets";
import { everythingBut, strictlyInside } from "../runtime-sdk/turn-loop/home-deny";
import type { CoreToolDef } from "../runtime-sdk/turn-loop/servers";
import { isPictureName, type ReplyFilesDeps } from "../sessions/reply-files";
import { sendFileTool, type SendFileToolDeps } from "../sessions/send-file-tool";
import { filePathsOf } from "./file-tool-fence";
import { reallyInside, windowsPathRefused } from "./memory";

/** Makes a new chat's folder and answers its real path: a folder of this start's own, in the home the folder tree names. */
/** `again`: a start that is asked for again; the engine may have ended with the folder made and no session in it yet. */
export async function makeChatFolder(o: { mossHome: string; userHome: string }, session: string, again = false): Promise<string> {
  const folder = chatFolderOf(o.mossHome, session);
  const root = dirname(folder);
  if (outsideTestRoot(root)) throw new ContractError("refused", "A test may not make a chat's folder outside its own temp folder.");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const inHome = relative(await realpath(o.userHome), await realpath(root));
  if (inHome === "" || inHome.startsWith("..") || isAbsolute(inHome) || (await lstat(root)).isSymbolicLink()) throw new ContractError("refused", "This environment has no place for a chat's folder.");
  await mkdir(folder, { mode: 0o700 }).catch(async (err: NodeJS.ErrnoException) => { if (!again || err.code !== "EEXIST" || !(await lstat(folder)).isDirectory()) throw err; });
  return realpath(folder);
}

/** What the agent of such a copy hears first: the environment that runs the chat is away, so neither its files nor its agent's memory are
 *  here, only what was said. The newest `WORDS_MAX` characters of it. */
export function chatWordsAlone(o: { from: string; folder: string; said: readonly { by: "user" | "agent"; text: string }[] }): string {
  const lines = o.said.map((s) => `${s.by === "user" ? "User" : "You"}: ${s.text}`);
  let from = lines.length;
  for (let n = 0; from > 0 && n + lines[from - 1]!.length <= WORDS_MAX;) n += lines[--from]!.length;
  return [
    `[The user goes on here with a copy of a chat that runs on ${o.from}, which can't be reached now. You have the words of it alone: its files are on ${o.from} and stay there, and your folder ${o.folder} is empty. If you need one of those files, say so. This is what was said, as far as it is here${from > 0 ? "; the beginning is left out" : ""}:`,
    ...lines.slice(from),
    "That was the chat so far. The user's next message follows.]",
  ].join("\n\n");
}
const WORDS_MAX = 100_000;

/** A chat's folder into another's, which is empty: as it is, a link staying a link. */
export const copyChatFolder = (from: string, to: string): Promise<void> => cp(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE });

/** What the agent of another version of a chat is told first: its memory ends before the message the person writes anew. */
export const chatVersionWords = (now: string): string => `[The user went back to this point of the chat and writes their message anew. Your folder is ${now} now, as it is today: files made or changed after this point may be in it.]`;

/** How many files and folders `chatChangedSince` looks at. */
const CHANGED_LOOK_MAX = 5_000;

/** Whether files in a chat's folder were changed, made or removed after `since`. What programs keep for themselves (names with a dot) isn't the person's. */
export async function chatChangedSince(folder: string, since: number): Promise<boolean> {
  let looked = 0;
  const todo = [folder];
  for (let dir = todo.pop(); dir !== undefined; dir = todo.pop()) {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.name.startsWith(".")) continue;
      if (++looked > CHANGED_LOOK_MAX) return false;
      const path = join(dir, e.name);
      const st = await lstat(path).catch(() => undefined);
      if (st !== undefined && st.mtimeMs > since) return true;
      if (e.isDirectory()) todo.push(path);
    }
  }
  return false;
}

/** What the agent of a chat gone on from another is told first. */
export const chatCopyWords = (was: string, now: string): string => `[The user goes on from here in a new chat, with a folder of its own: ${now}, a copy of the first chat's folder as it is now. ${was} is the first chat's, which goes on there; you can't see it any more.]`;

/** Whether a chat runs commands here. */
export const chatHasCommands = (os: Os): boolean => os !== "windows";

/** The folders in the home that hold installed programs and nothing else, for a chat's commands to read: the ones a shell finds commands
 *  in, and the version managers' and package managers' own. Never one that keeps sign-ins or settings beside them (`.cargo` whole). */
export const PROGRAM_PLACES: readonly string[] = [
  ...HOME_PATH_FOLDERS,
  ".nvm", ".rustup/toolchains", ".bun", ".deno", ".pyenv", ".rbenv", ".nodenv", ".asdf", ".volta", ".sdkman/candidates", ".ghcup", ".npm-global",
  ".local/share/mise", ".local/share/uv", ".local/share/fnm", ".local/share/pipx", ".local/share/pnpm", ".local/pipx",
  "miniconda3", "anaconda3", "miniforge3", "Library/pnpm", "Library/Python",
];

/** Those that are there, as they really are: one that is a link, or lies under one, may lead to any folder, so it isn't one. */
export async function programPlaces(userHome: string): Promise<string[]> {
  const home = await realpath(userHome).catch(() => userHome);
  // (Homebrew's own home on Linux is a folder beside the persons'.)
  const found = await Promise.all([...PROGRAM_PLACES.map((rel) => join(home, ...rel.split("/"))), "/home/linuxbrew/.linuxbrew"].map(async (path) => {
    return (await realpath(path).catch(() => undefined)) === path ? path : undefined;
  }));
  return found.filter((p): p is string => p !== undefined);
}

/** Where persons keep their files: their homes, the drives they attach, and the temp folders every program shares. */
function personsPlaces(os: Os, userHome: string): string[] {
  const all = os === "macos" ? ["/Users", "/Volumes", "/private/tmp", "/private/var/tmp", "/private/var/folders", userHome]
    : os === "linux" ? ["/home", "/root", "/mnt", "/media", "/run/media", "/tmp", "/var/tmp", userHome] : [];
  return all.filter((p) => !all.some((q) => q !== p && strictlyInside(p, q)));
}

const xcrunCache = (shared: string): string | undefined => {
  const temp = shared.replace(/^\/var\//, "/private/var/").replace(/\/+$/, "");
  return /^\/private\/var\/folders\/\w+\/\w+\/T$/.test(temp) ? `${temp}/xcrun_db` : undefined;
};

export interface ChatPlaces {
  /** The chat's folder, its real path. */
  folder: string;
  /** A side chat's own folder, for what it is sent: `folder` is the chat's it stands beside. Read only. */
  sent?: string;
  /** The person's home folder, its real path. */
  userHome: string;
  /** What `programPlaces` found. */
  programs: readonly string[];
  /** The folders the person added, their real paths. */
  added?: readonly string[];
  /** `delete_file`'s work (`chatDeletes`). */
  remove?: (paths: readonly string[], forGood: boolean) => Promise<{ text: string; isError: boolean }>;
}

/** Where a chat's file tools may go: its own places and the folders added to it. */
export const chatRoots = (o: Pick<ChatPlaces, "folder" | "sent" | "added">): string[] => [o.folder, ...(o.sent === undefined ? [] : [o.sent]), ...(o.added ?? [])];

/** What a chat's commands may read of `personsPlaces`: `keep` alone. macOS says it as every other name (a program that asks where it
 *  really is, as Node does, looks at each folder above it, which a closed folder refuses); elsewhere a closed folder is an empty one. */
export function chatReads(os: Os, userHome: string, keep: readonly string[], shared = tmpdir()): { denyRead: string[]; allowRead: string[] } {
  const places = personsPlaces(os, userHome);
  const kept = keep.filter((k) => places.some((p) => strictlyInside(k, p)));
  if (os === "macos") {
    // Apple's developer tools (`/usr/bin/git`, `python3`) keep one cache of their own, `xcrun_db…`, in the user's temp folder and complain at
    // every run without it; no other name there is open.
    const cache = xcrunCache(shared);
    const but = cache === undefined ? kept : [...kept, cache];
    return { denyRead: places.flatMap((p) => everythingBut(p, but.filter((k) => strictlyInside(k, p)), "darwin")).filter((r) => r !== `${cache}?*`), allowRead: [] };
  }
  return { denyRead: places, allowRead: [...kept] };
}

/** The sandbox of a chat's commands, over the one drawn from its session's fence. `temp`: the session's own temp folder. */
export function chatSandbox(drawn: SandboxSettingsConfig, o: ChatPlaces & { os: Os; temp?: string }): SandboxSettingsConfig {
  const fs = drawn.filesystem ?? {};
  // On Linux a program of MOSS's own starts inside the sandbox in front of the command, from wherever MOSS lies: in the home, for some.
  const own = o.os === "linux" ? innerShimPlaces() : [];
  const reads = chatReads(o.os, o.userHome, [...chatRoots(o), ...(o.temp === undefined ? [] : [o.temp]), ...o.programs, ...own]);
  return { ...drawn, filesystem: {
    ...fs, allowWrite: [o.folder],
    // Nothing else can be written, so of the places never to be written only a name that may lie in the folder counts.
    ...(fs.denyWrite === undefined ? {} : { denyWrite: fs.denyWrite.filter((d) => d.split("/").includes("**") || strictlyInside(d, o.folder)) }),
    denyRead: [...new Set([...(fs.denyRead ?? []), ...reads.denyRead])],
    ...(reads.allowRead.length === 0 ? {} : { allowRead: [...new Set([...(fs.allowRead ?? []), ...reads.allowRead])] }),
  } };
}

/** The variables by which a version manager's program finds its own folder when the home is another. */
const PROGRAM_HOMES: Readonly<Record<string, string>> = {
  RUSTUP_HOME: ".rustup", PYENV_ROOT: ".pyenv", RBENV_ROOT: ".rbenv", NODENV_ROOT: ".nodenv", ASDF_DATA_DIR: ".asdf", VOLTA_HOME: ".volta", MISE_DATA_DIR: ".local/share/mise",
};

/** The environment of a chat's commands: its folder is their home. */
export function chatEnv(env: Readonly<Record<string, string | undefined>>, o: ChatPlaces): Record<string, string | undefined> {
  const homes = Object.entries(PROGRAM_HOMES).flatMap(([name, rel]) => {
    const at = join(o.userHome, ...rel.split("/"));
    return o.programs.some((p) => p === at || strictlyInside(p, at)) ? [[name, at] as const] : [];
  });
  return { ...env, ...Object.fromEntries(homes), HOME: o.folder };
}

/** Why a chat's file tool may not take this call, or undefined: every path of it must really lie in one of `places`. */
export function chatFileRefusal(call: { tool_name?: unknown; tool_input?: unknown }, places: readonly string[], root: string): string | undefined {
  for (const { path } of filePathsOf(call, root, { relative: true })) {
    // (`~` is the chat's folder to its commands; a file tool is told the place itself.)
    if (/^~([\\/]|$)/.test(path) || windowsPathRefused(path, places) || !places.some((p) => reallyInside(path, p, root))) {
      return `${String(call.tool_name)} was not run: ${path} is outside this chat's folder, which is all it can see of the person's files, with any folder they add to the chat. If you need a file, ask them to send it, or to add its folder.`;
    }
  }
  return undefined;
}

/** `send_file` for a chat: the one other sessions have, for a file in the chat's folder. */
export function chatSendFile(o: { folder: string; checks: ReplyFilesDeps; record: SendFileToolDeps["record"] }): CoreToolDef {
  return sendFileTool({ checks: o.checks, record: o.record, resolve: async (given) => {
    if (chatFileRefusal({ tool_name: "Read", tool_input: { file_path: given } }, [o.folder], o.folder) !== undefined) return { refused: "It is outside this chat's folder." };
    return { place: { path: resolve(o.folder, given) }, picture: isPictureName(basename(given)) };
  } });
}

/** Whether a chat's request needs no question: a command, which its sandbox holds, or a change in its own folder or one added to it. */
export function freeInChat(effect: string, paths: readonly string[], folder: string, added: readonly string[] = []): boolean {
  if (effect === "execute") return true;
  return (effect === "edit" || effect === "read" || effect === "search") && paths.length > 0 && paths.every((p) => [folder, ...added].some((f) => reallyInside(p, f, folder)));
}

/** What `delete_file` does. `refused`: why a file of these places may not be changed after all (the person's rules). `forGood`: the person's
 *  yes to deleting for good in one added folder, asked once and kept for the chat by the caller. */
export async function chatDeletes(given: readonly string[], forGood: boolean, o: {
  folder: string; added: readonly string[]; trash: (path: string) => Promise<void>;
  refused: (path: string) => string | undefined; forGood: (added: string, paths: readonly string[]) => Promise<boolean>;
}): Promise<{ text: string; isError: boolean }> {
  const done: string[] = [];
  const not: string[] = [];
  const asks = new Map<string, { given: string; path: string }[]>();
  const gone = async (path: string) => rm(path, { recursive: true });
  const attempt = async (name: string, run: () => Promise<void>, else_: string) => { try { await run(); done.push(name); } catch { not.push(`${name}: ${else_}`); } };
  for (const name of given) {
    const path = resolve(o.folder, name);
    const root = [o.folder, ...o.added].find((f) => reallyInside(path, f, o.folder));
    if (root === undefined || path === root) { not.push(`${name}: ${root === undefined ? "it is outside this chat's folders" : "it is one of the chat's folders itself"}`); continue; }
    const why = o.refused(path);
    if (why !== undefined) { not.push(`${name}: ${why}`); continue; }
    if (await lstat(path).catch(() => undefined) === undefined) { not.push(`${name}: it isn't there`); continue; }
    if (!forGood) await attempt(name, () => o.trash(path), "it couldn't go to the trash, so it is still there; with for_good it is deleted instead");
    else if (root === o.folder) await attempt(name, () => gone(path), "it couldn't be deleted");
    else asks.set(root, [...(asks.get(root) ?? []), { given: name, path }]);
  }
  for (const [root, files] of asks) {
    const yes = await o.forGood(root, files.map((f) => f.path));
    for (const f of files) {
      if (yes) await attempt(f.given, () => gone(f.path), "it couldn't be deleted");
      else not.push(`${f.given}: the user didn't allow deleting for good; it is still there`);
    }
  }
  const lines = [...(done.length === 0 ? [] : [`${forGood ? "Deleted" : "Moved to the trash"}: ${done.join(", ")}.`]), ...(not.length === 0 ? [] : [`Not removed: ${not.join("; ")}.`])];
  return { text: lines.join("\n"), isError: done.length === 0 };
}

/** The most files one `delete_file` call takes. */
const DELETES_MAX = 100;

/** `delete_file`. Every chat has it from its start: a session's list of tools stays as it began, and a folder may be added later. */
export function chatDeleteTool({ remove }: Pick<ChatPlaces, "remove">): CoreToolDef | undefined {
  if (remove === undefined) return undefined;
  return {
    name: "delete_file",
    description: "Removes files or folders from the chat's folder or a folder the user added. They go to the user's trash, where they can be put back; with for_good they are deleted instead, which asks the user first in a folder they added. Use for_good only when they asked for that.",
    inputSchema: {
      type: "object",
      properties: {
        paths: { type: "array", items: { type: "string" }, minItems: 1, maxItems: DELETES_MAX, description: "The files or folders to remove." },
        for_good: { type: "boolean", description: "Delete them instead of moving them to the trash." },
      },
      required: ["paths"],
      additionalProperties: false,
    },
    async run(input) {
      const { paths, for_good } = (input ?? {}) as { paths?: unknown; for_good?: unknown };
      if (!Array.isArray(paths) || paths.length === 0 || paths.length > DELETES_MAX || !paths.every((p) => typeof p === "string" && p !== "")) {
        return { text: `delete_file takes paths: a list of at least one path, at most ${DELETES_MAX}.`, isError: true };
      }
      return remove(paths as string[], for_good === true);
    },
  };
}

/** What a chat's agent is told once after the person changed the folders added to it. */
export const chatFoldersLine = (added: readonly string[], os: Os): string => added.length === 0
  ? "[The user took back the folders they had added to this chat: it has its own folder only.]"
  : `[The user added these folders to this chat:\n${added.map((f) => `- ${f}`).join("\n")}\nRead and change files there with your file tools${chatHasCommands(os) ? "; commands can only read there" : ""}. To remove a file, use delete_file.]`;

/** Only what a chat adds to a session's policy: its writes are its folder's. (Its reads are drawn with its temp folder: `chatSandbox`.) */
export const chatPolicy = (policy: SandboxPolicy, folder: string): SandboxPolicy => ({ ...policy, allowWrite: [folder] });

/** What the agent is told of where it is, in place of a coding session's words. */
export function chatInstructions(o: { serverName: string; folder: string; os: Os; added?: readonly string[] }): string {
  const added = o.added ?? [];
  return [
    "You are talking with the user in MOSS, in a chat of its own. It need not be about code: answer the way the question asks for.",
    `The chat has a folder, ${o.folder}, which is empty at first. What the user sends you is put there, and what you make goes there.${added.length === 0 ? "" : ` They also added ${added.join(", ")}: read and change files there with your file tools${chatHasCommands(o.os) ? "; commands can only read there" : ""}.`} You can't see any other file of theirs; when you need one, ask them to send it, or to add its folder.`,
    chatHasCommands(o.os)
      ? "Commands run in that folder without asking, and have no internet: look things up with the web tools. Temporary files go in $TMPDIR."
      : "Windows can't limit commands to the chat's folders, so you can't run them in a chat at any level. If a command is needed, suggest a session in a folder.",
    "A message may start with a line like [Sent from Alpha (phone)]: it names the device the user wrote from. Keep answers short when that is a phone, and read \"here\" as that device.",
    "To show the person a file or a picture, call send_file.",
    `The MCP server "${o.serverName}" gives you Glossary, to look up and load the skills and tools MOSS's plugins offer you.`,
  ].join(" ");
}
