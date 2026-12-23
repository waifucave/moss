// A listener (`moss.voice.providers`, spec §6.6) whose provider the person set to an address of his own (`providers.<id>.baseUrl`). The core then gives that
// provider's plugin its key for that address alone: a keyed request to the provider's own host is refused before anything is sent, with `ownAddress` in the
// refusal's detail. These handlers say so, in place of what the listener makes of a request that failed.

/** What the refusal's `detail` holds (the core's `net.fetch`). */
export const OWN_ADDRESS_DETAIL = { ownAddress: true } as const;

const isOwnAddress = (err: unknown): boolean => (err as { detail?: { ownAddress?: unknown } } | null)?.detail?.ownAddress === true;

/** Why it can't be picked, after the provider's name ("OpenAI: …"). */
const WHY = "set to an address of your own, which MOSS doesn't use for speech";

type Fetch = (...args: never[]) => Promise<Response>;
interface Ctx { readonly signal: AbortSignal; readonly api: { readonly net: { readonly fetch: Fetch } } }

/** `name`'s `listen` and `ready`, which say when its key stays at the person's own address. */
export function heedingOwnAddress<A, L, B, R, C extends Ctx>(
  name: string,
  h: { listen(args: A, ctx: C): Promise<L>; ready(args: B, ctx: C): Promise<R> },
): { listen(args: A, ctx: C): Promise<L | { note: string }>; ready(args: B, ctx: C): Promise<R | { ready: false; why: string }> } {
  /** Runs a handler over a fetch that remembers whether it was refused for this. */
  const run = async <T, N>(ctx: C, call: (ctx: C) => Promise<T>, own: N): Promise<T | N> => {
    let refused = false;
    const fetch = async (...args: never[]): Promise<Response> => {
      try {
        return await ctx.api.net.fetch(...args);
      } catch (err) {
        refused ||= isOwnAddress(err);
        throw err;
      }
    };
    const answer = await call({ signal: ctx.signal, api: { net: { fetch } } } as unknown as C);
    return refused ? own : answer;
  };
  return {
    listen: (args, ctx) => run(ctx, (c) => h.listen(args, c), { note: `${name} is ${WHY}.` }),
    ready: (args, ctx) => run(ctx, (c) => h.ready(args, c), { ready: false as const, why: WHY }),
  };
}
