// `outside.run`'s `closeInputAfter`: the program's input stays open after `input` is written, until its output holds the
// text. FAKE programs only (small scripts written into a temp folder and found on the PATH the door is given).
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OUTSIDE_CLOSE_GRACE_MS, outsideApi } from "../../src/plugin-host/api/outside";

const bin = mkdtempSync(join(tmpdir(), "moss-outside-close-bin-"));
const mossHome = mkdtempSync(join(tmpdir(), "moss-outside-close-moss-"));
const userHome = mkdtempSync(join(tmpdir(), "moss-outside-close-user-"));

/** A fake program: reads a line, answers it 300 ms later (`{"id":2,...}`), and exits at once when its input ends. In the
 *  `silent` mode it prints other text and never the answer; in the `stubborn` mode it ignores the end of its input. */
function fake(name: string): string {
  mkdirSync(bin, { recursive: true });
  const path = join(bin, name);
  writeFileSync(path, `#!${process.execPath}
const mode = process.argv[2] ?? "";
let buf = "";
let asked = false;
process.stdin.on("data", (d) => {
  buf += d;
  if (!asked && buf.includes("\\n")) {
    asked = true;
    if (mode === "silent") process.stdout.write("hello\\n");
    else setTimeout(() => process.stdout.write(mode === "split" ? '{"id"' : '{"id":2,"result":1}\\n'), 300);
    if (mode === "split") setTimeout(() => process.stdout.write(':2,"result":1}\\n'), 450);
  }
});
if (mode === "silent" || mode === "stubborn") setInterval(() => {}, 1000);
if (mode !== "silent") process.stdin.on("end", () => { if (mode !== "stubborn") process.exit(0); });
`);
  chmodSync(path, 0o755);
  return path;
}
fake("fakeprog");

const run = (args: string[], opts: Record<string, unknown>) => {
  const api = outsideApi({ mossHome, userHome, path: () => bin })["outside.run"]!;
  const ctx = { pluginId: "reader", record: { folder: join(mossHome, "plugins", "reader"), manifest: { host: { outside: { programs: ["fakeprog"] } } } } };
  return api(ctx as never, ["fakeprog", args, opts] as never) as Promise<{ code: number | null; stdout: string; stderr: string; timedOut?: boolean }>;
};

describe("outside.run closeInputAfter", () => {
  test("without it the input is closed at once, and a program that ends with its input gives no answer", async () => {
    const r = await run([], { input: "ask\n", timeoutMs: 5_000 });
    expect([r.code, r.stdout, r.timedOut]).toEqual([0, "", undefined]);
  });

  test("with it the input stays open until the text is printed; the program then ends by itself, not timedOut", async () => {
    const started = Date.now();
    const r = await run([], { input: "ask\n", timeoutMs: 5_000, closeInputAfter: '{"id":2,' });
    expect([r.code, r.stdout, r.timedOut]).toEqual([0, '{"id":2,"result":1}\n', undefined]);
    expect(Date.now() - started).toBeLessThan(OUTSIDE_CLOSE_GRACE_MS + 2_000);
  });

  test("the text may arrive in two pieces", async () => {
    const r = await run(["split"], { input: "ask\n", timeoutMs: 5_000, closeInputAfter: '{"id":2,' });
    expect([r.code, r.stdout, r.timedOut]).toEqual([0, '{"id":2,"result":1}\n', undefined]);
  });

  test("a one-character text works too", async () => {
    const r = await run([], { input: "ask\n", timeoutMs: 5_000, closeInputAfter: "}" });
    expect([r.code, r.stdout, r.timedOut]).toEqual([0, '{"id":2,"result":1}\n', undefined]);
  });

  test("a program that does not end when its input closes is ended after the grace, and that is not timedOut", async () => {
    const started = Date.now();
    const r = await run(["stubborn"], { input: "ask\n", timeoutMs: 20_000, closeInputAfter: '{"id":2,' });
    expect(r.timedOut).toBeUndefined();
    expect(r.stdout).toContain('{"id":2,');
    expect(r.code).toBeNull();
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  test("a program that never prints the text runs to the limit: timedOut, with what it printed", async () => {
    const r = await run(["silent"], { input: "ask\n", timeoutMs: 1_000, closeInputAfter: '{"id":2,' });
    expect([r.timedOut, r.stdout]).toEqual([true, "hello\n"]);
  });

  test("the option without an input is refused, and so is an empty or a very long text", async () => {
    await expect(run([], { closeInputAfter: "x" })).rejects.toThrow(/needs an input/);
    await expect(run([], { input: "a\n", closeInputAfter: "" })).rejects.toThrow(/closeInputAfter/);
    await expect(run([], { input: "a\n", closeInputAfter: "x".repeat(1_001) })).rejects.toThrow(/closeInputAfter/);
  });
});
