// A TEST SEAM (the acceptance's slow-link measurement): with `MOSS_TEST_MOUNT_TRACE=1`, a source or test-marked engine
// logs one line per live-folder request and per holder call, with times and outcomes only (a method, an id, sizes,
// milliseconds, an errno; never a path or a payload). A release build (`__MOSS_TEST_BUILD__` defined false) never does.
declare const __MOSS_TEST_BUILD__: string | false | undefined;

const testable = typeof __MOSS_TEST_BUILD__ === "undefined" || typeof __MOSS_TEST_BUILD__ === "string";

export const mountTraceOn = testable && process.env.MOSS_TEST_MOUNT_TRACE === "1";

export function mountTrace(line: string): void {
  if (mountTraceOn) console.error(`mount trace: ${Date.now()} ${line}`);
}
