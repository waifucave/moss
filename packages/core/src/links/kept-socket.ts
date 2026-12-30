// The handshake's sockets (a pair's and the account's) as a computer keeps them: a ping every 30 s, and one whose pings go unanswered is given up. A
// connection that dies on the way (a network that went away, a machine that slept) often says nothing: without this the computer would wait on it for a
// peer's record or a "dial now" that never comes. The service has taken such a socket for stale by then too.
/** How often a socket says that it is there, as the format asks. */
export const PING_MS = 30_000;
/** A socket that stays this many pings without anything coming in is taken for dead. */
const SILENT_PINGS = 2.5;
/** What `closed` is told of a socket given up for its silence (the service's own code for a stale one). */
export const CLOSE_STALE = 4009;

/** Pings `ws` and tells `closed` once: when it closes, or when nothing has come in for too long. Returns the end of the pings. */
export function keepSocket(ws: WebSocket, closed: (code: number) => void, pingMs = PING_MS): () => void {
  let heardAt = Date.now(), over = false;
  const heard = (): void => { heardAt = Date.now(); };
  const stop = (): void => { clearInterval(timer); };
  const done = (code: number): void => {
    stop();
    if (over) return;
    over = true;
    closed(code);
  };
  const timer = setInterval(() => {
    if (Date.now() - heardAt > pingMs * SILENT_PINGS) {
      done(CLOSE_STALE);
      try { ws.close(CLOSE_STALE, "stale"); } catch { /* closed already */ }
      return;
    }
    // (1: open.)
    if (ws.readyState === 1) ws.send("ping");
  }, pingMs);
  (timer as { unref?: () => void }).unref?.();
  ws.addEventListener("open", heard);
  ws.addEventListener("message", heard);
  ws.addEventListener("close", (ev) => done(ev.code));
  return stop;
}
