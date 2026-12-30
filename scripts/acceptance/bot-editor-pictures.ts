// picture-craft.yml with editors=bot-app. Real bundled components and a real engine on the run's disposable home.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { blankFile } from "../../packages/core/src/sessions/library/blank";
import { ownFolder } from "../../packages/core/src/sessions/library/own";
import { fromText } from "../../plugins/whiteboard/shared/data";
import { make } from "../../plugins/whiteboard/shared/board";
import { Cdp } from "./cdp";
import { fixtures } from "./craft-pictures";
import { MossWindow, type MossUnitCtx } from "./moss-step";

// The visible run uses the same engine, staged editors and Library documents as the interaction check.
// Native controls are outside the renderer surface. The test build captures its window instead.
async function nativeEditors(x: MossUnitCtx, out: string, app: ReturnType<MossUnitCtx["mossApp"]>) {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw new Error("Hosted runner required");
  let display: ChildProcess | undefined, window: ReturnType<MossUnitCtx["startChild"]> | undefined;
  const dir = join(x.home, "editor-shots");
  const pictures: string[] = [];
  try {
    if (process.platform === "darwin") {
      const tool = join(x.root, "pictures-screen");
      const made = spawnSync("clang", ["-fobjc-arc", "-framework", "Cocoa", join(import.meta.dir, "../../apps/desktop/scripts/pictures-screen.m"), "-o", tool], { stdio: "inherit" });
      if (made.status !== 0) throw new Error("Could not build the laptop display");
      display = spawn(tool, [], { stdio: ["ignore", "pipe", "inherit"] });
      let seen = false;
      display.stdout!.on("data", bytes => { if (String(bytes).includes("READY")) seen = true; });
      await x.until("laptop display", 30000, () => seen || undefined);
      spawnSync("osascript", ["-e", 'tell application "System Events" to set autohide of dock preferences to true'], { timeout: 15000 });
    }
    const env = {
      ...x.env(), GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", MOSS_RENDER_SCENES: "native-day",
      MOSS_EDITOR_PICTURES: "1", MOSS_USER_DATA: join(x.root, "editor-window-data"),
      MOSS_TEST_ANSWER_KEY: join(x.root, "editor-answer-key"),
      MOSS_WINDOW_CAPTURE: join(import.meta.dir, "editor-window.ps1"),
    };
    window = x.startChild("editor-window", app.exe, [...app.args, "--mute-audio", "--use-mock-keychain"], env);
    await x.until("sixteen native window captures", 300000, () => {
      const failure = join(x.home, "editor-failure");
      if (existsSync(failure)) throw new Error(readFileSync(failure, "utf8"));
      if (!x.alive(window!.proc)) throw new Error("The native editor window closed before capture");
      return existsSync(join(x.home, "editor-done")) || undefined;
    });
  } finally {
    if (window) await x.endChild(window.proc);
    display?.kill();
    for (const name of existsSync(dir) ? readdirSync(dir).sort() : []) {
      if (!/^(library|document|sheet|video)-(wide|narrow)-(light|dark)\.png$/.test(name)) continue;
      const png = readFileSync(join(dir, name));
      writeFileSync(join(out, name), png);
      pictures.push(name);
      console.log("@@BEGIN editors", name, png.length, createHash("sha256").update(png).digest("hex"));
      for (const row of png.toString("base64").match(/.{1,3000}/g)!) console.log("@@D " + row);
      console.log("@@END editors", name);
    }
    writeFileSync(join(out, "index.md"), "# Editors in the bots’ window\n\n" + pictures.join("\n"));
    writeFileSync(join(out, "result.json"), JSON.stringify({ pictures }));
  }
  if (pictures.length !== 16) throw new Error("Missing editor pictures");
}

