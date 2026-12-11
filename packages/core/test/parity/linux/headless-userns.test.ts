// Linux parity rows: the bots' headless browser where Ubuntu restricts unprivileged user namespaces and MOSS's
// AppArmor profile isn't installed (an AppImage, or no package at all).
// The decision, with the system's facts injected (the live row, with the real shell, is headless-userns-live.test.ts).
import { describe, expect, test } from "bun:test";

const linux = process.platform === "linux";
const flags = async (): Promise<Record<string, unknown>> => ((await import("../../../src/browser/headless/flags").catch(() => ({}))) as Record<string, unknown>);

describe.skipIf(!linux)("linux parity: the headless browser's own sandbox", () => {
  test("with MOSS's profile present the shell keeps Chromium's sandbox; with the restriction on and no profile it starts without it", async () => {
    const f = await flags();
    const decide = f.chromiumSandboxDropped as ((x: { platform: string; restricted: boolean; profile: boolean }) => boolean) | undefined;
    const args = f.headlessArgs as (o: { profile: string; proxy: string; noSandbox?: boolean }) => string[];
    const rows = decide === undefined ? null : {
      profilePresent: decide({ platform: "linux", restricted: true, profile: true }),
      noProfile: decide({ platform: "linux", restricted: true, profile: false }),
      notRestricted: decide({ platform: "linux", restricted: false, profile: false }),
      other: decide({ platform: "win32", restricted: true, profile: false }),
    };
    console.log(`PARITY headless-sandbox-decision: ${JSON.stringify(rows)}`);
    expect(rows).toEqual({ profilePresent: false, noProfile: true, notRestricted: false, other: false });
    expect(args({ profile: "/p", proxy: "socks5://127.0.0.1:1", noSandbox: true })).toContain("--no-sandbox");
    expect(args({ profile: "/p", proxy: "socks5://127.0.0.1:1" })).not.toContain("--no-sandbox");
  });
});
