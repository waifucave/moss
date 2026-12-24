// A thread that may never load. Bun gives no word of a Worker that hangs before its first line runs (one start in some
// seventy on a Windows runner, 2026-12-24), and whoever asked it something waits for good. Here nothing is sent to a thread
// before it says it has loaded, so one that stays silent did nothing: it is let go of and a fresh one takes its place, a few
// times at most; then it counts as closed, and whoever waits is told as for any thread that ended.
export const THREAD_SILENT_MS = 10_000;
export const THREADS_MOST = 3;

export type Thread = Worker & { ref(): void; unref(): void };
export interface LoadedThreadOptions {
  /** Whether a message says that the thread has loaded. It is handed on like any other. */
  loaded(data: unknown): boolean;
  silentMs?: number;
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

  constructor(private readonly make: () => Worker, private readonly o: LoadedThreadOptions) {
    super();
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
        for (const m of first) w.postMessage(m);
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
    this.dispatchEvent(new Event("close"));
  }

  postMessage(m: unknown): void {
    if (this.#over) return;
    if (this.#unsent !== undefined) this.#unsent.push(m);
    else this.#now.postMessage(m);
  }

  terminate(): void {
    try { this.#now.terminate(); } catch { /* already gone */ }
    // One that never loaded may never say that it closed.
    if (this.#unsent !== undefined) this.#close();
  }

  ref(): void { this.#held = true; this.#now.ref(); }
  unref(): void { this.#held = false; this.#now.unref(); }
}

/** `make`'s thread, or a fresh one in its place while none has loaded. */
export function threadThatLoads(make: () => Worker, o: LoadedThreadOptions): Thread {
  return new LoadedThread(make, o) as unknown as Thread;
}
