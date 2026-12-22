// The engine's synchronous calls that can wait on a folder, a process or another program are each listed, with a reason, in
// sync-calls.txt (sync-calls.ts says what counts and how to regenerate the list). A call added, moved to another file or
// gone without the list changing fails here, so a new wait on the engine's main thread is seen when it is written.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { LIST, OFF_MAIN, OFF_MAIN_ENTRIES, SRC, offMainReasons, parseList, regeneratedReason, scan, syncCallsIn } from "./sync-calls";

const HOW = "regenerate with `bun test/main-thread/sync-calls.ts --write` from packages/core (reasons kept), then give each UNJUDGED line its reason";

describe("the engine's synchronous calls", () => {
  test("every one is in sync-calls.txt with its count, and every listed one is still there", () => {
    const listed = parseList(readFileSync(LIST, "utf8"));
    const now = scan();
    const key = (e: { file: string; call: string }) => `${e.file} | ${e.call}`;
    const have = new Map(listed.map((e) => [key(e), e]));
    const found = new Map(now.map((e) => [key(e), e]));
    const problems: string[] = [];
    for (const e of now) {
      const l = have.get(key(e));
      if (l === undefined) problems.push(`not listed: ${key(e)} (${e.n})`);
      else if (l.n !== e.n) problems.push(`listed ${l.n}, found ${e.n}: ${key(e)}`);
    }
    for (const e of listed) if (!found.has(key(e))) problems.push(`listed but gone: ${key(e)}`);
    if (problems.length > 0) throw new Error(`sync-calls.txt is out of step with the source (${HOW}):\n  ${problems.join("\n  ")}`);
  });

  test("every listed one has a reason", () => {
    const bad = parseList(readFileSync(LIST, "utf8")).filter((e) => e.reason === "" || e.reason === "UNJUDGED" || !Number.isInteger(e.n) || e.n < 1);
    expect(bad.map((e) => `${e.file} | ${e.call}`)).toEqual([]);
  });

  test("an off-main reason is the generated one: a file only a worker, a child process or the CLI reaches, never typed", () => {
    for (const e of OFF_MAIN_ENTRIES) expect(existsSync(join(SRC, e.file))).toBe(true);
    const off = offMainReasons();
    const wrong = parseList(readFileSync(LIST, "utf8")).filter((e) => regeneratedReason(e.reason, off.get(e.file)) !== e.reason || (e.reason.startsWith(OFF_MAIN) && e.reason !== off.get(e.file)));
    if (wrong.length > 0) throw new Error(`sync-calls.txt's off-main reasons are out of step with the imports (${HOW}):\n  ${wrong.map((e) => `${e.file} | ${e.call}: "${e.reason}", generated: "${off.get(e.file) ?? "none (the engine's main entry reaches it)"}"`).join("\n  ")}`);
  });

  test("a regenerate fills an unjudged line of an off-main file, drops a generated reason that no longer holds, keeps a person's", () => {
    const off = `${OFF_MAIN}a worker (w.ts)`;
    expect(regeneratedReason(undefined, off)).toBe(off);
    expect(regeneratedReason("NOT YET JUDGED (LS)", off)).toBe(off);
    expect(regeneratedReason("NOT YET JUDGED (LS)", undefined)).toBe("NOT YET JUDGED (LS)");
    expect(regeneratedReason(off, undefined)).toBe("UNJUDGED");
    expect(regeneratedReason("TO FIX (LS)", off)).toBe("TO FIX (LS)");
  });

  test("the list is sorted and has one line per file and call", () => {
    const listed = parseList(readFileSync(LIST, "utf8")).map((e) => `${e.file}\0${e.call}`);
    expect(listed).toEqual([...new Set(listed)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });

  test("the scan counts a call, a function passed on, a renamed import, a namespace import, Bun's and FFI's; not comments, strings or types", () => {
    const text = [
      `import { readFileSync, lstatSync as ls, readFile } from "node:fs";`,
      `import * as fs from "node:fs";`,
      `import { spawnSync } from "node:child_process";`,
      `// readFileSync("x") in a comment`,
      `const s = "existsSync(";`,
      `type T = typeof readFileSync;`,
      `readFileSync("a"); readFileSync("b");`,
      `const look = o.lstat ?? ls;`,
      `fs.statSync("c"); fs.promises.stat("d");`,
      `spawnSync("e");`,
      `Bun.spawnSync(["f"]); Bun.spawn(["g"]); Bun.sleepSync(1);`,
      `k.CreateFileW!(p); c.openat(1, p, 0); other.readFileSync("h");`,
      `const o2 = { readFileSync: 1 };`,
      `const { readSync: rs } = require("node:fs"); rs(1);`,
      `require("node:fs").realpathSync("i");`,
      `async function f() { const fsp = await import("node:fs"); fsp.existsSync("j"); }`,
      `new Glob("*").scanSync(".");`,
      `sock.close(); stream.write("k");`,
    ].join("\n");
    expect(Object.fromEntries(syncCallsIn(text))).toEqual({ readFileSync: 2, lstatSync: 1, statSync: 1, spawnSync: 1, "Bun.spawnSync": 1, "Bun.sleepSync": 1, "ffi CreateFileW": 1, "ffi openat": 1, readSync: 1, realpathSync: 1, existsSync: 1, "Glob.scanSync": 1 });
    // A plain name (close, poll) counts only in a file that uses FFI.
    expect(Object.fromEntries(syncCallsIn(`import { ffiLib } from "../platform/ffi";\nlib.close!(fd); lib.poll(p, 1, -1); lib.symbols.recvmsg(s); this.close(); stream.write("x");`))).toEqual({ "ffi close": 1, "ffi poll": 1, "ffi recvmsg": 1 });
  });
});
