// The Electron side of float-live.ts: the floating picture's real window (src/main/float/) above another window, on a runner's own screen.
// The page's picture is an invented one, drawn offscreen here; the engine's answers are played. It says what the system made of the window
// (above the others, never the one with the keyboard, its size and place) and writes photographs of the screen. A runner only.
import { app, BrowserWindow, desktopCapturer, nativeImage, nativeTheme, net, protocol, screen } from "electron";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { answerAside, SmallWindow, smallPlace, SMALL_SIZE } from "@waifucave/moss-app-release/small-window";
import { FloatingPicture } from "../src/main/float/controller";
import { electronFloatWindow } from "../src/main/float/window";

if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") {
  console.error("float: it opens windows on the screen: a GitHub-hosted runner only");
  process.exit(2);
}
const built = process.env.FLOAT_BUILT!, out = process.env.PICTURES_OUT!, tools = process.env.FLOAT_TOOLS!;
mkdirSync(out, { recursive: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const problems: string[] = [];
const say = (l: string) => console.log(`float: ${l}`);
const check = (what: string, ok: boolean) => { say(`${ok ? "ok" : "NOT"} ${what}`); if (!ok) problems.push(what); };
const html = (body: string, style = "") => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><meta charset="utf-8"><style>body{margin:0;font:16px system-ui;${style}}</style>${body}`)}`;

protocol.registerSchemesAsPrivileged([{ scheme: "moss-core", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

async function photograph(name: string): Promise<void> {
  const file = join(out, `${name}.png`);
  if (process.platform === "darwin") execFileSync("screencapture", ["-x", "-t", "png", file]);
  else if (process.platform === "win32") execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(tools, "desktop-picture.ps1"), "-Shot", file]);
  else {
    const { width, height } = screen.getPrimaryDisplay().size;
    const [s] = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width, height } });
    writeFileSync(file, s!.thumbnail.toPNG());
  }
}

