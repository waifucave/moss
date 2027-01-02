// MOSS Code's "Coding agent" page: what MOSS's own coding agent is told for every project, whether it keeps a memory, what the branches
// it makes start with, and each project's own instruction file and notes.
import { Answer, Answers } from "@waifucave/moss-plugin-sdk/answers";
import { useEffect, useRef, useState } from "react";
import type { CodingProjectRow, CodingTextOf, SettingsDoor } from "./door";
import { EntryRow, ownEnvironment, SubPage } from "./list";
import { Row, Subhead, TextBox } from "./rows";
import { S } from "./strings";
import { TakeOverPage } from "./TakeOverPage";

/** One of the texts, read when it is shown. */
function Loaded({ door, of, label, placeholder, onSaved }: { door: SettingsDoor; of: CodingTextOf; label: string; placeholder?: string; onSaved?: () => void }) {
  const [text, setText] = useState<string | undefined>(undefined);
  const [why, setWhy] = useState<string | undefined>(undefined);
  const { project, note } = of;
  useEffect(() => {
    let live = true;
    void door.codingText({ ...(project === undefined ? {} : { project }), ...(note === undefined ? {} : { note }) }).then((t) => { if (live) { setText(t); setWhy(undefined); } },
      (err: unknown) => { if (live) setWhy(/too long to change here/.test(String(err)) ? S.codingTooLong : S.notRead(label)); });
    return () => { live = false; };
  }, [door, project, note]);
  if (text === undefined) return why === undefined ? null : <p className="cl-settings__note" role="alert">{why}</p>;
  return <TextBox label={label} value={text} {...(placeholder === undefined ? {} : { placeholder })} onSave={async (next) => { await door.setCodingText(of, next); setText(next); onSaved?.(); }} />;
}

/** Removing a note, asked in its row with the answers every question in MOSS Code ends with. It can't be taken back, so no key presses it, and
 *  Remove keeps its place, greyed: a second press there would otherwise land on the yes. */
function RemoveNote({ name, onYes }: { name: string; onYes: () => void }) {
  const [asked, setAsked] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (asked) cancel.current?.focus(); }, [asked]);
  return (
    <>
      {asked && (
        <Answers>
          <Answer ref={cancel} onPress={() => setAsked(false)}>{S.cancel}</Answer>
          <Answer main onPress={() => { setAsked(false); onYes(); }}>{S.removeForGood}</Answer>
        </Answers>
      )}
      <button type="button" className="cl-settings__button" aria-label={name} disabled={asked} onClick={() => setAsked(true)}>{S.removeLabel}</button>
    </>
  );
}

function ProjectPage({ row, door, onBack, onChanged }: { row: CodingProjectRow; door: SettingsDoor; onBack: () => void; onChanged: () => void }) {
  const [open, setOpen] = useState<string | undefined>(undefined);
  /** The note that wasn't removed. */
  const [kept, setKept] = useState<string | undefined>(undefined);
  const file = row.file ?? "MOSS.md";
  return (
    <SubPage title={row.name} onBack={onBack}>
      <Row label={file} help={S.codingFileHelp} stacked><Loaded door={door} of={{ project: row.project }} label={`${row.name}: ${file}`} onSaved={onChanged} /></Row>
      <Subhead title={S.codingNotes} help={S.codingNotesHelp} />
      {row.notes.length === 0 ? <p className="cl-settings__note">{S.codingNotesNone}</p> : null}
      {row.notes.map((note) => (
        <Row key={note} label={note === "MEMORY.md" ? S.codingIndex : note.replace(/\.md$/i, "")} stacked={open === note}>
          {open === note ? <Loaded door={door} of={{ project: row.project, note }} label={note} /> : null}
          <span className="cl-settings__control">
            <button type="button" className="cl-settings__button" aria-expanded={open === note} aria-label={`${open === note ? S.close : S.codingOpen}: ${note}`} onClick={() => setOpen(open === note ? undefined : note)}>{open === note ? S.codingFold : S.codingOpen}</button>
            <RemoveNote name={`${S.removeLabel} ${note}`} onYes={() => { setKept(undefined); void door.setCodingText({ project: row.project, note }, null).then(onChanged, () => { setKept(note); onChanged(); }); }} />
          </span>
          {kept === note ? <span className="cl-settings__save-failed" role="alert">{S.choiceFailed(note)}</span> : null}
        </Row>
      ))}
    </SubPage>
  );
}

export function CodingPage({ door, item }: { door: SettingsDoor | undefined; item?: string | undefined }) {
  const here = ownEnvironment(door);
  const [projects, setProjects] = useState<CodingProjectRow[] | undefined>(undefined);
  const [at, setAt] = useState<string | undefined>(undefined);
  const [rev, setRev] = useState(0);
  const [others, setOthers] = useState(false);
  useEffect(() => {
    let live = true;
    void door?.codingProjects().then((p) => { if (live) setProjects(p); }, () => undefined);
    return () => { live = false; };
  }, [door, rev]);
  if (door === undefined || here === undefined) return null;
  if (others) return <TakeOverPage door={door} onBack={() => setOthers(false)} />;
  const shown = projects?.find((p) => p.project === at);
  if (shown !== undefined) return <ProjectPage row={shown} door={door} onBack={() => setAt(undefined)} onChanged={() => setRev((n) => n + 1)} />;
  const row = (id: string) => { const e = here.entries.find((x) => x.id === id); return e === undefined ? null : <EntryRow entry={e} computer={here.computer} door={door} item={item} />; };
  return (
    <>
      {row("coding.instructions")}
      {row("coding.memory")}
      {row("coding.transcript")}
      {row("coding.statusLabels")}
      {row("coding.branchPrefix")}
      <Row label={S.takeOver} help={S.takeOverHelp}>
        <button type="button" className="cl-settings__button" aria-label={`${S.codingOpen}: ${S.takeOver}`} onClick={() => setOthers(true)}>{S.codingOpen}</button>
      </Row>
      {projects === undefined ? null : (
        <section aria-label={S.codingProjects} data-item="coding.projects">
          <Subhead title={S.codingProjects} help={S.codingProjectsHelp} />
          {projects.length === 0 ? <p className="cl-settings__note">{S.codingProjectsNone}</p> : null}
          {projects.map((p) => (
            <Row key={p.project} label={p.name} detail={[p.file ?? S.codingNoFile, p.notes.length === 0 ? "" : S.codingNoteCount(p.notes.length)].filter(Boolean).join(" · ")}>
              <button type="button" className="cl-settings__button" aria-label={`${S.codingOpen}: ${p.name}`} onClick={() => setAt(p.project)}>{S.codingOpen}</button>
            </Row>
          ))}
        </section>
      )}
    </>
  );
}
