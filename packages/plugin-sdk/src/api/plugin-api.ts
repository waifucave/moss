// The plugin API (spec §5.4), as TypeScript declarations. Every host half and every component gets one `PluginApi`
// object from the plugin SDK, and nothing in it names a kind of plugin. Each capability gates a fixed set of calls
// (the catalog in `catalogs/api-calls.ts`); without the capability those calls don't exist for that plugin, so the
// members they live on are optional here. Lane B implements it at B-M2 (the plugin host); in UI layers lane E's
// runtime (`src/ui/`, E-M1) hands it over, without the parts §5.5 keeps from layers (no secrets, no data folder, no
// card answers).
//
// Limits (§5.4): arguments and results are structured-clone data. A call times out after 10 seconds unless the caller
// sets a longer limit, up to 10 minutes (tool calls, hooks, `confirm` and the keyed fetch keep their own limits), and
// a call to a stopped plugin fails at once with the reason.
//
// A host half's `console` output goes to its plugin's log, which `logs.read` reads; there is no log call. Development
// overrides (another service origin, say) are the plugin's own settings, never environment variables, which the
// plugin host doesn't pass on.
import {
  type BotView, type Caller, type CardMeta, type CommandView, type ComputerView, type MossWindow, type DeviceView, type FileStat, type HostProcess,
  type HoldTarget, type HoldView, type InstallSource, type MemoryEntry, type PlanReading, type PluginState, type RoutineRunView, type RoutineView,
  type BrowserPageReading, type BrowserPartWords, type BrowserPointArea, type Screenshot, type SessionView, type TabOwner, type TabView, type UsageRow, type Viewport, BUNDLED_ROOT_PLUGIN,
  topPluginIdOf, type ActivityState, type ActivityView, type DataKind, type PictureView, type PicturePublishMeta,
} from "@waifucave/moss-protocol";

export type { ActivityState, ActivityView };


export type Unsubscribe = () => void;

/** A plugin-API call's default limit, and the longest a caller may set. */
export const API_CALL_TIMEOUT_MS = 10_000;
export const API_CALL_MAX_TIMEOUT_MS = 600_000;
/** A plugin's synced store holds up to 1 MB (§5.4 "Storage"). */
export const SYNCED_STORE_LIMIT_BYTES = 1024 * 1024;
/** `confirm` is denied after 10 minutes unanswered (§5.4). */
export const CONFIRM_TIMEOUT_MS = 10 * 60 * 1000;

export interface CallOptions {
  /** Default 10 seconds, at most 10 minutes. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Who called and for what, handed to every command, tool and point handler (§5.4 "The caller"). */
export interface HandlerContext {
  /** Whom the call is for, as the core recorded it when it made the call (R7): for a tool call or a hook, the session
   *  that made it; never anything the plugin or the model wrote (no `_meta` caller). */
  readonly caller: Caller;
  /** The session the call is for, when it is for one (a tool call's, a hook's). */
  readonly session?: string;
  /** The computer this handler runs on. */
  readonly computer: string;
  /** Aborted when the call is cancelled, interrupted, or runs out of time. */
  readonly signal: AbortSignal;
  /** When the call runs out of time, in the shared clock's milliseconds. */
  readonly deadline: number;
  /** The plugin API bound to this call (R7): what the plugin calls through it while serving a tool call acts as that
   *  call's session, so the core's own checks (a tab's owner, a hold, the fence) apply to the session, not to the
   *  plugin. The plugin host carries the call's id with each such call and the core binds the caller from its own
   *  record of the call. In a `host` MCP server, which gets no context, the host runs each `tools/call` inside its
   *  call, so `api` calls awaited from that handler act the same way; a call from work started outside it (a timer, a
   *  `start` task) acts as the plugin. */
  readonly api: HostPluginApi;
  /** A streamed call's input, when the caller streams one (a voice's microphone audio). */
  readonly input?: AsyncIterable<unknown>;
}

/** How a plugin-API call fails: it rejects with an error whose `code` is the contract's (`held`, `not_yours`,
 *  `point_stale`, `stalled`, `fenced`, `refused`, `not_found`…, as the core's `ContractError` codes) and whose
 *  `detail`, when there is one, holds no secret. On the wire it is the JSON-RPC error's `data.code` and `data.detail`
 *  (L's question). */
export interface PluginApiError extends Error {
  readonly code: string;
  readonly detail?: Readonly<Record<string, unknown>>;
}

/** A handler: any export of `host.entry` that a manifest names (§5.3 "Every handler, adapter, custom sign-in and
 *  component is an export of host or client"). */
export type Handler<A = unknown, R = unknown> = (args: A, ctx: HandlerContext) => R | Promise<R>;

/** A handler whose caller streams its result (a model adapter's output, a voice's audio): it returns an async
 *  iterable, an async generator most simply, whose values reach the caller in order and whose return value ends it. */
export type StreamHandler<A = unknown, T = unknown, R = void> = (args: A, ctx: HandlerContext) => AsyncIterable<T> | AsyncGenerator<T, R, undefined>;

/** A handler export may also be an object of handlers, a service whose caller names the one it calls: the webhook
 *  trigger calls a `webhook.ingress` entry's `register`, `next` and `ack` (`points.call`'s `method`), and the core
 *  calls a notifier's `notify` and `clear`. A plain function is called when no method is named. */
export type HandlerObject = { readonly [method: string]: Handler<any, any> };
export type HandlerExport = Handler<any, any> | HandlerObject;

/** A `notifiers` entry's handler (§10): an object of handlers the core calls on the main computer (or where the
 *  entry's `runsOn` says), `notify` when something happens that the user hasn't seen and `clear` when they catch up.
 *  Provisional for lanes D and I. */
export interface NotifierHandler {
  notify(update: NotifierUpdate, ctx: NotifierContext): void | Promise<void>;
  /** The user caught up. `args` says with whom, as the update named it: a bot, or a coding session or an agent; what the others
   *  wait for is not seen. With none of the two, everything is. */
  clear(args: { bot?: string; session?: string } | undefined, ctx: NotifierContext): void | Promise<void>;
}

/** A notifier's context. `desktop` is the local app's notifications on the computer the notifier runs on (lane G's
 *  ask: a `runsOn: "each"` notifier reaches its own computer's app), present only for the bundled `moss` tree's
 *  notifiers; the core sends them as `app.notify`. The same calls are `PluginApi.desktop` in that tree's process. */
export interface NotifierContext extends HandlerContext {
  readonly desktop?: DesktopNotifications;
}

export interface DesktopNotifications {
  /** Shows or replaces the banner with this id, on this computer's app. `shown: false` when no app is connected here,
   *  or the core held it back: a plugin's notification never shows while an approval card waits on this computer.
   *  `silent`: no sound (the user's setting). A banner has no buttons: a click only brings the app forward. */
  show(banner: { id: string; title: string; body?: string; session?: string; urgent?: boolean; silent?: boolean }): Promise<{ shown: boolean }>;
  /** Closes one banner, or every banner this notifier showed. */
  close(id?: string): Promise<void>;
}

/** A `pill.target` entry's handler (lane G's ask): the user's own words, sent from the Dispatch pill to this entry.
 *  The pill sends only from a real key press or click (`useUserSend`). The words are the user's to this plugin; what
 *  the plugin does with them is its own, and a turn it starts with them is the plugin's (`conversation.send`), never
 *  the user's. */
export interface PillTargetHandler {
  send(args: { text: string; device?: string }, ctx: HandlerContext): void | Promise<void>;
}

/** What the core tells a notifier. It never holds a message's, a card's, a question's or a tool's text, a file or a
 *  memory: only what happened, where, and the count. `notification` is there only for `kind: "notification"`, with
 *  what a plugin's `notify.send` (or the core's own notice) asked to show. A notifier whose service is off the user's
 *  computers sends that service no content at all: waifucave push sends `{ badge: unseen }` alone. */
export interface NotifierUpdate {
  /** One more for each update on this computer. The core coalesces: while a `notify` call runs, a newer update
   *  replaces the waiting one about the same thing (the same bot or session and kind, the same plugin), so a notifier may
   *  see gaps and always ends on the latest of each (lane D's review). */
  seq: number;
  kind: "message" | "card" | "question" | "routine-result" | "agent-finished" | "notification";
  /** How many updates the user hasn't seen, as the core counts them; always sent. */
  unseen: number;
  bot?: string;
  session?: string;
  /** The kind of session this update is about, for the core's own updates: `bot` for a bot's conversation, `coding` for a
   *  coding session, `agent` for a background agent. A coding session's or an agent's update names no bot (its `unseen` is
   *  the session's own count), and the desktop notifier shows none of them: the app's own marks do. */
  sessionKind?: "bot" | "side-thread" | "agent" | "coding";
  /** The paired phones, by device id, this update is meant for: the core's choice from which phone app each is (the bot's
   *  phones for a bot's update, MOSS Code's for a coding or agent session's; a phone that recorded no app counts for either,
   *  and every phone is named when none is of that app). Absent: every phone (a plugin's notice), and always absent for a
   *  notifier that doesn't hold `devices.read`: the ids are the user's devices. A notifier that wakes phones asks its
   *  service to prefer these, never to wake only these: the service may know phones this computer doesn't. Device ids
   *  only, no content. */
  phones?: string[];
  /** When it happened, on the shared clock. */
  at: number;
  notification?: { title: string; body?: string };
  /** For `kind: "routine-result"`: whether the run failed (an error, a timeout, a refusal, stopped or cut off), so a
   *  notifier can leave out the ones that went well (lane G's `routineFailed`). */
  failed?: boolean;
  /** Who the update is from, always (#179's review): `moss` (name "MOSS") for the core's own (a message, a card, a
   *  question, a routine's result, an agent finishing, its own notices), or the plugin that called `notify.send`, by id
   *  and name (lane G's ask). `bundled` is false for a plugin outside the bundled `moss` tree: a notifier shows its
   *  notification marked as a plugin's ("Home, a plugin: …"), never as MOSS's or a bot's, so no plugin named like a
   *  bot ("Luna") speaks as one. */
  sender: { pluginId: string; name: string; bundled: boolean };
}

/** A `webhook.ingress` entry's handler (§7): an object of handlers the webhook trigger calls through `points.call`
 *  with `method`. Provisional for lanes D (the trigger) and I (the forwarder). Webhooks reach the trigger by pull:
 *  `next` waits up to `waitMs` (at most `WEBHOOK_NEXT_WAIT_MAX_MS`), and the trigger sets that call's `timeoutMs` to
 *  `waitMs` plus `WEBHOOK_NEXT_GRACE_MS`, inside the plugin API's 10-minute cap. Delivery is at least once: the
 *  trigger keeps the ids it has run, and acks or drops every delivery promptly. */
export interface WebhookIngressHandler {
  /** A webhook routine this computer holds. The trigger passes `webhookKeyHash(key)`, so the routine's key never
   *  enters an ingress plugin. `conflict`: another computer holds it, unless `takeover`. */
  register(args: { routine: string; keyHash: string; takeover?: boolean }, ctx: HandlerContext): Promise<{ url: string } | { conflict: { device: string } }>;
  /** `released: false` when another computer holds the routine, which is no error and no nack (lane I's B1). */
  unregister(args: { routine: string }, ctx: HandlerContext): Promise<{ released: boolean }>;
  /** Each routine with the deliveries the service dropped for it (a full queue, an expired one; lane I's S7), so the
   *  trigger can say runs were missed. */
  list(args: undefined, ctx: HandlerContext): Promise<{ routines: { id: string; device: string; held: boolean; dropped: number }[] }>;
  /** A long poll: up to `max` deliveries (default 16, at most 64) and `WEBHOOK_NEXT_MAX_BYTES` of bodies, waiting up
   *  to `waitMs` for the first. A body is at most `WEBHOOK_BODY_MAX_BYTES`. */
  next(args: { max?: number; waitMs?: number }, ctx: HandlerContext): Promise<{ deliveries: WebhookDelivery[] }>;
  /** Taken: the service deletes them. */
  ack(args: { ids: string[] }, ctx: HandlerContext): Promise<Record<string, never>>;
  /** Refused: the service deletes them too. */
  drop(args: { ids: string[] }, ctx: HandlerContext): Promise<Record<string, never>>;
}

export interface WebhookDelivery {
  /** Stable across repeats, so the trigger drops a delivery it has already run. */
  id: string;
  routine: string;
  /** When the service received it, for the missed-run rule (§7). */
  receivedAt: number;
  method: string;
  query: string;
  headers: [string, string][];
  ip?: string;
  body: Uint8Array;
  /** Outside text: the bot sees it marked untrusted (§7). */
  untrusted: true;
}

/** A routine's id as an ingress takes it, and the long poll's limits. */
export const WEBHOOK_ROUTINE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const WEBHOOK_NEXT_WAIT_MAX_MS = 300_000;
export const WEBHOOK_NEXT_GRACE_MS = 10_000;
export const WEBHOOK_NEXT_MAX = 64;
/** One delivery's body, and one `next`'s bodies together: 64 deliveries of 1 MiB. */
export const WEBHOOK_BODY_MAX_BYTES = 1024 * 1024;
export const WEBHOOK_NEXT_MAX_BYTES = WEBHOOK_NEXT_MAX * WEBHOOK_BODY_MAX_BYTES;

/** A `relays` entry's handler (§8.3): an object of handlers the link layer calls on each device that uses the relay.
 *  A relay plugin never touches the traffic: the core dials the endpoints it names, and everything through them stays
 *  end-to-end encrypted, so the relay sees which devices talk and how much, never what. Sync mail (§6.5) is sealed
 *  for its device before it reaches the plugin. Provisional for lane H (H-M2). */
export interface RelayHandler {
  /** Where this device reaches the relay, best first. */
  endpoints(args: undefined, ctx: HandlerContext): Promise<{ endpoints: RelayEndpoint[] }>;
  /** A relay this computer serves (the cloud computer relay): start or stop serving it here. */
  serve?(args: { on: boolean }, ctx: HandlerContext): Promise<{ endpoints: RelayEndpoint[] }>;
  /** Sync mail for a device that is never on with the sender: keep a sealed blob until `expiresAt`. */
  putMail?(args: { to: string; id: string; sealed: Uint8Array; expiresAt: number }, ctx: HandlerContext): Promise<Record<string, never>>;
  /** A device's mail, oldest first; taken mail stays until `ackMail`. `device` is the taking device's id, which the core
   *  passes (lane I's ask: a phone or a browser has no tree name). */
  takeMail?(args: { device: string; max?: number }, ctx: HandlerContext): Promise<{ mail: { id: string; sealed: Uint8Array }[] }>;
  ackMail?(args: { ids: string[] }, ctx: HandlerContext): Promise<Record<string, never>>;
}

export interface RelayEndpoint {
  /** `iroh`: an iroh relay URL; `websocket`: a relay that carries the link over WebSockets (the Cloudflare one). */
  kind: "iroh" | "websocket";
  url: string;
  region?: string;
  /** When `url` stops working (a ticket in it runs out, lane I's ask), in the shared clock's milliseconds: the core asks
   *  `endpoints()` again before then, and at once after the relay refuses it. */
  expiresAt?: number;
}

/** A `companions` entry's handler (§10): the daemon-side half of a remote client (the iOS app, the web page), called
 *  on the main. The client reaches the core on the core's own link, as a paired device with the core's fixed list of
 *  calls (`remote`, or `web` for the web page); a companion can't widen that list, and cards and their answers never
 *  pass through it. What it adds is what the client needs around the link. Provisional for lanes H and I. */
export interface CompanionHandler {
  /** A paired device of this companion came online or went away. */
  presence(args: { device: string; role: "remote" | "web"; online: boolean }, ctx: HandlerContext): Promise<void>;
  /** What the pairing screen shows for this companion's clients, given the core's pairing code: a URL to open on
   *  the other device (the web page's), or a QR payload. */
  pairing?(args: { code: string; expiresAt: number }, ctx: HandlerContext): Promise<{ url?: string; qr?: string }>;
}

// Keeps its old spelling on purpose: data already on disk (paired devices, sealed boxes, signed records) was made under this value, so it stays. No service is deployed.
/** What `register` takes in place of a routine's key: base64url (no padding) of SHA-256 over
 *  `clover hook key v1|<key>`, as the waifucave forwarder's service stores it. */
export async function webhookKeyHash(key: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`clover hook key v1|${key}`)));
  let bin = "";
  for (const b of digest) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** What `host.entry` may export besides its handlers. `mcp` serves the plugin's `host` MCP servers by name, each on
 *  the in-process transport the SDK provides (§5.3 "Handlers"); `start` runs when the host half starts, `stop` before
 *  it is replaced or stopped (§5.1 "Live changes"). */
