// An installed MOSS's own program does a bot's work, on a GitHub-hosted runner: the engine of an install (a deb, an AppImage, an NSIS
// install) is started as it is on a throwaway MOSS home, given the acceptance's stand-in model on 127.0.0.1 (a provider's address is an
// ordinary setting), and its own `moss task` starts a coding session that calls OfficeOpen on a .docx with no panel. What proves it is the
// tool's answer as the model gets it: the file was opened by the command-line program that came in the installer, and nothing was downloaded.
// On a Mac the engine runs plugin code only when MOSS's team signed it, which CI's build isn't: install-check.ts asks the dmg's program itself.
//
//   bun scripts/release/installed-office-check.ts <label> <the install's moss-core>
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { computerNameFor } from "../../packages/core/src/devices/registry";
import { defaultDeviceName } from "../../packages/core/src/ipc/device-links";
import { machineName } from "../../packages/core/src/platform/machine-name";
import { USAGE_INERT_ENV } from "../../packages/core/src/usage/wiring";
import { startFakeAnthropic } from "../acceptance/fake-anthropic";
import { minimalDocx } from "../acceptance/office-step";
import { settingsWithFake } from "../acceptance/state";
import { hostedRunnerRefusal } from "./installer-smoke-win";

/** The answer that says the shipped program opened the file. */
export const openedByProgram = (text: string): boolean => /^Opened Report\.docx with WordCraft's command-line program\b/.test(text);

async function main(label: string, core: string): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "moss-installed-office-")), folder = mkdtempSync(join(homedir(), "installed-office-"));
  const key = "installed-office-check", fake = startFakeAnthropic({ key, writePath: join(folder, "unused"), writeContent: "" });
  const env = { ...process.env, MOSS_HOME: home, MOSS_NO_AUTOLAUNCH: "1" };
  const ask = (args: string[], o: { input?: string; ms: number }): Promise<{ code: number | null; out: string }> => new Promise((done) => {
    const child = spawn(core, args, { cwd: folder, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (b: Buffer) => { out += b; });
    child.stderr.on("data", (b: Buffer) => { out += b; });
    const late = setTimeout(() => child.kill("SIGKILL"), o.ms);
    child.once("error", (e) => { clearTimeout(late); done({ code: null, out: e.message }); });
    child.once("close", (code) => { clearTimeout(late); done({ code, out: out.trim() }); });
    child.stdin.end(o.input ?? "");
  });
  mkdirSync(home, { recursive: true });
  // "Always allow" for the one tool, as a person sets it on the plugin's page: nobody is here to answer a card.
  const settings = { ...(JSON.parse(settingsWithFake(undefined, fake.url)) as object), mcp: { toolPermissions: { "office-office": { OfficeOpen: "allow" } } } };
  writeFileSync(join(home, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`);
  writeFileSync(join(folder, "Report.docx"), minimalDocx());
  let log = "";
  const engine = spawn(core, ["daemon", "run"], { cwd: home, env: { ...env, ...USAGE_INERT_ENV }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  for (const s of [engine.stdout, engine.stderr]) s.on("data", (b: Buffer) => { log += b; });
  try {
    let up = { code: 1 as number | null, out: "" };
    for (let i = 0; i < 90 && up.code !== 0; i++) {
      up = await ask(["status"], { ms: 20_000 });
      if (up.code !== 0) await Bun.sleep(1000);
    }
    if (up.code !== 0) throw new Error(`the installed engine doesn't answer: ${up.out.slice(0, 400)}`);
    const set = await ask(["credentials", "set", "anthropic"], { input: key, ms: 60_000 });
    if (set.code !== 0) throw new Error(`the stand-in model's key wasn't taken: ${set.out.slice(0, 400)}`);
    const path = `home/${computerNameFor(defaultDeviceName(machineName())) || "Computer"}/${basename(folder)}/Report.docx`;
    // A session started before the plugin has said which tools it has would be asked for one it can't see yet.
    for (let i = 0; i < 120 && !log.includes("plugin MCP office/office: listed"); i++) await Bun.sleep(1000);
    if (!log.includes("plugin MCP office/office: listed")) throw new Error("the Office plugin listed no tools in two minutes");
    const began = Date.now();
    const started = await ask(["task", "start", "--agent", "moss-code", "--folder", folder, "--json", `ACCEPTANCE-CALL OfficeOpen ${JSON.stringify({ path, app: "documents" })}`], { ms: 120_000 });
    const task = /"task":"([^"]+)"/.exec(started.out)?.[1];
    if (task === undefined) throw new Error(`no coding session started: ${started.out.slice(-600)}`);
    const said = await ask(["task", "wait", task, "--timeout", "240"], { ms: 300_000 });
    const answers = fake.requests.flatMap((r) => (r.toolResult === undefined ? [] : [r.toolResult.text]));
    if (!answers.some(openedByProgram)) {
      throw new Error(`OfficeOpen of ${path} answered ${JSON.stringify(answers).slice(0, 900) || "nothing"}\n  the turn (exit ${said.code}): ${said.out.slice(-900)}\n  tools offered: ${fake.requests.at(-1)?.tools.filter((t) => /office|glossary/i.test(t)).join(", ") ?? "no request came"}`);
    }
    const downloads = join(home, "run", "plugin-downloads", "office");
    if (existsSync(downloads)) throw new Error(`something was downloaded: ${downloads} is there`);
    console.log(`installed-office: ok: ${label}: ${answers.find(openedByProgram)!.split("\n")[0]!.slice(0, 200)}; nothing downloaded, ${Math.round((Date.now() - began) / 1000)} s`);
  } catch (err) {
    const file = join(home, "logs", "daemon.log"), lines = existsSync(file) ? readFileSync(file, "utf8") : log;
    console.log(`installed-office: the engine's last lines:\n${lines.split("\n").filter((l) => /office|plugin|fence|staged|bundled/i.test(l)).slice(-25).join("\n")}`);
    throw err;
  } finally {
    const gone = new Promise((r) => engine.once("close", r));
    engine.kill();
    await Promise.race([gone, Bun.sleep(15_000).then(() => engine.kill("SIGKILL"))]);
    fake.close();
    for (const d of [home, folder]) try { rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a runner of one use */ }
  }
}

if (import.meta.main) {
  const refusal = hostedRunnerRefusal(process.env), [label, core] = process.argv.slice(2);
  if (refusal !== undefined) { console.log(`installed-office: ${refusal}`); process.exit(2); }
  if (label === undefined || core === undefined) { console.log("usage: bun scripts/release/installed-office-check.ts <label> <moss-core>"); process.exit(2); }
  try {
    await main(label, core);
  } catch (err) {
    console.log(`installed-office: FAILED: ${label}: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}
