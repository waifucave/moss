// The test twin's own bundle ids (scripts/release/build.ts --test-build, scripts/test-build.ts TEST_TWIN_IDENTIFIERS): the
// engine's caller check (platform/peer-signature.ts appPeerRequirement) and its app-bundle check (update/engine-copy.ts
// appBundleRequirement) take them in a test-marked build only. A real build's requirements don't change by one character,
// and its bundle carries neither id: the define folds them out. The test-build half runs in a child under the define a test
// build is compiled with (a test process from source is a real build).
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appRequirement } from "../../src/bundled-identities";
import { appPeerRequirement, withTestTwinIdentifier } from "../../src/platform/peer-signature";
import { appBundleRequirement } from "../../src/update/engine-copy";
import { HOST_OUTPUT_APP_IDENTIFIERS, hostOutputAppIdentifiers } from "../../src/runtime-sdk/host-output-loader";
import { TEST_TWIN_IDENTIFIERS } from "../../../../scripts/test-build";

const PEER = join(import.meta.dir, "../../src/platform/peer-signature.ts");
const COPY = join(import.meta.dir, "../../src/update/engine-copy.ts");
const HOST_OUTPUT = join(import.meta.dir, "../../src/runtime-sdk/host-output-loader.ts");
const DEFINE = `__MOSS_TEST_BUILD__="MOSS-TEST-BUILD"`;

describe("a real build (this process: no test define)", () => {
  test("the caller check's requirement is the real one, character for character, for every program and profile", () => {
    for (const p of ["code", "moss", "host"] as const) {
      expect(appPeerRequirement("dist", () => true, p)).toBe(appRequirement("dist", undefined, true, p));
      expect(appPeerRequirement("dist", () => false, p)).toBe(appRequirement("dist", undefined, false, p));
      expect(appPeerRequirement("dev", () => true, p)).toBe(appRequirement("dev", undefined, false, p));
    }
    // The host-output loader's seal check: the four real ids, the same list object, nothing added.
    expect(hostOutputAppIdentifiers()).toBe(HOST_OUTPUT_APP_IDENTIFIERS);
    expect([...hostOutputAppIdentifiers()]).toEqual(["com.waifucave.moss.code", "com.waifucave.moss.code.dev", "com.waifucave.moss", "com.waifucave.moss.dev"]);
    for (const id of Object.values(TEST_TWIN_IDENTIFIERS)) {
      expect(appBundleRequirement("dist", true)).not.toContain(id);
      expect(appBundleRequirement("dev", false)).not.toContain(id);
    }
  });

  test("withTestTwinIdentifier: the twin's id beside the first one, everything after it unchanged; no twin, no change", () => {
    const real = 'identifier "com.waifucave.moss.code" and anchor apple generic and certificate leaf[subject.OU] = "AB12CD34EF"';
    expect(withTestTwinIdentifier(real, TEST_TWIN_IDENTIFIERS.code)).toBe(`(identifier "com.waifucave.moss.code" or identifier "${TEST_TWIN_IDENTIFIERS.code}") and anchor apple generic and certificate leaf[subject.OU] = "AB12CD34EF"`);
    expect(withTestTwinIdentifier(real, undefined)).toBe(real);
    expect(withTestTwinIdentifier("anchor apple generic", TEST_TWIN_IDENTIFIERS.code)).toBe("anchor apple generic");
  });

  test("a real bundle of the two checks carries neither twin id", () => {
    const out = mkdtempSync(join(tmpdir(), "moss-twin-ids-"));
    try {
      const entry = join(out, "entry.ts");
      writeFileSync(entry, `import { appPeerRequirement } from ${JSON.stringify(PEER)};\nimport { appBundleRequirement } from ${JSON.stringify(COPY)};\nimport { hostOutputAppIdentifiers } from ${JSON.stringify(HOST_OUTPUT)};\nconsole.log(appPeerRequirement("dist", () => true, "code"), appBundleRequirement("dist", true), hostOutputAppIdentifiers());\n`);
      const bundle = (define: string) => {
        const dir = join(out, define === "false" ? "real" : "test");
        const r = spawnSync(process.execPath, ["build", entry, "--outdir", dir, "--target", "bun", "--format", "esm", "--no-macros", "--define", `__MOSS_TEST_BUILD__=${define}`], { encoding: "utf8", timeout: 120_000 });
        expect(r.status).toBe(0);
        return readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
      };
      const real = bundle("false"), testBuild = bundle(`"MOSS-TEST-BUILD"`);
      for (const id of Object.values(TEST_TWIN_IDENTIFIERS)) {
        expect([id, real.includes(id)]).toEqual([id, false]);
        expect([id, testBuild.includes(id)]).toEqual([id, true]);
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 120_000);
});

const CHILD = `
  const { appPeerRequirement } = await import(${JSON.stringify(PEER)});
  const { appBundleRequirement } = await import(${JSON.stringify(COPY)});
  const { appRequirement } = await import(${JSON.stringify(join(import.meta.dir, "../../src/bundled-identities.ts"))});
  process.stdout.write(JSON.stringify({
    code: appPeerRequirement("dist", () => true, "code"), codeReal: appRequirement("dist", undefined, true, "code"),
    moss: appPeerRequirement("dist", () => true, "moss"), mossReal: appRequirement("dist", undefined, true, "moss"),
    host: appPeerRequirement("dist", () => true, "host"), hostReal: appRequirement("dist", undefined, true, "host"),
    bundle: appBundleRequirement("dist", true),
    hostOutput: (await import(${JSON.stringify(HOST_OUTPUT)})).hostOutputAppIdentifiers(),
    hostOutputReal: (await import(${JSON.stringify(HOST_OUTPUT)})).HOST_OUTPUT_APP_IDENTIFIERS,
  }));
`;

describe("a test-marked build (a child under the test build's define)", () => {
  test("MOSS Code's and MOSS's requirements also take their twin's id, the rest unchanged; the host's is the real one; the bundle check takes both twins", () => {
    const r = spawnSync(process.execPath, ["--define", DEFINE, "-e", CHILD], { encoding: "utf8", timeout: 60_000 });
    expect(r.status).toBe(0);
    const o = JSON.parse(r.stdout) as Record<string, string>;
    const h = JSON.parse(r.stdout) as { hostOutput: string[]; hostOutputReal: string[] };
    for (const [p, twin] of [["code", TEST_TWIN_IDENTIFIERS.code], ["moss", TEST_TWIN_IDENTIFIERS.moss]] as const) {
      const real = o[`${p}Real`]!;
      const m = /^identifier "([^"]+)" and (.*)$/.exec(real)!;
      expect(o[p]).toBe(`(identifier "${m[1]}" or identifier "${twin}") and ${m[2]}`);
    }
    expect(o.host).toBe(o.hostReal);
    expect(o.bundle).toContain(`identifier "${TEST_TWIN_IDENTIFIERS.code}"`);
    expect(o.bundle).toContain(`identifier "${TEST_TWIN_IDENTIFIERS.moss}"`);
    expect(o.bundle).toContain('identifier "com.waifucave.moss.code"');
    // The host-output loader's seal check: the real four, then both twins.
    expect(h.hostOutput).toEqual([...h.hostOutputReal, TEST_TWIN_IDENTIFIERS.code, TEST_TWIN_IDENTIFIERS.moss]);
  });
});
