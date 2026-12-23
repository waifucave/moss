// What goes along with a moved session beside its folder (agents/move-list.ts): the agent's answer read, the record's files, and
// what may be offered at all.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SessionRecord } from "../../contracts/session-host";
import { filesOf, lookAt, packedOf, packingWords, recordOf, together } from "../move-list";
import { hostOs } from "../../tree/names";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

describe("the agent's answer", () => {
  test("its three lists, with the reasons; anything said before them, and a list mark or a quote round a path, is no matter", () => {
    const said = [
      "I stopped the server. Take along: see below.", "", "## Take along:", "- `/home/u/Downloads/chair.obj`: the model we work on", "* \"/home/u/My Files/wood.png\" - its texture", "1. ~/data/", "- src/a.ts: in the project anyway",
      "", "**Can stay:**", "- `/tmp/x/scratch/old.txt`", "", "Note to myself:", "The legs are done.", "", "Take along:", "the seat comes next; run `bun dev` there.",
    ].join("\n");
    expect(packedOf(said)).toBeDefined();
    expect(packedOf(said.replace("\n\nTake along:\nthe seat", "\n\nThe seat"))).toEqual({
      take: [{ path: "/home/u/Downloads/chair.obj", why: "the model we work on" }, { path: "/home/u/My Files/wood.png", why: "its texture" }, { path: "~/data/" }],
      leave: ["/tmp/x/scratch/old.txt"], note: "The legs are done.\n\nThe seat comes next; run `bun dev` there.",
    });
  });

  test("none, and an answer without the lists", () => {
    expect(packedOf("Take along:\nnone\n\nCan stay:\n- none\n\nNote to myself:\nnone")).toEqual({ take: [], leave: [], note: "" });
    expect(packedOf("I can't do that right now.")).toBeUndefined();
    expect(packingWords("Laptop", "/tmp/s")).toContain("Your scratch folder is /tmp/s");
  });
});

const call = (id: string, kind: string, rawInput: object, status = "completed"): SessionRecord[] => [
  { type: "driver", event: { type: "agent_tool_call", id, kind, title: id, status: "pending", rawInput }, seq: 0, sessionId: "s", ts: 0 }, { type: "driver", event: { type: "agent_tool_call_update", id, status }, seq: 0, sessionId: "s", ts: 0 },
];
const user = (text: string, more: object = {}): SessionRecord => ({ type: "input", disposition: "turn", input: { from: "user", text, device: "d", clientMessageId: "c", sentAt: 0, ...more }, seq: 0, sessionId: "s", ts: 0 }) as SessionRecord;

test("the record's files: attached, written, in words, in commands, read; the strongest reason counts, a failed call doesn't", () => {
  const got = recordOf([
    user("Use the chair in /u/Downloads/chair.obj, and \"/u/My Files/a b.png\". See https://x.example/a/b and src/c.ts.", { files: [{ n: 1, path: "/u/sent/log.txt" }] }),
    ...call("r", "read", { file_path: "/u/ref.txt" }), ...call("w", "edit", { file_path: "/u/out/b.obj" }), ...call("r2", "read", { file_path: "/u/out/b.obj" }),
    ...call("x", "read", { file_path: "/u/none.txt" }, "failed"), ...call("c", "execute", { command: "blender -b '/u/scenes/room 1.blend' --out /u/r.png && cat /u/ref.txt > b.txt" }),
  ]);
  expect(got.map((n) => [n.by, n.path])).toEqual([
    ["person", "/u/sent/log.txt"], ["wrote", "/u/out/b.obj"], ["words", "/u/Downloads/chair.obj"], ["words", "/u/My Files/a b.png"],
    ["read", "/u/ref.txt"], ["command", "/u/scenes/room 1.blend"], ["command", "/u/r.png"],
  ]);
  const both = together({ take: [{ path: "/u/ref.txt", why: "sizes" }], leave: ["/u/r.png", "/u/sent/log.txt"], note: "" }, got);
  expect(both.slice(0, 2)).toEqual([{ path: "/u/ref.txt", why: "sizes", by: "agent" }, { path: "/u/sent/log.txt", by: "person" }]);
  expect(both.map((n) => n.path)).not.toContain("/u/r.png");
});

describe("what may be offered", () => {
  function home() {
    const h = realpathSync(mkdtempSync(join(tmpdir(), "moss-list-")));
    temps.push(h);
    for (const [f, n] of [["project/a.txt", 1], ["Downloads/chair/chair.obj", 10], ["Downloads/chair/wood.png", 20], ["Downloads/chair/node_modules/x/i.js", 5], ["Downloads/one.txt", 3], [".ssh/id_ed25519", 4], [".moss/settings.json", 4], [".moss-received/agent_1/log.txt", 6], ["denied/x.txt", 7]] as const) {
      mkdirSync(dirname(join(h, f)), { recursive: true });
      writeFileSync(join(h, f), "x".repeat(n));
    }
    symlinkSync(join(h, ".ssh", "id_ed25519"), join(h, "Downloads", "innocent.txt"));
    symlinkSync(join(h, ".ssh"), join(h, "Downloads", "chair", "link"));
    const rule = { rule: `Read(${h}/denied/**)`, path: `${h}/denied` };
    return { h, o: { userHome: h, mossHome: join(h, ".moss"), os: hostOs(), root: join(h, "project"), own: [join(h, ".moss-received", "agent_1")], reads: () => ({ held: [rule], denyRead: [rule.path] }) as never } };
  }

  test("what is there, with its size; packages are left out of a folder, and a file in a taken folder isn't named twice", async () => {
    const { h, o } = home();
    const d = join(h, "Downloads");
    const got = await lookAt([{ path: join(d, "chair", "chair.obj"), by: "wrote" }, { path: join(d, "chair"), by: "agent", why: "the model" }, { path: "~/Downloads/one.txt", by: "read" }, { path: join(d, "gone.txt"), by: "agent" }, { path: join(h, "project", "a.txt"), by: "wrote" }, { path: join(h, ".moss-received", "agent_1", "log.txt"), by: "person" }], o);
    expect(got).toEqual([
      { path: join(d, "chair"), name: "chair", kind: "folder", size: 30, by: "agent", where: "Downloads", why: "the model", ticked: true },
      { path: join(d, "one.txt"), name: "one.txt", kind: "file", size: 3, by: "read", where: "Downloads", ticked: false },
      { path: join(h, ".moss-received", "agent_1", "log.txt"), name: "log.txt", kind: "file", size: 6, by: "person", where: ".moss-received/agent_1", ticked: true },
    ]);
    const files: string[] = [];
    for await (const f of filesOf(join(d, "chair"), o)) files.push(f.path.slice(d.length + 1));
    expect(files.sort()).toEqual(["chair/chair.obj", "chair/wood.png"]);
  });

  test("never, whoever names it: keys, MOSS's own home, what a read rule denies, the system, the home itself, and a link to one of them", async () => {
    const { h, o } = home();
    const paths = [join(h, ".ssh", "id_ed25519"), join(h, ".ssh"), join(h, "Downloads", "innocent.txt"), join(h, ".moss", "settings.json"), join(h, "denied", "x.txt"), h, dirname(h), "/usr/bin/env", join(h, "Downloads", "chair", "node_modules")];
    expect(await lookAt(paths.map((path) => ({ path, by: "agent" as const })), o)).toEqual([]);
  });
});
