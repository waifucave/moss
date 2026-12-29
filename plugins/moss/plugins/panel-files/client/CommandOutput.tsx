import { saidWords, useCore, useKept } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useState } from "react";
import { ShowHidden, hasHidden } from "./hidden";
import { S } from "./strings";

// Each page owns the characters that START in it. The three extra bytes can finish even a four-byte
// character. A direct jump to the last page costs the same as the first, even for one enormous line.
const PAGE = 64 * 1024;
interface Piece { name: string; size?: number; dataBase64?: string; why?: string }
type View = { why: string } | { name: string; text: string; pages: number };

function decode(data: string, page: number): string {
  const raw = atob(data);
  const continuation = (i: number) => (raw.charCodeAt(i) & 0xc0) === 0x80;
  let start = 0, end = Math.min(PAGE, raw.length);
  if (page > 0) while (start < 3 && continuation(start)) start++;
  while (end < raw.length && continuation(end)) end++;
  return new TextDecoder("utf-8", { ignoreBOM: page > 0 }).decode(Uint8Array.from(raw.slice(start, end), (c) => c.charCodeAt(0)));
}

/** The same plain text as Files, but only one page of it in memory. Keep the page number, never its contents. */
export function CommandOutput({ id }: { id: string }) {
  const core = useCore();
  const [page, go] = useKept<number>(`files.output:${id}`, 0);
  const [again, retry] = useState(0);
  const [view, setView] = useState<View>();
  useEffect(() => {
    let live = true;
    setView(undefined);
    async function read(): Promise<View> {
      if (!core) return { why: S.failed };
      const offset = page * PAGE;
      const r = await core.call("library.read", { id, whole: true, offset, piece: PAGE + 3 }) as Piece;
      if (r.why || r.size === undefined || r.dataBase64 === undefined) return { why: r.why ? saidWords(r.why) : S.failed };
      const pages = Math.max(1, Math.ceil(r.size / PAGE));
      if (page >= pages) { if (live) go(0); return { why: S.failed }; }
      return { name: r.name, text: decode(r.dataBase64, page), pages };
    }
    void read().then((next) => { if (live) setView(next); }, () => { if (live) setView({ why: S.failed }); });
    return () => { live = false; };
  }, [core, id, page, again]);

  const button = (n: number, label: string, sign: string) => (
    <button type="button" aria-label={label} title={label} disabled={n === page} onClick={() => go(n)}>{sign}</button>
  );
  return (
    <div className="cl-files">
      <div className="cl-files__viewer">
        {view === undefined ? <p className="cl-files__empty" role="status">{S.reading}</p> : "why" in view ? (
          <div className="cl-files__empty" role="status">
            <p>{view.why}</p>
            <button type="button" className="cl-files__retry" onClick={() => retry((n) => n + 1)}>{S.retry}</button>
          </div>
        ) : (
          <div className="cl-files__file">
            {hasHidden(view.text) && <div className="cl-files__path"><span className="cl-files__warning">{S.hiddenWarning}</span></div>}
            <pre key={page} className="cl-files__code cl-files__output" aria-label={S.viewer(view.name)} tabIndex={0}><ShowHidden text={view.text} /></pre>
            {view.pages > 1 && <form className="cl-files__pages" onSubmit={(e) => {
              e.preventDefault();
              const n = Number(new FormData(e.currentTarget).get("page"));
              if (Number.isInteger(n) && n > 0 && n <= view.pages) go(n - 1);
            }}>
              {button(0, S.first, "«")}
              {button(Math.max(0, page - 1), S.previous, "‹")}
              <input key={page} name="page" type="number" aria-label={S.page} min={1} max={view.pages} defaultValue={page + 1} />
              <span>/ {view.pages}</span>
              {button(Math.min(view.pages - 1, page + 1), S.next, "›")}
              {button(view.pages - 1, S.last, "»")}
            </form>}
          </div>
        )}
      </div>
    </div>
  );
}
