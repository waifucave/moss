// The Projects page (`main` keyed `projects`): every project as a card, the pinned ones first, with how it stands, what needs the person and
// where it runs. A press opens its main conversation; one another environment keeps is brought here first, and one whose environment is off
// says so and can still be changed. Finished ones are a choice in the sort menu. With none yet the page says what one is, with an example.
import { ChoiceMenu, type MenuItem } from "@waifucave/moss-plugin-sdk/choice-menu";
import { Page, PageButton, PageIconButton, PageSearch } from "@waifucave/moss-plugin-sdk/page";
import { MossIcon, needsYouOf, ProjectMark, projectStateWords, SessionShard, type ProjectView } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ProjectDialog } from "./ProjectDialog";
import { agoOf, placeOf, projectsShown, type ProjectSort, type ProjectSource } from "./project-source";
import type { StartSource } from "./start";
import { S } from "./strings";

export interface ProjectsPageProps {
  /** Undefined until the first answer. */
  projects: readonly ProjectView[] | undefined;
  source: StartSource;
  calls: ProjectSource;
  now: number;
  /** This environment's name: a card says its own only when it is another. */
  here?: string | undefined;
  /** What stands open: a new project, or one to change. */
  dialog?: { edit?: string } | undefined;
  onDialog(open: { edit?: string } | undefined): void;
  onOpen(project: string): void;
  /** The menu of one, or the icon's choices, drawn open (the gallery's pictures). */
  initial?: { menu?: string; choosing?: boolean };
}

