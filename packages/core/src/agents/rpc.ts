// Lane K's methods of the protocol's agents area (packages/protocol/src/agents.ts), as handlers lane C's server mounts
// (C-M1: roles, tokens, the caller check). Each checks its params with the method's own schema and throws a
// `ContractError` the server maps to its JSON-RPC code. The bridge's own methods (`bridge.*`, `glossary.query`) are
// served on the daemon's main socket in the bridge role (bridge/handlers.ts), bound to one agent session each.
//
// `session.setModel` for agents and coding sessions is lane D's method; D's handler calls `AgentManager.setModel`.
import { randomUUID } from "node:crypto";
import { AGENTS_METHODS, AgentDefView, ERR, SESSIONS_METHODS, levelAbove, type Level, type AgentBackendView, type AgentPlaceCall, type BackendMark, type Caller, type MethodSpec, type SessionView, type StartAbout } from "@waifucave/moss-protocol";
import type { z } from "zod";
import type { AgentBackend } from "../contracts/agent-backend";
import type { PluginRegistry } from "../contracts/plugin-registry";
import { ContractError } from "../contracts/common";
import { pagePlaceOf, windowWords } from "../mcp-apps/window-words";
import { MethodError, toMethodError, type MethodContext } from "../rpc/handler";
import type { OneDoorOptions } from "../links/one-door";
import { isPhoneCaller, requirePairedPhone } from "../rpc/phone-door";
import { canOrchestrate } from "./projects";
import type { AgentManager, AgentRequest } from "./manager";
import { startedId } from "./started-id";
import { MOSS_CODE_ID } from "./moss-code/backend";
import { agentTaskText, type AgentDefinitionView } from "./tools";
import { checkHeldStart } from "./held-tools";
import type { BackendLook } from "./backend-look";
import type { AgentStartOptions } from "../contracts/agent-start";
import type { AnyPlace, Worktree } from "./places";
import { besideCall, besideOf, type Beside, type Besides } from "./beside";
import { moveCall, type SessionMoves } from "./moves";
import type { StartThere } from "./hand-over";
import type { KeptThere } from "../sessions/kept-there";
import { awayError, awayWords } from "../links/away";

export interface AgentMethodsOptions {
  manager: AgentManager;
  backends: () => readonly AgentBackend[];
  /** This computer's name. */
  computer: string;
  /** Display names by backend id; the id when missing. */
  names?: Readonly<Record<string, string>>;
  /** Agent definitions from plugins (`pluginAgentDefinitions` over B-M2's registry). */
  definitions?: () => AgentDefView[];
  /** A plugin's agent definition by the name Glossary gives it (`<plugin>:<id>`), among those that reach a code session
   *  on `backend` (the plugin's scope and `onlyBackends`). As for a bot's `Agent` call it brings words only: its
   *  instructions go before the user's prompt; the backend, folder, computer, model and effort are the user's. */
  definition?: (name: string, backend: string) => AgentDefinitionView | undefined;
  /** This computer's device id: the device of a user's call made on this computer (the app or the terminal here), whose
   *  caller names none. */
  localDevice: () => string;
  /** Each backend's look (`agent.backends`: its icon and colours; spec revision 20, §9.5). Without it none carries one. */
  looks?: (ids: readonly string[]) => Promise<ReadonlyMap<string, BackendLook>>;
  /** What a person starts with before a session exists, and what they started last (`agent.options`, `agent.recent`; the
   *  person's own `agent.start` is remembered through it). Without it neither method is served. */
  startOptions?: AgentStartOptions;
  /** Where a session starts, here and on the person's other environments (`places.ts`). Without it only this computer's
   *  folders are started in, by name, and there are no worktrees or clones. */
  place?: () => AnyPlace | undefined;
  /** Moving a session to another environment (`moves.ts`). */
  moves?: () => SessionMoves | undefined;
  /** Side chats, and going on from an answer in a new session (`beside.ts`). */
  besides?: () => Besides | undefined;
  /** The copy here of a session another computer just made (`HandOver.followed`). */
  followed?: (made: unknown, computer: string) => string;
  /** A session this computer keeps (`session.putFile`). */
  session?: (id: string) => SessionView | undefined;
  /** Which of the person's environments keeps a session, and what they do with it there. */
  there?: () => KeptThere | undefined;
  /** Starts a session on another computer, which keeps it (`HandOver.startThere`). */
  startThere?: () => StartThere | undefined;
  /** Finishes a project where its main agent runs (`Projects.finish`); without it, only one of this computer's. */
  finishProject?: (id: string) => Promise<void>;
  /** The other environment that was asked to move a session, by the session: it says how that went, wherever the session is then. */
  movedBy?: Map<string, string>;
  now?: () => number;
  /** Whether the paired phone `device` may start a session now (`mayStartSessions` over the device registry's record of it).
   *  `agent.start` from a phone's connection (`remote`) is refused unless this says yes; without it none is let start. */
  phoneMayStart?: (device: string) => boolean;
  phoneChats?: () => Pick<import("../deletion/private-chats").PrivateChats, "hold" | "started"> | undefined;
}

/** `from`: another of the person's environments carried it here. `by`, `named`: what the engine starts for an agent (`MethodContext`). */
export type AgentMethod = (params: unknown, ctx: Pick<MethodContext, "caller" | "from" | "by" | "named" | "copyOf" | "once" | "window" | "stream" | "pages">) => Promise<unknown>;

