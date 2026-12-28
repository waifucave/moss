// Pictures of the mockup (serve.ts) in what it can show, taken on a CI runner, and that a person can work in it: a message sent is
// answered, a style and a part saved are drawn without the page starting again.
//
//   node apps/moss/mock/shoot.mjs <out dir>      with serve.ts running on 4178
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.GITHUB_ACTIONS !== "true") {
  console.error("shoot.mjs runs in CI only (GITHUB_ACTIONS=true); it launches a browser.");
  process.exit(1);
}
const here = fileURLToPath(new URL(".", import.meta.url));
const { chromium } = createRequire(join(here, "../../../plugins/moss/plugins/shell/package.json"))("playwright");
const out = process.argv[2];
mkdirSync(out, { recursive: true });
const site = "http://127.0.0.1:4178/";
const browser = await chromium.launch();
const errors = [];
const page = await browser.newPage({ viewport: { width: 1728, height: 1000 }, colorScheme: "light" });
// A size that settles a frame later is a notice of the browser's, no error: the server's own error window would stand over the page for it.
await page.addInitScript(() => window.addEventListener("error", (e) => { if (e.message.startsWith("ResizeObserver loop")) e.stopImmediatePropagation(); }, true));
page.on("pageerror", (e) => errors.push(`${e.message}`));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
const mac = () => page.frames().find((f) => f.url().endsWith("/app"));
const open = async (choice) => {
  await page.goto("about:blank");
  await page.goto(site + "#" + new URLSearchParams(choice));
  for (let i = 0; i < 200 && !(await mac()?.locator("[data-bot-row]").count().catch(() => 0)); i++) await page.waitForTimeout(100);
  await mac().locator(".messages .bubble").first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(900);
};
const shot = (name) => page.screenshot({ path: join(out, `mock-${name}.png`) });
// A press where the element stands on the screen: the window can be drawn smaller than it is, which Playwright's own click doesn't count.
const press = async (selector) => {
  const frame = mac();
  const inside = await frame.evaluate((q) => { const r = document.querySelector(q).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: innerWidth }; }, selector);
  const at = await (await frame.frameElement()).evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; });
  const k = at.w / inside.w;
  await page.mouse.click(at.x + inside.x * k, at.y + inside.y * k);
};
const check = (what, ok) => { console.log(`${ok ? "ok" : "NOT OK"}: ${what}`); if (!ok) errors.push(what); };

