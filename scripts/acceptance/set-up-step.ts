// A service the person sets up by hand, on the real app: a coding session proposes GitHub with Suggest, its card asks "Set up GitHub?", and the yes opens the
// steps on its page in Settings and turns nothing on. Nothing is asked of GitHub: no token is there, and none is given.
import type { Cdp } from "./cdp";
import { callTurn, sleep, type ExampleCtx } from "./example-steps";
import { scaled } from "./time-scale";

const treeDocs = async (cdp: Cdp) => (await cdp.documents()).filter((d) => d.url.startsWith("moss-plugin://moss/"));
const fail = (why: string): never => { throw new Error(`the set-up card: ${why}`); };

export async function setUpCardOpensItsSteps(ctx: ExampleCtx, session: string): Promise<string> {
  const glossary = ctx.requests().flatMap((r) => r.tools).findLast((t) => /(^|__)Glossary$/.test(t)) ?? fail("no request of this run offered Glossary");
  await callTurn(ctx, session, "Glossary", { load: glossary.replace(/Glossary$/, "Suggest") });
  const { result } = await callTurn(ctx, session, "Suggest", { id: "github", why: "read the issue you named" }, { answer: (card) => (card as unknown as { options: { id: string; kind: string }[] }).options.find((o) => o.kind === "approve")!.id });
  if (result.isError || !/their yes opens its steps/.test(result.text)) fail(`Suggest said: ${result.text.slice(0, 300)}`);
  // The card outlives the turn; the turn may have ended before it was up.
  const waiting = (await ctx.rpc.request<{ cards: { id: string; say?: { title?: string } }[] }>("card.list")).cards.find((c) => c.say?.title === "Set up GitHub?");
  if (waiting !== undefined) await ctx.approveCard(waiting.id);
  const end = Date.now() + scaled(30_000);
  for (;;) {
    for (const d of await treeDocs(ctx.cdp)) {
      const text = await ctx.cdp.evaluate(d.session, "(() => { const g = document.querySelector('[data-guide]'); return g ? g.innerText : null; })()").catch(() => null);
      if (typeof text !== "string" || !text.includes("Generate token")) continue;
      // Closed the person's way, so that no later step meets it.
      for (const type of ["keyDown", "keyUp"]) for (const x of await treeDocs(ctx.cdp)) await ctx.cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, x.session).catch(() => undefined);
      const { plugin } = await ctx.rpc.request<{ plugin: { enabled: boolean } }>("plugin.get", { id: "moss/github" });
      if (plugin.enabled) fail("the yes turned GitHub on");
      return "a session's set-up card opened GitHub's steps in Settings, and the yes turned nothing on";
    }
    if (Date.now() > end) fail("its steps didn't show in Settings after the yes");
    await sleep(300);
  }
}
