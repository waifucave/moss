// MOSS protocol area: computers and the folder tree (spec §9.1, §9.2). Owner: lane J (the computer registry, the
// tree, MCP tools across computers, cloud computers). Pinned by lane B at M0; spike S6 (mounts) is still running,
// so the tree's peer methods are the operations the `Tree` contract names, nothing about mounts.
//
// A computer is a device running moss-core. The bot sees one folder tree, `home/<Computer>/` per computer and
// `bots/<bot>/` for each bot; a call runs on the computer that holds its files, and a computer that is off answers
// "computer offline" at once. Holds, the user-working mark and `computers.control` are kept for opensky (§4, §9.2).
import { z } from "zod";
import { utf16 } from "./strings";
import {
  AnyPluginId, BotId, ChangeResult, ComputerName, DeviceId, Empty, FencingToken, Level, Ok, Os, SecretStoreView, SessionId, Timestamp, TreePath,
} from "./common";
import { Card, SignedCardAnswer } from "./approvals";
import { NOT_A_SETTING } from "./chat-reach";
import { coreEvent, defineEvent, defineMethod } from "./rpc";
import { SHELL_LINE_MAX } from "./shell-line";
import { CODING_METHODS } from "./coding-texts";
import { TAKE_OVER_METHODS } from "./take-over";
import { SETTINGS_LIST_EVENTS, SETTINGS_LIST_METHODS } from "./settings-list";

export const ComputerState = z.enum(["online", "offline", "asleep"]);

export const ComputerView = z.object({
  name: ComputerName,
  /** Old names, kept after a rename (§9.1). */
  aliases: z.array(ComputerName).max(32),
  device: DeviceId,
  os: Os,
  hasDisplay: z.boolean(),
  /** What kind of environment it is for agents: `desktop` (a MOSS or MOSS Code app is installed there, or one connected this run)
   *  or `headless` (an engine alone: a server, a VM). Said by the computer itself in its hello; absent from an older one, which reads
   *  as unknown. A string so that a later value never fails an older reader. */
  kind: utf16(32, 1).optional(),
  /** Installed ACP agents, by `agentBackends` id (§9.1, §9.3). */
  agents: z.array(utf16(128)).max(64),
  level: Level,
  state: ComputerState,
  /** How this computer reaches it. */
  link: z.enum(["self", "lan", "direct", "relay"]).optional(),
  isMain: z.boolean(),
  /** The command other apps on this computer use to reach MOSS (`moss task`, `moss mcp serve`): the engine's own home copy. Put in a plugin's answer on the answering engine's own row only; never in the registry, never synced, never in a hello. */
  command: utf16(1024, 1).optional(),
  /** Where it keeps its secrets, for Settings: a headless one may show the plaintext label (§8.5). */
  secrets: SecretStoreView.optional(),
  /** A cloud computer's VM (§9.2); its state lives in the registry, not in the plugin folder. */
  cloud: z.object({
    plugin: AnyPluginId,
    provider: utf16(128),
    size: utf16(128),
    region: utf16(128),
    vm: z.enum(["creating", "running", "resizing", "stopped", "deleting", "failed"]),
  }).optional(),
});
export type ComputerView = z.infer<typeof ComputerView>;

/** What a hold covers: a whole app, or one window of it (§9.2, the inherited held apps). */
export const HoldTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("app"), app: utf16(256, 1) }),
  z.object({ kind: z.literal("window"), app: utf16(256, 1), window: utf16(512, 1) }),
]);
export type HoldTarget = z.infer<typeof HoldTarget>;

export const HoldView = z.object({
  id: utf16(128, 1),
  computer: ComputerName,
  target: HoldTarget,
  /** The session acting, and the plugin that took the hold for it. */
  session: SessionId.optional(),
  pluginId: AnyPluginId,
  since: Timestamp,
});
export type HoldView = z.infer<typeof HoldView>;

/** A bot, a coding session or an agent that uses an app or the screen of this environment now: what the menu bar's sign stands for. */
export const AtWork = z.strictObject({
  /** The conversation, whose `session.interrupt` stops it wherever its turn runs. */
  session: SessionId,
  kind: z.enum(["sessions", "bots"]),
  /** The bot's name, or the session's title. */
  name: utf16(200, 1),
  /** The environment its turn runs on, when that is another one. */
  on: ComputerName.optional(),
  /** The app, by its name; left out for the whole screen. */
  app: utf16(80, 1).optional(),
  /** It only looks: it has not clicked or typed there. */
  looks: z.boolean(),
  /** The person pressed Stop and that environment couldn't be asked: its next act here is refused. */
  unreached: z.literal(true).optional(),
  since: Timestamp,
});
export type AtWork = z.infer<typeof AtWork>;

/** One that works with this environment's whole screen: its pictures, the person's own mouse and keyboard. An app used in the background isn't that. */
export const ScreenUse = z.object({
  session: SessionId,
  kind: z.enum(["sessions", "bots"]),
  /** The bot it is or works for. */
  bot: BotId.optional(),
  name: utf16(200, 1),
  /** When it first took the screen in this turn: the same for as long as the turn runs, also after a pause. */
  since: Timestamp,
});
export type ScreenUse = z.infer<typeof ScreenUse>;
const ScreenUses = {
  list: z.array(ScreenUse).max(256),
  /** The person's switch: the window that shows such a conversation goes small in a corner meanwhile. */
  small: z.boolean(),
};

/** One of MOSS's own windows on a computer, which a computer-use plugin must not act on (§5.5). */
export const MossWindow = z.object({
  id: utf16(128),
  x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative(),
  display: utf16(128).optional(),
});
export type MossWindow = z.infer<typeof MossWindow>;

export const FileStat = z.object({
  path: TreePath,
  type: z.enum(["file", "dir", "symlink", "other"]),
  size: z.number().int().nonnegative(),
  modifiedAt: Timestamp,
  executable: z.boolean(),
  /** Tree protocol 1.2: the file's id on its computer, stable for the file's life (a rename keeps it), different for
   *  every live file there; keyed by the holder's own secret, so no raw inode number crosses (the mount link, `mount.ts`). */
  id: z.string().regex(/^[1-9][0-9]{0,18}$/).optional(),
});
export type FileStat = z.infer<typeof FileStat>;

/** The most entries one `tree.walk` page carries, the most bytes one file brings inline, and the most inline bytes a page
 *  carries in all (the page ends early rather than pass it). */