/** The plugin API as a host half gets it: every call crosses to the core, so the component-only `t` and
 *  `conversation.answer` aren't there (calling them is a type error; the core refuses them too: they are `ui` in
 *  `API_CALLS`).
 *
 *  Reading a member the plugin API doesn't have (`api.env`, `api.log`, `api.settings.nope`) throws a TypeError that
 *  names it, at once. To feature-test, use `in`, which never throws: `"files" in api` and `"get" in api.settings` are
 *  true for a call a host half can make (or an area holding one), and false for anything else, a call the catalog marks
 *  not served yet included (`"memory" in api` is false in this build); the core still decides each call (your
 *  capabilities, your process). Don't write `if (api.foo)` for a member that may not exist.
 *
 *  Symbols and a closed list of keys that other code reads on any object read as undefined, at any depth, and never
 *  throw: promises and serialising (`then`, `catch`, `finally`, `toJSON`, `toString`, `valueOf`); inspection
 *  (`inspect`, `constructor`, `prototype`, `__proto__`, `$$typeof`, `nodeType`, `nodeName`, `tagName`, `length`,
 *  `name`, `displayName`, `caller`, `arguments`); ES-module interop (`__esModule`, `default`); and test frameworks'
 *  equality and spies (`asymmetricMatch`, `toAsymmetricMatcher`, `_isMockFunction`, `getMockName`, `mock`,
 *  `mockImplementation`, `calls`, and Immutable.js's `@@__IMMUTABLE_…@@` keys). So `await api`, `console.log(api)`,
 *  `expect({ api }).toEqual({ api })` and a bundle's `import * as ns` are safe. A call's `bind`, `call` and `apply`
 *  work, and `JSON.stringify(api)` gives undefined; `api` is calls, not data, so `structuredClone(api)` fails as
 *  cloning any function does. `api.plugin` is plain data. */
export type HostPluginApi = Omit<PluginApi, "t" | "conversation" | "downloads"> & {
  /** `import` is a component's alone: a host half reads a download's files with `read`. */
  readonly downloads: Omit<DownloadsApi, "import">;
  /** `answer` is a component's alone (the user's own answer): a host half never answers a question as the user. */
  readonly conversation?: Partial<Omit<ConversationApi, "answer">>;
};

export interface HostModule {
  start?(api: HostPluginApi): void | Promise<void>;
  stop?(reason: "reload" | "stop" | "removed"): void | Promise<void>;
  mcp?: Record<string, (transport: McpServerTransport, api: HostPluginApi) => void | Promise<void>>;
  /** What the plugin's components may call (`host.call(name, args)`), by name: `export const ui = { setCatalog }`.
   *  Default-deny: a component reaches only this table, never the module's other exports (its tool, hook, command
   *  and trigger handlers), and each call runs as the plugin, never the user. */
  ui?: Record<string, (args: unknown, ctx: HandlerContext) => unknown>;
  [handler: string]: unknown;
}

/** The in-process transport a `host` MCP server is built on, with the official MCP SDK (`Transport`'s shape). */
export interface McpServerTransport {
  start(): Promise<void>;
  send(message: Record<string, unknown>): Promise<void>;
  close(): Promise<void>;
  onmessage?: (message: Record<string, unknown>) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
}

// -------------------------------------------------------------------------------------------------
// Always there
// -------------------------------------------------------------------------------------------------

export interface PluginSelf {
  readonly id: string;
  readonly namespace: string;
  readonly version: string;
  /** The computer this half runs on. */
  readonly computer: string;
  /** This device's id (`DeviceRecord.id`), which phones and browsers have too (lane I's ask). Only for a plugin the user
   *  granted `devices.read`, which shows every paired device's id already (`devices.list`, with `isThis`); absent for any
   *  other plugin, and for a host half started before this device's links were up. */
  readonly device?: string;
}

/** One entry of a point, with its paths turned into asset URLs (§5.4 "Points"). */
export interface PointEntry<T = Record<string, unknown>> {
  readonly pluginId: string;
  /** Its `id`, or its index in the contributing list. */
  readonly entryId: string;
  readonly key?: string;
  /** What its plugin's files are now: another one once any of them changed. */
  readonly version?: string;
  readonly value: T;
}

/** A declarer reads its point's entries, hears them change, and calls an entry's handler, which runs in the
 *  contributor's worker on the declarer's computer. A plugin's events are points too. */
export interface PointsApi {
  entries<T = Record<string, unknown>>(point: string): Promise<PointEntry<T>[]>;
  watch<T = Record<string, unknown>>(point: string, listener: (entries: PointEntry<T>[]) => void): Unsubscribe;
  /** Calls the handler an entry names in `field` (a field whose format is `handler`); `method` picks one handler of a
   *  handler object, and the call fails `not_installed` when the export has no such function. */
  call<R = unknown>(point: string, entry: { pluginId: string; entryId: string }, field: string, args?: unknown, opts?: CallOptions & { method?: string }): Promise<R>;
  /** `call` for a handler that answers with a stream (§5.4 "Streams"): the handler returns bytes (a `Uint8Array`), an
   *  async iterable of them or a `ReadableStream` of them, and the caller reads them as they come. Resolves with the
   *  stream once the call is under way; a refusal (the same checks as `call`) rejects. A handler that fails, or returns
   *  anything else, errors the stream with why. `timeoutMs` (default and most 10 minutes) bounds the whole stream;
   *  `signal` aborted, or the stream cancelled, stops the handler's pump. */
  stream(point: string, entry: { pluginId: string; entryId: string }, field: string, args?: unknown, opts?: CallOptions & { method?: string }, onEvent?: (event: StreamReadEvent) => void): Promise<ReadableStream<Uint8Array>>;
  /** A one-at-a-time point's active entry (§5.4 "One at a time"): the user's choice in Settings, else the default (the
   *  first bundled filler, else the first installed); undefined when it has no filler running. Its declarer's tree reads
   *  it, and so does a plugin with an entry in it (a filler learns whether it is the one). Only the user changes it. */
  active(point: string): Promise<ActiveFiller | undefined>;
  /** Hears the active entry change: the user's choice, or the default taking over when the active one stops. */
  onActive(point: string, listener: (active: ActiveFiller | undefined) => void): Unsubscribe;
  /** A message on a point a plugin declares (point messages): between the point's declaring plugin and the plugins
   *  with an active entry in it, never anyone else. From the declarer it goes to every filler (or the one `to` names);
   *  from a filler it goes to the declarer. Plain data, at most `POINT_MESSAGE_MAX_BYTES` serialized and
   *  `POINT_MESSAGES_PER_SECOND` a second per plugin; every one is delivered, in order. Filling such a point is what
   *  its declarer's `fills` line on the filler's OK card says, so the card is the gate: a point declared without a
   *  `fills.ok` line carries no messages (refused, both ways, and listening on it too). */
  send(point: string, value: unknown, opts?: { to?: string }): Promise<void>;
  /** Hears the messages on a point the plugin declares or fills (`send`), each with the plugin that sent it, while it
   *  declares or fills it. */
  onMessage(point: string, listener: (message: PointMessage) => void): Unsubscribe;
}

/** A point message as its receiver hears it: who sent it (a plugin id) and what. */
export interface PointMessage {
  readonly from: string;
  readonly value: unknown;
}

/** Which entry of a one-at-a-time point is active: its plugin and entry id, never its value. */
export interface ActiveFiller {
  readonly pluginId: string;
  readonly entryId: string;
}

/** Commands (§5.4): another plugin's run only with `call:<plugin-id>`, which the OK lists. A call to a plugin that
 *  isn't installed fails at once with "not installed". */
export interface CommandsApi {
  run<R = unknown>(name: string, args?: unknown, opts?: CallOptions): Promise<R>;
  list(): Promise<CommandView[]>;
}

/** A component calls its own host half's handlers and hears what the host half sends it. The call runs on the
 *  component's computer, unless `platforms` leaves it out; then on the main (§5.4 "Its own host"). */
