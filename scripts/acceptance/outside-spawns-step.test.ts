import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validatePluginFolder } from "../../packages/core/src/registry/validate";
import { SPAWNS_MARKER, spawnsWrong, writeSpawns } from "./outside-spawns-step";

const root = realpathSync(mkdtempSync(join(tmpdir(), "l8-spawns-step-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const CARD = "Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running, talking to it through its input and output: /bin/cat (its process \"echo\"). It has your own access: your files, your network and your sign-ins.";

test("the plugin validates on each OS, declares its one spawn, and its OK card says what runs", async () => {
  for (const windows of [false, true]) {
    const o = writeSpawns(join(root, windows ? "win-src" : "src"), join(root, "bin"), "C:\\acc\\bun.exe", windows);
    const manifest = JSON.parse(readFileSync(join(o.dir, "moss.json"), "utf8")) as { host: { outside: { spawns: unknown } } };
    expect(manifest.host.outside.spawns).toEqual([{ name: "echo", program: o.program }]);
    expect(o.program).toBe(windows ? "C:\\acc\\bun.exe" : "/bin/cat");
    expect(o.args.length).toBe(windows ? 1 : 0);
    if (windows) continue; // a drive path validates only on Windows itself
    for (const os of ["macos", "linux"] as const) {
      const v = await validatePluginFolder(o.dir, { os });
      expect(v.issues.filter((i) => i.severity === "error")).toEqual([]);
      expect(v.okText.join("\n")).toContain(CARD);
    }
  }
  expect(readFileSync(join(root, "src", "acc-spawns", "host", "index.js"), "utf8")).toContain(SPAWNS_MARKER);
});

test("the verdict passes the row's answers and names each miss", () => {
  const report = { echoed: true, stopped: { code: null, signal: null, why: "the writer cancelled: its plugin stopped it (outside.stop)" }, second: true, ended: { code: 0, signal: null } };
  expect(spawnsWrong({ card: CARD, report })).toEqual([]);
  expect(spawnsWrong({ card: "", report })).toHaveLength(1);
  expect(spawnsWrong({ card: CARD, report: undefined })).toHaveLength(1);
  expect(spawnsWrong({ card: CARD, report: { ...report, echoed: false } })).toHaveLength(1);
  expect(spawnsWrong({ card: CARD, report: { ...report, stopped: { code: 0, signal: null } } })).toHaveLength(1);
  expect(spawnsWrong({ card: CARD, report: { ...report, ended: { code: null, signal: "SIGTERM" } } })).toHaveLength(1);
  expect(spawnsWrong({ card: CARD, report: { error: "boom" } })).toHaveLength(5);
});
