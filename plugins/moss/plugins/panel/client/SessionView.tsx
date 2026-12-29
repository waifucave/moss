import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
// The column beside the conversation, in quiet folding cards.
// - In a code session: its agents and tasks, where it runs (the computer, the folders, the branch, the
//   repositories, what its agent is told and remembers), its connectors, its outputs, and its changes (lane
//   D's) with the pull requests they became. Its level and how full its context is stand under the box.
// - In a bot's tab, the slim column: its agents and tasks and its outputs. Nothing about a
//   folder: no changes, files or terminal. One of its coding agents opens in the panel (`onOpenAgent`).
// Every device already sees every bot live (spec §6.4), so nothing here switches a device on.
import { ChoiceMenu } from "@waifucave/moss-plugin-sdk/choice-menu";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { BranchMenu } from "./BranchMenu";
import { Elapsed } from "./Elapsed";
import { Server } from "./Server";
import {
  IconAgent,
  IconBranch,
  IconCommand,
  IconRepository,
  IconChevronDown,
  IconComputer,
  IconDiffRow,
  IconAwake,
  IconFile,
  IconFolderRow,
  IconImage,
  IconInstructions,
  IconMemory,
  IconMerged,
  IconMore,
  IconPage,
  IconClose,
  IconPinRow,
  IconPullRequest,
  IconStop,
  IconTasks,
} from "./icons";
import { isOver } from "./tasks";
import { SECTIONS, type SectionId } from "./order";
import { Section, Sections } from "./Sections";
import { S } from "./strings";
import type { SessionPr, SessionTaskRow, SessionViewProps } from "./types";

/** The rows drawn before "Show more". */
const FEW = 3;
export const FEW_TASKS = 4;

/** The first few of a list, and the rest behind one press. */
function Some<T>({ items, few, row }: { items: readonly T[]; few: number; row: (item: T) => ReactNode }) {
  const [all, setAll] = useState(false);
  const left = items.length - few;
  return (
    <>
      <ul className="cl-session__list">{(all || left <= 0 ? items : items.slice(0, few)).map(row)}</ul>
      {!all && left > 0 && <button type="button" className="cl-session__more" onClick={() => setAll(true)}>{S.showMore}</button>}
    </>
  );
}

/** How a pull request's checks stand: the ones that failed, else how many are over while they run; all passed says nothing. */
function PrChecks({ pr }: { pr: SessionPr }) {
  if (pr.state === "merged" || pr.state === "closed" || pr.checks === undefined || pr.checks === "passed") return null;
  if (pr.checks === "failed") return <span data-checks="failed">{pr.counts?.failed ? S.failing(pr.counts.failed) : S.prChecks.failed}</span>;
  return <span data-checks="running">{pr.counts ? `${pr.counts.done}/${pr.counts.total}` : S.prChecks.running}</span>;
}

/** Create PR, and the arrow beside it with the other way to make one. */
function CreatePr({ creating, onCreate }: { creating: boolean; onCreate: (draft: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const arrow = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <span className="cl-session__create">
      <button type="button" className="cl-session__button" disabled={creating} onClick={() => onCreate(false)}>{creating ? S.creatingPr : S.createPr}</button>
      <button ref={arrow} type="button" className="cl-session__button cl-session__button--arrow" disabled={creating} aria-label={S.howToCreate} title={S.howToCreate} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><IconChevronDown /></button>
      {open && (
        <span className="cl-session__own-menu">
          <ChoiceMenu label={S.howToCreate} side="end" place="below" opener={arrow} onClose={close} sections={[{ items: [
            { id: "pr", label: S.createPr, action: true, onPick: () => onCreate(false) },
            { id: "draft", label: S.createDraft, action: true, onPick: () => onCreate(true) },
          ] }]} />
        </span>
      )}
    </span>
  );
}

/** What else can be done with a pull request: the three dots at its row's end. */
function PrMenu({ pr, onOpen, onCopy }: { pr: SessionPr; onOpen?: () => void; onCopy?: () => void }) {
  const [open, setOpen] = useState(false);
  const dots = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button ref={dots} type="button" className="cl-session__act" aria-label={S.prMenu(pr.title)} title={S.more} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><IconMore /></button>
      {open && (
        <span className="cl-session__own-menu">
          <ChoiceMenu label={S.prMenu(pr.title)} side="end" place="below" opener={dots} onClose={close} sections={[{ items: [
            ...(onOpen ? [{ id: "open", label: S.openPr, action: true, onPick: onOpen }] : []),
            ...(onCopy ? [{ id: "copy", label: S.copyPr, action: true, onPick: onCopy }] : []),
          ] }]} />
        </span>
      )}
    </>
  );
}

