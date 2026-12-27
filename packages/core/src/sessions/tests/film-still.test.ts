// A still for a film: what a sent film carries, and what the system's own tools make of one.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isFilmName } from "../film-still";
import { headerDimensions, makePreview, sendFileEntries, type ReplyFilesDeps } from "../reply-files";

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

/** Two seconds of one orange, 96 by 64. */
const FILM = Buffer.from(
  "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAOxbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAB9AAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAA"
  + "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAtx0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAB9AAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAA"
  + "AGAAAABAAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAfQAAAQAAABAAAAAAJUbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAUABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRl"
  + "b0hhbmRsZXIAAAAB/21pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAb9zdGJsAAAAv3N0c2QAAAAAAAAAAQAAAK9hdmMxAAAAAAAAAAEAAAAAAAAA"
  + "AAAAAAAAAAAAAGAAQABIAAAASAAAAAAAAAABFUxhdmM2Mi4xMS4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANWF2Y0MBZAAK/+EAGGdkAAqs2UYmwEQAAAMABAAAAwAoPEiWWAEABmjr4OSyLP34+AAAAAAQ"
  + "cGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAANZAAAAAAAAAAYc3R0cwAAAAAAAAABAAAACgAACAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAAGBjdHRzAAAAAAAAAAoAAAABAAAQAAAAAAEAACgAAAAAAQAAEAAAAAAB"
  + "AAAAAAAAAAEAAAgAAAAAAQAAKAAAAAABAAAQAAAAAAEAAAAAAAAAAQAACAAAAAABAAAQAAAAABxzdHNjAAAAAAAAAAEAAAABAAAACgAAAAEAAAA8c3RzegAAAAAAAAAAAAAACgAAAtwAAAANAAAADAAAAAwAAAAM"
  + "AAAAEwAAAA4AAAAMAAAADAAAABMAAAAUc3RjbwAAAAAAAAABAAAD4QAAAGF1ZHRhAAAAWW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRvbwAAABxkYXRhAAAA"
  + "AQAAAABMYXZmNjIuMy4xMDAAAAAIZnJlZQAAA2FtZGF0AAACrQYF//+p3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NSByMzIyMiBiMzU2MDVhIC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHls"
  + "ZWZ0IDIwMDMtMjAyNSAtIGh0dHA6Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTEgcmVmPTMgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MzoweDExMyBtZT1oZXggc3VibWU9"
  + "NyBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTE2IGNocm9tYV9tZT0xIHRyZWxsaXM9MSA4eDhkY3Q9MSBjcW09MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21h"
  + "X3FwX29mZnNldD0tMiB0aHJlYWRzPTIgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBpbnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2lu"
  + "dHJhPTAgYmZyYW1lcz0zIGJfcHlyYW1pZD0yIGJfYWRhcHQ9MSBiX2JpYXM9MCBkaXJlY3Q9MSB3ZWlnaHRiPTEgb3Blbl9nb3A9MCB3ZWlnaHRwPTIga2V5aW50PTI1MCBrZXlpbnRfbWluPTUgc2NlbmVjdXQ9"
  + "NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD00MCByYz1jcmYgbWJ0cmVlPTEgY3JmPTQwLjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAw"
  + "AIAAAAAnZYiEABP//m0LzLBdUkwQlpidLkrolKJhGXb+f/+OsDzkgB08X/ChAAAACUGaJGxBLwAJKAAAAAhBnkJ4gh8lIQAAAAgBnmF0Q/8oIAAAAAgBnmNqQ/8oIQAAAA9BmmhJqEFomUwIIf8AMWEAAAAKQZ6G"
  + "RREsEP8lIQAAAAgBnqV0Q/8oIQAAAAgBnqdqQ/8oIAAAAA9BmqlJqEFsmUwIf/8AU8A=",
  "base64",
);

const deps = (over: Partial<ReplyFilesDeps> = {}): ReplyFilesDeps => ({
  locateTree: () => undefined, treePathOf: (p) => `home/Studio${p}`, refusal: () => undefined,
  statLocal: async () => ({ size: 100 }), preview: async () => "QUJD", ...over,
});

const send = (paths: string[], display: "attach" | undefined, d: ReplyFilesDeps) => sendFileEntries(paths.map((path) => ({ given: path, check: { place: { path }, picture: false } })), display, d);

describe("a film that is sent", () => {
  test("carries a still and stays a file by its kind; one sent as a card has none, and neither has a sheet", async () => {
    const { entries } = await send(["/ok/Harbour.mp4", "/ok/Plan.xlsx"], undefined, deps());
    expect(entries).toEqual([expect.objectContaining({ name: "Harbour.mp4", kind: "file", state: "ok", preview: "QUJD" }), expect.not.objectContaining({ preview: expect.anything() })]);
    expect((await send(["/ok/Harbour.mp4"], "attach", deps())).entries[0]).not.toHaveProperty("preview");
  });

  test("isn't held up by a still that takes long: the film is sent without one", async () => {
    const { entries } = await send(["/ok/Harbour.mp4"], undefined, deps({ preview: () => new Promise(() => {}), timeoutMs: 200 }));
    expect(entries).toEqual([expect.objectContaining({ name: "Harbour.mp4", state: "ok" })]);
    expect(entries[0]).not.toHaveProperty("preview");
  });
});

describe("the still", () => {
  test("is a small picture in the film's shape, also of the library's copy, which has no ending; without a tool for it there is none", async () => {
    expect(["a.mp4", "B.MOV", "c.webm", "d.mp3", "mp4"].map(isFilmName)).toEqual([true, true, true, false, false]);
    const home = mkdtempSync(join(tmpdir(), "moss-film-"));
    homes.push(home);
    writeFileSync(join(home, "film.mp4"), FILM);
    writeFileSync(join(home, "0a1b2c"), FILM);
    const made = [await makePreview(join(home, "film.mp4")), await makePreview(join(home, "0a1b2c"), undefined, "film.mp4")];
    // Every Mac has the tool; Windows and Linux only where a film's codec or a thumbnailer is there.
    if (process.platform === "darwin") expect(made.every((m) => m !== undefined)).toBe(true);
    for (const m of made) if (m !== undefined) {
      const size = headerDimensions(Buffer.from(m, "base64"))!;
      expect(size.width / size.height).toBeCloseTo(1.5, 1);
    }
    // What isn't a film under its name has none, and nothing breaks.
    writeFileSync(join(home, "words.mp4"), "no film");
    expect(await makePreview(join(home, "words.mp4"))).toBeUndefined();
  }, 60_000);
});
