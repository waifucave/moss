// Read on another computer's files (lane XC's work rows): a file that isn't text is refused by its holder before any
// decoding, with the way that does copy it; a Read that shows fewer lines than the file has says so, in the runtime's
// own Read's words; and LS is no tree tool.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isText } from "../../src/tree/holder";
import { decodeCounting, TREE_TOOLS } from "../../src/tree/tools";
import { Cluster } from "./cluster-support";
import { JUDGED } from "./here-support";

let cluster: Cluster;
afterEach(() => cluster?.close());

async function two() {
  cluster = new Cluster();
  const studio = await cluster.add("Studio");
  const laptop = await cluster.add("Laptop1");
  await cluster.get("Laptop1").node.registry.setLevel("Laptop1", "automatic", { via: "terminal" });
  await cluster.join();
  return { studio, laptop };
}
const ctx = { session: "s_alpha", sessionKind: "bot" as const, bot: "alpha", callId: "c1", cwd: "home/Laptop1" };
const lines = (n: number) => Array.from({ length: n }, (_, k) => `line ${k + 1}`).join("\n") + "\n";

describe("isText", () => {
  test("text, a NUL, invalid UTF-8, and a part cut inside a character", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(isText(enc("café ✓\n"))).toBe(true);
    expect(isText(new Uint8Array([0x61, 0x00, 0x62]))).toBe(false);
    expect(isText(new Uint8Array([0x61, 0xff, 0x62]))).toBe(false);
    const word = enc("✓✓"); // 3 bytes each
    expect(isText(word.subarray(0, 4))).toBe(false);
    expect(isText(word.subarray(0, 4), false, true)).toBe(true);
    expect(isText(word.subarray(1), true, false)).toBe(true);
    expect(isText(word.subarray(1))).toBe(false);
  });
});

