// A file change in one of the person's PATH folders or tool homes (the coordinator's ruling on the security reviewer's
// finding, lane PW): a card at EVERY level, fully automatic included, naming the folder in plain words and the file,
// with no "always"; refused where nobody can answer (a turn the person didn't start). On macOS, Linux and Windows,
// through the broker with the real path judgments (`heldFolderOfAny`, `pathsClass`).
import { describe, expect, test } from "bun:test";
import type { Card, Level, Os, TurnOrigin } from "@waifucave/moss-protocol";
import { MossApprovalBroker, type MossApprovalRequest } from "../../src/approvals/broker";
import { envToolHomes, heldFolderOf, heldFolderOfAny, pathsClass } from "../../src/approvals/ordinary-paths";
import { FakeClock } from "../../src/contracts/fakes/clock";

const SYSTEMS: { os: Os; home: string; pathFolders: string[]; toolHomes: string[]; inPath: string; deeper: string; inTool: string; ordinary: string }[] = [
  { os: "macos", home: "/Users/k", pathFolders: ["/Users/k/bin", "/opt/tools/bin"], toolHomes: ["/Users/k/.rustup", "/opt/sdk"],
    inPath: "/opt/tools/bin/git", deeper: "/opt/tools/bin/sub/x.sh", inTool: "/opt/sdk/lib/x.jar", ordinary: "/Users/k/Documents/notes.md" },
  { os: "linux", home: "/home/k", pathFolders: ["/home/k/bin", "/home/k/tools/bin"], toolHomes: ["/home/k/.rustup"],
    inPath: "/home/k/tools/bin/git", deeper: "/home/k/tools/bin/sub/x.sh", inTool: "/home/k/.rustup/toolchains/x/bin/cargo", ordinary: "/home/k/code/a.ts" },
  { os: "windows", home: "C:\\Users\\k", pathFolders: ["C:\\Users\\k\\scoop\\shims", "D:\\dev\\tools\\bin"], toolHomes: ["D:\\sdk"],
    inPath: "D:\\dev\\tools\\bin\\git.cmd", deeper: "D:\\dev\\tools\\bin\\sub\\x.cmd", inTool: "D:\\sdk\\bin\\tool.exe", ordinary: "C:\\Users\\k\\Documents\\notes.md" },
];

const editOf = (paths: string[], over: Partial<MossApprovalRequest> = {}): MossApprovalRequest => ({
  kind: "tool", session: "s1", bot: "luna", origin: "user", computers: ["Studio"], effect: "edit", paths,
  fields: { title: { type: "text", text: "Change files" } }, ...over,
});

function brokerFor(sys: (typeof SYSTEMS)[number], level: Level) {
  return new MossApprovalBroker({
    clock: new FakeClock(), levels: () => level, localComputer: "Studio",
    pathClass: (paths) => pathsClass(paths, { home: sys.home, os: sys.os, pathFolders: sys.pathFolders }),
    heldFolder: (paths) => heldFolderOfAny(paths, { os: sys.os, pathFolders: sys.pathFolders, toolHomes: sys.toolHomes }),
    reviewer: async () => "safe",
  });
}