export function ProjectsPage(p: ProjectsPageProps) {
  const [find, setFind] = useState("");
  const [searching, setSearching] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { if (searching) field.current?.focus(); }, [searching]);
  const [sort, setSort] = useState<ProjectSort>("recent");
  const [finished, setFinished] = useState(false);
  const [ordering, setOrdering] = useState(false);
  const [menu, setMenu] = useState<string | undefined>(p.initial?.menu);
  const [said, setSaid] = useState<{ id: string; why: string } | undefined>();
  const [opening, setOpening] = useState<string | undefined>();
  const order = useRef<HTMLButtonElement>(null);
  const dots = useRef<HTMLButtonElement | null>(null);
  const all = p.projects ?? [];
  const { pinned, rest } = projectsShown(all, { find, sort, finished });
  const failed = (id: string) => (e: unknown) => setSaid({ id, why: e instanceof Error ? e.message : String(e) });
  const open = (x: ProjectView) => {
    if (opening !== undefined) return;
    setSaid(undefined);
    if (x.computer === p.here) return p.onOpen(x.id);
    setOpening(x.id);
    void p.calls.open(x.id, x.id).then(() => p.onOpen(x.id), failed(x.id)).finally(() => setOpening(undefined));
  };
  const changed = p.dialog?.edit === undefined ? undefined : all.find((x) => x.id === p.dialog!.edit);
  const drawn = p.dialog !== undefined && (p.dialog.edit === undefined || changed !== undefined);

  const card = (x: ProjectView) => {
    const items: MenuItem[] = [
      { id: "edit", label: S.edit, icon: <MossIcon name="edit" size={16} />, action: true, onPick: () => p.onDialog({ edit: x.id }) },
      { id: "pin", label: x.pinned ? S.unpin : S.pin, icon: <MossIcon name={x.pinned ? "unpin" : "pin"} size={16} />, action: true, onPick: () => { setSaid(undefined); void p.calls.edit(x.id, { pinned: !x.pinned }).catch(failed(x.id)); } },
    ];
    const words = projectStateWords(x);
    return (
      <li key={x.id} className="cv-projects__card" data-needs-you={needsYouOf(x) > 0 || undefined} data-off={x.offline || undefined}>
        <button type="button" className="cv-projects__open" aria-label={S.openProject(x.name)} aria-describedby={`project-${x.id}`} title={x.goal ?? placeOf(x.root).name} disabled={opening === x.id} onClick={() => open(x)}>
          <ProjectMark id={x.id} icon={x.icon} colour={x.colour} size={32} tile />
          <span className="cv-projects__words" id={`project-${x.id}`}>
            <span className="cv-projects__name">{x.name}</span>
            <span className="cv-projects__state">
              {said?.id === x.id ? <span role="alert" data-bad="">{said.why}</span> : words !== "" && <span className="cv-projects__standing">{words}</span>}
              {!x.offline && p.here !== undefined && x.computer !== p.here && <span>{x.computer}</span>}
              <span>{agoOf(x.finishedAt ?? x.state?.lastAt ?? x.updatedAt, p.now)}</span>
            </span>
          </span>
        </button>
        <span className="cv-start__at">
          <button ref={(el) => { if (menu === x.id) dots.current = el; }} type="button" className="cv-start__icon" aria-label={S.projectMenu(x.name)} title={S.projectMenu(x.name)} aria-haspopup="menu" aria-expanded={menu === x.id} onClick={(e) => { dots.current = e.currentTarget; setMenu(menu === x.id ? undefined : x.id); }}><MossIcon name="more" size={16} /></button>
          {menu === x.id && <div className="cv-start__menu" data-side="end"><ChoiceMenu label={S.projectMenu(x.name)} side="end" place="below" sections={[{ items }]} opener={dots} onClose={() => setMenu(undefined)} /></div>}
        </span>
      </li>
    );
  };

  const main = (words: ReactNode) => <PageButton main onClick={() => p.onDialog({})}>{words}</PageButton>;
  const tools = all.length === 0 ? undefined : (
    <>
      {searching
        ? <PageSearch label={S.findProjects} value={find} onChange={setFind} inputRef={field} />
        : <PageIconButton label={S.findProjects} icon={<MossIcon name="search" size={16} />} onClick={() => setSearching(true)} />}
      <span className="cv-start__at">
        <PageIconButton buttonRef={order} label={`${S.sort}: ${S.sortBy[sort]}`} icon={<MossIcon name="sort" size={16} />} aria-haspopup="menu" aria-expanded={ordering} onClick={() => setOrdering(!ordering)} />
        {ordering && <div className="cv-start__menu" data-side="end"><ChoiceMenu label={S.sort} side="end" place="below" keys opener={order} onClose={() => setOrdering(false)} sections={[
          { items: (["recent", "name"] as const).map((k) => ({ id: k, label: S.sortBy[k], checked: sort === k, onPick: () => setSort(k) })) },
          ...(all.some((x) => x.finishedAt !== undefined) ? [{ items: [{ id: "finished", label: S.finishedProjects, checked: finished, onPick: () => setFinished(!finished) }] }] : []),
        ]} /></div>}
      </span>
      {main(S.newProject)}
    </>
  );
  return (
    <div className="cv-project-room">
      <Page title={S.projects} className="cv-projects" {...(tools === undefined ? {} : { actions: tools })}>
        {p.projects === undefined ? <p className="cv-start__line" role="status">{S.loading}</p>
          : all.length === 0 ? <Introduction button={main(<><MossIcon name="plus" size={16} />{S.newProject}</>)} />
          : pinned.length + rest.length === 0 ? <p className="cv-projects__part" role="status">{find.trim() !== "" ? S.noneFound : finished ? S.noneFinished : S.noneOpen}</p> : (
            <>
              {pinned.length > 0 && <><h2 className="cv-projects__part">{S.pinned}</h2><ul className="cv-projects__cards">{pinned.map(card)}</ul></>}
              {rest.length > 0 && <><h2 className="cv-projects__part">{finished ? S.finishedProjects : pinned.length > 0 ? S.otherProjects : S.allProjects}</h2><ul className="cv-projects__cards">{rest.map(card)}</ul></>}
            </>
          )}
      </Page>
      {drawn && <ProjectDialog key={p.dialog!.edit ?? "new"} source={p.source} projects={p.calls} project={changed} {...(p.initial?.choosing ? { choosing: true } : {})}
        onClose={() => p.onDialog(undefined)} onDone={(id) => { p.onDialog(undefined); if (changed === undefined) p.onOpen(id); }} />}
    </div>
  );
}

/** With no project yet: what one is, and a short example of one beside it. */
function Introduction({ button }: { button: ReactNode }) {
  return (
    <div className="cv-intro">
      <div className="cv-intro__words">
        <span className="cv-intro__mark"><MossIcon name="project" size={16} /></span>
        <h2>{S.noProjects}</h2>
        <p>{S.noProjectsDetail}</p>
        <ul>{S.projectPoints.map(([icon, words]) => <li key={icon}><MossIcon name={icon} size={16} />{words}</li>)}</ul>
        {button}
      </div>
      <figure className="cv-intro__example" aria-label={S.example}>
        <p data-person="">{S.exampleAsk}</p>
        <p>{S.exampleFound}</p>
        <p data-person="">{S.exampleGo}</p>
        <p>{S.exampleOn}</p>
        <span className="cv-intro__row"><SessionShard mood="working" size={18} /><span>{S.exampleSession}</span><small>{S.exampleDoing}</small><MossIcon name="chevron-right" size={14} /></span>
      </figure>
    </div>
  );
}
