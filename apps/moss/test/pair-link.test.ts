// The text of the pairing QR a phone's own Camera opens (`src/window/settings/pair-link.ts`): the engine's code as the fragment of an
// https link at the product's site, the app part right, only the picture wrapped, and that the settings plugin's copy is the same file.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { PAIR_APPS, PAIR_LINK_BASE, pairingQrText } from "../src/window/settings/pair-link";

const CODE = "clover-pair:1:AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QA";

describe("the pairing QR's text", () => {
  test("MOSS: https at the site's /pair/moss, with the engine's code exactly as the fragment", () => {
    expect(pairingQrText("moss", CODE)).toBe(`https://moss.waifucave.com/pair/moss#${CODE}`);
  });
  test("MOSS Code: /pair/code", () => {
    expect(pairingQrText("code", CODE)).toBe(`https://moss.waifucave.com/pair/code#${CODE}`);
  });
  test("the code is only ever in the fragment: nothing of it in the host, the path or a query", () => {
    for (const { app } of PAIR_APPS) {
      const u = new URL(pairingQrText(app, CODE));
      expect([u.protocol, u.host, u.pathname, u.search, u.username, u.port]).toEqual(["https:", "moss.waifucave.com", `/pair/${app}`, "", "", ""]);
      expect(u.hash).toBe(`#${CODE}`);
    }
  });
  test("a text that isn't the engine's code is drawn as it is, not made into a link", () => {
    expect(pairingQrText("moss", "moss://pair?code=KQ7-M2P")).toBe("moss://pair?code=KQ7-M2P");
    expect(pairingQrText("code", "  ")).toBe("");
  });
  test("the two apps are MOSS and MOSS Code", () => {
    expect(PAIR_APPS).toEqual([{ app: "moss", name: "MOSS" }, { app: "code", name: "MOSS Code" }]);
    expect(PAIR_LINK_BASE).toBe("https://moss.waifucave.com/pair/");
  });
  test("the settings plugin's copy is this file, byte for byte", () => {
    const here = readFileSync(join(import.meta.dir, "..", "src", "window", "settings", "pair-link.ts"), "utf8");
    const copy = readFileSync(join(import.meta.dir, "..", "..", "..", "plugins", "moss", "plugins", "settings", "client", "pair-link.ts"), "utf8");
    expect(copy).toBe(here);
  });
});
