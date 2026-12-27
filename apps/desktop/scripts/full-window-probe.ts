// MOSS Code as a person has it on a laptop: a real window that fills the screen under the menu bar (1512 x 949 points at scale 2, never macOS full
// screen), photographed off a GitHub Mac's screen with its own buttons and its glass, dark and light. Run by `.github/workflows/pictures-code.yml`
// (full_window_only) through scripts/acceptance/ui-probe.ts with PROBE_REAL_WINDOW=1; the screen is made by pictures-screen.m.
//
// Every scene has as much in it as a busy day: a sidebar of five folders and eighteen sessions, long answers, agents at work beside the turn. A scene that
// can't be reached is said and the run goes on, then fails naming it. All words are invented; the model is walk-model.ts's, which reaches nothing.
//
// The sample's words come from another world from the first line on, and are never a picture's words said differently. Only the shape is taken from a
// picture: how many lines, how long, how many rows.
import { type ChildProcess, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Cdp } from "../../../scripts/acceptance/cdp";
import type { MossClient } from "../../../scripts/acceptance/client";
import { serveFeed } from "../../../scripts/acceptance/feed-update-step";
import { toCodingSession } from "../../../scripts/acceptance/ui-steps";
import { writeFeed } from "../../../scripts/acceptance/update-row-step";
import { languageScenes } from "./language-scenes";
import { startWalkModel, type Call, type Turn } from "./walk-model";

const OUT = process.env.PICTURES_OUT ?? join(process.cwd(), ".pictures-out");
const ONLY = (process.env.FULL_WINDOW_SCENES ?? "").split(",").filter((s) => s !== "");
const W = 1512, H = 949;
const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const say = (line: string) => console.log(`full: ${line}`);
const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

async function until<T>(what: string, ms: number, probe: () => Promise<T | undefined>): Promise<T> {
  for (const end = Date.now() + ms; ;) {
    const v = await probe();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`${what}: not within ${ms / 1000} s`);
    await sleep(300);
  }
}

/** A desktop picture: a deep red with a brighter band across its top, as PNG. */
async function wallpaper(file: string): Promise<void> {
  const w = 756, h = 491, row = w * 3, bmp = Buffer.alloc(54 + row * h);
  bmp.write("BM", 0, "latin1"); bmp.writeUInt32LE(bmp.length, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14); bmp.writeInt32LE(w, 18); bmp.writeInt32LE(-h, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const band = Math.max(0, 1 - Math.abs(y / h - 0.05 - 0.12 * (x / w)) / 0.16), at = 54 + y * row + x * 3;
    bmp[at] = Math.round(24 + 26 * band); bmp[at + 1] = Math.round(8 + 18 * band); bmp[at + 2] = Math.round(70 + 135 * band);
  }
  writeFileSync(file, await new Bun.Image(bmp).resize(3024, 1964).png().bytes());
}

