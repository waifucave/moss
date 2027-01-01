// Moving a coding session (agents/moves.ts, move-halves.ts, AgentManager.moveSession) between two environments, each with a real
// manager, a real session host and a home of its own, over an in-memory link: what arrives, what the agent is told, that a
// failure at any step leaves the session working where it was, and that nothing of it is left on the other side.
import { projectRecords } from "../../sessions/wire";
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { keepEditLines, readEditLines, stretch } from "../../diffs/edit-lines";
import { pagesDir } from "../../mcp-apps/kept";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { AGENTS_METHODS, MOSS_METHODS, STAGE_FILE_CHUNK_BYTES, type AgentPlaceCall, type MoveState } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import { hostForSync } from "../../daemon-session-sync";
import { DurableSessionHost, HANDED_META } from "../../sessions/durable-host";
import { SessionRecordSync } from "../../sync/session-records";
import { hostOs } from "../../tree/names";
import { memoryOf } from "../agent-memory";
import { MoveHalves } from "../move-halves";
import { sessionTempUnder } from "../../runtime-sdk/session-temp";
import { readQuirksFile } from "../plugin-backends";
import { SavedSessions } from "../saved-sessions";
import { SessionMoves } from "../moves";
import { Besides } from "../beside";
import { OlderPlace } from "../older-place";
import { AnyPlace, StartPlaces } from "../places";
import { startedId } from "../started-id";
import { agentMethods, lateAgentMethods, movedThere, startedThere } from "../rpc";
import type { MethodHandler } from "../../rpc/handler";
import { Handed, HandOver } from "../hand-over";
import { markMoving, readAgentRecord, writeAgentRecord } from "../records";
import { SentFiles } from "../sent-files";
import { startRefusal, STARTS_IN_A_ROW, startsBehind } from "../start-chain";
import { sessionMetaPath } from "../../sessions/ids";
import { peerSessionMethods, sessionsMethods, stagePictureHere } from "../../bots/rpc";
import { sessionsCall } from "../bridge/sessions";
import { botQuestions } from "../../bots/questions";
import { deleteKeptHere, sessionDeletionMethods, type SessionDeletionMethodsDeps } from "../../deletion/session-rpc";
import { homeTreePath } from "../../bots/paths";
import { answerMade, Library } from "../../sessions/library";
import { ownFolder } from "../../sessions/library/own";
import { libraryMethods } from "../../sessions/library/rpc";
import { answerFile, namedFilesDeps, openNamed } from "../../sessions/named-files";
import { outdirPath } from "../../sessions/outdir";
import { sessionPanelMethods } from "../../sessions/panel-reads";
import { actHere, KeptThere, KeptTold, SessionLists } from "../../sessions/kept-there";
import { toMethodError } from "../../rpc/handler";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import { MOSS_CODE_ID } from "../moss-code/backend";
import { composerOffersMethods } from "../../sessions/composer-offers";
import { sessionSearch } from "../../sessions/search-rpc";
import { proposalMethods, SessionProposals } from "../../sessions/proposals";
import { wireSessionWork } from "../../sessions/work/rpc";
import { doored } from "../../links/tests/doored";
import { sessionDeliveryCheck } from "../../links/bot-relay";
import { closePair, LAPTOP, make, STUDIO, type Pair } from "./pair";
import { waitFor, type World, type WorldOptions } from "./world";

setDefaultTimeout(60_000);
const temps: string[] = [];
const closers: (() => void)[] = [];
afterEach(async () => { for (const c of closers.splice(0)) c(); await closePair(); });
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const git = (dir: string, ...args: string[]): string => {
  const r = Bun.spawnSync(["git", ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
};
const put = (dir: string, files: Record<string, string>) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } };

type Break = (call: AgentPlaceCall, computer: string, params: Record<string, unknown>) => void;

/** Codex's conversations in this environment's made-up home, as its plugin says where they lie. */
const CODEX = readQuirksFile(join(import.meta.dir, "../../../../../plugins/moss/plugins/agent-codex"), "quirks.json").savedSessions!;
const codexIn = (w: World) => new SavedSessions({ decl: CODEX, name: "Codex", env: () => ({ HOME: w.userHome, USERPROFILE: w.userHome }), quietMs: 40 });

/** Studio keeps the session and runs it; Laptop is where it goes. Each has its own moves, and the sessions' real sync runs between them. */
/** A paired phone, by an id as a device has one. */
const PHONE = "phonepaired00000000";
/** What an environment's own registry has of it: a phone with an answer key. */
const PHONES_RECORD = { kind: "phone", publicKey: "key", answerKey: { publicKey: "answers", held: "none" } } as const;

function world(scripts: { a?: unknown[]; b?: unknown[] } = {}, more: Pick<WorldOptions, "noPictures" | "extraOption" | "quirks" | "extraBackends" | "backendId" | "ownIds" | "sessionCalls" | "sessionStart" | "panel" | "pluginTools" | "forward"> = {}) {
  /** What is said to a session the other one runs. */
  const forward = (to: () => World, other: string): NonNullable<WorldOptions["forward"]> => async (v, input, o) => {
    if (!p.net.endpoint(other === "Laptop" ? STUDIO : LAPTOP).links().some((l) => l.up)) throw new ContractError("computer_offline", `Not delivered: ${other} is off`);
    return (to().host as unknown as DurableSessionHost).deliver(v.id, input, o);
  };
  const p: Pair = make({ a: { forward: forward(() => p.b, "Laptop"), durableHost: true, namedHost: true, ...(more.quirks === undefined ? {} : { quirks: more.quirks }), ...(more.backendId === undefined ? {} : { backendId: more.backendId }), ...(more.ownIds ? { ownIds: true as const } : {}), ...(more.sessionStart === undefined ? {} : { sessionCalls: more.sessionCalls, sessionStart: more.sessionStart, panel: more.panel, pluginTools: more.pluginTools, ...(more.forward === undefined ? {} : { forward: more.forward }) }), script: (scripts.a ?? [[{ say: "Done." }]]) as never }, b: { forward: forward(() => p.a, "Studio"), durableHost: true, namedHost: true, ...more, script: (scripts.b ?? [[{ say: "All here." }]]) as never } });
  const root = p.a.project;
  git(root, "init", "-q", "-b", "main");
  put(root, { "a.txt": "one\n", ".gitignore": ".env\nnode_modules/\n" });
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  put(root, { "a.txt": "changed\n", "new.txt": "new\n", ".env": "KEY=dummy", "node_modules/x.js": "x" });
  put(p.a.userHome, { "Downloads/chair.obj": "the chair", "Downloads/wood.png": "wood", "Downloads/other.txt": "other" });
  const box: { broken?: Break | undefined; lost?: ((call: string) => boolean) | undefined; /** The other one's MOSS doesn't start by the one door yet, only step by step (`OTHER_WAYS.start`). */ stepByStep?: boolean; /** The other one isn't one of the person's environments any more. */ out?: boolean; unsent?: boolean; noChats?: boolean; /** Sessions of an agent that keeps its memory in its own program. */ stuck?: Set<string>; /** Sessions of an agent that keeps its conversations itself, as Codex does. */ others?: Set<string>; /** That agent, by the environment it isn't on, or isn't signed in on. */ noAgent?: string[]; signedOut?: string[]; refused?: string; noLists?: boolean; unusedFor?: number; log: string[]; asked: string[]; opened: [string, string, string][]; cards: string[]; lostDelete?: boolean; older: string[]; answer?: (yes: boolean) => void } = { older: [], log: [], asked: [], opened: [], cards: [] };
  const commandSessions = new Map<string, SavedSessions>();
  const doors = new Map<string, (id: string, device: string, message: { text: string; clientMessageId: string; images?: { n: number; path: string }[]; files?: { n: number; path: string }[] }) => Promise<{ seq: number }>>();
  const memory = new Map<World, { projects: string; temp: string }>();
  const side = (w: World, self: string, peer: string) => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-moves-")));
    temps.push(base);
    const dirs = { projects: join(base, "projects"), temp: join(base, "temp") };
    memory.set(w, dirs);
    const named = (id: string) => ({ id, computer: id === LAPTOP ? "Laptop" : "Studio", runsCore: true, kind: "desktop" });
    const registry = { get: (id: string) => (id === peer ? named(peer) : undefined), list: () => [named(peer)] };
    const host = w.host as unknown as DurableSessionHost;
    const transport = p.net.endpoint(self);
    const questions = botQuestions({ host });
    const bots = { has: () => false, botsRunHere: () => [], mainSession: () => "", awaitingConversation: () => false, awaitConversation: async () => {}, awaitingView: () => undefined,
      sendUserToSession: (c: string, id: string, input: { device: string }, message: { text: string; clientMessageId: string }) => sendThere(c, id, input.device, message) } as never;
    /** The person's message over the link (`peer.session.send`), to the session on `c`. */
    const sendThere = async (c: string, id: string, device: string, message: { text: string; clientMessageId: string }) => {
      if (box.unsent === true || !transport.links().some((l) => l.peer === peer && l.up)) throw new ContractError("computer_offline", `Not delivered: ${c} is off`);
      if (box.refused !== undefined) throw new ContractError("refused", box.refused);
      return doors.get(c)!(id, device, message);
    };
    const peerDoor = peerSessionMethods({ home: w.mossHome, bots: { has: () => false } as never, host, clock: w.clock })["peer.session.send"]!;
    doors.set(w.computer, (id, _device, message) => peerDoor({ id, device: "studio0000000000000", sentAt: w.clock.now(), message: { text: message.text, clientMessageId: message.clientMessageId, ...(message.images === undefined ? {} : { images: message.images }), ...(message.files === undefined ? {} : { files: message.files }) } }, { caller: { kind: "peer", device: peer } } as never) as Promise<{ seq: number }>);
    const models = async () => ({ models: [], default: `${w.computer}/model`, options: [{ id: "work-mode", name: "Mode", current: "agent", values: [{ value: "agent", name: "Agent" }, { value: "plan", name: "Plan" }] }] }) as never;
    const there: KeptThere = new KeptThere({
      others: () => [named(peer).computer], up: (c) => isUp(c), out: () => box.out === true,
      host, send: (c, id, input, message) => sendThere(c, id, input.device, message), settled: (id) => moves.settled(id), opened: (id) => moves.opened(id), fetch: (_c, id) => sync.fetch(peer, id),
      ask: async (c, call, params) => {
        if (call === "session.act" && box.stepByStep === true && String(params["method"]).startsWith("agent.")) throw new OlderPlace("refused", `${c}'s MOSS is older, so this can't be done on it from here. Update MOSS there.`);
        if (call === "session.file") box.asked.push(`${c} ${params["preview"] === true ? "preview" : params["offset"] === undefined ? "look" : "read"}`);
        if (call === "session.act") box.broken?.(call, c, params);
        if ((call === "session.delete" || params["method"] === "session.delete") && box.lostDelete === true) throw new ContractError("computer_offline", `${c} can't be reached now.`);
        const r = await place.ask(c, call, params);
        if (call === "session.act" && box.lost?.(String(params["method"])) === true) throw new ContractError("computer_offline", `${c} can't be reached now.`);
        return r;
      },
    });
    const isUp = (c: string) => transport.links().some((l) => l.peer === peer && l.up) && named(peer).computer === c;
    const own = { ...ownFolder(w), self: () => w.computer, pathOf: (name: string) => homeTreePath({ userHome: w.userHome, computer: w.computer, dir: join(ownFolder(w).dir, name) }) };
    const library = new Library({ own, others: () => [named(peer).computer], home: w.mossHome, self: () => w.computer, host, up: isUp, ask: (c, q) => there.made(c, q), waits: { againMs: 150, askMs: 0, saveMs: 20 } });
    closers.push(() => library.close());
    const filesOf = () => namedFilesDeps({ history: (id) => host.history(id), mossHome: w.mossHome, userHome: w.userHome, computer: w.computer, own: own.dir, out: (c) => there.out(c), refusal, open: async (path, reveal) => { box.opened.push([w.computer, reveal ? "shown" : "opened", path]); } }, host, (c, q) => there.askFile(c, q));
    const deletion: SessionDeletionMethodsDeps = {
      home: w.mossHome, host, computer: () => w.computer, openCard: async (card) => { box.cards.push((card as any).fields.what.text); return { card: "card-1", allowed: !box.cards.at(-1)!.includes("Nothing was deleted") ? Promise.resolve(true) : new Promise<boolean>((r) => { box.answer = r; }) } as never; },
      there: { up: isUp, out: (c) => there.out(c), delete: (c, id) => there.delete(c, id) }, log: (l) => { box.log.push(l); }, gone: (ids) => { for (const id of ids) library.forget(id); },
    };
    const methods = sessionsMethods({
      home: w.mossHome, computer: w.computer, bots, host, clock: w.clock, localDevice: self, questions, phoneMay: () => true, composerModels: models,
      setAgentModel: (id, m, e) => w.manager.setModel(id, m, e), setAgentLevel: (id, l) => w.manager.setLevel(id, l), followedLevel: (id) => w.manager.sessionHooks().followedLevel?.(id), setAgentOption: (id, o, v) => w.manager.setOption(id, o, v),
      there, replyRefusal: (id, real) => refusal(id, real), openPath: async (path, reveal) => { box.opened.push([w.computer, reveal ? "shown" : "opened", path]); }, userHome: w.userHome,
    });
    const work = wireSessionWork({
      host: host as never, self: () => w.computer, act: (c, method, params, phone) => there.act(c, { method, params, ...(phone ? { phone: true as const } : {}) }),
      localFolder: (r) => { const at = w.tree.resolve(r); return at.computer === w.computer ? { path: at.path } : { reason: `on ${at.computer}` }; },
      link: {
        // (What still goes by the older call is noted.)
        transport: {
          handle: (m, fn) => transport.handle(m, fn), links: () => transport.links(), watch: (fn) => transport.watch(fn),
          connect: async (id) => { const l = await transport.connect(id); return { request: (m: string, x: unknown, y?: object) => { if (m === "link.session.work") box.older.push((x as { call: string }).call); return l.request(m, x, y); } } as never; },
        },
        registry: registry as never, level: () => w.level, checkRoot: (r) => w.manager.checkPeerRoot(r), gatherMs: 0,
      },
      waits: { firstLookMs: 0, gapMs: 20, settleMs: 5 },
    });
    work.start();
    closers.push(() => work.close());
    Object.assign(methods, libraryMethods({ library, files: filesOf, own, localDevice: self }), sessionDeletionMethods(deletion), sessionPanelMethods({
      view: (id) => host.get(id), history: (id, o) => host.history(id, o), length: (id) => host.length(id), localFolder: () => ({ reason: "not here" }), home: w.mossHome, connectorsOf: async () => ({ total: w.computer === "Laptop" ? 2 : 0, needSignIn: 0 }),
      open: async (path, reveal) => { box.opened.push([w.computer, reveal ? "shown" : "opened", path]); },
      keptAway: { is: (v) => there.acts(v.id) !== undefined, outputs: (v) => library.outputsOf(v), open: (id, output, action) => openNamed(filesOf(), id, { output }, action) },
    }, work.service));
    // (As bots/wiring.ts has it.)
    Object.assign(methods, composerOffersMethods({
      view: (id) => host.get(id), heldHere: (v) => host.keptHere(v.id), botModel: () => undefined, commands: () => [], filesOpen: true, phoneMay: () => true,
      models: async () => ({ models: [{ id: `${w.computer}/model`, name: `${w.computer}'s model`, efforts: [], signedIn: true }] as never, default: `${w.computer}/model` }),
    }));
    const proposals = new SessionProposals({ host: () => host, start: ({ title, ...rest }, task) => begins["agent.start"]!({ ...rest, prompt: task }, { caller: { kind: "user", client: "app" }, named: title === undefined ? {} : { title } }) as Promise<{ session: string }> });
    Object.assign(methods, proposalMethods(proposals, () => true));
    /** This computer's read rules: nothing in `Diary`. */
    const refusal = async (_id: string, real: string) => (real.includes("Diary") ? "that file is one the person's read rules keep this session from reading" : undefined);
    const told: KeptTold = new KeptTold({ host, up: () => (transport.links().some((l) => l.peer === peer && l.up) ? [named(peer).computer] : []), tell: (c, sessions) => place.ask(c, "session.told", { sessions }) });
    const lists: SessionLists = new SessionLists({ host, soonMs: 20, up: () => (transport.links().some((l) => l.peer === peer && l.up) ? [named(peer).computer] : []), offer: (c, offered) => { if (box.noLists === true) throw new OlderPlace("refused", `${c}'s MOSS is older`); return place.ask(c, "session.offer", offered); }, log: (l) => { box.log.push(l); } });
    const search = sessionSearch({ home: w.mossHome, list: () => host.list() });
    closers.push(() => search.close());
    Object.assign(methods, search.handlers);
    const throughDoor = doored(methods, () => there, () => true);
    /** One of the person's calls from this computer's app, or from the phone linked to it: what it answers, or the sentence. */
    const press = async (method: string, params: unknown, from: "app" | "phone" = "app"): Promise<unknown> => {
      try { return await throughDoor[method]!(params, { caller: { kind: "user", client: from === "app" ? "app" : "ios", ...(from === "app" ? {} : { device: PHONE }) } } as never); } catch (err) { return toMethodError(err).message; }
    };
    const over = new HandOver({ host, manager: w.manager, self: () => w.computer });
    const halves = new MoveHalves({ self: () => w.computer, mossHome: w.mossHome, userHome: w.userHome, os: hostOs(), startRoot: (r) => w.manager.startRoot(r), reads: () => undefined, memory: async () => dirs, over, saved: (agent) => {
      if (agent !== "fake" || box.others === undefined) return undefined;
      const saved = commandSessions.get(w.computer) ?? codexIn(w);
      saved.signedIn = async () => box.signedOut?.includes(w.computer) !== true;
      return { saved, installed: async () => box.noAgent?.includes(w.computer) !== true };
    } });
    const place: AnyPlace = new AnyPlace({
      kept: { cards: () => ({ ok: true }), changed: () => ({ ok: true }), terminals: () => ({ ok: true }), act: (raw) => actHere({ host, method: (name) => (name === "models.list" ? models : methods[name]), self: () => ({ name: w.computer, level: w.level }), record: (id) => (id === PHONE ? PHONES_RECORD : undefined) }, raw, peer), told: (from, raw) => told.hear(from, raw), offered: (from, raw) => lists.hear(from, raw), begin: (raw) => over.begin(raw), beginAgent: (raw) => over.beginAgent(raw), file: (raw) => answerFile(namedFilesDeps({ history: (id) => host.history(id), mossHome: w.mossHome, userHome: w.userHome, computer: w.computer, own: own.dir, refusal }, host), raw), made: (raw) => answerMade({ home: w.mossHome, own: own.dir, keeps: (id) => host.get(id)?.kind === "coding" && !host.runsElsewhere(id) }, raw), remove: (id) => deleteKeptHere(deletion, id) },
      self: () => w.computer, picture: (x) => stagePictureHere({ home: w.mossHome, host }, x), files: new SentFiles({ mossHome: w.mossHome, userHome: w.userHome, self: () => w.computer }),
      moves: halves,
      here: new StartPlaces({ self: () => w.computer, userHome: w.userHome, startRoot: (r) => w.manager.startRoot(r) }),
      link: { transport, registry: registry as never, level: () => w.level },
    });
    const makeMoves = () => new SessionMoves({
      host, self: () => w.computer, record: w.manager, packingMs: 10_000, askAgainMs: 200, laterMs: 300, betweenMs: 20, unusedFor: () => box.unusedFor ?? Infinity, out: () => box.out === true, log: (l) => { box.log.push(l); },
      switchTo: (id, to) => w.manager.moveSession(id, to),
      fork: async (sid) => { const as = crypto.randomUUID(); for (const key of readdirSync(dirs.projects)) if (existsSync(join(dirs.projects, key, `${sid}.jsonl`))) put(dirs.projects, { [`${key}/${as}.jsonl`]: readFileSync(join(dirs.projects, key, `${sid}.jsonl`), "utf8") }); return as; },
      ask: async (computer, call, params) => {
        box.broken?.(call, computer, params);
        const r = await place.ask(computer, call, params);
        if (call === "move.plan" && box.noChats === true) for (const k of ["chat", "project", "agent"]) delete (r as Record<string, unknown>)[k];
        // Done there, and the answer never comes: the link broke.
        if (box.lost?.(call) === true) { p.net.partition(STUDIO, LAPTOP); throw new ContractError("computer_offline", `${computer} can't be reached now.`); }
        return r as never;
      },
      agent: (id) => { const m = w.manager.movable(id); return m && { movable: box.stuck?.has(id) !== true, ...(m.held === undefined ? {} : { held: m.held }), ...(box.others?.has(id) ? { saved: "fake", commands: commandSessions.has(w.computer) } : {}), name: commandSessions.get(w.computer)?.name ?? m.name, ...(m.folders === undefined ? {} : { folders: m.folders }), ...(m.agentSession === undefined ? {} : { agentSession: m.agentSession }) }; },
    });
    let moves = makeMoves();
    /** As the engine starts again: what a move keeps in memory is gone. */
    const forget = async () => { moves.close(); await halves.close(); moves = makeMoves(); };
    const besides = new Besides({
      chatFolder: (...of) => w.manager.chatBeside(...of),
      host, manager: w.manager, self: () => w.computer, backend: () => w.backend, folder: (r) => w.manager.startRoot(r), fork: async (s) => s,
      worktree: { make: (root, start) => place.ask(w.computer, "worktree.make", { root, ...(start === undefined ? {} : { start }) }), drop: async (t) => { await place.ask(w.computer, "worktree.drop", { ...t }); } },
    });
    const syncOf = (h: DurableSessionHost, log?: (line: string) => void) => { const x = new SessionRecordSync({ self, computer: () => w.computer, transport, registry: registry as never, host: hostForSync(h),
      // The bots' lease, as two real engines have it: Studio has seen a later one than Laptop's records are stamped with.
      isStale: (epoch) => epoch < (self === STUDIO ? 1 : 0), scope: () => "account", ...(log === undefined ? {} : { log }) }); closers.push(() => x.close()); return x; };
    const sync = syncOf(host);
    const movedBy = new Map<string, string>(), followed = (made: unknown, c: string) => over.followed(made, c), movings = movedThere({ movedBy, moves: () => moves, followed });
    const starts = agentMethods({
      manager: w.manager, backends: () => [w.backend], computer: w.computer, localDevice: () => self, phoneMayStart: (device) => device === "paired" || device === PHONE, place: () => place, moves: () => moves, besides: () => besides, followed, movedBy, session: (id) => host.get(id),
      there: () => there,
      startThere: () => over.startThere(async (c, params) => {
        box.broken?.("session.begin", c, params);
        const r = await place.ask(c, "session.begin", params);
        if (box.lost?.("session.begin") === true) throw new ContractError("computer_offline", `${c} can't be reached now.`);
        return r;
      }),
    });
    // (As the daemon answers for its own: what this computer's app would be told.)
    place.answersFor({ backends: () => starts["agent.backends"]!({}, { caller: { kind: "user", client: "app" } } as never), options: async (backend: string) => ({ backend, known: false, models: [] }) } as never);
    // (The other environment's app has none of it: what is started there from here runs on these same handlers.)
    for (const name of ["agent.start", "agent.backends", "agent.folders", "agent.repositories", "agent.clone", "agent.cloneStatus", "agent.cloneStop", "session.move", "session.moveStatus", "session.moveGo", "session.moveStop", "session.moveCopy", "session.sideChat", "session.branch", "session.putFile"]) methods[name] = starts[name]! as MethodHandler;
    const begins = doored(starts as Record<string, MethodHandler>, () => there, (device) => device === "paired" || device === PHONE, undefined, undefined, { done: { ...startedThere({ there: () => there }), ...movings.done }, where: movings.where, listed: (id) => host.get(id) !== undefined }) as typeof starts;
    const call = (method: string, params: unknown) => begins[method]!(params, { caller: { kind: "user", client: "app" } }) as Promise<any>;
    const offs = [place.mount(), transport.watch((v) => { if (v.up) { moves.up(named(peer).computer); there.up(named(peer).computer); void lists.up(named(peer).computer).then(() => told.up(named(peer).computer)); } }), () => lists.close(), () => told.close(), () => moves.close(), () => sync.close(), () => place.close()];
    closers.push(() => { for (const off of offs) off(); });
    return { host, kept: there, get moves() { return moves; }, forget, place, syncOf, call, proposals, starts: begins, methods, press, questions, stopSync: () => sync.close() };
  };
  const a = side(p.a, STUDIO, LAPTOP);
  const b = side(p.b, LAPTOP, STUDIO);
  return { p, host: a.host, kept: a.kept, call: a.call, starts: a.starts, methods: a.methods, press: a.press, get moves() { return a.moves; }, forget: a.forget, place: a.place, syncOf: a.syncOf, stopSync: a.stopSync, there: b, root, memory, box, commandSessions };
}
type W = ReturnType<typeof world>;
const say = (w: W, id: string, text: string, host = w.host) => host.sendUser(id, { text, device: STUDIO, clientMessageId: crypto.randomUUID(), sentAt: w.p.a.clock.now() });
const idle = (_w: W, id: string, turns: number, host = _w.host) => waitFor(() => host.get(id)?.status === "idle" && host.history(id).filter((r) => r.type === "turn_ended").length >= turns, `${turns} turn(s) done`);
/** A session that said something, and its agent's memory where the runtime would keep it. */
async function session(w: W): Promise<string> {
  const { sessionId } = await w.p.a.manager.start({ caller: { kind: "user", device: STUDIO, clientMessageId: "c1" }, backend: "fake", computer: "Studio", root: "home/Studio/project1", prompt: "Go" });
  await idle(w, sessionId, 1);
  remembered(w, sessionId);
  return sessionId;
}
/** Its agent's memory, where the runtime would keep it. */
function remembered(w: W, id: string): void {
  const sid = readAgentRecord(w.p.a.mossHome, id)!.agentSessionId!;
  const m = w.memory.get(w.p.a)!;
  put(m.projects, { [`some-key/${sid}.jsonl`]: "{\"type\":\"user\"}\n", [`some-key/${sid}.provider-state.jsonl`]: "{}\n", [`some-key/${sid}/subagents/agent-1.jsonl`]: "{}\n", [`some-key/${sid}.lock`]: "1" });
  put(sessionTempUnder(m.temp, "k", sid), { "scratchpad/plan.txt": "plan", "tasks/t.output": "out" });
}
const settled = (w: W, id: string, ...o: (MoveState["state"] | SessionMoves)[]) => {
  const states = o.filter((x) => typeof x === "string");
  const moves = o.find((x) => x instanceof SessionMoves) ?? w.moves;
  return waitFor(() => { const s = moves.status(id); return s !== null && states.includes(s.state) ? s : undefined; }, `the move ${states.join(" or ")}`, 40_000);
};
const everything = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1)).filter((f) => !f.includes(".git/")).sort() : []);