export interface HostApi {
  call<R = unknown>(name: string, args?: unknown, opts?: CallOptions): Promise<R>;
  /** `call`, when the host half sent it while serving a session's call (a tool call): whose, as the core recorded it. */
  on(event: string, listener: (data: unknown, call?: HostMessageCall) => void): Unsubscribe;
}

/** Whose call a host half's message was sent inside: the session, its kind and its bot (the core's own record). */
export interface HostMessageCall { session: string; kind: "bot" | "side-thread" | "agent" | "coding"; bot?: string }

/** What a program run outside the sandbox gave back: its exit code (null when a signal ended it), its output as text
 *  (each capped at `OUTSIDE_OUTPUT_MAX` bytes; `truncated` when one was cut), and `timedOut` when its time ran out. */
export interface OutsideRun {
  code: number | null;
  stdout: string;
  stderr: string;
  truncated?: boolean;
  timedOut?: boolean;
}

/** Programs of the user's run outside the plugin sandbox (P5): only the ones its manifest names (`host.outside.programs`),
 *  which its OK card listed with a warning, run with the user's own access; any other is refused. Host halves only.
 *  `program` is the name as the manifest has it; `args` go to it as they are (no shell); `cwd` is the user's home
 *  unless given (an absolute path or `~/…`); `input` is written to its standard input; `timeoutMs` is 60 s by default,
 *  at most 10 minutes. `closeInputAfter` (needs `input`) keeps the program's input open after `input` is written, until
 *  its output holds that text (1 to 1000 characters); then the input closes and the program has 2 s to end by itself,
 *  after which it is ended. A call that saw its text is not `timedOut`; one whose text never came runs to its time limit
 *  (`timedOut`), unless the program ends first. Without it the input is written and closed at once. */
export interface OutsideApi {
  run(program: string, args?: readonly string[], opts?: { cwd?: string; input?: string; timeoutMs?: number; closeInputAfter?: string }): Promise<OutsideRun>;
  /** Starts one of its manifest's servers (`host.outside.servers`), or answers the one already running under that
   *  name. The engine starts `program` as the person, outside the sandbox, as `run` does, but keeps it running: it is
   *  stopped by `stop`, when the plugin stops, is turned off or removed, and when MOSS stops; an exit nobody asked for
   *  starts it again after a delay that grows (each restart reaches the plugin's components as the event
   *  `OUTSIDE_SERVER_RESTARTED_EVENT` on `host.on`, with `{ name, url }`).
   *
   *  In `args` and in `env`'s values the engine puts: `${port}`, a loopback port it picked (the server's last one when it is free, so its page keeps its origin; else a new one); `${host}`,
   *  `127.0.0.1`; `${tokenFile}`, a file in the plugin's own data folder holding a fresh random token (mode 0600);
   *  `${downloadDir}`, for a program in one of its downloads, that download's folder. The args or env must name
   *  `${tokenFile}`: requiring the token on every request is the program's own business (for example
   *  `--connection-token-file ${tokenFile}`), and so is listening on `${host}` only.
   *
   *  It resolves once `readyLine` (plain text) shows on the program's output, or without one once its port takes a
   *  connection, within `OUTSIDE_SERVE_READY_MS`; and only when the port answers on 127.0.0.1 and on no other address
   *  of this computer (one that does is stopped and refused). `name`: the server's name in the manifest; without it,
   *  the first server the manifest lists with this program. The token is for the host half: a component asks its host
   *  half for it. Host halves in a process of their own only. */
  serve(program: string, args?: readonly string[], opts?: { env?: Readonly<Record<string, string>>; readyLine?: string; name?: string }): Promise<OutsideServe>;
  /** Starts one of its manifest's programs to talk to (`host.outside.spawns`), or attaches to the one already running under that
   *  name, and hands out its standard output and input as byte streams. The engine starts `program` as the person, outside the
   *  sandbox, as `run` does, and keeps it running as `serve` does (stopped by `stop`, when the plugin stops, is turned off or
   *  removed or its folder changes, and when MOSS stops; an exit nobody asked for starts it again after a delay that grows,
   *  and the host half attaches again by calling `spawn(name)`). `args` go to it as given, no shell; `env` goes on top of
   *  the person's own; `${downloadDir}` is filled for a program in a download. There is no port and no token, and no ready
   *  wait: it resolves once the process exists, or is refused with why it could not start.
   *
   *  `stdout` gives the program's bytes in order, in pieces of at most 32 KiB, and ends after the last byte it wrote. The engine
   *  reads its output only as fast as the stream is read, so a slow reader pauses the program's own writes once the OS pipe
   *  fills; nothing is dropped inside a run. `stdin`: each write goes to the program's input in order, and a program that does
   *  not read slows the writer; `close()` ends its input, and an exit after that counts as asked (no restart; the next `spawn`
   *  starts it again). Its standard error is never handed out: the engine keeps its last lines for the log.
   *
   *  One attachment per running program: `spawn` of a running name attaches anew, and the earlier attachment's streams are
   *  aborted (bytes it had not read are lost); `restart: true` stops the program first and starts it afresh. `exited`
   *  resolves when the run's end arrives, after the last byte of `stdout` was sent, with how the program ended, or, when the attachment was aborted (another
   *  attach, a stop, the plugin stopping), with a null code and signal and `why`. Host halves in a process of their own only. */
  spawn(program: string, args?: readonly string[], opts?: { name?: string; env?: Readonly<Record<string, string>>; restart?: boolean }): Promise<OutsideProcess>;
  /** Stops its server or spawned program `name`, if it runs; nothing restarts it until the next `serve` or `spawn`. */
  stop(name: string): Promise<void>;
}

/** A program a plugin talks to (`outside.spawn`): its name in the manifest, its output and input as byte streams, and how it ended. */
export interface OutsideProcess {
  name: string;
  stdout: ReadableStream<Uint8Array>;
  stdin: WritableStream<Uint8Array>;
  /** When the run's end arrives, which is after its last byte was sent: its exit code (null when a signal ended it) and the signal's
   *  name. When this attachment was aborted instead (another attach, a stop, the plugin stopping or cancelling `stdout`): both null,
   *  and `why`. */
  exited: Promise<OutsideExit>;
}

/** How a spawned program ended (`OutsideProcess.exited`). */
export interface OutsideExit {
  code: number | null;
  signal: string | null;
  /** Only when the attachment was aborted, not when the program ended. */
  why?: string;
}

/** A running server of the plugin's (`outside.serve`): where its pages are, on this computer only, and its token. */
export interface OutsideServe {
  url: string;
  token: string;
}

/** A host half reaches its components' `host.on` (§5.4 "Its components"). */
export interface UiSendApi {
  send(event: string, data?: unknown): void;
}

/** A plugin's synced store: up to 1 MB, kept when the plugin is removed, outside the plugin folder (§5.4). */
export interface SyncedStore {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
  watch(listener: (key: string) => void): Unsubscribe;
}

export interface StorageApi {
  /** `<home>/plugin-data/<id>/` on this computer: never synced, kept on removal, fenced from bots' writes. Host
   *  halves only. */
  readonly dataFolder?: string;
  readonly synced: SyncedStore;
}

/** The keyed fetch (§5.4), the same door as lane A's reference `createKeyedFetch` (clover-sdk), and held to its
 *  conformance kit (`runKeyedFetchConformance`):
 *  1. only the plugin's `network:` hosts, `https:` only (plain `http:` only to this computer's loopback);
 *  2. the core adds the key or token where the `auth` entry's `placement` says, from a fixed list (`keyed-fetch.ts`;
 *     default `Authorization: Bearer …`), never where the caller says; a request that sets that header itself fails
 *     `credential_header`, and every response comes back with each header that holds the key taken out;
 *  3. redirects are followed by hand: each hop held to rule 1, a hop to another origin drops the key;
 *  4. no time limit while data flows either way: only `idle_timeout` ends a request, after 5 minutes of silence or
 *     the request's own `idleTimeoutMs` (held to 1 s - 30 min, `clampKeyedIdleTimeoutMs`);
 *  5. a 401 gets one retry with a newer token from the refresher (a higher generation), when the body can be resent.
 *  Failures carry a closed code (`KEYED_FETCH_ERROR_CODES`) and never a key, a token or a response body. */
export interface NetApi {
  fetch(url: string, init?: RequestInit, opts?: KeyedFetchOptions): Promise<Response>;
  /** One page after its scripts have run in a fresh, hidden browser tab on this environment.
   *  Only an active watch supplied by the core can use its routine's bot profile.
   *  The core closes it before returning. Only a bundled host holding `browser.page`. */
  page(url: string, watch?: string): Promise<PublicPage>;
  /**
   * A WebSocket to a host the plugin's OK names, for sound and other live traffic (host halves only). As for `fetch`, the
   * core adds the `auth` entry's key to the handshake and the plugin never sees it. `wss` only, public addresses only, and
   * no redirect is followed; `network:public` doesn't open one. A refused handshake fails with the server's status number
   * and nothing else of its answer.
   *
   * Four at once for one plugin, 1 MiB a message, 256 KiB on its way each way. It closes after five minutes without a
   * message, and after 65 minutes in all: then `onclose` says `time`, nothing is wrong, and another can be opened. It
   * closes too when the plugin stops, is turned off or its OK no longer names the host.
   */
  socket(url: string, init?: KeyedSocketInit, opts?: KeyedSocketOptions): Promise<KeyedSocket>;
}

export type PublicPage = "battery" | "unavailable" | { url: string; html: string; status: number; retryAfter?: string };

/** The handshake's headers, the sub-protocols offered, and an abort for the opening only. */
export interface KeyedSocketInit {
  headers?: Record<string, string>;
  protocols?: string[];
  signal?: AbortSignal;
}

export interface KeyedSocketOptions {
  /** As `KeyedFetchOptions.auth`; `"waifucave"` is for `fetch` alone. */
  auth?: string | false;
  /** How long it may be silent, both ways: five minutes, or less where asked. */
  idleTimeoutMs?: number;
  /** It carries binary messages too. Without it, one closes the socket (1003). */
  bytes?: boolean;
}

/** An open keyed socket. Messages that come before their handler is set wait for it, in order. */
export interface KeyedSocket {
  /** The sub-protocol the server agreed to, "" for none. */
  readonly protocol: string;
  /** Sends a message; false when the socket is closed or the message is over 1 MiB. */
  send(text: string): boolean;
  /** As `send`, for bytes; only on a socket opened with `bytes`. */
  sendBytes?(bytes: Uint8Array): boolean;
  /** Bytes sent that haven't left for the server yet. */
  readonly waiting?: number;
  close(code?: number, reason?: string): void;
  onmessage?: ((text: string) => void) | undefined;
  onbytes?: ((bytes: Uint8Array) => void) | undefined;
  /** `error`: it didn't close cleanly (`idle_timeout`, `network`, `refused`). `time`: it was open as long as one may be. */
  onclose?: ((info: { code: number; reason: string; error?: Error & { code?: string }; time?: true }) => void) | undefined;
}

/** There is no per-call placement: where the key goes is the `auth` entry's own `placement` (§5.9, lane A's B1). */
export interface KeyedFetchOptions {
  /** The `auth` entry whose key or token goes in, by its `secret` name, or `"waifucave"` (`WAIFUCAVE_AUTH`); `false`
   *  adds none. Left out: the plugin's one entry when it has exactly one, none when it has none, and `ambiguous_auth`
   *  when it has several. */
  auth?: string | false;
  /** How long silence (no data either way) may last before `idle_timeout`: held to 1 s - 30 min (a shorter one is
   *  raised, a longer one lowered); absent, five minutes. Lane A's interface v1 has the same option. */
  idleTimeoutMs?: number;
  /** A download of a public website (`network:public`) from a host half: the body may run to `PUBLIC_DOWNLOAD_MAX_BYTES`
   *  (2 GiB, not 10 MiB) and the whole fetch to `PUBLIC_DOWNLOAD_TOTAL_MS` (nine minutes, not one: under a plugin tool
   *  call's ten). Everything else is as for any public fetch: public addresses only, the dangerous-domain list, every
   *  redirect hop checked, no key, the head and idle limits. A component's fetch and a fetch to a declared host ignore
   *  it. */
  download?: boolean;
}

/** Lane A's codes, plus `no_account`: `auth: "waifucave"` with no waifucave account signed in on this computer. */
export const KEYED_FETCH_ERROR_CODES = [
  "host_not_declared", "insecure_url", "redirect_refused", "unknown_auth", "ambiguous_auth", "no_credential", "no_account",
  "credential_header", "idle_timeout", "aborted", "network", "refused",
] as const;
export type KeyedFetchErrorCode = (typeof KEYED_FETCH_ERROR_CODES)[number];