export async function run(ctx: { cdp: Cdp; rpc: MossClient; home: string; root: string; dummyKey: string; fake: { url: string; close(): void }; again: { closeApp(quit: (p: ChildProcess) => void): Promise<boolean>; openApp(): Promise<{ cdp: Cdp; rpc: MossClient }> } }): Promise<void> {
  let { cdp, rpc } = ctx;
  mkdirSync(OUT, { recursive: true });
  const userHome = join(ctx.root, "user"), missed: string[] = [];

  // ---- The folders.
  const git = (dir: string, ...args: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=Studio", "-c", "user.email=studio@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, env: { ...process.env, HOME: userHome, GIT_CONFIG_NOSYSTEM: "1" }, encoding: "utf8" });
    if (r.status !== 0) say(`git ${args[0]}: ${r.stderr.trim().slice(0, 200)}`);
  };
  const folder = (name: string, files: Record<string, string>): string => {
    const dir = join(userHome, "work", name);
    for (const [rel, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); }
    git(dir, "init", "-q", "-b", "main"); git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", `Start ${name}`);
    return realpathSync(dir);
  };
  const guide = ["# The house and its rooms", "", ...Array.from({ length: 70 }, (_, i) => i % 7 === 0 ? `## Room ${i / 7 + 1}` : `- Row ${i} is where the books about the sea and the ships are kept in this house.`), "", "Two lists hang by the door: `lists/loans.md` (who has which book), `lists/keys.md` (which key is whose).", ""].join("\n");
  const shop = folder("lantern", {
    "GUIDE.md": `${guide}\n## When it rains\n\n- **The skylight stays shut.** Its handle is on the hook in the hall.\n- Wet coats hang in the porch.\n`,
    "README.md": "# lantern\n\nThe shop's pages.\n",
    "src/total.ts": "export const total = (prices: number[]): number => prices.reduce((sum, p) => sum + p, 0);\n", "src/prices.ts": "export const prices = [1200, 450];\n", "src/cards.ts": "export const cards = [\"one\", \"two\"];\n",
  });
  const map = folder("orchard-map", { "README.md": "# orchard-map\n" }), site = folder("story-site", { "README.md": "# story-site\n" }), draw = folder("inkwell", { "README.md": "# inkwell\n" }), tower = folder("watchtower", { "README.md": "# watchtower\n" });
  git(shop, "remote", "add", "origin", "https://github.com/example-shop/lantern.git");

  // ---- What the model does.
  const bash = (command: string, description: string, more: object = {}): Call => ({ tool: "Bash", input: { command, description, ...more } });
  const read = (f: string): Call => ({ tool: "Read", input: { file_path: join(shop, f) } });
  const HELPERS = ["Count the books by the window", "Labels for the lower shelves", "A plan of the reading room", "Mend the map of the valley", "New lamps over the long table", "Read the letters from 1912", "Which atlases are out on loan", "A list of torn covers", "Chairs for the story hour", "Dust and damp in the cellar"];
  const PRESSER = "Leaves for the herbarium";
  const LONG = [
    "**Most of the books are on their new shelves,** and the last two rooms go faster than the first. The atlases took the longest, since each of them had to be measured. Four were too tall for the old case, so I looked for a lower board: 31 of the 90 boards are free, all of them in the hall. If more tall ones turn up, they can lie flat in the drawers under the map.", "",
    "**What comes after that:**", "", "1. the newspapers", "2. the letters from the mill, which are in two boxes without a year: one smells of the cellar and has to dry, the other I have not opened so far", "3. A shelf for the children", "4. the bell at the door, last", "",
    "**The catalogue** is being printed. It is ready before the doors open.",
  ].join("\n");
  const TRY = [
    "**The catalogue lies on the table.** Both volumes are bound, and the second has the maps. If a page sticks, warm it a little with your hand and it will turn.", "", "**Where to look first:**", "",
    "- **Birds of the marsh:** the plates are back in their order, and the one with the heron has a new corner made of thin paper.", "- **The old atlas:** it opens flat again.", "- **Songs for the harvest:** two of them have their notes.", "- **A book about bread:** somebody wrote their own recipes in it.", "- **The tide tables:** good for a hundred years, or so they say.", "",
    "Nothing is glued for good: the bindings are only held by thread, and every one of them can be opened again by whoever knows more about it than I do. So should a cover come loose, put the book on the chair by the door and it is done by the evening.", "",
    "**Not found so far:** the diary of the first teacher, a box of postcards that the list calls “coast”, and the **blue** ledger from the harbour. The neighbours may have the ledger, since their father kept the harbour’s books. I am going to ask them on Sunday after lunch.",
  ].join("\n");
  const seeds: { root: string; phrase: string; title: string; under?: string; text?: string }[] = [
    { root: tower, phrase: "Oil the gears", title: "Oil the gears of the tower clock" },
    { root: tower, phrase: "Count the steps", title: "Count the steps for the new handrail", under: "Oil the gears of the tower clock" },
    { root: tower, phrase: "Clean the lantern glass", title: "Clean the glass of the big lantern", under: "Oil the gears of the tower clock" },
    { root: draw, phrase: "Mix the dark brown", title: "A dark brown mixed from walnut shells" },
    { root: draw, phrase: "Letters for the door", title: "Letters for the door sign (hand cut)", under: "A dark brown mixed from walnut shells" },
    { root: site, phrase: "Put the stories in order", title: "Stories in order of the year" },
    { root: map, phrase: "Mark the plum trees", title: "Plum trees along the brook" },
    { root: map, phrase: "Number the gates", title: "Numbers for the five gates" },
    { root: map, phrase: "Find the lost well", title: "A well that is only on one map" },
    { root: map, phrase: "Measure the hedge", title: "How long the hedge is now" },
    { root: map, phrase: "Draw the bee boxes", title: "Bee boxes drawn where they stand" },
    { root: shop, phrase: "Fold the paper lanterns", title: "paper-moth-evening" },
    { root: shop, phrase: "List the wicks", title: "Wicks and oil for the year" },
    { root: shop, phrase: "Try the thin paper", title: "slow-copper-kettle" },
    { root: shop, phrase: "Try the thick paper", title: "seven-quiet-doors" },
  ];
  const DIFF = Array.from({ length: 9 }, (_, i) => `- Shelf ${i + 1}: the tall books stand at the left and the small ones at the right, so that a hand finds the gap in the dark, and whoever takes one out leaves the wooden card in its place with the day written on it.`).join("\n");
  const turns: Turn[] = [
    ...seeds.map((s): Turn => ({ phrase: s.phrase, title: s.title, rounds: [{ text: s.text ?? "That’s done. The notes are in the folder.", pace: 0 }] })),
    ...HELPERS.map((h, i): Turn => ({ phrase: `HELPER ${i + 1}:`, rounds: (k) => ({ ...(k % 3 === 0 ? { text: `Step ${k + 1} next.` } : {}), calls: [bash("sleep 45", ["Look through the pages", "Run the page tests", "Wait for the build"][k % 3]!)], pace: 0 }) })),
    { phrase: "Bind the catalogue", title: "Opening hours worked out for both floors", rounds: [
      { text: "Ten of us take a room each, while the kettle, the press and the glue go on.", calls: [...HELPERS.map((h, i): Call => ({ tool: "Agent", input: { description: h, prompt: `HELPER ${i + 1}: ${h}`, subagent_type: "general-purpose", run_in_background: true } })), ...["Keep the press warm", "Let the glue set", "Mind the kettle"].map((d) => bash("sleep 1500", d, { run_in_background: true }))], pace: 0 },
      { calls: [bash("ls src", "Look into the hall"), bash("git status --short", "See what was moved")], pace: 0 },
      { text: "**The hall is swept and the long table is back:** 12 chairs around it, none broken. The ladder has a new step, and it holds the two of us with a full basket.", calls: [bash("git log --oneline -3", "Read the last entries")], pace: 0 },
      { text: LONG, calls: [bash("ls", "See the drawers"), bash("wc -l src/*.ts", "Count the pages")], pace: 0 },
      { text: TRY, pace: 0 },
    ] },
    { phrase: "these eight are all there is of the attic", rounds: [{ text: "All eight are by the same hand: the red is the same in each of them. I write the attic down as one lot.", pace: 0 }] },
    { phrase: "which of the atlases is the oldest?", title: "The oldest atlas", rounds: [{ text: "The one with the green back: its last map is of 1871, and the harbour has no pier yet. The one beside it only looks older, because its cover is from another book.", pace: 0 }] },
    { phrase: "what do the herons eat in the cold months?", title: "Herons in the cold months", rounds: [{ text: "Mostly what still moves near the bank: small fish where the brook doesn’t freeze, and voles on the meadow. In a long frost they stand at the mill, where the water stays open.\n\nTwo of them stayed here last year.", pace: 0 }] },
    { phrase: "let somebody press the leaves meanwhile", rounds: [{ calls: [{ tool: "Glossary", input: { load: "Sessions" } }], pace: 0 }, { calls: [{ tool: "Sessions", input: { do: "start", title: PRESSER, task: "PRESS THE LEAVES: sort the leaves by their trees, press them between two boards and write the names under them." } }], pace: 0 }, { text: "Somebody is at it now, at the small table.", pace: 0 }] },
    { phrase: "make a separate list of the maps", rounds: [
      { calls: [{ tool: "Glossary", input: { load: "Sessions" } }], pace: 0 },
      { calls: [{ tool: "Sessions", input: { do: "start", title: "Maps of the valley", task: "" } }], pace: 0 },
      { text: "I left the task blank. I'll write it out before I try again.", pace: 0 },
    ] },
    { phrase: "PRESS THE LEAVES", title: PRESSER, rounds: [
      { text: "I begin with the big ones, since they take the longest to dry. The maple goes to the bottom, where the weight is.", calls: [bash("ls", "See which leaves there are"), bash("wc -l README.md", "Count the empty pages")], pace: 0 },
      { text: "The birch leaves are too wet still. They lie on the stove for a moment, not longer, or they curl at the edges.", calls: [bash("date", "Look at the clock")], pace: 0 },
      { text: "Eleven are pressed. Two had no name on them: one is a hornbeam by its rim, for the other I look into the green book.", calls: [bash("ls -a", "Look into the green book"), bash("git log --oneline -1", "See who picked them")], pace: 0 },
      { text: "It was an elm, which nobody here has seen in years. It gets a page to itself, and the rest of them follow now.", calls: [bash("sleep 100", "Wait for the boards")], pace: 0 },
      { text: "All of them are in the book.", pace: 0 },
    ] },
    { phrase: "Write the shelf rule down", rounds: [
      { text: "It goes over the part about the rain.", calls: [{ tool: "Edit", input: { file_path: join(shop, "GUIDE.md"), old_string: "## When it rains\n", new_string: `## How a shelf is filled (a rule of the house)\n\nThe same in the hall and in all of the other rooms.\n\n${DIFF}\n\n## When it rains\n` } }, { tool: "Edit", input: { file_path: join(shop, "src/total.ts"), old_string: "sum + p", new_string: "sum + Math.round(p)" } }], pace: 0 },
      { text: "The hall and the porch have theirs now as well. I’m counting the boards again, hanging up the list by the door, and looking for the key of the small cupboard meanwhile:", calls: [bash("for f in src/*.ts; do echo \"== $f\"; wc -l < $f; done\ngit log --no-merges --format='%h %s' -5 -- src | sed 's/^/commit /'", "Count the boards and hang the list by the door"), read("src/prices.ts"), read("src/cards.ts"), bash("ls notes", "Look for the key of the small cupboard")], pace: 0 },
      { text: `The list hangs: all 90 boards are on it, and the small cupboard turned out to be open the whole time (its key was “for show”, says the note that lay inside it).\n\n**Still to hang up**\n\n1. the picture of the ferry, once somebody has found its frame\n2. two coat hooks and a small mirror\n3. the **clock** from the kitchen, wound\n\nThe till adds up like this:\n\n\`\`\`ts\n// Every price is rounded before the sum, never the sum itself.\nexport const total = (prices: number[]): number => prices.reduce((sum, p) => sum + Math.round(p), 0);\n\`\`\`\n\n**One more thing:** the **porch** light works. It is on from dusk until the last person has gone home, and the switch beside the door turns it off for the night.`, pace: 0 },
    ] },
    { phrase: "which day should the story hour be?", rounds: [{ calls: [{ tool: "AskUserQuestion", input: { questions: [
      { question: "The story hour had two days last year: Wednesdays were full and loud, and on Fridays there was room for everybody but fewer came by bus. The small hall is free on both of them from three. Which of the two days shall go on the sign at the door?", header: "The day", multiSelect: false, options: [
        { label: "Friday, as it was (Recommended)", description: "The sign stays as it is and nobody has to be told. The bus goes at half past two and at four." }, { label: "Wednesday, with two groups", description: "The small ones come at three and the big ones an hour later, with tea in between." }, { label: "Ask the parents first", description: "A sheet lies at the door for a week, and we count on Sunday." }] },
      { question: "What should lie on the table that day?", header: "The table", multiSelect: true, options: [{ label: "Paper and crayons", description: "Enough for twenty, in the drawer under the window." }, { label: "The big picture book", description: "It takes two people to turn its pages." }] },
    ] } }], pace: 0 }, { text: "Good, I’ll paint the sign.", pace: 0 }] },
    ...([["Dry the last pages", 22], ["Dry the thick pages", 34]] as const).map(([phrase, rows]): Turn => ({ phrase, title: "Pages on the line", rounds: [
      { text: "They hang on the line in the attic now, all of them by their corners.", calls: [bash("ls", "Count the pegs")], pace: 0 },
      { text: "I look at them once every second and write down which one is dry.", calls: [bash(`for i in $(seq 1 ${rows}); do echo "Page $i is dry"; sleep 1; done`, "Wait for the pages to dry", { run_in_background: true })], pace: 0 },
      { text: "It goes on beside us. I say so here once the last one is dry.", pace: 0 },
      { text: "Every page is dry. They can go back between their covers.", pace: 0 },
    ] })),
    { phrase: "please put a reading list in my home folder", title: "A reading list for the train", rounds: [
      { text: "I’ll begin it as an empty file, so you can write in it from anywhere. Your home folder isn’t part of this session, which means that you may get a question.", calls: [bash("touch ~/books-for-the-train.txt && ls -l ~/books-for-the-train.txt", "Begin the reading list in your home folder")], pace: 0 }, { text: "All right.", pace: 0 }] },
  ];
  const port = Number(new URL(ctx.fake.url).port);
  ctx.fake.close();
  await sleep(500);
  const model = startWalkModel(port, () => turns, say);

  // ---- The window.
  const docs = () => cdp.documents();
  const doc = async (selector: string, text?: string) => {
    const pick = text === undefined ? "els.length > 0" : `els.some((e) => (e.innerText || e.getAttribute('aria-label') || '').includes(${J(text)}))`;
    for (const d of await docs()) if ((await cdp.evaluate(d.session, `(() => { const els = [...document.querySelectorAll(${J(selector)})]; return ${pick}; })()`).catch(() => false)) === true) return d;
    return undefined;
  };
  const press = async (what: string, selector: string, text?: string, ms = 15_000) => {
    const at = await until(what, ms, async () => {
      for (const d of await docs()) { const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined); if (c !== undefined) return { d, c }; }
      return undefined;
    });
    await cdp.click(at.d.session, at.c.x, at.c.y);
    await sleep(500);
  };
  await until("the window", 120_000, () => doc(".cl-window, .cl-sidebar, [data-moss-welcome-step]"));
  // The setup guide opens over the window a moment after the window's page is there.
  if (await until("the setup guide", 30_000, () => doc("[data-moss-welcome=skip]")).catch(() => undefined) !== undefined) {
    await press("Skip for now", "[data-moss-welcome=skip]");
    await until("the guide closed", 30_000, async () => (await doc("[data-moss-welcome-step]") === undefined ? true : undefined));
  } else say("no setup guide came");
  let main = await until("the window's page", 60_000, () => doc(".cl-window"));
  const page = <T>(js: string): Promise<T> => cdp.evaluate(main.session, js) as Promise<T>;
  const point = async (selector: string | undefined, text?: string) => {
    const c = selector === undefined ? { x: 1000, y: 120 } : await cdp.centerOf(main.session, selector, text);
    if (c !== undefined) await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x, y: c.y }, main.session);
  };
  const key = async (name: string, code: number, modifiers = 0) => { for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers }, main.session); await sleep(350); };
  const escape = () => key("Escape", 27);
  const type = async (text: string) => { await cdp.send("Input.insertText", { text }, main.session); await sleep(400); };
  const end = () => page("(() => { const v = document.querySelector('.cl-conv__viewport'); if (v) v.scrollTop = v.scrollHeight; return true; })()");
  const place = () => page<{ x: number; y: number; w: number; h: number; s: number; sw: number; sh: number }>("({ x: screenX, y: screenY, w: innerWidth, h: innerHeight, s: devicePixelRatio, sw: screen.width, sh: screen.height })");
  const paper = join(OUT, "..", "desktop.png");
  await wallpaper(paper);
  const set = spawnSync(process.env.DESKTOP_PICTURE ?? "", [paper], { encoding: "utf8" });
  say(`desktop: ${(set.stdout + set.stderr).trim()}`);
  /** The system moves and sizes it, as a person's drag does. */
  const fill = async () => {
    const sized = spawnSync("osascript", ["-e", `tell application "System Events" to tell (first process whose name is "Electron")
    set frontmost to true
    set position of window 1 to {0, 33}
    set size of window 1 to {${W}, ${H}}
    return (name of every window) & (position of window 1) & (size of window 1)
  end tell`], { encoding: "utf8", timeout: 30_000 });
    say(`the window's place: ${(sized.stdout + sized.stderr).trim()}`);
    await sleep(1_500);
    const now = await place();
    say(`window ${J(now)}`);
    if (now.w !== W || now.h !== H || now.s !== 2) throw new Error(`the window isn't ${W} x ${H} at scale 2: ${J(now)}`);
    return now;
  };
  let at = await fill();

  const photographed: string[] = [];
  /** The window off the screen, dark then light. `ready` sets the scene up again after the look changed (a menu may have closed). */
  const shoot = async (name: string, ready?: () => Promise<unknown>, schemes: readonly ("dark" | "light")[] = ["dark", "light"]): Promise<void> => {
    for (const scheme of schemes) {
      await rpc.request("ui.set", { patch: { appearance: scheme } });
      await until(`the window ${scheme}`, 15_000, async () => ((await page<boolean>(`matchMedia('(prefers-color-scheme: dark)').matches === ${scheme === "dark"}`)) ? true : undefined));
      await sleep(700);
      if (ready !== undefined) await ready();
      await sleep(700);
      if (await doc("[data-moss-welcome-step]") !== undefined) throw new Error("the setup guide lies over the window");
      at = await place();
      const file = join(OUT, `${name}-${scheme}.png`);
      const p = spawnSync("screencapture", ["-x", "-t", "png", `-R${at.x},${at.y},${W},${H}`, file], { encoding: "utf8" });
      if (p.status !== 0) throw new Error(`the screen couldn't be photographed: ${p.stderr.slice(0, 200)}`);
      photographed.push(`${name}-${scheme}`);
    }
    say(`pictured ${name}`);
  };
  /** What the page says of its own places, beside a picture (points; what lies between two things is read from here, not guessed). */
  const measure = async (name: string, selector: string): Promise<void> => {
    say(`measures ${name}: ${await page<string>(`(() => { const r = (e) => { const b = e.getBoundingClientRect(), c = getComputedStyle(e); return [e.className.toString().split(' ')[0] || e.tagName, e.dataset?.unit ?? '', e.hasAttribute('data-final') ? 'final' : '', 'y ' + b.top.toFixed(1) + '..' + b.bottom.toFixed(1), 'x ' + b.left.toFixed(1) + '..' + b.right.toFixed(1), 'm ' + c.marginTop + ' ' + c.marginBottom, 'p ' + c.paddingTop + ' ' + c.paddingBottom, c.borderTopWidth !== '0px' ? 'border ' + c.borderTopColor : '', c.outlineStyle !== 'none' ? 'outline ' + c.outlineColor : '', c.backgroundColor === 'rgba(0, 0, 0, 0)' ? '' : c.backgroundColor, (e.innerText || '').slice(0, 24).replace(/\\n/g, ' ')].filter(Boolean).join(', '); }; return [...document.querySelectorAll(${J(selector)})].slice(-24).map(r).join('\\n   '); })()`)}`);
  };
  const scene = async (name: string, ms: number, fn: () => Promise<void>): Promise<void> => {
    if (ONLY.length > 0 && !ONLY.includes(name)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([fn(), new Promise<never>((_, bad) => { timer = setTimeout(() => bad(new Error(`not done within ${ms / 1000} s`)), ms); })]); }
    catch (e) {
      missed.push(`${name}: ${why(e)}`); say(`NOT PICTURED ${name}: ${why(e)}`);
      say(`what could be pressed: ${await page<string>("[...document.querySelectorAll('button, [role^=menuitem]')].filter((e) => e.getBoundingClientRect().width > 0).map((e) => (e.className + '').split(' ')[0] + ':' + (e.getAttribute('aria-label') || e.innerText || '').replace(/\\n/g, ' ').slice(0, 30)).join(' | ').slice(0, 5000)").catch(() => "?")}`);
      spawnSync("screencapture", ["-x", "-t", "png", `-R${at.x},${at.y},${W},${H}`, join(OUT, `zz-${name}.png`)]);
    } finally { clearTimeout(timer); }
    for (let i = 0; i < 3; i++) await escape().catch(() => undefined);
  };

  // ---- The sessions.
  const plugin = "moss/model-anthropic";
  const auth = await until("the provider's sign-ins", 90_000, async () => await rpc.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: plugin }).catch(() => undefined));
  await rpc.request("plugin.auth.signIn", { id: plugin, index: auth.auth.find((a) => a.method === "api-key")!.index, key: ctx.dummyKey });
  const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]!.name;
  const start = async (dir: string, prompt?: string): Promise<string> => (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/work/${dir.split("/").pop()}`, model: "anthropic/claude-opus-5-5", ...(prompt === undefined ? {} : { prompt }) }, 60_000)).session;
  const ended = (id: string, n: number, ms = 120_000) => until(`turn ${n} over`, ms, async () => ((await rpc.request<{ events: { type?: string }[] }>("session.history", { id, limit: 500 }).catch(() => ({ events: [] }))).events.filter((e) => e.type === "turn_completed").length >= n ? true : undefined));
  const send = (id: string, text: string) => rpc.request("session.send", { id, message: { text, clientMessageId: crypto.randomUUID() } }, 30_000);
  const open = async (id: string) => { await rpc.request("session.attach", { id }).catch(() => undefined); await toCodingSession(cdp, id, press); await sleep(1_500); };
  const ids = new Map<string, string>();
  for (const s of seeds) {
    const id = await start(s.root, s.phrase);
    ids.set(s.title, id);
    await ended(id, 1).catch((e: unknown) => say(`${s.title}: ${why(e)}`));
    await rpc.request("session.organize", { id, edit: { title: s.title } });
    if (s.under !== undefined) await rpc.request("session.organize", { id, edit: { under: ids.get(s.under)! } });
  }
  say(`${seeds.length} sessions made`);
  const work = await start(shop);
  await rpc.request("session.setLevel", { id: work, level: "automatic", confirmed: true }).catch((e: unknown) => say(`the level: ${why(e)}`));
  await send(work, "Bind the catalogue");
  await ended(work, 1, 180_000);
  await rpc.request("session.organize", { id: work, edit: { title: "Opening hours worked out for both floors" } });
  for (const id of ids.values()) await rpc.request("session.read", { id }).catch(() => undefined);
  await open(work);
  await end();
  say(`the sidebar: ${await page<string>("[...document.querySelectorAll('.cl-sidebar__project-name, .cl-sidebar__agent .cl-sidebar__title')].map((e) => e.innerText).join(' | ')")}`);

  if (ONLY.includes("window-languages")) {
    await scene("window-languages", 180_000, async () => {
      const frame = await until("the window root", 15_000, async () => (await docs()).find(d => d.url === "moss-core://app/"));
      try {
        await languageScenes({
          press, shoot, escape, point, page,
          ready: (selector, text) => until(selector, 15_000, () => doc(selector, text)),
          narrow: async () => {
            await cdp.send("Emulation.setDeviceMetricsOverride", { width: 760, height: H, deviceScaleFactor: 2, mobile: false }, frame.session);
            await until("narrow window", 10_000, async () => await page<number>("innerWidth") <= 760 ? true : undefined);
          },
          restore: async () => {
            await cdp.send("Emulation.clearDeviceMetricsOverride", {}, frame.session);
            await until("restored width", 10_000, async () => await page<number>("innerWidth") === W ? true : undefined);
          },
        });
      } finally { await rpc.request("ui.set", { patch: { language: "en-US" } }); }
    });
  }

  // ---- The scenes, named as the pictures they stand beside.
  const pill = (sel: string) => async () => { await escape(); await escape(); await end(); await press(sel, sel); };
  await scene("session", 120_000, async () => shoot("session", async () => { await end(); await point(".cl-conv-bot__actions"); }));
  if (ONLY.includes("send-motion")) await scene("send-motion", 150_000, async () => {
    // Hold the real send a fifth of the way through. A screen capture takes longer than the whole move.
    let n = 1;
    for (const scheme of ["dark", "light"] as const) {
      const phrase = scheme === "dark" ? "Please count the chairs again." : "How many tables do we have?";
      turns.push({ phrase, rounds: [{ text: scheme === "dark" ? "Twelve chairs." : "One long table.", pace: 0 }] });
      await shoot("send-before", async () => {
        await end();
        await page("document.querySelector('.cl-composer__field').focus()");
        await type(phrase);
      }, [scheme]);
      await page(`(() => {
        const observer = new MutationObserver(() => {
          const moves = document.getAnimations().filter(a => a.id === "code-send");
          if (!moves.length) return;
          observer.disconnect();
          for (const a of moves) { a.pause(); a.currentTime = a.effect.getTiming().duration / 5; }
        });
        observer.observe(document.querySelector(".cl-conv__column"), {childList:true, subtree:true});
        return true;
      })()`);
      await key("Enter", 13);
      await until("the send in motion", 15_000, async () => await page<boolean>('document.getAnimations().some(a => a.id === "code-send" && a.playState === "paused")') ? true : undefined);
      await shoot("send-moving", undefined, [scheme]);
      await page('document.getAnimations().filter(a => a.id === "code-send").forEach(a => a.play())');
      await ended(work, ++n);
      await shoot("send-after", undefined, [scheme]);
      const gap = await page<number>('(() => { const v = document.querySelector(".cl-conv__viewport"); return v.scrollHeight - v.clientHeight - v.scrollTop; })()');
      if (Math.abs(gap) > 1) throw new Error(`the send left ${gap}px below the view`);
    }
  });
  await end();
  await measure("the conversation's end", ".cl-conv__unit, .cl-conv__unit > *, .cl-conv__unit > * > *, .cl-conv-working, .cl-conv__column, .cl-conv__viewport, .cl-composer, .cl-composer__box");
  say(`a place for plugins under an answer: ${await page<string>("[...document.querySelectorAll('.cl-conv__extra')].slice(-1).map((e) => e.outerHTML.slice(0, 300) + ' ' + getComputedStyle(e).display).join('') + '; the end: ' + JSON.stringify([...document.querySelectorAll('.cl-conv__viewport, .cl-conv__column')].map((e) => [e.className, e.getBoundingClientRect().bottom, getComputedStyle(e).paddingBottom, e.scrollTop, e.scrollHeight, e.clientHeight]))")}`);
  await scene("session-up", 120_000, async () => shoot("session-up", async () => { await point(undefined); await page("(() => { const v = document.querySelector('.cl-conv__viewport'); v.scrollTop = v.scrollHeight - v.clientHeight - 190; return true; })()"); }));
  await scene("sidebar-down", 60_000, async () => {
    await shoot("sidebar-down", () => page("(() => { const s = document.querySelector('.cl-sidebar__scroll'); s.scrollTop = 160; return s.scrollHeight; })()"));
    await page("(() => { document.querySelector('.cl-sidebar__scroll').scrollTop = 0; return true; })()");
  });
  await scene("account", 60_000, async () => shoot("account", async () => { await escape(); await press("the person's row", ".cl-sidebar__account"); }));
  const pasteEight = async () => {
    const paste = readBase64(paper);
    await page(`(() => { const d = new DataTransfer(); for (let i = 0; i < 8; i++) d.items.add(new File([Uint8Array.from(atob(${J(paste)}), (c) => c.charCodeAt(0))], 'page-' + i + '.png', { type: 'image/png' })); const f = document.querySelector('.cl-composer__field'); f.focus(); f.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: d })); return true; })()`);
  };
  await scene("box-words", 90_000, async () => {
    await pasteEight();
    await sleep(1_500);
    await type("these are from the attic. two of them were never in the catalogue, could you find out who painted them and when? the frames can stay as they are, only the glass of the last one needs a wipe before it goes up");
    await shoot("box-words", end);
  });
  for (const [name, sel] of [["menu-model", ".cl-composer__under button[aria-label^='Model:']"], ["menu-add", ".cl-composer__box button.cl-composer__icon-button[aria-haspopup=menu], .cl-composer button.cl-composer__icon-button"], ["menu-folder", "button[data-place=folder]"], ["menu-environment", "button[data-place=environment]"], ["menu-branch", "button[data-place=branch]"], ["menu-level", ".cl-composer__level button.cl-composer__pill"], ["context", ".cl-composer__meter"]] as const) {
    await scene(name, 60_000, async () => shoot(name, pill(sel)));
  }
  await scene("menu-effort", 60_000, async () => shoot("menu-effort", async () => { await pill(".cl-composer__under button[aria-label^='Model:']")(); await press("Effort", "[data-menu-item]", "Effort"); }));
  await scene("menu-more-models", 60_000, async () => shoot("menu-more-models", async () => { await pill(".cl-composer__under button[aria-label^='Model:']")(); await press("More models", "[role=menuitem]", "More models"); }, ["dark"]));
  await page("(() => { document.querySelectorAll('.cl-composer__remove').forEach((e) => e.click()); const f = document.querySelector('.cl-composer__field'); f.focus(); f.select(); return true; })()");
  await key("Backspace", 8);
  await scene("slash", 60_000, async () => { await page("document.querySelector('.cl-composer__field').focus()"); await type("/"); await shoot("slash", end); await key("Backspace", 8); });
  const dots = async () => { await escape(); await point(".cl-sidebar__row[aria-current]"); await press("the session's menu", `[data-session-menu="${work}"]`); };
  await scene("menu-session", 60_000, async () => shoot("menu-session", dots));
  await scene("menu-session-more", 60_000, async () => shoot("menu-session-more", async () => { await dots(); await press("More", "[data-menu-item=more]"); await press("Nest under", "[data-menu-item=under]"); }));

  const panel = "button.cl-panel-toggle[aria-label=Panel]";
  if (ONLY.includes("bedrock")) await scene("bedrock", 120_000, async () => (await import("./bedrock-scene")).bedrockScene({ cdp, rpc, key, press, doc, shoot, type, dummyKey: ctx.dummyKey }));
  if (ONLY.includes("whiteboard")) await scene("whiteboard", 180_000, async () => (await import("./whiteboard-scene")).whiteboardScene({ cdp, press, doc, shoot }));
  if (ONLY.includes("data-page")) await scene("data-page", 240_000, async () => (await import("./data-page-scene")).dataPageScene({
    cdp, press, doc, shoot, turns, shop, computer, ask: async (words, n) => { await send(work, words); await ended(work, n); await end(); },
    history: async () => (await rpc.request<{ events: { type: string; name?: string; callId?: string; isError?: boolean }[] }>("session.history", { id: work, limit: 500 })).events,
  }));
  await scene("panel-start", 90_000, async () => { await press("the panel", panel); await sleep(1_200); await shoot("panel-start", end); });
  await scene("panel-browser", 90_000, async () => { await press("Browser", "[data-panel-option*=browser]"); await sleep(1_500); await shoot("panel-browser", end); });
  await scene("panel-tasks", 90_000, async () => {
    await press("a new tab", ".cl-panel-tabs__new");
    await press("Background tasks", "[data-panel-option]", "Background tasks");
    await sleep(1_500);
    await shoot("panel-tasks", end);
  });
  await scene("task-open", 60_000, async () => { await press("the first task", ".cl-tasks [aria-expanded]", HELPERS[0]); await sleep(1_500); await shoot("task-open", end); });
  // One with a conversation of its own to read: a session this one starts.
  await scene("session-not-started", 120_000, async () => {
    await send(work, "Please make a separate list of the maps.");
    await until("the refused start", 90_000, () => doc(".cl-conv-tools__sentence", "Couldn't start a session"));
    await shoot("session-not-started", end);
  });
  await scene("agent-transcript", 150_000, async () => {
    await send(work, "let somebody press the leaves meanwhile");
    await until("its row", 90_000, () => doc(".cl-tasks__toggle", PRESSER)).catch(async (e: unknown) => {
      const { events } = await rpc.request<{ events: unknown[] }>("session.history", { id: work, limit: 500 });
      say(`what the start came to: ${events.map((x) => J(x)).filter((x) => /session/i.test(x.replace(/"(sessionId|threadId)":"[^"]*"/g, ""))).slice(-4).join(" ~ ").slice(0, 3_000)}`);
      say(`its tasks: ${J(await rpc.request("session.tasks", { id: work })).slice(0, 2_500)}`);
      throw e;
    });
    await sleep(12_000);
    await press("its row", ".cl-tasks__toggle", PRESSER);
    await sleep(1_000);
    await shoot("task-session-open", end, ["dark"]);
    await press("its transcript", ".cl-tasks__link", "transcript");
    await sleep(2_500);
    await shoot("agent-transcript", end);
  });
  await scene("side-chat", 120_000, async () => {
    const id = (await rpc.request<{ id: string }>("session.sideChat", { id: work }, 60_000)).id;
    await send(id, "which of the atlases is the oldest?");
    await ended(id, 1, 60_000);
    await press("a new tab", ".cl-panel-tabs__new");
    await press("Side chat", "[data-panel-option=side-chat]");
    await point(".cl-composer__box");
    await sleep(2_500);
    await shoot("side-chats", end); await press("the chat", ".cl-side__row"); await sleep(2_000);
    await shoot("side-chat", end);
  });
  // Off the +, whose menu comes to a pointer that rests on it.
  await scene("new-tab-menu", 60_000, async () => { await point(".cl-panel-tabs__new"); await sleep(900); await shoot("new-tab-menu", async () => { await point(".cl-composer__box"); await sleep(500); await point(".cl-panel-tabs__new"); await sleep(600); }, ["dark"]); await point(".cl-composer__box"); await sleep(500); });
  await scene("panel-close", 30_000, async () => press("the panel again", `${panel}[aria-pressed=true]`));
  await scene("overview", 90_000, async () => { await press("the session's column", "button.cl-panel-toggle[aria-label=Session]"); await sleep(1_500); await shoot("overview", end); await press("it again", "button.cl-panel-toggle[aria-label=Session]"); });

  await scene("steps", 180_000, async () => {
    await send(work, "Write the shelf rule down");
    await ended(work, 2, 90_000);
    await sleep(1_500);
    await end();
    await shoot("answer-code", end);
    await page("(() => { const u = [...document.querySelectorAll('.cl-conv-tools__summary')].pop(); u.click(); return true; })()"); await sleep(600);
    const top = () => page("(() => { const u = [...document.querySelectorAll('.cl-conv-tools')].pop(), v = document.querySelector('.cl-conv__viewport'); v.scrollTop += u.getBoundingClientRect().top - v.getBoundingClientRect().top - 300; return true; })()");
    await shoot("steps", top);
    await page("(() => { const u = [...document.querySelectorAll('.cl-conv-tools')].pop(); u.querySelector('.cl-conv-call__toggle').click(); return true; })()"); await sleep(600);
    await shoot("step-command", top);
    await measure("an opened command", ".cl-conv-call__body, .cl-conv-shell, .cl-conv-shell *");
  });
  // One session writes to two others: its steps, one with a line for the person and one without, and the message where it arrived.
  await scene("between-sessions", 240_000, async () => {
    const from = ids.get("Bee boxes drawn where they stand")!, gates = ids.get("Numbers for the five gates")!, trees = ids.get("Plum trees along the brook")!, well = ids.get("A well that is only on one map")!;
    turns.push(
      { phrase: "tell the others where the bees are", rounds: [
        { text: "I look at the drawing once more, then both of them hear it.", calls: [bash("ls", "See the drawing"),
          { tool: "SendMessage", input: { to: gates, summary: "Gate 3 stays shut until the bees have swarmed", message: "Four of the nine bee boxes stand right behind gate 3, and they swarm in May. Please mark that gate as shut on your sheet until then, and send everybody through gate 4." } },
          { tool: "SendMessage", input: { to: trees, message: "The bee boxes are drawn now: five of them stand between the plum trees at the brook, so leave two steps of room around each." } }], pace: 0 },
        { text: "One more has to hear it, since the old map leads straight past the boxes.", calls: [{ tool: "SendMessage", input: { to: well, summary: "Nobody digs near the brook in May", message: "Please look for the well from the other side: the way past the brook is closed in May because of the bees." } }], pace: 0 },
        { text: "All of them know it now. Gate 3 is marked as shut, and around the boxes at the brook there are two steps of room.", pace: 0 },
      ] },
      { phrase: "Please mark that gate as shut on your sheet", rounds: [{ text: "**Gate 3 is marked as shut until the end of May.** The arrow at the fork points to gate 4 now, and the number on the sheet has a small bee beside it.", pace: 0 }] },
      { phrase: "look for the well from the other side", rounds: [{ text: "I start from the mill then.", pace: 0 }] },
      { phrase: "leave two steps of room around each", rounds: [{ text: "There are two steps of room around all five.", pace: 0 }] },
    );
    await rpc.request("session.setLevel", { id: from, level: "automatic", confirmed: true });
    await send(from, "Please tell the others where the bees are.");
    await ended(from, 2); await ended(gates, 2);
    await open(from);
    await page("(() => { [...document.querySelectorAll('.cl-conv-tools__summary')].find((e) => e.innerText.includes('2 times')).click(); return true; })()"); await sleep(600);
    await until("its step", 15_000, () => doc(".cl-conv-call", "Gate 3 stays shut until the bees have swarmed"));
    await until("the step without a line", 15_000, () => doc(".cl-conv-call", "The bee boxes are drawn now"));
    await shoot("message-sent", end);
    await open(gates);
    await until("the message's row", 15_000, () => doc(".cl-conv-folded__row", "Gate 3 stays shut until the bees have swarmed"));
    await shoot("message-received", end);
  });
  await scene("panel-changes", 120_000, async () => { await press("Changes", "button.cl-panel-toggle[aria-label=Changes]"); await point(".cl-composer__box"); await sleep(3_000); await shoot("panel-changes", end); await press("the panel", `${panel}[aria-pressed=true]`); });
  // As many pictures as one message takes, sent as the person sends them: they stand over its words, and the agent answers.
  await scene("pictures-sent", 120_000, async () => {
    const turns = async () => (await rpc.request<{ events: { type?: string }[] }>("session.history", { id: work, limit: 500 })).events.filter((e) => e.type === "turn_completed").length, before = await turns();
    await pasteEight();
    await sleep(1_500);
    await type("these eight are all there is of the attic");
    await press("Send", ".cl-composer__box button[aria-label^=Send]");
    await until("eight pictures over the message", 30_000, () => doc(".cl-conv-user__images[data-count='8']"));
    await until("the answer", 60_000, async () => ((await turns()) > before ? true : undefined));
    await sleep(1_500);
    await shoot("pictures-sent", end, ["dark"]);
  });
  // A command in the background, real from end to end: its step leads to what it prints, and once it is over it is a step like any other. Once a look,
  // each in a session of its own, since it runs for twenty seconds only.
  const LINK = ".cl-conv-tools__live", CARD = ".cl-tasks__card[data-open]";
  const waits = () => page<{ words: string; link: boolean }[]>(`[...document.querySelectorAll('.cl-conv-tools')].map((e) => ({ words: e.querySelector('.cl-conv-tools__sentence')?.innerText ?? '', link: e.querySelector(${J(LINK)}) !== null }))`);
  const card = () => page<{ under: string; name: string; command: string; lines: number; seen: boolean } | null>(`(() => { const c = document.querySelector(${J(CARD)}); if (!c) return null; const b = c.getBoundingClientRect(), out = c.querySelector('.cl-tasks__output')?.innerText.trim() ?? ''; return { under: c.closest('section')?.getAttribute('aria-label') ?? '', name: c.querySelector('.cl-tasks__name')?.innerText ?? '', command: c.querySelector('.cl-tasks__command')?.innerText ?? '', lines: out === '' ? 0 : out.split('\\n').length, seen: b.width > 0 && b.top >= 0 && b.top < innerHeight }; })()`);
  const holds = (what: string, ok: boolean, saw: unknown) => { say(`${ok ? "holds" : "DOESN'T HOLD"}: ${what} (${J(saw).slice(0, 700)})`); if (!ok) throw new Error(`${what}: ${J(saw).slice(0, 250)}`); };
  const dry = async (phrase: string): Promise<string> => {
    const id = await start(shop);
    await rpc.request("session.setLevel", { id, level: "automatic", confirmed: true }).catch((e: unknown) => say(`the level: ${why(e)}`));
    await send(id, phrase);
    await open(id);
    await until("the way to what the command prints", 15_000, () => doc(LINK));
    return id;
  };
  /** One press on the step's link opens the panel at its card. */
  const toOutput = async () => {
    await press("View live output", LINK, "View live output");
    const c = await until("the command's card, unfolded, with a line of it", 10_000, async () => { const v = await card(); return v !== null && v.lines > 0 ? v : undefined; });
    holds("the press opened that very command", c.seen && c.name === "Wait for the pages to dry" && c.command.startsWith("$ for i in $(seq 1 ") && c.under.startsWith("Running"), c);
    return c;
  };
  const over = async () => {
    await until("the command's end", 50_000, async () => ((await waits()).some((s) => s.link) ? undefined : true));
    await sleep(2_500);
    const steps = await waits(), c = await card();
    holds("the step reads in the agent's own words, with no link", steps.some((s) => s.words === "Wait for the pages to dry") && steps.every((s) => !s.link && !s.words.startsWith("Waiting for")), steps);
    holds("its card stays in sight, among the finished, with all it printed", c !== null && c.seen && c.under.startsWith("Finished") && c.lines >= 20, c);
  };
  for (const scheme of ["dark", "light"] as const) {
    await scene("live-output", 150_000, async () => {
      await rpc.request("ui.set", { patch: { appearance: scheme } });
      const id = await dry("Dry the last pages");
      const steps = await waits();
      holds("the step says what it waits for, beside its link", steps.filter((s) => s.link).map((s) => s.words).join() === "Waiting for the pages to dry", steps);
      await shoot("live-output-step", end, [scheme]);
      const first = await toOutput();
      const later = await until("two more lines while it stands open", 6_000, async () => { const v = await card(); return v !== null && v.lines >= first.lines + 2 ? v : undefined; });
      holds("two lines came while it stood open", later.under.startsWith("Running"), [first.lines, later.lines]);
      await shoot("live-output-open", end, [scheme]);
      await over();
      say(`its tasks: ${J(await rpc.request("session.tasks", { id })).slice(0, 700)}`);
      await shoot("live-output-over", end, [scheme]);
    });
  }
  await scene("live-output-reloaded", 180_000, async () => {
    await dry("Dry the thick pages");
    // (Its page is drawn inside the window's own document: that one is loaded again, as the app does it.)
    let top = main.session;
    for (let up = cdp.frames.get(top)?.parent; up !== undefined; up = cdp.frames.get(top)?.parent) top = up;
    await page("(window.wasHere = true)");
    await cdp.send("Page.reload", { ignoreCache: true }, top);
    main = await until("the window's page again, a new one", 60_000, async () => {
      const d = await doc(".cl-window");
      return d !== undefined && await cdp.evaluate(d.session, "window.wasHere === undefined").catch(() => false) === true ? d : undefined;
    });
    say("the window's page was loaded anew");
    await until("the step's link after the reload", 20_000, () => doc(LINK));
    const steps = await waits();
    holds("after the reload the step still waits, beside its link", steps.filter((s) => s.link).map((s) => s.words).join() === "Waiting for the pages to dry", steps);
    await toOutput();
    await shoot("live-output-reloaded", end);
    await over();
  });
  if (await doc(`${panel}[aria-pressed=true]`) !== undefined) await press("the panel", `${panel}[aria-pressed=true]`);
  for (const [name, label, ready] of [["new-session", "New session", ".cv-start__field"], ["projects", "Projects", undefined], ["library", "Library", undefined], ["plugins", "Plugins", undefined], ["routines", "Routines", undefined]] as const) {
    await scene(name, 90_000, async () => { await press(label, ".cl-sidebar__action", label); if (ready !== undefined) await until(label, 20_000, () => doc(ready)); await sleep(2_500); await shoot(name, () => point(undefined)); });
  }
  await scene("projects-list", 120_000, async () => {
    const computerRoot = (dir: string) => `home/${computer}/work/${dir.split("/").pop()}`;
    for (const [name, dir] of [["The tower's clock", tower], ["Maps of the valley", map], ["Ink and paper", draw]] as const) await rpc.request("projects.create", { name, backend: "moss-code", computer, root: computerRoot(dir), model: "anthropic/claude-opus-5-5" }, 60_000);
    await press("Projects", ".cl-sidebar__action", "Projects");
    await until("the projects", 30_000, () => doc(".cv-projects__card"));
    await sleep(2_500);
    await shoot("projects-list", () => point(undefined));
  });
  await scene("projects-menu", 60_000, async () => shoot("projects-menu", async () => { await escape(); await press("a project's menu", ".cv-projects__card .cv-start__icon[aria-haspopup=menu]"); }));
  await scene("projects-sort", 60_000, async () => shoot("projects-sort", async () => { await escape(); await press("the order", ".cv-projects button[aria-haspopup=menu][aria-label^='Order:'], button[aria-haspopup=menu][aria-label^='Order:']"); }));
  await scene("projects-new", 60_000, async () => { await escape(); await press("New project", ".cv-projects button, .cl-page__head button", "New project"); await sleep(1_500); await shoot("projects-new"); await escape(); });
  await scene("new-session-folder", 60_000, async () => { await press("New session", ".cl-sidebar__action", "New session"); await sleep(1_500); await shoot("new-session-folder", async () => { await escape(); await press("the folder", "[data-start=folder]"); }, ["dark"]); });
  await scene("search", 60_000, async () => { await open(ids.get("Wicks and oil for the year")!); await shoot("search", async () => { await escape(); await press("Search", ".cl-sidebar__action", "Search"); await sleep(800); }); });
  if (ONLY.includes("attached-pointer")) await scene("attached-pointer", 90_000, async () => (await import("./attached-pointer-scene")).attachedPointerScene({
    key, press, shoot, doc, until,
    read: async () => (await rpc.request<{ computers: { self: boolean; entries: { id: string; value?: unknown }[] }[] }>("settings.list", {})).computers.find((c) => c.self)?.entries ?? [],
  }));
  await scene("settings", 60_000, async () => shoot("settings", async () => { await escape(); await escape(); await key(",", 188, 4); if (await doc(".cl-settings") === undefined) { await press("the person's row", ".cl-sidebar__account"); await press("Settings", "[data-menu-item=settings]"); } await until("Settings", 15_000, () => doc(".cl-settings")); await sleep(1_200); }));
  await scene("languages", 60_000, async () => { await escape(); await page("document.querySelector('.cl-settings__close')?.click()"); await sleep(500); await shoot("languages", async () => { await escape(); await press("the person's row", ".cl-sidebar__account"); await press("Language", "[data-menu-item=language]"); await sleep(800); }, ["dark"]); });
  await scene("chat-start", 60_000, async () => { await escape(); await escape(); await press("the chat side", ".cl-sidebar__switch-option[aria-pressed=false]"); await sleep(1_500); await shoot("chat-start", () => point(undefined)); });

  await scene("private-start", 60_000, async () => { await press("Private", ".cv-start__pill", "Private"); await sleep(800); await shoot("private-start", () => point(undefined)); });
  await scene("private-chat", 120_000, async () => {
    await page("document.querySelector('.cv-start__field')?.focus()");
    await type("what do the herons eat in the cold months?");
    await press("Send", ".cv-start button[aria-label^=Send], .cv-start__send");
    await until("its answer", 60_000, () => doc(".cl-conv-bot"));
    await until("the end of its turn", 30_000, async () => (await doc("[data-place=main] button[aria-label^=Stop]") === undefined ? true : undefined));
    await sleep(2_500);
    await shoot("private-chat", end);
  });

  // The cards last: one that waits is shown over every other page.
  await escape(); await escape();
  if (await doc(".cl-sidebar__switch-option[aria-pressed=false][aria-label^=Code]") !== undefined) await press("the code side", ".cl-sidebar__switch-option[aria-label^=Code]");
  await scene("question", 120_000, async () => { await open(work); await send(work, "which day should the story hour be?"); await until("the question", 60_000, () => doc(".cl-conv-ask, .cl-conv-question")); await sleep(1_500); await shoot("question", end); });
  await scene("question-answered", 60_000, async () => {
    await press("the first answer", ".cl-conv-ask__option", "Wednesday, with two groups");
    await press("one of the second", ".cl-conv-ask__option", "The big picture book");
    await press("Send all", ".cl-conv-ask button", "Send all");
    await until("the answers", 20_000, () => doc(".cl-conv-answered__row"));
    await sleep(2_500);
    await shoot("question-answered", end);
  });
  await scene("permission", 120_000, async () => {
    const id = await start(tower);
    await rpc.request("session.setLevel", { id, level: "ask" }).catch((e: unknown) => say(`the level: ${why(e)}`));
    await send(id, "please put a reading list in my home folder");
    await open(id);
    await until("the card", 60_000, async () => ((await docs()).some((d) => d.url.startsWith("moss-sealed://card/")) ? true : undefined));
    await sleep(2_500);
    await shoot("permission", () => point(undefined));
  });

  // A downloaded update, on the app's own seam for one (update-row-step.ts): the app is opened again with a feed of the run's own.
  await scene("update-row", 240_000, async () => {
    mkdirSync(join(ctx.root, "feed"), { recursive: true });
    const feed = writeFeed(join(ctx.root, "feed")), served = await serveFeed(feed.dir);
    try {
      process.env.PROBE_APP_ENV = J({ MOSS_TEST_UPDATE_FEED_URL: served.url, MOSS_TEST_UPDATE_FEED_KEY: feed.key, MOSS_TEST_UPDATE_INSTALLS_NOTHING: "1", MOSS_TEST_IDLE_SECONDS: "0" });
      await ctx.again.closeApp((p) => p.kill("SIGTERM"));
      ({ cdp, rpc } = await ctx.again.openApp());
      main = await until("the window's page again", 90_000, () => doc(".cl-window"));
      at = await fill();
      await until("the row", 120_000, () => doc(".cl-sidebar__update"));
      await sleep(2_500);
      await shoot("update-row", () => point(undefined));
    } finally { await served.close(); }
  });

  await rpc.request("ui.set", { patch: { appearance: "system" } }).catch(() => undefined);
  say(`pictures (${photographed.length}): ${photographed.join(" ")}`);
  model.stop();
  if (missed.length > 0) throw new Error(`not pictured: ${missed.join("; ")}`);
}

/** A small picture's bytes, for the box. */
function readBase64(file: string): string {
  const small = `${file}.small.png`;
  spawnSync("sips", ["-Z", "600", file, "--out", small], { stdio: "ignore" });
  return readFileSync(small).toString("base64");
}
