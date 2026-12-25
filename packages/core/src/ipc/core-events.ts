// The daemon's `core.event` sender (C-M3 item 2; protocol rpc.ts `EventScope`, moss.ts `events.subscribe`). One
// daemon-wide event goes to each MOSS connection that may have it, and to no other:
//   * its type is a known `core` event (`MOSS_EVENTS`); a session event or an unknown type is never sent here;
//   * it parses with its schema, and what is sent is what parsed (a field the schema doesn't name never leaves);
//   * the connection's role is one the event lists, and the connection subscribed to the event's area;
//   * a plugin's connection (`layer`, `plugin-host`) also holds the event's capability, from the plugin registry
//     (`pluginCapabilities`). A shared plugin host, which runs several plugins, gets no event that needs one;
//   * the caller's own filter (`to`), for an event meant for some connections only. An owner-scoped event (a
//     terminal's output, a tab's changes, a followed tab's DevTools event, a call's output, a watched folder's
//     changes: `OWNER_SCOPED_EVENTS`) belongs to whoever owns the terminal, tab, call or watch, and is refused
//     without one;
//   * a plugin's connection never learns which device answered a card (`card_resolved` without `device`);
//   * an event about one plugin (`PLUGIN_OWN_EVENTS`: its host half's `ui.send`, its store's changes) goes only to that
//     plugin's own connections.
// A connection whose send throws (it just closed) doesn't stop the others. Remote and web clients, which lane H's
// link brings in as MOSS connections, are routed the same way.
import { MOSS_EVENTS, CORE_EVENT_NOTIFICATION, PLUGIN_ROLES, SIDE_CHATS_FEATURE, pluginMayHear } from "@waifucave/moss-protocol";
import { isCodeWindow, type MossConn } from "./moss";

/** Events that belong to one owner (a session's or a plugin's terminal, tab, call or watch), sent only with `to`. */
export const OWNER_SCOPED_EVENTS: ReadonlySet<string> = new Set([
  "terminal_output", "tab_changed", "tab_closed", "cdp_event", "tool_output", "tree_changed", "plugin_api_event",
]);

/** Events about one plugin that only that plugin's own connections get (`pluginOf`, from the connection's token, never
 *  the event's word alone): a host half's message to its components and its store's changes. */
export const PLUGIN_OWN_EVENTS: ReadonlySet<string> = new Set(["plugin_ui_message", "plugin_store_changed", "plugin_settings_changed", "plugin_point_changed", "plugin_api_event"]);
/** Own events that go only to a plugin that is on and running (`pluginRunning`). */
const RUNNING_ONLY_EVENTS: ReadonlySet<string> = new Set(["plugin_settings_changed"]);

/** Fields a plugin's connection doesn't get, by event type. */
const PLUGIN_WITHHELD: Readonly<Record<string, readonly string[]>> = {
  card_resolved: ["device"],
  // A plugin's events reach a layer as ids and states only (`plugins.watch`): never where a plugin's folder is, nor
  // any reason text.
  plugin_found: ["folder"],
  plugin_changed: ["reason", "waitingFor"],
};

/** Fields only the user's own terminal gets (a `cli` connection whose caller is the user, `{ kind: "user", client: "cli" }`: never a CLI
 *  a bot's or an agent's session runs, which has role `cli` too but calls as that session), by event type: the pairing's four words. Everyone else, the apps and
 *  the plugins' pages with them, learn the step; the words are drawn by the engine in the add card's sealed frame (§5.5), so a
 *  page can neither show them (they would prove nothing) nor hand them back. */
const TERMINAL_ONLY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  pairing_changed: ["words"],
};

/** The person's own terminal: role `cli` and a caller that is the user's (a CLI started inside a session's process is `cli` too, but its caller is that session). */
function isUsersTerminal(conn: MossConn): boolean {
  return conn.role === "cli" && conn.caller.kind === "user" && conn.caller.client === "cli";
}

/** A `core` event as a lane hands it over: its `type`, and `ts` (the shared clock's) unless the sender stamps it. */
export interface CoreEventInput {
  type: string;
  ts?: number;
  [key: string]: unknown;
}

export interface CoreEventRouting {
  connections(): Iterable<MossConn>;
  /** A plugin's granted capabilities (lane B's registry); undefined: none. The bundled tree's host asks for `moss`. */
  pluginCapabilities?(pluginId: string): readonly string[] | undefined;
  /** Whether a plugin is on and in a running state (`grantsInForce`'s rule); a plugin's own settings changes go only
   *  to one that is. Absent: none is. */
  pluginRunning?(pluginId: string): boolean;
  /** The shared clock, for an event without `ts`. */
  now?(): number;
  log?(line: string): void;
}

export interface CoreEventOptions {
  /** Only these connections, among those the rules above allow. */
  to?(conn: MossConn): boolean;
  /** Of the plugins' connections (a layer, a host half), only those whose plugin this lets through; the app's and the
   *  other roles are untouched. An approval card's events use it: a plugin hears its own bot's cards. */
  forPlugin?(pluginId: string, capabilities: readonly string[]): boolean;
  /** Never the connection of a paired device this says no to (a card about that device, or one only a computer answers,
   *  `ApprovalRequest.aboutDevice` / `computersOnly`): whatever role it comes in. */
  exceptDevice?(device: string): boolean;
}