/** The `auth` name that adds this computer's waifucave account token (lane H mints it), the key to every computer
 *  (§8.1). No manifest may name a secret `waifucave`. The rules:
 *  * only plugins of the `moss` tree may use it (the forwarder, push), and only from the `moss` process, which the
 *    core decides from the install record (the owner's answer to S4); for any other it is no entry of theirs
 *    (`unknown_auth`);
 *  * only `https://` URLs on a `waifucave.com` host in the plugin's `network:` capabilities (`mayUseWaifucaveAuth`);
 *    any other URL fails `refused`;
 *  * each request gets a token minted for its host alone, never the account's own credential; a redirect to another
 *    host drops it (rule 3). The core mints it from the account session, which never syncs between computers; its
 *    claims are `iss`, `aud` (exactly the request's host), `sub` (the account), `dev` (this computer), `iat`, `exp` and
 *    `jti`; it lives at most 5 minutes and is cached per host (the core's `mintedTokenSource`);
 *  * plugin code never reads it: it exists only in the request the core sends;
 *  * after a 401 the core mints a newer one and retries once (rule 5);
 *  * with no account signed in, the fetch fails `no_account` at once, and the plugin waits for the account rather than
 *    retrying on a timer. */
export const WAIFUCAVE_AUTH = "waifucave";
/** The domain whose hosts take the waifucave token: `hooks.waifucave.com`, `push.waifucave.com`. */
export const WAIFUCAVE_DOMAIN = "waifucave.com";

/** Where the waifucave token may go: the domain's `https` hosts, or in a development profile the local emulators'
 *  exact origins, `http` allowed (`http://127.0.0.1:8787`); the core's own setting, never a plugin's. */
export type WaifucaveTarget = { domain: string } | { origins: readonly string[] };

/** Whether a plugin may fetch `url` with `auth: "waifucave"`: a `moss` plugin, calling from the `moss` process
 *  (`from`, the process its connection is bound to; a component is `ui`). Its `network:` capability is checked as for
 *  any fetch. */
export function mayUseWaifucaveAuth(
  pluginId: string,
  url: string,
  from: HostProcess | "ui",
  target: WaifucaveTarget = { domain: WAIFUCAVE_DOMAIN },
): boolean {
  if (from !== "moss" || topPluginIdOf(pluginId) !== BUNDLED_ROOT_PLUGIN) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username !== "" || u.password !== "") return false;
  if ("origins" in target) return target.origins.some((o) => URL.canParse(o) && new URL(o).origin === u.origin);
  if (u.protocol !== "https:") return false;
  const h = u.hostname.toLowerCase().replace(/\.$/, "");
  return h === target.domain || h.endsWith(`.${target.domain}`);
}

/** Only a process of the plugin's own that must sign with a secret (AWS SigV4, §5.2) reads it; a worker can't, and
 *  neither can a layer. */
export interface SecretsApi {
  get(name: string): Promise<string | undefined>;
}

/** Key pairs the core keeps for a plugin on this computer, whose private halves never leave the core: in the secret
 *  store, never synced, one set per computer, kept when the plugin is removed (as its data folder is) until `delete`.
 *  For a host half that must receive what was sealed to this computer, as the waifucave forwarder does, without
 *  holding a secret a worker could leak. Only from the `moss` process (the owner's answer to S4): the core honours
 *  `open` there alone, so the other calls are the `moss` tree's too, since a pair no one can open with is no use. */
export interface KeysApi {
  /** The named X25519 key pair's public key (32 bytes, raw), made on first use. */
  publicKey(name: string): Promise<Uint8Array>;
  /** Opens an HPKE message sealed to that key (RFC 9180 base mode: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256,
   *  AES-256-GCM) and returns its plaintext. Fails `not_found` for a key never made, `invalid` when it doesn't open. */
  open(name: string, sealed: { enc: Uint8Array; ciphertext: Uint8Array; info?: Uint8Array; aad?: Uint8Array }): Promise<Uint8Array>;
  /** Drops the pair: what was sealed to it can't be opened again. */
  delete(name: string): Promise<void>;
}
/** A key's name, and how many one plugin may keep on a computer. */
export const KEY_NAME_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
export const KEYS_PER_PLUGIN_MAX = 16;

/** The plugin's own settings, from its host half or its components alike; a plugin changes only its own values. A
 *  `bot`-scoped setting has one value per bot. */
/** What the handler of a setting's `choices` answers: what can be chosen, and `{ more: true }` where that isn't all there is, so that a value that isn't on the
 *  list may be typed too. `{ reset: true }` offers the default with a null write. A choice that is a
 *  model may say which (`model`, its own id, the same at every provider), its `family`, its `maker` and who serves it (`providerName`). MOSS shows the list in the order it is given. */
export type SettingChoiceAnswer = readonly ({ value: string; title: string; detail?: string; help?: string; off?: string; needsKey?: string; now?: true; family?: { id: string; name: string }; maker?: string; model?: string; providerName?: string } | { more: true } | { reset: true })[];

export interface SettingsApi {
  /** `null` for the key gives every setting that has a value, by key (`get<Record<string, unknown>>(null)`), a bot's own with `{ bot }`; a
   *  secret only as `{ set }`. One call for a part that needs several. */
  get<T = unknown>(key: string | null, opts?: { bot?: string }): Promise<T | undefined>;
  watch(key: string | null, listener: (key: string) => void): Unsubscribe;
  set(key: string, value: unknown, opts?: { bot?: string }): Promise<void>;
}

// -------------------------------------------------------------------------------------------------
// Behind a capability
// -------------------------------------------------------------------------------------------------

/** `conversation.read` gives the reads; `conversation.post` gives `note` and `send`, whose turn is the plugin's,
 *  never the user's. Sealed card fields never reach a plugin. */
/** What `conversation.send` says of a message that came from outside. */
export interface MessageFrom {
  /** Who wrote it, in the plugin's own words (another agent's name, a chat's member), one line of at most 120 characters. */
  sender?: string;
  /** The message's own id, where it has one, at most 128 characters: sent twice under one id (after a crash, from two watchers), it arrives once. */
  id?: string;
}

/** Someone a plugin's `session.contacts` handler can reach for a session. MOSS shows each as a row of `ListAgents` and `ListSessions`, marked with the plugin's
 *  name, and gives it the address `<plugin id>:<address>`. The words are shown as the plugin's, one line each. */
export interface Contact {
  /** What the plugin calls it: at most 120 characters, without spaces. */
  address: string;
  /** At most 80 characters. */
  name?: string;
  /** What it is doing, in a word or two (at most 40 characters). */
  status?: string;
  /** What it is there for, at most 200 characters. */
  about?: string;
}

/** The session a contact is asked for: the id its MCP tools hear as `_meta["moss/session"]`, the same after a restart. */
export interface ContactAsker {
  id: string;
  kind: "bot" | "side-thread" | "agent" | "coding";
  /** The bot whose session it is. */
  bot?: string;
}

/** The export a `session.contacts` entry names. A plugin has one entry; MOSS asks it only for sessions that have the plugin from their own environment. */
export interface ContactsHandler {
  /** Whom this session can reach now, at most 100. MOSS waits 4 seconds. */
  list(args: { session: ContactAsker }, ctx: HandlerContext): Contact[] | Promise<Contact[]>;
  /** Takes one message of the session's for one of its addresses, which the session's approvals already allowed. `id` is this message's own. An answer comes back
   *  with `conversation.send`. `refused`: nothing was sent, and why; `said`: one line for the sender. MOSS waits 120 seconds, and then tells the sender that it may have
   *  arrived or not; answer once the message is on its way where you can. Calls for other sessions, and messages for this one, come meanwhile. */
  send(args: { session: ContactAsker; address: string; text: string; summary?: string; id: string }, ctx: HandlerContext): void | { refused?: string; said?: string } | Promise<void | { refused?: string; said?: string }>;
}

export interface ConversationApi {
  list(filter?: { bot?: string; kinds?: SessionView["kind"][] }): Promise<SessionView[]>;
  get(session: string): Promise<SessionView>;
  /** Every session's view as it changes: a new one (a coding session started from the CLI, another window or a bot's agent), a status change, a title. */
  watch(listener: (session: SessionView) => void): Unsubscribe;
  /** `opened`: the person opens it in this page. A conversation that is only listed here (`SessionView.listed`) then comes first; without it such
   *  a session reads as empty. From a page alone. */
  history(session: string, page: { before?: number; limit: number; opened?: true }): Promise<{ events: Record<string, unknown>[]; hasMore: boolean }>;
  /** A follow whose replay can't read the session's history ends with one `{ type: "follow_ended", reason }` event. */
  follow(session: string, listener: (event: Record<string, unknown>) => void, opts?: { since?: number }): Unsubscribe;
  /** Starts no turn. A bot reads it with its next one, and its chat doesn't show it: the bot tells the person what matters. */
  note(session: string, note: { label?: string; text: string }): Promise<void>;
  /** Hands a message to a session (a bot's or a coding one) by its id, or to a bot's conversation by the bot's id: it joins the running turn, or starts one that is
   *  the plugin's, never the person's, and approvals stay as they are. The session is told the plugin's id and `sender`. Refused, with why, for one that doesn't have
   *  the plugin: the person turned it off there, or its scope or `onlyBackends` leaves it out. */
  send(session: string, text: string, about?: MessageFrom): Promise<void>;
  answer(session: string, callId: string, answers: Record<string, string>): Promise<void>;
}

/** `sessions.read` (spec revision 19, §3.6, G6): the user's code sessions, and nothing of bots' conversations, which
 *  are `conversation.read`'s. Sealed card fields never reach a plugin. */
export interface SessionsApi {
  list(): Promise<SessionView[]>;
  get(session: string): Promise<SessionView>;
  watch(listener: (session: SessionView) => void): Unsubscribe;
  /** `opened`: the person opens it in this page. A conversation that is only listed here (`SessionView.listed`) then comes first; without it such
   *  a session reads as empty. From a page alone. */
  history(session: string, page: { before?: number; limit: number; opened?: true }): Promise<{ events: Record<string, unknown>[]; hasMore: boolean }>;
  follow(session: string, listener: (event: Record<string, unknown>) => void, opts?: { since?: number }): Unsubscribe;
  /** `sessions.names`, host halves only (absent in components): every session that runs on this environment now and has the plugin, a bot's too, those `conversation.send`
   *  takes a message for. */
  names?(): Promise<SessionName[]>;
  /** `sessions.names`, host halves only (absent in components): each one that begins or ends from now on. Watch first, then read `names`, and none is missed. */
  watchNames?(listener: (news: SessionNews) => void): Unsubscribe;
}

/** One session as `sessions.names` gives it: nothing of its work and nothing said in it. */
export interface SessionName {
  id: string;
  kind: SessionView["kind"];
  /** Its title, or its bot's name for a bot's conversation; absent until it has one. */
  name?: string;
  /** Whose it is, for a bot's conversation and its side threads (a routine's run is one): the bot's id. None for an agent a bot started. */
  bot?: string;
  /** `ended`: stopped, failed or archived. */
  state: "working" | "idle" | "ended";
  /** When it was last used, in milliseconds since 1970: when it last began or finished work. */
  usedAt: number;
}
/** `began`: a new session, or one that goes on after it had ended, or has the plugin now. `ended`: it ended, was deleted, or doesn't have the plugin any more.
 *  When another environment begins to run the bots, a bot's conversation ends here and begins there. */
export interface SessionNews { event: "began" | "ended"; session: SessionName }

/** A talk that is open: the person speaks with `session`, which runs on `environment`, and this plugin listens. */
export interface OpenTalk { id: string; session: string; environment: string; plugin: string; since: number; until: number; phone?: true }

/** `user.send`, host halves only: the talks the person opened in a part of this plugin's, with a press (`useTalk`). While one is open the plugin sends that one
 *  session what it hears the person say, as their messages; the engine and the person end it whatever the plugin does. */
