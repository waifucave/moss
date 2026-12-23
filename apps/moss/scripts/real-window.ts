// Pictures of MOSS's REAL window on a Mac, with the system's own window buttons, light and dark: what the offscreen renders
// (render.ts) cannot show. It opens a window on the screen, so it runs on a GitHub-hosted Mac and nowhere else.
//
//   bun run scripts/real-window.ts <out dir>
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startFakeEngine } from "../test/fake-engine/engine";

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
const home = mkdtempSync(join(tmpdir(), "moss-real-"));
let pid: number | undefined;
const engine = await startFakeEngine({ home, world: "strip", noCards: true, peerPid: () => pid });
const env: NodeJS.ProcessEnv = { ...process.env, MOSS_HOME: home, MOSS_USER_DATA: join(home, "user-data"), MOSS_TEST_FRONT: "1" };
delete env.MOSS_PROFILE;
delete env.ELECTRON_RUN_AS_NODE;
const port = 9333;
const child = spawn(electron, [root, "--use-mock-keychain", "--mute-audio", `--remote-debugging-port=${port}`], { env, stdio: ["ignore", "inherit", "inherit"] });
pid = child.pid;
let bad = 0;
try {
  let url: string | undefined;
  for (let i = 0; i < 120 && url === undefined; i++) {
    await sleep(500);
    const pages = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json() as Promise<{ type: string; url: string; webSocketDebuggerUrl: string }[]>).catch(() => []);
    url = pages.find((p) => p.type === "page" && p.url === "moss-app://app/index.html")?.webSocketDebuggerUrl;
  }
  if (url === undefined) throw new Error("the window's page never came");
  const socket = new WebSocket(url);
  await new Promise((r, no) => { socket.onopen = r; socket.onerror = no; });
  let n = 0;
  const page = <T>(expression: string): Promise<T> => new Promise((r, no) => {
    const id = ++n;
    const heard = (e: MessageEvent): void => {
      const m = JSON.parse(String(e.data)) as { id?: number; result?: { result: { value: T }; exceptionDetails?: { exception?: { description?: string } } } };
      if (m.id !== id) return;
      socket.removeEventListener("message", heard);
      if (m.result?.exceptionDetails !== undefined) no(new Error(m.result.exceptionDetails.exception?.description ?? "the page's script failed"));
      else r(m.result!.result.value);
    };
    socket.addEventListener("message", heard);
    socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  for (let i = 0; i < 100 && !(await page<boolean>(`document.querySelectorAll("[data-bot-row]").length > 9 && window.__mossTest !== undefined`)); i++) await sleep(200);
  for (const theme of ["light", "dark"]) {
    await page(`window.moss.setAppearance("${theme}")`);
    await page(`window.__mossTest.go({ bot: "luna", panel: false, strip: false, guide: false })`);
    // To the front, so the buttons are in colour.
    spawnSync("osascript", ["-e", `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`], { timeout: 15_000 });
    await sleep(3_000);
    const at = await page<{ x: number; y: number; w: number; h: number; dark: boolean; plus: { x: number; y: number; w: number; h: number }; start: boolean }>(`(() => {
      const r = document.querySelector('[aria-label="New bot"]').getBoundingClientRect();
      return { x: screenX, y: screenY, w: outerWidth, h: outerHeight, dark: matchMedia("(prefers-color-scheme: dark)").matches, plus: { x: r.x, y: r.y, w: r.width, h: r.height }, start: document.getElementById("moss-start") !== null };
    })()`);
    console.log(`REAL-WINDOW ${theme} ${JSON.stringify(at)}`);
    if (at.dark !== (theme === "dark") || at.start) { bad++; console.error(`real-window: the window isn't ready in ${theme}`); }
    const shot = spawnSync("screencapture", ["-x", "-R", `${at.x},${at.y},${at.w},${at.h}`, join(out, `real-window-${theme}.png`)], { encoding: "utf8", timeout: 30_000 });
    if (shot.status !== 0) { bad++; console.error(`real-window: screencapture: ${shot.stderr}`); }
  }
} catch (err) {
  bad++;
  console.error(`real-window: ${String(err)}`);
} finally {
  child.kill("SIGKILL");
  await engine.close();
  rmSync(home, { recursive: true, force: true });
}
process.exit(bad === 0 ? 0 : 1);
