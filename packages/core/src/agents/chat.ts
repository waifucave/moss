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
// * **No card** for a command or a change in its folder, at every level but read-only (`freeInChat`). Everything else (a plugin's tool,
//   the computer) asks as in any session.
// * **On Windows a chat has no commands** (the owner, 2026-12-23): its sandbox can't keep them from the person's other files there yet.
import { constants } from "node:fs";
import { cp, lstat, mkdir, realpath } from "node:fs/promises";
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
export async function makeChatFolder(o: { mossHome: string; userHome: string }, session: string): Promise<string> {
  const folder = chatFolderOf(o.mossHome, session);
  const root = dirname(folder);
  if (outsideTestRoot(root)) throw new ContractError("refused", "A test may not make a chat's folder outside its own temp folder.");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const inHome = relative(await realpath(o.userHome), await realpath(root));
  if (inHome === "" || inHome.startsWith("..") || isAbsolute(inHome) || (await lstat(root)).isSymbolicLink()) throw new ContractError("refused", "This environment has no place for a chat's folder.");
  await mkdir(folder, { mode: 0o700 });
  return realpath(folder);
}

/** A chat's folder into another's, which is empty: as it is, a link staying a link. */
export const copyChatFolder = (from: string, to: string): Promise<void> => cp(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE });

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
}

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
  const reads = chatReads(o.os, o.userHome, [o.folder, ...(o.sent === undefined ? [] : [o.sent]), ...(o.temp === undefined ? [] : [o.temp]), ...o.programs, ...own]);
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
      return `${String(call.tool_name)} was not run: ${path} is outside this chat's folder, which is all it can see of the person's files. If you need a file, ask them to send it.`;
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

/** Whether a chat's request needs no question: a command, which its sandbox holds, or a change in its own folder. */
export function freeInChat(effect: string, paths: readonly string[], folder: string): boolean {
  if (effect === "execute") return true;
  return (effect === "edit" || effect === "read" || effect === "search") && paths.length > 0 && paths.every((p) => reallyInside(p, folder, folder));
}

/** Only what a chat adds to a session's policy: its writes are its folder's. (Its reads are drawn with its temp folder: `chatSandbox`.) */
export const chatPolicy = (policy: SandboxPolicy, folder: string): SandboxPolicy => ({ ...policy, allowWrite: [folder] });

/** What the agent is told of where it is, in place of a coding session's words. */
export function chatInstructions(o: { serverName: string; folder: string; os: Os }): string {
  return [
    "You are talking with the user in MOSS, in a chat of its own. It need not be about code: answer the way the question asks for.",
    `The chat has a folder, ${o.folder}, which is empty at first. What the user sends you is put there, and what you make goes there. You can't see any other file of theirs; when you need one, ask them to send it.`,
    chatHasCommands(o.os)
      ? "Commands run in that folder without asking, and have no internet: look things up with the web tools. Temporary files go in $TMPDIR."
      : "You can't run commands: chats have none on Windows yet. When something needs one, say so, and that a session in a folder of theirs can.",
    "A message may start with a line like [Sent from Alpha (phone)]: it names the device the user wrote from. Keep answers short when that is a phone, and read \"here\" as that device.",
    "To show the person a file or a picture, call send_file.",
    `The MCP server "${o.serverName}" gives you Glossary, to look up and load the skills and tools MOSS's plugins offer you.`,
  ].join(" ");
}