export interface TalksApi {
  /** Hears this plugin's open talks, now and each time one begins or ends. */
  watch(listener: (talks: OpenTalk[]) => void): Unsubscribe;
  /** What the person said. `cut`: with it they talked over the agent's answer before: how much of that had sounded and what hadn't, where the voice can tell. The
   *  engine tells the agent so, in its own words. `through`, where a voice model talks with the person and hands work over: what it asks for, and what it said to them just
   *  before; `text` is then still the person's own words. */
  say(talk: string, words: { text: string; cut?: { heard?: string; unheard?: string }; through?: { asks: string; said?: string } }): Promise<{ seq: number }>;
  close(talk: string): Promise<void>;
}

/** The activity feed (spec revision 19, §3.6, G4), by kind: `activity.read.sessions` for code sessions,
 *  `activity.read.bots` for bots. States and names only, never words: a code session's `name` is its title. */
export interface ActivityApi {
  list(kind: DataKind): Promise<ActivityView[]>;
  watch(kind: DataKind, listener: (activity: ActivityView) => void): Unsubscribe;
}

/** One model call, made by the core under the serving session's provider credentials (the plugin never sees a key):
 *  what a host half hands `model.complete`, and what it answers. */
export interface ModelCompleteRequest {
  /** The conversation to complete, in order. */
  messages: { role: "user" | "assistant" | "system"; content: string }[];
  /** An instruction set before the messages (the engine's `instructions`); a place for the task, never for secrets. */
  system?: string;
  /** A provider-qualified model tag (`<provider>/<model>`) to run on. Absent: a small fast model of the session's own
   *  provider — the light model the engine's own light jobs use for that session's model (its titles job's choice), so
   *  a plugin that only needs an answer over text it already holds spends the session's light model, never its main one. */
  model?: string;
}

/** What `model.complete` answers: the model's text, and the qualified tag that actually ran. */
export interface ModelCompleteResult {
  text: string;
  readonly model: string;
}

/** `model.complete` (a host half's, no capability): one completion by the session whose tool call this host half is
 *  serving (as `tools.currentCaller` binds it), under that session's provider credentials inside the core. Refused
 *  outside a tool call, and when the session's provider has no small model to run or the call itself fails: the
 *  refusal is a plain error the caller may answer around, never a key, a provider answer or a session's words. */
export interface ModelApi {
  complete(request: ModelCompleteRequest, opts?: CallOptions): Promise<ModelCompleteResult>;
  /** Start a background child during a session tool call. Use full MCP tool names.
   *  Only the engine can choose the report path and notify the calling session. */
  background(request: BackgroundRequest): Promise<{ taskId: string }>;
}

export interface BackgroundRequest {
  prompt: string;
  tools: string[];
  /** May only repeat the model named by the originating tool call. */
  model?: string;
  /** Defaults 5 minutes, 20 calls and 64 KiB. Ceilings 15 minutes, 60 calls and 256 KiB. */
  timeoutMs?: number;
  maxCalls?: number;
  maxBytes?: number;
}

/** The session responsible for this tool call. See docs/tool-callers.md. */
export interface ToolCaller {
  sessionId: string;
  sessionKind: "bot" | "side-thread" | "agent" | "coding";
  /** Stable bot id, when this session has a bot. */
  bot?: string;
  /** Display name at the time of the call. Older cores and unknown bots omit it. */
  botName?: string;
}

/** `tools.currentCaller` (a host half's, no capability): whose tool call it is serving right now, as the core recorded it. */
export interface ToolsApi {
  /** Refused outside a tool call ("not serving a tool call") and in components. */
  currentCaller(): Promise<ToolCaller>;
  /** Calls a tool of an MCP server of this plugin's own, with the person's sign-in there, outside any session: for a trigger that looks whether something is
   *  new. Only a bundled host half holding `tools.read`; only a tool its server marks as one that only reads, and only while the person has it at
   *  "Always allow". Nobody is asked: where it can't be called now, the answer says why. Optional in the type so that a test's own stand-in needn't carry it;
   *  the engine serves it. */
  read?(server: string, tool: string, input: Record<string, unknown>): Promise<OwnToolAnswer>;
}

/** The same plugin's host half on the person's other environments, over the links they have already: for what one of them does for all (a connection that is
 *  enough once), never for what a person wrote. Short JSON, at most 64 KiB; not kept, and not sent again when a link was down: `up` says when to say again what
 *  still counts. A plugin reaches only itself. */
export interface ElsewhereApi {
  /** Tells those whose link is up, or the one named as an event named it (`from`); answers who took it. One whose engine is older doesn't. */
  tell(says: unknown, to?: string): Promise<string[]>;
  watch(listener: (e: ElsewhereEvent) => void): Unsubscribe;
}
/** Another environment's link came up or went down (those that are up already are told at the start), or it told something. */
export type ElsewhereEvent = { from: string; up: boolean } | { from: string; says: unknown };

/** What `tools.read` answers: the tool's text (and its structured part), `failed` where the tool itself said so; or why it wasn't called, in a sentence.
 *  `sign-in`: the person isn't signed in there, or no longer. `setting`: the person's setting for the tool, or its server doesn't mark it. `later`: the server
 *  couldn't be reached, or refused. */
export type OwnToolAnswer =
  | { ok: true; text: string; structured?: unknown; failed?: true }
  | { ok: false; why: "sign-in" | "setting" | "later"; says: string };

/** A tool's live picture (spec revision 19, §3.6, G5). Reading is by kind (`picture.read.sessions`,
 *  `picture.read.bots`); `open` gives the picture's frames as a byte stream (each frame a 4-byte big-endian length and one
 *  image). `publish` is a tool's host half's, while it serves a tool call, when its server declares `picture: true`: the
 *  engine keys the picture to that call's session, never to anything the plugin names. */
export interface PicturesApi {
  list(kind: DataKind, of?: { session?: string; bot?: string }): Promise<PictureView[]>;
  watch(kind: DataKind, listener: (event: { picture: PictureView } | { ended: string }) => void): Unsubscribe;
  open(picture: string, options?: { maxFps?: number; signal?: AbortSignal }): Promise<ReadableStream<Uint8Array>>;
  publish(meta: PicturePublishMeta, options?: { signal?: AbortSignal }): Promise<WritableStream<Uint8Array>>;
}

export interface MemoryApi {
  list(bot: string): Promise<MemoryEntry[]>;
  read(bot: string, path: string): Promise<string>;
}

export interface BotsApi {
  list(): Promise<BotView[]>;
  get(bot: string): Promise<BotView>;
  /** `listener` hears each bot that changes (or appears); `onRemoved`, when given, hears the id of each bot that is removed. */
  watch(listener: (bot: BotView) => void, onRemoved?: (id: string) => void): Unsubscribe;
}

export interface RoutinesApi {
  list(filter?: { bot?: string }): Promise<RoutineView[]>;
  runs(routine: string, page?: { cursor?: string; limit?: number }): Promise<{ runs: RoutineRunView[]; next?: string }>;
  /** A trigger of this plugin's fired for a routine its handler was armed for (`TriggerHandler.arm`): the routine runs
   *  on this computer. Host halves only, and only for a trigger `type` the plugin's own `triggers` entry has; needs no
   *  capability (its card says it starts routines). `payload` (at most `ROUTINE_FIRE_PAYLOAD_MAX` characters) reaches
   *  the run as text marked as the trigger's, never as the user's. `came`: how many new messages the payload has and where they stand; when the run can't
   *  happen (all bots paused, the plan used up), the bot is told that instead, never what they say. */
  fire(routine: string, type: string, payload?: string, came?: TriggerCame): Promise<void>;
  /** What the trigger says of itself for a routine it is armed for, where that is another now than `arm` said: its line in the lists and the note in its form.
   *  Host halves only, and only for a trigger `type` the plugin's own `triggers` entry has. Nothing runs by it. */
  say(routine: string, type: string, words: TriggerWords): Promise<void>;
}
/** What a trigger brings, counted: 3 messages in "Slack, #general". */
export interface TriggerCame { messages: number; in: string }

/** The longest payload a trigger hands a routine's run (`RoutinesApi.fire`), in characters. */
export const ROUTINE_FIRE_PAYLOAD_MAX = 64 * 1024;

/** A trigger in words, each at most 300 characters. `note`: how it works now, shown small under its fields where the person changes the routine
 *  ("Slack tells MOSS at once when a message comes."). */
export interface TriggerWords { summary?: string; note?: string }

/** A `triggers` entry's handler (§7): an object the routine engine calls with `method`, as the core (never a user). A
 *  routine file that names the trigger's `type` arms it with its fields; the plugin then watches whatever it watches
 *  and calls `api.routines.fire(routine, type, payload?)` when it should run, with the API its `start` was given (a
 *  call's own `ctx.api` ends with the call). The engine arms each such routine on the
 *  computer that holds its file, and arms it again whenever the plugin's host half starts (a restart, an update, a
 *  crash), so `arm` replaces what it had for that routine. */
export interface TriggerHandler {
  /** Start watching for a routine. Throws when the fields don't read; the engine notes it on the routine. The answer's `summary` says in words what starts it
   *  ("When example.com changes"), for the lists. */
  arm(args: { routine: string; type: string; fields: Record<string, unknown> }, ctx: HandlerContext): TriggerWords | void | Promise<TriggerWords | void>;
  /** Asked while a bot makes such a routine, before its file is written: throws with why it would never fire, in words the bot can act on; `says` is what it
   *  should know of it (what it watches, as it is now). `fields`: what the routine's file is to have in place of what was written, where the plugin put an
   *  id for a name; `names` in it says what an id is called, by the id (`{ in: "U0…", names: { "U0…": "Anna Example" } }`), and the lists and the person's form
   *  show that. A trigger without it is taken as it is. */
  check?(args: { type: string; fields: Record<string, unknown> }, ctx: HandlerContext): TriggerWords & { says?: string; fields?: Record<string, unknown> } | Promise<TriggerWords & { says?: string; fields?: Record<string, unknown> }>;
  /** Stop: the routine is gone, paused, changed (armed again after), or names the trigger no more. */
  disarm(args: { routine: string; type: string }, ctx: HandlerContext): Promise<void> | void;
}

/** `computers.read` gives the registry; `computers.control` gives holds, the user-working mark, MOSS's own windows
 *  and the action signal (§9.2), whose OK says "controls the screen and input of your environments". */
export interface ComputersApi {
  list(): Promise<ComputerView[]>;
  get(name: string): Promise<ComputerView>;
  watch(listener: (computer: ComputerView) => void): Unsubscribe;
  holds(computer: string): Promise<{ holds: HoldView[]; userWorking: boolean }>;
  /** A hold for the session whose tool call the plugin is serving (R7): the core takes the session from the call it
   *  bound, never from the plugin (#179's review, S1). Outside a tool call the hold is the plugin's own. */
  takeHold(computer: string, target: HoldTarget): Promise<{ held: true; hold: HoldView } | { held: false; reason: "held-by-other" | "user-working" | "computer-offline"; by?: string }>;
  releaseHold(holdId: string): Promise<void>;
  setUserWorking(computer: string, on: boolean, target?: HoldTarget): Promise<void>;
  /** For the bound session too, as `takeHold` is. */
  setActionRunning(computer: string, running: boolean): Promise<void>;
  mossWindows(computer: string): Promise<MossWindow[]>;
}

/** `devices.read`: the user's devices: names, kinds, links, online state
 *  and which one is the main (review S16). */
export interface DevicesApi {
  list(): Promise<DeviceView[]>;
  watch(listener: (device: DeviceView) => void): Unsubscribe;
  /** The devices this computer's registry holds as revoked, with when: a device gone from `list` was revoked only if it
   *  is here (a list read before the registry is up, or that briefly misses one, says nothing). Ids and times only.
   *  Optional in the type so a page's or a test's own stand-in for `devices` needn't carry it; the engine serves it. */
  revoked?(): Promise<{ id: string; revokedAt: number }[]>;
}

/** `approvals`: which cards are pending and where, never their text, and only the cards of the plugin's own bot (the
 *  bundled `moss` tree: all). A component places one with the UI API's `<Card id>` and its parts. `watch` hands the
 *  whole pending list each time it changes. */
export interface ApprovalsApi {
  pending(): Promise<CardMeta[]>;
  watch(listener: (cards: CardMeta[]) => void): Unsubscribe;
}

export type FolderSaveOperation =
  | { action: "inspect"; members: string[] }
  | { action: "status" | "begin"; name: string }
  | { action: "release"; handle: string }
  | { action: "remove"; handle: string; member: string; journalHash: string }
  | { action: "finish" | "preserve"; handle: string; journalHash: string };

