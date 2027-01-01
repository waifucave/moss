import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SDK_VERSION } from "@waifucave/clover-agent-sdk";
import * as moss from "@waifucave/clover-agent-sdk";
import { MOSS_PEER_VERSIONS, installedWinterRuntimeSdkVersion, REQUIRED_WINTER_AGENT_SDK, REQUIRED_WINTER_RUNTIME_SDK } from "../../src/runtime-sdk/versions";

describe("peer versions", () => {
  test("the RESOLVED installed versions are the ones 8b was written against", () => {
    expect(SDK_VERSION).toBe(REQUIRED_WINTER_AGENT_SDK);          // resolved, not the ^ range
  });
  test("A-M1: no router package is installed; its pin names the release core's host code came from", () => {
    expect(installedWinterRuntimeSdkVersion()).toBeUndefined();
    expect(REQUIRED_WINTER_RUNTIME_SDK).toBe("0.0.16");
    // Whatever its scope: neither core's own packages nor the repository's hold it.
    const folders = [join(import.meta.dir, "../../node_modules"), join(import.meta.dir, "../../../../node_modules")].filter((d) => existsSync(d));
    expect(folders.length).toBeGreaterThan(0);
    expect(folders.flatMap((d) => readdirSync(d).map((s) => join(d, s, "winter-runtime-sdk"))).filter((p) => existsSync(p))).toEqual([]);
  });
  test("MOSS_PEER_VERSIONS is declared from SDK_VERSION", () => {
    // WS-23: the MOSS SDK is the only one — no `claudeAgentSdk` key, whatever node_modules holds. A-M1:
    // no version matrix reads it any more; it stamps selections, and the embedded lock holds the runtime to it.
    expect(MOSS_PEER_VERSIONS).toEqual({ winterAgentSdk: SDK_VERSION });
  });
  test("the spawn seam is on the INSTALLED barrel", () => {
    expect(typeof moss.resolveRuntimeExecutable).toBe("function");
    expect(typeof moss.defaultSpawn).toBe("function");
  });
});
