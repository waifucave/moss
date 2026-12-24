// The archive: a page in the main area (`main` keyed `archive`). The old sessions in a searchable list,
// newest first, each with its mode, its project and when it was last used; the one picked reads in the list's place, read only.
import { Page, PageIconButton, PageSearch } from "@waifucave/moss-plugin-sdk/page";
import { IconBack } from "./icons";
import { S } from "./strings";
import type { ArchiveProps, ArchivedSession } from "./types";

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

function dateText(at: number, now: number, format: ArchiveProps["format"]): string {
  const opts = { ...(format?.timeZone ? { timeZone: format.timeZone } : {}) };
  const locale = format?.locale ?? "en-US";
  const sameYear = new Date(at).getUTCFullYear() === new Date(now).getUTCFullYear();
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }), ...opts }).format(at);
}

function meta(s: ArchivedSession, now: number, format: ArchiveProps["format"]): string {
  return [S.mode[s.mode], s.project ? folderName(s.project) : undefined, dateText(s.updatedAt, now, format)].filter(Boolean).join(" · ");
}

export function Archive(props: ArchiveProps) {
  const selected = props.sessions.find((s) => s.id === props.selected);
  if (props.selected !== undefined) {
    // One the window's search found may be older than the pages read so far: its name came with it.
    const title = selected?.title ?? props.selectedTitle ?? S.untitled;
    return (
      <Page className="cl-archive" title={title} fill mark={<PageIconButton label={S.back} icon={<IconBack />} onClick={props.onBack} />}>
        <section className="cl-archive__reader" aria-label={title}>
          {selected !== undefined && <p className="cl-archive__reader-meta">{[meta(selected, props.now, props.format), selected.model, S.messages(selected.messages)].filter(Boolean).join(" · ")}</p>}
          <p className="cl-archive__reader-note">{S.readOnly}</p>
          <div className="cl-archive__transcript">{props.transcript}</div>
        </section>
      </Page>
    );
  }
  return (
    <Page className="cl-archive" title={S.title} actions={<PageSearch label={S.search} value={props.query} onChange={props.onQuery} onSubmit={() => props.onSearch(props.query.trim())} />}>
      <div className="cl-archive__list">
        {props.loading ? (
          <p className="cl-archive__note" role="status">
            {S.loading}
          </p>
        ) : props.sessions.length === 0 ? (
          <p className="cl-archive__note">{S.none(props.query.trim())}</p>
        ) : (
          <ul className="cl-archive__sessions" aria-label={S.sessions}>
            {props.sessions.map((s) => (
              <li key={s.id}>
                <button type="button" className="cl-archive__session" onClick={() => props.onSelect(s.id)}>
                  <span className="cl-archive__session-title">{s.title ?? S.untitled}</span>
                  <span className="cl-archive__session-meta">{meta(s, props.now, props.format)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {props.more && props.onMore && (
          <button type="button" className="cl-archive__more" onClick={props.onMore}>
            {S.more}
          </button>
        )}
      </div>
    </Page>
  );
}
