// Lane D's methods of the protocol's sessions area (packages/protocol/src/sessions.ts), as handlers lane C's server
// mounts (C-M1: roles, tokens, the caller check). Each handler checks its params with the method's own schema, acts
// as the caller it is given, and returns what the method's result schema describes. Owner: lane D.
//
// The server decides who may call what before a handler runs (the allow lists, the capabilities, `userOnly`); the
// handlers check the caller again where the method changes something, since a bot's or a plugin's call must never
// count as the user's (§3.1, §9.1).
//
// `peerSessionMethods` is the receiving side of `peer.session.send` (devices.ts), for a computer that runs a bot the
// user messaged from another device: the sending device's signature decides whether the turn is the user's (N3), or, by the one door and unsigned, the word of the
// engine there that the person wrote it (`KeptAct.person`).
import { missing, type TellsMissing } from "../sessions/missing";
import type { AgentOffers } from "../agents/manager";
import { MANY_REFUSED } from "../agents/many-agents";
import type { RoutineEngine } from "../routines/engine";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { z } from "zod";
import { SIDE_CHATS_FEATURE, THREAD_MESSAGES_MAX, KEPT_FILE_MAX, REPLY_FILE_SEND_MAX, STAGE_FILE_CHUNK_BYTES,
  BotId, MOSS_ERR, ComputerName, DEVICES_METHODS, ERR, FILE_REFERENCE_INVALID, IMAGE_REFERENCE_INVALID, SESSIONS_METHODS, SessionId, utf16,
  type BotView, type Caller, type ChangeResult, type Level, type MemoryEntry, type SessionView, type UserMessageImageRef,
} from "@waifucave/moss-protocol";
import type { DeviceRegistry } from "../contracts/device-registry";
import { openQuestionsOf } from "./open-questions";
import { DELIVERY_ID_MAX, verifyUserMessage, type DeliveredInput } from "../contracts/session-host";
import { upright, uprightData } from "../agent/upright";
import { sniffImageMediaType, StageImageRefusal, stageSessionImage, validateImageRefs, type StageImageMediaType } from "../agent/stage-image";
import type { Clock } from "../contracts/clock";
import { CONTRACT_ERROR_CODES, ContractError, isContractError, RPC_ERROR_OF, type ContractErrorCode, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import type { FileDeviceRegistry } from "../devices/registry";
import { mountUserMessageRelay } from "../links/relay";
import type { DurableSessionHost } from "../sessions/durable-host";
import { isShownEarlierSeq } from "../sessions/earlier-shown";
import { conversationPage } from "../sessions/conversation-page";
import { TurnSteps } from "./turn-steps";
import { STATUS_WORDS } from "@waifucave/moss-protocol/status-line";
import { toldOf } from "@waifucave/moss-plugin-sdk/told";
import { loadsFor } from "../local-model/loading";
import { MODEL_LOADS_EVENT } from "../sync/live-turns";
import { projectRecord, projectRecords, readsSealed, transientFor, type WireEvent } from "../sessions/wire";
import { checkedLocal, listedFile, fetchReplyChunk, openReplyFile, osOpen, type ReplyFileDoorDeps } from "../sessions/reply-file-door";
import type { KeptFiles } from "../sessions/kept-files";
import { fetchFile, findAttached, findFile, namedFilesDeps, openNamed, pieceOf, type Found, type Named, type NamedFilesDeps } from "../sessions/named-files";
import { botHome, type HomeReads } from "./home-files";
import { listMemory, readMemory } from "./memory";
import { botPaths } from "./paths";
import { StagedImages } from "./staged-images";
import { join } from "node:path";
import { namedBy } from "../sessions/library/index";
import { FileStager, refusedKind, sentRootOf, stageTargetOf, type StageLimits, type StageTarget } from "./staged-files";
import { refuseWhileUpdating, type UpdateGateLike } from "./update-gate";
import type { BotService } from "./service";
import { ANSWER_MESSAGE_ID_PREFIX, reservedMessageIdWords, type BotQuestions } from "./questions";
import { ping } from "../sessions/ping";
import { CONNECTOR_CALL_PREFIX } from "../runtime-sdk/turn-loop/connector-tasks";
import { composerModes, type ComposerOffersDeps } from "../sessions/composer-offers";
import { KeptThere } from "../sessions/kept-there";
import { isPhoneCaller, requirePairedPhone, type PhoneMay } from "../rpc/phone-door";

// The handler helpers are shared with every lane's methods (rpc/handler.ts, H-M1's ask).
export { MethodError, handler, requireUser, toMethodError, type MethodContext, type MethodHandler } from "../rpc/handler";
import { pagePlaceOf, windowWords } from "../mcp-apps/window-words";
import { MethodError, handler, requireUser, toMethodError, type MethodContext, type MethodHandler } from "../rpc/handler";

/** A step's words with their key: the app says them in its language. */
function stepWords(text: string | null) { const told = text === null ? undefined : toldOf(text, "step"); return { text, ...(told === undefined ? {} : { told }) }; }

export interface SessionsMethodsDeps {
  /** The person's message carried here from another of their environments (`sentThere`). */
  sentThere?(raw: unknown, ctx: MethodContext): Promise<unknown>;
  /** Which environment keeps a session, and what is done with it there. Without it only a message goes to another. */
  there?: KeptThere;
  homeReads?: HomeReads;
  home: string;
  bots: BotService;
  host: DurableSessionHost;
  clock: Clock;
  /** This device's id, for a message the user sends from this computer's app or terminal (lane H's device key). */
  localDevice: string;
  /** This computer's name: `session.stageImage` stages only for a session it holds. */
  computer: string;
  /** Lane M's update gate: the user's message is refused, typed, while an update restarts the daemon. */
  updateGate?: UpdateGateLike;
  /** `session.setModel` for a background agent or a coding session (lane K's `AgentManager.setModel`); without it the
   *  new model is recorded in the session's view and its driver reads it at the next turn. */
  setAgentModel?(id: string, model: string, effort?: string): Promise<{ noEffort: true } | void>;
  /** `session.setLevel` for an agent or a coding session (`AgentManager.setLevel`): records the level (`null`: none of its own, it follows its
   *  environment's again) and says when it applies. Without it the level can't be changed. */
  setAgentLevel?(id: string, level: Level | null, planning?: { then?: Level }): Promise<"now" | "at-turn-end">;
  /** The person started the session's plan with no turn waiting on it: it goes on with the level it had. */
  startAgentPlan?(id: string): Promise<void>;
  /** A session's own plugins changed: its agent's tools and skills follow. */
  pluginsSwitched?(id: string): Promise<void>;
  /** The level a coding session follows when it has none of its own: its environment's now, as far as it is known here. */
  followedLevel?(id: string): Level | undefined;
  /** `session.setConfig` on an agent or coding session (`AgentManager.setOption`). */
  setAgentOption?(id: string, option: string, value: string): Promise<void>;
  /** What a coding session's agent takes (`session.offers`, but for the waiting messages). */
  agentOffers?(id: string): Promise<AgentOffers>;
  /** `session.addFolder` (`on`) and `session.removeFolder`. */
  setAgentFolder?(id: string, folder: string, on: boolean): Promise<void>;
  /** `session.changeFolder`. */
  changeAgentFolder?(id: string, folder: string): Promise<void>;
  /** `session.setStyle`. */
  setAgentStyle?(id: string, style: string): Promise<void>;
  /** `session.setManyAgents`. */
  setAgentMany?(id: string, on: boolean): Promise<void>;
  /** `session.setCompactAt`. */
  setAgentCompactAt?(id: string, size: number | null): Promise<void>;
  /** The bot side's questions (questions.ts): `session.answer` resolves the one waiting. Without it, none waits. */
  /** The questions of connectors (`runtime-sdk/turn-loop/connector-tasks.ts`): undefined for a question that isn't one of theirs. */
  connectorQuestion?(session: string, callId: string, given: { answers: Record<string, string>; skipped: boolean }): { ok: true } | { ok: false; code: "not_found" | "invalid"; message: string } | undefined;
  questions?: Pick<BotQuestions, "answer" | "canSkip" | "skip" | "openCard" | "settleOpen" | "wasSettled" | "isPlan" | "settlePlan">;
  /** A plugin's capabilities in force (its OK's), for what it may hear of `session.links`; without it a plugin hears none. */
  capabilitiesOf?(pluginId: string): readonly string[];
  /** Refuses what a plugin posts into a session that doesn't have it (`refuseWithoutPlugin`), as `conversation.send` and `note` do. */
  mayPost?(pluginId: string, session: string): void;
  /** Whether the paired phone `device` may act on this computer now (`mayStartSessions` over the device registry's record of
   *  it): `session.stageFile` and `session.composerOffers` from a phone's connection are refused unless this says yes. */
  phoneMay?: PhoneMay;
  composerModels?: ComposerOffersDeps["models"];
  /** The user's home folder, which the tree's `home/<Computer>/` is: where a coding session's folder is on disk, and what a staged file's tree path is counted from. */
  userHome?: string;
  /** Where the file door's sweep timer registers its stop, so the bot side's close ends it. */
  onClose?: (stop: () => void) => void;
  /** TEST SEAM: opens a reply's file, in place of the system's opener. */
  openPath?: ReplyFileDoorDeps["open"];
  /** TEST SEAM: the file door's limits, smaller than the real ones so a test can reach them. */
  stageLimits?: Partial<StageLimits>;
  /** The reply-file door's re-check (`session.replyFile`): why THIS session may not read a listed file now. */
  replyRefusal?: (sessionId: string, realPath: string) => Promise<string | undefined>;
  /** The library's kept files (`sessions/kept-files/`). */
  keptFiles?: () => KeptFiles | undefined;
}

/** What a side thread answers the person (`DurableSessionHost.sendUser`'s own words). */
const sideThreadWords = "a side thread takes no messages from the user";

/** How far back a bot conversation's messages are read for the staged copies they still name (never pruned). */
const STAGED_KEEP_RECORDS = 2_000;

const HISTORY_SCAN_STEP = 200;
/** At most how many of the log's records `session.attach` replays to a client whose last event was a shown set-aside one. */
const SHOWN_REPLAY_MAX = 500;
/** How far back a follow looks for the step the bot is at now. */
const STEPS_BEHIND = 200;
/** How many records `session.attach` reads at a time while it replays. */
const REPLAY_PAGE = 500;

/** Listing needs only the restored host. A phone that doesn't show side chats isn't told of one. */
export function sessionListMethod(host: Pick<DurableSessionHost, "list">): MethodHandler {
  return handler(SESSIONS_METHODS.sessionList, async ({ kinds, bot }, ctx) => ({
    sessions: host.list(bot === undefined ? {} : { bot }).filter((s) => (kinds === undefined || kinds.includes(s.kind)) && (s.sideOf === undefined || !isPhoneCaller(ctx.caller) || ctx.features?.includes(SIDE_CHATS_FEATURE) === true)),
  }));
}

export function sessionsMethods(deps: SessionsMethodsDeps): Record<string, MethodHandler> {
  const { bots, host } = deps;
  const M = SESSIONS_METHODS;
  /** A caller other than the user's own app and devices gets cards without their sealed parts. */
  const sealed = (ctx: MethodContext) => !readsSealed(ctx.caller);
  /** The messages of a bot's conversation go out as they stand now. */
  const standing = (id: string) => { const stands = host.standing(id); return stands === undefined ? {} : { stands, answered: (message: string) => host.message(id, message) }; };
  /** Which of the person's environments keeps a session, and what they do with it there (sessions/kept-there.ts). */
  const there = deps.there ?? new KeptThere({ host, send: (computer, id, input, message, person) => bots.sendUserToSession(computer, id, input, message, person) });
  type UserCaller = Extract<Caller, { kind: "user" }>;
  const isLocal = (caller: UserCaller) => (caller.client === "app" || caller.client === "cli") && (caller.device === undefined || caller.device === deps.localDevice);
  /** What each client off this computer staged, per session: the only images it may name (kept across restarts). */
  const staged = new StagedImages(deps.home, () => deps.clock.now());
  /** The files a phone sends (`session.stageFile`), when the user's home is known: without it a phone's files are refused. */
  const files = deps.userHome === undefined ? undefined : new FileStager({
    home: deps.home, userHome: deps.userHome, computer: deps.computer, now: () => deps.clock.now(), ...(deps.stageLimits === undefined ? {} : { limits: deps.stageLimits }),
    // A phone's picture, whole at last: every check and place the desktop's `session.stageImage` has, over the assembled bytes.
    stagePicture: (session, mediaType, dataBase64) => stagePictureFor(session, mediaType as StageImageMediaType, dataBase64),
    // The sweep of unsent and half-sent files also runs on a timer; the engine's close ends it.
    clock: deps.clock,
    // A coding session this computer's host no longer holds (removed, or let go with its bot) has its received files deleted by the sweep.
    // (One that can't be read now is here all the same.)
    known: (session) => host.get(session) !== undefined || host.unsure(session),
  });
  if (files !== undefined) deps.onClose?.(() => files.close());
  /** A client off this computer is known by its device; one that doesn't say which device it is attaches nothing. */
  const remoteKey = (id: string, caller: UserCaller): string => {
    if (caller.device === undefined) throw new MethodError(ERR.INVALID_PARAMS, "a client off this environment says which device it is to attach images", { code: IMAGE_REFERENCE_INVALID });
    return StagedImages.key(id, caller.client, caller.device);
  };
  // Where a session's pictures are kept: beside the files it was sent, not in the system's temp folder, which a restart or a few
  // days clear. The agent reads them there, and they go with the session.
  const picturesFolder = (id: string): string => join(sentRootOf(deps.home, id), id);
  /** A message's images (§6.6 "attachments"), each held to the inherited rules (staged for this session, or the user's
   *  own image file, never inside the MOSS home). A client on this computer names either; a client off it (the
   *  phone) names only images it staged itself through `session.stageImage` in this session, never a file of its own. */
  const checkedImages = (caller: UserCaller, id: string, text: string, images: readonly UserMessageImageRef[] | undefined): UserMessageImageRef[] | undefined => {
    if (images === undefined || images.length === 0) return undefined;
    if (!isLocal(caller)) {
      const mine = new Set(staged.of(remoteKey(id, caller)));
      for (const ref of images) {
        if (!mine.has(ref.path)) throw new MethodError(ERR.INVALID_PARAMS, `[Image #${ref.n}] isn't an image this device staged for this session`, { code: IMAGE_REFERENCE_INVALID, n: ref.n });
      }
    }
    // Its pictures are where the session is kept, which checks them.
    if (host.get(id)?.kind !== "bot" && there.keeper(id) !== undefined) return [...images];
    try {
      return validateImageRefs(id, text, images, { mossHome: deps.home, folder: picturesFolder(id) });
    } catch (err) {
      if (err instanceof StageImageRefusal) throw new MethodError(err.internal ? ERR.INTERNAL : ERR.INVALID_PARAMS, err.message, { code: err.code, ...(err.n === undefined ? {} : { n: err.n }) });
      throw new MethodError(ERR.INTERNAL, "the message's images couldn't be checked", { code: IMAGE_REFERENCE_INVALID });
    }
  };
  /** A message's files. A client on this computer names what it always has (the desktop's drop goes through `user.send`, which
   *  checks and copies it first). A client off it (the phone) names only files it staged itself for this session through
   *  `session.stageFile`, each with its `[File #n]` in the text, at most as many as a dropped message takes; the staged ones are
   *  marked sent once the message is accepted (`commit`). */
  const checkedFiles = (caller: UserCaller, id: string, text: string, clientMessageId: string, refs: readonly { n: number; path: string }[] | undefined): { files: { n: number; path: string }[] | undefined; commit(): void } => {
    if (refs === undefined || refs.length === 0) return { files: undefined, commit: () => {} };
    if (isLocal(caller)) return { files: [...refs], commit: () => {} };
    const invalidFile = (why: string, n?: number) => new MethodError(ERR.INVALID_PARAMS, why, { code: FILE_REFERENCE_INVALID, ...(n === undefined ? {} : { n }) });
    if (caller.device === undefined) throw invalidFile("a client off this environment says which device it is to attach files");
    if (files === undefined) throw invalidFile("this environment takes no files from a phone");
    const seen = new Set<number>();
    for (const ref of refs) {
      if (seen.has(ref.n)) throw invalidFile(`[File #${ref.n}] is named more than once`, ref.n);
      seen.add(ref.n);
      if (!text.includes(`[File #${ref.n}]`)) throw invalidFile(`[File #${ref.n}] does not appear in the message`, ref.n);
    }
    const claim = files.claim({ device: caller.device!, client: caller.client }, id, clientMessageId, refs.map((r) => r.path));
    return { files: [...refs], commit: () => claim.commit() };
  };
  const view = (id: string): SessionView => {
    const v = host.get(id);
    if (!v) throw missing(host, id);
    return v;
  };
  /** The reply-file door over this host (`reply-file-door.ts`): the log is the host's own records. */
  const replyDoorDeps = (): ReplyFileDoorDeps => ({
    history: (id) => host.history(id),
    mossHome: deps.home,
    userHome: deps.userHome ?? homedir(),
    computer: deps.computer,
    ...(deps.openPath === undefined ? {} : { open: deps.openPath }),
    ...(deps.replyRefusal === undefined ? {} : { refusal: deps.replyRefusal }),
    ...(deps.keptFiles === undefined ? {} : { kept: deps.keptFiles }),
  });
  /** A coding session's named file, wherever it lies (sessions/named-files.ts). */
  const namedDeps = (any = false): NamedFilesDeps => namedFilesDeps(replyDoorDeps(), host, there.asks ? (computer, q) => there.askFile(computer, q) : undefined, any);
  /** A file of a bot's conversation that was sent into the library: found there, as a coding session's is. */
  const isKept = (id: string, seq: number, n: number): boolean => deps.keptFiles?.() !== undefined && listedFile(replyDoorDeps(), id, seq, n)?.file !== undefined;
  const found = new Map<string, { at: number; name: Named; file: Found }>();
  /** The person hears that their answer was taken once the drive holds it. (An answer an agent waits for is recorded as that wait ends, in this same
   *  step of the engine.) */
  const answerKept = async (id: string): Promise<void> => {
    await new Promise<void>((r) => setTimeout(r, 0));
    if (!(await host.settled(id))) throw new ContractError("failed", "Your answer couldn't be saved on this environment. Check its disk, then restart MOSS there.");
  };
  /** Where a file is on this disk, got from where it lies first; `near`: only when no other environment has to be asked. */
  const placeOf = async (d: NamedFilesDeps, session: string, name: Named, near: boolean): Promise<{ path?: string; why?: string }> => {
    const f = await findFile(d, session, name);
    if (f === undefined) return { why: "The file isn't there any more." };
    if ("path" in f) return { path: f.path };
    if (near && ("computer" in f || "on" in f.kept)) return {};
    return { path: await fetchFile(d, session, name, f) };
  };
  /** What a phone reads of a bot is of one in its list (`bot.list`), and only while it is paired. */
  const seenByPhone = (ctx: MethodContext, bot: string): void => {
    if (ctx.caller.kind !== "user" || !isPhoneCaller(ctx.caller)) return;
    requirePairedPhone(ctx.caller, deps.phoneMay, "read a bot's memory");
    if (!bots.has(bot)) throw new ContractError("not_found", `no bot ${bot}`);
  };
  /** A bot's conversation is only reachable while its bot is installed. */
  const reachable = (id: string): SessionView => {
    const v = view(id);
    if (v.kind === "bot" && (v.bot === undefined || !bots.has(v.bot))) throw new ContractError("not_found", `the bot of ${id} isn't installed`);
    return v;
  };

  /** The staged copies a bot conversation's recent messages still name: the prune keeps them. */
  const namedStaged = (id: string): Set<string> => {
    const out = new Set<string>();
    const from = Math.max(0, host.length(id) - STAGED_KEEP_RECORDS);
    for (const r of host.history(id, { afterSeq: from - 1, limit: STAGED_KEEP_RECORDS })) {
      if (r.type === "input" && r.input.from === "user") for (const ref of r.input.images ?? []) out.add(ref.path);
    }
    for (const p of staged.forSession(id)) out.add(p);
    return out;
  };
  /** Stages one whole picture for a session as the desktop's `session.stageImage` does: every input check, the session's own image folder,
   *  and for a bot's conversation (which lives for months) the stale copies let go of first, never one a recent message names. */
  const stagePictureFor = (id: string, mediaType: StageImageMediaType, dataBase64: string): string => {
    const longLived = host.get(id)?.kind === "bot";
    try {
      return stageSessionImage({ sessionId: id, mediaType, dataBase64 }, { folder: picturesFolder(id), ...(longLived ? { keep: () => namedStaged(id) } : {}) });
    } catch (err) {
      if (err instanceof StageImageRefusal) throw new MethodError(err.internal ? ERR.INTERNAL : ERR.INVALID_PARAMS, err.message, { code: err.code });
      throw new MethodError(ERR.INTERNAL, "the image couldn't be staged", { code: "image_stage_failed" });
    }
  };

  /** What a file may be staged for: a bot's main conversation that runs here, or a coding session on this computer, not ended. */
  const stageTarget = (id: string): StageTarget => {
    const t = stageTargetOf(reachable(id), bots, deps.computer);
    if ("refusal" in t) throw new ContractError(t.code, t.refusal);
    return t.target;
  };

  const send = handler(M.sessionSend, async ({ id, message }, ctx) => {
    const caller = requireUser(ctx, "send a message as the user");
    refuseWhileUpdating(deps.updateGate);
    if (message.text.trim() === "") throw new ContractError("invalid", "a message needs text");
    if (message.clientMessageId.startsWith(ANSWER_MESSAGE_ID_PREFIX)) throw new ContractError("invalid", reservedMessageIdWords);
    // A record bot made or come here while another computer runs the bots: its conversation comes from there, waited for.
    await bots.awaitConversation(id);
    await there.settled(id);
    reachable(id);
    const images = checkedImages(caller, id, message.text, message.images);
    const attached = checkedFiles(caller, id, message.text, message.clientMessageId, message.files);
    const v = view(id);
    const input = {
      text: message.text,
      device: caller.device ?? deps.localDevice,
      // The client's own stamp on the shared clock orders the user's messages (§6.4); without one, when it arrived.
      sentAt: message.sentAt ?? deps.clock.now(),
      clientMessageId: message.clientMessageId,
      ...(message.replyTo === undefined ? {} : { answers: message.replyTo, ...(message.replyOn === undefined ? {} : { answersOn: message.replyOn }) }),
      ...(images === undefined ? {} : { images }),
      ...(attached.files === undefined ? {} : { files: attached.files }),
    };
    // A bot's conversation runs on the computer running the bots, which may be another one (§6.4).
    if (v.kind === "bot" && v.bot !== undefined && bots.mainSession(v.bot) === id) {
      if (images !== undefined && !bots.botsRunHere().includes(v.bot)) {
        throw new MethodError(ERR.INVALID_PARAMS, "images reach only a bot whose conversation runs on this environment", { code: IMAGE_REFERENCE_INVALID });
      }
      const saying = bots.sendUserTo(v.bot, input, message, true);
      if (bots.botsRunHere().includes(v.bot)) ctx.stands?.();
      const { seq } = await saying;
      attached.commit();
      return { seq };
    }
    // Any other session another computer runs (an agent, a coding session; here only a copy of it) is reached there, as a bot's
    // conversation is: the message as its device sent it, its signature and id with it (§6.4). The computer running it checks it all again.
    const keeper = there.keeper(id);
    if (keeper !== undefined) {
      // A side thread takes no message from the person, wherever it runs: said before where it runs.
      if (v.kind === "side-thread") throw new ContractError("refused", sideThreadWords);
      const { seq } = await there.send(keeper, id, input, message, true);
      attached.commit();
      return { seq };
    }
    // (One that takes a stopped session up again stands once the session is open.)
    const wakes = host.canResume(id), saying = host.sendUser(id, { ...input, ...(message.wait === true ? { wait: true as const } : {}) });
    if (!wakes) ctx.stands?.();
    const { seq } = await saying;
    attached.commit();
    return { seq };
  });
  return {
    // A paired phone's file for a bot's conversation or a coding session (`session.stageFile`): chunks held aside, then placed where a
    // dropped file would be, and named by the phone's next `session.send`. See `staged-files.ts` for what a phone can't do through it.
    [M.sessionStageFile.name]: handler(M.sessionStageFile, async (p, ctx) => {
      const caller = requireUser(ctx, "send a file");
      refuseWhileUpdating(deps.updateGate);
      // The desktop drops a file through `user.send`; this door is a phone's, and the one gate is the one `agent.start` has.
      if (!isPhoneCaller(caller)) throw new ContractError("refused", "a file is sent from the app by dropping it on a conversation");
      requirePairedPhone(caller, deps.phoneMay, "send a file");
      if (files === undefined) throw new ContractError("refused", "this environment takes no files from a phone");
      await there.settled(p.id);
      // For a session another environment keeps, the file is put together here and then goes there, as a picture does.
      reachable(p.id);
      const away = there.acts(p.id);
      const target: StageTarget = away === undefined ? stageTarget(p.id) : { kind: "coding", session: p.id };
      const who = { device: caller.device!, client: caller.client };
      const r = files.stage(who, target, "name" in p ? { name: p.name, size: p.size, dataBase64: p.dataBase64 } : "cancel" in p ? { upload: p.upload, cancel: true } : { upload: p.upload, offset: p.offset, dataBase64: p.dataBase64 });
      const placed = r.done && away !== undefined ? files.placed(r.upload) : undefined;
      if (placed === undefined) return r;
      try {
        const path = await there.file(away!, p.id, placed);
        files.moved(r.upload, path);
        return { ...r, path };
      } catch (err) {
        files.stage(who, target, { upload: r.upload, cancel: true });
        throw err;
      }
    }),

    [M.sessionStageImage.name]: handler(M.sessionStageImage, async ({ id, mediaType, dataBase64 }, ctx) => {
      const caller = requireUser(ctx, "attach an image");
      // Known before anything is written: a client off this computer must say which device it is.
      if (!isLocal(caller)) remoteKey(id, caller);
      await there.settled(id);
      const v = reachable(id);
      const away = there.keeper(id);
      if (ctx.from !== undefined && away !== undefined) throw new ContractError("not_found", "That session isn't here.");
      // On the computer that holds the session: a bot's conversation where its bot runs, any other session here.
      if (v.kind === "bot" && v.bot !== undefined && bots.mainSession(v.bot) === id) {
        if (!bots.botsRunHere().includes(v.bot)) throw new ContractError("refused", `${v.bot}'s conversation runs on another environment; stage the image there`);
      } else if (away !== undefined) {
        // A session another environment keeps has its pictures there, and the message names them there. (One this computer keeps
        // while its agent runs elsewhere takes them here: they go there with the message.)
        if (!there.asks) throw new ContractError("refused", `${id} runs on ${v.computer}; stage the image there`);
        const path = await there.picture(away, { id, mediaType, dataBase64: await uprightData(dataBase64) });
        if (!isLocal(caller)) staged.add(remoteKey(id, caller), path, true);
        return { path };
      }
      const path = stagePictureFor(id, mediaType, await uprightData(dataBase64));
      if (!isLocal(caller)) staged.add(remoteKey(id, caller), path);
      return { path };
    }),

    // A paired phone's picture, in chunks (`session.stagePicture`): a phone's link ends a stream at 1 MiB a frame, which an ordinary photo
    // exceeds, so it comes the way a file does and is staged whole at the end, by the same door's checks. The phone then names the path
    // in `session.send`'s `images`, as it does for a picture staged by `session.stageImage`.
    [M.sessionStagePicture.name]: handler(M.sessionStagePicture, async (p, ctx) => {
      const caller = requireUser(ctx, "send a picture");
      refuseWhileUpdating(deps.updateGate);
      if (!isPhoneCaller(caller)) throw new ContractError("refused", "a picture is sent from the app through session.stageImage");
      requirePairedPhone(caller, deps.phoneMay, "send a picture");
      if (files === undefined) throw new ContractError("refused", "this environment takes no pictures from a phone");
      remoteKey(p.id, caller);
      await there.settled(p.id);
      // For a session another environment keeps, the picture is put together here and then goes there, as the desktop's does.
      reachable(p.id);
      const away = there.acts(p.id);
      const target: StageTarget = away === undefined ? stageTarget(p.id) : { kind: "coding", session: p.id };
      const r = files.stage({ device: caller.device!, client: caller.client }, target,
        "mediaType" in p ? { mediaType: p.mediaType, size: p.size, dataBase64: p.dataBase64 } : "cancel" in p ? { upload: p.upload, cancel: true } : { upload: p.upload, offset: p.offset, dataBase64: p.dataBase64 }, "picture");
      if (r.done && r.path !== undefined) {
        // Whole here now: a photo sent as the camera kept it is turned upright, and one for another environment goes there.
        const held = readFileSync(r.path);
        const whole = Buffer.from(await upright(held));
        if (away !== undefined || !whole.equals(held)) {
          rmSync(r.path, { force: true });
          const mediaType = sniffImageMediaType(whole);
          if (mediaType === undefined) throw new ContractError("refused", "The picture couldn't be staged.");
          const picture = { id: p.id, mediaType, dataBase64: whole.toString("base64") };
          r.path = away !== undefined ? await there.picture(away, picture) : stagePictureFor(p.id, mediaType, picture.dataBase64);
        }
      }
      if (r.done && r.path !== undefined) staged.add(remoteKey(p.id, caller), r.path, away !== undefined);
      return r;
    }),

    // A file a reply showed (`session.replyFile`): a paired phone fetches it in chunks, but only a file an entry
    // in this conversation lists — the door finds the entry in the session's own log (`reply-file-door.ts`).
    [M.sessionReplyFile.name]: handler(M.sessionReplyFile, async (p, ctx) => {
      const caller = requireUser(ctx, "fetch a file");
      refuseWhileUpdating(deps.updateGate);
      if (!isPhoneCaller(caller)) throw new ContractError("refused", "a reply's file is fetched from a paired phone");
      requirePairedPhone(caller, deps.phoneMay, "fetch a file");
      const { n } = p, coding = reachable(p.id).kind === "coding";
      if (n === undefined || coding || isKept(p.id, p.seq, n)) {
        const d = namedDeps(true), key = `${p.id} ${p.seq} ${p.file ?? n}`, offset = p.offset ?? 0;
        const entry = n === undefined ? undefined : listedFile(d, p.id, p.seq, n);
        for (const [k, f] of found) if (deps.clock.now() - f.at > 60_000) found.delete(k);
        // (One the library keeps is fetched whatever its size.)
        const most = n === undefined || entry?.file !== undefined ? KEPT_FILE_MAX : REPLY_FILE_SEND_MAX;
        if (entry?.state === "too_large" && most === REPLY_FILE_SEND_MAX) throw new ContractError("refused", `${entry.name} is too large to send to a phone.`);
        // Only where it lies is remembered between pieces, and only of another environment's file, which that one judges at every piece.
        const look = async (): Promise<{ name: Named; file: Found } | undefined> => {
          if (n === undefined) return findAttached(d, p.id, p.seq, p.file!);
          const f = await findFile(d, p.id, { seq: p.seq, n });
          return f === undefined ? undefined : { name: { seq: p.seq, n }, file: f };
        };
        const at = (offset > 0 ? found.get(key) : undefined) ?? await look();
        if (at === undefined) throw new ContractError("not_found", `${entry?.name ?? "The file"} isn't there any more.`);
        const { name, file } = at;
        if (file.size > most) throw new ContractError("refused", `${file.name} is too large to send to a phone.`);
        if (offset > file.size) throw new ContractError("invalid", "that offset is past the end of the file");
        if (!("path" in file)) found.set(key, { at: deps.clock.now(), name, file });
        const piece = await pieceOf(d, p.id, name, file, offset, STAGE_FILE_CHUNK_BYTES);
        const next = offset + piece.length;
        if (piece.length === 0 || next >= file.size) found.delete(key);
        return { name: file.name, size: file.size, dataBase64: piece.toString("base64"), offset: next, done: next >= file.size };
      }
      return fetchReplyChunk(replyDoorDeps(), p.id, p.seq, n, p.offset ?? 0);
    }),

    // The person's app on a listed file (`session.replyFileOpen`): open it here, show it in its folder, or ask
    // whether it is still there.
    [M.sessionReplyFileOpen.name]: handler(M.sessionReplyFileOpen, async (p, ctx) => {
      const caller = requireUser(ctx, "open a file");
      if (!isLocal(caller)) throw new ContractError("refused", "a reply's file is opened from the app on this environment");
      if (reachable(p.id).kind === "coding" || ("seq" in p && isKept(p.id, p.seq, p.n))) return openNamed(namedDeps(true), p.id, "path" in p ? { path: p.path } : { seq: p.seq, n: p.n }, p.action);
      if ("path" in p) throw new ContractError("refused", "only a coding session's file is opened by its path");
      return openReplyFile(replyDoorDeps(), p.id, p.seq, p.n, p.action);
    }),

    [M.botList.name]: handler(M.botList, async (): Promise<{ bots: BotView[] }> => ({ bots: bots.list() })),

    [M.botGet.name]: handler(M.botGet, async ({ id }) => {
      const bot = bots.get(id);
      if (!bot) throw new ContractError("not_found", `no bot ${id}`);
      return { bot };
    }),

    [M.botSetUserLayer.name]: handler(M.botSetUserLayer, async ({ id, patch }, ctx): Promise<ChangeResult> => bots.setUserLayer(id, patch, ctx.caller)),

    [M.sessionList.name]: sessionListMethod(host),

    [M.sessionGet.name]: handler(M.sessionGet, async ({ id }) => ({
      // A bot listed from its record while its conversation's copy is on the way: shown from what is known here.
      session: host.get(id) === undefined ? bots.awaitingView(id) ?? view(id) : view(id),
    })),

    // The record of links between sessions (§9.5), heard as the live `session_link` is: a plugin learns of a pair only
    // when it may read both sessions' kinds; the person (app, terminal, phone, web) hears every one.
    [M.sessionLinks.name]: handler(M.sessionLinks, async ({ since }, ctx) => host.graph.links(
      // Any other caller (a session, a peer) reads as a plugin with no capability: nothing.
      ctx.caller.kind === "user" ? { kind: "user" } : { kind: "plugin", capabilities: ctx.caller.kind === "plugin" ? deps.capabilitiesOf?.(ctx.caller.pluginId) ?? [] : [] },
      since,
    )),

    // The open `AskUserQuestion`s of a session or a bot's conversation, for a phone (which would otherwise scan the newest events of a
    // busy log for one). The same session check as the other reads; the answer is `session.answer`'s.
    [M.sessionOpenQuestions.name]: handler(M.sessionOpenQuestions, async ({ id }) => {
      if (bots.awaitingConversation(id) && host.get(id) === undefined && !host.unsure(id)) return { open: [] };
      await there.whole(id);
      view(id);
      return { open: openQuestionsOf(host.openQuestions(id), (callId) => (callId.startsWith(CONNECTOR_CALL_PREFIX) && deps.connectorQuestion !== undefined) || deps.questions?.canSkip(id, callId) === true) };
    }),

    [M.sessionHistory.name]: handler(M.sessionHistory, async ({ id, before, limit }, ctx) => {
      // A bot listed from its record while its conversation's copy is on the way: nothing to show yet.
      // (One that is here and can't be read now isn't empty: `view` says so.)
      if (bots.awaitingConversation(id) && host.get(id) === undefined && !host.unsure(id)) return { events: [], hasMore: false };
      if (ctx.caller.kind === "user") await there.whole(id);
      const v = view(id);
      const opts = { kind: v.kind, sealed: sealed(ctx), pictures: ctx.caller.kind === "user" && ctx.caller.client === "app" && isLocal(ctx.caller), ...standing(id) };
      // Back from `before` until the page holds `limit` events: records with no event (status changes) don't count; what
      // this computer set aside and waits to be copied back is shown after the log's own (`conversationPage`).
      return conversationPage(host, id, { ...(before === undefined ? {} : { before }), limit }, opts, HISTORY_SCAN_STEP);
    }),

    // With `since`, the events after it are replayed a page of records at a time; without it, the stream starts now and
    // the backlog is `session.history`'s, so a bot's lifelong conversation is never read whole.
    [M.sessionAttach.name]: handler(M.sessionAttach, async ({ id, since }, ctx) => {
      if (ctx.caller.kind === "user") there.opened(id);
      const stream = ctx.stream;
      const follow = (v: SessionView, from: number | undefined): Unsubscribe => {
        const opts = { kind: v.kind, sealed: sealed(ctx), pictures: ctx.caller.kind === "user" && ctx.caller.client === "app" && isLocal(ctx.caller), ...standing(id) };
        // A client whose last event is one this computer shows from what it set aside (`shownEarlier`) doesn't say how far
        // into the log it read (a reconnect, an app that keeps the highest seq): the log's records since the run was set
        // aside are replayed, at most the newest SHOWN_REPLAY_MAX, and the client keeps each message once by its seq.
        const fromEarlier = from !== undefined && isShownEarlierSeq(from);
        const replayFrom = fromEarlier
          ? Math.max(Math.min(...host.earlier(id).map((e) => e.fromSeq)) - 1, host.length(id) - 1 - SHOWN_REPLAY_MAX, -1)
          : from;
        if (replayFrom !== undefined) {
          for (let after = replayFrom; after < host.length(id) - 1; after += REPLAY_PAGE) {
            const page = host.history(id, { afterSeq: after, limit: REPLAY_PAGE });
            // A copy may have arrived during the disconnect. A reader with a set-aside cursor already
            // knows it by the same seq the live subscription uses, not its new position in the log.
            const shown = fromEarlier ? page.map((record) => host.shownAs(id, record)) : page;
            for (const event of projectRecords(shown, opts)) stream!.send(event);
          }
        }
        const offRecords = host.subscribe(id, (record) => {
          // A late copy of what this computer set aside keeps the seq it was shown under while it waited (`shownAs`).
          const event = projectRecord(host.shownAs(id, record), opts);
          if (event) stream!.send(event);
        });
        // A code session's own line says one thing by itself: that the local model is being loaded. (A phone's app draws no steps in one.)
        const readsLive = v.kind !== "bot" && (ctx.caller.kind === "plugin" || transientFor(ctx.caller, "turn_step")) && !isPhoneCaller(ctx.caller);
        const loadingStep = (on: boolean): void => {
          if (readsLive) stream!.send({ type: "turn_step", ...stepWords(on ? STATUS_WORDS.loading : null), seq: Math.max(0, host.length(id) - 1), sessionId: id, ts: deps.clock.now() });
        };
        const offTransient = host.onTransient(id, (event) => {
          if (event.type === MODEL_LOADS_EVENT) { if (v.kind !== "bot") loadingStep(event["on"] === true); return; }
          if (!transientFor(ctx.caller, event.type)) return;
          stream!.send({ ...event, seq: Math.max(0, host.length(id) - 1), sessionId: id, ts: deps.clock.now() });
        });
        // The answer a code session is writing: whoever starts to follow in the middle of it gets it from its first word, before what comes
        // next. (A phone's app puts the pieces together itself and doesn't take this for a code session yet.)
        if (readsLive) {
          if (loadsFor(id)) loadingStep(true);
          const written = host.writtenSoFar(id);
          if (written !== "") stream!.send({ type: "reply_bubble", text: written, first: true, seq: Math.max(0, host.length(id) - 1), sessionId: id, ts: deps.clock.now() });
        }
        // What the bot is doing right now, in words, to the person's own app and devices: after the records and live events
        // it is read from, so an answer is always sent before the step it ends.
        if (v.kind !== "bot" || !transientFor(ctx.caller, "turn_step")) return () => { offRecords(); offTransient(); };
        const offFollows = host.follows(id);
        const soFar = host.replySoFar(id);
        if (soFar !== "") stream!.send({ type: "reply_bubble", text: soFar, first: true, ...(host.replyingTo(id) === undefined ? {} : { replyTo: host.replyingTo(id) }), seq: Math.max(0, host.length(id) - 1), sessionId: id, ts: deps.clock.now() });
        const steps = new TurnSteps({
          session: id,
          now: () => deps.clock.now(),
          later: (ms, fn) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); },
          say: (text, own) => stream!.send({ type: "turn_step", ...(own ? stepWords(text) : { text }), seq: Math.max(0, host.length(id) - 1), sessionId: id, ts: deps.clock.now() }),
        });
        const status = host.get(id)?.status;
        steps.begin(host.history(id, { afterSeq: Math.max(-1, host.length(id) - 1 - STEPS_BEHIND), limit: STEPS_BEHIND }), status === "prompting" || status === "cancelling");
        if (loadsFor(id)) steps.event({ type: MODEL_LOADS_EVENT, on: true });
        const offStepRecords = host.subscribe(id, (record) => steps.record(record));
        const offStepEvents = host.onTransient(id, (event) => steps.event(event));
        return () => {
          offRecords();
          offTransient();
          offStepRecords();
          offStepEvents();
          steps.close();
          offFollows();
        };
      };
      // A bot listed from its record while its conversation's copy is on the way: followed from the copy's first record
      // once it is here.
      if (bots.awaitingConversation(id) && host.get(id) === undefined) {
        if (!stream) throw new MethodError(ERR.INVALID_REQUEST, "session.attach needs a connection that takes events");
        stream.follows.get(id)?.();
        let off: Unsubscribe | undefined;
        const offWatch = host.watch((sv) => {
          if (sv.id !== id || off !== undefined) return;
          offWatch();
          off = follow(sv, -1);
        });
        stream.follows.set(id, () => {
          offWatch();
          off?.();
        });
        return { lastSeq: 0 };
      }
      const v = view(id);
      if (!stream) throw new MethodError(ERR.INVALID_REQUEST, "session.attach needs a connection that takes events");
      stream.follows.get(id)?.();
      stream.follows.set(id, follow(v, since));
      return { lastSeq: Math.max(0, host.length(id) - 1) };
    }),

    // A ping from this computer's command line: a name is looked up among every session listed here, the other environments' too.
    [M.sessionPing.name]: handler(M.sessionPing, async (p) => ping(host, deps.computer, p, (v) => v.kind !== "bot" || (v.bot !== undefined && bots.has(v.bot)))),

    [M.sessionDetach.name]: handler(M.sessionDetach, async ({ id }, ctx) => {
      ctx.stream?.follows.get(id)?.();
      ctx.stream?.follows.delete(id);
      return { ok: true as const };
    }),

    // (One carried here from another environment is checked as that: its device's signature, and which environment brought it.)
    [M.sessionSend.name]: async (raw, ctx) => {
      const place = pagePlaceOf(ctx), written = (raw as { message?: { clientMessageId?: unknown } } | null)?.message?.clientMessageId;
      if (place !== undefined && typeof written === "string") windowWords.heard(written, place);
      if (ctx.from === undefined) return send(raw, ctx);
      if (deps.sentThere === undefined) throw new ContractError("refused", "This environment takes no message from another one yet. Try again in a moment.");
      return deps.sentThere(raw, ctx);
    },

    // The person's reaction to a message of a bot's conversation, on the environment that runs the bots (the one door brings it there).
    [M.sessionReact.name]: handler(M.sessionReact, async ({ id, message, emoji, piece, words }, ctx) => {
      const caller = requireUser(ctx, "react to a message");
      refuseWhileUpdating(deps.updateGate);
      reachable(id);
      return host.react(id, { message, emoji, by: "person", ...(piece === undefined ? {} : { piece }), ...(words === undefined ? {} : { words }), device: caller.device ?? deps.localDevice });
    }),

    [M.sessionThread.name]: handler(M.sessionThread, async ({ id, message }, ctx) => {
      if (view(id).kind !== "bot") throw new ContractError("refused", "Only a bot's conversation has threads of replies.");
      const found = host.threadOf(id, message);
      if (found === undefined) throw new ContractError("not_found", "That message isn't in this conversation.");
      const { seqs } = found, more = seqs.length > THREAD_MESSAGES_MAX, shown = more ? [seqs[0]!, ...seqs.slice(1 - THREAD_MESSAGES_MAX)] : seqs;
      const opts = { kind: "bot" as const, sealed: sealed(ctx), ...standing(id) };
      return { thread: found.thread, events: shown.flatMap((seq) => projectRecords(host.history(id, { afterSeq: seq - 1, limit: 1 }), opts)), more };
    }),

    // Try again (the conversation part's button): the host decides, under the session's own ordering (`resendFailedTurn`):
    // the latest turn failed, it began from the user's own message (by the turn's recorded origin), nothing since, once.
    // The caller names the session and nothing else; a side thread, an agent, a coding session and a conversation another
    // computer runs are refused. Images the message names must still be held in full.
    [M.sessionResend.name]: handler(M.sessionResend, async ({ session }, ctx) => {
      const caller = requireUser(ctx, "try a turn again");
      refuseWhileUpdating(deps.updateGate);
      const v = reachable(session);
      // A coding session (the person's own, an agent's too) runs where it was started: its host's `resendFailedTurn` checks that.
      const coding = v.kind === "coding";
      if (!coding && (v.kind !== "bot" || v.bot === undefined || bots.mainSession(v.bot) !== session)) throw new ContractError("refused", "only a bot's own conversation or a coding session is tried again");
      if (!coding && !bots.botsRunHere().includes(v.bot!)) throw new ContractError("not_main", `this environment doesn't run ${v.bot}'s conversation now; send it again from the composer`);
      const { seq } = await host.resendFailedTurn(session, { device: caller.device ?? deps.localDevice }, (input) => {
        if (input.images !== undefined && input.images.length > 0) {
          try {
            checkedImages(caller, session, input.text, input.images);
          } catch {
            throw new ContractError("refused", "that message's pictures are no longer held in full; send it again from the composer");
          }
        }
      });
      return { seq };
    }),

    [M.sessionPost.name]: handler(M.sessionPost, async ({ id, kind, text, label }, ctx) => {
      if (ctx.caller.kind !== "plugin") throw new MethodError(ERR.INVALID_REQUEST, "session.post is a plugin's (conversation.post)");
      const pluginId = ctx.caller.pluginId;
      reachable(id);
      deps.mayPost?.(pluginId, id);
      const { seq } = kind === "note"
        ? await host.deliver(id, { from: "note", label: (label ?? pluginId).slice(0, 120), text, by: { kind: "plugin", pluginId } })
        : await host.deliver(id, { from: "plugin", pluginId, text });
      return { seq };
    }),

    // The answer to a session's `AskUserQuestion` (§5.5): the user's, from any of their clients, or a plugin's that
    // shows the question (`conversation.post`); never a session's, so no bot answers its own or another's.
    [M.sessionAnswer.name]: handler(M.sessionAnswer, async ({ id, callId, answers, notes, skipped }, ctx) => {
      const caller = ctx.caller;
      if (caller.kind !== "user" && caller.kind !== "plugin") throw new MethodError(MOSS_ERR.NOT_THE_USER, "only the user, or a plugin showing the question, answers it");
      const v = reachable(id);
      // A bot's own question does not wait: it is an open card, and the answer (or the skip) becomes the person's message to the bot. Only the
      // person starts that turn, so a plugin that shows the question may not answer it, and nothing but a user connection (an app or a phone) may.
      if (callId.startsWith(CONNECTOR_CALL_PREFIX) && deps.connectorQuestion !== undefined) {
        requireUser(ctx, "answer a connector's question");
        const said = deps.connectorQuestion(id, callId, { answers, skipped: skipped === true });
        if (said !== undefined) {
          if (!said.ok) throw new ContractError(said.code, said.message);
          await answerKept(id);
          return { ok: true as const };
        }
      }
      const card = deps.questions?.openCard(id, callId);
      if (card !== undefined) {
        const user = requireUser(ctx, "answer or skip a bot's question");
        refuseWhileUpdating(deps.updateGate);
        if (v.bot === undefined || bots.mainSession(v.bot) !== id) throw new ContractError("not_found", `no question ${callId} is open in ${id}`);
        if (!bots.botsRunHere().includes(v.bot)) throw new ContractError("not_main", `this environment doesn't run ${v.bot}'s conversation now: answer on the environment that does`);
        const settled = deps.questions!.settleOpen(id, callId, { answers, ...(notes === undefined ? {} : { notes }), skipped: skipped === true });
        if (!settled.ok) throw new ContractError(settled.code, settled.message);
        const message = { text: settled.text, clientMessageId: `${ANSWER_MESSAGE_ID_PREFIX}${callId}`, sentAt: deps.clock.now() };
        try {
          await bots.sendUserTo(v.bot, { text: message.text, device: user.device ?? deps.localDevice, sentAt: message.sentAt, clientMessageId: message.clientMessageId }, message);
        } catch (err) {
          settled.undo();
          throw err;
        }
        return { ok: true as const };
      }
      // A finished plan: starting it is the person's own press. One no turn waits on any more (the engine stopped, or they did) reaches the agent as their message.
      if (deps.questions?.isPlan(id, callId) === true) {
        const user = requireUser(ctx, "answer a session's plan");
        refuseWhileUpdating(deps.updateGate);
        const said = deps.questions.settlePlan(id, callId, { answers: skipped === true ? {} : answers, ...(notes === undefined ? {} : { notes }) });
        if (said !== undefined) {
          if (said.start) await deps.startAgentPlan?.(id);
          await answerKept(id);
          const text = said.start ? "Start with the plan." : said.words;
          if (text !== undefined) await host.sendUser(id, { text, device: user.device ?? deps.localDevice, sentAt: deps.clock.now(), clientMessageId: `${ANSWER_MESSAGE_ID_PREFIX}${callId}` });
          return { ok: true as const };
        }
      }
      if (deps.questions?.wasSettled(id, callId) === true) throw new ContractError("not_found", "That question was already answered or skipped.");
      const by = caller.kind === "user" ? "user" : `plugin:${caller.pluginId}`;
      if (skipped === true) requireUser(ctx, "skip an agent's question");
      const outcome = skipped === true ? deps.questions?.skip(id, callId) ?? { ok: false as const, code: "not_found" as const, message: `no question ${callId} is waiting in ${id}` } : deps.questions?.answer(id, callId, answers, by, notes)
        ?? { ok: false as const, code: "not_found" as const, message: `no question ${callId} is waiting in ${id}` };
      if (!outcome.ok) throw new ContractError(outcome.code, outcome.message);
      await answerKept(id);
      return { ok: true as const };
    }),

    [M.sessionInterrupt.name]: handler(M.sessionInterrupt, async ({ id }, ctx) => {
      requireUser(ctx, "interrupt a session");
      view(id);
      // The person's Stop: the stopped turn's messages don't start it again (`DurableSessionHost.interrupt`).
      await host.interrupt(id, { by: "user" });
      return { ok: true as const };
    }),

    [M.sessionStop.name]: handler(M.sessionStop, async ({ id }, ctx) => {
      requireUser(ctx, "stop a session");
      if (view(id).kind === "bot") throw new ContractError("refused", "a bot's conversation never stops; interrupt it instead");
      await there.settled(id);
      await host.stop(id, "stopped by the user");
      return { ok: true as const };
    }),

    [M.botsPause.name]: handler(M.botsPause, async ({ paused }, ctx) => {
      requireUser(ctx, "pause or resume the bots");
      await bots.setPaused(paused, ctx.caller);
      return { ok: true as const };
    }),

    [M.sessionRead.name]: handler(M.sessionRead, async ({ id, upTo, dismissQuestion }, ctx) => {
      requireUser(ctx, "read a session");
      if (upTo !== undefined || dismissQuestion !== undefined || host.get(id)?.unread === true) host.setOwn(id, {
        unread: false, ...(upTo === undefined ? {} : { seen: upTo }), ...(dismissQuestion === undefined ? {} : { dismissQuestion }),
      });
      return { ok: true as const };
    }),

    [M.sessionKeepAwake.name]: handler(M.sessionKeepAwake, async ({ id, on }, ctx) => {
      requireUser(ctx, "keep the environment awake");
      host.setOwn(id, { awake: on });
      return { ok: true as const };
    }),

    [M.sessionSetPlugin.name]: handler(M.sessionSetPlugin, async ({ id, plugin, on }, ctx) => {
      requireUser(ctx, "choose a session's plugins");
      if (view(id).kind !== "coding") throw new ContractError("refused", "Choose a coding session");
      host.setOwn(id, { plugin: { id: plugin, on } });
      await deps.pluginsSwitched?.(id);
      return { ok: true as const };
    }),

    [M.sessionOrganize.name]: handler(M.sessionOrganize, async ({ id, edit }, ctx) => {
      requireUser(ctx, "organize a session");
      host.organize(id, edit);
      return { ok: true as const };
    }),

    [M.sessionPin.name]: handler(M.sessionPin, async ({ id, seq, on }, ctx) => {
      requireUser(ctx, "pin an answer");
      host.pin(id, seq, on);
      return { ok: true as const };
    }),
    [M.sessionPins.name]: handler(M.sessionPins, async ({ id }, ctx) => {
      requireUser(ctx, "read pinned answers");
      return { pins: host.pins(id) };
    }),

    [M.sessionPutAway.name]: handler(M.sessionPutAway, async ({ id, card }, ctx) => {
      requireUser(ctx, "put a card away");
      host.putAwayClosing(id, card);
      return { ok: true as const };
    }),

    [M.sessionSetIcon.name]: handler(M.sessionSetIcon, async ({ id, icon }, ctx) => {
      requireUser(ctx, "choose a session's icon");
      // Any session this computer knows, a copy of another computer's included (and a record bot's conversation still waiting for its copy).
      if (host.get(id) === undefined && bots.awaitingView(id) === undefined) throw missing(host, id);
      host.icons.set(id, icon ?? undefined);
      return { ok: true as const };
    }),

    [M.sessionSetModel.name]: handler(M.sessionSetModel, async ({ id, model, effort }, ctx) => {
      requireUser(ctx, "switch a session's model");
      const v = view(id);
      if (v.kind === "bot") throw new ContractError("refused", "a bot's model is its user layer (bot.setUserLayer), which its conversation and side threads follow");
      if (v.kind === "side-thread") throw new ContractError("refused", "a side thread runs on its bot's model");
      if (v.status === "stopped" || v.status === "failed") throw new ContractError("closed", `session ${id} has ended`);
      const set = await deps.setAgentModel?.(id, model, effort);
      host.update(id, { model, effort: set?.noEffort === true ? null : effort ?? null });
      return { ok: true as const };
    }),

    [M.sessionSetLevel.name]: handler(M.sessionSetLevel, async ({ id, level, confirmed, planning }, ctx) => {
      requireUser(ctx, "choose a session's level");
      const v = view(id);
      // A bot, its side threads and its background agents use their computer's level; only a coding session has its own.
      if (v.kind !== "coding") throw new ContractError("refused", "a bot uses its environment's level, set in Settings");
      if (v.sideOf !== undefined) throw new ContractError("refused", "A side chat only reads. The session it stands beside has the level you choose.");
      if (v.status === "stopped" || v.status === "failed") throw new ContractError("closed", `session ${id} has ended`);
      // Fully automatic is the one level that asks first: the person's press in the composer, then this confirmation, from any client.
      // Following an environment that is there, or whose level isn't known here, is the same step.
      // A plan that is to go on at it is the same step; one that goes on at the level the session has now is none.
      if (planning !== undefined && level !== "read-only") throw new ContractError("invalid", "a session plans at read-only");
      const wanted = planning?.then ?? level ?? deps.followedLevel?.(id) ?? "automatic";
      if (wanted === "automatic" && confirmed !== true) throw new ContractError("refused", "fully automatic needs your confirmation first");
      if (deps.setAgentLevel === undefined) throw new ContractError("refused", "this environment can't change a session's level");
      const applies = await deps.setAgentLevel(id, level, planning);
      return { ok: true as const, applies };
    }),

    [M.sessionSetConfig.name]: handler(M.sessionSetConfig, async ({ id, option, value }, ctx) => {
      const caller = requireUser(ctx, "change a session's option");
      if (isPhoneCaller(caller)) {
        requirePairedPhone(caller, deps.phoneMay, "change a session's mode");
        const local = () => {
          const session = view(id);
          return session.kind === "coding" && "target" in stageTargetOf(session, bots, deps.computer);
        };
        if (!local() || !deps.composerModels) throw new ContractError("refused", "no local coding session");
        const modes = composerModes((await deps.composerModels(id)).options);
        requirePairedPhone(caller, deps.phoneMay, "change a session's mode");
        if (!local() || !modes.some(m => m.option === option && m.id === value)) throw new ContractError("refused", "this mode isn't offered");
      }
      const v = view(id);
      if (v.kind === "bot" || v.kind === "side-thread") throw new ContractError("refused", "a bot's conversation and side threads have no agent options");
      if (v.status === "stopped" || v.status === "failed") throw new ContractError("closed", `session ${id} has ended`);
      if (deps.setAgentOption === undefined) throw new ContractError("refused", "this session's runtime has no options to set");
      await deps.setAgentOption(id, option, value);
      return { ok: true as const };
    }),

    [M.sessionCompact.name]: handler(M.sessionCompact, async ({ id }, ctx) => {
      requireUser(ctx, "compact a session");
      const outcome = await host.compact(id, "user");
      if (outcome === "unsupported") throw new ContractError("refused", "this session's agent compacts its own conversation");
      if (outcome === "nothing") throw new ContractError("refused", "The conversation is still too short to compact.");
      if (outcome === "failed") throw new ContractError("conflict", "the compaction failed; the conversation is as it was");
      if (outcome === "skipped") throw new ContractError("refused", "the session can't compact now: the bots are paused, or another environment runs it");
      return { ok: true as const };
    }),

    [M.sessionOffers.name]: handler(M.sessionOffers, async ({ id }, ctx) => {
      requireUser(ctx, "read what a session's message box can do");
      const v = view(id);
      if (v.kind !== "coding") throw new ContractError("refused", "only a coding session has these");
      const { sideChats, ...offers } = await deps.agentOffers?.(id) ?? { joins: false, compacts: false, commands: [] };
      // None beside a side chat.
      return { ...offers, ...(sideChats === true && v.sideOf === undefined ? { sideChats } : {}), waiting: host.waitingMessages(id).slice(0, 200) };
    }),
    ...Object.fromEntries(([[M.sessionAddFolder, true], [M.sessionRemoveFolder, false]] as const).map(([m, on]) => [m.name, handler(m, async ({ id, folder }, ctx) => {
      requirePairedPhone(requireUser(ctx, "change a session's folders"), deps.phoneMay, "change a session's folders");
      if (view(id).kind !== "coding") throw new ContractError("refused", "only a coding session takes more folders");
      if (deps.setAgentFolder === undefined) throw new ContractError("refused", "this session can't take more folders");
      await deps.setAgentFolder(id, folder, on);
      return { ok: true as const };
    })])),
    [M.sessionChangeFolder.name]: handler(M.sessionChangeFolder, async ({ id, folder }, ctx) => {
      requireUser(ctx, "change a session's folder");
      if (view(id).kind !== "coding") throw new ContractError("refused", "only a coding session works in a folder of its own");
      if (deps.changeAgentFolder === undefined) throw new ContractError("refused", "this session can't change its folder");
      await deps.changeAgentFolder(id, folder);
      return { ok: true as const };
    }),
    [M.sessionUnlinkPr.name]: handler(M.sessionUnlinkPr, async ({ id, url }, ctx) => {
      requireUser(ctx, "take a pull request off a session");
      const had = view(id).kind === "coding" ? host.linkedPrs(id) : [];
      if (!had.includes(url)) throw new ContractError("not_found", "That pull request isn't linked to this session.");
      host.setLinkedPrs(id, had.filter((u) => u !== url));
      return { ok: true as const };
    }),
    [M.sessionSetStyle.name]: handler(M.sessionSetStyle, async ({ id, style }, ctx) => {
      requireUser(ctx, "change a session's answer style");
      if (view(id).kind !== "coding") throw new ContractError("refused", "only a coding session has an answer style");
      if (deps.setAgentStyle === undefined) throw new ContractError("refused", "this session has no answer style");
      await deps.setAgentStyle(id, style);
      return { ok: true as const };
    }),
    [M.sessionSetManyAgents.name]: handler(M.sessionSetManyAgents, async ({ id, on }, ctx) => {
      requireUser(ctx, "let a session work with many agents at once");
      if (view(id).kind !== "coding" || deps.setAgentMany === undefined) throw new ContractError("refused", MANY_REFUSED);
      await deps.setAgentMany(id, on);
      return { ok: true as const };
    }),
    [M.sessionSetCompactAt.name]: handler(M.sessionSetCompactAt, async ({ id, size }, ctx) => {
      requireUser(ctx, "change when a session's conversation is made short");
      if (view(id).kind !== "coding") throw new ContractError("refused", "only a coding session has this");
      if (deps.setAgentCompactAt === undefined) throw new ContractError("refused", "this session's agent decides that itself");
      await deps.setAgentCompactAt(id, size);
      return { ok: true as const };
    }),
    [M.sessionTakeBack.name]: handler(M.sessionTakeBack, async ({ id, seq }, ctx) => {
      requireUser(ctx, "take a message back");
      return host.takeBack(id, seq);
    }),
    [M.sessionSendWaiting.name]: handler(M.sessionSendWaiting, async ({ id, seq }, ctx) => {
      requireUser(ctx, "send a waiting message");
      await host.sendWaiting(id, seq);
      return { ok: true as const };
    }),

    [M.botHome.name]: handler(M.botHome, async ({ bot, path }, ctx) => {
      const caller = requireUser(ctx, "view a bot's files");
      const check = deps.homeReads;
      if (caller.client !== "app" || !isLocal(caller) || !check) throw new ContractError("refused", "Bot files are unavailable here.");
      if (!bots.has(bot)) throw new ContractError("not_found", "No such bot.");
      if (!bots.botsRunHere().includes(bot)) throw new ContractError("refused", "View the files where this bot runs.");
      const session = bots.mainSession(bot);
      if (host.get(session)?.bot !== bot) throw new ContractError("refused", "This bot's conversation is unavailable.");
      return botHome(deps.home, bot, path, session, check);
    }),

    // For MOSS's main process: where a file its window shows is on this disk, or open it. The checks are `bot.home`'s and the reply-file door's.
    [M.botFile.name]: handler(M.botFile, async ({ bot, file, action }, ctx) => {
      const caller = requireUser(ctx, "open a bot's file");
      const check = deps.homeReads;
      if (caller.client !== "app" || !isLocal(caller) || !check) throw new ContractError("refused", "Bot files are unavailable here.");
      if (!bots.has(bot)) throw new ContractError("not_found", "No such bot.");
      const session = bots.mainSession(bot);
      if (host.get(session)?.bot !== bot) throw new ContractError("refused", "This bot's conversation is unavailable.");
      const opens = action === "open" || action === "reveal";
      try {
        if ("path" in file) {
          if (!bots.botsRunHere().includes(bot)) throw new ContractError("refused", "Open the file where this bot runs.");
          const { place } = await botHome(deps.home, bot, file.path, session, check, action === "reveal" ? "folder" : "place");
          if (!opens) return { path: place };
          if (action === "reveal") { await (replyDoorDeps().open ?? osOpen)(place, true); return {}; }
          // One that would run when it is opened is shown in its folder, as a path in a tool's row is.
          const head = Buffer.alloc(16), h = await open(place, "r");
          try { await h.read(head, 0, 16, 0); } finally { await h.close(); }
          await (replyDoorDeps().open ?? osOpen)(place, refusedKind(place, head) !== undefined);
          return {};
        }
        if ("library" in file) {
          const named = namedBy(file.library), d = namedDeps(true);
          if (named === undefined) throw new ContractError("not_found", "no such file");
          if (opens) { const r = await openNamed(d, named.session, named.name, action); return r.why !== undefined ? { why: r.why } : r.exists === false ? { why: `${r.name} isn't there any more.` } : {}; }
          return placeOf(d, named.session, named.name, action === "near");
        }
        const { seq, n } = file, kept = isKept(session, seq, n);
        if (opens) {
          const r: Awaited<ReturnType<typeof openNamed>> = kept ? await openNamed(namedDeps(true), session, { seq, n }, action) : await openReplyFile(replyDoorDeps(), session, seq, n, action);
          return r.why !== undefined ? { why: r.why } : r.exists === false ? { why: `${r.name} isn't there any more.` } : {};
        }
        if (kept) {
          return placeOf(namedDeps(true), session, { seq, n }, action === "near");
        }
        const entry = listedFile(replyDoorDeps(), session, seq, n);
        if (entry === undefined) throw new ContractError("not_found", "no file is listed there");
        const path = await checkedLocal(replyDoorDeps(), session, entry);
        return (await stat(path).catch(() => undefined))?.isFile() === true ? { path } : { why: `${entry.name} isn't there any more.` };
      } catch (err) {
        if (!(err instanceof ContractError)) throw new ContractError("refused", "The file couldn't be opened here.");
        if (err.code !== "refused" && err.code !== "computer_offline" && err.code !== "not_found") throw err;
        return { why: err.message.slice(0, 500) };
      }
    }),

    // (A phone reads those of the bots it sees; what a bot remembers is changed at a computer.)
    [M.memoryList.name]: handler(M.memoryList, async ({ bot }, ctx): Promise<{ entries: MemoryEntry[] }> => {
      seenByPhone(ctx, bot);
      const dir = botPaths(deps.home, bot).memory;
      if (!bots.has(bot) && !existsSync(dir)) throw new ContractError("not_found", `no bot ${bot}`);
      return { entries: listMemory(dir) };
    }),

    [M.memoryRead.name]: handler(M.memoryRead, async ({ bot, path }, ctx) => { seenByPhone(ctx, bot); return { text: readMemory(botPaths(deps.home, bot).memory, path) }; }),
  };
}

