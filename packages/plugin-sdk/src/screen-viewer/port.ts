// Watching and driving another of the person's computers from a window of the app's own (protocol `screen.ts`, `screen.remote.*`): the port the
// window's bridge serves for it. The window (`window/panel/EnvironmentScreen.tsx`, MOSS Code's own view of a screen over this port) decodes, draws and maps the person's input; main (`main/remote-screen.ts`) holds the connection to the engine, starts the session
// and carries the stream bytes through the engine's window door (`stream.open`, `stream.write`, `stream.ack`, `stream.event`).
import type { ScreenDisplay, ScreenOs } from "@waifucave/moss-protocol";

/** One display of another computer, as `screen.remote.displays` says, with the kind of that computer (`os`; none: a Mac). */
export type RemoteDisplay = ScreenDisplay & { os?: ScreenOs };

/** An environment with none or several displays, when none was named. */
export type RemoteDisplays = { ok: true; displays: RemoteDisplay[]; reason?: string; /** What can't be done while no one is at that environment. */ away?: string[] };

/** One of the person's environments, as `computer.list` says it; `link` "self": this one. */
export interface RemoteEnvironment { name: string; state: string; hasDisplay: boolean; link?: string }

/** A session started: the engine's own id for it, the frames it may have unacknowledged, and whether it is relayed (stills only). */
export type RemoteWatch = { ok: true; session: string; /** That computer's own name for the watch, which taking its screen over goes by. */ stream?: string; window: number; relayed: boolean; stills: boolean; /** The one display, when none was named. */ only?: RemoteDisplay; away?: string[] } | { ok: false; why: string };

/** What MOSS's main process gives the panel for a remote screen. */
export interface RemoteScreenPort {
  environments(): Promise<RemoteEnvironment[]>;
  /** Watches that display, or, with none named, the only one; with none or several nothing is watched and they are the answer. `main`: of several
   *  the main one. `codecs`: what this window can decode beyond H.264 Baseline. */
  watch(computer: string, display?: number, main?: true, codecs?: readonly string[]): Promise<RemoteWatch | RemoteDisplays>;
  /** The viewer's frames (acks and inputs, the uplink's format), in order; at most 64 KiB a call. */
  write(session: string, bytes: Uint8Array): Promise<void>;
  /** The window consumed this many bytes of the session's downlink: the engine may send more. */
  consumed(session: string, bytes: number): void;
  /** Ends the session on both computers. */
  stop(session: string): Promise<void>;
  /** The downlink's bytes as they arrive. Returns the way to stop listening. */
  onData(fn: (session: string, bytes: Uint8Array) => void): () => void;
  /** The session is over without the window asking: the stream ended, the engine stopped it, or the connection to the engine was lost. */
  onEnd(fn: (session: string, why: string) => void): () => void;
}
