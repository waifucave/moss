import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appFeedFile } from "./artifacts";
import { fetchPair, installer } from "./installed-update";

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
  test("loopback delivers both unsigned packages and refuses mismatched metadata", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pair-feed-"));
    const version = "1.2.3";
    try {
      writeFileSync(join(dir, "VERSION"), version);
      for (const app of ["moss", "code"] as const) {
        const url = installer("exe", app, version);
        const sha512 = createHash("sha512").update(app).digest("base64");
        writeFileSync(join(dir, url), app);
        writeFileSync(join(dir, appFeedFile(app, "latest", "win")), Bun.YAML.stringify({ version, files: [{ url, sha512 }] }));
      }
      await fetchPair("exe", dir, join(dir, "ok"));
      for (const app of ["moss", "code"] as const) expect(readFileSync(join(dir, "ok", installer("exe", app, version)), "utf8")).toBe(app);
      writeFileSync(join(dir, installer("exe", "code", version)), "different");
      await expect(fetchPair("exe", dir, join(dir, "changed"))).rejects.toThrow("wrong metadata");
    } finally { rmSync(dir, { recursive: true, force: true }); }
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
    expect(workflow.on.push.branches).toEqual(["release/**"]);
    expect(workflow.on.push.paths).toBeUndefined();
    expect(workflow.jobs.recovery.steps.map((s: { run?: string }) => s.run).join(" ")).toContain("update-interruptions.ts");
    expect(workflow.on).toHaveProperty("workflow_dispatch");
    expect(JSON.stringify(workflow)).not.toMatch(/--sign|--publish|publish\.ts|contents":"write|CSC_LINK/);
  });
});
