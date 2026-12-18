// "Use moss in the terminal": one switch. Its state is the engine's (`cli.path.get`, read from the person's shell startup file, or on Windows
// their Path, every time); a press sends the other state (`cli.path.set`, which main passes on only right after the person's own click). The
// line under it is the engine's. An engine without the calls draws nothing.
import { useEffect, useState } from "react";
import type { CliPathRow } from "../../shared/view";
import { bridge } from "../bridge";

export function TerminalCard() {
  const [row, setRow] = useState<CliPathRow | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | undefined>(undefined);
  useEffect(() => { void bridge().cliPath().then((r) => { if (!("waiting" in r)) setRow(r); }, () => undefined); }, []);
  if (row === undefined) return null;
  const press = async (): Promise<void> => {
    if (busy || !row.available) return;
    setBusy(true);
    setNote(undefined);
    try {
      const r = await bridge().setCliPath(!row.on);
      if ("waiting" in r) setNote("The engine didn't make the change. Try again in a moment.");
      else setRow(r);
    } catch { setNote("The engine didn't make the change. Try again in a moment."); }
    finally { setBusy(false); }
  };
  return (
    <section className="settings-section" data-settings="terminal" data-terminal={row.on ? "on" : "off"}>
      <h2>Use moss in the terminal</h2>
      <p className="muted small ma2-note" data-terminal-say>{row.say}</p>
      {row.available ? (
        <label className="ma2-switch">
          <input type="checkbox" role="switch" checked={row.on} disabled={busy} aria-label="Use moss in the terminal" onChange={() => void press()} data-terminal-switch />
          <span aria-hidden="true" />
        </label>
      ) : null}
      {note !== undefined ? <p className="add__note" role="status">{note}</p> : null}
    </section>
  );
}
