// For the services' end-to-end harnesses (services/*/test/node/serve.mjs), which run a Worker on wrangler's local
// runtime (workerd) through `createTestHarness`: the harness has a port before the Worker answers on it, and after the
// `update()` each harness makes (to give the Worker its own origin) the runtime reloads. On a slow runner (Windows CI)
// the first requests then hang or are refused, so a harness hands out its URL only once the Worker itself answers.

/**
 * Checks the harness listens on 127.0.0.1 (never `localhost`, which Windows tries as ::1 first), then waits until the
 * Worker answers `GET /` with a JSON body (its own error response; wrangler's proxy answers otherwise), each try with
 * its own timeout so a request that hangs is tried again. Logs the wait to stderr, so a slow runner shows in CI logs.
 *
 * @param {URL} url what the harness's `listen()` resolved to
 * @param {{ label: string, limitMs?: number, tryMs?: number }} options
 * @returns {Promise<string>} the origin to hand out
 */
export async function workerReady(url, { label, limitMs = 75_000, tryMs = 5_000 }) {
  if (url.hostname !== "127.0.0.1") throw new Error(`the ${label} harness listens on ${url.hostname}, not 127.0.0.1`);
  const origin = url.origin;
  const started = Date.now();
  let last = "no answer";
  while (Date.now() - started < limitMs) {
    try {
      const response = await fetch(`${origin}/`, { signal: AbortSignal.timeout(tryMs) });
      const body = await response.text();
      if ((response.headers.get("content-type") ?? "").includes("application/json")) {
        process.stderr.write(`${label} harness: the Worker answered at ${origin} after ${Date.now() - started} ms\n`);
        return origin;
      }
      last = `${response.status} ${body.slice(0, 80)}`;
    } catch (err) {
      last = String(err?.message ?? err);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`the ${label} Worker didn't answer at ${origin} within ${limitMs} ms (last: ${last})`);
}

/**
 * Watches a Worker that has answered, from inside its own harness process, and ends that process when the Worker
 * stops answering: the listener on the port is workerd, behind this process, so workerd can end while this
 * process stays alive on its stdin — the port then refuses connections and a test waits out its own long
 * timeouts ("the handshake can't be reached") with nothing anywhere saying the Worker is gone. Three probes in
 * a row that are refused, hang past `tryMs`, or come back 5xx end this process with a line on stderr saying so;
 * the harness in the test process watches this process and reports its end, with its last lines, at once.
 * A Worker that ended refuses at once. One that only waits for a busy runner has 20 s to answer each time.
 *
 * A probe is `GET /`, which every Worker here answers 404 before any rate limit (each route checks its path
 * first), so probing spends none of the limits the rows under test count against. The timer does not hold this
 * process open on its own: stdin closing is still the way it stops.
 *
 * @param {string} origin the Worker's origin, as `workerReady` returned it
 * @param {string} label the harness's name, as in its ready line
 * @param {{ intervalMs?: number, failures?: number, tryMs?: number }} [options]
 * @returns {() => void} stops watching
 */
export function watchOrigin(origin, label, { intervalMs = 1_000, failures = 3, tryMs = 20_000 } = {}) {
  let strikes = 0;
  let probing = false;
  let last = "no answer";
  const probe = async () => {
    if (probing) return;
    probing = true;
    let answered = false;
    try {
      const response = await fetch(`${origin}/`, { signal: AbortSignal.timeout(tryMs) });
      await response.text().catch(() => undefined);
      answered = response.status < 500;
      last = `${response.status}`;
    } catch (err) {
      last = String(err?.message ?? err);
    } finally {
      probing = false;
    }
    if (answered) {
      strikes = 0;
      return;
    }
    if (++strikes >= failures) {
      process.stderr.write(
        `${label} harness: the Worker stopped answering at ${origin} (${failures} probes in a row failed; last: ${last}), so this harness ends and the test hears why from its watcher\n`,
      );
      process.exit(1);
    }
  };
  const timer = setInterval(() => void probe(), intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