/** What lies in the session's temp folder, and nothing lies beside it. */
const inTemp = (temp: string, sid: string): string[] => {
  const name = basename(sessionTempUnder(temp, "k", sid));
  return everything(temp).map((f) => { const at = f.split("/").indexOf(name); expect(at).toBeGreaterThan(0); return f.split("/").slice(at + 1).join("/"); });
};

/** Exactly one of the two keeps it, both say which, and the other's is its copy. */
function oneKeeper(w: W, id: string, where: string) {
  const at = [w.host, w.there.host].filter((h) => h.get(id) !== undefined);
  expect(at.filter((h) => h.keptHere(id)).length).toBe(1);
  expect((where === "Studio" ? w.host : w.there.host).keptHere(id)).toBe(true);
  expect(at.map((h) => h.get(id)!.computer)).toEqual(at.map(() => where));
  expect([w.p.a, w.p.b].map((x) => readAgentRecord(x.mossHome, id)?.computer).filter((c) => c !== undefined)).toEqual([where]);
}
/** A session that moved to Laptop without asking its agent. */
async function moved(w: W): Promise<string> {
  const id = await session(w);
  w.moves.start(id, "Laptop", false);
  await settled(w, id, "ready", "failed");
  w.moves.go(id, []);
  expect(await settled(w, id, "done", "failed", "waiting")).toEqual({ state: "done", computer: "Laptop", root: "home/Laptop/MOSS/project1" });
  return id;
}

const ANSWER = `Take along:\n- \`~/Downloads/chair.obj\`: the model\n\nCan stay:\nnone\n\nNote to myself:\nThe legs are done.`;

test("a session resumed over an update: what its agent keeps is found in its folder and in the one the older MOSS left", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-memory-"))), sid = crypto.randomUUID(), who = `moss-${process.getuid?.() ?? userInfo().username}`;
  const dirs = { projects: join(base, "projects"), temp: join(base, "temp") };
  mkdirSync(dirs.temp);
  put(join(dirs.temp, who, who, "-Users-somebody-project", sid), { "scratchpad/before.txt": "before", "tasks/b1.output": "out" });
  put(sessionTempUnder(dirs.temp, "-Users-somebody-project", sid), { "scratchpad/after.txt": "after" });
  const { files } = await memoryOf(dirs, sid);
  expect(files.map((f) => [f.rel, readFileSync(f.path, "utf8")]).sort()).toEqual([["scratch/after.txt", "after"], ["scratch/before.txt", "before"], ["tasks/b1.output", "out"]]);
});

describe("beside a session another environment keeps", () => {
  test("a side chat and a branch are made there, run there, and are here at once under the same id", async () => {
    const w = world({ b: [[{ say: "All here." }], [{ say: "Oak." }], [{ say: "Yes." }]] }, { quirks: { ...WELL_BEHAVED_QUIRKS, sessions: { ...WELL_BEHAVED_QUIRKS.sessions, fork: { point: "air" } } } });
    const id = await moved(w);
    await idle(w, id, 2, w.there.host);
    const { id: side } = await w.call("session.sideChat", { id });
    const { id: branch } = await w.call("session.branch", { id, place: "folder" });
    for (const x of [side, branch]) expect([w.there.host.keptHere(x), w.host.keptHere(x), w.host.get(x)!.computer]).toEqual([true, false, "Laptop"]);
    expect([w.host.get(side)!.sideOf, w.host.get(side)!.level, w.host.get(branch)!.sideOf]).toEqual([id, "read-only", undefined]);
    // Which one the branch goes on from is known on both; the side chat goes on from none.
    for (const h of [w.host, w.there.host]) expect([h.get(branch)!.branchOf, h.get(side)!.branchOf]).toEqual([id, undefined]);
    // The first question, from the window here: it goes over the link to the session just made there.
    expect(await w.press("session.send", { id: side, message: { text: "Which wood?", clientMessageId: "q1" } })).toEqual({ seq: expect.any(Number) });
    await waitFor(() => w.host.history(side).some((r) => r.type === "turn_ended") || undefined, "its answer here");
    expect(w.host.history(side).some((r) => r.type === "driver" && r.event["text"] === "All here.")).toBe(true);
  });

  test("a paired phone begins a side chat and goes on from an answer in a new session, one that isn't paired any more does neither", async () => {
    const w = world({ a: [[{ say: "Here." }]] }, { quirks: { ...WELL_BEHAVED_QUIRKS, sessions: { ...WELL_BEHAVED_QUIRKS.sessions, fork: { point: "air" } } } });
    const id = await session(w);
    const as = (device: string) => ({ caller: { kind: "user", client: "ios", device } }) as never;
    const { id: side } = await w.starts["session.sideChat"]!({ id }, as("paired")) as { id: string };
    expect([w.host.get(side)!.sideOf, w.host.get(side)!.level]).toEqual([id, "read-only"]);
    const said = w.host.history(id).findLast((r) => r.type === "driver" && r.event["text"] === "Here.")!.seq;
    for (const from of [{}, { seq: said }]) {
      const { id: branch } = await w.starts["session.branch"]!({ id, place: "folder", ...from }, as("paired")) as { id: string };
      expect([w.host.get(branch)!.branchOf, w.host.get(branch)!.sideOf, w.host.get(branch)!.root]).toEqual([id, undefined, w.host.get(id)!.root]);
      expect(w.host.history(branch).some((r) => r.type === "driver" && r.event["text"] === "Here.")).toBe(true);
    }
    const before = w.host.list().length;
    for (const [method, more] of [["session.sideChat", {}], ["session.branch", { place: "folder" }]] as const) {
      expect(await Promise.resolve(w.starts[method]!({ id, ...more }, as("gone"))).then(() => "done", (e: Error) => e.message)).toContain("isn't paired with an answer key any more");
    }
    expect(w.host.list().length).toBe(before);
  });

  test("both are the person's own press: a bot, a session and a phone nobody paired are refused, and nothing is made", async () => {
    const w = world();
    const id = await session(w);
    const before = w.host.list().length;
    const callers = [{ kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "alpha" }, { kind: "session", sessionId: id, sessionKind: "coding" }];
    for (const caller of callers) for (const [method, more] of [["session.sideChat", {}], ["session.branch", { place: "folder" }]] as const) {
      expect(await w.starts[method]!({ id, ...more }, { caller } as never).then(() => "done", (e: Error) => e.message)).toContain("only the person does this");
    }
    for (const method of ["session.sideChat", "session.branch"]) {
      expect(await w.starts[method]!({ id, ...(method === "session.branch" ? { place: "folder" } : {}) }, { caller: { kind: "user", client: "ios", device: "phone00000000000000" } } as never).then(() => "done", (e: Error) => e.message)).not.toBe("done");
    }
    expect(w.host.list().length).toBe(before);
  });
});

describe("a branch, moved", () => {
  test("which session it goes on from goes along, and both environments say it", async () => {
    const w = world({}, { quirks: { ...WELL_BEHAVED_QUIRKS, sessions: { ...WELL_BEHAVED_QUIRKS.sessions, fork: { point: "air" } } } });
    const id = await session(w);
    const { id: branch } = await w.call("session.branch", { id, place: "folder" });
    await say(w, branch, "Another way.");
    await idle(w, branch, 2);
    remembered(w, branch);
    w.moves.start(branch, "Laptop", false);
    await settled(w, branch, "ready", "failed");
    w.moves.go(branch, []);
    expect(await settled(w, branch, "done", "failed", "waiting")).toMatchObject({ state: "done" });
    expect([w.host.get(branch)!.computer, w.host.get(id)!.computer]).toEqual(["Laptop", "Studio"]);
    for (const h of [w.host, w.there.host]) expect(h.get(branch)!.branchOf).toBe(id);
  });
});

describe("a session with a side chat, moved", () => {
  test("the side chat stays where it was and still answers there, and its session's list has it on both", async () => {
    const w = world({}, { quirks: { ...WELL_BEHAVED_QUIRKS, sessions: { ...WELL_BEHAVED_QUIRKS.sessions, fork: { point: "air" } } } });
    const id = await session(w);
    const { id: side } = await w.call("session.sideChat", { id });
    w.moves.start(id, "Laptop", false);
    await settled(w, id, "ready", "failed");
    w.moves.go(id, []);
    expect((await settled(w, id, "done", "failed", "waiting")).state).toBe("done");
    expect([w.host.get(id)!.computer, w.host.get(side)!.computer, w.host.keptHere(side), w.host.sideChats(id).map((s) => s.id)]).toEqual(["Laptop", "Studio", true, [side]]);
    await say(w, side, "Still there?");
    await idle(w, side, 1);
  });
});

/** Whether a phone has this call at all: one it doesn't have is not done for it on another environment either. */
const takes = (from: string, method: string): boolean => from !== "phone" || MOSS_METHODS.get(method)!.roles.includes("remote");
/** The person's acts on a session, each with what it answers from anywhere. (What the message box offers and the connectors answer
 *  with that environment's own: they have a row of their own below.) */
const ACTS = (id: string): [string, Record<string, unknown>, unknown][] => [
  ["session.setModel", { id, model: "fake-model-b" }, { ok: true }],
  ["session.setLevel", { id, level: "read-only" }, { ok: true, applies: "now" }],
  ["session.setConfig", { id, option: "work-mode", value: "plan" }, { ok: true }],
  ["session.keepAwake", { id, on: true }, { ok: true }],
  ["session.setPlugin", { id, plugin: "acme/tools", on: false }, { ok: true }],
  ["session.organize", { id, edit: { title: "The chair" } }, { ok: true }],
  ["session.organize", { id, edit: { pinned: true } }, { ok: true }],
  ["session.interrupt", { id }, { ok: true }],
  ["session.compact", { id }, "this session's agent compacts its own conversation"],
  ["session.resend", { session: id }, "the last turn did not fail"],
  ["session.answer", { id, callId: "nobody", answers: {} }, `no question nobody is waiting in ${id}`],
  ["session.openQuestions", { id }, { open: [] }],
  ["session.putAway", { id, card: "gone" }, { ok: true }],
];

describe("a session moved", () => {
  test("its agent says what it needs, the person chooses, and it goes on there with its folder, its memory and those files", async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: ANSWER }]] });
    const id = await session(w);
    const files = everything(w.root);
    // What MOSS keeps with it: how the person set it up, what they sent it, what it made for them.
    w.host.organize(id, { title: "The chair" });
    w.host.organize(id, { pinned: true });
    w.host.organize(id, { label: "Furniture" });
    w.host.organize(id, { transcript: "short" });
    keepEditLines(w.p.a.mossHome, id, "c1", 0, { path: "a.txt", patch: stretch("one\n", "two\n", undefined) }, 1);
    put(`${w.p.a.mossHome}-received/${id}`, { "images/image_1.png": "picture", "phone-1/plan.pdf": "plan" });
    put(join(w.p.a.mossHome, "outputs", id), { "report.txt": "report" });
    put(pagesDir(w.p.a.mossHome, id), { "page.json": "{}" });
    w.moves.start(id, "Laptop", true);
    const ready = await settled(w, id, "ready", "failed");
    if (ready.state !== "ready") throw new Error(JSON.stringify(ready));
    const quiet = w.host.history(id).flatMap((r) => (r.type === "input" && r.input.from === "notice" ? [r.input.label] : []));
    expect(quiet).toEqual(["Getting ready to move to Laptop"]);
    expect([ready.agent, ready.note, ready.place, ready.worktree]).toEqual(["answered", "The legs are done.", "home/Laptop/MOSS/project1", false]);
    expect(ready.things.map((t) => [t.name, t.by, t.ticked, t.why, t.size])).toEqual([["chair.obj", "agent", true, "the model", 9], [".env", "ignored", false, undefined, 9]]);
    w.moves.go(id, ready.things.map((t) => t.id));
    const done = await settled(w, id, "done", "failed");
    expect(done).toEqual({ state: "done", computer: "Laptop", root: "home/Laptop/MOSS/project1" });
    const there = join(w.p.b.userHome, "MOSS", "project1");
    expect([git(there, "status", "--porcelain"), readFileSync(join(there, "a.txt"), "utf8"), readFileSync(join(there, ".env"), "utf8"), existsSync(join(there, "node_modules"))]).toEqual([" M a.txt\n?? new.txt\n", "changed\n", "KEY=dummy", false]);
    expect(readFileSync(join(w.p.b.userHome, "MOSS", "Moved files", "project1", "Downloads", "chair.obj"), "utf8")).toBe("the chair");
    const sid = readAgentRecord(w.p.b.mossHome, id)!.agentSessionId!;
    const m = w.memory.get(w.p.b)!;
    expect(everything(m.projects).map((f) => f.split("/").slice(1).join("/"))).toEqual([`${sid}.jsonl`, `${sid}.provider-state.jsonl`, `${sid}/subagents/agent-1.jsonl`].sort());
    expect(inTemp(m.temp, sid)).toEqual(["scratchpad/plan.txt", "tasks/t.output"]);
    // The first thing it hears there: where things lie, and its own note. It answers there, on its saved session.
    const heard = String((await waitFor(() => w.p.b.report("prompt")[0], "its first turn there"))["text"]);
    for (const part of ["This session moved from Studio to Laptop", there, "Downloads/chair.obj -> ", "The legs are done."]) expect(heard).toContain(part);
    await idle(w, id, 3, w.there.host);
    expect(w.p.b.report("session")[0]!["cwd"]).toBe(there);
    expect(everything(w.root)).toEqual(files);
    for (const x of [w.p.a, w.p.b]) expect(readdirSync(join(x.mossHome, "run", "moves"))).toEqual([]);
    // Laptop keeps it now, under the same id, with all that was said; Studio's own is its copy.
    oneKeeper(w, id, "Laptop");
    expect(w.there.host.get(id)).toMatchObject({ computer: "Laptop", root: "home/Laptop/MOSS/project1", title: "The chair", pinned: true, label: "Furniture", transcript: "short" });
    expect([everything(`${w.p.b.mossHome}-received`), readFileSync(join(w.p.b.mossHome, "outputs", id, "report.txt"), "utf8")]).toEqual([[`${id}/images/image_1.png`, `${id}/phone-1/plan.pdf`], "report"]);
    // What was kept of its tools' pages stays where it was.
    expect([existsSync(pagesDir(w.p.b.mossHome, id)), everything(pagesDir(w.p.a.mossHome, id))]).toEqual([false, ["page.json"]]);
    expect(readEditLines(w.p.b.mossHome, id, ["c1"]).edits.map((e) => [e.path, e.hunks!.length])).toEqual([["a.txt", 1]]);
    expect(heard).toContain(`The files and pictures the user sent you are in ${w.p.b.mossHome}-received/${id} now`);
  });

  test("its folder was changed and its agent wasn't told yet: it hears so there", async () => {
    const w = world({ b: [[{ say: "All here." }], [{ say: "I see." }]] }, { backendId: "moss-code" });
    const { sessionId: id } = await w.p.a.manager.start({ caller: { kind: "user", device: STUDIO, clientMessageId: "c1" }, backend: "moss-code", computer: "Studio", root: "home/Studio/project1", prompt: "Go" });
    await idle(w, id, 1);
    remembered(w, id);
    const was = realpathSync(w.root);
    put(join(w.p.a.userHome, "garden"), { "plan.txt": "roses" });
    await w.p.a.manager.changeFolder(id, "home/Studio/garden");
    w.moves.start(id, "Laptop", false);
    await settled(w, id, "ready", "failed");
    w.moves.go(id, []);
    expect(await settled(w, id, "done", "failed")).toEqual({ state: "done", computer: "Laptop", root: "home/Laptop/MOSS/garden" });
    await idle(w, id, 2, w.there.host);
    await say(w, id, "Go on", w.there.host);
    await idle(w, id, 3, w.there.host);
    expect(w.p.b.report("prompt").map((r) => String(r["text"])).join("\n")).toContain(`it is ${join(realpathSync(w.p.b.userHome), "MOSS/garden")} now, and no longer ${was}.`);
  });

  test("large things of its agent's scratch that nobody named are shown unticked with their size; a ticked one goes, one that isn't stays, and its agent hears so", async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: "Kept." }]] });
    const id = await session(w);
    const sid = readAgentRecord(w.p.a.mossHome, id)!.agentSessionId!, scratch = join(sessionTempUnder(w.memory.get(w.p.a)!.temp, "k", sid), "scratchpad");
    const big = (file: string, mb: number) => { put(scratch, { [file]: "" }); truncateSync(join(scratch, file), mb * 1024 * 1024); };
    big("render.mov", 26);
    big("frames/1.png", 15);
    big("frames/2.png", 15);
    big("named.bin", 30);
    await say(w, id, `Keep \`${join(scratch, "named.bin")}\` for later`);
    await idle(w, id, 2);
    w.moves.start(id, "Laptop", false);
    const ready = await settled(w, id, "ready", "failed") as Extract<MoveState, { state: "ready" }>;
    expect(ready.things.filter((t) => t.by === "scratch").map((t) => [t.name, t.kind, t.size, t.ticked])).toEqual([["frames", "folder", 30 * 1024 * 1024, false], ["render.mov", "file", 26 * 1024 * 1024, false]]);
    w.moves.go(id, ready.things.filter((t) => t.name === "render.mov").map((t) => t.id));
    expect((await settled(w, id, "done", "failed")).state).toBe("done");
    expect(inTemp(w.memory.get(w.p.b)!.temp, sid)).toEqual(["scratchpad/named.bin", "scratchpad/plan.txt", "scratchpad/render.mov", "tasks/t.output"]);
    const heard = String((await waitFor(() => w.p.b.report("prompt")[0], "its first turn there"))["text"]);
    expect(heard.slice(heard.indexOf("These stayed on Studio:"))).toContain(`\n- ${join(realpathSync(scratch), "frames")}`);
    expect(heard).not.toContain("render.mov");
  });

  test("the old computer off, it works on there; back on, its copy follows, and after a restart of either one keeps it still", async () => {
    const w = world({ b: [[{ say: "All here." }], [{ say: "Still." }], [{ say: "More." }]] });
    const id = await moved(w);
    await idle(w, id, 2, w.there.host);
    w.p.net.partition(STUDIO, LAPTOP);
    await say(w, id, "And now?", w.there.host);
    await idle(w, id, 3, w.there.host);
    expect(w.p.a.report("prompt").length).toBe(1);
    w.p.net.heal(STUDIO, LAPTOP);
    await w.p.net.endpoint(STUDIO).connect(LAPTOP);
    await waitFor(() => w.host.length(id) === w.there.host.length(id), "Studio's copy caught up");
    // Live, too.
    await say(w, id, "Once more.", w.there.host);
    await idle(w, id, 4, w.there.host);
    await waitFor(() => w.host.length(id) === w.there.host.length(id) && w.host.get(id)?.status === "idle", "Studio's copy following");
    oneKeeper(w, id, "Laptop");
    for (const [x, kept] of [[w.p.a, false], [w.p.b, true]] as const) {
      const again = new DurableSessionHost({ home: x.mossHome, clock: x.clock, computer: x.computer });
      expect([again.keptHere(id), again.runsElsewhere(id), again.get(id)!.computer, again.length(id)]).toEqual([kept, !kept, "Laptop", w.host.length(id)]);
    }
    // What Studio can't do with it any more, it says.
    expect(() => w.moves.start(id, "Laptop", false)).toThrow("This session is on Laptop. Move it there.");
  });

  test("the old computer's engine off while it works on there, then started again: its copy has what was said meanwhile", async () => {
    const w = world({ b: [[{ say: "All here." }], [{ say: "Still." }]] });
    const id = await moved(w);
    await idle(w, id, 2, w.there.host);
    await waitFor(() => w.host.length(id) === w.there.host.length(id) && w.host.get(id)?.status === "idle", "Studio's copy following");
    // Not an ended session's file any more: it goes on, on Laptop.
    expect((JSON.parse(readFileSync(sessionMetaPath(w.p.a.mossHome, undefined, id), "utf8")) as { ended?: unknown }).ended).toBeUndefined();
    w.p.net.partition(STUDIO, LAPTOP);
    w.stopSync();
    await say(w, id, "And now?", w.there.host);
    await idle(w, id, 3, w.there.host);
    const again = new DurableSessionHost({ home: w.p.a.mossHome, clock: w.p.a.clock, computer: "Studio" });
    const lines: string[] = [];
    // As an engine starts: its link is up before its sessions are.
    w.p.net.heal(STUDIO, LAPTOP);
    await w.p.net.endpoint(STUDIO).connect(LAPTOP);
    w.syncOf(again, (l) => lines.push(l));
    await waitFor(() => again.length(id) === w.there.host.length(id), "Studio's copy caught up after its start").catch((e: unknown) => { throw new Error(`${String(e)}: ${again.length(id)} of ${w.there.host.length(id)}; ${lines.join(" | ")}`); });
    expect([again.keptHere(id), again.runsElsewhere(id), again.get(id)!.status]).toEqual([false, true, "idle"]);
  });

  describe("used from the old computer", () => {
    const following = (w: W, id: string) => waitFor(() => w.host.length(id) === w.there.host.length(id) && w.host.get(id)?.status === w.there.host.get(id)?.status, "Studio's copy following");
    const away = "Laptop can't be reached now, and this session is there. Try again when it is back.";
    const cut = (w: W) => { w.p.net.partition(STUDIO, LAPTOP); return waitFor(() => !w.p.net.endpoint(STUDIO).links().some((l) => l.up), "the link down"); };
    const back = async (w: W) => { w.p.net.heal(STUDIO, LAPTOP); await w.p.net.endpoint(STUDIO).connect(LAPTOP); };

    for (const from of ["app", "phone"] as const) {
      test(`from its ${from}: a stop ends the turn there; a model, a level and a mode are set there and shown here`, async () => {
        const w = world({ b: [[{ say: "All here." }], [{ say: "Long work." }, { wait: true }], [{ say: "On." }]] }, { extraOption: { id: "work-mode", name: "Mode", values: ["agent", "plan"] } });
        const id = await moved(w);
        await idle(w, id, 2, w.there.host);
        await say(w, id, "Do the long work.", w.there.host);
        await waitFor(() => w.host.get(id)?.status === "prompting", "it works, as Studio shows");
        expect(await w.press("session.interrupt", { id }, from)).toEqual({ ok: true });
        await idle(w, id, 3, w.there.host);
        expect(w.there.host.history(id).findLast((r) => r.type === "turn_ended")).toMatchObject({ end: { reason: "interrupted" } });
        await following(w, id);
        expect(await w.press("session.setModel", { id, model: "fake-model-b" }, from)).toEqual({ ok: true });
        expect(await w.press("session.setLevel", { id, level: "read-only" }, from)).toMatchObject({ ok: true });
        expect(await w.press("session.setLevel", { id, level: "automatic" }, from)).toBe("fully automatic needs your confirmation first");
        expect(await w.press("session.setConfig", { id, option: "work-mode", value: "plan" }, from)).toEqual({ ok: true });
        await waitFor(() => w.p.b.report("config").some((r) => r["option"] === "work-mode" && r["value"] === "plan"), "its agent on Laptop has the mode");
        if (from === "phone") expect(await w.press("session.setConfig", { id, option: "work-mode", value: "anything" }, from)).toBe("this mode isn't offered");
        await waitFor(() => w.host.get(id)?.model === "fake-model-b" && w.host.get(id)?.level === "read-only", "Studio shows the model and the level");
        expect(w.there.host.get(id)).toMatchObject({ model: "fake-model-b", level: "read-only" });
        // Back to following its environment: no level of its own there, and none shown here.
        expect(await w.press("session.setLevel", { id, level: null, confirmed: true }, from)).toMatchObject({ ok: true });
        await waitFor(() => w.there.host.get(id)?.level === undefined && w.host.get(id)?.level === undefined, "neither shows a level of its own");
        oneKeeper(w, id, "Laptop");
      });

      test(`from its ${from}: the agent's question is answered, and the agent gets the answer`, async () => {
        const w = world({ b: [[{ say: "All here." }], [{ say: "A question." }, { wait: true }]] });
        const id = await moved(w);
        await idle(w, id, 2, w.there.host);
        await say(w, id, "Ask me.", w.there.host);
        await waitFor(() => w.there.host.get(id)?.status === "prompting", "it works");
        // As MOSS's own agent asks (moss-code's `questions`): its call waits for the person.
        const asked = w.there.questions.canUseTool(id, (async () => ({ behavior: "deny", message: "not asked" })) as never)("AskUserQuestion", { questions: [{ question: "Oak or ash?", header: "Wood", options: [{ label: "Oak", description: "hard" }, { label: "Ash", description: "light" }], multiSelect: false }] }, { toolUseID: "q1", signal: new AbortController().signal } as never);
        await waitFor(() => w.host.openQuestions(id).length === 1, "the question on Studio");
        expect(await w.press("session.answer", { id, callId: "q1", answers: { "Oak or ash?": "Ash" } }, from)).toEqual({ ok: true });
        expect(await asked).toMatchObject({ behavior: "allow", updatedInput: { answers: { "Oak or ash?": "Ash" } } });
        await waitFor(() => w.host.openQuestions(id).length === 0, "answered on Studio too");
      });
    }

    // Every act of the person's on a session, wherever they are: on the environment that has it, from another one's app, and from a phone
    // linked to that other one. Each answers the same, is done where the session runs, and shows on both.
    for (const from of ["where it runs", "app", "phone"] as const) {
      test(`every act, ${from === "where it runs" ? from : `from the other one's ${from}`}: it is done where the session runs, and both show it`, async () => {
        const w = world({ b: [[{ say: "All here." }], [{ say: "Again." }]] }, { extraOption: { id: "work-mode", name: "Mode", values: ["agent", "plan"] } });
        const id = await moved(w);
        await idle(w, id, 2, w.there.host);
        await following(w, id);
        const press = (method: string, params: unknown) => (from === "where it runs" ? w.there.press(method, params) : w.press(method, params, from));
        for (const [method, params, answer] of ACTS(id)) expect([method, await press(method, params)]).toEqual([method, takes(from, method) ? answer : "This is done on an environment."]);
        await waitFor(() => w.p.b.report("config").some((r) => r["option"] === "work-mode" && r["value"] === "plan"), "its agent has the mode where it runs");
        expect(w.there.host.handedMeta(id).pluginsOff).toEqual(["acme/tools"]);
        const shown = (h: DurableSessionHost) => { const v = h.get(id)!; return [v.computer, v.title, v.pinned, v.model, v.level, v.awake]; };
        const now = ["Laptop", "The chair", true, "fake-model-b", "read-only", true];
        await waitFor(() => Bun.deepEquals([shown(w.host), shown(w.there.host)], [now, now]), "both show it").catch(() => { throw new Error(JSON.stringify([shown(w.host), shown(w.there.host)])); });
        oneKeeper(w, id, "Laptop");
      });
    }

    test("the other one away: each says so in a sentence, and nothing says the session has ended", async () => {
      const w = world();
      const id = await moved(w);
      await idle(w, id, 2, w.there.host);
      await following(w, id);
      await cut(w);
      for (const [method, params] of [["session.interrupt", { id }], ["session.setModel", { id, model: "m" }], ["session.setLevel", { id, level: "ask" }], ["session.setConfig", { id, option: "mode", value: "plan" }], ["session.compact", { id }], ["session.resend", { session: id }], ["session.answer", { id, callId: "q", answers: {} }]] as const) {
        expect([method, await w.press(method, params)]).toEqual([method, away]);
      }
    });

    test("pinned answers go along, and one pinned or taken off on either environment is told to the other", async () => {
      const w = world();
      const id = await session(w);
      const answer = projectRecords(w.host.history(id), { kind: "coding" }).find((e) => e.type === "assistant_message")!;
      const pin = (press: (method: string, params: Record<string, unknown>) => Promise<unknown>, on: boolean) => { w.p.a.clock.advance(1_000); w.p.b.clock.advance(1_000); return press("session.pin", { id, seq: answer.seq, on }); };
      expect(await pin(w.press, true)).toEqual({ ok: true });
      expect(w.host.pins(id)).toEqual([{ seq: answer.seq, at: answer.ts, text: String(answer["text"]).split("\n")[0]! }]);
      w.moves.start(id, "Laptop", false);
      await settled(w, id, "ready", "failed");
      w.moves.go(id, []);
      await settled(w, id, "done", "failed", "waiting");
      expect(w.there.host.pins(id)).toEqual(w.host.pins(id));
      const both = (n: number) => waitFor(() => w.host.pins(id).length === n && w.there.host.pins(id).length === n, `${n} on both`);
      await pin(w.press, false);
      await both(0);
      expect(w.there.host.get(id)!.pins).toBeUndefined();
      await pin(w.there.press, true);
      await both(1);
    });

    test("a connector the person said no to in a session isn't proposed in it there either; a proposal that waits stays where its card is", async () => {
      const w = world();
      const id = await session(w);
      w.host.refuseSuggestion(id, "https://mcp.linear.app/mcp");
      w.host.setSuggestion(id, { key: "https://mcp.notion.com/mcp", plugin: "mcp-notion" });
      w.moves.start(id, "Laptop", false);
      await settled(w, id, "ready", "failed");
      w.moves.go(id, []);
      await settled(w, id, "done", "failed", "waiting");
      expect([w.there.host.refusedSuggestions(id), w.there.host.suggestion(id)]).toEqual([["https://mcp.linear.app/mcp"], undefined]);
    });

    test("what goes with a session is all there as it arrives, before anything is told: its label, its pins, that it plans and how far it was seen among it", async () => {
      expect(Object.keys(Handed.shape.meta.shape).sort()).toEqual([...HANDED_META].sort());
      const w = world();
      const id = await session(w);
      const records = projectRecords(w.host.history(id), { kind: "coding" });
      const answer = records.find((e) => e.type === "assistant_message")!;
      await w.press("session.pin", { id, seq: answer.seq, on: true });
      await w.press("session.read", { id, upTo: answer.seq });
      w.host.organize(id, { label: "Later" });
      w.host.update(id, { level: "read-only", planning: { then: "ask" } });
      const arrived: unknown[] = [];
      w.there.host.watch((v) => { if (v.id === id && arrived.length === 0 && w.there.host.keptHere(id)) arrived.push({ label: v.label, seen: v.seen, pins: w.there.host.pins(id).map((p) => p.seq) }); });
      w.moves.start(id, "Laptop", false);
      await settled(w, id, "ready", "failed");
      const seen = w.host.get(id)!.seen;
      w.moves.go(id, []);
      await settled(w, id, "done", "failed", "waiting");
      expect([arrived, seen! >= answer.seq!]).toEqual([[{ label: "Later", seen, pins: [answer.seq] }], true]);
      expect([w.there.host.get(id)!.level, w.there.host.get(id)!.planning]).toEqual(["read-only", { then: "ask" }]);
    });

    test("a reminder goes with the session and can be put away from its other window", async () => {
      const w = world();
      const id = await session(w);
      const answer = projectRecords(w.host.history(id), { kind: "coding" }).find((e) => e.type === "assistant_message")!;
      const question = { seq: answer.seq, start: 0, end: String(answer["text"]).length };
      w.host.rememberInput(id, question);
      w.moves.start(id, "Laptop", false);
      await settled(w, id, "ready", "failed");
      w.moves.go(id, []);
      await settled(w, id, "done", "failed", "waiting");
      expect(w.there.host.get(id)?.inputQuestion).toEqual(question);
      expect(await w.press("session.read", { id, dismissQuestion: answer.seq })).toEqual({ ok: true });
      await waitFor(() => w.there.host.get(id)?.inputQuestion === undefined, "dismissed there too");
      w.there.host.rememberInput(id, question);
      expect(w.there.host.get(id)?.inputQuestion).toBeUndefined();
    });

    test("how far the person has read goes along and is told to the other, from whichever environment read further", async () => {
      const w = world();
      const id = await session(w);
      const end = projectRecords(w.host.history(id), { kind: "coding" }).at(-1)!.seq!;
      w.moves.start(id, "Laptop", false);
      await settled(w, id, "ready", "failed");
      w.moves.go(id, []);
      await settled(w, id, "done", "failed", "waiting");
      const from = w.host.get(id)!.seen;
      expect([w.there.host.get(id)!.seen, from! < end]).toEqual([from, true]);
      expect(await w.press("session.read", { id, upTo: end })).toEqual({ ok: true });
      await waitFor(() => w.there.host.get(id)!.seen === end, "read there too");
      await w.there.press("session.read", { id, upTo: from });
      await w.there.press("session.read", { id });
      expect([w.host.get(id)!.seen, w.there.host.get(id)!.seen]).toEqual([end, end]);
    });

    test("name, pin, archive and how much it shows: the last change wins, whichever computer it was made on, away or not", async () => {
      const w = world();
      const id = await moved(w);
      await idle(w, id, 2, w.there.host);
      const both = () => [w.host, w.there.host].map((h) => { const v = h.get(id)!; return [v.title, v.pinned, v.archived, v.transcript]; });
      const says = (what: unknown[]) => waitFor(() => Bun.deepEquals(both(), [what, what]), `both say ${JSON.stringify(what)}`).catch(() => { throw new Error(`${JSON.stringify(both())}, not ${JSON.stringify(what)}`); });
      const at = (w0: World, edit: object) => { w.p.a.clock.advance(1_000); w.p.b.clock.advance(1_000); return (w0 === w.p.a ? w.press : w.there.press)("session.organize", { id, edit }); };
      expect(await at(w.p.a, { title: "The chair" })).toEqual({ ok: true });
      await at(w.p.b, { pinned: true });
      await at(w.p.b, { transcript: "short" });
      await says(["The chair", true, undefined, "short"]);
      await cut(w);
      await at(w.p.a, { title: "Older, on Studio" });
      await at(w.p.b, { title: "Newer, on Laptop" });
      await at(w.p.b, { pinned: true });
      await at(w.p.a, { pinned: false });
      await at(w.p.a, { archived: true });
      await at(w.p.b, { transcript: "all" });
      await at(w.p.a, { transcript: "standard" });
      expect(both()).toEqual([["Older, on Studio", false, true, undefined], ["Newer, on Laptop", true, undefined, "all"]]);
      await back(w);
      await says(["Newer, on Laptop", false, true, undefined]);
      await at(w.p.b, { archived: false });
      await says(["Newer, on Laptop", false, false, undefined]);
      const labels = (what: unknown[]) => waitFor(() => Bun.deepEquals([w.host, w.there.host].map((h) => h.get(id)!.label), what), `both labelled ${JSON.stringify(what)}`);
      await at(w.p.b, { label: "  Waiting\non wood" });
      await labels(["Waiting", "Waiting"]);
      expect(await at(w.p.a, { label: "\u0007" })).toBe("Enter a label");
      await at(w.p.a, { label: null });
      await labels([undefined, undefined]);
      // Where it stands goes both ways too, and back to the top level; a pin gives way to it.
      const placed = (what: unknown[]) => waitFor(() => Bun.deepEquals([w.host, w.there.host].map((h) => [h.get(id)!.under, h.get(id)!.pinned]), what), `both placed ${JSON.stringify(what)}`);
      const over = "s_over";
      w.host.open({ id: over, kind: "coding", computer: "Studio" }, new FakeSessionDriver());
      await at(w.p.a, { pinned: true });
      expect(await at(w.p.a, { under: over })).toEqual({ ok: true });
      await placed([[over, false], [over, false]]);
      expect(await w.press("session.organize", { id: over, edit: { under: id } })).toBe("That one stands under it");
      await at(w.p.b, { under: null });
      await placed([[null, false], [null, false]]);
    });

    test("a session that never moved is used here as before, and another's or a plugin's call never crosses", async () => {
      const w = world();
      const id = await moved(w);
      await idle(w, id, 2, w.there.host);
      await following(w, id);
      const act = (method: string, params: Record<string, unknown>) => w.place.ask("Laptop", "session.act", { method, params }).then(() => "done", (e: Error) => e.message);
      expect(await act("session.attach", { id })).toBe("Laptop's MOSS is older, so this can't be done on it from here. Update MOSS there.");
      expect(await act("session.interrupt", { id: "agent_nobody" })).toBe("That session isn't here.");
      // Studio keeps none of it now: asked by Laptop, it does nothing.
      expect(await w.there.place.ask("Studio", "session.act", { method: "session.interrupt", params: { id } }).then(() => "done", (e: Error) => e.message)).toBe("That session isn't here.");
      const own = await session(w);
      expect(await w.press("session.setModel", { id: own, model: "fake-model-b" })).toEqual({ ok: true });
      expect([w.host.get(own)?.model, w.there.host.get(own)?.listed]).toEqual(["fake-model-b", true]);
    });
  });

  test("typed at the old computer, a message with a picture and a file is answered on the new one, whose agent opens both there", async () => {
    const w = world({ b: [[{ say: "All here." }], [{ say: "A dot, and a plan." }]] }, { noPictures: true });
    const id = await moved(w);
    await idle(w, id, 2, w.there.host);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    // As the engine does for the app on Studio: both go to where the session is kept, then the message that names them.
    const { path: picture } = await w.place.ask<{ path: string }>("Laptop", "picture.put", { id, mediaType: "image/png", dataBase64: png });
    const { path: file } = await w.place.ask<{ path: string }>("Laptop", "file.put", { id, name: "plan.txt", dataBase64: Buffer.from("the plan").toString("base64"), last: true });
    const door = peerSessionMethods({ home: w.p.b.mossHome, bots: { has: () => false } as never, host: w.there.host, clock: w.p.b.clock })["peer.session.send"]!;
    const send = (images: { n: number; path: string }[], clientMessageId: string) => door({ id, device: "studio0000000000000", sentAt: w.p.b.clock.now(), message: { text: "Look: [Image #1] [File #1]", clientMessageId, images, files: [{ n: 1, path: file }] } }, { caller: { kind: "peer", device: STUDIO } } as never);
    // Only a picture staged for this session is taken, never another file there.
    await expect(send([{ n: 1, path: join(w.p.b.userHome, "elsewhere.png") }], "m1")).rejects.toThrow("[Image #1] is not an image staged for this session");
    await send([{ n: 1, path: picture }], "m2");
    await idle(w, id, 3, w.there.host);
    const heard = String(w.p.b.report("prompt").at(-1)!["text"]);
    const at = (what: string) => new RegExp(`\\[${what} #1: ([^\\]]+)\\]`).exec(heard)?.[1] ?? "";
    expect([readFileSync(at("Image")).toString("base64"), readFileSync(at("File"), "utf8")]).toEqual([png, "the plan"]);
    await waitFor(() => w.host.length(id) === w.there.host.length(id), "Studio's copy, with what was said");
  });

  test("and back again, into a folder of its own, with what was said there", async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: "Home." }]] });
    const id = await moved(w);
    await idle(w, id, 2, w.there.host);
    w.there.moves.start(id, "Studio", false);
    expect(await settled(w, id, w.there.moves, "ready", "failed")).toMatchObject({ state: "ready", agent: "unasked" });
    w.there.moves.go(id, []);
    expect(await settled(w, id, w.there.moves, "done", "failed")).toEqual({ state: "done", computer: "Studio", root: "home/Studio/MOSS/project1" });
    await idle(w, id, 3);
    oneKeeper(w, id, "Studio");
    expect(readFileSync(join(w.p.a.userHome, "MOSS", "project1", "new.txt"), "utf8")).toBe("new\n");
    expect(w.host.history(id).flatMap((r) => (r.type === "input" && r.input.from === "notice" ? [r.input.label] : []))).toEqual(["Moved to Laptop", "Moved to Studio"]);
  });
});

