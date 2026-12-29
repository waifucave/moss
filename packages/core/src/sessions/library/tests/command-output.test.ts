import { expect, test } from "bun:test";
import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answerFile, type NamedFilesDeps } from "../../named-files";
import { libraryMethods } from "../rpc";
import type { Library } from "../index";

test("the first and last pieces of a 50 MiB command result come from its own environment, through the named file reader", async () => {
  const home = await mkdtemp(join(tmpdir(), "command-view-"));
  try {
    const dir = join(home, "a folder", "bash-output"), name = "abc-stdout.txt", path = join(dir, name);
    await mkdir(dir, { recursive: true });
    const size = 50 * 1024 * 1024, file = await open(path, "wx");
    try {
      await file.write("head", 0);
      await file.write("tail", size - 4);
    } finally { await file.close(); }
    const record = { type: "driver", seq: 6, event: { type: "agent_tool_call_update", status: "completed", output: `head\n[stdout: 30000 of ${size} characters shown. Full output: ${path}]` } };
    const reads: number[] = [];
    const there: NamedFilesDeps = {
      history: () => [record], session: () => ({ computer: "Studio" }), computer: "Studio", userHome: home, mossHome: home,
      ask: async () => { throw new Error("already there"); },
    };
    const here: NamedFilesDeps = {
      ...there, computer: "Laptop",
      ask: async (computer, q) => {
        expect(computer).toBe("Studio");
        if (q.offset !== undefined) reads.push(q.max!);
        return answerFile(there, q);
      },
    };
    for (const files of [here, there]) {
      const read = libraryMethods({ library: {} as Library, files: () => files, resultAt: (id, seq) => id === "s.code" && seq === 6 ? record : undefined })["library.read"];
      for (const offset of [0, size - 4]) {
        const got = await read!({ id: `r.6.${name}.s.code`, whole: true, offset, piece: 4 }, { caller: { kind: "user", client: "app" } }) as { dataBase64: string; size: number };
        expect(got.size).toBe(size);
        expect(Buffer.from(got.dataBase64, "base64").toString()).toBe(offset ? "tail" : "head");
      }
    }
    expect(reads).toEqual([4, 4]);
  } finally { await rm(home, { recursive: true, force: true }); }
});
