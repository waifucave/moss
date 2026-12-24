// The files a coding session's steps changed, in one box under them: how many, the lines added and removed, the way to the changes, and
// a row per file. The numbers are the engine's own count of each edit.
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useState } from "react";
import type { MessageContext } from "../context";
import { barLength, countsOf, editVerb, fileIcon, nameParts, namesOf } from "../edits";
import { S } from "../strings";
import type { FileEdit, MadeEdit } from "../types";

/** The files a box shows before it folds the rest; one more than that is shown too, since the row that unfolds it is as tall. */
export const BOX_FILES = 6;

export function Counts({ added, removed }: { added: number; removed: number }) {
  if (added === 0 && removed === 0) return null;
  return (
    <span className="cl-conv-counts" role="img" aria-label={S.editLines(added, removed)}>
      <span className="cl-conv-diff__added">+{added}</span>
      <span className="cl-conv-diff__removed">{"\u2212"}{removed}</span>
    </span>
  );
}

function FileRow({ file, name, onOpen }: { file: FileEdit; name: string; onOpen: (() => void) | undefined }) {
  const parts = nameParts(name);
  const said = file.change !== undefined ? S.editChange[file.change] : undefined;
  const counted = file.added !== undefined && file.removed !== undefined;
  const lines = counted ? S.editLines(file.added!, file.removed!) : S.editUncounted;
  const body = (
    <>
      <MossIcon name={fileIcon(file.path)} className="cl-conv-icon" size={14} />
      <span className="cl-conv-edits__name"><span className="cl-conv-edits__head">{parts.head}</span>{parts.tail !== "" && <span className="cl-conv-edits__tail">{parts.tail}</span>}</span>
      {said !== undefined && <span className="cl-conv-edits__change">{said}</span>}
      <span className="cl-conv-edits__push" />
      {counted ? (
        <span className="cl-conv-edits__bars" aria-hidden="true">
          {file.added! > 0 && <span className="cl-conv-edits__added" style={{ width: barLength(file.added!) }} />}
          {file.removed! > 0 && <span className="cl-conv-edits__removed" style={{ width: barLength(file.removed!) }} />}
        </span>
      ) : <span className="cl-conv-edits__change">{S.editUncounted}</span>}
    </>
  );
  const label = [file.path, said, lines].filter(Boolean).join(", ");
  return (
    <li>
      {onOpen
        ? <button type="button" className="cl-conv-edits__file" title={file.path} aria-label={label} onClick={onOpen}>{body}</button>
        : <span className="cl-conv-edits__file" title={file.path} aria-label={label}>{body}</span>}
    </li>
  );
}

export function EditsBox({ files, made, ctx }: { files: readonly FileEdit[]; made: readonly MadeEdit[]; ctx: MessageContext }) {
  const [all, setAll] = useState(false);
  const open = ctx.actions.onOpenChanges;
  const paths = files.map((f) => f.path);
  const names = namesOf(files);
  const shown = all || files.length <= BOX_FILES + 1 ? files : files.slice(0, BOX_FILES);
  const { added, removed } = countsOf(files);
  return (
    <section className="cl-conv-edits" aria-label={S.editTitle[editVerb(files)](files.length)}>
      <div className="cl-conv-edits__top">
        <span className="cl-conv-edits__title">{S.editTitle[editVerb(files)](files.length)}</span>
        <Counts added={added} removed={removed} />
        {open && <button type="button" className="cl-conv-edits__view" onClick={() => open(paths, undefined, made)}>{S.editView}</button>}
      </div>
      <ul className="cl-conv-edits__files">
        {shown.map((file, i) => <FileRow key={file.path} file={file} name={names[i]!} onOpen={open && (() => open(paths, file.path, made))} />)}
        {shown.length < files.length && (
          <li><button type="button" className="cl-conv-edits__file cl-conv-edits__more" onClick={() => setAll(true)}>{S.editMore(files.length - shown.length)}</button></li>
        )}
      </ul>
    </section>
  );
}
