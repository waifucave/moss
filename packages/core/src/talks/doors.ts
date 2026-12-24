// The talks' doors (`service.ts`): the window's (`talk.open`, `talk.end`, `talk.list`, `talk.allow`) and the plugin's host half's (`talks.*`).
import { TALK_METHODS, type OpenTalk } from "@waifucave/moss-protocol";
import type { z } from "zod";
import { ContractError } from "../contracts/common";
import type { MossHandler } from "../ipc/moss";
import { listenerArg, stringArg, type ApiHandlers } from "../plugin-host/api/router";
import { handler, requireUser } from "../rpc/handler";
import type { Talks } from "./service";

const M = TALK_METHODS;

/** `allow`: writes the person's switch. */
export function talkMethods(talks: () => Talks, allow: (on: boolean) => Promise<void>): Record<string, MossHandler> {
  return {
    [M.talkOpen.name]: (conn, params) => handler(M.talkOpen, (p, ctx) => {
      const { device } = requireUser(ctx, "open a talk");
      const { environment, ...rest } = p as z.output<typeof M.talkOpen.params>;
      return { talk: talks().open({ ...rest, ...(environment !== undefined ? { environment } : {}), conn: conn.connId, ...(device !== undefined ? { device } : {}) }) };
    })(params, { caller: conn.caller }),
    [M.talkEnd.name]: (conn, params) => handler(M.talkEnd, ({ id, window, sleep }, ctx) => {
      requireUser(ctx, "end a talk");
      talks().end({ ...(id !== undefined ? { id } : {}), ...(window !== undefined ? { window } : {}), ...(sleep !== undefined ? { sleep } : {}) });
      return { ok: true as const };
    })(params, { caller: conn.caller }),
    [M.talkList.name]: (conn, params) => handler(M.talkList, () => ({ talks: talks().list(), on: talks().on }))(params, { caller: conn.caller }),
    [M.talkAllow.name]: (conn, params) => handler(M.talkAllow, async ({ on }, ctx) => {
      requireUser(ctx, "turn talks on or off");
      await allow(on);
      return { ok: true as const };
    })(params, { caller: conn.caller }),
  };
}

/** What a plugin that holds `user.send` does with a talk of its own; another plugin's it neither hears of nor reaches. */
export function talkApi(talks: () => Talks): ApiHandlers {
  return {
    "talks.say": (ctx, args) => {
      const id = stringArg(args, 0, "the talk", 64);
      const w = (typeof args[1] === "object" && args[1] !== null ? args[1] : {}) as { text?: unknown; cut?: unknown; through?: unknown };
      if (typeof w.text !== "string") throw new ContractError("invalid", "what was said is text");
      const c = (typeof w.cut === "object" && w.cut !== null ? w.cut : undefined) as { heard?: unknown; unheard?: unknown } | undefined;
      const v = (typeof w.through === "object" && w.through !== null ? w.through : undefined) as { asks?: unknown; said?: unknown } | undefined;
      return talks().say(ctx.pluginId, id, {
        text: w.text,
        ...(c === undefined ? {} : { cut: { ...(typeof c.heard === "string" ? { heard: c.heard } : {}), ...(typeof c.unheard === "string" ? { unheard: c.unheard } : {}) } }),
        ...(typeof v?.asks !== "string" ? {} : { through: { asks: v.asks, ...(typeof v.said === "string" ? { said: v.said } : {}) } }),
      });
    },
    "talks.close": (ctx, args) => { talks().close(ctx.pluginId, stringArg(args, 0, "the talk", 64)); },
    "talks.watch": (ctx, args) => {
      const listener = listenerArg<OpenTalk[]>(args, 0);
      let last = "";
      const tell = (): void => {
        const mine = talks().list(ctx.pluginId);
        const now = mine.map((t) => t.id).join();
        if (now !== last) { last = now; listener(mine); }
      };
      const off = talks().watch(tell);
      tell();
      return off;
    },
  };
}