/** `files`: the folder tree (§9.1), inside the fence. Paths are tree paths (`home/<Computer>/…`). `noFollow` (lane J's
 *  `tree/nofollow.ts`, tree protocol 1.1) follows no link anywhere on the way, refusing one, and reads only a plain file
 *  reached without one: for a viewer of files a runner may have left a link among. A computer on an older build can't
 *  honour it, so the call is refused (`unsupported`) rather than sent. */
export interface FilesApi {
  /** Host only. Hold a picked writable folder for a journaled save. The engine
   * owns .<name>-save.lock. A removal must be named, with its old SHA-256,
   * for removal in .<name>-save.json. Finish drops that exact journal. Preserve moves it aside only while all changed members still have their old hashes.
   * Older engines have no such call. Use writeBegin with the returned save
   * handle and expectedHash (previous SHA-256 or null for a new file) for
   * atomic replacements and release the lock in a finally. */
  folderSave?(folder: string, operation: FolderSaveOperation): Promise<{ handle?: string; busy?: boolean; linked?: string }>;
  stat(path: string, opts?: { noFollow?: boolean }): Promise<FileStat | null>;
  /** The file as text: UTF-8 with no NUL byte, or the call fails `invalid` with reason `not_text` (never a string with
   *  bytes it couldn't decode turned into U+FFFD). The same rule for a tree path and a picked file (`grant:`). A part
   *  (`offset`, `length`) may start or end inside a character. Use `readBytes` for anything else. */
  readText(path: string, opts?: { offset?: number; length?: number; noFollow?: boolean }): Promise<string>;
  readBytes(path: string, opts?: { offset?: number; length?: number; noFollow?: boolean }): Promise<Uint8Array>;
  write(path: string, data: string | Uint8Array, opts?: { createDirs?: boolean }): Promise<void>;
  /** A pieced write: a file bigger than one `write` carries (16 MiB; a page's call about 1 MB), seen whole or not at
   *  all. Use the SDK's `writeLarge`, which makes these three calls. `writeBegin` makes a hidden temp beside `path` (a
   *  tree path or a `grant:` save file; the checks of a write there apply) and answers a handle that is this plugin's
   *  alone. Each piece (at most 16 MiB) lands at `offset`, which is at most the length written so far (no gap).
   *  `writeEnd` with `commit: true` puts the temp in the file's place in one rename (a reader sees the old file or the
   *  whole new one); `commit: false` removes it. A handle with no piece for ten minutes is ended and its temp removed.
   *  The old file's executable bit is kept unless `executable` says. Optional in the type so a stand-in needn't carry them. */
  writeBegin?(path: string, opts?: { createDirs?: boolean; executable?: boolean; saveHandle?: string; expectedHash?: string | null }): Promise<{ handle: string }>;
  writePiece?(handle: string, data: Uint8Array, offset: number): Promise<{ written: number }>;
  writeEnd?(handle: string, opts: { commit: boolean }): Promise<void>;
  list(path: string): Promise<FileStat[]>;
  /** The real path of a file or folder the user picked in this plugin's page (`grant:<uuid>`, or `grant:<uuid>/<path>`
   *  under a picked folder), for a program the host half starts (ffmpeg takes paths). The host half only, never the
   *  page; another plugin's pick is refused. Its own processes' fence opens the same path. */
  path(path: string): Promise<string>;
  remove(path: string, opts?: { recursive?: boolean }): Promise<void>;
  move(from: string, to: string): Promise<void>;
  glob(pattern: string, opts: { cwd: string; limit?: number }): Promise<{ paths: string[]; truncated: boolean }>;
  grep(pattern: string, opts: { cwd: string; glob?: string; ignoreCase?: boolean; limit?: number }): Promise<{ matches: { path: string; line: number; text: string }[]; truncated: boolean }>;
  /** Changes under a folder (lane J's ask, for a code session's Files panel): the tree paths that changed, coalesced,
   *  or `resync` when the holder's watch dropped and the folder must be listed again. The unsubscribe ends it. */
  watch(path: string, listener: (event: { type: "changed"; paths: string[] } | { type: "resync" }) => void): Promise<Unsubscribe>;
  /** Files the user hands a plugin: components only, so absent in a host half (the page asks; the app's own dialog shows; the user chooses). Each pick
   *  needs the user's own key press or click in the page, and returns TOKENS, never paths: a token is `grant:<uuid>`, bound to
   *  this plugin. The page passes a token to its host half (`host.call`), which uses it as the path of `files.stat`,
   *  `readText`, `readBytes`, `write` and `list` (a folder grant also as `grant:<uuid>/<relative path>`), and, host half only,
   *  `files.path(token)` (lane A's) for the real path to hand its own process (ffmpeg). An open grant is read-only; a save grant is
   *  write on that one file (and reads it); a folder picked for writing carries read too. The core keeps the grants
   *  (`plugin.grant.add/remove/list`, app role) until the user removes one in Settings or the plugin is removed, and refuses
   *  places no plugin may hold (the MOSS home, secrets, the plugins folder, the user's home itself) with a reason. */
  pickOpen?(opts?: { multiple?: boolean; filters?: FilePickFilter[] }): Promise<FilePickResult>;
  pickFolder?(opts?: { forWriting?: boolean }): Promise<FilePickResult>;
  pickSave?(opts?: { suggestedName?: string; filters?: FilePickFilter[] }): Promise<FilePickResult>;
  /** The page's media URL for a file grant it holds a read on (an open grant, or a save grant): a `<video>`, `<audio>` or
   *  `<img>` takes it directly, served from the plugin's own layer origin with HTTP range support. Pure: the grant is
   *  checked when the URL is fetched, so a token of another plugin's, a folder's or a removed one's fetches nothing. */
  url?(token: string): string;
  /** A drop of files or folders on the page, as tokens like a pick's (the app reads the paths of a real drop in its own code; a
   *  page's script can't make one up). The page opts in to receiving drops the usual way, by cancelling `dragover`. */
  onDrop?(listener: (grants: FileGrant[], refused?: string) => void): Unsubscribe;
}

/** One native-dialog filter: a label and plain extensions (`mp4`, no dot). */
export interface FilePickFilter { name: string; extensions: string[] }
/** What a pick hands the page: never a path. */
export interface FileGrant { token: string; name: string; kind: "file" | "folder"; access: "read" | "write" | "readwrite"; size?: number }
export type FilePickResult = { grants: FileGrant[] } | { cancelled: true };

/** `terminal`: the user's terminals on their computers (lane F's request; lane J's PTY), for the component that draws
 *  one. Any plugin may ask for it (the owner, 2026-11-15); its OK warns that it runs commands as the user outside
 *  MOSS's sandbox, and a computer at read-only never opens one for a plugin (`refused`). Components only.
 *  What reaches a terminal is not written by the component: lane E's runtime derives it from trusted input events.
 *  `input` takes the `keydown` or `paste` event itself; a trusted key press becomes its bytes, and a trusted paste goes
 *  through the paste door, which takes the clipboard's text, brackets it when the program turned bracketed paste on,
 *  and asks the user before one of more than one line goes. An untrusted or made-up event sends nothing. */
/** `plugins.install` (the plugin index browser's, or any plugin's that the user OK'd with it): what it installs lands found, with its sealed OK card, and
 *  never runs before the user's OK (F-M2's review, S1). Components only. */
export interface PluginsApi {
  install(source: InstallSource): Promise<{ id: string; state: PluginState; card?: string }>;
}

/** Where the window is now: what `shell.state` answers and `shell.watch` hears. Never a draft, a message or a path. */
export interface ShellState {
  /** The tab showing: a bot's (`bot`, with `id`), a coding session's or an agent's (`agent`), `settings`, `plugins`, an app (`app`, its `opens` key), `archive`, a bot's editor (`bot-editor`). */
  readonly tab: { readonly kind: "bot" | "agent" | "settings" | "plugins" | "app" | "archive" | "bot-editor" | "other"; readonly id?: string };
  /** The bot whose tab shows, if one does. */
  readonly bot?: string;
  /** A window over the tab: `settings` while Settings shows over it (the tab under it stays `tab`). */
  readonly dialog?: "settings";
  /** The sidebar: rested as a rail of icons, which side it shows (the bots' or the code's), and how wide it is drawn at the
   *  window's left, its rule included (CSS pixels, as measured; absent until the window has measured it). A tab starts at
   *  its right edge. */
  readonly sidebar: { readonly collapsed: boolean; readonly side: "bots" | "code"; readonly width?: number };
  /** The panels of the tab: the views open now, and the ones it offers. */
  readonly panels: {
    readonly open: readonly string[];
    readonly available: readonly string[];
    /** The names of the panels plugins add (their ids, `<plugin id>#<key>`, are in `open` and `available`): what a button for one says. */
    readonly titles?: Readonly<Record<string, string>>;
  };
  /** How far the window's own native controls (the traffic lights) reach from the window's top left, in CSS pixels: nothing
   *  drawn may sit under them (0 where the system draws them at the other end). A tab beside the sidebar is under them only
   *  for `left` less `sidebar.width`: none when the sidebar, open or a rail, already lies under them. */
  readonly safeArea: { readonly left: number; readonly top: number };
}

/** An app button the sidebar offers: its title, icon (a file URL) and the `main`/`panel` key it opens. */
export interface ShellApp {
  readonly id: string;
  readonly title: string;
  readonly icon?: string;
}

/** The signed-in account the sidebar shows beside its settings gear. `name` is empty when nobody is signed in. */
export interface ShellAccount {
  readonly name: string;
  readonly detail?: string;
}

/** Where `shell.go` takes the window. */
export type ShellTarget =
  | { readonly bot: string }
  | { readonly session: string }
  | { readonly side: "bots" | "code" }
  | { readonly app: string }
  | { readonly page: "plugins" | "archive" }
  /** MOSS Code's start page (spec revision 20, §9.5): the `main` entry keyed `start`, or the shell's new-session page. */
  | { readonly page: "start" };

/**
 * The window itself: what a plugin that draws its own bar, its own sidebar or its own controls asks of the app, so
 * the app never has to draw a plugin's styles for it. The reads (`shell.read`) answer with where the window is; the acts
 * (`shell.control`) are the user's own: each one counts only inside the user's own key press or click in the frame that
 * calls it (any other is refused and does nothing), and none of them changes anything but the window's own place. Components
 * only. What they reach is the window of the tab the plugin's bot shows (an act for another bot's tab is refused).
 */
export interface ShellApi {
  state(): Promise<ShellState>;
  watch(listener: (state: ShellState) => void): Unsubscribe;
  /** The app buttons of the sidebar (`sidebar.app`), in its order. */
  apps(): Promise<readonly ShellApp[]>;
  /** The account row of the sidebar: who is signed in (`name`) and which computer this is when that differs (`detail`). Its press is `openSettings`. */
  account(): Promise<ShellAccount>;
  /** The bot's editor (the pencil): this tab's bot by default. */
  openBotEditor(bot?: string): Promise<void>;
  /** A panel view of this tab (`session`, `browser`, ...): open it, close it, or whichever the other. */
  openPanel(view: string, options?: { documentId?: string }): Promise<void>;
  closePanel(view: string): Promise<void>;
  togglePanel(view: string): Promise<void>;
  /** Rest the sidebar as a rail of icons (`true`) or open it (`false`); `toggleSidebar` is the other of the two. */
  setSidebar(collapsed: boolean): Promise<void>;
  toggleSidebar(): Promise<void>;
  /** Show a bot's tab, a session's, the code side or the bots' side, an app, or the Plugins or Archive page. */
  go(target: ShellTarget): Promise<void>;
  /** The settings screen, at a section if it has one. */
  openSettings(section?: string): Promise<void>;
  /** Says which of the window's two essential handles this plugin's own controls offer while its frame is shown: the sidebar's toggle (`sidebar`: its
   *  top bar draws the button that folds and opens the window's sidebar) and a region that drags the window (`drag`). With no bar, the shell adds its own
   *  minimal handle for each one nothing offers, so the user is never stranded. It never drops the window's sidebar, which looks the same on every tab. */
  provide(parts: readonly ("sidebar" | "drag")[]): Promise<void>;
  /** From a press on a region this plugin marks: the window follows the pointer until it lets go (a bar of its own that drags the window). */
  dragWindow(): Promise<void>;
}

