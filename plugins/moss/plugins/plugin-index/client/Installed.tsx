// The Plugins page's first tab: what is installed, grouped (what needs the user, what is on, what is off) and
// searchable, and one plugin opened: what it is, where it came from, what its OK lets it do, the tools it gives, its
// settings (a key only as saved or not, entered in the app's own key dialog), its sign-ins and its log. Removing it and
// signing out ask on a sealed card the core raises; the page says so.
import { useEffect, useState, type KeyboardEvent } from "react";
import { MossMark, IconBack, IconPlugin, IconSearch } from "./icons";
import { withCode, withoutTicks } from "./inline-code";
import { S } from "./strings";
import type { DetailProps, DetailSetting, InstalledGroup, InstalledPlugin, InstalledProps } from "./types";

const GROUP_OF: Record<InstalledPlugin["state"], InstalledGroup> = {
  found: "attention", refused: "attention", invalid: "attention", stopped: "attention",
  running: "on", waiting: "on", off: "off",
};
const GROUPS: InstalledGroup[] = ["attention", "on", "off"];

/** The registry's reason for a plugin whose `platforms` leave this computer out ("Not for this computer: it supports …"). */
const NOT_HERE = "Not for this environment";

/** A state in words, with its reason when the reason says more ("Waiting for your OK: waiting for your OK" doesn't). */
export function stateText(state: InstalledPlugin["state"], reason: string | undefined): string {
  const words = S.stateWords[state];
  return reason && reason.trim().toLowerCase() !== words.toLowerCase() ? `${words}: ${reason}` : words;
}

