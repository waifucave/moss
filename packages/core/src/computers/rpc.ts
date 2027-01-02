// Lane J's computers methods for the app, the CLI and layers (packages/protocol/src/computers.ts: `computer.list`,
// `computer.get`, `computer.setLevel`, `computer.rename`, `hold.list`), bound to the computer registry the node keeps
// (registry.ts). On a lone Mac the list is this computer; the others join it as their links come up. The server applies
// the allow lists and `userOnly` first; these check the caller again where they change something.
//
// * A level's lowering applies at once. A raise takes proof (§5.5, `LevelRaiseProof`): the user's own terminal
//   (`terminal`), or the approved card that binds `computer.setLevel` for this computer and level.
// * Another computer's level changes on that computer (§8.5): the registry sends a lowering there, and refuses a raise
//   that carries no answer signed for that computer's own card.
// * From another of the person's environments (`MethodContext.from`) the call is its own variant: this one's level, with no name (peers.ts).
import { COMPUTERS_EVENTS, COMPUTERS_METHODS, ERR, levelAbove, type ChangeResult } from "@waifucave/moss-protocol";
import type { Unsubscribe } from "../contracts/common";
import { levelRaiseCall, type ComputerRegistry } from "../contracts/computer-registry";
import { MethodError, handler, requireUser, type MethodContext, type MethodHandler } from "../rpc/handler";
import { mountStatusSource } from "../mount/mount-status";
import { shownCode } from "../approvals/strings";
import { verbs } from "../approvals/verbs";
import { boundCardRecord, type ApprovalBroker, type ApprovalRequest } from "../contracts/approval-broker";
import { noticeFolderName, type EngineNoticeStore } from "../engine-notices/store";

