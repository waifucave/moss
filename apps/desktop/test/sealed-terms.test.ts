import { describe, expect, test } from "bun:test";
import { sealedTermsText } from "../src/main/sealed-terms";

const GOOD = { ratio: 0.99839, vis: 0, bw: 84.125, bh: 33.31, iw: 84, ih: 33, fw: 85, fh: 34, dpr: 1 };

describe("sealedTermsText", () => {
  test("a good object gives the exact text", () => {
    expect(sealedTermsText(GOOD)).toBe("ratio 0.9984, isVisible no, button 84.13x33.31, seen 84.00x33.00, frame 85x34, scale 1");
    expect(sealedTermsText({ ...GOOD, ratio: 1, vis: 1, dpr: 1.25 })).toBe("ratio 1.0000, isVisible yes, button 84.13x33.31, seen 84.00x33.00, frame 85x34, scale 1.25");
  });

  test("a missing field, a string, NaN, Infinity, an array, null and a number give nothing", () => {
    const { dpr: _d, ...missing } = GOOD;
    expect(sealedTermsText(missing)).toBeUndefined();
    expect(sealedTermsText("ratio 1")).toBeUndefined();
    expect(sealedTermsText({ ...GOOD, ratio: Number.NaN })).toBeUndefined();
    expect(sealedTermsText({ ...GOOD, bw: Number.POSITIVE_INFINITY })).toBeUndefined();
    expect(sealedTermsText({ ...GOOD, fh: "34" })).toBeUndefined();
    expect(sealedTermsText([1, 2, 3, 4, 5, 6, 7, 8, 9])).toBeUndefined();
    expect(sealedTermsText(null)).toBeUndefined();
    expect(sealedTermsText(undefined)).toBeUndefined();
    expect(sealedTermsText(7)).toBeUndefined();
  });

  test("out-of-range values are clamped to 0 .. 100000", () => {
    expect(sealedTermsText({ ...GOOD, ratio: -3, bw: 1e9, fw: -5, dpr: 5e6 })).toBe("ratio 0.0000, isVisible no, button 100000.00x33.31, seen 84.00x33.00, frame 0x34, scale 100000");
  });

  test("an extra field is ignored and never printed", () => {
    const text = sealedTermsText({ ...GOOD, secret: "dummy123", note: 42 });
    expect(text).toBe("ratio 0.9984, isVisible no, button 84.13x33.31, seen 84.00x33.00, frame 85x34, scale 1");
    expect(text).not.toContain("dummy123");
  });
});
