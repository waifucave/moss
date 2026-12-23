import { describe, expect, test } from "bun:test";
import { ELECTRON_PAUSES_MS, withPauses, type InstallTry } from "./electron-install";

const REFUSED: InstallTry = { ok: false, said: "HTTPError: Response code 403 (Forbidden) for electron.zip\n    at download" };
const FETCHED: InstallTry = { ok: true, said: "" };

function run(answers: InstallTry[]): { tries: number; paused: number[]; said: string[]; error?: string } {
  let tries = 0;
  const paused: number[] = [], said: string[] = [];
  try {
    withPauses(() => answers[tries++]!, (l) => said.push(l), (ms) => paused.push(ms));
  } catch (e) { return { tries, paused, said, error: (e as Error).message }; }
  return { tries, paused, said };
}

describe("the Electron binary of a run", () => {
  test("fetched at once: one try, no pause", () => {
    expect(run([FETCHED])).toEqual({ tries: 1, paused: [], said: [] });
  });
  test("refused once: tried again after a pause, and the refusal is said", () => {
    const r = run([REFUSED, FETCHED]);
    expect(r).toMatchObject({ tries: 2, paused: [ELECTRON_PAUSES_MS[0]!] });
    expect(r.said).toEqual(["the Electron binary was not fetched (HTTPError: Response code 403 (Forbidden) for electron.zip); once more in 20 s"]);
  });
  test("refused every time: an error with the host's words", () => {
    const r = run([REFUSED, REFUSED, REFUSED]);
    expect(r).toMatchObject({ tries: 3, paused: [...ELECTRON_PAUSES_MS] });
    expect(r.error).toContain("403 (Forbidden)");
  });
});
