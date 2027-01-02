// A fake engine for MOSS's tests and renders: the real wire (JSON-RPC over NDJSON on `<home>/run/core.sock`, the `app`
// token, `protocol.prove`, the hello with `surface`), with the pieces other lanes are building served from the spine's
// contracts' own fakes (`@waifucave/moss-core/contracts/fakes`): bots as records (FakeBotRecords), the activity feed
// (FakeActivityFeed), live pictures (FakeLivePictures), the router (FakeCardRouter, fed by MOSS's presence reports), the
// program answer keys (FakeProgramAnswerKeys, a real Ed25519 check of MOSS's registration and of every answer) and the
// tool setting (FakeToolSettings). A method it doesn't serve answers as the real engine does: "not served yet" (-32601).
//
// It never touches a real home: the tests give it a temp folder. Everything it is asked goes to `<home>/fake/calls.jsonl`.
import { personsCard } from "@waifucave/moss-protocol/card-starter";
import type { ToolsAnswer } from "../../../../plugins/moss/plugins/settings/client/door";
import { PAIRING_REMOVED_THERE } from "@waifucave/moss-protocol";
import { stepOfTool } from "@waifucave/moss-protocol/status-line";
import { createHmac, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import {
  ADD_CARD_ROW_LABELS, ADD_CARD_WORDS_LEAD, BotFaceInput, encodeLine, LineDecoder, programCardAnswerSigningInput, RELEASE_DOOR_METHODS, releaseStanding, SURFACE_MOUNTS, MOSS_ERR,
  type ActivityState, type Card, type CardPlacement, type RoutineView, type Surface,
  type RoutineStart, type RoutineTriggerForm,
} from "@waifucave/moss-protocol";
import { FakeActivityFeed, FakeBotRecords, FakeCardRouter, FakeLivePictures, FakeProgramAnswerKeys, FakeToolSettings } from "@waifucave/moss-core/contracts/fakes";
import type { Clock, TimerHandle } from "@waifucave/moss-core/contracts";
import { daemonEndpoint } from "../../src/main/client";
import type { CardSet } from "../../src/main/render-marker";
import { appCardsAt, UNLOCK_KEPT, unlockCardsAt, questionCardsAt, connectCardsAt, setUpServices, agentCard, askingCard, editBotCard, networkCard, startModelCard, wantedCard, addedPluginCard, addedTwoCards, BOTS, botId, cardsAt, noInternetCardAt, sealedCard, LONG_MODELS, MEMORY, MODELS, PLUGINS, README_BOTS, STRIP_BOTS, README_DEFAULT_MODEL, README_MODELS, readmeCardsAt, routinesOf, TOOL_VALUES, retentionCardAt } from "./fixtures";
import { partPicture } from "../../../../packages/core/src/plugin-host/part-pictures";
import { smallPreview } from "../../../../packages/core/src/sessions/picture-previews";
import { ConnectorPage, PAGE_CALL, PAGE_FROM } from "./connector-page";
import { MAC_PARTS } from "../../../../packages/core/src/registry/connector-list";
import { CONNECTOR_PICTURES } from "../../../../packages/core/src/registry/connector-pictures";
import { CONNECTOR_ROW } from "../../../../packages/core/src/registry/ok-words";
import type { LocalFiles } from "../../src/main/render-marker";
import { PROXY_SIGN_IN } from "../../../../packages/core/src/settings-list/entries";
import { pagePng } from "../picture";
import { FAKE_APP_ICONS, FakeSettings, listenerChoices } from "./settings";

const kept = new Map<string, string>();
const partIcons = { read: (id: string) => kept.get(id) ?? null, write: (id: string, png: string) => void kept.set(id, png) };

export const FAKE_DEVICE = "devstudio0000000001";

const SCREEN = { id: 1, x: 0, y: 0, width: 1710, height: 1028, pixelWidth: 3420, pixelHeight: 2056, scale: 2, main: true };
/** What a session's downlink begins with: its config, a picture, and the pointer in points of the display (the frames of `screen.ts`). */
/** The library's picture, small: a drawn one of the mockup's. */
export const HARBOUR = readFileSync(join(import.meta.dir, "../../mock/pictures/harbour.jpg")).toString("base64");
const TEST_FILM = join(import.meta.dir, "../../../desktop/test/fixtures/media/generated-testsrc.webm");

/** Two frames, a charcoal dot on the left then on the right, a third of a second each. */
function movingDot(): string {
  const bytes = [...Buffer.from("GIF89a"), 160, 0, 96, 0, 0x80, 0, 0, 240, 240, 240, 40, 40, 40,
    0x21, 0xff, 11, ...Buffer.from("NETSCAPE2.0"), 3, 1, 0, 0, 0];
  for (const centre of [40, 120]) {
    bytes.push(0x21, 0xf9, 4, 0, 33, 0, 0, 0, 0x2c, 0, 0, 0, 0, 160, 0, 96, 0, 0, 2);
    // GIF LZW, a clear code before each pixel keeps every code three bits long.
    for (let y = 0; y < 96; y++) {
      bytes.push(120);
      for (let x = 0; x < 160; x += 4) {
        let bits = 0;
        for (let k = 0; k < 4; k++) bits |= ((x + k - centre) ** 2 + (y - 48) ** 2 < 28 ** 2 ? 12 : 4) << (6 * k);
        bytes.push(bits & 255, (bits >> 8) & 255, bits >> 16);
      }
    }
    bytes.push(1, 5, 0);
  }
  return Buffer.from([...bytes, 0x3b]).toString("base64");
}

function screenFrames(picture: Buffer): Buffer {
  const frame = (kind: number, flags: number, payload: Buffer): Buffer => {
    const head = Buffer.alloc(16);
    head.writeUInt8(1, 0); head.writeUInt8(kind, 1); head.writeUInt8(flags, 2); head.writeBigInt64BE(BigInt(kind), 4); head.writeUInt32BE(payload.length, 12);
    return Buffer.concat([head, payload]);
  };
  return Buffer.concat([
    frame(1, 0, Buffer.from(JSON.stringify({ codec: "jpeg", width: 3420, height: 2056, codecString: "jpeg" }))),
    frame(2, 1, picture),
  ]);
}

/** Real time, for the fakes that take a clock. */
export const realClock: Clock = {
  now: () => Date.now(),
  monotonic: () => performance.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    return { id: t as unknown as number, t } as unknown as TimerHandle;
  },
  clearTimeout: (h) => clearTimeout((h as unknown as { t: ReturnType<typeof setTimeout> }).t),
  status: () => ({ reference: "public", offsetMs: 0, accuracyMs: 0, synced: true }),
};

export type FakePiece = "bots" | "activity" | "router" | "pictures" | "routines" | "tools" | "keys";

export interface FakeEngineOptions {
  home: string;
  /** Pieces this engine doesn't serve (their methods answer "not served yet"). */
  drop?: readonly FakePiece[];
  /** What the other environment's screen shows once it is watched (a png or jpeg). */
  screenPicture?: Buffer;
  /** The first N reads of these methods fail with an internal error (an engine just started, its bot side not made yet:
   *  the app's read times out), then answer. */
  failFirst?: Record<string, number>;
  /** The engine's release: a hello naming an older one is refused as behind, a newer one is served the release door only
   *  (`ahead`, as the real engine's hello is). Default: the hello's own. */
  release?: string;
  /** Whether the engine is idle for an update (`update.status`, `update.apply`, `pair.exiting {update}`); default idle. */
  updateIdle?: () => boolean;
  /** What `release.bring` answers (default: `waiting`, or `switching` with `now`). */
  bring?: (p: { release: string; bundlePath: string; now?: boolean }) => "waiting" | "switching";
  /** The setup guide's world (the website's pictures of it): the model plugins the person can choose from, and the provider he added, whose default is chosen. */
  guide?: { plugins: readonly { id: string; name: string; provider: string; auth: readonly string[]; help?: string }[]; added: string; model: string; effort: string };
  /** What `models.list` lists instead of the fixture's models. */
  models?: readonly unknown[];
  /** A PNG for the live picture's frames; none: no picture. */
  picturePng?: Uint8Array;
  /** How often a followed picture sends a frame. */
  frameMs?: number;
  /** The pid `protocol.prove` says it sees at the other end: MOSS's (the test knows it; a Unix socket's peer pid isn't
   *  read here). Default: this process's, for a client in the same process. */
  peerPid?: () => number | undefined;
  /** A bot whose conversation is this many generated messages instead of its fixture's (paging back through it). */
  /** A tool call running on a bot's main session: sent as a `tool_call` event when MOSS attaches to that session (the
   *  status line takes a file's base name or a site's host from its input; the conversation never draws it). */
  running?: Record<string, { name: string; argsJson: string; displayTitle?: string; /** The words the engine says for it, where they aren't the tool's. */ step?: string }>;
  /** A pairing that reaches its four words right after `device.pair.begin`: the other device's name, and the engine's add card raised for it
   *  (the renders' pairing scenes: the card, then Settings with the device paired once the card is answered yes). */
  pairCard?: boolean;
  /** Keep the initial scan step on screen for its own picture. */
  pairScanWhileFile?: string;
  /** No approval cards at all (a render of a scene that is about something else: its sealed fields cannot draw offscreen). */
  noCards?: boolean;
  privateCard?: boolean;
  /** A connector beside the plugins, as `tool.permissions` answers for it (its own plugin row follows from it). */
  connector?: ToolsAnswer;
  /** Weather notes has a tool on the device: from where it is used. */
  place?: "attached" | "home";
  /** A third card waiting (Cobalt's): the strip scene with three cards. */
  thirdCard?: boolean;
  /** Juniper's short card and one long card: the strip scene with a card too tall for the strip's room. */
  longCard?: boolean;
  /** Bots drawn under another name (by id: the fixture's id stays, so a scene still opens it by that): the renders' long name. */
  names?: Record<string, string>;
  longTalk?: { bot: string; messages: number; /** The calls of a turn since the last message, each a `tool_call` and its `tool_result`. */ calls?: number; /** The words of message `i` (0-based; even ones are the person's). Default: "Long message N". */ text?: (i: number) => string };
  /** While this file exists `models.list` answers `LONG_MODELS` (the renders' long-model scene: the page's own process writes it). */
  longModelsWhileFile?: string;
  /** While this file exists `account.status` answers signed out (the renders' signed-out Account scene: the page's own process writes it). */
  signedOutWhileFile?: string;
  /** The environments whose routines can't be asked for now, and the one the first of a bot's routines runs on (default: here, on Studio). */
  routinesAway?: string[];
  /** The routines a call of their web address starts, and the address once there is one. */
  routineHooks?: Record<string, { url?: string }>;
  /** The plugin's trigger that starts a routine, by its id (`routine.get`'s `trigger`). */
  routineTriggers?: Record<string, RoutineTriggerForm>;
  /** What can start a routine beside a time (`routine.starts`); without it the engine is an older one that doesn't know the call. */
  routineStarts?: { computer: string; starts: RoutineStart[] };
  helperTitle?: string;
  /** The plugin (one of the fixtures) that can take over a key saved for another provider, until it has. */
  savedKey?: string;
  routineOn?: string;
  /** The lease `main.get` answers at first (default: held here, on Studio). */
  lease?: Record<string, unknown>;
  /** While this file exists `main.get` answers the lease its contents name (`running`: Laptop runs the bots;
   *  `paused`: Laptop runs them but can't be reached; the renders' lease scenes: the page's own process writes it). */
  leaseWhileFile?: string;
  /** How Juniper uses a computer while this file is there (`ComputerScene`, render-marker.ts). */
  computerWhileFile?: string;
  /** What `host.status` answers (the background host's state). */
  host?: { state: string; crashes: number; since: number; gaveUp?: boolean };
  /** What the engine has to tell the person (`notices.list`); without it the method is unknown, as an older engine's. */
  notices?: readonly { id: string; kind: string; text: string; first: number; at: number; count: number; seen: boolean; warning?: string; said?: string }[];
  /** Which made-up world it serves: the tests' (default) or the README pictures' (`README_BOTS`, its one card, the catalog's
   *  current models, no plugin that isn't in this build). */
  world?: "test" | "readme" | "strip";
  /** The look the person chose before; none: the system's. */
  appearance?: "light" | "dark";
  language?: string;
  /** The bots whose conversation can't be read (`bot.conversation` is refused). */
  unread?: readonly string[];
  /** What `library.space` answers; without it the method is unknown. */
  librarySpace?: { on: string; bytes: number; files: number; waiting: readonly { computer: string; files: number; bytes: number }[] };
}

