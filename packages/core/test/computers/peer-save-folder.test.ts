// The holder's side of another computer's MCP call saves its files in a folder made for THAT PEER from its device, written by the
// engine itself, never in the scratch folder of the session id its frame names (a frame's session id is the peer's claim).
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpRouter, type McpResult } from "../../src/computers/mcp";
import { peerFilesDir, peerFilesRoot, sessionScratchDir } from "../../src/bots/paths";

const files: McpResult = { content: [{ type: "image", data: "AAAA", mimeType: "image/png" }, { type: "text", text: "done" }] };

function router(extra: { peerFiles?: (device: string) => { folder: string; write: (name: string, file: { base64: boolean; data: string }) => void } } = {}) {
  const written: string[] = [];
  const holderWrites: string[] = [];
  const scratchAsked: string[] = [];
  const holder = { write: async (path: string) => { holderWrites.push(path); }, realPathOf: (p: string) => p } as never;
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
  return { r, written, holderWrites, scratchAsked };
}

const peer = (device: string) => ({ kind: "peer", device } as never);
const run = (r: McpRouter, device: string, session = "b_alpha", input: unknown = {}) => r.serveHere({ tool: "mcp__srv__shot", input, as: peer(device), session, callId: "call_1", signal: new AbortController().signal });

test("a peer frame naming a local session's id cannot land a file in that session's scratch: the engine writes it in the peer's own folder", async () => {
  const x = router({ peerFiles: (device) => ({ folder: `home/Studio/.moss/peer-files/of-${device}`, write: (n) => { x.written.push(`${device}/${n}`); } }) });
  const out = await run(x.r, "dev_phone");
  expect(x.scratchAsked).toEqual([]);
  expect(x.holderWrites).toEqual([]);
  expect(x.written).toEqual(["dev_phone/call_1-0.png"]);
  expect((out.output.content[0] as { text: string }).text).toBe("Saved an image to home/Studio/.moss/peer-files/of-dev_phone/call_1-0.png");
});

test("another device's call, naming the same session id, gets its own folder", async () => {
  const x = router({ peerFiles: (device) => ({ folder: `home/Studio/.moss/peer-files/of-${device}`, write: (n) => { x.written.push(`${device}/${n}`); } }) });
  for (const device of ["dev_a", "dev_b"]) await run(x.r, device);
  expect(x.written).toEqual(["dev_a/call_1-0.png", "dev_b/call_1-0.png"]);
});

test("with no peer folder to give, a file is refused rather than saved in a session's scratch", async () => {
  const x = router();
  await expect(run(x.r, "dev_phone")).rejects.toThrow("none was saved");
  expect(x.holderWrites).toEqual([]);
  expect(x.scratchAsked).toEqual([]);
});

test("a call that names a folder (saveTo) still saves through the holder, judged by the fence", async () => {
  const x = router({ peerFiles: () => ({ folder: "never", write: () => { throw new Error("not the engine's folder"); } }) });
  const r = new McpRouter({
    tree: { resolve: () => ({ computer: "Studio" }) } as never, holder: { write: async (p: string) => { x.holderWrites.push(p); }, realPathOf: (p: string) => p } as never,
    directory: { self: () => "Studio" } as never, transport: {} as never, deviceOf: () => undefined,
    placement: () => ({ kind: "remote" }) as never, fields: () => ({ saveTo: "saveTo" }) as never, call: async () => files, scratch: () => "x",
    peerFiles: () => { throw new Error("not the engine's folder"); },
  } as never);
  await run(r, "dev_a", "b_alpha", { saveTo: "home/Studio/designs" });
  expect(x.holderWrites).toEqual(["home/Studio/designs/call_1-0.png"]);
});

test("the peer's folder is derived from its device alone: outside scratch, never a session's folder, one per device, no device id in the path", () => {
  const home = mkdtempSync(join(tmpdir(), "moss-peer-files-"));
  try {
    const a = peerFilesDir(home, "dev_a");
    expect(a).toBe(peerFilesDir(home, "dev_a"));
    expect(a).not.toBe(peerFilesDir(home, "dev_b"));
    expect(a.startsWith(join(peerFilesRoot(home), "peer-"))).toBe(true);
    expect(a.startsWith(join(home, "scratch"))).toBe(false);
    expect(a).not.toBe(sessionScratchDir(home, { id: "b_alpha", bot: "alpha" }));
    expect(a).not.toContain("dev_a");
    expect(peerFilesDir(home, "../../etc")).not.toContain("..");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
