// Lane J's computers methods for the app, the CLI and layers (packages/protocol/src/computers.ts: `computer.list`,
// `computer.get`, `computer.setLevel`, `computer.rename`, `hold.list`), bound to the computer registry the node keeps
// (registry.ts). On a lone Mac the list is this computer; the others join it as their links come up. The server applies
// the allow lists and `userOnly` first; these check the caller again where they change something.
//
// * A level's lowering applies at once. A raise takes proof (§5.5, `LevelRaiseProof`): the user's own terminal
//   (`terminal`), or the approved card that binds `computer.setLevel` for this computer and level. Lane C's broker
//   doesn't bind a card to a call yet, so a raise from anywhere but the terminal is refused for now, never applied.
// * Another computer's level changes on that computer (§8.5): the registry sends a lowering there, and refuses a raise
//   that carries no answer signed for that computer's own card.
// * A peer's own `computer.setLevel` (its level, with no name) rides the link (peers.ts), never this door.
import { COMPUTERS_EVENTS, COMPUTERS_METHODS, ERR, levelAbove, type ChangeResult } from "@waifucave/moss-protocol";
import type { Unsubscribe } from "../contracts/common";
import type { ComputerRegistry } from "../contracts/computer-registry";
import { MethodError, handler, requireUser, type MethodContext, type MethodHandler } from "../rpc/handler";
import { mountStatusSource } from "../mount/mount-status";

export interface ComputerMethodsDeps {
  registry: Pick<ComputerRegistry, "list" | "get" | "setLevel" | "rename" | "holds" | "userWorking">;
  /** A Windows holder's unchecked peer folders (peer-roots-windows.ts); elsewhere none. */
  peerFolders?: { unchecked(): readonly { path: string; why: string; at: number }[] | null; clearUnchecked(path: string): boolean };
}

/** The environments' events for the apps and the layers: one came, went or changed (its state, level or name), or left the tree. */
export function computersEvents(registry: Pick<ComputerRegistry, "watch">, emit: (event: { type: string; ts: number; [key: string]: unknown }) => void, now: () => number = Date.now): Unsubscribe {
  return registry.watch((c) => {
    if (c.type === "computer") emit({ type: COMPUTERS_EVENTS.computerChanged.type, ts: now(), computer: c.computer });
    else if (c.type === "removed") emit({ type: COMPUTERS_EVENTS.computerRemoved.type, ts: now(), name: c.name });
  });
}

/** The user in their own terminal (§5.1): a raise there needs no card. */
const inTerminal = (ctx: MethodContext): boolean => ctx.caller.kind === "user" && ctx.caller.client === "cli";

export function computerMethods(deps: ComputerMethodsDeps): Record<string, MethodHandler> {
  const M = COMPUTERS_METHODS;
  const { registry } = deps;
  const must = (name: string) => {
    const c = registry.get(name);
    if (!c) throw new MethodError(ERR.NOT_FOUND, `no environment ${name}`);
    return c;
  };
  return {
    [M.computerList.name]: handler(M.computerList, () => ({ computers: registry.list() })),

    // This computer's live-folder mount, for the Settings row (per computer, never synced).
    [M.computersMountStatus.name]: handler(M.computersMountStatus, () => mountStatusSource.current?.get() ?? { status: "unsupported" as const, detail: "Live folders aren't set up on this computer." }),

    [M.computerGet.name]: handler(M.computerGet, (p) => ({ computer: must(p.name) })),

    // Lane PW: the person's own terminal only (the server checks the role and `userOnly`; this checks the terminal again).
    [M.computerPeerFolders.name]: handler(M.computerPeerFolders, (_p, ctx) => {
      if (!inTerminal(ctx)) throw new MethodError(ERR.UNAUTHORIZED, "only the person's own terminal on this environment lists these folders");
      const list = deps.peerFolders === undefined ? [] : deps.peerFolders.unchecked();
      return { unchecked: (list ?? []).map((u) => ({ path: u.path, why: u.why, at: u.at })), readable: list !== null };
    }),
    [M.computerPeerFoldersClear.name]: handler(M.computerPeerFoldersClear, (p, ctx) => {
      if (!inTerminal(ctx)) throw new MethodError(ERR.UNAUTHORIZED, "only the person's own terminal on this environment clears these folders");
      return { cleared: deps.peerFolders?.clearUnchecked(p.path) ?? false };
    }),

    [M.computerSetLevel.name]: handler(M.computerSetLevel, async (p, ctx): Promise<ChangeResult> => {
      requireUser(ctx, "change an environment's level");
      if (!("name" in p)) throw new MethodError(ERR.INVALID_PARAMS, "computer.setLevel names the environment");
      const c = must(p.name);
      if (levelAbove(p.level, c.level)) {
        if (!inTerminal(ctx)) {
          throw new MethodError(ERR.INVALID_REQUEST, `raising ${c.name}'s level takes the user's answer on its card, which this version can't open yet: raise it from your terminal`);
        }
        await registry.setLevel(c.name, p.level, { via: "terminal" });
        return { applied: true };
      }
      await registry.setLevel(c.name, p.level);
      return { applied: true };
    }),

    [M.computerRename.name]: handler(M.computerRename, async (p, ctx): Promise<ChangeResult> => {
      requireUser(ctx, "rename an environment");
      await registry.rename(must(p.name).name, p.to);
      return { applied: true };
    }),

    [M.holdList.name]: handler(M.holdList, (p) => {
      const c = must(p.computer);
      return { holds: registry.holds(c.name), userWorking: registry.userWorking(c.name).length > 0 };
    }),
  };
}