describe("a session on another environment", () => {
  const LAPTOPS = { backend: "fake", computer: "Laptop", root: "home/Laptop/project1" };
  const away = "Laptop can't be reached now, and this session is there. Try again when it is back.";
  const cut = (w: W) => { w.p.net.partition(STUDIO, LAPTOP); return waitFor(() => !w.p.net.endpoint(STUDIO).links().some((l) => l.up), "the link down"); };
  const back = async (w: W) => { w.p.net.heal(STUDIO, LAPTOP); await w.p.net.endpoint(STUDIO).connect(LAPTOP); };
  const same = (w: W, id: string) => waitFor(() => w.host.length(id) === w.there.host.length(id) && w.host.get(id)?.status === w.there.host.get(id)?.status, "Studio's copy following");
  const send = (w: W, id: string, text: string, images?: object[]) => w.press("session.send", { id, message: { text, clientMessageId: crypto.randomUUID(), ...(images === undefined ? {} : { images }) } });
  const talk = (host: DurableSessionHost, id: string) => host.history(id).flatMap((r) => (r.type === "input" ? [r.input.from] : r.type === "turn_ended" ? [r.end.reason] : []));
  const wake = (w: W) => process.kill(Number(w.p.b.report("started").at(-1)!["pid"]), "SIGUSR2");
  /** The scripted agent begins its script again when it is opened again: its `n`th message is woken too. */
  const answered = async (w: W, n: number) => { await waitFor(() => w.p.b.report("prompt").length === n && w.p.b.report("started").length === n, `message ${n}`); await new Promise((r) => setTimeout(r, 200)); wake(w); };
  /** Started on Studio and kept there, its agent on Laptop: how one began before Laptop kept its own. */
  const before = async (w: W, prompt = "Go") => (await w.p.a.manager.start({ caller: { kind: "user", device: STUDIO, clientMessageId: "c1" }, ...LAPTOPS, prompt })).sessionId;

  test("started from Studio it is Laptop's from the start: Laptop works on with Studio off, and Studio has all of it afterwards", async () => {
    const w = world({ b: [[{ say: "Begun." }], [{ say: "And on." }], [{ say: "Last." }]] });
    const { session: id } = await w.call("agent.start", { ...LAPTOPS, model: "fake-model-b", prompt: "Begin" });
    await idle(w, id, 1, w.there.host);
    oneKeeper(w, id, "Laptop");
    expect(w.host.get(id)).toMatchObject({ computer: "Laptop", root: "home/Laptop/project1", model: "fake-model-b" });
    expect(w.host.get(id)!.level).toBe(w.there.host.get(id)!.level);
    await same(w, id);
    expect(talk(w.host, id)).toEqual(["user", "end_turn"]);
    await cut(w);
    await say(w, id, "Go on", w.there.host);
    await idle(w, id, 2, w.there.host);
    await back(w);
    await same(w, id);
    await send(w, id, "One more");
    await idle(w, id, 3, w.there.host);
    await same(w, id);
    expect(talk(w.host, id)).toEqual(["user", "end_turn", "user", "end_turn", "user", "end_turn"]);
  });

  test("an agent on Studio reads one Laptop keeps, renames, archives and gives it another model: it is so on both; Laptop away, the model is refused in a sentence", async () => {
    const w = world({ b: [[{ say: "Two fields now." }]] });
    const { session: id } = await w.call("agent.start", { ...LAPTOPS, prompt: "Make the login shorter" });
    await idle(w, id, 1, w.there.host);
    await same(w, id);
    // `Sessions` as Studio's engine hands it on: the person's own call, through the one door.
    const agent = (input: object) => sessionsCall(input, { self: "s_studios", readOnly: false, ask: async (call, params) => { const r = await w.press(call, params); if (typeof r === "string") throw new Error(r); return r; } });
    expect((await agent({ do: "list" })).text).toContain(`${id} · coding · idle`);
    const read = await agent({ do: "read", session: id });
    expect(read.text).toContain("The user:\n    Make the login shorter");
    expect(read.text).toContain("The agent:\n    Two fields now.");
    expect(await agent({ do: "rename", session: id, title: "Shorter login" })).toMatchObject({ isError: false });
    await waitFor(() => w.there.host.get(id)?.title === "Shorter login", "the name on Laptop");
    expect(w.host.get(id)!.title).toBe("Shorter login");
    expect(await agent({ do: "model", session: id, model: "fake-model-b" })).toMatchObject({ isError: false });
    expect(w.there.host.get(id)!.model).toBe("fake-model-b");
    await cut(w);
    expect(await agent({ do: "model", session: id, model: "fake-model-a" })).toEqual({ isError: true, text: away });
    expect(w.there.host.get(id)!.model).toBe("fake-model-b");
    // Its place in the list is the person's own on every environment: changed here now, there when it is back.
    expect(await agent({ do: "archive", session: id })).toMatchObject({ isError: false });
    await back(w);
    await waitFor(() => w.there.host.get(id)?.archived === true, "archived on Laptop too");
  });

  /** Two environments where an agent may start sessions, as the engine hands it on: the person's own start, `by` its session. */
  const starting = (a: unknown[], b: unknown[] = []) => {
    const judged: unknown[] = [], shelf: { w?: W; no?: string } = {};
    const w = shelf.w = world({ a, b }, {
      // (As the outbox and the other environment's door do it: judged there, and tried again until that one has the sender's copy.)
      forward: async (view, input, o) => {
        const [to, from] = view.computer === "Laptop" ? [shelf.w!.there.host, "Studio"] : [shelf.w!.host, "Laptop"];
        const check = sessionDeliveryCheck({ host: to, bots: { has: () => false, computerFor: () => undefined }, computer: () => view.computer });
        await waitFor(() => { try { check(view.id, input, { device: "", computer: from! }); return true; } catch (err) { if (err instanceof ContractError && err.code === "busy") return false; throw err; } }, "the sender's copy");
        return to.deliver(view.id, { ...input, ...(o.deliveryId === undefined ? {} : { deliveryId: o.deliveryId }) } as never, { ...(o.engine === undefined ? {} : { engine: o.engine }) });
      },
      sessionCalls: async () => ({ sessions: [] }), panel: { show: () => {}, treePath: () => undefined },
      sessionStart: ({ title, ...p }, by) => shelf.w!.starts["agent.start"]!(p, { caller: { kind: "user", client: "app" }, by, named: title === undefined ? {} : { title } }) as Promise<{ session: string }>,
      pluginTools: { watch: () => () => {}, tools: async () => [], call: async () => ({ content: [], isError: true }), judge: async (_s: unknown, _c: unknown, c: { served: string; startsSession?: unknown }) => { judged.push([c.served, c.startsSession]); return shelf.no === undefined ? { allowed: true } : { allowed: false, message: shelf.no }; } } as never,
    });
    return { w, judged, shelf };
  };
  const starts = (input: object) => [{ mcp: { server: "$bridge", tool: "Sessions", input: { do: "start", ...input }, ask: false } }, { say: "Begun." }];
  const answers = (w: W) => w.p.a.report("mcp-result").map((r) => JSON.stringify(r));
  const inputs = (host: DurableSessionHost, id: string) => host.history(id).flatMap((r) => (r.type === "input" ? [r.input as { from: string; text: string; session?: string; agent?: string }] : []));
  const startedBy = (w: W, id: string) => w.host.list().find((v) => v.startedBy?.kind === "session" && v.startedBy.session === id);

  for (const where of ["Studio", "Laptop"] as const) {
    test(`an agent on Studio starts one on ${where}: under its own, at its level at most, the task as its own words; the answer comes back to it, what the person does there doesn't`, async () => {
      const folder = `home/${where}/project1`;
      // (Each scripted agent begins the script at its first turn, one on Studio that was started too.)
      const { w, judged } = starting([[{ say: "Ready." }], starts({ task: "Write the tests.", title: "Tests", ...(where === "Studio" ? {} : { folder }) }), [{ say: "Good." }]], [[{ say: "Ready." }], [{ say: "For you." }]]);
      w.p.a.level = "ask";
      const id = await session(w);
      w.p.a.level = "automatic";
      await say(w, id, "Have the tests written");
      const child = (await waitFor(() => startedBy(w, id), "the session it started").catch((err: unknown) => { throw new Error(`${String(err)}: ${answers(w).join()}`); })).id;
      expect(judged).toEqual([["mcp__moss__Sessions", { folder, agent: "fake" }]]);
      const host = where === "Studio" ? w.host : w.there.host;
      expect(w.host.get(child)).toMatchObject({ startedBy: { kind: "session", session: id }, title: "Tests", level: "ask", computer: where, root: folder });
      oneKeeper(w, child, where);
      await idle(w, child, 1, host);
      expect(inputs(host, child).map((i) => [i.from, i.session, i.text.split("\n")[0]])).toEqual([["session", id, "Write the tests."]]);
      // Its answer, once, as a finished agent's.
      await waitFor(() => inputs(w.host, id).length === 3, "its answer back");
      expect(inputs(w.host, id).slice(2).map((i) => [i.from, i.agent, i.text])).toEqual([["task-notification", child, "Ready."]]);
      if (where === "Studio") return;
      // The person writes there themselves: between the two of them.
      await say(w, child, "And for me?", host);
      await idle(w, child, 2, host);
      await new Promise((done) => setTimeout(done, 300));
      expect(inputs(w.host, id)).toHaveLength(3);
    });
  }

  test("a chain of starts that goes back and forth between two environments is counted on both: eight in a row, and more once the person wrote into it", async () => {
    const lines = Array.from({ length: 12 }, () => [{ say: "Ready." }]);
    const shelf: { w?: W } = {}, side = (id: string) => (shelf.w!.host.get(id)?.computer === "Laptop" ? "Laptop" : "Studio");
    const w = shelf.w = world({ a: lines, b: lines }, {
      forward: async (view, input, o) => { const to = view.computer === "Laptop" ? shelf.w!.there.host : shelf.w!.host; return to.deliver(view.id, { ...input, ...(o.deliveryId === undefined ? {} : { deliveryId: o.deliveryId }) } as never); },
      sessionCalls: async () => ({ sessions: [] }), panel: { show: () => {}, treePath: () => undefined },
      sessionStart: ({ title: _t, ...p }, by) => (side(by.session) === "Laptop" ? shelf.w!.there : shelf.w!).starts["agent.start"]!(p, { caller: { kind: "user", client: "app" }, by, named: {} }) as Promise<{ session: string }>,
      pluginTools: { watch: () => () => {}, tools: async () => [], call: async () => ({ content: [], isError: true }), judge: async () => ({ allowed: true }) } as never,
    });
    const hostOf = (id: string) => (side(id) === "Laptop" ? w.there.host : w.host);
    const begin = async (from: string, n: number): Promise<{ id?: string; text: string }> => {
      const to = side(from) === "Laptop" ? "Studio" : "Laptop", at = side(from) === "Laptop" ? w.p.b : w.p.a;
      await waitFor(() => at.host.get(from) !== undefined || undefined, "its own view");
      const r = await at.manager.bridgeHandlers().call(from, { callId: `c_${n}`, tool: "Sessions", input: { do: "start", task: `Step ${n}.`, folder: `home/${to}/project1` } });
      const text = (r.content[0] as { text: string }).text, id = /^Session (\S+) works on it now/.exec(text)?.[1];
      if (id !== undefined) { await waitFor(() => (w.host.get(id) !== undefined && w.there.host.get(id) !== undefined) || undefined, "both to know it"); await idle(w, id, 1, hostOf(id)); }
      return { ...(id === undefined ? {} : { id }), text };
    };
    const chain = [await session(w)];
    for (let n = 1; n <= STARTS_IN_A_ROW; n++) { const { id, text } = await begin(chain.at(-1)!, n); expect([n, id === undefined ? text : "begun"]).toEqual([n, "begun"]); chain.push(id!); }
    expect(chain.map(side)).toEqual(["Studio", "Laptop", "Studio", "Laptop", "Studio", "Laptop", "Studio", "Laptop", "Studio"]);
    for (const id of chain) expect([id, startsBehind(hostOf(id), id)]).toEqual([id, chain.indexOf(id)]);
    expect((await begin(chain.at(-1)!, 9)).text).toBe(startRefusal);
    // The person writes into one in the middle, on Laptop: the chain counts from there, on Studio too.
    await say(w, chain[5]!, "Go on.", w.there.host);
    await idle(w, chain[5]!, 2, w.there.host);
    await waitFor(() => startsBehind(w.host, chain.at(-1)!) === 3 || undefined, "Studio to know that the person wrote there");
    expect((await begin(chain.at(-1)!, 10)).id).toBeDefined();
  }, 120_000);

  /** A session, one its agent started, and what the first heard from it. (Each scripted agent begins the script anew: the one started never comes to its third turn.) */
  async function asked(there: number) {
    const say2 = (w: string) => [{ say: w }];
    const { w } = starting([say2("Ready."), say2("Good."), starts({ task: "Write the tests.", title: "Tests", worktree: true }), ...Array.from({ length: 6 }, () => say2("Good."))], Array.from({ length: there }, () => say2("From Laptop.")));
    const id = await session(w);
    await say(w, id, "Hello");
    await idle(w, id, 2);
    await say(w, id, "Have the tests written");
    const child = (await waitFor(() => startedBy(w, id), "the session it started")).id;
    const told = (host: DurableSessionHost) => inputs(host, id).filter((i) => i.from === "task-notification").map((i) => i.agent);
    const rest = (...hosts: DurableSessionHost[]) => waitFor(() => hosts.every((h) => [id, child].every((x) => h.get(x) === undefined || h.get(x)!.status === "idle")), "both at rest");
    await waitFor(() => told(w.host).length === 1, "its first answer");
    await rest(w.host);
    const move = async (what: string) => {
      await w.moves.start(what, "Laptop", false);
      const ready = await settled(w, what, "ready", "failed", "done");
      if (ready.state !== "done") { w.moves.go(what, []); expect(await settled(w, what, "done", "failed")).toMatchObject({ state: "done" }); }
      oneKeeper(w, what, "Laptop");
      await rest(w.host, w.there.host);
    };
    const ask = (host: DurableSessionHost) => host.deliver(child, { from: "session", session: id, text: "And the docs." });
    return { w, id, child, told, rest, move, ask };
  }

  for (const first of ["one an agent started", "one that started another"] as const) {
    test(`${first} moves, and then the other: its answer finds the one that asked where it is, each time`, async () => {
      const { w, id, child, told, rest, move, ask } = await asked(8);
      const [one, two] = first === "one an agent started" ? [child, id] : [id, child];
      const at = (x: string) => (w.host.keptHere(x) ? w.host : w.there.host);
      // (What it watches goes with it.)
      w.host.setWatchedPrs(id, [{ url: "https://github.com/acme/app/pull/7", n: 2, told: "failed" }]);
      w.host.setWatchedSessions(id, ["s_other"]);
      await move(one);
      await ask(at(child));
      await waitFor(() => told(at(id)).length === 2, "its answer between the two");
      await rest(w.host, w.there.host);
      await move(two);
      expect(w.there.host.handedMeta(child)).toMatchObject({ reports: true, startedBy: { kind: "session", session: id } });
      expect([w.there.host.watchedPrs(id), w.there.host.watchedSessions(id)]).toEqual([[{ url: "https://github.com/acme/app/pull/7", n: 2, told: "failed" }], ["s_other"]]);
      await ask(w.there.host);
      await waitFor(() => told(w.there.host).length === 3, "its answer where both are");
      expect(told(w.there.host)).toEqual([child, child, child]);
    });
  }

  test("one that was put into a project moves with it, and once out of it again it answers the one that started it", async () => {
    const { w, id, child, told, rest, ask } = await asked(8);
    const { sessionId: lead } = await w.p.a.manager.start({ caller: { kind: "user", device: STUDIO, clientMessageId: "lead" }, backend: w.p.a.backend.id, computer: "Studio", root: "home/Studio/project1", projectName: "Garden", project: { goal: "A calendar" }, prompt: "Go" });
    await idle(w, lead, 1);
    w.host.setProject(child, { id: lead, name: "Garden" });
    await w.moves.start(lead, "Laptop", false);
    expect(await settled(w, lead, "ready", "failed", "done")).toMatchObject({ state: "ready" });
    w.moves.go(lead, []);
    expect(await settled(w, lead, "done", "failed", "waiting")).toMatchObject({ state: "done" });
    oneKeeper(w, child, "Laptop");
    expect(w.there.host.handedMeta(child)).toMatchObject({ reports: true, startedBy: { kind: "session", session: id }, project: { id: lead } });
    w.there.host.setProject(child, undefined);
    await rest(w.host, w.there.host);
    await ask(w.there.host);
    await waitFor(() => told(w.host).length === 2, "its answer on Studio");
  });

  test("a session proposed on Laptop is seen on both, and pressed on both at once it is started there, once; the record says so on both", async () => {
    const w = world({ b: [[{ say: "Ready." }]] });
    const { session: id } = await w.call("agent.start", { ...LAPTOPS, prompt: "Begin" });
    await idle(w, id, 1, w.there.host);
    w.there.proposals.propose(id, { backend: "fake", computer: "Laptop", root: "home/Laptop/project1", title: "Tests" }, "Write the tests.");
    const seen = (host: DurableSessionHost) => projectRecords(host.history(id), { kind: "coding" } as never).filter((e) => (e as { type: string }).type === "session_proposal") as unknown as { state: string; proposal: string; task?: string; session?: string }[];
    await waitFor(() => seen(w.host).length === 1, "the proposal on Studio");
    expect(seen(w.host)[0]).toMatchObject({ state: "open", task: "Write the tests." });
    const params = { id, proposal: seen(w.host)[0]!.proposal, start: true };
    const [a, b] = await Promise.all([w.press("session.answerProposal", params), w.there.press("session.answerProposal", params)]) as { session: string }[];
    expect(b).toEqual(a!);
    expect(w.there.host.get(a!.session)).toMatchObject({ title: "Tests", computer: "Laptop", startedBy: { kind: "user" } });
    expect(w.there.host.list().filter((v) => v.title === "Tests")).toHaveLength(1);
    expect(inputs(w.there.host, a!.session)).toMatchObject([{ from: "user", text: "Write the tests." }]);
    await waitFor(() => seen(w.host).length === 2, "what became of it on Studio");
    for (const host of [w.host, w.there.host]) expect(seen(host).at(-1)).toMatchObject({ state: "started", session: a!.session });
  });

  test("an agent's start is not made where it is judged no, in the whole home, in no folder of the tree, and on a MOSS too old to keep one; it is told why", async () => {
    for (const [input, why, no] of [
      [{ folder: "home/Studio" }, "may not hold MOSS's own folders", undefined], [{ folder: "home/Studio/.notes" }, "a session an agent starts works in a folder of your own", undefined], [{ folder: "somewhere" }, "whole path", undefined],
      [{}, "the person declined it", "Sessions was refused: the person declined it."], [{ folder: "home/Laptop/project1" }, "Laptop's MOSS is older", undefined],
    ] as const) {
      const { w, shelf } = starting([starts({ task: "Go.", ...input })]);
      w.box.stepByStep = true;
      w.box.broken = (c) => { if (c === "session.begin") throw new OlderPlace("refused", "Laptop's MOSS is older"); };
      if (no !== undefined) shelf.no = no;
      mkdirSync(join(w.p.a.userHome, ".notes"), { recursive: true });
      const id = await session(w);
      expect([startedBy(w, id), answers(w).join()]).toEqual([undefined, expect.stringContaining(why)]);
      await closePair();
    }
  });

  test("a file from the phone on Studio, in the running conversation: Laptop's agent opens it there", async () => {
    const w = world({ b: [[{ say: "Begun." }], [{ say: "Read." }]] });
    const { session: id } = await w.call("agent.start", { ...LAPTOPS, prompt: "Begin" });
    await idle(w, id, 1, w.there.host);
    const bytes = Buffer.alloc(4 * 1024 * 1024, "plan ");
    let r: any;
    for (let at = 0; at < bytes.length; at += STAGE_FILE_CHUNK_BYTES) {
      const dataBase64 = bytes.subarray(at, at + STAGE_FILE_CHUNK_BYTES).toString("base64");
      r = await w.press("session.stageFile", at === 0 ? { id, name: "plan.txt", size: bytes.length, dataBase64 } : { id, upload: r.upload, offset: at, dataBase64 }, "phone");
    }
    expect(r.path).toMatch(new RegExp(`^home/Laptop/\\.moss-received/${id}/sent-[0-9a-f]{24}/plan\\.txt$`));
    expect(await w.press("session.send", { id, message: { text: "Read [File #1]", clientMessageId: "m1", files: [{ n: 1, path: r.path }] } }, "phone")).toEqual({ seq: expect.any(Number) });
    await idle(w, id, 2, w.there.host);
    const at = /\[File #1: ([^\]]+)\]/.exec(String(w.p.b.report("prompt").at(-1)!["text"]))?.[1] ?? "";
    expect(readFileSync(at).equals(bytes)).toBe(true);
    expect(everything(join(`${w.p.a.mossHome}-received`, id))).toEqual([]);
  });

  /** A call from the phone linked to Studio. */
  const phone = (w: W, method: string, params: object, device = PHONE) => w.starts[method]!(params, { caller: { kind: "user", client: "ios", device } } as never) as Promise<any>;
  /** The sessions on both. */
  const begun = (w: W) => [w.host, w.there.host].map((h) => h.list().filter((v) => v.kind === "coding").length);

  test("started from the phone linked to Studio it is Laptop's as well: it runs there, and the phone writes to it through Studio", async () => {
    const w = world({ b: [[{ say: "Begun." }], [{ say: "And on." }]] });
    const { session: id } = await phone(w, "agent.start", { ...LAPTOPS, prompt: "Begin" });
    await idle(w, id, 1, w.there.host);
    oneKeeper(w, id, "Laptop");
    expect(w.host.get(id)).toMatchObject({ computer: "Laptop", root: "home/Laptop/project1", kind: "coding" });
    expect(w.host.get(id)!.bot).toBeUndefined();
    expect(await w.press("session.send", { id, message: { text: "Go on", clientMessageId: "m1" } }, "phone")).toEqual({ seq: expect.any(Number) });
    await idle(w, id, 2, w.there.host);
    await same(w, id);
    expect(talk(w.host, id)).toEqual(["user", "end_turn", "user", "end_turn"]);
  });

  test("what the phone picks from is Laptop's own: its agents without their version lines, and what they start with", async () => {
    const w = world();
    const here = await phone(w, "agent.backends", {}), there = await phone(w, "agent.backends", { computer: "Laptop" });
    expect([here, there].map((r) => r.backends.map((b: { computers: { computer: string }[] }) => b.computers.map((c) => c.computer)))).toEqual([[["Studio"]], [["Laptop"]]]);
    expect(JSON.stringify(there)).not.toContain("version");
  });

  test("a phone looks at Laptop's folders and starts in a worktree there; one that isn't paired any more does nothing", async () => {
    const w = world();
    git(w.p.b.project, "init", "-q", "-b", "main"); put(w.p.b.project, { "a.txt": "one\n" }); git(w.p.b.project, "add", "."); git(w.p.b.project, "commit", "-q", "-m", "first");
    expect((await phone(w, "agent.folders", { computer: "Laptop" })).folders.map((f: { root: string }) => f.root)).toContain("home/Laptop/project1");
    const { session: id } = await phone(w, "agent.start", { ...LAPTOPS, worktree: {} });
    expect(w.there.host.get(id)!.root).toMatch(/^home\/Laptop\/MOSS\/worktrees\/project1\//);
    oneKeeper(w, id, "Laptop");
    for (const [method, params] of [["agent.start", LAPTOPS], ["agent.backends", { computer: "Laptop" }], ["agent.folders", { computer: "Laptop" }]] as const) await expect(phone(w, method, params, "removed")).rejects.toThrow();
    expect(begun(w)).toEqual([1, 1]);
  });

  test("from a phone, Laptop away or its MOSS older: said so, and nothing is started on either", async () => {
    const w = world();
    w.box.stepByStep = true;
    w.box.broken = (c) => { if (c === "session.begin") throw new OlderPlace("refused", "Laptop's MOSS is older"); };
    await expect(phone(w, "agent.start", { ...LAPTOPS, prompt: "Begin" })).rejects.toThrow("Laptop's MOSS is older, so a session can't be started on it from here. Update MOSS there.");
    delete w.box.broken;
    delete w.box.stepByStep;
    await cut(w);
    await expect(phone(w, "agent.start", { ...LAPTOPS, prompt: "Begin" })).rejects.toMatchObject({ message: "Laptop can't be reached now. Try again when it is back.", data: { code: "computer_offline", about: "environment" } });
    expect(begun(w)).toEqual([0, 0]);
  });

  test("a chat started from Studio's app or its phone is Laptop's, in a folder of its own there", async () => {
    const w = world({ b: [[{ say: "Hello." }]] }, { extraBackends: (_wire, x) => [Object.create(x.backend, { id: { value: MOSS_CODE_ID } })] });
    const CHAT = { backend: MOSS_CODE_ID, computer: "Laptop", chat: true, prompt: "Hi" };
    for (const start of [() => w.call("agent.start", CHAT), () => phone(w, "agent.start", CHAT)]) {
      const { session: id } = await start();
      await idle(w, id, 1, w.there.host);
      oneKeeper(w, id, "Laptop");
      for (const h of [w.host, w.there.host]) expect(h.get(id)).toMatchObject({ computer: "Laptop", chat: {}, root: expect.stringMatching(/^home\/Laptop\/\.moss-chats\//) });
    }
    expect(existsSync(join(w.p.a.userHome, ".moss-chats"))).toBe(false);
    // An older MOSS there would look for a folder that isn't named.
    w.box.stepByStep = true;
    w.box.broken = (c) => { if (c === "session.begin") throw new ContractError("invalid", "root"); };
    await expect(w.call("agent.start", CHAT)).rejects.toThrow("Laptop's MOSS is older, so a chat can't be started on it from here. Update MOSS there.");
  });

  for (const way of ["by the one door", "step by step, its MOSS older"] as const) test(`the answer to a start is lost, ${way}: asked again, it is one session, in its worktree`, async () => {
    const w = world(), call = way === "by the one door" ? "agent.start" : "session.begin";
    if (call === "session.begin") w.box.stepByStep = true;
    git(w.p.b.project, "init", "-q", "-b", "main"); put(w.p.b.project, { "a.txt": "one\n" }); git(w.p.b.project, "add", "."); git(w.p.b.project, "commit", "-q", "-m", "first");
    let lost = 1;
    w.box.lost = (c) => c === call && lost-- > 0;
    const { session: id } = await w.call("agent.start", { ...LAPTOPS, worktree: {} });
    const coding = () => w.there.host.list().filter((v) => v.kind === "coding").map((v) => v.id);
    expect(coding()).toEqual([id]);
    oneKeeper(w, id, "Laptop");
    // Never heard at all: the worktree stays, the session may be in it.
    w.box.lost = (c) => c === call;
    const no = toMethodError(await w.call("agent.start", { ...LAPTOPS, worktree: {} }).then(() => "started", (err: unknown) => err));
    expect([no.message, no.data?.["about"]]).toEqual([expect.stringMatching(/^Laptop can't be reached now\./), "environment"]);
    const trees = () => readdirSync(join(w.p.b.userHome, "MOSS", "worktrees", "project1")).length;
    expect([coding().length, trees()]).toEqual([2, 2]);
    // Refused: nothing is left.
    delete w.box.lost;
    await expect(w.call("agent.start", { ...LAPTOPS, backend: "unknown", worktree: {} })).rejects.toThrow("no agent backend named unknown");
    expect([coding().length, trees()]).toEqual([2, 2]);
  });

  test("the engine ended in the middle of a start: asked again under the same id, it is one session with its words once, in one worktree; a chat and a project alike", async () => {
    const w = world({ b: [[{ say: "Hello." }]] }, { extraBackends: (_wire, x) => [Object.create(x.backend, { id: { value: MOSS_CODE_ID } })] });
    const L = w.there;
    const CHAT = { backend: MOSS_CODE_ID, computer: "Laptop", chat: true, prompt: "Hi" };
    git(w.p.b.project, "init", "-q", "-b", "main"); put(w.p.b.project, { "a.txt": "one\n" }); git(w.p.b.project, "add", "."); git(w.p.b.project, "commit", "-q", "-m", "first");
    // Laptop's own handlers: nothing an engine keeps in memory of the first ask is there for the second (`actHere` holds that).
    const asked = (method: string, once: string, params: object) => L.methods[method]!(params, { caller: { kind: "user", client: "app" }, from: { device: STUDIO }, once } as never) as Promise<any>;
    const said = (id: string) => L.host.history(id).filter((r) => r.type === "input").length;
    for (const [once, params] of [["a".repeat(24), { ...LAPTOPS, worktree: {}, prompt: "Begin" }], ["b".repeat(24), { ...LAPTOPS, prompt: "Begin" }], ["c".repeat(24), { ...CHAT, prompt: "Begin" }], ["f".repeat(24), { ...LAPTOPS, prompt: "Begin", projectName: "The harbour" }]] as const) {
      const { session: id } = await asked("agent.start", once, params);
      await idle(w, id, 1, L.host);
      expect(await asked("agent.start", once, params)).toEqual({ session: id });
      expect([id, said(id)]).toEqual([startedId(once), 1]);
    }
    expect(L.host.list().filter((v) => v.kind === "coding")).toHaveLength(4);
    expect(readdirSync(join(w.p.b.userHome, "MOSS", "worktrees", "project1"))).toHaveLength(1);
    // Ended with the session made and the words not in it yet: they are said now.
    const bare = startedId("d".repeat(24));
    await w.p.b.manager.start({ caller: { kind: "user", device: STUDIO, clientMessageId: "x" }, backend: "fake", computer: "Laptop", root: "home/Laptop/project1", prompt: "", id: bare });
    expect([await asked("agent.start", "d".repeat(24), { ...LAPTOPS, prompt: "Begin" }), said(bare)]).toEqual([{ session: bare }, 1]);
    // Ended with a chat's folder made and no chat in it.
    const chat = startedId("e".repeat(24));
    mkdirSync(join(w.p.b.userHome, ".moss-chats", chat), { recursive: true });
    expect(await asked("agent.start", "e".repeat(24), CHAT)).toEqual({ session: chat });
  });

  test("started there and not to be opened from here yet: the answer names it and where it is, as a note, never as a refusal", async () => {
    const done = (over: object) => startedThere({ there: () => ({ open: async () => { throw new ContractError("not_found", "x"); }, linked: () => true, out: () => false, ...over }) as never });
    const user = { kind: "user", client: "app" } as const, start = AGENTS_METHODS.agentStart.name, create = AGENTS_METHODS.projectCreate.name;
    const params = { ...LAPTOPS, prompt: "Begin" }, answer = { session: "agent_new" };
    expect(await done({ linked: () => false })[start]!({ computer: "Laptop", params, answer, caller: user })).toEqual({ session: "agent_new", note: "Laptop can't be reached now, and your session was started there. It is in your list when it is back." });
    expect(await done({})[start]!({ computer: "Laptop", params, answer, caller: user, named: { title: "Tests" } })).toEqual({ session: "agent_new", note: "“Tests” was started on Laptop, but can't be opened from here yet. It comes into your list by itself." });
    expect(await done({})[create]!({ computer: "Laptop", params: { name: "The harbour", backend: "fake", computer: "Laptop", root: LAPTOPS.root }, answer: { project: "agent_new" }, caller: user })).toMatchObject({ project: "agent_new", note: expect.stringContaining("“The harbour” was started on Laptop") });
    expect(await done({ open: async () => {} })[start]!({ computer: "Laptop", params, answer, caller: user })).toEqual(answer);
  });

  test("an older Laptop, step by step: it is Laptop's all the same; the first message doesn't get there: said so, and the session is there without it", async () => {
    const w = world();
    w.box.stepByStep = true;
    w.box.unsent = true;
    await expect(w.call("agent.start", { ...LAPTOPS, prompt: "Begin" })).rejects.toThrow("Your message didn't reach Laptop. The session is there, without your message.");
    const id = w.there.host.list().find((v) => v.kind === "coding")!.id;
    delete w.box.unsent;
    w.box.refused = "MOSS is being updated there.";
    await expect(w.call("agent.start", { ...LAPTOPS, prompt: "Begin" })).rejects.toThrow("MOSS is being updated there. The session is there, without your message.");
    delete w.box.refused;
    await send(w, id, "Begin");
    await idle(w, id, 1, w.there.host);
    oneKeeper(w, id, "Laptop");
  });

  test("an older Laptop: the session is kept on Studio, as before", async () => {
    const w = world();
    await expect(w.place.ask("Laptop", "session.unheard-of" as never, {})).rejects.toThrow("Laptop's MOSS is older");
    w.box.stepByStep = true;
    w.box.broken = (c) => { if (c === "session.begin" || c === "move.begin") throw new OlderPlace("refused", "Laptop's MOSS is older"); };
    const { session: id } = await w.call("agent.start", { ...LAPTOPS, prompt: "Begin" });
    await idle(w, id, 1);
    expect([w.host.keptHere(id), w.host.get(id)?.computer, w.there.host.get(id)?.computer]).toEqual([true, "Laptop", undefined]);
  });

  test("one Studio kept goes over when its agent rests, never in a turn; its agent goes on in its own conversation and hears nothing", async () => {
    const w = world({ b: [[{ say: "Working." }, { wait: true }, { say: "Done." }], [{ say: "On." }]] });
    const id = await before(w);
    await waitFor(() => w.host.get(id)?.status === "prompting" && w.p.b.report("prompt").length === 1, "its agent works");
    w.moves.up("Laptop");
    await new Promise((r) => setTimeout(r, 300));
    expect([w.host.keptHere(id), w.there.host.get(id)?.kind]).toEqual([true, undefined]);
    put(join(`${w.p.a.mossHome}-received`, id), { "images/kept.png": "a picture" });
    wake(w);
    await waitFor(() => w.there.host.keptHere(id) && w.there.host.get(id)?.status === "idle", "Laptop has it");
    await same(w, id);
    oneKeeper(w, id, "Laptop");
    expect(readFileSync(join(`${w.p.b.mossHome}-received`, id, "images/kept.png"), "utf8")).toBe("a picture");
    await cut(w);
    await say(w, id, "Go on", w.there.host);
    await answered(w, 2);
    await idle(w, id, 2, w.there.host);
    const sessions = w.p.b.report("session");
    expect(sessions.map((s) => s["how"])).toEqual(["new", "resume"]);
    expect(sessions[1]!["sessionId"]).toBe(sessions[0]!["sessionId"]);
    await back(w);
    await same(w, id);
    for (const host of [w.host, w.there.host]) expect(talk(host, id)).toEqual(["user", "end_turn", "user", "end_turn"]);
  });

  test("a stopped one goes over stopped, and a message goes on in it", async () => {
    const w = world({ b: [[{ say: "Done." }], [{ say: "On." }]] });
    w.box.broken = (c) => { if (c === "move.begin") throw new ContractError("computer_offline", "Laptop can't be reached now."); };
    const id = await before(w);
    await idle(w, id, 1);
    await w.press("session.stop", { id });
    delete w.box.broken;
    w.moves.up("Laptop");
    await waitFor(() => w.there.host.get(id) !== undefined && w.there.host.keptHere(id), "Laptop has it");
    expect(w.there.host.get(id)?.status).toBe("stopped");
    await waitFor(() => w.host.runsElsewhere(id), "Studio has its copy");
    await send(w, id, "Go on");
    await idle(w, id, 2, w.there.host);
    oneKeeper(w, id, "Laptop");
  });

  test("the link comes back while a try that found it away is still tidying up: the session goes, without another link", async () => {
    const w = world();
    let tries = 0;
    w.box.broken = (c) => {
      if (c === "move.begin" && ++tries === 1) throw new ContractError("computer_offline", "Laptop can't be reached now.");
      if (c === "move.drop" && tries === 1) w.moves.up("Laptop");
    };
    const id = await before(w);
    // Laptop has it a moment before Studio, which waits for its answer, lets go of its own.
    await waitFor(() => w.there.host.get(id) !== undefined && w.there.host.keptHere(id) && w.host.runsElsewhere(id), "Laptop has it, and Studio its copy", 5_000);
    expect(tries).toBe(2);
    oneKeeper(w, id, "Laptop");
  });

  /** Several kept on Studio from before, at rest, the first the least recently used. */
  const several = async (w: W, n: number) => {
    w.box.broken = (c) => { if (c === "move.begin") throw new ContractError("computer_offline", "Laptop can't be reached now."); };
    const ids: string[] = [];
    for (let i = 0; i < n; i++) { w.p.a.clock.advance(1_000); const id = await before(w); await idle(w, id, 1); ids.push(id); }
    return ids;
  };
  const went = (w: W, id: string) => w.there.host.get(id) !== undefined && w.there.host.keptHere(id) && w.host.runsElsewhere(id);

  test("many at once: the latest used first, one after another, never while the link is used; an archived one when it is opened", async () => {
    const w = world();
    const ids = await several(w, 4);
    await w.press("session.organize", { id: ids[3], edit: { archived: true } });
    const order: string[] = [];
    let at = 0, most = 0;
    w.box.broken = (c, _to, p) => { if (c === "move.begin") { order.push(String(p["session"])); most = Math.max(most, ++at); } if (c === "move.take") at--; };
    w.box.unusedFor = 100;
    w.moves.up("Laptop");
    await new Promise((r) => setTimeout(r, 700));
    expect([order, ids.some((id) => went(w, id))]).toEqual([[], false]);
    delete w.box.unusedFor;
    await waitFor(() => ids.slice(0, 3).every((id) => went(w, id)), "the three that aren't archived");
    expect(order).toEqual([ids[2]!, ids[1]!, ids[0]!]);
    expect([most, w.host.keptHere(ids[3]!)]).toEqual([1, true]);
    await waitFor(() => w.box.log.some((l) => /^moves: 3 sessions handed over to where they run, in \d+ s$/.test(l)), "the log's line");
    await w.methods["session.attach"]!({ id: ids[3] }, { caller: { kind: "user", client: "app" }, stream: { send: () => {}, onClose: () => {}, follows: new Map() } } as never);
    await waitFor(() => went(w, ids[3]!), "the archived one, opened");
    expect(w.there.host.get(ids[3]!)?.archived).toBe(true);
  });

  test("one that can't go doesn't hold the others, is named with its reason, and is tried again later", async () => {
    const w = world();
    const ids = await several(w, 3);
    let no = 1;
    w.box.broken = (c, _to, p) => { if (c === "move.begin" && p["session"] === ids[2] && no-- > 0) throw new ContractError("refused", "There isn't room on Laptop for it."); };
    w.moves.up("Laptop");
    await waitFor(() => went(w, ids[0]!) && went(w, ids[1]!), "the others");
    expect(w.box.log.filter((l) => l.includes(ids[2]!) && l.includes("later"))).toEqual([`moves: ${ids[2]} stays kept here for now, tried again later: There isn't room on Laptop for it.`]);
    await waitFor(() => went(w, ids[2]!), "that one, later");
  });

  test("Laptop's engine stops halfway through one: it is whole on Studio, and goes when Laptop is back", async () => {
    const w = world();
    const ids = await several(w, 2);
    w.box.broken = (c) => { if (c === "move.place") { void w.there.place.close(); w.box.broken = undefined; w.p.net.partition(STUDIO, LAPTOP); throw new ContractError("computer_offline", "Laptop can't be reached now."); } };
    w.moves.up("Laptop");
    await waitFor(() => w.box.log.some((l) => l.includes("like all on Laptop: Laptop can't be reached now.") && l.includes(ids[1]!)) && w.box.broken === undefined, "Laptop away halfway");
    expect(ids.map((id) => [w.host.keptHere(id), w.host.get(id)?.status])).toEqual([[true, "idle"], [true, "idle"]]);
    await back(w);
    await waitFor(() => ids.every((id) => went(w, id)), "both, once it is back");
    for (const id of ids) oneKeeper(w, id, "Laptop");
  });

  test("a message with a picture staged just before waits for the moment and gets there", async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const w = world({ b: [[{ say: "Working." }, { wait: true }], [{ say: "A dot." }]] }, { noPictures: true });
    const id = await before(w);
    await waitFor(() => w.p.b.report("prompt").length === 1, "its agent works");
    const { path } = await w.press("session.stageImage", { id, mediaType: "image/png", dataBase64: png }) as { path: string };
    let sent: Promise<unknown> | undefined;
    w.box.broken = (c) => { if (c === "move.take") sent = send(w, id, "Look: [Image #1]", [{ n: 1, path }]); };
    wake(w);
    await waitFor(() => sent, "the message, in that moment");
    expect(await sent).toEqual({ seq: expect.any(Number) });
    await answered(w, 2);
    await idle(w, id, 2, w.there.host);
    const at = /\[Image #1: ([^\]]+)\]/.exec(String(w.p.b.report("prompt").at(-1)!["text"]))?.[1] ?? "";
    expect(readFileSync(at).toString("base64")).toBe(png);
    oneKeeper(w, id, "Laptop");
  });

  test("Laptop goes away in that moment: said in a sentence, and once it is back one of them keeps it", async () => {
    for (const took of [true, false]) {
      const w = world({ b: [[{ say: "Done." }], [{ say: "On." }]] });
      const id = await (async () => { if (took) w.box.lost = (c) => c === "move.take"; else w.box.broken = (c) => { if (c === "move.take") { w.p.net.partition(STUDIO, LAPTOP); throw new ContractError("computer_offline", "Laptop can't be reached now."); } }; return before(w); })();
      await waitFor(() => w.host.handing(id) !== undefined && !w.p.net.endpoint(STUDIO).links().some((l) => l.up), "let go of, and Laptop away");
      await waitFor(() => w.moves.settled(id).then(() => true), "the moment over");
      expect([await send(w, id, "Go on"), w.moves.status(id)]).toEqual([away, null]);
      w.box.lost = undefined; w.box.broken = undefined;
      await back(w);
      await waitFor(() => w.there.host.get(id) !== undefined && w.there.host.keptHere(id) && w.host.runsElsewhere(id), "Laptop keeps it");
      await send(w, id, "Go on");
      await idle(w, id, 2, w.there.host);
      oneKeeper(w, id, "Laptop");
    }
  }, 60_000);

  test("Laptop is removed from the devices, or leaves, while a session goes to it: the session is here, and the page says so", async () => {
    const gone = "Laptop isn't one of your environments any more. The session wasn't moved; it is still on Studio.";
    // While it was let go of, and nobody knows yet that Laptop is out: it waits, until that is heard.
    const w = world({ a: [[{ say: "Done." }], [{ say: "On." }]] });
    const id = await session(w);
    w.box.broken = (c) => { if (c === "move.take") { w.p.net.partition(STUDIO, LAPTOP); throw new ContractError("computer_offline", "Laptop can't be reached now."); } };
    w.moves.start(id, "Laptop", false);
    expect(await settled(w, id, w.moves, "ready", "failed")).toMatchObject({ state: "ready" });
    w.moves.go(id, []);
    expect(await settled(w, id, w.moves, "waiting", "failed", "done")).toMatchObject({ state: "waiting", computer: "Laptop" });
    w.box.out = true;
    w.moves.askAgain("Laptop");
    expect(await settled(w, id, w.moves, "failed", "done")).toEqual({ state: "failed", computer: "Laptop", why: gone });
    const turns = w.host.history(id).filter((r) => r.type === "turn_ended").length;
    await send(w, id, "Go on");
    await idle(w, id, turns + 1);
    oneKeeper(w, id, "Studio");
    // While it was copied.
    const x = world();
    const other = await session(x);
    x.box.broken = (c) => { if (c === "move.write") { x.box.out = true; throw new ContractError("closed", "The link is closed."); } };
    x.moves.start(other, "Laptop", false);
    expect(await settled(x, other, x.moves, "ready", "failed")).toMatchObject({ state: "ready" });
    x.moves.go(other, []);
    expect(await settled(x, other, x.moves, "failed", "done")).toEqual({ state: "failed", computer: "Laptop", why: gone });
    oneKeeper(x, other, "Studio");
  }, 60_000);

  test("Laptop set to read only: a session starts there as before, and one Studio keeps stays kept on Studio", async () => {
    const w = world();
    w.p.b.level = "read-only";
    const { session: id } = await w.call("agent.start", { ...LAPTOPS, prompt: "Begin" });
    await idle(w, id, 1, w.there.host);
    oneKeeper(w, id, "Laptop");
    const kept = await before(w);
    await idle(w, kept, 1);
    await w.moves.settleIn("Laptop");
    expect([w.host.keptHere(kept), w.host.get(kept)?.status, w.there.host.get(kept)]).toEqual([true, "idle", undefined]);
  });

  test("one that Laptop keeps is moved from Studio's page, to Studio", async () => {
    const w = world({ a: [[{ say: "Home." }]], b: [[{ say: "Begun." }]] });
    git(w.p.b.project, "init", "-q", "-b", "main"); put(w.p.b.project, { "b.txt": "b\n" }); git(w.p.b.project, "add", "."); git(w.p.b.project, "commit", "-q", "-m", "first");
    const { session: id } = await w.call("agent.start", { ...LAPTOPS, prompt: "Begin" });
    await idle(w, id, 1, w.there.host);
    await same(w, id);
    const sid = readAgentRecord(w.p.b.mossHome, id)!.agentSessionId!;
    put(w.memory.get(w.p.b)!.projects, { [`some-key/${sid}.jsonl`]: "{}\n" });
    const state = async (...of: string[]) => { let s: any; await waitFor(async () => { s = await w.call("session.moveStatus", { id }); return of.includes(s?.state); }, of.join(" or "), 40_000); return s; };
    expect(await w.call("session.move", { id, computer: "Studio", ask: false })).toEqual({ ok: true });
    expect(await state("ready", "failed")).toMatchObject({ state: "ready", place: "home/Studio/MOSS/project1" });
    await w.call("session.moveGo", { id, take: [] });
    expect(await state("done", "failed")).toEqual({ state: "done", computer: "Studio", root: "home/Studio/MOSS/project1" });
    oneKeeper(w, id, "Studio");
    // And from the same page back again: Studio moves it now, and says so when it is Laptop's.
    await idle(w, id, 2);
    put(w.memory.get(w.p.a)!.projects, { [`some-key/${sid}.jsonl`]: "{}\n" });
    await w.call("session.move", { id, computer: "Laptop", ask: false });
    expect(await state("ready", "failed")).toMatchObject({ state: "ready", computer: "Laptop" });
    await w.call("session.moveGo", { id, take: [] });
    expect(await state("done", "failed")).toMatchObject({ state: "done", computer: "Laptop" });
    oneKeeper(w, id, "Laptop");
  });
});

describe("a file the conversation of a moved session names", () => {
  /** Names a file on `host` as an agent's `send_file` there does, by the path as it is there; answers its entry. */
  const shows = (host: DurableSessionHost, id: string, computer: string, written: string) => {
    host.recordReplyFiles(id, [{ n: 1, written, name: written.split("/").at(-1)!, kind: "file", state: "ok" }]);
    return { seq: host.head(id) - 1, n: 1, computer };
  };
  const press = (w: W, side: "Studio" | "Laptop", id: string, name: object, action = "open", from: "app" | "phone" = "app") => (side === "Studio" ? w.press : w.there.press)("session.replyFileOpen", { id, ...name, action }, from);
  /** Moved from Studio to Laptop, with files named before and after. `also`: what is there and named before it goes. */
  async function set(also?: (o: { w: W; id: string; at(...p: string[]): string }) => void) {
    const w = world();
    const id = await session(w);
    const h = w.p.a.userHome;
    put(h, { "Downloads/left.txt": "left on Studio", "Downloads/Diary/x.txt": "x", "Downloads/tool.sh": "\x7fELF0000" });
    const at = (...p: string[]) => join(realpathSync(h), ...p);
    const before = { folder: shows(w.host, id, "Studio", at("project1", "a.txt")), chair: shows(w.host, id, "Studio", at("Downloads/chair.obj")), left: shows(w.host, id, "Studio", at("Downloads/left.txt")), hidden: shows(w.host, id, "Studio", at("Downloads/Diary/x.txt")), program: shows(w.host, id, "Studio", at("Downloads/tool.sh")), ignored: shows(w.host, id, "Studio", at("project1", ".env")) };
    also?.({ w, id, at });
    const entry = ({ seq, n }: { seq: number; n: number }) => ({ seq, n });
    w.moves.start(id, "Laptop", false);
    const ready = await settled(w, id, "ready", "failed") as Extract<MoveState, { state: "ready" }>;
    w.moves.go(id, ready.things.filter((t) => t.name === "chair.obj").map((t) => t.id));
    await settled(w, id, "done", "failed", "waiting");
    await idle(w, id, 2, w.there.host);
    await waitFor(() => w.host.length(id) === w.there.host.length(id), "Studio's copy");
    return { w, id, at, entry, before };
  }

  const why = async (...a: Parameters<typeof press>) => (await press(...a) as { why?: string }).why;

  test("what went along opens where it is now, what stayed behind opens as if it were here, and nothing is copied before", async () => {
    const { w, id, at, entry, before } = await set();
    const received = join(`${w.p.b.mossHome}-received`, id);
    // On Laptop, a file at the very path the other one has on Studio is never taken for it.
    expect(await press(w, "Laptop", id, entry(before.folder))).toEqual({ name: "a.txt", exists: true, size: 8 });
    expect(w.box.opened.at(-1)).toEqual(["Laptop", "opened", join(realpathSync(w.p.b.userHome), "MOSS/project1/a.txt")]);
    expect(await press(w, "Laptop", id, entry(before.left), "stat")).toEqual({ name: "left.txt", exists: true, size: 14, on: "Studio" });
    expect([everything(received).filter((f) => f.includes("left")), w.box.asked]).toEqual([[], ["Studio look"]]);
    await press(w, "Laptop", id, entry(before.left));
    const copy = w.box.opened.at(-1)![2];
    expect([copy.startsWith(realpathSync(received)) || copy.startsWith(received), readFileSync(copy, "utf8")]).toEqual([true, "left on Studio"]);
    // The same again: the copy that is here; changed there: a new one.
    w.box.asked.length = 0;
    await press(w, "Laptop", id, entry(before.left));
    expect([w.box.opened.at(-1)![2], w.box.asked]).toEqual([copy, ["Studio look"]]);
    writeFileSync(at("Downloads/left.txt"), "changed on Studio");
    await press(w, "Laptop", id, entry(before.left));
    expect(readFileSync(w.box.opened.at(-1)![2], "utf8")).toBe("changed on Studio");
    expect(await why(w, "Laptop", id, entry(before.left), "reveal")).toBe("left.txt is on Studio, so its folder can't be shown here. Open it to get a copy.");
    // By its path, as a tool's row has it; and only one this conversation names.
    // (Both computers of this row share a disk: what Studio was asked tells whose file it is.) The agent's own note of what stayed
    // behind names it on Laptop, and doesn't make it Laptop's.
    expect(JSON.stringify(w.there.host.history(id).filter((r) => r.type === "input" && r.input.from === "notice"))).toContain("project1/.env");
    w.box.asked.length = 0;
    expect(await press(w, "Laptop", id, { path: at("project1/.env") }, "stat")).toMatchObject({ exists: true });
    expect(w.box.asked).toEqual(["Studio look"]);
    expect(await press(w, "Laptop", id, { path: at("Downloads/other.txt") })).toBe("That file isn't named in this conversation.");
  });

  test("an old path in a reply's words opens where the thing is now, with the line it points at or its spaces as a link has them; a folder is shown, and one that stayed is said", async () => {
    const { w, id, at } = await set(({ w, id, at }) => {
      put(w.root, { "docs/plan b.md": "the plan" });
      symlinkSync(join(w.root, "docs"), join(w.p.a.userHome, "shortcut"), "junction");
      for (const written of [`${at("project1", "docs/plan b.md")}:12`, "docs/plan b.md", "~/project1/docs/plan b.md", at("project1", "docs"), at("Downloads"), at("Downloads/Diary"), at("shortcut")]) shows(w.host, id, "Studio", written);
    });
    const now = (p: string) => join(realpathSync(w.p.b.userHome), "MOSS/project1", p), plan = { name: "plan b.md", exists: true, size: 8 };
    for (const path of [`${at("project1", "docs/plan b.md")}:12`, `${at("project1", "docs/plan%20b.md")}:12`, `file://${at("project1", "docs/plan%20b.md")}:12`, "docs/plan%20b.md", `${at("project1", "docs/plan b.md")}#L12`, "~/project1/docs/plan b.md"]) {
      expect([path, await press(w, "Laptop", id, { path })]).toEqual([path, plan]);
      expect(w.box.opened.at(-1)).toEqual(["Laptop", "opened", now("docs/plan b.md")]);
    }
    await press(w, "Laptop", id, { path: at("project1", "docs") });
    expect(w.box.opened.at(-1)).toEqual(["Laptop", "shown", now("docs")]);
    const count = w.box.opened.length;
    expect(await why(w, "Laptop", id, { path: at("Downloads") })).toBe("Downloads is a folder on Studio, so it can't be opened here.");
    // One the read rules keep back is so for its folder too, on either; a link to a folder leads to it.
    expect(await why(w, "Laptop", id, { path: at("Downloads/Diary") })).toBe("That file can't be read on Studio (that file is one the person's read rules keep this session from reading).");
    expect(await why(w, "Studio", id, { path: at("Downloads/Diary") })).toContain("the person's read rules keep this session from reading");
    expect(w.box.opened.length).toBe(count);
    await press(w, "Studio", id, { path: at("shortcut") });
    expect(w.box.opened.splice(count)).toEqual([["Studio", "shown", at("project1/docs")]]);
    // Gone on both: said, not failed.
    rmSync(now("docs/plan b.md")); rmSync(at("project1", "docs/plan b.md"));
    expect(await press(w, "Laptop", id, { path: "docs/plan b.md" })).toEqual({ name: "plan b.md", exists: false });
    expect(w.box.opened.length).toBe(count);
  });

  test("Studio's read rules hold, a program isn't fetched, and Studio away is said with its name", async () => {
    const { w, id, at, entry, before } = await set();
    expect(await why(w, "Laptop", id, entry(before.hidden))).toBe("That file can't be read on Studio (that file is one the person's read rules keep this session from reading).");
    expect(await why(w, "Laptop", id, entry(before.program))).toBe("tool.sh is a program, so it isn't opened from Studio.");
    expect(w.box.opened).toEqual([]);
    // Where it lies, by its path: shown in its folder, not run.
    await press(w, "Studio", id, { path: at("Downloads/tool.sh") });
    expect(w.box.opened).toEqual([["Studio", "shown", at("Downloads/tool.sh")]]);
    w.p.net.partition(STUDIO, LAPTOP);
    await waitFor(() => !w.p.net.endpoint(LAPTOP).links().some((l) => l.up), "the link down");
    expect(await why(w, "Laptop", id, entry(before.left))).toBe("Studio can't be reached now, and left.txt is there. Try again when it is back.");
    // What went along needs nobody else.
    expect(await press(w, "Laptop", id, entry(before.folder))).toMatchObject({ exists: true });
  });

  test("from Studio, and from the phone on either: what the session made on Laptop, and what stayed on Studio", async () => {
    const { w, id, entry, before } = await set();
    put(w.p.b.userHome, { "MOSS/project1/made.txt": "made on Laptop" });
    const made = shows(w.there.host, id, "Laptop", join(realpathSync(w.p.b.userHome), "MOSS/project1/made.txt"));
    await waitFor(() => w.host.length(id) === w.there.host.head(id), "Studio's copy");
    expect(await press(w, "Studio", id, entry(made))).toEqual({ name: "made.txt", exists: true, size: 14, on: "Laptop" });
    expect([w.box.opened.at(-1)![0], readFileSync(w.box.opened.at(-1)![2], "utf8")]).toEqual(["Studio", "made on Laptop"]);
    await press(w, "Studio", id, entry(before.left));
    expect(w.box.opened.at(-1)).toEqual(["Studio", "opened", realpathSync(join(w.p.a.userHome, "Downloads/left.txt"))]);
    const phone = async (side: "Studio" | "Laptop", e: { seq: number; n: number }) => { const r = await (side === "Studio" ? w.press : w.there.press)("session.replyFile", { id, ...entry(e) }, "phone") as { dataBase64?: string; done?: boolean }; return typeof r === "string" ? r : [Buffer.from(r.dataBase64!, "base64").toString(), r.done]; };
    expect([await phone("Studio", made), await phone("Laptop", made), await phone("Laptop", before.left)]).toEqual([["made on Laptop", true], ["made on Laptop", true], ["left on Studio", true]]);
  });
});

describe("what a moved session made", () => {
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const made = (w: World, id: string, files: Record<string, string | Buffer>) => { const dir = outdirPath(w.mossHome, id); mkdirSync(dir, { recursive: true }); for (const [n, x] of Object.entries(files)) writeFileSync(join(dir, n), x); return dir; };
  /** Moved from Studio to Laptop, with a file delivered on each. */
  async function set() {
    const w = world();
    const id = await session(w);
    made(w.p.a, id, { "before.md": "# Before" });
    w.moves.start(id, "Laptop", false);
    await settled(w, id, "ready", "failed");
    w.moves.go(id, []);
    await settled(w, id, "done", "failed", "waiting");
    await idle(w, id, 2, w.there.host);
    await waitFor(() => w.host.length(id) === w.there.host.length(id), "Studio's copy");
    const dir = made(w.p.b, id, { "after.png": PNG });
    return { w, id, dir };
  }
  /** The library as it is once it is up to date. */
  const list = async (press: W["press"], q: object = {}) => {
    for (;;) { const r = await press("library.list", q) as { items: { id: string; name: string; kind: string; computer: string; off?: true }[]; asking: boolean; more: boolean; cursor?: string }; if (typeof r === "string") throw new Error(r); if (!r.asking) return r; await Bun.sleep(10); }
  };
  /** After what just happened: past the pause between two looks. */
  const fresh = async (press: W["press"], q: object = {}) => { await list(press, q); await Bun.sleep(200); await press("library.list", q); return list(press, q); };
  const away = async (w: W) => { w.p.net.partition(STUDIO, LAPTOP); await waitFor(() => !w.p.net.endpoint(LAPTOP).links().some((l) => l.up), "the link down"); };

  test("the outputs and the library show what was made before and after, from either computer, and one opens there too", async () => {
    const { w, id } = await set();
    for (const press of [w.press, w.there.press]) {
      expect((await press("session.outputs", { id }) as { items: { name: string }[] }).items.map((f) => f.name).sort()).toEqual(["after.png", "before.md"]);
      const all = await fresh(press);
      expect(all.items.map((f) => [f.name, f.kind, f.computer]).sort()).toEqual([["after.png", "picture", "Laptop"], ["before.md", "document", "Laptop"]]);
      expect((await list(press, { query: "FTER .p" })).items.map((f) => f.name)).toEqual(["after.png"]);
      expect((await list(press, { kinds: ["document"] })).items.map((f) => f.name)).toEqual(["before.md"]);
    }
    expect(w.box.asked).toEqual([]);
    const [png, md] = ["after.png", "before.md"].map((n) => `o.${id}.${n}`);
    expect(await w.press("library.preview", { id: md })).toEqual({ text: "# Before" });
    // A phone gets the same small look at a file it may open.
    expect(await w.press("library.preview", { id: md }, "phone")).toEqual({ text: "# Before" });
    expect(await w.press("library.read", { id: png })).toEqual({ name: "after.png", size: PNG.length, mediaType: "image/png", dataBase64: PNG.toString("base64") });
    expect(await w.press("library.open", { id: png, action: "open" })).toMatchObject({ name: "after.png", exists: true });
    expect(await w.press("session.outputOpen", { id, output: "after.png", action: "open" })).toEqual({ ok: true });
    expect(w.box.opened.map(([c, how, at]) => [c, how, readFileSync(at).equals(PNG)])).toEqual([["Studio", "opened", true], ["Studio", "opened", true]]);
  });

  test("Laptop away: what is only there stays listed and says so, what Studio has opens, and back again all is as before", async () => {
    const { w, id } = await set();
    await fresh(w.press);
    await away(w);
    expect((await fresh(w.press)).items.map((f) => [f.name, f.off === true, f.computer]).sort()).toEqual([["after.png", true, "Laptop"], ["before.md", false, "Studio"]]);
    expect(await w.press("session.outputs", { id })).toMatchObject({ away: "Laptop", items: [{ name: "after.png" }, { name: "before.md" }] });
    expect(await w.press("library.open", { id: `o.${id}.after.png`, action: "open" })).toEqual({ name: "after.png", why: "Laptop can't be reached now, and after.png is there. Try again when it is back." });
    expect(await w.press("library.open", { id: `o.${id}.before.md`, action: "open" })).toMatchObject({ exists: true });
  });

  test("deleted from Studio, it goes from both, after one card that says so; with Laptop away nothing is deleted", async () => {
    const { w, id, dir } = await set();
    await fresh(w.press);
    await away(w);
    expect(await w.press("session.delete", { id })).toBe("Laptop can't be reached now, and this session is there. Delete it when it is back.");
    expect([w.host.get(id) !== undefined, w.there.host.get(id) !== undefined, w.box.cards]).toEqual([true, true, []]);
    // Out of the person's devices, it isn't waited for.
    w.box.out = true;
    const gone = (what: string) => `Laptop isn't one of your environments any more, and ${what} is there.`;
    expect(await w.press("session.delete", { id })).toBe(gone("this session"));
    expect(await w.press("library.open", { id: `o.${id}.after.png`, action: "open" })).toEqual({ name: "after.png", why: gone("after.png") });
    expect(await w.press("session.interrupt", { id })).toBe(gone("this session"));
    w.box.out = false;
    w.p.net.heal(STUDIO, LAPTOP);
    await waitFor(() => w.p.net.endpoint(STUDIO).links().some((l) => l.up), "the link up");
    await w.press("session.delete", { id });
    await waitFor(() => w.host.get(id) === undefined && w.there.host.get(id) === undefined, "both gone");
    expect(w.box.cards).toEqual(["This deletes it from Laptop, where it runs, and from this environment for good. It can't be undone."]);
    await waitFor(() => !existsSync(dir), "its outputs gone");
    expect([(await list(w.press)).items, (await fresh(w.there.press)).items, readFileSync(join(w.p.a.userHome, "project1/a.txt"), "utf8").length > 0]).toEqual([[], [], true]);
  });

  test("the person's own files, made with no session: a free name in a folder made at the first save, listed on every environment, and read from there", async () => {
    const { w } = await set(), here = ownFolder(w.p.a);
    expect(await w.press("library.own", {})).toEqual({ folder: here.said });
    expect(existsSync(here.dir)).toBe(false);
    const first = await w.press("library.place", { name: "Budget 2027", extension: "xlsx" }) as { id: string; name: string; path: string };
    expect([first.name, existsSync(here.dir), first.path]).toEqual(["Budget 2027.xlsx", true, (await w.press("library.own", {}) as { root: string }).root + "/Budget 2027.xlsx"]);
    writeFileSync(join(here.dir, first.name), "mine");
    expect((await w.press("library.place", { name: "budget 2027.XLSX", extension: "xlsx" }) as { name: string }).name).toBe("budget 2027 2.xlsx");
    const ask = { query: "budget" }, [mine] = (await fresh(w.press, ask)).items;
    expect(mine).toMatchObject({ id: first.id, name: "Budget 2027.xlsx", kind: "sheet", computer: "Studio", own: { folder: here.said, path: first.path } });
    expect(Object.keys(mine!)).not.toContain("session");
    const [there] = (await fresh(w.there.press, ask)).items;
    expect([there!.id, there!.computer, (there as { own?: object }).own]).toEqual([first.id, "Studio", { folder: ownFolder(w.p.b).said }]);
    expect(await w.there.press("library.read", { id: first.id, whole: true })).toEqual({ name: "Budget 2027.xlsx", size: 4, dataBase64: Buffer.from("mine").toString("base64") });
    expect(await w.there.press("library.read", { id: "p.Studio/../moss.db", whole: true })).toBe("no such file");
    await away(w);
    expect((await fresh(w.there.press, ask)).items[0]).toMatchObject({ name: "Budget 2027.xlsx", off: true });
  });

  test("a picture larger than one answer comes in pieces, whole", async () => {
    const { w, id } = await set();
    const big = Buffer.concat([PNG, Buffer.alloc(7 * 1024 * 1024, 7)]);
    made(w.p.b, id, { "big.png": big });
    const got: Buffer[] = [];
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const r = await w.press("library.read", { id: `o.${id}.big.png`, offset }) as { dataBase64: string; next?: number };
      expect(JSON.stringify(r).length).toBeLessThan(5 * 1024 * 1024);
      got.push(Buffer.from(r.dataBase64, "base64"));
      offset = r.next;
    }
    expect([got.length, Buffer.concat(got).equals(big)]).toEqual([3, true]);
    made(w.p.b, id, { "huge.png": Buffer.alloc(13 * 1024 * 1024, 7) });
    expect(await w.press("library.read", { id: `o.${id}.huge.png` })).toEqual({ name: "huge.png", size: 13 * 1024 * 1024 });
    // For a viewer that knows the kind: the bytes of a document too, up to its own limit.
    made(w.p.b, id, { "plan.docx": Buffer.from("PK\u0003\u0004plan"), "film.docx": Buffer.alloc(65 * 1024 * 1024) });
    expect(await w.press("library.read", { id: `o.${id}.plan.docx` })).toEqual({ name: "plan.docx", size: 8 });
    expect(await w.press("library.read", { id: `o.${id}.plan.docx`, whole: true })).toEqual({ name: "plan.docx", size: 8, dataBase64: Buffer.from("PK\u0003\u0004plan").toString("base64") });
    expect(await w.press("library.read", { id: `o.${id}.film.docx`, whole: true })).toEqual({ name: "film.docx", size: 65 * 1024 * 1024, why: "film.docx is too large to show here. Open it instead." });
    // A phone reads any of them, whatever its size, in pieces its link carries, and goes on from where it stopped.
    const piece = 512 * 1024, last = 65 * 1024 * 1024 - 100;
    const at = async (offset: number) => { const r = await w.press("library.read", { id: `o.${id}.film.docx`, whole: true, offset, piece }) as { size: number; dataBase64: string; next?: number }; return [r.size, Buffer.from(r.dataBase64, "base64").length, r.next]; };
    expect([await at(0), await at(last)]).toEqual([[65 * 1024 * 1024, piece, piece], [65 * 1024 * 1024, 100, undefined]]);
  });

  test("another environment has a session deleted only where it is kept, and not where the level is read only; a path is no output's name", async () => {
    const { w, id } = await set();
    const ask = (from: World | W["there"], c: string, call: string, params: object) => (from as { place: { ask(c: string, call: string, p: object): Promise<unknown> } }).place.ask(c, call as never, params).then(() => "done", (e: Error) => e.message);
    // Laptop keeps it: Studio's copy isn't deleted from there.
    expect(await ask(w.there, "Studio", "session.delete", { id })).toBe("That session isn't kept here.");
    w.p.b.level = "read-only";
    expect(await ask(w as never, "Laptop", "session.delete", { id })).toBe("Laptop is set to read only, so nothing is made there from another environment.");
    w.p.b.level = "automatic";
    expect([w.host.get(id) !== undefined, w.there.host.get(id) !== undefined]).toEqual([true, true]);
    expect(await ask(w as never, "Laptop", "session.delete", { id: "never_there" })).toBe("done");
    for (const output of ["../before.md", ".hidden", "a/b"]) expect(await w.press("library.open", { id: `o.${id}.${output}`, action: "open" }).then((r) => (r as { exists?: boolean }).exists === true)).toBe(false);
    // Only of sessions it keeps does an environment tell the outputs.
    expect(await w.there.place.ask("Studio", "session.made", { sessions: [id] })).toEqual({ made: {} });
  });

  test("the link breaks after the person's yes: nothing is deleted on either, a card says why, and a yes there deletes it", async () => {
    const { w, id } = await set();
    w.box.lostDelete = true;
    await w.press("session.delete", { id });
    await waitFor(() => w.box.cards.length === 2, "asked again");
    expect(w.box.cards[1]).toBe("Laptop couldn't be reached. Nothing was deleted on this environment. Deleting it removes it from Laptop, where it runs, and from here for good.");
    expect([w.host.get(id) !== undefined, w.there.host.get(id) !== undefined]).toEqual([true, true]);
    w.box.lostDelete = false;
    w.p.b.level = "read-only";
    w.box.answer!(true);
    await waitFor(() => w.box.cards.length === 3, "asked once more");
    expect(w.box.cards[2]).toContain("Laptop is set to read only, so nothing is changed there from another environment. Nothing was deleted on this environment.");
    w.p.b.level = "automatic";
    w.box.answer!(true);
    await waitFor(() => w.host.get(id) === undefined && w.there.host.get(id) === undefined, "both gone");
  });

  test("deleted on Laptop first, Studio's copy can be deleted too", async () => {
    const { w, id } = await set();
    await w.there.press("session.delete", { id });
    await waitFor(() => w.there.host.get(id) === undefined, "gone on Laptop");
    expect(w.host.get(id)).toBeDefined();
    await w.press("session.delete", { id });
    await waitFor(() => w.host.get(id) === undefined, "gone on Studio");
  });
});

describe("the link breaks as the session is handed over", () => {
  /** Everything is on Laptop, and Studio doesn't hear whether Laptop took the session. */
  async function cut(took: boolean) {
    const w = world({ a: [[{ say: "Done." }], [{ say: "Here." }], [{ say: "Still here." }]], b: [[{ say: "All here." }], [{ say: "Went on." }]] });
    const id = await session(w);
    w.moves.start(id, "Laptop", false);
    await settled(w, id, "ready", "failed");
    if (took) w.box.lost = (c) => c === "move.take";
    else w.box.broken = (c) => { if (c === "move.take") { w.p.net.partition(STUDIO, LAPTOP); throw new ContractError("computer_offline", "Laptop can't be reached now."); } };
    w.moves.go(id, []);
    expect(await settled(w, id, "waiting", "done", "failed")).toEqual({ state: "waiting", computer: "Laptop" });
    // Nothing happens to it here meanwhile, and that is said.
    await expect(say(w, id, "Hello?")).rejects.toThrow("This session is being moved to Laptop. It goes on when Laptop has answered; you can make a copy here instead.");
    return { w, id };
  }
  const heal = async (w: W) => { w.box.lost = undefined; w.box.broken = undefined; w.p.net.heal(STUDIO, LAPTOP); await w.p.net.endpoint(STUDIO).connect(LAPTOP); };

  test("Laptop had taken it and went on: Studio learns it, and has what was done there", async () => {
    const { w, id } = await cut(true);
    await idle(w, id, 2, w.there.host);
    await say(w, id, "Go on.", w.there.host);
    await idle(w, id, 3, w.there.host);
    await heal(w);
    expect(await settled(w, id, "done", "failed")).toEqual({ state: "done", computer: "Laptop", root: "home/Laptop/MOSS/project1" });
    await waitFor(() => w.host.length(id) === w.there.host.length(id), "Studio's copy");
    oneKeeper(w, id, "Laptop");
  });

  test("Laptop never took it: it goes on on Studio, and nothing is left there", async () => {
    const { w, id } = await cut(false);
    await heal(w);
    expect(await settled(w, id, "done", "failed")).toMatchObject({ state: "failed", why: "Laptop doesn't have it. The session wasn't moved; it is still on Studio." });
    await say(w, id, "Still there?");
    await idle(w, id, 2);
    oneKeeper(w, id, "Studio");
    await waitFor(() => everything(join(w.p.b.userHome, "MOSS")).length === 0 && everything(join(w.p.b.mossHome, "run", "moves")).length === 0, "nothing left there");
  });

  test("Studio starts again meanwhile: the session still waits, and is asked about", async () => {
    const { w, id } = await cut(true);
    const again = new DurableSessionHost({ home: w.p.a.mossHome, clock: w.p.a.clock, computer: "Studio" });
    expect([again.handing(id)?.to, again.canResume(id)]).toEqual(["Laptop", false]);
  });

  for (const took of [true, false]) test(`the person doesn't wait and makes a copy; Laptop ${took ? "had taken it: both go on, each a session of its own" : "never took it: the copy is the one that goes on"}`, async () => {
    const { w, id } = await cut(took);
    const as = await w.moves.copy(id);
    expect([await w.moves.copy(id), w.moves.status(id)]).toEqual([as, { state: "waiting", computer: "Laptop", copy: as }]);
    await expect(say(w, id, "Hello?")).rejects.toThrow("This session was moved to Laptop. Its copy here goes on.");
    await say(w, as, "Go on here.");
    await idle(w, as, 2);
    expect(w.host.get(as)).toMatchObject({ title: expect.stringContaining("(copy on Studio)"), computer: "Studio", root: "home/Studio/project1" });
    // Its agent has a saved session of its own, and all of the conversation is there under the new id.
    const was = took ? readAgentRecord(w.p.b.mossHome, id)! : readAgentRecord(w.p.a.mossHome, id)!;
    expect(readAgentRecord(w.p.a.mossHome, as)!.agentSessionId).not.toBe(was.agentSessionId);
    expect(w.host.history(as).every((r) => r.sessionId === as)).toBe(true);
    await heal(w);
    await waitFor(() => w.host.handing(id) === undefined, "Laptop's answer");
    if (took) { oneKeeper(w, id, "Laptop"); await idle(w, id, 2, w.there.host); }
    else { expect([w.host.keptHere(id), w.host.get(id)!.archived, w.there.host.get(id)?.listed]).toEqual([true, true, true]); }
    expect([w.host.keptHere(as), w.there.host.get(as)?.listed]).toEqual([true, true]);
  });
});

describe("a move that fails", () => {
  const steps: [string, Break, string][] = [
    ["the other side goes away while it is copied", (c, to) => { if (c === "move.write") throw gone(to); }, "Laptop can't be reached now."],
    ["it can't be put in place there", (c) => { if (c === "move.place") throw refused("There isn't room on Laptop for it."); }, "There isn't room on Laptop for it."],
    ["it can't be handed over there", (c) => { if (c === "move.take") throw refused("It couldn't be opened on Laptop."); }, "It couldn't be opened on Laptop."],
  ];
  const gone = (to: string) => new ContractError("computer_offline", `${to} can't be reached now.`);
  const refused = (why: string) => new ContractError("refused", why);
  /** Still where it was, with its folder as it was, answering; nothing of it on the other side. */
  async function asBefore(w: W, id: string, files: string[], why: string) {
    expect(await settled(w, id, "failed", "done")).toEqual({ state: "failed", computer: "Laptop", why: `${why} The session wasn't moved; it is still on Studio.` });
    expect([w.host.get(id)!.computer, w.host.get(id)!.root, readAgentRecord(w.p.a.mossHome, id)!.computer]).toEqual(["Studio", "home/Studio/project1", "Studio"]);
    expect(everything(w.root)).toEqual(files);
    await waitFor(() => everything(join(w.p.b.userHome, "MOSS")).length === 0 && everything(join(w.p.b.mossHome, "run", "moves")).length === 0, "nothing left there");
    const m = w.memory.get(w.p.b)!;
    expect([everything(m.projects), everything(m.temp)]).toEqual([[], []]);
    const turns = w.host.history(id).filter((r) => r.type === "turn_ended").length;
    await say(w, id, "Still there?");
    await idle(w, id, turns + 1);
    expect(w.p.b.report("prompt")).toEqual([]);
  }
  async function ready(w: W): Promise<string> {
    const id = await session(w);
    w.moves.start(id, "Laptop", false);
    expect((await settled(w, id, "ready", "failed")).state).toBe("ready");
    return id;
  }

  for (const [what, broken, why] of steps) test(`${what}: the session works on where it was`, async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: "Yes." }]] });
    const id = await ready(w);
    const files = everything(w.root);
    w.box.broken = broken;
    w.moves.go(id, []);
    await asBefore(w, id, files, why);
  });

  test("the folder changed, or the session worked, while it was copied: not moved, saying so", async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: "Yes." }]] });
    const id = await ready(w);
    w.box.broken = (c) => { if (c === "move.place") put(w.root, { "late.txt": "late" }); };
    w.moves.go(id, []);
    await asBefore(w, id, [...everything(w.root), "late.txt"].sort(), "Files in its folder changed while they were copied.");
    w.box.broken = undefined;
    w.moves.start(id, "Laptop", false);
    await settled(w, id, "ready");
    w.box.broken = (c) => { if (c === "move.place") void say(w, id, "One more thing"); };
    w.moves.go(id, []);
    expect(await settled(w, id, "failed", "done")).toMatchObject({ state: "failed", why: expect.stringContaining("It went on working while it was copied.") });
  });

  test("the other side refuses to open it: it is opened where it was, and the copy goes", async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: "Yes." }]] });
    const id = await ready(w);
    const files = everything(w.root);
    w.p.b.manager.takeRecord = async () => { throw refused("Its agent isn't on Laptop."); };
    w.moves.go(id, []);
    await asBefore(w, id, files, "Its agent isn't on Laptop.");
  });

  test("the engine stops between the two records of a switch: the session opens where its view says", async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: "Yes." }]] });
    const id = await session(w);
    const was = readAgentRecord(w.p.a.mossHome, id)!;
    await w.host.stop(id, "stopped");
    const after = { ...was, computer: "Laptop", root: "home/Laptop/MOSS/project1" };
    const { writeAgentRecord } = await import("../records");
    markMoving(w.p.a.mossHome, was, after);
    writeAgentRecord(w.p.a.mossHome, after);
    await say(w, id, "Still there?");
    await idle(w, id, 2);
    expect(readAgentRecord(w.p.a.mossHome, id)!.computer).toBe("Studio");
  });

  test("stopped by the person, nothing is left and it works on; a working session, one with a command running and another kind of agent aren't moved", async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: "Yes." }]] });
    const id = await ready(w);
    w.box.broken = (c) => { if (c === "move.write") w.moves.stop(id); };
    w.moves.go(id, []);
    expect(await settled(w, id, "stopped", "done")).toEqual({ state: "stopped", computer: "Laptop" });
    await waitFor(() => everything(join(w.p.b.userHome, "MOSS")).length === 0, "nothing left there");
    expect(() => w.moves.start(id, "Studio", false)).toThrow("This session is on Studio already.");
    w.host.taskStarted(id, "t1", { kind: "command", title: "Server" });
    expect(() => w.moves.start(id, "Laptop", false)).toThrow("Something still runs in this session.");
    const other = new SessionMoves({ host: w.host, self: () => "Studio", record: w.p.a.manager, fork: async (s) => s, ask: async () => { throw new Error("not asked"); }, switchTo: async () => {}, agent: () => ({ movable: false, name: "Codex" }) });
    expect(() => other.start(id, "Laptop", true)).toThrow("Sessions of Codex can't be moved yet: MOSS doesn't know how it keeps its conversations.");
  });
});

