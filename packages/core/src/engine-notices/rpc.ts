// `notices.list`, `notices.seen`, `notices.dismiss` (protocol app area): the person's own window and paired phone. The
// role list refuses every other role before dispatch (`roles: ["app", "remote"]`: never the web companion, a peer, a
// layer, a plugin host, the CLI or a bridge), `windowOnly` keeps the host (also an `app`, also the user) out of the `app`
// role's share, and `userOnly` refuses a caller that isn't the user's; this checks the caller once more, so a handler
// wired to another door is still the person's. A phone is the user on that device: `{ kind: "user", client: "ios" |
// "android" }`, the client taken from the device registry (`remoteClientOf`); the web companion is `client: "web"`.
import { APP_METHODS } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { isWindowConn, type MossConn } from "../ipc/moss";
import { handler, type MethodHandler } from "../rpc/handler";
import type { EngineNoticeStore } from "./store";

/** Who hears `notice_changed` (the daemon's `to:` for it): the person's window, and a paired phone's connection (role `remote`). */
export function noticeAudience(conn: Pick<MossConn, "role" | "program">): boolean {
  return isWindowConn(conn) || conn.role === "remote";
}

const OWN_CLIENTS: readonly string[] = ["app", "ios", "android"];

export function noticeMethods(o: { store: EngineNoticeStore }): Record<string, MethodHandler> {
  const M = APP_METHODS;
  const ownDevice = (ctx: { caller: { kind: string; client?: string } }): void => {
    if (ctx.caller.kind !== "user" || ctx.caller.client === undefined || !OWN_CLIENTS.includes(ctx.caller.client)) throw new ContractError("refused", "the engine's notices are for your own window and phone only");
  };
  return {
    [M.noticesList.name]: handler(M.noticesList, (_p, ctx) => (ownDevice(ctx), o.store.list())),
    [M.noticesSeen.name]: handler(M.noticesSeen, ({ id }, ctx) => (ownDevice(ctx), { changed: o.store.seen(id) })),
    [M.noticesDismiss.name]: handler(M.noticesDismiss, ({ id }, ctx) => (ownDevice(ctx), { changed: o.store.dismiss(id) })),
  };
}