export interface PeerSessionMethodsDeps {
  /** The MOSS home, beside which a session's pictures are kept. Without it a relayed message carries none. */
  home?: string;
  bots: Pick<BotService, "has" | "botsRunHere" | "mainSession" | "computerFor">;
  host: Pick<DurableSessionHost, "get" | "sendUser" | "deliver"> & Partial<Pick<DurableSessionHost, "botsThatWrote" | "runsElsewhere" | "canResume" | "unsure">>;
  clock: Pick<Clock, "now">;
  /** The paired devices (lane H): whose answer key signs a user's message. Without it, no relayed message is signed. */
  devices?: Pick<DeviceRegistry, "get" | "verifyAnswer">;
  /** Lane M's update gate: a relayed message is refused, typed, while an update restarts the daemon. */
  updateGate?: UpdateGateLike;
}

/** The receiving side of `peer.session.send` (§6.4): a user's message another computer relays to a session here, a bot's
 *  conversation this computer runs or any other session it runs. It counts as the user's turn with the sending device's good signature (N3), or,
 *  unsigned and by the one door, when the engine that carried it took it from the person themselves (`KeptAct.person`); otherwise it still arrives, as the user's words in a turn that isn't the user's. */
/** A picture of the person's next message to a session this computer keeps, typed at another of their computers. */
export function stagePictureHere(o: { home: string; host: Pick<DurableSessionHost, "get" | "keptHere"> & TellsMissing }, p: { id: string; mediaType: StageImageMediaType; dataBase64: string }): string {
  const v = o.host.get(p.id);
  if (v === undefined) throw missing(o.host, p.id, "That session isn't here.");
  if ((v.kind !== "coding" && v.kind !== "agent") || !o.host.keptHere(p.id)) throw new ContractError("not_found", "That session isn't here.");
  try {
    return stageSessionImage({ sessionId: p.id, mediaType: p.mediaType, dataBase64: p.dataBase64 }, { folder: join(sentRootOf(o.home, p.id), p.id) });
  } catch (err) {
    throw err instanceof StageImageRefusal && !err.internal ? new ContractError("refused", err.message) : new ContractError("failed", "the image couldn't be staged");
  }
}

