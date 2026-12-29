// What another environment says while its screen is watched, and the few words the view says beside it: each has its Japanese.
import "./setup";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { IN_CONTROL, limitLine, numbersLine, OWN_CLIPBOARD, pasteProblem, RELAY_NOTICE, sessionLine } from "@waifucave/moss-plugin-sdk/screen-viewer";
import { said } from "../client/window-text";
import ja from "../locales/ja.json" with { type: "json" };

const root = join(import.meta.dir, "../../../../..");
const quoted = (file: string, of: RegExp) => [...readFileSync(join(root, file), "utf8").matchAll(of)].map((m) => m[1]!);
const japanese = () => setWindowStrings({ lang: "ja", strings: ja.strings });
afterEach(() => setWindowStrings({ lang: "en", strings: {} }));

describe("the lines said while a screen is watched", () => {
  test("every line of a helper and of the engine is known in Japanese", () => {
    const lines = [
      ...quoted("native/screen/windows/src/helper.rs", /pub const \w+_LINE: &str = "([^"]+)"/g),
      ...quoted("native/screen/windows/src/injector.rs", /pub const REFUSED: &str = "([^"]+)"/g),
      ...quoted("native/screen/linux/src/wayland/lines.rs", /pub const (?:WAITING|NO_CONTROL): &str = "([^"]+)"/g),
      ...quoted("packages/core/src/screen/host.ts", /WAITING_OVER = "([^"]+)"/g),
      ...quoted("packages/core/src/screen/permissions.ts", /export const ACCESSIBILITY_O\w+ = "([^"]+)"/g),
      ...quoted("packages/core/src/screen/clip.ts", /CLIPBOARD_ASKED = "([^"]+)"/g),
      ...quoted("packages/core/src/screen/host.ts", /ev\.none === "\w+" \? "([^"]+)"/g),
      ...quoted("packages/core/src/screen/remote.ts", /ev: "notice", text: "([^"]+)"/g),
      "install libopenh264-7 for smooth video", OWN_CLIPBOARD,
      ...quoted("packages/core/src/screen/clip.ts", /return "([^"]+)"/g), "Not copied: that is more than 8 MB.", "Not copied: that is more than 256 KB, the most through a relay.",
      ...quoted("packages/plugin-sdk/src/screen-viewer/viewer.ts", /this\.#notice\("([^"]+)"/g),
      ...[pasteProblem("png", 1, true), pasteProblem("text", 2 ** 30, false), pasteProblem("text", 2 ** 30, true)].map((why) => why!),
    ];
    expect(lines).toHaveLength(25);
    for (const line of lines) expect(said(line)).toBe(line);
    japanese();
    expect(lines.filter((line) => said(line) === line || !/[ぁ-ん]/.test(said(line)))).toEqual([]);
    expect(said("install libopenh264-7 for smooth video")).toStartWith("libopenh264-7");
  });

  test("what an environment with an older MOSS says of itself is said as today, in both languages", () => {
    const pairs = [["this computer is locked or showing a Windows security prompt; the view comes back when it closes", "this environment is locked or showing a Windows security prompt; the view comes back when it closes"],
      ["waiting for someone at the computer to allow it", "waiting for someone at the environment to allow it"]] as const;
    for (const [older, now] of pairs) expect(said(older)).toBe(now);
    japanese();
    for (const [older, now] of pairs) expect([said(older), /[ぁ-ん]/.test(said(older))]).toEqual([said(now), true]);
  });

  test("so are the view's own words beside them; a sentence of another version stays as it came", () => {
    japanese();
    const n = { fps: 31, kbps: 1, width: 1024, height: 768, delayMs: 45, path: "direct" } as const;
    expect(numbersLine(n).split(" · ").map(said).join(" · ")).toBe("毎秒31枚 · 45 ms · 1024 × 768 · 直接接続");
    const words = [IN_CONTROL, RELAY_NOTICE, sessionLine("otherUser", false), sessionLine("locked", true), sessionLine("locked", false),
      ...(["relay", "shared", "preview", "encoder", "link", "busy", "viewer"] as const).map((limit) => limitLine({ ...n, limit })!), "Little is moving on the screen", "Screen is still"];
    expect(words.filter((w) => said(w) === w)).toEqual([]);
    expect(said("a line this window has never heard")).toBe("a line this window has never heard");
  });
});
