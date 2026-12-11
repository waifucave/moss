// Windows leg of the same row: `moss login` prints the sign-in address first and opens it with the OS's own opener; an opener that is missing or
// fails is not an error. No browser opens: the opener is injected.
import { describe, expect, test } from "bun:test";
import { openerArgv, printAndOpenUrl } from "../../../src/platform/open-url";

const URL_ = "https://auth.example.test/authorize?client_id=abc&state=xyz";
const expectedOpener: Record<string, string[]> = {
  darwin: ["open", URL_],
  win32: ["rundll32", "url.dll,FileProtocolHandler", URL_],
  linux: ["xdg-open", URL_],
};

describe.skipIf(process.platform !== "win32")("moss login's opener", () => {
  test("moss login prints the sign-in URL and opens it with the OS's opener", async () => {
    const printed: string[] = [];
    const ran: string[][] = [];
    const order: string[] = [];
    const r = await printAndOpenUrl(URL_, {
      print: (l) => { printed.push(l); order.push("print"); },
      run: (argv) => { ran.push(argv); order.push("run"); },
    });
    console.log(`parity: ${process.platform} printed=${printed.length} url-in-line=${printed[0]?.includes(URL_)} opener=${r.argv[0]} order=${order.join(">")}`);
    expect(printed.join("\n")).toContain(URL_);
    expect(order).toEqual(["print", "run"]);
    expect(ran).toEqual([expectedOpener[process.platform] ?? ["xdg-open", URL_]]);
  });

  test("a missing or failing opener is not an error", async () => {
    const throwing = await printAndOpenUrl(URL_, { print: () => {}, run: () => { throw new Error("spawn xdg-open ENOENT"); } });
    const rejecting = await printAndOpenUrl(URL_, { print: () => {}, run: async () => { throw new Error("exit 3"); } });
    expect(throwing.argv.at(-1)).toBe(URL_);
    expect(rejecting.argv.at(-1)).toBe(URL_);
  });

  test("each OS gets its own opener, the address as one argument", () => {
    expect(openerArgv(URL_, "darwin")).toEqual(["open", URL_]);
    expect(openerArgv(URL_, "win32")).toEqual(["rundll32", "url.dll,FileProtocolHandler", URL_]);
    expect(openerArgv(URL_, "linux")).toEqual(["xdg-open", URL_]);
  });
});