export const TREE_WALK_MAX = 10_000;
export const TREE_WALK_INLINE_MAX = 64 * 1024;
export const TREE_WALK_INLINE_TOTAL = 4 * 1024 * 1024;
/** One entry of `tree.walk`: its stat; `data` (base64) for a small file read whole; `refused` when listed but not readable. */
export const TreeWalkEntry = FileStat.extend({ data: z.string().optional(), refused: z.literal(true).optional() });
export type TreeWalkEntry = z.infer<typeof TreeWalkEntry>;

export const GrepMatch = z.object({ path: TreePath, line: z.number().int().positive(), text: utf16(4000) });

/** Encodings a tree read or write carries. Bytes travel base64 on JSON-RPC; large files move on a link stream. */
export const TreeData = z.discriminatedUnion("encoding", [
  z.object({ encoding: z.literal("utf8"), text: z.string() }),
  z.object({ encoding: z.literal("base64"), data: z.string() }),
]);

/** What the caller saw at a path when it made the new text (`tree.write`'s `was`): nothing there, or a file of this size and time, or of these
 *  bytes. A MOSS from before it drops it and writes as it did. */
export const TreeWas = z.strictObject({
  absent: z.literal(true).optional(), size: z.number().int().nonnegative().optional(), modifiedAt: Timestamp.optional(), sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});
export type TreeWas = z.infer<typeof TreeWas>;

/** The most files one `tree.patch` changes (a card names every one of them), the most their paths add up to (characters, both ends of a move), and
 *  the most their texts before and after add up to (UTF-8 bytes): one link message, less room for the rest of the call. */
export const TREE_PATCH_FILES_MAX = 100;
export const TREE_PATCH_PATHS_MAX = 40_000;
export const TREE_PATCH_BYTES_MAX = 15 * 1024 * 1024;
/** One file of a patch: `was`, the whole text the caller read there (null: nothing), and `now`, what it becomes (null: removed). `from`: it comes
 *  from there, whose file goes, `was` that file's text. Whole texts, so the holder can check them, show the change and put them back. */
export const TreePatchChange = z.strictObject({ path: TreePath, was: z.string().nullable(), now: z.string().nullable(), from: z.strictObject({ path: TreePath, was: z.string() }).optional() })
  .refine((c) => (c.was !== null || c.now !== null) && (c.from === undefined || c.now !== null), { message: "a patch changes, adds, moves or removes each file it names" });
export type TreePatchChange = z.infer<typeof TreePatchChange>;

const Files = { roles: ["peer", "layer"] as const, capability: "files" };
export const TerminalId = utf16(128, 1).regex(/^[A-Za-z0-9._:-]+$/);
/** The most one `terminal.write` carries, in UTF-16 code units; a longer paste goes in pieces. */
export const TERMINAL_WRITE_MAX = 1_000_000;
/** The most bytes one `tool.input` carries (before base64); a larger write goes in several, in order. */
export const TOOL_INPUT_MAX_BYTES = 64 * 1024;
const TOOL_INPUT_BASE64_MAX = Math.ceil(TOOL_INPUT_MAX_BYTES / 3) * 4;
/** What a peer's tree call carries (review N2), as `tool.run` does: the calling session, the calling computer's level
 *  for it, and a signed answer bound to this call where the stricter level asks. A layer's call leaves them out; a
 *  receiver refuses a peer's write, remove or move that leaves out `level` (`invalid`). */
/** Who asked for the act a call belongs to, and in whose words: one short sentence for the receiver's reviewer, as the calling computer tells its own. Only read by
 *  that reviewer: never on a card, in a signed answer, in a log or kept. A MOSS from before it leaves it out and judges without it. */
export const ASKED_MAX = 4_000;
const Asked = utf16(ASKED_MAX, 1).optional();
const ViaPeer = {
  session: SessionId.optional(),
  level: Level.optional(),
  answer: SignedCardAnswer.optional(),
  /** The sending main's fencing token; a receiver refuses a stale one (`isStaleFence`). */
  fence: FencingToken.optional(),
  asked: Asked,
  /** Tree 1.2, a mount's change: the write grant it rides (`tree.grant`); judged by the grant, never by a card. */
  grant: utf16(64, 1).optional(),
};

/** `noFollow` on `tree.stat` and `tree.read` (lane J's `tree/nofollow.ts`, #225): the holder follows no link anywhere on
 *  the way, refusing one, and reads only a plain file whose opened handle is the path walked; for the user's own file
 *  viewers, where a runner may have left a link pointing anywhere. Sent only when true. It came with tree protocol 1.1:
 *  a holder on 1.0 would drop it and follow links, so a sender refuses it locally to such a peer (`unsupported`,
 *  `peerTakesTreeCall`) rather than trusting the peer. */
const NoFollow = z.boolean().optional();

/** The folder tree's protocol between computers, `major.minor`. A daemon names it in `peer.hello`'s `features` as
 *  `tree/<major>.<minor>` (`treeFeature`); a peer that names none speaks 1.0. 1.1 adds `noFollow`. 1.2 adds what a mount
 *  needs (`mount.ts`): `tree.writeAt`, `tree.create`, `tree.setattr`, `replace` on `tree.move`, `exact` on
 *  `tree.mkdir`, `kind` on `tree.remove`, `tree.walk`, and `id` in `FileStat`. 1.3: `tree.grant` takes a command's
 *  folders on one computer together (`folders`, one card and one answer for them all) and gives one grant per folder.
 *  1.4: `tree.grant` also takes one file's write (`file`, a plugin's pieced write): one card, one grant for that file
 *  and its temps beside it. 1.5: `tree.patch`. */
export const TREE_PROTOCOL = { major: 1, minor: 5 } as const;

/** The most folders one command's write grant names on one computer (`tree.grant`'s `folders`). */
export const TREE_GRANT_FOLDERS_MAX = 4;

/** The `peer.hello` feature naming a tree protocol version. */
export function treeFeature(v: { major: number; minor: number } = TREE_PROTOCOL): string {
  return `tree/${v.major}.${v.minor}`;
}

/** The tree protocol a peer's hello features name: the highest `tree/<major>.<minor>`, or 1.0 with none. */
export function treeProtocolOf(features: readonly string[] | undefined): { major: number; minor: number } {
  let best = { major: 1, minor: 0 };
  for (const f of features ?? []) {
    const m = /^tree\/(\d{1,4})\.(\d{1,4})$/.exec(f);
    if (!m) continue;
    const v = { major: Number(m[1]), minor: Number(m[2]) };
    if (v.major > best.major || (v.major === best.major && v.minor > best.minor)) best = v;
  }
  return best;
}

/** The tree protocol a call to a peer needs, from its method and params: 1.1 for `noFollow: true` on `tree.stat` or
 *  `tree.read`, else 1.0. */
