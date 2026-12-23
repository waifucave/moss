// A file's small picture, or the first lines of its text, from the library's own previews (`library.preview`): for the search's grid and the card
// beside its marked row. Each is asked for once while the search is open, a few at a time.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

export interface FilePreview { picture?: string; text?: string }

const AT_ONCE = 4;

/** `of(id)`: what is known of that file's preview; the first time it is wanted it is asked for. A file with neither has an empty one. */
export function usePreviews(ask: ((method: string, params: unknown) => Promise<unknown>) | undefined): { of(id: string): FilePreview | undefined } {
  const got = useRef(new Map<string, FilePreview | null>());
  const wanted = useRef<string[]>([]);
  const running = useRef(0);
  const live = useRef(true);
  const [, draw] = useState(0);
  const latest = useRef(ask);
  latest.current = ask;
  const next = useCallback(() => {
    while (live.current && running.current < AT_ONCE && latest.current !== undefined) {
      // The last one wanted first: it is what the person looks at now.
      const id = wanted.current.pop();
      if (id === undefined) return;
      running.current++;
      void latest.current("library.preview", { id }).then((r) => r as FilePreview, () => ({})).then((r) => {
        running.current--;
        got.current.set(id, r);
        if (live.current) { draw((n) => n + 1); next(); }
      });
    }
  }, []);
  // What a drawing asked for starts after it.
  useEffect(() => next());
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  return {
    of(id) {
      const known = got.current.get(id);
      if (known === undefined) { got.current.set(id, null); wanted.current.push(id); }
      return known ?? undefined;
    },
  };
}

export function Preview({ of, icon, className }: { of: FilePreview | undefined; icon: ReactNode; className: string }) {
  return (
    <span className={className} aria-hidden="true" data-kind={of?.picture !== undefined ? "picture" : of?.text !== undefined ? "text" : "none"}>
      {of?.picture !== undefined ? <img src={`data:image/jpeg;base64,${of.picture}`} alt="" /> : of?.text !== undefined ? <span className="cl-search__text">{of.text}</span> : icon}
    </span>
  );
}
