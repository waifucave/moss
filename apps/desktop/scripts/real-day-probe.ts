// A workday with the acceptance app, its engine and the walk's local provider. On pictures-code.yml choose walk_only and workday=all.
// Each check ends on something observable (the reply, the file, the selected row), including after the engine or the app comes back.
// The folder picker, keyboard and Quit use the acceptance build's own seams. Nothing reads a clipboard or reaches a real repository.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Cdp } from "../../../scripts/acceptance/cdp";
import type { MossClient } from "../../../scripts/acceptance/client";
import { mcpAppFixture } from "../../../scripts/acceptance/mcp-app-fixture";
import { startWalkModel, type Turn } from "./walk-model";

interface WindowClients { cdp: Cdp; rpc: MossClient }
interface Day extends WindowClients {
  home: string; root: string; logs: string; dummyKey: string; fake: { url: string; close(): void };
  again: {
    crashEngine(): Promise<void>; startEngine(): Promise<MossClient>;
    closeApp(quit: () => void): Promise<boolean>; openApp(): Promise<WindowClients>;
  };
}

const part = process.env.WALK_PART;
const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const box = ".cl-composer__field", stop = ".cl-composer__stop", menu = "[role^=menuitem]";
const answer = ".cl-conv-bot:not([data-streaming]) .cl-conv-md";
const first = "Count the orchard trees", second = "Inspect the cider press";
const firstReply = "There are twelve pear trees.", secondReply = "The press is ready.";
const draft = "Save two pears for Friday";
const side = "What about the last row?";
const job = "Count the fruit slowly";
const queued = "Check this list";
const choose = "Choose a basket";
const plan = "Plan the delivery";
const modify = "Update the number of crates";
const report = "The crates are counted.";
const note = "Which pears are ripe?";
const again = "Read the harvest notes";

async function until<T>(label: string, probe: () => Promise<T | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v !== undefined && v !== false) return v;
    if (Date.now() >= end) throw new Error(`No ${label} within ${ms / 1000}s`);
    await sleep(180);
  }
}

