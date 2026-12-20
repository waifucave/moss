// Agent SDK 0.0.93: a call's PreToolUse hook can start early and the round can then drop the call (a sibling's
// `continue: false`, an interrupt): the runtime aborts the hook's signal. A card the hook raised for a call on another
// computer (the holder's level asks) is withdrawn by that signal: the asker sees it aborted, nothing runs there, and the
// call answers a refusal rather than waiting for an answer that will never come.
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Cluster } from "./cluster-support";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });

test("a dropped call's card on another environment is withdrawn with its hook's signal; nothing runs there", async () => {
  const seen: { aborted: boolean }[] = [];
  cluster = new Cluster();
  const opts = {
    askUser: () => async (_need: unknown, ctx: { signal?: AbortSignal }) => {
      // The card stays up until the call's signal withdraws it (the person never answers).
      await new Promise<void>((r) => { if (ctx.signal?.aborted) r(); else ctx.signal?.addEventListener("abort", () => r(), { once: true }); });
      seen.push({ aborted: ctx.signal?.aborted === true });
      return null;
    },
  };
  const studio = await cluster.add("Studio", opts);
  const laptop = await cluster.add("Laptop1", opts);
  await cluster.join();
  // The holder asks for every change.
  await laptop.node.registry.setLevel("Laptop1", "ask", { via: "terminal" });
  const drop = new AbortController();
  const ran = studio.node.tools.run("Write", { file_path: "home/Laptop1/x.txt", content: "x" }, { session: "b_luna", sessionKind: "bot", bot: "luna", callId: "w1", signal: drop.signal });
  // The card is up; the round drops the call.
  await new Promise((r) => setTimeout(r, 300));
  drop.abort();
  const r = await ran.then((x) => x, (e: Error) => ({ isError: true, output: e.message }));
  expect(r.isError).toBe(true);
  expect(seen).toEqual([{ aborted: true }]);
  expect(existsSync(join(laptop.home, "x.txt"))).toBe(false);
}, 60_000);
