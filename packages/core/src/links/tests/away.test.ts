// What is said of an environment that doesn't answer (links/away.ts), and that every place that says it asks whether it is out.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { awayError, awayWords } from "../away";

test("one that can't be reached is waited for; one that is out of the person's devices isn't", () => {
  const there = "this session is there";
  expect(awayWords("Laptop", { out: () => false, there })).toBe("Laptop can't be reached now, and this session is there. Try again when it is back.");
  expect(awayWords("Laptop", { out: undefined, there, then: "Delete it when it is back." })).toBe("Laptop can't be reached now, and this session is there. Delete it when it is back.");
  expect(awayWords("Laptop", { out: () => true, there, then: "Delete it when it is back." })).toBe("Laptop isn't one of your environments any more, and this session is there.");
  expect(awayWords("Laptop", { out: (c) => c === "Laptop" })).toBe("Laptop isn't one of your environments any more.");
  expect(awayError("Laptop", { out: undefined })).toMatchObject({ code: "computer_offline", message: "Laptop can't be reached now. Try again when it is back." });
});

test("the engine says it in one place", () => {
  const src = join(import.meta.dir, "../..");
  const says = readdirSync(src, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".ts") && !/[\\/]tests?([\\/]|$)/.test(e.parentPath) && !e.name.endsWith(".test.ts"))
    .map((e) => join(e.parentPath, e.name)).filter((f) => /can't be reached now[^\n]*[Tt]ry again when it('s| is) back/.test(readFileSync(f, "utf8")));
  // (The browser of one that is out is refused before, as no environment of his.)
  expect(says.map((f) => f.slice(src.length + 1).replaceAll("\\", "/")).sort()).toEqual(["browser/elsewhere.ts", "links/away.ts"]);
});
