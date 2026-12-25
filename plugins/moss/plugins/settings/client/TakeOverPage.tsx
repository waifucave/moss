// "From other agents", under Coding agent: what Claude Code, Codex and OpenCode have set up here, for MOSS to take over. The page says which files it
// looks in; nothing is read before the press on "Look for them", and only what is ticked is taken.
import { useState } from "react";
import type { OtherAgentFoundRow, SettingsDoor, TakenRow } from "./door";
import { ownEnvironment, SubPage } from "./list";
import { Row, Subhead } from "./rows";
import { S } from "./strings";

const NAMES: Readonly<Record<OtherAgentFoundRow["agent"], string>> = { "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode" };
const PLACES: Readonly<Record<OtherAgentFoundRow["agent"], string>> = {
  "claude-code": "~/.claude/settings.json, CLAUDE.md, skills, commands, agents \u00b7 ~/.claude.json",
  codex: "~/.codex/config.toml, AGENTS.md, AGENTS.override.md, rules, prompts, agents \u00b7 ~/.agents/skills",
  opencode: "~/.config/opencode/opencode.json, opencode.jsonc, AGENTS.md, skills",
};
const AGENTS = Object.keys(NAMES) as OtherAgentFoundRow["agent"][];

export function TakeOverPage({ door, onBack }: { door: SettingsDoor; onBack: () => void }) {
  const [found, setFound] = useState<OtherAgentFoundRow[] | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [taken, setTaken] = useState<ReadonlyMap<string, TakenRow>>(new Map());
  const during = async (does: () => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    try { await does(); } catch { setFailed(true); } finally { setBusy(false); }
  };
  const look = () => during(async () => { const f = await door.lookAtOthers(); setFound(f); setTicked(new Set()); setTaken(new Map()); });
  const take = () => during(async () => {
    const done = await door.takeOver([...ticked]);
    setTaken((was) => new Map([...was, ...done.map((d) => [d.id, d] as const)]));
    setTicked(new Set());
  });
  const tick = (id: string) => setTicked((was) => { const next = new Set(was); if (!next.delete(id)) next.add(id); return next; });
  const levels = ownEnvironment(door)?.entries.find((e) => e.id === "computer.level")?.choices;
  /** What became of a row, or what it is. */
  const state = (i: OtherAgentFoundRow["items"][number]) => {
    const t = taken.get(i.id);
    return t === undefined ? (i.here ? S.takeHere : undefined) : !t.ok ? t.why ?? S.takeFailed : t.card !== undefined ? S.cardNote : S.takeDone;
  };
  return (
    <SubPage title={S.takeOver} onBack={onBack}>
      {found === undefined && <p className="cl-settings__note cl-settings__take-note">{S.takeOverNote}</p>}
      {found === undefined && AGENTS.map((a) => <Row key={a} label={NAMES[a]} detail={PLACES[a]}>{null}</Row>)}
      {found === undefined && <div className="cl-settings__take"><button type="button" className="cl-settings__button" disabled={busy} onClick={() => void look()}>{S.takeLook}</button></div>}
      {found?.length === 0 && <p className="cl-settings__note cl-settings__take-note" role="status">{S.takeNothing}</p>}
      {found?.map((f) => {
        const near = levels?.find((l) => l.value === f.mode?.near)?.title;
        return (
          <section key={f.agent} aria-label={NAMES[f.agent]}>
            <Subhead title={NAMES[f.agent]} />
            {f.items.map((i) => {
              const says = state(i);
              return (
                <Row key={i.id} label={i.name} detail={[S.takeKind[i.kind], i.about, i.asksForKey ? S.takeAsksKey : undefined].filter(Boolean).join(" \u00b7 ")}>
                  {says !== undefined ? <span className="cl-settings__detail" role="status">{says}</span>
                    : <input type="checkbox" className="cl-settings__tick" aria-label={i.name} checked={ticked.has(i.id)} disabled={busy} onChange={() => tick(i.id)} />}
                </Row>
              );
            })}
            {f.not.length > 0 && (
              <>
                <div className="cl-settings__take-not"><Subhead title={S.takeNot} {...(f.not.some((n) => n.kind !== "other") ? { help: S.takeNotHelp } : {})} /></div>
                {f.not.map((n, k) => <Row key={k} label={n.kind === "other" ? n.what : S.takeRule[n.kind](n.what)} detail={n.why}>{null}</Row>)}
              </>
            )}
            {f.agent === "claude-code" && <p className="cl-settings__note cl-settings__take-note">{S.takeProjects}</p>}
            {f.mode && <p className="cl-settings__note cl-settings__take-note">{S.takeMode(NAMES[f.agent], f.mode.was, near)}</p>}
          </section>
        );
      })}
      {failed && <p className="cl-settings__note" role="alert">{S.takeError}</p>}
      {found !== undefined && (
        <div className="cl-settings__take">
          {found.some((f) => f.items.length > 0) && <button type="button" className="cl-settings__button" disabled={busy || ticked.size === 0} onClick={() => void take()}>{S.takeTicked(ticked.size)}</button>}
          <button type="button" className="cl-settings__button" disabled={busy} onClick={() => void look()}>{S.takeAgain}</button>
        </div>
      )}
    </SubPage>
  );
}
