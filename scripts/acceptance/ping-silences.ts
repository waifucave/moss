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
