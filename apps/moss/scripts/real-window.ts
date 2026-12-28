// Pictures of MOSS's REAL window on a Mac, with the system's own window buttons, light and dark: what the offscreen renders
// (render.ts) cannot show. It opens a window on the screen, so it runs on a GitHub-hosted Mac and nowhere else.
//
//   bun run scripts/real-window.ts <out dir>
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startFakeEngine } from "../test/fake-engine/engine";
import { failureWords } from "../../../packages/core/src/projector/failure-words";

if (process.platform !== "darwin" || process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") {
  console.error("real-window: it opens a window on the screen, so only a GitHub-hosted Mac runs it");
  process.exit(1);
}
const out = resolve(process.argv[2] ?? "real-window");
mkdirSync(out, { recursive: true });
const root = join(import.meta.dir, "..");
const built = spawnSync(process.execPath, ["run", "scripts/build.ts", "--test-build"], { cwd: root, encoding: "utf8" });
if (built.status !== 0) { console.error(built.stderr); process.exit(1); }

const electron = createRequire(join(root, "package.json"))("electron") as string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The provider-words scene uses the same laptop-sized display as MOSS Code.
const eventFile = process.env.GITHUB_EVENT_PATH;
const scene = eventFile && JSON.parse(readFileSync(eventFile, "utf8")).inputs?.scenes;
const failures = scene === "provider-words";
const telemetry = scene === "settings-tab-telemetry";
if (failures || telemetry) {
  const tool = join(out, "pictures-screen");
  if (spawnSync("clang", ["-fobjc-arc", "-framework", "Cocoa", join(root, "../desktop/scripts/pictures-screen.m"), "-o", tool]).status !== 0) throw new Error("Could not build the test display");
  const screen = spawn(tool, [], { stdio: ["ignore", "pipe", "inherit"] });
  process.on("exit", () => screen.kill());
  let ready = false;
  screen.stdout.on("data", (chunk) => { if (String(chunk).includes("READY")) ready = true; });
  for (let i = 0; i < 150 && !ready; i++) await sleep(200);
  if (!ready) throw new Error("No laptop display");
  const dock = spawnSync("osascript", ["-e", 'tell application "System Events" to set autohide of dock preferences to true'], { encoding: "utf8", timeout: 15_000 });
  if (dock.status !== 0) console.log("The runner's Dock could not be hidden", dock.stderr);
}
let bad = 0;
for (const theme of ["light", "dark"] as const) for (const long of failures ? [false, true] : [false]) {
  const home = mkdtempSync(join(tmpdir(), "moss-real-"));
  let pid: number | undefined;
  // MOSS as a person opens it: nothing drives the window (a shown one takes no debugging port), the look is the one the engine keeps.
  const engine = await startFakeEngine({ home, world: "strip", appearance: theme, noCards: true, peerPid: () => pid });
  const env: NodeJS.ProcessEnv = { ...process.env, MOSS_HOME: home, MOSS_USER_DATA: join(home, "user-data"), MOSS_RENDER_SCENES: "native-day" };
  if (telemetry) env.MOSS_TELEMETRY_PICTURE = theme;
  if (failures) {
    env.MOSS_PROVIDER_PICTURE = theme;
    if (long) env.MOSS_PROVIDER_LONG = "1";
    const bot = "luna";
    engine.setTalk(bot, []);
    engine.feed.set({ subject: { kind: "bots", id: bot }, state: "idle", name: "Luna", since: Date.now() });
    engine.say(bot, { type: "user_message", text: "Check the receipts for April.", clientName: "MOSS" });
    engine.say(bot, { type: "assistant_message", text: "I found six receipts in the April folder." });
    engine.say(bot, { type: "user_message", text: "Which ones are still missing?", clientName: "MOSS" });
    if (long) engine.say(bot, { type: "agent_error", code: "billing", message: failureWords("billing", "HTTP 402 — Your organization has reached its monthly spending limit for this workspace. The account owner can review the billing settings, increase the budget or add credit before the next billing period begins. No funds were taken for this last call.", "anthropic") });
    else engine.say(bot, { type: "agent_error", code: "malformed_request", message: failureWords("malformed_request"), detail: "messages.84.content.0.tool_result: all content must be type `text` if `is_error` is true." });
    engine.say(bot, { type: "turn_completed", stopReason: "error", inputTokens: 0, outputTokens: 0 });
  }
  delete env.MOSS_PROFILE;
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [root, "--use-mock-keychain", "--mute-audio"], { env, stdio: ["ignore", "inherit", "inherit"] });
  pid = child.pid;
  try {
    const shown = () => telemetry ? existsSync(join(home, "native-telemetry")) : engine.calls().some((c) => c.method === "presence.report" && JSON.stringify(c.params).includes('"kind":"bot"'));
    for (let i = 0; i < 180 && !shown(); i++) await sleep(500);
    if (!shown()) throw new Error("the window never said it shows a bot");
    // To the front, so the buttons are in colour; then the start page has left.
    const front = spawnSync("osascript", ["-e", `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`], { encoding: "utf8", timeout: 15_000 });
    if (front.status !== 0) console.log(`real-window: not brought to the front: ${front.stderr}`);
    if (failures || telemetry) {
      const marker = join(home, telemetry ? "native-telemetry" : "native-words");
      for (let i = 0; i < 150 && !existsSync(marker); i++) await sleep(200);
      if (!existsSync(marker)) throw new Error("The failure line was not shown");
      const { x, y, width, height } = JSON.parse(readFileSync(marker, "utf8"));
      console.log("Chat ready", theme, x, y, width, height);
      if (width !== 1512 || height !== 949) throw new Error("The app did not fill the laptop display");
      const shot = spawnSync("screencapture", ["-x", "-t", "png", "-R" + x + "," + y + ",1512,949", join(out, (telemetry ? "telemetry-" : "provider-words-") + (long ? "long-" : "") + theme + ".png")], { timeout: 30_000 });
      if (shot.status !== 0) throw new Error("Could not capture the chat");
      continue;
    }
    await sleep(10_000);
    const shot = spawnSync("screencapture", ["-x", join(out, `real-window-${theme}.png`)], { encoding: "utf8", timeout: 30_000 });
    if (shot.status !== 0) throw new Error(`screencapture: ${shot.stderr}`);
    const mark = (name: string) => join(home, "native-" + name);
    writeFileSync(mark("start"), "");
    for (const name of ["full", "large"]) {
      const end = Date.now() + 30_000;
      while (!existsSync(mark(name)) && Date.now() < end) await sleep(200);
      if (!existsSync(mark(name))) throw new Error("No full-screen confirmation for " + name);
      const fit = readFileSync(mark(name), "utf8");
      const result = spawnSync("screencapture", ["-x", join(out, "real-window-" + theme + "-" + name + ".png")], { encoding: "utf8", timeout: 15_000 });
      writeFileSync(mark(name + "-taken"), "");
      console.log("real-window: " + theme + " " + name + " " + fit);
      if (result.status !== 0 || fit !== "fits") bad++;
    }
  } catch (err) {
    bad++;
    console.error(`real-window: ${theme}: ${String(err)}`);
  } finally {
    child.kill("SIGKILL");
    await engine.close();
    rmSync(home, { recursive: true, force: true });
  }
}
process.exit(bad === 0 ? 0 : 1);