describe("Read on another environment", () => {
  test("a binary file is refused before decoding, naming its size and cp; an Edit of it is refused and it stays as it was", async () => {
    const { studio, laptop } = await two();
    mkdirSync(join(laptop.home, "w"), { recursive: true });
    const bytes = new Uint8Array(4096).map((_, k) => (k * 151 + 7) & 0xff);
    writeFileSync(join(laptop.home, "w", "bin.dat"), bytes);
    const r = await studio.node.tools.run("Read", { file_path: "home/Laptop1/w/bin.dat" }, ctx);
    expect(r.isError).toBe(true);
    expect((r.output as { message: string }).message).toBe("home/Laptop1/w/bin.dat is not a text file (4096 bytes). To copy it to another environment, use Bash: cp home/Laptop1/w/bin.dat home/<Environment>/…");
    const e = await studio.node.tools.run("Edit", { file_path: "home/Laptop1/w/bin.dat", old_string: "a", new_string: "b" }, { ...ctx, callId: "c2" });
    expect(e.isError).toBe(true);
    expect(new Uint8Array(readFileSync(join(laptop.home, "w", "bin.dat")))).toEqual(bytes);
    // A file with a NUL byte and nothing else odd: refused for Read and Edit alike.
    writeFileSync(join(laptop.home, "w", "zero-byte.txt"), "a\u0000b\n");
    expect((await studio.node.tools.run("Read", { file_path: "home/Laptop1/w/zero-byte.txt" }, { ...ctx, callId: "c4" })).isError).toBe(true);
    const nulEdit = await studio.node.tools.run("Edit", { file_path: "home/Laptop1/w/zero-byte.txt", old_string: "a", new_string: "c" }, { ...ctx, callId: "c5" });
    expect((nulEdit.output as { message: string }).message).toBe("home/Laptop1/w/zero-byte.txt isn't valid UTF-8 text (it has a NUL byte); an Edit would rewrite bytes it couldn't decode, so it is refused");
    expect(readFileSync(join(laptop.home, "w", "zero-byte.txt"), "utf8")).toBe("a\u0000b\n");
  });

  test("Latin-1 text: read as the runtime's Read reads it, U+FFFD and a line saying so; its Edit refused, its bytes unchanged", async () => {
    const { studio, laptop } = await two();
    const latin = Buffer.from("caf\xe9 \xfcber\nline two\n", "latin1");
    writeFileSync(join(laptop.home, "latin.txt"), latin);
    const r = await studio.node.tools.run("Read", { file_path: "home/Laptop1/latin.txt" }, ctx);
    expect(r.isError).toBe(false);
    expect(r.output).toBe("     1\tcaf\uFFFD \uFFFDber\n     2\tline two\n[2 bytes of latin.txt could not be shown as text]");
    const e = await studio.node.tools.run("Edit", { file_path: "home/Laptop1/latin.txt", old_string: "line two", new_string: "x" }, { ...ctx, callId: "c2" });
    expect((e.output as { message: string }).message).toBe("home/Laptop1/latin.txt isn't valid UTF-8 text (some of its bytes aren't UTF-8); an Edit would rewrite bytes it couldn't decode, so it is refused");
    expect(Buffer.compare(readFileSync(join(laptop.home, "latin.txt")), latin)).toBe(0);
    // The file's own U+FFFD (valid UTF-8) is no note.
    writeFileSync(join(laptop.home, "own.txt"), "a \uFFFD b\n");
    expect(String((await studio.node.tools.run("Read", { file_path: "home/Laptop1/own.txt" }, { ...ctx, callId: "c3" })).output)).toBe("     1\ta \uFFFD b");
  });

  test("an Edit of a file with a BOM keeps the BOM", async () => {
    const { studio, laptop } = await two();
    writeFileSync(join(laptop.home, "bom.txt"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("hello\n")]));
    const e = await studio.node.tools.run("Edit", { file_path: "home/Laptop1/bom.txt", old_string: "hello", new_string: "hi" }, ctx);
    expect(e.isError).toBe(false);
    expect([...readFileSync(join(laptop.home, "bom.txt"))]).toEqual([0xef, 0xbb, 0xbf, ...Buffer.from("hi\n")]);
  });

  test("a picture or a PDF on another computer: told to copy it here, where Read shows it; the copy is byte for byte", async () => {
    const { studio, laptop } = await two();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
    writeFileSync(join(laptop.home, "p.PNG"), png);
    writeFileSync(join(laptop.home, "d.pdf"), "%PDF-1.4 text-ish\n");
    const r = await studio.node.tools.run("Read", { file_path: "home/Laptop1/p.PNG" }, ctx);
    expect(r.isError).toBe(true);
    expect((r.output as { message: string }).message).toBe("home/Laptop1/p.PNG is an image (15 bytes) on Laptop1; Read shows a picture only from this environment's own disk for now. Copy it here with Bash: cp home/Laptop1/p.PNG home/Studio/… and Read the copy.");
    const d = await studio.node.tools.run("Read", { file_path: "home/Laptop1/d.pdf" }, { ...ctx, callId: "c2" });
    expect((d.output as { message: string }).message).toStartWith("home/Laptop1/d.pdf is a PDF (18 bytes) on Laptop1; Read shows a PDF only");
    if (process.platform === "win32") return;
    const cp = await studio.node.tools.run("Bash", { command: "cp home/Laptop1/p.PNG home/Studio/p.PNG" }, { ...ctx, callId: "c3", cwd: "home/Studio", here: JUDGED });
    expect(cp.isError).toBe(false);
    expect(new Uint8Array(readFileSync(join(studio.home, "p.PNG")))).toEqual(png);
  });

  test("2,500 lines: 2,000 and the line saying how to read the rest; exactly 2,000: no such line", async () => {
    const { studio, laptop } = await two();
    writeFileSync(join(laptop.home, "long.txt"), lines(2500));
    writeFileSync(join(laptop.home, "full.txt"), lines(2000));
    const long = String((await studio.node.tools.run("Read", { file_path: "home/Laptop1/long.txt" }, ctx)).output);
    const rows = long.split("\n").filter((l) => /^\s*\d+\t/.test(l));
    expect(rows.length).toBe(2000);
    expect(long.endsWith("\n\n[PARTIAL: showing lines 1-2000 of 2500 total lines in long.txt. Call again with offset=2001 to continue.]")).toBe(true);
    const rest = String((await studio.node.tools.run("Read", { file_path: "home/Laptop1/long.txt", offset: 2001 }, { ...ctx, callId: "c2" })).output);
    expect(rest.split("\n")[0]).toBe("  2001\tline 2001");
    expect(rest).not.toContain("PARTIAL");
    // Just past the last line: an empty read, as the runtime's Read; further: an error in its words.
    expect(await studio.node.tools.run("Read", { file_path: "home/Laptop1/long.txt", offset: 2501 }, { ...ctx, callId: "c5" })).toMatchObject({ output: "", isError: false });
    expect(await studio.node.tools.run("Read", { file_path: "home/Laptop1/long.txt", offset: 2502 }, { ...ctx, callId: "c6" })).toMatchObject({ output: "Error: offset 2502 is beyond long.txt's 2500 lines", isError: true });
    const full = String((await studio.node.tools.run("Read", { file_path: "home/Laptop1/full.txt" }, { ...ctx, callId: "c3" })).output);
    expect(full).not.toContain("PARTIAL");
    expect(full.split("\n").length).toBe(2000);
    // An explicit limit is what was asked for: no line, as the runtime's Read.
    expect(String((await studio.node.tools.run("Read", { file_path: "home/Laptop1/long.txt", limit: 10 }, { ...ctx, callId: "c4" })).output)).not.toContain("PARTIAL");
  });

  test("the character limit: cut at a whole line and said; a long line is cut and said", async () => {
    const { studio, laptop } = await two();
    writeFileSync(join(laptop.home, "wide.txt"), Array.from({ length: 100 }, () => "x".repeat(1990)).join("\n") + "\n");
    writeFileSync(join(laptop.home, "oneline.txt"), `${"y".repeat(2500)}\n`);
    const wide = String((await studio.node.tools.run("Read", { file_path: "home/Laptop1/wide.txt" }, ctx)).output);
    expect(wide.length).toBeLessThan(100_000);
    const shown = wide.split("\n").filter((l) => /^\s*\d+\t/.test(l)).length;
    expect(shown).toBeLessThan(100);
    expect(wide).toContain(`[PARTIAL: showing lines 1-${shown} of 100 total lines in wide.txt. Call again with offset=${shown + 1} to continue.]`);
    const big = await studio.node.tools.run("Read", { file_path: "home/Laptop1/wide.txt", limit: 100 }, { ...ctx, callId: "c2" });
    expect(big.isError).toBe(true);
    expect(String(big.output)).toContain("-character limit per read -- reduce limit and retry");
    const one = String((await studio.node.tools.run("Read", { file_path: "home/Laptop1/oneline.txt" }, { ...ctx, callId: "c3" })).output);
    expect(one).toContain("y [line truncated]");
    expect(one).toEndWith("\n[500 characters omitted beyond column 2000. Split long lines in a copy before reading it.]");
  });

  test("LS is no tree tool", async () => {
    expect((TREE_TOOLS as readonly string[]).includes("LS")).toBe(false);
    const { studio } = await two();
    expect(studio.node.tools.owns("LS", { path: "home/Laptop1" })).toBe(false);
  });
});

describe("decodeCounting: the one decode, and the bytes it showed as U+FFFD", () => {
  test("bad bytes counted, the file's own U+FFFD not, a BOM kept", () => {
    expect(decodeCounting(Buffer.from("plain"))).toEqual({ text: "plain", replaced: 0 });
    expect(decodeCounting(Buffer.from([0x61, 0xff, 0x62, 0xfe]))).toEqual({ text: "a\uFFFDb\uFFFD", replaced: 2 });
    expect(decodeCounting(Buffer.concat([Buffer.from("x\uFFFDy"), Buffer.from([0xc3])]))).toEqual({ text: "x\uFFFDy\uFFFD", replaced: 1 });
    expect(decodeCounting(Buffer.from([0xef, 0xbb, 0xbf, 0x61])).text).toBe("\uFEFFa");
  });
});
