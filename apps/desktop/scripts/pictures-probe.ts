import { codeReplies } from "./code-reply-examples";
import { replyExamples, replyFence } from "./reply-examples";
// Pictures of MOSS Code for a product review: the app from source, headless and OFFSCREEN, over a real engine on a throwaway home,
// driven by scripts/acceptance/ui-probe.ts (which starts the engine, the fake model provider and the app, then calls `run` here).
// A picture is a render, never a check: a scene that cannot be reached is skipped with one line saying why, and the run goes on.
//
//   bun scripts/acceptance/ui-probe.ts apps/desktop/scripts/pictures-probe.ts
//
// The app must be the acceptance build (`bun run build --acceptance` in apps/desktop), and PROBE_APP_ENV must name the test
// seams this script writes: MOSS_TEST_APPEARANCE_FILE (light or dark), MOSS_TEST_MAIN_FRONT_FILE (front or back) and MOSS_TEST_SCREEN_FILE
// (a four-finger tap, which calls the message pill). Pictures go to
// PICTURES_OUT as `<nn>-<scene>-<scheme>.png`, 1280x800 for the window; the pill's at its own size.
//
// The model is the acceptance run's fake provider, behind a small relay of this script's own on the fake's port: a session's plain
// words are handed to the fake as its scripted directives (so the transcripts show what a person would type), and the fake's
// answers come back as ordinary prose and titles. Nothing here reaches the network.
import { AsyncLocalStorage } from "node:async_hooks";
import { spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Cdp } from "../../../scripts/acceptance/cdp";
import type { MossClient } from "../../../scripts/acceptance/client";
import { startFakeAnthropic, type FakeProvider } from "../../../scripts/acceptance/fake-anthropic";
import { layGround, toCodingSession } from "../../../scripts/acceptance/ui-steps";
import { tabsScene } from "./tabs-scene";

interface Ctx { cdp: Cdp; rpc: MossClient; home: string; fake: FakeProvider; root: string; logs: string; dummyKey: string; daemon: ChildProcess }

const OUT = process.env.PICTURES_OUT ?? join(process.cwd(), ".pictures-out");
const SEAMS = JSON.parse(process.env.PROBE_APP_ENV ?? "{}") as Record<string, string>;
const APPEARANCE = SEAMS.MOSS_TEST_APPEARANCE_FILE;
const FRONT = SEAMS.MOSS_TEST_MAIN_FRONT_FILE;
const SCREEN = SEAMS.MOSS_TEST_SCREEN_FILE;
const ROOT_URL = "moss-core://app/";
const MODEL = "anthropic/claude-opus-5-5";
/** The whole run's budget: past it the remaining scenes are skipped (and said), and the run returns normally. */
const BUDGET_MS = Number(process.env.PICTURES_BUDGET_MS ?? 35 * 60_000);
/** PICTURES_README=1: only the README's two pictures (the canvas with sessions, a session with the model menu open), light,
 *  1280x820, `readme-<scene>.png`, each with the words of every document beside it (`.txt`) read against README_LEAK. */
const README = process.env.PICTURES_README === "1";
/** Words that must never be in a README picture (apps/moss/src/main/test-runs.ts has the same). Case-sensitive. */
const README_LEAK = /ACCEPT(ANCE)?-|\/private\/|\/var\/folders|\/Users\/|clv-ui-|Untitled session|to see it wrap|Long message|example\.(com|test|invalid)|\brunner\b|Mac-\d|\.local\b|sk-ant-|someone/;
/** Page script: the words a document shows (its text, and every title, label, placeholder, alt and field value). */
const WORDS = `(() => {
  const out = [document.body ? document.body.innerText : ""];
  for (const e of document.querySelectorAll("[title], [aria-label], [placeholder], [alt]")) for (const a of ["title", "aria-label", "placeholder", "alt"]) { const v = e.getAttribute(a); if (v) out.push(a + ": " + v); }
  for (const e of document.querySelectorAll("input, textarea, select")) if (e.value) out.push("value: " + e.value);
  return out.join("\\n");
})()`;
const J = JSON.stringify;
/** The scene a step belongs to: one that ran out of its time goes no further, so it presses nothing in the scenes after it. */
const inScene = new AsyncLocalStorage<{ over: boolean }>();
const sleep = async (ms: number) => {
  await new Promise<void>((r) => setTimeout(r, ms));
  if (inScene.getStore()?.over === true) throw new Error("its scene is over");
};
const say = (line: string) => console.log(`pictures: ${line}`);
const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 400);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "page";

async function until<T>(what: string, ms: number, probe: () => Promise<T | undefined> | T | undefined, every = 400): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v !== undefined && v !== null && (v as unknown) !== false) return v;
    if (Date.now() > end) throw new Error(`${what}: not within ${Math.round(ms / 1000)} s`);
    await sleep(every);
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The scripted sessions: what the person types, what the fake is told to do for it, the title and the words that come back.

interface Script { phrase: string; title: string; directive?: string; reply: string; afterTools?: string }

const LIMITER = `export class RateLimiter {
  private tokens: number;
  private windowStart = Date.now();

  constructor(private readonly limit: number, private readonly windowMs: number) {
    this.tokens = limit;
  }

  take(): boolean {
    const now = Date.now();
    if (now - this.windowStart >= this.windowMs) {
      // A new window: the whole bucket again.
      this.tokens = this.limit;
      this.windowStart = now;
    }
    if (this.tokens === 0) return false;
    this.tokens -= 1;
    return true;
  }
}
`;
const SESSION_TS = `import { redirect, type Response } from "./http";
import type { Session } from "./store";

/** Where a signed-in person goes next. */
export function nextPathFor(session: Session): string {
  return session.returnTo ?? "/home";
}

/** Signs the person out and sends them on. */
export function signOut(res: Response, session: Session): void {
  redirect(res, nextPathFor(session));
  session.clear();
}
`;
const SIGN_OUT_OLD = "  redirect(res, nextPathFor(session));\n  session.clear();";
const SIGN_OUT_NEW = "  // Cleared first: /login must not see a live session and send the person back.\n  session.clear();\n  redirect(res, \"/login\");";
const REDIRECT_TEST = `import { readFileSync } from "node:fs";
const src = readFileSync(new URL("../src/auth/session.ts", import.meta.url), "utf8");
const body = src.slice(src.indexOf("export function signOut"));
const ok = [
  ["clears the session before it redirects", body.indexOf("session.clear()") < body.indexOf("redirect(")],
  ["sends the person to /login", body.includes('redirect(res, "/login")')],
];
for (const [name, pass] of ok) console.log(\`\${pass ? "ok  " : "FAIL"} signOut \${name}\`);
const failed = ok.filter(([, pass]) => !pass).length;
console.log(\`\${ok.length - failed} passed, \${failed} failed\`);
process.exit(failed === 0 ? 0 : 1);
`;

const STUDY_PHRASE = "Read through the docs site and write me study notes";
const HELD_PHRASE = "Could the same burst happen in the login limiter as well";

function scripts(dirs: { web: string; api: string; mobile: string }): Script[] {
  const calls = (list: { tool: string; input: Record<string, unknown> }[]) => `ACCEPTANCE-CALLS ${J(list)}`;
  return [
    {
      phrase: "The app keeps bouncing between /login and /home after signing out",
      title: "Fix sign-out redirect loop",
      directive: calls([
        { tool: "Read", input: { file_path: join(dirs.web, "src", "auth", "session.ts") } },
        { tool: "Bash", input: { command: "git log --oneline -5", description: "Recent commits" } },
      ]),
      reply: "Looking into it.",
      afterTools: "Found it: `signOut()` picks where to send the person before it clears the session, so `/login` still sees a live session and sends them back to `/home`. Clearing the session first, and always landing on `/login`, ends the loop. Want me to make the change?",
    },
    {
      phrase: "Go ahead and fix it, then run the redirect test",
      title: "Fix sign-out redirect loop",
      directive: calls([
        { tool: "Edit", input: { file_path: join(dirs.web, "src", "auth", "session.ts"), old_string: SIGN_OUT_OLD, new_string: SIGN_OUT_NEW } },
        { tool: "Bash", input: { command: "node test/redirect.test.mjs", description: "Run the redirect test" } },
      ]),
      reply: "On it.",
      afterTools: "Done. `signOut()` now clears the session before it redirects and always sends the person to `/login`. The redirect test passes: 2 passed, 0 failed.",
    },
    {
      phrase: "Why does the rate limiter let bursts through at the start of a window",
      title: "Rate limiter bursts",
      directive: calls([{ tool: "Read", input: { file_path: join(dirs.api, "src", "limiter.ts") } }]),
      reply: "Let me look.",
      afterTools: "`take()` refills the whole bucket the moment a new window starts, so a client that waits for the boundary can spend the last window's tokens and then a full new bucket at once: twice the limit in a few milliseconds. Refilling by the time that passed (`tokens += limit * elapsed / windowMs`, capped at `limit`) makes the rate smooth across the boundary.",
    },
    {
      phrase: "Draft a changelog entry for version 2.4",
      title: "Changelog for 2.4",
      reply: "Here is a draft:\n\n## 2.4.0\n\n- Signing out always returns to the login page (no more loop back to home).\n- The API's rate limiter refills by elapsed time, so bursts at a window boundary are gone.\n- Faster search in the docs site.\n\nShall I add it to `CHANGELOG.md`?",
    },
    {
      phrase: "List the screens that still use the old navigation bar",
      title: "Old nav bar screens",
      directive: calls([{ tool: "Bash", input: { command: "grep -rln LegacyNavBar src", description: "Find the old navigation bar" } }]),
      reply: "Searching.",
      afterTools: "Three screens still use `LegacyNavBar`: Settings, Profile and Order history. Everything else already uses `NavHeader`.",
    },
    {
      phrase: "Set up a test runner for the new package",
      title: "Test runner for the new package",
      directive: `ACCEPTANCE-CALL AskUserQuestion ${J({ questions: [{ question: "Which tests should the new package start with?", header: "Tests", multiSelect: false, options: [{ label: "Unit tests only", description: "Fast, and enough for a small package" }, { label: "Unit and integration", description: "Also runs the package against the API server" }, { label: "Snapshot tests too", description: "Keeps the command's output from drifting" }] }] })}`,
      reply: "Before I set it up:",
      afterTools: "Got it, I'll use that.",
    },
    {
      phrase: "Tidy up the story notes in my home folder",
      title: "Tidy the story notes",
      directive: "ACCEPTANCE-EDIT",
      reply: "Editing the notes.",
      afterTools: "Updated the notes: the river paragraph now reads in the right season.",
    },
    // The look of a session (scene 08): a longer answer with a list and code, a round of steps, and a step that keeps running.
    {
      phrase: LOOK_PHRASE,
      title: "Release notes for the shop",
      directive: calls([
        { tool: "Read", input: { file_path: join(dirs.web, "README.md") } },
        { tool: "Bash", input: { command: LOOK_COMMAND, description: "Count the lines of each part" } },
        { tool: "Read", input: { file_path: join(dirs.web, "shots", "cart.png") } },
        { tool: "Read", input: { file_path: join(dirs.web, "shots", "checkout.png") } },
        { tool: "Bash", input: { command: "test -f docs/release.md || { echo \"docs/release.md is missing\" >&2; exit 1; }", description: "Check the release page" } },
        { tool: "Bash", input: { command: "node test/redirect.test.mjs", description: "Run the redirect test" } },
      ]),
      reply: "I’ll read what changed first, then run the test once.",
      afterTools: LOOK_ANSWER,
    },
    {
      phrase: LOOK_NEXT,
      title: "Release notes for the shop",
      directive: calls([{ tool: "Bash", input: { command: "sleep 540", description: "Wait for the build" } }]),
      reply: "Building it now.",
    },
    { phrase: LOOK_REPORT, title: "Release notes for the shop", reply: "Thanks. That settles the menu: **three screens** still need the new bar, and I’ll add them to the list." },
    { phrase: LOOK_CARD_FIRST, title: "Permission card", reply: "I had a look. What should I do?" },
    {
      phrase: LOOK_CARD, title: "Permission card",
      directive: calls([{ tool: "Bash", input: { command: "touch ~/permission-card-test.txt && ls -l ~/permission-card-test.txt", description: "Create an empty test file in your home folder" } }]),
      reply: "Creating an empty test file in your home folder. It’s outside this session’s folder, so it should ask you first.",
    },
    // A connector its agent proposes: the tool is looked for first, as an agent does.
    { phrase: SUGGEST_FIRST, title: "Fix the login", directive: calls([{ tool: "Glossary", input: { load: "Suggest" } }]), reply: "I’ll see what I have for that.", afterTools: "I can’t read your issues yet. Shall I look for a way?" },
    {
      phrase: SUGGEST, title: "Fix the login",
      directive: calls([{ tool: "Suggest", input: { id: "linear", why: "To read the issue you named, with what your customers wrote under it." } }]),
      reply: "Linear has its own service for that.", afterTools: "I asked you on a card whether to connect Linear. With it I could read the issue itself.",
    },
    { phrase: LOOK_HELPER, title: "Check the menus", reply: "The answer is with the release notes now." },
    // README only: a session that messages another (a line on the canvas; its directive is set once the other's id is known), and one held open (working).
    { phrase: STUDY_PHRASE, title: "Docs site study notes", reply: "Passing that on.", afterTools: "I let the navigation session know where the docs notes will be." },
    { phrase: HELD_PHRASE, title: "Rate limiter bursts", directive: "ACCEPTANCE-SLOW", reply: "Drafting the release notes." },
  ];
}

