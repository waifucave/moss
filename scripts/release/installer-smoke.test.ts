import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostedRunnerRefusal, isInside, keptOnPurpose, ours, parseStatus, processSummary, taskCommand, UPDATER_FOLDERS } from "./installer-smoke-win";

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

  test("the Linux script checks the installed screen helper on x64 (root's, executable, its notices beside it) and says arm64 isn't asked for", () => {
    const text = readFileSync(join(root, "scripts", "release", "installer-smoke-linux.sh"), "utf8");
    expect(text).toContain("[screen] installed");
    expect(text).toContain("resources/daemon");
    expect(text).toContain("moss-screen-THIRD-PARTY-NOTICES.txt");
    expect(text).toMatch(/uname -m.*x86_64/);
    expect(text).toContain("[screen] not asked for");
  });

  test("the Linux script checks the screen helper's desktop entry per app and through the removals, and prints it", () => {
    const text = readFileSync(join(root, "scripts", "release", "installer-smoke-linux.sh"), "utf8");
    expect(text).toContain("com.waifucave.moss.screen.desktop");
    expect(text).toContain("[screen] desktop entry $e ($app installed)");
    expect(text).toContain("NoDisplay=true");
    expect(text).toContain("[screen] desktop entry $screen_entry (MOSS removed)");
    expect(text).toContain("[screen] desktop entry $screen_entry (both removed)");
    // The entry's Exec after MOSS is removed is MOSS Code's helper; the checks run after each removal, on x64 only.
    expect(text).toContain("/opt/moss-code/resources/daemon/moss-screen");
    expect(text.match(/^\s+entry_after_moss$/gm)?.length).toBe(2);
    expect(text.match(/^\s+entry_after_all$/gm)?.length).toBe(2);
  });

  test("the Windows script checks the installed screen helper in both apps (a file beside the engine, its notices) and prints one line each", () => {
    const text = readFileSync(join(root, "scripts", "release", "installer-smoke-win.ts"), "utf8");
    expect(text).toContain("[screen] installed");
    expect(text).toContain("moss-screen.exe");
    expect(text).toContain("moss-screen-THIRD-PARTY-NOTICES.txt");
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
    expect(parseStatus("MOSS isn't responding. Open MOSS, or run: moss daemon run")).toBeUndefined();
  });

  test("the person's path reads processes by name and folder, a task's command, and what is kept on purpose", () => {
    expect(processSummary(["moss-core.exe|C:\\Users\\r\\.moss\\bin\\daemon\\moss-core.exe\r", "moss-core.exe|C:\\Users\\r\\.moss\\bin\\daemon\\moss-core.exe", "explorer.exe|C:\\Windows\\explorer.exe", "moss-host.exe|"]))
      .toEqual(["moss-core.exe (C:\\Users\\r\\.moss\\bin\\daemon) x2", "moss-host.exe ((no path)) x1"]);
    expect(taskCommand("\0<Task><Actions><Exec><Command>C:\\P\\MOSS Code.exe</Command><Arguments>--moss-program=host</Arguments></Exec></Actions></Task>".split("").join("\0"))).toBe("C:\\P\\MOSS Code.exe");
    expect(taskCommand("<Task/>")).toBeUndefined();
    expect(isInside("c:/users/R/AppData/Local/Programs/@waifucavemoss-moss/resources/host/moss-host.exe", "C:\\Users\\r\\AppData\\Local\\Programs\\@waifucavemoss-moss")).toBe(true);
    expect(isInside("C:\\Users\\r\\AppData\\Local\\Programs\\@waifucavemoss-moss-old\\x.exe", "C:\\Users\\r\\AppData\\Local\\Programs\\@waifucavemoss-moss")).toBe(false);
    const env = { profile: "C:\\Users\\r", appData: "C:\\Users\\r\\AppData\\Roaming", local: "C:\\Users\\r\\AppData\\Local" };
    expect(keptOnPurpose("C:\\Users\\r\\.moss", env)).toBe(true);
    expect(keptOnPurpose("C:\\Users\\r\\AppData\\Roaming\\MOSS", env)).toBe(true);
    expect(keptOnPurpose("C:\\Users\\r\\AppData\\Local\\MOSS", env)).toBe(true);
    for (const f of UPDATER_FOLDERS) expect(keptOnPurpose(`C:\\Users\\r\\AppData\\Local\\${f}`, env)).toBe(false);
    expect(keptOnPurpose("C:\\Users\\r\\AppData\\Local\\Programs\\@waifucavemoss-moss", env)).toBe(false);
    expect(keptOnPurpose("C:\\Users\\r\\Desktop\\MOSS.lnk", env)).toBe(false);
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
      expect(wf.jobs[j].if).toBe("${{ !cancelled() && inputs.only != 'sandbox' }}");
    }
    expect(wf.jobs.windows["runs-on"]).toBe("windows-latest");
    expect(wf.jobs.deb["runs-on"]).toBe("ubuntu-24.04");
    expect(text).toContain("fedora:42");
  });

  test("the sandbox's setup and the last app's uninstall have a job of their own, which runs in every run, alone too", () => {
    expect(wf.on.workflow_dispatch.inputs.only.default).toBe("all");
    const job = wf.jobs["windows-sandbox"];
    expect([job.needs, job.if, job["runs-on"]]).toEqual(["build", "${{ !cancelled() }}", "windows-latest"]);
    expect(job.steps.at(-1).run).toContain("scripts/ci/windows-fence/last-app.ps1");
  });

  test("the Fedora container is handed the two variables the script's hosted-runner check reads", () => {
    expect(text).toMatch(/docker run --rm -e GITHUB_ACTIONS -e RUNNER_ENVIRONMENT/);
  });
});