/** Who linked a pull request that isn't from the session's own branch, and the way to take it off the list. */
function LinkedBy({ pr, onUnlink }: { pr: SessionPr; onUnlink?: () => void }) {
  const [open, setOpen] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const words = S.linkedBy(pr.linkedBy!);
  return (
    <span className="cl-session__linked">
      <button ref={chip} type="button" className="cl-session__button" aria-label={`${words}: ${pr.title}`} aria-haspopup="menu" aria-expanded={open} disabled={onUnlink === undefined} onClick={() => setOpen(!open)}><span className="cl-session__linked-words">{words}</span><IconChevronDown /></button>
      {open && onUnlink && (
        <span className="cl-session__own-menu">
          <ChoiceMenu label={words} side="start" place="below" opener={chip} onClose={close} sections={[{ items: [{ id: "unlink", label: S.unlinkPr, action: true, onPick: onUnlink }] }]} />
        </span>
      )}
    </span>
  );
}

/** A small switch at a row's end. */
function Switch({ on, label, onSwitch }: { on: boolean; label: string; onSwitch: (on: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className="cl-session__switch" onClick={() => onSwitch(!on)}><span className="cl-session__knob" /></button>;
}

/** A connector's own picture; its first letter when it has none, or none that loads. */
function ConnectorTile({ name, picture }: { name: string; picture: string | undefined }) {
  const [failed, setFailed] = useState<string | undefined>(undefined);
  if (picture !== undefined && failed !== picture) return <img className="cl-session__tile" data-picture="" src={picture} alt="" onError={() => setFailed(picture)} />;
  return <span className="cl-session__tile" aria-hidden="true">{[...name][0]?.toUpperCase()}</span>;
}

/** How many pull requests show before "Show more". */
const PRS_FIRST = 4;

export function SessionView(props: SessionViewProps) {
  const [allPrs, setAllPrs] = useState(false);
  const { kind = "coding", agents, outputs } = props;
  // A bot's tab and a side thread are slim: whatever the host passes, they never show a folder's things.
  const code = kind === "coding" || kind === "agent";
  const environment = code ? props.environment : undefined;
  const connectors = code ? props.connectors : undefined;
  const changes = code ? props.changes : undefined;
  const changed = changes !== undefined && (changes.files > 0 || changes.added > 0 || changes.removed > 0);
  const openTasks = code ? props.onOpenTasks : undefined;
  const task = (a: SessionTaskRow) => (
    <li key={a.id} className="cl-session__task">
      <button
        type="button"
        className="cl-session__row"
        aria-current={props.openAgent === a.id || undefined}
        disabled={a.opens === false && openTasks === undefined}
        onClick={() => (a.opens === false ? openTasks?.() : props.onOpenAgent?.(a.session ?? a.id))}
        title={[a.full ?? a.title, a.backend].filter(Boolean).join(" · ")}
      >
        {a.command ? <IconCommand /> : <IconAgent />}
        <span className="cl-session__name">{a.title}</span>
        {(a.status !== "running" || a.startedAt === undefined) && <span className="cl-session__meta" data-status={a.status}>{S.agentStatus[a.status]}</span>}
        {a.startedAt !== undefined && <Elapsed from={a.startedAt} to={a.endedAt} brief />}
      </button>
      {a.canStop && props.onStopTask && <button type="button" className="cl-tasks__stop" aria-label={S.stopTask(a.title)} title={S.stopTask(a.title)} onClick={() => props.onStopTask?.(a)}><IconStop /></button>}
      {a.note !== undefined && !isOver(a) && <p className="cl-session__meta cl-tasks__note" title={a.note}>{a.note}</p>}
      {a.server && <Server at={a.server} {...(props.onOpenAddress ? { onOpen: props.onOpenAddress } : {})} />}
    </li>
  );
  const parts: Record<SectionId, ReactNode> = {
    environment: environment && (
      <Section key="environment" id="environment" title={S.environment}>
        <ul className="cl-session__list">
          <li className="cl-session__row cl-session__row--static">
            <IconComputer />
            <span className="cl-session__name">{environment.here ? S.here : environment.computer}</span>
          </li>
          {environment.folders.map((f) => (
            <li key={f.path} className="cl-session__row cl-session__row--static" title={f.path}>
              <IconFolderRow />
              <span className="cl-session__name">{f.name}{f.at !== undefined && <span className="cl-session__at"> · {f.at}</span>}</span>
            </li>
          ))}
          {environment.branches ? (
            <li>
              <BranchMenu {...(environment.branch ? { branch: environment.branch } : {})} {...environment.branches} />
            </li>
          ) : environment.branch && (
            <li className="cl-session__row cl-session__row--static">
              <IconBranch />
              <span className="cl-session__name">{environment.branch}</span>
            </li>
          )}
          {environment.repositories?.map((name) => (
            <li key={name} className="cl-session__row cl-session__row--static">
              <IconRepository />
              <span className="cl-session__name">{name}</span>
            </li>
          ))}
          {environment.onInstructions && (
            <li>
              <button type="button" className="cl-session__row" onClick={environment.onInstructions}>
                <IconInstructions />
                <span className="cl-session__name">{S.instructions}</span>
              </button>
            </li>
          )}
          {environment.onMemory && (
            <li>
              <button type="button" className="cl-session__row" onClick={environment.onMemory}>
                <IconMemory />
                <span className="cl-session__name">{S.memory}</span>
              </button>
            </li>
          )}
          {environment.awake && (
            <li className="cl-session__row cl-session__row--static" title={S.keepAwakeTitle}>
              <IconAwake />
              <span className="cl-session__name">{S.keepAwake}</span>
              <Switch on={environment.awake.on} label={S.keepAwake} onSwitch={environment.awake.onSwitch} />
            </li>
          )}
        </ul>
        {environment.awake?.problem !== undefined && <p className="cl-session__note cl-session__problem" role="alert">{environment.awake.problem}</p>}
      </Section>
    ),
    agents: agents && agents.length > 0 && !openTasks && (
      <Section key="agents" id="agents" title={S.agents}>
        <ul className="cl-session__list">{agents.map(task)}</ul>
        {props.stopProblem !== undefined && <p className="cl-session__note cl-session__problem" role="alert">{props.stopProblem}</p>}
      </Section>
    ),
    connectors: connectors && (connectors.total > 0 || (connectors.items?.length ?? 0) > 0) && (connectors.items && connectors.items.length > 0 ? (
      <Section key="connectors" id="connectors" title={S.connectors}>
        <Some items={connectors.items} few={FEW} row={(c) => (
          <li key={c.plugin} className="cl-session__connector" data-off={c.off || undefined}>
            <button type="button" className="cl-session__row" onClick={() => connectors.onOpen?.(c.plugin)} title={c.name}>
              <ConnectorTile name={c.name} picture={c.icon ? `/_icon/${encodeURIComponent(c.plugin)}` : undefined} />
              <span className="cl-session__name">{c.name}</span>
              {c.needSignIn && !c.off && !(c.canSignIn && connectors.onSignIn) && <span className="cl-session__meta" data-status="needs-you">{S.signIn}</span>}
            </button>
            {c.canSignIn && !c.off && connectors.onSignIn && (
              <button type="button" className="cl-session__link" data-attention aria-label={S.signInTo(c.name)} onClick={() => connectors.onSignIn!(c.plugin)}>{S.signIn}</button>
            )}
            {connectors.onSwitch && <Switch on={!c.off} label={S.useHere(c.name)} onSwitch={(on) => connectors.onSwitch!(c.plugin, on)} />}
            {!c.off && !c.needSignIn && connectors.onPage && c.pages?.map((page) => (
              <button type="button" className="cl-session__row cl-session__entry" key={page.id} onClick={() => connectors.onPage!(page.id)} title={page.name}>
                <IconPage /><span className="cl-session__name">{page.name}</span>
              </button>
            ))}
          </li>
        )} />
        {connectors.note !== undefined && <p className="cl-session__note" role="status">{connectors.note}</p>}
        {connectors.problem !== undefined && <p className="cl-session__note cl-session__problem" role="alert">{connectors.problem}</p>}
      </Section>
    ) : (
      <Section key="connectors" id="connectors" title={S.connectors} summary={
        <button type="button" className="cl-session__link" data-attention={connectors.needSignIn > 0 || undefined} onClick={() => connectors.onOpen?.()}>
          {S.connectorsState(connectors.total, connectors.needSignIn)}
        </button>
      } />
    )),
    outputs: outputs && outputs.items.length > 0 && (
      <Section key="outputs" id="outputs" title={S.outputs}>
        <ul className="cl-session__list">
          {outputs.items.map((o) => (
            <li key={o.id}>
              <button type="button" className="cl-session__row" onClick={() => outputs.onOpen(o.id)} title={o.name}>
                {o.kind === "page" ? <IconPage /> : o.kind === "image" ? <IconImage /> : <IconFile />}
                <span className="cl-session__name">{o.name}</span>
                <span className="cl-session__meta">{S.outputKind[o.kind]}</span>
              </button>
            </li>
          ))}
        </ul>
        {outputs.problem !== undefined && <p className="cl-session__note cl-session__problem" role="alert">{outputs.problem}</p>}
        {outputs.more && outputs.onShowMore ? (
          <button type="button" className="cl-session__more" onClick={outputs.onShowMore}>
            {S.showMore}
          </button>
        ) : null}
      </Section>
    ),
    // Nothing changed is no row ("+0 −0" says nothing), and with nothing else to say no section.
    changes: changes && (changed || changes.onCreatePr !== undefined || changes.problem !== undefined || changes.prs.length > 0) && (
      <Section key="changes" id="changes" title={S.changes}>
        <div className="cl-session__changes">
          {changed && <button type="button" className="cl-session__row cl-session__diffstat" onClick={changes.onOpenDiff} title={changes.label} aria-label={`${changes.label}: ${S.diffStatLabel(changes.files, changes.added, changes.removed)}`}>
            <IconDiffRow />
            {/* The folder's name; the branch is in the tooltip, and in its own row above. */}
            <span className="cl-session__name">{changes.name ?? changes.label}</span>
            <span className="cl-session__added">+{changes.added.toLocaleString(windowLanguage())}</span>
            <span className="cl-session__removed">−{changes.removed.toLocaleString(windowLanguage())}</span>
          </button>}
          {changes.onCreatePr && <CreatePr creating={changes.creating === true} onCreate={changes.onCreatePr} />}
        </div>
        {changes.problem !== undefined && <p className="cl-session__note cl-session__problem" role="alert">{changes.problem}</p>}
        {changes.prs.length > 0 && (
          <ul className="cl-session__list">
            {(allPrs ? changes.prs : changes.prs.slice(0, PRS_FIRST)).map((pr) => (
              <li key={pr.id} className="cl-session__with">
                <button type="button" className="cl-session__row cl-session__pr" onClick={() => changes.onOpenPr?.(pr.id)} title={`${pr.title} · ${S.prState[pr.state]}`} aria-label={`${pr.title}, ${S.pr(pr.repo, pr.number)}, ${S.prState[pr.state]}${pr.checks ? `, ${S.prChecks[pr.checks]}` : ""}`}>
                  <span className="cl-session__pr-icon" data-state={pr.state}>
                    {pr.state === "merged" ? <IconMerged /> : <IconPullRequest />}
                  </span>
                  <span className="cl-session__pr-text">
                    <span className="cl-session__name">{pr.title}</span>
                    <span className="cl-session__meta">
                      <span className="cl-session__pr-where">{S.pr(pr.repo.split("/").pop()!, pr.number)}</span>
                      {pr.added !== undefined && <span className="cl-session__added">+{pr.added.toLocaleString(windowLanguage())}</span>}
                      {pr.removed !== undefined && <span className="cl-session__removed">−{pr.removed.toLocaleString(windowLanguage())}</span>}
                      <span className="cl-session__push" />
                      <PrChecks pr={pr} />
                    </span>
                  </span>
                </button>
                {(changes.onOpenPr || changes.onCopyPr) && <PrMenu pr={pr} {...(changes.onOpenPr ? { onOpen: () => changes.onOpenPr!(pr.id) } : {})} {...(changes.onCopyPr ? { onCopy: () => changes.onCopyPr!(pr.id) } : {})} />}
                {pr.linkedBy !== undefined && <LinkedBy pr={pr} {...(changes.onUnlinkPr ? { onUnlink: () => changes.onUnlinkPr!(pr.id) } : {})} />}
              </li>
            ))}
          </ul>
        )}
        {!allPrs && changes.prs.length > PRS_FIRST && <button type="button" className="cl-session__more" onClick={() => setAllPrs(true)}>{S.showMore}</button>}
      </Section>
    ),
    pins: props.pins && props.pins.items.length > 0 && (
      <Section key="pins" id="pins" title={S.pinned}>
        <ul className="cl-session__list">
          {props.pins.items.map((p) => (
            <li key={p.seq} className="cl-session__connector cl-session__pin">
              <button type="button" className="cl-session__row" title={p.text} onClick={() => props.pins!.onShow?.(p.seq)}>
                <IconPinRow />
                <span className="cl-session__name">{p.text}</span>
              </button>
              <button type="button" className="cl-session__unpin" aria-label={S.unpin(p.text)} title={S.unpinShort} onClick={() => props.pins!.onUnpin(p.seq)}><IconClose /></button>
            </li>
          ))}
        </ul>
        {props.pins.problem !== undefined && <p className="cl-session__note cl-session__problem" role="alert">{props.pins.problem}</p>}
      </Section>
    ),
    tasks: agents && openTasks && (agents.length > 0 || (props.finishedTasks ?? 0) > 0) && (
      <Section key="tasks" id="tasks" title={S.tasks}>
        <ul className="cl-session__list">
          {agents.slice(0, FEW_TASKS).map(task)}
        </ul>
        {props.stopProblem !== undefined && <p className="cl-session__note cl-session__problem" role="alert">{props.stopProblem}</p>}
        {agents.length > FEW_TASKS && <button type="button" className="cl-session__more" onClick={openTasks}>{S.showMore}</button>}
        {(props.finishedTasks ?? 0) > 0 && (
          <button type="button" className="cl-session__row" onClick={openTasks}>
            <IconTasks />
            <span className="cl-session__name">{S.finishedSteps(props.finishedTasks!)}</span>
            {props.failedTasks ? <span className="cl-session__meta" data-status="failed">{S.failedSteps(props.failedTasks)}</span> : null}
          </button>
        )}
      </Section>
    ),
  };
  return <Sections kind={kind} parts={parts} order={props.order ?? SECTIONS} onOrder={props.onOrder} />;
}
