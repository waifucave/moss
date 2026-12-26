// The working mockup of MOSS on a Mac: the desktop's own window (src/window) over the tests' made-up engine. For looking at a design together: a change to a style or a part shows at once, without a build.
//
//   cd apps/moss && ../../scripts/pinned-bun run mock/serve.ts [port]        then open http://127.0.0.1:4178
//
// It listens on this computer only, keeps everything in a temporary folder it removes when it ends, and reads nothing of the person's:
// no engine, no home, no account. It is no part of the app: no build takes this folder.
import { mkdtempSync, readFileSync, rmSync, watch } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server, ServerWebSocket } from "bun";
import app from "./app.html";
import stage from "./stage.html";
import { cardPage, SAMPLE_CARDS } from "./cards";
import { decode, encode, type FromPage, type ToPage } from "./wire";

const port = Number(process.argv[2] ?? 4178);
const home = mkdtempSync(join(tmpdir(), "moss-mock-"));
process.env.HOME = home;
process.env.MOSS_HOME = home;
const { bridgeOver, sampleEngine } = await import("./world");
const { fake, engine } = await sampleEngine(home);
const bridge = bridgeOver(engine, fake, home) as unknown as Record<string, (...args: unknown[]) => unknown>;

const root = join(import.meta.dir, "..", "..", "..");
const file = (path: string): string => readFileSync(join(root, path), "utf8");
/** The window's stylesheets in the order its page has them (scripts/build.ts, src/window/index.html). */
const sheets: Record<string, () => string> = {
  "plugins/moss/plugins/conversation/client/styles.css": () => file("plugins/moss/plugins/conversation/client/styles.css"),
  "plugins/moss/plugins/shell/client/panel-tabs.css": () => `@scope (.bot-tabs, .cl-tab-float, .cl-panel-tabs__menu) {\n${file("plugins/moss/plugins/shell/client/styles.css")}\n${file("plugins/moss/plugins/shell/client/panel-tabs.css")}\n}`,
  "apps/moss/src/window/window.css": () => file("apps/moss/src/window/window.css"),
  "packages/plugin-sdk/src/ui/ultra-thin-material.css": () => file("packages/plugin-sdk/src/ui/ultra-thin-material.css"),
  "packages/plugin-sdk/src/ui/over-waits.css": () => file("packages/plugin-sdk/src/ui/over-waits.css"),
  "packages/plugin-sdk/src/ui/tool-groups/tool-groups.css": () => file("packages/plugin-sdk/src/ui/tool-groups/tool-groups.css"),
  "apps/moss/src/window/pages.css": () => file("apps/moss/src/window/pages.css"),
  "plugins/moss/plugins/settings/client/styles.css": () => file("plugins/moss/plugins/settings/client/styles.css"),
  "plugins/moss/plugins/voice/client/styles.css": () => file("plugins/moss/plugins/voice/client/styles.css"),
  "plugins/moss/plugins/screen-view/client/styles.css": () => file("plugins/moss/plugins/screen-view/client/styles.css"),
  "plugins/moss/plugins/panel/client/styles.css": () => `@scope (.library-page) {\n${["packages/plugin-sdk/src/ui/choice-menu/choice-menu.css", "packages/plugin-sdk/src/ui/page/page.css", "packages/plugin-sdk/src/ui/answers/answers.css", "plugins/moss/plugins/panel/client/styles.css"].map(file).join("\n")}\n}`,
  "apps/moss/src/window/parts.css": () => file("apps/moss/src/window/parts.css"),
  "packages/plugin-sdk/src/ui/daybreak/daybreak.css": () => file("packages/plugin-sdk/src/ui/daybreak/daybreak.css"),
  "packages/plugin-sdk/src/ui/start/start.css": () => file("packages/plugin-sdk/src/ui/start/start.css"),
};

/** The styles in the look chosen on the page, whatever this computer's is. */
export function stylesFor(css: string, theme: string): string {
  return css.replace(/\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/g, (_all, look: string) => (look === theme ? "(min-width: 0px)" : "(max-width: 0px)"));
}

