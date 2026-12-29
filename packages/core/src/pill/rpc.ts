// `user.send` (packages/protocol/src/app.ts): the user's own words from the Dispatch pill, which the app's main process
// carries for a `moss` surface's `useUserSend` inside the key press or click that sent (#179's review, S2). Owner:
// lane G. The protocol lets only the `app` role call it, and only as the user (`userOnly`); the handler checks the
// caller again, since a plugin's or a bot's call must never count as the user's (§3.1, §9.1).
//
// To a bot or a session, it is the user's message exactly as the composer sends it: the same `session.stageImage` and
// `session.send` handlers (lane D's), so a bot asleep, an update closing the daemon, a bot not installed or a session
// on another computer refuse the same way. Its pictures are staged first, each named in the text as `[Image #n]`.
// A message target receives the words through its declared handler in the plugin host,
// as the plugin's own: the call is the plugin's, never the user's, so nothing it does with them counts as the user.
import { APP_METHODS, MOSS_ERR, ERR, FILE_REFERENCE_INVALID } from "@waifucave/moss-protocol";
import { spotInfo } from "@waifucave/moss-plugin-sdk";
import type { PluginHost } from "../contracts/plugin-host";
import type { PluginRegistry } from "../contracts/plugin-registry";
import { ContractError } from "../contracts/common";
import { MethodError, handler, requireUser, type MethodHandler } from "../rpc/handler";
import { mainSessionIdFor } from "../sessions/ids";
import { attachFilesForBot, withFileMarks, type AttachFilesDeps } from "./attach-files";

const M = APP_METHODS;

export interface UserSendMethodsDeps {
  /** Which session is a bot's one conversation. */
  bots: {
    has(id: string): boolean;
    mainSession(id: string): string;
    /** A record bot listed before its conversation's copy is here, and the bounded wait for that copy (`BotService`). */
    awaitingBot?(id: string): boolean;
    awaitConversation?(session: string): Promise<void>;
  };
  /** Lane D's handlers (`sessionsMethods`): `session.send` and `session.stageImage`. */
  sessions: Readonly<Record<string, MethodHandler>>;
  /** The session host's record of a user message by its `clientMessageId` (`DurableSessionHost.sentAs`): a resend
   *  with pictures returns the first one's `seq` without staging them again. Absent, every send stages. */
  sentAs?: (session: string, clientMessageId: string) => { seq: number } | undefined;
  /** The UI entries that accept messages and the host that runs their plugins' handlers. Absent, a
   *  send to an entry is refused as not installed. */
  targets?: { registry: Pick<PluginRegistry, "entries">; host: Pick<PluginHost, "invoke"> };
  /** Where a bot's files are looked at and kept (`attach-files.ts`). Absent, a send with files is refused. */
  files?: AttachFilesDeps;
}

/** An active message target by its ref (`<plugin-id>#<entry-id>`), with its handler's name. */
function targetEntry(registry: Pick<PluginRegistry, "entries">, ref: string): { pluginId: string; handler: string } | undefined {
  for (const c of registry.entries("ui")) {
    const v = c.value as { spot?: unknown; handler?: unknown };
    if (c.state !== "active" || typeof v.spot !== "string" || !spotInfo(v.spot)?.acceptsText || typeof v.handler !== "string") continue;
    if (`${c.pluginId}#${c.entryId ?? ""}` === ref) return { pluginId: c.pluginId, handler: v.handler };
  }
  return undefined;
}

/** The text with an `[Image #n]` for each picture it doesn't name yet, as `session.send` asks. */
export function withImageMarks(text: string, count: number): string {
  let out = text;
  for (let n = 1; n <= count; n++) if (!out.includes(`[Image #${n}]`)) out = `${out}${out.length > 0 && !/\s$/.test(out) ? " " : ""}[Image #${n}]`;
  return out;
}