/** The paired device a connection speaks for (a device link's), none for one on this computer. */
export function deviceOfConn(conn: Pick<MossConn, "caller">): string | undefined {
  const c = conn.caller as { kind: string; device?: string };
  return c.kind === "user" || c.kind === "peer" ? c.device : undefined;
}

/** The plugin a plugin connection speaks for: a layer's own, an own host's, `moss` for the bundled tree's host; a
 *  shared host has none. */
function pluginOf(conn: MossConn): string | undefined {
  if (conn.role === "layer") return conn.caller.kind === "plugin" ? conn.caller.pluginId : undefined;
  if (conn.hostProcess?.hostProcess === "moss") return "moss";
  if (conn.hostProcess?.hostProcess === "own") return conn.hostProcess.pluginId;
  return undefined;
}

/** Sends `event` as `core.event` to every connection that may have it; how many it went to. */
export function sendCoreEvent(r: CoreEventRouting, event: CoreEventInput, opts: CoreEventOptions = {}): number {
  const spec = MOSS_EVENTS.get(event.type);
  if (spec === undefined || spec.scope !== "core") {
    r.log?.(`[core.event] not a core event, not sent: ${JSON.stringify(String(event.type).slice(0, 64))}`);
    return 0;
  }
  if (OWNER_SCOPED_EVENTS.has(spec.type) && opts.to === undefined) {
    r.log?.(`[core.event] a ${spec.type} event belongs to its owner and came with no \`to\`; not sent`);
    return 0;
  }
  const parsed = spec.schema.safeParse(event.ts === undefined ? { ...event, ts: (r.now ?? Date.now)() } : event);
  if (!parsed.success) {
    r.log?.(`[core.event] a ${spec.type} event didn't parse; not sent`);
    return 0;
  }
  const without = (data: unknown, keys: readonly string[] | undefined): unknown => {
    if (keys === undefined) return data;
    const copy = { ...(data as Record<string, unknown>) };
    for (const k of keys) delete copy[k];
    return copy;
  };
  const forTerminal: unknown = parsed.data;
  const forApps = without(forTerminal, TERMINAL_ONLY_FIELDS[spec.type]);
  const forPlugins = without(forApps, PLUGIN_WITHHELD[spec.type]);
  let sent = 0;
  for (const conn of r.connections()) {
    if (!spec.roles.includes(conn.role) || !conn.areas.has(spec.area)) continue;
    if (spec.capability !== undefined && PLUGIN_ROLES.includes(conn.role)) {
      const plugin = pluginOf(conn);
      // A capability by kind (`activity.read.*`, `conversation.*`, `picture.read.*`) is the one of the event's own kind, read
      // from its payload (`pluginMayHear`); an event that names no kind is heard by no plugin, never matched by prefix.
      if (plugin === undefined || !pluginMayHear(spec, r.pluginCapabilities?.(plugin) ?? [], parsed.data)) continue;
    }
    // A plugin's own event reaches, of the plugins, that plugin alone; of the user's clients, only those its spec names
    // (the app's main process hears a setting's key change, for a surface entry's `when.setting`; never its value).
    if (PLUGIN_OWN_EVENTS.has(spec.type) && PLUGIN_ROLES.includes(conn.role) && pluginOf(conn) !== (parsed.data as { pluginId?: unknown }).pluginId) continue;
    // A plugin's settings changes reach its own connection only while it is on and running (a turned-off plugin's
    // frame that still holds a connection hears nothing of them).
    if (RUNNING_ONLY_EVENTS.has(spec.type) && PLUGIN_ROLES.includes(conn.role) && r.pluginRunning?.(pluginOf(conn)!) !== true) continue;
    if (opts.to !== undefined && !opts.to(conn)) continue;
    // A private chat is known to MOSS Code's windows alone: no phone, plugin, terminal or other program hears of it.
    if (spec.type === "session_changed" && (parsed.data as { session: { private?: true } }).session.private === true && !isCodeWindow(conn)) continue;
    // A phone app that doesn't show side chats would list one as a session of its own.
    if (spec.type === "session_changed" && conn.role === "remote" && (parsed.data as { session: { sideOf?: string } }).session.sideOf !== undefined && !conn.features.includes(SIDE_CHATS_FEATURE)) continue;
    if (opts.exceptDevice !== undefined) {
      const device = deviceOfConn(conn);
      if (device !== undefined && opts.exceptDevice(device)) continue;
    }
    if (opts.forPlugin !== undefined && PLUGIN_ROLES.includes(conn.role)) {
      const who = pluginOf(conn);
      if (who === undefined || !opts.forPlugin(who, r.pluginCapabilities?.(who) ?? [])) continue;
    }
    try {
      conn.notify(CORE_EVENT_NOTIFICATION, PLUGIN_ROLES.includes(conn.role) ? forPlugins : isUsersTerminal(conn) ? forTerminal : forApps);
      sent++;
    } catch {
      // closing: its close handler removes it
    }
  }
  return sent;
}
