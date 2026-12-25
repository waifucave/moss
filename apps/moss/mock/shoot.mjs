// Pictures of the mockup (serve.ts) in what it can show, taken on a CI runner, and that a person can work in it: a message sent is
// answered, a style and a part saved are drawn without the page starting again.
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
  const style = join(here, "../src/window/window.css"), part = join(here, "../src/window/list/Finder.tsx");
  const styleWas = readFileSync(style, "utf8"), partWas = readFileSync(part, "utf8");
  writeFileSync(style, `${styleWas}\n.list { width: 90px; }\n`);
  let drawn = false;
  for (let i = 0; i < 50 && !drawn; i++) { await page.waitForTimeout(100); drawn = await mac().evaluate(() => getComputedStyle(document.querySelector(".list")).width === "90px"); }
  check("a saved style is drawn at once", drawn);
  writeFileSync(part, partWas.replace('placeholder="Search"', 'placeholder="Find a bot"'));
  drawn = false;
  for (let i = 0; i < 80 && !drawn; i++) { await page.waitForTimeout(100); drawn = await mac().locator('.finder input[placeholder="Find a bot"]').count().catch(() => 0) > 0; }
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
