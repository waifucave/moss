// What a person is told of, and what ends, for the shell folders a bot is given with no card at fully automatic
// (`request-access.ts`): the engine's side of "a person can see these grants" (the screen that lists and revokes them is
// the apps lane's: `SandboxGrants.list` and `revoke`, `revokeShellFolder`).
//   * ONE NOTICE PER TURN: the folders a turn added are collected as they are given and said at the turn's end in one
//     plain sentence (`kind: shell-folders-given`, the bot named), never one notice per folder. The same sentence again
//     is the same notice, its count up (`engine-notices/store.ts`).
//   * A LAPSE, NOT A WAIT: the runtime takes a sandbox only when it opens (`BotSessionDriver`: one turn's), so a level lowered
//     in the middle of a turn would leave a no-card folder writable until the turn's end. The driver asks `lapsed` before
//     each shell command: the folders the open sandbox was drawn with (`drawn`) that no longer count at the level now
//     (a lower level, a revoke, a folder that stopped passing the never-list). The command is not run; the driver ends the
//     runtime's turn and goes on under the narrower sandbox.
import type { Level } from "@waifucave/moss-protocol";
import type { BotSessionContext } from "../bots/service";
import { plainOf } from "./strings";
import type { SandboxGrants } from "./sandbox-grants";

export interface ShellGrantWatchDeps {
  grants: Pick<SandboxGrants, "folders" | "list">;
  /** The session's level now (a routine's own, else its computer's). */
  levelOf: (ctx: BotSessionContext) => Level | undefined;
  notice: (n: { kind: string; text: string; where: { bot: string } }) => void;
}

/** The driver's side: what it calls at an open, before a shell command and at a turn's end. */
export interface ShellGrantWatch {
  /** A folder was given with no card in this turn. */
  granted(ctx: BotSessionContext, folder: string): void;
  /** The sandbox was just drawn for `ctx`'s runtime: the no-card folders in it. */
  drawn(ctx: BotSessionContext): void;
  /** The no-card folders the open sandbox holds that no longer count now (empty: none). */
  lapsed(ctx: BotSessionContext): string[];
  /** The turn ended: say what it added, once. */
  turnEnded(ctx: BotSessionContext): void;
}

/** The sentence a person reads. */
export function shellFoldersNotice(bot: string, folders: readonly string[]): string {
  const shown = folders.slice(0, 3).map((f) => plainOf(f)).join(", ");
  const more = folders.length > 3 ? ` and ${folders.length - 3} more` : "";
  return `${plainOf(bot)} was given write access for its shell commands to ${shown}${more}, with no card, because this environment is at fully automatic. It is for that one conversation only, and it ends when the level goes down.`;
}

export function shellGrantWatch(d: ShellGrantWatchDeps): ShellGrantWatch {
  const open = new Map<string, Set<string>>();
  const added = new Map<string, string[]>();
  const autoOf = (ctx: BotSessionContext) => d.grants.list(ctx.botId).filter((g) => g.how === "auto" && g.session === ctx.sessionId).map((g) => g.folder);
  return {
    granted(ctx, folder) {
      const l = added.get(ctx.sessionId) ?? [];
      if (!l.includes(folder)) l.push(folder);
      added.set(ctx.sessionId, l);
    },
    drawn(ctx) {
      const counted = new Set(d.grants.folders(ctx.sessionId, ctx.botId, d.levelOf(ctx)));
      open.set(ctx.sessionId, new Set(autoOf(ctx).filter((f) => counted.has(f))));
    },
    lapsed(ctx) {
      const held = open.get(ctx.sessionId);
      if (held === undefined || held.size === 0) return [];
      const counted = new Set(d.grants.folders(ctx.sessionId, ctx.botId, d.levelOf(ctx)));
      return [...held].filter((f) => !counted.has(f));
    },
    turnEnded(ctx) {
      const l = added.get(ctx.sessionId);
      added.delete(ctx.sessionId);
      if (l === undefined || l.length === 0) return;
      d.notice({ kind: "shell-folders-given", text: shellFoldersNotice(ctx.botId, l), where: { bot: ctx.botId } });
    },
  };
}