export function treeCallNeeds(method: string, params: unknown): { major: number; minor: number } {
  const p = params as { noFollow?: unknown; replace?: unknown; exact?: unknown } | null;
  if (method === "tree.grant") return (params as { file?: unknown } | null)?.file !== undefined ? { major: 1, minor: 4 } : { major: 1, minor: 3 };
  if (method === "tree.patch") return { major: 1, minor: 5 };
  if (["tree.writeAt", "tree.create", "tree.setattr", "tree.walk", "tree.ungrant"].includes(method)) return { major: 1, minor: 2 };
  if ((params as { grant?: unknown } | null)?.grant !== undefined) return { major: 1, minor: 2 };
  if ((method === "tree.move" && p?.replace === true) || (method === "tree.mkdir" && p?.exact === true)) return { major: 1, minor: 2 };
  if (method === "tree.remove" && (p as { kind?: unknown } | null)?.kind !== undefined) return { major: 1, minor: 2 };
  const noFollow = (method === "tree.stat" || method === "tree.read") && p?.noFollow === true;
  return noFollow ? { major: 1, minor: 1 } : { major: 1, minor: 0 };
}

/** Whether a peer whose hello named `features` takes this call as meant: same major, at least the minor it needs. */
export function peerTakesTreeCall(method: string, params: unknown, features: readonly string[] | undefined): boolean {
  const need = treeCallNeeds(method, params);
  if (need.major === 1 && need.minor === 0) return true; // what every peer speaks
  const has = treeProtocolOf(features);
  return has.major === need.major && has.minor >= need.minor;
}

/** A peer asks the receiver to change its own level (levels per computer, J-M2): a lowering applies; a raise needs the
 *  user's answer signed for the receiver's own card (`levelRaiseCall`), or it is refused with `NeedsAnswer`. */
const PeerSetLevel = z.strictObject({ level: Level, answer: SignedCardAnswer.optional(), fence: FencingToken.optional() });