export interface ComputerMethodsDeps {
  registry: Pick<ComputerRegistry, "list" | "get" | "setLevel" | "rename" | "holds" | "userWorking">;
  approvals?: Pick<ApprovalBroker, "request" | "get">;
  /** This environment's own level, changed from another of the person's (peers.ts `levelAsked`). */
  fromThere?(params: unknown, from: string): Promise<ChangeResult>;
  /** A Windows holder's unchecked peer folders (peer-roots-windows.ts); elsewhere none. */
  peerFolders?: { unchecked(): readonly { path: string; why: string; at: number }[] | null; clearUnchecked(path: string): boolean };
  review?: { notices: Pick<EngineNoticeStore, "list" | "dismiss">; approvals: Pick<ApprovalBroker, "request"> };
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

/** A folder the person has checked on this Windows environment. */
export function reviewFolderCard(folder: string): ApprovalRequest {
  const title = "Have you checked this folder?";
  const line = "Commands from your other environments will be able to change files here again.";
  return {
    kind: "confirm", origin: "user", computers: [], computersOnly: { thisOnly: true }, effect: "other",
    words: { title, line, acts: ["paths"], labels: { paths: "Folder" } },
    fields: { title: { type: "text", text: title }, what: { type: "text", text: line }, paths: { type: "code", code: shownCode(folder) } },
    options: verbs("Allow changes", "Not now"),
  };
}

/** Only the notice id comes from the window. Match its display name to just one record, show the full folder on
 *  this environment's card, and apply the answer only while that same notice and record still stand. */
async function reviewFolder({ review, peerFolders }: ComputerMethodsDeps, id: string): Promise<{ cleared: boolean }> {
  const unavailable = () => new MethodError(ERR.INVALID_REQUEST, "MOSS couldn't match this notice to one unchecked folder. Check the list with moss device folders.");
  if (!review || !peerFolders) throw unavailable();
  const current = () => {
    const notice = review.notices.list().notices.find((n) => n.id === id && n.kind === "peer-folder-unchecked");
    const folder = notice?.where?.folder;
    if (!notice || !folder) throw unavailable();
    const matches = peerFolders.unchecked()?.filter((u) => noticeFolderName(u.path) === folder);
    if (matches?.length !== 1) throw unavailable();
    return { notice, record: matches[0]! };
  };
  const { notice, record } = current();
  const answer = await review.approvals.request(reviewFolderCard(record.path));
  if (!answer.allowed || answer.by !== "card") return { cleared: false };
  const now = current();
  if (now.notice.at !== notice.at || now.notice.count !== notice.count || now.record.at !== record.at || now.record.path !== record.path) throw unavailable();
  if (!peerFolders.clearUnchecked(record.path)) throw new MethodError(ERR.INVALID_REQUEST, "MOSS couldn't clear this folder.");
  review.notices.dismiss(id);
  return { cleared: true };
}

export function computerMethods(deps: ComputerMethodsDeps): Record<string, MethodHandler> {
  const M = COMPUTERS_METHODS;
  const { registry } = deps;
  const must = (name: string) => {
    const c = registry.get(name);
    if (!c) throw new MethodError(ERR.NOT_FOUND, `no environment ${name}`);
    return c;
  };
  const setLevel = handler(M.computerSetLevel, async (p, ctx): Promise<ChangeResult> => {
    requireUser(ctx, "change an environment's level");
    if (!("name" in p)) throw new MethodError(ERR.INVALID_PARAMS, "computer.setLevel names the environment");
    const c = must(p.name);
    if (levelAbove(p.level, c.level)) {
      if (!inTerminal(ctx)) {
        const broker = deps.approvals;
        if (!broker || p.level !== "automatic") throw new MethodError(ERR.INVALID_REQUEST, "This change needs an approval card.");
        if (c.link !== "self") {
          // The other environment requests and checks its own signed answer.
          await registry.setLevel(c.name, p.level);
          return { applied: true };
        }
        const binds = { computer: c.name, ...levelRaiseCall(c.name, p.level) };
        return new Promise<ChangeResult>((resolve, reject) => {
          void broker.request({
            kind: "change", change: "computer-level", origin: "user", computers: [binds.computer], effect: "other", binds,
            fields: { title: { type: "text", text: "Switch to Fully automatic?" }, computer: { type: "text", text: binds.computer } },
          }, { onCard: (card) => resolve({ applied: false, card }) }).then(async (decision) => {
            const record = boundCardRecord(broker, decision);
            if (!record) throw new MethodError(ERR.INVALID_REQUEST, "The level was not changed.");
            await registry.setLevel(binds.computer, binds.params.level, { via: "card", record });
            resolve({ applied: true });
          }).catch(reject);
        });
      }
      await registry.setLevel(c.name, p.level, { via: "terminal" });
      return { applied: true };
    }
    await registry.setLevel(c.name, p.level);
    return { applied: true };
  });
  const reviewing = new Map<string, Promise<{ cleared: boolean }>>();
  return {
    [M.computerList.name]: handler(M.computerList, () => ({ computers: registry.list() })),

    // This computer's live-folder mount, for the Settings row (per computer, never synced).
    [M.computersMountStatus.name]: handler(M.computersMountStatus, () => mountStatusSource.current?.get() ?? { status: "unsupported" as const, detail: "Live folders aren't set up on this environment." }),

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
    [M.computerPeerFoldersReview.name]: handler(M.computerPeerFoldersReview, ({ id }, ctx) => {
      if (ctx.from || ctx.caller.kind !== "user" || ctx.caller.client !== "app") throw new MethodError(ERR.UNAUTHORIZED, "Only your window on this environment can ask about this folder.");
      const pending = reviewing.get(id);
      if (pending) return pending;
      const answer = reviewFolder(deps, id).finally(() => reviewing.delete(id));
      reviewing.set(id, answer);
      return answer;
    }),

    // (What is refused there goes back whole: the card a raise takes is in it.)
    [M.computerSetLevel.name]: async (raw, ctx) => (ctx.from !== undefined && deps.fromThere !== undefined && requireUser(ctx, "change an environment's level") ? deps.fromThere(raw, ctx.from.device) : setLevel(raw, ctx)),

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
