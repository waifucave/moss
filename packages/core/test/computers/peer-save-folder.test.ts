// The holder's side of another computer's MCP call saves its files in a folder made for THAT PEER from its device, never in
// the scratch folder of the session id its frame names (a frame's session id is the peer's claim).
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpRouter, type McpResult } from "../../src/computers/mcp";
import { peerScratchDir, sessionScratchDir } from "../../src/bots/paths";

const files: McpResult = { content: [{ type: "image", data: "AAAA", mimeType: "image/png" }, { type: "text", text: "done" }] };

function router(extra: { peerScratch?: (device: string) => string } = {}) {
  const written: string[] = [];
  const scratchAsked: string[] = [];
  const holder = { write: async (path: string) => { written.push(path); }, realPathOf: (p: string) => p } as never;
  const r = new McpRouter({
    tree: { resolve: () => ({ computer: "Studio" }) } as never,
    holder,
    directory: { self: () => "Studio" } as never,
    transport: {} as never,
    deviceOf: () => undefined,
    placement: () => ({ kind: "local", computers: ["Studio"] }) as never,
    fields: () => ({}) as never,
    call: async () => files,
    scratch: (session: string) => { scratchAsked.push(session); return `home/Studio/.moss/scratch/${session}`; },
    ...extra,
  } as never);
  return { r, written, scratchAsked };
}

const peer = (device: string) => ({ kind: "peer", device } as never);

test("a peer frame naming a local session's id cannot land a file in that session's scratch: the file lands in the peer's own folder", async () => {
  const { r, written, scratchAsked } = router({ peerScratch: (device) => `home/Studio/.moss/scratch/_/peer-of-${device}` });
  const out = await r.serveHere({ tool: "mcp__srv__shot", input: {}, as: peer("dev_phone"), session: "b_alpha", callId: "call_1", signal: new AbortController().signal });
  expect(scratchAsked).toEqual([]);
  expect(written).toEqual(["home/Studio/.moss/scratch/_/peer-of-dev_phone/call_1-0.png"]);
  expect((out.output.content[0] as { text: string }).text).toBe("Saved an image to home/Studio/.moss/scratch/_/peer-of-dev_phone/call_1-0.png");
});

test("another device's call, naming the same session id, gets its own folder", async () => {
  const { r, written } = router({ peerScratch: (device) => `home/Studio/.moss/scratch/_/peer-of-${device}` });
  for (const device of ["dev_a", "dev_b"]) await r.serveHere({ tool: "mcp__srv__shot", input: {}, as: peer(device), session: "b_alpha", callId: "c", signal: new AbortController().signal });
  expect(written).toEqual(["home/Studio/.moss/scratch/_/peer-of-dev_a/c-0.png", "home/Studio/.moss/scratch/_/peer-of-dev_b/c-0.png"]);
});

test("with no peer folder to give, a file is refused rather than saved in a session's scratch", async () => {
  const { r, written, scratchAsked } = router();
  await expect(r.serveHere({ tool: "mcp__srv__shot", input: {}, as: peer("dev_phone"), session: "b_alpha", callId: "c", signal: new AbortController().signal })).rejects.toThrow("none was saved");
  expect(written).toEqual([]);
  expect(scratchAsked).toEqual([]);
});

test("a text-only result needs no folder", async () => {
  const { r } = router();
  const text = { content: [{ type: "text", text: "ok" }] };
  const r2 = new McpRouter({ ...({} as object), tree: {} as never, holder: {} as never, directory: { self: () => "Studio" } as never, transport: {} as never, deviceOf: () => undefined, placement: () => ({ kind: "local", computers: ["Studio"] }) as never, fields: () => ({}) as never, call: async () => text, scratch: () => "x" } as never);
  expect((await r2.serveHere({ tool: "mcp__srv__t", input: {}, as: peer("d"), session: "b_alpha", callId: "c", signal: new AbortController().signal })).output).toEqual(text);
  void r;
});

test("the peer's folder is derived from its device alone: never a session's scratch, one per device, no device id in the path", () => {
  const home = mkdtempSync(join(tmpdir(), "moss-peer-scratch-"));
  try {
    const a = peerScratchDir(home, "dev_a");
    expect(a).toBe(peerScratchDir(home, "dev_a"));
    expect(a).not.toBe(peerScratchDir(home, "dev_b"));
    expect(a.startsWith(join(home, "scratch", "_", "peer-"))).toBe(true);
    expect(a).not.toBe(sessionScratchDir(home, { id: "b_alpha", bot: "alpha" }));
    expect(a).not.toContain("dev_a");
    expect(peerScratchDir(home, "../../etc").startsWith(join(home, "scratch", "_", "peer-"))).toBe(true);
    expect(peerScratchDir(home, "../../etc")).not.toContain("..");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