export interface TerminalApi {
  /** In a folder of the tree on that computer (its home folder by default); `session` shows it in that panel. */
  open(opts: { computer: string; cwd?: string; session?: string; cols: number; rows: number }): Promise<{ terminalId: string }>;
  /** MOSS Code's own terminal panel: shows a tab the session's agent opened. What it said so far; its output comes by `onData`. */
  join(session: string, terminalId: string): Promise<{ data: string; exited?: { code: number | null } }>;
  input(terminalId: string, event: TerminalInputEvent): Promise<void>;
  /** Output as it comes, and `exited` once the shell ends. `pipes` is true once, with no data, when the shell runs on pipes
   *  instead of a console (Windows without its pseudo-console helper): no colours or full-screen programs there. */
  onData(terminalId: string, fn: (data: string, exited?: { code: number | null }, pipes?: boolean) => void): Unsubscribe;
  resize(terminalId: string, cols: number, rows: number): Promise<void>;
  close(terminalId: string): Promise<void>;
}

/** A DOM `keydown` `KeyboardEvent` or `paste` `ClipboardEvent` from the terminal's own element, as the browser
 *  dispatched it; typed loosely, since the SDK carries no DOM types. */
export interface TerminalInputEvent {
  readonly type: "keydown" | "paste";
  readonly isTrusted: boolean;
}

/** `browser`: the MOSS Browser's API (§12.1); DevTools calls pass only allowlisted domains. */
/** A plugin's calls carry the plugin as their caller, or, while it serves a tool call, that call's session (R7).
 *
 *  Whose tabs a call may open (#179's review, S1): acting as itself, a plugin opens tabs only in its own partition
 *  (`owner: { kind: "plugin", plugin }` with its own id); serving a tool call, only for that session or the session's
 *  own bot; and the person's own partition (`user`) only for a session the user gave its card (ruling R10). Anything
 *  else is refused.
 *
 *  On a tab the user holds, a session's calls and a plugin's own code are refused (`held`). Only a layer's command that
 *  the app saw come from the user's own click or key in that layer passes, so a view's back button works while held
 *  (L's question). A layer's calls carry `{ kind: "plugin", pluginId }`, never the user. `computer` is a computer's
 *  name, as `api.plugin.computer` gives this one. */
export interface BrowserApi {
  /** Whose tool call this is (a host half holding `browser`, F5): the session the core bound to it, its kind and
   *  its bot. A call made outside a tool call is refused. */
  toolCaller(): Promise<{ kind: "session"; sessionId: string; sessionKind: string; bot?: string }>;
  tabs(filter?: { owner?: TabOwner; computer?: string }): Promise<TabView[]>;
  /** Opens a tab headless, or shown at once in the view `show` names (L's question). */
  open(opts: { owner: TabOwner; url?: string; computer?: string; show?: { view: string; viewport: Viewport } }): Promise<TabView>;
  close(tab: string): Promise<void>;
  navigate(tab: string, url: string): Promise<TabView>;
  show(tab: string, view: string, viewport: Viewport): Promise<TabView>;
  hide(tab: string): Promise<TabView>;
  /** The person's explicit "Give back" of a tab they took over (the bot is told and goes on). A component's alone, like `show` and
   *  `hide`; it only lets go, it can never take a tab. */
  giveBack(tab: string): Promise<void>;
  /** What the person points at in the page: its parts, or with `of` (a part's place in that list, or an area) the words of what they
   *  chose. A component's alone, one call for each press of theirs; it only reads, and never a field's value. */
  point(tab: string, of?: number | BrowserPointArea): Promise<BrowserPageReading | BrowserPartWords>;
  screenshot(tab: string, opts?: { format?: "png" | "jpeg" | "webp"; quality?: number }): Promise<Screenshot>;
  /** Resolves with the DevTools method's own result, unwrapped. */
  cdp<R = unknown>(tab: string, method: string, params?: Record<string, unknown>, opts?: { viewport?: Viewport }): Promise<R>;
  onCdpEvent(tab: string, listener: (method: string, params: unknown) => void): Unsubscribe;
  /** A tab's changes, and its close, as the core's `BrowserChange` (L's question). */
  watch(listener: (change: { type: "changed"; tab: TabView } | { type: "closed"; id: string; computer: string; by: "user" | "page" | "crash" | "api" }) => void): Unsubscribe;
}

export interface UsageApi {
  /** `bot` and `session` keep one bot's or one session's rows (lane D's filters, as `usage.rows` has them). */
  rows(query: { since: number; until?: number; computer?: string; source?: UsageRow["source"]; bot?: string; session?: string; cursor?: string; limit?: number }): Promise<{ rows: UsageRow[]; next?: string }>;
  plans(): Promise<PlanReading[]>;
  /** `day` is the date in `timeZone` (an IANA name; without it, the environment's own zone); a row with no bot or session groups under `-`. */
  summary(query: { from: number; to: number; groupBy: "source" | "model" | "bot" | "computer" | "day" | "session"; bot?: string; session?: string; timeZone?: string }): Promise<{ key: string; inputTokens: number; outputTokens: number; costUsd?: number; /** The part of `costUsd` the provider itself reported; the rest is estimated. */ reportedUsd?: number; /** No cost, because it comes with a plan the person has. */ inPlan?: true; /** By model: how fast it usually answers the bots here (medians of the last four weeks). */ speed?: { tokensPerSecond?: number; firstWordMs?: number; answers: number } }[]>;
  watch(listener: (since: number) => void): Unsubscribe;
}

/** Logs: the last `lines` lines (default 200, at most 2,000), and each line from now on. A plugin's own tree's (its own
 *  id or a child's, as its Settings page shows them) with no capability; with `logs.read`, MOSS's own (`"core"`) and
 *  any other plugin's. */
export interface LogsApi {
  read(source: "core" | { plugin: string }, opts?: { lines?: number }): Promise<string[]>;
  follow(source: "core" | { plugin: string }, listener: (line: string) => void): Unsubscribe;
}

/** Where one of a plugin's downloads stands (`downloads.status`):
 *  * `absent`: not fetched on this computer (or its pinned hash changed since);
 *  * `fetching`: on its way, `got` of `size` bytes so far;
 *  * `ready`: checked against its pinned SHA-256, unpacked, and served to the plugin's own pages under `base`;
 *  * `failed`: the last fetch failed, with `error` (what went wrong, in a few words); `fetch` tries again.
 *  `size` is the archive's size from the manifest. */
export interface DownloadStatus {
  state: "absent" | "fetching" | "ready" | "failed";
  size: number;
  got?: number;
  error?: string;
  /** The URL prefix the files are served under on the plugin's own origin, `/_x/<plugin id>/<name>/`, once ready. */
  base?: string;
}

/** The archives a plugin's manifest names (`downloads`), in both halves, with no capability: its OK card names each
 *  one. A plugin reaches only its own. The engine fetches one when the plugin first asks, checks its size and SHA-256
 *  before unpacking anything, keeps it where no plugin process can write, and serves its files read-only to the
 *  plugin's own pages at `base` (scripts, styles, JSON, images, fonts, media and wasm; never HTML). */
export interface DownloadsApi {
  /** Where `name` stands now. A page polls it for progress while a fetch runs. */
  status(name: string): Promise<DownloadStatus>;
  /** Fetches `name` if it isn't ready (one fetch at a time per download: a second call waits for the same one) and
   *  resolves with its `base` once it is; rejects with why when it fails (a later call tries again). A bundled plugin,
   *  which has no OK card, calls it from the person's own press (a "Get the editor (14 MB from github.com)" button). */
  fetch(name: string): Promise<{ base: string }>;
  /** The names of its downloads for this computer's platform (a download whose `platform` names another is left out). */
  list(): Promise<string[]>;
  /** A host half's own read of one file of `name` once it is ready (a page's `index.html` that names its hashed scripts,
   *  a config): `path` inside the files `base` serves, no `..`, no link out, at most 4 MiB. `{ encoding: "utf8" }` answers
   *  text, else bytes. Any kind of file, HTML included: it is the plugin's own read, never a page served. Refused with
   *  why while it isn't ready. Host halves only. */
  read(name: string, path: string, opts: { encoding: "utf8" }): Promise<string>;
  read(name: string, path: string, opts?: { encoding?: undefined }): Promise<Uint8Array>;
  read(name: string, path: string, opts?: { encoding?: "utf8" }): Promise<string | Uint8Array>;
  /** A program file of its own ready download, for its host half to run itself (`host.process: "own"` with
   *  `host.programs: true` or `{ picks: "files" }`, whose fence reads its own downloads for this computer, never writes them). `path` is a plain
   *  path inside the files `base` serves: the file the download placed, still of the size and time it had then, reached
   *  through no link; it is made executable (0755). Answers its real `path` and `dir`, the download's files folder (a
   *  program's own folder to run in). Refused with why otherwise: not ready, changed, another platform's, or a host half
   *  that doesn't run programs. A host half in a process of its own only.
   *
   *  A plugin that ships with MOSS may name a folder MOSS's build staged for it instead of a download: `staged:<folder>`, from the
   *  tree's top folder, and `path` in it without `.exe` (`program("staged:editors/draw-cli", "draw-cli")`). The folder is checked
   *  against what the build measured before the program is answered. */
  program(name: string, path: string): Promise<{ path: string; dir: string }>;
  /** A component's import of an ES module (`.js` or `.mjs`) of its own download, once it is ready (waiting as `fetch`
   *  does): a web build's glue code, which a built client can't `import()` by a computed name. `path` is relative to the
   *  download's `base`: no `..`, `.` or empty part, no `\`, `?`, `#` or scheme. The module's own relative imports resolve
   *  under the same `base`. Components only: a host half reads files with `read`.
   *
   *  With `{ frame }`, the module runs in that frame instead (a web build that boots in a document of its own): the frame
   *  must be a child of the component's own document, with no `src` or `srcdoc`, on the component's own origin; the SDK
   *  adds `<script type="module" src="…">` for the module to the frame's document and resolves once it has loaded (it
   *  rejects when it fails to load, or when the frame isn't such a child). Its stylesheets are the plugin's own `<link>`
   *  tags, their `href` prefixed with the `base` `fetch` resolves with. */
  import(name: string, path: string): Promise<Record<string, unknown>>;
  import(name: string, path: string, opts: { frame: HTMLIFrameElement }): Promise<void>;
  import(name: string, path: string, opts?: { frame?: HTMLIFrameElement }): Promise<Record<string, unknown> | void>;
}

/** `notify`: a notification to the user through the notifiers (§10), always under the plugin's own name. The core
 *  holds it to a rate per plugin (`NOTIFY_PER_MINUTE`, `NOTIFY_PER_HOUR`), drops it when the user muted the plugin, and
 *  refuses it while an approval card waits on this computer. A title of at most 120 characters and a body of at most
 *  400 are shown; no buttons, a click only brings the app forward. `session` is not taken yet. */
export interface NotifyApi {
  send(notification: { title: string; body?: string; session?: string }): Promise<void>;
}

// -------------------------------------------------------------------------------------------------
// Streams (§5.4 "Streams"): a byte stream between a plugin's two halves, and a handler's answer as a stream
// -------------------------------------------------------------------------------------------------

/** What a stream's opener may say about it to its acceptor: plain JSON, at most 4 KiB serialized. */
export type StreamMeta = Record<string, unknown>;

export interface StreamOpenOptions {
  /** Plain data the acceptor's `accept` callback is given with the stream. */
  meta?: StreamMeta;
  /** Aborted: a stream not yet accepted rejects, an open one is cancelled. */
  signal?: AbortSignal;
}

/** What the writing end hears of its stream: the other half accepted it, or the stream was aborted (its reason). */
export type StreamOpenEvent = { type: "open"; id: string } | { type: "aborted"; reason: string };

/** What the reading end hears: a stream opened to it, its pieces in order, its end (with the `detail` the writer gave it, plain
 *  JSON of at most `STREAM_META_MAX_BYTES`: how a program's output ended), or its abort (its reason). */
export type StreamReadEvent =
  | { type: "opened"; id: string; meta: StreamMeta }
  | { type: "chunk"; id: string; data: Uint8Array }
  | { type: "end"; id: string; detail?: StreamMeta }
  | { type: "aborted"; id: string; reason: string };

/** `accept`'s answer: its `Unsubscribe` (stop accepting, abort the streams being read), and `opened`, which settles once
 *  the daemon registered this half as an acceptor of the name (a half that opens at once waits for it) or rejects with
 *  why it couldn't. */
