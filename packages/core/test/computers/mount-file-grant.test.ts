// A file's write grant (tree 1.4, `tree.grant` with `file`; src/tree/mount-grants.ts): a plugin's pieced write to a
// file on this computer, judged once; it covers that file and its temps beside it, from the calling device, and lives
// 15 minutes from its last use.
import { describe, expect, test } from "bun:test";
import { MountGrants, MOUNT_FILE_GRANTS_PER_DEVICE, MOUNT_GRANT_MAX_MS, MOUNT_GRANTS_PER_DEVICE } from "../../src/tree/mount-grants";

const DEVICE = "a".repeat(16);
const code = (fn: () => void): string => { try { fn(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? "error"; } };

function fileGrant() {
  let now = 1_000_000;
  const grants = new MountGrants({ os: "macos", now: () => now });
  const g = grants.add({ device: DEVICE, session: undefined, real: "/Users/p/Decks", folder: "home/Studio/Decks/big.pptx", level: "ask", file: ["/Users/p/Decks/big.pptx"] });
  const peer = { kind: "peer" as const, device: DEVICE };
  return { grants, g, peer, tick: (ms: number) => { now += ms; } };
}

describe("a file's write grant", () => {
  test("covers the file and its temps beside it, and nothing else in the folder", () => {
    const { grants, g, peer } = fileGrant();
    const at = (real: string, effect: "edit" | "move" | "delete" = "edit") => code(() => grants.check(g.id, peer, [real], effect, "ask", "ask"));
    const rows = {
      file: at("/Users/p/Decks/big.pptx"),
      temp: at("/Users/p/Decks/.big.pptx.moss-write-0123456789abcdef"),

      move: code(() => grants.check(g.id, peer, ["/Users/p/Decks/.big.pptx.moss-write-0123456789abcdef", "/Users/p/Decks/big.pptx"], "move", "ask", "ask")),
      removeTemp: at("/Users/p/Decks/.big.pptx.moss-write-0123456789abcdef", "delete"),
      sibling: at("/Users/p/Decks/other.pptx"),
      otherTemp: at("/Users/p/Decks/.other.pptx.moss-write-0123456789abcdef"),
      inside: at("/Users/p/Decks/Sub/big.pptx"),
      folder: at("/Users/p/Decks"),
    };
    console.log(`a file's write grant: ${JSON.stringify(rows)}`);
    expect(rows).toEqual({ file: "ok", temp: "ok", move: "ok", removeTemp: "ok", sibling: "refused", otherTemp: "refused", inside: "refused", folder: "refused" });
  });

  test("a temp-like name of a sibling (the file's name cut short, or longer) is refused; a long name's temp, cut at 160 bytes, is covered", () => {
    const { grants, g, peer } = fileGrant();
    const at = (real: string) => code(() => grants.check(g.id, peer, [real], "edit", "ask", "ask"));
    const long = `${"n".repeat(200)}.pptx`;
    const lg = grants.add({ device: DEVICE, session: undefined, real: "/Users/p/Decks", folder: `home/Studio/Decks/${long}`, level: "ask", file: [`/Users/p/Decks/${long}`] });
    const atLong = (real: string) => code(() => grants.check(lg.id, peer, [real], "edit", "ask", "ask"));
    const rows = {
      shortened: at("/Users/p/Decks/.big.p.moss-write-0123456789abcdef"),
      longer: at("/Users/p/Decks/.big.pptx.bak.moss-write-0123456789abcdef"),
      longCut: atLong(`/Users/p/Decks/.${"n".repeat(160)}.moss-write-0123456789abcdef`),
      longCutShorter: atLong(`/Users/p/Decks/.${"n".repeat(150)}.moss-write-0123456789abcdef`),
    };
    console.log(`temp-like names: ${JSON.stringify(rows)}`);
    expect(rows).toEqual({ shortened: "refused", longer: "refused", longCut: "ok", longCutShorter: "refused" });
  });

  test("is the calling device's: another device's request, or a session's, doesn't ride it", () => {
    const { grants, g } = fileGrant();
    const other = code(() => grants.check(g.id, { kind: "peer", device: "b".repeat(16) }, ["/Users/p/Decks/big.pptx"], "edit", "ask"));
    const session = code(() => grants.check(g.id, { kind: "peer", device: DEVICE, sessionId: "s_alpha" }, ["/Users/p/Decks/big.pptx"], "edit", "ask"));
    console.log(`another device: ${other}, a session of the same device: ${session}`);
    expect([other, session]).toEqual(["refused", "refused"]);
  });

  test("lives 15 minutes from its last use, and a level lowered to read-only voids it", () => {
    const { grants, g, peer, tick } = fileGrant();
    const use = (own: "ask" | "read-only" = "ask") => code(() => grants.check(g.id, peer, ["/Users/p/Decks/big.pptx"], "edit", own, "ask"));
    tick(MOUNT_GRANT_MAX_MS - 1_000);
    const late = use();
    tick(MOUNT_GRANT_MAX_MS - 1_000);
    const stillUsed = use();
    const readOnly = use("read-only");
    tick(MOUNT_GRANT_MAX_MS);
    const idle = use();
    console.log(`used just before 15 min: ${late}, again 15 min after that: ${stillUsed}, at read-only: ${readOnly}, idle 15 min: ${idle}, grants left ${grants.size}`);
    expect([late, stillUsed, readOnly, idle, grants.size]).toEqual(["ok", "ok", "refused", "refused", 0]);
  });

  test("file grants are counted apart from a device's command grants: open writes never use up a mount's commands", () => {
    const grants = new MountGrants({ os: "macos", now: () => 1 });
    const file = (i: number) => code(() => grants.add({ device: DEVICE, session: undefined, real: "/Users/p/Decks", folder: `home/Studio/Decks/f${i}`, level: "ask", file: [`/Users/p/Decks/f${i}`] }));
    const command = () => code(() => grants.add({ device: DEVICE, session: "s_alpha", real: "/Users/p/App", folder: "home/Studio/App", level: "ask" }));
    const files = Array.from({ length: MOUNT_FILE_GRANTS_PER_DEVICE }, (_, i) => file(i));
    const oneMore = file(MOUNT_FILE_GRANTS_PER_DEVICE);
    const commands = Array.from({ length: MOUNT_GRANTS_PER_DEVICE }, () => command());
    console.log(`file grants ${files.filter((r) => r === "ok").length} then ${oneMore}; command grants beside them ${commands.filter((r) => r === "ok").length} then ${command()}`);
    expect([files.every((r) => r === "ok"), oneMore, commands.every((r) => r === "ok"), command()]).toEqual([true, "refused", true, "refused"]);
  });
});
