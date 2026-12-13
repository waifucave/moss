// The run's last words (its table) written so they leave before the process exits: on Windows a pipe's output still pending at
// process.exit was dropped, and a CI unit whose rows had all passed was judged "the run printed no table rows".

/** Writes `text` and resolves once the write has left (its callback), or after `capMs` at most, so an exit never waits long. */
export function writeOut(text: string, o: { stream?: { write(chunk: string, cb: (err?: Error | null) => void): boolean }; capMs?: number } = {}): Promise<void> {
  const stream = o.stream ?? process.stdout;
  const capMs = o.capMs ?? 5_000;
  return new Promise<void>((done) => {
    const cap = setTimeout(done, capMs);
    stream.write(text, () => { clearTimeout(cap); done(); });
  });
}
