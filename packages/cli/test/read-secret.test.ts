import { expect, test } from "bun:test";
import { readSecret, type SecretIo } from "../src/read-secret";

/** A terminal (or a pipe) that gives these chunks and then ends. */
function typed(chunks: string[], isTTY = true) {
  const said: string[] = [], raw: boolean[] = [];
  const io: SecretIo = {
    stdin: {
      isTTY, isRaw: false, setRawMode: (on) => raw.push(on), resume() {}, pause() {},
      async *[Symbol.asyncIterator]() { for (const c of chunks) yield Buffer.from(c); },
    },
    ask: (t) => { said.push(t); }, endLine: () => { said.push("\n"); }, interrupted: () => { throw new Error("interrupted"); },
  };
  return { io, said, raw };
}

test("the hidden prompt gives the line typed, and shows none of it", async () => {
  const t = typed(["sample", "-kex\x7fy\r"]);
  expect(await readSecret("Key: ", t.io)).toBe("sample-key");
  expect(t.said).toEqual(["Key: ", "\n"]);
  expect(t.raw).toEqual([true, false]);
});

test("Ctrl+D cancels, after some characters too", async () => {
  expect(await readSecret("Key: ", typed(["\x04"]).io)).toBe("");
  expect(await readSecret("Key: ", typed(["samp", "\x04"]).io)).toBe("");
  expect(await readSecret("Key: ", typed(["samp\x04le\r"]).io)).toBe("");
});

test("a terminal that goes away in the middle cancels; a pipe's end is the end of its line", async () => {
  expect(await readSecret("Key: ", typed(["samp"]).io)).toBe("");
  expect(await readSecret("Key: ", typed(["sample-key"], false).io)).toBe("sample-key");
});

test("Ctrl+C stops the command", async () => {
  await expect(readSecret("Key: ", typed(["samp\x03"]).io)).rejects.toThrow("interrupted");
});
