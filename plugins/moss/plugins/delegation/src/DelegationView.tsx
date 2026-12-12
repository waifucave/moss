// The "Other apps" section of Settings: how other apps on this computer hand work to MOSS. It writes no setting and has no switch.
// Plain neutral on the app's tokens (`--moss-color-*`, each with a light fallback), so it follows light and dark.

import { useState, type CSSProperties, type ReactElement } from "react";
import { appConfigs, PLAIN_COMMAND, taskExample, TOOLS } from "./configs";

export interface DelegationViewProps {
  /** `ComputerView.command` of this computer's row; absent when the engine reported none. */
  command?: string | undefined;
  /** Copies text (the clipboard); a test or the gallery gives its own. */
  copy?: (text: string) => void | Promise<void>;
}

const color = {
  text: "var(--moss-color-text, #1C1B22)",
  muted: "var(--moss-color-text-muted, #6B6A73)",
  surface: "var(--moss-color-surface, #FFFFFF)",
  field: "var(--moss-color-surface-raised, #F3F3F5)",
  line: "var(--moss-color-border, #D9D9DE)",
};
const sans = "var(--moss-font-sans, system-ui, sans-serif)";
const mono = "var(--moss-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)";

const box: CSSProperties = { font: `400 13px/1.5 ${sans}`, color: color.text, display: "grid", gap: 16, maxWidth: 680 };
const h: CSSProperties = { margin: "0 0 6px", font: `600 13px ${sans}` };
const pre: CSSProperties = { margin: 0, padding: "8px 10px", background: color.field, border: `1px solid ${color.line}`, borderRadius: 6, font: `400 12px/1.45 ${mono}`, whiteSpace: "pre-wrap", overflowWrap: "anywhere" };
const btn: CSSProperties = { font: `400 12px ${sans}`, color: color.text, background: color.surface, border: `1px solid ${color.line}`, borderRadius: 6, padding: "2px 10px", cursor: "pointer" };
const row: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 };

function CopyBlock({ label, where, text, copy }: { label: string; where?: string | undefined; text: string; copy: (t: string) => void | Promise<void> }): ReactElement {
  const [done, setDone] = useState(false);
  return (
    <div data-block={label}>
      <div style={row}>
        <span><strong style={{ fontWeight: 600 }}>{label}</strong>{where ? <span style={{ color: color.muted }}>{`  ${where}`}</span> : null}</span>
        <button type="button" style={btn} aria-label={`Copy ${label}`} onClick={() => { void Promise.resolve(copy(text)).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}>{done ? "Copied" : "Copy"}</button>
      </div>
      <pre style={pre}>{text}</pre>
    </div>
  );
}

export function DelegationView({ command, copy = (t) => navigator.clipboard.writeText(t) }: DelegationViewProps): ReactElement {
  const cmd = command ?? PLAIN_COMMAND;
  return (
    <div style={box} data-section="other-apps">
      <p style={{ margin: 0 }}>Any app you run on this computer can use these commands as you.</p>
      <div>
        <h4 style={h}>What other apps can do</h4>
        <ul style={{ margin: 0, paddingLeft: 18 }}>{TOOLS.map((x) => <li key={x.name}><code style={{ font: `400 12px ${mono}` }}>{x.name}</code>{`: ${x.does}`}</li>)}</ul>
        <p style={{ margin: "6px 0 0", color: color.muted }}>A task that needs a card answered waits until you answer it in MOSS or on your phone. MOSS must be running.</p>
      </div>
      <div>
        <h4 style={h}>The command</h4>
        <CopyBlock label="Command" text={cmd} copy={copy} />
        <p style={{ margin: "6px 0 0", color: color.muted }}>
          {command === undefined
            ? "This engine did not report a command, so the setup below uses plain moss, which must be on your PATH."
            : "The path of this computer's engine; it stays the same when MOSS updates."}
        </p>
        <p style={{ margin: "6px 0 0", color: color.muted }}>MOSS Code installed with Homebrew, and the Linux package, also put a moss command on the PATH, which a terminal can use.</p>
      </div>
      <div>
        <h4 style={h}>Add MOSS to an app</h4>
        <div style={{ display: "grid", gap: 12 }}>{appConfigs(cmd).map((c) => <CopyBlock key={c.id} label={c.app} where={c.where} text={c.text} copy={copy} />)}</div>
      </div>
      <div>
        <h4 style={h}>From a terminal</h4>
        <CopyBlock label="moss task" text={taskExample(cmd)} copy={copy} />
      </div>
    </div>
  );
}
