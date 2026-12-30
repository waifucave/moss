// A listener (`moss.voice.providers`, spec §6.6) whose provider the person set to an address of his own (`providers.<id>.baseUrl`). The core then gives that
// provider's plugin its key for that address alone: a keyed request to the provider's own host is refused before anything is sent, with `ownAddress` in the
// refusal's detail. These handlers say so, in place of what the listener makes of a request that failed. And `ready` says when all it waits for is the person's
// key (`needs`), so the page that shows it can take the key there.

/** What the refusal's `detail` holds (the core's `net.fetch`). */
export const OWN_ADDRESS_DETAIL = { ownAddress: true } as const;

const isOwnAddress = (err: unknown): boolean => (err as { detail?: { ownAddress?: unknown } } | null)?.detail?.ownAddress === true;

/** Why it can't be picked, after the provider's name ("OpenAI: …"). */
const WHY = "set to an address of your own, which MOSS doesn't use for speech";

/** What `ready` waits for: `key`, the person has given none; `new-key`, the provider refused the one he gave. */
export type ReadyNeeds = "key" | "new-key";

type Fetch = (...args: never[]) => Promise<Response>;
interface Ctx { readonly signal: AbortSignal; readonly api: { readonly net: { readonly fetch: Fetch } } }

/** Runs a handler over a fetch that remembers whether it was refused for this, or for want of a good key. */
async function run<C extends Ctx, T, N>(ctx: C, call: (ctx: C) => Promise<T>, own: N): Promise<{ answer: T | N; needs?: ReadyNeeds }> {
  let refused = false;
  let needs: ReadyNeeds | undefined;
  const fetch = async (...args: never[]): Promise<Response> => {
    try {
      const res = await ctx.api.net.fetch(...args);
      if (res.status === 401) needs = "new-key";
      return res;
    } catch (err) {
      refused ||= isOwnAddress(err);
      if ((err as { code?: unknown } | null)?.code === "no_credential") needs = "key";
      throw err;
    }
  };
  const answer = await call({ signal: ctx.signal, api: { net: { fetch } } } as unknown as C);
  return refused ? { answer: own } : { answer, ...(needs !== undefined ? { needs } : {}) };
}

/** A provider's `ready`, which says when its key stays at the person's own address, and when all it waits for is the key. */
export function readyAtOwnHost<B, R, C extends Ctx>(ready: (args: B, ctx: C) => Promise<R>): (args: B, ctx: C) => Promise<R | (R & { needs: ReadyNeeds }) | { ready: false; why: string }> {
  return async (args, ctx) => {
    const { answer, needs } = await run(ctx, (c) => ready(args, c), { ready: false as const, why: WHY });
    return needs !== undefined && (answer as { ready?: unknown } | undefined)?.ready === false ? { ...(answer as R), needs } : answer;
  };
}

/** `name`'s `listen` and `ready`, which say when its key stays at the person's own address. */
export function heedingOwnAddress<A, L, B, R, C extends Ctx>(
  name: string,
  h: { listen(args: A, ctx: C): Promise<L>; ready(args: B, ctx: C): Promise<R> },
): { listen(args: A, ctx: C): Promise<L | { note: string }>; ready(args: B, ctx: C): Promise<R | (R & { needs: ReadyNeeds }) | { ready: false; why: string }> } {
  return {
    listen: async (args, ctx) => (await run(ctx, (c) => h.listen(args, c), { note: `${name} is ${WHY}.` })).answer,
    ready: readyAtOwnHost(h.ready),
  };
}

/** `name`'s image model handlers (`moss.image.providers`), which say when its key stays at the person's own address: a picture is drawn at the maker's alone. */
export function imagesHeedingOwnAddress<A, B, R extends { ready: boolean }, C extends Ctx, H extends { ready(args: B, ctx: C): Promise<R>; draw(args: A, ctx: C): AsyncIterable<Uint8Array> }>(name: string, h: H): H {
  const why = "set to an address of your own, which MOSS doesn't use for pictures";
  /** The same context, its fetch telling when it was refused for that. */
  const watched = (ctx: C, seen: () => void): C => {
    const fetch = async (...args: never[]): Promise<Response> => {
      try {
        return await ctx.api.net.fetch(...args);
      } catch (err) {
        if (isOwnAddress(err)) seen();
        throw err;
      }
    };
    return { signal: ctx.signal, api: { net: { fetch } } } as unknown as C;
  };
  return {
    ...h,
    ready: async (args: B, ctx: C) => {
      let own = false;
      const answer = await h.ready(args, watched(ctx, () => { own = true; }));
      return own ? { ready: false as const, why } : answer;
    },
    async *draw(args: A, ctx: C) {
      let own = false;
      for await (const piece of h.draw(args, watched(ctx, () => { own = true; }))) {
        if (own) return yield new TextEncoder().encode(`${JSON.stringify({ refused: `${name} is set to an address of your own, which MOSS doesn't use for pictures.` })}\n`);
        yield piece;
      }
    },
  };
}
