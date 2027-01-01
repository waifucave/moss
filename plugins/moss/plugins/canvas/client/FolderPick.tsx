// Choosing a folder for a project: the recent ones, the folders of an environment, the person's GitHub repositories (cloned first when they
// aren't there), and, on this environment, the app's own dialog. The environment is chosen in the same menu, since a folder is on one.
import { has } from "./has-word";
import { ChoiceMenu, type MenuItem, type MenuSection } from "@waifucave/moss-plugin-sdk/choice-menu";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { repositoryOf, type FolderList, type Repository, type StartEnvironment, type StartFolder, type StartSource } from "./start";
import { S } from "./strings";

const FOUND = 60;

export interface FolderPickProps {
  source: StartSource;
  environments: readonly StartEnvironment[];
  /** The one looked in first. */
  environment: string;
  label: string;
  className: string;
  children: ReactNode;
  disabled?: boolean;
  /** Drawn open (the gallery's pictures). */
  open?: boolean;
  onPick(folder: StartFolder, environment: string): void;
  /** Why something wasn't done, and a clone on its way ("" when it is over). */
  onRefused(e: unknown): void;
  onCloning(words: string): void;
}

export function FolderPick(p: FolderPickProps) {
  const { source } = p;
  const [open, setOpen] = useState(p.open === true);
  const [on, setOn] = useState(p.environment);
  const [lists, setLists] = useState<{ home?: FolderList; at?: FolderList }>({});
  const [repositories, setRepositories] = useState<{ signedIn: boolean; more?: boolean; repositories: readonly Repository[] } | undefined>();
  const [inner, setInner] = useState("");
  const [clone, setClone] = useState<{ id: string; repo: string; on: string } | undefined>();
  const button = useRef<HTMLButtonElement>(null);
  const cb = useRef(p);
  cb.current = p;
  useEffect(() => { setOn(p.environment); }, [p.environment]);
  useEffect(() => {
    if (!open || on === "") return;
    let live = true;
    setLists({});
    setRepositories(undefined);
    void source.folders(on).then((l) => { if (live) setLists({ home: l }); }, (e: unknown) => { if (live) { setLists({ home: { folders: [] } }); cb.current.onRefused(e); } });
    void source.repositories(on).then((r) => { if (live) setRepositories(r); }, () => { if (live) setRepositories({ signedIn: false, repositories: [] }); });
    return () => { live = false; };
  }, [open, on, source]);
  useEffect(() => {
    if (clone === undefined) return;
    let live = true;
    const over = () => { setClone(undefined); cb.current.onCloning(""); };
    const t = setInterval(() => {
      void source.cloneStatus(clone.on, clone.id).then((s) => {
        if (!live) return;
        if (s.state === "running") return cb.current.onCloning(S.cloning(clone.repo, s.step, s.percent === undefined ? undefined : Math.round(s.percent)));
        over();
        if (s.state === "done") cb.current.onPick(s.folder, clone.on);
        else if (s.state === "failed") cb.current.onRefused(new Error(s.why));
      }, (e: unknown) => { if (live) { over(); cb.current.onRefused(e); } });
    }, 1_000);
    return () => { live = false; clearInterval(t); };
  }, [clone, source]);

  const close = useCallback(() => { setOpen(false); setInner(""); }, []);
  const pick = (f: StartFolder) => { close(); p.onPick(f, on); };
  const take = (repo: string) => { close(); p.onCloning(S.cloning(repo, undefined, undefined)); void source.clone(on, repo).then((id) => setClone({ id, repo, on }), (e: unknown) => { p.onCloning(""); p.onRefused(e); }); };
  const here = p.environments.find((e) => e.here)?.name;
  const at = lists.at ?? lists.home;
  const inside = (at?.folders ?? []).filter((f) => has(f.name, inner));
  const typed = repositoryOf(inner);
  const found = (repositories?.repositories ?? []).filter((r) => has(r.repo, inner));
  const look = (token: string | undefined) => { setInner(""); void source.folders(on, token).then((l) => setLists((was) => (l.home === true ? { home: l } : { ...was, at: l })), p.onRefused); };
  const none = (label: string): MenuItem => ({ id: "none", label, off: true, action: true, stays: true });
  const sections: MenuSection[] = !open ? [] : [
    { title: S.recentFolders, items: (lists.home?.recent ?? []).slice(0, 5).map((f) => ({ id: `recent-${f.token}`, label: f.name, icon: <MossIcon name="folder" size={16} />, action: true, onPick: () => pick(f) })) },
    { items: [
      { id: "folders", label: S.folders, icon: <MossIcon name="folder" size={16} />, submenu: { label: S.folders, ...(at?.more ? { intro: S.loadedOnly } : inside.length > FOUND ? { intro: S.filterMore } : {}), find: { label: S.filterFolders, value: inner, onChange: setInner }, sections: [
        ...(at?.folder !== undefined && at.home !== true ? [{ items: [
          { id: "take", label: S.takeFolder(at.folder.name), icon: <MossIcon name="check" size={16} />, action: true, onPick: () => pick(at.folder!) },
          { id: "up", label: S.upOne, icon: <MossIcon name="arrow-up" size={16} />, action: true, stays: true, onPick: () => look(at.up) },
        ] as MenuItem[] }] : []),
        { items: inside.length > 0 ? inside.slice(0, FOUND).map((f) => ({ id: `in-${f.token}`, label: f.name, action: true, stays: true, onPick: () => look(f.token) })) : [none(S.noFolders)] },
      ] } },
      { id: "repositories", label: S.repositories, icon: <MossIcon name="repository" size={16} />, submenu: { label: S.repositories, ...(repositories?.more ? { intro: S.repositoriesLimited } : found.length > FOUND ? { intro: S.filterMore } : {}), find: { label: S.filterRepositories, value: inner, onChange: setInner }, sections: [{ items: [
        ...found.slice(0, FOUND).map((r): MenuItem => ({ id: `repo-${r.repo}`, label: r.repo, ...(r.folder !== undefined ? { tag: S.cloned } : r.private ? { tag: S.privateRepository } : {}), action: true, onPick: () => (r.folder !== undefined ? pick(r.folder) : take(r.repo)) })),
        ...(typed !== undefined && !found.some((r) => r.repo === typed) ? [{ id: "clone-typed", label: S.cloneThis(typed), icon: <MossIcon name="download" size={16} />, action: true, onPick: () => take(typed) }] : []),
        ...(found.length === 0 && typed === undefined ? [none(repositories?.signedIn === false ? S.noGitHub : S.noRepositories)] : []),
      ] }] } },
      ...(on === here ? [{ id: "open", label: S.openFolder, icon: <MossIcon name="folder-open" size={16} />, action: true, onPick: () => { close(); void source.dialog().then((f) => { if (f !== undefined) p.onPick(f, on); }, p.onRefused); } }] : []),
    ] },
    ...(p.environments.length > 1 ? [{ title: S.runsOn, items: p.environments.map((e): MenuItem => ({ id: `on-${e.name}`, label: e.name, icon: <MossIcon name={e.here ? "laptop" : "monitor"} size={16} />, ...(e.online ? {} : { off: true, detail: S.environmentOff }), checked: e.name === on, stays: true, onPick: () => setOn(e.name) })) }] : []),
  ].filter((s) => s.items.length > 0);

  return (
    <span className="cv-start__at">
      <button ref={button} type="button" className={p.className} disabled={p.disabled || clone !== undefined} aria-haspopup="menu" aria-expanded={open} aria-label={p.label} title={p.label} onClick={() => (open ? close() : setOpen(true))}>{p.children}</button>
      {open && <div className="cv-start__menu"><ChoiceMenu label={p.label} side="start" place="below" sections={sections} opener={button} onClose={close} /></div>}
    </span>
  );
}
