// "Use moss in the terminal": one switch, its state read from the engine (`cli.path.get`, which reads the person's shell startup file, or
// on Windows their Path, every time), and the person's press sent as `cli.path.set` (the app's door lets it through only right after that
// press). The engine's line sits behind the question mark beside the title while the switch is offered; with no switch it is the
// only reason shown, so it stays under the title, and so does what the engine said when a press didn't make the change. An engine
// without the calls, or no host call, draws nothing.
import { HelpMark } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useId, useRef, useState } from "react";
import { S } from "./strings";

interface CliPathState { available: boolean; on: boolean; say: string }

/** `changes` moves when a setting changed anywhere (MOSS asked in a chat to turn this on): the switch is read again. `call` is the host's way to the engine (MOSS Code's through its plugin API, MOSS's through its window's bridge), as SandboxRow's. */
export function TerminalRow({ call: given, changes }: { call: ((method: string, params: unknown) => Promise<unknown>) | undefined; changes?: number | undefined }) {
  // The latest call, read at each use: a host may hand a new function on each draw, which must not read the state again.
  const latest = useRef(given);
  latest.current = given;
  const core = given === undefined ? undefined : latest;
  const id = useId();
  const [row, setRow] = useState<CliPathState | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | undefined>(undefined);
  const call = (m: string, p: unknown): Promise<CliPathState> => (latest.current!(m, p) as Promise<CliPathState>);
  useEffect(() => { if (core !== undefined) void call("cli.path.get", {}).then(setRow, () => undefined); }, [core !== undefined, changes]);
  if (core === undefined || row === undefined) return null;
  const press = (): void => {
    if (busy || !row.available) return;
    setBusy(true);
    setNote(undefined);
    const want = !row.on;
    void call("cli.path.set", { on: want }).then((r) => { setRow(r); if (r.on !== want) setNote(r.say); }, () => setNote(S.terminalFailed)).finally(() => setBusy(false));
  };
  return (
    <div className="cl-settings__row" role="group" aria-labelledby={id} data-item="terminal" data-terminal={row.on ? "on" : "off"}>
      <div className="cl-settings__text">
        <span className="cl-settings__label" id={id}>{S.terminal}{row.available ? <HelpMark text={row.say} /> : null}</span>
        {row.available ? null : <span className="cl-settings__detail" data-terminal-say>{row.say}</span>}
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
