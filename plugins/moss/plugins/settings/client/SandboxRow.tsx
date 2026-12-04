// Windows only: where the sandbox for bots' commands stands, with its one button (set up, set up again, repair). The sentences and the button's words
// are the engine's (`sandbox.state`); this draws them, asks again while the setup is going, and presses the button when the person does. A No at
// Windows' prompt leaves the sentence and the button. Nothing is drawn on another system, with no core to ask, or from an engine that has no answer.
import { useCore } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useId, useState } from "react";
import { S } from "./strings";

interface SandboxState {
  supported: boolean;
  kind: string;
  say: string;
  button?: string;
  working: boolean;
  last?: { result: "done" | "declined" | "failed"; say: string };
}

/** How often the state is read again while Windows' prompt or the setup behind it is going. */
export const SANDBOX_POLL_MS = 3_000;

export function SandboxRow() {
  const core = useCore();
  const id = useId();
  const [row, setRow] = useState<SandboxState | undefined>(undefined);
  const [note, setNote] = useState<string | undefined>(undefined);
  const call = (m: string): Promise<SandboxState> => (core!.call as (m: string, p: unknown) => Promise<SandboxState>)(m, {});
  const load = (): void => { if (core !== undefined) void call("sandbox.state").then(setRow, () => undefined); };
  useEffect(load, [core]);
  const working = row?.working === true;
  useEffect(() => {
    if (!working) return;
    const t = setInterval(load, SANDBOX_POLL_MS);
    return () => clearInterval(t);
  }, [working, core]);
  if (core === undefined || row === undefined || !row.supported) return null;
  const press = (): void => {
    setNote(undefined);
    void call("sandbox.setup").then(setRow, () => setNote("The engine didn't answer. Try again in a moment."));
  };
  return (
    <div className="cl-settings__row" role="group" aria-labelledby={id} data-sandbox={row.working ? "working" : row.kind}>
      <div className="cl-settings__text">
        <span className="cl-settings__label" id={id}>{S.sandbox}</span>
        <span className="cl-settings__detail">{S.sandboxDetail}</span>
        <span className="cl-settings__detail" data-sandbox-say>{row.say}</span>
        {row.last !== undefined && !row.working ? <span className="cl-settings__detail" role="status" data-sandbox-last={row.last.result}>{row.last.say}</span> : null}
        {note !== undefined ? <span className="cl-settings__detail" role="status">{note}</span> : null}
      </div>
      <div className="cl-settings__control">
        {row.button !== undefined ? <button type="button" className="cl-settings__button" data-sandbox-button onClick={press}>{row.button}</button> : null}
      </div>
    </div>
  );
}