export function peerSessionMethods(deps: PeerSessionMethodsDeps): Record<string, MethodHandler> {
  const P = DEVICES_METHODS.peerSessionDeliver;
  const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
  /** The session a relayed message of the person's goes to, or why not: a bot's main conversation this computer runs, or any other
   *  session this computer runs (an agent, a coding session, a side thread, which answers as it does the person's own message here).
   *  Never a copy of a session another computer runs. */
  const runningSession = (id: string, method: string, relayer: string) => {
    const v = deps.host.get(id);
    if (!v) throw missing(deps.host, id);
    if (v.kind === "bot") return runningBot(id, method);
    // Only a paired computer of the person's, not revoked: the link keeps others out, and this checks the registry again where a session other than a bot's is reached.
    const d = deps.devices?.get(relayer);
    if (deps.devices !== undefined && (d === undefined || d.revokedAt !== undefined || !d.runsCore)) throw new ContractError("refused", `${method} comes only from a paired environment`);
    if (v.kind === "side-thread") throw new ContractError("refused", sideThreadWords);
    if (deps.host.runsElsewhere?.(id) === true) throw new ContractError("refused", `${id} runs on ${v.computer}, not here`);
    return v;
  };
  /** A bot's main conversation this computer runs, or why not. */
  const runningBot = (id: string, method: string) => {
    const v = deps.host.get(id);
    if (!v) throw missing(deps.host, id);
    if (v.kind !== "bot" || v.bot === undefined || !deps.bots.has(v.bot) || deps.bots.mainSession(v.bot) !== id) {
      throw new ContractError("refused", `${method} reaches only a bot's main conversation; ${id} is a ${v.kind} session`);
    }
    if (!deps.bots.botsRunHere().includes(v.bot)) throw new ContractError("not_main", `this environment doesn't run ${v.bot}'s conversation now`);
    return v;
  };
  return {
    [P.name]: handler(P, async ({ id, message, device, sentAt, spoken }, ctx) => {
      if (ctx.caller.kind !== "peer") throw new MethodError(MOSS_ERR.ROLE_REFUSED, "peer.session.send comes only from another environment over the link");
      refuseWhileUpdating(deps.updateGate);
      const relayedBy = ctx.caller.device;
      // A bot's main conversation, or any other session, this computer runs takes a relayed message of the person's, on the terms a bot's
      // has: from a paired computer over the link, the same checks below, and this computer's own level and cards govern what it then does.
      const v = runningSession(id, P.name, relayedBy);
      if (message.text.trim() === "") throw new ContractError("invalid", "a message needs text");
      if (message.clientMessageId.startsWith(ANSWER_MESSAGE_ID_PREFIX)) throw new ContractError("invalid", reservedMessageIdWords);
      // A session's pictures were staged here before the message (`picture.put`). A bot's conversation takes none this way yet.
      let images: UserMessageImageRef[] | undefined;
      if (message.images !== undefined && message.images.length > 0) {
        if (v.kind === "bot" || deps.home === undefined) throw new MethodError(ERR.INVALID_PARAMS, "a relayed message can't carry images yet", { code: IMAGE_REFERENCE_INVALID });
        try {
          const folder = join(sentRootOf(deps.home, id), id);
          images = validateImageRefs(id, message.text, await Promise.all(message.images.map(async (i) => ({ ...i, path: await cameAlong(folder, id, i.path) }))), { mossHome: deps.home, folder, stagedOnly: true });
        } catch (err) {
          throw err instanceof StageImageRefusal ? new MethodError(ERR.INVALID_PARAMS, err.message, { code: err.code }) : err;
        }
      }
      const signed = deps.devices === undefined ? false : await verifyUserMessage({ session: id, device, message }, { now: deps.clock.now(), sha256, devices: deps.devices });
      const wakes = deps.host.canResume?.(id) === true, saying = deps.host.sendUser(id, {
        text: message.text,
        device,
        sentAt: message.sentAt ?? sentAt,
        clientMessageId: message.clientMessageId,
        ...(message.replyTo === undefined ? {} : { answers: message.replyTo, ...(message.replyOn === undefined ? {} : { answersOn: message.replyOn }) }),
        ...(images === undefined ? {} : { images }),
        ...(message.files === undefined ? {} : { files: message.files }),
        // A signature is what counts where there is one; without, the engine that took it from the person themselves (`MethodContext.person`).
        relayed: { by: relayedBy, signed, ...(message.signature === undefined && ctx.person === true ? { person: true as const } : {}) },
        ...(spoken === undefined ? {} : { spoken }),
        ...(message.wait === true && v.kind !== "bot" ? { wait: true as const } : {}),
      });
      if (!wakes) ctx.stands?.();
      return { seq: (await saying).seq };
    }),
  };
}

