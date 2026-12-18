// "Use moss in the terminal": one switch, its state read from the engine (`cli.path.get`, which reads the person's shell startup file, or
// on Windows their Path, every time), and the person's press sent as `cli.path.set` (the app's door lets it through only right after that
// press). The line under it is the engine's. An engine without the calls, or no core to ask, draws nothing.
import { useCore } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useId, useState } from "react";
import { S } from "./strings";

interface CliPathState { available: boolean; on: boolean; say: string }

export function TerminalRow() {
  const core = useCore();
  const id = useId();
  const [row, setRow] = useState<CliPathState | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | undefined>(undefined);
  const call = (m: string, p: unknown): Promise<CliPathState> => (core!.call as (m: string, p: unknown) => Promise<CliPathState>)(m, p);
  useEffect(() => { if (core !== undefined) void call("cli.path.get", {}).then(setRow, () => undefined); }, [core]);
  if (core === undefined || row === undefined) return null;
  const press = (): void => {
    if (busy || !row.available) return;
    setBusy(true);
    setNote(undefined);
    void call("cli.path.set", { on: !row.on }).then(setRow, () => setNote(S.terminalFailed)).finally(() => setBusy(false));
  };
  return (
    <div className="cl-settings__row" role="group" aria-labelledby={id} data-item="terminal" data-terminal={row.on ? "on" : "off"}>
      <div className="cl-settings__text">
        <span className="cl-settings__label" id={id}>{S.terminal}</span>
        <span className="cl-settings__detail" data-terminal-say>{row.say}</span>
        {note !== undefined ? <span className="cl-settings__detail" role="status">{note}</span> : null}
      </div>
      <span className="cl-settings__control">
        {row.available ? (
          <button type="button" role="switch" aria-checked={row.on} aria-label={S.terminal} aria-busy={busy || undefined} className="cl-settings__switch" data-terminal-switch onClick={press}>
            <span className="cl-settings__knob" />
          </button>
        ) : null}
      </span>
    </div>
  );
}
