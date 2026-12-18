/**
 * The reason a mount helper gave on stderr, shared by the macOS/Linux starter and the Windows one.
 *
 * Lines ahead of the reason that are not the reason: a test build's `moss-mount trace:` lines, and the Windows helper's
 * status lines (`deadline …`, `hardened: …`, `kept for …`, `mounted …`) that it prints before the mount completes.
 */

/** The forms of refusal the manager's start retry tries again (manager.ts's start loop matches the same three; keep in step). */
export const RETRIED_REFUSAL = /mount was refused|input\/output error|timed out/i;

const TRACE = /^moss-mount trace:/;
/** The Windows helper's own progress lines (native/mount/src/windows: mod.rs, fs.rs), never a reason a start failed. */
const STATUS = /^moss-mount: (deadline \d|hardened: |kept for \d|mounted |served: |data mode |invalidat|the leases weren't applied|the backstop )/;

/** The first line that is a retried refusal; else the first that is neither a trace nor a status line; else undefined (the caller's exit-code text shows). */
export function helperReason(stderr: string, max = 200): string | undefined {
  const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "" && !TRACE.test(l));
  return (lines.find((l) => RETRIED_REFUSAL.test(l)) ?? lines.find((l) => !STATUS.test(l)))?.slice(0, max);
}