const LOOK_COMMAND = [
  "echo \"Lines in each part\"",
  "for part in src/auth; do echo \"== ${part}\"; for file in ${part}/*.ts; do printf '%6s  %s\\n' \"$(wc -l < \"$file\")\" \"$file\"; done; done",
  "git log --no-merges --format='%h %s' -5 -- src | sed 's/^/commit /'",
].join("\n");
const LOOK_PHRASE = "Write the release notes for the shop. Keep them short, one line for each thing a customer would notice, and tell me what is still open. The pictures show the pages I mean";
const LOOK_NEXT = "Looks good, build it";
const LOOK_CARD_FIRST = "Have a look around the folder first";
const LOOK_CARD = "Do something that needs my permission, please";
const SUGGEST_FIRST = "Fix the login the way the issue in Linear says";
const SUGGEST = "Yes, find something that can read it";
const LOOK_REPORT = "I went through every screen of the mobile app";
const LOOK_HELPER = "Check which screens still have the old menu and tell the release notes session";
const LOOK_MESSAGE = [
  `${LOOK_REPORT}. **Three of them** still draw the old menu bar.`, "",
  "- **Settings** has the old bar and its own back button, so it shows two.",
  "- **Profile** only needs the new name.",
  "- **Order history** also sets the title by hand; the new bar does that itself.", "",
  "The home screen is done. It was moved over in the last release and nothing there refers to the old bar.", "",
  "I looked at the tests too. None of them opens these three screens, so a mistake there would not show up in a run. One small test for each would be enough: open the screen, look for the title, press back.", "",
  "The old bar’s file can go once these are moved. Nothing else reads it, and the styles it brings are not used anywhere.",
].join("\n");
const LOOK_ANSWER = [
  "Here are the notes. I kept to what a customer can see.", "",
  "**Signing out works.** It always ends at the login page now. Before, some people were sent back and forth between two pages.", "",
  "**Orders load faster.** The list shows the first ten at once and brings the rest as you scroll, so an account with hundreds of orders opens as quickly as a new one.", "",
  "What changed on each page:", "",
  "- **Cart:** the total stays in view while you scroll.",
  "- **Checkout:** a wrong card number is marked before you send it.",
  "- **Profile:** you can change your picture.",
  "- **Orders:** each order has its own page with the delivery on it.", "",
  "The sign-out change is one small function:", "",
  "```ts",
  "// Cleared first: the login page must not see a live session.",
  "export function signOut(res: Response, session: Session): void {",
  "  session.clear();",
  "  redirect(res, \"/login\", { status: 302 });",
  "}",
  "```", "",
  "How long the pages take now:", "",
  "| Page | Before | Now |", "| --- | --- | --- |", "| Orders | 2.4 s | 0.6 s |", "| Cart | 0.9 s | 0.5 s |", "| Checkout | 1.1 s | 1.0 s |", "",
  "**Still open:** the old menu bar on three screens of the mobile app, and the texts for the empty cart. Neither holds up the release.",
].join("\n");

type Block = { type?: string; text?: string };
type Msg = { role?: string; content?: string | Block[] };
const isToolResultMsg = (m: Msg) => Array.isArray(m.content) && m.content.some((b) => b.type === "tool_result");
const textOfMsg = (m: Msg | undefined): string => (m === undefined ? "" : typeof m.content === "string" ? m.content : (m.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n"));

/** A relay on `port` in front of the fake: the scripted sessions' words become the fake's directives on the way in, and its
 *  marker answers become the scripts' prose and titles on the way out. Anything else passes as it is. */
function startRelay(port: number, upstream: string, table: Script[]): { url: string; seen: () => number; stop: () => void } {
  let n = 0;
  const toolSets = new Set<string>();
  const entryIn = (text: string) => table.find((s) => text.includes(s.phrase));
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const raw = await req.text();
      let body: { tools?: unknown[]; messages?: Msg[] } | undefined;
      try { body = JSON.parse(raw) as typeof body; } catch { body = undefined; }
      const messages = body?.messages ?? [];
      const lastHuman = [...messages].reverse().find((m) => m.role === "user" && !isToolResultMsg(m));
      const human = textOfMsg(lastHuman);
      const title = human.startsWith("USER MESSAGE:");
      const turn = !title && Array.isArray(body?.tools) && body!.tools!.length > 0;
      const entry = title || turn ? entryIn(human) : undefined;
      const afterTools = messages.length > 0 && isToolResultMsg(messages[messages.length - 1]!);
      let out = raw;
      if (turn) {
        const names = (body!.tools as { name?: unknown }[]).map((t) => String(t.name ?? "?")).sort().join(",");
        if (!toolSets.has(names)) { toolSets.add(names); say(`relay: a turn's offered tools: ${names.slice(0, 1500)}`); }
      }
      if (turn && body !== undefined) {
        for (const m of messages) {
          if (m.role !== "user") continue;
          if (typeof m.content === "string") { const e = entryIn(m.content); if (e?.directive !== undefined) m.content = e.directive; continue; }
          for (const b of m.content ?? []) if (b.type === "text" && typeof b.text === "string") { const e = entryIn(b.text); if (e?.directive !== undefined) b.text = e.directive; }
        }
        out = J(body);
      }
      if (url.pathname.endsWith("/messages")) n++;
      const headers = new Headers(req.headers);
      headers.delete("host");
      headers.delete("content-length");
      const res = await fetch(`${upstream}${url.pathname}${url.search}`, { method: req.method, headers, body: req.method === "GET" || req.method === "HEAD" ? undefined : out });
      const type = res.headers.get("content-type") ?? "application/json";
      let text = await res.text();
      const fix = (t: string): string => {
        if (entry === undefined) return t;
        if (title) return t.startsWith("ACCEPTANCE-") ? entry.title : t;
        if (t.startsWith("ACCEPTANCE-DONE")) return entry.afterTools ?? entry.reply;
        if (t.startsWith("ACCEPTANCE-REPLY-OK")) return entry.reply;
        return t;
      };
      let said = "";
      if (type.includes("event-stream")) {
        text = text.split("\n").map((line) => {
          if (!line.startsWith("data: ")) return line;
          try {
            const o = JSON.parse(line.slice(6)) as { type?: string; delta?: { type?: string; text?: string } };
            if (o.type === "content_block_delta" && o.delta?.type === "text_delta" && typeof o.delta.text === "string") { said += o.delta.text; o.delta.text = fix(o.delta.text); return `data: ${J(o)}`; }
          } catch { /* not JSON */ }
          return line;
        }).join("\n");
      } else {
        try {
          const o = JSON.parse(text) as { content?: Block[] };
          for (const b of o.content ?? []) if (b.type === "text" && typeof b.text === "string") { said += b.text; b.text = fix(b.text); }
          text = J(o);
        } catch { /* leave it */ }
      }
      say(`relay #${n} ${title ? "title" : turn ? "turn" : "other"}${entry !== undefined ? ` "${entry.phrase.slice(0, 40)}"` : ""}${afterTools ? " (after tools)" : ""} -> ${res.status} ${said.replace(/\s+/g, " ").slice(0, 90) || "(tool use)"}`);
      return new Response(text, { status: res.status, headers: { "content-type": type } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, seen: () => n, stop: () => server.stop(true) };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The window: documents, presses and pictures.

async function rootDoc(cdp: Cdp): Promise<{ session: string; url: string }> {
  return until("the window's root document", 30_000, async () => (await cdp.documents()).find((d) => d.url === ROOT_URL));
}

/** The first document holding `selector` (with `text`, when given). */
async function docWith(cdp: Cdp, selector: string, text?: string): Promise<{ session: string; url: string } | undefined> {
  const pick = text === undefined ? "els.length > 0" : `els.some((e) => (e.innerText || e.getAttribute('aria-label') || '').includes(${J(text)}))`;
  for (const d of await cdp.documents()) {
    const v = await cdp.evaluate(d.session, `(() => { const els = [...document.querySelectorAll(${J(selector)})]; return ${pick}; })()`).catch(() => false);
    if (v === true) return d;
  }
  return undefined;
}

/** A trusted press on the first element matching `selector` (and `text`) in any document. */
async function press(cdp: Cdp, what: string, selector: string, text?: string, ms = 20_000): Promise<void> {
  const at = await until(what, ms, async () => {
    for (const d of await cdp.documents()) {
      const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { d, c };
    }
    return undefined;
  });
  await cdp.click(at.d.session, at.c.x, at.c.y);
  await sleep(400);
}

async function escape(cdp: Cdp): Promise<void> {
  for (const d of await cdp.documents()) {
    if (d.url !== ROOT_URL && !d.url.startsWith("moss-plugin://")) continue;
    for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, d.session).catch(() => undefined);
  }
  await sleep(300);
}

async function emulate(cdp: Cdp, scheme: "light" | "dark"): Promise<void> {
  if (APPEARANCE !== undefined) writeFileSync(APPEARANCE, scheme);
  for (const d of await cdp.documents()) await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] }, d.session).catch(() => undefined);
}

/** Page script: the measured sizes of what a session draws, in points, for the table beside the reference. */
const SIZES = `(() => {
  const r = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map((n) => Math.round(n * 10) / 10); };
  const out = {};
  for (const [name, sel] of Object.entries({ sidebar: ".cl-sidebar", action: ".cl-sidebar__action", heading: ".cl-sidebar__project-toggle", row: ".cl-sidebar__agent .cl-sidebar__row", footer: ".cl-sidebar__footer", column: ".cl-conv__column", bubble: ".cl-conv-user__bubble", thumb: ".cl-conv-user__thumb", step: ".cl-conv-tools__summary", code: ".cl-conv-code", list: ".cl-conv-md li", actions: ".cl-conv-bot__actions", input: "[data-moss-material=composer]" })) {
    const e = [...document.querySelectorAll(sel)].pop();
    if (e) { const s = getComputedStyle(e); out[name] = [...r(e), s.fontSize, s.lineHeight, s.color, s.backgroundColor]; }
  }
  const p = [...document.querySelectorAll(".cl-conv-md > p")].pop();
  if (p) { const g = document.createRange(); g.selectNodeContents(p); out.prose = [...g.getClientRects()].slice(0, 3).map((b) => [b.left, b.top, b.width, b.height].map(Math.round)); }
  out.units = [...document.querySelectorAll(".cl-conv__unit")].map((e) => [e.dataset.unit, ...r(e)]);
  return JSON.stringify(out);
})()`;

const shots: string[] = [];

/** The window at 1280x800, light then dark: `<nn>-<scene>-<scheme>.png`. `ensure` runs after the scheme is taken and before the
 *  picture (a menu or card that closed is opened again). */
async function shoot(cdp: Cdp, nn: string, scene: string, ensure?: () => Promise<void>, width = 1280, height = 800, scale = 1): Promise<void> {
  if (README) return;
  const root = await rootDoc(cdp);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false }, root.session).catch(() => undefined);
  const made: Buffer[] = [];
  for (const scheme of ["light", "dark"] as const) {
    await emulate(cdp, scheme);
    await layGround(cdp, scheme);
    await until(`the window in the ${scheme} scheme`, 10_000, async () => ((await cdp.evaluate(root.session, `matchMedia('(prefers-color-scheme: dark)').matches === ${scheme === "dark"}`).catch(() => false)) === true ? true : undefined), 150).catch(() => undefined);
    await sleep(900);
    if (ensure !== undefined) await ensure().catch((e: unknown) => say(`${nn}-${scene}: could not set the scene up again in ${scheme} (${why(e)})`));
    await cdp.evaluate(root.session, "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))").catch(() => undefined);
    await sleep(400);
    const shot = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, root.session);
    const png = Buffer.from(shot.data, "base64");
    const file = `${nn}-${scene}-${scheme}.png`;
    writeFileSync(join(OUT, file), png);
    shots.push(file);
    made.push(png);
  }
  if (made.length === 2 && made[0]!.equals(made[1]!)) say(`${nn}-${scene}: the light and dark pictures are the same bytes`);
  say(`pictured ${nn}-${scene} (light, dark)`);
}

/** A README picture: the window at 1280x820, light, `<scene>.png`, and the words of every document of the window beside it in
 *  `<scene>.txt` (read at the same moment). A leak is said (`README LEAK`) and listed in README-LEAKS.txt. */
async function shootReadme(cdp: Cdp, scene: string, ensure?: () => Promise<void>, scheme: "light" | "dark" = "light"): Promise<void> {
  const root = await rootDoc(cdp);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false }, root.session).catch(() => undefined);
  await emulate(cdp, scheme);
  await layGround(cdp, scheme);
  await sleep(900);
  if (ensure !== undefined) await ensure();
  await cdp.evaluate(root.session, "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))").catch(() => undefined);
  await sleep(400);
  const shot = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, root.session);
  const parts: string[] = [];
  let i = 0;
  for (const d of await cdp.documents()) {
    if (/[?&]surface=/.test(d.url)) continue;
    const words = await cdp.evaluate(d.session, WORDS).catch((e: unknown) => `(unreadable: ${why(e)})`);
    parts.push(`--- document ${i++} (${d.url.split(":")[0]})\n${String(words)}`);
  }
  const text = parts.join("\n");
  writeFileSync(join(OUT, `${scene}.png`), Buffer.from(shot.data, "base64"));
  writeFileSync(join(OUT, `${scene}.txt`), text);
  shots.push(`${scene}.png`);
  // What the picture can show (the words, placeholders, field values, alt text) must hold no leak; a hover's title or a
  // screen reader's label cannot be seen in a picture: a match there is listed (README-HOVER.txt), not failed.
  const hoverLine = (l: string) => l.startsWith("title: ") || l.startsWith("aria-label: ");
  for (const [kind, lines, file] of [["LEAK", text.split("\n").filter((l) => !hoverLine(l)), "README-LEAKS.txt"], ["HOVER", text.split("\n").filter(hoverLine), "README-HOVER.txt"]] as const) {
    const found = lines.flatMap((l) => [...l.matchAll(new RegExp(README_LEAK.source, "g"))].map((m) => `"${m[0]}" in "${l.slice(0, 160)}"`));
    if (found.length === 0) continue;
    const line = `README ${kind} in ${scene}: ${found.slice(0, 20).join("; ")}`;
    say(line);
    writeFileSync(join(OUT, file), `${line}\n`, { flag: "a" });
  }
  say(`pictured ${scene} (${scheme}, 1280x820)`);
}