/** What a computer's live-folder mount is now (per computer, never synced): the Settings row for the shell mode reads it. */
export const MountStatusKind = z.enum(["off", "ready", "installing", "waiting-for-approval", "declined", "failed", "unsupported"]);
export type MountStatusKind = z.infer<typeof MountStatusKind>;
export const MountStatusView = z.object({ status: MountStatusKind, detail: utf16(500) });
export type MountStatusView = z.infer<typeof MountStatusView>;
export const COMPUTERS_METHODS = {
  // The one settings list (G1, settings-list.ts): read, its long choices, and one change on the environment that owns it.
  ...SETTINGS_LIST_METHODS,
  codingProjects: CODING_METHODS.projects, codingText: CODING_METHODS.text, codingSetText: CODING_METHODS.setText,
  ...TAKE_OVER_METHODS,
  computerList: defineMethod({
    name: "computer.list", owner: "J", roles: ["app", "cli", "remote", "layer"], capability: "computers.read",
    params: Empty, result: z.object({ computers: z.array(ComputerView) }),
    doc: "Every computer: its folders' owner, OS, display, agents, level and state (§9.1).",
  }),
  /** Whether any computer-use session is driving this computer right now (§5.5's answer gate: a sealed button's
   *  click counts only while no computer-use action runs). User and app only: no plugin asks. */
  computerActing: defineMethod({
    name: "computer.acting", owner: "J", roles: ["app"], userOnly: true,
    chat: "reads",
    params: Empty, result: z.object({ running: z.boolean(), session: SessionId.optional() }),
    doc: "Whether any computer-use session is acting on this computer now, with that session when one is.",  }),
  computerGet: defineMethod({
    name: "computer.get", owner: "J", roles: ["app", "cli", "remote", "layer"], capability: "computers.read",
    params: z.object({ name: ComputerName }), result: z.object({ computer: ComputerView }),
    doc: "One computer, by name or alias.",
  }),
  computerSetLevel: defineMethod({
    name: "computer.setLevel", owner: "J", roles: ["app", "cli", "remote", "peer"], userOnly: true, change: "sensitive",
    chat: { setting: "computer.level" },
    params: z.union([z.strictObject({ name: ComputerName, level: Level }), PeerSetLevel]),
    /** From a peer, only its own variant: `name` is refused (#179's review, S3). */
    roleParams: { peer: PeerSetLevel },
    result: z.union([ChangeResult, z.object({ applied: z.literal(true) })]),
    doc: "Changes a computer's approval level: a sealed card unless made in the user's own terminal (§5.5); from a peer, the receiver's own level.",
  }),
  computerRename: defineMethod({
    name: "computer.rename", owner: "J", roles: ["app", "cli"], userOnly: true, change: "core",
    chat: NOT_A_SETTING.noControl,
    params: z.object({ name: ComputerName, to: ComputerName }), result: ChangeResult,
    doc: "Renames a computer in the tree; the old name stays as an alias.",
  }),
  /** A Windows holder's folders that another computer's command left more in than MOSS could check (lane PW, the
   *  unchecked list in `<mossHome>/run/peer-roots.json`): no later peer call gets one until the person clears it, from
   *  their own terminal on this computer (`moss device folders`). Never a remote's or a peer's: this computer's own record. */
  computerPeerFolders: defineMethod({
    name: "computer.peerFolders", owner: "J", roles: ["cli"], userOnly: true,
    chat: "reads",
    params: Empty,
    result: z.object({ unchecked: z.array(z.object({ path: z.string(), why: z.string(), at: Timestamp })), readable: z.boolean() }),
    doc: "The folders here that other computers' commands get no access to until the person has looked (Windows).",
  }),
  computerPeerFoldersClear: defineMethod({
    name: "computer.peerFolders.clear", owner: "J", roles: ["cli"], userOnly: true, change: "sensitive",
    chat: NOT_A_SETTING.noControl,
    params: z.object({ path: utf16(4096, 1) }), result: z.object({ cleared: z.boolean() }),
    doc: "From the person's terminal: a folder they have looked at leaves the unchecked list (other computers' commands may write it again).",
  }),
  computerPeerFoldersReview: defineMethod({
    name: "computer.peerFolders.review", owner: "J", roles: ["app"], userOnly: true, windowOnly: true, change: "sensitive",
    chat: NOT_A_SETTING.noControl,
    params: z.object({ id: utf16(64, 1) }).strict(), result: z.object({ cleared: z.boolean() }),
    doc: "From a notice in this environment's own window, ask on a local card whether other environments may write to the folder again.",
  }),
  computersAtWork: defineMethod({
    name: "computers.atWork", owner: "J", roles: ["app"], userOnly: true,
    chat: "reads",
    params: Empty, result: z.object({ list: z.array(AtWork).max(256) }),
    doc: "Which bots, sessions and agents use an app or the screen of this environment now, for the menu bar's sign.",
  }),
  computersScreenUse: defineMethod({
    name: "computers.screenUse", owner: "J", roles: ["app"], userOnly: true,
    chat: "reads",
    params: Empty, result: z.object(ScreenUses),
    doc: "Who works with this environment's whole screen now, for the window that goes small in a corner meanwhile.",
  }),
  holdList: defineMethod({
    name: "hold.list", owner: "J", roles: ["app", "layer"], capability: "computers.control",
    params: z.object({ computer: ComputerName }), result: z.object({ holds: z.array(HoldView), userWorking: z.boolean() }),
    doc: "A computer's holds and its user-working mark.",
  }),
  // A computer-use plugin's own calls (taking and releasing holds, the user-working mark, a running action, where
  // MOSS's windows are) are plugin-API calls (`computers.takeHold`, `computers.releaseHold`,
  // `computers.setUserWorking`, `computers.setActionRunning`, `computers.mossWindows`), made through
  // `pluginHost.api` with the plugin id the host stamps (review S3). Their shapes are `HoldTarget`, `HoldView` and
  // `MossWindow` above.

  // The folder tree. Between computers (`peer`), and for plugins with `files`, inside the fence (§5.4, §9.1). The owner
  // decided there are no OS mounts: the holder's daemon serves the tree over the link, so this is the main path. A
  // peer's call carries `ViaPeer`: the receiver fences it as that session (`Caller` kind `peer`, never the user) and
  // judges writes, removes, moves, new folders and links at the stricter of its own level and `level`, as `tool.run`
  // (review N2). At "ask for risky actions" the receiver runs its own safety reviewer on the change, as it does for
  // its own sessions (ruling R1): only what the reviewer judges risky, or can't judge, needs `answer`.
  treeStat: defineMethod({
    name: "tree.stat", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, path: TreePath, noFollow: NoFollow }), result: z.object({ stat: FileStat.nullable() }),
    doc: "A path's type, size and time; null when it doesn't exist. `noFollow`: no link on the way is followed.",
  }),
  treeRead: defineMethod({
    name: "tree.read", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, path: TreePath, offset: z.number().int().nonnegative().optional(), length: z.number().int().positive().max(16 * 1024 * 1024).optional(), encoding: z.enum(["utf8", "base64"]).optional(), noFollow: NoFollow }),
    result: TreeData,
    doc: "Reads a file on the computer that holds it. `noFollow`: only a plain file reached without a link is read.",
  }),
  treeWrite: defineMethod({
    name: "tree.write", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, path: TreePath, data: TreeData, createDirs: z.boolean().optional(), executable: z.boolean().optional(), was: TreeWas.optional() }), result: Ok,
    doc: "Writes a file on the computer that holds it, inside the fence; `executable` sets its mode (a new file keeps it off). `was`: what the caller saw there; a file that is something else at the moment of the write is left as it is (conflict).",
  }),
  treeList: defineMethod({
    name: "tree.list", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, path: TreePath }), result: z.object({ entries: z.array(FileStat) }),
    doc: "A folder's entries.",
  }),
  treeRemove: defineMethod({
    name: "tree.remove", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, path: TreePath, recursive: z.boolean().optional(), kind: z.enum(["file", "dir"]).optional() }), result: Ok,
    doc: "Deletes a file or folder. `kind` (tree 1.2, a mount's unlink and rmdir): only that kind is removed; a file for `dir` is refused (ENOTDIR), a folder for `file` (EISDIR), judged on the holder.",
  }),
  treeMove: defineMethod({
    name: "tree.move", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, from: TreePath, to: TreePath, replace: z.boolean().optional() }), result: Ok,
    doc: "Moves within one computer; across computers the core copies, then deletes. `replace` (tree 1.2): an existing `to` of the same kind is replaced (a folder only when empty), as POSIX rename does.",
  }),
  treePatch: defineMethod({
    name: "tree.patch", owner: "J", roles: ["peer"],
    params: z.object({ ...ViaPeer, changes: z.array(TreePatchChange).min(1).max(TREE_PATCH_FILES_MAX) }), result: z.object({ already: z.boolean() }),
    doc: "Changes several files of this computer together (tree 1.5), all of them or none: each is fenced as its own write or removal is, one kept out refuses the whole and is named, each must still be what the caller read (`was`), and all are judged once, on one card that names every file and what happens to it. A write that fails, and a stop in the middle, put back what was there (after a stop, when this computer's engine starts again). `already`: every file stood there as asked and nothing was done, which is how a caller whose link was lost finds out.",
  }),
  // Tree protocol 1.2: what a mount needs (`mount.ts`), each judged and fenced as `tree.write` is.
  treeWriteAt: defineMethod({
    name: "tree.writeAt", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, path: TreePath, offset: z.number().int().nonnegative(), data: TreeData }), result: z.object({ stat: FileStat }),
    doc: "Writes bytes at an offset of an existing file (past the end: zeros in the gap); durable when answered.",
  }),
  treeCreate: defineMethod({
    name: "tree.create", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, path: TreePath, exclusive: z.boolean(), executable: z.boolean().optional() }), result: z.object({ stat: FileStat }),
    doc: "Makes an empty file in an existing folder; `exclusive`: refused (conflict) when the name is taken, else an existing file is kept as it is.",
  }),
  treeGrant: defineMethod({
    name: "tree.grant", owner: "J", roles: ["peer"],
    params: z.object({
      ...ViaPeer,
      /** The command's folders on this computer, each written whole (tree 1.3): different, none inside another (the
       *  holder refuses a list that repeats or nests one). */
      folders: z.array(TreePath).min(1).max(TREE_GRANT_FOLDERS_MAX).optional(),
      command: utf16(100_000, 1).optional(),
      /** Tree 1.4, instead of `folders` and `command`: one file's write in pieces (a plugin's), the file and the temps
       *  beside it; `createDirs`: the folders on the way are made as a write's are. */
      file: TreePath.optional(),
      createDirs: z.boolean().optional(),
      /** How long the command may run; the holder caps it (`MOUNT_GRANT_MAX_MS`). */
      ttlMs: z.number().int().positive().max(3_600_000).optional(),
    }).refine(
      (p) => (p.file === undefined ? p.folders !== undefined && p.command !== undefined && p.createDirs === undefined : p.folders === undefined && p.command === undefined),
      { message: "a grant is for a command's folders or for one file's write" },
    ),
    result: z.object({ grants: z.array(z.object({ grant: utf16(64, 1), folder: TreePath, expiresAt: Timestamp })).max(TREE_GRANT_FOLDERS_MAX) }),
    doc: "A mount's write grants (tree 1.3): writes under each of `folders` on this computer for the session's one command, judged once for them all as `tool.run` with that command would be judged running in each folder here (level, reviewer, or the person's signed yes to this computer's ONE card naming every folder). One grant per folder let; a folder the command running here would not be let write gets none, and with none let the call is refused. Refused for a read-only command (nothing to grant). Tree 1.4: with `file` instead, one file's write in pieces (a plugin's), judged as a write of that file is (level, reviewer, or the person's signed yes to this computer's card naming it); one grant for the file and its temps beside it, refused when the file has other names (hard links).",
  }),
  treeUngrant: defineMethod({
    name: "tree.ungrant", owner: "J", roles: ["peer"],
    params: z.object({ grant: utf16(64, 1), fence: FencingToken.optional() }), result: Ok,
    doc: "Ends a write grant at its command's end; only the computer it was given to can end it.",
  }),
  treeRenew: defineMethod({
    name: "tree.renew", owner: "J", roles: ["peer"],
    params: z.object({ grant: utf16(64, 1), session: SessionId, fence: FencingToken.optional() }),
    result: z.object({ expiresAt: Timestamp }),
    doc: "Extends a live command write grant whose command's background job still runs: asked by the computer and the session it was given to, it moves only the expiry, to now plus the holder's cap; the folder, the command and the level stay as granted, nothing is judged again and no card is shown. Any other grant (ended, expired, a file's, another computer's or session's) gets one refusal that doesn't say which. A computer whose MOSS predates it answers that it serves no `tree.renew`.",
  }),
  treeWalk: defineMethod({
    name: "tree.walk", owner: "J", ...Files,
    params: z.object({
      ...ViaPeer, path: TreePath, depth: z.number().int().min(1).max(64).optional(), cookie: utf16(64).optional(),
      limit: z.number().int().min(1).max(TREE_WALK_MAX).optional(), inlineMax: z.number().int().min(0).max(TREE_WALK_INLINE_MAX).optional(),
    }),
    result: z.object({ entries: z.array(TreeWalkEntry), cookie: utf16(64).optional() }),
    doc: "A folder's subtree, depth first in name order, to `depth`, paged: each entry's stat, and with `inlineMax` a small file's data. Every entry passes the read judge a single call would; one listed but not readable comes with `refused`, never data.",
  }),
  treeSetattr: defineMethod({
    name: "tree.setattr", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, path: TreePath, size: z.number().int().nonnegative().optional(), mtime: Timestamp.optional(), atime: Timestamp.optional(), executable: z.boolean().optional() }),
    result: z.object({ stat: FileStat }),
    doc: "Sets a file's size (truncate or extend with zeros), times and executable bit; a folder's times only.",
  }),
  treeGlob: defineMethod({
    name: "tree.glob", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, pattern: utf16(1024, 1), cwd: TreePath, limit: z.number().int().min(1).max(100_000).optional() }),
    result: z.object({ paths: z.array(TreePath), truncated: z.boolean() }),
    doc: "Finds files on the computer that holds `cwd`; only the results travel (§9.1).",
  }),
  treeGrep: defineMethod({
    name: "tree.grep", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, pattern: utf16(4096, 1), cwd: TreePath, glob: utf16(1024).optional(), ignoreCase: z.boolean().optional(), limit: z.number().int().min(1).max(100_000).optional() }),
    result: z.object({ matches: z.array(GrepMatch), truncated: z.boolean() }),
    doc: "Searches file contents on the computer that holds `cwd`.",
  }),
  treeMkdir: defineMethod({
    name: "tree.mkdir", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, path: TreePath, exact: z.boolean().optional() }), result: Ok,
    doc: "Makes a folder, and any missing above it, inside the fence. `exact` (tree 1.2): only this folder (its parent must exist), refused (conflict) when the name is taken.",
  }),
  treeReadlink: defineMethod({
    name: "tree.readlink", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, path: TreePath }), result: z.object({ target: utf16(4096) }),
    doc: "A link's target, as written in the link.",
  }),
  treeSymlink: defineMethod({
    name: "tree.symlink", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, path: TreePath, target: utf16(4096, 1) }), result: Ok,
    doc: "Makes a link at `path`; the holder's fence judges the link and, when it is followed, where it leads.",
  }),
  treeWatch: defineMethod({
    name: "tree.watch", owner: "J", ...Files,
    params: z.object({ ...ViaPeer, path: TreePath }), result: z.object({ watchId: utf16(128, 1) }),
    doc: "Watches a folder (a code session's, never a whole home): its changes come as `tree_changed` with this id.",
  }),
  treeUnwatch: defineMethod({
    name: "tree.unwatch", owner: "J", ...Files,
    params: z.object({ watchId: utf16(128, 1) }), result: Ok,
    doc: "Ends a watch; only the computer that started it can end it.",
  }),
  toolRun: defineMethod({
    name: "tool.run", owner: "J", roles: ["peer"],
    params: z.object({
      session: SessionId, callId: utf16(128, 1), epoch: z.number().int().nonnegative(),
      tool: utf16(256, 1), input: z.unknown(), asked: Asked,
      /** The calling computer's level for the call (the stricter of the computers it touches, §9.1). The receiver runs
       *  it at the stricter of this and its own level. At "ask for risky actions" the receiver's own reviewer judges
       *  it first (ruling R1); what the level would still ask about needs `answer`, a signed answer bound to this
       *  call, or the receiver shows its own card. */
      level: Level,
      answer: SignedCardAnswer.optional(),
    }),
    result: z.object({ output: z.unknown(), isError: z.boolean() }),
    doc: "Runs a tool call (Bash, a local MCP server's tool) on the computer that holds its folder; output streams as `tool_output`. A Bash input may carry `stdin: true` (the command's input stays open for `tool.input`) and `background: true` (no default timeout: it runs until it ends, is cancelled or the link to its caller drops). With `keep: true` beside `background` a lost link doesn't end it: its output is kept, and its caller reads on with `tool.follow`.",
  }),
  toolFollow: defineMethod({
    name: "tool.follow", owner: "J", roles: ["peer"],
    params: z.object({
      session: SessionId, callId: utf16(128, 1),
      /** The number (`tool_output`'s `n`) of the first piece of output the caller hasn't had. */
      next: z.number().int().nonnegative(),
    }),
    result: z.object({
      /** False: no such command is kept here (it was never started, was stopped, or MOSS was started again). */
      known: z.boolean(),
      pieces: z.array(z.object({ chunk: utf16(1_000_000), stream: z.enum(["stdout", "stderr"]) })).max(10_000).optional(),
      next: z.number().int().nonnegative().optional(),
      /** Characters of output that came out while nobody read and are no longer kept. */
      dropped: z.number().int().nonnegative().optional(),
      /** The command has ended, and `pieces` is all that was left: what `tool.run` would have answered. */
      end: z.object({ output: z.unknown(), isError: z.boolean() }).optional(),
    }),
    doc: "Reads on in a `tool.run` started with `keep: true` whose link was lost: what it printed since, and how it ended. Waits a while when there is nothing new. Only the computer and session that started the call can.",
  }),
  toolInput: defineMethod({
    name: "tool.input", owner: "J", roles: ["peer"],
    params: z.object({
      session: SessionId, callId: utf16(128, 1),
      /** Base64 of at most `TOOL_INPUT_MAX_BYTES` bytes for the running command's stdin. May be empty with `eof`. */
      data: utf16(TOOL_INPUT_BASE64_MAX),
      /** Close the command's stdin after this data. */
      eof: z.boolean().optional(),
    }),
    result: Ok,
    doc: "Gives a running `tool.run` call that was started with `stdin: true` more input (or ends its input); only the computer and session that started the call can.",
  }),
  computersMountStatus: defineMethod({
    name: "computers.mountStatus", owner: "J", roles: ["app", "cli", "remote"], capability: "computers.read",
    params: Empty, result: MountStatusView,
    doc: "This computer's live-folder mount: off (the mode is attached and no by-folder session needs it), ready, installing, waiting-for-approval (Windows: the WinFsp prompt is up), declined, failed or unsupported, with one plain sentence. Per computer, never synced; read it when the page opens, then follow `computers_mount_changed`.",
  }),
  toolCancel: defineMethod({
    name: "tool.cancel", owner: "J", roles: ["peer"],
    params: z.object({ callId: utf16(128, 1), session: SessionId.optional() }), result: Ok,
    doc: "Cancels a running call; if the link is down, the holding computer stops it when the link returns (§6.4).",
  }),

  // The direct path between computers (J-M1's S1): the destination's holder takes the files straight from the source's
  // over one link stream. The caller asks `tree.receive` of the destination; the destination opens a `tree.send`
  // stream (priority `files`, meta `TreeSendMeta`) to the source, which sends the entries in order; once they are in
  // place the destination tells the source `tree.sent`, and a move's source removes what it sent. Each holder judges
  // the whole operation once, before anything lands (`tree.judge` asks first and spends no answer). One card names both
  // computers and the whole move or copy (ruling R15): its single signed answer binds the full description, each holder
  // checks it against its own rebuilt card, and a holder whose own rule is stricter (read-only) still refuses.
  treeJudge: defineMethod({
    name: "tree.judge", owner: "J", roles: ["peer"],
    params: z.object({ from: TreePath, to: TreePath, move: z.boolean(), role: z.enum(["source", "destination"]), session: SessionId.optional(), level: Level, fence: FencingToken.optional(), asked: Asked }),
    result: Ok,
    doc: "Whether this holder would take its part of a move or copy at this level; refused with `NeedsAnswer` when the user's answer would lift it.",
  }),
  treeReceive: defineMethod({
    name: "tree.receive", owner: "J", roles: ["peer"],
    params: z.object({
      from: TreePath, to: TreePath, move: z.boolean(), session: SessionId.optional(), level: Level, fence: FencingToken.optional(),
      /** The one signed answer for the whole operation (R15): its card binds `tree.transfer` (`TreeTransferParams`, with
       *  `operation`, `from`, `to`, `source` and `destination`), and each holder checks it against its own card. */
      answer: SignedCardAnswer.optional(),
    }),
    result: z.object({ files: z.number().int().nonnegative(), bytes: z.number().int().nonnegative(), kept: z.number().int().nonnegative() }),
    doc: "Makes this computer the destination of a move or copy from another: it takes the files over `tree.send` and renames them into place, never over something there. `kept`: a move's entries that changed at the source meanwhile, and stay there too.",
  }),
  treeSent: defineMethod({
    name: "tree.sent", owner: "J", roles: ["peer"],
    params: z.object({ sendId: utf16(128, 1) }), result: z.object({ kept: z.number().int().nonnegative() }),
    doc: "The destination has the files in place: a move's source removes what it sent, keeping what changed meanwhile.",
  }),

  // Holds on another computer's screen live on that computer (J-M1 review minor 4): its registry decides, with its own
  // user-working marks, and a dropped link lets go of every hold the other computer took there.
  computerTakeHold: defineMethod({
    name: "computer.takeHold", owner: "J", roles: ["peer"],
    params: z.object({ target: HoldTarget, pluginId: AnyPluginId, session: SessionId.optional() }), result: z.object({ hold: HoldView }),
    doc: "Takes a hold on the receiver's own screen, for the calling computer's session.",
  }),
  computerReleaseHold: defineMethod({
    name: "computer.releaseHold", owner: "J", roles: ["peer"],
    params: z.object({ id: utf16(128, 1) }), result: Ok,
    doc: "Lets go of a hold the calling computer took here.",
  }),
  computerReleaseSession: defineMethod({
    name: "computer.releaseSession", owner: "J", roles: ["peer"],
    params: z.object({ session: SessionId }), result: z.object({ released: z.number().int().nonnegative() }),
    doc: "Lets go of every hold the calling computer took here for one session, at its turn's end.",
  }),
  computerHolds: defineMethod({
    name: "computer.holds", owner: "J", roles: ["peer"],
    params: Empty, result: z.object({ holds: z.array(HoldView), userWorking: z.boolean() }),
    doc: "The receiver's holds and whether the user is working there.",
  }),

  // MCP across computers (J-M2): a tool call on another computer is `tool.run` with `mcp__<server>__<tool>`, judged there
  // (R1); `mcp.mirror` installs a server there.
  mcpMirror: defineMethod({
    name: "mcp.mirror", owner: "J", roles: ["peer"],
    params: z.object({ server: utf16(256, 1), config: z.unknown(), session: SessionId.optional(), level: Level, answer: SignedCardAnswer.optional() }),
    result: Ok,
    doc: "Installs an MCP server on the receiver: always the user's answer for its own card, bound to the server and its config, whatever the levels, since a server runs commands.",
  }),

  // Terminals (lane F's request; lane J's PTY): the user's own terminals in the panel. A layer needs `terminal`, which
  // any plugin may ask for (the owner, 2026-11-15), and whose OK warns that it runs commands as the user outside
  // MOSS's sandbox. What a `write` carries is what lane E's runtime derived from trusted input events in the
  // terminal panel (a key press's bytes; a paste through the paste door, which brackets it and asks before one of more
  // than one line) for the bundled panel; the daemon can't check that, which is why the card's line says it plainly.
  terminalOpen: defineMethod({
    name: "terminal.open", owner: "J", roles: ["app", "layer", "peer", "remote"], capability: "terminal",
    // The session supplies the folder. The phone cannot choose a path, level or peer answer.
    roleParams: { remote: z.strictObject({ computer: ComputerName, session: SessionId, cols: z.number().int().min(2).max(1000), rows: z.number().int().min(1).max(1000) }) },
    params: z.union([
      z.object({
        computer: ComputerName,
        /** A folder in the tree on that computer; its home folder when left out. */
        cwd: TreePath.optional(),
        /** The session it belongs to, which shows it in its panel. */
        session: SessionId.optional(),
        cols: z.number().int().min(2).max(1000),
        rows: z.number().int().min(1).max(1000),
      }),
      /** A peer opens one on the receiver, fenced at `cwd` and judged as `tool.run` is: an interactive shell has
       *  nothing for a reviewer to read, so below `automatic` it takes the user's answer bound to `terminal.open`
       *  with its folder (R1). */
      z.object({
        cwd: TreePath,
        cols: z.number().int().min(2).max(1000),
        rows: z.number().int().min(1).max(1000),
        session: SessionId.optional(), level: Level, answer: SignedCardAnswer.optional(),
      }),
    ]),
    result: z.object({ terminalId: TerminalId }),
    doc: "Opens a terminal on a computer, in the user's shell; its output streams as `terminal_output`. A computer at read-only never opens one for a plugin (`refused`).",
  }),
  terminalJoin: defineMethod({
    name: "terminal.join", owner: "J", roles: ["app", "layer", "remote"], capability: "terminal",
    // A phone leaving the screen stops receiving bytes without ending a shell on the environment.
    params: z.object({ session: SessionId, terminalId: TerminalId, watch: z.boolean().optional() }),
    result: z.object({ data: utf16(1_000_000), exited: z.object({ code: z.number().int().nullable() }).optional() }),
    doc: "Shows a terminal tab the session's agent opened (`SessionView.terminals`): what it said so far, and from then on its output as `terminal_output`; the person types into it, stops it and closes it by the calls their own terminals take.",
  }),
  terminalRunLine: defineMethod({
    name: "terminal.runLine", owner: "J", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: z.object({
      session: SessionId,
      /** The agent's reply it stands in, by its event, and where in that reply's text its block begins. */
      seq: z.number().int().nonnegative(), at: z.number().int().nonnegative(),
      /** The line as the block shows it: run only when it is the one that stands there (`shellLineAt`). */
      line: utf16(SHELL_LINE_MAX, 1),
    }),
    result: z.object({ terminalId: TerminalId }),
    doc: "Runs a shell command an agent wrote in a block of its own, at the person's press: in a terminal tab beside the session (`SessionView.terminals`, `line`), in the person's shell and the session's folder. Pressed again once it has ended, it runs in the same tab.",
  }),
  terminalWrite: defineMethod({
    name: "terminal.write", owner: "J", roles: ["app", "layer", "peer", "remote"], capability: "terminal",
    roleParams: { remote: z.strictObject({ terminalId: TerminalId, session: SessionId, data: utf16(64 * 1024), paste: z.boolean().optional() }) },
    params: z.object({
      terminalId: TerminalId,
      data: utf16(TERMINAL_WRITE_MAX),
      /** A paste, whole, through the paste door: already bracketed (`ESC[200~` … `ESC[201~`) when the program turned
       *  bracketed paste on, and confirmed by the user when it holds more than one line. */
      paste: z.boolean().optional(),
      /** A peer's call: the session the terminal was opened for. */
      session: SessionId.optional(),
    }),
    result: Ok,
    doc: "What lane E's runtime derived from the user's key presses or a paste in the terminal panel.",
  }),
  terminalResize: defineMethod({
    name: "terminal.resize", owner: "J", roles: ["app", "layer", "peer", "remote"], capability: "terminal",
    roleParams: { remote: z.strictObject({ terminalId: TerminalId, session: SessionId, cols: z.number().int().min(2).max(1000), rows: z.number().int().min(1).max(1000) }) },
    params: z.object({ terminalId: TerminalId, cols: z.number().int().min(2).max(1000), rows: z.number().int().min(1).max(1000), session: SessionId.optional() }),
    result: Ok,
    doc: "The terminal's new size in cells.",
  }),
  terminalClose: defineMethod({
    name: "terminal.close", owner: "J", roles: ["app", "layer", "peer", "remote"], capability: "terminal",
    roleParams: { remote: z.strictObject({ terminalId: TerminalId, session: SessionId }) },
    params: z.object({ terminalId: TerminalId, session: SessionId.optional() }), result: Ok,
    doc: "Ends the terminal's shell and closes it.",
  }),
} as const;

