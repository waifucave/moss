import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { iconSources } from "./ui-icons";
import art from "../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import sessions from "../packages/plugin-sdk/src/ui/session-icons/session-icons.json" with { type: "json" };

test("the native icon names, ink and paths match the UI kit byte for byte", () => {
  for (const [file, text] of iconSources()) {
    expect(readFileSync(join(import.meta.dir, "..", file), "utf8"), file).toBe(text);
  }
});

test("a session choice and a control with the same name use one drawing", () => {
  const paths: Readonly<Record<string, string>> = art.paths;
  for (const icon of sessions.icons) {
    if (paths[icon.id] !== undefined) expect(icon).toEqual({ id: icon.id, paths: [paths[icon.id]] });
  }
});