/** A picture staged on the other computer just before the session was handed over came along with the session, and the message still
 *  names it as it was there: its place here. Any other path stays as it is. */
async function cameAlong(folder: string, session: string, path: string): Promise<string> {
  const [name, images, of] = path.split(/[/\\]/).reverse();
  if (images !== "images" || of !== session || name === undefined) return path;
  return realpath(join(folder, "images", name)).catch(() => path);
}

/** The link's answer for what a method handler threw: a `ContractError` with the refusal's own code and detail, since the
 *  link carries only a `ContractError`'s code (anything else crosses as `failed`, which a sender tries again). A code the
 *  handler's error names is kept; otherwise the JSON-RPC code says it (bad params are `invalid`, an update's restart is
 *  `busy`, a refusal is `refused`). */
export function contractErrorOf(err: unknown): unknown {
  if (!(err instanceof MethodError)) return err;
  const { code: named, ...detail } = err.data ?? {};
  const known = (CONTRACT_ERROR_CODES as readonly unknown[]).includes(named) ? (named as ContractErrorCode) : undefined;
  const code: ContractErrorCode = known
    ?? (detail["reason"] === "update-restarting" ? "busy"
      : err.code === ERR.INVALID_PARAMS ? "invalid"
      : err.code === ERR.NOT_FOUND ? "not_found"
      : err.code === ERR.INTERNAL ? "failed"
      : "refused");
  return new ContractError(code, err.message, { ...detail, rpc: err.code });
}

