// The PATH the sandbox's own children (setup, the reap task, the heal, the DCOM check) run with is built from the
// Windows folder of this computer (`SystemRoot`), not from `C:\Windows`. Pure: runs on any OS.
import { describe, expect, test } from "bun:test";
import { minimalChildEnv } from "../../src/fence/win-sandbox";

describe("the sandbox's tools PATH is built from SystemRoot", () => {
  test("a Windows folder that is not C:\\Windows", () => {
    const e = minimalChildEnv({ SystemRoot: "D:\\WINNT", PATH: "C:\\evil" } as NodeJS.ProcessEnv);
    console.log(`[parity] sandbox tools PATH for SystemRoot D:\\WINNT: ${e.PATH}`);
    expect(e.PATH).toBe("D:\\WINNT\\System32;D:\\WINNT;D:\\WINNT\\System32\\Wbem;D:\\WINNT\\System32\\WindowsPowerShell\\v1.0");
    expect(e.SystemRoot).toBe("D:\\WINNT");
  });
});
