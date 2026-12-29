// A file that is replaced whole gets all of its new text or stays as it was: a disk nearly full may take only a part of one
// `writeSync`, which must not be renamed over the good file.
import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeOwnerOnly } from "../src/approvals/app-access";
import { fileRuleStore } from "../src/approvals/rule-store";
import { writeTextAtomic } from "../src/sdk-files";

/** Runs `write` while every `writeSync` takes the first five bytes alone, as a disk nearly full does. */
function short(write: () => void): void {
  const real = fs.writeSync;
  const spy = spyOn(fs, "writeSync").mockImplementation(((fd: number, data: string | Uint8Array) => real(fd, Buffer.from(data).subarray(0, 5))) as typeof fs.writeSync);
  try { write(); } finally { spy.mockRestore(); }
}
const dir = (): string => mkdtempSync(join(tmpdir(), "short-writes-"));

test("the runtime's settings are written whole", () => {
  const path = join(dir(), "settings.json");
  const text = `${JSON.stringify({ permissions: { allow: ["Read(//a/**)"] } })}\n`;
  short(() => writeTextAtomic(path, text));
  expect(readFileSync(path, "utf8")).toBe(text);
});

test("the answers for apps are written whole", () => {
  const at = dir();
  const text = `${JSON.stringify({ version: 1, apps: [] })}\n`;
  short(() => writeOwnerOnly(at, join(at, "app-access.json"), text));
  expect(readFileSync(join(at, "app-access.json"), "utf8")).toBe(text);
});

test("the saved rules are written whole", () => {
  const at = dir();
  const store = fileRuleStore(at);
  store.load();
  short(() => store.save([{ keyHash: "a".repeat(64), display: "Run the tests", computers: ["Studio"], cardId: "card_one", savedAt: 1 }]));
  expect(fileRuleStore(at).load().map((r) => r.display)).toEqual(["Run the tests"]);
});