/** `peer.session.send` as another computer's link request: the one door `peerSessionMethods` has for the person's message
 *  to a session this computer runs (a bot's conversation, an agent, a coding session), mounted on the link. A request comes only from a paired, unrevoked
 *  computer that runs MOSS (`mountUserMessageRelay`), and is answered by the same handler as the IPC door, with the
 *  relaying computer as its `peer` caller; its refusals cross with their own codes (`contractErrorOf`). */
/** The same by the one door (`session.send` from another of the person's environments, `MethodContext.sent`): the same handler, with its refusals whole. */
export function sentThere(methods: Record<string, MethodHandler>): (raw: unknown, ctx: MethodContext) => Promise<unknown> {
  return async (raw, ctx) => {
    if (ctx.sent === undefined || ctx.from === undefined) throw new ContractError("invalid", "a message from another environment says which device it is from");
    try { return await methods[DEVICES_METHODS.peerSessionDeliver.name]!({ ...(raw as object), ...ctx.sent }, { caller: { kind: "peer", device: ctx.from.device }, ...(ctx.person === undefined ? {} : { person: ctx.person }), ...(ctx.stands === undefined ? {} : { stands: ctx.stands }) }); } catch (err) { throw contractErrorOf(err); }
  };
}

export function mountPeerUserMessageDoor(
  transport: Pick<LinkTransport, "handle">,
  registry: Pick<FileDeviceRegistry, "get">,
  methods: Record<string, MethodHandler>,
): Unsubscribe {
  const send = methods[DEVICES_METHODS.peerSessionDeliver.name];
  if (send === undefined) throw new Error(`${DEVICES_METHODS.peerSessionDeliver.name} has no handler to mount`);
  return mountUserMessageRelay(transport, registry, async (params, from) => {
    try {
      return (await send(params, { caller: { kind: "peer", device: from } })) as { seq: number };
    } catch (err) {
      throw contractErrorOf(err);
    }
  });
}
