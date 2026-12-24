// A plugin's `net.socket` across the plugin host (spec §5.4 "The keyed socket"): the messages on its two legs (the
// worker's port, structured clone; the process's pipe, JSON with bytes as base64). The socket itself is the core's: it
// dials, adds the key, and holds every limit below. The worker's end (socket-worker.ts) only looks like one.
//
//   worker → daemon  pluginHost.socketOpen     (a request) url, headers, sub-protocols, options; answers the agreed
//                                              sub-protocol once it is open.
//   worker → daemon  pluginHost.socketSend     one message, `text` or `bytes`.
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

/** What a message takes of the window: its bytes, and something for one that is almost empty. */
export const messageCost = (m: string | Uint8Array): number => Math.max(64, typeof m === "string" ? Buffer.byteLength(m) : m.length);

/** Whether a message may go now, with `onTheWay` before it. */
export const fits = (onTheWay: number, cost: number, window: number = SOCKET_LIMITS.window): boolean => onTheWay === 0 || onTheWay + cost <= window;

/** A message as its wire field. */
export const messageField = (m: string | Uint8Array): { text: string } | { bytes: Uint8Array } => (typeof m === "string" ? { text: m } : { bytes: m });