async function main(): Promise<void> {
  await app.whenReady();
  protocol.handle("moss-core", (r) => net.fetch(pathToFileURL(join(built, "renderer", "core", new URL(r.url).pathname.slice(1))).toString()));
  const page = new BrowserWindow({ width: 1200, height: 800, show: false, frame: false, webPreferences: { offscreen: true } });
  // What it paints is the picture, as the pages' own program sends it; its size is the screen's to limit.
  let painted: Electron.NativeImage | undefined;
  page.webContents.on("paint", (_e, _dirty, image) => { painted = image; });
  await page.loadURL(html(`<header style="padding:20px 32px;border-bottom:1px solid #ddd;font-weight:600">Lantern Shop</header><main style="padding:32px;display:grid;grid-template-columns:repeat(3,1fr);gap:24px">${["#f2b8a0", "#a9c7a2", "#d8c48f", "#b9b3d9", "#e3a8bd", "#9fc6d6"].map((c, i) => `<div><div style="height:220px;border-radius:12px;background:${c}"></div><p>Lantern ${i + 1}</p></div>`).join("")}</main>`, "background:#fff;color:#222"));
  await sleep(1_500);
  if (painted === undefined || painted.isEmpty()) throw new Error("the page to show was never painted");
  const size = painted.getSize(), jpeg = painted.toJPEG(80).toString("base64");
  say(`the page's picture is ${size.width}x${size.height}`);
  page.destroy();

  const other = new BrowserWindow({ width: 1000, height: 640, title: "Another app", backgroundColor: "#e9e4da" });
  await other.loadURL(html(`<h1 style="padding:40px">Another app's window</h1><textarea autofocus style="margin:0 40px;width:600px;height:200px"></textarea>`, "background:#e9e4da"));
  app.focus({ steal: true });
  other.focus();
  await sleep(1_000);
  // A runner whose screen gives no window the keyboard at all can't say who kept it.
  const hadFocus = other.isFocused();
  say(`the other window ${hadFocus ? "has" : "never got"} the keyboard`);

  const opened: string[] = [], closed: string[] = [], back: string[] = [];
  let waits = false, float: BrowserWindow | undefined;
  const p: FloatingPicture = new FloatingPicture({
    makeWindow: (f, name, hooks) => electronFloatWindow(f, name, hooks, {
      webPreferences: { preload: join(built, "main", "preload.cjs"), sandbox: true, contextIsolation: true },
      watch: (w) => { float = w; }, headless: false, near: () => screen.getPrimaryDisplay().workArea,
    }),
    request: async (method, params) => {
      if (method === "browser.view.close") { closed.push((params as { stream: string }).stream); return { ok: true }; }
      const stream = `v_${opened.length + 1}`;
      opened.push(stream);
      setTimeout(() => p.frame({ stream, format: "jpeg", ...size, data: jpeg }), 100);
      return { stream };
    },
    screens: { watch: async () => ({ ok: false, why: "none" }), stop: async () => {} },
    tab: () => ({ title: "Lantern Shop", viewport: size }),
    waits: () => waits, back: (_f, to) => void back.push(to), told: (_n, problem) => { if (problem !== undefined) problems.push(problem); },
  });
  const f = { session: "s_1", of: { kind: "page" as const, tab: "t_1" } };
  p.open(f);
  await sleep(3_000);
  const w = float!;
  const work = screen.getPrimaryDisplay().workArea, b = w.getBounds();
  say(`the display's free area ${JSON.stringify(work)}, the small window ${JSON.stringify(b)}`);
  check("it is shown", w.isVisible());
  check("it stays above the others", w.isAlwaysOnTop());
  check("it didn't take the keyboard", !w.isFocused() && other.isFocused() === hadFocus);
  check("it is whole on the display, in the picture's shape", b.x >= work.x && b.y >= work.y && b.x + b.width <= work.x + work.width && b.y + b.height <= work.y + work.height && Math.abs(b.width / b.height - size.width / size.height) < 0.03);
  const drawn = () => w.webContents.executeJavaScript(`(() => { const c = document.getElementById("picture"); return [c.width, c.height, [...c.getContext("2d").getImageData(c.width >> 1, 4, 1, 1).data].join(",")].join(" "); })()`) as Promise<string>;
  const canvas = await drawn();
  check(`the picture is drawn (${canvas})`, canvas.endsWith("255,255,255,255") && Number(canvas.split(" ")[0]) >= b.width - 2);
  await photograph("light");
  nativeTheme.themeSource = "dark";
  waits = true;
  p.sessionChanged("s_1");
  await other.webContents.insertCSS("body{background:#222 !important;color:#eee}");
  await sleep(800);
  await photograph("dark-waiting");
  w.hide();
  await sleep(800);
  check(`hidden, its pictures stopped (${opened.length} opened, ${closed.length} closed)`, closed.length === opened.length);
  w.showInactive();
  await sleep(1_200);
  check("seen again, they came again", opened.length === closed.length + 1);
  const at = async (id: string) => w.webContents.executeJavaScript(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`) as Promise<{ x: number; y: number }>;
  const press = async (id: string) => {
    const c = await at(id);
    w.webContents.sendInputEvent({ type: "mouseDown", ...c, button: "left", clickCount: 1 });
    w.webContents.sendInputEvent({ type: "mouseUp", ...c, button: "left", clickCount: 1 });
    await sleep(500);
  };
  await press("waiting");
  check("the dot leads to the session, and it stays", back.join() === "session" && !w.isDestroyed());
  await press("close");
  check("the cross ends it", w.isDestroyed() && p.now === undefined && closed.length === opened.length);
  await smallWindow(other, hadFocus);
  other.destroy();
}

/** MOSS's own window going small while an agent works with the screen (packages/app-release small-window.ts), as a real one above another. */
async function smallWindow(other: BrowserWindow, hadFocus: boolean): Promise<void> {
  const mac = process.platform === "darwin", windows = process.platform === "win32", MAGENTA = "#ff00ff";
  const win = new BrowserWindow({ width: 900, height: 600, minWidth: 640, minHeight: 420, title: "MOSS Code", backgroundColor: MAGENTA, show: false, ...(mac ? { titleBarStyle: "hiddenInset" as const } : {}) });
  await win.loadURL(html(`<div style="position:fixed;inset:0;background:${MAGENTA}"></div>`));
  win.showInactive();
  other.focus();
  await sleep(1_000);
  const told: boolean[] = [], area = screen.getDisplayMatching(win.getBounds()).workArea, use = (since: number) => ({ session: "s_1", since });
  const small = new SmallWindow(win, { platform: process.platform, area: (b) => screen.getDisplayMatching(b).workArea, tell: (on) => { told.push(on); }, leftFullScreen: (then) => { win.once("leave-full-screen", then); } });
  const near = (a: Electron.Rectangle, b: Electron.Rectangle) => Math.abs(a.x - b.x) <= 2 && Math.abs(a.y - b.y) <= 2 && Math.abs(a.width - b.width) <= 2 && Math.abs(a.height - b.height) <= 2;
  const isSmall = () => near(win.getBounds(), smallPlace(area)) && win.isAlwaysOnTop();
  const own = win.getBounds();
  small.follow(use(1));
  await sleep(1_000);
  say(`small: ${JSON.stringify(own)} became ${JSON.stringify(win.getBounds())} in ${JSON.stringify(area)}`);
  check(`small: ${SMALL_SIZE.width} by ${SMALL_SIZE.height} at the bottom right, above the others`, isSmall());
  check("small: it didn't take the keyboard", !win.isFocused() && other.isFocused() === hadFocus);
  await photograph("small-window");
  // Whether a picture of the screen has it: only Windows leaves it out at the app's own word.
  const shot = nativeImage.createFromPath(join(out, "small-window.png")), size = shot.getSize(), display = screen.getPrimaryDisplay().size, at = win.getBounds();
  const x = Math.round((at.x + at.width / 2) * size.width / display.width), y = Math.round((at.y + at.height / 2) * size.height / display.height), i = (y * size.width + x) * 4, px = shot.toBitmap();
  const seen = px[i]! > 200 && px[i + 1]! < 60 && px[i + 2]! > 200;
  say(`small: a picture of the screen ${seen ? "has" : "leaves out"} the window`);
  if (windows) check("small: a picture of the screen leaves it out", !seen && win.isContentProtected());
  // An agent is about to press where it stands (the desktop's own points).
  const middle = { x: at.x + at.width / 2, y: at.y + at.height / 2 }, real = mac ? middle : screen.dipToScreenPoint({ x: Math.round(middle.x), y: Math.round(middle.y) });
  const said = await answerAside({ points: [[real.x, real.y]], platform: process.platform, windows: [{ small, sourceId: () => win.getMediaSourceId() }], ...(mac ? {} : { scaled: (p) => screen.screenToDipPoint({ x: Math.round(p.x), y: Math.round(p.y) }) }) });
  const moved = win.getBounds();
  say(`small: asked aside it said ${JSON.stringify(said)} and stands at ${JSON.stringify(moved)}`);
  check("small: it went off the place, at its size", said.small && !(middle.x >= moved.x && middle.x < moved.x + moved.width && middle.y >= moved.y && middle.y < moved.y + moved.height) && Math.abs(moved.width - at.width) <= 2);
  if (mac) check("small: it says its number", (said.window ?? 0) > 0);
  small.follow(undefined);
  await sleep(1_800);
  check("small: back exactly as it was, among the others", near(win.getBounds(), own) && !win.isAlwaysOnTop() && !win.isContentProtected() && told.join() === "true,false");
  check("small: coming back it didn't take the keyboard", !win.isFocused() && other.isFocused() === hadFocus);
  if (mac) {
    win.setFullScreen(true);
    await sleep(4_000);
    // (A runner without a session that gives a window its own space says so.)
    if (!win.isFullScreen()) say("small: this runner never gave the window full screen");
    else {
      small.follow(use(2));
      await sleep(5_000);
      say(`small: from full screen ${JSON.stringify(win.getBounds())}`);
      check("small: it left full screen and is small", !win.isFullScreen() && isSmall());
      small.follow(undefined);
      await sleep(5_000);
      check("small: it is in full screen again", win.isFullScreen());
      win.setFullScreen(false);
      await sleep(3_000);
      check("small: and out of it, at its own place", near(win.getBounds(), own));
    }
  } else {
    win.maximize();
    await sleep(1_000);
    if (!win.isMaximized()) say("small: this screen maximized no window");
    else {
      small.follow(use(2));
      await sleep(1_000);
      say(`small: from maximized ${JSON.stringify(win.getBounds())}`);
      check("small: a maximized one is small too", !win.isMaximized() && isSmall());
      small.follow(undefined);
      await sleep(1_800);
      check("small: and maximized again", win.isMaximized() && !win.isAlwaysOnTop());
    }
  }
  small.closed();
  win.destroy();
}
app.on("window-all-closed", () => {});
main().catch((e: unknown) => { problems.push(e instanceof Error ? e.stack ?? e.message : String(e)); }).finally(() => {
  for (const p of problems) console.error(`float: PROBLEM ${p}`);
  say(problems.length === 0 ? "all right" : `${problems.length} problem(s)`);
  app.exit(problems.length === 0 ? 0 : 1);
});
