import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UPDATE_NEWS_FILE, UpdateNews } from "../src/main/news";

const homes: string[] = [];
const home = () => { const h = mkdtempSync(join(tmpdir(), "moss-news-")); homes.push(h); return h; };
afterAll(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); });

test("only a version the updater brought has news, once it runs and until the person looked", () => {
  const h = home();
  // A fresh copy, a new version put there by hand, or a home with no release behind it.
  expect(new UpdateNews(h, "1.4.0").page()).toBeUndefined();
  new UpdateNews(h, "1.4.0").downloaded("1.5.0");
  expect(new UpdateNews(h, "1.4.0").page()).toBeUndefined();
  const now = new UpdateNews(h, "1.5.0");
  expect(now.page()).toBe("https://github.com/waifucave/moss/releases/tag/v1.5.0");
  now.looked();
  expect(now.page()).toBeUndefined();
});

test("a version that isn't one is neither noted nor shown", () => {
  const h = home();
  new UpdateNews(h, "../else").downloaded("../else");
  expect(new UpdateNews(h, "../else").page()).toBeUndefined();
  writeFileSync(join(h, UPDATE_NEWS_FILE), "../else\n");
  expect(new UpdateNews(h, "../else").page()).toBeUndefined();
});
