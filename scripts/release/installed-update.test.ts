import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installer } from "./installed-update";

const root = join(import.meta.dir, "../..");
const workflow = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/real-update.yml"), "utf8")) as any;

describe("the installed pair", () => {
  test("each format uses both of the release's actual installer names", () => {
    expect(["moss", "code"].flatMap(app => (["dmg", "exe", "deb", "AppImage"] as const)
      .map(kind => installer(kind, app as "moss" | "code", "0.124.0")))).toEqual([
        "MOSS-0.124.0.dmg", "MOSS-Setup-0.124.0.exe", "moss_0.124.0_amd64.deb", "MOSS-0.124.0-x86_64.AppImage",
        "MOSS-Code-0.124.0.dmg", "MOSS-Code-Setup-0.124.0.exe", "moss-code_0.124.0_amd64.deb", "MOSS-Code-0.124.0-x86_64.AppImage",
      ]);
  });
  test("the installer refuses to operate outside a hosted runner", () => {
    const result = Bun.spawnSync([process.execPath, "scripts/release/installed-update.ts", "deb", "."], {
      cwd: root, env: { PATH: process.env.PATH, HOME: process.env.HOME, GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" },
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain("only GitHub-hosted runners");
  });
  test("both versions are built unsigned and exercised on each kind of installation", () => {
    expect(workflow.jobs.packages.strategy.matrix.copy).toEqual(["A", "B"]);
    expect(workflow.jobs.installed.strategy.matrix.include.map((x: { format: string }) => x.format)).toEqual(["dmg", "exe", "deb", "AppImage"]);
    expect(workflow.jobs.installed.needs).toBe("packages");
    expect(workflow.on.push.branches).toContain("release/**");
    expect(workflow.on).toHaveProperty("workflow_dispatch");
    expect(JSON.stringify(workflow)).not.toMatch(/--sign|--publish|publish\.ts|contents":"write|CSC_LINK/);
  });
});
