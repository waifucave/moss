// A test-marked build's links for two engines on one machine (src/ipc/test-build-links.ts): a release build ignores the
// variables; a test build with a port links on 127.0.0.1 there, with no relay and no lookup, under the name it is given.
import { describe, expect, test } from "bun:test";
import { testBuildLinks } from "../../src/ipc/test-build-links";

const env = { MOSS_TEST_LINK_PORT: "40123", MOSS_TEST_COMPUTER_NAME: "Beta" };

describe("a test-marked build's links", () => {
  test("a release build ignores the variables", () => {
    expect(testBuildLinks(env, false, "macos")).toBeUndefined();
  });

  test("a test build with a port: 127.0.0.1 on that port, no relay, no lookup, its own name", () => {
    const l = testBuildLinks(env, true, "macos")!;
    expect(l.sidecar).toEqual({ relay: "disabled", n0Lookup: false, bind: "127.0.0.1:40123" });
    expect(l.self).toEqual({ name: "Beta", kind: "desktop", os: "macos" });
    expect(l.handshake).toBeNull();
    expect(l.account).toBeNull();
    expect(l.driver).toBe(false);
  });

  test("a test build without a port, or with one that isn't a number: as a release starts its links", () => {
    expect(testBuildLinks({}, true, "linux")).toBeUndefined();
    expect(testBuildLinks({ MOSS_TEST_LINK_PORT: "0x10" }, true, "linux")).toBeUndefined();
    expect(testBuildLinks({ MOSS_TEST_LINK_PORT: "40123" }, true, "linux")!.self).toEqual({ name: "Alpha", kind: "desktop", os: "linux" });
  });
});
