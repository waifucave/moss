// windows parity row: a session built with the daemon's defaults is offered no computer-use tool, since no helper can start here.
import { describe, expect, test } from "bun:test";
import { defaultToolList } from "../computer-use-offered";

describe.skipIf(process.platform !== "win32")("windows parity: computer use is not offered to a session", () => {
  test("a bot or coding session built with the defaults has no computer-use tool in its capability servers", () => {
    const { all, computerUse } = defaultToolList();
    console.log(`PARITY computer-use-offered: ${all.length} capability tools across code, dispatch and chat; computer-use among them: ${computerUse.join(", ") || "none"}`);
    expect(computerUse).toEqual([]);
  });
});
