import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadFile } from "../src/main/ui/app-download";
import { withContext } from "../src/main/ui/app-context";

const file = (body: object) => ({ contents: [{ type: "resource", resource: { uri: "file:///exports/My%20note.txt", ...body } }] });

test("the window adds downloads beside the engine's other capabilities", () => {
  const reply = { id: 2, result: { hostCapabilities: { openLinks: {} } } };
  expect(withContext([reply], 2, {}, { downloadFile: {} })[0]).toMatchObject({ result: { hostCapabilities: { openLinks: {}, downloadFile: {} } } });
});

test("one embedded file, with its name and decoded byte count, written only where chosen", async () => {
  const dir = await mkdtemp(join(tmpdir(), "page-export-"));
  try {
    const path = join(dir, "chosen");
    const asks: unknown[] = [];
    const pick = async (name: string, size: number) => { asks.push([name, size]); return path; };
    expect(await downloadFile(file({ text: "café" }), true, pick)).toEqual({});
    expect(await readFile(path, "utf8")).toBe("café");
    expect(await downloadFile(file({ blob: "AP8=" }), true, pick)).toEqual({});
    expect([...await readFile(path)]).toEqual([0, 255]);
    expect(asks).toEqual([["My note.txt", 5], ["My note.txt", 2]]);
    expect(await downloadFile(file({ text: "draft" }), true, async () => undefined)).toEqual({ isError: true });
    expect([...await readFile(path)]).toEqual([0, 255]);
    expect(await downloadFile(file({ text: "draft" }), true, async () => dir)).toEqual({ isError: true });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("no dialog without a press, or for links, invalid data and multiple files", async () => {
  let picks = 0;
  const pick = async () => { picks++; return undefined; };
  const draft = file({ text: "draft" });
  expect(await downloadFile(draft, false, pick)).toEqual({ isError: true });
  for (const data of [file({ blob: "%" }), { contents: [{ type: "resource_link", uri: "ui://notes/a" }] }, { contents: [...draft.contents, ...draft.contents] }]) {
    expect(await downloadFile(data, true, pick)).toEqual({ isError: true });
  }
  expect(picks).toBe(0);
});
