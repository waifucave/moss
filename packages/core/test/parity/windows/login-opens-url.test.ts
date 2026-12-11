// Windows leg of the row: `moss login` prints the sign-in address first and opens it with Windows' own URL handler
// (run directly, no `cmd` quoting); an opener that is missing or fails is not an error. No browser opens: injected.
import { describe, expect, test } from "bun:test";
import { openerArgv, printAndOpenUrl } from "../../../src/platform/open-url";

const URL_ = "https://auth.example.test/authorize?client_id=abc&state=xyz";

describe.skipIf(process.platform !== "win32")("moss login's opener on Windows", () => {
  test("moss login prints the sign-in URL and opens it with the OS's opener", async () => {
    const printed: string[] = [];
    const ran: string[][] = [];
    const r = await printAndOpenUrl(URL_, { print: (l) => printed.push(l), run: (argv) => { ran.push(argv); } });
    console.log(`parity: win32 printed-url=${printed[0]?.includes(URL_)} opener=${r.argv.slice(0, 2).join(" ")} address-is-one-argument=${r.argv.length === 3}`);
    expect(printed.join("\n")).toContain(URL_);
    expect(ran).toEqual([["rundll32", "url.dll,FileProtocolHandler", URL_]]);
    expect(openerArgv(URL_)).toEqual(ran[0]!);
  });

  test("a missing or failing opener is not an error", async () => {
    const failed = await printAndOpenUrl(URL_, { print: () => {}, run: () => { throw new Error("ENOENT"); } });
    expect(failed.argv.at(-1)).toBe(URL_);
  });
});
