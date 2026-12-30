// A plugin's `net.socket` across the plugin host (spec §5.4 "The keyed socket"): the messages on its two legs (the
// worker's port, structured clone; the process's pipe, JSON with bytes as base64). The socket itself is the core's: it
// dials, adds the key, and holds every limit below. The worker's end (socket-worker.ts) only looks like one.
//
//   worker → daemon  pluginHost.socketOpen     (a request) url, headers, sub-protocols, options; answers the agreed
//                                              sub-protocol once it is open.
//   worker → daemon  pluginHost.socketSend     one message, `text` or `bytes`; a long text as its UTF-8 (`utf8`).
//   daemon → worker  pluginHost.socketSent     that much of it is on its way to the server.
//   daemon → worker  pluginHost.socketMessage  the server's next message.
//   worker → daemon  pluginHost.socketRead     the plugin took that much.
//   worker → daemon  pluginHost.socketClose    the plugin closes it, or lets go of one still opening.
//   daemon → worker  pluginHost.socketClosed   it ended: its last message.
//
// Each way holds a window: a message goes when it fits in it, or when nothing else is on its way (so one bigger than
// the window still goes, alone). What doesn't fit waits with its sender: the plugin's in its own worker, the server's
// with the server, whose connection the core stops reading meanwhile.
import { FETCH_LIMITS } from "./fetch-wire";

export const SOCKET_LIMITS = {
  /** Sockets open at once: one plugin's, and one plugin-host process's. */
  perPlugin: 4,
  perProcess: 16,
  /** One message, either way. */
  messageBytes: 1024 * 1024,
  /** What is on its way at once, each way. */
  window: 256 * 1024,
  /** What all of one plugin's sockets may hold at once of messages the server hasn't taken yet. */
  heldBytes: 64 * 1024 * 1024,
  /** Silence, both ways, before it closes; a plugin may ask for less, never more. */
  idleMs: 5 * 60_000,
  /** Its life in all. */
  lifetimeMs: 65 * 60_000,
  /** How long messages the plugin doesn't take are kept once the socket has ended. */
  leftoverMs: 60_000,
  urlChars: FETCH_LIMITS.urlChars,
  headerPairs: FETCH_LIMITS.headerPairs,
  headerBytes: FETCH_LIMITS.headerBytes,
} as const;

/**
 * The limits of a model plugin's sockets (a plugin with a `models` entry): its adapter keeps one per conversation (the
 * Responses API's WebSocket mode), and a conversation's first request is its whole history.
 *
 * - The runtime keeps 32 conversations a provider and lets the longest unused go, but never one that is answering: 48 is
 *   those and 16 more answering at once. The process's own count is apart from the other plugins', so neither takes the
 *   other's room.
 * - 16 MiB is what a request's body may be on the ordinary way too (`FETCH_LIMITS.bodyBytes`), and the link's longest
 *   line holds one (`LINK_LINE_MAX`). A longer one goes as an ordinary request.
 * - `heldBytes` (64 MiB a plugin) is what bounds the memory, not 48 times 16 MiB: a request that doesn't fit in it now
 *   goes as an ordinary one.
 */
export const MODEL_SOCKET_LIMITS = { ...SOCKET_LIMITS, perPlugin: 48, perProcess: 128, messageBytes: FETCH_LIMITS.bodyBytes } as const;

export type SocketLimits = { readonly [K in keyof typeof SOCKET_LIMITS]: number };

/** The limits a plugin's sockets are held to, by whether it brings models. */
export const socketLimitsFor = (models: boolean): SocketLimits => (models ? MODEL_SOCKET_LIMITS : SOCKET_LIMITS);

/** Whether a plugin brings models, by its manifest. */
export const bringsModels = (r: { manifest?: { contributes?: { models?: readonly unknown[] } } } | undefined): boolean => (r?.manifest?.contributes?.models?.length ?? 0) > 0;

/** A text longer than this crosses as its UTF-8 bytes: as JSON, a request full of quotes would be twice its length. */
export const LONG_TEXT_BYTES = 1024 * 1024;

/** What a message takes of the window: its bytes, and something for one that is almost empty. */
export const messageCost = (m: string | Uint8Array): number => Math.max(64, typeof m === "string" ? Buffer.byteLength(m) : m.length);

/** Whether a message may go now, with `onTheWay` before it. */
export const fits = (onTheWay: number, cost: number, window: number = SOCKET_LIMITS.window): boolean => onTheWay === 0 || onTheWay + cost <= window;

/** A message as its wire field. */
export const messageField = (m: string | Uint8Array): { text: string } | { bytes: Uint8Array } => (typeof m === "string" ? { text: m } : { bytes: m });

/** The plugin's message as its wire field: a long text as its UTF-8. */
export const sentField = (m: string | Uint8Array, cost: number): { text: string } | { bytes: Uint8Array } | { utf8: Uint8Array } =>
  typeof m === "string" && cost > LONG_TEXT_BYTES ? { utf8: new TextEncoder().encode(m) } : messageField(m);
