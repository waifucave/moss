// What an agent's program prints before it speaks ACP (a banner, a warning, a terminal's title), with an end of line or without one: it starts.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { oddWorld, type OddWorld } from "./odd-agent";

setDefaultTimeout(60_000);
let odd: OddWorld | undefined;
afterEach(async () => { await odd?.close(); odd = undefined; });

for (const [what, printed] of [
  ["whole lines, which never were in the way,", "Welcome!\n[warn] {an update} is there\n\n"],
  ["a line with no end", "Loading {settings}... "],
  ["a terminal's title and a line", "\u001b]0;odd\u0007é\nready "],
] as const) {
  test(`${what} first: its answers are read`, async () => {
    const o = (odd = await oddWorld(`process.stdout.write(${JSON.stringify(printed)});`));
    await o.send("one");
    await o.ended(1);
    expect(o.ends()[0]).toMatchObject({ reason: "end_turn", text: "done" });
  });
}