/** How long a phone's `agent.backends` and `agent.options` answers are reused: each looks at programs on this computer (a
 *  version line, a model list command), and a phone's sheet may ask on every open. */
export const PHONE_LOOK_TTL_MS = 30_000;

/** What a phone's sheet is shown of a backend: what it needs to draw the choice and to say what a start will ask. Left out: the
 *  program's version line (the program's own output, which a phone has no use for). Backends a person can't start are not listed. */
export function backendsForPhone(backends: readonly AgentBackendView[]): AgentBackendView[] {
  return backends.filter((b) => b.userStartable).map((b) => ({ ...b, computers: b.computers.map(({ version: _version, ...rest }) => rest) }));
}


function parse<S extends MethodSpec>(spec: S, raw: unknown): z.output<S["params"]> {
  const r = spec.params.safeParse(raw ?? {});
  if (!r.success) throw new ContractError("invalid", `${spec.name}: ${r.error.issues.map((i) => `${i.path.join(".") || "params"}: ${i.message}`).join("; ")}`);
  return r.data as z.output<S["params"]>;
}

/** What a refused start is about, where the refusal doesn't say itself. */
function aboutStart(err: unknown): ContractError | undefined {
  if (!(err instanceof ContractError) || err.detail?.about !== undefined) return undefined;
  const about: StartAbout = ["offline", "computer_offline", "timeout", "closed"].includes(err.code) ? "environment"
    : err.code === "fenced" || err.code === "not_found" || /\b(root|folder)\b/i.test(err.message) ? "folder" : "agent";
  return new ContractError(err.code, err.message, { ...err.detail, about });
}

