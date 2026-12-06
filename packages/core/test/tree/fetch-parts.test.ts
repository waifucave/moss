// Lane XC's pictures, the review's should-fix 6: a picture or PDF fetched from another computer in several parts raises
// at most one card. Proven here: no level cards a read (`levelDecision`: a read is `allow` at every level), so a
// two-part fetch at each level, the strictest included, raises no card at all and every part arrives; a computer at
// read-only still serves reads. (So "a no stops all parts" has no card to answer at any level today; were a read ever
// to card, this test fails first.)
import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { LEVELS } from "@waifucave/moss-protocol";
import { levelDecision } from "../../src/contracts/approval-broker";
import { FETCH_PART } from "../../src/tree/tools";
import { Cluster } from "./cluster-support";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });

test("a two-part fetch at every level: no card, both parts", async () => {
  for (const level of LEVELS) expect([level, levelDecision(level, "read")]).toEqual([level, "allow"]);
  let asked = 0;
  cluster = new Cluster();
  const opts = { askUser: () => async () => { asked++; return null; } };
  const studio = await cluster.add("Studio", opts);
  const laptop = await cluster.add("Laptop1", opts);
  await cluster.join();
  const size = FETCH_PART + 1024;
  writeFileSync(join(laptop.home, "big.pdf"), Buffer.alloc(size, 0x25));
  for (const level of LEVELS) {
    await laptop.node.registry.setLevel("Laptop1", level, { via: "terminal" });
    await studio.node.registry.setLevel("Studio", level, { via: "terminal" });
    const parts: number[] = [];
    const got = await studio.node.tools.fetchShownLocally({ file_path: "home/Laptop1/big.pdf" }, { session: "b_luna", sessionKind: "bot", bot: "luna", callId: `f-${level}`, level }, 64 * 1024 * 1024, {
      begin: async () => {},
      part: async (b) => { parts.push(b.length); },
    });
    expect([level, got?.bytes, parts]).toEqual([level, size, [FETCH_PART, 1024]]);
  }
  expect(asked).toBe(0);
}, 60_000);