describe("a session of an agent that keeps its conversations itself", () => {
  const rel = (sid: string) => `.codex/sessions/2026/12/24/rollout-2026-12-24T10-00-00-${sid}.jsonl`;
  const sidOf = (home: World, id: string) => readAgentRecord(home.mossHome, id)!.agentSessionId!;
  const line = (sid: string, more = "") => `${JSON.stringify({ type: "session_meta", payload: { id: sid } })}\n${more}`;
  async function begun(w: W, more = ""): Promise<{ id: string; sid: string }> {
    const { sessionId: id } = await w.p.a.manager.start({ caller: { kind: "user", device: STUDIO, clientMessageId: "c1" }, backend: "fake", computer: "Studio", root: "home/Studio/project1", prompt: "Go" });
    await idle(w, id, 1);
    (w.box.others ??= new Set()).add(id);
    const sid = sidOf(w.p.a, id);
    put(w.p.a.userHome, { [rel(sid)]: line(sid, more), ".codex/auth.json": "sign-in", ".codex/config.toml": "mine" });
    return { id, sid };
  }
  const go = async (w: W, id: string, moves = w.moves) => { moves.go(id, []); return settled(w, id, moves, "done", "failed", "waiting"); };

  test("missing or older OpenCode is refused before asking the source agent or copying the folder", async () => {
    const w = world();
    const { id } = await begun(w);
    const decl = readQuirksFile(join(import.meta.dir, "../../../../../plugins/moss/plugins/agent-opencode"), "quirks.json").savedSessions!;
    const calls: string[] = [];
    for (const name of ["Studio", "Laptop"]) w.commandSessions.set(name, new SavedSessions({
      name: "OpenCode", decl, env: () => ({}), command: async args => {
        calls.push(name);
        return args.includes("--help") ? "session import --standalone" : undefined;
      },
    }));
    for (const missing of [true, false]) {
      w.box.noAgent = missing ? ["Laptop"] : [];
      w.moves.start(id, "Laptop", true);
      expect(await settled(w, id, "failed", "ready")).toMatchObject({
        state: "failed", why: expect.stringContaining(missing ? "OpenCode isn't on Laptop" : "Update OpenCode on Laptop"),
      });
      expect(calls.includes("Studio")).toBe(false);
      expect(everything(join(w.p.b.userHome, "MOSS"))).toEqual([]);
      expect(w.host.history(id).filter(r => r.type === "turn_ended")).toHaveLength(1);
      oneKeeper(w, id, "Studio");
    }
  });

  for (const failure of ["none", "import", "directory", "load", "working", "edited"]) test(`OpenCode moves only after opening the imported conversation in its new folder (${failure})`, async () => {
    const w = world();
    const { id, sid } = await begun(w);
    const decl = readQuirksFile(join(import.meta.dir, "../../../../../plugins/moss/plugins/agent-opencode"), "quirks.json").savedSessions!;
    const data = JSON.stringify({ info: { id: sid, location: { directory: w.root } }, messages: [{ id: "msg_1", type: "user", text: "Hello" }] });
    if (failure === "load") {
      const file = w.p.b.agent.config;
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), cantReopen: true }));
    }
    const calls: string[][] = [];
    let imported: string | undefined;
    for (const name of ["Studio", "Laptop"]) w.commandSessions.set(name, new SavedSessions({
      name: "OpenCode", decl, env: () => ({}), command: async (args) => {
        calls.push([name, ...args]);
        if (args.includes("--help")) return `session ${args[1]} --directory --standalone`;
        if (args[1] === "export") return name === "Studio" ? data : imported;
        if (failure === "import") return undefined;
        const copy = JSON.parse(readFileSync(args[2]!, "utf8"));
        if (failure === "working") await say(w, id, "One more thing");
        if (failure === "edited") put(w.root, { "a.txt": "newer" });
        if (failure !== "directory") copy.info.location.directory = args[4];
        imported = JSON.stringify(copy);
        return `Imported session: ${sid}`;
      },
    }));
    w.moves.start(id, "Laptop", false);
    expect((await settled(w, id, "ready", "failed")).state).toBe("ready");
    const result = await go(w, id);
    const target = join(w.p.b.userHome, "MOSS", "project1");
    expect(calls.find(a => a[0] === "Studio")).toEqual(["Studio", "session", "export", sid, "--standalone"]);
    expect(calls.find((a) => a[2] === "import" && !a.includes("--help"))).toEqual(["Laptop", "session", "import", expect.any(String), "--directory", target, "--standalone"]);
    if (failure !== "none") {
      const why = failure === "load" ? "couldn't open" : failure === "working" ? "went on working" : failure === "edited" ? "folder changed" : "couldn't import";
      expect(result).toMatchObject({ state: "failed", why: expect.stringContaining(why) });
      expect(everything(join(w.p.b.userHome, "MOSS"))).toEqual([]);
      oneKeeper(w, id, "Studio");
      expect(w.p.a.report("session")).toHaveLength(1);
      if (failure !== "working") await say(w, id, "Still here");
      await idle(w, id, 2);
    } else {
      expect(result.state).toBe("done");
      expect(JSON.parse(imported!).messages).toEqual(JSON.parse(data).messages);
      await idle(w, id, 2, w.there.host);
      expect(w.p.b.report("session")[0]).toMatchObject({ sessionId: sid, how: "load", cwd: target, servers: [] });
      expect(w.p.b.report("session")[1]).toMatchObject({ sessionId: sid, cwd: target });
      expect(readFileSync(join(target, "a.txt"), "utf8")).toBe("changed\n");
      oneKeeper(w, id, "Laptop");
    }
  });

  test("its agent is asked, its conversation goes where that agent keeps them there, and it goes on on it; here it stays too", async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: ANSWER }]] });
    const { id, sid } = await begun(w);
    w.moves.start(id, "Laptop", true);
    const ready = await settled(w, id, "ready", "failed");
    expect(ready).toMatchObject({ state: "ready", agent: "answered", note: "The legs are done." });
    expect("left" in ready).toBe(false);
    expect(await go(w, id)).toEqual({ state: "done", computer: "Laptop", root: "home/Laptop/MOSS/project1" });
    expect(everything(join(w.p.b.userHome, ".codex")).map((f) => `.codex/${f}`)).toEqual([rel(sid)]);
    expect(readFileSync(join(w.p.b.userHome, rel(sid)), "utf8")).toBe(line(sid));
    expect(readFileSync(join(w.p.a.userHome, rel(sid)), "utf8")).toBe(line(sid));
    expect(everything(w.memory.get(w.p.b)!.projects)).toEqual([]);
    await idle(w, id, 3, w.there.host);
    expect(w.p.b.report("session")[0]).toMatchObject({ sessionId: sid, cwd: join(w.p.b.userHome, "MOSS", "project1") });
    expect([readFileSync(join(w.p.b.userHome, "MOSS/project1/a.txt"), "utf8"), String(w.p.b.report("prompt")[0]!["text"]).includes("The legs are done.")]).toEqual(["changed\n", true]);
    oneKeeper(w, id, "Laptop");
  });

  test("an agent that isn't there, isn't signed in there, or a MOSS too old for it is said before its agent is asked; nothing moves", async () => {
    const w = world();
    const { id } = await begun(w);
    const why = async () => { w.moves.start(id, "Laptop", true); const s = await settled(w, id, "failed", "ready"); return s.state === "failed" ? s.why : s.state; };
    w.box.noAgent = ["Laptop"];
    expect(await why()).toBe("fake isn't on Laptop. Set it up there first. The session wasn't moved; it is still on Studio.");
    w.box.noAgent = [];
    w.box.signedOut = ["Laptop"];
    expect(await why()).toContain("fake isn't signed in on Laptop. Sign in there first.");
    w.box.noChats = true;
    expect(await why()).toContain("MOSS on Laptop is too old to take a session of fake.");
    expect(w.host.history(id).filter((r) => r.type === "turn_ended").length).toBe(1);
    expect([everything(join(w.p.b.userHome, "MOSS")), everything(join(w.p.b.userHome, ".codex"))]).toEqual([[], []]);
    // One that says so here as well and works all the same has a key of the person's own: its word there is no reason either.
    w.box.noChats = false;
    w.box.signedOut = ["Laptop", "Studio"];
    w.moves.start(id, "Laptop", false);
    expect((await settled(w, id, "ready", "failed")).state).toBe("ready");
  });

  test("a session whose agent is held to some tools stays: another environment doesn't keep to the list yet", async () => {
    const w = world();
    const { id } = await begun(w);
    writeAgentRecord(w.p.a.mossHome, { ...readAgentRecord(w.p.a.mossHome, id)!, held: { only: ["Read"] } });
    expect(() => w.moves.start(id, "Laptop", true)).toThrow("is held to some tools");
    oneKeeper(w, id, "Studio");
  });

  test("one that is open outside MOSS isn't moved, whenever that shows, and nothing is left there", async () => {
    const w = world();
    const { id, sid } = await begun(w);
    const more = () => put(w.p.a.userHome, { [rel(sid)]: `${readFileSync(join(w.p.a.userHome, rel(sid)), "utf8")}more\n` });
    const open = "outside MOSS just now, so it seems to be open there too. Close it there, then move it. The session wasn't moved; it is still on Studio.";
    w.moves.start(id, "Laptop", false);
    await settled(w, id, "ready", "failed");
    more();
    expect(await go(w, id)).toMatchObject({ state: "failed", why: expect.stringContaining(open) });
    w.moves.start(id, "Laptop", false);
    await settled(w, id, "ready", "failed");
    w.box.broken = (call) => { if (call === "move.place") { w.box.broken = undefined; more(); } };
    expect(await go(w, id)).toMatchObject({ state: "failed", why: expect.stringContaining(open) });
    expect([everything(join(w.p.b.userHome, "MOSS")), everything(join(w.p.b.userHome, ".codex"))]).toEqual([[], []]);
    oneKeeper(w, id, "Studio");
    // What the person says to it in MOSS meanwhile is no such thing.
    w.moves.start(id, "Laptop", false);
    await settled(w, id, "ready", "failed");
    await say(w, id, "One more.");
    await idle(w, id, 2);
    more();
    expect((await go(w, id)).state).toBe("done");
  });

  test("pictures the agent keeps apart are said before the press", async () => {
    const w = world();
    const { id } = await begun(w, `${JSON.stringify({ type: "response_item", payload: {}, images: [{ digest: "ab" }] })}\n`);
    w.moves.start(id, "Laptop", false);
    expect(await settled(w, id, "ready", "failed")).toMatchObject({ state: "ready", left: ["fake keeps the pictures of this conversation apart from it, so its agent won't see the earlier ones on Laptop."] });
  });

  test("moved back, it goes on on what came, and the older copy is kept beside it", async () => {
    const w = world();
    const { id, sid } = await begun(w);
    w.moves.start(id, "Laptop", false);
    await settled(w, id, "ready", "failed");
    expect((await go(w, id)).state).toBe("done");
    await idle(w, id, 2, w.there.host);
    put(w.p.b.userHome, { [rel(sid)]: line(sid, "said there\n") });
    w.there.moves.start(id, "Studio", false);
    await settled(w, id, w.there.moves, "ready", "failed");
    expect((await go(w, id, w.there.moves)).state).toBe("done");
    const here = everything(join(w.p.a.userHome, ".codex/sessions")).map((f) => f.split("/").at(-1)!);
    expect(here.map((f) => f.replace(/\d+$/, "#"))).toEqual([`rollout-2026-12-24T10-00-00-${sid}.jsonl`, `rollout-2026-12-24T10-00-00-${sid}.jsonl.superseded-#`]);
    expect(here.map((f) => readFileSync(join(w.p.a.userHome, ".codex/sessions/2026/12/24", f), "utf8"))).toEqual([line(sid, "said there\n"), line(sid)]);
    expect(readFileSync(join(w.p.b.userHome, rel(sid)), "utf8")).toBe(line(sid, "said there\n"));
    oneKeeper(w, id, "Studio");
  });

  test("a conversation that isn't in the agent's own folder any more isn't moved, and that is said before its agent is asked", async () => {
    const w = world();
    const { id, sid } = await begun(w);
    rmSync(join(w.p.a.userHome, rel(sid)));
    w.moves.start(id, "Laptop", true);
    expect(await settled(w, id, "failed", "ready")).toMatchObject({ state: "failed", why: expect.stringContaining("fake's record of this session isn't on Studio any more.") });
    expect(w.host.history(id).filter((r) => r.type === "turn_ended").length).toBe(1);
  });

  test("the other one can't be heard: a copy to go on with begins as the agent's own copy of the conversation", async () => {
    const w = world({}, { quirks: { ...WELL_BEHAVED_QUIRKS, sessions: { ...WELL_BEHAVED_QUIRKS.sessions, fork: { point: "air" } } } });
    const { id, sid } = await begun(w);
    w.moves.start(id, "Laptop", false);
    await settled(w, id, "ready", "failed");
    w.box.lost = (call) => call === "move.take";
    expect((await go(w, id)).state).toBe("waiting");
    const as = await w.moves.copy(id);
    const its = readAgentRecord(w.p.a.mossHome, as)!;
    expect([its.fork, its.agentSessionId]).toEqual([{ from: sid }, undefined]);
  });
});