export function agentMethods(o: AgentMethodsOptions): Record<string, AgentMethod> {
  const now = o.now ?? Date.now;
  /** A phone's reads of what looks at programs here, kept for `PHONE_LOOK_TTL_MS` (by what was asked, not by who asks). */
  const looked = new Map<string, { at: number; value: Promise<unknown> }>();
  /** A phone's read: only a phone that is still paired with an answer key (as for a start); with a `key`, an answer under
   *  `PHONE_LOOK_TTL_MS` old is reused instead of looking at the programs again. */
  const phoneRead = (caller: Caller, key: string | undefined, make: () => Promise<unknown>): Promise<unknown> => {
    if (caller.kind !== "user" || caller.device === undefined || o.phoneMayStart?.(caller.device) !== true) {
      throw new ContractError("refused", "this phone isn't paired with an answer key any more, so it can't read what a session starts with here");
    }
    if (key === undefined) return make();
    const t = now();
    const had = looked.get(key);
    if (had !== undefined && t - had.at < PHONE_LOOK_TTL_MS) return had.value;
    const value = make();
    looked.set(key, { at: t, value });
    // A failed look is not kept.
    value.catch(() => { if (looked.get(key)?.value === value) looked.delete(key); });
    while (looked.size > 64) looked.delete(looked.keys().next().value as string);
    return value;
  };
  const desktopBackends = async (): Promise<{ backends: AgentBackendView[] }> => {
    {
      const backends: AgentBackendView[] = [];
      const list = o.backends();
      const looks = await o.looks?.(list.map((b) => b.id)).catch(() => undefined);
      // Every backend is looked at at once: each detection runs the program's `--version`, and one after another a slow one
      // (an adapter MOSS provides is checked too) held the whole answer, and the names with it, behind the others.
      const detected = await Promise.all(list.map((b) => b.detect({ background: true }).catch(() => ({ installed: false, sandboxed: false, version: undefined }))));
      for (const [i, b] of list.entries()) {
        const d = detected[i]!;
        const marks = new Set<BackendMark>(b.quirks.marks);
        if (d.installed && !d.sandboxed) marks.add("unsandboxed");
        backends.push({
          id: b.id,
          name: o.names?.[b.id] ?? (b as { name?: string }).name ?? b.id,
          pluginId: b.pluginId,
          // Devin's cloud is ACP with cloud placement (spec §9.3); a cloud agent with no command to start is a vendor's
          // own API. Local backends, the in-process ones included, are ACP.
          protocol: b.quirks.placement === "cloud" && Object.keys(b.quirks.launch.command).length === 0 ? "cloud" : "acp",
          placement: b.quirks.placement,
          userStartable: b.userStartable !== false,
          canOrchestrate: canOrchestrate(b),
          ...besideOf(b),
          ...(b.quirks.sessions.list && b.quirks.sessions.load.supported && b.quirks.placement === "local" ? { outsideSessions: true } : {}),
          ...(looks?.get(b.id)?.icon === undefined ? {} : { icon: looks.get(b.id)!.icon! }),
          ...(looks?.get(b.id)?.iconDark === undefined ? {} : { iconDark: looks.get(b.id)!.iconDark! }),
          ...(looks?.get(b.id)?.color === undefined ? {} : { color: looks.get(b.id)!.color! }),
          ...(looks?.get(b.id)?.color2 === undefined ? {} : { color2: looks.get(b.id)!.color2! }),
          computers: [{
            computer: o.computer, installed: d.installed, sandboxed: d.sandboxed, marks: [...marks],
            ...(d.version === undefined ? {} : { version: d.version.slice(0, 64) }),
          }],
        });
      }
      return { backends };
    }
  };
  const place = (): AnyPlace => {
    const at = o.place?.();
    if (at === undefined) throw new ContractError("refused", "Sessions can't be set up here yet. Try again in a moment.", { about: "environment" });
    return at;
  };
  const elsewhere = (computer: string | undefined): computer is string => computer !== undefined && o.place?.()?.elsewhere(computer) === true;
  // What begins with a start is done where it is to be: the one door takes the call there (links/one-door.ts), and that environment's handler here
  // answers it whole. What asks another environment step by step below (`elsewhere`) is only for one whose MOSS is older (`OTHER_WAYS.start`).
  /** One question about a place, for the person. */
  const asked = <S extends MethodSpec>(spec: S, call: AgentPlaceCall, more: (p: Record<string, unknown>) => Record<string, unknown> = () => ({})): AgentMethod => async (raw, ctx) => {
    const { computer, ...rest } = parse(spec, raw) as { computer: string };
    if (ctx.caller.kind !== "user") throw new ContractError("refused", "only the person sets up a session");
    requirePairedPhone(ctx.caller, o.phoneMayStart, "set up a session");
    return place().ask(computer, call, { ...rest, ...more(rest) });
  };
  const moves = (ctx: { caller: Caller }): SessionMoves => {
    if (ctx.caller.kind !== "user") throw new ContractError("refused", "only the person moves a session");
    // A phone's move lets a session go on elsewhere, so it is held to what its start is held to.
    requirePairedPhone(ctx.caller, o.phoneMayStart, "move a session");
    const at = o.moves?.();
    if (at === undefined) throw new ContractError("refused", "Sessions can't be moved here yet. Try again in a moment.");
    return at;
  };
  const A = AGENTS_METHODS;
  /** A chat (`agents/chat.ts`): MOSS's own agent, on the environment it is started on. */
  const older = (computer: string, what: string): ContractError => new ContractError("refused", `${computer}'s MOSS is older, so ${what} can't be started on it from here. Update MOSS there.`, { about: "environment" });
  /** The id of the message a session begins with; one written in a window, or a phone, that can show a tool's page is known by it. */
  const firstWords = (ctx: { caller: Caller; once?: string | undefined; window?: true | undefined; pages?: true | undefined }): string => {
    const id = ctx.once ?? randomUUID();
    const place = pagePlaceOf(ctx);
    if (place !== undefined) windowWords.heard(id, place);
    return id;
  };
  /** The person's first message to a session just begun on `computer`, which keeps it. `by`: another session's agent began it, so these aren't their words. */
  const saidThere = async (there: KeptThere, computer: string, id: string, text: string, { caller, window, pages, by }: { caller: Extract<Caller, { kind: "user" }>; window?: true | undefined; pages?: true | undefined; by?: unknown }): Promise<{ session: string }> => {
    const message = { text, clientMessageId: firstWords({ caller, window, pages }), sentAt: Date.now() };
    if (text !== "") await there.send(computer, id, { ...message, device: caller.device ?? o.localDevice() }, message, by === undefined ? true : undefined).catch((err: unknown) => {
      const lost = !(err instanceof ContractError) || ["offline", "computer_offline", "timeout", "closed"].includes(err.code);
      throw new ContractError(lost ? "computer_offline" : err.code, `${lost ? `Your message didn't reach ${computer}.` : err.message} The session is there, without your message.`, { about: "environment" });
    });
    return { session: id };
  };
  const startChat = async (p: z.output<typeof AGENTS_METHODS.agentStart.params>, ctx: { caller: Extract<Caller, { kind: "user" }>; once?: string | undefined; window?: true | undefined; pages?: true | undefined; by?: unknown }): Promise<{ session: string }> => {
    if (p.backend !== MOSS_CODE_ID) throw new ContractError("refused", "Chats are with MOSS's own agent.", { about: "agent" });
    if (p.root !== undefined || p.projectName !== undefined || p.worktree !== undefined || p.definition !== undefined) throw new ContractError("invalid", "A chat has a folder of its own.", { about: "folder" });
    const started = o.startThere?.(), there = o.there?.();
    if (elsewhere(p.computer) && started !== undefined && there !== undefined) {
      const id = await started(p.computer, { backend: p.backend, chat: true, ...(p.model === undefined ? {} : { model: p.model }), ...(p.effort === undefined ? {} : { effort: p.effort }), ...(ctx.caller.client === "app" || isPhoneCaller(ctx.caller) ? { visual: true as const } : {}) })
        // (An older MOSS starts only in a folder.)
        .catch((err: unknown) => { if (err instanceof ContractError && err.code === "invalid") return undefined; throw aboutStart(err) ?? err; });
      if (id === undefined) throw older(p.computer, "a chat");
      return saidThere(there, p.computer, id, p.prompt ?? "", ctx);
    }
    if (p.computer !== o.computer) throw new ContractError("refused", "A chat runs on the environment it is started on.", { about: "environment" });
    const r = await o.manager.startChat({
      caller: { kind: "user", device: ctx.caller.device ?? o.localDevice(), clientMessageId: firstWords(ctx) }, prompt: p.prompt ?? "", ...(ctx.once === undefined ? {} : { id: startedId(ctx.once) }),
      ...(p.model === undefined ? {} : { model: p.model }), ...(p.effort === undefined ? {} : { effort: p.effort }),
      ...(ctx.caller.client === "app" || isPhoneCaller(ctx.caller) ? { visual: true } : {}), ...(p.private === true ? { private: true as const } : {}),
    }).catch((err: unknown) => { throw aboutStart(err) ?? err; });
    return { session: r.sessionId };
  };

  /** A session the person starts, or a project with what they say about it. */
  const begin = async (p: z.output<typeof AGENTS_METHODS.agentStart.params>, ctx: Parameters<AgentMethod>[1], project?: AgentRequest["project"]): Promise<{ session: string }> => {
    if (ctx.caller.kind !== "user") throw new ContractError("refused", "only the user starts a coding session");
    // A phone's start (the owner's decision of 2026-11-24): the same call and the same checks below, with two more. The phone
    // is still a paired phone with an answer key (read from the registry now, so a revocation ends it). One it names on another of
    // the person's environments is handed on as the desktop's is: that environment starts it and keeps it, never this one for it.
    const fromPhone = isPhoneCaller(ctx.caller);
    if (p.projectName !== undefined && ((!fromPhone && ctx.caller.client !== "app") || p.definition !== undefined || !p.projectName.trim() || /[\r\n]/.test(p.projectName))) {
      throw new ContractError("refused", "Start a named project in MOSS Code with a coding agent.");
    }
    if (fromPhone) {
      if (ctx.caller.device === undefined || o.phoneMayStart?.(ctx.caller.device) !== true) throw new ContractError("refused", "this phone isn't paired with an answer key any more, so it can't start a session here");
      if (p.computer !== o.computer && (!elsewhere(p.computer) || o.startThere?.() === undefined || o.there?.() === undefined)) throw new ContractError("refused", `a phone starts a session on the environment it is linked to (${o.computer}), not on ${p.computer.slice(0, 80)}`);
    }
    if (o.backends().find((b) => b.id === p.backend)?.userStartable === false) throw new ContractError("refused", `${p.backend.slice(0, 64)} is not an agent a person opens a session with`);
    if (p.private === true && (p.chat !== true || fromPhone || ctx.caller.client !== "app" || p.computer !== o.computer)) throw new ContractError("refused", "A private chat is started in MOSS Code's own window, on this environment.", { about: "agent" });
    if (p.chat === true) return startChat(p, { caller: ctx.caller, once: ctx.once, window: ctx.window, pages: ctx.pages, by: ctx.by });
    const { root } = p;
    if (root === undefined) throw new ContractError("invalid", "Choose a folder for the session.", { about: "folder" });
    const def = p.definition === undefined ? undefined : o.definition?.(p.definition, p.backend);
    if (p.definition !== undefined && def === undefined) throw new ContractError("not_found", `no agent definition ${p.definition.slice(0, 120)} reaches a code session on ${p.backend.slice(0, 64)} (Glossary lists them as <plugin>:<id>)`);
    // Said before a worktree is made for it.
    checkHeldStart(def?.held, { backend: p.backend, ...(p.computer === o.computer ? {} : { elsewhere: p.computer }) });
    if (p.worktree !== undefined && p.projectName !== undefined) throw new ContractError("refused", "A project works in its folder itself, not in a worktree.", { about: "worktree" });
    if (p.worktree !== undefined && ctx.from !== undefined) place().makes();
    const { copyOf } = ctx;
    if (copyOf !== undefined) o.manager.checkKnowing(copyOf, { ...p, root });
    const brief = p.prompt ?? "";
    // The definition's instructions, then the user's words; with none of the user's, its instructions are the task.
    const prompt = def === undefined ? brief : brief === "" ? def.prompt : agentTaskText(def, brief);
    const { by } = ctx, named = ctx.named?.title;
    // The person's last start (never a bot's or a spawn's: only this method, only the user), kept by the engine for the
    // start page of any client. A first message is not kept; the model and effort are what the person chose.
    // (Not a phone's: the desktop's start page remembers what the person chose at their computer. One made at another environment is remembered
    // there, `startedThere`.)
    const remember = (): void => { if (ctx.from === undefined) remembered(o, p, ctx); };
    const { once } = ctx, id = once === undefined ? undefined : startedId(once);
    // The worktree is made where the folder is, before the session, and goes again if the session doesn't start. (One whose session was made before has it.)
    const tree = p.worktree === undefined || (id !== undefined && o.session?.(id) !== undefined) ? undefined : await place().ask<Worktree>(p.computer, "worktree.make", { root, ...(once === undefined ? {} : { start: once }), ...(p.worktree.base === undefined ? {} : { base: p.worktree.base }) });
    const started = o.startThere?.(), there = o.there?.();
    // On another of the person's computers: that one starts and keeps it, and works on when this one is off.
    if (elsewhere(p.computer) && started !== undefined && there !== undefined) {
      const id = await started(p.computer, {
        backend: p.backend, root: tree?.root ?? root, ...(def === undefined ? {} : { definition: { pluginId: def.pluginId, id: def.id }, title: def.name }),
        ...(p.model === undefined ? {} : { model: p.model }), ...(p.effort === undefined ? {} : { effort: p.effort }), ...(ctx.caller.client === "app" || fromPhone ? { visual: true as const } : {}),
        ...(p.projectName === undefined ? {} : { projectName: p.projectName.trim(), title: p.projectName.trim(), ...(project === undefined ? {} : { project }) }),
        ...(by === undefined ? {} : { by }), ...(named === undefined ? {} : { title: named }),
      }).catch(async (err: unknown) => {
        // Only a no that was heard: without one it may have started there, in that worktree.
        if (tree !== undefined && !(err instanceof ContractError && err.code === "computer_offline")) await place().ask(p.computer, "worktree.drop", { root: tree.root, branch: tree.branch }).catch(() => {});
        throw aboutStart(err) ?? err;
      });
      if (id !== undefined) {
        remember();
        // A MOSS there from before `by` starts it at its own level: brought down before anything is said to it.
        const level = o.session?.(id)?.level;
        if (by !== undefined && level !== undefined && levelAbove(level as Level, by.atMost)) await there.act(p.computer, { method: SESSIONS_METHODS.sessionSetLevel.name, params: { id, level: by.atMost } });
        return saidThere(there, p.computer, id, prompt, { caller: ctx.caller, window: ctx.window, pages: ctx.pages, by });
      }
      if (p.projectName !== undefined || fromPhone || by !== undefined) throw older(p.computer, p.projectName !== undefined ? "a project" : "a session");
    }
    const r = await o.manager.start({
      caller: { kind: "user", device: ctx.caller.device ?? o.localDevice(), clientMessageId: firstWords(ctx) }, ...(id === undefined ? {} : { id }),
      backend: p.backend, computer: p.computer, root: tree?.root ?? root, prompt,
      ...(ctx.named !== undefined ? { proposed: true as const } : {}),
      ...(p.projectName === undefined ? {} : { projectName: p.projectName.trim(), title: p.projectName.trim(), ...(project === undefined ? {} : { project }) }),
      ...(def === undefined ? {} : { definition: { pluginId: def.pluginId, id: def.id }, ...(def.held === undefined ? {} : { held: def.held }), title: def.name }),
      ...(p.model === undefined ? {} : { model: p.model }), ...(p.effort === undefined ? {} : { effort: p.effort }),
      ...(by === undefined ? {} : { by }), ...(named === undefined ? {} : { title: named }), ...(copyOf === undefined ? {} : { copyOf, ...(tree === undefined ? {} : { inWorktree: true as const }) }),
      // Both native phone clients draw the same coding catalogue as the desktop.
      ...(ctx.caller.client === "app" || fromPhone ? { visual: true } : {}),
    }).catch(async (err: unknown) => {
      if (tree !== undefined) await place().ask(p.computer, "worktree.drop", { root: tree.root, branch: tree.branch }).catch(() => {});
      throw aboutStart(err) ?? err;
    });
    remember();
    return { session: r.sessionId };
  };
  const methods: Record<string, AgentMethod> = {
    [A.agentFolders.name]: asked(A.agentFolders, "agent.folders", (p) => ({ recent: p["recent"] ?? recentFolders(o) })),
    [A.agentRepositories.name]: asked(A.agentRepositories, "agent.repositories"),
    [A.agentClone.name]: asked(A.agentClone, "agent.clone"),
    [A.agentCloneStatus.name]: asked(A.agentCloneStatus, "agent.cloneStatus"),
    [A.agentCloneStop.name]: asked(A.agentCloneStop, "agent.cloneStop"),
    // (Of a session another environment keeps, the door took the call there: links/one-door.ts.)
    ...Object.fromEntries(MOVE_METHODS.map((spec): [string, AgentMethod] => [spec.name, async (raw, ctx) => {
      const { id } = parse(spec, raw), mine = moves(ctx);
      await mine.settled(id);
      if (spec === SESSIONS_METHODS.sessionMove) o.movedBy?.delete(id);
      // Come back from the door: that environment is away. What is here of a chat goes on in a copy.
      const there = ctx.from === undefined ? o.there?.() : undefined, keeper = there?.acts(id);
      const away = keeper !== undefined && (spec === SESSIONS_METHODS.sessionMoveCopy ? o.session?.(id)?.chat === undefined : mine.status(id) === null);
      if (away) throw awayError(keeper, { out: (c) => there!.out(c), there: "this session is there" });
      return moveCall(mine, spec.name, raw);
    }])),
    ...Object.fromEntries([SESSIONS_METHODS.sessionSideChat, SESSIONS_METHODS.sessionBranch].map((spec): [string, AgentMethod] => [spec.name, async (raw, ctx) => {
      const { id } = parse(spec, raw);
      if (ctx.caller.kind !== "user") throw new ContractError("refused", "only the person does this");
      // Both start an agent, so a phone's is held to what `agent.start` holds it to.
      if (isPhoneCaller(ctx.caller)) {
        requirePairedPhone(ctx.caller, o.phoneMayStart, spec === SESSIONS_METHODS.sessionSideChat ? "begin a side chat"
          : parse(SESSIONS_METHODS.sessionBranch, raw).instead === undefined ? "go on in a new session" : "write a message anew");
      }
      const at = o.besides?.();
      if (at === undefined) throw new ContractError("refused", "MOSS isn't ready for this yet. Try again in a moment.");
      await o.moves?.()?.settled(id);
      const made = await besideCall(at, spec.name, raw, ctx.once);
      // (What its copy at the environment that asked begins with goes along.)
      return ctx.from === undefined ? { id: made.id } : made;
    }])),
    [SESSIONS_METHODS.sessionPutFile.name]: async (raw, ctx) => {
      const p = parse(SESSIONS_METHODS.sessionPutFile, raw);
      if (ctx.caller.kind !== "user" || ctx.caller.client !== "app") throw new ContractError("refused", "a file is sent from the app");
      const v = o.session?.(p.id);
      if (v === undefined || v.kind !== "coding") throw new ContractError("not_found", "That session isn't here.", { about: "message" });
      if (v.status === "stopped" || v.status === "failed") throw new ContractError("closed", "That session has ended.", { about: "message" });
      return place().ask(v.computer, "file.put", p);
    },
    [AGENTS_METHODS.agentBackends.name]: async (raw, ctx) => {
      const { computer } = parse(AGENTS_METHODS.agentBackends, raw);
      if (!isPhoneCaller(ctx.caller) && elsewhere(computer)) return place().ask(computer, "agent.backends", {});
      if (isPhoneCaller(ctx.caller)) return phoneRead(ctx.caller, elsewhere(computer) ? `backends:${computer}` : "backends", async () => ({ backends: backendsForPhone((elsewhere(computer) ? await place().ask<{ backends: AgentBackendView[] }>(computer, "agent.backends", {}) : await desktopBackends()).backends) }));
      return desktopBackends();
    },
    [AGENTS_METHODS.agentDefinitions.name]: async (raw) => {
      parse(AGENTS_METHODS.agentDefinitions, raw);
      return { definitions: o.definitions?.() ?? [] };
    },
    [AGENTS_METHODS.agentFinishProject.name]: async (raw, ctx) => {
      const { session } = parse(AGENTS_METHODS.agentFinishProject, raw);
      if (ctx.caller.kind !== "user" || (ctx.caller.client !== "app" && !isPhoneCaller(ctx.caller))) throw new ContractError("refused", "Finish the project in MOSS Code.");
      requirePairedPhone(ctx.caller, o.phoneMayStart, "finish a project");
      await (o.finishProject ?? ((id: string) => o.manager.finishProject(id)))(session);
      return { ok: true };
    },
    [AGENTS_METHODS.agentListOutside.name]: async (raw, ctx) => {
      if (ctx.caller.kind !== "user" || (ctx.caller.client !== "app" && !isPhoneCaller(ctx.caller))) throw new ContractError("refused", "List saved sessions in MOSS Code.");
      requirePairedPhone(ctx.caller, o.phoneMayStart, "list saved sessions");
      const { backend } = parse(AGENTS_METHODS.agentListOutside, raw);
      if (backend !== undefined) return { sessions: await o.manager.listOutside(backend) };
      // Those installed here, each on its own: one that can't be asked keeps nothing back of the others.
      const all = o.manager.outsideBackends(), here = await Promise.all(all.map((b) => b.detect({ background: true }).then((d) => d.installed, () => false)));
      const asked = all.filter((_, n) => here[n]);
      const got = await Promise.allSettled(asked.map((b) => o.manager.listOutside(b.id)));
      const failed = asked.filter((_, n) => got[n]!.status === "rejected").map((b) => b.id);
      return { sessions: got.flatMap((g, n) => (g.status === "fulfilled" ? g.value.map((row) => ({ ...row, backend: asked[n]!.id })) : [])), ...(failed.length > 0 ? { failed } : {}) };
    },
    [AGENTS_METHODS.agentAdoptOutside.name]: async (raw, ctx) => {
      if (ctx.caller.kind !== "user" || (ctx.caller.client !== "app" && !isPhoneCaller(ctx.caller))) throw new ContractError("refused", "Open saved sessions in MOSS Code.");
      requirePairedPhone(ctx.caller, o.phoneMayStart, "open a saved session");
      const { token } = parse(AGENTS_METHODS.agentAdoptOutside, raw);
      return { session: await o.manager.adoptOutside(token, ctx.caller.device ?? o.localDevice()) };
    },
    [AGENTS_METHODS.agentStart.name]: async (raw, ctx) => begin(parse(AGENTS_METHODS.agentStart, raw), ctx),
    [AGENTS_METHODS.projectCreate.name]: async (raw, ctx) => {
      const { name, icon, colour, goal, folders, instructions, ...start } = parse(AGENTS_METHODS.projectCreate, raw);
      if (ctx.caller.kind !== "user" || (ctx.caller.client !== "app" && !isPhoneCaller(ctx.caller))) throw new ContractError("refused", "Start a project in MOSS Code.");
      const said = Object.fromEntries(Object.entries({ icon, colour, goal: goal?.trim() || undefined, folders: folders?.length ? folders : undefined, instructions: instructions?.trim() || undefined }).filter(([, v]) => v !== undefined));
      return { project: (await begin({ ...start, projectName: name }, ctx, said)).session };
    },
  };
  if (o.phoneChats) methods[A.agentStartPrivate.name] = async (raw, ctx) => {
    const p = parse(A.agentStartPrivate, raw);
    const chats = o.phoneChats?.(), caller = ctx.caller;
    if (!chats || !isPhoneCaller(caller) || !caller.device || !ctx.stream || p.computer !== o.computer) {
      throw new ContractError("refused", "Start a private chat on the environment this phone is linked to.");
    }
    requirePairedPhone(caller, o.phoneMayStart, "start a private chat");
    chats.hold(caller.device, ctx.stream);
    const answer = await startChat({ ...p, backend: MOSS_CODE_ID, private: true, chat: true }, { caller });
    chats.started(caller.device, answer.session);
    return answer;
  };
  if (o.startOptions !== undefined) {
    const start = o.startOptions;
    methods[AGENTS_METHODS.agentOptions.name] = async (raw, ctx) => {
      const p = parse(AGENTS_METHODS.agentOptions, raw);
      if (isPhoneCaller(ctx.caller)) return phoneRead(ctx.caller, `options:${p.backend}${elsewhere(p.computer) ? `:${p.computer}` : ""}`, () => (elsewhere(p.computer) ? place().ask(p.computer, "agent.options", { backend: p.backend }) : start.options(p.backend, p.computer)));
      if (elsewhere(p.computer)) return place().ask(p.computer, "agent.options", { backend: p.backend });
      return start.options(p.backend, p.computer);
    };
    methods[AGENTS_METHODS.agentRecent.name] = async (raw, ctx) => {
      parse(AGENTS_METHODS.agentRecent, raw);
      // A phone is told what the desktop's start page is: the person's last starts at their computers. Its own starts are
      // not part of it (they are not remembered), so a phone can't move what the desktop preselects.
      if (isPhoneCaller(ctx.caller)) return phoneRead(ctx.caller, undefined, async () => start.recent());
      return start.recent();
    };
  }
  return methods;
}

/** The person's last start, for the start page of any client. */
function remembered(o: Pick<AgentMethodsOptions, "startOptions" | "now">, p: { backend: string; computer: string; root?: string | undefined; model?: string | undefined; effort?: string | undefined }, ctx: Pick<MethodContext, "caller" | "named">): void {
  if (p.root === undefined || ctx.named !== undefined || isPhoneCaller(ctx.caller)) return;
  try {
    o.startOptions?.remember({ backend: p.backend, computer: p.computer, root: p.root, ...(p.model === undefined ? {} : { model: p.model }), ...(p.effort === undefined ? {} : { effort: p.effort }) }, (o.now ?? Date.now)());
  } catch { /* the start went ahead; the memory is a convenience */ }
}

/** The folders the person started in last, as they were at this environment: said with a question about another one's (`OneDoorOptions.along`). */
export const recentFolders = (o: Pick<AgentMethodsOptions, "startOptions">): string[] => o.startOptions?.recent().roots.map((r) => r.root) ?? [];

/** What is left to do here once another environment started a session of the person's (`OneDoorOptions.done`): the start page remembers it, and the
 *  session is here to open. Where it can't be opened yet it is started all the same: the answer says so in a note, and is never an error, after which a
 *  person presses again and has two. */
export function startedThere(o: Pick<AgentMethodsOptions, "startOptions" | "now" | "there">): NonNullable<OneDoorOptions["done"]> {
  const done = (spec: typeof AGENTS_METHODS.agentStart | typeof AGENTS_METHODS.projectCreate, idOf: (answer: unknown) => string): NonNullable<OneDoorOptions["done"]>[string] => async ({ computer, params, answer, caller, named }) => {
    remembered(o, parse(spec, params) as Parameters<typeof remembered>[1], { caller, ...(named === undefined ? {} : { named }) });
    const there = o.there?.();
    try { await there?.open(computer, idOf(answer)); } catch {
      const { name, projectName, chat } = params as { name?: string; projectName?: string; chat?: true }, called = named?.title ?? projectName ?? name;
      const what = called !== undefined ? `“${called.trim()}”` : chat === true ? "your chat" : "your session";
      const away = there?.linked(computer) !== true;
      return { ...(answer as object), note: away ? awayWords(computer, { out: (c) => there?.out(c) === true, there: `${what} was started there`, then: "It is in your list when it is back." })
        : `${what.slice(0, 1).toUpperCase()}${what.slice(1)} was started on ${computer}, but can't be opened from here yet. It comes into your list by itself.` };
    }
    return answer;
  };
  return {
    [AGENTS_METHODS.agentStart.name]: done(AGENTS_METHODS.agentStart, (a) => (a as { session: string }).session),
    [AGENTS_METHODS.projectCreate.name]: done(AGENTS_METHODS.projectCreate, (a) => (a as { project: string }).project),
  };
}

/** The same of a session's move and of what is made beside one: who moves it is asked how it goes, and what was made there is listed here at once. */
export function movedThere(o: Pick<AgentMethodsOptions, "movedBy" | "moves" | "followed">): Required<Pick<OneDoorOptions, "done" | "where">> {
  const M = SESSIONS_METHODS;
  const made: Required<OneDoorOptions>["done"][string] = ({ computer, answer }) => ({ id: o.followed?.(answer, computer) ?? (answer as Beside).id });
  return {
    where: { [M.sessionMoveStatus.name]: (id, keeper) => o.movedBy?.get(id) ?? ((o.moves?.()?.status(id) ?? null) === null ? keeper : undefined) },
    done: { [M.sessionMove.name]: ({ computer, params }) => { o.movedBy?.set(String(params["id"]), computer); }, [M.sessionSideChat.name]: made, [M.sessionBranch.name]: made },
  };
}

/** What `agentMethods` needs of the agents the daemon runs (`createAgents`'s). */
export type RunningAgents = Pick<AgentMethodsOptions, "manager" | "backends" | "computer">;

/** The agent definitions plugins contribute (the `agents` point, §5.3): each active entry that is a preset, as the
 *  protocol shows it. An entry that is a path (a Claude-style agent file) isn't a preset, and one that doesn't fit the
 *  view (a computer or root folder it can't name) is left out. */
export function pluginAgentDefinitions(registry: Pick<PluginRegistry, "entries">): AgentDefView[] {
  const out: AgentDefView[] = [];
  for (const c of registry.entries("agents")) {
    if (c.state !== "active" || typeof c.value !== "object" || c.value === null) continue;
    const d = c.value as { id: string; name: string; backend: string; model?: string; effort?: string; computer?: string; root?: string };
    const view = AgentDefView.safeParse({
      id: d.id, name: d.name, pluginId: c.pluginId, backend: d.backend,
      ...(d.model === undefined ? {} : { model: d.model }), ...(d.effort === undefined ? {} : { effort: d.effort }),
      ...(d.computer === undefined ? {} : { computer: d.computer }), ...(d.root === undefined ? {} : { root: d.root }),
    });
    if (view.success) out.push(view.data);
  }
  return out;
}

/** The calls that move a session: what answers them and what the engine serves are this one list. */
const MOVE_METHODS = [SESSIONS_METHODS.sessionMove, SESSIONS_METHODS.sessionMoveStatus, SESSIONS_METHODS.sessionMoveGo, SESSIONS_METHODS.sessionMoveCopy, SESSIONS_METHODS.sessionMoveStop] as const;

/** `agentMethods` over agents that start after the server and stop before it: each call reads them through the
 *  getter, and is refused while none run. A thrown `ContractError` becomes its JSON-RPC code (`toMethodError`). */
export function lateAgentMethods(
  agents: () => RunningAgents | undefined,
  o: Pick<AgentMethodsOptions, "localDevice" | "definitions" | "definition" | "looks" | "startOptions" | "now" | "phoneMayStart" | "phoneChats" | "place" | "session" | "moves" | "besides" | "followed" | "there" | "startThere" | "finishProject" | "movedBy"> & { preparingStart?(): void },
): Record<string, AgentMethod> {
  const made = new WeakMap<RunningAgents, Record<string, AgentMethod>>();
  const methodsOf = (a: RunningAgents): Record<string, AgentMethod> => {
    let m = made.get(a);
    if (!m) made.set(a, (m = agentMethods({ manager: a.manager, backends: a.backends, computer: a.computer, localDevice: o.localDevice, ...(o.definitions ? { definitions: o.definitions } : {}), ...(o.definition ? { definition: o.definition } : {}), ...(o.looks ? { looks: o.looks } : {}), ...(o.startOptions ? { startOptions: o.startOptions } : {}), ...(o.now ? { now: o.now } : {}), ...(o.phoneMayStart ? { phoneMayStart: o.phoneMayStart } : {}), ...(o.phoneChats ? { phoneChats: o.phoneChats } : {}), ...(o.place ? { place: o.place } : {}), ...(o.moves ? { moves: o.moves } : {}), ...(o.finishProject ? { finishProject: o.finishProject } : {}), ...(o.besides ? { besides: o.besides } : {}), ...(o.followed ? { followed: o.followed } : {}), ...(o.there ? { there: o.there } : {}), ...(o.startThere ? { startThere: o.startThere } : {}), ...(o.session ? { session: o.session } : {}), ...(o.movedBy ? { movedBy: o.movedBy } : {}) })));
    return m;
  };
  const names = [...(o.phoneChats ? [AGENTS_METHODS.agentStartPrivate.name] : []), AGENTS_METHODS.agentListOutside.name, AGENTS_METHODS.agentAdoptOutside.name, AGENTS_METHODS.agentBackends.name, AGENTS_METHODS.agentDefinitions.name, AGENTS_METHODS.agentStart.name, AGENTS_METHODS.projectCreate.name, AGENTS_METHODS.agentFinishProject.name, ...(o.place ? [AGENTS_METHODS.agentFolders.name, AGENTS_METHODS.agentRepositories.name, AGENTS_METHODS.agentClone.name, AGENTS_METHODS.agentCloneStatus.name, AGENTS_METHODS.agentCloneStop.name, SESSIONS_METHODS.sessionPutFile.name] : []), ...(o.moves ? MOVE_METHODS.map((m) => m.name) : []), ...(o.besides ? [SESSIONS_METHODS.sessionSideChat.name, SESSIONS_METHODS.sessionBranch.name] : []), ...(o.startOptions ? [AGENTS_METHODS.agentOptions.name, AGENTS_METHODS.agentRecent.name] : [])];
  return Object.fromEntries(names.map((name) => [name, async (params: unknown, ctx: Parameters<AgentMethod>[1]) => {
    // The New session page asks for its last choices as it opens. The tools already
    // waiting to be listed can get going while the person chooses a folder and types.
    if (name === AGENTS_METHODS.agentRecent.name && ctx.caller.kind === "user" && ctx.caller.client === "app" && ctx.from === undefined) o.preparingStart?.();
    const a = agents();
    if (!a) throw new MethodError(ERR.RETRY, "MOSS's agents aren't running on this environment yet: try again in a moment", { code: "not_yet" });
    try {
      return await methodsOf(a)[name]!(params, ctx);
    } catch (err) {
      throw toMethodError(err);
    }
  }]));
}
