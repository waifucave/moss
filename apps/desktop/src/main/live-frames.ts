// The frames of a page that can still be used (lane CE12). A panel the person just closed leaves its frame listed in the page's
// `framesInSubtree` for a moment after its render frame is disposed, and Electron throws when code touches such a frame. A throw out of
// an event listener in the main process is an uncaught exception: in a test build Electron's modal error box, which froze the window
// for good (CE12: the theme's `updated` listener read the closing MOSS Editor frame's address); in a release a logged line, and the rest
// of the listener's work (the other windows' card pages) is lost. So every walk over a page's frames goes through here. A frame Electron
// says is gone (`detached`, `isDestroyed()`) is left out; a try around each read is only the guard for a frame that goes between the check
// and the read. Nothing waits and nothing is tried again.

/** A frame as far as this reads it (Electron's WebFrameMain). */
export interface LiveFrameLike {
  readonly url: string;
  readonly detached?: boolean;
  isDestroyed?(): boolean;
}

/** A page whose frames are walked (Electron's WebContents). */
export interface FramePage<F extends LiveFrameLike> {
  isDestroyed(): boolean;
  readonly mainFrame: { readonly framesInSubtree: readonly F[] } | null;
}

// Each skipped frame is noted once, and the exception Electron gives for one once per process (so a run says exactly what it was).
const noted = new WeakSet<object>();
let exceptionNoted = false;

function messageOf(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

/** The page's frames that are still there, each with its address read once. A frame that is gone is left out with one plain line to
 *  `note` (once per frame); a page that is gone gives none. Never throws. */
export function liveFrames<F extends LiveFrameLike>(page: FramePage<F>, note: (line: string) => void = () => {}): { frame: F; url: string }[] {
  let all: readonly F[];
  try {
    if (page.isDestroyed() || page.mainFrame === null) return [];
    all = page.mainFrame.framesInSubtree;
  } catch (err) {
    noteException(note, "the page's frame list", err);
    return [];
  }
  const out: { frame: F; url: string }[] = [];
  for (const frame of all) {
    let gone: string | undefined;
    try {
      if (frame.detached === true) gone = "detached";
      else if (frame.isDestroyed?.() === true) gone = "destroyed";
    } catch (err) {
      noteException(note, "a frame's state", err);
      gone = "unreadable";
    }
    if (gone === undefined) {
      try {
        out.push({ frame, url: frame.url });
        continue;
      } catch (err) {
        noteException(note, "a frame's address", err);
        gone = "unreadable";
      }
    } else if (!exceptionNoted) {
      // What touching it would have thrown, read once per process for the record (the theme listener's CE12 hang threw this).
      try { void frame.url; } catch (err) { noteException(note, "a gone frame's address", err); }
    }
    if (!noted.has(frame)) {
      noted.add(frame);
      note(`frames: skipped a frame the page is removing (${gone})`);
    }
  }
  return out;
}

function noteException(note: (line: string) => void, what: string, err: unknown): void {
  if (exceptionNoted) return;
  exceptionNoted = true;
  note(`frames: reading ${what} threw: ${messageOf(err)}`);
}

/** For tests: forget that the exception was noted. */
export function resetLiveFramesNotes(): void {
  exceptionNoted = false;
}
