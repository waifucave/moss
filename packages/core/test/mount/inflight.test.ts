// The engine holds the helper to the hello's `inflight` (MOUNT_INFLIGHT): past it a request is refused at once with
// EAGAIN, and served again as soon as one in flight is answered.
import { describe, expect, test } from "bun:test";
import { MOUNT_INFLIGHT, MOUNT_PROTOCOL } from "@waifucave/moss-protocol";
import { MountLink } from "../../src/mount/link";

const TOKEN = "a".repeat(64);
type Msg = { id?: number; result?: unknown; error?: { data: { errno: string } } };

describe("requests in flight", () => {
  test("past the hello's inflight: EAGAIN at once; one answered, the next is served", async () => {
    const out: Msg[] = [];
    const waiting: (() => void)[] = [];
    const l = new MountLink({
      token: TOKEN, expect: { os: "linux", mechanism: "fuse" },
      facts: () => ({ mountId: "m_abcdefgh12", computer: "Studio", writable: false, watch: "none" }),
      handle: () => new Promise((r) => { waiting.push(() => r({ attr: null })); }),
      send: (b) => { for (const line of new TextDecoder().decode(b).split("\n")) if (line !== "") out.push(JSON.parse(line)); },
      close: () => {}, deadlineMs: 60_000,
    });
    const ask = (id: number, method: string, params: unknown) => l.receive(new TextEncoder().encode(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`));
    ask(0, "mount.hello", { protocol: { major: MOUNT_PROTOCOL.major, minor: 0 }, token: TOKEN, os: "linux", mechanism: "fuse" });
    for (let i = 1; i <= MOUNT_INFLIGHT; i++) ask(i, "mount.getattr", { path: "" });
    ask(1000, "mount.getattr", { path: "" });
    await Bun.sleep(1);
    expect(out.find((m) => m.id === 1000)?.error?.data.errno).toBe("EAGAIN");
    expect(out.filter((m) => m.error?.data.errno === "EAGAIN").length).toBe(1);
    waiting.shift()!();
    await Bun.sleep(1);
    ask(1001, "mount.getattr", { path: "" });
    await Bun.sleep(1);
    expect(out.find((m) => m.id === 1001)).toBeUndefined();
    for (const w of waiting.splice(0)) w();
  });
});
