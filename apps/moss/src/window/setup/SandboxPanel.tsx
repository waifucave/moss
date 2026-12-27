import { windowText } from "../window-text";
// Where the Windows sandbox for bots' commands stands, and its one button (the guide's Windows step and a Settings row). The sentences and the
// button's words are the engine's (`sandbox.state`); this only draws them, asks again while the setup is going, and presses the button when the
// person does. Nothing is drawn off Windows. A No at Windows' prompt leaves the sentence and the button: everything else works.
import { useCallback, useEffect, useState } from "react";
import { bridge } from "../bridge";
import type { SandboxRow } from "../../shared/view";

/** How often the state is read again while Windows' prompt or the setup behind it is going. */
export const SANDBOX_POLL_MS = 3_000;

export function SandboxPanel(props: { onRow?: (row: SandboxRow) => void }) {
  const [row, setRow] = useState<SandboxRow | undefined>(undefined);
  const [note, setNote] = useState<string | undefined>(undefined);
  const { onRow } = props;
  const take = useCallback((r: SandboxRow | { waiting: true }): boolean => {
    if ("waiting" in r) return false;
    setRow(r);
    onRow?.(r);
    return true;
  }, [onRow]);
  const load = useCallback((): void => { void bridge().sandbox().then(take, () => undefined); }, [take]);
  useEffect(load, [load]);
  const working = row?.working === true;
  useEffect(() => {
    if (!working) return;
    const t = setInterval(load, SANDBOX_POLL_MS);
    return () => clearInterval(t);
  }, [working, load]);
  if (row === undefined || !row.supported) return null;
  const press = async (): Promise<void> => {
    setNote(undefined);
    try { if (!take(await bridge().setUpSandbox())) setNote(windowText("moss.bots.mOSSDidnTAnswerTryAgainIn")); } catch { setNote(windowText("moss.bots.mOSSDidnTAnswerTryAgainIn")); }
  };
  return (
    <div className="ma2-sandbox" data-sandbox={row.working ? "working" : row.kind}>
      <p>{row.say}</p>
      {row.last !== undefined && !row.working ? <p className="muted small" role="status" data-sandbox-last={row.last.result}>{row.last.say}</p> : null}
      {row.button !== undefined ? <div className="ma2-pair__row"><button type="button" className="text-button" onClick={() => void press()} data-sandbox-button>{row.button}</button></div> : null}
      {note !== undefined ? <p className="add__note" role="status">{note}</p> : null}
    </div>
  );
}
