// A thread that may never load. Bun gives no word of a Worker that hangs before its first line runs (one start in some
// seventy on a Windows runner, 2026-12-24), and whoever asked it something waits for good. Here nothing is sent to a thread
// before it says it has loaded, so one that stays silent did nothing: it is let go of and a fresh one takes its place, a few
// times at most; then it counts as closed, and whoever waits is told as for any thread that ended.
//
// One that has loaded can still stand still: a blocking call that never comes back (on Windows, three first turns of a bot in some forty runs, 2026-12-24 and
// 25: the turn began, asked the model nothing, and the next message waited behind it). `begins` names the message that sets it to work and its first word;
// until that word everything sent is kept, and the thread is asked now and then whether it is there. One that is slow (it reads a long conversation) answers
// and is waited for as long as it takes; one that stands still can't, and gives way to a fresh one that is sent it all. And a thread told to end that stands in
// such a call can't close: it counts as closed after `THREAD_ENDS_MS`. Neither lets two of them work on one thing: once told to end, a thread runs no line
// more, not even when its call comes back.
export const THREAD_SILENT_MS = 10_000;
/** How long a thread told to end has to close. */
export const THREAD_ENDS_MS = 5_000;
export const THREADS_MOST = 3;

export type Thread = Worker & { ref(): void; unref(): void };
export interface LoadedThreadOptions {
  /** Whether a message says that the thread has loaded. It is handed on like any other. */
  loaded(data: unknown): boolean;
  silentMs?: number;
  /** The message that sets it to work, and the first word that shows it does: what it does before that word is done again by the thread that takes its place,
   *  so it must be such that this does no harm. `there` is what it is asked meanwhile; any message it sends is an answer. `silentMs` is how long it may answer
   *  nothing: the second thread has twice that, the third three times. */
  begins?: { asked(message: unknown): boolean; heard(data: unknown): boolean; there: unknown; silentMs: number };
  /** `THREAD_ENDS_MS`, unless a test says less. */
  endsMs?: number;
  said?(line: string): void;
}

class LoadedThread extends EventTarget {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  #now!: Thread;
  /** What is to be sent once it has loaded; undefined from then on. */
  #unsent: unknown[] | undefined = [];
  #made = 0;
  #over = false;
  #held = true;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** What was sent since it was made, kept until its first word; undefined from then on, and where no first word is asked for. */
  #kept: unknown[] | undefined;
  #beginning: ReturnType<typeof setInterval> | undefined;
  /** When the thread now at work last said anything, counted from when it was set to work. */
  #answered = 0;
  #ending: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly make: () => Worker, private readonly o: LoadedThreadOptions) {
    super();
    if (o.begins !== undefined) this.#kept = [];
    this.#begin();
  }

  #begin(): void {
    const w = (this.#now = this.make() as Thread);
    this.#made += 1;
    if (!this.#held) w.unref();
    w.onmessage = (e: MessageEvent) => {
      if (w !== this.#now || this.#over) return;
      if (this.#unsent !== undefined && this.o.loaded(e.data)) {
        clearTimeout(this.#timer);
        const first = this.#unsent;
        this.#unsent = undefined;
        for (const m of first) this.#send(m);
      }
      this.#answered = performance.now();
      if (this.#kept !== undefined && this.o.begins!.heard(e.data)) {
        clearInterval(this.#beginning);
        this.#kept = undefined;
      }
      this.onmessage?.(e);
    };
    w.onerror = (e: ErrorEvent) => { if (w === this.#now && !this.#over) this.onerror?.(e); };
    w.addEventListener("messageerror", () => { if (w === this.#now && !this.#over) this.dispatchEvent(new Event("messageerror")); });
    w.addEventListener("close", () => { if (w === this.#now) this.#close(); });
    this.#timer = setTimeout(() => this.#silent(), this.o.silentMs ?? THREAD_SILENT_MS);
    (this.#timer as { unref?(): void }).unref?.();
  }

  #silent(): void {
    if (this.#over || this.#unsent === undefined) return;
    const last = this.#made === THREADS_MOST;
    this.o.said?.(`a thread hasn't loaded in ${(this.o.silentMs ?? THREAD_SILENT_MS) / 1000} s; ${last ? `the ${THREADS_MOST} asked for are let go of` : "a fresh one takes its place"}`);
    this.#replace(last);
  }

  /** Sends to the thread that has loaded, and keeps it while its first word is awaited. */
  #send(m: unknown): void {
    this.#kept?.push(m);
    this.#now.postMessage(m);
    if (this.#kept !== undefined && this.#beginning === undefined && this.o.begins!.asked(m)) {
      this.#answered = performance.now();
      // (Asked three times within its time, so that one answer that comes late is not a thread that stands still.)
      this.#beginning = setInterval(() => this.#there(), this.o.begins!.silentMs / 3);
      (this.#beginning as { unref?(): void }).unref?.();
    }
  }

  /** It loaded, was set to work and hasn't said its first word: asked whether it is there, and let go of when it has answered nothing for too long. */
  #there(): void {
    if (this.#over || this.#kept === undefined) { clearInterval(this.#beginning); return; }
    const may = this.o.begins!.silentMs * this.#made;
    if (performance.now() - this.#answered < may) { try { this.#now.postMessage(this.o.begins!.there); } catch { /* it closes, and says so */ } return; }
    clearInterval(this.#beginning);
    this.#beginning = undefined;
    const last = this.#made === THREADS_MOST;
    this.o.said?.(`a thread set to work has answered nothing for ${may / 1000} s; ${last ? `the ${THREADS_MOST} asked for are let go of` : "a fresh one takes its place and is sent the same"}`);
    if (!last) { this.#unsent = this.#kept; this.#kept = []; }
    this.#replace(last);
  }

  #replace(last: boolean): void {
    const was = this.#now;
    if (last) this.#close();
    else {
      try { this.#begin(); } catch { this.#close(); }
    }
    try { was.terminate(); } catch { /* already gone */ }
  }

  #close(): void {
    if (this.#over) return;
    this.#over = true;
    clearTimeout(this.#timer);
    clearInterval(this.#beginning);
    clearTimeout(this.#ending);
    this.dispatchEvent(new Event("close"));
  }

  postMessage(m: unknown): void {
    if (this.#over) return;
    if (this.#unsent !== undefined) this.#unsent.push(m);
    else this.#send(m);
  }

  terminate(): void {
    try { this.#now.terminate(); } catch { /* already gone */ }
    // One that never loaded may never say that it closed.
    if (this.#unsent !== undefined) { this.#close(); return; }
    // Told to end, it is replaced no more; and one that stands in a blocking call can't say that it closed.
    clearInterval(this.#beginning);
    this.#kept = undefined;
    if (this.#over || this.#ending !== undefined) return;
    const ms = this.o.endsMs ?? THREAD_ENDS_MS;
    this.#ending = setTimeout(() => { this.o.said?.(`a thread told to end hasn't closed in ${ms / 1000} s: it stands still, and is waited for no longer`); this.#close(); }, ms);
    (this.#ending as { unref?(): void }).unref?.();
  }

  ref(): void { this.#held = true; this.#now.ref(); }
  unref(): void { this.#held = false; this.#now.unref(); }
}

/** `make`'s thread, or a fresh one in its place while none has loaded. */
export function threadThatLoads(make: () => Worker, o: LoadedThreadOptions): Thread {
  return new LoadedThread(make, o) as unknown as Thread;
}
