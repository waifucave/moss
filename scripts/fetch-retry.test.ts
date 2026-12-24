// The scripts' download retry (scripts/fetch-retry.ts): busy answers and dropped connections are tried again, bounded; every other
// answer is returned at once.
import { describe, expect, test } from "bun:test";
import { fetchWithRetry, retryDelayMs } from "./fetch-retry";

const answer = (status: number, headers: Record<string, string> = {}) => new Response(status === 200 ? "ok" : "no", { status, headers });
const dropped = (code: string) => Object.assign(new Error(`connection: ${code}`), { code });

function stand(seq: Array<Response | Error>) {
  const asked: string[] = [];
  const waits: number[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    const next = seq.shift()!;
    if (next instanceof Error) throw next;
    return next;
  };
  return { asked, waits, o: { fetch, sleep: async (ms: number) => { waits.push(ms); }, now: () => 0 } };
}

describe("the wait before the next try", () => {
  test("Retry-After in seconds or as a date, else 2, 4, 8 s; never over 30 s", () => {
    expect(retryDelayMs("3", 1)).toBe(3000);
    expect(retryDelayMs(new Date(10_000).toUTCString(), 1, 0)).toBe(10_000);
    expect([1, 2, 3].map((a) => retryDelayMs(null, a))).toEqual([2000, 4000, 8000]);
    expect(retryDelayMs("3600", 1)).toBe(30_000);
  });
});

describe("a download tried again", () => {
  test("a 429 with Retry-After, then the file: two tries, the server's wait taken", async () => {
    const s = stand([answer(429, { "retry-after": "5" }), answer(200)]);
    const res = await fetchWithRetry("https://example.test/a", {}, s.o);
    expect(res.status).toBe(200);
    expect(s.asked).toHaveLength(2);
    expect(s.waits).toEqual([5000]);
  });

  test("a reset connection, then the file", async () => {
    const s = stand([dropped("ECONNRESET"), answer(200)]);
    expect((await fetchWithRetry("https://example.test/a", {}, s.o)).status).toBe(200);
    expect(s.waits).toEqual([2000]);
  });

  test("busy to the end: four tries, then the last answer, which the caller reports", async () => {
    const s = stand([answer(503), answer(503), answer(503), answer(503)]);
    expect((await fetchWithRetry("https://example.test/a", {}, s.o)).status).toBe(503);
    expect(s.asked).toHaveLength(4);
    expect(s.waits).toEqual([2000, 4000, 8000]);
  });

  test("the waits stay within their bound: a Retry-After past it ends the tries", async () => {
    const s = stand([answer(429, { "retry-after": "30" }), answer(429, { "retry-after": "30" }), answer(429, { "retry-after": "30" })]);
    expect((await fetchWithRetry("https://example.test/a", {}, s.o)).status).toBe(429);
    expect(s.waits).toEqual([30_000, 30_000]);
  });

  test("a server that is unwell for a moment (500, 502, 503, 504), then the file", async () => {
    for (const status of [500, 502, 503, 504]) {
      const s = stand([answer(status), answer(200)]);
      expect((await fetchWithRetry("https://example.test/a", {}, s.o)).status).toBe(200);
      expect(s.waits).toEqual([2000]);
    }
  });

  test("a 404, another clear no or another error is returned or thrown at once: a retry hides no real fault", async () => {
    for (const status of [400, 403, 404, 410]) {
      const s = stand([answer(status)]);
      expect((await fetchWithRetry("https://example.test/a", {}, s.o)).status).toBe(status);
      expect(s.waits).toEqual([]);
    }
    const s = stand([new TypeError("invalid URL")]);
    await expect(fetchWithRetry("https://example.test/a", {}, s.o)).rejects.toThrow("invalid URL");
    expect(s.asked).toHaveLength(1);
  });
});