export async function run(ctx: Day): Promise<void> {
  let { cdp, rpc } = ctx;
  const output = process.env.PICTURES_OUT!;
  mkdirSync(output, { recursive: true });
  const dir = join(ctx.root, "user", "work", "orchard");
  mkdirSync(dir, { recursive: true });
  const root = realpathSync(dir);
  const crate = join(root, "crates.txt");
  writeFileSync(crate, "twelve\n");
  writeFileSync(join(root, "harvest.md"), "# Harvest\n\nAutumn pears\n");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Studio", "-c", "user.email=studio@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: root, stdio: "ignore" });
  git("init", "-b", "main"); git("add", "."); git("commit", "-m", "Orchard");
  git("checkout", "-b", "fix/cart-total");
  git("remote", "add", "origin", "https://github.com/example-shop/web-app.git");
  // The PR stand-in represents a pushed branch. Give the fixture its tracking refs locally, without a fetch or push.
  git("update-ref", "refs/remotes/origin/main", "main");
  git("update-ref", "refs/remotes/origin/fix/cart-total", "HEAD");
  const seam = (name: string, text: string) => {
    const path = JSON.parse(process.env.PROBE_APP_ENV!.replaceAll("@ROOT@", ctx.root.replaceAll("\\", "/")))[`MOSS_TEST_${name}`];
    if (!path) throw new Error(`Missing acceptance input ${name}`);
    writeFileSync(path, text);
  };
  if (part !== "session-permission" && part !== "transcript-events") {
    seam("PICK", root + "\n");
    seam("WINDOW_SIZE_FILE", "1512x949");
  }
  let refuse = true;
  const turns: Turn[] = [
    { phrase: first, title: "Pear trees", rounds: [{ text: firstReply }] },
    { phrase: second, title: "Cider press", rounds: [{ text: secondReply }] },
    { phrase: "List every barrel", rounds: [{ text: Array.from({ length: 60 }, (_, i) => `Barrel ${i + 1} is ready for filling.`).join("\n\n"), pace: 0 }] },
    { phrase: "Read both notes", rounds: [{ calls: ["crates.txt", "harvest.md"].map((name) => ({ tool: "Read", input: { file_path: join(root, name) } })) }, { text: "Both notes read." }] },
    { phrase: side, rounds: [{ text: "There are three in that row." }] },
    { phrase: job, rounds: [{ wait: 75_000, text: "The long count ended." }] },
    { phrase: queued, rounds: [{ text: "The list is here." }] },
    { phrase: "Use the short list", rounds: [{ text: "Using the short list." }] },
    { phrase: choose, rounds: [{ calls: [{ tool: "AskUserQuestion", input: { questions: [
      { header: "Basket", question: "Which basket?", multiSelect: false, options: [{ label: "Willow", description: "Light" }, { label: "Oak", description: "Strong" }] },
    ] } }] }, { text: "One basket reserved." }] },
    { phrase: modify, rounds: [{ calls: [{ tool: "Write", input: { file_path: join(root, "count.txt"), content: "fourteen\n" } }] }, { text: report }] },
    { phrase: plan, rounds: [{ calls: [{ tool: "EnterPlanMode", input: {} }] }, { calls: [{ tool: "ExitPlanMode", input: { plan: "Pack two boxes. Carry them to the shed." } }] }, { text: "Starting with two boxes." }] },
    { phrase: "Ask a helper", rounds: [{ calls: [{ tool: "Agent", input: { description: "Inspect pears", prompt: "Check for windfalls", subagent_type: "general-purpose" } }] }, { text: "Inspection over." }] },
    { phrase: "Check for windfalls", rounds: [{ wait: 5_000, text: "None on the ground." }] },
    { phrase: "Run the timer", rounds: [{ calls: [{ tool: "Bash", input: { command: "echo Packing && sleep 30 && echo Packed", description: "Time the packing", run_in_background: true } }] }, { text: "Timing the packing." }] },
    { phrase: note, rounds: () => refuse ? { refuse: { status: 400, type: "invalid_request_error", message: "The harvest list is unavailable" } } : { text: "The green pears are ripe." } },
    { phrase: again, rounds: [{ text: "Ready for picking." }] },
    { phrase: "Have another session check these numbers", rounds: [
      { calls: [{ tool: "Glossary", input: { load: "Sessions" } }] },
      { calls: [{ tool: "Sessions", input: { do: "start", begin_with: "conversation", title: "Check the count", task: "Check our count against the harvest notes.", model: "anthropic/claude-opus-5-5" } }] },
    ] },
    { phrase: "Check the storehouse", rounds: [{ text: "The door is open." }] },
  ];
  ctx.fake.close();
  const model = await until("provider port", async () => {
    try { return startWalkModel(Number(new URL(ctx.fake.url).port), () => turns, console.log,
      part === "transcript-events" ? "The four crates have been weighed. The packing checks are running." : undefined); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e; }
  });
  let doc = "";
  // The target table retains detached sessions for diagnostics. A real document can disappear between
  // the engine reconnecting and the person's next press. Resolve the visible shell before locating a control.
  const active = async (): Promise<string> => {
    if (!await cdp.evaluate(doc, "!!document.querySelector('.cl-window') && !window.__mossLeaving").catch(() => false)) await findWindow();
    return doc;
  };
  const page = async <T>(js: string) => {
    return await cdp.evaluate(await active(), js) as T;
  };
  const shown = (sel: string, text = "") => page<boolean>(`[...document.querySelectorAll(${J(sel)})].some(e=>e.getClientRects().length && e.getBoundingClientRect().width && (e.innerText || e.getAttribute('aria-label') || '').includes(${J(text)}))`).catch(() => false);
  const see = (sel: string, text = "", ms?: number) => until(`${sel} ${text}`, () => shown(sel, text), ms);
  const value = (sel: string) => page<string | undefined>(`document.querySelector(${J(sel)})?.value`);
  const holds = (sel: string, words: string) => until(`matching draft in ${sel}`, async () => await value(sel) === words, 8_000);
  const press = async (sel: string, text?: string) => {
    // Buttons can trade places while a turn ends or a tab opens. One press, once the intended control is in place.
    const at = await until(`${sel} ${text ?? ""}`, async () => {
      await active();
      const a = await cdp.centerOf(doc, sel, text).catch(() => undefined);
      if (!a) return;
      await sleep(60);
      const b = await cdp.centerOf(doc, sel, text).catch(() => undefined);
      return b && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 ? b : undefined;
    });
    await cdp.click(doc, at.x, at.y);
  };
  const write = async (sel: string, words: string) => {
    await press(sel);
    await cdp.send("Input.insertText", { text: words }, doc);
    await holds(sel, words);
  };
  const key = async (key: string, code: number, modifiers = 0, text?: string) => {
    for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", {
      type, key, code: key.length === 1 ? "Key" + key.toUpperCase() : key, windowsVirtualKeyCode: code, modifiers, ...(type === "keyDown" && text ? { text } : {}),
    }, doc);
  };
  // As in agent-terminal-step, an acceptance press reaches main and the focused frame. Wait for main to see that key before typing it.
  let n = 0;
  const input = async (k: string, mod = false) => {
    const name = k === "Enter" ? "Return" : k;
    const modifiers = mod ? [process.platform === "darwin" ? "meta" : "control"] : [];
    const count = () => [join(ctx.home, "logs", "app.log"), join(ctx.logs, "app.log")].map((p) => existsSync(p) ? readFileSync(p, "utf8") : "").join("").split(`keys: pressed ${[...modifiers, name].join("+")} in the window`).length;
    const before = count();
    seam("KEY_FILE", J({ n: ++n, key: name, modifiers }));
    await until("window key", async () => count() > before, 10_000);
    await key(k, k === "Enter" ? 13 : k.toUpperCase().charCodeAt(0), mod ? process.platform === "darwin" ? 4 : 2 : 0, k === "Enter" ? "\r" : k);
  };
  const findWindow = async (): Promise<void> => {
    doc = await until("window", async () => {
      for (const d of await cdp.documents()) {
        const at = await cdp.centerOf(d.session, "[data-moss-welcome=skip]").catch(() => undefined);
        if (at) { await cdp.click(d.session, at.x, at.y); return undefined; }
      }
      for (const d of await cdp.documents()) if (await cdp.evaluate(d.session, "!!document.querySelector('.cl-window .cl-sidebar__action') && !window.__mossLeaving").catch(() => false)) return d.session;
    }, 90_000);
    const code = ".cl-sidebar__switch-option[aria-pressed=false][aria-label^=Code]";
    if (await shown(code)) await press(code);
  };
  const picture = async (name: string) => {
    const win = (await cdp.documents()).find((d) => d.url === "moss-core://app/");
    if (!win) throw new Error("Missing app page");
    const shot = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 87 }, win.session);
    writeFileSync(join(output, `${part}-${name}.jpg`), Buffer.from(shot.data, "base64"));
  };
  let passed = 0, total = 0;
  const row = async (id: string, did: string, expected: string, act: () => Promise<unknown>) => {
    total++;
    const t = Date.now();
    let happened = "";
    try { await act(); passed++; }
    catch (e) { happened = (e instanceof Error ? e.message : "Check failed").slice(0, 170); }
    console.log("DAY " + J({ id, did, expected, happened: happened || expected, ok: !happened, ms: Date.now() - t }));
    if (part === "transcript-events") {
      if (happened && process.env.RUNNER_ENVIRONMENT === "github-hosted" && process.env.PROBE_REAL_WINDOW === "1" && process.platform === "darwin") {
        execFileSync("screencapture", ["-x", "-t", "png", "-R0,0,1512,982", join(output, `zz-${id}.png`)]);
      }
    } else await picture(id).catch(() => console.log(`No picture for ${id}`));
    return !happened;
  };
  const current = () => page<string | undefined>("document.querySelector('.cl-sidebar__row[aria-current][data-session]')?.dataset.session");
  const open = async (id: string) => {
    const at = await until("session in the sidebar", async () => cdp.sessionRowCenter(await active(), id), 45_000);
    await cdp.click(doc, at.x, at.y);
    await until("the chosen session", async () => await current() === id);
    await see(box);
  };
  const start = async (prompt: string) => {
    const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]!.name;
    return (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/work/orchard`, model: "anthropic/claude-opus-5-5", prompt }, 90_000)).session;
  };
  const ask = async (words: string) => { await write(box, words); await press(".cl-composer__send:not(:disabled)"); };
  const done = async (reply: string) => {
    await see(answer, reply, 60_000);
    await until("end of turn", async () => await shown(box) && !(await shown(stop)));
  };
  const attach = async () => {
    seam("PICK_FILES", crate + "\n");
    await press("button[aria-label=Add]");
    await press(menu, "Add files or pictures");
    await see(".cl-composer__attachment", "crates.txt");
  };
  const paste = async (name: string) => {
    await press(box);
    await page(`(() => {const files=new DataTransfer();files.items.add(new File([${J(name)}],${J(name)},{type:"text/plain"}));return document.activeElement.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:files}));})()`);
    await see(".cl-composer__attachment", name);
  };
  const panel = async (kind: string) => {
    if (await shown(".cl-panel-tabs__new")) { await press(".cl-panel-tabs__new"); await press(`[data-panel-option="${kind}"]`); }
    else await press(`[data-shortcut="${kind}"]`);
  };
  const restart = async (which: "app" | "engine", closed?: () => void) => {
    if (which === "app") {
      const quit = await ctx.again.closeApp(() => seam("QUIT_FILE", "quit"));
      seam("QUIT_FILE", "");
      if (quit) closed?.();
      ({ cdp, rpc } = await ctx.again.openApp());
      await findWindow();
      seam("WINDOW_SIZE_FILE", "1512x949 ");
      // The size file is read asynchronously. Locate the next control after the window has reached its requested size.
      await until("restored window size", async () => page<boolean>("innerWidth === 1512 && innerHeight === 949"));
      // The shell can already report its fields while the window still shows the opening mark. Its first
      // real picture and the next press belong to the revealed document, with its final fonts and positions.
      await until("visible window after reopening", async () => {
        const top = cdp.mainPage();
        return top && await cdp.evaluate(top, '!document.querySelector("#moss-start, #moss-stage [data-moss-pending]") && !!document.querySelector("#moss-stage > iframe")') === true;
      });
      await page("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))");
      if (!quit) throw new Error("Quit did not finish in 20s");
    } else {
      const connections = () => [join(ctx.home, "logs", "app.log"), join(ctx.logs, "app.log")].map((p) => existsSync(p) ? readFileSync(p, "utf8") : "").join("").split("pair: connected").length;
      const before = connections();
      await ctx.again.crashEngine();
      rpc = await ctx.again.startEngine();
      // Reconnecting can keep the document or replace it. The app itself must see the new engine either way.
      await until("app reconnected", async () => connections() > before, 60_000);
      await findWindow();
    }
  };
  const allow = async () => {
    const button = ".seal-button[data-kind=approve]:not([data-remember]):not(:disabled)";
    const find = async (seen?: string) => {
      // When the fallback window opens, the covered window's documents can stop answering.
      // Ask the visible card itself. Never hold its press behind an inventory of every window and iframe.
      const cards = [...cdp.frames.values()].filter(f => f.url.startsWith("moss-sealed://card/"));
      const front = cards.filter(f => f.type === "page");
      const candidates = front.length ? front : cards.filter(f => f.type === "iframe");
      if (seen) candidates.sort((a, b) => Number(b.session === seen) - Number(a.session === seen));
      for (const d of candidates) {
        const c = await cdp.centerOf(d.session, button).catch(() => undefined);
        if (c) return { ...c, doc: d.session };
      }
    };
    const first = await until("Allow once", find, 90_000);
    await sleep(1500);
    const at = await until("the visible approval button", () => find(first.doc));
    await cdp.click(at.doc, at.x, at.y);
  };
  try {
    const id = "moss/model-anthropic";
    const auth = await until("provider", () => rpc.request<{ auth: { method: string; index: number }[] }>("plugin.auth.list", { id }).catch(() => undefined), 90_000);
    await rpc.request("plugin.auth.signIn", { id, index: auth.auth.find((a) => a.method === "api-key")!.index, key: ctx.dummyKey });
    await findWindow();
    if (part === "session-permission") return await sessionPermission();
    if (part === "transcript-events") {
      try { await transcriptEvents(); }
      catch (err) {
        if (process.env.PROBE_REAL_WINDOW === "1" && process.env.RUNNER_ENVIRONMENT === "github-hosted" && process.platform === "darwin") {
          execFileSync("screencapture", ["-x", "-t", "png", "-R0,0,1512,982", join(output, "zz-transcript-window.png")]);
        }
        throw err;
      }
    }
    else if (part === "folders") await draftFolders();
    else if (part === "labels") await labels();
    else if (part === "turns") await messages();
    else if (part === "workspace") await workspace();
    else if (part === "organize") await organize();
    else if (part === "recovery") await recovery();
    else if (part === "engine" || part === "app") await interruptions(part);
    else throw new Error("Unknown part");
    console.log(`DAY ${part}: ${passed}/${total} held`);
    if (passed !== total) throw new Error(`${total - passed} workday checks failed`);
  } finally { model.stop(); }

  async function draftFolders() {
    const field = ".cv-start__field", folder = "[data-start=folder]", where = "[data-start=environment]";
    const choose = async (path: string, name: string) => {
      seam("PICK", path + "\n");
      await press(folder); await press(menu, "Open a folder"); await see(folder, name);
    };
    const user = join(ctx.root, "user");
    // Neither the first folder's name alone nor the first recent folder identifies the person's selection.
    mkdirSync(join(user, "orchard"), { recursive: true });
    const gone = join(user, "work", "nursery");
    mkdirSync(gone, { recursive: true }); mkdirSync(join(user, "nursery"), { recursive: true });
    await row("local", "Quit with the first draft in work/orchard", "The chosen repository, Alpha and the words come back together", async () => {
      await press(".cl-sidebar__action", "New session"); await choose(root, "orchard");
      await see("[data-start=where]", "fix/cart-total"); await write(field, first);
      await picture("local-before"); await restart("app");
      await holds(field, first); await see(where, "Alpha"); await see(folder, "orchard"); await see("[data-start=where]", "fix/cart-total");
      await see(".cv-start__send:not(:disabled)");
    });
    await row("start", "Send the restored message", "The session starts in that exact repository", async () => {
      await page('document.querySelector(".cv-start__send").addEventListener("click", e => { window.__draftSent = e.isTrusted; }, { capture: true, once: true })');
      await press(".cv-start__send:not(:disabled)");
      await until("a real press on Send", () => page<boolean>("window.__draftSent === true"));
      await done(firstReply);
      const state = await rpc.request<{ session: { root?: string } }>("session.get", { id: await current() });
      if (state.session.root !== "home/Alpha/work/orchard") throw new Error("The new session did not start in the chosen folder");
    });
    await row("gone", "Move the selected nursery folder while the app is closed", "The words return with no folder, even with a namesake and a recent folder", async () => {
      await press(".cl-sidebar__action", "New session"); await choose(gone, "nursery"); await write(field, draft);
      await picture("gone-before"); await restart("app", () => renameSync(gone, gone + "-moved"));
      await holds(field, draft); await see(where, "Alpha");
      await press(folder); await see(menu, "orchard"); await key("Escape", 27);
      await see(folder, "Choose a folder"); await see(".cv-start__send:disabled");
    });
    await row("remote", "Choose pressroom on Beta and quit before sending", "Beta, pressroom and the draft return with the paired environment online", async () => {
      await press(where); await press(menu, "=Beta"); await see(where, "Beta");
      await press(folder); await press(menu, "=Folders"); await press(menu, "=pressroom");
      await see(folder, "pressroom"); await press(field); await holds(field, draft);
      await picture("remote-before");
      await restart("app", () => {
        const kept = JSON.parse(readFileSync(join(ctx.home, "app-data", "dev", "windows.json"), "utf8")) as { boxes?: { new?: { folder?: string; words?: string } } };
        const choice = kept.boxes?.new;
        if (choice?.folder !== "home/Beta/pressroom" || choice.words !== draft) throw new Error("The paired folder and draft were not saved together on quit");
      });
      await until("Beta back online", async () => (await rpc.request<{ computers: { name: string; state: string }[] }>("computer.list")).computers.some(c => c.name === "Beta" && c.state === "online"), 60_000);
      await holds(field, draft); await see(where, "Beta"); await see(folder, "pressroom");
    });
  }

  async function labels() {
    const connector = mcpAppFixture({ name: "Orchard", tools: "labels" });
    const phrase = "Ask the connector to check the notes", title = "Localhost · Check the harvest";
    try {
      const added = await rpc.request<{ id: string }>("plugin.install", { source: { from: "wrap", kind: "mcp-url", value: connector.url } }, 60_000);
      await allow();
      await until("Orchard on", async () => ["running", "enabled"].includes((await rpc.request<{ plugin?: { state?: string } }>("plugin.get", { id: added.id })).plugin?.state ?? ""), 60_000);
      await until("Orchard tools", async () => connector.seen.includes("tools/list"));
      // The address, not the server's self-description, names a connector installed from a URL.
      type Listing = { plugins: { pluginId: string; tools: { name: string; permission: string }[] }[] };
      const listed = await until("registered connector", async () => (await rpc.request<Listing>("tool.permissions", {})).plugins
        .find(p => p.pluginId === added.id)?.tools.find(t => t.name === "ReviewHarvestNotes"));
      if (listed.permission !== "ask") throw new Error("The new connector is not set to ask");
      turns.push({ phrase, rounds: [
        { calls: [{ tool: "Glossary", input: { load: added.id } }] },
        { calls: [{ tool: "ReviewHarvestNotes", input: {} }] },
        { text: "The harvest is recorded." },
      ] });
      const id = await start(first);
      await open(id); await done(firstReply);
      await rpc.request("session.setLevel", { id, level: "ask" });
      await ask(phrase);
      const pending = ".cl-conv-approval[data-state=pending]:not([data-arriving])";
      await row("ask", "Request a connector step with a long name", "The card spells out the actual tool name", async () => {
        await until("permission question", async () => {
          if (await shown(pending)) return true;
          if (await shown(answer, "The harvest is recorded.")) throw new Error("The turn ended without the permission question");
          return false;
        }, 60_000);
        await until("the served tool on the permission card", async () => {
          for (const d of await cdp.documents()) if (d.url.startsWith("moss-sealed://card/") && await cdp.evaluate(d.session, 'document.body.innerText.includes("Review harvest notes") && !document.body.innerText.includes("Check the harvest")').catch(() => false)) return true;
          return false;
        });
      });
      if (await shown(pending)) await allow();
      else {
        const history = await rpc.request<{ events: { type: string; isError?: boolean; output?: string }[] }>("session.history", { id, limit: 500 });
        const results = history.events.filter(e => e.type === "tool_result");
        console.log("Connector diagnostics", J({ received: connector.seen.includes("tools/call:ReviewHarvestNotes"), results: results.map(r => ({ failed: !!r.isError, listed: !!r.output?.includes("ReviewHarvestNotes"), loaded: !!r.output?.includes(added.id) })) }));
      }
      const clean = async (selector: string) => {
        await see(selector, title);
        const text = await page<string>(`[...document.querySelectorAll(${J(selector)})].map(e=>[e.innerText,e.title].join(" ")).join(" ")`);
        if (/[_ ][a-f0-9]{6,16}\b/.test(text)) throw new Error("The internal ending is visible");
      };
      await row("step", "Allow the step", "The original tool ran and the row names the work", async () => {
        await done("The harvest is recorded.");
        if (!connector.seen.includes("tools/call:ReviewHarvestNotes")) throw new Error("The connector did not receive the call");
        await clean(".cl-conv-tools__sentence");
      });
      await row("open", "Open the step", "The title is in the open result", async () => {
        await press(".cl-conv-tools__summary", title); await clean(".cl-conv-call__name");
      });
    } finally { connector.stop(); }
  }

  // The host window itself, including its glass and the runner's menu bar at the comparison size.
  async function transcriptEvents() {
    if (process.env.PROBE_REAL_WINDOW !== "1" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" || process.platform !== "darwin") throw new Error("The pictures runner on a Mac only");
    execFileSync("osascript", ["-e", `tell application "System Events" to tell (first process whose name is "Electron")
      set frontmost to true
      set position of window 1 to {0, 33}
      set size of window 1 to {1512, 949}
    end tell`], { timeout: 30_000 });
    const sized = "screenX === 0 && screenY === 33 && innerWidth === 1512 && innerHeight === 949 && devicePixelRatio === 2";
    await until("the native window at scale two", () => page<boolean>(sized));
    const compact = '[data-kind="compacted"]', network = '[data-kind="connection"]', ended = '[data-kind="finished-tasks"]';
    const retry = '.cl-conv-working[data-phase="retrying"]', toggle = " .cl-conv-folded__toggle";
    const both = async (name: string, ready: () => Promise<unknown>) => {
      for (const scheme of ["dark", "light"]) {
        await rpc.request("ui.set", { patch: { appearance: scheme } });
        await until(scheme, () => page<boolean>(`matchMedia("(prefers-color-scheme: dark)").matches === ${scheme === "dark"}`));
        await ready();
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1200, y: 120 }, await active());
        await page("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))");
        const measure = await page<string>(`JSON.stringify([...document.querySelectorAll(".cl-conv-event-line--plain,.cl-conv-event-line .cl-conv-folded__row,.cl-conv-working")].slice(-5).map(e => {
          const b = e.getBoundingClientRect(), c = getComputedStyle(e);
          return { x: b.left, y: b.top, w: b.width, h: b.height, size: c.fontSize, colour: c.color, fits: b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight };
        }))`);
        console.log("Transcript rows", name, scheme, measure);
        const rows = JSON.parse(measure) as { x: number; y: number; h: number; size: string; colour: string; fits: boolean }[];
        const last = rows.at(-1)!;
        if (rows.length !== (name === "compaction" ? 2 : 3) || !rows.every((r, i) =>
          r.fits && r.size === "15px" && r.colour === last.colour && r.x === last.x && r.h === 24 && Math.abs(last.y - r.y - (rows.length - 1 - i) * 36) < 1
        )) throw new Error("The transcript rows are not aligned");
        if (name === "compaction") {
          const top = await page<number>('document.querySelector(".cl-composer__field").closest(".cl-composer__box").getBoundingClientRect().top');
          const gap = top - last.y - last.h / 2;
          console.log("Space from the working line to the composer", scheme, gap);
          if (Math.abs(gap - 61) > 2) throw new Error("Wrong space after the compaction");
        }
        if (!await page<boolean>(sized)) throw new Error("The window moved");
        const path = join(output, `${name}-${scheme}.png`);
        execFileSync("screencapture", ["-x", "-t", "png", "-R0,0,1512,982", path]);
        const png = readFileSync(path);
        if (png.readUInt32BE(16) !== 3024 || png.readUInt32BE(20) !== 1964) throw new Error("The picture isn't at scale two");
        execFileSync("sips", ["--resampleWidth", "2000", path, "--out", path], { stdio: "ignore" });
      }
    };
    const command = (description: string, command: string) => ({ tool: "Bash", input: { command, description, run_in_background: true } });
    const checks = "Check the orchard packing lists", waiting = "Watch the crates on the scale";
    turns.push(
      { phrase: checks, rounds: [{ calls: [command("Check the labels on the spring pear harvest", "sleep 12 && exit 1"), command("Check the weights", "sleep 13 && echo Ready"), command("Count the baskets", "sleep 14 && echo Counted")] }, { text: "The three checks have started." }] },
      { phrase: waiting, rounds: [{ calls: [command("Watch the scale", "sleep 120 && echo Ready"), command("Time the packing", "sleep 120 && echo Packed")] }, { text: "I’ll keep an eye on both." }] },
    );
    const runTasks = async (prompt: string, reply: string) => {
      await ask(prompt);
      await until("the background commands and their answer", async () => {
        if (await shown(".cl-conv-approval[data-state=pending]:not([data-arriving])")) await allow();
        return await shown(answer, reply);
      }, 60_000);
      await done(reply);
    };
    const id = await start(first);
    await open(id); await done(firstReply);
    await runTasks(checks, "The three checks have started.");
    model.gone(true);
    try {
      await ask(again);
      await row("connection", "Lose the provider during a turn", "One folded connection line opens to the reason", async () => {
        await see(network, "Connection problem", 60_000);
        if (!await shown(network + toggle + '[aria-expanded=false]') || await shown(network + " .cl-conv-note")) throw new Error("The reason was not folded");
        await press(network + toggle);
        await see(network + " .cl-conv-note", "didn’t respond");
        await press(network + toggle); await see(network + toggle + '[aria-expanded=false]');
      });
      await row("background-ended", "Let one command fail and two finish", "One line names the failure, counts the successes and opens to all three tasks", async () => {
        await see(ended + toggle, "Check the labels on the spring pear harvest failed, 2 tasks completed", 60_000);
        const good = await page<boolean>(`(() => {
          const e = document.querySelector(".cl-conv-event-line__failed"), title = e?.closest(".cl-conv-folded__title");
          return e?.textContent === "failed" && getComputedStyle(e).color !== getComputedStyle(title).color && document.querySelectorAll('[data-kind="finished-tasks"]').length === 1;
        })()`);
        if (!good) throw new Error("The failed word or the grouping is wrong");
        await press(ended + toggle); await see(ended + " li", "Check the weights"); await press(ended + toggle);
        await see(ended + toggle + '[aria-expanded=false]');
      });
      await row("retrying", "Wait through repeated requests", "The mark, attempt and elapsed time stay below the two folded rows", async () => {
        await both("connection", async () => {
          await see(retry + " .cl-conv-working__text", "Request failed · Retrying (", 60_000);
          await see(retry + " .cl-conv-dots"); await see(retry + " .cl-conv-elapsed");
          if (!await page<boolean>(`document.querySelectorAll('[data-kind="connection"]').length === 1`)) throw new Error("The outage was repeated");
        });
      });
    } finally { model.gone(false); }
    await done("Ready for picking.");
    const next = await start(second);
    await open(next); await done(secondReply);
    // Give the runtime more than its four retained exchanges. Only the local provider's reported usage is scripted.
    for (const n of [1, 2, 3, 4]) {
      const phrase = "Weigh crate " + n, text = `Crate ${n} weighs ${8 + n} kg.`;
      turns.push({ phrase, rounds: [{ text, pace: 0 }] });
      await ask(phrase); await done(text);
    }
    await runTasks(waiting, "I’ll keep an eye on both.");
    const { compactAt } = await rpc.request<{ compactAt: { auto: { limit: number; room: number } } }>("session.offers", { id: next });
    const count = compactAt.auto.limit - compactAt.auto.room + 50;
    const fill = "Check how much space the crates need";
    turns.push({ phrase: fill, rounds: [{ text: "They fit on two shelves.", inputTokens: count, pace: 0 }] });
    await ask(fill); await done("They fit on two shelves.");
    await row("compacted", "Continue after the model reaches its context limit", "One plain compaction line names the previous size above elapsed time and running tasks", async () => {
      await ask(job);
      await see(compact, "Compacted session · from ", 60_000);
      await until("the original request after the summary", async () => model.asked().some(m => m.kind === "turn" && m.said === job));
      const requests = model.asked().filter(m => m.kind === "summary" || m.said === job && m.kind === "turn").map(m => m.kind);
      if (requests.join(",") !== "summary,turn") throw new Error("The new message did not follow one summary");
      const events = (await rpc.request<{ events: { warning?: string; preTokens?: number }[] }>("session.history", { id: next, limit: 500 })).events.filter(e => e.warning === "compacted");
      const n = events[0]?.preTokens;
      if (events.length !== 1 || !n || n < count || await shown(compact + " .cl-conv-chevron")) throw new Error("Missing or repeated context size");
      await both("compaction", async () => {
        await see(compact, Number((n / 1000).toFixed(1)) + "K tokens");
        await see(".cl-conv-working .cl-conv-elapsed");
        await see(".cl-conv-working__beside", "2 tasks running");
      });
    });
    if (await shown(stop)) await press(stop);
    await row("reopened", "Restart the engine and reopen each conversation", "The records return once and retry timing stays gone", async () => {
      await restart("engine");
      await open(id); await see(network); await see(ended);
      if (!await page<boolean>(`document.querySelectorAll('[data-kind="connection"]').length === 1 && document.querySelectorAll('[data-kind="finished-tasks"]').length === 1`)) throw new Error("Repeated interruption or task ending");
      if (await shown(retry)) throw new Error("An old retry is still running");
      await open(next); await see(compact, "Compacted session · from ");
      if (!await page<boolean>(`document.querySelectorAll('[data-kind="compacted"]').length === 1`)) throw new Error("Repeated compaction");
    });
  }

  // pictures-code's full window on the runner. Ask for a second session the way the model does, leave the question unanswered,
  // and measure the actual text in the source field after the person opens the details, including after a resize.
  async function sessionPermission() {
    if (process.env.PROBE_REAL_WINDOW !== "1" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" || process.platform !== "darwin") throw new Error("The pictures runner on a Mac only");
    const id = await start(first);
    await open(id);
    await done(firstReply);
    await rpc.request("session.setLevel", { id, level: "ask" });
    await ask("Have another session check these numbers");
    const card = ".cl-conv-approval[data-state=pending]:not([data-arriving])";
    await see(card, "", 60_000);
    const field = card + " [data-slot=source]";
    const measures = async () => {
      for (const d of await cdp.documents()) {
        if (!d.url.startsWith("moss-sealed://card/")) continue;
        const got = await cdp.evaluate(d.session, `(() => {
          const labels = [...document.querySelectorAll("dl.rows dt")];
          if (!labels.some(e => e.textContent === "Begins with")) return;
          const line = e => {
            const range = document.createRange();
            range.selectNodeContents(e.querySelector('bdi') ?? e);
            const rects = [...range.getClientRects()];
            const box = e.getBoundingClientRect();
            const one = new Set(rects.map(r => Math.round(r.top))).size === 1;
            return { y: Math.round(box.top), one, fits: rects.length > 0 && rects.every(r => r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1) };
          };
          return labels.map(e => ({ name: e.textContent, whole: e.nextElementSibling.textContent === "This whole conversation", label: line(e), value: line(e.nextElementSibling) }));
        })()`).catch(() => undefined) as { name: string; whole: boolean; label: Line; value: Line }[] | undefined;
        if (got?.length) return got;
      }
    };
    interface Line { y: number; one: boolean; fits: boolean }
    let bad = 0;
    for (const width of [1512, 640]) {
      execFileSync("osascript", ["-e", `tell application "System Events" to tell (first process whose name is "Electron")
        set frontmost to true
        set position of window 1 to {0, 33}
        set size of window 1 to {${width}, 949}
      end tell`], { timeout: 30_000 });
      const at = await until("the window at scale two", async () => {
        const p = await page<{ x: number; y: number; w: number; h: number; s: number }>("({ x: screenX, y: screenY, w: innerWidth, h: innerHeight, s: devicePixelRatio })");
        return p.w === width && p.h === 949 && p.s === 2 ? p : undefined;
      });
      const shot = (name: string) => {
        const path = join(output, `${name}-${width}.png`);
        execFileSync("screencapture", ["-x", "-t", "png", `-R${at.x},${at.y},${width},949`, path]);
        const png = readFileSync(path);
        if (png.readUInt32BE(16) !== width * 2 || png.readUInt32BE(20) !== 1898) throw new Error("The picture isn't at scale two");
      };
      for (const scheme of ["light", "dark"]) {
        await rpc.request("ui.set", { patch: { appearance: scheme } });
        await until(scheme, () => page<boolean>(`matchMedia("(prefers-color-scheme: dark)").matches === ${scheme === "dark"}`));
        await see(card);
        if (!await shown(field)) {
          await until("the card's actions", async () => await shown(card + " .cl-conv-approval__show-all") || await shown(card + " .cl-answer-split__arrow"));
          shot("session-first-" + scheme);
          if (await shown(card + " .cl-conv-approval__show-all")) await press(card + " .cl-conv-approval__show-all");
          else {
            await press(card + " .cl-answer-split__arrow");
            await press(".cl-answers__choice", "Show everything");
          }
        }
        await see(field);
        await page("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))");
        // The sealed frame reports its height to the surrounding card. Measure when its size has settled.
        // A stable clipped row is still a failure, and all four pictures are kept for inspection.
        let last = "";
        const rows = await until("the whole conversation row", async () => {
          const current = await measures();
          const bounds = await page<string>(`JSON.stringify(document.querySelector(${J(field)})?.getBoundingClientRect())`);
          const reading = J([current, bounds]);
          const ready = last === reading;
          last = reading;
          return ready ? current : undefined;
        }).catch((error: unknown) => { shot("session-missing-" + scheme); throw error; });
        const visible = await page<boolean>(`(() => {
          const el = document.querySelector(${J(field)}), view = el.closest(".cl-conv-approval__body");
          const a = el.getBoundingClientRect(), b = view.getBoundingClientRect();
          return a.width > 0 && a.height > 0 && a.left >= 0 && a.right <= innerWidth + 1 && a.top >= Math.max(0, b.top) - 1 && a.bottom <= Math.min(innerHeight, b.bottom) + 1;
        })()`);
        shot("session-permission-" + scheme);
        const folder = await shown(card + " [data-slot=host] iframe");
        const repeated = await shown(card + " [data-slot=what] iframe");
        const ok = visible && folder && !repeated && rows.map(r => r.name).join("/") === "Agent/Model/Begins with" && rows[2]!.whole
          && rows.every(r => r.label.one && r.value.one && r.label.fits && r.value.fits && r.label.y === r.value.y);
        console.log("Session permission", J({ scheme, width, visible, folder, repeated, rows, ok }));
        if (!ok) bad++;
      }
    }
    if (bad) throw new Error(`${bad} views of the permission card need attention`);
  }

  async function messages() {
    await row("new", "Open a folder in New session", "Orchard is selected", async () => {
      await press(".cl-sidebar__action", "New session");
      await press("[data-start=folder]"); await press(menu, "Open a folder");
      await see("[data-start=folder]", "orchard");
    });
    await row("first", "Send the first message", "A new conversation answers", async () => {
      await write(".cv-start__field", first); await press(".cv-start__send:not(:disabled)"); await done(firstReply);
    });
    await row("attach", "Pick crates.txt and paste pears.txt", "Both files appear in the box", async () => {
      await attach(); await paste("pears.txt"); await see(".cl-composer__attachment", "crates.txt");
    });
    await row("sent", "Send both files", "Both appear on the message and leave the box", async () => {
      await ask(queued); await done("The list is here.");
      for (const f of ["crates.txt", "pears.txt"]) await see(".cl-conv-user", f);
      if (await shown(".cl-composer__attachment")) throw new Error("An attachment was left behind");
    });
    await row("slow", "Begin the long count", "Stop appears while the provider waits", async () => { await ask(job); await see(stop); });
    for (const [i, name] of ["apples.txt", "plums.txt"].entries()) {
      await row("queue-" + i, "Queue the same words with " + name, "Another waiting row and an empty box", async () => {
        await paste(name); await write(box, queued); await input("Enter", true);
        await see(`.cl-composer__waits:nth-child(${i + 1})`, queued);
        await holds(box, "");
      });
    }
    await row("edit", "Edit the second waiting message", "Only plums.txt comes back with the words", async () => {
      await press(".cl-composer__waits:nth-child(2) button", "=Edit");
      await holds(box, queued);
      await see(".cl-composer__attachment", "plums.txt");
      if (await shown(".cl-composer__attachment", "apples.txt")) throw new Error("Another message's file came back");
    });
    await row("steer", "Send the edited message during the count", "The words join the conversation, leaving one waiting message", async () => {
      await press(".cl-composer__send"); await holds(box, "");
      await see(".cl-composer__waits", queued);
      await until("steer in the conversation", async () => await page<number>("document.querySelectorAll('.cl-conv-user').length") >= 4);
    });
    await row("take-back", "Take back the remaining message", "The queue empties", async () => {
      await press(".cl-composer__waits button", "=Take back");
      await until("empty queue", async () => !(await shown(".cl-composer__waits")));
    });
    await row("stop", "Stop and give a new instruction", "A new answer arrives without the stopped count", async () => {
      await press(stop); await until("idle composer", async () => !(await shown(stop)));
      await ask("Use the short list"); await done("Using the short list.");
      if (await shown(answer, "The long count ended.")) throw new Error("The stopped count finished");
    });
    await row("question", "Choose Willow on a question card", "The answer is recorded and the agent continues", async () => {
      await ask(choose); await press(".cl-conv-ask__option", "Willow"); await see(".cl-conv-answered", "Willow"); await done("One basket reserved.");
    });
    await row("folded", "Ask for both notes at once", "The line reads Read 2 files, with both names in the tooltip and accessible description", async () => {
      await ask("Read both notes"); await done("Both notes read.");
      await until("count with details on hover and for a screen reader", () => page<boolean>(`[...document.querySelectorAll(".cl-conv-tools__sentence")].some(e => e.innerText.trim() === "Read 2 files" && e.title.includes("crates.txt · harvest.md") && e.closest("button")?.getAttribute("aria-description") === "crates.txt · harvest.md")`));
    });
    await row("permission", "Allow one write", "The requested file appears with the exact contents", async () => {
      await ask(modify);
      await allow();
      await done(report);
      if (readFileSync(join(root, "count.txt"), "utf8") !== "fourteen\n") throw new Error("Wrong count on disk");
    });
    await row("rewind", "Select the write under /rewind and confirm", "The new file is gone and the conversation is still here", async () => {
      await write(box, "/rewind"); await press(".cl-slash__row", "rewind"); await press(".cl-slash__row", modify);
      await see(".cl-go-back__file", "count.txt"); await press(".cl-go-back button:not(:disabled)", "=Take back");
      await until("rewound folder", async () => !existsSync(join(root, "count.txt"))); await see(answer, report);
    });
    await row("plan", "Ask for a plan and press Start", "The plan is shown before work begins", async () => {
      await ask(plan); await see(".cl-conv-plan__text", "Pack two boxes");
      await press(".cl-conv-plan button", "Start"); await done("Starting with two boxes.");
    });
    await row("agent", "Ask for a helper", "Its own request reaches the provider and the parent completes", async () => {
      await ask("Ask a helper");
      await until("helper request", async () => model.asked().some((m) => m.kind === "turn" && m.said === "Check for windfalls"), 60_000);
      await done("Inspection over.");
    });
    await row("background", "Leave a timer running", "The turn finishes with a background command still visible", async () => {
      await ask("Run the timer");
      const needsAnswer = await until("timer or its card", async () => (await cdp.documents()).some((d) => d.url.startsWith("moss-sealed://card/")) ? "card" : await shown(answer, "Timing the packing.") ? "answered" : undefined, 60_000);
      if (needsAnswer === "card") await allow();
      await see(answer, "Timing the packing."); await see(".cl-conv-tools__live", "View live output");
      await press(".cl-conv-tools__live"); await see(".cl-tasks__card[data-open] .cl-tasks__output", "Packing");
    });
    await row("send-motion", "Send from the end, then further up", "Sending returns to the end and a reply leaves the reader in place", async () => {
      await open(await start("List every barrel"));
      await done("Barrel 60 is ready for filling.");
      const view = "document.querySelector('.cl-composer__field').closest('.cl-agent-tab').querySelector('.cl-conv__viewport')";
      const moves = 'document.getAnimations().filter(a => a.id === "code-send")';
      const readUp = async () => {
        const top = await page<number>(`((v) => { v.scrollTop = 320; return v.scrollTop; })(${view})`);
        if (top < 1) throw new Error("No earlier rows to read");
        await see(".cl-conv__jump:not([data-going])");
        return top;
      };
      for (const scheme of ["dark", "light"]) {
        seam("APPEARANCE_FILE", scheme);
        await until(scheme, () => page<boolean>(`matchMedia("(prefers-color-scheme: dark)").matches === ${scheme === "dark"}`));
        const phrase = scheme === "dark" ? "How many barrels are ready?" : "Set two aside for cider.";
        const reply = scheme === "dark" ? "All sixty." : "Two set aside.";
        turns.push({ phrase, rounds: [{ text: reply, wait: 2200 }] });
        await write(box, phrase);
        await picture("send-before-" + scheme);
        // A screen capture alone can take longer than the send. Hold the real
        // animation at one fifth of its duration, then let it finish normally.
        await page(`(() => {
          const observer = new MutationObserver(() => {
            const moves = ${moves};
            if (!moves.length) return;
            observer.disconnect();
            for (const a of moves) { a.pause(); a.currentTime = a.effect.getTiming().duration / 5; }
          });
          observer.observe(${view}, {childList:true, subtree:true});
          return true;
        })()`);
        await press(".cl-composer__send:not(:disabled)");
        await until("send in motion", () => page<boolean>(moves + '.some(a => a.playState === "paused")'));
        await picture("send-moving-" + scheme);
        await page(moves + ".forEach(a => a.play())");
        await done(reply);
        await picture("send-after-" + scheme);
        const gap = await page<number>(`((v) => v.scrollHeight - v.clientHeight - v.scrollTop)(${view})`);
        if (Math.abs(gap) > 1) throw new Error(`the send left ${gap}px below the view`);

        await readUp();
        const question = scheme === "dark" ? "Is the storehouse open?" : "Where are the keys?";
        const answerText = scheme === "dark" ? "The door is open." : "On the hook.";
        turns.push({ phrase: question, rounds: [{ text: answerText, wait: 2200 }] });
        await write(box, question);
        await picture("send-reading-before-" + scheme);
        await press(".cl-composer__send:not(:disabled)");
        await until("own message at the end", () => page<boolean>(`((v) => {
          const row = [...v.querySelectorAll(".cl-conv-user__bubble")].at(-1);
          return row?.textContent === ${J(question)} && Math.abs(v.scrollHeight - v.clientHeight - v.scrollTop) <= 1;
        })(${view})`));
        await picture("send-reading-after-" + scheme);
        const top = await readUp();
        // The reply is below the fold. Check the reading position before going to it.
        const jump = ".cl-conv__jump[data-wide]:not([data-running])";
        await see(jump, "1 new reply");
        if (Math.abs(await page<number>(view + ".scrollTop") - top) > 1) throw new Error("The answer moved the reader");
        await picture("send-reply-" + scheme);
        await press(jump);
        await done(answerText);
        await until("back at the end", () => page<boolean>(`((v) => Math.abs(v.scrollHeight - v.clientHeight - v.scrollTop) <= 1)(${view})`));
      }
    });
  }

  async function workspace() {
    const a = await start(first), b = await start(second);
    await open(a); await done(firstReply);
    await row("switch", "Type and switch sessions four times", "Each has its own reply and draft", async () => {
      await write(box, draft); await open(b); await done(secondReply); await holds(box, "");
      await open(a); await open(b); await open(a); await holds(box, draft); await see(answer, firstReply);
    });
    await row("search", "Find cider press and open the result", "The second session is selected", async () => {
      await press(".cl-sidebar__action", "Search"); await write(".cl-search__field", "cider press");
      await press(".cl-search__row", "Cider press");
      await until("cider press selected", async () => await current() === b); await see(answer, secondReply);
    });
    await key("Escape", 27);
    await row("message", "Search for a reply above sixty later paragraphs and open the hit", "The exact reply stays in sight after layout settles", async () => {
      await ask("List every barrel"); await done("Barrel 60 is ready");
      await open(a); await see(answer, firstReply);
      await press(".cl-sidebar__action", "Search"); await write(".cl-search__field", "The press is ready");
      await press(".cl-search__row[data-said]", "The press is ready");
      await until("cider press selected", async () => await current() === b);
      const top = () => page<number | undefined>(`(() => {
        const el = [...document.querySelectorAll('.cl-conv-md')].find(e => e.innerText.trim() === ${J(secondReply)});
        const v = el?.closest('.cl-conv__viewport');
        if (!v || v.scrollHeight < v.clientHeight * 2) return;
        const p = el.getBoundingClientRect();
        if (p.top >= 44 && p.bottom < document.querySelector('.cl-composer').getBoundingClientRect().top) return p.top;
      })()`);
      const initial = await until("the searched message visible", top);
      await sleep(3000);
      const after = await top();
      if (after === undefined || Math.abs(after - initial) > 4) throw new Error(`The reply moved from ${initial} to ${after}`);
      console.log(`Search reply top: ${initial}, then ${after} points`);
    });
    await key("Escape", 27);
    await open(a);
    await row("files", "Open crates.txt in Files", "Its original contents appear", async () => {
      await panel("files"); await press(".cl-files__row", "crates.txt"); await see(".cl-files__viewer", "twelve");
    });
    await row("editor", "Select harvest.md", "The document or a choice of editors appears", async () => {
      await press(".cl-files__row", "harvest.md");
      await until("document or editor choice", async () => await shown(".cl-files__viewer", "Autumn pears") || await shown("[data-open-with]") || await shown("[data-panel-tab]", "harvest.md"));
    });
    await row("diff", "Open Changes after the count changes on disk", "The diff shows the new count", async () => {
      writeFileSync(crate, "fourteen\n"); await panel("diff"); await see(".cl-diff", "fourteen");
    });
    await row("pr", "Open the session overview", "The local stand-in shows pull request 41 and its check count", async () => {
      await press(".cl-panel-toggle[aria-label=Session][aria-pressed=false]");
      await see(".cl-window__side .cl-session");
      await see(".cl-session__pr", "41", 60_000); await see(".cl-session__pr [data-checks=running]", "3/5");
    });
    if (await shown(".cl-window__side .cl-session")) await press(".cl-panel-toggle[aria-label=Session][aria-pressed=true]");
    await row("terminal", "Run pwd in a terminal", "The shell prints the work folder", async () => {
      await panel("terminal"); await see(".cl-term__screen"); await press(".cl-term__screen");
      for (const k of ["p", "w", "d", "Enter"]) await input(k);
      await until("folder in terminal output", async () => page<boolean>("document.querySelector('.cl-term__screen')?.innerText.split('pwd').at(1)?.includes('orchard')"));
    });
    await row("browser", "Visit a local page in the browser", "The page is requested and its title appears", async () => {
      let requested = false;
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
        requested = true;
        return new Response("<title>Pear calendar</title>September", { headers: { "content-type": "text/html" } });
      } });
      try {
        await panel("browser"); await write(".cl-browser__address", `http://127.0.0.1:${server.port}/`); await key("Enter", 13, 0, "\r");
        await until("local page", async () => requested && await shown("[data-panel-tab]", "Pear calendar"));
      } finally { void server.stop(true); }
    });
    await row("tabs", "Open the list at the end of the compact panel row", "All tabs are named, including the file and browser page", async () => {
      await panel("tasks");
      await press("[data-open-tabs]");
      await see(".cl-panel-tabs__list", "harvest.md"); await see(".cl-panel-tabs__list", "Pear calendar");
      if (!await page<boolean>("document.querySelectorAll('.cl-panel-tabs__list [role=menuitemradio]').length === document.querySelectorAll('[data-panel-tab]').length")) throw new Error("Missing open tab");
    });
    await row("select", "Choose the file from that list", "The file opens at its own tab", async () => {
      await press(".cl-panel-tabs__list [role=menuitemradio]", "harvest.md");
      await see(".cl-files__viewer", "Autumn pears");
    });
    await key("Escape", 27);
    await row("window", "Open the other session in its own window", "Two app windows, with the other reply in the new one", async () => {
      const had = new Set((await cdp.documents()).map((d) => d.session));
      const c = await cdp.sessionRowCenter(doc, b);
      if (!c) throw new Error("Missing session row");
      for (const type of ["mousePressed", "mouseReleased"]) await cdp.send("Input.dispatchMouseEvent", { type, x: c.x, y: c.y, button: "right", clickCount: 1 }, doc);
      await press(menu, "Open in"); await press(menu, "window of its own");
      await until("second window and reply", async () => {
        const docs = await cdp.documents();
        if (docs.filter((d) => d.url === "moss-core://app/").length < 2) return false;
        // The sixty-paragraph answer now fills this window. The short answer above it may be outside the rendered rows.
        for (const d of docs) if (!had.has(d.session) && await cdp.evaluate(d.session, "document.querySelector('.cl-conv')?.innerText.includes('Barrel 60 is ready')").catch(() => false)) {
          const win = docs.find((d) => !had.has(d.session) && d.url === "moss-core://app/");
          if (!win) return false;
          const shot = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 87 }, win.session);
          writeFileSync(join(output, "workspace-second.jpg"), Buffer.from(shot.data, "base64"));
          return true;
        }
      }, 45_000);
      await holds(box, draft);
    });
  }

  async function organize() {
    const a = await start(first), b = await start(second);
    await open(a); await done(firstReply);
    const field = ".cl-side__field";
    await row("side", "Ask about the first answer and start typing", "The quote and question stand together", async () => {
      await press("[data-beside=side]"); await write(field, side); await see(".cl-side__about", firstReply);
    });
    await row("side-back", "Visit the other session and return", "The unfinished question and its quote both return", async () => {
      await open(b); await done(secondReply); await open(a); await see(".cl-side__about", firstReply); await holds(field, side);
    });
    await row("side-send", "Finish the side question", "A separate reply appears beside the original", async () => {
      if (await value(field) === "") await write(field, side);
      await press(".cl-side__send:not(:disabled)"); await see(".cl-side .cl-conv-md", "There are three in that row.", 60_000); await see(answer, firstReply);
    });
    await row("branch", "Continue from the first answer in this folder", "A different session contains the answer", async () => {
      await press("[data-beside=branch]");
      const folderChoice = ".cl-branch__place[data-place=folder]";
      await until("folder choice or new session", async () => await shown(folderChoice) || !!(await current()) && await current() !== a);
      if (await shown(folderChoice)) await press(folderChoice);
      await until("branched session", async () => { const id = await current(); return !!id && id !== a && id !== b; }, 60_000);
      await see(answer, firstReply);
    });
    await key("Escape", 27);
    const folder = async () => {
      const pick = ".cv-project__folders .cv-start__pill";
      if (!(await shown(pick, "orchard"))) { await press(pick); await press(menu, "Open a folder"); }
      await see(pick, "orchard");
    };
    await row("project", "Make a project in the orchard folder", "Its main conversation opens and its named card is listed", async () => {
      await press(".cl-sidebar__action", "Projects"); await press(".cv-projects button", "New project");
      await write("#cv-project-name", "Pear harvest"); await write("#cv-project-goal", "Fill twelve baskets"); await folder();
      await press(".cv-project__button[data-main]:not(:disabled)");
      await see(".cl-project-tools", "", 60_000); await press(".cl-sidebar__action", "Projects"); await see(".cv-projects__card", "Pear harvest");
    });
    await key("Escape", 27);
    await row("routine", "Create a weekday routine", "Its row names the orchard folder", async () => {
      await press(".cl-sidebar__action", "Routines"); await press(".cv-projects button", "New routine");
      await write("#cv-routine-name", "Morning check"); await write("#cv-routine-told", "Check the storehouse"); await folder();
      await press(".cv-project__button[data-main]:not(:disabled)"); await see(".cv-routine", "Morning check"); await see(".cv-routine", "orchard");
    });
    await row("run", "Run the routine now", "A run appears and the provider gets its instruction", async () => {
      await press(".cv-routine .cv-start__icon"); await press(menu, "Run now"); await press(".cv-routine .cv-projects__open");
      await see(".cv-routine__run", "", 45_000);
      await until("routine request", async () => model.asked().some((m) => m.kind === "turn" && m.said === "Check the storehouse"), 45_000);
    });
    await row("pause", "Pause the routine", "The menu now offers Resume", async () => {
      await press(".cv-routine .cv-start__icon"); await press(menu, "Pause"); await see(".cv-routine", "Paused");
      await press(".cv-routine .cv-start__icon"); await see(menu, "Resume");
    });
  }

  /** Each interruption uses its own conversation. Never let a question left open in one answer for another. */
  async function interruptions(which: "app" | "engine") {
    const resume = async (id: string) => {
      await restart(which);
      await until("same session after restart", async () => await current() === id, 60_000);
      await see(box);
    };
    const prepare = async () => { const id = await start(first); await open(id); await done(firstReply); return id; };
    const before = async (id: string, label: string) => {
      await picture(id + "-before");
      await resume(label);
    };
    await row("unsent", "Restart the " + which + " before sending a first message", "The chosen folder and words stay together", async () => {
      await press(".cl-sidebar__action", "New session"); await press("[data-start=folder]"); await press(menu, "Open a folder");
      await see("[data-start=folder]", "orchard"); await write(".cv-start__field", draft);
      await restart(which); await see("[data-start=folder]", "orchard"); await holds(".cv-start__field", draft);
    });
    for (const [id, prompt, selector] of [
      ["question", choose, ".cl-conv-ask__option"], ["plan", plan, ".cl-conv-plan[data-state=pending]"], ["approval", modify, ".cl-conv__unit[data-pending]"],
    ] as const) {
      await row(id, "Restart the " + which + " with a pending " + id, "No unapproved change, no stale decision, a usable conversation", async () => {
        const session = await prepare(); await ask(prompt); await see(selector, "", 60_000);
        await before(id, session); await see(".cl-conv-user", prompt);
        if (existsSync(join(root, "count.txt"))) throw new Error("The unapproved file appeared");
        const state = await rpc.request<{ session: { needsYou?: { cards: number; questions: number } } }>("session.get", { id: session });
        const needs = state.session.needsYou;
        if (needs && needs.cards + needs.questions > 0) {
          await see(selector);
          if (id === "approval") await allow();
          else if (id === "plan") await press(".cl-conv-plan button", "Start");
          else await press(selector, "Willow");
          await done(id === "approval" ? report : id === "plan" ? "Starting with two boxes." : "One basket reserved.");
        } else {
          await until("no pending control", async () => !(await shown(selector)) && !(await shown(stop)));
          await ask(again); await done("Ready for picking.");
        }
      });
    }
    await row("queue", "Restart the " + which + " with a queued message and another draft", "The draft is intact and the waiting message is accounted for once", async () => {
      const session = await prepare(); await ask(job); await see(stop); await write(box, queued); await input("Enter", true);
      await see(".cl-composer__waits", queued); await holds(box, ""); await write(box, draft);
      await before("queue", session); await holds(box, draft);
      await until("one queued or delivered message", async () => await page<number>(`[...document.querySelectorAll('.cl-composer__waits-text,.cl-conv-user__bubble')].filter(e => e.innerText.trim() === ${J(queued)}).length`) === 1);
    });
    await row("tasks", "Restart the " + which + " during background work", "The command stays in its history and the tasks view agrees with the engine", async () => {
      const session = await prepare(); await ask("Run the timer");
      await until("timer or approval", async () => await shown(".cl-conv-tools__live") || await shown(".cl-conv__unit[data-pending]"), 60_000);
      if (await shown(".cl-conv__unit[data-pending]")) await allow();
      await press(".cl-conv-tools__live"); await see(".cl-tasks__card[data-open]");
      await before("tasks", session); await see(".cl-conv-user", "Run the timer");
      const tasks = await rpc.request<{ running: number }>("session.tasks", { id: session });
      await see(".cl-tasks");
      await until("the live command count", async () => await page<number>("document.querySelectorAll('.cl-tasks__card[data-status=running]').length") === tasks.running);
    });
    await row("helper", "Restart the " + which + " while a helper works", "Its request stays in the conversation and the next instruction can run", async () => {
      const session = await prepare(); await ask("Ask a helper");
      await until("helper started", async () => model.asked().some((m) => m.kind === "turn" && m.said === "Check for windfalls"));
      await before("helper", session); await see(".cl-conv-user", "Ask a helper");
      await until("end of turn", async () => !(await shown(stop)), 60_000); await ask(again); await done("Ready for picking.");
    });
    let loads = 0;
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => {
      if (new URL(req.url).pathname === "/") loads++;
      return new Response("<title>Pear calendar</title>September", { headers: { "content-type": "text/html" } });
    } });
    try {
      await row("panels", "Restart the " + which + " with Files, Changes, Terminal and a local page open", "The tabs and browser title return, with the disk change intact", async () => {
        const session = await prepare(); await panel("files"); await press(".cl-files__row", "crates.txt"); await see(".cl-files__viewer", "twelve");
        writeFileSync(crate, "fifteen\n"); await panel("diff"); await see(".cl-diff", "fifteen");
        await panel("terminal"); await see(".cl-term__screen"); await panel("browser");
        await write(".cl-browser__address", `http://127.0.0.1:${server.port}/`); await key("Enter", 13, 0, "\r"); await see("[data-panel-tab]", "Pear calendar");
        await before("panels", session);
        const resumePage = ".cl-browser__retry";
        await until("restored browser page or address", async () => await shown("[data-panel-tab]", "Pear calendar") || await shown(resumePage, "Show the live page here"));
        if (await shown(resumePage, "Show the live page here")) {
          await holds(".cl-browser__address", `http://127.0.0.1:${server.port}/`);
          const beforeLoad = loads;
          await page("document.querySelector('.cl-browser__retry').addEventListener('click', () => { window.resumePressed = true; }, { once: true })");
          await press(resumePage, "Show the live page here");
          console.log("The restored page received the press: " + await page<boolean>("window.resumePressed === true"));
          await until("request for the saved address", async () => loads > beforeLoad);
        }
        await see("[data-panel-tab]", "Pear calendar");
        for (const name of ["Files", "Changes", "Terminal", "Browser"]) await see(`[data-panel-type="${name}"]`);
        if (readFileSync(crate, "utf8") !== "fifteen\n") throw new Error("The disk edit changed");
      });
    } finally { void server.stop(true); }
    await row("branch", "Restart the " + which + " after branching from an answer", "The new conversation still has the answer and its own draft", async () => {
      const original = await prepare(); await press("[data-beside=branch]"); await press(".cl-branch__place[data-place=folder]");
      const fork = await until("new branch", async () => { const id = await current(); return id && id !== original ? id : undefined; }, 60_000);
      await see(answer, firstReply); await write(box, draft); await before("branch", fork); await see(answer, firstReply); await holds(box, draft);
    });
  }

  async function recovery() {
    const a = await start(first);
    await open(a); await done(firstReply);
    await row("fail", "Ask while the provider refuses", "The turn offers Try again", async () => {
      await ask(note); await see(".cl-conv-note button", "Try again", 60_000);
    });
    refuse = false;
    await row("retry", "Use Try again after service returns", "The same question gets its answer", async () => {
      await press(".cl-conv-note button", "Try again"); await done("The green pears are ripe.");
    });
    await row("network", "Send while the local provider is unreachable, then restore it", "The turn recovers or offers Try again and finishes", async () => {
      model.gone(true);
      try { await ask(again); await see(".cl-conv-user", again); await sleep(3500); }
      finally { model.gone(false); }
      await until("answer or retry", async () => await shown(answer, "Ready for picking.") || await shown(".cl-conv-note button", "Try again"), 90_000);
      if (await shown(".cl-conv-note button", "Try again")) await press(".cl-conv-note button", "Try again");
      await done("Ready for picking.");
    });
    await row("prepare", "Leave a draft, a picked file and a side question in progress", "Both boxes are filled", async () => {
      await write(box, draft); await attach(); await press("[data-beside=side]"); await write(".cl-side__field", side); await holds(box, draft);
    });
    for (const which of ["engine", "app"] as const) {
      await row(which + "-main", "Restart the " + which + " with work open", "The right session, reply, file and main draft return", async () => {
        await restart(which);
        await until("original session", async () => await current() === a, 60_000);
        await see(answer, firstReply); await holds(box, draft); await see(".cl-composer__attachment", "crates.txt");
      });
      await row(which + "-side", "Read the side question after the " + which + " restart", "Both the question and its quoted answer are intact", async () => {
        await see(".cl-side__field"); await holds(".cl-side__field", side); await see(".cl-side__about", firstReply);
      });
      if (await value(".cl-side__field") === "") await write(".cl-side__field", side);
    }
    const b = await start(second); await open(b); await done(secondReply);
    for (const which of ["app", "engine"] as const) {
      await row(which + "-working", "Restart the " + which + " during the long count", "Its message is present once and the session takes a fresh instruction", async () => {
        await ask(job); await see(stop); await see(".cl-conv-user", job);
        const count = () => page<number>(`[...document.querySelectorAll('.cl-conv-user')].filter(e => e.innerText.includes(${J(job)})).length`);
        const sent = await count();
        await restart(which);
        await until("working session", async () => await current() === b, 60_000);
        await see(".cl-conv-user", job);
        if (await count() !== sent) throw new Error("Message count changed");
        if (await shown(stop)) { await press(stop); await until("idle composer", async () => !(await shown(stop))); }
        const prompt = which === "app" ? "Use the short list" : again;
        await ask(prompt); await done(which === "app" ? "Using the short list." : "Ready for picking.");
      });
    }
  }
}
