import { describe, expect, test } from "bun:test";
import { firstBot, personColour } from "../client/person-colour";

const bot = (name: string, createdAt: number, extra: Record<string, unknown> = {}) => ({ name, createdAt, madeBy: { kind: "user" }, ...extra });

describe("the person's own colour", () => {
  test("is the first bot's: the one MOSS came with, else the oldest", () => {
    expect(firstBot([bot("Fern", 1), bot("MOSS", 5, { madeBy: { kind: "default" } })])?.name).toBe("MOSS");
    expect(firstBot([bot("Fern", 9), bot("Reed", 3)])?.name).toBe("Reed");
    expect(firstBot([])).toBeUndefined();
  });

  test("is the colour picked for it, with a text colour that reads on it", () => {
    expect(personColour(bot("MOSS", 1, { face: { shape: "tile", color: "#5B3FD6" } }))).toEqual({ "--cl-person": "#5B3FD6", "--cl-person-ink": "#FFFFFF", "--cl-person-mark": "#FFFFFF" });
    expect(personColour(bot("MOSS", 1, { face: { color: "#F2C94C" } }))["--cl-person-ink"]).toBe("#000000");
    expect(personColour(bot("MOSS", 1, { face: { color: "coral" } }))["--cl-person"]).toMatch(/^#[0-9A-F]{6}$/i);
  });

  test("a mark on it is white wherever white reads at 3:1, and the text's colour where it doesn't", () => {
    const mark = (color: string) => personColour(bot("MOSS", 1, { face: { color } }))["--cl-person-mark"];
    expect([mark("#F26B50"), mark("#F2C94C"), mark("coral")]).toEqual(["#FFFFFF", "#000000", "#FFFFFF"]);
  });

  test("black turns white in dark mode, and its text turns with it", () => {
    const ink = personColour(bot("MOSS", 1, { face: { color: "ink" } }));
    expect(ink["--cl-person"]).toMatch(/^light-dark\(/);
    expect(ink["--cl-person-ink"]).toBe("var(--moss-color-surface)");
  });

  test("with no bot the window names none, and the text colour stands in", () => {
    expect(personColour(undefined)).toEqual({});
  });
});