interface Conn {
  id: number;
  socket: Socket;
  authed: boolean;
  surface?: Surface;
  areas: Set<string>;
  /** Served as `ahead`: the release door only. */
  ahead?: boolean;
  attached: Set<string>;
  streams: Map<string, ReturnType<typeof setInterval>>;
}

type Rpc = { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: unknown };

export class RpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) { super(message); }
}

export interface FakeEngine {
  home: string;
  token: string;
  endpoint: string;
  bots: FakeBotRecords;
  feed: FakeActivityFeed;
  router: FakeCardRouter;
  keys: FakeProgramAnswerKeys;
  /** Every request MOSS made, in order (method and params, the token left out). */
  calls(): { method: string; params: unknown; conn: number }[];
  /** The cards answered, and with which option. */
  answered(): { id: string; option: string; program: string }[];
  placements(): { card: string; place: CardPlacement }[];
  /** Computer use acting on this computer: the engine then refuses every program's `card.answer`, as the real one does. */
  setActing(acting: boolean): void;
  /** A card the engine raises now: pending, routed, and told to every connection that follows the approvals. */
  raise(card: Card): void;
  /** Makes the waiting cards the set a render scene names (the default two; with Cobalt's third; Juniper's with one long card): cards no longer in it are resolved, new ones raised. */
  setCardSet(set: CardSet): void;
  /** Runs before the next `card.list` is answered (a card raised between a connection's subscribe and its list). */
  beforeCardList(fn: () => void): void;
  /** Asks every app connection a request of the engine's own (`app.ping`, `app.quit`). */
  ask(method: string, params?: unknown): Promise<unknown[]>;
  /** A `release_changed` event to every connection that follows `release`. */
  releaseChanged(e: { state: "current" | "waiting" | "switching"; incoming?: string; waitingFor?: { turns: number; agents: number } }): void;
  /** A session event of a bot's main conversation, as the engine's log has it: kept (a page lists it) and sent to each
   *  connection following that session. Its seq, session and time are filled in. */
  say(bot: string, e: Record<string, unknown>): Record<string, unknown>;
  /** `bot` sends a message with our own connector's page (connector-page.ts); `gone`: with one that can't be shown any more. */
  sendPage(bot: string, text: string, gone?: true): void;
  /** Replaces what a bot's conversation reads as (`bot.conversation`'s pages), as the engine's does when its log was set back on
   *  this computer: the events as given, with their own seqs; nothing is sent live. */
  setTalk(bot: string, events: Record<string, unknown>[]): void;
  /** What a bot's conversation holds now, as `setTalk` takes it. */
  talkOf(bot: string): Record<string, unknown>[];
  /** The coding sessions `session.list` lists, and the agents `agent.backends` serves: none until they are set. */
  coding: { sessions: readonly unknown[]; backends: readonly unknown[] };
  /** What `session.replyFileOpen` answers for a reply's file, by its number: there, until it is set. */
  files: Map<number, Record<string, unknown>>;
  /** Sends one event live to the connections attached to a bot's conversation, as it is (its own seq), keeping nothing. */
  hear(bot: string, e: Record<string, unknown>): void;
  /** A core event of the `devices` area to every connection that follows it (`pairing_changed`, `device_changed`). */
  devicesEvent(e: Record<string, unknown>): void;
  /** Drive the existing synthetic phone through the host-side display stages. */
  previewPair(stage: "words" | "done"): void;
  /** The lease from now on (`main.get` answers it), and a `lease_changed` event for it, as the engine sends when who
   *  runs the bots moves. */
  setLease(lease: Record<string, unknown>): void;
  /** The `lease_changed` event for what `leaseWhileFile` names now (its file was written or removed). */
  leaseFileChanged(): void;
  /** Where the local model's files stand from now on; the window hears it as from the engine. */
  localFiles(at: LocalFiles): void;
  /** What `plugin.auth.list` adds to the Anthropic model plugin's one sign-in from now on (key sync's `from` and `renewsOn`);
   *  `emit` also sends `plugin_auth_changed`, as the engine does after a quiet moment when an origin moved. */
  setAuthOrigin(o: { from?: { computer: string; at: number }; renewsOn?: { computer: string; self: boolean; waiting?: "off"; id?: string } }, emit?: boolean): void;
  /** The account `account.status` answers from now on; `emit` also sends `account_changed`, as the engine does when the sign-in finishes. */
  setAccount(account: { signedIn: boolean; provider?: string; user?: { id: string; name?: string; email?: string } }, emit?: boolean): void;
  /** What `account.signIn` answers next: the page to open (default an https address), or a refusal's sentence. */
  setSignIn(answer: { url: string } | { refuse: string }): void;
  /** Ends every connection (the engine went away, as a release switch does). */
  dropAll(): void;
  /** Starts serving a piece that was dropped (the engine's bot side came up). */
  serve(p: FakePiece): void;
  close(): Promise<void>;
}

/** A plugin of MOSS's own, as its folder has it: the page draws its steps. */
const manifestOf = (id: string) => JSON.parse(readFileSync(new URL(`../../../../plugins/moss/plugins/${id}/moss.json`, import.meta.url), "utf8")) as { settings: Record<string, { type: string; title: string }> };