export const MountStatusChangedEvent = coreEvent("computers_mount_changed", { status: MountStatusKind, detail: utf16(500) });
export const ComputerChangedEvent = coreEvent("computer_changed", { computer: ComputerView });
export const ComputerRemovedEvent = coreEvent("computer_removed", { name: ComputerName });
export const HoldsChangedEvent = coreEvent("holds_changed", { computer: ComputerName, holds: z.array(HoldView), userWorking: z.boolean() });
export const AtWorkChangedEvent = coreEvent("computers_at_work_changed", { list: z.array(AtWork).max(256) });
export const ScreenUseChangedEvent = coreEvent("computers_screen_use_changed", ScreenUses);
export const ActionRunningEvent = coreEvent("action_running", { computer: ComputerName, running: z.boolean() });
export const ToolOutputEvent = coreEvent("tool_output", { callId: utf16(128, 1), session: SessionId.optional(), chunk: utf16(1_000_000), stream: z.enum(["stdout", "stderr"]), /** Which piece this is, from 0, of a command started with `keep: true`. */ n: z.number().int().nonnegative().optional() });

/** What a refusal carries when the user's answer would lift it (ruling R1): the holder's own card for the call, for the
 *  calling computer to show on any of the user's devices; the signed answer then travels with the call again. In a
 *  JSON-RPC error's `data.detail`, with `data.code` `refused`. */