/** What the plugins here bring, most common first: what the page can be narrowed to. */
export function kindsOf(plugins: readonly InstalledPlugin[]): string[] {
  const count = new Map<string, number>();
  for (const p of plugins) for (const l of p.labels ?? []) count.set(l, (count.get(l) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([l]) => l);
}

/** The plugins that match a search (name or id, any case) and bring `kind`, by group; in each, what the person added first, then by name. */
export function groupInstalled(plugins: readonly InstalledPlugin[], query: string, kind?: string): { group: InstalledGroup; plugins: InstalledPlugin[] }[] {
  const q = query.trim().toLowerCase();
  const hit = (p: InstalledPlugin) => (kind === undefined || p.labels?.includes(kind) === true) && (q === "" || p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q) || p.children.some((c) => c.toLowerCase().includes(q)));
  return GROUPS.map((group) => ({
    group,
    plugins: plugins.filter((p) => GROUP_OF[p.state] === group && hit(p)).sort((a, b) => Number(a.bundled === true) - Number(b.bundled === true) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
  })).filter((g) => g.plugins.length > 0);
}

/** A plugin's picture: its own (an image of its files), MOSS's mark for the app's tree, else the puzzle. */
export function PluginIcon({ icon }: { icon: InstalledPlugin["icon"] }) {
  // A picture that doesn't load (none to show, or not a picture the app serves) is the puzzle.
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const url = icon !== undefined && icon !== "moss" ? icon.url : undefined;
  const mayFail = icon !== undefined && icon !== "moss" && icon.mayFail === true;
  return (
    <span className="cl-plugin-index__icon">
      {icon === "moss" ? <MossMark /> : url !== undefined && failed !== url ? <img src={url} alt="" {...(mayFail ? { onError: () => setFailed(url) } : {})} /> : <IconPlugin />}
    </span>
  );
}

/** The state as a badge, in the list groups' words. */
function StateBadge({ state }: { state: InstalledPlugin["state"] }) {
  const group = GROUP_OF[state];
  return (
    <span className="cl-plugin-index__badge" data-state={state} data-tone={group === "attention" ? "attention" : group === "on" ? "accent" : undefined}>
      {S.groups[group]}
    </span>
  );
}

/** What a plugin brings, as small labels (derived from its contributions by the plugin SDK's `contributionLabels`). */
function Labels({ labels }: { labels: readonly string[] | undefined }) {
  if (labels === undefined || labels.length === 0) return null;
  return (
    <span className="cl-plugin-index__labels" role="group" aria-label={S.brings}>
      {labels.map((l) => <span key={l} className="cl-plugin-index__label">{l}</span>)}
    </span>
  );
}

/** What a part beside a bot is, in the words of the row's chips (the labels `contributionLabels` gives: packages/plugin-sdk/src/manifest/labels.ts). */
export const PART_WORDS: Readonly<Record<string, string>> = {
  "island.tab": "Island tab", "island.line": "Island tab", "sidebar.app": "App page", main: "App page", "settings.section": "Settings section",
  status: "Status line", "pill.target": "Pill target", "bot.editor.section": "Editor section", mcpServers: "Tools", skills: "Skills",
  agents: "Agent", hooks: "Hooks", commands: "Commands", locales: "Translation", "app.surface": "App page", "app.background": "Background", panel: "Panel",
};
export function partWords(has: readonly string[]): string[] {
  return [...new Set(has.flatMap((k) => (PART_WORDS[k] !== undefined ? [PART_WORDS[k]!] : [])))];
}

/** The second switch of a plugin with a bot and parts beside it: only those parts, the bot kept. */
function AppPartsSwitch({ p, onChange }: { p: InstalledPlugin; onChange: ((on: boolean) => void) | undefined }) {
  if (p.appParts === undefined) return null;
  const label = S.appParts(p.appParts.bot ?? p.name);
  const words = partWords(p.appParts.has);
  return (
    <span className="cl-plugin-index__app-parts">
      <span className="cl-plugin-index__line">{label}{words.length > 0 ? S.appPartsHas(words.join(", ")) : ""}</span>
      <button type="button" role="switch" aria-checked={p.appParts.enabled} aria-label={label} className="cl-plugin-index__switch" disabled={onChange === undefined || !p.enabled} onClick={() => onChange?.(!p.appParts!.enabled)}>
        <span className="cl-plugin-index__knob" />
      </button>
    </span>
  );
}

function Row({ p, onOpen, onAppParts }: { p: InstalledPlugin; onOpen: () => void; onAppParts?: (on: boolean) => void }) {
  return (
    <li className="cl-plugin-index__result" data-state={p.state}>
      <PluginIcon icon={p.icon} />
      <div className="cl-plugin-index__text">
        <span className="cl-plugin-index__name">
          {p.name}
          {p.dev && <span className="cl-plugin-index__badge" data-tone="attention">{S.dev}</span>}
        </span>
        <span className="cl-plugin-index__meta">
          {[p.id, p.version, p.source, p.children.length > 0 ? S.children(p.children.length) : undefined].filter(Boolean).join(" · ")}
        </span>
        <Labels labels={p.labels} />
        {p.description && <span className="cl-plugin-index__line" title={withoutTicks(p.description)}>{withCode(p.description)}</span>}
        <AppPartsSwitch p={p} onChange={onAppParts} />
        {p.notYet && <span className="cl-plugin-index__description" data-not-yet="">{S.notYet}</span>}
        {!p.notYet && p.notYetParts !== undefined && p.notYetParts.length > 0 && <span className="cl-plugin-index__line" data-not-yet-parts="">{S.notYetPartsLine(p.notYetParts.length)}</span>}
        {p.partlyRemoved && <span className="cl-plugin-index__description" data-tone="attention" data-partly-removed="">{S.partlyRemoved}</span>}
        {p.state === "off" && !p.notYet && p.reason !== undefined && p.reason.startsWith(NOT_HERE) && (
          <span className="cl-plugin-index__description" data-tone="attention" data-not-here="">{p.reason}</span>
        )}
        {(GROUP_OF[p.state] !== "on" && GROUP_OF[p.state] !== "off" || p.state === "waiting") && (
          <span className="cl-plugin-index__description" data-tone={p.state === "invalid" ? "danger" : "attention"}>
            {stateText(p.state, p.reason)}
          </span>
        )}
      </div>
      <div className="cl-plugin-index__action">
        <button type="button" className="cl-plugin-index__button" aria-label={S.open(p.name)} onClick={onOpen}>
          {S.openButton}
        </button>
      </div>
    </li>
  );
}

export function Installed(props: InstalledProps) {
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const kinds = kindsOf(props.plugins);
  // One that nothing here brings any more (its plugin was removed) narrows nothing.
  const kind = picked !== undefined && kinds.includes(picked) ? picked : undefined;
  const groups = groupInstalled(props.plugins, props.query, kind);
  return (
    <>
      <form className="cl-plugin-index__search" role="search" onSubmit={(e) => e.preventDefault()}>
        <IconSearch />
        <input className="cl-plugin-index__search-input" type="search" aria-label={S.installedSearch} placeholder={S.installedSearch} value={props.query} onChange={(e) => props.onQuery(e.target.value)} />
      </form>
      {kinds.length > 1 && (
        <div className="cl-plugin-index__kinds" role="radiogroup" aria-label={S.kinds} onKeyDown={moveAmong}>
          {[undefined, ...kinds].map((k) => (
            <button key={k ?? ""} type="button" role="radio" aria-checked={k === kind} className="cl-plugin-index__option" onClick={() => setPicked(k)}>{k ?? S.kindAll}</button>
          ))}
        </div>
      )}
      {props.loading ? (
        <p className="cl-plugin-index__note" role="status">
          {S.loading}
        </p>
      ) : props.plugins.length === 0 ? (
        <p className="cl-plugin-index__note">{S.installedEmpty}</p>
      ) : groups.length === 0 ? (
        <p className="cl-plugin-index__note">{S.installedNone(props.query.trim() || kind!)}</p>
      ) : (
        groups.map((g) => (
          <section key={g.group} aria-label={S.groups[g.group]}>
            <h2 className="cl-plugin-index__subhead">{S.groups[g.group]}</h2>
            <ul className="cl-plugin-index__results" aria-label={S.groups[g.group]}>
              {g.plugins.map((p) => (
                <Row key={p.id} p={p} onOpen={() => props.onOpen(p.id)} {...(props.onAppParts ? { onAppParts: (on: boolean) => props.onAppParts!(p.id, on) } : {})} />
              ))}
            </ul>
          </section>
        ))
      )}
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="cl-plugin-index__section" aria-label={title}>
      <h2 className="cl-plugin-index__subhead">{title}</h2>
      {children}
    </section>
  );
}

/** The arrow keys move between a group's buttons; choosing is the press (Enter or Space) on the one focused. */
function moveAmong(e: KeyboardEvent<HTMLElement>): void {
  const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
  if (step === 0) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const at = all.indexOf(document.activeElement as HTMLButtonElement);
  if (all.length === 0 || at < 0) return;
  e.preventDefault();
  all[(at + step + all.length) % all.length]!.focus();
}

/** A plain setting's control. A switch or a choice is saved on the user's click (a choice is a row of buttons in the page, never a native menu: its pick would not be a press in this page); text and a number on Save or Enter.
 *  What shows is what the core holds: after a save the page reads again, so a refused one goes back, with why on the
 *  page's status line (a card's no or failed yes too, by `plugin_card_note`). */
function SettingEditor({ s, onSetting }: { s: DetailSetting; onSetting: NonNullable<DetailProps["onSetting"]> }) {
  const c = s.control!;
  const held = c.kind === "number" ? (c.value === undefined ? "" : String(c.value)) : c.kind === "text" ? c.value : "";
  const [draft, setDraft] = useState(held);
  useEffect(() => setDraft(held), [held, s]);
  const asks = s.asks === true;
  if (c.kind === "switch") {
    return (
      <button type="button" role="switch" aria-checked={c.value} aria-label={s.title} className="cl-plugin-index__button" onClick={() => onSetting(s.key, !c.value, asks)}>
        {c.value ? S.settingOn : S.settingOff}
      </button>
    );
  }
  if (c.kind === "select") {
    return (
      <div className="cl-plugin-index__options" role="radiogroup" aria-label={s.title} onKeyDown={moveAmong}>
        {c.options.some((o) => o.value === c.value) ? null : (
          <button type="button" role="radio" aria-checked="true" disabled className="cl-plugin-index__option">{c.value}</button>
        )}
        {c.options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={o.value === c.value} className="cl-plugin-index__option" onClick={() => o.value !== c.value && onSetting(s.key, o.value, asks)}>
            {o.title}
          </button>
        ))}
      </div>
    );
  }
  const value = c.kind === "number" ? (draft.trim() === "" ? null : Number(draft)) : draft;
  const changed = draft !== held;
  return (
    <form className="cl-plugin-index__setting-edit" onSubmit={(e) => {
      e.preventDefault();
      if (changed) onSetting(s.key, value, asks);
    }}>
      <input
        className="cl-plugin-index__field"
        aria-label={s.title}
        spellCheck={false}
        {...(c.kind === "number" ? { type: "number", inputMode: "decimal" as const, ...(c.min !== undefined ? { min: c.min } : {}), ...(c.max !== undefined ? { max: c.max } : {}), step: "any" } : {})}
        {...(c.kind === "text" && c.color ? { placeholder: "#rrggbb" } : {})}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button type="submit" className="cl-plugin-index__button" disabled={!changed}>
        {S.settingSave}
      </button>
    </form>
  );
}