export type StreamsAcceptHandle = Unsubscribe & { readonly opened: Promise<void> };

/** A byte stream between a plugin's own two halves (a host half and one of its components), in order, with
 *  back-pressure, ended by either side or when either side goes; for media and files, where `ui.send`'s 64 KB messages
 *  don't fit. No capability: a stream connects only one plugin's own halves (and, through `points.stream`, a caller to a
 *  handler it may already call). `open` and `accept` are what to use; the rest are what they stand on.
 *
 *  A half `accept`s a name; the other half `open`s it (a component to its host half, a host half to one of its
 *  components: the newest acceptor of the name there is picked, and none is a refusal naming why). The opener writes, the
 *  acceptor reads. At most 24 streams open at once per plugin, and its halves accept at most 48 names; a write waits while the reader hasn't consumed what it was
 *  sent (the daemon buffers 256 KiB and has 192 KiB unacknowledged at most, in pieces of at most 32 KiB). */
export interface StreamsApi {
  /** Opens `name` to the other half. Resolves once an acceptor took it, with the writable end: `write` any number of
   *  `Uint8Array`s (cut into pieces of at most 32 KiB, each awaited), `close()` ends it, `abort()` cancels it. A stream
   *  aborted by the other side (cancelled, gone, its plugin stopped) errors the writable with why. */
  open(name: string, options?: StreamOpenOptions, onEvent?: (event: StreamOpenEvent) => void): Promise<WritableStream<Uint8Array>>;
  /** Accepts the streams other halves of this plugin open to `name`: `onStream` is given each one's readable end and its
   *  `meta`. The readable acknowledges the bytes as they are read, so a slow reader slows the writer; `cancel()` cancels
   *  the stream. The returned function stops accepting and aborts the streams still being read. */
  accept(name: string, onStream: (stream: ReadableStream<Uint8Array>, meta: StreamMeta) => void): StreamsAcceptHandle;
  /** A named stream a core feature offers (`StreamHub.offer`), read by this half: the engine writes, the readable gives the bytes
   *  (and acknowledges them as they are read). Needs the capability the offer names (the screen's: `screen.remote`); a plugin that
   *  doesn't hold it is refused, and a name nothing offers is not found. Any core feature can offer one: nothing here knows what flows. */
  fromEngine(name: string, options?: { meta?: unknown; signal?: AbortSignal }): Promise<ReadableStream<Uint8Array>>;
  /** The same, the other way: this half writes (`write` any number of `Uint8Array`s, `close()` ends it) and the engine reads. */
  intoEngine(name: string, options?: { meta?: unknown; signal?: AbortSignal }): Promise<WritableStream<Uint8Array>>;
  /** What `open`'s writable stands on: one piece (at most 32 KiB) of stream `id`, resolving once the daemon has room. Only the writing end's half. */
  write(id: string, bytes: Uint8Array): Promise<void>;
  /** What `close()` stands on: no more pieces; the reader's stream ends once it has them all. */
  end(id: string): Promise<void>;
  /** What `abort()` and the reader's `cancel()` stand on: either end cancels, and the other is told `reason`. Ending an already ended stream is a no-op. */
  cancel(id: string, reason?: string): Promise<void>;
  /** What the readable stands on: the reading end says it consumed `bytes` of what it was sent. */
  ack(id: string, bytes: number): Promise<void>;
}

// -------------------------------------------------------------------------------------------------
// Turns (§5.4 "Turns"): a one-at-a-time queue the platform runs
// -------------------------------------------------------------------------------------------------

/** How the platform ended a turn its holder hadn't said was done: its limit passed, or its holder went (its frame, its
 *  host process, its plugin, or the app). */
export type TurnLoss = "limit" | "stopped";

/** A take's own events: its place while it waits, the grant, an extension, and the end. */
export type TurnEvent =
  | { type: "waiting"; ahead: number }
  | { type: "granted"; id: string; until: number }
  | { type: "extended"; until: number }
  | { type: "ended"; reason: "done" | TurnLoss };

export interface TurnOptions {
  /** How long it may be held before the platform ends it (`lost` resolves `"limit"`): default 60 s, at most 10 minutes. */
  limitMs?: number;
  /** A few words for the daemon's log and the turn's `state` (at most 200 characters). */
  note?: string;
  /** Aborted: a take still waiting leaves the queue (its promise rejects), a held turn ends as with `done`. */
  signal?: AbortSignal;
}

/** A held turn. */
export interface Turn {
  readonly id: string;
  /** When the platform ends it unless it is done or extended first (epoch ms). */
  readonly until: number;
  /** Ends it; the next taker's turn begins. */
  done(): Promise<void>;
  /** Moves `until` on by `ms`, never past 10 minutes from the grant; the new `until`. */
  extend(ms: number): Promise<number>;
  /** Settles only if the platform ended it: `"limit"` or `"stopped"`. Never after `done`. */
  readonly lost: Promise<TurnLoss>;
}

/** A turn's queue now. */
export interface TurnState {
  name: string;
  /** Who holds it: the plugin, its take's note, since and until when (epoch ms). */
  holder?: { plugin: string; note?: string; since: number; until: number };
  /** How many takes wait behind the holder. */
  waiting: number;
}

/** One-at-a-time queues (§5.4 "Turns"), in both halves. A name is `<plugin id>/<name>` (the plugin's own; another
 *  plugin's only if its manifest lists the name in `contributes.turns`), or a device turn (`device/speech`, behind
 *  `audio`). First come, first served; one holder per name. The platform ends a turn when its holder says done, when its
 *  limit passes, when the holder's frame is gone, its host process exits, its plugin stops, or the app quits (for a
 *  frame); a take still waiting leaves the queue the same ways. */
export interface TurnsApi {
  /** Waits for the caller's turn, then resolves with it. Refused (`refused`) for a name the caller may not take, and over
   *  the caps: 64 takes of one name and 256 over all its names held or waiting per plugin, 4,096 on the computer. */
  take(name: string, options?: TurnOptions, onEvent?: (event: TurnEvent) => void): Promise<Turn>;
  /** Ends the caller's own turn (or takes its waiting take out of the queue) by its id; an id already ended is a no-op. */
  done(id: string): Promise<void>;
  /** `Turn.extend` by the turn's id: the new `until`. */
  extend(id: string, ms: number): Promise<number>;
  state(name: string): Promise<TurnState>;
  /** Hears each change of the queue (a grant, an end, a take joining or leaving), from now on. */
  watch(name: string, listener: (state: TurnState) => void): Unsubscribe;
}

// -------------------------------------------------------------------------------------------------
// The object
// -------------------------------------------------------------------------------------------------

/** Members the catalog lists that no side serves yet (`ApiCallInfo.notYet` in `catalogs/api-calls.ts`): typed absent,
 *  so calling one is a type error, and the core refuses it with why ("isn't available yet"). The area's own interface
 *  keeps their shape for when they are served. */
export type NotYet<T, K extends keyof T = keyof T> = Omit<T, K> & { readonly [P in K]?: never };

export interface PluginApi {
  /** Host only. One service charge, counted once by this plugin's id for the operation. Omit costUsd when unknown.
   *  `reported`: the amount is the provider's own word. Without it the person reads it as an estimated cost. */
  recordCost?(charge: { id: string; label: string; session?: string; bot?: string; costUsd?: number; reported?: boolean }): Promise<void>;
  /** Host only. One current problem in the app's bell per key. Omit text to settle it. Never a system notification. */
  bell?(matter: { key: string; text?: string }): Promise<void>;
  readonly plugin: PluginSelf;
  readonly points: PointsApi;
  /** Its own tree's commands, and another plugin's with `call:<its top-level id>` (§5.4). */
  readonly commands: CommandsApi;
  /** In components: their own host half. */
  readonly host: HostApi;
  /** In host halves: their components. */
  readonly ui: UiSendApi;
  readonly storage: StorageApi;
  readonly net: NetApi;
  /** Only in a process of the plugin's own (§5.2). */
  readonly secrets?: SecretsApi;
  /** In host halves: the programs its manifest names, run outside the sandbox (P5). */
  readonly outside?: OutsideApi;
  /** The `moss` process's per-computer keys: the plugin's own X25519 pairs, whose private half stays in the core. */
  readonly keys?: KeysApi;
  readonly settings: SettingsApi;
  /** A sealed card that says it comes from this plugin, with its name, id and source and the text; returns only the
   *  user's answer, and no plugin can read or answer it. Denied after 10 minutes unanswered. */
  confirm(text: string): Promise<boolean>;
  /** `confirm`, with the card's id for a record that names it (lane I's ask: `PairingProof`'s `{ via: "code", card }`).
   *  A separate call, so `if (await confirm(...))` never meets an object, which is always true. */
  confirmCard?(text: string): Promise<{ allowed: boolean; card: string }>;
  /** A string from the plugin's own keys, in the user's language (§5.5). In components only: a host half's API
   *  (`HostPluginApi`) has no `t`, and the core refuses it there. */
  t(key: string, params?: Record<string, string | number>): string;

  /** `conversation.read`, `conversation.post`: each gives its own members. */
  readonly conversation?: Partial<ConversationApi>;
  /** Its own bot's memory with no capability (a bot plugin); every bot's with `memory.read`. Read-only. */
  readonly memory: MemoryApi;
  readonly bots?: BotsApi;
  /** Its own bot's routines with no capability (a bot plugin); every bot's with `routines.read`. Read-only, but for
   *  `fire`, a host half's own triggers. */
  readonly routines: RoutinesApi;
  /** `computers.read`, `computers.control`: each gives its own members. */
  readonly computers?: Partial<ComputersApi>;
  readonly devices?: DevicesApi;
  /** Components only, with `approvals`: the cards that wait for this plugin's own bot, without their text. */
  readonly approvals?: ApprovalsApi;
  readonly files?: FilesApi;
  /** The bundled `moss` tree's host halves only (its Browser tool, for the session a tool call serves): `tabs`, `open`,
   *  `close`, `navigate`, `screenshot`, `cdp` (the tool's own nine DevTools methods) and `caller`. `show`, `hide`,
   *  `giveBack`, `onCdpEvent` and `watch` are the person's panel's (a component's), not a host half's; a third-party plugin's `browser` isn't served. */
  readonly browser?: NotYet<BrowserApi, "show" | "hide" | "giveBack" | "onCdpEvent" | "watch">;
  /** Components only. `shell.read`, `shell.control`: each gives its own members. */
  readonly shell?: Partial<ShellApi>;
  /** Components only. */
  readonly terminal?: TerminalApi;
  /** Components only, of the bundled `moss` tree. */
  readonly plugins?: PluginsApi;
  /** `usage.read`: the usage rows and plan readings, read-only. */
  readonly usage?: UsageApi;
  /** Its own tree's logs with no capability; MOSS's and every other plugin's with `logs.read`. */
  readonly logs: LogsApi;
  readonly notify?: NotifyApi;
  /** Only the bundled `moss` tree's process: this computer's desktop notifications, for its notifier. */
  readonly desktop?: DesktopNotifications;
  /** One-at-a-time queues the platform runs (§5.4 "Turns"): its own turns, another plugin's it offers, the device's. */
  readonly turns: TurnsApi;
  /** Byte streams between its own two halves (§5.4 "Streams"). */
  readonly streams: StreamsApi;
  /** The archives its manifest names (`downloads`): fetched when it first asks, served to its own pages. */
  readonly downloads: DownloadsApi;
  /** Spec revision 19 (§3.6): code sessions (`sessions.read`), the activity feed (`activity.read.sessions`,
   *  `activity.read.bots`) and live pictures (`picture.read.sessions`, `picture.read.bots`) by kind. `pictures.publish`
   *  is a host half's alone, for a server whose manifest says `picture: true`. */
  readonly sessions?: SessionsApi;
  readonly talks?: TalksApi;
  readonly activity?: ActivityApi;
  readonly pictures?: PicturesApi;
  /** In host halves, no capability: `currentCaller`, whose tool call the host half is serving. */
  readonly tools?: ToolsApi;
  /** Only the bundled `moss` tree's process: the same plugin's host half on the person's other environments. */
  readonly elsewhere?: ElsewhereApi;
  /** In host halves, no capability: `complete`, one model call under the serving session's provider credentials,
   *  on that session's provider's small fast model unless the request names a model tag. */
  readonly model?: ModelApi;
}