export async function startFakeEngine(o: FakeEngineOptions): Promise<FakeEngine> {
  /** The plugins a key was given for (never the key). */
  const keyed = new Set<string>();
  const drop = new Set(o.drop ?? []);
  const run = join(o.home, "run");
  mkdirSync(run, { recursive: true });
  mkdirSync(join(o.home, "fake"), { recursive: true });
  const token = randomBytes(24).toString("base64url");
  writeFileSync(join(run, "app.token"), token, { mode: 0o600 });
  const endpoint = daemonEndpoint(o.home);
  rmSync(endpoint, { force: true });
  const log: { method: string; params: unknown; conn: number }[] = [];
  const answered: { id: string; option: string; program: string }[] = [];
  let actingNow = false;
  /** The scenes about connecting: the services set up by hand are there, and with "connected" Google is on. */
  let connecting: "connect" | "connected" | undefined;
  let pairedName: string | undefined;
  let pairCardId: string | undefined;
  let pairCount = 0;
  let relay: { mode: "n0" | "off" | "custom"; url?: string } = { mode: "n0" };
  // The person's UI choices (`ui.settings`): none set at first, so the look is the system's.
  let ui: { appearance?: "light" | "dark" | "system"; language?: string } = {
    ...(o.appearance ? { appearance: o.appearance } : {}),
    ...(o.language ? { language: o.language } : {}),
  };
  // "Use moss in the terminal" (cli.path.*): off at first, set by the person's press.
  let cliPath = { available: true, on: false, say: "New terminal windows see the change; windows already open don't." };
  // The notifier's own fields (the moss/notifications plugin): every switch at its default, on.
  const notices: Record<string, boolean> = { needsYou: true, agentDone: true, sounds: true };
  let authOrigin: { from?: { computer: string; at: number }; renewsOn?: { computer: string; self: boolean; waiting?: "off"; id?: string } } = {};
  let account: { signedIn: boolean; provider?: string; user?: { id: string; name?: string; email?: string } } = { signedIn: true, provider: "email", user: { id: "u_1", name: "Sam", email: "sam@example.test" } };
  /** The MOSS Cloud pictures' state. */
  let cloud: "cloud-out" | "cloud-off" | "cloud-on" | "cloud-google" | undefined;
  let signInAnswer: { url: string } | { refuse: string } = { url: "https://accounts.example.test/start" };
  /** How agents reach other environments (`computers.mode`): attached unless a test sets it by folder. */
  let attachMode: "attached" | "by-folder" = "attached";
  const disabled = new Set<string>();
  const renamed = new Map<string, string>();
  const toolType = { id: "bot:juniper.toolType", title: "Tool type", kind: "choice", choices: [{ value: "normal", title: "Normal tools" }, { value: "script", title: "Script tool" }], value: "normal", change: "yes" };
  /** The lease `main.get` answers: held here unless a test (or a render scene's file) moves it. */
  let lease: Record<string, unknown> = o.lease ?? { main: FAKE_DEVICE, holder: FAKE_DEVICE, heldBy: { kind: "self" }, epoch: 1, expiresAt: null, refresher: FAKE_DEVICE, state: "held" };
  const leaseNow = (): Record<string, unknown> => {
    if (o.leaseWhileFile !== undefined && existsSync(o.leaseWhileFile)) {
      const named = readFileSync(o.leaseWhileFile, "utf8").trim();
      const heldBy = { kind: "computer", computer: "Laptop" };
      if (named === "paused") return { main: "devlaptop000000001", holder: "devlaptop000000001", heldBy, epoch: 2, expiresAt: 1_800_000_000_000, refresher: "devlaptop000000001", state: "unreachable" };
      if (named === "running") return { main: "devlaptop000000001", holder: "devlaptop000000001", heldBy, epoch: 2, expiresAt: 1_800_000_000_000, refresher: "devlaptop000000001", state: "held" };
    }
    return lease;
  };
  let beforeList: (() => void) | undefined;

  const now = Date.now();
  const readme = o.world === "readme";
  const bots = new FakeBotRecords({ clock: realClock });
  const coding: { sessions: readonly unknown[]; backends: readonly unknown[] } = { sessions: [], backends: [] };
  const files = new Map<number, Record<string, unknown>>();
  const feed = new FakeActivityFeed();
  const pictures = new FakeLivePictures({ clock: realClock });
  const router = new FakeCardRouter({ clock: realClock, hostLive: true });
  const keys = new FakeProgramAnswerKeys();
  const tools = new FakeToolSettings();
  const settings = new FakeSettings({
    bots: () => bots.list().map((b) => ({ id: b.id, name: typeof b.name === "string" ? b.name : b.name.en })), mode: () => attachMode, model: "anthropic/claude-sonnet",
    tools: () => PLUGINS.filter((p) => Object.keys(p.tools).length > 0).map((p) => ({ pluginId: p.id, name: p.name, server: p.server, tools: tools.list().filter((r) => r.server === p.server) })),
  });
  if (o.helperTitle) settings.here.push({ id: "bots.helperLimit", section: "levels", title: o.helperTitle, apps: ["moss", "moss-code"], kind: "number", min: 1, max: 200, value: 60, belongs: "computer", change: "yes" });
  for (const p of PLUGINS) tools.declare(p.server, { ...p.tools } as Record<string, "preload" | "on-demand">);
  for (const v of TOOL_VALUES) {
    if (v.availability !== undefined) tools.setAvailability(v.server, v.tool, v.availability);
    if (v.permission !== undefined) tools.setPermission(v.server, v.tool, v.permission);
  }

  /** Each bot's routines, changed by `routine.edit`, and their instructions. */
  const routines = new Map<string, RoutineView[]>();
  const routineText = new Map<string, string>();
  /** How many keys each routine's address was given. */
  const hookKeys = new Map<string, number>();
  /** What a plugin's trigger waits for, by routine (`o.routineTriggers`). */
  const routineTriggers = new Map(Object.entries(o.routineTriggers ?? {}));
  const routinesFor = (bot: string): RoutineView[] => {
    if (!routines.has(bot)) routines.set(bot, routinesOf(bot, now).map((r, i) => (i === 0 && o.routineOn !== undefined ? { ...r, computer: o.routineOn } : r)));
    const rows = routines.get(bot)!;
    for (const row of rows) {
      const trigger = routineTriggers.get(row.id);
      if (trigger !== undefined) row.triggers = [{ type: trigger.type, summary: trigger.title }];
    }
    return rows;
  };
  /** Each bot's conversation, as its main session's events. */
  const talk = new Map<string, Record<string, unknown>[]>();
  const pages = new ConnectorPage();
  const say = (bot: string, e: Record<string, unknown>): Record<string, unknown> => {
    const v = bots.get(bot)!;
    const events = talk.get(bot) ?? [];
    const full = { seq: events.length + 1, sessionId: v.mainSession, ts: Date.now(), threadId: "main", ...e };
    events.push(full);
    talk.set(bot, events);
    for (const k of conns.values()) if (k.attached.has(v.mainSession)) write(k, { jsonrpc: "2.0", method: "event", params: full });
    return full;
  };
  const setTalk = (bot: string, events: Record<string, unknown>[]): void => {
    const v = bots.get(bot)!;
    talk.set(bot, events.map((e) => ({ sessionId: v.mainSession, threadId: "main", ...e })));
  };
  const hear = (bot: string, e: Record<string, unknown>): void => {
    const v = bots.get(bot)!;
    const full = { sessionId: v.mainSession, threadId: "main", ...e };
    for (const k of conns.values()) if (k.attached.has(v.mainSession)) write(k, { jsonrpc: "2.0", method: "event", params: full });
  };
  let order: { pinned: string[]; others?: string[] } = { pinned: [] };
  const summaries = new Map<string, { id: string; last?: { text: string; from: "user" | "bot" | "note"; at: number }; unread: boolean }>();
  for (const b of readme ? README_BOTS : o.world === "strip" ? STRIP_BOTS : BOTS) {
    const v = await bots.create({ name: b.name, ...(b.face !== undefined ? { face: b.face } : {}), ...(b.model !== undefined ? { model: b.model } : {}), ...(b.effort !== undefined ? { effort: b.effort } : {}), ...(b.instructions !== undefined ? { instructions: b.instructions } : {}) }, { kind: "user" });
    if (o.names?.[v.id] !== undefined) await bots.edit(v.id, { name: o.names[v.id]! });
    const session = v.mainSession;
    const events: Record<string, unknown>[] = [];
    const start = now - b.ago * 60_000 - b.talk.length * 90_000;
    b.talk.forEach(([who, text, files], i) => {
      const ts = start + (i + 1) * 90_000;
      events.push(who === "user"
        ? { type: "user_message", seq: i + 1, sessionId: session, ts, threadId: "main", text: files !== undefined ? `${text} [File #1]` : text, clientName: "MOSS", ...(files !== undefined ? { files: files.map((f, n) => ({ n: n + 1, path: `/Users/someone/Documents/${f}` })) } : {}) }
        : { type: "assistant_message", seq: i + 1, sessionId: session, ts, threadId: "main", text });
    });
    if (o.longTalk?.bot === v.id) {
      events.length = 0;
      const n = o.longTalk.messages;
      for (let i = 0; i < n; i++) {
        const ts = now - (n - i) * 1_000;
        events.push(i % 2 === 0
          ? { type: "user_message", seq: i + 1, sessionId: session, ts, threadId: "main", text: o.longTalk.text?.(i) ?? `Long message ${i + 1}`, clientName: "MOSS" }
          : { type: "assistant_message", seq: i + 1, sessionId: session, ts, threadId: "main", text: o.longTalk.text?.(i) ?? `Long message ${i + 1}` });
      }
      for (let i = 0; i < (o.longTalk.calls ?? 0); i++) {
        const at = { sessionId: session, ts: Date.now(), threadId: "main", callId: `long_${i}` };
        events.push({ type: "tool_call", seq: n + 2 * i + 1, ...at, name: "computer", argsJson: "{}" }, { type: "tool_result", seq: n + 2 * i + 2, ...at, output: "ok", isError: false });
      }
    }
    talk.set(v.id, events);
    const lastTalk = b.talk[b.talk.length - 1];
    summaries.set(v.id, { id: v.id, ...(lastTalk !== undefined ? { last: { text: lastTalk[1].replace(/^#+ /, ""), from: lastTalk[0], at: now - b.ago * 60_000 } } : {}), unread: b.unread === true });
    feed.set({ subject: { kind: "bots", id: v.id }, state: b.mood, name: b.name, ...(b.tool !== undefined ? { tool: b.tool } : {}), since: now - b.ago * 60_000 });
  }
  // Juniper's browser publishes a live picture of its tab.
  let pictureId: string | undefined;
  if (o.picturePng !== undefined) {
    const pub = pictures.publish({ session: "bot:juniper", kind: "bots", bot: "juniper", pluginId: "moss/browser", tool: "mcp__moss__Browser", callId: "call_1", declares: true, open: true }, { format: "png", width: 1280, height: 800 });
    pub.frame(o.picturePng);
    pictureId = pub.id;
  }
  const cards = new Map<string, Card>((o.noCards === true ? [] : readme ? readmeCardsAt(now) : cardsAt(now, o.thirdCard === true, o.longCard === true)).map((c) => [c.id, c]));
  const routedOf = (c: Card) => ({ id: c.id, ...(c.session !== undefined ? { session: c.session } : {}), ...(c.bot !== undefined ? { bot: c.bot } : {}), ...(personsCard(c) ? { own: true as const, ...(c.kind === "change" && c.change === "device-add" ? { pairing: true as const } : {}) } : {}) });
  const cardNow = new Map([...cards.keys()].map((id) => [id, id] as const));
  const cardSeen = new Set(cards.keys());
  let cardGen = 0;
  for (const c of cards.values()) router.pending(routedOf(c));
  const raiseCard = (card: Card): void => {
    cards.set(card.id, card);
    router.pending(routedOf(card));
    event("approvals", { type: "card_requested", card });
  };
  /** The renders' pairing (`pairCard`): the other device is in and the engine's add card is raised, or (`done`) the device is already paired. */
  const pairSteps = (pairingId: string, name: string, done = false): void => {
    // The last pairing's card and device are put away, so each scene starts from the same Settings.
    if (pairCardId !== undefined && cards.has(pairCardId)) { cards.delete(pairCardId); router.resolved(pairCardId); event("approvals", { type: "card_resolved", id: pairCardId, outcome: "denied", option: "deny" }); }
    pairCardId = `card_pair_${++pairCount}`;
    const cardId = pairCardId;
    pairedName = undefined;
    setTimeout(() => {
      if (done) {
        pairedName = name;
        event("devices", { type: "pairing_changed", pairingId, step: "done" });
        event("devices", { type: "device_changed", device: { id: "devphone000000000002", name, kind: "phone" } });
        return;
      }
      event("devices", { type: "pairing_changed", pairingId, step: "words", peerName: name });
      raiseCard(sealedCard({
        id: cardId, kind: "change", change: "device-add", computer: null, origin: "user", issuedAt: Date.now(), expiresAt: null,
        fields: {
          title: { type: "text", text: "Add this device?" },
          what: { type: "text", text: `${ADD_CARD_WORDS_LEAD}apple river lantern cobalt` },
          detail: { type: "rows", rows: [{ label: ADD_CARD_ROW_LABELS.name, value: name, name: true }, { label: ADD_CARD_ROW_LABELS.kind, value: "phone" }, { label: ADD_CARD_ROW_LABELS.joins, value: "Studio", name: true }] },
        },
        options: [{ id: "deny", kind: "deny", label: "Don't add" }, { id: "approve", kind: "approve", label: "Add" }],
      } as never));
    }, 150);
  };

  const conns = new Map<number, Conn>();
  let nextConn = 1;
  let nextReq = 1;
  const waiting = new Map<number, (v: unknown) => void>();

  const write = (c: Conn, msg: unknown) => { if (!c.socket.destroyed) c.socket.write(encodeLine(msg)); };
  const event = (area: string, e: Record<string, unknown>) => {
    for (const c of conns.values()) if (c.authed && c.areas.has(area)) write(c, { jsonrpc: "2.0", method: "core.event", params: { ts: Date.now(), ...e } });
  };
  router.watch((ch) => event("surfaces", { type: "card_placed", card: ch.card, place: ch.place, ...(ch.before !== undefined ? { before: ch.before } : {}) }));
  feed.watch("bots", { kind: "user" }, (a) => event("activity", { type: "activity_changed", activity: a }));

  const notServed = (method: string) => new RpcError(-32601, `${method} is not served yet`);
  const piece = (p: FakePiece, method: string) => { if (drop.has(p)) throw notServed(method); };
  const failing = new Map(Object.entries(o.failFirst ?? {}));
  const failFirst = (method: string) => { const n = failing.get(method) ?? 0; if (n > 0) { failing.set(method, n - 1); throw new RpcError(-32603, `${method}: the engine is not ready`); } };

  async function serve(c: Conn, method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === "protocol.prove") {
      const nonce = String(params.nonce ?? "");
      const pid = o.peerPid?.() ?? process.pid;
      return { proof: createHmac("sha256", token).update(`moss-daemon-proof\0${nonce}\0${pid}`).digest("base64url"), pid };
    }
    if (method === "protocol.hello") {
      if (params.token !== token) throw new RpcError(-32001, "bad token");
      const surface = (params.surface ?? "code") as Surface;
      if (params.role !== "app") throw new RpcError(MOSS_ERR.SURFACE_REFUSED, "surface refused", { reason: "not-app", surface });
      const release = typeof params.release === "string" ? params.release : undefined;
      const standing = o.release !== undefined && release !== undefined ? releaseStanding(o.release, release) : "same";
      if (standing === "behind") throw new RpcError(MOSS_ERR.RELEASE_REFUSED, "release refused", { standing: "behind", engine: o.release, client: release, needs: o.release });
      c.authed = true;
      c.surface = surface;
      c.ahead = standing === "ahead";
      return {
        ok: true, serverVersion: "0.124.0", protocolVersion: 1, caller: { kind: "user", client: "app" }, device: FAKE_DEVICE, features: [],
        surface, mount: SURFACE_MOUNTS[surface], ...(release !== undefined ? { release: { standing, engine: o.release ?? release } } : {}),
      };
    }
    if (!c.authed) throw new RpcError(-32002, "say hello first");
    // An app ahead of the engine: the release door and nothing else (the real engine's rule, RELEASE_DOOR_METHODS).
    if (cloud !== undefined) {
      const mine = params.id === "moss/model-moss-cloud", name = cloud === "cloud-out" ? {} : { account: "Sam" };
      if (method === "setup.state" && o.guide !== undefined) return cloud === "cloud-on" ? { ready: true, missing: [], providers: ["moss-cloud"], default: { model: o.guide.model, source: "chosen", effort: o.guide.effort }, dismissed: false } : { ready: false, missing: ["provider"], providers: [], dismissed: false };
      if (method === "account.status") return cloud === "cloud-out" ? { signedIn: false } : account;
      if (method === "plugin.auth.list" && cloud === "cloud-google" && params.id === "moss/model-vertex-anthropic") return { auth: [{ index: 0, method: "api-key", secret: "gcp-service-account", state: "signed-out" }, { index: 1, method: "custom", secret: "savedKey", name: "The key saved for Google Vertex AI", state: "signed-out" }] };
      if (method === "plugin.auth.list" && mine) return { auth: [{ index: 0, method: "core", state: cloud === "cloud-on" ? "signed-in" : "signed-out", ...name }] };
      if (method === "plugin.auth.signIn" && mine) return { state: "refreshing" };
      if (method === "usage.plans") return { readings: [{ source: "moss-cloud", computer: "Studio", plan: "Free", window: "other@1440", usedPercent: 62, readAt: now, resetsAt: Math.ceil(now / 86_400_000) * 86_400_000, ...(o.language === "ja" ? { note: "Today’s share is smaller because many people use MOSS Cloud." } : {}) }] };
    }
    if (o.guide !== undefined) {
      const own = o.guide.plugins.find((p) => p.id === params.id);
      if (method === "setup.state") return { ready: true, missing: [], providers: [o.guide.added], default: { model: o.guide.model, source: "chosen", effort: o.guide.effort }, dismissed: false };
      if (method === "point.list") return { points: [{ name: "models", occupants: o.guide.plugins.map((p) => ({ pluginId: p.id })) }] };
      if (method === "plugin.get" && own !== undefined) return { plugin: { id: own.id, name: own.name, manifest: { contributes: { models: [{ name: own.name, provider: own.provider, auth: own.auth.map(() => (own.help === undefined ? {} : { help: own.help })) }] } } } };
      if (method === "plugin.auth.list" && own !== undefined) return { auth: own.auth.map((m, index) => ({ index, method: m, state: own.provider === o.guide!.added ? "signed-in" : "signed-out" })) };
    }
    if (c.ahead === true && !(RELEASE_DOOR_METHODS as readonly string[]).includes(method)) throw new RpcError(MOSS_ERR.RELEASE_REFUSED, `${method}: an app ahead of the engine has the release door only`);
    if (method === "update.status") {
      const idle = o.updateIdle?.() ?? true;
      return { idle, busy: idle ? [] : ["a turn"] };
    }
    if (method === "update.apply") return { at: (o.updateIdle?.() ?? true) ? "now" : "when-idle" };
    if (method === "pair.exiting") {
      if ((params as { reason?: string }).reason === "update" && !(o.updateIdle?.() ?? true)) throw new RpcError(-32010, "not idle for the update", { code: "update_not_ready" });
      return { ok: true };
    }
    if (method === "release.bring") {
      const p = params as { release: string; bundlePath: string; now?: boolean };
      return { state: o.bring?.(p) ?? (p.now === true ? "switching" : "waiting") };
    }
    if (method !== "events.subscribe") failFirst(method);
    switch (method) {
      case "events.subscribe":
        for (const a of (params.areas as string[]) ?? []) c.areas.add(a);
        return { ok: true };
      case "session.list":
        return { sessions: coding.sessions };
      case "agent.backends":
        return { backends: coding.backends };
      case "secret.pending":
        return { prompts: o.privateCard ? [{ request: "dc17303e-9097-4657-b9b5-e428853bf249", bot: "juniper", name: "FORECAST_KEY", replacing: false,
          purpose: o.language === "ja" ? "Juniper が朝のまとめで天気予報を確認するためにキーを必要としています。" : "Juniper needs your weather key to add the forecast to your morning summary." }] : [] };
      case "bot.records":
        piece("bots", method);
        return { bots: bots.list() };
      case "bot.summaries":
        piece("bots", method);
        return { summaries: [...summaries.values()] };
      case "bot.conversation": {
        piece("bots", method);
        const id = String(params.id);
        const v = bots.get(id);
        if (v === undefined) throw new RpcError(-32004, `no bot ${id}`);
        if (o.unread?.includes(id)) throw new RpcError(-32000, "the conversation can't be read now");
        // Pages as the engine's do: the `limit` events before `before` (a seq), newest last, and whether any is older.
        const all = talk.get(id) ?? [];
        const before = typeof params.before === "number" ? params.before : Number.POSITIVE_INFINITY;
        const limit = typeof params.limit === "number" ? params.limit : 100;
        const upTo = all.filter((e) => (e.seq as number) < before);
        const page = upTo.slice(Math.max(0, upTo.length - limit));
        return { session: v.mainSession, events: page, hasMore: upTo.length > page.length };
      }
      case "bot.create": {
        piece("bots", method);
        const v = await bots.create({ name: String(params.name), ...(typeof params.instructions === "string" ? { instructions: params.instructions } : {}), ...(params.face !== undefined ? { face: BotFaceInput.parse(params.face) } : {}), ...(typeof params.model === "string" ? { model: params.model } : {}) }, { kind: "user" });
        talk.set(v.id, []);
        summaries.set(v.id, { id: v.id, unread: false });
        feed.set({ subject: { kind: "bots", id: v.id }, state: "idle", name: String(params.name), since: Date.now() });
        event("bots", { type: "bot_record_changed", bot: v });
        return { bot: v };
      }
      case "bot.order": return { order };
      case "bot.setOrder": {
        order = params.order as typeof order;
        event("bots", { type: "bot_order_changed", order });
        return { order };
      }
      case "bot.markRead": {
        piece("bots", method);
        const s = summaries.get(String(params.id));
        if (s !== undefined) s.unread = false;
        return { ok: true };
      }
      case "activity.list":
        piece("activity", method);
        return { activity: feed.list("bots", { kind: "user" }) };
      case "routine.list":
        piece("routines", method);
        return { routines: routinesFor(String(params.bot ?? "")), ...(o.routinesAway === undefined ? {} : { away: o.routinesAway }) };
      case "routine.starts":
        if (o.routineStarts === undefined) throw new RpcError(-32601, "unknown method: routine.starts");
        return o.routineStarts;
      case "routine.get": {
        piece("routines", method);
        const r = routinesFor(String(params.bot)).find((x) => x.id === params.id);
        if (r === undefined) throw new RpcError(-32004, `no routine ${String(params.id)} of this bot on this environment`);
        return { routine: r, instructions: routineText.get(r.id) ?? `What ${r.name} does.\n`, ...(routineTriggers.has(r.id) ? { trigger: routineTriggers.get(r.id) } : {}), ...(o.routineHooks?.[r.id] === undefined ? {} : { webhook: { ...o.routineHooks[r.id], ...(hookKeys.has(r.id) ? { keyGiven: true } : {}) } }) };
      }
      case "routine.webhookKey": {
        piece("routines", method);
        const id = String(params.id), url = o.routineHooks?.[id]?.url;
        if (url === undefined) throw new RpcError(-32600, "it has no address yet");
        if (hookKeys.has(id) && params.rotate !== true) throw new RpcError(-32600, "the key was shown once already");
        hookKeys.set(id, (hookKeys.get(id) ?? 0) + 1);
        return { url, key: `made-up-${hookKeys.get(id)}` };
      }
      case "routine.runNow": {
        piece("routines", method);
        const r = [...routines.values()].flat().find((x) => x.id === params.id);
        if (r === undefined) throw new RpcError(-32004, `no routine ${String(params.id)} on this environment`);
        if (r.state !== "active") throw new RpcError(-32600, `the routine ${r.id} is ${r.state}`);
        return { session: `s_side_${r.id}` };
      }
      case "routine.remove": {
        piece("routines", method);
        const list = routinesFor(String(params.bot)), i = list.findIndex((x) => x.id === params.id);
        if (i < 0) throw new RpcError(-32004, `no routine ${String(params.id)} of this bot on this environment`);
        list.splice(i, 1);
        return {};
      }
      case "routine.create": {
        piece("routines", method);
        const p = params as { bot: string; name: string; schedule?: string; trigger?: { type: string; fields: Record<string, string> }; instructions: string; thread?: "main" | "fork" | "new" }, list = routinesFor(p.bot);
        const start = o.routineStarts?.starts.find((s) => s.type === p.trigger?.type && s.connect === undefined);
        if (o.routineStarts === undefined ? p.schedule === undefined : (p.schedule === undefined) === (p.trigger === undefined)) throw new RpcError(-32602, "a routine has one start: a schedule or a trigger");
        if (p.trigger !== undefined && start === undefined) throw new RpcError(-32600, `nothing on this environment starts a routine by "${p.trigger.type}"`);
        if (p.trigger?.fields.every === "1m") throw new RpcError(-32602, "MOSS looks every 10 minutes at the closest, and once a day at least");
        if (p.schedule !== undefined && !/^(every \d+[smhd]|in \d+[smhd]|at (?:\S+Z|\d{4}-\d\d-\d\d \d\d:\d\d)|(\S+ ){4}\S+)$/.test(p.schedule)) throw new RpcError(-32602, `the schedule doesn't read: "${p.schedule}"`);
        const id = `${p.bot}-made-${list.length}`;
        const r = { ...list[0]!, id, name: p.name, state: "active" as const, triggers: [start === undefined ? { type: "schedule", summary: p.schedule! } : { type: start.type, summary: start.title }] };
        if (start !== undefined && start.type !== "webhook") routineTriggers.set(id, { type: start.type, title: start.title, form: start.form, fields: p.trigger!.fields });
        for (const k of ["lately", "once", "nextRunAt", "pausedWhy", "chat"] as const) delete (r as Record<string, unknown>)[k];
        r.thread = p.thread ?? "fork";
        list.push(r);
        routineText.set(id, `${p.instructions}\n`);
        return { routine: r };
      }
      case "routine.edit": {
        piece("routines", method);
        const list = routinesFor(String(params.bot));
        const i = list.findIndex((x) => x.id === params.id);
        if (i < 0) throw new RpcError(-32004, `no routine ${String(params.id)} of this bot on this environment`);
        const patch = params.patch as { name?: string; schedule?: string; instructions?: string; paused?: boolean; thread?: string; trigger?: { type: string; fields: Record<string, string> } };
        if (patch.trigger !== undefined) {
          const had = routineTriggers.get(String(params.id));
          if (had?.type !== patch.trigger.type) throw new RpcError(-32600, "what starts the routine has changed meanwhile; open it again");
          if (patch.trigger.fields.every === "1m") throw new RpcError(-32602, "MOSS looks every 2 minutes at the closest, and once a day at least");
          routineTriggers.set(String(params.id), { ...had, fields: Object.fromEntries(Object.entries({ ...had.fields, ...patch.trigger.fields }).filter(([, v]) => v !== "")) });
        }
        if (patch.schedule !== undefined && !/^(every \d+[smhd]|in \d+[smhd]|at (?:\S+Z|\d{4}-\d\d-\d\d \d\d:\d\d)|(\S+ ){4}\S+)$/.test(patch.schedule)) throw new RpcError(-32602, `the schedule doesn't read: "${patch.schedule}"`);
        const r = { ...list[i]! };
        if (patch.name !== undefined) r.name = patch.name;
        if (patch.thread !== undefined) r.thread = patch.thread;
        if (patch.schedule !== undefined) r.triggers = [{ type: "schedule", summary: patch.schedule }, ...r.triggers.filter((t) => t.type !== "schedule")];
        // One that runs once has a new moment: it is on again, also after it was skipped.
        const moment = /^at (\S+Z|\d{4}-\d\d-\d\d \d\d:\d\d)$/.exec(patch.schedule ?? "");
        if (patch.schedule !== undefined) { delete r.once; delete r.pausedWhy; delete r.nextRunAt; }
        if (moment !== null) Object.assign(r, { once: true, state: "active", nextRunAt: Date.parse(moment[1]!.replace(" ", "T")) });
        if (patch.instructions !== undefined) routineText.set(r.id, `${patch.instructions}\n`);
        if (patch.paused === true) r.state = "paused";
        if (patch.paused === false && r.state === "paused") r.state = "active";
        list[i] = r;
        return { routine: r };
      }
      case "bot.home": {
        const files = MEMORY[String(params.bot)] ?? {};
        if (params.path === "") return { entries: [{ name: "memory", folder: true }] };
        if (params.path === "memory") return { entries: Object.keys(files).map(name => ({ name, folder: false })) };
        const text = files[String(params.path).slice("memory/".length)];
        if (text === undefined) throw new RpcError(-32004, "No file.");
        return { text };
      }
      case "memory.list": {
        const files = MEMORY[String(params.bot)];
        if (files === undefined) return { entries: [] };
        return { entries: Object.entries(files).map(([path, text]) => ({ path, size: Buffer.byteLength(text), modifiedAt: now - 3_600_000 })) };
      }
      case "memory.read": {
        const text = MEMORY[String(params.bot)]?.[String(params.path)];
        if (text === undefined) throw new RpcError(-32004, `no memory file ${String(params.path)}`);
        return { text };
      }
      case "notices.seen": case "notices.dismiss": {
        if (o.notices === undefined) throw notServed(method);
        const which = o.notices.filter((n) => params.id === undefined || n.id === params.id);
        event("app", { type: "notice_changed", notices: which.map((n) => ({ ...n, seen: true })), ...(method === "notices.dismiss" ? { gone: true } : {}) });
        return {};
      }
      case "picture.list":
        piece("pictures", method);
        return { pictures: pictures.list("bots", { kind: "user" }, typeof params.bot === "string" ? { bot: params.bot } : {}) };
      case "picture.open": {
        piece("pictures", method);
        const id = String(params.id);
        const reader = pictures.open(id, { kind: "user" });
        const stream = `st_${randomBytes(6).toString("hex")}`;
        let seq = 0;
        const send = () => {
          const bytes = reader.latest();
          if (bytes !== undefined) write(c, { jsonrpc: "2.0", method: "picture.frame", params: { stream, seq: seq++, format: "png", width: 1280, height: 800, data: Buffer.from(bytes).toString("base64"), at: Date.now() } });
        };
        // As the real engine does: the latest frame goes out at once, before this call's own answer reaches the window.
        send();
        c.streams.set(stream, setInterval(send, o.frameMs ?? 1_000));
        return { stream };
      }
      case "picture.close": {
        const t = c.streams.get(String(params.stream));
        if (t !== undefined) clearInterval(t);
        c.streams.delete(String(params.stream));
        return { ok: true };
      }
      case "card.list": {
        const first = beforeList;
        beforeList = undefined;
        first?.();
        return { cards: [...cards.values()] };
      }
      case "card.placement":
        piece("router", method);
        return { placements: router.list() };
      case "presence.report":
        piece("router", method);
        if (c.surface !== "moss" && c.surface !== "code") throw new RpcError(MOSS_ERR.SURFACE_REFUSED, "only a window reports presence");
        return router.report({ connId: c.id, program: c.surface }, params as never);
      case "device.programKey.set": {
        piece("keys", method);
        try {
          return await keys.register({ device: FAKE_DEVICE, program: c.surface ?? "code", publicKey: String(params.publicKey), held: params.held as never, alg: params.alg as never, signature: String(params.signature) });
        } catch (err) {
          throw new RpcError(-32602, err instanceof Error ? err.message : "invalid");
        }
      }
      case "card.answer": {
        // As the real core does for every program: no answer while computer use acts on this computer.
        if (actingNow) return { accepted: false, reason: "computer use is acting right now" };
        const card = cards.get(String(params.id));
        if (card === undefined) return { accepted: false, reason: "no such card" };
        if (params.hash !== card.hash) return { accepted: false, reason: "the card changed" };
        const option = String(params.option);
        if (!card.options.some((x) => x.id === option)) return { accepted: false, reason: "no such option" };
        const proof = params.proof as { via?: string; device?: string; at?: number; signature?: string; program?: string };
        // As lane RT's engine does: a proof that names its program verifies with that program's key alone. The fake also
        // holds it to the connection's own program (no press forwarded between programs).
        const program = c.surface ?? "code";
        if (proof?.via !== "device" || proof.device !== FAKE_DEVICE || typeof proof.at !== "number" || typeof proof.signature !== "string") return { accepted: false, reason: "no device proof" };
        if (proof.program !== program) return { accepted: false, reason: "the proof doesn't name this program" };
        const input = programCardAnswerSigningInput({ program, id: card.id, hash: card.hash, option, at: proof.at, ...(Array.isArray(params.children) ? { children: params.children as string[] } : {}) });
        const ok = await keys.verify(FAKE_DEVICE, program, new TextEncoder().encode(input), new Uint8Array(Buffer.from(proof.signature, "base64")));
        if (!ok) return { accepted: false, reason: "the signature isn't this program's" };
        if (!router.mayPress(card.id, { kind: "window", program: program === "host" ? "code" : program, window: "main" })) return { accepted: false, reason: "the card isn't placed there" };
        cards.delete(card.id);
        router.resolved(card.id);
        answered.push({ id: card.id, option, program });
        event("approvals", { type: "card_resolved", id: card.id, outcome: card.options.find((x) => x.id === option)?.kind === "approve" ? "approved" : "denied", option });
        return { accepted: true };
      }
      case "computer.acting":
        return { running: false };
      case "release.record":
        return { ok: true };
      case "command.run":
        return { result: null };
      // MOSS Screen's two macOS grants, as a Mac that hasn't allowed either answers (`screen.permissions`, and `screen.ask`, whose prompt this world never raises).
      case "screen.permissions":
      case "screen.ask":
        return { available: true, screenRecording: false, accessibility: false };
      // The voice point and its plugin's held command, as MOSS Voice declares them (the talk command MOSS derives).
      case "point.active.list":
        return { points: [{ point: "moss.voice.modes", title: "Voice", declaredBy: "moss/voice", fillers: [{ pluginId: "moss/voice", entryId: "moss-voice", name: "MOSS Voice" }], active: { pluginId: "moss/voice", entryId: "moss-voice" } }] };
      case "command.list":
        return { commands: [{ name: "moss.push-to-talk", pluginId: "moss/voice", description: "Hold to talk", key: "ctrl+shift+space", hold: true }] };
      case "user.send": {
        const to = params.to as { bot?: string };
        const id = to?.bot;
        const v = id !== undefined ? bots.get(id) : undefined;
        if (v === undefined) throw new RpcError(-32004, "no such bot");
        // The real engine's refusal of a file: -32602 with its own plain sentence and `data.code` (spec §6, `file_reference_invalid`).
        const files = params.files as { path: string }[] | undefined;
        if (files !== undefined && files.length > 10) throw new RpcError(-32602, `A message can carry at most 10 files; you picked ${files.length}.`, { code: "file_reference_invalid" });
        const events = talk.get(v.id) ?? [];
        const e = { type: "user_message", seq: events.length + 1, sessionId: v.mainSession, ts: Date.now(), threadId: "main", text: String(params.text), clientName: "MOSS", message: `m${events.length + 1}-aaaaa`, ...(typeof params.replyTo === "string" ? { replyTo: { message: params.replyTo, thread: params.replyTo, ...(params.replyOn !== undefined ? { on: params.replyOn } : {}) } } : {}) };
        events.push(e);
        talk.set(v.id, events);
        for (const k of conns.values()) if (k.attached.has(v.mainSession)) write(k, { jsonrpc: "2.0", method: "event", params: e });
        return { seq: e.seq };
      }
      case "session.react": {
        const bot = [...talk.keys()].find((b) => bots.get(b)?.mainSession === params.id), on = bot === undefined ? undefined : (talk.get(bot) ?? []).find((x) => x.message === params.message);
        if (bot === undefined || on === undefined) throw new RpcError(-32004, "no such message");
        say(bot, { type: "message_reaction", message: params.message, of: on.seq, by: "person", ...(params.piece !== undefined && params.piece !== "0" ? { piece: params.piece } : {}), emoji: params.emoji });
        return { seq: (talk.get(bot) ?? []).length };
      }
      case "mcpApp.open": return pages.service.open(String(params.session), String(params.callId));
      case "mcpApp.request": return pages.service.request(String(params.session), String(params.callId), params.message, params.pressed === true);
      case "session.thread": {
        const events = [...talk.entries()].find(([b]) => bots.get(b)?.mainSession === params.id)?.[1] ?? [];
        const rootOf = (x: Record<string, unknown> | undefined): unknown => (x?.replyTo as { thread?: string } | undefined)?.thread ?? x?.message;
        const thread = rootOf(events.find((x) => x.message === params.message));
        if (thread === undefined) throw new RpcError(-32004, "no such message");
        return { thread, events: events.filter((x) => rootOf(x) === thread), more: false };
      }
      case "session.answer": {
        // A question waits when its `question_asked` has no `question_resolved` yet; the first answer wins.
        const bot = [...talk.keys()].find((b) => bots.get(b)?.mainSession === params.id);
        const events = bot === undefined ? [] : talk.get(bot) ?? [];
        const asked = events.find((x) => x.type === "question_asked" && x.callId === params.callId);
        if (bot === undefined || asked === undefined || events.some((x) => x.type === "question_resolved" && x.callId === params.callId)) throw new RpcError(-32004, `no question ${String(params.callId)} is waiting`, { code: "not_found" });
        say(bot, { type: "question_resolved", callId: params.callId, answers: params.skipped === true ? {} : params.answers, ...(params.notes !== undefined ? { notes: params.notes } : {}), ...(params.skipped === true ? { skipped: true } : {}), by: "user", toBot: true });
        // The answer (or the skip) reaches the bot as a message from the person, as the real engine does.
        const q = (asked.questions as { question?: string }[] | undefined)?.[0]?.question ?? "";
        const pick = Object.values((params.answers ?? {}) as Record<string, string>)[0] ?? "";
        say(bot, { type: "user_message", answersQuestion: params.callId, text: params.skipped === true ? `I skipped your question "${q}". Carry on without an answer.` : `My answer to your question "${q}": ${pick}` });
        return { ok: true };
      }
      // Two pages of three files.
      case "library.list": {
        if (process.env.MOSS_RENDER_SCENES?.startsWith("file-views")) {
          const items = [["Weekend.html", "page"], ["Test pattern.webm", "video"], ["Silence.wav", "sound"], ["Dot.gif", "picture"]].map(([name, kind], i) => ({
            id: "k.sample_" + i, name, kind, at: now - (i + 1) * 3_600_000, computer: "Studio", title: "Juniper", bot: { id: "juniper", name: "Juniper" },
          }));
          return { items, more: false, asking: false };
        }
        const all = [
          { id: "k.file_1", name: "Trip plan.pdf", kind: "document", at: now - 3_600_000, size: 1_240_000, computer: "Studio", title: "Juniper", bot: { id: "juniper", name: "Juniper" }, kept: { files: ["file_1"], bot: "Juniper" } },
          { id: "k.file_2", name: "Harbour.jpg", kind: "picture", at: now - 86_400_000, computer: "Studio", title: "Juniper", bot: { id: "juniper", name: "Juniper" }, kept: { files: ["file_2"], bot: "Juniper", attached: true } },
          { id: "o.c1.Budget.xlsx", name: "Budget.xlsx", kind: "sheet", at: now - 6 * 86_400_000, computer: "Laptop", off: true, session: "c1", title: "Plan the year" },
        ].filter((i) => i.name.toLowerCase().includes(String(params.query ?? "").toLowerCase()));
        return params.cursor === "2" ? { items: all.slice(2), more: false, asking: false } : { items: all.slice(0, 2), more: all.length > 2, ...(all.length > 2 ? { cursor: "2" } : {}), asking: false };
      }
      case "library.read":
        if (params.id === "k.sample_3") return { name: "Dot.gif", mediaType: "image/gif", dataBase64: movingDot() };
        if (params.id === "k.sample_0") {
          const text = '<!doctype html><meta name="color-scheme" content="light dark"><style>body{font:16px/1.6 system-ui;margin:9%}hr{opacity:.25}</style><h1>Weekend</h1><hr><h3>Saturday</h3>Walk along the harbour<br>Lunch at the market<h3>Sunday</h3>Take the ferry to the island';
          return params.whole ? { name: "Weekend.html", dataBase64: Buffer.from(text).toString("base64"), size: text.length } : { name: "Weekend.html", text };
        }
        if (params.id === "k.sample_1") return { name: "Test pattern.webm", mediaType: "video/webm", dataBase64: readFileSync(TEST_FILM).toString("base64") };
        if (params.id === "k.sample_2") {
          const wave = Buffer.alloc(44 + 80_000);
          wave.write("RIFF"); wave.writeUInt32LE(wave.length - 8, 4); wave.write("WAVEfmt ", 8);
          wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22); wave.writeUInt32LE(8_000, 24);
          wave.writeUInt32LE(16_000, 28); wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34); wave.write("data", 36); wave.writeUInt32LE(wave.length - 44, 40);
          return { name: "Silence.wav", mediaType: "audio/wav", dataBase64: wave.toString("base64") };
        }
        return params.id === "k.file_2" ? { name: "Harbour.jpg", dataBase64: HARBOUR, mediaType: "image/jpeg" } : { name: "Trip plan.pdf" };
      case "library.open":
        return params.id === "o.c1.Budget.xlsx" ? { name: "Budget.xlsx", why: "Laptop can't be reached." } : { name: "Trip plan.pdf", exists: true };
      case "library.preview":
        // Use the same stills as the real Library, including the fallback when the system has no film decoder.
        if (params.id === "k.sample_1") return { picture: await smallPreview(TEST_FILM) };
        if (params.id === "k.sample_3") {
          const path = join(o.home, "fake", "Dot.gif");
          writeFileSync(path, movingDot(), "base64");
          return { picture: await smallPreview(path) };
        }
        return params.id === "k.file_2" ? { picture: HARBOUR } : {};
      case "bot.file": {
        const file = (params.file ?? {}) as { n?: number; path?: string; library?: string };
        if (file.library === "o.c1.Budget.xlsx") return { why: "Laptop can't be reached." };
        return { ...(params.action === "place" || params.action === "near" ? { path: `/shown/${file.path ?? `file-${file.n}`}` } : {}), ...(file.n === undefined ? {} : files.get(file.n)) };
      }
      case "session.replyFileOpen":
        return { name: "file", exists: true, ...files.get(Number(params.n)) };
      case "session.compact":
      case "session.interrupt":
        return { ok: true };
      case "session.attach": {
        c.attached.add(String(params.id));
        // `since`: the events after that seq are sent again to this connection, as the engine's attach does.
        if (typeof params.since === "number") {
          for (const [bot, evs] of talk) {
            if (bots.get(bot)?.mainSession !== String(params.id)) continue;
            for (const ev of evs) if ((ev.seq as number) > params.since) write(c, { jsonrpc: "2.0", method: "event", params: ev });
          }
        }
        for (const [bot, call] of Object.entries(o.running ?? {})) {
          const v = bots.get(bot);
          if (v === undefined || v.mainSession !== String(params.id)) continue;
          const seq = (talk.get(bot)?.length ?? 0) + 1000;
          setTimeout(() => write(c, { jsonrpc: "2.0", method: "event", params: { type: "tool_call", seq, sessionId: v.mainSession, ts: Date.now(), threadId: "main", callId: `call_${bot}`, ...call } }), 300);
          // The words the engine says for it (`turn_step`), after it.
          setTimeout(() => write(c, { jsonrpc: "2.0", method: "event", params: { type: "turn_step", seq, sessionId: v.mainSession, ts: Date.now(), text: call.step ?? stepOfTool(call.name, call.argsJson, call.displayTitle) } }), 300);
        }
        return { lastSeq: 0 };
      }
      case "session.detach":
        c.attached.delete(String(params.id));
        return { ok: true };
      case "plugin.review":
        return { state: "idle", pluginId: "deck", model: "anthropic/claude-haiku-5-5" };
      case "plugin.ui":
        return { plugins: [] };
      case "plugin.update":
        return params.list === true ? { updated: [], offered: [{ id: "weather-notes", from: "1.0.0", to: "1.1.0", why: "New version" }] }
          : { updated: [{ id: params.id, from: "1.0.0", to: "1.1.0" }] };
      case "plugin.list":
        // Names as the real engine sends them: a plugin's `Text` may be a table of languages (the first as one, the rest
        // as plain strings), which the window must never draw as it is (it once took the whole window down).
        return { plugins: [{ id: "moss/notifications", parent: "moss", name: "Desktop", enabled: true, state: "running", source: "bundled", labels: ["Notifier"] }, ...(o.connector?.plugins ?? []).map((p) => ({ id: p.pluginId, name: p.name, version: "1.0.0", source: "wrapped", enabled: true, state: "running", labels: ["Tools"] })), ...(o.connector?.unconnected ?? []).map((p) => ({ id: p.pluginId, name: p.name, version: "1.0.0", source: "bundled", parent: "moss", enabled: true, state: "running" })), ...(connecting === undefined ? [] : setUpServices(connecting === "connected").map((p) => ({ id: p.plugin, name: p.name, version: "1.0.0", source: "bundled", enabled: p.on, state: p.on ? "running" : "off" }))), ...(cloud === undefined ? [] : [{ id: "moss/model-moss-cloud", name: "MOSS Cloud", version: "1.0.0", source: "bundled", enabled: true, state: "running", labels: ["Model"] }]), ...(cloud === "cloud-google" ? [{ id: "moss/model-vertex-anthropic", name: "Claude on Google Cloud", version: "1.0.0", source: "bundled", enabled: true, state: "running", labels: ["Model"] }] : []), ...PLUGINS.map((p) => ({ id: p.id, name: p.id === "fish-audio" ? { en: p.name } : p.name, version: "1.0.0", source: "bundled", enabled: p.enabled && !disabled.has(p.id), state: disabled.has(p.id) ? "off" : "running", labels: p.id.startsWith("moss/model-") ? ["Model"] : p.id === "fish-audio" || p.id === "moss/voice" ? ["Voice", "Translation"] : ["Tools"] })), ...(readme ? [] : [
          { id: "moss/web", name: "Web search and fetch", version: "1.0.0", source: "bundled", enabled: true, state: "running" }, { id: "weather-notes", ...(o.place === undefined ? {} : { place: o.place }), name: "Weather notes", version: "1.0.0", source: "npm", enabled: !disabled.has("weather-notes"), state: disabled.has("weather-notes") ? "off" : "running" },
          { id: "moss/relay-cloudflare", name: "Cloudflare relay", version: "1.0.0", enabled: false, state: "off", reason: "not available in this build yet", source: "bundled", labels: ["Relay"] }])] };
      case "tool.permissions": {
        piece("tools", method);
        const rows = tools.list();
        return {
          ...(o.connector?.unconnected !== undefined ? { unconnected: o.connector.unconnected } : {}),
          plugins: [...(o.connector?.plugins ?? []), ...PLUGINS.filter((p) => Object.keys(p.tools).length > 0).map((p) => ({
            pluginId: p.id, name: p.name, server: p.server,
            tools: rows.filter((r) => r.server === p.server).map((r) => ({ name: r.tool, permission: r.permission, availability: r.availability, declared: r.declared, cardRules: [] })),
          }))],
        };
      }
      case "tool.setAvailability":
        piece("tools", method);
        tools.setAvailability(String(params.server), typeof params.tool === "string" ? params.tool : undefined, params.availability as never);
        return { ok: true };
      case "tool.setPermission":
        piece("tools", method);
        if (o.connector?.plugins.some((p) => p.server === params.server)) {
          const names = Array.isArray(params.tools) ? params.tools : [params.tool];
          for (const t of o.connector.plugins.find((p) => p.server === params.server)!.tools) if (names[0] === undefined || names.includes(t.name)) t.permission = params.permission as never;
          return { ok: true };
        }
        tools.setPermission(String(params.server), typeof params.tool === "string" ? params.tool : undefined, params.permission as never);
        return { ok: true };
      case "plugin.auth.signIn":
        if (typeof params.key === "string") keyed.add(String(params.id));
        if (o.savedKey !== undefined && params.id === o.savedKey && params.index === 1) { keyed.add(o.savedKey); return { state: "signed-in" }; }
        return { state: typeof params.key === "string" ? "signed-in" : "signed-out", ...(typeof params.key === "string" ? {} : { authorizeUrl: "https://example.test/authorize" }) };
      case "plugin.auth.signOut":
        return { applied: false, card: "card_signout_000001" };
      case "library.space":
        if (o.librarySpace === undefined) throw notServed(method);
        return o.librarySpace;
      case "signins.renewHere":
        return { state: "renewed" };
      case "bot.archived":
        piece("bots", method);
        return { bots: bots.archived() };
      // The deletion lane: from an app each answers with the engine's own card, as the real engine does; nothing is deleted
      // until the person's yes there (which the fake never gives).
      case "bot.delete":
      case "session.delete":
      case "account.delete":
      case "home.erase":
        return { applied: false, card: "card_delete_00001" };
      case "bot.remove":
        piece("bots", method);
        await bots.remove(String(params.id));
        event("bots", { type: "bot_record_removed", id: String(params.id) });
        return { ok: true };
      case "bot.restore": {
        piece("bots", method);
        const v = await bots.restore(String(params.id));
        event("bots", { type: "bot_record_changed", bot: v });
        return { bot: v };
      }
      case "bot.instructions.get":
        piece("bots", method);
        return { text: bots.instructions(String(params.id)) };
      case "bot.edit": {
        piece("bots", method);
        const v = await bots.edit(String(params.id), params.patch as never);
        event("bots", { type: "bot_record_changed", bot: v });
        return { applied: true };
      }
      case "pair.quit":
        return { ok: true };
      case "notices.list":
        if (o.notices === undefined) throw notServed(method);
        return { notices: o.notices, unseen: o.notices.filter((n) => !n.seen).length };
      case "host.status":
        return o.host ?? { state: "running", crashes: 0, since: now };
      case "models.list":
        return { models: o.models ?? (readme ? README_MODELS : o.longModelsWhileFile !== undefined && existsSync(o.longModelsWhileFile) ? LONG_MODELS : MODELS), default: readme ? README_DEFAULT_MODEL : "anthropic/claude-sonnet" };
      case "plugin.install":
        return { id: "added-plugin", state: "found", card: "card_added_plugin" };
      case "account.status":
        return o.signedOutWhileFile !== undefined && existsSync(o.signedOutWhileFile) ? { signedIn: false } : account;
      case "main.get":
        return { lease: leaseNow() };
      case "plugin.connector.list":
        return { connectors: [], ...(connecting === undefined ? {} : { parts: setUpServices(connecting === "connected") }) };
      case "plugin.get": {
        if (params.id === "moss/notifications") return { plugin: { manifest: { contributes: { notifiers: [{ id: "desktop" }] } } } };
        const own = setUpServices(connecting === "connected").find((p) => p.plugin === params.id);
        return own === undefined ? {} : { plugin: { id: own.plugin, name: own.name, enabled: own.on, manifest: manifestOf(own.id) } };
      }
      case "settings.list": {
        const all = settings.list(FAKE_DEVICE, now) as { computers: { entries: unknown[] }[] };
        // The two codes of a service set up by hand, as the engine lists a plugin's fields.
        if (connecting !== undefined) for (const p of setUpServices(connecting === "connected")) for (const [key, f] of Object.entries(manifestOf(p.id).settings)) {
          all.computers[0]!.entries.push({ id: `plugin:${p.plugin}.${key}`, section: `plugin:${p.plugin}`, title: f.title, belongs: "person", change: "yes", ...(f.type === "secret" ? { kind: "secret", set: p.on } : { kind: "text", value: p.on ? "made-up-app-id" : "" }) });
        }
        all.computers[0]!.entries.push(toolType);
        return all;
      }
      case "unlock.about":
        return { card: { computer: "Delta", field: true, ...(String(params.card).startsWith(UNLOCK_KEPT) ? { kept: true } : {}), ask: "0".repeat(24), key: "A".repeat(43) } };
      case "settings.icon":
        // The person's own apps on a Mac: their own pictures, where the pictures are drawn on one.
        if (CONNECTOR_PICTURES[String(params.id).slice(CONNECTOR_ROW.length)] !== undefined) return { png: CONNECTOR_PICTURES[String(params.id).slice(CONNECTOR_ROW.length)] };
        if (String(params.id).startsWith(CONNECTOR_ROW)) return partPicture(MAC_PARTS.find((p) => `${CONNECTOR_ROW}${p.id}` === params.id)?.plugin ?? "", partIcons).then(() => ({ png: partIcons.read(String(params.id)) }));
        return { png: FAKE_APP_ICONS[String(params.id)] ?? null };
      case "settings.choices":
        if (params.list === "timeZones") return { choices: [{ value: "auto", title: "Automatic" }, { value: "Asia/Tokyo", title: "Asia/Tokyo" }] };
        if (params.list === "telemetry.preview") return { choices: [{ value: "0", title: "[]" }] };
        if (params.list === "plugin:moss/voice.listener") return { choices: listenerChoices(settings.here.find((e) => e.id === params.list)?.value, keyed) };
        if (params.list === "plugin:moss/voice.language") return { choices: [{ value: "", title: "This environment's", now: true }, { value: "de", title: "Deutsch" }, { value: "en", title: "English" }, { value: "fr", title: "Français" }] };
        if (params.list === "plugin:moss/voice.provider@juniper") return { choices: [{ value: "system", title: "This Mac" }, { value: "fish-audio", title: "Fish Audio" }] };
        if (params.list === "plugin:moss/voice.model@juniper") return { choices: [{ value: "", title: "The provider's default" }, { value: "s3-pro-free", title: "S3 Pro Free", detail: "free", help: "68 languages, not Swahili." }] };
        return { choices: [
          ...(String(params.list).startsWith("model.") ? [{ value: "auto", title: "Automatic" }] : []),
          ...((o.models ?? MODELS) as typeof MODELS).filter((m) => m.signedIn !== false).map((m) => ({ value: m.id, title: `${m.name} · ${m.providerName}` })),
        ] };
      case "settings.set": {
        const said = (entry: unknown): unknown => {
          event("computers", { type: "settings_changed", computer: String(params.computer), ids: [String(params.id)] });
          return { applied: true, entry };
        };
        if (params.id === toolType.id && (params.value === "normal" || params.value === "script")) {
          toolType.value = params.value;
          return said(toolType);
        }
        if (params.id === "computers.mode") {
          if (params.value !== "attached" && params.value !== "by-folder") throw new RpcError(-32600, "computers.mode takes attached or by-folder");
          attachMode = params.value;
          return said({ id: "computers.mode", value: attachMode, change: "yes" });
        }
        if (params.id === "browser.proxyAddress" && String(params.value).includes("@")) throw new RpcError(-32600, PROXY_SIGN_IN);
        const kept = settings.set(String(params.computer), String(params.id), params.value as never);
        if (kept === undefined) throw new RpcError(-32600, `There is no setting ${String(params.id)}`);
        return said(kept);
      }
      case "reads.list":
        return { rules: settings.rules };
      case "reads.deny": {
        const typed = String(params.rule);
        if (!/^[~/]/.test(typed)) throw new RpcError(-32602, "Type a folder or file, like ~/Private");
        settings.rules = [...settings.rules, `Read(${typed}/**)`];
        return { rules: settings.rules };
      }
      case "reads.remove":
        settings.rules = settings.rules.filter((r) => r !== params.rule);
        return { rules: settings.rules };
      case "secret.saved":
        return { secrets: settings.secrets };
      case "secret.save":
        settings.secrets = [...settings.secrets.filter((x) => x.name !== params.name), { name: String(params.name), purpose: String(params.purpose), lastUsedHere: null }];
        return { secrets: settings.secrets };
      case "secret.remove":
        settings.secrets = settings.secrets.filter((x) => x.name !== params.name);
        return { secrets: settings.secrets };
      case "notify.mutes":
        return { muted: settings.muted };
      case "notify.setMuted":
        settings.muted = [...settings.muted.filter((x) => x !== params.pluginId), ...(params.muted === true ? [String(params.pluginId)] : [])];
        return { ok: true };
      case "plugin.setEnabled":
        disabled[params.enabled === true ? "delete" : "add"](String(params.id));
        event("plugins", { type: "plugin_changed", id: String(params.id) });
        return { applied: true };
      case "plugin.setPlace":
        o.place = params.place as "attached" | "home";
        event("plugins", { type: "plugin_changed", id: String(params.id) });
        return { applied: true };
      case "plugin.remove":
        return { applied: false, card: "card_plugin_remove_01" };
      case "device.rename":
        renamed.set(String(params.id), String(params.name));
        event("devices", { type: "device_changed", device: { id: String(params.id), name: String(params.name) } });
        return { applied: true };
      case "main.set":
        return { applied: false, card: "card_main_set_0001" };
      case "account.signIn":
        if ("refuse" in signInAnswer) throw new RpcError(-32600, signInAnswer.refuse);
        return { url: signInAnswer.url };
      case "account.signOut":
        account = { signedIn: false };
        event("devices", { type: "account_changed", account });
        return { ok: true };
      case "device.list":
        return { devices: [{ id: FAKE_DEVICE, name: renamed.get(FAKE_DEVICE) ?? "Studio", kind: "desktop", isThis: true, isMain: true }, { id: "devlaptop00000000001", name: renamed.get("devlaptop00000000001") ?? "Laptop", kind: "desktop", online: true }, { id: "devphone000000000001", name: renamed.get("devphone000000000001") ?? "Phone", kind: "phone", apps: ["moss", "code"], lastSeenAt: 1_780_000_000_000 }, ...(pairedName !== undefined ? [{ id: "devphone000000000002", name: pairedName, kind: "phone", lastSeenAt: 1_780_000_100_000 }] : [])] };
      case "computer.list":
        return { computers: [{ name: "Studio", link: "self", level: "ask-risky" }, { name: "Laptop", level: "ask" },
          // With a screen to show: one environment more with two displays, and one that is off.
          ...(o.screenPicture !== undefined ? [{ name: "Mini", level: "ask" }, { name: "Office", level: "ask", state: "offline" }] : [])] };
      // Juniper at a computer, as the scene that is drawn wants it.
      case "screen.works":
      case "screen.work": {
        const how = o.computerWhileFile !== undefined && existsSync(o.computerWhileFile) ? readFileSync(o.computerWhileFile, "utf8").trim() : "";
        const now = how === "" ? undefined : {
          bot: "juniper", computer: "Studio", on: how === "browser" ? "browser" : "app", ...(how === "browser" ? { tab: "tab_9" } : { app: "Notes" }), doing: "Writing the packing list",
          ...(how === "here" ? { here: true } : {}), ...(how === "waiting" ? {} : { picture: 1 }), ...(how === "held" ? { taken: { mine: true, by: "Mac" } } : how === "other" ? { taken: { by: "iPad" } } : {}),
        };
        if (method === "screen.works") return { list: now === undefined ? [] : [now] };
        return { now: now ?? null, ...(now?.picture === undefined || params.after === 1 ? {} : { image: { number: 1, width: 1280, height: 800, data: Buffer.from(await pagePng()).toString("base64") } }) };
      }
      // Another environment's screen: one display, and a session whose downlink is a still picture (`screenPicture`), as a relayed one's is.
      case "screen.remote.displays":
        return { displays: [SCREEN] };
      case "screen.remote.watch":
        if (params.display === undefined && params.computer === "Mini") return { displays: [SCREEN, { ...SCREEN, id: 2, main: false, width: 1920, height: 1080 }] };
        return { only: SCREEN, session: "sr_fake", viewer: "fake", window: 8, mode: "stills" };
      case "screen.remote.stop":
      case "stream.write":
      case "stream.ack":
        return { ok: true };
      case "stream.open": {
        const stream = `st_${params.dir === "from" ? "down" : "up"}`;
        if (params.dir === "from" && o.screenPicture !== undefined) {
          const down = screenFrames(o.screenPicture);
          for (let at = 0; at < down.length; at += 32 * 1024) write(c, { jsonrpc: "2.0", method: "stream.event", params: { stream, type: "chunk", data: down.subarray(at, at + 32 * 1024).toString("base64") } });
        }
        return { stream };
      }
      // Pairing and removing a device, as the engine answers them for the app's own press: a code, the words, and a sealed card
      // for the add and the removal (`applied: false`).
      case "release.status":
        return { engine: { release: "0.124.0", path: "/x/moss-core", builtAt: 1_797_987_249_000, mark: "lane/x · abc1234" }, apps: [], state: "current" };
      case "cli.path.get":
        return cliPath;
      case "cli.path.set":
        cliPath = { ...cliPath, on: params.on === true, say: params.on === true ? "On. New terminal windows find moss; windows already open don't." : cliPath.say };
        return cliPath;
      case "ui.settings":
        return ui;
      case "ui.set": {
        const patch = (params.patch ?? {}) as { appearance?: unknown };
        if (patch.appearance !== undefined && patch.appearance !== "light" && patch.appearance !== "dark" && patch.appearance !== "system") throw new RpcError(-32602, "appearance is light, dark or system");
        ui = { ...ui, ...(patch.appearance !== undefined ? { appearance: patch.appearance } : {}) };
        return { applied: true };
      }
      case "device.relay.get":
        return relay;
      case "device.relay.set":
        if (params.mode === "custom" && !/^https:\/\/[^/@\s]+\/?$/.test(String(params.url ?? ""))) throw new RpcError(-32602, "a relay server's address is an https:// address with no login or query in it");
        relay = { mode: params.mode as "n0" | "off" | "custom", ...(params.mode === "custom" ? { url: String(params.url) } : {}) };
        return relay;
      case "device.pair.begin":
        if (o.pairCard === true && !(o.pairScanWhileFile && existsSync(o.pairScanWhileFile))) pairSteps("pair_host", pairCount === 1 ? "Anastasia's travelling phone with the cracked blue case, the old one" : "Pixel");
        return { pairingId: "pair_host", qr: "clover-pair:1:AAAA", code: "KQ7-M2P", expiresAt: now + 600_000 };
      case "device.pair.join":
        if (o.pairCard === true && params.code === "PAIRED") pairSteps("pair_join", "Pixel", true);
        // The other device says that this one was removed: the longest of what a pairing ends with.
        if (o.pairCard === true && params.code === "REMOVED") setTimeout(() => event("devices", { type: "pairing_changed", pairingId: "pair_join", step: "failed", reason: PAIRING_REMOVED_THERE }), 150);
        return { pairingId: "pair_join", peerName: "Studio", words: ["amber", "river", "lantern", "moss"], expiresAt: now + 600_000 };
      case "device.pair.confirm":
        return { applied: false, card: "card_pair" };
      case "device.pair.cancel":
        if (pairCardId && cards.delete(pairCardId)) {
          router.resolved(pairCardId);
          event("approvals", { type: "card_resolved", id: pairCardId, outcome: "cancelled" });
        }
        return { ok: true };
      case "device.revoke":
      case "device.leave":
      case "device.addBack":
        return { applied: false, card: "card_revoke" };
      case "plugin.auth.list":
        if (params.id === "moss/model-anthropic") return { auth: [{ index: 0, method: "api-key", state: "signed-in", ...authOrigin }] };
        if (o.savedKey !== undefined && params.id === o.savedKey) return { auth: [{ index: 0, method: "api-key", secret: "key", state: keyed.has(o.savedKey) ? "signed-in" : "signed-out" }, ...(keyed.has(o.savedKey) ? [] : [{ index: 1, method: "custom", secret: "savedKey", name: "The key saved for Google Vertex AI", state: "signed-out" }])] };
        if (params.id === "fish-audio") return { auth: [{ index: 0, method: "api-key", state: "signed-out" }] };
        if (params.id === "moss/google" && connecting === "connected") return { auth: ["Gmail", "Google Calendar", "Google Drive"].map((name, index) => ({ index, name, method: "oauth-pkce", state: index === 1 ? "signed-in" : "signed-out" })) };
        return { auth: [] };
      case "plugin.settings.get":
        if (params.id === "moss/voice") {
          return { settings: [
            { key: "voice", type: "enum", title: "Voice", scope: "bot", required: false, options: [{ value: "fish:river", title: "River (Fish Audio)" }, { value: "fish:sol", title: "Sol (Fish Audio)" }], value: "fish:river", set: true },
            { key: "silent", type: "boolean", title: "No voice for this bot", scope: "bot", required: false, value: false, set: false },
            { key: "speakReplies", type: "boolean", title: "Speak replies", scope: "account", required: false, value: true, set: false },
          ] };
        }
        if (params.id === "moss/notifications") return { settings: Object.entries(notices).map(([key, value]) => ({ key, type: "boolean", title: key, scope: "account", required: false, value, set: false })) };
        return { settings: [] };
      case "bot.pluginSettings":
        piece("bots", method);
        return { plugins: [{ pluginId: "moss/voice", name: "MOSS Voice", settings: [
          { key: "provider", type: "string", title: "Voice provider", scope: "bot", required: false, choices: true, value: "fish-audio", set: true },
          { key: "voice", type: "enum", title: "Voice", scope: "bot", required: false, options: [{ value: "fish:river", title: "River (Fish Audio)" }, { value: "fish:sol", title: "Sol (Fish Audio)" }], value: "fish:river", set: true },
          { key: "model", type: "string", title: "Voice model", scope: "bot", required: false, choices: true, value: "", set: false },
          { key: "silent", type: "boolean", title: "No voice for this bot", scope: "bot", required: false, value: false, set: false },
        ] }] };
      case "plugin.settings.set":
        if (params.id === "moss/notifications" && typeof params.key === "string" && params.key in notices && typeof params.value === "boolean") notices[params.key] = params.value;
        return { applied: true };
      default:
        throw notServed(method);
    }
  }

  const server: Server = createServer((socket) => {
    const c: Conn = { id: nextConn++, socket, authed: false, areas: new Set(), attached: new Set(), streams: new Map() };
    conns.set(c.id, c);
    const dec = new LineDecoder();
    socket.on("data", (chunk: Buffer) => {
      for (const line of dec.push(chunk)) {
        let msg: Rpc;
        try { msg = JSON.parse(line) as Rpc; } catch { continue; }
        if (msg.method === undefined && typeof msg.id === "number") { waiting.get(msg.id)?.(msg.error ?? msg.result); waiting.delete(msg.id); continue; }
        if (msg.method === undefined) continue;
        const method = msg.method;
        // Windows: a client asks the well-known pipe for its own (a rendezvous); this fake takes every connection on its one pipe, so it answers with that pipe.
        if (method === "protocol.rendezvous") { if (msg.id !== undefined) write(c, { jsonrpc: "2.0", id: msg.id, result: { pipe: endpoint, ttlMs: 5000 } }); continue; }
        const params = (msg.params ?? {}) as Record<string, unknown>;
        const { token: _t, ...shown } = params;
        log.push({ method, params: shown, conn: c.id });
        try { appendFileSync(join(o.home, "fake", "calls.jsonl"), `${JSON.stringify({ t: Date.now(), conn: c.id, method, params: shown })}\n`); } catch { /* the home went away */ }
        void serve(c, method, params).then(
          (result) => { if (msg.id !== undefined) write(c, { jsonrpc: "2.0", id: msg.id, result }); },
          (err: unknown) => {
            const e = err instanceof RpcError ? err : new RpcError(-32603, err instanceof Error ? err.message : String(err));
            if (msg.id !== undefined) write(c, { jsonrpc: "2.0", id: msg.id, error: { code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) } });
          },
        );
      }
    });
    const gone = () => {
      for (const t of c.streams.values()) clearInterval(t);
      conns.delete(c.id);
      router.dropped(c.id);
    };
    socket.on("close", gone);
    socket.on("error", gone);
  });
  await new Promise<void>((resolve) => server.listen(endpoint, resolve));
  void pictureId;

  return {
    sendPage: (bot, text, gone) => {
      const session = bots.get(bot)!.mainSession;
      if (gone !== true) pages.bind(session);
      say(bot, { type: "assistant_message", text, page: { callId: gone === true ? "call_gone" : PAGE_CALL, from: PAGE_FROM } });
    },
    home: o.home, token, endpoint, bots, feed, router, keys, say, setTalk, talkOf: (bot) => [...(talk.get(bot) ?? [])], coding, files, hear,
    calls: () => [...log],
    answered: () => [...answered],
    placements: () => router.list(),
    setActing: (acting) => { actingNow = acting; },
    setCardSet: (set) => {
      const was = connecting;
      connecting = set === "connect" || set === "connected" ? set : undefined;
      // As the engine says it when a plugin came, went or was turned on: what is open reads it again.
      if (was !== connecting) event("plugins", { type: "plugin_changed", id: "moss/google", state: connecting === "connected" ? "running" : "off" });
      cloud = set === "cloud-out" || set === "cloud-off" || set === "cloud-on" || set === "cloud-google" ? set : undefined;
      const want = new Map((cloud !== undefined || set === "none" ? [] : set === "readme" ? readmeCardsAt(now) : set === "offline" ? [noInternetCardAt(now)] : set === "retention" ? [retentionCardAt(now)] : set === "app" ? appCardsAt(now) : set === "unlock" ? unlockCardsAt(now) : set === "macos" ? questionCardsAt(now) : set === "connect" || set === "connected" ? connectCardsAt(now) : set === "wanted" || set === "wanted-plugin" ? [wantedCard(now, set)] : set === "added-plugin" ? [addedPluginCard(now)] : set === "added-two" ? addedTwoCards(now) : set === "start-model" ? [startModelCard(now)] : set === "edit-bot" ? [editBotCard(now)] : set === "proxy" || set === "bot-lan" || set === "bot-lan-edit" ? [networkCard(now, set)] : set === "agent" ? [agentCard(now)] : set === "start" || set === "start-old" || set === "invented" ? [askingCard(now, set)] : cardsAt(now, set === "three", set === "long")).map((c) => [c.id, c]));
      // A card that was resolved and is wanted again comes back under a new id (the window keeps the ids it has seen answered).
      for (const [base, id] of [...cardNow]) {
        if (want.has(base)) continue;
        cards.delete(id);
        router.resolved(id);
        event("approvals", { type: "card_resolved", id, outcome: "denied", option: "deny" });
        cardNow.delete(base);
      }
      for (const [base, c] of want) {
        if (cardNow.has(base)) continue;
        const id = cardSeen.has(base) ? `${base}_${++cardGen}` : base;
        const { hash: _hash, ...rest } = c;
        const card = id === base ? c : sealedCard({ ...rest, id } as Omit<Card, "hash">);
        cardNow.set(base, id);
        cardSeen.add(base);
        cards.set(id, card);
        router.pending(routedOf(card));
        event("approvals", { type: "card_requested", card });
      }
    },
    raise: raiseCard,
    beforeCardList: (fn) => { beforeList = fn; },
    releaseChanged: (e) => event("release", { type: "release_changed", engine: o.release ?? "0.124.0", ...e }),
    devicesEvent: (e) => event("devices", e),
    previewPair(stage) {
      if (stage === "words") { pairSteps("pair_host", "Pixel"); return; }
      if (!pairCardId || !cards.delete(pairCardId)) throw new Error("Missing fixture device card");
      router.resolved(pairCardId);
      event("approvals", { type: "card_resolved", id: pairCardId, outcome: "approved", option: "approve" });
      event("devices", { type: "pairing_changed", pairingId: "pair_host", step: "done", peerName: "Pixel" });
    },
    setLease: (l) => { lease = l; event("devices", { type: "lease_changed", lease: l }); },
    localFiles: (at) => { settings.localFiles(at); event("computers", { type: "settings_changed", computer: "Studio", ids: ["model.localFiles"] }); },
    leaseFileChanged: () => event("devices", { type: "lease_changed", lease: leaseNow() }),
    setAuthOrigin: (o, emit = false) => {
      authOrigin = o;
      if (emit) event("plugins", { type: "plugin_auth_changed", id: "moss/model-anthropic", auth: { index: 0, method: "api-key", state: "signed-in", ...o } });
    },
    setAccount: (a, emit = false) => { account = a; if (emit) event("devices", { type: "account_changed", account }); },
    setSignIn: (a) => { signInAnswer = a; },
    serve: (p) => { drop.delete(p); },
    dropAll: () => { for (const c of conns.values()) c.socket.destroy(); },
    ask: async (method, params = {}) => Promise.all([...conns.values()].filter((c) => c.authed).map((c) => new Promise((resolve) => {
      const id = nextReq++;
      waiting.set(id, resolve);
      write(c, { jsonrpc: "2.0", id, method, params });
    }))),
    close: () => new Promise<void>((resolve) => {
      for (const c of conns.values()) { for (const t of c.streams.values()) clearInterval(t); c.socket.destroy(); }
      server.close(() => resolve());
    }),
  };
}

/** A mood set in the fake feed, as the engine would on a bot's turn. */
export function setMood(e: FakeEngine, id: string, state: ActivityState, name: string): void {
  e.feed.set({ subject: { kind: "bots", id }, state, name, since: Date.now() });
}

export { botId };
