/** A command's own deadline, independent of how long a caller waits for output. */
export const NO_TIME_LIMIT_MS = 0;
export const BACKGROUND_MAX_MS = 7_200_000;

/** Match the runtime's background Bash timeout. Only a positive request sets a deadline. */
export function backgroundTimeoutMs(requested: unknown): number {
  return typeof requested === "number" && Number.isFinite(requested) && requested > 0
    ? Math.min(Math.ceil(requested), BACKGROUND_MAX_MS)
    : NO_TIME_LIMIT_MS;
}
