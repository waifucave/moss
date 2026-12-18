// The Linux holder's input for a command another computer keeps open: the runtime's `onSpawned` handed to the port (`attachInput`).
import { describe, expect, test } from "bun:test";
import { attachInput } from "../../src/fence/peer-folder-linux";
import { ToolInput } from "../../src/tree/tool-input";

const flush = () => new Promise<void>((r) => setTimeout(r, 20));

function runtimeInput() {
  const wrote: string[] = [];
  let closed = 0;
  return {
    wrote,
    get closed() { return closed; },
    info: { writeStdin: async (d: string) => { wrote.push(d); }, closeStdin: () => { closed++; } },
  };
}

describe("attachInput", () => {
  test("input written to the port reaches the runtime's pipe in order, and eof closes it once", async () => {
    const port = new ToolInput();
    const r = runtimeInput();
    attachInput(port, undefined)(r.info);
    await port.write(Buffer.from("one\n"));
    await port.write(Buffer.from("two\n"));
    port.eof();
    await flush();
    expect(r.wrote.join("")).toBe("one\ntwo\n");
    expect(r.closed).toBe(1);
  });

  test("a character split between two pieces arrives whole", async () => {
    const port = new ToolInput();
    const r = runtimeInput();
    attachInput(port, undefined)(r.info);
    const bytes = Buffer.from("é\n");
    await port.write(bytes.subarray(0, 1));
    await port.write(bytes.subarray(1));
    await flush();
    expect(r.wrote.join("")).toBe("é\n");
  });

  test("input and eof that came before the command started are delivered after the text it was given, in order", async () => {
    const port = new ToolInput();
    await port.write(Buffer.from("early\n"));
    port.eof();
    const r = runtimeInput();
    attachInput(port, "first\n")(r.info);
    await flush();
    expect(r.wrote.join("")).toBe("first\nearly\n");
    expect(r.closed).toBe(1);
  });

  test("a runtime with no input pipe attaches nothing", async () => {
    const port = new ToolInput();
    attachInput(port, undefined)({});
    // Nothing attached: the input waits for a writer that never comes, and is held (not lost) for it.
    await port.write(Buffer.from("x"));
    expect(port.open).toBe(true);
  });
});
