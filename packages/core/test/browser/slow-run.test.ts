// The daemon browser's reads of the OS's tables (the process tree, the socket table): a read its time limit killed is asked once more; anything else is passed on as it was.
import { describe, expect, test } from "bun:test";
import { retryOnceIfKilled } from "../../src/browser/daemon";

describe("a killed table read is asked once more", () => {
  test("a read killed by its limit (143) answers the second time, and the first one's time is logged", async () => {
    let calls = 0;
    let t = 0;
    const lines: string[] = [];
    const run = retryOnceIfKilled(async () => { calls++; t += 30_000; if (calls === 1) throw new Error("powershell.exe exited 143"); return "rows"; }, (l) => lines.push(l), () => t);
    expect(await run("powershell.exe", [])).toBe("rows");
    expect(calls).toBe(2);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("failed after 30000 ms");
  });

  test("a second kill, or any other answer, is passed on (the filter then refuses, as before), and an other answer is not asked again", async () => {
    let calls = 0;
    await expect(retryOnceIfKilled(async () => { calls++; throw new Error("powershell.exe exited 143"); })("powershell.exe", [])).rejects.toThrow("exited 143");
    expect(calls).toBe(2);
    calls = 0;
    await expect(retryOnceIfKilled(async () => { calls++; throw new Error("netstat exited 1"); })("netstat", [])).rejects.toThrow("exited 1");
    expect(calls).toBe(1);
  });
});