export const NeedsAnswer = z.object({
  needsAnswer: z.literal(true),
  computer: ComputerName,
  method: utf16(128, 1),
  card: Card.pick({ kind: true, change: true, binds: true, fields: true, options: true, children: true }).optional(),
});
export type NeedsAnswer = z.infer<typeof NeedsAnswer>;

/** A `tree.send` stream's meta (the direct path): what the source is to send, and the operation's one answer. */
export const TreeSendMeta = z.object({ from: TreePath, to: TreePath, move: z.boolean(), session: SessionId.optional(), level: Level, answer: SignedCardAnswer.optional() });
export type TreeSendMeta = z.infer<typeof TreeSendMeta>;
export const TreeChangedEvent = coreEvent("tree_changed", {
  watchId: utf16(128, 1),
  /** The tree paths that changed, coalesced. */
  paths: z.array(TreePath).max(10_000).optional(),
  /** The holder's watch dropped and came back: list the folder again. */
  resync: z.boolean().optional(),
});
/** Where a computer's part of the tree lives (lane J's `TreeRoots`). */
export const TreeRoots = z.object({
  home: utf16(4096, 1),
  botsRoot: utf16(4096, 1).optional(),
  os: Os,
  /** The bots this computer runs, whose `bots/<bot>/` lives here. */
  bots: z.array(BotId).max(1024).optional(),
});
export const ComputerHelloEvent = coreEvent("computer_hello", {
  name: ComputerName,
  os: Os,
  hasDisplay: z.boolean(),
  agents: z.array(utf16(128)).max(64),
  level: Level,
  tree: TreeRoots,
});
export const TerminalOutputEvent = coreEvent("terminal_output", { terminalId: TerminalId, data: utf16(1_000_000), exited: z.object({ code: z.number().int().nullable() }).optional(), pipes: z.literal(true).optional() });

