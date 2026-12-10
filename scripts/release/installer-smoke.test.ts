import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostedRunnerRefusal, ours, parseStatus } from "./installer-smoke-win";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f: string): string => readFileSync(join(root, f), "utf8");

/** Run a smoke script in an environment built here, never the test's own: on CI's hosted runner the real variables would let it install. */
function runWith(cmd: string[], env: Record<string, string>): { status: number; out: string } {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...env } });
  return { status: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

describe("the installer smoke scripts (scripts/release/installer-smoke-*.{ts,sh})", () => {
  test("they run only on a GitHub-hosted runner", () => {
    expect(hostedRunnerRefusal({ GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" })).toBeUndefined();
    expect(hostedRunnerRefusal({})).toMatch(/refusing to run/);
    expect(hostedRunnerRefusal({ GITHUB_ACTIONS: "true" })).toMatch(/refusing to run/);
    expect(hostedRunnerRefusal({ GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" })).toMatch(/refusing to run/);
    expect(hostedRunnerRefusal({ RUNNER_ENVIRONMENT: "github-hosted" })).toMatch(/refusing to run/);
  });

  test("the Linux script is refused off a hosted runner, before it touches anything", () => {
    const script = join(root, "scripts", "release", "installer-smoke-linux.sh");
    const envs: Array<Record<string, string>> = [{}, { GITHUB_ACTIONS: "true" }, { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" }, { RUNNER_ENVIRONMENT: "github-hosted" }];
    for (const env of envs) {
      const r = runWith(["bash", script, "deb", "/nonexistent", "0.0.0"], env);
      expect(r.status).toBe(2);
      expect(r.out).toContain("refusing to run");
      expect(r.out).not.toContain("the packages are not in");
    }
  });

  test("the Windows script is refused off a hosted runner", () => {
    const r = runWith([process.execPath, join(root, "scripts", "release", "installer-smoke-win.ts"), "--dir", "/nonexistent"], {});
    expect(r.status).toBe(2);
    expect(r.out).toContain("refusing to run");
  });

  test("the engine's status line gives its version and endpoint, with or without colour", () => {
    expect(parseStatus("moss-core v1.2.3 up 3s · \\\\.\\pipe\\moss-core")).toEqual({ version: "1.2.3", endpoint: "\\\\.\\pipe\\moss-core" });
    expect(parseStatus("\u001b[36mmoss-core v1.2.3\u001b[0m \u001b[2mup 1m 4s · /tmp/h/run/core.sock\u001b[0m\nprovider: (none configured)")).toEqual({ version: "1.2.3", endpoint: "/tmp/h/run/core.sock" });
    expect(parseStatus("moss-core v1.2.3 (dev) up 3s · /x")).toEqual({ version: "1.2.3", endpoint: "/x" });
    expect(parseStatus("MOSS isn't responding — start MOSS, or run: moss daemon run")).toBeUndefined();
  });

  test("leftovers keep the names that are ours", () => {
    expect(ours(['"MOSS Code.exe"', '"explorer.exe"', "\\MOSS Update"])).toEqual(['"MOSS Code.exe"', "\\MOSS Update"]);
  });
});

describe("the installer smoke workflow (.github/workflows/installer-smoke.yml)", () => {
  const text = read(".github/workflows/installer-smoke.yml");
  // biome-ignore lint: a parsed workflow
  const wf = Bun.YAML.parse(text) as Record<string, any>;

  test("runs by hand and on release branches, never on a pull request", () => {
    expect(Object.keys(wf.on).sort()).toEqual(["push", "workflow_dispatch"]);
    expect(wf.on.push.branches).toContain("release/**");
    expect(text).not.toContain("pull_request");
    expect(wf.permissions).toEqual({ contents: "read", packages: "read" });
  });

  test("builds with the release workflow's own jobs, off main and only what it needs, and publishes nothing", () => {
    expect(wf.jobs.build.uses).toBe("./.github/workflows/release.yml");
    expect(wf.jobs.build.with).toEqual({ channel: "latest", off_main: true, scope: "smoke" });
    expect(text).not.toMatch(/gh release|--publish|publish\.ts|CSC_LINK|APPLE_/);
    expect([...new Set([...text.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]))]).toEqual(["GITHUB_TOKEN"]);
  });

  test("a Windows, an Ubuntu deb and a Fedora rpm job, each after the build, each still run when only the other OS's build failed", () => {
    for (const j of ["windows", "deb", "rpm"]) {
      expect(wf.jobs[j].needs).toBe("build");
      expect(wf.jobs[j].if).toBe("${{ !cancelled() }}");
    }
    expect(wf.jobs.windows["runs-on"]).toBe("windows-latest");
    expect(wf.jobs.deb["runs-on"]).toBe("ubuntu-24.04");
    expect(text).toContain("fedora:42");
  });

  test("the Fedora container is handed the two variables the script's hosted-runner check reads", () => {
    expect(text).toMatch(/docker run --rm -e GITHUB_ACTIONS -e RUNNER_ENVIRONMENT/);
  });
});