/** A surface the window's process draws in a window of its own (the pill): its page at its own size, on an opaque
 *  ground of the scheme's (the window itself is see-through, which a JPEG would flatten to black). */
async function shootSurface(cdp: Cdp, nn: string, scene: string, surface: "pill" | "own card", card = ""): Promise<boolean> {
  const find = async () => (await cdp.documents()).find((d) => surface === "own card" ? d.url.startsWith(`moss-sealed://card/${encodeURIComponent(card)}/own`) : new RegExp(`[?&]surface=${surface}(&|$)`).test(d.url));
  const page = await until(`the ${surface}'s page`, 15_000, find).catch(() => undefined);
  if (page === undefined) {
    say(`SKIPPED ${nn}-${scene}: no ${surface} surface page in MOSS Code's process (documents: ${(await cdp.documents()).map((d) => d.url.slice(0, 50)).join(" | ")})`);
    missed.push(`${nn}-${scene}: no ${surface} page in MOSS Code's process`);
    return false;
  }
  const ground = { light: { r: 0xe8, g: 0xe8, b: 0xe8, a: 1 }, dark: { r: 0x30, g: 0x30, b: 0x30, a: 1 } } as const;
  try {
    for (const scheme of ["light", "dark"] as const) {
      await emulate(cdp, scheme);
      await cdp.send("Emulation.setDefaultBackgroundColorOverride", { color: ground[scheme] }, page.session).catch(() => undefined);
      await cdp.evaluate(page.session, `(() => { document.documentElement.style.background = ${JSON.stringify(scheme === "dark" ? "#303030" : "#e8e8e8")}; return true; })()`).catch(() => undefined);
      // (Under this run the pill's window is never shown, and a hidden window's page keeps the size it opened with: it is given the size the pill asks for.)
      const asks = surface === "pill" ? await docWith(cdp, ".clp-surface") : undefined;
      const [width, height] = asks === undefined ? [0, 0] : (await cdp.evaluate(asks.session, "(() => { const e = document.querySelector('.clp-surface'); return [parseInt(e.style.width), parseInt(e.style.height)]; })()").catch(() => [0, 0])) as [number, number];
      if (surface === "pill") {
        // The app gives the pill's window that very size (its last line about it): a window left smaller would cut the pill off. A page that is
        // hidden has its timers once a minute, and what the pill says to its window goes by one: that long is waited here.
        const given = () => [...readFileSync(join(logsFolder, "app.log"), "utf8").matchAll(/surface: pill bounds (\d+x\d+)/g)].at(-1)?.[1];
        if (width === 0) throw new Error("the pill's own part wasn't found");
        await until(`the pill's window as large as the pill (${width}x${height}; given ${given() ?? "nothing"})`, 90_000, () => (given() === `${width}x${height}` ? true : undefined)).catch((e: unknown) => { say(`the app's last lines about its surfaces: ${readFileSync(join(logsFolder, "app.log"), "utf8").split("\n").filter((l) => /surface: /.test(l)).slice(-12).join(" ~ ")}`); throw e; });
        await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false }, page.session);
      }
      await sleep(1_200);
      const size = await cdp.evaluate(page.session, "[innerWidth, innerHeight]").catch(() => undefined);
      const shot = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, page.session);
      const file = `${nn}-${scene}-${scheme}.png`;
      writeFileSync(join(OUT, file), Buffer.from(shot.data, "base64"));
      shots.push(file);
      say(`pictured ${file} (the ${surface}'s page, ${J(size)}, drawn by MOSS Code's own process)`);
    }
  } finally {
    await cdp.send("Emulation.setDefaultBackgroundColorOverride", {}, page.session).catch(() => undefined);
    await cdp.evaluate(page.session, "(() => { document.documentElement.style.background = ''; return true; })()").catch(() => undefined);
    await cdp.send("Emulation.clearDeviceMetricsOverride", {}, page.session).catch(() => undefined);
  }
  return true;
}

/** What the window showed when a scene failed: a picture of it and every document's address, buttons and words, in the log. */
async function dumpState(cdp: Cdp, nn: string, scene: string): Promise<void> {
  try {
    const root = await rootDoc(cdp);
    const shot = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, root.session);
    const file = `zz-failed-${nn}-${scene}.png`;
    writeFileSync(join(OUT, file), Buffer.from(shot.data, "base64"));
    say(`kept ${file}`);
  } catch (e) { say(`no failure picture (${why(e)})`); }
  for (const d of await cdp.documents().catch(() => [])) {
    const seen = await cdp.evaluate(d.session, "JSON.stringify({ buttons: [...document.querySelectorAll('button, [role=tab], [role=menuitem], [role=menuitemradio]')].slice(0, 40).map((b) => (b.getAttribute('aria-label') || (b.innerText || '').trim()).slice(0, 30)), text: (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').slice(0, 300) })").catch(() => "gone");
    say(`  doc ${d.url.slice(0, 90)} ${String(seen).slice(0, 900)}`);
  }
}

const started = Date.now();
/** Where the app writes its log in this run. */
let logsFolder = "";
/** The scenes that were not taken, with why: the run fails and names them (a scene that skips itself proves nothing). */
const missed: string[] = [];
/** The window made ready for the next scene (`cleanWindow`), once there are sessions to stand in. */
let ready: (() => Promise<void>) | undefined;
/** The sessions the scene under way started, and those a failed scene left behind (still at work, or waiting on a card). */
let begun: string[] = [];
const left: string[] = [];
async function scene(cdp: Cdp, nn: string, name: string, budgetMs: number, fn: () => Promise<void>): Promise<boolean> {
  if (Date.now() - started > BUDGET_MS) { say(`SKIPPED ${nn} ${name}: the run's budget is spent`); missed.push(`${nn} ${name}`); return false; }
  await ready?.().catch((e: unknown) => say(`before ${nn} ${name}: the window was not made ready (${why(e)})`));
  begun = [];
  const t0 = Date.now();
  const state = { over: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([inScene.run(state, fn), new Promise<never>((_, bad) => { timer = setTimeout(() => bad(new Error(`not done within ${Math.round(budgetMs / 1000)} s`)), budgetMs); })]);
    say(`scene ${nn} ${name}: done in ${Math.round((Date.now() - t0) / 1000)} s`);
    return true;
  } catch (e) {
    state.over = true;
    say(`SKIPPED ${nn} ${name}: ${why(e)}`);
    missed.push(`${nn} ${name}: ${why(e)}`);
    left.push(...begun);
    await dumpState(cdp, nn, slug(name));
    return false;
  } finally { state.over = true; if (timer !== undefined) clearTimeout(timer); }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The engine's side: sessions, turns and cards.

type Ev = { type?: string };
interface CardRow { id: string; hash: string; kind?: string; session?: string; pluginId?: string; options: { id: string; kind: string; remember?: string }[] }

async function turnsDone(rpc: MossClient, id: string): Promise<number> {
  const h = await rpc.request<{ events: Ev[] }>("session.history", { id, limit: 500 }).catch(() => ({ events: [] as Ev[] }));
  return h.events.filter((e) => e.type === "turn_completed").length;
}

/** A card answered as a person does it: the button of that answer pressed where the card is drawn (a sealed frame in the window),
 *  found by the option it stands for, whatever its words. An answer from this run's own connection isn't taken, and rightly: it draws no card.
 *  Whether the card is gone from the engine's list after. */
async function answerCard(rpc: MossClient, cdp: Cdp, card: CardRow, kind: "approve" | "deny" = "approve"): Promise<boolean> {
  const gone = async () => !(await rpc.request<{ cards: CardRow[] }>("card.list").catch(() => ({ cards: [] as CardRow[] }))).cards.some((c) => c.id === card.id);
  // The yes for this once, never one that is remembered.
  const option = card.options.find((o) => o.kind === kind && o.remember !== "always");
  if (option === undefined) { say(`card ${card.id} (${card.kind}): it has no ${kind}`); return false; }
  const prefix = `moss-sealed://card/${encodeURIComponent(card.id)}/`;
  // A card that was only just drawn there takes no press yet and says "press again": it is pressed again, as a person does.
  let places = 0;
  for (let tries = 0; tries < 3; tries++) {
    if (tries > 0) await sleep(2_000);
    const frames = (await cdp.documents()).filter((x) => x.url.startsWith(prefix));
    places = frames.length;
    for (const d of frames) {
      const at = await cdp.centerOf(d.session, `button[data-option=${J(option.id)}]`).catch(() => undefined);
      if (at === undefined) continue;
      await cdp.click(d.session, at.x, at.y).catch((e: unknown) => say(`card ${card.id}: the press failed (${why(e)})`));
      const ok = await until(`card ${card.id} answered`, 4_000, async () => ((await gone()) ? true : undefined), 400).catch(() => false);
      if (ok) { say(`card ${card.id} (${card.kind}): ${option.id} pressed where it is drawn`); return true; }
    }
    if (places === 0) break;
  }
  say(`card ${card.id} (${card.kind}): not answered; it is drawn in ${places} place(s)`);
  return false;
}

/** While sessions work for a picture that isn't of a card: every card a turn raises is answered (Approve), as a person does it. The fake model gives
 *  the safety reviewer no verdict, so at "Ask if risky" each command that isn't plainly harmless asks here. */
function cardSweeper(rpc: MossClient, cdp: Cdp): { stop: () => void; answered: () => string[] } {
  const done = new Set<string>();
  const kinds: string[] = [];
  let busy = false, stopped = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void (async () => {
      const listed = await rpc.request<{ cards: CardRow[] }>("card.list").catch(() => ({ cards: [] as CardRow[] }));
      for (const card of listed.cards) {
        if (stopped) return;
        if (done.has(card.id)) continue;
        const ok = await answerCard(rpc, cdp, card).catch((e: unknown) => { say(`a card (${card.kind}) was not answered: ${why(e)}`); return false; });
        if (ok) { done.add(card.id); kinds.push(card.kind ?? "?"); }
      }
    })().finally(() => { busy = false; });
  }, 700);
  return { stop: () => { stopped = true; clearInterval(timer); }, answered: () => kinds };
}

/** What lies over the window: Settings, the search, a menu. */
const OVER = ".cl-settings, .cl-search, [role=menu]";

/** The window as every scene finds it, whatever the one before it left: nothing it started still at work, no card waiting, nothing lying over the window, the panel closed, its usual size and
 *  look, and `home`'s session in front once there is one. */
async function cleanWindow(rpc: MossClient, cdp: Cdp, home: (() => Promise<void>) | undefined): Promise<void> {
  if (FRONT !== undefined) writeFileSync(FRONT, "front");
  if (APPEARANCE !== undefined) writeFileSync(APPEARANCE, "system");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, (await rootDoc(cdp)).session).catch(() => undefined);
  const look = (await rpc.request<{ appearance?: string }>("ui.settings", {}).catch(() => ({ appearance: undefined }))).appearance;
  if (look !== undefined && look !== "system") await rpc.request("ui.set", { patch: { appearance: "system" } }).catch((e: unknown) => say(`between scenes: the look was not put back (${why(e)})`));
  for (const id of left.splice(0)) {
    say(`between scenes: ${id}, from a scene that failed, is stopped`);
    await rpc.request("session.interrupt", { id }).catch((e: unknown) => say(`between scenes: ${id} was not stopped (${why(e)})`));
  }
  const waiting = async () => (await rpc.request<{ cards: CardRow[] }>("card.list")).cards;
  for (let tries = 0; tries < 5; tries++) {
    const cards = await waiting();
    if (cards.length === 0) break;
    if (tries > 0) await sleep(1_500);
    for (const card of cards) await answerCard(rpc, cdp, card, "deny");
  }
  const still = await waiting();
  if (still.length > 0) say(`between scenes: ${still.length} card(s) still wait: ${still.map((c) => `${c.id} (${c.kind})`).join(", ")}`);
  for (let i = 0; i < 4 && (await docWith(cdp, OVER)) !== undefined; i++) await escape(cdp);
  if ((await docWith(cdp, ".cl-settings")) !== undefined) await press(cdp, "Settings' close button", ".cl-settings__close", undefined, 5_000);
  await home?.();
  // Going to a session's row scrolled the sidebar to it: its beginning again, as it is when a person comes.
  const sidebar = await docWith(cdp, ".cl-sidebar");
  if (sidebar !== undefined) await cdp.evaluate(sidebar.session, "(() => { for (const e of document.querySelectorAll('.cl-sidebar, .cl-sidebar *')) if (e.scrollTop > 0) e.scrollTop = 0; return true; })()").catch(() => undefined);
  const open = "button.cl-panel-toggle[aria-label=Panel][aria-pressed=true]";
  if ((await docWith(cdp, open)) !== undefined) await press(cdp, "the panel toggle", open, undefined, 5_000);
}

