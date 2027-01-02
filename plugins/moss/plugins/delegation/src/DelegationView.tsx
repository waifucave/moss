// The "Other apps" section of Settings: how other apps on this computer hand work to MOSS. It writes no setting and has no switch.
// Rows as Settings' other pages have them: a name, a quiet line, and what to copy behind its button.
// Plain neutral on the app's tokens (`--moss-color-*`, each with a light fallback), so it follows light and dark.

import { notCopied, HelpMark } from "@waifucave/moss-plugin-sdk/ui";
import { useRef, useState, type CSSProperties, type ReactElement } from "react";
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
  button: "var(--moss-color-selected, #DFDFDF)",
  line: "var(--moss-color-hairline, #E8E8E8)",
};
const sans = "var(--moss-font-sans, system-ui, sans-serif)";
const size = "var(--moss-font-size-control, 14px)";

const page: CSSProperties = { font: `400 ${size}/1.4 ${sans}`, color: color.text };
const note: CSSProperties = { margin: 0, color: color.muted };
const heading: CSSProperties = { display: "flex", alignItems: "center", margin: "36px 0 8px", font: `600 ${size}/1.4 ${sans}` };
const line = (last: boolean): CSSProperties => ({ boxSizing: "border-box", display: "flex", alignItems: "center", gap: 16, minHeight: 53, padding: "12px 0", borderBottom: `1px solid ${last ? "transparent" : color.line}` });
const words: CSSProperties = { display: "flex", flex: "1 1 auto", flexDirection: "column", gap: 4, minWidth: 0 };
const btn: CSSProperties = { flex: "none", height: 28, padding: "0 12px", font: `400 ${size} ${sans}`, color: color.text, background: color.button, border: 0, borderRadius: "var(--cl-button-radius, 6px)", cursor: "pointer" };

function CopyRow({ label, detail, help, text, last = false, copy }: { label: string; detail?: string | undefined; help?: string | undefined; text: string; last?: boolean; copy: (t: string) => void | Promise<void> }): ReactElement {
  const latest = useRef(0);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  const take = async () => {
    const mine = ++latest.current;
    setDone(false);
    setFailed(false);
    try {
      await copy(text);
      if (mine !== latest.current) return;
      setDone(true);
      setTimeout(() => { if (mine === latest.current) setDone(false); }, 1500);
    } catch { if (mine === latest.current) setFailed(true); }
  };
  return (
    <div data-block={label} style={line(last)}>
      <div style={words}>
        <span style={{ display: "inline-flex", alignItems: "center" }}>{label}{help !== undefined ? <HelpMark text={help} /> : null}</span>
        {detail !== undefined ? <span style={{ color: color.muted, overflowWrap: "anywhere" }}>{detail}</span> : null}
      </div>
      <button type="button" style={btn} aria-label={t("moss.delegation.copyLabel", { name: label })} onClick={take}>{done ? t("moss.delegation.copied") : t("moss.delegation.copy")}</button>
      {failed ? <span role="alert" style={{ color: color.muted, marginInlineStart: 8 }}>{notCopied()}</span> : null}
    </div>
  );
}

export function DelegationView({ command, copy = (t) => navigator.clipboard.writeText(t) }: DelegationViewProps): ReactElement {
  const cmd = command ?? PLAIN_COMMAND;
  const apps = appConfigs(cmd);
  const can = `${t("moss.delegation.can")}: ${TOOLS.map((x) => t(`moss.delegation.tool.${x}`)).join(" · ")}. ${t("moss.delegation.cards")}`;
  return (
    <div style={page} data-section="other-apps">
      <p style={note}>{t("moss.delegation.disclosure")}<HelpMark text={can} /></p>
      <h4 style={heading}>{t("moss.delegation.add")}</h4>
      {/* What each app is given is copied, never shown: its row says where it goes. */}
      {apps.map((c, i) => <CopyRow key={c.id} label={c.app} detail={c.whereKey !== undefined ? t(c.whereKey) : c.where ?? c.text} text={c.text} last={i === apps.length - 1} copy={copy} />)}
      <h4 style={heading}>{t("moss.delegation.terminal")}</h4>
      <CopyRow label={t("moss.delegation.commandLabel")} detail={command === undefined ? t("moss.delegation.commandPlain") : cmd} help={[...(command === undefined ? [] : [t("moss.delegation.commandKnown")]), t("moss.delegation.pathNote")].join(" ")} text={cmd} copy={copy} />
      <CopyRow label={t("moss.delegation.taskLabel")} detail={taskExample(cmd)} text={taskExample(cmd)} last copy={copy} />
    </div>
  );
}