type Page = ServerWebSocket<{ ends: (() => void)[] }>;
const pages = new Set<Page>();
const tell = (to: Iterable<Page>, m: ToPage): void => { const text = encode(m); for (const p of to) p.send(text); };

const server = Bun.serve<{ ends: (() => void)[] }>({
  hostname: "127.0.0.1",
  port,
  development: { hmr: true, console: false },
  routes: {
    "/": stage,
    "/app": app,
    "/window.css": (req: Request) => {
      const q = new URL(req.url).searchParams;
      const css = Object.entries(sheets).map(([, text]) => text()).join("\n");
      return new Response(stylesFor(css, q.get("theme") ?? "light"), { headers: { "content-type": "text/css", "cache-control": "no-store" } });
    },
    "/reply-math.woff2": () => new Response(Bun.file(join(root, "plugins/moss/plugins/conversation/client/reply-math.woff2"))),
    // A file that is dragged out: written as a copy first (the page says which), then fetched by the system, or handed over by the glass window.
    "/copy": async (req: Request) => {
      const from = req.headers.get("origin");
      if (req.method !== "POST" || (from !== null && from !== `http://127.0.0.1:${port}`)) return new Response("Not here.", { status: 403 });
      return new Response(String(await bridge.copyOf!(await req.json())));
    },
    "/copy/:name": (req: Request) => {
      const name = decodeURIComponent(new URL(req.url).pathname.slice("/copy/".length));
      return /[\/]|^\./.test(name) ? new Response("Not here.", { status: 403 }) : new Response(Bun.file(join(home, "shown", name)));
    },
    "/card/:id": (req: Request) => {
      const c = SAMPLE_CARDS.find((x) => x.id === new URL(req.url).pathname.split("/")[2]);
      return c === undefined ? new Response("Not here.", { status: 404 }) : new Response(cardPage(c), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    },
    "/card/:id/:what": async (req: Request) => {
      if (req.method !== "POST" || req.headers.get("origin") !== `http://127.0.0.1:${port}`) return new Response("Not here.", { status: 403 });
      const [, , id, what] = new URL(req.url).pathname.split("/");
      bridge.cardSaid!(id, what, await req.text());
      return new Response("");
    },
    "/bridge": (req: Request, s: Server<{ ends: (() => void)[] }>) => {
      // Only this mockup's own page speaks here.
      if (req.headers.get("origin") !== `http://127.0.0.1:${s.port}`) return new Response("Not here.", { status: 403 });
      return s.upgrade(req, { data: { ends: [] } }) ? undefined : new Response("A socket is wanted here.", { status: 400 });
    },
  },
  websocket: {
    open(page) {
      pages.add(page);
      tell([page], { hello: Object.keys(bridge) });
      for (const name of ["onView", "onMessage", "onConversationReset", "onHanded", "onCardHeight", "onPictureFrame"]) {
        page.data.ends.push(bridge[name]!((...args: unknown[]) => tell([page], { event: name, args })) as () => void);
      }
    },
    async message(page, text) {
      const m = decode(String(text)) as FromPage;
      try {
        const f = bridge[m.method];
        if (f === undefined || m.method.startsWith("on")) throw new Error(`the mockup has no ${m.method}`);
        tell([page], { id: m.id, value: await f(...m.args) });
      } catch (err) {
        tell([page], { id: m.id, error: err instanceof Error ? err.message : String(err) });
      }
    },
    close(page) {
      pages.delete(page);
      for (const end of page.data.ends) end();
    },
  },
});

// A saved style is drawn at once: every page takes the sheet again.
let soon: ReturnType<typeof setTimeout> | undefined;
const watched = [...new Set(Object.keys(sheets).map((path) => join(root, path, "..")))].map((dir) => watch(dir, (_kind, name) => {
  if (name !== null && !name.endsWith(".css")) return;
  clearTimeout(soon);
  soon = setTimeout(() => tell(pages, { styles: Date.now() }), 60);
}));

console.log(`MOSS on a Mac: http://127.0.0.1:${server.port}   (Ctrl+C ends it)`);

let ending = false;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => {
  if (ending) return;
  ending = true;
  for (const w of watched) w.close();
  void server.stop(true);
  rmSync(home, { recursive: true, force: true });
  process.exit(0);
});