function git(dir: string, args: string[], env: Record<string, string>): void {
  const r = spawnSync("git", ["-c", "user.name=MOSS Pictures", "-c", "user.email=pictures@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, env: { ...process.env, ...env }, encoding: "utf8" });
  if (r.status !== 0) say(`git ${args[0]} in ${dir}: ${(r.stderr ?? "").trim().slice(0, 200)}`);
}

/** A project folder in the run's user home, a git repository with one commit (the Changes panel reads the tree against HEAD). */
function project(userHome: string, name: string, files: Record<string, string>): string {
  const dir = join(userHome, "work", name);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  const env = { HOME: userHome, GIT_CONFIG_NOSYSTEM: "1" };
  git(dir, ["init", "-q", "-b", "main"], env);
  git(dir, ["add", "-A"], env);
  git(dir, ["commit", "-q", "-m", `Start ${name}`], env);
  return realpathSync(dir);
}

// ---------------------------------------------------------------------------------------------------------------------------------

export async function run(ctx: Ctx): Promise<void> {
  const { cdp, rpc } = ctx;
  logsFolder = ctx.logs;
  mkdirSync(OUT, { recursive: true });
  if (FRONT !== undefined) writeFileSync(FRONT, "front");
  if (APPEARANCE === undefined || FRONT === undefined) say("PROBE_APP_ENV names no appearance or front seam: dark/light follow the emulated media only, and the window may not count as in front");
  const userHome = join(ctx.root, "user");
  say(`out ${OUT}; the user's home ${userHome}`);

  // The projects first (the relay's scripts name their files).
  const web = project(userHome, "web-app", {
    "package.json": `${J({ name: "web-app", private: true, type: "module", scripts: { test: "node test/redirect.test.mjs" } }, null, 2)}\n`,
    "src/auth/session.ts": SESSION_TS,
    "src/auth/http.ts": "export type Response = { headers: Map<string, string>; status: number };\nexport function redirect(res: Response, to: string): void {\n  res.status = 302;\n  res.headers.set(\"location\", to);\n}\n",
    "src/auth/store.ts": "export interface Session { returnTo?: string; clear(): void }\n",
    "test/redirect.test.mjs": REDIRECT_TEST,
    "README.md": "# web-app\n\nThe customer-facing web app.\n",
  });
  const api = project(userHome, "api-server", { "src/limiter.ts": LIMITER, "package.json": `${J({ name: "api-server", private: true }, null, 2)}\n`, "README.md": "# api-server\n" });
  const mobile = project(userHome, "mobile-app", {
    "src/screens/Settings.tsx": "import { LegacyNavBar } from \"../nav/LegacyNavBar\";\nexport const Settings = () => <LegacyNavBar title=\"Settings\" />;\n",
    "src/screens/Profile.tsx": "import { LegacyNavBar } from \"../nav/LegacyNavBar\";\nexport const Profile = () => <LegacyNavBar title=\"Profile\" />;\n",
    "src/screens/OrderHistory.tsx": "import { LegacyNavBar } from \"../nav/LegacyNavBar\";\nexport const OrderHistory = () => <LegacyNavBar title=\"Orders\" />;\n",
    "src/screens/Home.tsx": "import { NavHeader } from \"../nav/NavHeader\";\nexport const Home = () => <NavHeader title=\"Home\" />;\n",
    "src/nav/LegacyNavBar.tsx": "export const LegacyNavBar = ({ title }: { title: string }) => <header>{title}</header>;\n",
    "src/nav/NavHeader.tsx": "export const NavHeader = ({ title }: { title: string }) => <header>{title}</header>;\n",
  });
  project(userHome, "docs-site", { "docs/index.md": "# Docs\n", "CHANGELOG.md": "# Changelog\n\n## 2.3.0\n\n- Dark mode for the docs site.\n" });
  project(userHome, "cli-tool", { "packages/new-package/package.json": `${J({ name: "new-package", private: true }, null, 2)}\n`, "packages/new-package/src/index.ts": "export const hello = () => \"hello\";\n" });
  // The approval card's file (the fake's ACCEPTANCE-EDIT edits it, in a folder of the home that asks before a change).
  mkdirSync(join(userHome, ".acceptance"), { recursive: true });
  writeFileSync(join(userHome, ".acceptance", "story_of_egypt.md"), "# Notes\n\nThe river rose each year.\nThe farmers waited.\nThen the fields were green.\n");
  const table = scripts({ web, api, mobile });
  const sizes: Script = {
    phrase: "Which bundles grew the most in the last release?",
    title: "Compare bundle sizes",
    reply: [
      "The editor accounts for 42 of the 50 KB increase. I’d start with its syntax highlighter.",
      "",
      "```openui-lang",
      'root = Card([title, totals, files, actions])',
      'title = CardHeader("Bundle sizes", "Production build · compressed")',
      'totals = Stack([Stat("Previous", "280 KB"), Stat("Current", "330 KB"), Stat("Change", "+18%")], "row")',
      'files = Table(["Bundle", "Previous", "Current", "Change"], [["Editor", "120 KB", "162 KB", "+42 KB"], ["Dashboard", "96 KB", "106 KB", "+10 KB"], ["Shared", "64 KB", "62 KB", "−2 KB"]])',
      'actions = Buttons([Button("Inspect editor imports", null, "primary"), Button("Show all bundles")])',
      "```",
    ].join("\n"),
  };
  const budget: Script = {
    phrase: "Help me set a bundle size budget for the editor.",
    title: "Editor build budget",
    reply: [
      "The editor is at 162 KB. A 150 KB limit would flag the current build.",
      "",
      "```openui-lang",
      '$limit = 150',
      '$mode = "warn"',
      '$format = "gzip"',
      'root = Card([form])',
      'form = Form("Bundle budget", [limit, format, mode], Buttons([Button("Draft the check", null, "primary"), Button("Show an example")]))',
      'limit = FormControl("Size limit (KB)", Slider("limit", 100, 200, 5, $limit))',
      'format = FormControl("Compression", Select("format", [Option("gzip", "Gzip"), Option("brotli", "Brotli")], "Format", $format))',
      'mode = FormControl("When over budget", RadioGroup("mode", [Option("warn", "Warn only"), Option("fail", "Fail the build")], $mode))',
      "```",
    ].join("\n"),
  };
  if (README) {
    for (const tone of ["light", "dark"]) {
      writeFileSync(join(web, tone + ".png"), readFileSync(join(import.meta.dir, "../build/Icon.icon/Assets/icon-" + tone + ".png")));
    }
    table.push(...codeReplies.map(({ key, phrase, title, program }) => ({
      phrase, title, reply: replyFence(program) + (key === "gallery" ? "\n\n![Light](home/Studio/work/web-app/light.png) ![Dark](home/Studio/work/web-app/dark.png)" : ""),
    })));
  }
  table.push(sizes, budget, ...replyExamples.map(({ phrase, title, program }) => ({ phrase, title, reply: replyFence(program) })));

  // The relay takes the fake's own port (the engine's settings already name it): a fake of this run's own answers behind it.
  const upstream = startFakeAnthropic({ key: ctx.dummyKey, writePath: join(userHome, ".acceptance", "w.txt"), writeContent: "x\n", slowHoldMs: 15 * 60_000 });
  const port = Number(new URL(ctx.fake.url).port);
  ctx.fake.close();
  await sleep(300);
  let relay: ReturnType<typeof startRelay> | undefined;
  for (let i = 0; i < 10 && relay === undefined; i++) {
    try { relay = startRelay(port, upstream.url, table); } catch (e) { say(`the relay could not take port ${port} yet (${why(e)})`); await sleep(500); }
  }
  if (relay === undefined) {
    // The port stayed taken: the relay on a port of its own, and the engine's settings pointed at it (read at each call).
    relay = startRelay(0, upstream.url, table);
    const settings = join(ctx.home, "settings.json");
    const s = JSON.parse(readFileSync(settings, "utf8")) as { providers?: Record<string, { baseUrl?: string }> };
    s.providers = { ...(s.providers ?? {}), anthropic: { baseUrl: relay.url } };
    writeFileSync(settings, `${J(s)}\n`, { mode: 0o600 });
    say(`the relay is on ${relay.url}; the engine's settings point at it`);
  } else {
    say(`the relay holds the fake's port ${port}; the fake behind it is ${upstream.url}`);
  }

  const docs = await cdp.documents().catch(() => []);
  say(`documents at the start: ${docs.map((d) => d.url.slice(0, 70)).join(" | ")}`);
  const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name;
  if (computer === undefined) throw new Error("computer.list lists no environment");
  if (README && computer !== "Studio") {
    say(`README LEAK: this environment is named "${computer}", not "Studio": no README pictures`);
    writeFileSync(join(OUT, "README-LEAKS.txt"), `the environment is not named Studio\n`, { flag: "a" });
    return;
  }
  const rootOf = (dir: string) => `home/${computer}/work/${dir.split("/").pop()}`;

  // 1. A fresh home, first open: the setup guide as the app shows it, then the empty start page.
  let signedIn = false;
  await scene(cdp, "01", "first open", 6 * 60_000, async () => {
    await until("the window's shell", 120_000, () => docWith(cdp, ".cl-window, .cl-sidebar, [data-moss-welcome-step]"));
    const guide = await until("the setup guide", 60_000, () => docWith(cdp, "[data-moss-welcome-step]")).catch(() => undefined);
    if (guide === undefined) { await shoot(cdp, "01", "first-open"); throw new Error("no setup guide showed on the fresh home"); }
    if (README && await docWith(cdp, "[data-moss-welcome=begin]")) {
      await press(cdp, "Skip for now", "[data-moss-welcome=skip]");
      return;
    }
    // The guide opens on its first page: who is there, and "I'm new". The providers are the page after it.
    if ((await docWith(cdp, "[data-moss-welcome=begin]")) !== undefined) {
      await sleep(1_500);
      await shoot(cdp, "01", "first-open-welcome");
      await press(cdp, "I'm new", "[data-moss-welcome=begin]");
    }
    await until("the guide's provider list", 60_000, () => docWith(cdp, "[data-moss-provider]")).catch(() => say("01: the guide listed no provider within 60 s"));
    await sleep(1_500);
    await shoot(cdp, "01", "first-open-guide");
    const plugin = "moss/model-anthropic";
    const field = `[data-moss-key="${plugin}#0"]`;
    for (let i = 0; i < 3 && (await docWith(cdp, field)) === undefined; i++) {
      await press(cdp, "Anthropic's row in the guide", `[data-moss-open="${plugin}"]`, undefined, 30_000).catch((e: unknown) => say(`01: ${why(e)}`));
      await sleep(800);
    }
    const terms = `[data-moss-terms="${plugin}"]`;
    if ((await docWith(cdp, terms)) !== undefined) await press(cdp, "Anthropic's terms", terms);
    const f = await until("the key field", 20_000, () => docWith(cdp, field));
    await press(cdp, "the key field", field);
    await cdp.evaluate(f.session, `(() => { const e = document.querySelector(${J(field)}); e.focus(); e.select?.(); return true; })()`);
    await cdp.send("Input.insertText", { text: ctx.dummyKey }, f.session);
    await sleep(300);
    await press(cdp, "Save", `[data-moss-save="${plugin}#0"]`);
    await until("Anthropic signed in, in the guide", 30_000, () => docWith(cdp, `[data-moss-auth="${plugin}#0"] .moss-page__ok`));
    signedIn = true;
    await shoot(cdp, "01", "first-open-guide-key-added");
    await press(cdp, "Next", "[data-moss-welcome=next]");
    await until("the guide's model step", 20_000, () => docWith(cdp, "[data-moss-welcome-step=model]"));
    await sleep(800);
    await shoot(cdp, "01", "first-open-guide-model");
    await press(cdp, "Next", "[data-moss-welcome=next]");
    await until("the guide's shard step", 20_000, () => docWith(cdp, "[data-moss-welcome-step=shard]"));
    await until("the shard's Use this", 20_000, () => docWith(cdp, "[data-moss-welcome=start]"));
    await sleep(800);
    await shoot(cdp, "01", "first-open-guide-shard");
    await press(cdp, "Use this", "[data-moss-welcome=start]");
    await until("the guide closed", 30_000, async () => ((await docWith(cdp, "[data-moss-welcome-step]")) === undefined ? true : undefined));
  });
  if (!signedIn) {
    // The guide didn't take the key: the provider signed in over the engine's own door, as the preview does.
    try {
      const plugin = "moss/model-anthropic";
      const auth = await until("plugin.auth.list served", 90_000, async () => await rpc.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: plugin }).catch(() => undefined), 500);
      const entry = auth.auth.find((a) => a.method === "api-key");
      if (entry === undefined) throw new Error("no api-key sign-in for Anthropic");
      const r = await rpc.request<{ state: string }>("plugin.auth.signIn", { id: plugin, index: entry.index, key: ctx.dummyKey });
      say(`signed in over the engine's door: ${r.state}`);
      await escape(cdp);
      for (const sel of ["[data-moss-welcome=skip]"]) if ((await docWith(cdp, sel)) !== undefined) await press(cdp, "Skip for now", sel).catch(() => undefined);
    } catch (e) { say(`the sign-in over the engine's door failed: ${why(e)}`); }
  }
  await scene(cdp, "01", "empty start page", 2 * 60_000, async () => {
    await until("the start page (the canvas)", 60_000, () => docWith(cdp, "section.cv"));
    await sleep(1_500);
    await shoot(cdp, "01", "start-page-empty");
  });

  // 2. A lived-in home: sessions with titles and a turn each, made through the engine's own doors as the app makes them.
  const sweeper = cardSweeper(rpc, cdp);
  const made: { id: string; what: string }[] = [];
  const start = async (dir: string, phrase: string): Promise<string> => {
    const id = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: rootOf(dir), model: MODEL, prompt: phrase }, 60_000)).session;
    begun.push(id);
    return id;
  };
  const turnEnded = (id: string, n: number) => until(`turn ${n} of ${id}`, 150_000, async () => ((await turnsDone(rpc, id)) >= n ? true : undefined), 700);
  const send = (id: string, text: string) => rpc.request("session.send", { id, message: { text, clientMessageId: randomUUID() } }, 30_000);
  let webSession: string | undefined;
  await scene(cdp, "02", "seeding the sessions", 12 * 60_000, async () => {
    const seed = async (dir: string, phrases: string[], what: string): Promise<string> => {
      const id = await start(dir, phrases[0]!);
      made.push({ id, what });
      if (dir === web) webSession = id;
      await turnEnded(id, 1);
      for (let i = 1; i < phrases.length; i++) { await send(id, phrases[i]!); await turnEnded(id, i + 1); }
      const title = await until(`${what}'s title`, 60_000, async () => (await rpc.request<{ session: { title?: string } }>("session.get", { id })).session.title).catch(() => "(none)");
      say(`seeded ${what}: ${id}, titled "${title}"`);
      return id;
    };
    // The README's canvas holds four sessions (a fifth would be cut off at the window's foot).
    if (!README) await seed(join(userHome, "work", "docs-site"), [table[3]!.phrase], "a plain answer (docs-site)");
    await seed(api, [table[2]!.phrase], "a Read (api-server)");
    const navSession = await seed(mobile, [table[4]!.phrase], "a Bash (mobile-app)");
    if (README) {
      // One session messages the one just made (the canvas draws a line between them, the two side by side in its column).
      const study = table.find((t) => t.phrase === STUDY_PHRASE);
      if (study === undefined) throw new Error("no study script");
      study.directive = `ACCEPTANCE-CALLS ${J([{ tool: "SendMessage", input: { to: navSession, message: "I am checking the docs site too: the navigation notes will be in docs-site/NOTES.md." } }])}`;
      const id = await start(join(userHome, "work", "docs-site"), STUDY_PHRASE);
      made.push({ id, what: "a session that messages another (docs-site)" });
      await turnEnded(id, 1);
      await turnEnded(navSession, 2).catch(() => say("02: the navigation session did not answer the message"));
    }
    webSession = await seed(web, [table[0]!.phrase, table[1]!.phrase], "Read, Bash, then Edit and Bash (web-app)");
    if (README) {
      // A second question to the api-server session, its turn held open: that block is working (it kept its title from the first).
      const apiId = made.find((m) => m.what.includes("api-server"))?.id;
      if (apiId !== undefined) { await send(apiId, HELD_PHRASE); await sleep(5_000); }
    }
    say(`the relay saw ${relay!.seen()} model requests; the cards answered while seeding: ${sweeper.answered().join(", ") || "none"}`);
    const after = readFileSync(join(web, "src", "auth", "session.ts"), "utf8");
    say(`the web-app Edit ${after.includes("session.clear();\n  redirect(res, \"/login\")") ? "applied" : "did NOT apply"} on disk`);
  });
  sweeper.stop();
  if (!README) ready = () => cleanWindow(rpc, cdp, undefined);

  await scene(cdp, "02", "start page with sessions", 3 * 60_000, async () => {
    await press(cdp, "the start tab", "button.cl-tab--start", undefined, 30_000).catch((e: unknown) => say(`02: ${why(e)}`));
    await until("the canvas", 60_000, () => docWith(cdp, "section.cv"));
    await sleep(2_500);
    if (README) {
      const blocks = await cdp.evaluate((await docWith(cdp, "section.cv"))!.session, "document.querySelector('section.cv').innerText").catch(() => "");
      if (String(blocks).includes("Untitled session")) say("02: a session block is still untitled");
      await shootReadme(cdp, "readme-canvas");
    }
    await shoot(cdp, "02", "start-page-sessions");
  });

  const openSession = async (id: string) => {
    await rpc.request("session.attach", { id }).catch(() => undefined);
    await toCodingSession(cdp, id, (what, selector, text, ms) => press(cdp, what, selector, text, ms));
    await sleep(2_000);
  };
  await scene(cdp, "02", "a coding session with tool calls", 3 * 60_000, async () => {
    const target = webSession ?? made[made.length - 1]?.id;
    if (target === undefined) throw new Error("no session was made");
    await openSession(target);
    await until("the session's answer on screen", 30_000, async () => docWith(cdp, ".cl-conv__unit", "redirect test passes")).catch(() => say("02: the last answer's words weren't found on screen"));
    await sleep(1_000);
    if (README) {
      // The tool rows stay closed; the conversation at its end, the model menu open with its checked row in the middle.
      const PILL = ".cl-composer button[aria-label^=\"Model:\"]";
      const CHECKED = "[role=menu] [role=menuitemradio][aria-checked=true]";
      const toEnd = async () => {
        const conv = await docWith(cdp, ".cl-conv");
        if (conv === undefined) return;
        // The last unit to the bottom of whatever scrolls it (every scrolling ancestor, the document too).
        const seen = await cdp.evaluate(conv.session, `(() => {
          const c = document.querySelector('.cl-conv');
          c.scrollTop = c.scrollHeight;
          const last = [...document.querySelectorAll('.cl-conv__unit')].pop();
          if (last) last.scrollIntoView({ block: 'end' });
          const r = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom)]; };
          return JSON.stringify({ conv: r(c), scroll: [c.scrollTop, c.scrollHeight, c.clientHeight], last: last ? r(last) : null, units: document.querySelectorAll('.cl-conv__unit').length, inner: innerHeight });
        })()`).catch((e: unknown) => why(e));
        say(`readme-model-menu: the conversation ${String(seen)}`);
      };
      const openMenu = async () => {
        await toEnd();
        if ((await docWith(cdp, CHECKED)) === undefined) await press(cdp, "the model button", PILL);
        const m = await until("the model menu's checked row", 15_000, () => docWith(cdp, CHECKED));
        // The menu's own list scrolled (never scrollIntoView, which scrolls the conversation behind it too).
        await cdp.evaluate(m.session, `(() => {
          const row = document.querySelector(${J(CHECKED)});
          let box = row.parentElement;
          while (box && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
          if (box) box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - (box.clientHeight - row.offsetHeight) / 2;
          return true;
        })()`);
        await sleep(300);
        await toEnd();
        await sleep(600);
        const menu = await cdp.evaluate(m.session, `JSON.stringify([...document.querySelectorAll('[role=menu]')].map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; }))`).catch((e: unknown) => why(e));
        say(`readme-model-menu: the menu's boxes ${String(menu)} in ${m.url.slice(0, 40)}`);
      };
      await shootReadme(cdp, "readme-model-menu", openMenu);
      await escape(cdp);
      return;
    }
    await shoot(cdp, "02", "session-tools");
    // The tool rows opened as a person opens them (a press on the row), the latest first: the Edit's diff, then the Read.
    let opened = 0;
    for (const kind of ["write", "bash", "read", "mixed"]) {
      const done = await press(cdp, `the "${kind}" row`, `.cl-conv-tools[data-tool=${kind}] .cl-conv-tools__summary[aria-expanded=false]`, undefined, 3_000).then(() => true, () => false);
      if (done) { opened++; await sleep(700); }
    }
    say(`02: tool rows opened: ${opened}`);
    if (opened > 0) {
      await shoot(cdp, "02", "session-tools-open");
      const conv = await docWith(cdp, ".cl-conv__unit");
      if (conv !== undefined) {
        await cdp.evaluate(conv.session, "(() => { const u = [...document.querySelectorAll('.cl-conv__unit')]; const t = u.find((e) => e.querySelector('[data-tool=edit], [data-tool=write]')); t?.scrollIntoView({ block: 'start' }); return true; })()").catch(() => undefined);
        await sleep(800);
        await shoot(cdp, "02", "session-tools-edit");
      }
    }
  });

  if (README) {
    await escape(cdp);
    const id = await start(web, sizes.phrase);
    await turnEnded(id, 1);
    await openSession(id);
    const answer = await until("the visual reply in the coding transcript", 30_000, () => docWith(cdp, ".cl-conv-ui__table", "Editor"));
    for (const scheme of ["light", "dark"] as const) {
      await shootReadme(cdp, "readme-openui-transcript-" + scheme, async () => {
        await cdp.evaluate(answer.session, "document.querySelector('.cl-conv-ui__card').scrollIntoView({block:'nearest'})");
        await sleep(350);
      }, scheme);
    }
    const form = await start(web, budget.phrase);
    await turnEnded(form, 1);
    await openSession(form);
    const options = await until("the budget choices", 30_000, () => docWith(cdp, ".cl-conv-ui__form", "Warn only"));
    await shootReadme(cdp, "readme-openui-choices-light");
    await press(cdp, "Fail the build", '.cl-conv-ui input[value="fail"]');
    await until("the selected budget option", 8_000, () => docWith(cdp, '.cl-conv-ui input[value="fail"]:checked'));
    for (const scheme of ["light", "dark"] as const) {
      await shootReadme(cdp, "readme-openui-selected-" + scheme, async () => {
        await cdp.evaluate(options.session, "document.querySelector('.cl-conv-ui__form').scrollIntoView({block:'nearest'})");
      }, scheme);
    }
    for (const example of [...replyExamples, ...codeReplies]) {
      const session = await start(web, example.phrase);
      await turnEnded(session, 1);
      await openSession(session);
      const region = await until(example.title, 30_000, () => docWith(cdp, ".cl-conv-ui__card", codeReplies.some(r => r.key === example.key) ? example.title : undefined));
      if (example.key === "weather") {
        await until("both reported scores", 10_000, () => cdp.evaluate(region.session,
          "Array.from(document.querySelectorAll('.cl-conv-ui__stat-value'), el => el.textContent).slice(-2).join('-') === '2-1' || undefined"));
      }
      if (example.key === "gallery") {
        // If this host has no reply preview, exercise the same file picker the
        // person uses. No file contents or paths go into the reply programme.
        for (const tone of ["light", "dark"]) {
          const selector = 'input[data-picture="' + tone + '.png"]';
          if (!(await cdp.evaluate(region.session, "!!document.querySelector(" + J(selector) + ")"))) continue;
          say("App artwork: selecting local " + tone + " image");
          const { root } = await cdp.send<{ root: { nodeId: number } }>("DOM.getDocument", {}, region.session);
          const { nodeId } = await cdp.send<{ nodeId: number }>("DOM.querySelector", { nodeId: root.nodeId, selector }, region.session);
          await cdp.send("DOM.setFileInputFiles", { nodeId, files: [join(web, tone + ".png")] }, region.session);
        }
        await until("both gallery images decoded", 10_000, () => cdp.evaluate(region.session,
          "Array.from(document.querySelectorAll('.cl-code-picture img')).filter(el => el.naturalWidth > 0).length === 2 || undefined"));
      }
      for (const scheme of ["light", "dark"] as const) {
        await shootReadme(cdp, "readme-openui-" + example.key + "-" + scheme, async () => {
          await cdp.evaluate(region.session, "document.querySelector('.cl-conv-ui__card').scrollIntoView({block:'nearest'})");
        }, scheme);
      }
    }
    say(`README pictures (${shots.length}): ${shots.join(" ")}`);
    relay.stop();
    upstream.close();
    return;
  }
  // From here on every scene begins in the web-app's session.
  const home = webSession ?? made[made.length - 1]?.id;
  ready = () => cleanWindow(rpc, cdp, home === undefined ? undefined : () => openSession(home));
  await scene(cdp, "02", "the side panels", 5 * 60_000, async () => {
    const holder = await until("the panel toggles", 20_000, () => docWith(cdp, "button.cl-panel-toggle"));
    const labels = (await cdp.evaluate(holder.session, "[...document.querySelectorAll('button.cl-panel-toggle')].map((b) => b.getAttribute('aria-label') || '')")) as string[];
    say(`02: the panel toggles: ${labels.join(", ")}`);
    for (const label of labels.filter((l) => l !== "")) {
      const on = `button.cl-panel-toggle[aria-label=${J(label)}]`;
      await press(cdp, `the ${label} toggle`, `${on}[aria-pressed=false]`, undefined, 10_000).catch(() => press(cdp, `the ${label} toggle`, on, undefined, 10_000));
      await sleep(2_500);
      await shoot(cdp, "02", `session-panel-${slug(label)}`);
      // A shortcut is drawn only while the panel is closed: the panel button closes what it opened; the panel and session buttons close themselves.
      const off = label === "Panel" || label === "Session" ? `${on}[aria-pressed=true]` : "button.cl-panel-toggle[aria-label=Panel][aria-pressed=true]";
      await press(cdp, `the ${label} toggle again`, off, undefined, 10_000).catch((e: unknown) => say(`02: ${label} didn't close (${why(e)})`));
      await sleep(800);
    }
  });

  // 8. A session as a person sees it all day, at the size of a laptop's window and at a narrow one (every text and picture invented).
  const LOOK = [1512, 949, 2000 / 1512] as const;
  const working = cardSweeper(rpc, cdp);
  const looked = await scene(cdp, "08", "the look of a session", 9 * 60_000, async () => {
    const id = await start(web, table[3]!.phrase);
    made.push({ id, what: "the look of a session (web-app)" });
    await turnEnded(id, 1);
    const pictures = ["02-start-page-sessions-light", "02-session-tools-light", "02-session-tools-dark", "02-start-page-sessions-dark", "01-start-page-empty-light"].filter((f) => shots.includes(`${f}.png`));
    const images: { n: number; path: string }[] = [];
    // Two of them are in the project too: the agent looks at them itself.
    mkdirSync(join(web, "shots"), { recursive: true });
    for (const [i, f] of ["cart", "checkout"].entries()) if (pictures[i] !== undefined) writeFileSync(join(web, "shots", `${f}.png`), readFileSync(join(OUT, `${pictures[i]}.png`)));
    for (const f of pictures) {
      const r = await rpc.request<{ path: string }>("session.stageImage", { id, mediaType: "image/png", dataBase64: readFileSync(join(OUT, `${f}.png`)).toString("base64") }, 60_000);
      images.push({ n: images.length + 1, path: r.path });
    }
    await rpc.request("session.send", { id, message: { text: `${images.map((i) => `[Image #${i.n}]`).join(" ")} ${LOOK_PHRASE}`.trim(), images, clientMessageId: randomUUID() } }, 30_000);
    await turnEnded(id, 2);
    await openSession(id);
    const at = await until("the answer on screen", 30_000, () => docWith(cdp, ".cl-conv__unit", "Still open"));
    const run = (js: string) => cdp.evaluate(at.session, `(() => { const v = document.querySelector('.cl-conv__viewport'); const units = [...document.querySelectorAll('.cl-conv__unit')]; ${js}; return true; })()`);
    // Far enough up and down once, so every row has its real height before a place is chosen.
    await run("v.scrollTop = 0"); await sleep(600); await run("v.scrollTop = v.scrollHeight"); await sleep(600);
    say(`08: sizes ${String(await cdp.evaluate(at.session, SIZES).catch((e: unknown) => why(e)))}`);
    await shoot(cdp, "08", "look-answer", async () => void await run("v.scrollTop = v.scrollHeight"), ...LOOK);
    const asked = "const u = units.filter((e) => e.dataset.unit === 'user').pop(); v.scrollTop += u.getBoundingClientRect().top - v.getBoundingClientRect().top - 70";
    await until("the pictures in the message", 30_000, () => docWith(cdp, ".cl-conv-user__thumb"));
    await until("the pictures the agent read", 30_000, () => docWith(cdp, ".cl-conv-tools__pictures img"));
    await shoot(cdp, "08", "look-pictures", async () => void await run(asked), ...LOOK);
    // The round of steps opened, and its last step with it.
    await run("units.filter((e) => e.dataset.unit === 'tools').pop().querySelector('.cl-conv-tools__summary').click()"); await sleep(500);
    await run("[...document.querySelectorAll('.cl-conv-call__toggle')].find((e) => e.textContent.includes('Count the lines')).click()"); await sleep(500);
    await shoot(cdp, "08", "look-steps", async () => void await run("const u = units.filter((e) => e.dataset.unit === 'tools').pop(); v.scrollTop += u.getBoundingClientRect().top - v.getBoundingClientRect().top - 160"), ...LOOK);
    await run("[...document.querySelectorAll('.cl-conv-call__toggle')].find((e) => e.textContent.includes('Count the lines')).click()");
    await run("[...document.querySelectorAll('.cl-conv-call__toggle')].find((e) => e.textContent.includes('cart.png')).click()"); await sleep(500);
    await shoot(cdp, "08", "look-picture-step", async () => void await run("const u = units.filter((e) => e.dataset.unit === 'tools').pop(); v.scrollTop += u.getBoundingClientRect().top - v.getBoundingClientRect().top - 160"), ...LOOK);
    await run("units.filter((e) => e.dataset.unit === 'tools').pop().querySelector('.cl-conv-tools__summary').click()");
    // The box with words and two pictures, then its model menu and the effort beside it.
    await run("v.scrollTop = v.scrollHeight");
    const files = pictures.slice(0, 2).map((f) => readFileSync(join(OUT, `${f}.png`)).toString("base64"));
    await cdp.evaluate(at.session, `(() => { const d = new DataTransfer(); ${J(files)}.forEach((b, i) => d.items.add(new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], 'page-' + (i + 1) + '.png', { type: 'image/png' })));
      const f = document.querySelector('.cl-composer__field'); f.focus(); f.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: d })); return true; })()`);
    await until("the pictures in the box", 10_000, () => docWith(cdp, ".cl-composer__thumb"));
    await cdp.send("Input.insertText", { text: "Also change the header on these two pages, so that the search field keeps its place while the list loads" }, at.session);
    await sleep(500);
    await shoot(cdp, "08", "look-composer", async () => void await run("v.scrollTop = v.scrollHeight"), ...LOOK);
    // The notices' bell in the first row: with something new, its list, and once that was seen.
    if ((await docWith(cdp, "[data-notices-row]")) !== undefined) {
      await shoot(cdp, "08", "look-bell", undefined, ...LOOK);
      await press(cdp, "the bell", "[data-notices-row]");
      await sleep(600);
      await shoot(cdp, "08", "look-bell-list", undefined, ...LOOK);
      await press(cdp, "the bell again", "[data-notices-row]");
      // The pointer goes on, as a person's does: left there, the bell stayed marked in every picture after this one.
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 640, y: 400 }, (await rootDoc(cdp)).session).catch(() => undefined);
      await sleep(300);
      await shoot(cdp, "08", "look-bell-seen", undefined, ...LOOK);
    }
    await press(cdp, "the model", ".cl-composer__under button[aria-label^='Model:']", undefined, 10_000);
    await sleep(400);
    await shoot(cdp, "08", "look-model-menu", undefined, ...LOOK);
    if ((await docWith(cdp, "[data-menu-item=effort]")) !== undefined) {
      await run("document.querySelector('[data-menu-item=effort]').click()"); await sleep(400);
      await shoot(cdp, "08", "look-effort-menu", undefined, ...LOOK);
      await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    }
    await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await run("document.querySelectorAll('.cl-composer__remove').forEach((e) => e.click())"); await sleep(200);
    await cdp.evaluate(at.session, "(() => { const f = document.querySelector('.cl-composer__field'); f.focus(); f.select(); return true; })()");
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, at.session);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, at.session);
    // Another session's message, and the answer to it.
    const helper = table.find((t) => t.phrase === LOOK_HELPER)!;
    helper.directive = `ACCEPTANCE-CALLS ${J([{ tool: "SendMessage", input: { to: id, message: LOOK_MESSAGE } }])}`;
    const other = await start(mobile, LOOK_HELPER);
    made.push({ id: other, what: "the session that writes to it (mobile-app)" });
    await turnEnded(other, 1);
    await turnEnded(id, 3).catch(() => say("08: the message brought no turn of its own"));
    const folded = await until("the other session's message", 20_000, () => docWith(cdp, ".cl-conv-folded__row")).catch(() => undefined);
    if (folded !== undefined) {
      await shoot(cdp, "08", "look-from-agent", async () => void await run("v.scrollTop = v.scrollHeight"), ...LOOK);
      await run("document.querySelector('.cl-conv-folded__row').click()"); await sleep(600);
      await shoot(cdp, "08", "look-from-agent-open", async () => void await run("v.scrollTop = v.scrollHeight"), ...LOOK);
      await run("document.querySelector('.cl-conv-folded__row').click()");
    }
    // What goes on from it in sessions of their own, nested under it in the sidebar.
    const branch = async (from: string, title: string): Promise<string> => {
      const made2 = (await rpc.request<{ id: string }>("session.branch", { id: from, place: "folder" }, 60_000)).id;
      await rpc.request("session.organize", { id: made2, edit: { title } });
      made.push({ id: made2, what: "a session nested under it (web-app)" });
      return made2;
    };
    try {
      const texts = await branch(id, "Texts for the empty cart");
      await branch(texts, "The same in German");
      await branch(id, "Menu bar on three screens");
      await openSession(id);
      await sleep(1_500);
      await shoot(cdp, "08", "look-nested", async () => void await run("v.scrollTop = v.scrollHeight"), ...LOOK);
    } catch (e) { say(`SKIPPED 08 nested sessions: ${why(e)}`); missed.push(`08 nested sessions: ${why(e)}`); }
    // A step that runs: at the end, then read further up (the round button), the panel open, and the narrow window.
    await send(id, LOOK_NEXT);
    await until("the step that runs", 60_000, () => docWith(cdp, ".cl-conv-tools[data-status=running]")).catch(() => say("08: no running step was seen"));
    await sleep(4_000);
    await shoot(cdp, "08", "look-running", async () => void await run("v.scrollTop = v.scrollHeight"), ...LOOK);
    await run("document.querySelector('.cl-conv-tools[data-status=running] .cl-conv-tools__summary').click()"); await sleep(400);
    await shoot(cdp, "08", "look-running-open", async () => void await run("v.scrollTop = v.scrollHeight"), ...LOOK);
    await run("document.querySelector('.cl-conv-tools[data-status=running] .cl-conv-tools__summary').click()");
    await shoot(cdp, "08", "look-running-up", async () => { await run("v.scrollTop = v.scrollHeight - v.clientHeight - 500"); await sleep(400); }, ...LOOK);
    const narrow = async () => { await run("v.scrollTop = v.scrollHeight - v.clientHeight - 300"); await sleep(400); };
    await shoot(cdp, "08", "look-narrow", narrow, 860, 800, 2000 / 1512);
    const toggle = "button.cl-panel-toggle[aria-label=Panel]";
    await press(cdp, "the panel toggle", `${toggle}[aria-pressed=false]`, undefined, 10_000);
    await sleep(2_000);
    await shoot(cdp, "08", "look-panel", async () => void await run("v.scrollTop = v.scrollHeight"), ...LOOK);
    await press(cdp, "the panel toggle again", `${toggle}[aria-pressed=true]`, undefined, 10_000).catch((e: unknown) => say(`08: ${why(e)}`));
    // The pointer over a row of the sidebar and over a reply.
    const sidebar = await until("the sidebar", 10_000, () => docWith(cdp, ".cl-sidebar__agent"));
    const row = await cdp.centerOf(sidebar.session, ".cl-sidebar__agent:not(:has([aria-current])) .cl-sidebar__row");
    if (row !== undefined) {
      const over = async () => void await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: row.x, y: row.y }, sidebar.session);
      await shoot(cdp, "08", "look-hover-row", over, ...LOOK);
    }
    await rpc.request("session.interrupt", { id }).catch((e: unknown) => say(`08: the step was not stopped (${why(e)})`));
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, (await rootDoc(cdp)).session);
    await sleep(600);
  });
  working.stop();
  say(`08: the cards answered while the session worked: ${working.answered().join(", ") || "none"}`);
  await scene(cdp, "08", "a new session", 2 * 60_000, async () => {
    await press(cdp, "the sidebar's New session", ".cl-sidebar__action", "New session", 30_000);
    await until("the new session page", 30_000, () => docWith(cdp, ".cv-start__field"));
    await until("its folder", 30_000, () => docWith(cdp, "[data-start=model]"));
    await sleep(1_000);
    await shoot(cdp, "08", "look-new-session", undefined, ...LOOK);
    await press(cdp, "the folder", "[data-start=folder]");
    await shoot(cdp, "08", "look-new-session-folder", undefined, ...LOOK);
    await escape(cdp);
  });

  // The search window over the session: opened by the sidebar, words said in a session (the engine reads its records), and an action done by it.
  await scene(cdp, "08", "the search", 3 * 60_000, async () => {
    // Words of the long answer above; without it, words of an answer that was there before.
    const words = looked ? "Still open" : "Three screens still use";
    const open = async () => {
      await press(cdp, "the sidebar's Search", ".cl-sidebar__action", "Search", 30_000);
      return until("the search's field", 10_000, () => docWith(cdp, ".cl-search__field"));
    };
    const at = await open();
    await until("its first rows", 10_000, () => docWith(cdp, ".cl-search__row"));
    await shoot(cdp, "08", "look-search", undefined, ...LOOK);
    await cdp.send("Input.insertText", { text: words.toLowerCase() }, at.session);
    await until("the words said in a session", 20_000, () => docWith(cdp, ".cl-search__said"));
    say(`08: found by its words: ${String(await cdp.evaluate(at.session, "document.querySelector('.cl-search__row[data-said]').innerText.replace(/\\n/g, ' | ')"))}`);
    await shoot(cdp, "08", "look-search-said", undefined, ...LOOK);
    await press(cdp, "the session it found", ".cl-search__row[data-said]");
    // The message that holds the words stands in sight, wherever in the session it is.
    const inSight = () => cdp.evaluate(at.session, `(() => { const v = document.querySelector('.cl-conv__viewport'); if (!v) return false; const o = v.getBoundingClientRect(); return [...v.querySelectorAll('.cl-conv__unit')].some((u) => { const r = u.getBoundingClientRect(), t = u.textContent.toLowerCase(); return ${J(words.toLowerCase().split(" "))}.every((w) => t.includes(w)) && r.height > 0 && r.top < o.bottom - 80 && r.top >= o.top - 1; }); })()`);
    await until("the words it found, in sight", 20_000, async () => ((await inSight()) === true ? true : undefined));
    // Still there once every row has its own height.
    await sleep(1_500);
    if ((await inSight()) !== true) throw new Error("the words it found went out of sight");
    await shoot(cdp, "08", "look-search-found", undefined, ...LOOK);
    await press(cdp, "back", "button[aria-label=Back]");
    await press(cdp, "forward", "button[aria-label=Forward]");
    await until("that session again", 20_000, async () => ((await cdp.evaluate(at.session, "[...document.querySelectorAll('.cl-conv__unit')].some((u) => u.textContent.includes(" + J(words) + "))")) === true ? true : undefined));
    const key = async (name: string, code: number) => { for (const type of ["keyDown", "keyUp"] as const) await cdp.send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code }, at.session); };
    // The words as a new session's first message, in the window itself, and back.
    await open();
    await cdp.send("Input.insertText", { text: "Give the orders page a search field" }, at.session);
    await key("Tab", 9);
    await until("the box for a message", 10_000, () => docWith(cdp, ".cl-search[data-compose] .cv-start__in"));
    await shoot(cdp, "08", "look-search-compose", undefined, ...LOOK);
    await key("Tab", 9);
    await until("the search again", 10_000, () => docWith(cdp, ".cl-search__field"));
    await key("Escape", 27);
    const look = async () => ((await rpc.request<{ appearance?: string }>("ui.settings", {})).appearance ?? "system");
    const before = await look();
    await open();
    await cdp.send("Input.insertText", { text: "switch to" }, at.session);
    await press(cdp, "the look's switch", ".cl-search__row", "Switch to ");
    const after = await until("the look the search set", 10_000, async () => { const now = await look(); return now !== before ? now : undefined; });
    say(`08: the look was ${before}, the search set ${after}`);
  });

  // 3. The composer's model menu, open (and its Effort section when the model lists efforts).
  await scene(cdp, "03", "the model menu", 3 * 60_000, async () => {
    const PILL = ".cl-composer button[aria-label^=\"Model:\"]";
    const MENU = "[role=menu] [role=menuitemradio]";
    const openMenu = async () => {
      if ((await docWith(cdp, MENU)) !== undefined) return;
      await press(cdp, "the model button", PILL);
      await until("the model menu's rows", 15_000, async () => {
        const d = await docWith(cdp, MENU);
        return d === undefined ? undefined : Number(await cdp.evaluate(d.session, `document.querySelectorAll(${J(MENU)}).length`)) >= 2 ? true : undefined;
      });
    };
    const composer = await until("the composer", 20_000, () => docWith(cdp, ".cl-composer"));
    const buttons = await cdp.evaluate(composer.session, "[...document.querySelectorAll('.cl-composer button')].map((b) => b.getAttribute('aria-label') || (b.innerText || '').trim()).filter(Boolean).join(' | ')").catch(() => "?");
    say(`03: the composer's buttons: ${String(buttons)}`);
    await openMenu();
    await sleep(800);
    await shoot(cdp, "03", "model-menu", openMenu);
    const effort = await docWith(cdp, "[role=menu] [role=group][aria-label=Effort]");
    if (effort !== undefined) {
      const toEffort = async () => { await openMenu(); await cdp.evaluate((await docWith(cdp, "[role=menu] [role=group][aria-label=Effort]"))!.session, "document.querySelector('[role=menu] [role=group][aria-label=Effort]').scrollIntoView({ block: 'center' })"); };
      await toEffort();
      await sleep(600);
      await shoot(cdp, "03", "model-menu-effort", toEffort);
    } else say("03: the menu has no Effort section for this model");
    await escape(cdp);
    // A separate effort control, if the composer has one.
    const effortButton = ".cl-composer button[aria-label^=\"Effort\"]";
    if ((await docWith(cdp, effortButton)) !== undefined) {
      const openEffort = async () => { if ((await docWith(cdp, "[role=menu]")) === undefined) await press(cdp, "the effort button", effortButton); };
      await openEffort();
      await sleep(600);
      await shoot(cdp, "03", "effort-menu", openEffort);
      await escape(cdp);
    }
  });

  // 4. Settings: every section, one picture each.
  await scene(cdp, "04", "Settings", 10 * 60_000, async () => {
    await press(cdp, "the Settings button", "button[aria-label=Settings]", undefined, 30_000);
    const page = await until("the Settings dialog", 30_000, () => docWith(cdp, ".cl-settings button.cl-settings__section"));
    const sections = (await cdp.evaluate(page.session, "[...document.querySelectorAll('button.cl-settings__section')].map((b) => (b.innerText || '').trim())")) as string[];
    say(`04: the Settings sections: ${sections.join(", ")}`);
    let k = 0;
    for (const name of sections) {
      k++;
      try {
        await press(cdp, `the ${name} section`, "button.cl-settings__section", `=${name}`, 10_000);
        await sleep(1_500);
        await shoot(cdp, "04", `settings-${String(k).padStart(2, "0")}-${slug(name)}`);
        // What a page opens in place, and a page longer than the window at its end.
        const file = `settings-${String(k).padStart(2, "0")}-${slug(name)}`;
        const opens = ({ models: "[data-item='model.default'] [data-pick-open]", tools: ".cl-settings__fold", plugins: "[data-plugin-settings='moss/web']" } as Record<string, string>)[slug(name)];
        if (opens !== undefined) {
          try {
            await press(cdp, `what ${name} opens`, opens, undefined, 10_000);
            await sleep(1_000);
            await shoot(cdp, "04", `${file}-open`);
          } catch (e) { say(`SKIPPED 04 settings ${name}, open: ${why(e)}`); missed.push(`04 settings ${name}, open: ${why(e)}`); }
        }
        const long = await docWith(cdp, ".cl-settings__page");
        if (opens === undefined && long !== undefined && (await cdp.evaluate(long.session, "(() => { const p = document.querySelector('.cl-settings__page'); if (p.scrollHeight <= p.clientHeight + 8) return false; p.scrollTop = p.scrollHeight; return true; })()")) === true) {
          await sleep(500);
          await shoot(cdp, "04", `${file}-end`);
        }
        if (slug(name).startsWith("keys")) {
          // Conversation's live-source keys (currency, stock, weather, Google Maps): pictured with none
          // saved, then with a dummy key saved for the first, its value never shown. The dummy goes in
          // over the engine's own door, as Anthropic's above; only its state is read back.
          try {
            await press(cdp, "Add a provider", "[data-keys-add-open]", undefined, 10_000);
            const field = await until("the keys search field", 10_000, () => docWith(cdp, "[data-keys-find]"));
            await press(cdp, "the keys search field", "[data-keys-find]", undefined, 10_000);
            await cdp.evaluate(field.session, `(() => { const e = document.querySelector("[data-keys-find]"); e.focus(); e.select?.(); return true; })()`);
            await cdp.send("Input.insertText", { text: "Conversation" }, field.session);
            await until("Conversation's key rows", 10_000, () => docWith(cdp, '[data-key-row^="moss/conversation"]'));
            await sleep(800);
            await shoot(cdp, "04", "settings-keys-live-none");
            const r = await rpc.request<{ state: string }>("plugin.auth.signIn", { id: "moss/conversation", index: 0, key: ctx.dummyKey });
            say(`04: Conversation's first live key signed in (${r.state})`);
            await until("the saved live key read back", 30_000, async () => {
              const list = await rpc.request<{ auth: { index: number; state: string }[] }>("plugin.auth.list", { id: "moss/conversation" }).catch(() => undefined);
              return list?.auth.find((a) => a.index === 0)?.state === "signed-in" ? true : undefined;
            });
            await press(cdp, "Settings' close button", ".cl-settings__close", undefined, 10_000).catch(() => escape(cdp));
            await press(cdp, "the Settings button", "button[aria-label=Settings]", undefined, 30_000);
            await until("the Settings dialog again", 30_000, () => docWith(cdp, ".cl-settings button.cl-settings__section"));
            await press(cdp, `the ${name} section again`, "button.cl-settings__section", `=${name}`, 10_000);
            await sleep(1_500);
            await shoot(cdp, "04", "settings-keys-live-one");
          } catch (e) { say(`SKIPPED 04 settings live keys: ${why(e)}`); missed.push(`04 settings live keys: ${why(e)}`); }
        }
      } catch (e) { say(`SKIPPED 04 settings ${name}: ${why(e)}`); missed.push(`04 settings ${name}: ${why(e)}`); }
    }
    await press(cdp, "Settings' close button", ".cl-settings__close", undefined, 10_000).catch(() => escape(cdp));
  });

  // 7. A choice drawn as buttons in the page (never a native menu): Settings' theme plugin and approval levels. The Plugins page's own
  //    choice setting (a plugin with a choice in its manifest) is not pictured here: this probe installs no such plugin and has no
  //    route to the Plugins page's detail, so 07-choice-plugin-setting is skipped (said below).
  await scene(cdp, "07", "choices as buttons", 4 * 60_000, async () => {
    say("07-choice-plugin-setting is not taken here: the picture comes from the shell gallery's story plugin-index/detail-choice (printed by the gallery job as 07-choice-plugin-setting)");
    await press(cdp, "the Settings button", "button[aria-label=Settings]", undefined, 30_000);
    await until("the Settings dialog", 30_000, () => docWith(cdp, ".cl-settings button.cl-settings__section"));
    try {
      await press(cdp, "the Appearance section", "button.cl-settings__section", "=Appearance", 10_000);
      await until("the theme plugin's choice", 10_000, () => docWith(cdp, ".cl-settings [role=radiogroup][aria-label=Theme]"));
      await sleep(800);
      await shoot(cdp, "07", "choice-theme-plugin");
    } catch (e) { say(`SKIPPED 07-choice-theme-plugin: ${why(e)}`); missed.push(`07-choice-theme-plugin: ${why(e)}`); }
    try {
      await press(cdp, "the Approval level section", "button.cl-settings__section", "=Approval level", 10_000);
      await press(cdp, "this environment's level", ".cl-settings [data-pick-open]", undefined, 10_000);
      await until("the levels' choice", 10_000, () => docWith(cdp, ".cl-settings [role=radiogroup][aria-label$=\"'s level\"]"));
      await sleep(800);
      await shoot(cdp, "07", "choice-levels");
    } catch (e) { say(`SKIPPED 07-choice-levels: ${why(e)}`); missed.push(`07-choice-levels: ${why(e)}`); }
    await press(cdp, "Settings' close button", ".cl-settings__close", undefined, 10_000).catch(() => escape(cdp));
  });

  // 6: the message pill, called with a four-finger tap (it rests off the screen until then), empty and with words in it, as MOSS Code's own
  // process draws it (no background host under this run), and put away again.
  await scene(cdp, "06", "the message pill, called", 6 * 60_000, async () => {
    if (SCREEN === undefined) throw new Error("PROBE_APP_ENV names no screen seam: the pill can't be called");
    const appLog = () => readFileSync(join(ctx.logs, "app.log"), "utf8");
    let taps = 0;
    const tap = async (says: RegExp) => {
      const at = appLog().length;
      writeFileSync(SCREEN, `${++taps} tap\n`, { flag: "a" });
      await until(`the tap (${says.source})`, 15_000, () => (says.test(appLog().slice(at)) ? true : undefined));
    };
    if (/surface: pill (?:summoned|shown)/.test(appLog())) throw new Error("the pill was on the screen before anyone called it");
    await tap(/surface: pill summoned/);
    await shootSurface(cdp, "06", "pill-called", "pill");
    await tap(/surface: pill put away/);
    await tap(/surface: pill summoned/);
    const box = await until("the pill's text box", 15_000, () => docWith(cdp, "textarea.clp-input"));
    await cdp.evaluate(box.session, "(() => { document.querySelector('textarea.clp-input').focus(); return true; })()");
    await cdp.send("Input.insertText", { text: "Remind me to water the plants on Friday" }, box.session);
    await sleep(800);
    await shootSurface(cdp, "06", "pill-typing", "pill");
    // Escape puts it away, and what was begun is still in it when it is called again.
    const at = appLog().length;
    for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, box.session);
    await until("the pill put away with Escape", 15_000, () => (/surface: pill put away/.test(appLog().slice(at)) ? true : undefined));
    await tap(/surface: pill summoned/);
    const kept = String(await cdp.evaluate(box.session, "document.querySelector('textarea.clp-input').value"));
    if (!kept.includes("water the plants")) throw new Error(`what was begun is gone: "${kept.slice(0, 60)}"`);
    await cdp.evaluate(box.session, "(() => { document.querySelector('textarea.clp-input').select(); return true; })()");
    await cdp.send("Input.insertText", { text: "" }, box.session);
    await tap(/surface: pill put away/);
    say("06: called, typed in, put away with Escape and called again with its words kept, put away with a tap");
  });

  // 5. Cards in a coding session: a question, an approval, a plugin's OK card.
  const cardFor = (match: (c: CardRow) => boolean, ms: number) => until("the card", ms, async () => (await rpc.request<{ cards: CardRow[] }>("card.list").catch(() => ({ cards: [] as CardRow[] }))).cards.find(match), 500);
  await scene(cdp, "05", "a question card", 4 * 60_000, async () => {
    const id = await start(join(userHome, "work", "cli-tool"), table[5]!.phrase);
    await openSession(id);
    await until("the question card, pending, in the conversation", 120_000, () => docWith(cdp, ".cl-conv-question[data-state=pending]"));
    await sleep(1_500);
    await shoot(cdp, "05", "question-card");
    await shoot(cdp, "08", "look-question", undefined, 1512, 949, 2000 / 1512);
  });

  // The permission card as the look references have it (a command with the agent's own words for it), its menu and its note, and the same card on the
  // page that starts a session.
  await scene(cdp, "08", "a permission card", 5 * 60_000, async () => {
    const LOOK = [1512, 949, 2000 / 1512] as const;
    const id = await start(join(userHome, "work", "docs-site"), LOOK_CARD_FIRST);
    await turnEnded(id, 1);
    await rpc.request("session.setLevel", { id, level: "ask" });
    await openSession(id);
    await send(id, LOOK_CARD);
    const card = await cardFor((c) => c.session === id, 120_000);
    await until("the card's buttons in the window", 30_000, async () => (await cdp.documents()).some((d) => d.url.startsWith(`moss-sealed://card/${encodeURIComponent(card.id)}/button`)) ? true : undefined).catch(() => say("08: no sealed button of the card was found"));
    await sleep(2_000);
    await shoot(cdp, "08", "look-card", undefined, ...LOOK);
    // The window's own menus and Settings open while it waits, over it too; it stands there as before once they are closed.
    await press(cdp, "the model", ".cl-composer button[aria-label^='Model:']", undefined, 10_000);
    await until("the model menu's rows, a card waiting", 15_000, () => docWith(cdp, "[role=menu] [role=menuitemradio]"));
    await shoot(cdp, "08", "look-card-model-menu", undefined, ...LOOK);
    await escape(cdp);
    await press(cdp, "the Settings button", "button[aria-label=Settings]", undefined, 10_000);
    await until("the Settings dialog, a card waiting", 30_000, () => docWith(cdp, ".cl-settings button.cl-settings__section"));
    await sleep(1_500);
    await shoot(cdp, "08", "look-card-settings", undefined, ...LOOK);
    await press(cdp, "Settings' close button", ".cl-settings__close", undefined, 10_000);
    await sleep(1_500);
    await shoot(cdp, "08", "look-card-after", undefined, ...LOOK);
    await press(cdp, "the arrow", ".cl-answer-split__arrow", undefined, 10_000);
    await sleep(1_500);
    await shoot(cdp, "08", "look-card-menu", undefined, ...LOOK);
    await press(cdp, "the arrow again", ".cl-answer-split__arrow", undefined, 10_000);
    await press(cdp, "Add note", ".cl-conv-approval__answers > .cl-answer", undefined, 10_000);
    const at = await until("the note's line", 10_000, () => docWith(cdp, ".cl-conv-approval__note"));
    await cdp.send("Input.insertText", { text: "Put it in Documents instead" }, at.session);
    await sleep(600);
    await shoot(cdp, "08", "look-card-note", undefined, ...LOOK);
    await shoot(cdp, "08", "look-card-narrow", undefined, 860, 800, 2000 / 1512);
    await press(cdp, "the sidebar's New session", ".cl-sidebar__action", "New session", 30_000);
    await press(cdp, "Needs permission", ".cl-waiting__open", undefined, 30_000);
    await sleep(2_000);
    await shoot(cdp, "08", "look-waiting-card", undefined, ...LOOK);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, (await rootDoc(cdp)).session);
    await answerCard(rpc, cdp, card, "deny").catch((e: unknown) => say(`08: the card was not answered: ${why(e)}`));
  });
  await scene(cdp, "05", "an approval card", 4 * 60_000, async () => {
    const id = await start(join(userHome, "work", "docs-site"), table[6]!.phrase);
    await openSession(id);
    const card = await cardFor((c) => c.session === id, 120_000);
    say(`05: the approval card: ${card.kind ?? "?"} (${card.options.map((o) => o.kind).join("/")})`);
    await until("the card's sealed frames in the window", 30_000, async () => (await cdp.documents()).some((d) => d.url.startsWith(`moss-sealed://card/${encodeURIComponent(card.id)}/`)) ? true : undefined);
    await sleep(2_000);
    await shoot(cdp, "05", "approval-card");
    for (const width of [1024, 900, 800]) {
      await shoot(cdp, "05", `approval-card-${width}`, undefined, width);
    }
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, (await rootDoc(cdp)).session);
    await answerCard(rpc, cdp, card).catch((e: unknown) => say(`05: the approval card was not answered: ${why(e)}`));
  });

  // A connector: the one an agent proposes, one the person adds that MOSS knows, and one at an address it doesn't know.
  await scene(cdp, "05", "a connector's OK card", 9 * 60_000, async () => {
    const id = await start(web, SUGGEST_FIRST);
    await openSession(id);
    await until("the first answer", 120_000, async () => ((await rpc.request<{ session: { status?: string } }>("session.get", { id })).session.status === "idle" ? true : undefined));
    await rpc.request("session.send", { id, message: { text: SUGGEST, clientMessageId: crypto.randomUUID() } });
    const pictured = async (name: string, card: CardRow, session?: string) => {
      await sleep(2_500);
      await shoot(cdp, "05", name);
      // A session's card stands in its conversation; the window's own card has it once the window shows anything else.
      if (session !== undefined) { await press(cdp, "the sidebar's New session", ".cl-sidebar__action", "New session", 30_000); await sleep(2_500); }
      // The window draws it itself, over all it shows.
      await until("the card over the window", 30_000, () => docWith(cdp, ".cl-settings__alone .cl-settings__cards iframe"));
      await sleep(1_500);
      await shoot(cdp, "05", `window-${name}`, undefined, ...LOOK);
      // (Answered first: it lies over the list the session is opened from.)
      await answerCard(rpc, cdp, card, "deny").catch((e: unknown) => say(`05: ${name} was not answered: ${why(e)}`));
      if (session !== undefined) await openSession(session);
    };
    await pictured("suggest-card", await cardFor((c) => c.kind === "plugin-ok", 120_000), id);
    for (const [name, value] of [["connector-card", "https://mcp.notion.com/mcp"], ["unknown-connector-card", "https://mcp.tracker.example/mcp"]] as const) {
      const made = await rpc.request<{ card?: string }>("plugin.install", { source: { from: "wrap", kind: "mcp-url", value } }, 60_000);
      await pictured(name, await cardFor((c) => c.id === made.card, 30_000));
    }
    // The person's own apps on this Mac: the card alone, answered with a no, so macOS is never asked.
    for (const [name, part] of [["calendar-card", "moss/mac-calendar"], ["message-history-card", "moss/mac-message-history"]] as const) {
      const made = await rpc.request<{ card?: string }>("plugin.install", { source: { from: "part", id: part } }, 60_000);
      await pictured(name, await cardFor((c) => c.id === made.card, 30_000));
    }
  });

  await scene(cdp, "05", "a plugin's OK card", 4 * 60_000, async () => {
    await press(cdp, "the sidebar's New session", ".cl-sidebar__action", "New session", 30_000).catch((e: unknown) => say(`05: ${why(e)}`));
    await sleep(1_500);
    // It is the person's own (they added it, in a terminal say): it stands over the window, or over Settings while that is open.
    const add = async (id: string, name: string) => {
      const folder = join(ctx.root, "plugin-src", id);
      mkdirSync(join(folder, "host"), { recursive: true });
      writeFileSync(join(folder, "moss.json"), `${J({ manifest: 1, id, name, description: "Counts the words in the files of a session's folder.", version: "1.0.0", engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts", runtime: "bun", start: "each" } }, null, 2)}\n`);
      writeFileSync(join(folder, "host", "index.ts"), "export async function start(): Promise<void> {}\nexport async function stop(): Promise<void> {}\n");
      const installed = await rpc.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
      return cardFor((c) => (installed.card !== undefined && c.id === installed.card) || c.pluginId === installed.id, 30_000);
    };
    const first = await add("line-count", "Line count");
    await until("the person's card over the window", 30_000, () => docWith(cdp, ".cl-settings__alone .cl-settings__cards iframe"));
    await sleep(2_500);
    await shoot(cdp, "05", "own-card-window", undefined, ...LOOK);
    await answerCard(rpc, cdp, first);
    await until("the window clear again", 15_000, async () => ((await docWith(cdp, ".cl-settings__alone")) === undefined ? true : undefined));
    await press(cdp, "the Settings button", "button[aria-label=Settings]", undefined, 10_000);
    await until("the Settings dialog", 30_000, () => docWith(cdp, ".cl-settings button.cl-settings__section"));
    const card = await add("word-count", "Word count");
    await until("the plugin's card over Settings", 30_000, () => docWith(cdp, ".cl-settings__cards"));
    await sleep(2_500);
    const frames = (await cdp.documents()).filter((d) => d.url.startsWith(`moss-sealed://card/${encodeURIComponent(card.id)}/`));
    say(`05: the OK card's sealed frames: ${frames.length}; in: ${(await Promise.all(frames.map(async (f) => (await cdp.ancestry(f.session)).slice(-1)[0] ?? "?"))).join(" | ")}`);
    await shoot(cdp, "05", "own-card-settings", undefined, ...LOOK);
    if (FRONT !== undefined) writeFileSync(FRONT, "back");
    await sleep(4_000);
    if ((await docWith(cdp, ".cl-settings__cards")) === undefined) throw new Error("the plugin's card left the window when it went behind");
    if (FRONT !== undefined) writeFileSync(FRONT, "front");
    await sleep(1_000);
    await answerCard(rpc, cdp, card).catch((e: unknown) => say(`05: the OK card was not answered: ${why(e)}`));
    await sleep(1_500);
    await press(cdp, "Settings' close button", ".cl-settings__close", undefined, 10_000).catch(() => escape(cdp));
  });

  // Last: it leaves seven tabs in that session's panel.
  await scene(cdp, "08", "the strip of sessions", 5 * 60_000, async () => {
    // Four sessions, then seven, two of them with the same beginning and long ends, two that differ in a number, two in Japanese.
    const names = ["Fix sign-out redirect loop on the login page", "Fix the login page's error text", "Weekly report for the harbour 1", "Weekly report for the harbour 2", "画面の文言を直して見やすくする", "画像の向きを直して小さくする", "Jumpy gallery page, quickly typed"];
    const ids: string[] = [];
    const closeAll = async () => { for (let i = 0; i < 20 && await docWith(cdp, ".cl-tabs__scroll [data-tab]"); i++) { await press(cdp, "a session tab's cross", ".cl-tabs__scroll .cl-tab[data-selected] .cl-tab__close").catch(() => undefined); await sleep(400); if (!await docWith(cdp, ".cl-tabs__scroll .cl-tab[data-selected]")) break; } };
    for (const title of names) {
      const id = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: rootOf(web), model: MODEL }, 60_000)).session;
      await rpc.request("session.organize", { id, edit: { title } });
      ids.push(id);
    }
    if (webSession !== undefined) await openSession(webSession);
    await closeAll();
    const drawn = async (name: string) => {
      const at = await until("the strip", 10_000, () => docWith(cdp, ".cl-tabs__scroll [data-tab]"));
      const r = JSON.parse(String(await cdp.evaluate(at.session, `JSON.stringify([...document.querySelectorAll('.cl-tabs__scroll > .cl-tab')].map((t) => { const n = t.querySelector('.cl-tab__main > .cl-tab__title'), all = [n, ...n.querySelectorAll('*')]; const words = document.createRange(); words.selectNodeContents(n); return { name: n.textContent, w: Math.round(t.getBoundingClientRect().width), front: t.hasAttribute('data-selected'), split: n.classList.contains('cl-tab__title--split'), fades: all.filter((e) => getComputedStyle(e).maskImage !== 'none').length, foot: Math.min(...all.map((e) => e.getBoundingClientRect().bottom)) >= Math.max(...[...words.getClientRects()].map((b) => b.bottom)) - 0.5 }; }))`))) as { name: string; w: number; front: boolean; split: boolean; fades: number; foot: boolean }[];
      say(`strip ${name}: ${J(r)}`);
      for (const t of r) {
        if (t.fades > 1) throw new Error(`${name}: "${t.name}" fades in ${t.fades} places`);
        if (!t.foot) throw new Error(`${name}: the feet of "${t.name}" are cut`);
        if (t.front && t.split) throw new Error(`${name}: the tab in front doesn't read from its beginning`);
      }
    };
    for (const n of [4, 7]) {
      for (const id of ids.slice(0, n)) await openSession(id);
      await openSession(ids[0]!);
      await shoot(cdp, "08", `strip-${n === 4 ? "four" : "seven"}`, undefined, ...LOOK);
      await drawn(`${n}`);
      await openSession(ids[2]!);
      await shoot(cdp, "08", `strip-${n === 4 ? "four" : "seven"}-number-front`, undefined, ...LOOK);
      await drawn(`${n}, a number in front`);
    }
  });
  await scene(cdp, "08", "the panel's tabs", 6 * 60_000, async () => {
    const id = webSession ?? made[made.length - 1]?.id;
    if (id !== undefined) await openSession(id);
    const at = await until("the window's page", 20_000, () => docWith(cdp, ".cl-composer__box"));
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: LOOK[0], height: LOOK[1], deviceScaleFactor: LOOK[2], mobile: false }, (await rootDoc(cdp)).session);
    await tabsScene({
      cdp,
      press: (what, selector, text) => press(cdp, what, selector, text),
      shoot: async (name, ready) => shoot(cdp, "08", name, ready === undefined ? undefined : async () => void await ready(), ...LOOK),
      doc: (selector, text) => docWith(cdp, selector, text),
      key: async (name, code, modifiers = 0) => { for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers }, at.session); await sleep(350); },
      point: async (selector, text) => {
        const c = selector === undefined ? { x: 1000, y: 120 } : await cdp.centerOf(at.session, selector, text);
        if (c !== undefined) await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x, y: c.y }, at.session);
      },
      page: <T>(js: string) => cdp.evaluate(at.session, js) as Promise<T>,
    });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, (await rootDoc(cdp)).session);
  });

  if (APPEARANCE !== undefined) writeFileSync(APPEARANCE, "system");
  say(`made sessions: ${made.map((m) => `${m.what} ${m.id}`).join("; ")}`);
  say(`the relay saw ${relay.seen()} model requests in all`);
  say(`pictures (${shots.length}): ${shots.join(" ")}`);
  relay.stop();
  upstream.close();
  if (missed.length > 0) throw new Error(`scenes not taken: ${missed.join("; ")}`);
}
