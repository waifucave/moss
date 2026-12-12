import { expect, test } from "bun:test";
import { appCallTimeouts, helloTimedOutOnce, helloTimingLines, outboundQueues, pingSilences, silenceReport } from "./ping-silences";

const ENGINE = [
  "[plugins] plugins: ex-fit's client built (1350 bytes)",
  "[moss] the app (connection 3) has not answered app.ping for 8837 ms (pings unanswered 1; queued for it 0 bytes; its oldest call in the engine none; this tick 5001 ms after the last)",
  "[plugins] plugins: ex-fit-tile's client built (889 bytes)",
  "[moss] the app (connection 3) didn't answer app.ping for 15000 ms",
  "[moss] app connection 3: its outbound queue peaked at 2400000 bytes; its longest backlog 9800 ms over 290 drain(s)",
  "[moss] app connection 5: its outbound queue peaked at 0 bytes; its longest backlog 0 ms over 0 drain(s)",
].join("\n");

test("an engine log's half-way silences and ends are counted apart", () => {
  const s = pingSilences(ENGINE);
  expect(s.silent).toHaveLength(1);
  expect(s.ended).toHaveLength(1);
  expect(pingSilences("[moss] app connection 3 (moss-app) counts as user\n")).toEqual({ silent: [], ended: [] });
});

test("the app's timed-out calls are counted from its log", () => {
  const app = [
    "2026-12-05T16:22:49.626Z surface: moss/character's settings couldn't be read (RpcCallError -32901); its surfaces that need one stay closed",
    "2026-12-05T16:22:49.886Z pair: reloading the registry failed: RpcCallError -32901",
    "2026-12-05T16:22:50.421Z layers: moss/settings's layer connected to the core",
  ].join("\n");
  expect(appCallTimeouts(app)).toHaveLength(2);
});

test("the report says the counts first, then the lines", () => {
  const out = silenceReport("daemon-1", ENGINE, "pair: reloading the registry failed: RpcCallError -32901\n");
  expect(out[0]).toBe("acceptance: daemon-1 app.ping silences over half the limit: 1; apps ended for it: 1");
  expect(out.filter((l) => l.startsWith("  [moss]"))).toHaveLength(2);
  expect(out).toContain("acceptance: the app's calls to the engine that timed out: 1");
  expect(out).toContain("acceptance: daemon-1 the apps' outbound queues: the longest backlog 9800 ms (peak 2400000 bytes, 290 drains), over 2 app connection(s)");
  expect(silenceReport("daemon-2", "")[0]).toBe("acceptance: daemon-2 app.ping silences over half the limit: 0; apps ended for it: 0");
});

test("each app connection's outbound queue line is read with its numbers", () => {
  expect(outboundQueues(ENGINE).map((q) => [q.peakBytes, q.longestBacklogMs, q.drains])).toEqual([[2400000, 9800, 290], [0, 0, 0]]);
});

test("one timeout of the app's hello timer is read as such; a coded refusal, a second timeout or a setup failure is not", () => {
  const timeout = "[moss-app] pair: the daemon refused the hello (-32901: protocol.hello took longer than 5000 ms)";
  expect(helloTimedOutOnce(`${timeout}\n[moss-app] start-time: pair hello took 40 ms (done at 900 ms)`)).toBe(true);
  expect(helloTimedOutOnce(`${timeout}\n${timeout}`)).toBe(false);
  expect(helloTimedOutOnce("[moss-app] pair: the daemon refused the hello (-32010: this app is behind)")).toBe(false);
  expect(helloTimedOutOnce(`${timeout}\n[moss-app] pair: setting up the connection failed (x)`)).toBe(false);
  expect(helloTimedOutOnce("[moss-app] start-time: pair hello took 40 ms (done at 900 ms)")).toBe(false);
  expect(helloTimingLines(`${timeout}\n[moss-app] start-time: pair dial took 3 ms (done at 500 ms)`, "[moss] app peer check took 812 ms")).toContain("app peer check took 812 ms");
});
