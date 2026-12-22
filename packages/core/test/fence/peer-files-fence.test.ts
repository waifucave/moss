// What another computer's calls saved (`<MOSS home>/peer-files/`, bots/peer-files.ts) is written by the engine alone: no runner
// can create, rename, replace or remove anything under it, at any level (the fence has no level: the MOSS home is
// write-denied to every runner and a bot's write rule opens only `scratch/<x>/` and `bots/<x>/memory/`); a read is allowed
// as for the rest of the home. A paired computer's call is held to the MOSS home's read-deny here too, with ONE exception that
// lives in the holder, not the fence: its own folder, read-only (tree/holder.ts `#peerOwnRead`, pinned both ways in
// test/tree/peer-files-read.test.ts).
import { describe, expect, test } from "bun:test";
import { policyAllows } from "../../src/contracts/fence";
import { MossFence } from "../../src/fence/fence";

const moss = "/home/me/.moss";
const fence = new MossFence({ os: "linux", home: "/home/me", mossHome: moss, temp: "/tmp", canonical: (p) => p });
const paths = [`${moss}/peer-files`, `${moss}/peer-files/peer-${"a".repeat(24)}`, `${moss}/peer-files/peer-${"a".repeat(24)}/call_1-0.png`];

describe("peer-files/ is the engine's alone", () => {
  for (const [who, caller] of [["a bot's conversation", { sessionId: "s1", memoryOf: "luna" }], ["a coding session", { sessionId: "c1" }]] as const) {
    test(`${who}: a write, an unlink or a rename anywhere under it is refused; a read is allowed`, () => {
      const policy = fence.policy(caller);
      for (const p of paths) {
        for (const op of ["write", "unlink", "rename"] as const) expect([who, op, p, policyAllows(policy, op, p, "linux")]).toEqual([who, op, p, false]);
      }
      // A bot reads the MOSS home (its open access); a coding session never did, and still doesn't.
      if (who.startsWith("a bot")) for (const p of paths.slice(1)) expect([p, policyAllows(policy, "read", p, "linux")]).toEqual([p, true]);
    });
  }

  test("the same refusals through the fence's own check (the holder's door for a bot and for a paired environment's call)", () => {
    for (const caller of [{ kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" }, { kind: "peer", device: "dev_a" }] as const) {
      const ctx = fence.forCaller(caller as never);
      for (const p of paths.slice(1)) {
        // A bot reads it (its open access); a paired computer's call is held to the MOSS home's read-deny like the rest of the home.
        if (caller.kind === "session") expect(ctx.check({ op: "read", path: p }).allowed).toBe(true);
        expect(ctx.check({ op: "write", path: p }).allowed).toBe(false);
        expect(ctx.check({ op: "delete", path: p }).allowed).toBe(false);
        expect(ctx.check({ op: "move", path: p, to: `${moss}/scratch/luna/x` }).allowed).toBe(false);
        expect(ctx.check({ op: "move", path: `${moss}/scratch/luna/x`, to: p }).allowed).toBe(false);
      }
    }
  });
});
