// Mounting the screen on a daemon: the host over the daemon's link transport, its three calls, and the link stream a
// viewer opens for input (`screen.control`). The helper starts only when a call first needs it.
import { SCREEN_CONTROL_LABEL } from "@waifucave/moss-protocol";
import type { LinkStream } from "../contracts/link-transport";
import type { MethodContext, MethodHandler } from "../rpc/handler";
import { screenHelperFor, type ScreenHelperChoice } from "./binary";
import { ScreenHost, type ScreenHostOptions } from "./host";
import { screenMethodHandlers } from "./methods";

export interface MountScreenOptions extends Omit<ScreenHostOptions, "helper"> {
  /** The helper this computer has (`screenHelperFor`), or why it has none. */
  helper?: ScreenHelperChoice;
  transport: ScreenHostOptions["transport"] & { onStream: (label: string, fn: (stream: LinkStream, meta: unknown, from: string) => void) => () => void };
  deviceOf?: (ctx: MethodContext) => string | undefined;
}

export interface MountedScreen {
  host: ScreenHost;
  handlers: Record<string, MethodHandler>;
  close(): void;
}

export function mountScreen(o: MountScreenOptions): MountedScreen {
  const { helper, transport, deviceOf, ...rest } = o;
  const host = new ScreenHost({ ...rest, transport, helper: helper ?? screenHelperFor() });
  const offStream = transport.onStream(SCREEN_CONTROL_LABEL, (stream, meta, from) => host.attachControl(stream, meta, from));
  return {
    host,
    handlers: screenMethodHandlers({ host, ...(deviceOf !== undefined ? { deviceOf } : {}) }),
    close() {
      offStream();
      host.close();
    },
  };
}
