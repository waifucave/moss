// Who may sign and send the phone apps: a person by hand, never a push. (What release.sh itself asks for: apps/ios/Scripts/test_release.py.)
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const FLOWS = join(ROOT, ".github", "workflows");
type Step = { name?: string; if?: string; run?: string; uses?: string };
type Flow = { on: { push?: { branches?: string[] }; workflow_dispatch?: { inputs?: Record<string, { default?: string; options?: string[] }> } }; permissions: unknown; env: Record<string, string>; jobs: Record<string, { steps: Step[] }> };
const text = (file: string) => readFileSync(join(FLOWS, file), "utf8");
const flow = (file: string) => Bun.YAML.parse(text(file)) as Flow;
const steps = (f: Flow) => Object.values(f.jobs).flatMap((j) => j.steps);

describe("the Android release's key", () => {
  const f = flow("android-release.yml");
  const first = steps(f)[0]!;
  const gate = (ref: string) => {
    const r = Bun.spawnSync(["bash", "-e", "-c", first.run!], { env: { PATH: process.env.PATH ?? "", GITHUB_REF: ref, KEYSTORE: "sample", PASSWORD: "sample", ALIAS: "sample" } });
    return { code: r.exitCode, said: r.stdout.toString() };
  };
  test("the owner's key is refused off main, before anything is built", () => {
    expect(first.if).toBe("${{ env.KEY == 'owner' }}");
    for (const ref of ["refs/heads/lane/some-lane", "refs/heads/lane-int/moss", "refs/tags/v1.2.3", "refs/pull/1/merge"]) {
      const { code, said } = gate(ref);
      expect(code).toBe(1);
      expect(said).toContain("The owner's key signs main only");
    }
    expect(gate("refs/heads/main").code).toBe(0);
  });
  test("a push signs with a throwaway key: only a run by hand can name another", () => {
    expect(f.env.KEY).toBe("${{ inputs.key || 'throwaway' }}");
    expect(f.on.push!.branches).toEqual(["lane/**"]);
    expect(Object.keys(f.on).sort()).toEqual(["push", "workflow_dispatch"]);
    expect(f.on.workflow_dispatch!.inputs!.key!.default).toBe("throwaway");
    for (const s of steps(f).filter((s) => JSON.stringify(s).includes("secrets."))) expect(`${s.name}: ${s.if ?? ""} ${JSON.stringify(s)}`).toContain("env.KEY == 'owner'");
  });
});

describe("no workflow sends or publishes the phone apps", () => {
  test("the phones' release workflows can only read the repository, and have no step that sends", () => {
    for (const file of ["android-release.yml", "ios-release.yml", "shop-pictures.yml"]) {
      expect(flow(file).permissions).toEqual({ contents: "read" });
      expect(text(file)).not.toMatch(/gh release|altool|notarytool|fastlane|action-gh-release|upload-google-play|destination.*upload/);
    }
  });
  test("a workflow runs release.sh without a signature, or without a terminal, where it stops", () => {
    for (const file of readdirSync(FLOWS).filter((n) => n.endsWith(".yml"))) {
      for (const line of text(file).split("\n").filter((l) => /^\s*[^#]*apps\/ios\/Scripts\/release\.sh\b/.test(l) && !/^\s*- /.test(l))) expect(`${file}: ${line}`).toMatch(/release\.sh (--unsigned|"\$\{@:2\}" < \/dev\/null)/);
    }
  });
});
