import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { taskPictures } from "../task-pictures";
import { runWords } from "../../code-routines/service";

test("only pictures named in the instructions, in order, within the message limit", async () => {
  const root = mkdtempSync(join(tmpdir(), "moss-brief-"));
  try {
    const path = join(root, "first photo.png");
    const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    writeFileSync(path, Buffer.from(data, "base64"));
    const line = `[Image #1: ${path}]`;
    const picture = { mimeType: "image/png", data, n: 1, path };
    expect(await taskPictures(`Compare these.\n${line}\n${line}`, root, () => true)).toEqual([picture]);
    expect(await taskPictures(runWords(line, undefined), root, () => true)).toEqual([picture]);
    expect(await taskPictures(`> ${line}\nSee ${path}`, root, () => true)).toEqual([]);
    expect(await taskPictures(line, root, () => false)).toEqual([]);
    const task = Array.from({ length: 21 }, (_, i) => `[Image #${i + 1}: ${path}]`).join("\n");
    expect((await taskPictures(task, root, () => true)).map((p) => p.n)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  } finally { rmSync(root, { force: true, recursive: true }); }
});
