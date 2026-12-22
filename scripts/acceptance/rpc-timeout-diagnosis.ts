// When a setup call gets no answer (the client's RpcError code -2), what the run says about why: one cheap second call on the same
// connection, and the engine log's last lines.

/** The client's code for "no answer within N ms" (client.ts). */
export const RPC_NO_ANSWER = -2;
/** The cheap liveness call: the engine answers it from its own state (ipc/moss.ts "pair.status"), touching no secret store or plugin. */
export const LIVENESS_METHOD = "pair.status";
/** How many of the engine log's last lines are printed. */
export const LOG_TAIL_LINES = 30;

export interface DiagnosisClient {
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>;
}

/** `err`'s own words if it is a no-answer error (a RpcError with code -2), else undefined. */
export const noAnswerOf = (err: unknown): { method: string } | undefined =>
  err instanceof Error && (err as { code?: unknown }).code === RPC_NO_ANSWER && typeof (err as { method?: unknown }).method === "string" ? { method: (err as unknown as { method: string }).method } : undefined;

/** The last `n` lines of an engine log's text (empty lines dropped). */
export const logTail = (text: string, n = LOG_TAIL_LINES): string[] => text.split("\n").filter((l) => l.trim() !== "").slice(-n);

/** What a second call on the connection shows: whether the engine's loop answers while the first method is stuck. */
export async function livenessSentence(client: DiagnosisClient | undefined, stuckMethod: string, now: () => number = Date.now, timeoutMs = 5_000): Promise<string> {
  if (client === undefined) return `no connection to the engine was open to ask ${LIVENESS_METHOD} on`;
  const began = now();
  try {
    await client.request(LIVENESS_METHOD, {}, timeoutMs);
    return `the engine answered ${LIVENESS_METHOD} in ${now() - began} ms: its loop is alive and ${stuckMethod} is stuck`;
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code === -1) return `the connection is closed (${LIVENESS_METHOD} was not sent)`;
    if (code === RPC_NO_ANSWER) return `nothing answered ${LIVENESS_METHOD} within ${now() - began} ms: the engine is not answering at all`;
    return `the engine refused ${LIVENESS_METHOD} (${err instanceof Error ? err.message.slice(0, 120) : String(err)}) in ${now() - began} ms: its loop is alive and ${stuckMethod} is stuck`;
  }
}

/** For a setup catch: when `err` is a no-answer error, the liveness sentence for the row's detail, and the engine log's last lines printed
 *  (`print`, one block). Anything else: undefined, nothing printed. */
export async function diagnoseNoAnswer(err: unknown, client: DiagnosisClient | undefined, logText: string, print: (block: string) => void, now: () => number = Date.now, timeoutMs = 5_000): Promise<string | undefined> {
  const stuck = noAnswerOf(err);
  if (stuck === undefined) return undefined;
  const sentence = await livenessSentence(client, stuck.method, now, timeoutMs);
  const tail = logTail(logText);
  print(`acceptance: setup got no answer to ${stuck.method}; ${sentence}; the engine log's last ${tail.length} line(s):\n${tail.join("\n")}`);
  return sentence;
}
