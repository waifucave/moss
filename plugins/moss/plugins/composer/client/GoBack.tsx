// Before the files go back to an earlier message (`/rewind`): what that does to each, and the person's yes. Over the box, where the menu was.
import { useEffect, useRef } from "react";
import { S } from "./strings";
import type { ComposerGoBack } from "./types";

export function GoBack({ to, files, total, after, busy, onGo, onLeave }: ComposerGoBack) {
  const leave = useRef<HTMLButtonElement>(null);
  useEffect(() => { leave.current?.focus(); }, []);
  const none = files !== undefined && total === 0;
  return (
    <div className="cl-go-back cl-menu-shadow" role="group" aria-label={S.goBackTitle(to)} onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onLeave(); } }}>
      <p className="cl-go-back__title">{S.goBackTitle(to)}</p>
      <p className="cl-go-back__about">{files === undefined ? S.goBackReading : none ? S.goBackNone : S.goBackAbout(total)}</p>
      {after > 0 && <p className="cl-go-back__about" data-after>{S.goBackAfter(after, total)}</p>}
      {files !== undefined && !none && (
        <ul className="cl-go-back__files" tabIndex={0} aria-label={S.goBackFiles}>
          {files.map((f) => (
            <li key={f.path} className="cl-go-back__file">
              <span className="cl-go-back__path" title={f.path}>{f.path}</span>
              {f.after && <span className="cl-go-back__after">{S.goBackLater}</span>}
              <span className="cl-go-back__what">{f.what === "goes" ? S.goBackGoes : f.what === "comes-back" ? S.goBackComes : f.added === undefined ? S.goBackChanges : `+${f.added} \u2212${f.removed ?? 0}`}</span>
            </li>
          ))}
          {total > files.length && <li className="cl-go-back__file">{S.goBackMore(total - files.length)}</li>}
        </ul>
      )}
      {files !== undefined && !none && <p className="cl-go-back__about">{S.goBackKept}</p>}
      <div className="cl-go-back__ends">
        <button ref={leave} type="button" className="cl-go-back__button" onClick={onLeave}>{none ? S.dismiss : S.goBackLeave}</button>
        {!none && <button type="button" className="cl-go-back__button" data-main disabled={busy || files === undefined || undefined} onClick={onGo}>{S.goBackGo}</button>}
      </div>
    </div>
  );
}
