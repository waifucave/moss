import { describe, expect, test } from "bun:test";
import { DEFAULT_SHARD, readShard, shardBot } from "@waifucave/moss-plugin-sdk/ui";
import { personColour } from "../client/person-colour";

const of = (seam: string) => personColour({ seed: "Garden", seam });
const light = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m) as [number, number]; return (x + 0.05) / (y + 0.05); };
const pair = (value: string) => /^light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\)$/i.exec(value)!.slice(1) as [string, string];
const SEAMS = ["#E5A72E", "#1AAAAB", "#8688EE", "#F68756", "#161A33", "#F6F4EE"];

describe("the person's own colour", () => {
  test("is their shard's own colour; without a choice, that of the shard MOSS Code comes with", () => {
    expect(of("#1AAAAB")["--cl-person"]).toBe("#1AAAAB");
    expect(personColour({ seed: "Garden" })["--cl-person"]).toBe(shardBot({ seed: "Garden" }).seam);
    expect(personColour(readShard(undefined))["--cl-person"]).toBe(shardBot(DEFAULT_SHARD).seam);
  });

  test("the send arrow and words read on it, whatever the colour", () => {
    for (const seam of SEAMS) {
      const v = of(seam);
      expect([seam, ratio(v["--cl-person-mark"]!, seam) >= 3, ratio(v["--cl-person-ink"]!, seam) >= 4.5]).toEqual([seam, true, true]);
    }
  });

  test("thin marks in it keep 3:1 on the window's ground in light and dark, and so does the knob on a switch", () => {
    for (const seam of SEAMS) {
      const [day, night] = pair(of(seam)["--cl-person-line"]!);
      const [dayMark, nightMark] = pair(of(seam)["--cl-person-line-mark"]!);
      expect([seam, ratio(day, "#FFFFFF") >= 3, ratio(night, "#191919") >= 3, ratio(dayMark, day) >= 3, ratio(nightMark, night) >= 3]).toEqual([seam, true, true, true, true]);
    }
  });
});
