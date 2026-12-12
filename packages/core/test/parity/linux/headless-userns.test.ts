// Linux parity rows: the bots' headless browser where Ubuntu restricts unprivileged user namespaces and MOSS's
// AppArmor profile isn't installed (an AppImage, or no package at all).
// The decision, with the system's facts injected (the live row, with the real shell, is headless-userns-live.test.ts).
import { describe, expect, test } from "bun:test";
import { chromiumSandboxDropped, headlessArgs } from "../../../src/browser/headless/flags";

const linux = process.platform === "linux";
describe.skipIf(!linux)("linux parity: the headless browser's own sandbox", () => {
  test("with MOSS's profile present the shell keeps Chromium's sandbox; with the restriction on and no profile it starts without it", () => {
    const rows = {
      profilePresent: chromiumSandboxDropped({ platform: "linux", restricted: true, profile: true }),
      noProfile: chromiumSandboxDropped({ platform: "linux", restricted: true, profile: false }),
      notRestricted: chromiumSandboxDropped({ platform: "linux", restricted: false, profile: false }),
      other: chromiumSandboxDropped({ platform: "win32", restricted: true, profile: false }),
    };
    console.log(`PARITY headless-sandbox-decision: ${JSON.stringify(rows)}`);
    expect(rows).toEqual({ profilePresent: false, noProfile: true, notRestricted: false, other: false });
    expect(headlessArgs({ profile: "/p", proxy: "socks5://127.0.0.1:1", noSandbox: true })).toContain("--no-sandbox");
    expect(headlessArgs({ profile: "/p", proxy: "socks5://127.0.0.1:1" })).not.toContain("--no-sandbox");
  });
});
