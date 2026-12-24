import { describe, expect, test } from "bun:test";
import { ownsPosition, parseShard } from "../plugins/moss/plugins/shell/gallery/shard.mjs";

describe("the shell gallery's shards (MOSS_GALLERY_SHARD=i/n)", () => {
  test("no value is shard 1 of 1, and i/n is read", () => {
    expect(parseShard(undefined)).toEqual({ index: 1, count: 1 });
    expect(parseShard("")).toEqual({ index: 1, count: 1 });
    expect(parseShard("3/4")).toEqual({ index: 3, count: 4 });
  });

  test("a value that is not i/n with 1 <= i <= n is refused", () => {
    for (const bad of ["0/4", "5/4", "1/0", "2", "a/b", "1/2/3", "-1/2", " 1/2"]) expect(() => parseShard(bad)).toThrow();
  });

  test("every (theme, story) pair lands in exactly one shard, for n = 1..12 and any number of stories", () => {
    for (const stories of [0, 1, 2, 3, 7, 10, 143, 383, 384, 385]) {
      const pairs = ["light", "dark"].flatMap((theme, t) => Array.from({ length: stories }, (_, k) => ({ theme, story: k, position: t * stories + k })));
      for (let n = 1; n <= 12; n++) {
        const owners = pairs.map((p) => Array.from({ length: n }, (_, i) => i + 1).filter((i) => ownsPosition({ index: i, count: n }, p.position)));
        expect(owners.every((o) => o.length === 1)).toBe(true);
        if (n === 1) expect(owners.every((o) => o[0] === 1)).toBe(true);
        // The shares are as even as the list allows: they differ by at most one pair. Leg 1 draws two more galleries, so its share is half as large.
        const [first, ...others] = Array.from({ length: n }, (_, i) => owners.filter((o) => o[0] === i + 1).length);
        if (n === 1) continue;
        expect(Math.max(...others) - Math.min(...others)).toBeLessThanOrEqual(1);
        expect(Math.abs(first! * 2 - others[0]!)).toBeLessThanOrEqual(2);
      }
    }
  });
});
