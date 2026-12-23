// What a new project could hand over first, over the composer of its main conversation while nothing was said there: made once by the engine
// from its goal and its folder. A press puts one in the composer, to be changed or sent; nothing is sent here.
import { MossIcon, useCore, type ProjectOpened, type ProjectSuggestion } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useState } from "react";
import { S } from "./strings";

export function HandOver({ project, onTake }: { project: string; onTake(text: string): void }) {
  const core = useCore();
  const [list, setList] = useState<readonly ProjectSuggestion[]>([]);
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (!core) return;
    let live = true;
    const read = () => void (core.call("projects.get", { id: project }) as Promise<ProjectOpened | undefined>).then((r) => { if (live) setList(r?.suggestions ?? []); }, () => undefined);
    read();
    const off = core.on("projects_changed", read);
    return () => { live = false; off(); };
  }, [core, project]);
  if (away || list.length === 0) return null;
  return (
    <section className="cl-hand-over" aria-label={S.handOver}>
      <header><h2>{S.handOver}</h2><button type="button" className="cl-project__icon" aria-label={S.handOverAway} title={S.handOverAway} onClick={() => setAway(true)}><MossIcon name="close" size={14} /></button></header>
      <ul>{list.map((s) => <li key={s.title}><button type="button" onClick={() => { setAway(true); onTake(s.text); }}><strong>{s.title}</strong><span>{s.text}</span></button></li>)}</ul>
    </section>
  );
}
