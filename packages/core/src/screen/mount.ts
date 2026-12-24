// Mounting the screen on a daemon: the host over the daemon's link transport, its three calls, and the link stream a
// viewer opens for input (`screen.control`). The helper starts only when a call first needs it.
import { SCREEN_CONTROL_LABEL } from "@waifucave/moss-protocol";
import type { LinkStream } from "../contracts/link-transport";
import type { MossHandler } from "../ipc/moss";
import type { MethodContext, MethodHandler } from "../rpc/handler";
import { screenHelperFor, type ScreenHelperChoice } from "./binary";
import { ScreenHost, type ScreenHostOptions } from "./host";
import { screenMethodHandlers, type ScreenMethodOptions } from "./methods";
import { ScreenRemote, type ScreenRemoteOptions } from "./remote";
import { screenRemoteHandlers } from "./remote-methods";

export interface MountScreenOptions extends Omit<ScreenHostOptions, "helper" | "watched"> {
  /** A live screen is watched here now, or none any more: this computer's own by somebody, or another's in a window of this one. */
  live?(on: boolean): void;
  /** The helper this computer has (`screenHelperFor`), or why it has none. */
  helper?: ScreenHelperChoice;
  transport: ScreenHostOptions["transport"] & { onStream: (label: string, fn: (stream: LinkStream, meta: unknown, from: string) => void) => () => void };
  deviceOf?: (ctx: MethodContext) => string | undefined;
  self?: ScreenMethodOptions["self"];
  relayed?: ScreenMethodOptions["relayed"];
  /** What can't be done from elsewhere while no one is here; this computer's own settings by default. */
  away?: () => Promise<string[]>;
  /** The person's own app watching another computer through this engine (`screen.remote.*`): the computer's device by its name. Left out: none. */
  remote?: Pick<ScreenRemoteOptions, "deviceOf" | "call" | "attachMs">;
}

export interface MountedScreen {
  host: ScreenHost;
  handlers: Record<string, MethodHandler>;
  /** The `screen.remote.*` calls of the app's connection (role `app`), and the engine behind them; none when `remote` wasn't given. */
  remote?: ScreenRemote;
  remoteHandlers?: Record<string, MossHandler>;
  close(): void;
}

export function mountScreen(o: MountScreenOptions): MountedScreen {
  const { live, helper, transport, deviceOf, away, self, relayed, remote: remoteOpts, ...rest } = o;
  const start = helper ?? screenHelperFor();
  const copy = "unavailable" in start ? undefined : start.copy;
  const counts = { here: 0, there: 0 };
  const watched = (side: keyof typeof counts) => (n: number) => { counts[side] = n; live?.(counts.here + counts.there > 0); };
  const host = new ScreenHost({ ...rest, watched: watched("here"), transport, helper: start });
  const offStream = transport.onStream(SCREEN_CONTROL_LABEL, (stream, meta, from) => host.attachControl(stream, meta, from));
  const remote = remoteOpts === undefined ? undefined : new ScreenRemote({ transport, watched: watched("there"), ...(copy !== undefined ? { copy } : {}), deviceOf: remoteOpts.deviceOf, call: remoteOpts.call, ...(remoteOpts.attachMs !== undefined ? { attachMs: remoteOpts.attachMs } : {}), ...(o.log !== undefined ? { log: o.log } : {}) });
  return {
    host,
    handlers: screenMethodHandlers({ host, ...(away !== undefined ? { away } : {}), ...(deviceOf !== undefined ? { deviceOf } : {}), ...(self !== undefined ? { self } : {}), ...(relayed !== undefined ? { relayed } : {}) }),
    ...(remote !== undefined ? { remote, remoteHandlers: screenRemoteHandlers(remote) } : {}),
    close() {
      offStream();
      remote?.close();
      host.close();
    },
  };
}
