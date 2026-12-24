import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { drawWhileStarting, STARTS_MS } from "../client/still-frame";

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

test("while the page starts, the frame's lowest row is left out for a moment, again and again; then the frame is whole and left alone", () => {
  const frame = document.createElement("iframe");
  drawWhileStarting(frame);
  const seen: string[] = [];
  for (let i = 0; i < 40; i++) { jest.advanceTimersByTime(25); seen.push(frame.style.clipPath); }
  const cut = seen.map((v) => v !== "");
  expect(cut.filter((v, i) => v && !cut[i - 1])).toHaveLength(4);
  // Whole for most of the time.
  expect(cut.filter(Boolean).length).toBeLessThan(14);
  jest.advanceTimersByTime(STARTS_MS);
  for (let i = 0; i < 40; i++) { jest.advanceTimersByTime(25); expect(frame.style.clipPath).toBe(""); }
});

test("a frame that goes while its page starts is whole, and nothing goes on", () => {
  const frame = document.createElement("iframe");
  const stop = drawWhileStarting(frame);
  jest.advanceTimersByTime(260);
  expect(frame.style.clipPath).not.toBe("");
  stop();
  expect(frame.style.clipPath).toBe("");
  jest.advanceTimersByTime(2_000);
  expect(frame.style.clipPath).toBe("");
});
