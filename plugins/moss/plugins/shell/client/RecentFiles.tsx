// Under the box that starts a chat: the last files the person's sessions made or showed them, from the library's list, with a small picture
// of each. A press opens the file on the library's page. Nothing is there while there is none, or without a library.
import { useEffect, useMemo, useRef, useState } from "react";
import { when } from "./find";
import { documentIcon } from "./icons";
import { Preview, usePreviews } from "./preview";
import { S } from "./strings";
import { Name } from "./TabPill";

const SHOWN = 3;
/** The engine still asks another environment: how long until the list is asked for again. A seam for the tests. */
export const AGAIN = { ms: 1_000 };

interface Item { id: string; name: string; at: number; off?: true }

export function RecentFiles({ ask, onFile, onAll }: { ask: (method: string, params: unknown) => Promise<unknown>; onFile: (id: string) => void; onAll: () => void }) {
  const [files, setFiles] = useState<readonly Item[]>([]);
  const now = useMemo(() => Date.now(), [files]); // eslint-disable-line react-hooks/exhaustive-deps
  const latest = useRef(ask);
  latest.current = ask;
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const go = (left: number) => void latest.current("library.list", { from: "sessions", limit: SHOWN }).then((r) => {
      if (!live) return;
      const { items, asking } = r as { items: Item[]; asking: boolean };
      setFiles(items);
      if (asking && left > 0) timer = setTimeout(() => go(left - 1), AGAIN.ms);
    }, () => undefined);
    go(5);
    return () => { live = false; clearTimeout(timer); };
  }, []);
  const previews = usePreviews(ask);
  if (files.length === 0) return null;
  return (
    <section className="cl-recent-files" aria-label={S.recentFiles}>
      <div className="cl-recent-files__head">
        <h2 className="cl-recent-files__title">{S.recentFiles}</h2>
        <button type="button" className="cl-recent-files__all" onClick={onAll}>{S.allFiles}</button>
      </div>
      <div className="cl-recent-files__cards">
        {files.map((f) => (
          <button key={f.id} type="button" className="cl-recent-files__card" title={f.name} onClick={() => onFile(f.id)}>
            <Preview className="cl-recent-files__picture" of={previews.of(f.id)} icon={documentIcon(f.name)} />
            <span className="cl-recent-files__foot"><Name className="cl-tab__title cl-recent-files__name" title={f.name} others={[]} /><span className="cl-recent-files__when">{when(f.at, now)}</span></span>
          </button>
        ))}
      </div>
    </section>
  );
}
