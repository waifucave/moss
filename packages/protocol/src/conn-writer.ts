/** Minimal writable surface ConnWriter needs (Bun's TCP socket satisfies it). */
export interface WritableSocket {
  write(buf: Uint8Array): number;
  end(): void;
}

/**
 * Bounded outbound queue per connection (spec §5 backpressure).
 * Also handles Bun's per-write byte cap: partial writes are queued and
 * flushed on drain, so large frames are never silently truncated.
 * A consumer that can't keep up is disconnected — it resyncs from its last seq.
 */
export class ConnWriter {
  private queue: Uint8Array[] = [];
  private buffered = 0;
  private dead = false;
  /** Inside `beginBulk()`…`endBulk()`: the cap is not checked. */
  private bulk = false;
  /** The backlog a bulk run left behind, on top of the cap. It only ever SHRINKS (as the client
   *  drains), so it is a one-time allowance for that backlog, never extra room for live traffic. */
  private allowance = 0;
  /** What the queue went through (a heartbeat silence or a late event is read against them): the most bytes it held, the
   *  drains it took, and the longest it stayed non-empty. */
  private peak = 0;
  private drainCount = 0;
  private backlogSince: number | undefined;
  private longestMs = 0;

  /** `failed`: told once when the socket can't be written to any more. The engine's goes to its log; a command a person runs in a
   *  terminal says it in its own words. */
  constructor(private readonly socket: WritableSocket, private readonly capBytes = 4 * 1024 * 1024, private readonly failed: (line: string) => void = (line) => console.error(line)) {}

  get bufferedBytes(): number { return this.buffered; }

  /** The queue's history so far: its peak in bytes, its drains, and its longest backlog in ms (the one still open included). */
  stats(now = Date.now()): { peakBytes: number; drains: number; longestBacklogMs: number } {
    const open = this.backlogSince === undefined ? 0 : now - this.backlogSince;
    return { peakBytes: this.peak, drains: this.drainCount, longestBacklogMs: Math.max(this.longestMs, open) };
  }

  /**
   * A bounded burst the caller is producing synchronously — an attach REPLAY of a session's whole
   * log. The slow-consumer cap guards against a client that stopped reading while LIVE traffic
   * piles up; a replay is different: it is enqueued in one synchronous loop before the socket has
   * had a single chance to drain, so a log past the cap (a long-lived Dispatch session reached
   * 4.1 MB live, 2026-10-06) killed EVERY attach to it, forever, and the client's reconnect loop
   * re-tried the same doomed replay. During a bulk run the cap is suspended; at its end the
   * remaining backlog becomes a shrinking allowance, so the client is cut off only once live
   * traffic grows `capBytes` past what it has not yet read.
   */
  beginBulk(): void { this.bulk = true; }

  endBulk(): void {
    this.bulk = false;
    this.allowance = Math.max(this.allowance, this.buffered);
    this.checkCap();
  }

  enqueue(buf: Uint8Array): boolean {
    if (this.dead) return false;
    if (this.buffered === 0) {
      let n: number;
      try { n = this.socket.write(buf); } catch (err) { return this.gone(err); } // Windows: a pipe whose client has left throws EPIPE from write; the connection is over, the daemon is not
      if (n >= buf.length) return true;
      buf = buf.subarray(Math.max(0, n));
    }
    if (this.buffered === 0) this.backlogSince = Date.now();
    this.buffered += buf.length;
    if (this.buffered > this.peak) this.peak = this.buffered;
    this.queue.push(buf);
    return this.bulk ? true : this.checkCap();
  }

  /** The socket cannot be written to any more: nothing more is queued for it, and the socket is closed. */
  private gone(err?: unknown): false {
    const first = !this.dead;
    this.dead = true;
    this.queue.length = 0;
    this.buffered = 0;
    try { this.socket.end(); } catch { /* already gone */ }
    // Said once per connection: the thrown error's code (EPIPE and the like), so a Windows pipe's end is told from a fault.
    if (first) this.failed(`conn-writer: a write failed (${(err as { code?: string } | undefined)?.code ?? "no code"}); the connection is closed`);
    return false;
  }

  /** False (and the socket ended) when the backlog is past the cap plus any bulk allowance. */
  private checkCap(): boolean {
    if (this.buffered > this.capBytes + this.allowance) {
      this.dead = true;
      this.socket.end(); // slow consumer: disconnect, client resyncs from seq
      return false;
    }
    return true;
  }

  /** Wire to the socket's drain handler. */
  onDrain(): void {
    if (this.dead) return;
    this.drainCount++;
    while (this.queue.length > 0) {
      const head = this.queue[0]!;
      let n: number;
      try { n = this.socket.write(head); } catch (err) { this.gone(err); return; }
      const written = Math.max(0, n);
      this.buffered -= written;
      // A drained byte of the bulk backlog is never room again.
      this.allowance = Math.min(this.allowance, this.buffered);
      if (written < head.length) {
        this.queue[0] = head.subarray(written);
        return; // still blocked; wait for next drain
      }
      this.queue.shift();
    }
    if (this.backlogSince !== undefined) {
      this.longestMs = Math.max(this.longestMs, Date.now() - this.backlogSince);
      this.backlogSince = undefined;
    }
  }
}
