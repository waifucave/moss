/**
 * The error a promise rejects with, taken by a plain `await`. A test that waits for a client answer with
 * `await expect(p).rejects…` runs the matcher's own wait from inside the socket callback that delivered the previous answer,
 * and on a Windows pipe the client's next read is not taken until that callback returns: the answer is then reported as
 * "request timed out". A plain await returns to the event loop and the answer arrives. Throws when the promise resolves.
 */
export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  let outcome: { error: unknown } | { value: unknown };
  try { outcome = { value: await promise }; } catch (error) { outcome = { error }; }
  if ("error" in outcome) return outcome.error;
  throw new Error(`expected the promise to reject, it resolved with ${JSON.stringify(outcome.value)}`);
}
