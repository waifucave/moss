// Lead L13's Linux rows for `moss-core autostart status --json` (parity.yml, "parity · linux"): it says what the service manager says of the unit
// and, apart from that, whether the engine answers on its socket yet. A systemctl of the row's own stands for the user's manager, so no unit is
// ever started anywhere; the command is the real one, run from source on a throwaway HOME and MOSS_HOME.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI_MAIN = join(import.meta.dir, "..", "..", "..", "..", "cli", "src", "main.ts");

describe.skipIf(process.platform !== "linux")("autostart status · linux", () => {
  let root: string;
  let bin: string;
  let server: Server | undefined;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "moss-autostart-row-"));
    bin = join(root, "bin");
    mkdirSync(bin);
    mkdirSync(join(root, "home"));
    mkdirSync(join(root, "moss", "run"), { recursive: true });
    mkdirSync(join(root, "config", "systemd", "user"), { recursive: true });
    writeFileSync(join(root, "config", "systemd", "user", "moss-core.service"), "[Service]\nExecStart=/bin/true\n");
    writeFileSync(join(bin, "systemctl"), `#!/bin/sh
case "$2" in
  is-enabled) echo enabled; exit 0 ;;
  is-active) echo "$ROW_UNIT_STATE"; [ "$ROW_UNIT_STATE" = active ] && exit 0; exit 3 ;;
  *) exit 0 ;;
esac
`);
    chmodSync(join(bin, "systemctl"), 0o755);
  });
  afterAll(() => { server?.close(); rmSync(root, { recursive: true, force: true }); });

  async function status(unitState: string, extra: string[] = []): Promise<{ json: Record<string, unknown>; text: string }> {
    const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: join(root, "home"), MOSS_HOME: join(root, "moss"), XDG_CONFIG_HOME: join(root, "config"), XDG_RUNTIME_DIR: join(root, "run"), ROW_UNIT_STATE: unitState };
    const run = async (args: string[]) => {
      const p = Bun.spawn([process.execPath, CLI_MAIN, "autostart", "status", ...args], { env, stdout: "pipe", stderr: "pipe" });
      const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
      await p.exited;
      return out + err;
    };
    const json = await run(["--json", ...extra]);
    const line = json.trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? "";
    console.log(`[parity] autostart status (unit ${unitState}): ${line}`);
    return { json: JSON.parse(line) as Record<string, unknown>, text: await run(extra) };
  }

  test("a unit that is active while the engine does not answer yet is reported as active and starting", async () => {
    const { json, text } = await status("active");
    expect(json).toMatchObject({ state: "enabled", registered: true, unitActive: true, answering: false, starting: true });
    expect(text).toMatch(/starting/);
  }, 60_000);

  test("a unit that is active, with the engine answering on its socket, is reported as active and answering", async () => {
    server = createServer().listen(join(root, "moss", "run", "core.sock"));
    await new Promise<void>((r) => server!.once("listening", () => r()));
    const { json, text } = await status("active");
    expect(json).toMatchObject({ unitActive: true, answering: true, starting: false, running: true });
    expect(text).toMatch(/answering/);
    server.close();
    server = undefined;
  }, 60_000);

  test("a unit that is not active is reported as not active", async () => {
    const { json } = await status("inactive");
    expect(json).toMatchObject({ unitActive: false, answering: false, starting: false });
  }, 60_000);
});
