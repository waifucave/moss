// The app-facing calls of the person's own engine for watching another computer (`screen.remote.*`, protocol `screen.ts`):
// role `app`, the person's own (`userOnly`). A connection's sessions end with it (`closeOwner`, from the server's close hook).
import { ERR, MOSS_ERR, SCREEN_REMOTE_METHODS } from "@waifucave/moss-protocol";
import { MossRpcError, type MossConn, type MossHandler } from "../ipc/moss";
import { ScreenRemoteError, type ScreenRemote } from "./remote";

const CODES = { not_found: ERR.NOT_FOUND, offline: MOSS_ERR.COMPUTER_OFFLINE, refused: ERR.INVALID_REQUEST, failed: ERR.INVALID_REQUEST, closed: ERR.INVALID_REQUEST } as const;

async function run<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof ScreenRemoteError) throw new MossRpcError(CODES[e.code], e.message, { code: e.code });
    throw e;
  }
}

export function screenRemoteHandlers(remote: ScreenRemote): Record<string, MossHandler> {
  const M = SCREEN_REMOTE_METHODS;
  const parse = <T extends keyof typeof M>(spec: (typeof M)[T], raw: unknown): ReturnType<(typeof M)[T]["params"]["parse"]> => {
    const p = spec.params.safeParse(raw ?? {});
    if (!p.success) throw new MossRpcError(ERR.INVALID_PARAMS, `${spec.name}: ${p.error.issues.map((i) => `${i.path.join(".") || "params"}: ${i.message}`).join("; ")}`);
    return p.data as never;
  };
  return {
    [M.screenRemoteDisplays.name]: async (_conn: MossConn, raw: unknown) => {
      const p = parse("screenRemoteDisplays", raw) as { computer: string };
      return run(() => remote.displays(p.computer));
    },
    [M.screenRemoteWatch.name]: async (conn: MossConn, raw: unknown) => {
      const p = parse("screenRemoteWatch", raw) as { computer: string; display: number; maxKbps?: number; window?: number };
      return run(() => remote.watch(conn.connId, p));
    },
    [M.screenRemoteStop.name]: async (conn: MossConn, raw: unknown) => {
      const p = parse("screenRemoteStop", raw) as { session: string };
      return run(() => {
        remote.stop(conn.connId, p.session);
        return { ok: true as const };
      });
    },
  };
}
