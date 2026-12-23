// Before the files go back to an earlier message (`/rewind`): what that does to each, and the person's yes. Over the box, where the menu was, in the
// shape of the permission card.
import { Answer, Answers } from "@waifucave/moss-plugin-sdk/answers";
import { useEffect, useRef } from "react";
import { S } from "./strings";
import type { ComposerGoBack } from "./types";

/** `keyed`: nothing waits in the message box, so its key may answer here. */
export function GoBack({ to, files, total, after, large, largeTotal, busy, onGo, onLeave, keyed }: ComposerGoBack & { keyed: boolean }) {
  const leave = useRef<HTMLButtonElement>(null);
  useEffect(() => { leave.current?.focus(); }, []);
  const none = files !== undefined && total === 0;
  return (
    <section className="cl-go-back" aria-label={S.goBackTitle(to)} onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onLeave(); } }}>
      <p className="cl-go-back__title">{S.goBackTitle(to)}</p>
      <p className="cl-go-back__about">
        {files === undefined ? S.goBackReading : none ? (largeTotal > 0 ? S.goBackLarge(largeTotal) : S.goBackNone) : S.goBackAbout(total)}
        {after > 0 && <span className="cl-go-back__later"> {S.goBackAfter(after, total)}</span>}
        {!none && largeTotal > 0 && <span className="cl-go-back__later"> {S.goBackLarge(largeTotal)}</span>}
      </p>
      {files !== undefined && !none && (
        <ul className="cl-go-back__files" tabIndex={0} aria-label={S.goBackFiles}>
          {files.map((f) => (
            <li key={f.path} className="cl-go-back__file">
              <span className="cl-go-back__path" title={f.path}>{f.path}{f.after && <span className="cl-go-back__after">{S.goBackLater}</span>}</span>
              <span className="cl-go-back__what">{f.what === "goes" ? S.goBackGoes : f.what === "comes-back" ? S.goBackComes : f.added === undefined ? S.goBackChanges : `+${f.added} \u2212${f.removed ?? 0}`}</span>
            </li>
          ))}
          {large.map((path) => (
            <li key={path} className="cl-go-back__file">
              <span className="cl-go-back__path" title={path}>{path}</span>
              <span className="cl-go-back__what">{S.goBackStays}</span>
            </li>
          ))}
          {total + largeTotal > files.length + large.length && <li className="cl-go-back__file">{S.goBackMore(total + largeTotal - files.length - large.length)}</li>}
        </ul>
      )}
      {files !== undefined && !none && <p className="cl-go-back__about">{S.goBackKept}</p>}
      <Answers>
        <Answer ref={leave} onPress={onLeave}>{none ? S.dismiss : S.goBackLeave}</Answer>
        {!none && <Answer main keyed={keyed} disabled={busy || files === undefined} onPress={onGo}>{S.goBackGo}</Answer>}
      </Answers>
    </section>
  );
}
