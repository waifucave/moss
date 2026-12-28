import { SystemClock } from "../clock/system-clock";
import type { Clock, TimerHandle } from "../contracts/clock";

export const KEY_REQUEST_MIN_MS = 500;

/** One viewer's requests. A still display may send no more frames or acks, so the first
 *  request inside the gap arms a timer. Later requests don't move its deadline. */
export class KeyframeRequests {
  private next = -Infinity;
  private pending?: TimerHandle;

  constructor(
    private readonly interval: number,
    private readonly clock: Clock = new SystemClock(),
    private readonly now: () => number = () => clock.monotonic(),
  ) {}

  request(serve: () => void): void {
    const now = this.now();
    if (now >= this.next) {
      // A new ack may get here before an overdue timer runs. Serve both once.
      this.cancel();
      this.next = now + this.interval;
      serve();
    } else if (this.pending === undefined) {
      this.pending = this.clock.setTimeout(() => {
        delete this.pending;
        this.request(serve);
      }, Math.ceil(this.next - now));
    }
  }

  cancel(): void {
    if (this.pending !== undefined) this.clock.clearTimeout(this.pending);
    delete this.pending;
  }
}
