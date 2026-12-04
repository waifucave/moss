// A test-marked build's links for two engines on one machine (lane MNM; scripts/test-build.ts): the computers rows on the
// compiled engine as a release lays it out, with no relay and no lookup. The daemon reads this only behind the
// compile-time `__MOSS_TEST_BUILD__`, so a release build has none of it and ignores the variables.
//   MOSS_TEST_LINK_PORT       the link's port on 127.0.0.1 (the run picks it, so an engine started again comes back there)
//   MOSS_TEST_COMPUTER_NAME   this engine's computer name (two on one machine are never the machine's one name)
import type { DaemonLinksInput } from "./device-links";

export type TestBuildLinks = Pick<DaemonLinksInput, "sidecar" | "self" | "handshake" | "account" | "driver" | "watch" | "publicTime">;

/** The links a test-marked build starts with, from its environment; undefined in a release build (`testBuild` false)
 *  or without a port. */
export function testBuildLinks(env: Record<string, string | undefined>, testBuild: boolean, os: "macos" | "linux"): TestBuildLinks | undefined {
  if (!testBuild) return undefined;
  const port = env.MOSS_TEST_LINK_PORT;
  if (port === undefined || !/^\d{1,5}$/.test(port)) return undefined;
  return {
    sidecar: { relay: "disabled", n0Lookup: false, bind: `127.0.0.1:${port}` },
    self: { name: env.MOSS_TEST_COMPUTER_NAME || "Alpha", kind: "desktop", os },
    handshake: null, account: null, driver: false, watch: () => () => {},
    publicTime: { sample: async () => ({ offsetMs: 0, rttMs: 1 }) },
  };
}