/** The next card, answered "deny" through the app's sealed frame. */
function denyNext(b: MossApprovalBroker): Promise<Card> {
  return new Promise((resolve) => {
    const off = b.watch((e) => {
      if (e.type !== "requested") return;
      off();
      void b.answer(e.card.id, { optionId: "deny", hash: e.card.hash, proof: { via: "sealed-frame", frame: b.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" }).then(() => resolve(e.card));
    });
  });
}

for (const sys of SYSTEMS) {
  describe(`a file change in a PATH folder or a tool home (${sys.os})`, () => {
    test("the folder itself or a file directly in a PATH folder; anywhere in a tool home; never deeper in a PATH folder, never a volume's root", () => {
      const o = { os: sys.os, pathFolders: sys.pathFolders, toolHomes: sys.toolHomes };
      expect(heldFolderOf(sys.inPath, o)?.kind).toBe("path");
      expect(heldFolderOf(sys.pathFolders[1]!, o)?.kind).toBe("path");
      expect(heldFolderOf(sys.deeper, o)).toBeUndefined();
      expect(heldFolderOf(sys.inTool, o)?.kind).toBe("tool");
      expect(heldFolderOf(sys.ordinary, o)).toBeUndefined();
      const root = sys.os === "windows" ? "D:\\" : "/";
      expect(heldFolderOf(sys.os === "windows" ? "D:\\x.cmd" : "/x", { os: sys.os, pathFolders: [root], toolHomes: [root] })).toBeUndefined();
    });

    for (const level of ["ask", "ask-risky", "accept-edits", "automatic"] as const) {
      test(`at ${level}: a card naming the folder in plain words and the file, with no "always"; an ordinary file as the level says`, async () => {
        const b = brokerFor(sys, level);
        for (const [path, effect] of [[sys.inPath, "edit"], [sys.inTool, "edit"], [sys.inPath, "delete"], [sys.inPath, "move"]] as const) {
          const shown = denyNext(b);
          expect(await b.request(editOf([path], { effect, ruleKey: `Write ${path}` }))).toMatchObject({ allowed: false, by: "card" });
          const card = await shown;
          expect(card.options.some((x) => x.remember !== undefined)).toBe(false);
          const reason = card.fields.reason;
          expect(reason?.type === "text" ? reason.text : "").toContain(path);
          expect(reason?.type === "text" ? reason.text : "").toMatch(path === sys.inPath ? /a folder your shells run programs from by name/ : /holds a tool's own programs/);
        }
        if (level === "automatic") {
          expect(await b.request(editOf([sys.ordinary]))).toMatchObject({ allowed: true, by: "level" });
          // Deeper in a PATH folder runs nothing by name: the level decides, as for any path.
          expect(await b.request(editOf([sys.deeper]))).toMatchObject({ allowed: true, by: "level" });
        }
      });
    }

    test("read-only refuses it as any edit; another computer's request isn't judged here", async () => {
      expect(await brokerFor(sys, "read-only").request(editOf([sys.inPath]))).toMatchObject({ allowed: false, by: "level" });
      // Another computer's paths weren't resolved here: the card every time (judged as before), never this rule's refusal.
      const b = brokerFor(sys, "automatic");
      const shown = denyNext(b);
      expect(await b.request(editOf([sys.inPath], { computers: ["Other"], origin: "routine" }))).toMatchObject({ allowed: false, by: "card" });
      const r = (await shown).fields.reason;
      expect(r?.type === "text" ? r.text : "").not.toContain("run programs from by name");
    });

    test("nobody to answer (a turn the person didn't start): refused with that reason, at every level", async () => {
      for (const level of ["ask-risky", "automatic"] as const) {
        for (const origin of ["routine", "bot", "peer", "plugin", "task-notification", "agent"] as TurnOrigin[]) {
          expect(await brokerFor(sys, level).request(editOf([sys.inPath], { origin }))).toEqual({ allowed: false, by: "held" });
        }
      }
    });
  });
}

describe("the tool homes an environment names (macOS and Linux; Windows reads the registry)", () => {
  test("existing absolute folders, RUSTUP_HOME or ~/.rustup, never the home or above it", () => {
    const there = new Set(["/opt/sdk", "/home/k/.rustup", "/home/k/.volta", "/home"]);
    const got = envToolHomes("linux", "/home/k", { JAVA_HOME: "/opt/sdk", VOLTA_HOME: "/home/k/.volta", PNPM_HOME: "relative", GOROOT: "/home", CONDA: "/missing" },
      ["JAVA_HOME", "VOLTA_HOME", "PNPM_HOME", "GOROOT", "CONDA"], (p) => there.has(p));
    expect(got).toEqual(["/opt/sdk", "/home/k/.volta", "/home/k/.rustup"]);
  });
});
