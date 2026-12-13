// windows parity row: a session built with the daemon's defaults is offered no computer-use tool, since no helper can start here.
import { describe, expect, test } from "bun:test";
import { callOffered, defaultToolList } from "../computer-use-offered";

describe.skipIf(process.platform !== "win32")("windows parity: computer use is not offered to a session", () => {
  test("a bot or coding session built with the defaults has no computer-use tool in its capability servers", () => {
    const { all, computerUse } = defaultToolList();
    console.log(`PARITY computer-use-offered: ${all.length} capability tools across code, dispatch and chat; computer-use among them: ${computerUse.join(", ") || "none"}`);
    expect(computerUse).toEqual([]);
  });

  test("calling an offered computer-use tool answers within 10 s", async () => {
    const r = await callOffered();
    console.log(r.answered ? `PARITY computer-use-call: ${process.platform} answered in ${r.ms} ms: ${r.text}` : `PARITY computer-use-call: ${process.platform} did not answer in 60 s`);
    expect(r.answered).toBe(true);
    expect(r.ms).toBeLessThan(10_000);
  }, 90_000);
});
