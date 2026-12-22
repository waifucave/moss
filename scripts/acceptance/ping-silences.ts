// The app's heartbeat silences, in the job's own log: the engine writes one line when the app's last answer to `app.ping` is
// over half its time old (packages/core/src/ipc/moss.ts, "has not answered app.ping for N ms") and another when it ends the
// app ("didn't answer app.ping"). Those lines live in the engine's log, which a CI job does not print, so a run that went
// quiet for 10 s passed with nothing said. Each engine of the run now gets its count and its lines printed at the end, and
// the app's calls to the engine that timed out (RpcCallError -32901, the app's own 10 s limit) with them: the two together
// tell a silent app from an engine that did not answer it.
//
// It is a count, not a row: whether a runner goes quiet for 7.5 s depends on the runner's load as much as on the build.

/** One engine log's heartbeat silences: the half-way lines and the ends. */
export interface PingSilences {
  /** "has not answered app.ping for N ms" lines. */
  readonly silent: readonly string[];
  /** "didn't answer app.ping for N ms" lines: the app was ended. */
  readonly ended: readonly string[];
}

const SILENT = /has not answered app\.ping for \d+ ms/;
const ENDED = /didn't answer app\.ping for \d+ ms/;

export function pingSilences(engineLog: string): PingSilences {
  const lines = engineLog.split("\n");
  return { silent: lines.filter((l) => SILENT.test(l)), ended: lines.filter((l) => ENDED.test(l)) };
}

/** The engine's line at each app connection's close: its outbound queue's peak, longest backlog and drains. */
const OUTBOUND = /app connection \d+: its outbound queue peaked at (\d+) bytes; its longest backlog (\d+) ms over (\d+) drain/;

export function outboundQueues(engineLog: string): { line: string; peakBytes: number; longestBacklogMs: number; drains: number }[] {
  return engineLog.split("\n").flatMap((line) => {
    const m = OUTBOUND.exec(line);
    return m === null ? [] : [{ line, peakBytes: Number(m[1]), longestBacklogMs: Number(m[2]), drains: Number(m[3]) }];
  });
}

/** The app's calls to the engine that went unanswered for the app's own limit (`CLIENT_ERR.TIMEOUT`). */
export function appCallTimeouts(appLog: string): string[] {
  return appLog.split("\n").filter((l) => /RpcCallError -32901\b|took longer than \d+ ms/.test(l));
}

/** The lines the run prints for one engine log (and, beside it, the app's log). */
export function silenceReport(name: string, engineLog: string, appLog?: string): string[] {
  const s = pingSilences(engineLog);
  const out = [`acceptance: ${name} app.ping silences over half the limit: ${s.silent.length}; apps ended for it: ${s.ended.length}`];
  for (const l of [...s.silent, ...s.ended].slice(0, 20)) out.push(`  ${l.slice(0, 600)}`);
  const q = outboundQueues(engineLog);
  if (q.length > 0) {
    const worst = q.reduce((a, b) => (b.longestBacklogMs > a.longestBacklogMs ? b : a));
    out.push(`acceptance: ${name} the apps' outbound queues: the longest backlog ${worst.longestBacklogMs} ms (peak ${worst.peakBytes} bytes, ${worst.drains} drains), over ${q.length} app connection(s)`);
  }
  if (appLog !== undefined) {
    const t = appCallTimeouts(appLog);
    out.push(`acceptance: the app's calls to the engine that timed out: ${t.length}`);
    for (const l of t.slice(0, 10)) out.push(`  ${l.slice(0, 300)}`);
  }
  return out;
}

/** The app's hello refusal lines (`pair: the daemon refused the hello (<why>)` and `pair: setting up the connection failed`). */
const HELLO_REFUSED = /pair: setting up the connection failed|pair: the daemon refused the hello/;
/** The app's own 5 s hello timer (apps/desktop/src/main/protocol/client.ts CLIENT_ERR.TIMEOUT): the engine did not answer in time. */
const HELLO_TIMED_OUT = /pair: the daemon refused the hello \(-32901:/;

/** Whether the app's only hello refusal is ONE timeout of its own hello timer (the app redials and pairs after it). Any coded
 *  refusal, a second timeout or a setup failure is not that. */
export function helloTimedOutOnce(appLog: string): boolean {
  const refusals = appLog.split("\n").filter((l) => HELLO_REFUSED.test(l));
  return refusals.length === 1 && HELLO_TIMED_OUT.test(refusals[0]!);
}

/** What a hello that timed out once is read by: the app's own pair step times (`start-time: pair dial|prove|hello took N ms (done at N ms)`)
 *  and the engine's app-connection lines (`[moss] app connection …`, `[moss] app peer check took N ms`), as they are in the logs. */
export function helloTimingLines(appLog: string, engineLog: string): string {
  const app = appLog.split("\n").filter((l) => /start-time: pair (dial|prove|hello)\b/.test(l) || HELLO_REFUSED.test(l)).map((l) => l.trim().slice(0, 200));
  const engine = engineLog.split("\n").filter((l) => /\[moss\] app (connection|peer check)/.test(l)).slice(0, 8).map((l) => l.trim().slice(0, 200));
  return `the app's lines: ${app.join(" | ") || "none"}; the engine's: ${engine.join(" | ") || "none"}`;
}