export function Detail(props: DetailProps) {
  const p = props.plugin;
  const on = p.state === "running" || p.state === "waiting";
  return (
    <div className="cl-plugin-index__detail" data-plugin={p.id}>
      <button type="button" className="cl-plugin-index__back" onClick={props.onBack}>
        <IconBack />{S.back}
      </button>
      <header className="cl-plugin-index__head">
        <div className="cl-plugin-index__title-row">
          <PluginIcon icon={p.icon} />
          <h1 className="cl-plugin-index__title">{p.name}</h1>
          <StateBadge state={p.state} />
        </div>
      </header>
      <div className="cl-plugin-index__actions">
        <div className="cl-plugin-index__action-group">
          {
            // Not available in this build yet: no switch, no restart, pin or remove (the state line says why).
            p.state !== "found" && p.state !== "invalid" && !p.notYet && (
              <button type="button" className="cl-plugin-index__button" onClick={() => props.onSwitch(!p.enabled)}>
                {p.enabled ? S.turnOff : S.turnOn}
              </button>
            )
          }
          {(on || p.state === "stopped") && (
            <button type="button" className="cl-plugin-index__button" onClick={props.onRestart}>
              {S.restart}
            </button>
          )}
          {p.updates && props.onPin && !p.notYet && (
            <button type="button" className="cl-plugin-index__button" onClick={() => props.onPin!(!p.pinned)}>
              {p.pinned ? S.letThrough : S.holdBack}
            </button>
          )}
        </div>
        {!p.notYet && (
          <div className="cl-plugin-index__action-group" data-destructive="">
            <button type="button" className="cl-plugin-index__button" data-tone="danger" onClick={props.onRemove}>
              {S.remove}
            </button>
            {props.onRemoveWithData && (
              <button type="button" className="cl-plugin-index__button" data-tone="danger" onClick={props.onRemoveWithData}>
                {S.removeWithData}
              </button>
            )}
          </div>
        )}
      </div>
      <p className="cl-plugin-index__meta">{[p.id, p.version, p.source, p.pinned ? S.pinned : undefined].filter(Boolean).join(" · ")}</p>
      <Labels labels={p.labels} />
      <AppPartsSwitch p={p} onChange={props.onAppParts} />
      <p className="cl-plugin-index__intro">{p.provenance}</p>
      {p.okFrom !== undefined && <p className="cl-plugin-index__intro" data-ok-from="">{S.okdOn(p.okFrom)}</p>}
      {p.description && <p className="cl-plugin-index__intro">{withCode(p.description)}</p>}
      {p.partlyRemoved && <p className="cl-plugin-index__state-line" data-state={p.state} data-partly-removed="" role="status">{S.partlyRemoved}</p>}
      {p.notYet ? (
        <p className="cl-plugin-index__state-line" data-state={p.state} data-not-yet="" role="status">{S.notYet}</p>
      ) : (GROUP_OF[p.state] === "attention" || p.state === "waiting" || p.reason) && (
        <p className="cl-plugin-index__state-line" data-state={p.state} role="status">
          {stateText(p.state, p.reason)}
        </p>
      )}
      {p.notYetParts !== undefined && p.notYetParts.length > 0 && (
        <Section title={S.notYetParts}>
          <ul className="cl-plugin-index__facts" data-not-yet-parts="">
            {p.notYetParts.map((n) => <li key={n}>{n}</li>)}
          </ul>
        </Section>
      )}
      {props.status && (
        <p className="cl-plugin-index__status" data-tone={props.status.tone} role="status">
          {props.status.text}
        </p>
      )}

      {p.parts !== undefined && p.parts.some((c) => c.labels.length > 0) && (
        <Section title={S.parts}>
          <ul className="cl-plugin-index__facts" data-parts="">
            {p.parts.map((c) => <li key={c.name}>{c.name}<Labels labels={c.labels} /></li>)}
          </ul>
        </Section>
      )}

      <Section title={S.what}>
        {p.oks.length === 0 ? <p className="cl-plugin-index__note">{S.whatNone}</p> : (
          <ul className="cl-plugin-index__facts">
            {p.oks.map((o) => <li key={o}>{o}</li>)}
          </ul>
        )}
      </Section>

      {p.agents.length > 0 && (
        <Section title={S.agents}>
          <ul className="cl-plugin-index__facts">
            {p.agents.map((a) => <li key={a}>{S.agentLine(a)}</li>)}
          </ul>
        </Section>
      )}

      {p.notifies && props.onMute && !p.notYet && (
        <Section title={S.notifications}>
          <div className="cl-plugin-index__index cl-plugin-index__setting">
            <span className="cl-plugin-index__name">{p.muted ? S.muted : S.notMuted}</span>
            <button type="button" role="switch" aria-checked={!p.muted} aria-label={S.notificationsFor(p.name)} className="cl-plugin-index__button" onClick={() => props.onMute!(!p.muted)}>
              {p.muted ? S.unmute : S.mute}
            </button>
          </div>
        </Section>
      )}

      <Section title={S.tools}>
        {p.tools.length === 0 && p.servers.length === 0 ? <p className="cl-plugin-index__note">{S.toolsNone}</p> : (
          <>
            {p.tools.length > 0 && (
              <ul className="cl-plugin-index__facts" aria-label={S.tools}>
                {p.tools.map((t) => <li key={t} className="cl-plugin-index__tool">{t}</li>)}
              </ul>
            )}
            {p.servers.length > 0 && <p className="cl-plugin-index__note">{S.servers(p.servers.join(", "))}</p>}
          </>
        )}
      </Section>

      {p.commandKeys !== undefined && p.commandKeys.length > 0 && (
        <Section title={S.keysTitle}>
          <ul className="cl-plugin-index__facts" aria-label={S.keysTitle}>
            {p.commandKeys.map((k) => (
              <li key={k.name} className="cl-plugin-index__tool" data-key-bound={k.bound ? "" : undefined}>
                <kbd>{k.key}</kbd> {k.name}: {k.note}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {!p.notYet && p.adult === true && props.adultConfirmed === false && props.onConfirmAdult && (
        <Section title={S.adultTitle}>
          <div className="cl-plugin-index__index cl-plugin-index__setting" data-adult="">
            <span className="cl-plugin-index__name">{S.adultNeeds}</span>
            <button type="button" className="cl-plugin-index__button" onClick={props.onConfirmAdult}>
              {S.adultConfirm}
            </button>
          </div>
        </Section>
      )}

      {!p.notYet && p.grants !== undefined && props.onGrantRemove && (
        <Section title={S.grants}>
          <p className="cl-plugin-index__note">{S.grantsDetail}</p>
          {p.grants.length === 0 ? <p className="cl-plugin-index__note">{S.grantsNone}</p> : (
            <ul className="cl-plugin-index__indexes" aria-label={S.grants}>
              {p.grants.map((g) => (
                <li key={g.token} className="cl-plugin-index__index cl-plugin-index__setting" data-grant={g.token}>
                  <span className="cl-plugin-index__name">{g.path}</span>
                  <span className="cl-plugin-index__meta">{`${g.kind === "folder" ? S.grantFolder : S.grantFile}, ${g.access === "write" ? S.grantWrite : S.grantRead}`}</span>
                  <button type="button" className="cl-plugin-index__button" data-tone="danger" aria-label={S.grantTakeBackName(g.path)} onClick={() => props.onGrantRemove!(g.token)}>
                    {S.grantTakeBack}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {!p.notYet && <Section title={S.settings}>
        {p.settings.length === 0 ? <p className="cl-plugin-index__note">{S.settingsNone}</p> : (
          <ul className="cl-plugin-index__indexes">
            {p.settings.map((s) => (
              <li key={s.key} className="cl-plugin-index__index cl-plugin-index__setting" data-setting={s.key}>
                <span className="cl-plugin-index__name">{s.title}</span>
                {s.secret ? (
                  <>
                    <span className="cl-plugin-index__meta">{s.set ? S.keySet : S.keyUnset}</span>
                    <button type="button" className="cl-plugin-index__button" onClick={() => props.onKey({ key: s.key })}>
                      {s.set ? S.keyReplace : S.keyEnter}
                    </button>
                  </>
                ) : s.control && props.onSetting ? (
                  <SettingEditor s={s} onSetting={props.onSetting} />
                ) : (
                  <span className="cl-plugin-index__meta">{s.value ?? ""}</span>
                )}
                {!s.secret && !s.control && <span className="cl-plugin-index__setting-note">{S.settingPerBot}</span>}
                {s.asks && s.control && props.onSetting && <span className="cl-plugin-index__setting-note">{S.settingAsks}</span>}
              </li>
            ))}
          </ul>
        )}
      </Section>}

      {!p.notYet && p.local !== undefined && (
        <Section title={S.localTitle}>
          <p className="cl-plugin-index__setting-note" data-local-server={p.local.running ? "running" : "stopped"}>{p.local.running ? S.localRunning(p.local.models) : S.localStopped}</p>
        </Section>
      )}

      {!p.notYet && p.signIns.length > 0 && (
        <Section title={S.signIns}>
          <ul className="cl-plugin-index__indexes">
            {p.signIns.map((a) => (
              <li key={a.index} className="cl-plugin-index__index" data-sign-in={a.index}>
                <span className="cl-plugin-index__name">{a.signedIn ? S.signedIn(a.account) : a.state === "refreshing" ? S.signInRuns : a.state === "expired" ? S.signInEnded : S.signedOut}</span>
                {a.signedIn ? (
                  <button type="button" className="cl-plugin-index__button" onClick={() => props.onSignOut(a.index)}>
                    {S.signOut}
                  </button>
                ) : (
                  <button type="button" className="cl-plugin-index__button" onClick={() => (a.method === "api-key" ? props.onKey({ index: a.index }) : props.onSignIn(a.index))}>
                    {a.method === "api-key" ? S.keyEnter : a.state === "expired" ? S.signInAgain : S.signIn}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {!p.notYet && (
        <Section title={S.log}>
          {p.log.length === 0 ? <p className="cl-plugin-index__note">{S.logNone}</p> : <pre className="cl-plugin-index__log">{p.log.join("\n")}</pre>}
        </Section>
      )}
    </div>
  );
}
