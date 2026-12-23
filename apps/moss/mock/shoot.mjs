// Pictures of the mockup (serve.ts) in what it can show, taken on a CI runner, and that a person can work in it: a message sent on one
// device stands on both, a style and a part saved are drawn without the page starting again.
//
//   node apps/moss/mock/shoot.mjs <out dir>      with serve.ts running on 4178
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
page.on("pageerror", (e) => errors.push(`${e.message}`));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
const device = (name) => page.frames().find((f) => f.url().includes(`device=${name}`));
const ready = async (...names) => { for (const n of names) { for (let i = 0; i < 200 && !(await device(n)?.locator("[data-bot-row]").count().catch(() => 0)); i++) await page.waitForTimeout(100); await device(n).locator(".messages .bubble").first().waitFor({ timeout: 20_000 }); } };
const open = async (choice, ...names) => { await page.goto("about:blank"); await page.goto(site + "#" + new URLSearchParams(choice)); await ready(...names); await page.waitForTimeout(900); };
const shot = (name) => page.screenshot({ path: join(out, `mock-${name}.png`) });
// A press where the element stands on the screen: the devices are drawn smaller than they are, which Playwright's own click doesn't count.
const press = async (name, selector) => {
  const frame = device(name);
  const inside = await frame.evaluate((q) => { const r = document.querySelector(q).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: innerWidth }; }, selector);
  const at = await (await frame.frameElement()).evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; });
  const k = at.w / inside.w;
  await page.mouse.click(at.x + inside.x * k, at.y + inside.y * k);
};
const check = (what, ok) => { console.log(`${ok ? "ok" : "NOT OK"}: ${what}`); if (!ok) errors.push(what); };

try {
  for (const look of ["light", "dark"]) {
    await open({ look }, "mac", "ipad");
    await shot(`both-${look}`);
    await open({ look, mode: "window" }, "mac", "ipad");
    await shot(`narrow-window-${look}`);
    await open({ look, mode: "third" }, "mac", "ipad");
    await shot(`third-${look}`);
  }
  await open({ show: "ipad", turn: "tall", ipad: "13" }, "ipad");
  await shot("ipad-13-tall");
  await open({ show: "ipad", shortcuts: "on" }, "ipad");
  await shot("ipad-shortcuts");

  // Without a keyboard: the field brings the on-screen one, and the window makes room.
  await open({ show: "ipad", keyboard: "off" }, "ipad");
  const pad = () => device("ipad");
  const before = (await pad().locator(".composer").boundingBox()).y;
  await pad().locator(".composer__box textarea").click();
  await pad().locator(".mock-keyboard").waitFor();
  await page.waitForTimeout(300);
  check("the composer stands above the on-screen keyboard", (await pad().locator(".composer").boundingBox()).y < before - 100);
  await shot("ipad-no-keyboard");
  // A press that rests on a face opens its menu; no card stands beside a face.
  await open({ show: "ipad", keyboard: "off" }, "ipad");
  const face = await pad().locator('[data-bot-row="tansy"]').boundingBox();
  await page.mouse.move(face.x + face.width / 2, face.y + face.height / 2);
  await page.waitForTimeout(900);
  check("nothing hovers on the iPad", await pad().locator("[data-bot-tip]").count() === 0);
  await page.mouse.down();
  await page.waitForTimeout(800);
  await page.mouse.up();
  await shot("ipad-press-and-hold");
  check("a press that rests opens the bot's menu", await pad().getByText(/^Pin/).count() > 0);

  // With one: a tab walks with the focus drawn; what is sent on the iPad stands on the Mac too, and is answered.
  await open({}, "mac", "ipad");
  for (const name of ["mac", "ipad"]) { await press(name, '[data-bot-row="juniper"]'); await device(name).locator(".conversation__who", { hasText: "Juniper" }).waitFor({ timeout: 10_000 }); }
  await press("ipad", ".composer__box textarea");
  await pad().locator(".composer__box textarea").fill("Yes, the same card.");
  await page.keyboard.press("Enter");
  for (const name of ["mac", "ipad"]) await device(name).locator(".bubble--user", { hasText: "Yes, the same card." }).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(5_000);
  await shot("both-one-conversation");
  await pad().locator('[data-bot-row="juniper"]').focus();
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(300);
  await shot("ipad-focus");
  await page.keyboard.press("Control+f");
  await pad().locator(".finder").waitFor({ timeout: 5_000 });
  check("Control F opens the search on the iPad", true);
  await shot("ipad-search");

  // A style and a part, saved while the mockup stands open: both are drawn at once, and the page is still the same one.
  await pad().evaluate(() => { window.sameOne = true; });
  const style = join(here, "ipad.css"), part = join(here, "../src/window/list/Finder.tsx");
  const styleWas = readFileSync(style, "utf8"), partWas = readFileSync(part, "utf8");
  writeFileSync(style, `${styleWas}\n.list { width: 90px; }\n`);
  let drawn = false;
  for (let i = 0; i < 50 && !drawn; i++) { await page.waitForTimeout(100); drawn = await pad().evaluate(() => getComputedStyle(document.querySelector(".list")).width === "90px"); }
  check("a saved style is drawn at once", drawn);
  writeFileSync(part, partWas.replace('placeholder="Search"', 'placeholder="Find a bot"'));
  drawn = false;
  for (let i = 0; i < 80 && !drawn; i++) { await page.waitForTimeout(100); drawn = await pad().locator('.finder input[placeholder="Find a bot"]').count().catch(() => 0) > 0; }
  check("a saved part is drawn at once", drawn);
  check("neither starts the page again", await pad().evaluate(() => window.sameOne === true));
  writeFileSync(style, styleWas);
  writeFileSync(part, partWas);
} catch (err) {
  errors.push(String(err?.stack ?? err));
  await shot("failed").catch(() => {});
}
await browser.close();
for (const e of [...new Set(errors)]) console.error(`mock: ${e}`);
process.exit(errors.length === 0 ? 0 : 1);
