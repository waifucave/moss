// The small previews of a code session's pictures: the person's own and those an agent read, recorded after what they belong to.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PICTURE_PREVIEW_B64_MAX_LENGTH } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { DurableSessionHost } from "../durable-host";
import { pictureReadBy, shownSize } from "../picture-previews";
import type { ReplyFilesDeps } from "../reply-files";
import { projectRecords, type WireEvent } from "../wire";

const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

function open(kind: "coding" | "bot", over: Partial<ReplyFilesDeps> = {}) {
  const home = mkdtempSync(join(tmpdir(), "moss-picture-previews-"));
  homes.push(home);
  const made: string[] = [];
  const deps: ReplyFilesDeps = {
    locateTree: () => undefined,
    treePathOf: () => undefined,
    refusal: (p) => (p.includes("refused") ? "the person's read rules" : undefined),
    preview: async (p) => (made.push(p), p.includes("broken") ? undefined : "QUJD"),
    ...over,
  };
  const host = new DurableSessionHost({ home, clock: new FakeClock(), replyFiles: () => deps });
  const driver = new FakeSessionDriver();
  host.open(kind === "bot" ? { id: "s1", kind, bot: "alpha", computer: "Studio" } : { id: "s1", kind, computer: "Studio" }, driver);
  const send = (images: { n: number; path: string }[]) => host.sendUser("s1", { text: images.map((i) => `[Image #${i.n}]`).join(" ") || "go", device: "d1", sentAt: 1, clientMessageId: `m${Math.random()}`, ...(images.length > 0 ? { images } : {}) });
  const shown = (pictures = true): WireEvent[] => projectRecords(host.history("s1"), { kind, pictures }).filter((e) => e.type === "picture_preview");
  return { host, driver, made, send, shown };
}

describe("the pictures of a person's message", () => {
  test("each gets a small preview that names its message and its number, and the message itself doesn't wait for it", async () => {
    let done: (v: string) => void = () => undefined;
    const s = open("coding", { preview: () => new Promise((r) => { done = r; }) });
    const { seq } = await s.send([{ n: 1, path: "/shots/cart.png" }]);
    expect(projectRecords(s.host.history("s1"), { kind: "coding" })[0]).toMatchObject({ type: "user_message", seq, images: [{ n: 1, path: "/shots/cart.png" }] });
    expect(s.shown()).toEqual([]);
    done("QUJD");
    await flush();
    expect(s.shown()).toEqual([expect.objectContaining({ message: seq, n: 1, name: "cart.png", preview: "QUJD" })]);
  });

  test("one none can be made of keeps its name alone, and so does one too large to carry", async () => {
    const s = open("coding", { preview: async (p) => (p.includes("huge") ? "A".repeat(PICTURE_PREVIEW_B64_MAX_LENGTH + 4) : undefined) });
    await s.send([{ n: 1, path: "/shots/broken.png" }, { n: 2, path: "/shots/huge.png" }]);
    await flush();
    expect(s.shown()).toEqual([]);
  });

  test("in a bot's conversation the person's own pictures have one too", async () => {
    const s = open("bot");
    const { seq } = await s.send([{ n: 1, path: "/shots/cart.png" }]);
    await flush();
    expect(s.shown()).toMatchObject([{ message: seq, n: 1, name: "cart.png", preview: "QUJD" }]);
  });

  test("only a reader that asks for pictures is sent them (never a phone)", async () => {
    const s = open("coding");
    await s.send([{ n: 1, path: "/shots/cart.png" }]);
    await flush();
    expect(s.shown(true)).toHaveLength(1);
    expect(s.shown(false)).toEqual([]);
  });
});

describe("the pictures an agent read", () => {
  test("a finished read of a picture gets one, by its call; a failed read, another file and a file its read rules keep from it get none", async () => {
    const s = open("coding");
    await s.send([]);
    await flush();
    const read = (id: string, file: string, status: string) => {
      s.driver.emit({ type: "agent_tool_call", id, kind: "read", title: `Read ${file}`, status: "in_progress", rawInput: { file_path: file } });
      s.driver.emit({ type: "agent_tool_call_update", id, status, output: "" });
    };
    read("c1", "/shots/menu.png", "completed");
    read("c2", "/shots/gone.png", "failed");
    read("c3", "/src/cart.ts", "completed");
    read("c4", "/refused/taxes.png", "completed");
    await flush();
    expect(s.shown().map((e) => [e.callId, e.name])).toEqual([["c1", "menu.png"]]);
    expect(s.made).toEqual(["/shots/menu.png"]);
    s.driver.end();
  });

  test("which calls read a picture", () => {
    expect(pictureReadBy({ type: "tool_call", name: "Read", argsJson: '{"file_path":"/a/b.PNG"}' })).toBe("/a/b.PNG");
    expect(pictureReadBy({ type: "agent_tool_call", kind: "read", title: "Read /a/my shot.jpg" })).toBe("/a/my shot.jpg");
    expect(pictureReadBy({ type: "agent_tool_call", kind: "read", title: "x", rawInput: { path: "C:\\shots\\b.webp" } })).toBe("C:\\shots\\b.webp");
    expect(pictureReadBy({ type: "agent_tool_call", kind: "read", title: "Read shots/b.png" })).toBeUndefined();
    expect(pictureReadBy({ type: "agent_tool_call", kind: "edit", title: "Edit /a/b.svg", rawInput: { file_path: "/a/b.svg" } })).toBeUndefined();
    expect(pictureReadBy({ type: "tool_call", name: "Read", argsJson: "{" })).toBeUndefined();
  });
});

/** The head of a JPEG of this size; `turned`: what its EXIF says of how it is shown. */
const jpeg = (width: number, height: number, turned?: number): Buffer => {
  const exif = turned === undefined ? Buffer.alloc(0) : Buffer.concat([
    Buffer.from([0xff, 0xe1, 0x00, 0x22]), Buffer.from("Exif\0\0II*\0", "latin1"), Buffer.from([8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, turned, 0, 0, 0, 0, 0, 0, 0]),
  ]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), exif, Buffer.from([0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0, 0xff, 0xd9])]);
};

describe("how large a sent picture is shown", () => {
  test("its message says it, turned where the photo says so; a file that says nothing has none, and what a client says of it doesn't count", async () => {
    const s = open("bot");
    const at = (name: string, bytes: Buffer): string => { const p = join(homes.at(-1)!, name); writeFileSync(p, bytes); return p; };
    const wide = at("wide.jpg", jpeg(400, 300)), turned = at("turned.jpg", jpeg(400, 300, 6)), odd = at("odd.png", Buffer.from("no picture"));
    expect([shownSize(wide), shownSize(turned), shownSize(odd), shownSize("/nowhere.png")]).toEqual([{ width: 400, height: 300 }, { width: 300, height: 400 }, undefined, undefined]);
    await s.send([{ n: 1, path: turned }, { n: 2, path: odd, width: 9, height: 9 } as never]);
    expect(projectRecords(s.host.history("s1"), { kind: "bot" })[0]).toMatchObject({ images: [{ n: 1, path: turned, width: 300, height: 400 }, { n: 2, path: odd }] });
    expect((projectRecords(s.host.history("s1"), { kind: "bot" })[0]!.images as object[])[1]).toEqual({ n: 2, path: odd });
  });
});