export const COMPUTERS_EVENTS = {
  ...SETTINGS_LIST_EVENTS,
  mountStatusChanged: defineEvent({
    type: "computers_mount_changed", owner: "J", roles: ["app", "cli", "remote"], capability: "computers.read", schema: MountStatusChangedEvent,
    fixture: { type: "computers_mount_changed", ts: 1781270000000, status: "waiting-for-approval", detail: "Windows is asking for your OK to add the file system the live folders use." },
    doc: "This computer's live-folder mount changed state (its Settings row follows it; nothing polls).",
  }),
  computerChanged: defineEvent({
    type: "computer_changed", owner: "J", roles: ["app", "cli", "remote", "layer"], capability: "computers.read", schema: ComputerChangedEvent,
    fixture: { type: "computer_changed", ts: 1781270000000, computer: { name: "Desktop1", aliases: ["Gaming-PC"], device: "d1sk7t0p3a5b7c9d1e3f5a7b9c1d3e5f", os: "windows", hasDisplay: true, agents: ["claude-code", "codex"], level: "ask-risky", state: "online", link: "lan", isMain: false, secrets: { backend: "encrypted-file", keySource: "credential-manager", plaintext: false, state: "unlocked" } } },
    doc: "A computer was added or changed state, level or name.",
  }),
  computerRemoved: defineEvent({
    type: "computer_removed", owner: "J", roles: ["app", "cli", "remote", "layer"], capability: "computers.read", schema: ComputerRemovedEvent,
    fixture: { type: "computer_removed", ts: 1781270000000, name: "Desktop1" },
    doc: "A computer left the tree.",
  }),
  holdsChanged: defineEvent({
    type: "holds_changed", owner: "J", roles: ["app", "layer"], capability: "computers.control", schema: HoldsChangedEvent,
    fixture: { type: "holds_changed", ts: 1781270000000, computer: "Studio", holds: [{ id: "h_1", computer: "Studio", target: { kind: "window", app: "com.apple.Safari", window: "Checkout" }, session: "s_alpha", pluginId: "opensky", since: 1781269990000 }], userWorking: false },
    doc: "A computer's holds or user-working mark changed.",
  }),
  atWorkChanged: defineEvent({
    type: "computers_at_work_changed", owner: "J", roles: ["app"], schema: AtWorkChangedEvent,
    fixture: { type: "computers_at_work_changed", ts: 1781270000000, list: [{ session: "s_alpha", kind: "bots", name: "Alpha", app: "Notes", looks: false, since: 1781269990000 }] },
    doc: "A bot, a session or an agent began or ended using an app or the screen of this environment, or went to another app: the whole list.",
  }),
  screenUseChanged: defineEvent({
    type: "computers_screen_use_changed", owner: "J", roles: ["app"], schema: ScreenUseChangedEvent,
    fixture: { type: "computers_screen_use_changed", ts: 1781270000000, list: [{ session: "s_alpha", kind: "bots", bot: "alpha", name: "Alpha", since: 1781269990000 }], small: true },
    doc: "A bot, a session or an agent took this environment's whole screen or let it go: everyone who has it now.",
  }),
  actionRunning: defineEvent({
    type: "action_running", owner: "J", roles: ["app"], schema: ActionRunningEvent,
    fixture: { type: "action_running", ts: 1781270000000, computer: "Studio", running: true },
    doc: "A computer-use action started or ended on a computer; the app counts no card click meanwhile.",
  }),
  toolOutput: defineEvent({
    type: "tool_output", owner: "J", roles: ["peer"], schema: ToolOutputEvent, transient: true,
    fixture: { type: "tool_output", ts: 1781270000000, callId: "call_1", chunk: "On branch main\n", stream: "stdout" },
    doc: "A running `tool.run` call's output, back to the computer running the session.",
  }),
  treeChanged: defineEvent({
    type: "tree_changed", owner: "J", roles: ["peer"], schema: TreeChangedEvent, transient: true,
    fixture: { type: "tree_changed", ts: 1781270000000, watchId: "w_1", paths: ["home/Studio/project/a.ts"] },
    doc: "A watched folder's changes, from the computer that holds it to the one that watches (`tree.watch`).",
  }),
  computerHello: defineEvent({
    type: "computer_hello", owner: "J", roles: ["peer"], schema: ComputerHelloEvent,
    fixture: { type: "computer_hello", ts: 1781270000000, name: "Studio", os: "macos", hasDisplay: true, agents: ["claude-code"], level: "ask-risky", tree: { home: "/Users/me", botsRoot: "/Users/me/.moss/bots", os: "macos", bots: ["alpha"] } },
    doc: "A computer introduces itself to a peer when a link opens and when it changes: its name, level, agents and where its part of the tree lives.",
  }),
  terminalOutput: defineEvent({
    type: "terminal_output", owner: "J", roles: ["app", "layer", "peer", "remote"], capability: "terminal", schema: TerminalOutputEvent, transient: true,
    fixture: { type: "terminal_output", ts: 1781270000000, terminalId: "term_1", data: "$ " },
    doc: "A terminal's output; `exited` once its shell ends; `pipes` once when its shell runs on pipes instead of a console (Windows without its pseudo-console helper), for the panel to say so.",
  }),
} as const;
