// A call too large for one link message (lane XC's work rows): never read as the computer gone offline, and a Write to
// another computer past what one message carries is refused before anything is sent, with the way that carries it.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ContractError } from "../../src/contracts/common";
import { offlineAs } from "../../src/tree/remote";
import { REMOTE_WRITE_MAX } from "../../src/tree/tools";
import { Cluster } from "./cluster-support";

let cluster: Cluster;
afterEach(() => cluster?.close());

describe("offlineAs", () => {
  test("offline and closed are an environment offline; a frame too large is said as that; anything else is left as it is", () => {
    expect((offlineAs("Beta", new ContractError("closed", "x")) as ContractError).code).toBe("computer_offline");
    const big = offlineAs("Beta", new ContractError("refused", "a frame is at most 16777216 bytes")) as ContractError;
    expect(big.code).toBe("invalid");
    expect(big.message).toBe("the call to Beta is larger than one link message carries (16777216 bytes); nothing was sent");
    const other = new ContractError("refused", "no");
    expect(offlineAs("Beta", other)).toBe(other);
  });
});

describe("a Write to another environment past one link message", () => {
  test("refused before sending, in the holder's words with the cp hint; one just under goes", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    const laptop = await cluster.add("Laptop1");
    await cluster.get("Laptop1").node.registry.setLevel("Laptop1", "automatic", { via: "terminal" });
    await cluster.join();
    const ctx = { session: "s_alpha", sessionKind: "bot" as const, bot: "alpha", callId: "c1", cwd: "home/Laptop1" };
    const r = await studio.node.tools.run("Write", { file_path: "home/Laptop1/big.txt", content: "a".repeat(REMOTE_WRITE_MAX + 1) }, ctx);
    expect(r.isError).toBe(true);
    expect((r.output as { message: string }).message).toBe(`home/Laptop1/big.txt: a write carries at most ${REMOTE_WRITE_MAX} bytes to another environment (this one is ${REMOTE_WRITE_MAX + 1}). To carry a big file there, write it in this environment and use Bash: cp <that file> home/Laptop1/big.txt`);
    expect(existsSync(join(laptop.home, "big.txt"))).toBe(false);
    // Multi-byte text counts in bytes.
    const wide = await studio.node.tools.run("Write", { file_path: "home/Laptop1/wide.txt", content: "é".repeat(REMOTE_WRITE_MAX / 2 + 1) }, { ...ctx, callId: "c2" });
    expect(wide.isError).toBe(true);
    const ok = await studio.node.tools.run("Write", { file_path: "home/Laptop1/ok.txt", content: "a".repeat(1024) }, { ...ctx, callId: "c3" });
    expect(ok.isError).toBe(false);
  });
});
