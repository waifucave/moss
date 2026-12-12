// `botCode` (folders of a runtime that runs code the bot writes) and `helper.identifier` (the helper app's bundle
// identifier), as the validator and the OK card read them.
import { describe, expect, test } from "bun:test";
import { BOT_CODE_LINE, describeOk, validateManifest, type ManifestReport } from "../src/index";

const errors = (r: ManifestReport) => r.issues.filter((i) => i.severity === "error").map((i) => `${i.code}:${i.path}`);
const min = (extra: Record<string, unknown> = {}) => ({
  manifest: 1, id: "luna", name: "Luna", engines: { moss: "^1.0.0" },
  contributes: { mcpServers: { repl: { type: "stdio", command: "bin/repl" } } }, ...extra,
});

describe("botCode: folders of a runtime that runs code the bot writes", () => {
  test("a folder of the plugin's own is accepted, and the OK card says it runs code the bot writes", () => {
    const r = validateManifest(min({ botCode: ["runtime", "./engine/"] }));
    expect([r.ok, errors(r), r.botCode]).toEqual([true, [], ["runtime", "engine"]]);
    expect(describeOk(r)).toContain(`${BOT_CODE_LINE}.`);
    expect(BOT_CODE_LINE).toBe("Runs code the bot writes");
  });

  test("a plugin without it has no such line", () => {
    const r = validateManifest(min());
    expect([r.botCode, describeOk(r).some((l) => l.startsWith(BOT_CODE_LINE))]).toEqual([undefined, false]);
  });

  test("the plugin's own folder, a path outside it, an absolute path and a child plugin's folder are refused", () => {
    for (const folder of [".", "./", "../outside", "runtime/../..", "/opt/runtime", "plugins/other", "plugins"]) {
      const r = validateManifest(min({ botCode: [folder] }));
      expect([folder, r.ok, errors(r).some((e) => e.startsWith("bot_code_folder:") || e.startsWith("schema:"))]).toEqual([folder, false, true]);
    }
  });

  test("a folder listed twice is warned, and kept once", () => {
    const r = validateManifest(min({ botCode: ["runtime", "runtime/"] }));
    expect([r.ok, r.botCode, r.issues.some((i) => i.code === "bot_code_duplicate")]).toEqual([true, ["runtime"], true]);
  });
});

describe("helper.identifier: the helper app's bundle identifier", () => {
  const app = { "darwin-arm64": "helper/Luna Helper.app" };

  test("a reverse-DNS identifier for the macOS app is accepted", () => {
    const r = validateManifest(min({ helper: { bin: app, identifier: { "darwin-arm64": "com.example.luna.helper" } } }));
    expect([r.ok, errors(r), r.helperApp]).toEqual([true, [], "Luna Helper.app"]);
  });

  test("one that isn't reverse-DNS, or one keyed for another platform, is refused", () => {
    for (const identifier of [{ "darwin-arm64": "helper" }, { "darwin-arm64": "com.example/helper" }, { "darwin-arm64": "com..helper" }]) {
      const r = validateManifest(min({ helper: { bin: app, identifier } }));
      expect([identifier, r.ok, errors(r)]).toEqual([identifier, false, ["helper_identifier_invalid:/helper/identifier/darwin-arm64"]]);
    }
    const linux = validateManifest(min({ helper: { bin: app, identifier: { "darwin-arm64": "com.example.h", "linux-x64": "com.example.h" } } }));
    expect([linux.ok, errors(linux)]).toEqual([false, ["helper_identifier_platform:/helper/identifier/linux-x64"]]);
  });

  test("a plugin that uses another's helper names no identifier", () => {
    const r = validateManifest(min({ helper: { of: "sol", identifier: { "darwin-arm64": "com.example.h" } } }));
    expect([r.ok, errors(r)]).toEqual([false, ["helper_of_alone:/helper/identifier"]]);
  });
});
