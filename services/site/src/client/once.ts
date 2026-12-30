// Something fetched once and kept, such as the docs' search index: asked for again only while it hasn't arrived, so one
// failed request (a train's tunnel) doesn't leave the page without it until it is loaded anew.

/** `get()` answers what `make` gave, made once; a `make` that fails answers undefined, and the next `get()` tries again. */
export function keptOnceHad<T>(make: () => Promise<T>): () => Promise<T | undefined> {
  let had: Promise<T | undefined> | undefined;
  return () =>
    (had ??= make().catch(() => {
      had = undefined;
      return undefined;
    }));
}