try {
  for (const look of ["light", "dark"]) for (const size of ["usual", "small"]) {
    await open({ look, mac: size });
    await shot(`mac-${size}-${look}`);
  }
  // The right strip's pages and both Settings in the window alone, as large as a laptop's screen leaves it, and narrow.
  for (const look of ["light", "dark"]) for (const [size, width, height] of [["full", 1512, 949], ["narrow", 760, 820]]) {
    const own = await browser.newPage({ viewport: { width, height }, colorScheme: look, deviceScaleFactor: 2 });
    own.on("pageerror", (e) => errors.push(`${size} ${look}: ${e.message}`));
    await own.goto(`${site}app?look=${look}`);
    await own.locator('[data-bot-row="juniper"]').click();
    await own.locator(".messages .bubble").first().waitFor({ timeout: 20_000 });
    const take = async (name) => { await own.waitForTimeout(700); await own.screenshot({ path: join(out, `mock-${name}-${size}-${look}.png`) }); };
    const at = async (name) => { await own.locator(`.side__rail [aria-label="${name}"]`).click(); await own.locator(".side__page").waitFor({ timeout: 10_000 }); };
    await own.locator('[aria-label="Open the sidebar"]').click();
    await own.waitForTimeout(500);
    for (const name of ["Routines", "Agents", "Screen"]) {
      await at(name);
      await own.waitForTimeout(500);
      await take(name.toLowerCase());
      await own.locator('[aria-label="Fill the window"]').click();
      await take(`${name.toLowerCase()}-filled`);
      await own.locator('[aria-label="Back beside the chat"]').click();
    }
    await at("Routines");
    await own.locator("[data-routine-new]").first().click();
    await take("routine-new");
    await own.locator("[data-routine-cancel]").click();
    await own.locator("[data-routine-edit]").first().click();
    await take("routine-edit");
    await own.locator('[data-routine="tansy-1"] [data-routine-edit]').click();
    await own.locator("[data-routine-trigger]").scrollIntoViewIfNeeded();
    await take("routine-trigger");
    // What the plugin says of how it works now, under its fields: it can stand behind the search field.
    await own.locator("[data-routine-note]").evaluate((e) => e.scrollIntoView({ block: "center" }));
    await take("routine-trigger-note");
    await own.locator('[data-routine="pip-1"] [data-routine-edit]').click();
    await own.locator("[data-routine-webhook]").scrollIntoViewIfNeeded();
    await take("routine-address");
    await own.locator("[data-routine-key-copy]").click();
    await take("routine-address-asks");
    await own.locator('[data-routine="pip-2"] [data-routine-edit]').click();
    await own.locator('[data-routine="pip-2"] [data-routine-webhook]').scrollIntoViewIfNeeded();
    await take("routine-address-none");
    await own.locator('.side__page input[type="search"]').fill("9:00");
    await take("routines-search");
    // The Library is as wide as the window: its list, one kind of it, and a file beside it.
    await at("Library");
    await own.locator(".library-page [data-item]").first().waitFor({ timeout: 10_000 });
    await take("library");
    await own.locator('.library-page [title="List"], .library-page [aria-label="List"]').first().click();
    await take("library-list");
    await own.locator(".library-page [data-item]").first().click();
    await own.locator(".cl-library__beside").waitFor({ timeout: 10_000 });
    await take("library-beside");
    check(`${size} ${look}: one way out beside a file`, await own.locator('[aria-label="Close the library"]').isHidden());
    await own.locator(".cl-library__close").click();
    await own.locator('[aria-label="Close the library"]').click();
    await own.locator(".side__last").click();
    await own.locator("[data-bot-panel]").waitFor({ timeout: 10_000 });
    await take("bot-settings");
    await own.close();
  }

  // A file is let go of on the card that stands in the message box, as the browser itself does it: it is said over the card, which stays where it
  // was, and lies in the box once the card is answered.
  const wire = await page.context().newCDPSession(page);
  const cardAt = async () => { const r = await (await mac().locator(".box-card iframe").elementHandle()).boundingBox(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };
  // (An answered card is gone for good, so each look has one of its own.)
  for (const [look, bot, no, name] of [["light", "pip", "Deny", "Quarterly report.pdf"], ["dark", "wren", "Don't send", `${"The report of the quarter with everything that belongs to it ".repeat(3).trim()}.pdf`]]) {
    const paper = join(out, name);
    writeFileSync(paper, "%PDF-1.4\n");
    await open({ look });
    await press(`[data-bot-row="${bot}"]`);
    await mac().locator(".box-card iframe").waitFor({ timeout: 10_000 });
    await page.waitForTimeout(1_200);
    const at = await cardAt(), data = { items: [], files: [paper], dragOperationsMask: 1 };
    await wire.send("Input.dispatchDragEvent", { type: "dragEnter", x: at.x, y: at.y - 320, data });
    for (const y of [at.y - 300, at.y, at.y]) { await wire.send("Input.dispatchDragEvent", { type: "dragOver", x: at.x, y, data }); await page.waitForTimeout(120); }
    await wire.send("Input.dispatchDragEvent", { type: "drop", x: at.x, y: at.y, data });
    const line = mac().locator(".composer__kept");
    await line.waitFor({ timeout: 10_000 });
    await page.waitForTimeout(600);
    check(`${look}: the file is said over the card`, (await line.locator("span").allTextContents()).join(" ") === `${name} goes with your next message`);
    check(`${look}: the line is no wider than the box`, await mac().evaluate(() => document.querySelector(".composer__kept").getBoundingClientRect().width <= document.querySelector(".composer__box").getBoundingClientRect().width));
    const now = await cardAt();
    check(`${look}: the card stays where it was (${JSON.stringify(at)}, ${JSON.stringify(now)})`, Math.abs(at.x - now.x) <= 1 && Math.abs(at.y - now.y) <= 1);
    await shot(`file-over-card-${look}`);
    await mac().frameLocator(".box-card iframe").getByRole("button", { name: no }).click();
    await mac().locator(".composer .staged__item").waitFor({ timeout: 10_000 });
    check(`${look}: it lies in the box once the card is answered`, await line.count() === 0);
    await page.waitForTimeout(600);
    await shot(`file-after-card-${look}`);
    rmSync(paper);
  }

  await open({});
  await press('[data-bot-row="juniper"]');
  await mac().locator(".conversation__who", { hasText: "Juniper" }).waitFor({ timeout: 10_000 });
  await press(".composer__box textarea");
  await mac().locator(".composer__box textarea").fill("Yes, the same card.");
  await page.keyboard.press("Enter");
  await mac().locator(".bubble--user", { hasText: "Yes, the same card." }).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(5_000);
  await shot("mac-conversation");

  // A style and a part, saved while the mockup stands open: both are drawn at once, and the page is still the same one.
  await mac().evaluate(() => { window.sameOne = true; });
  const style = join(here, "../src/window/window.css"), part = join(here, "../src/window/Bell.tsx");
  const styleWas = readFileSync(style, "utf8"), partWas = readFileSync(part, "utf8");
  writeFileSync(style, `${styleWas}\n.window { --saved: now; }\n`);
  let drawn = false;
  for (let i = 0; i < 50 && !drawn; i++) { await page.waitForTimeout(100); drawn = await mac().evaluate(() => getComputedStyle(document.querySelector(".window")).getPropertyValue("--saved").trim() === "now"); }
  check("a saved style is drawn at once", drawn);
  const partNow = partWas.replace('title={windowText("moss.bots.notifications")}', 'title="What is new"');
  check("the bell still has the name this row changes", partNow !== partWas);
  writeFileSync(part, partNow);
  drawn = false;
  for (let i = 0; i < 80 && !drawn; i++) { await page.waitForTimeout(100); drawn = await mac().locator('.round-button[title="What is new"]').count().catch(() => 0) > 0; }
  check("a saved part is drawn at once", drawn);
  check("neither starts the page again", await mac().evaluate(() => window.sameOne === true));
  writeFileSync(style, styleWas);
  writeFileSync(part, partWas);
} catch (err) {
  errors.push(String(err?.stack ?? err));
  await shot("failed").catch(() => {});
}
await browser.close();
for (const e of [...new Set(errors)]) console.error(`mock: ${e}`);
process.exit(errors.length === 0 ? 0 : 1);
