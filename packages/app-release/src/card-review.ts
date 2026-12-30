/** What a card's page hears of the review of a plugin's files. The page looks ahead as it opens (`peek`, for the model's name) and shows what it is told, so a
 *  request that found nothing is refused then: the page asks again and says nothing of a review nobody asked for. After a press it is said. */
export async function reviewAnswer<T>(peek: boolean, ask: (() => Promise<T>) | undefined, said: { none: string; failed: (err: unknown) => string }): Promise<T | { state: "failed"; why: string }> {
  if (ask === undefined) {
    if (peek) throw new Error(said.none);
    return { state: "failed", why: said.none };
  }
  return peek ? ask() : ask().catch((err: unknown) => ({ state: "failed" as const, why: said.failed(err) }));
}
