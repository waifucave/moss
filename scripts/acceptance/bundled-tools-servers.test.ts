// Which bundled MCP servers the bundled-tools step calls: a plugin the registry doesn't run in the acceptance run offers none.
// OpenSky is darwin-arm64 only and names a helper app the source folder doesn't hold (the run stages the source, which
// builds none), so it is off on a Linux or Windows run by its platforms and invalid on a macOS run by its missing app.
import { describe, expect, test } from "bun:test";
import { bundledServers } from "./bundled-tools-step";

describe("the bundled servers the step calls", () => {
  for (const platform of ["linux-x64", "linux-arm64", "darwin-arm64", "windows-x64"]) {
    test(`on ${platform}: OpenSky's server is not offered and so not called, and the other running bundled servers are`, () => {
      const all = bundledServers(platform);
      const sky = all.find((s) => s.key === "moss/opensky/opensky");
      expect(sky?.notOffered).toBeDefined();
      // The missing app is found first, as the registry's validation does, before the platform is looked at.
      expect(sky?.notOffered).toMatch(/helper app .* isn't built in this run/);
      const others = all.filter((s) => s.key !== "moss/opensky/opensky" && s.notOffered !== undefined).map((s) => s.key);
      expect(others.every((k) => /companion-ios|companion-web|provider-gcp|provider-hetzner|push|relay-cloudflare/.test(k))).toBe(true);
      expect(all.filter((s) => s.notOffered === undefined).length).toBeGreaterThan(5);
    });
  }
});