export function userSendMethods(deps: UserSendMethodsDeps): Record<string, MethodHandler> {
  const call = (name: string): MethodHandler => {
    const h = deps.sessions[name];
    if (h === undefined) throw new MethodError(ERR.INTERNAL, `user.send needs ${name}, which this daemon doesn't serve`);
    return h;
  };
  return {
    [M.userSend.name]: handler(M.userSend, async ({ to, text, wait, replyTo, replyOn, images, files, clientMessageId }, ctx) => {
      const caller = requireUser(ctx, "send the user's words from the pill");
      if ("target" in to) {
        const entry = deps.targets === undefined ? undefined : targetEntry(deps.targets.registry, to.target);
        if (deps.targets === undefined || entry === undefined) {
          throw new MethodError(MOSS_ERR.NOT_INSTALLED, `no message target ${to.target} is installed and active`);
        }
        if ((images !== undefined && images.length > 0) || (files !== undefined && files.length > 0)) throw new MethodError(ERR.INVALID_PARAMS, "a message target takes words only");
        await deps.targets.host.invoke({
          pluginId: entry.pluginId,
          handler: entry.handler,
          method: "send",
          args: { text, ...(caller.device === undefined ? {} : { device: caller.device }) },
          // The plugin's own call: what it does with the user's words is the plugin's, never the user's.
          caller: { kind: "plugin", pluginId: entry.pluginId },
        });
        return {};
      }
      let id: string;
      if ("bot" in to) {
        // A bot listed before its conversation's copy is here: the message waits for the copy (then `bot_asleep`).
        if (deps.bots.awaitingBot?.(to.bot) === true) await deps.bots.awaitConversation?.(mainSessionIdFor(to.bot));
        if (!deps.bots.has(to.bot)) throw new ContractError("not_found", `no bot ${to.bot}`);
        id = deps.bots.mainSession(to.bot);
      } else {
        id = to.session;
      }
      const hasFiles = files !== undefined && files.length > 0;
      if (hasFiles && !("bot" in to)) throw new MethodError(ERR.INVALID_PARAMS, "files can only be sent to a bot's conversation", { code: FILE_REFERENCE_INVALID });
      if (hasFiles && deps.files === undefined) throw new MethodError(ERR.INVALID_PARAMS, "this engine can't take files for a bot here", { code: FILE_REFERENCE_INVALID });
      // A resend of a message the host already has (the pill retried after a dropped answer) is the first one: its
      // pictures were staged (and its files kept) then, so doing it again would only leave files behind. Words alone go on to
      // session.send, whose own dedup answers the same way.
      if ((images !== undefined && images.length > 0) || hasFiles) {
        const seen = deps.sentAs?.(id, clientMessageId);
        if (seen !== undefined) return { seq: seen.seq };
      }
      // The files are looked at (and the ones the tree can't name copied) first, before a picture is staged or anything is
      // sent, so a refusal leaves nothing behind.
      const kept = hasFiles && "bot" in to && deps.files !== undefined ? await attachFilesForBot(deps.files, { bot: to.bot, clientMessageId, files: files! }) : [];
      const refs: { n: number; path: string }[] = [];
      for (const [i, image] of (images ?? []).entries()) {
        const staged = (await call("session.stageImage")({ id, mediaType: image.mediaType, dataBase64: image.data }, ctx)) as { path: string };
        refs.push({ n: i + 1, path: staged.path });
      }
      const message = { text: withFileMarks(withImageMarks(text, refs.length), kept.length), clientMessageId, ...(wait === true ? { wait } : {}), ...(replyTo === undefined ? {} : { replyTo, ...(replyOn === undefined ? {} : { replyOn }) }), ...(refs.length > 0 ? { images: refs } : {}), ...(kept.length > 0 ? { files: kept } : {}) };
      const sent = (await call("session.send")({ id, message }, ctx)) as { seq: number };
      return { seq: sent.seq };
    }),
  };
}
