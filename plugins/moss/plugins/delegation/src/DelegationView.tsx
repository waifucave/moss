// The "Other apps" section of Settings: how other apps on this computer hand work to MOSS. It writes no setting and has no switch.
// Plain neutral on the app's tokens (`--moss-color-*`, each with a light fallback), so it follows light and dark.

import { useState, type CSSProperties, type ReactElement } from "react";
import { appConfigs, PLAIN_COMMAND, taskExample, TOOLS } from "./configs";
import { t } from "./strings";

export interface DelegationViewProps {
  /** `ComputerView.command` of this computer's row; absent when the engine reported none. */
  command?: string | undefined;
  /** Copies text (the clipboard); a test or the gallery gives its own. */
  copy?: (text: string) => void | Promise<void>;
}

// Only tokens of the SDK's catalogue (a test holds it); each fallback is the catalogue's light value.
const color = {
  text: "var(--moss-color-text, #1F1F1F)",
  muted: "var(--moss-color-text-muted, #6B6B6B)",
  surface: "var(--moss-color-surface, #FFFFFF)",
  field: "var(--moss-color-raised, #F7F7F7)",
  rim: "var(--moss-color-hairline-raised, #DCDCDC)",
  line: "var(--moss-color-hairline, #E8E8E8)",
};
const sans = "var(--moss-font-sans, system-ui, sans-serif)";
const mono = "var(--moss-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)";

const box: CSSProperties = { font: `400 13px/1.5 ${sans}`, color: color.text, display: "grid", gap: 16, maxWidth: 680 };
const h: CSSProperties = { margin: "0 0 6px", font: `600 13px ${sans}` };
const pre: CSSProperties = { margin: 0, padding: "8px 10px", background: color.field, border: `1px solid ${color.rim}`, borderRadius: 6, font: `400 12px/1.45 ${mono}`, whiteSpace: "pre-wrap", overflowWrap: "anywhere" };
const btn: CSSProperties = { font: `400 12px ${sans}`, color: color.text, background: color.surface, border: `1px solid ${color.line}`, borderRadius: 6, padding: "2px 10px", cursor: "pointer" };
const row: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 };

function CopyBlock({ label, where, text, copy }: { label: string; where?: string | undefined; text: string; copy: (t: string) => void | Promise<void> }): ReactElement {
  const [done, setDone] = useState(false);
  return (
    <div data-block={label}>
      <div style={row}>
        <span><strong style={{ fontWeight: 600 }}>{label}</strong>{where ? <span style={{ color: color.muted }}>{`  ${where}`}</span> : null}</span>
        <button type="button" style={btn} aria-label={t("moss.delegation.copyLabel", { name: label })} onClick={() => { void Promise.resolve(copy(text)).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}>{done ? t("moss.delegation.copied") : t("moss.delegation.copy")}</button>
      </div>
      <pre style={pre}>{text}</pre>
    </div>
  );
}

export function DelegationView({ command, copy = (t) => navigator.clipboard.writeText(t) }: DelegationViewProps): ReactElement {
  const cmd = command ?? PLAIN_COMMAND;
  return (
    <div style={box} data-section="other-apps">
      <p style={{ margin: 0 }}>{t("moss.delegation.disclosure")}</p>
      <div>
        <h4 style={h}>{t("moss.delegation.can")}</h4>
        <ul style={{ margin: 0, paddingLeft: 18 }}>{TOOLS.map((x) => <li key={x}><code style={{ font: `400 12px ${mono}` }}>{x}</code>{`: ${t(`moss.delegation.tool.${x}`)}`}</li>)}</ul>
        <p style={{ margin: "6px 0 0", color: color.muted }}>{t("moss.delegation.cards")}</p>
      </div>
      <div>
        <h4 style={h}>{t("moss.delegation.command")}</h4>
        <CopyBlock label={t("moss.delegation.commandLabel")} text={cmd} copy={copy} />
        <p style={{ margin: "6px 0 0", color: color.muted }}>
          {command === undefined
            ? t("moss.delegation.commandPlain")
            : t("moss.delegation.commandKnown")}
        </p>
        <p style={{ margin: "6px 0 0", color: color.muted }}>{t("moss.delegation.pathNote")}</p>
      </div>
      <div>
        <h4 style={h}>{t("moss.delegation.add")}</h4>
        <div style={{ display: "grid", gap: 12 }}>{appConfigs(cmd).map((c) => <CopyBlock key={c.id} label={c.app} where={c.whereKey !== undefined ? t(c.whereKey) : c.where} text={c.text} copy={copy} />)}</div>
      </div>
      <div>
        <h4 style={h}>{t("moss.delegation.terminal")}</h4>
        <CopyBlock label={t("moss.delegation.taskLabel")} text={taskExample(cmd)} copy={copy} />
      </div>
    </div>
  );
}
