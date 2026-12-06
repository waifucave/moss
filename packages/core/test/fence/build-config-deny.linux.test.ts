// FACTS (lane PW, for `pw-build-env`): on Linux, what Maven, Gradle and dotnet print on a tiny project when the
// person's credential configs are read-denied the way the agent runtime really denies them for a local bot's Bash
// (its own command sandbox, `@waifucave/clover-agent-runtime/sandbox`, with the secret places as `denyRead`): is a denied
// file an empty mask or a permission error, and does each tool stop on it? A throwaway HOME (never the real one) holds
// `~/.m2/settings.xml`, `~/.gradle/gradle.properties` and a NuGet config with a credential (dummy values); each command
// runs once with the denies and once without, and the lines only print (`[deps-linux]`). Runs on the CI runners only.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { secretReadPlaces } from "../../src/contracts/fence";
import "../../src/fence/nuget-config"; // the "nuget-credentials" condition, as the engine registers it
import { CORE_BRAND } from "../../src/runtime-sdk/brand";

const onRunner = process.platform === "linux" && process.env.CI !== undefined;
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const say = (fact: string, value: unknown, detail = "") => console.log(`[deps-linux] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);
const oneLine = (s: string, n = 1200) => s.replace(/\s+/g, " ").trim().slice(0, n);

describe.skipIf(!onRunner)("FACTS on the Linux runner: build tools with their credential configs read-denied by the runtime", () => {
  test("mvn -o validate, gradle --offline help, dotnet restore: with and without the denies", async () => {
    const e = await import("@waifucave/clover-agent-runtime/sandbox");
    if (!e.linuxSandboxReady()) throw new Error(`the runtime's sandbox can't start on this runner: ${e.sandboxUnavailableMessage()}`);
    const root = realpathSync(mkdtempSync(join(tmpdir(), "lane-pw-deps-")));
    temps.push(root);
    const home = join(root, "home"), moss = join(home, ".moss"), tmp = join(root, "tmp");
    for (const d of [join(home, ".m2"), join(home, ".gradle"), join(home, ".nuget", "NuGet"), moss, tmp]) mkdirSync(d, { recursive: true });
    writeFileSync(join(home, ".m2", "settings.xml"), "<settings><servers><server><id>corp</id><username>u</username><password>dummy123</password></server></servers></settings>\n");
    writeFileSync(join(home, ".gradle", "gradle.properties"), "corpPassword=dummy123\norg.gradle.daemon=false\n");
    writeFileSync(join(home, ".nuget", "NuGet", "NuGet.Config"), "<configuration><packageSourceCredentials><corp><add key=\"ClearTextPassword\" value=\"dummy123\" /></corp></packageSourceCredentials></configuration>\n");
    const mp = join(root, "mproj"), gp = join(root, "gproj"), dp = join(root, "dproj");
    for (const d of [mp, gp, dp]) mkdirSync(d, { recursive: true });
    writeFileSync(join(mp, "pom.xml"), "<project xmlns=\"http://maven.apache.org/POM/4.0.0\"><modelVersion>4.0.0</modelVersion><groupId>moss</groupId><artifactId>mproj</artifactId><version>1</version></project>\n");
    writeFileSync(join(gp, "settings.gradle"), "rootProject.name = 'gproj'\n");
    const sdk = (Bun.spawnSync(["dotnet", "--version"]).stdout?.toString().trim() ?? "").split(".")[0] ?? "";
    writeFileSync(join(dp, "dproj.csproj"), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net${/^\d+$/.test(sdk) ? sdk : "8"}.0</TargetFramework></PropertyGroup></Project>\n`);

    const denied = secretReadPlaces("linux", home).map((p) => p.path);
    for (const f of [".m2/settings.xml", ".gradle/gradle.properties", ".nuget/NuGet/NuGet.Config"]) say(`denied by the secret places: ~/${f}`, denied.includes(join(home, ...f.split("/"))));
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, TMPDIR: tmp, LANG: "C.UTF-8",
      ...(process.env.JAVA_HOME ? { JAVA_HOME: process.env.JAVA_HOME } : {}),
      DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1", DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1",
    };
    const run = async (label: string, cwd: string, command: string, deny: boolean) => {
      const settings = { enabled: true, allowUnsandboxedCommands: false, filesystem: { allowWrite: [home, tmp, root], denyWrite: [], denyRead: deny ? denied : [] } };
      const inputs = e.buildHostSandboxRunInputs({ cwd, env, settings, writableRoots: settings.filesystem.allowWrite, home, winterHome: moss, brand: CORE_BRAND } as never);
      let out = "";
      const res = await e.runCommand({ ...inputs, command, timeoutMs: 300_000, onStdout: (c: Buffer) => { out += c.toString(); }, onStderr: (c: Buffer) => { out += c.toString(); } } as never);
      const rc = (res as { exitCode?: number | null }).exitCode;
      say(`${label} ${deny ? "WITH the denies" : "without them"}`, rc === 0 ? "exit 0" : `exit ${rc ?? "?"}`, oneLine(out));
      return { rc, out };
    };
    for (const deny of [true, false]) {
      const look = await run("the denied files as a command sees them", root, "for f in ~/.m2/settings.xml ~/.gradle/gradle.properties ~/.nuget/NuGet/NuGet.Config; do printf '%s: ' \"$f\"; if [ -e \"$f\" ]; then printf 'size=%s ' \"$(stat -c %s \"$f\" 2>&1)\"; cat \"$f\" >/dev/null 2>/tmp/e; echo \"cat=$? $(head -c 120 /tmp/e)\"; else echo absent; fi; done", deny);
      expect(look.out.includes("dummy123")).toBe(false);
      await run("mvn -o validate", mp, "command -v mvn >/dev/null || { echo 'mvn not installed'; exit 127; }; mvn -v 2>&1 | head -1; mvn -o -B validate 2>&1 | tail -8", deny);
      await run("gradle --offline help", gp, "command -v gradle >/dev/null || { echo 'gradle not installed'; exit 127; }; gradle --version 2>&1 | grep -m1 Gradle; gradle --no-daemon --offline help 2>&1 | tail -8", deny);
      await run("dotnet restore", dp, "command -v dotnet >/dev/null || { echo 'dotnet not installed'; exit 127; }; dotnet --version; dotnet restore 2>&1 | tail -8", deny);
    }
  }, 900_000);
});