describe("every coding session on every environment", () => {
  const unplug = (w: W) => { w.p.net.partition(STUDIO, LAPTOP); return waitFor(() => !w.p.net.endpoint(STUDIO).links().some((l) => l.up), "the link down"); };

  test("its folder there: what changed, its branches and a switch, from here by the one way; read only there, nothing is switched; an older MOSS is asked the old way", async () => {
    const w = world({ b: [[{ say: "Begun." }]] });
    const dir = w.p.b.project;
    git(dir, "init", "-q", "-b", "main"); put(dir, { "a.txt": "one\n" }); git(dir, "add", "."); git(dir, "commit", "-q", "-m", "first"); git(dir, "branch", "fix"); put(dir, { "a.txt": "two\n" });
    await link(w);
    const id = await laptops(w);
    await waitFor(() => w.host.get(id)?.listed === true && w.host.get(id)?.status === "idle", "listed");
    const files = async () => ((await w.press("session.diff", { id })) as { files: { path: string }[] }).files.map((f) => f.path);
    expect(await files()).toEqual(["a.txt"]);
    expect(await w.press("session.branches", { id })).toMatchObject({ current: "main", branches: [{ name: "fix" }, { name: "main" }] });
    expect(await w.press("session.tasks", { id })).toEqual({ tasks: [], running: 0, finished: 0 });
    expect(await w.press("session.switchBranch", { id, branch: "fix" })).toEqual({ branch: "fix" });
    expect(git(dir, "branch", "--show-current").trim()).toBe("fix");
    // A phone's read is held there to what a phone may read, which this environment has no tree for.
    expect(await w.press("session.diff", { id }, "phone")).toBe("This environment has no folder tree");
    w.p.b.level = "read-only";
    expect(await w.press("session.switchBranch", { id, branch: "main" })).toBe("Laptop is set to read only, so nothing is changed there from another environment.");
    expect(w.box.older).toEqual([]);
    w.box.broken = (c) => { if (c === "session.act") throw new OlderPlace("refused", "Laptop's MOSS is older"); };
    expect(await files()).toEqual(["a.txt"]);
    expect(w.box.older).toEqual(["session.diff"]);
    w.box.broken = undefined;
    await unplug(w);
    expect((await w.press("session.diff", { id })) as object).toMatchObject({ files: [], notice: "Laptop can't be reached now, so its changes can't be shown." });
    expect(await w.press("session.switchBranch", { id, branch: "main" })).toBe("Laptop can't be reached now, and this session is there. Try again when it is back.");
  });

  for (const from of ["app", "phone"] as const) test(`one ended from the other one's ${from} ends where it is, and both say so`, async () => {
    const w = world({ b: [[{ say: "Begun." }]] });
    await link(w);
    const id = await laptops(w);
    await waitFor(() => w.host.get(id)?.listed === true && w.host.get(id)?.status === "idle", "listed");
    expect(await w.press("session.stop", { id }, from)).toEqual({ ok: true });
    await waitFor(() => w.host.get(id)?.status === "stopped" && w.there.host.get(id)?.status === "stopped", "both say it ended");
  });

  test("words said in a session that is only listed here are found by asking where it is; that one away, the answer names it", async () => {
    const w = world({ b: [[{ say: "The lantern hangs by the door." }]] });
    await link(w);
    const id = await laptops(w);
    await waitFor(() => w.host.get(id)?.listed === true && w.host.get(id)?.status === "idle", "listed");
    const find = async (): Promise<{ hits: { session: string; text: string }[]; reading: boolean; away?: string[] }> => { for (;;) { const r = await w.press("session.search", { query: "lantern" }) as Awaited<ReturnType<typeof find>>; if (!r.reading) return r; await Bun.sleep(20); } };
    const found = await find();
    expect([found.hits.map((h) => h.session), found.away]).toEqual([[id], undefined]);
    expect(found.hits[0]!.text).toContain("lantern hangs");
    await unplug(w);
    expect(await find()).toMatchObject({ hits: [], away: ["Laptop"] });
  });

  const link = (w: W) => w.p.net.endpoint(LAPTOP).connect(STUDIO);
  const back = async (w: W) => { w.p.net.heal(STUDIO, LAPTOP); await link(w); };
  const words = (events: unknown): string => JSON.stringify(events);
  const laptops = async (w: W, prompt = "Go") => {
    const { sessionId } = await w.p.b.manager.start({ caller: { kind: "user", device: LAPTOP, clientMessageId: "c1" }, backend: "fake", computer: "Laptop", root: "home/Laptop/project1", prompt });
    await idle(w, sessionId, 1, w.there.host);
    return sessionId;
  };

  test("one started on either is listed on the other under it, with its name, folder, state and settings, and without its conversation", async () => {
    const w = world();
    await link(w);
    const id = await laptops(w);
    await waitFor(() => w.host.get(id)?.status === "idle", "Studio lists it");
    const there = w.there.host.get(id)!, here = w.host.get(id)!;
    expect(here).toMatchObject({ kind: "coding", computer: "Laptop", root: there.root, backend: "fake", status: "idle", listed: true });
    expect(there.listed).toBeUndefined();
    expect([w.host.keptHere(id), w.there.host.keptHere(id), w.host.length(id)]).toEqual([false, true, 0]);
    // Named here: it is named there, and the other way round.
    await w.press("session.organize", { id, edit: { title: "The chair" } });
    await waitFor(() => w.there.host.get(id)?.title === "The chair", "named there too");
  });

  test("a bot's agent is listed on the other too, under where it runs and as its bot's, and read there once it is opened", async () => {
    const w = world({ a: [[{ say: "Looked." }]] });
    await link(w);
    const { sessionId: id } = await w.p.a.delegate();
    await waitFor(() => w.there.host.get(id)?.status === "idle", "Laptop lists it");
    expect(w.there.host.get(id)).toMatchObject({ kind: "agent", bot: "alpha", parent: "s_alpha", computer: "Studio", title: "Fix the tests", listed: true });
    expect(words(await w.there.press("session.history", { id, limit: 50 }))).toContain("Looked.");
  });

  test("opened, its conversation comes, and what is said there follows; one never opened is sent nothing", async () => {
    const w = world({ b: [[{ say: "Begun." }], [{ say: "And on." }]] });
    await link(w);
    const id = await laptops(w), other = await laptops(w, "Another");
    await waitFor(() => w.host.get(id)?.listed === true && w.host.get(other)?.listed === true, "both listed");
    const page = await w.press("session.history", { id, limit: 50 });
    expect(words(page)).toContain("Begun.");
    expect(w.host.get(id)?.listed).toBeUndefined();
    expect(w.host.length(id)).toBe(w.there.host.length(id));
    await w.press("session.send", { id, message: { text: "Go on", clientMessageId: crypto.randomUUID() } });
    await idle(w, id, 2, w.there.host);
    await waitFor(() => w.host.length(id) === w.there.host.length(id), "it follows");
    expect(w.host.length(other)).toBe(0);
  });

  test("one from before is listed when the link comes up, an archived one as archived; one deleted there goes", async () => {
    const w = world();
    w.p.net.partition(STUDIO, LAPTOP);
    const id = await laptops(w), old = await laptops(w, "Old");
    await w.there.press("session.organize", { id: old, edit: { archived: true } });
    expect(w.host.get(id)).toBeUndefined();
    await back(w);
    await waitFor(() => w.host.get(id) !== undefined && w.host.get(old)?.archived === true, "both listed");
    w.p.net.partition(STUDIO, LAPTOP);
    await w.there.host.stop(old);
    w.there.host.forget(old);
    await back(w);
    await waitFor(() => w.host.get(old) === undefined, "the deleted one gone");
    expect(w.host.get(id)?.listed).toBe(true);
  });

  test("what the message box offers and the connectors are those of where it runs, for the other one's app and phone too", async () => {
    const w = world({ b: [[{ say: "Begun." }]] });
    await link(w);
    const id = await laptops(w);
    await waitFor(() => w.host.get(id)?.listed === true && w.host.get(id)?.status === "idle", "listed");
    for (const press of [w.there.press, w.press]) for (const from of ["app", "phone"] as const) {
      expect(((await press("session.composerOffers", { id }, from)) as { models: { id: string }[] }).models.map((m) => m.id)).toEqual(["Laptop/model"]);
      expect(await press("session.connectors", { id }, from)).toEqual({ total: 2, needSignIn: 0 });
    }
  });

  for (const from of ["app", "phone"] as const) {
    test(`one that is only listed takes every act from the other one's ${from}: it is done where it runs, and both show it`, async () => {
      const w = world({ b: [[{ say: "Begun." }]] }, { extraOption: { id: "work-mode", name: "Mode", values: ["agent", "plan"] } });
      await link(w);
      const id = await laptops(w);
      await waitFor(() => w.host.get(id)?.listed === true && w.host.get(id)?.status === "idle", "listed");
      for (const [method, params, answer] of ACTS(id)) expect([method, await w.press(method, params, from)]).toEqual([method, takes(from, method) ? answer : "This is done on an environment."]);
      const shown = (h: DurableSessionHost) => { const v = h.get(id)!; return [v.computer, v.title, v.pinned, v.model, v.level, v.awake]; };
      const now = ["Laptop", "The chair", true, "fake-model-b", "read-only", true];
      await waitFor(() => Bun.deepEquals([shown(w.host), shown(w.there.host)], [now, now]), "both show it").catch(() => { throw new Error(JSON.stringify([shown(w.host), shown(w.there.host)])); });
      expect(w.there.host.handedMeta(id).pluginsOff).toEqual(["acme/tools"]);
    });

    test(`its question is answered from the other one's ${from}, and a message from there is answered where it runs`, async () => {
      const w = world({ b: [[{ say: "Begun." }], [{ say: "Working." }, { wait: true }]] });
      await link(w);
      const id = await laptops(w);
      await waitFor(() => w.host.get(id)?.listed === true, "listed");
      expect(await w.press("session.send", { id, message: { text: "Ask me.", clientMessageId: "m1" } }, from)).toMatchObject({ seq: expect.any(Number) });
      await waitFor(() => w.there.host.get(id)?.status === "prompting", "it works");
      const asked = w.there.questions.canUseTool(id, (async () => ({ behavior: "deny", message: "not asked" })) as never)("AskUserQuestion", { questions: [{ question: "Oak or ash?", header: "Wood", options: [{ label: "Oak", description: "" }, { label: "Ash", description: "" }], multiSelect: false }] }, { signal: new AbortController().signal, toolUseID: "q1" } as never);
      await waitFor(() => (w.host.get(id)?.needsYou?.questions ?? 0) === 1, "Studio shows that it asks");
      expect(((await w.press("session.openQuestions", { id }, from)) as { open: unknown[] }).open.length).toBe(1);
      expect(await w.press("session.answer", { id, callId: "q1", answers: { "Oak or ash?": "Ash" } }, from)).toEqual({ ok: true });
      expect(await asked).toMatchObject({ behavior: "allow", updatedInput: { answers: { "Oak or ash?": "Ash" } } });
    });
  }

  test("raising it to Fully automatic from the other one needs the person's own confirmation there too", async () => {
    const w = world({ b: [[{ say: "Begun." }]] });
    await link(w);
    const id = await laptops(w);
    await waitFor(() => w.host.get(id)?.listed === true, "listed");
    expect(await w.press("session.setLevel", { id, level: "read-only" })).toMatchObject({ ok: true });
    for (const from of ["app", "phone"] as const) {
      expect([from, await w.press("session.setLevel", { id, level: "automatic" }, from)]).toEqual([from, "fully automatic needs your confirmation first"]);
      expect(w.there.host.get(id)?.level).toBe("read-only");
    }
    expect(await w.press("session.setLevel", { id, level: "automatic", confirmed: true }, "app")).toMatchObject({ ok: true });
    await waitFor(() => w.there.host.get(id)?.level === "automatic" && w.host.get(id)?.level === "automatic", "both show it");
  });

  test("an agent reads one whose environment is away: what was opened as the copy of then, what never was as not to be read; back, both are read", async () => {
    const w = world({ b: [[{ say: "Begun." }]] });
    await link(w);
    const id = await laptops(w), shut = await laptops(w, "Never opened");
    await waitFor(() => w.host.get(id) !== undefined && w.host.get(shut) !== undefined, "both listed");
    const read = (session: string) => sessionsCall({ do: "read", session }, { self: "s_studios", readOnly: false, copy: (x) => w.kept.copy(x), ask: async (call, params) => { const r = await w.press(call, params); if (typeof r === "string") throw new Error(r); return r; } });
    const linked = await read(id);
    expect([linked.isError, linked.text.includes("Begun."), linked.text.includes("copy kept here")]).toEqual([false, true, false]);
    w.p.net.partition(STUDIO, LAPTOP);
    await waitFor(() => !w.p.net.endpoint(STUDIO).links().some((l) => l.up), "the link down");
    const copy = await read(id);
    expect([copy.isError, copy.text]).toEqual([false, expect.stringMatching(/Laptop can't be reached now, so this is the copy kept here, .* Its last change known here was \d{4}-/)]);
    expect(copy.text).toContain("Begun.");
    const never = await read(shut);
    expect([never.isError, never.text]).toEqual([true, expect.stringContaining("Laptop can't be reached now")]);
    expect(never.text).not.toContain("Nothing was said");
    await back(w);
    await waitFor(() => w.host.get(shut)?.listed === undefined, "the one opened meanwhile");
    const now = await read(shut);
    expect([now.isError, now.text.includes("Never opened"), now.text.includes("copy kept here")]).toEqual([false, true, false]);
  });

  test("a side chat of one that is only listed is opened from here, runs beside it there, and is talked to from here", async () => {
    const w = world({ b: [[{ say: "Begun." }], [{ say: "Beside." }]] }, { quirks: { ...WELL_BEHAVED_QUIRKS, sessions: { ...WELL_BEHAVED_QUIRKS.sessions, fork: { point: "air" } } } });
    await link(w);
    const id = await laptops(w);
    await waitFor(() => w.host.get(id)?.listed === true, "listed");
    const { id: side } = await w.call("session.sideChat", { id });
    expect([w.there.host.keptHere(side), w.host.keptHere(side), w.host.get(side)?.sideOf, w.host.get(side)?.computer]).toEqual([true, false, id, "Laptop"]);
    await w.press("session.send", { id: side, message: { text: "Which wood?", clientMessageId: "m1" } });
    await waitFor(() => w.host.history(side).some((r) => r.type === "turn_ended") || undefined, "its answer here");
    expect(w.host.length(side)).toBe(w.there.host.length(side));
  });

  test("away, it stays listed and what was opened can be read; an older MOSS there lists nothing and all else goes on", async () => {
    const w = world({ b: [[{ say: "Begun." }]] });
    await link(w);
    const id = await laptops(w), shut = await laptops(w, "Never opened");
    await waitFor(() => w.host.get(id) !== undefined && w.host.get(shut) !== undefined, "both listed");
    await w.press("session.history", { id, limit: 50 });
    w.p.net.partition(STUDIO, LAPTOP);
    expect(words(await w.press("session.history", { id, limit: 50 }))).toContain("Begun.");
    expect(await w.press("session.history", { id: shut, limit: 50 })).toMatchObject({ events: [] });
    expect(w.host.get(shut)).toMatchObject({ computer: "Laptop", listed: true });
    // Opened while it was away: it comes by itself once that environment is back.
    await back(w);
    await waitFor(() => w.host.get(shut)?.listed === undefined && w.host.length(shut) === w.there.host.length(shut), "the one opened meanwhile");
    const older = world();
    older.box.noLists = true;
    await link(older);
    const one = await laptops(older);
    await new Promise((r) => setTimeout(r, 200));
    expect(older.host.get(one)).toBeUndefined();
  });
});

describe("a project goes to another environment", () => {
  const says = (...words: string[]) => words.map((x) => [{ say: x }]);
  const linked = async (w: W) => {
    await w.p.net.endpoint(LAPTOP).connect(STUDIO);
    // (What the projects' own record stream does between two engines.)
    for (const [from, to] of [[w.host, w.there.host], [w.there.host, w.host]] as const) from.projects.watch((id) => { to.projects.put(id, from.projects.get(id)); });
  };
  const caller = { kind: "user" as const, device: STUDIO, clientMessageId: "lead" };
  /** The project Garden on Studio, its main session in `project1`, and a member for each folder. */
  async function project(w: W, ...folders: string[]): Promise<{ lead: string; members: string[] }> {
    await linked(w);
    const { sessionId: lead } = await w.p.a.manager.start({ caller, backend: w.p.a.backend.id, computer: "Studio", root: "home/Studio/project1", projectName: "Garden", project: { goal: "A calendar", folders: ["home/Studio/Pictures"] }, prompt: "Go" });
    await idle(w, lead, 1);
    remembered(w, lead);
    const members: string[] = [];
    for (const [n, f] of folders.entries()) {
      mkdirSync(join(w.p.a.userHome, f), { recursive: true });
      const { sessionId: id } = await w.p.a.manager.start({ caller: { kind: "project", session: lead }, backend: "fake", root: `home/Studio/${f}`, title: `Member ${n + 1}`, prompt: "Do your part" });
      await idle(w, id, 1);
      remembered(w, id);
      members.push(id);
    }
    await waitFor(() => w.host.history(lead).filter((r) => r.type === "turn_ended").length >= 1 + folders.length && w.host.get(lead)?.status === "idle", "the reports taken");
    return { lead, members };
  }
  const turns = (h: DurableSessionHost, id: string) => h.history(id).filter((r) => r.type === "turn_ended").length;
  async function ready(w: W, lead: string): Promise<Extract<MoveState, { state: "ready" }>> {
    w.moves.start(lead, "Laptop", true);
    const s = await settled(w, lead, "ready", "failed");
    if (s.state !== "ready") throw new Error(JSON.stringify(s));
    return s;
  }
  const go = async (w: W, lead: string, take: string[] = []) => { w.moves.go(lead, take); return settled(w, lead, "done", "failed", "waiting"); };
  const reports = (h: DurableSessionHost, lead: string) => h.history(lead).flatMap((r) => (r.type === "input" && r.input.from === "task-notification" ? [r.input.agent] : []));

  test("a session of an agent that isn't there stays, and why is said; one whose agent is there goes with its conversation", async () => {
    const w = world({}, { ownIds: true });
    const { lead, members: [codex] } = await project(w, "project1") as { lead: string; members: [string] };
    const sid = readAgentRecord(w.p.a.mossHome, codex)!.agentSessionId!, rel = `.codex/sessions/2026/12/24/rollout-2026-12-24T10-00-00-${sid}.jsonl`;
    put(w.p.a.userHome, { [rel]: "{}\n" });
    w.box.others = new Set([codex]);
    w.box.noAgent = ["Laptop"];
    expect((await ready(w, lead)).project).toMatchObject({ sessions: 0, stays: [{ session: codex, why: "program", agent: "fake, which isn't on Laptop" }] });
    w.moves.stop(lead);
    w.box.noAgent = [];
    // One held to some tools stays too.
    const record = readAgentRecord(w.p.a.mossHome, codex)!;
    writeAgentRecord(w.p.a.mossHome, { ...record, held: { only: ["Read"] } });
    expect((await ready(w, lead)).project!.stays).toMatchObject([{ session: codex, why: "program", agent: "fake, which is held to some tools" }]);
    w.moves.stop(lead);
    writeAgentRecord(w.p.a.mossHome, record);
    // One whose record its agent has cleared away, or that can't go along whole, stays for that reason, and holds nobody back.
    const file = join(w.p.a.userHome, rel);
    rmSync(file);
    expect((await ready(w, lead)).project!.stays).toMatchObject([{ session: codex, why: "program", agent: "fake. fake's record of this session isn't on Studio any more." }]);
    w.moves.stop(lead);
    put(w.p.a.userHome, { [rel]: `${JSON.stringify({ payload: { history_base: { thread_id: "0f0e0d0c-1111-4222-8333-444455556666" } } })}\n` });
    expect((await ready(w, lead)).project!.stays[0]!.agent).toBe("fake. This session began from another one of Codex, whose record isn't on this environment any more.");
    w.moves.stop(lead);
    put(w.p.a.userHome, { [rel]: "{}\n" });
    expect((await ready(w, lead)).project).toMatchObject({ sessions: 1, stays: [] });
    expect((await go(w, lead)).state).toBe("done");
    expect(readFileSync(join(w.p.b.userHome, rel), "utf8")).toBe("{}\n");
    oneKeeper(w, codex, "Laptop");
  });

  test("its sessions go together: one copy of a folder they share, nobody starts a turn, and the project is there from then on", async () => {
    const w = world({ a: says("One.", "Two.", "Three.", "Four.", "Five.", "Six."), b: says("There.", "Again.", "More.", "Yes.") }, { ownIds: true });
    put(join(w.p.a.userHome, "beds"), { "plan.txt": "roses" });
    const { lead, members: [same, below, other, codex] } = await project(w, "project1", "project1/sub", "beds", "project1") as { lead: string; members: [string, string, string, string] };
    w.box.stuck = new Set([codex]);
    await w.p.a.manager.stop(below);
    await waitFor(() => reports(w.host, lead).length === 5 && w.host.get(lead)?.status === "idle", "the stop reported");
    await w.host.deliver(lead, { from: "note", label: "Project", text: "The person put a session into this project.", by: { kind: "core" } });
    const all = [lead, same, below, other], before = all.map((id) => turns(w.host, id));
    const list = await ready(w, lead);
    expect(list.project).toEqual({ sessions: 3, stays: [{ session: codex, title: "Member 4", environment: "Studio", why: "program", agent: "fake" }], folders: ["home/Studio/Pictures"] });
    expect([list.agent, list.place, list.things.map((t) => [t.name, t.by])]).toEqual(["unasked", "home/Laptop/MOSS/project1", [[".env", "ignored"]]]);
    expect(await go(w, lead, list.things.map((t) => t.id))).toEqual({ state: "done", computer: "Laptop", root: "home/Laptop/MOSS/project1" });
    for (const id of all) oneKeeper(w, id, "Laptop");
    oneKeeper(w, codex, "Studio");
    expect(all.map((id) => w.there.host.get(id)!.root)).toEqual(["project1", "project1", "project1/sub", "beds"].map((r) => `home/Laptop/MOSS/${r}`));
    expect(readdirSync(join(w.p.b.userHome, "MOSS")).sort()).toEqual(["beds", "project1"]);
    expect([readFileSync(join(w.p.b.userHome, "MOSS/project1/.env"), "utf8"), readFileSync(join(w.p.b.userHome, "MOSS/beds/plan.txt"), "utf8")]).toEqual(["KEY=dummy", "roses"]);
    for (const id of all) expect(everything(w.memory.get(w.p.b)!.projects).some((f) => f.endsWith(`${readAgentRecord(w.p.b.mossHome, id)!.agentSessionId}.jsonl`))).toBe(true);
    // Nothing was said in any of them, and the one that had ended still has.
    expect(all.map((id) => turns(w.there.host, id))).toEqual(before);
    expect([w.there.host.get(below)!.status, all.map((id) => w.there.host.get(id)!.project)]).toEqual(["stopped", all.map(() => ({ id: lead, name: "Garden" }))]);
    // The project's record, the same on both: only where it is has changed.
    for (const h of [w.host, w.there.host]) expect(h.projects.get(lead)).toMatchObject({ name: "Garden", goal: "A calendar", pinned: true, folders: ["home/Studio/Pictures"], computer: "Laptop", root: "home/Laptop/MOSS/project1" });
    // A member's next turn is reported to the main agent there, whether it moved or stayed.
    await say(w, same, "Water them", w.there.host);
    await waitFor(() => reports(w.there.host, lead).at(-1) === same && w.there.host.get(lead)?.status === "idle", "the report there");
    const heard = w.p.b.report("prompt").map((r) => String(r["text"]));
    const main = heard.find((t) => t.includes("Its sessions moved with you"))!;
    for (const part of ["The user moved this project from Studio to Laptop", `"Member 4" (${codex}) on Studio`, "The person put a session into this project."]) expect(main).toContain(part);
    expect(heard.find((t) => t.includes("Water them"))).toContain(join(realpathSync(w.p.b.userHome), "MOSS/project1"));
    await say(w, codex, "And you");
    await waitFor(() => reports(w.there.host, lead).at(-1) === codex, "the report of the one that stayed");
    // Its main agent leads as before, and names the one that stayed.
    const bridge = w.p.b.manager.bridgeHandlers();
    expect((await bridge.tools(lead)).tools.map((t) => t.name)).toContain("ProjectCreate");
    const listed = JSON.parse(((await bridge.call(lead, { callId: "l1", tool: "ProjectList", input: {} })).content[0] as { text: string }).text) as { member: string; environment: string }[];
    expect(listed.map((x) => [x.member, x.environment]).sort()).toEqual([[same, "Laptop"], [below, "Laptop"], [other, "Laptop"], [codex, "Studio"]].sort());
    // A phone paired with Studio has the project's conversation open: it is the same one, says where it is now, and goes on there.
    expect((await w.press("session.get", { id: lead }, "phone") as { session: object }).session).toMatchObject({ id: lead, computer: "Laptop", root: "home/Laptop/MOSS/project1", project: { id: lead, name: "Garden" } });
    await waitFor(() => w.there.host.get(lead)?.status === "idle", "the main agent at rest");
    expect(await w.press("session.send", { id: lead, message: { text: "From my phone", clientMessageId: "p1" } }, "phone")).toEqual({ seq: expect.any(Number) });
    await waitFor(() => w.p.b.report("prompt").some((r) => String(r["text"]).includes("From my phone")), "the phone's words there");
    await waitFor(async () => JSON.stringify(await w.press("session.history", { id: lead, limit: 200 }, "phone")).includes("From my phone"), "the phone to see them");
  });

  test("after a restart, or with the folder here changed, the rest can't join the copy that is there: the page says so before the press, and they come into one of their own", async () => {
    for (const between of ["restart", "change"] as const) {
      const w = world({ a: says("One.", "Two.", "Three.", "Four."), b: says("There.", "Again.") }, { ownIds: true });
      const { lead } = await project(w, "project1", "project1");
      let sessions = 0;
      w.box.broken = (call, _c, p) => { if (call === "move.session" && p["handed"] !== undefined && ++sessions === 2) throw new ContractError("refused", "The disk of Laptop is full."); };
      await ready(w, lead);
      expect(await go(w, lead)).toMatchObject({ state: "failed" });
      w.box.broken = undefined;
      // As it is, the page says the one folder, and nothing of a second.
      const list = await ready(w, lead);
      expect([list.place, list.project]).toEqual(["home/Laptop/MOSS/project1", { sessions: 1, stays: [], folders: ["home/Studio/Pictures"] }]);
      if (between === "restart") await w.forget();
      else {
        put(w.root, { "a.txt": "written here since\n" });
        // Changed after the page was drawn: not moved into another folder than it said.
        expect(await go(w, lead)).toMatchObject({ state: "failed", why: "Files in its folders changed meanwhile. The project wasn't moved; it is still on Studio." });
      }
      const now = await ready(w, lead);
      expect([now.place, now.project!.apart]).toEqual(["home/Laptop/MOSS/project1-2", ["project1"]]);
      expect(await go(w, lead)).toEqual({ state: "done", computer: "Laptop", root: "home/Laptop/MOSS/project1-2" });
      expect(readdirSync(join(w.p.b.userHome, "MOSS")).sort()).toEqual(["project1", "project1-2"]);
      await say(w, lead, "What now?", w.there.host);
      const heard = String((await waitFor(() => w.p.b.report("prompt").find((r) => String(r["text"]).includes("What now?")), "its main agent there"))["text"]);
      expect(heard).toContain("Those that came to Laptop before you work in another copy of project1");
    }
  });

  test("a message that comes for one of them while those before it go is answered here; it and the rest stay, and the page says so", async () => {
    const w = world({ a: says("One.", "Two.", "Three.", "Four."), b: says("There.") }, { ownIds: true });
    const { lead, members: [one, two] } = await project(w, "project1", "project1") as { lead: string; members: [string, string] };
    let went = "";
    const turnsOf = new Map([one, two].map((x) => [x, turns(w.host, x)]));
    w.box.broken = (call, _c, p) => { if (call !== "move.session" || p["handed"] === undefined || went !== "") return; went = (p["handed"] as { view: { id: string } }).view.id; void say(w, went === one ? two : one, "Wait"); };
    await ready(w, lead);
    expect(await go(w, lead)).toMatchObject({ state: "failed", why: expect.stringMatching(/^"Member [12]" went on working meanwhile\. 1 of its sessions is on Laptop now, the rest is still on Studio\. Move it again to take the rest\.$/) });
    const stayed = went === one ? two : one;
    oneKeeper(w, went, "Laptop");
    for (const id of [stayed, lead]) oneKeeper(w, id, "Studio");
    await waitFor(() => turns(w.host, stayed) === turnsOf.get(stayed)! + 1 && w.host.get(stayed)?.status === "idle", "its answer here");
    expect(w.host.history(stayed).filter((r) => r.type === "turn_ended").at(-1)).toMatchObject({ end: { reason: "end_turn" } });
  });

  test("Laptop set to read only takes no project, and a session comes only into the folder its project brought", async () => {
    const w = world({ a: says("One.", "Two.", "Three.") }, { ownIds: true });
    const { lead } = await project(w, "project1");
    w.p.b.level = "read-only";
    await ready(w, lead);
    expect(await go(w, lead)).toMatchObject({ state: "failed", why: "Laptop is set to read only, so nothing is made there from another environment. The project wasn't moved; it is still on Studio." });
    oneKeeper(w, lead, "Studio");
    w.p.b.level = "automatic";
    put(join(w.p.b.userHome, "MOSS/garden"), { "a.txt": "a" });
    const comes = async (joins: string, stays: string) => {
      const { move } = await w.place.ask<{ move: string }>("Laptop", "move.begin", { session: "agent_x", files: [], joins, stays });
      return w.place.ask<{ root: string }>("Laptop", "move.place", { move }).then((r) => r.root, (e: Error) => e.message);
    };
    const garden = "home/Laptop/MOSS/garden";
    expect(await comes(garden, `${garden}/beds`)).toBe(`${garden}/beds`);
    for (const stays of [`${garden}/../other`, `${garden}//x`, "home/Laptop/MOSS/other", `${garden}er`]) expect([stays, await comes(garden, stays)]).toEqual([stays, "The copy isn't whole."]);
    // MOSS's own folder, one that isn't there, and one above the home.
    for (const joins of ["home/Laptop/.moss", "home/Laptop/MOSS/nowhere", "home/Laptop/MOSS/../../.."]) { const said = await comes(joins, joins); expect([joins, said === joins]).toEqual([joins, false]); }
    expect(readdirSync(join(w.p.b.userHome, "MOSS")).sort()).toEqual(["garden"]);
  });

  test("a chat in a project goes with it, its folder whole", async () => {
    const w = world({ a: says("One.", "Two.", "Three."), b: says("There.") }, { ownIds: true, backendId: "moss-code" });
    const { lead } = await project(w);
    const { sessionId: id } = await w.p.a.manager.startChat({ caller: { kind: "user", device: STUDIO, clientMessageId: "c1" }, prompt: "Go" });
    await idle(w, id, 1);
    remembered(w, id);
    put(join(dirname(w.p.a.mossHome), `${basename(w.p.a.mossHome)}-chats`, id), { "list.txt": "eggs", ".env": "KEY=dummy" });
    w.host.setProject(id, { id: lead, name: "Garden" });
    expect(await ready(w, lead)).toMatchObject({ project: { sessions: 1, stays: [] } });
    expect(await go(w, lead)).toMatchObject({ state: "done" });
    for (const x of [lead, id]) oneKeeper(w, x, "Laptop");
    expect(everything(join(dirname(w.p.b.mossHome), `${basename(w.p.b.mossHome)}-chats`, id))).toEqual([".env", "list.txt"]);
    expect(w.there.host.get(id)).toMatchObject({ chat: {}, project: { id: lead, name: "Garden" } });
  });

  test("one that works holds it, by name; a member goes only with its project; an older MOSS there is asked for an update", async () => {
    const w = world({ a: says("One.", "Two.", "Three.") }, { ownIds: true });
    const { lead, members: [member] } = await project(w, "project1") as { lead: string; members: [string] };
    expect(() => w.moves.start(member, "Laptop", true)).toThrow("This session belongs to a project. Move the project, or take the session out of it first.");
    w.box.noChats = true;
    w.moves.start(lead, "Laptop", true);
    expect(await settled(w, lead, "ready", "failed")).toMatchObject({ state: "failed", why: "MOSS on Laptop is too old to take a project. Update it there first. The project wasn't moved; it is still on Studio." });
    w.host.taskStarted(member, "t1", { kind: "command", title: "bun dev" });
    expect(() => w.moves.start(lead, "Laptop", true)).toThrow('"Member 1" of this project is still at work. Move the project when that is done, or stop it first.');
  });

  test("a member that runs on Laptop is kept there once it rests, and stays a member that reports; an older MOSS there leaves it where it is", async () => {
    const w = world({ a: says("One.", "Two.", "Three."), b: says("Planted.", "Watered.") }, { ownIds: true });
    const { lead } = await project(w);
    mkdirSync(join(w.p.b.userHome, "beds"));
    w.box.noChats = true;
    const { sessionId: id } = await w.p.a.manager.start({ caller: { kind: "project", session: lead }, backend: "fake", computer: "Laptop", root: "home/Laptop/beds", title: "Beds", prompt: "Plant them" });
    await waitFor(() => reports(w.host, lead).length === 1 && w.host.get(lead)?.status === "idle", "its first report");
    await waitFor(() => w.box.log.some((l) => l.includes("too old to keep a project's session")), "left where it is");
    expect(w.host.keptHere(id)).toBe(true);
    w.box.noChats = false;
    w.moves.up("Laptop");
    await waitFor(() => w.there.host.keptHere(id) && w.there.host.get(id)?.status === "idle", "Laptop has it");
    expect([w.host.get(id)!.project, w.there.host.get(id)!.project?.id, reports(w.host, lead)]).toEqual([{ id: lead, name: "Garden" }, lead, [id]]);
    await say(w, id, "Water them", w.there.host);
    await waitFor(() => reports(w.host, lead).length === 2, "its report from there");
  });

  test("a break before the first is handed over leaves nothing there; one after it leaves each whole on one side, and the same press takes the rest into the same folder", async () => {
    const w = world({ a: says("One.", "Two.", "Three.", "Four."), b: says("There.", "Again.") }, { ownIds: true });
    const { lead, members: [one, two] } = await project(w, "project1", "project1") as { lead: string; members: [string, string] };
    let sessions = 0;
    w.box.broken = (call) => { if (call === "move.session" && ++sessions === 1) throw new ContractError("refused", "The disk of Laptop is full."); };
    await w.host.deliver(one, { from: "note", label: "Project", text: "Mind the frost.", by: { kind: "core" } });
    await ready(w, lead);
    expect(await go(w, lead)).toEqual({ state: "failed", computer: "Laptop", why: "The disk of Laptop is full. The project wasn't moved; it is still on Studio." });
    // What waited for its next turn waits again.
    await waitFor(() => w.host.get(one)?.status === "idle", "it is open again");
    expect(w.host.history(one).filter((r) => r.type === "input" && r.input.from === "note")).toHaveLength(2);
    for (const id of [lead, one, two]) oneKeeper(w, id, "Studio");
    expect([readdirSync(join(w.p.b.userHome, "MOSS")), everything(w.memory.get(w.p.b)!.projects)]).toEqual([[], []]);
    const taken: string[] = [];
    w.box.broken = (call, _c, p) => { if (call !== "move.session" || p["handed"] === undefined) return; taken.push((p["handed"] as { view: { id: string } }).view.id); if (taken.length === 2) throw new ContractError("refused", "The disk of Laptop is full."); };
    await ready(w, lead);
    expect(await go(w, lead)).toEqual({ state: "failed", computer: "Laptop", why: "The disk of Laptop is full. 1 of its sessions is on Laptop now, the rest is still on Studio. Move it again to take the rest." });
    const [went, stayed] = taken as [string, string];
    oneKeeper(w, went, "Laptop");
    for (const id of [stayed, lead]) oneKeeper(w, id, "Studio");
    expect(w.host.projects.get(lead)!.computer).toBe("Studio");
    w.box.broken = undefined;
    // Written there meanwhile, and nothing here.
    put(join(w.p.b.userHome, "MOSS/project1"), { "there.txt": "new" });
    expect((await ready(w, lead)).project).toMatchObject({ sessions: 1, stays: [] });
    expect(await go(w, lead)).toMatchObject({ state: "done" });
    for (const id of [lead, one, two]) oneKeeper(w, id, "Laptop");
    expect([readdirSync(join(w.p.b.userHome, "MOSS")), w.there.host.get(lead)!.root, readFileSync(join(w.p.b.userHome, "MOSS/project1/there.txt"), "utf8")]).toEqual([["project1"], "home/Laptop/MOSS/project1", "new"]);
    await waitFor(() => [w.p.a, w.p.b].every((x) => readdirSync(join(x.mossHome, "run", "moves")).length === 0), "the copies tidied up");
  });

  test("Laptop is removed from the devices when some of them are there: the rest is here, and nothing is asked to be moved again", async () => {
    const w = world({ a: says("One.", "Two.", "Three.") }, { ownIds: true });
    const { lead } = await project(w, "project1", "project1") as { lead: string };
    let n = 0;
    w.box.broken = (call, _c, p) => { if (call === "move.session" && p["handed"] !== undefined && ++n === 2) { w.box.out = true; w.p.net.partition(STUDIO, LAPTOP); throw new ContractError("closed", "The link is closed."); } };
    await ready(w, lead);
    expect(await go(w, lead)).toEqual({ state: "failed", computer: "Laptop", why: "Laptop isn't one of your environments any more. 1 of its sessions is on Laptop now, the rest is still on Studio." });
    oneKeeper(w, lead, "Studio");
  });
});

describe("a chat goes to another environment", () => {
  const where = (w: W, x: World, id: string) => join(dirname(x.mossHome), `${basename(x.mossHome)}-chats`, id);
  /** A chat on Studio that has said something, with files of its own. */
  async function chat(w: W, message = "c1"): Promise<string> {
    const { sessionId: id } = await w.p.a.manager.startChat({ caller: { kind: "user", device: STUDIO, clientMessageId: message }, prompt: "Go" });
    await idle(w, id, 1);
    remembered(w, id);
    const folder = where(w, w.p.a, id);
    put(folder, { "list.txt": "eggs", ".env": "KEY=dummy", "node_modules/x.js": "x", "sub/.git/HEAD": "ref: refs/heads/main\n", "sent-1/trip.csv": "day,amount" });
    mkdirSync(join(folder, "empty"));
    chmodSync(join(folder, "list.txt"), 0o755);
    if (process.platform !== "win32") symlinkSync("list.txt", join(folder, "same.txt"));
    return id;
  }
  const linked = (w: W) => w.p.net.endpoint(LAPTOP).connect(STUDIO);
  const all = (dir: string) => readdirSync(dir, { recursive: true }).map(String).sort();
  const chats = (scripts: { a?: unknown[]; b?: unknown[] } = {}) => world(scripts, { backendId: "moss-code" });
  /** The person's press, and the go once they saw how large it is. */
  async function toLaptop(w: W, id: string): Promise<MoveState> {
    await w.call("session.move", { id, computer: "Laptop" });
    expect(await settled(w, id, "ready", "failed")).toMatchObject({ state: "ready", agent: "unasked", worktree: false, things: [], place: `home/Laptop/${basename(w.p.b.mossHome)}-chats/${id}` });
    await w.call("session.moveGo", { id, take: [] });
    return settled(w, id, "done", "failed", "waiting");
  }

  test("its folder goes whole, its agent isn't asked and hears of it with the next message, and it goes on there with Studio off", async () => {
    const w = chats({ b: [[{ say: "Still here." }]] });
    const id = await chat(w);
    const turns = w.host.history(id).filter((r) => r.type === "turn_ended").length;
    expect(await toLaptop(w, id)).toMatchObject({ state: "done", computer: "Laptop" });
    oneKeeper(w, id, "Laptop");
    const there = where(w, w.p.b, id);
    expect(all(there)).toEqual(all(where(w, w.p.a, id)));
    expect(readFileSync(join(there, "sub/.git/HEAD"), "utf8")).toBe("ref: refs/heads/main\n");
    if (process.platform !== "win32") {
      expect(statSync(join(there, "list.txt")).mode & 0o777).toBe(0o755);
      expect(readlinkSync(join(there, "same.txt"))).toBe("list.txt");
    }
    // Nothing was said in it.
    expect(w.there.host.history(id).filter((r) => r.type === "turn_ended").length).toBe(turns);
    w.p.net.partition(STUDIO, LAPTOP);
    await say(w, id, "Is the list there?", w.there.host);
    await idle(w, id, turns + 1, w.there.host);
    const asked = String(w.p.b.report("prompt").at(-1)!["text"]);
    expect(asked).toContain("The user moved this chat from Studio to Laptop.");
    expect(asked).toContain(realpathSync(there));
    expect(asked).toContain("Is the list there?");
  });

  test("what lay in its place there from before steps aside, and comes back when the move breaks off; the chat goes on where it was, and goes when it is asked again", async () => {
    const w = chats({ a: [[{ say: "Done." }], [{ say: "Here." }]] });
    const id = await chat(w);
    const there = where(w, w.p.b, id);
    put(there, { "old.txt": "from before" });
    w.box.broken = (call) => { if (call === "move.session") throw new ContractError("computer_offline", "Laptop can't be reached now."); };
    expect(await toLaptop(w, id)).toMatchObject({ state: "failed" });
    oneKeeper(w, id, "Studio");
    expect(all(there)).toEqual(["old.txt"]);
    await say(w, id, "Still there?");
    await idle(w, id, 2);
    w.box.broken = undefined;
    expect(await toLaptop(w, id)).toMatchObject({ state: "done" });
    expect(all(there)).toEqual(all(where(w, w.p.a, id)));
    expect(readdirSync(dirname(there))).toEqual([id]);
  });

  test("all its versions go together, the shown one last; one that breaks off leaves both chats whole, and asked again the rest follow", async () => {
    const w = chats();
    const id = await chat(w);
    const at = w.host.history(id).find((r) => r.type === "input")!.seq;
    const as = "agent_second";
    const own = await w.p.a.manager.chatBeside(w.host.get(id)!.root!, as, { since: 0 });
    w.p.a.manager.copyRecord(id, as, readAgentRecord(w.p.a.mossHome, id)!.agentSessionId, { root: own.root!, first: own.first! });
    w.host.duplicate(id, as, undefined, { upTo: at, root: own.root!, version: { root: id, from: id, at: 2 } });
    remembered(w, as);
    put(where(w, w.p.a, as), { "list.txt": "eggs and flour" });
    const taken: string[] = [];
    w.box.broken = (call, _c, p) => { if (call === "move.pack") { taken.push(String(p["session"])); if (taken.length === 2) throw new ContractError("computer_offline", "Studio can't be read now."); } };
    expect(await toLaptop(w, as)).toMatchObject({ state: "failed" });
    expect(taken).toEqual([id, as]);
    oneKeeper(w, id, "Laptop");
    oneKeeper(w, as, "Studio");
    w.box.broken = undefined;
    expect(await toLaptop(w, as)).toMatchObject({ state: "done" });
    oneKeeper(w, id, "Laptop");
    oneKeeper(w, as, "Laptop");
    expect(["list.txt"].map((f) => [id, as].map((v) => readFileSync(join(where(w, w.p.b, v), f), "utf8")))).toEqual([["eggs", "eggs and flour"]]);
    expect(w.there.host.get(as)!.chat).toEqual({ version: { root: id, from: id, at: 2 } });
  });

  test("the folders added to it stay, and its agent hears which", async () => {
    const w = chats({ b: [[{ say: "I see." }]] });
    const id = await chat(w);
    mkdirSync(join(w.p.a.userHome, "Recipes"));
    await w.p.a.manager.setFolder(id, "home/Studio/Recipes", true);
    expect(await toLaptop(w, id)).toMatchObject({ state: "done" });
    expect(existsSync(join(w.p.b.userHome, "Recipes"))).toBe(false);
    expect(readAgentRecord(w.p.b.mossHome, id)!.folders).toBeUndefined();
    await say(w, id, "And the recipes?", w.there.host);
    expect(String((await waitFor(() => w.p.b.report("prompt")[0], "its message there"))["text"])).toContain("The folders the user had added stayed on Studio, and you can't reach them from here: home/Studio/Recipes.");
  });

  test("Laptop gone when it was handed over: a copy goes on on Studio, in a folder of its own", async () => {
    const w = chats({ a: [[{ say: "Done." }], [{ say: "On the copy." }]] });
    const id = await chat(w);
    w.box.lost = (call) => call === "move.take";
    expect(await toLaptop(w, id)).toMatchObject({ state: "waiting" });
    const { id: as } = await w.call("session.moveCopy", { id }) as { id: string };
    const folder = where(w, w.p.a, as);
    expect(all(folder)).toEqual(all(where(w, w.p.a, id)));
    await say(w, as, "Go on");
    await idle(w, as, 2);
    expect(String(w.p.a.report("prompt").at(-1)!["text"])).toContain(realpathSync(folder));
    expect(w.host.get(as)!.root).toBe(`home/Studio/${basename(w.p.a.mossHome)}-chats/${as}`);
  });

  test("from a paired phone: a chat is moved, over the environment it is linked to and wherever the chat runs; its message is written anew; a phone nobody paired does neither", async () => {
    const w = world({ a: [[{ say: "The list is ready." }]] }, { backendId: "moss-code", quirks: { ...WELL_BEHAVED_QUIRKS, sessions: { ...WELL_BEHAVED_QUIRKS.sessions, fork: { point: "air" } } } });
    await linked(w);
    const id = await chat(w);
    const as = (device: string) => ({ caller: { kind: "user", client: "ios", device } }) as never;
    const press = (on: typeof w | typeof w.there, method: string, p: object, device = PHONE) => Promise.resolve((on.starts as Record<string, (p: unknown, ctx: never) => unknown>)[method]!(p, as(device)));
    await waitFor(() => w.there.host.get(id) !== undefined, "Laptop lists it");
    for (const [method, p] of [["session.move", { id, computer: "Laptop", ask: false }], ["session.moveStatus", { id }], ["session.moveGo", { id, take: [] }], ["session.moveStop", { id }], ["session.moveCopy", { id }], ["session.branch", { id, place: "folder", instead: 0 }]] as const) {
      expect([method, await press(w, method, p, "gone").then(() => "done", (e: Error) => e.message)]).toEqual([method, expect.stringContaining("isn't paired with an answer key any more")]);
    }
    expect(w.host.list().filter((v) => v.chat !== undefined)).toHaveLength(1);
    // Its message anew, beside the first version.
    const said = w.host.history(id).find((r) => r.type === "input")!.seq;
    const { id: anew } = await press(w, "session.branch", { id, place: "folder", instead: said }) as { id: string };
    expect(w.host.get(anew)!.chat!.version).toMatchObject({ root: id, from: id });
    // And over the other environment, which hands it on; so is a new session from an answer.
    await waitFor(() => w.there.host.get(anew) !== undefined, "Laptop lists the version");
    const { id: again } = await press(w.there, "session.branch", { id, place: "folder", instead: said }) as { id: string };
    expect([w.host.keptHere(again), w.host.get(again)!.chat!.version!.root]).toEqual([true, id]);
    const { id: on } = await press(w.there, "session.branch", { id, place: "folder" }) as { id: string };
    expect([w.host.keptHere(on), w.host.get(on)!.branchOf, w.host.get(on)!.computer]).toEqual([true, id, "Studio"]);
    // Moved by a phone linked to the other environment.
    await press(w.there, "session.move", { id, computer: "Laptop", ask: false });
    const state = async (...of: string[]) => { let s: any; await waitFor(async () => { s = await press(w.there, "session.moveStatus", { id }); return of.includes(s?.state); }, of.join(" or "), 40_000); return s; };
    expect(await state("ready", "failed")).toMatchObject({ state: "ready" });
    await press(w.there, "session.moveGo", { id, take: [] });
    expect(await state("done", "failed", "waiting")).toMatchObject({ state: "done", computer: "Laptop" });
    oneKeeper(w, id, "Laptop");
  });

  test("Move here, pressed on the environment that wants it: the one that runs the chat hands it over", async () => {
    const w = chats();
    await linked(w);
    const id = await chat(w);
    await waitFor(() => w.there.host.get(id) !== undefined, "Laptop lists it");
    await w.there.call("session.move", { id, computer: "Laptop" });
    const state = async (...of: string[]) => { let s: any; await waitFor(async () => { s = await w.there.call("session.moveStatus", { id }); return of.includes(s?.state); }, of.join(" or "), 40_000); return s; };
    expect(await state("ready", "failed")).toMatchObject({ state: "ready", agent: "unasked" });
    await w.there.call("session.moveGo", { id, take: [] });
    expect(await state("done", "failed", "waiting")).toMatchObject({ state: "done", computer: "Laptop" });
    oneKeeper(w, id, "Laptop");
    expect(all(where(w, w.p.b, id))).toEqual(all(where(w, w.p.a, id)));
  });

  test("Studio off: where the conversation is here a copy goes on with the words alone, and its agent is told where the files are; where it isn't, there is none", async () => {
    const w = chats({ a: [[{ say: "The list is ready." }]], b: [[{ say: "I have only the words." }]] });
    await linked(w);
    const opened = await chat(w), closed = await chat(w, "c2");
    await waitFor(() => w.there.host.get(opened) !== undefined && w.there.host.get(closed) !== undefined, "Laptop lists both");
    await w.there.press("session.history", { id: opened, limit: 50 });
    await waitFor(() => w.there.host.get(opened)?.listed !== true, "its conversation came");
    w.p.net.partition(STUDIO, LAPTOP);
    await expect(w.there.call("session.moveCopy", { id: closed })).rejects.toThrow("this chat's conversation isn't here");
    const { id: as } = await w.there.call("session.moveCopy", { id: opened }) as { id: string };
    expect(w.there.host.get(as)).toMatchObject({ computer: "Laptop", chat: {}, root: `home/Laptop/${basename(w.p.b.mossHome)}-chats/${as}` });
    expect(readdirSync(where(w, w.p.b, as))).toEqual([]);
    const turns = w.there.host.history(as).filter((r) => r.type === "turn_ended").length;
    await say(w, as, "And now?", w.there.host);
    await idle(w, as, turns + 1, w.there.host);
    const asked = String(w.p.b.report("prompt").at(-1)!["text"]);
    for (const words of ["User: Go", "You: The list is ready.", "its files are on Studio and stay there", "And now?"]) expect(asked).toContain(words);
    // Studio's own is as it was.
    oneKeeper(w, opened, "Studio");
  });

  test("a MOSS there that knows no chats is asked for an update, and one at work isn't moved", async () => {
    const w = chats({ a: [[{ say: "Done." }], [{ exec: { seconds: 60 } }]] });
    const id = await chat(w);
    w.box.noChats = true;
    await w.call("session.move", { id, computer: "Laptop" });
    expect(await settled(w, id, "ready", "failed")).toMatchObject({ state: "failed", why: expect.stringContaining("MOSS on Laptop is too old to take a chat.") });
    oneKeeper(w, id, "Studio");
    w.box.noChats = false;
    await say(w, id, "Work");
    await waitFor(() => w.host.get(id)?.status === "prompting", "its turn");
    await expect(w.call("session.move", { id, computer: "Laptop" })).rejects.toThrow("This session is working.");
  });
});

test("the engine serves every call the agents' part answers", () => {
  const part = { manager: {} as never, backends: () => [], computer: "Studio", localDevice: "d_1" };
  const more = { moves: () => undefined, besides: () => undefined, place: () => undefined, startOptions: { recent: () => ({ roots: [] }) } } as never as object;
  const served = Object.keys(lateAgentMethods(() => undefined, { localDevice: "d_1", ...more } as never));
  const answered = Object.keys(agentMethods({ ...part, ...more } as never));
  expect(answered.filter((name) => !served.includes(name))).toEqual([]);
  expect(served).toContain("session.moveCopy");
});
