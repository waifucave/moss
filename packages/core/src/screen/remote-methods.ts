// The app-facing calls of the person's own engine for watching another computer (`screen.remote.*`, protocol `screen.ts`):
// role `app`, the person's own (`userOnly`). A connection's sessions end with it: the daemon calls `ScreenRemote.closeOwner` from the
// MOSS server's close hook (`daemon.ts`, where the viewer doors are wired).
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
  const parse = <S extends (typeof M)[keyof typeof M]>(spec: S, raw: unknown): ReturnType<S["params"]["parse"]> => {
    const p = spec.params.safeParse(raw ?? {});
    if (!p.success) throw new MossRpcError(ERR.INVALID_PARAMS, `${spec.name}: ${p.error.issues.map((i) => `${i.path.join(".") || "params"}: ${i.message}`).join("; ")}`);
    return p.data as never;
  };
  return {
    [M.screenRemoteDisplays.name]: async (_conn: MossConn, raw: unknown) => {
      const p = parse(M.screenRemoteDisplays, raw) as { computer: string };
      return run(() => remote.displays(p.computer));
    },
    [M.screenRemoteWatch.name]: async (conn: MossConn, raw: unknown) => {
      const p = parse(M.screenRemoteWatch, raw) as { computer: string; display?: number; main?: true; preview?: boolean; maxKbps?: number; window?: number; codecs?: string[]; viewerPlugin?: string };
      const { display } = p;
      return run<unknown>(() => display === undefined ? remote.watchOnly(conn.connId, p) : remote.watch(conn.connId, { ...p, display }));
    },
    [M.screenRemoteStop.name]: async (conn: MossConn, raw: unknown) => {
      const p = parse(M.screenRemoteStop, raw) as { session: string };
      return run(() => {
        remote.stop(conn.connId, p.session);
        return { ok: true as const };
      });
    },
  };
}
