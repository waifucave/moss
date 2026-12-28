// A provider whose key the person already saved for another one: the engine lists that as a sign-in of its own (`plugin.auth.list`, its secret `savedKey`,
// only while there is such a key and the provider has none), and signing in with it takes the key over. On a page it is one more button on the key's row.
export const SAVED_KEY = "savedKey";

/** The sign-ins to draw: the one that takes a saved key over isn't a row, its index stands on the key's row (`saved`). */
export function withSavedKey<A extends { index: number; method: string; secret?: string }>(auth: readonly A[]): (A & { saved?: number })[] {
  const offer = auth.find((a) => a.method === "custom" && a.secret === SAVED_KEY), key = auth.find((a) => a.method === "api-key");
  if (offer === undefined || key === undefined) return [...auth];
  return auth.filter((a) => a !== offer).map((a) => (a === key ? { ...a, saved: offer.index } : a));
}
