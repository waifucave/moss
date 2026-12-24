// This machine's name: on Windows the system is asked once, elsewhere each time.
import { expect, test } from "bun:test";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { machineName } from "../../src/platform/machine-name";

test("the name is the system's own, on every system", () => {
  expect(machineName()).toBe(hostname());
  expect(machineName({ platform: "win32" })).toBe(hostname());
});

test("off Windows a changed name is seen", () => {
  let name = "one";
  const ask = () => name;
  expect(machineName({ platform: "darwin", ask })).toBe("one");
  name = "two";
  expect(machineName({ platform: "darwin", ask })).toBe("two");
});

test("the engine asks through this alone", async () => {
  const src = fileURLToPath(new URL("../../src/", import.meta.url));
  const direct: string[] = [];
  for await (const f of new Bun.Glob("**/*.ts").scan(src)) {
    const file = f.replaceAll("\\", "/");
    if (!file.includes("tests/") && file !== "platform/machine-name.ts" && /\bhostname\(\)/.test((await Bun.file(src + f).text()).replace(/\/\/.*/g, ""))) direct.push(file);
  }
  expect(direct).toEqual([]);
});
