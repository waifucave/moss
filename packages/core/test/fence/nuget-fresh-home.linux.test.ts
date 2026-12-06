// FACT (lane PW, the security reviewer's ask with blocker 2): NuGet's user config is now write-held on macOS and Linux
// whatever it holds. On a FRESH home (no NuGet.Config yet), what does `dotnet restore` do in a bot's sandbox, at the
// default level and at fully automatic, when it can't make that file (NuGet may write its default config at first
// run)? A throwaway HOME (never the real one); the bot's sandbox as MOSS draws it (`botSandboxSettings`, the secret
// places added), run by the agent runtime's own command sandbox, as a local bot's Bash is. Lines start
// `[nuget-fresh]`; only that the runs happened is asserted. Runs on the CI runners only.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import { CORE_BRAND } from "../../src/runtime-sdk/brand";

const onRunner = process.platform === "linux" && process.env.CI !== undefined;
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const say = (fact: string, value: unknown, detail = "") => console.log(`[nuget-fresh] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);

describe.skipIf(!onRunner)("FACT on the Linux runner: dotnet restore on a fresh home, NuGet's user config write-held", () => {
  for (const level of ["ask-risky", "automatic"] as const) {
    test(`at ${level}`, async () => {
      const e = await import("@waifucave/clover-agent-runtime/sandbox");
      if (!e.linuxSandboxReady()) throw new Error(`the runtime's sandbox can't start on this runner: ${e.sandboxUnavailableMessage()}`);
      const root = realpathSync(mkdtempSync(join(tmpdir(), "lane-pw-nuget-")));
      temps.push(root);
      const home = join(root, "home"), moss = join(home, ".moss"), tmp = join(root, "tmp");
      const scratch = join(moss, "scratch", "nb"), proj = join(scratch, "dproj");
      for (const d of [proj, tmp, join(moss, "bots", "nb")]) mkdirSync(d, { recursive: true });
      const sdk = (Bun.spawnSync(["dotnet", "--version"]).stdout?.toString().trim() ?? "").split(".")[0] ?? "";
      if (!/^\d+$/.test(sdk)) { say(`${level}: dotnet`, "not installed on this runner"); return; }
      writeFileSync(join(proj, "dproj.csproj"), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net${sdk}.0</TargetFramework></PropertyGroup></Project>\n`);
      const caller = { kind: "session", sessionId: "nb-s", sessionKind: "bot", bot: "nb" } as Extract<Caller, { kind: "session" }>;
      const fence = new MossFence({ os: "linux", home, mossHome: moss, temp: tmp });
      const settings = withSecretReads(botSandboxSettings(fence.forCaller(caller).policy(), {
        mossHome: moss, userHome: home, level, ownFolders: [scratch], pathFolders: [],
        // The home writable at fully automatic, as a bot's shell has it on Linux (run 46694155072: without it the home was
        // read-only at both levels, and dotnet stopped making ~/.dotnet before NuGet was reached). At the default level it
        // stays read-only: dotnet's own first run then fails there whatever NuGet does.
        ...(level === "automatic" ? { grantedWrite: [home] } : {}),
      }), { userHome: home, os: "linux" });
      const cfg = join(home, ".nuget", "NuGet", "NuGet.Config");
      say(`${level}: NuGet.Config on the drawn deny-write list`, (settings.filesystem?.denyWrite ?? []).includes(cfg));
      const env: Record<string, string> = {
        PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, TMPDIR: tmp, LANG: "C.UTF-8",
        DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1",
      };
      const writable = [...(settings.filesystem?.allowWrite ?? []), scratch, tmp];
      const inputs = e.buildHostSandboxRunInputs({ cwd: proj, env, settings, writableRoots: writable, home, winterHome: moss, brand: CORE_BRAND } as never);
      let out = "";
      const res = await e.runCommand({ ...inputs, command: "dotnet restore > \"$TMPDIR/o\" 2>&1; rc=$?; tail -12 \"$TMPDIR/o\"; echo \"restore=$rc\"", timeoutMs: 300_000,
        onStdout: (c: Buffer) => { out += c.toString(); }, onStderr: (c: Buffer) => { out += c.toString(); } } as never);
      say(`${level}: dotnet restore, fresh home`, /restore=0/.test(out) ? "restored" : "FAILED", out.replace(/\s+/g, " ").trim().slice(0, 1500));
      say(`${level}: ~/.nuget/NuGet/NuGet.Config made`, existsSync(cfg));
      expect((res as { spawnError?: string }).spawnError).toBeUndefined();
    }, 600_000);
  }
});