export async function editorPictures(x: MossUnitCtx, out: string) {
  const { dir } = ownFolder({ userHome: x.userHome, mossHome: x.home });
  mkdirSync(dir, { recursive: true });
  mkdirSync(out, { recursive: true });
  const samples = fixtures();
  const note = make("note", { x: 40, y: 30 }, "Trailhead");
  const camp = make("rect", { x: 315, y: 80 }, "Camp");
  const files = {
    "Route.whiteboard": Buffer.from(JSON.stringify({ version: 1, items: [note, camp], arrows: [{ id: "route", from: note.id, to: camp.id }] })),
    "Mileage.datapage": Buffer.from(JSON.stringify(fromText({ name: "Distance.csv" }, "Day,Miles\nFriday,12\nSaturday,18\nSunday,9"))),
    "Budget.xlsx": samples["Budget.xlsx"]!, "Report.docx": samples["Report.docx"]!, "Deck.pptx": samples["Deck.pptx"]!,
    "Logo.svg": samples["Logo.svg"]!, "Hill at dawn.png": samples["Hill at dawn.png"]!, "Plan.pdf": samples["Plan.pdf"]!,
    "Layout.figcraft": blankFile("figcraft"), "Scene.webm": readFileSync(join(import.meta.dir, "media/generated-testsrc.webm")),
  };
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
  const front = join(x.root, "front"), appearance = join(x.root, "appearance"), port = x.freePort();
  writeFileSync(front, "front");
  const app = x.mossApp();
  const bundle = join(import.meta.dir, "../../apps/moss/out/renderer/editor");
  const bytes = readdirSync(bundle, { recursive: true, withFileTypes: true })
    .filter(f => f.isFile()).map(f => readFileSync(join(f.parentPath, f.name)));
  console.log("Editor frame bytes", Buffer.concat(bytes).length, "gzip", gzipSync(Buffer.concat(bytes)).length);
  if (process.env.MOSS_EDITOR_PICTURES === "1") return nativeEditors(x, out, app);
  const child = x.startChild("editor-window", app.exe, [...app.args, "--mute-audio", "--moss-headless", "--site-per-process", "--remote-debugging-port=" + port], {
    ...x.env(), MOSS_USER_DATA: join(x.root, "editor-window"), MOSS_TEST_DEBUG: "1",
    MOSS_TEST_ANSWER_KEY: join(x.root, "answer-key"), MOSS_TEST_MAIN_FRONT_FILE: front, MOSS_TEST_APPEARANCE_FILE: appearance,
  });
  const pictures: string[] = [];
  let browser: Cdp | undefined;
  try {
    const cdp = browser = await x.until("editor window", 90_000, () => Cdp.connect(port).catch(() => undefined));
    const win = new MossWindow(x, cdp, child.log);
    const main = await win.main();
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1512, height: 949, deviceScaleFactor: 2, mobile: false }, main);
    await win.waitFor("the bot", "!!document.querySelector('[data-bot-row=alpha]')", 60_000);
    const library = async () => {
      await win.eval('window.__mossTest.go({bot:"alpha",panel:true,side:"files",guide:false,calm:true})');
      await win.waitFor("all seven creation tiles", "document.querySelectorAll('.cl-page__make').length === 7");
    };
    const capture = async (label: string, session: string) => {
      for (const theme of ["light", "dark"]) {
        writeFileSync(appearance, theme);
        await x.until(theme + " editor", 15000, async () => await cdp.evaluate(session, "matchMedia('(prefers-color-scheme: " + theme + ")').matches") ? true : undefined);
        await cdp.evaluate(session, "(async () => {await document.fonts.ready; for(let i=0;i<12;i++) await new Promise(requestAnimationFrame)})()");
        const shot = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, main);
        const png = Buffer.from(shot.data, "base64"), name = label + "-" + theme + ".png";
        if (png.readUInt32BE(16) !== 3024 || png.readUInt32BE(20) !== 1898) throw new Error("Unexpected picture dimensions");
        writeFileSync(join(out, name), png);
        pictures.push(name);
        console.log("@@BEGIN editors", name, png.length, createHash("sha256").update(png).digest("hex"));
        for (const row of shot.data.match(/.{1,3000}/g)!) console.log("@@D " + row);
        console.log("@@END editors", name);
      }
    };
    const open = async (name: string) => {
      const selector = ".cl-library__file[title=" + JSON.stringify(name) + "]";
      await win.waitFor(name, "!!document.querySelector(" + JSON.stringify(selector) + ")");
      await win.eval("document.querySelector(" + JSON.stringify(selector) + ").scrollIntoView({block:'center'})");
      await win.click(selector);
      // Wait for the Library viewer, which may load its own WebAssembly before the editor opens.
      if (!/\.(webm|png|svg)$/i.test(name)) {
        const preview = await win.waitFor<string>(name + " preview", "document.querySelector('.cl-library__viewer iframe')?.src");
        await x.until(name + " preview contents", 50000, async () => {
          const doc = (await cdp.documents()).find(d => d.url.split(/[?#]/)[0] === preview);
          if (!doc) return;
          const state = await cdp.evaluate(doc.session, "document.querySelector('[role=alert], [data-moss-stopped]') ? 'failed' : !!document.querySelector('[data-office-view][data-shown], [data-creative-view][data-shown], .work-preview > *')");
          if (state === "failed") throw new Error(name + " preview failed");
          return state ? true : undefined;
        });
      }
      await capture("before-open-" + name.split(".").at(-1)!, main);
      await win.click(".cl-library__act", "Open");
      const src = await win.waitFor<string>(name + " frame", "document.querySelector('.editor-tab:not([hidden]) iframe')?.src");
      const d = await x.until(name + " document", 15000, async () => (await cdp.documents()).find(doc => doc.url.split(/[?#]/)[0] === src));
      await x.until(name + " is open", 50000, async () => {
        const ready = await cdp.evaluate(d.session, "!!document.querySelector('[data-office-state=ready], [data-creative-state=ready], [data-media-state=ready], .work-page') && document.body.innerText.includes(" + JSON.stringify(name.split(".")[0]) + ")");
        return ready ? true : undefined;
      });
      return d.session;
    };
    for (const [name, original] of Object.entries(files)) {
      console.log("Opening", name);
      await library();
      if (pictures.length === 0) await capture("library", main);
      const session = await open(name);
      await capture(name.split(".").at(-1)!, session);
      if (!readFileSync(join(dir, name)).equals(original)) throw new Error("Opening modified " + name);
      if (name.endsWith(".whiteboard")) {
        const press = async (selector: string) => {
          const point = await x.until(selector, 15000, () => cdp.centerOf(session, selector));
          await cdp.click(session, point.x, point.y);
        };
        const add = async (count: number) => {
          await press('.wb-tools button[aria-label="Rectangle"]');
          await cdp.click(session, 180, 160);
          await x.until("another shape", 10000, async () => await cdp.evaluate(session, "document.querySelectorAll('[data-object]').length === " + count) ? true : undefined);
        };
        const disk = join(dir, name);
        await add(4);
        await press("[data-quiet-main]");
        await x.until("in-place board save", 10000, () => JSON.parse(readFileSync(disk, "utf8")).items.length === 3 ? true : undefined);
        await add(5);
        const other = blankFile("whiteboard");
        writeFileSync(disk, other);
        await x.until("outside change visible", 12000, async () => await cdp.evaluate(session, "!!document.querySelector('.editor-note[role=status]')") ? true : undefined);
        await press("[data-quiet-main]");
        await x.until("local shapes kept after Save refused", 10000, async () => await cdp.evaluate(session, "document.body.innerText.includes('The file has changed') && document.querySelectorAll('[data-object]').length === 5") ? true : undefined);
        if (!readFileSync(disk).equals(other)) throw new Error("Outside revision lost");
        await press('.moss-quiet button[aria-label="Undo"]');
        await x.until("back to the saved drawing", 10000, async () => await cdp.evaluate(session, "!document.querySelector('.moss-quiet__dot')") ? true : undefined);
      }
      // Importing a movie makes a new, unsaved project. Keep its tab while creating the sheet.
      if (name.endsWith(".webm")) continue;
      await win.click(".top-tab[data-front] .top-tab__close");
      await win.waitFor("back to chat", "!document.querySelector('.editor-tab')");
    }
    await library();
    await win.click(".cl-page__make", "Sheets");
    const fresh = await x.until("blank workbook", 60000, async () => {
      for (const d of await cdp.documents()) if (d.url.startsWith("moss-editor:") && await cdp.evaluate(d.session, "!!document.querySelector('[data-office-state=ready] [data-quiet-file]')")) return d;
    });
    for (const sel of ["[data-quiet-file]", "[data-office-save]"]) {
      const point = await x.until(sel, 15000, () => cdp.centerOf(fresh.session, sel));
      await cdp.click(fresh.session, point.x, point.y);
    }
    await x.until("new workbook saved to the Library", 30000, () => readdirSync(dir).find(n => n !== "Budget.xlsx" && n.endsWith(".xlsx") && readFileSync(join(dir, n)).subarray(0, 2).toString() === "PK"));
    // A real drop and send on this disposable engine (the acceptance provider). A sent
    // file opens by the id on that bubble, even with no picture of its first page.
    await win.click(".top-tab[data-front] .top-tab__show");
    await win.waitFor("chat in front", "!document.querySelector('.top-tab[data-front]')");
    const sent = join(x.root, "Reading.docx");
    writeFileSync(sent, files["Report.docx"]);
    const at = await x.until("composer", 10000, () => cdp.centerOf(main, "[data-composer]"));
    const data = { items: [], files: [sent], dragOperationsMask: 1 };
    for (const type of ["dragEnter", "dragOver", "drop"]) await cdp.send("Input.dispatchDragEvent", { type, x: at.x, y: at.y, data }, main);
    await win.waitFor("attachment staged", "!!document.querySelector('[data-attached-file]')");
    await win.type('textarea[aria-label="Message MOSS"]', "Check the report.");
    await win.click("button.send");
    await win.click(".sent-files button[data-attachment=file]");
    const chat = await win.waitFor<string>("the sent document", "document.querySelector('.editor-tab:not([hidden]) iframe')?.src");
    const opened = async (selector: string) => {
      for (const d of await cdp.documents()) if (d.url === chat && await cdp.evaluate(d.session, "!!document.querySelector(" + JSON.stringify(selector) + ")").catch(() => false)) return d.session;
    };
    const kept = await x.until("read-only received version", 40000, () => opened("[data-office-view][data-shown]"));
    await capture("chat-sent", kept);
    const copy = await x.until("Edit a copy", 10000, () => cdp.centerOf(kept, ".editor-note button"));
    await cdp.click(kept, copy.x, copy.y);
    const editable = await x.until("editable Library copy", 40000, () => opened("[data-office-panel][data-office-state=ready]"));
    await capture("chat-edit", editable);
    if (!readFileSync(sent).equals(files["Report.docx"])) throw new Error("The sent document changed");
    if (!readdirSync(dir).some(n => n !== "Report.docx" && n.endsWith(".docx") && readFileSync(join(dir, n)).equals(files["Report.docx"]))) throw new Error("The Library copy is missing");
    // A received photo, drawing or table has no writable path. Verify the
    // declared byte viewer actually drew the saved copy, in its own frame.
    await win.click(".top-tab[data-front] .top-tab__show");
    await win.waitFor("chat in front", "!document.querySelector('.top-tab[data-front]')");
    const copies = [
      { ext: "png", bytes: files["Hill at dawn.png"], ready: "[data-creative-view=photocraft][data-shown]" },
      { ext: "svg", bytes: files["Logo.svg"], ready: "[data-creative-view=vectorcraft][data-shown]" },
      { ext: "csv", bytes: Buffer.from("Day,Miles\nMonday,12\nTuesday,18"), ready: ".work-preview .dp-report" },
      { ext: "json", bytes: Buffer.from('[{"Day":"Monday","Miles":12}]'), ready: ".work-preview .dp-report" },
    ];
    const paths = copies.map(({ ext, bytes }) => {
      const file = join(x.root, "Sample." + ext);
      writeFileSync(file, bytes);
      return file;
    });
    const target = await x.until("composer", 10000, () => cdp.centerOf(main, "[data-composer]"));
    for (const type of ["dragEnter", "dragOver", "drop"]) await cdp.send("Input.dispatchDragEvent", {
      type, x: target.x, y: target.y, data: { items: [], files: paths, dragOperationsMask: 1 },
    }, main);
    await win.waitFor("four files staged", "document.querySelectorAll('.staged__item').length === 4");
    await win.type('textarea[aria-label="Message MOSS"]', "Check the pictures and tables.");
    await win.click("button.send");
    for (const { ext, ready } of copies) {
      // Staging gives images a numbered name and prefixes other files with
      // their position. One of each extension was sent in this conversation.
      const button = '.sent-files button[title$=".' + ext + '"]';
      await win.waitFor("sent " + ext, "!!document.querySelector(" + JSON.stringify(button) + ")");
      await win.click(button);
      const src = await win.waitFor<string>(ext + " frame", "document.querySelector('.editor-tab:not([hidden]) iframe')?.src");
      const frame = await x.until("kept " + ext, 40000, async () => {
        for (const d of await cdp.documents()) if (d.url === src &&
          await cdp.evaluate(d.session, "!!document.querySelector('.editor-note button') && !!document.querySelector(" + JSON.stringify(ready) + ")")) return d.session;
      });
      await capture("kept-" + ext, frame);
      await win.click(".top-tab[data-front] .top-tab__show");
      await win.waitFor("back to chat", "!document.querySelector('.editor-tab:not([hidden])')");
    }
    if (process.platform === "linux" && process.env.GITHUB_ACTIONS === "true") {
      const { installCardPictures } = await import("./install-card-pictures");
      pictures.push(...await installCardPictures(out, x.root));
    }
  } catch (error) {
    if (browser) {
      for (const doc of await browser.documents().catch(() => [])) console.log("Page", doc.url.split(":")[0], doc.text.slice(0, 240));
      for (const entry of browser.console.filter(e => ["error", "exception"].includes(e.level)).slice(-6)) console.log(entry.level, entry.text.slice(0, 200));
    }
    throw error;
  } finally {
    browser?.close();
    await x.endChild(child.proc);
    writeFileSync(join(out, "index.md"), "# Bots’ window\n\n" + pictures.join("\n"));
    writeFileSync(join(out, "result.json"), JSON.stringify({ pictures }));
  }
}
