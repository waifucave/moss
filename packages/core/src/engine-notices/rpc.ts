// `notices.list`, `notices.seen`, `notices.dismiss` (protocol app area): the person's own window alone. The role list
// refuses every other role before dispatch (`roles: ["app"]`), `windowOnly` refuses the host (also an `app`, also the
// user), and `userOnly` refuses an app connection that isn't the user's; this checks the caller once more, so a
// handler wired to another door is still the person's.
import { APP_METHODS } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { isWindowConn } from "../ipc/moss";
import { handler, type MethodHandler } from "../rpc/handler";
import type { EngineNoticeStore } from "./store";

/** Who hears `notice_changed` (status quo, before the phone). */
export const noticeAudience = isWindowConn;

export function noticeMethods(o: { store: EngineNoticeStore }): Record<string, MethodHandler> {
  const M = APP_METHODS;
  const theWindow = (ctx: { caller: { kind: string; client?: string } }): void => {
    if (ctx.caller.kind !== "user" || ctx.caller.client !== "app") throw new ContractError("refused", "the engine's notices are for your own window only");
  };
  return {
    [M.noticesList.name]: handler(M.noticesList, (_p, ctx) => (theWindow(ctx), o.store.list())),
    [M.noticesSeen.name]: handler(M.noticesSeen, ({ id }, ctx) => (theWindow(ctx), { changed: o.store.seen(id) })),
    [M.noticesDismiss.name]: handler(M.noticesDismiss, ({ id }, ctx) => (theWindow(ctx), { changed: o.store.dismiss(id) })),
  };
}
