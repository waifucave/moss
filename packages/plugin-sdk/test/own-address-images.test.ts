// A model plugin's image handlers where the person set the provider to an address of his own: nothing is drawn there, and the sentence says why.
import { describe, expect, test } from "bun:test";
import { imagesHeedingOwnAddress, OWN_ADDRESS_DETAIL } from "../src/api/own-address";

type Ctx = { signal: AbortSignal; api: { net: { fetch(url: string): Promise<Response> } } };
const ctx = (refuses: boolean): Ctx => ({ signal: new AbortController().signal, api: { net: { fetch: async () => { if (refuses) throw Object.assign(new Error("refused"), { detail: OWN_ADDRESS_DETAIL }); return new Response("ok"); } } } });
/** Handlers that take a failed request as their own trouble, as the SDK's do. */
const inner = {
  ready: async (_a: unknown, c: Ctx) => { await c.api.net.fetch("u").catch(() => undefined); return { ready: true }; },
  async *draw(_a: unknown, c: Ctx) { await c.api.net.fetch("u").catch(() => undefined); yield new TextEncoder().encode("theirs\n"); },
  models: () => ["m"],
};
const read = async (it: AsyncIterable<Uint8Array>): Promise<string> => { let s = ""; for await (const p of it) s += new TextDecoder().decode(p); return s; };

describe("image handlers at an address of the person's own", () => {
  const h = imagesHeedingOwnAddress("OpenAI", inner);
  test("say so", async () => {
    expect(await h.ready({}, ctx(true))).toEqual({ ready: false, why: "set to an address of your own, which MOSS doesn't use for pictures" } as never);
    expect(JSON.parse(await read(h.draw({}, ctx(true))))).toEqual({ refused: "OpenAI is set to an address of your own, which MOSS doesn't use for pictures." });
  });
  test("and are the handlers themselves otherwise", async () => {
    expect(await h.ready({}, ctx(false))).toEqual({ ready: true });
    expect(await read(h.draw({}, ctx(false)))).toBe("theirs\n");
    expect(h.models()).toEqual(["m"]);
  });
});
