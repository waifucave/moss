// The plugins the person opened last: kept over a start, newest first, and nothing where nothing readable stands.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OPENED_LAST_MAX, OpenedLast } from "../opened-last";

const inHome = async (fn: (home: string, file: string) => Promise<void>) => {
  const home = mkdtempSync(join(tmpdir(), "moss-opened-"));
  try { await fn(home, join(home, "run", "panels", "opened-last.json")); } finally { rmSync(home, { recursive: true, force: true }); }
};

test("the newest stands first, each once, and the next start knows them", () => inHome(async (home, file) => {
  const o = new OpenedLast(home);
  await o.ready;
  expect(o.placeOf("office")).toBeUndefined();
  for (const id of ["office", "media", "office", "mochi-maker"]) await o.opened(id);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(["mochi-maker", "office", "media"]);
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  let read = 0;
  const next = new OpenedLast(home, { read: () => { read++; } });
  await next.ready;
  expect([read, ...["mochi-maker", "office", "media", "scene"].map((id) => next.placeOf(id))]).toEqual([1, 0, 1, 2, undefined]);
}));

test("one opened before the file was read stands before what was kept; no more than the most are kept", () => inHome(async (home) => {
  const o = new OpenedLast(home);
  for (let i = 0; i < OPENED_LAST_MAX + 5; i++) await o.opened(`plugin-${i}`);
  const next = new OpenedLast(home);
  await next.opened("scene");
  expect([next.placeOf("scene"), next.placeOf(`plugin-${OPENED_LAST_MAX + 4}`), next.placeOf("plugin-5")]).toEqual([0, 1, undefined]);
}));

test("a file that isn't the list is nothing yet", () => inHome(async (home, file) => {
  mkdirSync(join(home, "run", "panels"), { recursive: true });
  for (const text of ["{", "{}", '[1, null, "../x"]']) {
    writeFileSync(file, text);
    const o = new OpenedLast(home);
    await o.ready;
    expect(o.placeOf("office")).toBeUndefined();
  }
}));
